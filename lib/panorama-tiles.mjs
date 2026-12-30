import {blind,markVersion} from './blind-watermark.mjs';
import { Worker } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { imageCache } from './image-cache.mjs';
export function panoramaConfig(work) {
  const enabled=work.panoramaMode==='tiles'||(work.panoramaMode!=='single'&&work.width>=4096);
  if(!enabled)return {type:'equirectangular',panorama:'/media/'+encodeURIComponent(work.id)+'/image.jpg'};
  // WebGL1 compatibility path. Do not demote typical 6K / 7.5K sources to a 1K face.
  const cubeResolution=Math.min(2048,Math.max(512,2**Math.round(Math.log2(work.width/Math.PI))));
  return {type:'multires',multiRes:{path:'/panorama/'+encodeURIComponent(work.id)+'/%l/%s/%x/%y',extension:'webp',tileResolution:512,cubeResolution,maxLevel:Math.log2(cubeResolution/512)+1}};
}
export function panoramaTiles(directory,displayImage,storage) {
  // Keep a small, independently scheduled base layer. A cold 8K conversion
  // must not delay the next panorama's first usable frame.
  const cache=imageCache(directory,{maxBytes:256*1024*1024});
  const base=tileQueue(2048),detail=tileQueue(0);
  return (work,settings,params)=>(params.level===1?base:detail)(work,settings,params);

  function tileQueue(width){
    const pending=new Map();
    let worker,workerKey='',serial=Promise.resolve(),queued=0,idle;
    const stop=()=>{worker?.terminate();worker=undefined;workerKey='';};
    return async(work,settings,{level,face,x,y,refresh=false,check=false,needed=()=>true})=>{
      const config=panoramaConfig(work).multiRes;
      if(!config||!['f','b','u','d','l','r'].includes(face)||![level,x,y].every(Number.isInteger)||level<1||level>config.maxLevel)throw Error('INVALID_TILE');
      const size=512*2**(level-1),count=size/512;
      if(x<0||y<0||x>=count||y>=count)throw Error('INVALID_TILE');
      const info=await storage.info(work.image.slice(1));
      const sourceKey=createHash('sha256').update(JSON.stringify([blind(settings.watermark)?[markVersion,work.id]:2,width,work.image,info.fingerprint,!!work.demo,tileOptions(settings)])).digest('hex');
      const key=createHash('sha256').update(sourceKey+':'+[level,face,x,y].join(':')).digest('hex');
      if(!refresh){
        const cached=await cache.get(key);
        // Ignore interrupted or truncated derivatives. The original is never modified.
        const valid=cached?.length>=20 && cached.toString('ascii',0,4)==='RIFF' &&
          cached.toString('ascii',8,12)==='WEBP' && cached.readUInt32LE(4)+8===cached.length;
        if(valid)return cached;
        if(check)return null;
      }
      if(!needed())return null;
      const shared=pending.get(key);
      if(shared){
        shared.consumers.add(needed);
        return shared.job;
      }
      // Drop queued requests once all viewers have left. A background warmup
      // or another viewer asking for the same tile keeps the shared job alive.
      const consumers=new Set([needed]);
      const wanted=()=>[...consumers].some(active=>active());
      if(queued>=64)throw Error('BUSY');queued++;
      const job=serial.then(async()=>{
        if(!wanted())return null;
        clearTimeout(idle);
        const image=workerKey!==sourceKey?await displayImage(work,'image',settings,width):undefined;
        if(!wanted())return null;
        if(!worker){worker=new Worker(new URL('./panorama-worker.mjs',import.meta.url));worker.unref();}
        const buffer=await new Promise((resolve,reject)=>{
          const current=worker,timer=setTimeout(()=>{cleanup();stop();reject(Error('TIMEOUT'));},30000);
          const cleanup=()=>{clearTimeout(timer);current.off('message',message);current.off('error',error);current.off('exit',exit);};
          const error=()=>{cleanup();stop();reject(Error('TILE_FAILED'));};
          const exit=()=>error();
          const message=result=>{cleanup();if(result.error){stop();reject(Error('TILE_FAILED'));}else{workerKey=sourceKey;resolve(Buffer.from(result.buffer));}};
          current.once('message',message);current.once('error',error);current.once('exit',exit);
          current.postMessage({key:sourceKey,image,face,size,x,y});
        });
        await cache.put(key,buffer);return buffer;
      });
      pending.set(key,{job,consumers});serial=job.catch(()=>{});
      job.finally(()=>{queued--;pending.delete(key);clearTimeout(idle);if(!queued){idle=setTimeout(stop,60000);idle.unref();}}).catch(()=>{});
      return job;
    };
  }
}

const tileOptions = s => [s.watermark,s.panoSize,s.panoOpacity,s.panoPosition];
export function viewAngles(body) {
  const angles={};
  for(const [key,min,max,initial] of [['yaw',-180,180,0],['pitch',-90,90,0],['hfov',40,120,100]]) {
    const raw=body[key]??initial;
    if(!['string','number'].includes(typeof raw) || !String(raw).trim() || !Number.isFinite(+raw) || +raw<min || +raw>max) throw Error('全景显示视角超出范围');
    angles[key]=+raw;
  }
  return angles;
}

// One background queue. Yield to interactive tile requests after every face.
export function warmPanoramas(tile,current){
  const jobs=new Map();
  let serial=Promise.resolve();
  const signature=(work,settings)=>JSON.stringify([work.image,work.panoramaMode,...tileOptions(settings)]);
  return function run(work,settings,action='check'){
    if(work.kind!=='panorama'||!panoramaConfig(work).multiRes)return {state:'single'};
    const id=work.id,key=signature(work,settings),pending=jobs.get(id);
    if(pending?.key===key && (pending.state==='running'||action==='poll'||(action==='fill'&&pending.state==='ready')))return pending;
    const job={state:'running',count:0,key};
    jobs.set(id,job);
    const faces=['f','r','b','l'];
    const start=(Math.round((work.yaw||0)/90)+4)%4;
    serial=serial.then(async()=>{
      for(const offset of [0,1,3,2,4,5]){
        const latest=current(id);
        if(jobs.get(id)!==job || !latest.work || signature(latest.work,latest.settings)!==key){
          if(jobs.get(id)===job)jobs.delete(id);
          return;
        }
        const face=offset<4?faces[(start+offset)%4]:offset===4?'u':'d';
        if(await tile(work,settings,{face,x:0,y:0,level:1,refresh:action==='refresh',check:action==='check'||action==='poll'}))job.count++;
        await new Promise(resolve=>setImmediate(resolve));
      }
      job.state=job.count===6?'ready':'incomplete';
    }).catch(()=>{job.state='error';}).finally(()=>{
      setTimeout(()=>{if(jobs.get(id)===job)jobs.delete(id);},120000).unref();
    });
    return job;
  };
}
