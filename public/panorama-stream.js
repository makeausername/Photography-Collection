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
        throw Error('HTTP '+response.status);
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

// At most two neighbours, one low-priority request at a time. No disk cache.
// Only a fresh work response with the same source and protection can claim it.
export function preloadBases(items){
  const controller=new AbortController(),entries=new Map();
  async function warm(){
    for(const {id,revision} of items.slice(0,2)){
      const faces=new Map();
      entries.set(id,{faces,revision});
      for(const face of 'frlbud'){
        if(controller.signal.aborted || document.hidden)return;
        const url='/panorama/'+encodeURIComponent(id)+'/1/'+face+'/0/0.webp';
        try{
          const blob=await readMedia(url,controller.signal,r=>r.blob(),{priority:'low',retries:0});
          if(!controller.signal.aborted)faces.set(url,blob);
        }catch{break;}
      }
    }
  }
  void warm();
  return {
    stop:()=>controller.abort(),
    take(id,revision){
      const entry=entries.get(id);
      entries.delete(id);
      return entry?.revision===revision?entry?.faces:undefined;
    }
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
export function tileStream({signal, onBaseError, onDetailError, preloaded, read=readMedia}){
  const pending=new Map();
  let paused=false, complete=false;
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
      const cached=preloaded?.get(url);
      if(cached){
        preloaded.delete(url);
        bitmap=await decodeTile(cached).catch(()=>null);
      }
      if(!bitmap)bitmap=await read(url,controller.signal,decodeTile,
        {priority:node.level===1?'high':'low'});
      if(!controller.signal.aborted)upload(node,bitmap);
    }catch{
      if(controller.signal.aborted)return;
      node.textureLoaded=1;
      if(node.level===1)onBaseError();
      else onDetailError();
    }finally{
      bitmap?.close?.();
      if(pending.get(node)===controller)pending.delete(node);
    }
  }
  return {
    get ready(){return complete;},
    pause(value){
      paused=value;
      if(paused)pending.forEach((_,node)=>{if(node.level>1)cancel(node);});
    },
    schedule(nodes,upload){
      if(signal.aborted)return;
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
