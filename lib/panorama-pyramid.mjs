import sharp from 'sharp';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,writeFile,readFile,rename,rm,readdir,stat,statfs} from 'node:fs/promises';
import {blind,visible,panoramaMark,markVersion} from './blind-watermark.mjs';
import {watermarkSVG} from './image-protection.mjs';

const size=512, overlap=2;
const remove=folder=>rm(folder,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
export const tiled=w=>w.panoramaMode==='tiles'||(w.panoramaMode!=='single'&&w.width>=4096);
export function revision(w,s){
  return createHash('sha256').update(JSON.stringify([blind(s.watermark)?markVersion:1,w.id,w.image,w.width,w.height,w.demo,w.panoramaMode,
    s.watermark,s.panoSize,s.panoOpacity,s.panoPosition])).digest('hex');
}
// DZI level 0 fits in one tile. Odd edges round up at each halving.
export function pyramidLevels(w){
  if(!tiled(w))return [];
  const levels=[];
  let width=w.width,height=w.height;
  while(width>size){
    levels.unshift({width,height,cols:Math.ceil(width/size),rows:Math.ceil(height/size)});
    width=Math.ceil(width/2);height=Math.ceil(height/2);
  }
  return levels.map((l,i)=>({...l,index:i+1})).filter(l=>l.width>2048);
}
export function tileName(levels,l,x,y){
  const level=levels.find(t=>t.index===l);
  if(!level || !Number.isInteger(x)||!Number.isInteger(y)||x<0||x>=level.cols||y<0||y>=level.rows)return null;
  return path.join('p_files',String(l),x+'_'+y+'.webp');
}
function protectedImage(input,w,s,width){
  const height=Math.round(w.height*width/w.width);
  let image=sharp(input,{limitInputPixels:160000000}).rotate().resize(width,height,{fit:'fill'}).removeAlpha().toColourspace('srgb');
  const overlays=[];
  if(blind(s.watermark) && !w.demo){
    const mark=panoramaMark(w,height);
    if(mark)overlays.push(mark);
  }
  if(visible(s.watermark) || (w.demo && blind(s.watermark))){
    // Rasterize only a small strip, not an additional 16K RGBA overlay.
    const strip=Math.min(height,Math.max(32,Math.round(width*.025)));
    const top=Math.max(0,Math.min(height-strip,Math.round(height*s.panoPosition/100)-Math.round(strip*.62)));
    overlays.push({input:watermarkSVG(width,height,s,w.demo,true,strip),left:0,top});
  }
  return overlays.length?image.composite(overlays):image;
}

export function panoramaPyramids(root,storage){
  const jobs=new Map(), bases=new Map();
  let queue=Promise.resolve(),live=new Set();
  async function inputFor(w){
    const key=w.image.slice(1);
    return storage.imageSource?storage.imageSource(key):storage.read(key);
  }
  function base(w,s,force=false){
    const key=revision(w,s);
    if(!bases.has(key)){
      const folder=path.join(root,key.slice(0,32)),file=path.join(folder,'base.webp');
      const task=(async()=>{
        const cached=force?null:await readFile(file).catch(()=>null);
        if(valid(cached))return cached;
        const width=Math.min(w.width,tiled(w)?2048:8192);
        const data=await protectedImage(await inputFor(w),w,s,width).webp({quality:90,effort:3}).toBuffer();
        await mkdir(folder,{recursive:true});
        const tmp=file+'.'+randomUUID().slice(0,8);
        await writeFile(tmp,data);await rename(tmp,file);
        return data;
      })().finally(()=>bases.delete(key));
      bases.set(key,task);
    }
    return bases.get(key);
  }
  function valid(bytes){
    return bytes?.length>=20 && bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP' && bytes.readUInt32LE(4)+8===bytes.length;
  }
  async function build(job,w,s,refresh){
    const {key,levels,folder}=job;
    const active=()=>jobs.get(key)===job;
    if(!active())return;
    job.state='running';
    await mkdir(folder,{recursive:true});
    const marker=path.join(folder,'current.json');
    if(!refresh){
      const manifest=await readFile(marker,'utf8').then(JSON.parse).catch(()=>null);
      if(manifest?.key===key && /^[a-f0-9]{16}$/.test(manifest.version) && manifest.total===job.total){
        const directory=path.join(folder,manifest.version);
        const complete=await Promise.all(levels.map(async l=>{
          const names=new Set(await readdir(path.join(directory,'p_files',String(l.index))).catch(()=>[]));
          for(let y=0;y<l.rows;y++)for(let x=0;x<l.cols;x++)if(!names.has(x+'_'+y+'.webp'))return false;
          return true;
        }));
        if(complete.every(Boolean) && await stat(path.join(folder,'base.webp')).then(f=>f.size>20).catch(()=>false)){
          Object.assign(job,{state:'ready',count:job.total,directory,bytes:manifest.bytes});return;
        }
      }
    }
    const preview=await base(w,s,refresh);
    if(!active())return;
    const version=randomUUID().replaceAll('-','').slice(0,16),directory=path.join(folder,version);
    await mkdir(directory);
    let bytes=preview.length;
    try{
      if(levels.length){
        const disk=await statfs(folder);
        if(disk.bavail*disk.bsize < w.width*w.height*2+64*1024*1024)throw Error('SPACE');
        // libvips streams rows through the entire pyramid on its native workers.
        // The overlap allows bilinear filtering without dark seams.
        job.building=directory;
        await protectedImage(await inputFor(w),w,s,w.width)
          .webp({quality:94,effort:3,smartSubsample:true})
          .tile({layout:'dz',depth:'onetile',size,overlap,skipBlanks:-1})
          .toFile(path.join(directory,'p'));
        for(const l of levels){
          for(let y=0;y<l.rows;y++){
            if(!active())return;
            const row=await Promise.all(Array.from({length:l.cols},(_,x)=>stat(path.join(directory,tileName(levels,l.index,x,y)))));
            for(const f of row){if(f.size<20)throw Error('INCOMPLETE');bytes+=f.size;job.count++;}
          }
        }
      }
      if(!active())return;
      const tmp=path.join(folder,version+'.json');
      await writeFile(tmp,JSON.stringify({version,key,total:job.total,bytes}));
      await rename(tmp,marker);
      Object.assign(job,{directory,bytes,state:'ready',count:job.total});
      for(const name of await readdir(folder)){
        if(name!==version && /^[a-f0-9]{16}$/.test(name))await remove(path.join(folder,name));
      }
    }finally{
      job.building=null;
      if(job.directory!==directory)await remove(directory);
    }
  }
  function schedule(w,s,refresh=false){
    const key=revision(w,s),old=jobs.get(key);
    if(old && (!refresh || ['queued','running'].includes(old.state)))return old;
    const levels=pyramidLevels(w);
    const job={key,levels,state:'queued',folder:path.join(root,key.slice(0,32)),count:0,
      total:levels.reduce((n,l)=>n+l.cols*l.rows,0),directory:old?.directory,bytes:old?.bytes||0};
    jobs.set(key,job);
    queue=queue.then(()=>build(job,w,s,refresh)).catch(e=>{
      job.state='error';
      job.reason=e.code==='ENOSPC'||e.message==='SPACE'?'磁盘空间不足':'请检查母版、存储连接和目录权限';
      console.error('全景预处理失败',w.id,e.code||e.name,process.env.PANO_DEBUG?e.message:'');
    });
    job.done=queue;
    return job;
  }
  function sync(works,s){
    const next=new Set();
    for(const w of works){
      if(w.kind!=='panorama'||!w.width||!w.height)continue;
      next.add(schedule(w,s).key.slice(0,32));
    }
    live=next;
    for(const key of jobs.keys())if(!live.has(key.slice(0,32)))jobs.delete(key);
    queue=queue.then(async()=>{
      for(const name of await readdir(root).catch(()=>[])){
        if(/^[a-f0-9]{32}$/.test(name)&&!live.has(name))await remove(path.join(root,name));
      }
    });
  }
  async function tile(w,s,l,x,y){
    const job=schedule(w,s);
    const file=tileName(job.levels,l,x,y);
    if(!file || !job.directory)return null;
    const data=await readFile(path.join(job.directory,file)).catch(()=>null);
    if(valid(data))return data;
    schedule(w,s,true);
    return null;
  }
  function describe(w,s){
    const j=schedule(w,s);
    return {revision:j.key,state:j.state,ready:!!j.directory,levels:j.levels,size,overlap,count:j.count,total:j.total,reason:j.reason};
  }
  async function progress(w,s){
    const job=schedule(w,s),status=describe(w,s);
    if(job.building && job.state==='running'){
      const counts=await Promise.all(job.levels.map(async l=>{
        const files=await readdir(path.join(job.building,'p_files',String(l.index))).catch(()=>[]);
        return files.filter(f=>f.endsWith('.webp')).length;
      }));
      status.count=Math.min(job.total,counts.reduce((a,b)=>a+b,0));
    }
    return status;
  }
  function busy() {
    for (const job of jobs.values()) if (job.state==='running') return true;
    return false;
  }
  return {base,tile,sync,schedule,describe,progress,busy,bytes:()=>[...jobs.values()].reduce((v,j)=>v+j.bytes,0)};
}
