// Retry only transient failures. Each attempt has a deadline, including the body.
export async function readMedia(url, signal, parse, {timeout=6500, priority='high', retries=1}={}) {
  for(let attempt=0;;attempt++){
    signal.throwIfAborted();
    const deadline=new AbortController();
    const abort=()=>deadline.abort();
    const timer=setTimeout(abort,timeout);
    signal.addEventListener('abort',abort,{once:true});
    let transient=true;
    try{
      const response=await fetch(url,{signal:deadline.signal,priority});
      if(!response.ok){
        transient=response.status>=500 || response.status===408;
        throw Object.assign(Error('HTTP '+response.status),{status:response.status});
      }
      return await parse(response);
    }catch(error){
      if(signal.aborted || !transient || attempt>=retries)throw error;
    }finally{
      clearTimeout(timer);
      signal.removeEventListener('abort',abort);
    }
  }
}

export const unavailable=error=>[401,403,404,409,410].includes(error?.status);

// Scoped to one work revision. A change of view or tier only suspends the
// deadline; forgetting it here would give each turn a fresh retry budget.
export function tileRecovery({signal,needed,paused,wake,warning,recovered}){
  const failed=new Map(),delays=[1500,4000,10000];
  let timer,deadline,notified=false,muted=false,probeAfter=0;
  const suspended=()=>paused()||globalThis.document?.hidden||globalThis.navigator?.onLine===false;
  const exhausted=state=>state?.count>delays.length;
  const due=state=>exhausted(state)?Math.max(probeAfter,state.at):state.at;
  function sync(){
    let next=Infinity,visible=false;
    for(const [cell,state] of failed){
      if(!needed(cell))continue;
      visible=true;
      if(state.at)next=Math.min(next,due(state));
    }
    if(!failed.size){muted=false;probeAfter=0;}
    if(notified!==visible){
      notified=visible;
      if(visible)warning(muted);else recovered?.();
    }
    if(signal.aborted||suspended())next=Infinity;
    if(next===deadline)return;
    clearTimeout(timer);
    deadline=next;
    if(Number.isFinite(next))timer=setTimeout(resume,Math.max(0,next-Date.now()));
  }
  function resume(online=false){
    if(signal.aborted||!failed.size)return;
    let changed=false;
    if(!suspended())for(const [cell,state] of failed){
      if(!state.transient||!needed(cell))continue;
      if(!state.at){changed=true;continue;}
      if(online===true||due(state)<=Date.now()){
        // After the normal rounds, let only one overdue tile test the
        // connection. A successful probe can unblock the other visible tiles.
        if(exhausted(state))probeAfter=Date.now()+10000;
        state.at=0;
        changed=true;
      }
    }
    // A timer may fire a fraction early, or while the tab is suspended.
    clearTimeout(timer);deadline=undefined;
    sync();
    if(changed)wake();
  }
  globalThis.addEventListener?.('online',()=>resume(true),{signal});
  globalThis.document?.addEventListener('visibilitychange',()=>resume(),{signal});
  signal.addEventListener('abort',()=>{clearTimeout(timer);failed.clear();},{once:true});
  return {
    blocked(cell){
      const state=failed.get(cell);
      return !!state&&(!!state.at||!needed(cell)||suspended());
    },
    retries:cell=>exhausted(failed.get(cell))?0:1,
    dismiss(){muted=true;},
    fail(cell,error){
      if(signal.aborted)return;
      const count=(failed.get(cell)?.count||0)+1;
      const transient=!error?.status||error.status===408||error.status>=500;
      const delay=delays[count-1]??Math.min(60000,10000*2**(count-delays.length-1));
      const at=transient?Date.now()+delay:Infinity;
      failed.set(cell,{count,at,transient});
      sync();
    },
    done(cell){
      const state=failed.get(cell);
      if(!state)return;
      failed.delete(cell);
      if(exhausted(state)){
        for(const [key,other] of failed){
          if(other.transient&&exhausted(other)&&needed(key))other.at=0;
        }
        wake();
      }
      sync();
    },
    update(){if(failed.size)sync();},
    retry(){
      failed.clear();sync();
    }
  };
}

// The six frames are concatenated WebPs in the same order as the server.
const sides='frlbud';
function basePath(id){return '/panorama/'+encodeURIComponent(id);}
export function unpackBases(id,buffer){
  const data=new DataView(buffer), faces=new Map();
  let offset=0;
  for(const side of sides){
    if(offset+20>buffer.byteLength || data.getUint32(offset)!==0x52494646 ||
       data.getUint32(offset+8)!==0x57454250)throw Error('无效的全景基础面');
    const length=data.getUint32(offset+4,true)+8;
    if(length<20 || length>1024*1024 || offset+length>buffer.byteLength)throw Error('全景基础面不完整');
    faces.set(basePath(id)+'/1/'+side+'/0/0.webp',
      new Blob([new Uint8Array(buffer,offset,length)],{type:'image/webp'}));
    offset+=length;
  }
  if(offset!==buffer.byteLength)throw Error('全景基础面数量不符');
  return faces;
}

