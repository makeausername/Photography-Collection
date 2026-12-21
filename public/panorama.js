// The multires "load" event means WebGL is initialized, not that a tile was drawn.
const rad = Math.PI / 180;
function painted(view) {
  const renderer = view.getRenderer();
  const canvas = renderer.getCanvas();
  const gl = canvas.getContext('experimental-webgl');
  if (!gl || gl.isContextLost() || !canvas.width || !canvas.height) return false;
  renderer.render(view.getPitch()*rad, view.getYaw()*rad, view.getHfov()*rad, {});
  const pixel = new Uint8Array(4);
  return [[.5,.5],[.1,.5],[.9,.5],[.5,.1],[.5,.9]].every(([x,y]) => {
    gl.readPixels(Math.floor(canvas.width*x), Math.floor(canvas.height*y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return pixel[3] && (pixel[0] !== 1 || pixel[1] !== 2 || pixel[2] !== 3);
  });
}

export function mountPanorama(stage, work, poster) {
  const life = new AbortController();
  const on = (node, event, fn, opts={}) => node.addEventListener(event, fn, {...opts,signal:life.signal});
  const node = (tag, cls, label='') => {
    const element = document.createElement(tag);
    element.className = cls;
    element.textContent = label;
    return element;
  };
  const canvas = node('div','panorama-player');
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label','全景画面，方向键环顾，双击缩放');
  const status = node('div','pano-status');
  status.setAttribute('role','status');
  const hint = node('span','pano-hint','拖动环顾 · 双击或双指缩放');
  const controls = node('div','pano-controls');
  poster.classList.add('pano-poster');
  poster.loading='eager';
  stage.append(canvas,poster,status,hint,controls);
  let instance, request, timer, probe, fade, generation=0, ready=false, observer;
  const {yaw=0,pitch=0,hfov=stage.clientWidth<stage.clientHeight?78:100}=work;
  const resize=()=>instance?.resize();
  const dimensions = new ResizeObserver(resize);
  dimensions.observe(stage);
  const button=(label,fn)=>{
    const b=node('button','',label);
    b.type='button';
    b.onclick=fn;
    return b;
  };
  const dialog=stage.closest('dialog');
  const full=()=>document.fullscreenElement===stage || stage.classList.contains('window-full');
  function sync() {
    if(life.signal.aborted)return;
    fullscreen.textContent=full()?'退出全屏':'全屏';
    fullscreen.setAttribute('aria-pressed',String(full()));
    controls.hidden=false;
    for(const sibling of dialog.children){
      if(sibling!==stage && sibling.id!=='toast')sibling.inert=full();
    }
    requestAnimationFrame(resize);
  }
  function leave() {
    stage.classList.remove('window-full');
    if(document.fullscreenElement===stage)document.exitFullscreen().then(sync,sync);
    sync();
  }
  const fullscreen=button('全屏',async()=>{
    if(full()) return leave();
    try { await stage.requestFullscreen(); }
    catch { if(!life.signal.aborted) stage.classList.add('window-full'); }
    if(!life.signal.aborted) sync();
  });
  fullscreen.id='pano-fullscreen';
  on(document,'fullscreenchange',sync);
  on(document,'keydown',event=>{
    if(event.key==='Escape' && full()) {
      event.preventDefault();
      event.stopPropagation();
      leave();
    } else if(event.key==='Tab') controls.hidden=false;
  },{capture:true});
  const reset=()=>instance.lookAt(pitch,yaw,hfov,0);
  const actions=[button('放大',()=>instance.setHfov(instance.getHfov()-15,0)),
    button('缩小',()=>instance.setHfov(instance.getHfov()+15,0)),button('复位',reset)];
  controls.append(...actions,fullscreen);
  let start, tap, single;
  on(canvas,'pointerdown',event=>{
    start=event.isPrimary?[event.clientX,event.clientY]:null;
    hint.hidden=true;
  });
  on(canvas,'pointerup',event=>{
    if(!ready || !start || Math.hypot(event.clientX-start[0],event.clientY-start[1])>8) return;
    clearTimeout(single);
    if(tap && performance.now()-tap.time<310 && Math.hypot(event.clientX-tap.x,event.clientY-tap.y)<35){
      tap=null;
      instance.setHfov(instance.getHfov()<hfov-1?hfov:Math.max(40,hfov*.6),0);
    }else{
      tap={x:event.clientX,y:event.clientY,time:performance.now()};
      single=setTimeout(()=>{controls.hidden=!controls.hidden;},315);
    }
  });
  function stopTimers(){
    clearTimeout(timer); clearTimeout(probe); clearTimeout(fade); clearTimeout(single);
  }
  function stop(){
    generation++;
    start=tap=null;
    stopTimers();
    observer?.disconnect();
    request?.abort();
    instance?.destroy();
    instance=null;
    canvas.replaceChildren();
  }
  async function load(simple=false){
    stop();
    const ticket=generation;
    let degraded=false;
    function detailWarning(){
      if(!ready || !degraded || ticket!==generation)return;
      hint.hidden=true;
      status.classList.add('detail-warning');
      status.hidden=false;
      status.replaceChildren(node('span','','部分高清细节未加载'),button('重试',()=>load()),
        button('关闭',()=>{status.hidden=true;}));
    }
    status.classList.remove('detail-warning');
    ready=false;
    poster.hidden=false;
    hint.hidden=true;
    actions.forEach(b=>b.disabled=true);
    controls.hidden=false;
    status.hidden=false;
    status.replaceChildren(node('span','','正在加载全景…'));
    canvas.tabIndex=0;
    request=new AbortController();
    function failed(){
      if(ticket!==generation)return;
      stop();
      ready=false;
      poster.hidden=false;
      hint.hidden=true;
      actions.forEach(b=>b.disabled=true);
      controls.hidden=status.hidden=false;
      status.classList.remove('detail-warning');
      status.replaceChildren(node('span','',simple?'交互全景不可用，已保留平面预览':'全景未能完整加载'),
        button('重新加载',()=>load()));
      if(!simple)status.append(button('普通模式',()=>load(true)));
    }
    timer=setTimeout(failed,15000);
    try {
      let config;
      if(simple) config={type:'equirectangular',panorama:work.preview};
      else {
        const res=await fetch('/api/panorama/'+encodeURIComponent(work.id),{signal:request.signal});
        if(!res.ok)throw Error();
        config=await res.json();
      }
      if(ticket!==generation)return;
      if(config.multiRes && window.PerformanceObserver){
        const prefix=location.origin+'/panorama/'+encodeURIComponent(work.id)+'/';
        observer=new PerformanceObserver(list=>{
          const errors=list.getEntries().filter(entry=>entry.name.startsWith(prefix)&&entry.responseStatus>=400);
          if(errors.some(entry=>entry.name.startsWith(prefix+'1/')))return failed();
          if(errors.length&&!degraded){degraded=true;detailWarning();}
        });
        observer.observe({entryTypes:['resource']});
      }
      instance=window.pannellum.viewer(canvas,{...config, autoLoad:true,showControls:false,
        yaw,pitch,hfov,minHfov:40,maxHfov:120,mouseZoom:true,doubleClickZoom:false,
        backgroundColor:[1/255,2/255,3/255],compass:false});
      instance.on('error',()=>queueMicrotask(failed));
      function checkFrame(){
        if(ticket!==generation)return;
        try{
          if(config.multiRes && !painted(instance)){
            probe=setTimeout(checkFrame,160);
            return;
          }
        }catch{return failed();}
        clearTimeout(timer);
        requestAnimationFrame(()=>{
          if(ticket!==generation)return;
          ready=true;
          const surface=instance.getRenderer()?.getCanvas();
          if(surface)surface.addEventListener('webglcontextlost',failed,{once:true,signal:request.signal});
          poster.hidden=status.hidden=true;
          actions.forEach(b=>b.disabled=false);
          hint.hidden=false;
          detailWarning();
          fade=setTimeout(()=>{hint.hidden=true;},3200);
        });
      }
      // A multires renderer may initialize synchronously inside viewer().
      if(instance.isLoaded())checkFrame();
      else instance.on('load',checkFrame);
    }catch{failed();}
  }
  load();
  return {resize,destroy(){
    life.abort();
    dimensions.disconnect();
    leave();
    for(const sibling of dialog.children)sibling.inert=false;
    stop();
  }};
}
