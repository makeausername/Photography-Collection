export function pointsOf(work){
  return [{id:work.hotspotTarget,yaw:+(work.hotspotYaw??0),pitch:+(work.hotspotPitch??0)},
    ...(work.extraHotspots||[])].filter(p=>p.id);
}

// Coordinates at opposite ends of the yaw slider may describe the same point.
// Keep intentional links to one scene from different directions compatible.
export function checkPoints(points){
  const rad=Math.PI/180;
  let warning='';
  for(let i=1;i<points.length;i++){
    const a=points[i];
    for(let j=0;j<i;j++){
      const b=points[j];
      const d=Math.sin((a.pitch-b.pitch)*rad/2)**2+
        Math.cos(a.pitch*rad)*Math.cos(b.pitch*rad)*Math.sin((a.yaw-b.yaw)*rad/2)**2;
      if(d<Math.sin(2*rad)**2)return {error:'两个热点位置重叠，请将它们分开至少 4°，或删除重复热点。'};
      if(d<Math.sin(6*rad)**2)warning='两个热点较近，建议在手机上确认标签没有重叠。';
      else if(a.id===b.id&&!warning)warning='多个热点指向同一场景，请确认是否需要保留不同入口。';
    }
  }
  return {warning};
}

// Preserve the projected horizontal direction. Prefer the nearest free row
// rather than displacing a label across a different destination.
export function layoutHotspots(points,width,height,preview=false,previous=[],obstacles=[],now=0,gyro=false){
  const gap=6,placed=[];
  const margin=preview?4:Math.min(70,Math.max(4,(height-100)/2));
  const clamp=(x,min,max)=>Math.max(min,Math.min(x,max));
  let crowded=false;
  for(const p of points){
    const last=previous?.[placed.length];
    // Entering fullscreen invalidates the old coordinates. During sensor
    // motion keep the same edge tolerance on the very first resized frame.
    const edge=gyro?(last?32:20):last?18:0;
    if(!p||p.x< -edge||p.y< -edge||p.x>width+edge||p.y>height+edge){placed.push(null);continue;}
    const w=p.width,h=p.height;
    const x=clamp(p.x-w/2,gap,width-gap-w);
    const y=clamp(p.y-h/2,margin,height-margin-h);
    // Leave a little more space before releasing a displaced label. Tiny
    // changes in the projection must not flip the chosen row on every frame.
    const clearance=gap+(last?.displaced?28:last?0:10);
    const across=(q,pad)=>q&&x<q.x+q.width+pad&&x+w+pad>q.x;
    const overlaps=placed.filter(q=>across(q,clearance));
    for(const q of obstacles)if(across(q,gap))overlaps.push(q);
    const free=top=>top>=margin&&top+h<=height-margin&&
      overlaps.every(q=>top+h+gap<=q.y||top>=q.y+q.height+gap);
    let top=y,releaseAt=0;
    if(!free(y)){
      crowded=true;
      const score=t=>Math.abs(t-y)+(last&&Math.abs(t-last.y)>24?40:0);
      top=overlaps.flatMap(q=>[q.y+q.height+gap,q.y-h-gap])
        .filter(t=>free(t)&&Math.abs(t-y)<=110).sort((a,b)=>score(a)-score(b))[0];
    }else if(now&&last?.displaced&&Math.abs(last.offset)>12){
      // Require sustained separation before collapsing a row. The held
      // position must still clear all other labels and controls.
      const until=last.releaseAt||now+300;
      if(now<until&&free(y+last.offset)){
        releaseAt=until;
        top=y+last.offset;
      }
    }
    if(top===undefined||Math.abs(top-y)>110||w>width-2*gap)return {crowded:true,placed:null};
    placed.push({x,y:top,width:w,height:h,displaced:top!==y,offset:top-y,releaseAt});
  }
  return {crowded,placed};
}

// A grouped selector must also have a real hit area, including when a
// landscape toolbar or a scrollable scene list covers the centre.
export function pickerPosition(width,height,w,h,obstacles){
  const gap=6,cx=(width-w)/2,cy=(height-h)/2;
  const xs=[cx,gap,width-w-gap],ys=[cy,gap,height-h-gap];
  for(const q of obstacles){
    xs.push(q.x-w-gap,q.x+q.width+gap);
    ys.push(q.y-h-gap,q.y+q.height+gap);
  }
  let best,score=Infinity;
  for(const x of xs)for(const y of ys){
    if(x<gap||y<gap||x+w>width-gap||y+h>height-gap)continue;
    const cost=(x-cx)**2+(y-cy)**2;
    if(cost>=score||obstacles.some(q=>x<q.x+q.width+gap&&x+w+gap>q.x&&y<q.y+q.height+gap&&y+h+gap>q.y))continue;
    best={x:x+w/2,y:y+h/2};score=cost;
  }
  return best;
}

export function movedPast(start,event,limit){
  const outside=e=>Math.hypot(e.clientX-start.x,e.clientY-start.y)>limit;
  return outside(event)||!!event.getCoalescedEvents?.().some(outside);
}