// A viewer owns at most three sets of compressed bases. Revalidate publication
// and the revision before each switch. No decoded textures survive destruction.
export function baseCache(read=readMedia){
  const entries=new Map();
  let epoch=0;
  function stopExcept(id){
    epoch++;
    for(const [key,entry] of entries){
      if(key!==id && entry.job){
        entry.controller.abort();
        entries.delete(key);
      }
    }
  }
  async function get(id,revision,signal,warm=false){
    signal.throwIfAborted();
    if(!revision)return new Map();
    let entry=entries.get(id);
    if(entry?.revision!==revision){
      entry?.controller?.abort();
      entry={revision,faces:new Map()};
    }
    entries.delete(id);
    entries.set(id,entry);
    while(entries.size>3){
      const oldest=entries.keys().next().value;
      entries.get(oldest).controller?.abort();
      entries.delete(oldest);
    }
    // Preserve individual successes after a corrupt face or partial retry.
    if(!entry.faces.size && !entry.job){
      const controller=entry.controller=new AbortController();
      entry.job=read(basePath(id)+'/base?v='+encodeURIComponent(revision),controller.signal,
        async r=>unpackBases(id,await r.arrayBuffer()),
        {priority:warm?'low':'high',timeout:4500,retries:0})
        .then(faces=>{entry.faces=faces;})
        .catch(error=>{
          // Never fall back to stale content on a withdrawn or replaced work.
          if(unavailable(error))throw error;
          // Transient failures fall back to the original per-face endpoints.
        }).finally(()=>{entry.job=null;entry.controller=null;});
    }
    if(entry.job){
      const abort=()=>entry.controller?.abort();
      signal.addEventListener('abort',abort,{once:true});
      try{await entry.job;}finally{signal.removeEventListener('abort',abort);}
    }
    signal.throwIfAborted();
    return entry.faces;
  }
  return {
    get,stopExcept,
    async warm(items){
      const ticket=++epoch;
      for(const {id,revision} of items.slice(0,2)){
        if(ticket!==epoch || document.hidden)return;
        try{await get(id,revision,new AbortController().signal,true);}catch{break;}
      }
    },
    clear(){stopExcept();entries.clear();}
  };
}

async function decodeTile(response){
  const blob=response instanceof Blob?response:await response.blob();
  if(window.createImageBitmap)return createImageBitmap(blob);
  const image=new Image();
  image.src=URL.createObjectURL(blob);
  try{await image.decode();return image;}
  finally{URL.revokeObjectURL(image.src);}
}

// The renderer supplies stable nodes, ordered by level and angular distance.
// All six base textures stay resident. Detail is disposable and never blocks a turn.
export function tileStream({signal, onBaseError, onDetailError, onRecovered, redraw, onProgress, preloaded, read=readMedia}){
  const pending=new Map();
  let view=[];
  const recovery=tileRecovery({signal,needed:path=>view.some(n=>n.path===path),paused:()=>paused,
    warning:onDetailError,recovered:onRecovered,wake:()=>redraw?.()});
  let paused=false, complete=false, uploaded=0, baseFailure;
  const cancel=node=>{
    pending.get(node).abort();
    pending.delete(node);
  };
  signal.addEventListener('abort',()=>pending.forEach((_,node)=>cancel(node)),{once:true});
  async function load(node, upload){
    const controller=new AbortController();
    pending.set(node,controller);
    let bitmap;
    try{
      const url=node.path+'.webp';
      const base=node.level===1;
      let blob=base && preloaded?.get(url);
      if(blob){
        bitmap=await decodeTile(blob).catch(()=>null);
        if(!bitmap)preloaded.delete(url);
        if(controller.signal.aborted)return;
      }
      if(!bitmap){
        const parse=base && preloaded ? async response=>{
          blob=await response.blob();
          return decodeTile(blob);
        } : decodeTile;
        bitmap=await read(url,controller.signal,parse,
          {priority:base?'high':'low',timeout:base?3600:9000,retries:recovery.retries(node.path)});
      }
      if(controller.signal.aborted)return;
      upload(node,bitmap);
      recovery.done(node.path);
      if(base){
        if(blob)preloaded.set(url,blob);
        onProgress?.(++uploaded);
      }
    }catch(error){
      if(controller.signal.aborted)return;
      node.textureLoaded=1;
      if(node.level===1){
        if(unavailable(error))onBaseError(error);
        else baseFailure=error;
      }else if(unavailable(error))onBaseError(error);
      else recovery.fail(node.path,error);
    }finally{
      bitmap?.close?.();
      if(pending.get(node)===controller)pending.delete(node);
      // Keep successful siblings for a targeted retry before switching modes.
      if(baseFailure && !signal.aborted && !pending.size && !paused)onBaseError(baseFailure);
    }
  }
  return {
    get ready(){return complete;},
    dismiss:recovery.dismiss,
    retry(){recovery.retry();redraw?.();},
    pause(value){
      paused=value;
      recovery.update();
      if(!paused && baseFailure && !signal.aborted)onBaseError(baseFailure);
      if(paused)pending.forEach((_,node)=>cancel(node));
      else redraw?.();
    },
    schedule(nodes,upload){
      if(signal.aborted || paused)return;
      view=nodes;
      recovery.update();
      complete=nodes.length>=6 && nodes.slice(0,6).every(n=>n.level===1 && n.textureLoaded===2);
      for(const node of pending.keys())if(!nodes.includes(node))cancel(node);
      for(const node of nodes){
        if(node.level>1 && (!complete || paused))break;
        if(pending.size>=(complete?3:6))break;
        if(node.level>1&&node.textureLoaded!==2)node.textureLoaded=recovery.blocked(node.path)?1:0;
        if(!node.textureLoaded && !pending.has(node))void load(node,upload);
      }
    }
  };
}
