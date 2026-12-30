// Choose by actual viewport pixels, never by a nominal "8K" filename.
export function chooseLevel(levels,{width,height,hFov,vFov,quality,moving,weak,cachedView}){
  if(!levels.length)return null;
  const demand=360*Math.max(width/Math.max(hFov,1),height/Math.max(vFov,1));
  const cap=quality==='hd'?8192:quality==='auto'&&weak?4096:Infinity;
  if(!moving&&quality==='auto'&&weak&&cachedView){
    const wanted=levels.find(l=>l.width>=demand*1.2)||levels.at(-1);
    const cached=levels.findLast(l=>l.width>cap&&l.width<=wanted.width&&cachedView(l));
    if(cached)return cached;
  }
  const eligible=levels.filter(l=>l.width<=cap);
  if(!eligible.length)return null;
  if(moving && (weak || demand<2900))return null;
  if(moving)return eligible.findLast(l=>l.width<=4096)||null;
  const target=quality==='ultra'?Infinity:demand*1.2;
  return eligible.find(l=>l.width>=target) || eligible.at(-1);
}
// Maximise each frustum plane over the curved patch, not only its corners.
// Spherical bounds alone include many invisible cells around the poles.
export function patchVisible(cell,planes){
  const {yaw,du,v,dv}=cell;
  const top=(.5-v)*Math.PI,bottom=top-dv*Math.PI;
  for(const {normal:n,constant} of planes){
    const gap=Math.max(0,Math.abs(shortestTurn(Math.atan2(-n.x,n.z),yaw))-du*Math.PI);
    const horizontal=Math.hypot(n.x,n.z)*Math.cos(gap);
    const height=p=>horizontal*Math.cos(p)+n.y*Math.sin(p);
    const peak=Math.atan2(n.y,horizontal);
    const reach=peak>=bottom&&peak<=top ? Math.hypot(horizontal,n.y) :
      Math.max(height(bottom),height(top));
    if(reach*10+constant<-.01)return false;
  }
  return true;
}
export function geometryFor(level,col,row,size,overlap){
  const left=col*size,top=row*size;
  const w=Math.min(size,level.width-left),h=Math.min(size,level.height-top);
  const x0=col?overlap:0,y0=row?overlap:0;
  const tw=x0+w+Math.min(overlap,level.width-left-w);
  const th=y0+h+Math.min(overlap,level.height-top-h);
  return {u:left/level.width,v:top/level.height,du:w/level.width,dv:h/level.height,
    offsetX:x0/tw,offsetY:1-(y0+h)/th,scaleX:w/tw,scaleY:h/th};
}
// Compressed bytes only. Never share an entry across protection revisions.
export function blobPool(limit){
  const entries=new Map();
  let used=0;
  return {
    has:key=>entries.has(key),
    get(key){
      const blob=entries.get(key);
      if(blob){entries.delete(key);entries.set(key,blob);}
      return blob;
    },
    put(key,blob){
      if(entries.has(key)){used-=entries.get(key).size;entries.delete(key);}
      if(blob.size>limit)return;
      entries.set(key,blob);used+=blob.size;
      while(used>limit){
        const first=entries.keys().next().value;
        used-=entries.get(first).size;entries.delete(first);
      }
    },
    clear(){used=0;entries.clear();},
    get bytes(){return used;}
  };
}

