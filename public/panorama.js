import { readMedia, tileStream, unavailable } from './panorama-stream.js';

export function mountPanorama(stage, work, poster, initialConfig, onReady, bases) {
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
  let instance, request, timer, probe, fade, generation=0, ready=false, stream, paused=false;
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
    stream=null;
    request?.abort();
    instance?.destroy();
    instance=null;
    canvas.replaceChildren();
  }
  async function load(simple=false, refresh=false){
    stop();
    const ticket=generation;
    let degraded=false;
    function detailWarning(){
      if(!ready || !degraded || ticket!==generation)return;
      hint.hidden=true;
      status.classList.add('detail-warning');
      status.hidden=false;
      status.replaceChildren(node('span','','部分高清细节未加载'),button('重试',()=>load(false,true)),
        button('关闭',()=>{status.hidden=true;}));
    }
    status.classList.remove('detail-warning');
    ready=false;
    poster.hidden=false;
    canvas.style.pointerEvents='none';
    hint.hidden=true;
    actions.forEach(b=>b.disabled=true);
    controls.hidden=false;
    status.hidden=false;
    const progress=node('span','',simple?'正在切换至普通模式…':'正在加载全景…');
    status.replaceChildren(progress);
    canvas.tabIndex=0;
    request=new AbortController();
    let multi=false;
    function failed(error){
      if(ticket!==generation)return;
      // A transient network failure must not strand the visitor on a poster.
      // A withdrawn / replaced work must not be replayed from memory.
      const denied=unavailable(error);
      if(multi && !simple && !denied){
        load(true);
        return;
      }
      stop();
      ready=false;
      poster.hidden=denied;
      hint.hidden=true;
      actions.forEach(b=>b.disabled=true);
      controls.hidden=status.hidden=false;
      status.classList.remove('detail-warning');
      status.replaceChildren(node('span','',denied?'作品已变更或不可用':simple?'交互全景不可用，已保留平面预览':'全景未能完整加载'),
        button('重新加载',()=>load(false,true)));
      if(!simple && !denied)status.append(button('普通模式',()=>load(true)));
    }
    timer=setTimeout(failed,30000);
    try {
      let config;
      let posterFrame;
      if(simple){
        // A protected card is already decoded on most visits. Reuse it as a
        // sphere rather than issuing another image request on a slow network.
        if(poster instanceof HTMLCanvasElement){
          try{poster.getContext('2d').getImageData(0,0,1,1);posterFrame=poster;}catch{}
        }else if(poster.naturalWidth){
          const frame=node('canvas','');
          frame.width=poster.naturalWidth;
          frame.height=poster.naturalHeight;
          const ctx=frame.getContext('2d');
          ctx.drawImage(poster,0,0);
          try{ctx.getImageData(0,0,1,1);posterFrame=frame;}catch{}
        }
        if(!posterFrame){
          // A late or unavailable card should not start an uncancellable XHR.
          const blob=await readMedia(work.preview,request.signal,r=>r.blob(),{timeout:4500,retries:0});
          if(ticket!==generation)return;
          posterFrame=new Image();
          posterFrame.src=URL.createObjectURL(blob);
          try{await posterFrame.decode();}
          finally{URL.revokeObjectURL(posterFrame.src);}
        }
        config={type:'equirectangular',panorama:work.preview};
      }else config=(!refresh && initialConfig) || await readMedia('/api/panorama/'+encodeURIComponent(work.id),
        request.signal,response=>response.json());
      if(ticket!==generation)return;
      if(config.multiRes){
        multi=true;
        clearTimeout(timer);
        timer=setTimeout(failed,9000);
        progress.textContent='正在准备六面全景…';
        const preloaded=await bases.get(work.id,config.baseRevision,request.signal);
        if(ticket!==generation)return;
        stream=tileStream({preloaded,signal:request.signal,onBaseError:failed,
          onProgress(count){if(ticket===generation)progress.textContent='全景基础画面 · '+count+' / 6';},
          onDetailError(){if(!degraded){degraded=true;detailWarning();}}});
        stream.pause(paused);
      }
      instance=window.pannellum.viewer(canvas,{...config, posterFrame, scheduleTiles:stream?.schedule, autoLoad:true,showControls:false,
        yaw,pitch,hfov,minHfov:40,maxHfov:120,mouseZoom:true,doubleClickZoom:false,
        backgroundColor:[1/255,2/255,3/255],compass:false});
      instance.on('error',()=>queueMicrotask(failed));
      function checkFrame(){
        if(ticket!==generation)return;
        if(stream && !stream.ready){
          probe=setTimeout(checkFrame,50);
          return;
        }
        clearTimeout(timer);
        requestAnimationFrame(()=>{
          if(ticket!==generation)return;
          canvas.style.pointerEvents='';
          ready=true;
          if(!simple)onReady?.();
          const surface=instance.getRenderer()?.getCanvas();
          if(surface)surface.addEventListener('webglcontextlost',failed,{once:true,signal:request.signal});
          poster.hidden=status.hidden=true;
          actions.forEach(b=>b.disabled=false);
          hint.hidden=false;
          if(simple){
            hint.hidden=true;
            status.classList.add('detail-warning');
            status.hidden=false;
            status.replaceChildren(node('span','','普通模式'),button('恢复高清',()=>load(false,true)),
              button('关闭',()=>{status.hidden=true;}));
          }
          detailWarning();
          fade=setTimeout(()=>{hint.hidden=true;},3200);
        });
      }
      // A multires renderer may initialize synchronously inside viewer().
      if(instance.isLoaded())checkFrame();
      else instance.on('load',checkFrame);
    }catch(error){failed(error);}
  }
  load();
  return {resize,get ready(){return ready;},pause(value){paused=value;stream?.pause(value);},destroy(){
    life.abort();
    dimensions.disconnect();
    leave();
    for(const sibling of dialog.children)sibling.inert=false;
    stop();
  }};
}
