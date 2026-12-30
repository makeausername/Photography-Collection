// Bundled locally by server.mjs. This module is only imported by an open viewer.
import {planetLens} from './planet.js';
import {route} from '../public/tour.js';
import {Viewer,EquirectangularAdapter,Cache,utils} from '@photo-sphere-viewer/core';
import {GyroscopePlugin} from '@photo-sphere-viewer/gyroscope-plugin';
import {SphereGeometry,Mesh,MeshBasicMaterial,Vector3,Sphere,Frustum,Matrix4} from 'three';
import {patchVisible,chooseLevel,geometryFor,pixelBudget,shortestTurn,blobPool,linkMonitor,gyroMotion,centerTiles} from '../public/panorama-levels.js';
import {readMedia,unavailable,tileRecovery} from '../public/panorama-stream.js';
import {hotspotLayer} from '../public/panorama-hotspots.js';

const pi=Math.PI,rad=pi/180;
Cache.enabled=false;
const basePath=(id,rev)=>'/panorama/'+encodeURIComponent(id)+'/hd/'+rev+'/';
const cached=new Map(),link=linkMonitor();
const compact=matchMedia('(pointer:coarse)').matches || navigator.deviceMemory<=4;
const blobs=blobPool((compact?12:32)*1024*1024);
const constrained=()=>link.limited(navigator.connection);
const mediaRoot=(work,info)=>(info.private?'/api/admin':'')+basePath(work.id,info.revision);
export function clearBases(){
  cancelWarm();
  for(const entry of cached.values())entry.controller.abort();
  cached.clear();blobs.clear();link.reset();
}
function baseBlob(id,rev,low=false,tiled=true,early){
  const path=basePath(id,rev)+'base.webp';
  if(cached.has(path)){
    const entry=cached.get(path);
    cached.delete(path);cached.set(path,entry);
    return entry.promise;
  }
  while(cached.size>=3){
    const key=cached.keys().next().value;
    cached.get(key).controller.abort();cached.delete(key);
  }
  const controller=new AbortController();
  const start=early?.start??performance.now();
  const load=async blob=>{
    if(controller.signal.aborted)controller.signal.throwIfAborted();
    if(!low)link.sample(blob.size,performance.now()-start);
    // Decode small neighbour bases off the critical path. Large single-image
    // panoramas remain compressed until the user actually opens them.
    return tiled ? decode(blob) : blob;
  };
  const promise=(early?early.result.then(({blob,error})=>{if(error)throw error;return load(blob);}):
    readMedia(path,controller.signal,async r=>load(await r.blob()),{timeout:6500,retries:low?0:1,priority:low?'low':'high'}))
    .catch(e=>{if(cached.get(path)?.controller===controller)cached.delete(path);throw e;});
  cached.set(path,{promise,controller});
  return promise;
}
let warming,canWarm;
function cancelWarm(){
  warming?.abort();warming=null;
}
export async function preload(scenes,quality){
  cancelWarm();
  if(constrained()||document.hidden)return;
  const items=scenes.filter(s=>s.tiled).slice(0,2);
  const job=warming=new AbortController();
  const eligible=()=>{
    const net=navigator.connection;
    return !job.signal.aborted&&!document.hidden&&!constrained()&&
      !(net?.downlink<4||net?.rtt>180||/2g|3g/.test(net?.effectiveType));
  };
  // Let the current viewport finish first. Cap speculative work to four
  // central cells per neighbour, one request at a time, compressed only.
  for(let i=0;i<40&&eligible()&&!canWarm?.();i++)await new Promise(r=>setTimeout(r,250));
  if(!eligible()||!canWarm?.())return;
  let bytes=0;
  for(const scene of items){
    if(!eligible()||!canWarm?.())return;
    await baseBlob(scene.id,scene.revision,true).catch(()=>{});
    if(!scene.levels?.length)continue;
    for(const cell of centerTiles(scene,quality)){
      if(!eligible()||!canWarm?.()||bytes>=512*1024)return;
      const path=basePath(scene.id,scene.revision)+cell;
      if(blobs.get(path))continue;
      try{
        const blob=await readMedia(path,job.signal,r=>r.blob(),{priority:'low',timeout:2000,retries:0});
        if(!eligible())return;
        bytes+=blob.size;
        blobs.put(path,blob);
      }catch{return;}
    }
  }
}
// ImageBitmap moves decoding and the WebGL Y flip out of the upload frame.
// Verify the orientation option because older browsers can silently ignore it.
let bitmapSupport;
async function supportsFlip(){
  if(!window.createImageBitmap)return false;
  const canvas=document.createElement('canvas');
  canvas.width=1;canvas.height=2;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  ctx.fillRect(0,0,1,1);
  const test=await createImageBitmap(canvas,{imageOrientation:'flipY'});
  ctx.clearRect(0,0,1,2);ctx.drawImage(test,0,0);test.close();
  return ctx.getImageData(0,1,1,1).data[3]===255;
}
async function decode(blob){
  if(!(blob instanceof Blob))return blob;
  bitmapSupport??=supportsFlip().catch(()=>false);
  if(await bitmapSupport){
    try{return await createImageBitmap(blob,{imageOrientation:'flipY'});}catch{/* native image fallback */}
  }
  const image=new Image();
  image.src=URL.createObjectURL(blob);
  try{await image.decode();return image;}
  finally{URL.revokeObjectURL(image.src);}
}
class ProtectedBase extends EquirectangularAdapter{
  async loadTexture(panorama){
    const image=panorama.image;
    return {panorama,texture:utils.createTexture(image),panoData:{
      isEquirectangular:true,fullWidth:image.width,fullHeight:image.height,
      croppedWidth:image.width,croppedHeight:image.height,croppedX:0,croppedY:0,poseHeading:0,posePitch:0,poseRoll:0
    }};
  }
}