// EffectiveType can stay at 4g during congestion. Count body time, not decode time.
export function linkMonitor(){
  let slow=false,fast=0,measured=false,lag=0;
  return {
    get slow(){return slow;},
    limited(hint){
      if(hint?.saveData||slow)return true;
      return !measured && (/2g|3g/.test(hint?.effectiveType)||hint?.rtt>400);
    },
    sample(bytes,elapsed,parallel=1,tile=false){
      // One long parallel transfer is not a network change. Require a run
      // of slow tiles and let the existing quiet probe decide recovery.
      if(bytes<8192||elapsed<0)return;
      const rate=bytes*Math.max(1,parallel)/Math.max(1,elapsed);
      if(tile){
        if(slow)return;
        lag=elapsed>2200||elapsed>480&&rate<200 ? lag+1 : Math.max(0,lag-1);
        if(lag>=3){slow=true;fast=lag=0;}
        return;
      }
      if(elapsed>1250 || elapsed>420 && rate<180){
        slow=true;fast=0;
      }else if(elapsed<800 && rate>320){
        // One substantial base or three tiles outweigh a stale OS network hint.
        if(!slow&&bytes>=65536||++fast>=3){measured=true;slow=false;fast=0;}
      }else fast=0;
    },
    // Judge an idle probe as one transfer. Small tiles pay nearly the same
    // round trip as large ones, so individual rates are a poor signal.
    probe(samples){
      if(samples.length<2)return false;
      let total=0,time=0;
      for(const {bytes,elapsed,headers} of samples){
        if(elapsed>800||!bytes)return false;
        total+=bytes;
        // Only discount part of the observed wait for headers. A buffered
        // response or a server delay must not imply infinite bandwidth.
        time+=Math.max(1,elapsed-Math.min(headers*.75,100,elapsed*.6));
      }
      if(total<16384||total/time<320)return false;
      measured=true;slow=false;fast=0;
      return true;
    },
    reset(){slow=false;fast=lag=0;measured=false;}
  };
}

export const shortestTurn=(a,b)=>Math.atan2(Math.sin(a-b),Math.cos(a-b));
export function pixelBudget(width,height,dpr,small,moving,stressed=false){
  const cap=small?(moving?(stressed?270000:410000):2400000):(moving?2400000:6000000);
  return Math.min(dpr,small?(moving?1.35:2):2.5,Math.max(.5,Math.sqrt(cap/Math.max(1,width*height))));
}

// Measure angular displacement over time, not a single rendered frame.
// Batched sensor updates otherwise look like rapid turns on slower phones.
export function gyroMotion(){
  let anchor,turning=false,changed=-Infinity,quiet,last;
  return (position,now)=>{
    if(!position||now-last>350){
      anchor=quiet=undefined;turning=false;changed=-Infinity;
    }
    if(!position)return false;
    const {yaw,pitch}=position;
    last=now;
    if(!anchor){anchor={yaw,pitch,time:now};return false;}
    const dt=now-anchor.time;
    const distance=Math.hypot(shortestTurn(yaw,anchor.yaw)*Math.cos((pitch+anchor.pitch)/2),pitch-anchor.pitch);
    if(dt<100&&distance<.1)return turning;
    anchor={yaw,pitch,time:now};
    const speed=distance*1000/Math.max(dt,1);
    if(!turning&&speed>.55&&(now-changed>=400||distance>=.1)){
      turning=true;changed=now;quiet=undefined;
    }
    if(speed>.33)quiet=undefined;
    else if(turning&&now-(quiet??=now)>=100&&now-changed>=220){
      turning=false;changed=now;
    }
    return turning;
  };
}

// Return the nearest cells in spherical space, including the +/-180 seam.
export function centerTiles({levels,size,yaw=0,pitch=0},quality){
  const tier=quality==='ultra'?levels.at(-1):quality==='hd'?levels.findLast(l=>l.width<=8192):
    levels.find(l=>l.width>=8192)||levels.at(-1);
  if(!tier)return [];
  const rad=Math.PI/180,cells=[];
  for(let y=0;y<tier.rows;y++)for(let x=0;x<tier.cols;x++){
    const u=(x*size+Math.min((x+1)*size,tier.width))/(2*tier.width);
    const v=(y*size+Math.min((y+1)*size,tier.height))/(2*tier.height);
    const lat=(90-180*v)*rad;
    const score=Math.sin(lat)*Math.sin(pitch*rad)+Math.cos(lat)*Math.cos(pitch*rad)*Math.cos((u*360-180-yaw)*rad);
    cells.push({score,path:tier.index+'/'+x+'/'+y+'.webp'});
  }
  return cells.sort((a,b)=>b.score-a.score).slice(0,4).map(c=>c.path);
}
