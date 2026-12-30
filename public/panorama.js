import { readMedia, tileStream, unavailable } from './panorama-stream.js';
import { movedPast } from './panorama-hotspots.js';

let engine,compat,preferred='auto';
function classicRenderer(){
  if(window.pannellum)return Promise.resolve();
  if(!compat)compat=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src='/vendor/pannellum/portfolio.js';
    script.onload=resolve;
    script.onerror=()=>{compat=null;script.remove();reject(Error('兼容播放器加载失败'));};
    document.head.append(script);
  });
  return compat;
}
const classic=new URLSearchParams(location.search).get('viewer')==='classic';
export function preloadScenes(scenes){if(!classic)engine?.preload(scenes,preferred);}
export function clearScenes(){engine?.clearBases();}
export function mountPanorama(stage, work, poster, initialConfig, onReady, bases, navigate, reuse, back) {
  const life = new AbortController();
  const on = (node, event, fn, opts={}) => node.addEventListener(event, fn, {...opts,signal:life.signal});
  const node = (tag, cls, label='') => {
    const element = document.createElement(tag);
    element.className = cls;
    element.textContent = label;
    return element;
  };
  let transferred=false;
  let switching,finish;
  function settled(){
    finish?.();
    switching=finish=null;
  }
  const canvas = reuse?.container || node('div','panorama-player');
  life.signal.addEventListener('abort',()=>reuse?.dispose(),{once:true});
  canvas.tabIndex = 0;
  canvas.setAttribute('role','group');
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
    if(ready)wake();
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
  let idle,sceneItems=[],toolsOpen=false;
  const tools=node('div','pano-tools');
  const sceneList=node('div','pano-scenes');
  const extra=button('更多',()=>{toolsOpen=!toolsOpen;showTools();});
  extra.setAttribute('aria-label','全景选项');
  const spin=button('自动旋转',()=>instance.rotate());
  let motion='';
  const endMotion=button('跳过开场',()=>instance.stop());
  endMotion.hidden=true;endMotion.className='pano-stop';
  const planet=button('小行星',()=>instance.planet());
  const tour=button('开始巡游',()=>motion==='tour'||motion==='intro'?instance.stop():instance.tour());
  const replay=button('重播开场',()=>{toolsOpen=false;showTools();instance.intro();});
  function motionChanged(value){
    motion=value;
    const active=value==='intro'||value==='tour';
    tour.setAttribute('aria-pressed',String(active));
    tour.textContent=active?'停止巡游':'开始巡游';
    endMotion.hidden=!active;
    tour.hidden=compact.matches && active;
    endMotion.textContent=value==='intro'?'跳过开场':'停止巡游';
    planet.setAttribute('aria-pressed',String(value==='planet'));
    planet.textContent=value==='planet'?'普通视角':'小行星';
    if(value)hint.hidden=true;
    if(!value||value==='tour')wake();
  }
  const sensorMessage=node('span','pano-sensor-message');
  sensorMessage.setAttribute('role','status');
  sensorMessage.hidden=true;
  function showSensorMessage(denied=false){
    sensorMessage.textContent=denied?'请允许浏览器读取设备方向，再试一次。':'未收到方向数据，可拖动画面或稍后重试。';
    sensorMessage.hidden=false;
    if(toolsOpen)tools.scrollTop=tools.scrollHeight;
  }
  const gyro=button('陀螺仪',async()=>{
    if(!instance || gyro.getAttribute('aria-busy')==='true')return;
    const ticket=generation;
    sensorMessage.hidden=true;
    gyro.setAttribute('aria-busy','true');
    try{
      const enabled=await instance.gyro();
      if(ticket===generation)gyro.setAttribute('aria-pressed',String(enabled));
    }catch(error){
      if(ticket!==generation)return;
      showSensorMessage(error?.message!=='no-orientation');
    }finally{
      if(ticket===generation)gyro.removeAttribute('aria-busy');
    }
  });
  const quality=node('select','pano-quality');
  quality.setAttribute('aria-label','画质');
  for(const [value,title] of [['auto','自动'],['hd','高清'],['ultra','超高清']])quality.add(new Option(title,value));
  quality.value=preferred;
  quality.onchange=()=>{preferred=quality.value;instance?.tiles?.quality(preferred);};
  const detail=node('span','pano-detail');
  const retryDetail=button('重试高清',null);
  retryDetail.hidden=true;
  const backButton=button('返回上一场景',()=>navigate(back,true));
  backButton.className='pano-back';
  backButton.hidden=!back;
  const scenes=button('场景',()=>{sceneList.hidden=!sceneList.hidden;scenes.setAttribute('aria-expanded',String(!sceneList.hidden));});
  extra.hidden=tools.hidden=sceneList.hidden=gyro.hidden=scenes.hidden=true;
  controls.append(extra);
  tools.append(quality,planet,tour,replay,spin,gyro,scenes,sensorMessage);
  controls.append(endMotion);
  const compact=matchMedia('(max-width:700px), (max-height:540px) and (orientation:landscape)');
  function arrangeControls(){
    const small=compact.matches && !extra.hidden;
    if(small){
      tools.append(...actions);
      fullscreen.after(tour);
    }else{
      controls.prepend(...actions);
      replay.before(tour);
    }
    tour.hidden=small && !endMotion.hidden;
    controls.classList.toggle('compact',small);
  }
  on(compact,'change',arrangeControls);
  stage.append(tools,sceneList,backButton,detail);
  // The retry button or a larger system font may wrap either toolbar.
  // Keep the scene strip above the actual rows, including safe-area padding.
  const toolbarSize=new ResizeObserver(()=>{
    const bottom=Math.max(44,controls.offsetHeight)+12;
    tools.style.setProperty('--controls-offset',bottom+'px');
    sceneList.style.setProperty('--tools-offset',(bottom+Math.max(44,tools.offsetHeight)+10)+'px');
  });
  toolbarSize.observe(controls);toolbarSize.observe(tools);
  life.signal.addEventListener('abort',()=>toolbarSize.disconnect(),{once:true});
  on(tools,'click',e=>{
    if(compact.matches && e.target===actions[2]){
      toolsOpen=false;showTools();extra.focus({preventScroll:true});
    }
  });
  function showTools(){
    detail.hidden=tools.hidden=!toolsOpen;extra.setAttribute('aria-expanded',String(toolsOpen));
    if(!toolsOpen){sceneList.hidden=true;scenes.setAttribute('aria-expanded','false');}
  }
  function updateScenes(items){
    sceneItems=items||[];
    scenes.hidden=!sceneItems.length;
    sceneList.replaceChildren();
    for(const item of sceneItems){
      const link=button('',()=>navigate(item.id));
      const image=node('img');image.alt='';image.loading='lazy';image.src=item.preview;
      link.append(image,node('span','',item.title));sceneList.append(link);
    }
  }
  const wake=()=>{
    if(!ready)return;
    clearTimeout(idle);controls.hidden=false;
    idle=setTimeout(()=>{
      if(!toolsOpen && !controls.querySelector(':focus-visible') && (full()||motion==='tour'))controls.hidden=true;
    },3200);
  };
  on(stage,'pointermove',event=>{if(event.pointerType!=='touch')wake();});
  // Keep controls asleep during touch drags to avoid a layout and repaint on
  // the first moving frame. A deliberate tap still wakes them on pointerup.
  on(stage,'pointerdown',event=>{
    if(event.pointerType!=='touch'||!controls.hidden||!canvas.contains(event.target))wake();
  });
  on(stage,'keydown',wake);
  on(canvas,'keydown',e=>{
    if(!instance?.turn)return;
    const delta={ArrowLeft:[-5,0],ArrowRight:[5,0],ArrowUp:[0,5],ArrowDown:[0,-5]}[e.key];
    if(delta){e.preventDefault();instance.turn(...delta);}
  });
  let start, tap, single;
  on(canvas,'pointerdown',event=>{
    const wasHidden=controls.hidden;
    clearTimeout(single);
    toolsOpen=false;showTools();
    start=event.isPrimary&&event.button===0?{id:event.pointerId,x:event.clientX,y:event.clientY,wasHidden}:null;
    if(!start)tap=null;
    hint.hidden=true;
  });
  on(canvas,'pointermove',event=>{
    if(start?.id===event.pointerId&&movedPast(start,event,8))start=tap=null;
  });
  on(canvas,'pointercancel',()=>{start=tap=null;clearTimeout(single);});
  on(canvas,'pointerleave',()=>{if(start)start=tap=null;});
  on(canvas,'pointerup',event=>{
    const down=start;
    start=null;
    if(!ready||down?.id!==event.pointerId||movedPast(down,event,8)){tap=null;return;}
    clearTimeout(single);
    if(tap && performance.now()-tap.time<310 && Math.hypot(event.clientX-tap.x,event.clientY-tap.y)<35){
      tap=null;
      instance.setHfov(instance.getHfov()<hfov-1?hfov:Math.max(40,hfov*.6),0);
    }else{
      tap={x:event.clientX,y:event.clientY,time:performance.now()};
      const hide=!down.wasHidden;
      single=setTimeout(()=>{if(!toolsOpen){if(hide)controls.hidden=true;else wake();}},315);
    }
  });
  function stopTimers(){
    clearTimeout(idle);clearTimeout(timer); clearTimeout(probe); clearTimeout(fade); clearTimeout(single);
  }
  function stop(){
    settled();
    generation++;
    start=tap=null;
    stopTimers();
    stream=null;
    request?.abort();
    instance?.destroy();
    instance=null;
    if(!transferred&&!reuse)canvas.replaceChildren();
    delete canvas.dataset.engine;delete canvas.dataset.tiles;delete canvas.dataset.level;
    sensorMessage.hidden=true;
    gyro.removeAttribute('aria-busy');
    toolsOpen=false;showTools();extra.hidden=gyro.hidden=true;arrangeControls();
    retryDetail.hidden=true;
  }
  async function load(simple=false, refresh=false, legacy=classic){
    stop();
    const ticket=generation;
    let degraded=false,dismissed=false;
    function retryTiles(){
      if(ticket!==generation)return;
      recovered();
      stream.retry();
    }
    retryDetail.onclick=retryTiles;
    function recovered(){
      if(ticket!==generation||!degraded)return;
      degraded=false;
      retryDetail.hidden=true;
      if(ready)status.hidden=true;
    }
    function warning(silent=false){
      if(degraded)return;
      dismissed=silent;
      degraded=true;
      detailWarning();
    }
    function showRetry(){
      status.hidden=true;
      (instance?.tiles?tools:controls).append(retryDetail);
      retryDetail.hidden=false;
    }
    function detailWarning(){
      if(!ready || !degraded || ticket!==generation)return;
      if(dismissed)return showRetry();
      hint.hidden=true;
      status.classList.add('detail-warning');
      status.hidden=false;
      status.replaceChildren(node('span','','部分高清细节加载失败'),button('重试',retryTiles),
        button('关闭',()=>{
          dismissed=true;
          stream.dismiss();
          showRetry();
        }));
    }
    status.classList.remove('detail-warning');
    ready=false;
    if(!poster.isConnected)canvas.after(poster);
    poster.hidden=!!reuse;
    canvas.style.pointerEvents='none';
    hint.hidden=true;
    actions.forEach(b=>b.disabled=true);
    controls.hidden=false;
    status.hidden=false;
    const progress=node('span','',simple?'正在切换到普通模式…':'正在加载全景…');
    status.replaceChildren(progress);
    canvas.tabIndex=0;
    request=new AbortController();
    let multi=false;
    if(reuse){
      status.hidden=true;
      probe=setTimeout(()=>{if(!ready&&ticket===generation)status.hidden=false;},650);
    }
    function failed(error){
      if(ticket!==generation)return;
      // A transient network failure must not strand the visitor on a poster.
      // A withdrawn / replaced work must not be replayed from memory.
      if(reuse){reuse.dispose();reuse=null;}
      const denied=unavailable(error);
      if(multi && !simple && !denied){
        load(true);
        return;
      }
      stop();
      ready=false;
      poster.hidden=denied;
      if(denied){poster.remove();engine?.clearBases();}
      hint.hidden=true;
      actions.forEach(b=>b.disabled=true);
      controls.hidden=status.hidden=false;
      status.classList.remove('detail-warning');
      status.replaceChildren(node('span','',denied?'作品已变更或不可用':simple?'暂时只能查看全景预览图':'全景加载不完整'),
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
      const useSphere=!simple&&!legacy&&config.sphere;
      if(useSphere){
        try{
          // Fetch once in parallel with the cold renderer. Subsequent opens
          // must consult its revision-keyed in-memory pool first.
          let early;
          if(!engine&&config.sphere.levels.length){
            const url='/panorama/'+encodeURIComponent(work.id)+'/hd/'+config.sphere.revision+'/base.webp';
            early={start:performance.now(),result:readMedia(url,request.signal,r=>r.blob())
              .then(blob=>({blob}),error=>({error}))};
          }
          engine=await import('/vendor/sphere.js');
          if(ticket!==generation)return;
          const player=await engine.sphere({container:canvas,work,config,signal:request.signal,yaw,pitch,hfov,reuse,early,callbacks:{
            motion:motionChanged,
            switching(){switching=new Promise(resolve=>{finish=resolve;});},
            quality:preferred,
            progress(text){detail.textContent=text;},
            removed(){failed({status:404});},
            warning,recovered,
            spin(value){spin.setAttribute('aria-pressed',String(value));spin.textContent=value?'停止旋转':'自动旋转';},
            noOrientation(){if(ticket===generation)showSensorMessage();},
            gyro(enabled){if(ticket!==generation)return;gyro.hidden=false;gyro.setAttribute('aria-pressed',String(enabled));},
            navigate
          }});
          if(ticket!==generation)return;
          reuse=null;instance=player;
          stream=player.tiles;
          stream.pause(paused);stream.quality(quality.value);
          extra.hidden=false;arrangeControls();
          quality.hidden=!config.sphere.levels.length;
          sync();
        }catch(error){
          if(ticket!==generation)return;
          if(unavailable(error))return failed(error);
          if(reuse){reuse.dispose();reuse=null;}
          console.warn('高清播放器暂时不可用，改用兼容模式。',error);
          return load(false,true,true);
        }
      }else if(config.multiRes){
        multi=true;
        clearTimeout(timer);
        timer=setTimeout(failed,9000);
        progress.textContent='正在加载全景…';
        const preloaded=await bases.get(work.id,config.baseRevision,request.signal);
        if(ticket!==generation)return;
        stream=tileStream({preloaded,signal:request.signal,onBaseError:failed,
          onProgress(count){if(ticket===generation)progress.textContent='正在加载全景 · '+count+' / 6';},
          onDetailError:warning,onRecovered:recovered,redraw:()=>instance?.setUpdate(false)});
        stream.pause(paused);
      }
      if(!useSphere){
        await classicRenderer();
        if(ticket!==generation)return;
        canvas.dataset.engine='pannellum';
        sync();
      }
      if(!useSphere)instance=window.pannellum.viewer(canvas,{...config, posterFrame, scheduleTiles:stream?.schedule, autoLoad:true,showControls:false,
        yaw,pitch,hfov,minHfov:40,maxHfov:120,mouseZoom:true,doubleClickZoom:false,
        backgroundColor:[1/255,2/255,3/255],compass:false});
      if(!useSphere)instance.on('error',()=>queueMicrotask(failed));
      function checkFrame(){
        if(ticket!==generation)return;
        if(!useSphere && stream && !stream.ready){
          probe=setTimeout(checkFrame,50);
          return;
        }
        clearTimeout(timer);
        requestAnimationFrame(()=>{
          if(ticket!==generation)return;
          canvas.style.pointerEvents='';
          ready=true;
          settled();
          if(!simple)onReady?.();
          const surface=instance.getRenderer()?.getCanvas();
          if(surface)surface.addEventListener('webglcontextlost',failed,{once:true,signal:request.signal});
          poster.hidden=status.hidden=true;
          wake();
          actions.forEach(b=>b.disabled=false);
          hint.hidden=false;
          if(simple){
            hint.hidden=true;
            status.classList.add('detail-warning');
            status.hidden=false;
            status.replaceChildren(node('span','','普通模式'),button('恢复高清',()=>load(false,true)),
              button('关闭',()=>{status.hidden=true;}));
          }
          if(useSphere&&!refresh&&!back&&!navigator.connection?.saveData &&
             !matchMedia('(prefers-reduced-motion: reduce)').matches &&
             !(navigator.deviceMemory<=2||navigator.hardwareConcurrency<=2)){
            const key='intro:'+work.id+':'+config.sphere.revision;
            let seen=false;
            try{seen=!!sessionStorage.getItem(key);sessionStorage.setItem(key,'1');}catch{}
            if(!seen)instance.intro();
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
  return {resize,updateScenes,get sphere(){return !!instance?.tiles;},get switching(){return switching;},
    // Before the decoder has claimed the previous viewer, forward its lease
    // directly. Aborting this load must not dispose that viewer.
    release(){
      if(reuse&&!switching){
        const pending=reuse;
        reuse=null;transferred=true;
        return pending;
      }
      if(!ready||!instance?.release)return null;
      transferred=true;return instance.release();
    },get ready(){return ready;},pause(value){paused=value;stream?.pause(value);},destroy(keepFull=false){
    life.abort();
    dimensions.disconnect();
    if(!keepFull){leave();for(const sibling of dialog.children)sibling.inert=false;}
    stop();
  }};
}