// Each patch uses the same spherical parameterization as the PSV base. The
// DZI gutter is sampled only by the texture filter, never as visible pixels.
function patch(spec,bitmap){
  const {u,v,du,dv,offsetX,offsetY,scaleX,scaleY}=spec;
  const shape=new SphereGeometry(10,Math.max(8,Math.ceil(192*du)),Math.max(6,Math.ceil(96*dv)),
    -pi/2+u*2*pi,du*2*pi,v*pi,dv*pi).scale(-1,1,1);
  const uv=shape.getAttribute('uv');
  // Three offsets the UVs at both poles for a whole sphere. A DZI patch is
  // already cropped, so remap each vertex to its own texel interval.
  for(let i=0;i<uv.count;i++){
    const x=(i%(shape.parameters.widthSegments+1))/shape.parameters.widthSegments;
    uv.setXY(i,offsetX+x*scaleX,offsetY+uv.getY(i)*scaleY);
  }
  const map=utils.createTexture(bitmap,true);
  const mesh=new Mesh(shape,new MeshBasicMaterial({map,depthTest:false,depthWrite:false}));
  mesh.renderOrder=spec.index;
  return mesh;
}
function grid(info){
  return info.levels.map(level=>{
    const cells=[];
    for(let y=0;y<level.rows;y++)for(let x=0;x<level.cols;x++){
      const g=geometryFor(level,x,y,info.size,info.overlap);
      const yaw=(g.u+g.du/2-.5)*2*pi,pitch=(.5-g.v-g.dv/2)*pi;
      const center=new Vector3(-Math.cos(pitch)*Math.sin(yaw),Math.sin(pitch),Math.cos(pitch)*Math.cos(yaw));
      const radius=2*Math.sin(Math.hypot(g.du*pi,g.dv*pi/2)/2);
      cells.push({...g,x,y,index:level.index,yaw,center,bounds:new Sphere(center.clone().multiplyScalar(10),radius*10),
        path:level.index+'/'+x+'/'+y+'.webp'});
    }
    return {...level,cells};
  });
}
function stream(viewer,container,work,info,signal,callbacks){
  const small=compact;
  const network=navigator.connection;
  const gl=viewer.renderer.renderer;
  const root=viewer.renderer.mesh;
  const budget=small?44:112;
  const frustum=new Frustum(),matrix=new Matrix4();
  const levels=grid(info);
  const loaded=new Map(),pending=new Map(),decoded=[];
  let desired=new Set(),tasks=[],frame,settle,poll,update,lastRefresh=0;
  let quality=callbacks.quality||'auto',moving=false,paused=false,lastYaw=viewer.getPosition().yaw,velocity=0;
  let lastFrame=0,pressure=0,fast=false,target=null,report='';
  let stressed=false,lastPitch=viewer.getPosition().pitch,probeTimer,probing,probeDelay=4000;
  const gyroTurning=gyroMotion();
  const poor=()=>constrained();
  const prefix=mediaRoot(work,info);
  // A quiet scene can run out of uncached probe candidates. Render a complete
  // cached viewport without declaring the network fast for other scenes.
  const inView=cell=>frustum.intersectsSphere(cell.bounds)&&patchVisible(cell,frustum.planes);
  function cachedView(level){
    let count=0;
    for(const cell of level.cells){
      if(!inView(cell))continue;
      if(++count>budget||(!loaded.has(cell)&&!blobs.has(prefix+cell.path)))return false;
    }
    return count>0;
  }
  const recovery=tileRecovery({signal,needed:cell=>desired.has(cell)&&cell.visible,
    paused:()=>paused,wake:scheduleRefresh,warning:callbacks.warning,recovered:callbacks.recovered});
  const idle=()=>!signal.aborted&&!paused&&!moving&&!callbacks.inFlight?.()&&info.ready&&!pending.size&&!tasks.length&&!decoded.length;
  if(!info.private)canWarm=idle;
  // Some browsers never deliver a connection change. Recheck once the
  // viewport is quiet with useful high-resolution tiles, never a cache hit.
  function armProbe(){
    if(probeTimer||probing||info.private||!levels.some(l=>l.width>4096)||
        quality!=='auto'||!poor()||network?.saveData||signal.aborted||paused)return;
    probeTimer=setTimeout(async()=>{
      probeTimer=null;
      if(!idle()||document.hidden||navigator.onLine===false){armProbe();return;}
      if(!poor()||network?.saveData||quality!=='auto')return;
      const controller=probing=new AbortController();
      try{
        // A long period of congestion may already have filled the four
        // centre cells. Probe the next uncached cells, not the same URLs.
        const tier=levels.find(l=>l.width>4096);
        const direction=viewer.state.direction;
        const cells=tier.cells.filter(inView)
          .sort((a,b)=>b.center.dot(direction)-a.center.dot(direction));
        const samples=[];
        for(const cell of cells){
          if(controller.signal.aborted||!idle()||network?.saveData||document.hidden||!poor())return;
          const path=prefix+cell.path;
          if(blobs.get(path)||recovery.blocked(cell))continue;
          const start=performance.now();
          let headers=0;
          const blob=await readMedia(path,controller.signal,r=>{
            headers=performance.now()-start;
            return r.blob();
          },{priority:'low',timeout:1800,retries:0});
          if(controller.signal.aborted||network?.saveData||document.hidden)return;
          const elapsed=performance.now()-start;
          blobs.put(path,blob);
          samples.push({bytes:blob.size,elapsed,headers});
          if(elapsed>800||elapsed>320&&blob.size/elapsed<180)break;
          if(samples.length===3)break;
        }
        if(link.probe(samples)||((target?.width??0)<tier.width&&cachedView(tier)))scheduleRefresh();
      }catch(e){if(!controller.signal.aborted&&unavailable(e))callbacks.removed();}
      finally{
        probing=null;
        probeDelay=poor()&&!controller.signal.aborted?8000:4000;
        armProbe();
      }
    },probeDelay);
  }
  function progress(){
    const visible=tasksForView.filter(c=>c.visible);
    const done=visible.filter(c=>loaded.has(c)).length;
    const missing=visible.filter(c=>recovery.blocked(c)).length;
    const width=target?.width||Math.min(work.width,levels.length?2048:8192);
    const label=width%1024===0?width/1024+'K':width+' px';
    const text=!info.ready&&levels.length?'高清准备中':!target&&moving?'移动中':
      missing&&done+missing===visible.length?label+' · 部分未加载':
      done<visible.length?label+' 加载中 '+done+'/'+visible.length:label+(partial?' · 中心优先':'')+(poor()&&quality==='auto'?' · 省流':'');
    if(text!==report){report=text;callbacks.progress?.(text);}
  }
  let tasksForView=[],partial=false;
  function drop(item){
    root.remove(item);
    item.material.map.image.close?.();item.material.map.dispose();item.material.dispose();item.geometry.dispose();
  }
  function upload(now){
    frame=0;
    if(signal.aborted||paused)return;
    // Wait for a free frame rather than competing with touch input.
    if(moving&&(fast||stressed||now-lastUpload<90)){
      if(decoded.length&&!fast&&!stressed)frame=requestAnimationFrame(upload);
      return;
    }
    const next=decoded.shift();
    if(next && desired.has(next.cell)){
      lastUpload=now;
      const mesh=patch(next.cell,next.bitmap);
      root.add(mesh);
      loaded.set(next.cell,mesh);
      recovery.done(next.cell);
      while(loaded.size>budget){
        const key=[...loaded.keys()].find(c=>!desired.has(c));
        if(!key)break;
        drop(loaded.get(key));loaded.delete(key);
      }
      container.dataset.tiles=String(loaded.size);
      progress();
      viewer.needsUpdate();
    }
    else next?.bitmap.close?.();
    if(decoded.length)frame=requestAnimationFrame(upload);
    pump();
  }
  let lastUpload=0;
  async function fetchPatch(cell,controller){
    const path=prefix+cell.path;
    const cachedBlob=!info.private && blobs.get(path);
    if(cachedBlob){
      try{return await decode(cachedBlob);}catch{/* fetch again if a cached blob is unreadable */}
    }
    const start=performance.now();
    return readMedia(path,controller.signal,async r=>{
      const blob=await r.blob();
      const elapsed=performance.now()-start;
      const bitmap=await decode(blob);
      if(controller.signal.aborted){bitmap.close?.();controller.signal.throwIfAborted();}
      if(!info.private){
        blobs.put(path,blob);
        const before=poor();
        link.sample(blob.size,elapsed,Math.min(pending.size,3),true);
        if(quality==='auto'&&before!==poor())scheduleRefresh();
      }
      return bitmap;
    },{priority:cell.visible?'high':'low',timeout:5000,retries:recovery.retries(cell)});
  }
  function pump(){
    if(signal.aborted||paused)return;
    if(moving && (fast||stressed))return;
    const concurrency=moving?1:poor()?2:small?3:6;
    while(tasks.length && pending.size<concurrency && decoded.length<concurrency){
      const cell=tasks.shift();
      if(loaded.has(cell)||pending.has(cell)||recovery.blocked(cell)||decoded.some(d=>d.cell===cell))continue;
      const controller=new AbortController();
      pending.set(cell,controller);
      fetchPatch(cell,controller).then(bitmap=>{
        if(signal.aborted||controller.signal.aborted||!desired.has(cell)){bitmap.close?.();return;}
        decoded.push({cell,bitmap});
        if(!frame)frame=requestAnimationFrame(upload);
      }).catch(e=>{
        if(signal.aborted||controller.signal.aborted)return;
        if(unavailable(e)){callbacks.removed();return;}
        recovery.fail(cell,e);
        progress();
      }).finally(()=>{if(pending.get(cell)===controller)pending.delete(cell);pump();});
    }
  }
  function refresh(){
    if(signal.aborted||paused)return;
    const {size,hFov,vFov,direction}=viewer.state;
    lastRefresh=performance.now();
    armProbe();
    const ratio=pixelBudget(size.width,size.height,devicePixelRatio,small,moving,stressed);
    if(Math.abs(gl.getPixelRatio()-ratio)>.04){
      gl.setPixelRatio(ratio);
      viewer.needsUpdate();
    }
    if(!info.ready){progress();return;}
    const camera=viewer.renderer.camera;
    frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
    // Keep the gyro's moving tile tier stable while the renderer reduces its
    // backing store under frame pressure. Slow connections still use the base.
    const tileRatio=moving && stressed && callbacks.isGyro()
      ? pixelBudget(size.width,size.height,devicePixelRatio,small,true) : ratio;
    const level=chooseLevel(levels,{width:size.width*tileRatio,height:size.height*tileRatio,hFov,vFov,quality,moving,
      weak:poor(),cachedView:info.private||network?.saveData?null:cachedView});
    target=level;
    const yaw=viewer.getPosition().yaw;
    const list=[];
    for(const cell of level?.cells||[]){
      cell.visible=inView(cell);
      const ahead=velocity*shortestTurn(cell.yaw,yaw)>0;
      const distance=1-cell.center.dot(direction)/direction.length();
      if(!cell.visible && (!ahead || fast || poor() || distance>.42 || callbacks.isSpinning()))continue;
      cell.rank=distance+(cell.visible?0:2)-(ahead ? .08 : 0);
      list.push(cell);
    }
    list.sort((a,b)=>a.rank-b.rank);
    // If a very wide view or pole would overflow GPU memory, cover it with
    // a complete intermediate tier and spend the remainder on the centre.
    const visible=list.filter(c=>c.visible);
    let backing=[];
    if(visible.length>budget){
      for(let i=levels.indexOf(level)-1;i>=0;i--){
        const candidates=levels[i].cells.filter(inView);
        if(candidates.length<budget*.75){backing=candidates;break;}
      }
      for(const cell of backing)cell.visible=true;
    }
    tasks=[...backing,...list.slice(0,budget-backing.length)];
    tasksForView=tasks.slice();
    partial=visible.length>budget;
    desired=new Set(tasks);
    recovery.update();
    for(let i=decoded.length-1;i>=0;i--)if(!desired.has(decoded[i].cell))decoded.splice(i,1)[0].bitmap.close?.();
    for(const [cell,controller] of pending)if(!desired.has(cell)){controller.abort();pending.delete(cell);}
    for(const [cell,mesh] of loaded){
      // Three already frustum-culls each patch every frame. Keep sharp pixels
      // resident during turns, even between scheduling passes.
      mesh.visible=quality!=='hd'||levels.find(l=>l.index===cell.index).width<=8192;
    }
    const levelName=String(level?.width||Math.min(work.width,levels.length?2048:8192));
    if(container.dataset.level!==levelName)container.dataset.level=levelName;
    progress();
    if(decoded.length&&!frame&&!fast&&!stressed)frame=requestAnimationFrame(upload);
    viewer.needsUpdate();
    pump();
  }
  function scheduleRefresh(){
    if(update||signal.aborted||paused)return;
    update=requestAnimationFrame(()=>{update=0;refresh();});
  }
  function measure(){
    const now=performance.now();
    if(moving&&lastFrame){
      const dt=now-lastFrame;
      pressure=Math.max(0,Math.min(6,pressure+(dt>23?1:dt<18?-1:0)));
      // Only scale down within one gesture. Oscillating the backing store
      // between two pixel ratios costs more than it saves on mobile GPUs.
      if(!stressed&&pressure>=3){stressed=true;scheduleRefresh();}
    }
    lastFrame=now;
  }
  function rest(){
    moving=fast=stressed=false;velocity=pressure=lastFrame=0;scheduleRefresh();
  }
  function changed(event){
    const now=performance.now(),position=viewer.getPosition(),{yaw,pitch}=position;
    velocity=shortestTurn(yaw,lastYaw);lastYaw=yaw;
    const delta=Math.hypot(velocity*Math.cos(pitch),pitch-lastPitch);lastPitch=pitch;
    const gyro=callbacks.isGyro();
    const turning=gyroTurning(gyro?position:null,now);
    if(callbacks.isSpinning()||(gyro&&!turning&&event.type!=='zoom-updated')){
      if(moving){clearTimeout(settle);rest();}
      else if(now-lastRefresh>180)scheduleRefresh();
      return;
    }
    const first=!moving;
    moving=true;
    if(first){lastFrame=0;probing?.abort();}
    fast=delta>.035;
    clearTimeout(settle);
    settle=setTimeout(rest,gyro?350:160);
    if(first||now-lastRefresh>(fast?130:85))scheduleRefresh();
  }
  viewer.addEventListener('render',measure);
  viewer.addEventListener('position-updated',changed);
  viewer.addEventListener('zoom-updated',changed);
  viewer.addEventListener('size-updated',refresh);
  network?.addEventListener('change',()=>{
    if(link.slow && network.downlink>=4 && network.rtt<180)armProbe();
    scheduleRefresh();
  },{signal});
  async function check(){
    if(signal.aborted)return;
    try{
      const result=await readMedia(info.private?'/api/admin/tiles/'+encodeURIComponent(work.id)+'?engine=sphere':'/api/panorama/'+encodeURIComponent(work.id),signal,r=>r.json(),{retries:0});
      const next=info.private?result:result.sphere;
      if(signal.aborted)return;
      if(next?.revision!==info.revision)return callbacks.removed();
      if(next.ready){info.ready=true;refresh();return;}
      if(next.state==='error')return callbacks.warning();
    }catch(e){if(signal.aborted)return;if(unavailable(e))return callbacks.removed();}
    poll=setTimeout(check,1600);
  }
  if(!info.ready && levels.length)poll=setTimeout(check,650);
  refresh();
  signal.addEventListener('abort',()=>{
    clearTimeout(probeTimer);probing?.abort();
    if(canWarm===idle){canWarm=null;cancelWarm();}
    clearTimeout(settle);cancelAnimationFrame(update);clearTimeout(poll);cancelAnimationFrame(frame);
    for(const c of pending.values())c.abort();
    for(const item of loaded.values())drop(item);
    for(const entry of decoded)entry.bitmap.close?.();
    loaded.clear();decoded.length=tasks.length=0;
    viewer.removeEventListener('render',measure);
    viewer.removeEventListener('position-updated',changed);
    viewer.removeEventListener('zoom-updated',changed);
    viewer.removeEventListener('size-updated',refresh);
  },{once:true});
  return {dismiss:recovery.dismiss,retry(){
    recovery.retry();
    if(!info.ready&&levels.length){clearTimeout(poll);check();}
    else refresh();
  },quality(value){if(quality!==value){quality=value;probing?.abort();refresh();}},pause(value){
    if(paused===value)return;
    paused=value;
    recovery.update();
    if(value){if(!info.private)cancelWarm();probing?.abort();for(const c of pending.values())c.abort();pending.clear();}
    if(!value){refresh();if(!frame)frame=requestAnimationFrame(upload);}
  }};
}