export function hotspotLayer(parent,signal,navigate,onCrowded){
  const picker=document.createElement('select');
  picker.className='pano-hotspot-picker';
  picker.hidden=true;
  picker.setAttribute('aria-label','选择漫游热点');
  picker.onchange=()=>{
    const id=picker.value;
    picker.selectedIndex=0;
    picker.blur();
    if(id)navigate?.(id);
  };
  parent.append(picker);
  let labels=[],boxes=[],previous,rows,pressed=null,releaseTimer,releaseAt;
  if(navigate)parent.addEventListener('pointerdown',e=>{
    if(pressed&&e.pointerId!==pressed.id)pressed.dragged=true;
  },{capture:true,signal});
  const resize=new ResizeObserver(()=>{boxes=[];draw();});
  // Cache bounds outside the gyro/render loop. Observe visibility as well
  // as size, since controls can open without changing the camera at all.
  let obstacles=[],pickerSize;
  const observed=new WeakSet();
  const overlaySelector='.pano-controls,.pano-tools,.pano-scenes,.pano-back,.pano-status,.pano-hint,.pano-detail,#viewer-error';
  function measure(){
    if(signal.aborted)return;
    const stage=parent.getBoundingClientRect();
    obstacles=[];
    for(const el of parent.querySelectorAll(overlaySelector)){
      if(!observed.has(el)){overlayResize.observe(el);observed.add(el);}
      if(el.hidden)continue;
      const rect=el.getBoundingClientRect();
      if(rect.width&&rect.height&&getComputedStyle(el).visibility==='visible'){
        obstacles.push({x:rect.left-stage.left,y:rect.top-stage.top,width:rect.width,height:rect.height});
      }
    }
    pickerSize=null;
    draw();
  }
  const overlayResize=new ResizeObserver(measure);
  const changes=new MutationObserver(records=>{
    if(records.some(r=>r.target===parent||r.target.matches(overlaySelector)))measure();
  });
  if(navigate){
    overlayResize.observe(parent);
    changes.observe(parent,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden']});
    measure();
  }
  function clear(){
    clearTimeout(releaseTimer);releaseAt=0;
    resize.disconnect();
    for(const el of labels)el.remove();
    labels=[];boxes=[];previous=rows=pickerSize=null;pressed=null;
  }
  signal.addEventListener('abort',()=>{
    changes.disconnect();overlayResize.disconnect();clear();picker.remove();
  },{once:true});
  function set(items){
    clear();
    picker.hidden=true;
    picker.replaceChildren(new Option('漫游热点 · '+items.length,''));
    for(const point of items){
      const el=document.createElement(navigate?'button':'span');
      el.className='pano-hotspot';
      el.style.visibility='hidden';
      el.textContent='↗ '+point.title;
      el.title=point.title;
      picker.add(new Option(point.title,point.id));
      if(navigate){
        el.type='button';
        let clicked=false;
        el.onpointerdown=e=>{
          clicked=false;
          if(pressed||!e.isPrimary||e.button!==0)return;
          pressed={id:e.pointerId,x:e.clientX,y:e.clientY};
          el.setPointerCapture(e.pointerId);
        };
        el.onpointermove=e=>{
          if(e.pointerId===pressed?.id&&movedPast(pressed,e,10))pressed.dragged=true;
        };
        el.onpointerup=e=>{
          if(e.pointerId===pressed?.id)clicked=!pressed.dragged&&!movedPast(pressed,e,10);
        };
        el.onpointercancel=el.onlostpointercapture=e=>{
          if(e.pointerId===pressed?.id){pressed=null;draw();}
        };
        el.onclick=e=>{
          if(!e.detail||clicked)navigate(point.id);
          clicked=false;
        };
      }
      parent.append(el);labels.push(el);resize.observe(el);
    }
  }
  function draw(){
    if(!previous||pressed||signal.aborted)return;
    const {positions,width,height,gyro}=previous;
    if(!boxes.length)boxes=labels.map(el=>({width:el.offsetWidth,height:el.offsetHeight}));
    const points=positions.map((p,i)=>p&&{x:p.x,y:p.y,...boxes[i]});
    const now=performance.now();
    const {crowded,placed}=layoutHotspots(points,width,height,!navigate,rows,obstacles,now,gyro);
    rows=placed;
    const next=placed?.reduce((t,row)=>row?.releaseAt&&(!t||row.releaseAt<t)?row.releaseAt:t,0)||0;
    if(next!==releaseAt){
      clearTimeout(releaseTimer);
      releaseAt=next;
      if(next)releaseTimer=setTimeout(()=>{releaseAt=0;draw();},Math.ceil(next-now));
    }
    onCrowded?.(crowded);
    const grouped=!placed||document.activeElement===picker;
    if(picker.hidden===grouped)picker.hidden=!grouped;
    if(grouped&&navigate){
      pickerSize??={w:picker.offsetWidth,h:picker.offsetHeight};
      const pos=pickerPosition(width,height,pickerSize.w,pickerSize.h,obstacles);
      picker.style.visibility=pos?'visible':'hidden';
      if(pos){picker.style.left=pos.x+'px';picker.style.top=pos.y+'px';}
    }
    labels.forEach((el,i)=>{
      const pos=!grouped&&placed[i];
      const visibility=pos?'visible':'hidden';
      if(el.style.visibility!==visibility)el.style.visibility=visibility;
      if(pos)el.style.transform='translate3d('+pos.x+'px,'+pos.y+'px,0)';
    });
  }
  picker.onblur=draw;
  return {set,place(positions,{width,height},gyro=false){
    if(previous&&(width!==previous.width||height!==previous.height))rows=null;
    previous={positions,width,height,gyro};draw();
  }};
}
