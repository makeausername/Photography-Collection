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
export function tileStream({signal, onBaseError, onDetailError, onProgress, preloaded, read=readMedia}){
  const pending=new Map();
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
          {priority:base?'high':'low',timeout:base?3600:9000});
      }
      if(controller.signal.aborted)return;
      upload(node,bitmap);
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
      }else onDetailError();
    }finally{
      bitmap?.close?.();
      if(pending.get(node)===controller)pending.delete(node);
      // Keep successful siblings for a targeted retry before switching modes.
      if(baseFailure && !signal.aborted && !pending.size && !paused)onBaseError(baseFailure);
    }
  }
  return {
    get ready(){return complete;},
    pause(value){
      paused=value;
      if(!paused && baseFailure && !signal.aborted)onBaseError(baseFailure);
      if(paused)pending.forEach((_,node)=>cancel(node));
    },
    schedule(nodes,upload){
      if(signal.aborted || paused)return;
      complete=nodes.length>=6 && nodes.slice(0,6).every(n=>n.level===1 && n.textureLoaded===2);
      for(const node of pending.keys())if(!nodes.includes(node))cancel(node);
      for(const node of nodes){
        if(node.level>1 && (!complete || paused))break;
        if(pending.size>=(complete?3:6))break;
        if(!node.textureLoaded && !pending.has(node))void load(node,upload);
      }
    }
  };
}