export async function sphere({container,work,config,signal,callbacks,yaw,pitch,hfov,reuse,early}){
  const info={...config.sphere};
  const image=await decode(await (info.private
    ? readMedia(mediaRoot(work,info)+'base.webp',signal,r=>r.blob())
    : baseBlob(work.id,info.revision,false,!!info.levels.length,early)));
  signal.throwIfAborted();
  callbacks.switching?.();
  const viewer=reuse?.take() || new Viewer({container,adapter:[ProtectedBase,{shader:false,resolution:128,useXmpData:false}],
    plugins:window.DeviceOrientationEvent&&window.isSecureContext?[GyroscopePlugin]:[],
    navbar:false,keyboard:false,mousewheel:true,touchmoveTwoFingers:false,moveInertia:.62,
    minFov:18,maxFov:110,defaultYaw:yaw*rad,defaultPitch:pitch*rad,canvasBackground:'#101513',
    rendererParameters:{antialias:false,alpha:false,powerPreference:'high-performance'}});
  const gl=viewer.renderer.renderer;
  const gyro=viewer.getPlugin(GyroscopePlugin);
  const size=viewer.state.size;
  if(!reuse)gl.setPixelRatio(pixelBudget(size.width,size.height,devicePixelRatio,compact,false));
  else viewer.autoSize();
  let sensorTimer;
  function clearSensorCheck(){
    clearTimeout(sensorTimer);
    window.removeEventListener('deviceorientation',sample);
  }
  function sample(event){
    if(Number.isFinite(event.alpha))clearSensorCheck();
  }
  function onGyro(){
    clearSensorCheck();
    const enabled=gyro.isEnabled();
    callbacks.gyro(enabled);
    // Permission alone does not mean the device actually supplies readings.
    if(enabled && typeof DeviceOrientationEvent.requestPermission==='function'){
      window.addEventListener('deviceorientation',sample);
      sensorTimer=setTimeout(()=>{
        clearSensorCheck();
        if(signal.aborted || !gyro.isEnabled())return;
        gyro.stop();
        callbacks.noOrientation?.();
      },3000);
    }
  }
  gyro?.addEventListener('gyroscope-updated',onGyro);
  container.dataset.motion='idle';
  let auto=0,last=0,animating=false,paused=false,mode='',lens,elapsed=0,path,slowFrames=0;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  function setMode(value){
    mode=value;animating=!!value;
    container.dataset.motion=value||'idle';
    callbacks.spin(value==='spin');callbacks.motion?.(value);
  }
  function normal(){
    if(!lens)return;
    lens.dispose();lens=null;
    delete container.dataset.planet;
    callbacks.planet?.(false);
  }
  function stop(){
    if(!mode&&!lens&&!auto)return;
    cancelAnimationFrame(auto);auto=last=elapsed=0;
    normal();setMode('');
  }
  function tick(t){
    auto=0;
    if(!mode||!container.isConnected||signal.aborted||document.hidden||paused)return;
    // Skip a stuttering fly-in on a struggling GPU. A deliberate manual
    // switch to planet mode remains available.
    if(mode==='intro'&&last){
      slowFrames=t-last>100?slowFrames+1:Math.max(0,slowFrames-1);
      if(slowFrames>=6)return stop();
    }
    const dt=last?Math.min(.08,(t-last)/1000):0;
    last=t;elapsed+=dt;
    if(mode==='intro'){
      const progress=Math.min(1,elapsed/4.6);
      lens.draw(progress);
      if(progress===1){normal();setMode('tour');elapsed=0;}
    }else if(mode==='tour'){
      const p=path(elapsed);
      viewer.rotate({yaw:p.yaw*rad,pitch:p.pitch*rad});
      const next=zoom(p.hfov);
      if(Math.abs(viewer.getZoomLevel()-next)>.06)viewer.zoom(next);
    }else if(mode==='spin'){
      const p=viewer.getPosition();
      viewer.rotate({yaw:p.yaw+dt*.033,pitch:p.pitch});
    }
    if(mode&&mode!=='planet')auto=requestAnimationFrame(tick);
  }
  function resume(){
    last=0;
    if(!auto&&mode&&mode!=='planet'&&!paused&&!document.hidden)auto=requestAnimationFrame(tick);
  }
  const project=()=>{if(mode==='planet')lens.draw(0,true);};
  function start(value,stops=config.tour||[],startView){
    stop();gyro?.stop();viewer.stopAnimation();slowFrames=0;
    if(value==='intro'||value==='tour'){
      const origin=startView||{yaw,pitch,hfov};
      viewer.rotate({yaw:origin.yaw*rad,pitch:origin.pitch*rad});viewer.zoom(zoom(origin.hfov));
      path=route(origin,stops);
    }
    if(value==='planet'||value==='intro'){
      lens=planetLens(viewer);
      if(!lens)return;
      container.dataset.planet='true';callbacks.planet?.(true);
      lens.draw(0,value==='planet');
    }
    setMode(value);resume();
  }
  function interrupt(){if(mode!=='planet'&&mode)stop();}
  document.addEventListener('visibilitychange',resume,{signal});
  reduced.addEventListener('change',()=>{if(reduced.matches)stop();},{signal});
  const events=['position-updated','zoom-updated','size-updated'];
  for(const e of events)viewer.addEventListener(e,project);
  let transferred=false;
  function destroy(){
    stop();
    for(const e of events)viewer.removeEventListener(e,project);
    clearSensorCheck();
    gyro?.removeEventListener('gyroscope-updated',onGyro);
    if(transferred)return;
    viewer.destroy();
    gl.forceContextLoss();
  }
  const zoom=f=>viewer.dataHelper.fovToZoomLevel(viewer.dataHelper.hFovToVFov(Math.max(26,Math.min(120,f))));
  let atStartZoom;
  // Fullscreen can change height after setPanorama has picked a vertical
  // field of view. Refit the authored horizontal framing until the visitor
  // zooms, otherwise edge hotspots jump out of view on portrait screens.
  const reframe=()=>{
    if(atStartZoom===undefined||Math.abs(viewer.getZoomLevel()-atStartZoom)>1)return;
    viewer.zoom(zoom(hfov));
    atStartZoom=viewer.getZoomLevel();
  };
  let owned=false;
  try{
    const transition=reuse&&!matchMedia('(prefers-reduced-motion: reduce)').matches
      ? {effect:'fade',speed:compact?115:150,rotation:false}:false;
    // Supplying a zoom during a PSV fade enforces a 500 ms camera animation.
    // Set it independently so identical viewpoints can crossfade immediately.
    if(transition)viewer.zoom(zoom(hfov));
    await viewer.setPanorama({image},{transition,showLoader:false,...(transition?{}:{zoom:zoom(hfov)}),position:{yaw:yaw*rad,pitch:pitch*rad}});
    signal.throwIfAborted();
    atStartZoom=viewer.getZoomLevel();
    reframe();
    viewer.addEventListener('size-updated',reframe);
    signal.addEventListener('abort',()=>viewer.removeEventListener('size-updated',reframe),{once:true});
    const tiles=stream(viewer,container,work,info,signal,{...callbacks,inFlight:()=>!!lens,isSpinning:()=>animating,isGyro:()=>gyro?.isEnabled()});
    const pause=tiles.pause;
    tiles.pause=value=>{paused=value;pause(value);if(!value)resume();};
    signal.addEventListener('abort',destroy,{once:true});owned=true;
    for(const e of ['pointerdown','wheel','keydown'])container.addEventListener(e,interrupt,{signal,passive:true,capture:true});
    if(gyro&&!info.private){
      // Mobile browsers may defer their first sensor sample until fullscreen settles.
      if(navigator.maxTouchPoints>0)callbacks.gyro(false);
      else gyro.isSupported().then(ok=>{if(ok&&!signal.aborted)callbacks.gyro(false);}).catch(()=>{});
    }
    let points=[];
    const markers=hotspotLayer(info.private?container:container.parentElement,signal,callbacks.navigate,callbacks.crowded);
    function setHotspots(items){
      points=items.map(p=>viewer.dataHelper.sphericalCoordsToVector3({yaw:p.yaw*rad,pitch:p.pitch*rad}));
      markers.set(items);
      viewer.needsUpdate();
    }
    setHotspots(config.hotspots||[config.hotspot].filter(Boolean));
    if(points.length||info.private){
      // Keep the projected coordinates just outside the viewport for edge
      // hysteresis. Never project a destination behind the camera.
      const place=()=>markers.place(points.map(point=>point.dot(viewer.state.direction)>0
        ?viewer.dataHelper.vector3ToViewerCoords(point):null),viewer.state.size,!!gyro?.isEnabled());
      viewer.addEventListener('render',place);
      signal.addEventListener('abort',()=>viewer.removeEventListener('render',place),{once:true});
      place();
    }
    container.dataset.engine='sphere';
    return {tiles,stop,setHotspots,
    tour(stops,startView){start('tour',stops,startView);},
    planet(){if(mode==='planet')stop();else start('planet');},
    intro(){start('intro');},
    rotate(){if(mode==='spin')stop();else start('spin');},
    async gyro(){
      if(gyro.isEnabled()){gyro.stop();return false;}
      // Keep permission requests on the user gesture on iOS. Never start a stale
      // scene or turn the sensor on after the user has already seen a timeout.
      if(typeof DeviceOrientationEvent.requestPermission!=='function'){
        let timer;
        try{
          const available=await Promise.race([gyro.isSupported(),new Promise(resolve=>{
            timer=setTimeout(()=>resolve(false),3000);
          })]);
          if(!available || signal.aborted)throw Error('no-orientation');
        }finally{clearTimeout(timer);}
      }
      stop();
      await gyro.start();
      return gyro.isEnabled();
    },
    // Transfer the live context exactly once. A cancelled navigation still owns
    // the context until the next scene has decoded its protected base.
    release(){
      stop();gyro?.stop();viewer.stopAnimation();
      transferred=true;
      return {container,take(){
        if(!transferred)throw Error('Expired panorama session');
        transferred=false;
        return viewer;
      },dispose(){
        if(transferred){transferred=false;destroy();}
      }};
    },
    getYaw:()=>shortestTurn(viewer.getPosition().yaw,0)/rad,
    getPitch:()=>viewer.getPosition().pitch/rad,
    getRenderer:()=>({getCanvas:()=>gl.domElement}),
    getHfov:()=>viewer.state.hFov,setHfov:f=>{interrupt();viewer.zoom(zoom(f));},
    lookAt(p,y,f){stop();gyro?.stop();viewer.rotate({yaw:y*rad,pitch:p*rad});viewer.zoom(zoom(f));},
    resize:()=>viewer.autoSize(),isLoaded:()=>true,destroy(){/* owned by the request signal */},
    turn(x,y){interrupt();const p=viewer.getPosition();viewer.rotate({yaw:p.yaw+x*rad,pitch:p.pitch+y*rad});}};
  }catch(error){if(!owned)destroy();throw error;}
}
