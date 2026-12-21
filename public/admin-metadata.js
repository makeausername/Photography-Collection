// Read only whitelisted EXIF tags. Do not follow GPS, maker notes or thumbnail IFDs.
const ascii = new TextDecoder('latin1');
export function readExif(bytes) {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const le = view.getUint16(0)===0x4949;
  const short = p=>view.getUint16(p,le), long = p=>view.getUint32(p,le);
  if ((!le && short(0)!==0x4d4d) || short(2)!==42) return {};
  const tags = new Map();
  function directory(start,allowed) {
    const count = short(start);
    if (count>512 || start+2+count*12>view.byteLength) return;
    for(let i=0;i<count;i++) {
      const p=start+2+i*12,tag=short(p),type=short(p+2),n=long(p+4);
      if (!allowed.includes(tag) || !n || n>256) continue;
      const unit = {2:1,3:2,4:4,5:8}[type];
      if (!unit || (type!==2 && n!==1)) continue;
      const length=n*unit, offset=length<=4?p+8:long(p+8);
      if (offset+length>view.byteLength) continue;
      if (type===2) tags.set(tag,ascii.decode(bytes.subarray(offset,offset+n)).split('\0')[0].trim());
      else if (type===5) {
        const divisor=long(offset+4);
        if(divisor)tags.set(tag,long(offset)/divisor);
      } else tags.set(tag,type===3?short(offset):long(offset));
    }
  }
  directory(long(4),[0x110,0x112,0x8769]);
  const sub=tags.get(0x8769);
  if(Number.isInteger(sub)&&sub+2<=view.byteLength)directory(sub,[0x9003,0x9004,0xa434,0x829a,0x829d,0x8827,0x920a]);
  const raw=String(tags.get(0x9003)||tags.get(0x9004)||'');
  const date=raw.match(/^(\d{4}):(\d\d):(\d\d)/)?.slice(1).join('-');
  const time=tags.get(0x829a), aperture=tags.get(0x829d), iso=tags.get(0x8827), focal=tags.get(0x920a);
  const info=[tags.get(0x110),tags.get(0xa434), focal && +(+focal).toFixed(1)+' mm',
    aperture && 'ƒ/'+ +(+aperture).toFixed(1),time && (time<0.5?'1/'+Math.round(1/time):+time.toFixed(3))+' s',iso && 'ISO '+iso];
  return {date:date && !isNaN(Date.parse(date)) && new Date(date).toISOString().startsWith(date)?date:'',
    orientation:tags.get(0x112),equipment:info.filter(Boolean).join(' · ')};
}

// Skip compressed pixel data by chunk offset, including PNG/WebP with trailing EXIF.
export async function inspectPhoto(file) {
  let width=0,height=0,meta={};
  const read=async(p,n)=>new Uint8Array(await file.slice(p,p+n).arrayBuffer());
  function parse(chunk) {
    try {meta=readExif(ascii.decode(chunk.subarray(0,6))==='Exif\0\0'?chunk.subarray(6):chunk);}
    catch { /* Corrupt metadata must not block image upload. */ }
  }
  try {
    const head=await read(0,32);
    const name=ascii.decode(head);
    if(head[0]===255 && head[1]===216) {
      const bytes=await read(0,Math.min(file.size,1024*1024)),v=new DataView(bytes.buffer);
      for(let p=2;p+4<bytes.length && bytes[p]===255;) {
        if(bytes[p+1]===255){p++;continue;}
        const marker=bytes[p+1],len=v.getUint16(p+2);
        if(marker===0xda||marker===0xd9||len<2||p+2+len>bytes.length)break;
        if(marker===0xe1 && ascii.decode(bytes.subarray(p+4,p+10))==='Exif\0\0')parse(bytes.subarray(p+4,p+2+len));
        if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)&&len>=7){
          height=v.getUint16(p+5);width=v.getUint16(p+7);
        }
        p+=len+2;
      }
    } else if(name.slice(1,4)==='PNG'||name.slice(8,12)==='WEBP') {
      const webp=name.slice(8,12)==='WEBP';
      for(let p=webp?12:8,i=0;p+8<=file.size && i<256;i++){
        const bytes=await read(p,24),v=new DataView(bytes.buffer);
        const type=ascii.decode(bytes.subarray(webp?0:4,webp?4:8)),len=v.getUint32(webp?4:0,webp);
        if(p+8+len>file.size)break;
        if(type==='IHDR'){width=v.getUint32(8);height=v.getUint32(12);}
        if(type==='VP8X'){width=1+v.getUint16(12,true)+bytes[14]*65536;height=1+v.getUint16(15,true)+bytes[17]*65536;}
        if(!width&&type==='VP8 '){width=v.getUint16(14,true)&16383;height=v.getUint16(16,true)&16383;}
        if(!width&&type==='VP8L'){const n=v.getUint32(9,true);width=(n&16383)+1;height=((n>>>14)&16383)+1;}
        if(type===(webp?'EXIF':'eXIf') && len<=262144){parse(await read(p+8,len));break;}
        p+=len+8+(webp?len%2:4);
      }
    }
  } catch { /* Leave metadata blank for unsupported or truncated containers. */ }
  if([5,6,7,8].includes(meta.orientation))[width,height]=[height,width];
  return {...meta,width,height,panorama:height>0 && Math.abs(width/height-2)<=0.03};
}
export function uploadFields(item,common,readDate) {
  const base=item.original ?? common;
  const year=item.original ? base.year : (base.year.trim() || (readDate && item.meta?.date) || '');
  const fields={...base,kind:item.kind || base.kind,year:item.dateOverride ?? year};
  for(const key of ['location','category','seriesId']){
    if(item.overrides?.[key]!==undefined)fields[key]=item.overrides[key];
  }
  return fields;
}

// Capture the common fields and EXIF fallback once. A retry may change the
// individual title, type or date, but must never adopt a later batch's status.
export function prepareUpload(item,common,readDate) {
  if(!item.original){
    if(item.state!=='pending'||!common?.category)throw Error('缺少本次上传设置，请移除后重新选择照片');
    item.original=Object.freeze(uploadFields({meta:item.meta},common,readDate));
  }
  return uploadFields(item,common,readDate);
}

export function uploadTargets(queue,retry=false) {
  return queue.filter(item=>!item.retired && (retry ? item.state==='error'&&!item.duplicate : item.state==='pending'));
}

export function pauseUploads(items) {
  for(const item of items){
    if(item.state!=='uploading'&&item.state!=='queued')continue;
    item.pauseReason=item.state==='uploading'?'登录已过期，等待继续':'尚未发送，等待继续';
    item.state='paused';
    item.percent=0;
  }
}

// POST responses contain authoritative records. A replay may return an ID
// already present in the library, in which case keep its current position.
export function mergeUploadedWorks(works, saved) {
  const updates=new Map(saved.map(work=>[work.id,work]));
  const existing=works.map(work=>{
    const replacement=updates.get(work.id);
    updates.delete(work.id);
    return replacement||work;
  });
  return [...updates.values()].reverse().concat(existing);
}

export function selectUploadFiles(files,queued) {
  const added=[];
  let invalid=0,oversize=0,overflow=0;
  for(const file of files){
    if(file.size>200*1024*1024){oversize++;continue;}
    if(!file.size||!(/^image\/(jpeg|png|webp)$/i.test(file.type)||/\.(jpe?g|png|webp)$/i.test(file.name))){
      invalid++;continue;
    }
    if(queued+added.length>=100){overflow++;continue;}
    added.push(file);
  }
  return {added,invalid,oversize,overflow};
}

// If a response was lost, the server can return the work already created for
// this uploadId. Display its actual values, not edits made before the retry.
export function completeUpload(item,saved) {
  if(!saved?.id)throw Error('未收到作品编号，请重试');
  const fields={...item.fields};
  for(const key of Object.keys(fields))fields[key]=saved[key]??fields[key];
  item.recovered=saved.title!==undefined && (saved.title!==item.title.trim() ||
    Object.keys(fields).some(key=>fields[key]!==item.fields[key].trim()));
  item.title=saved.title??item.title;
  item.fields=fields;
  item.workId=saved.id;
  item.state='done';
  item.percent=100;
}
export function queueStats(queue) {
  let done=0,failed=0,pending=0,paused=0,total=0,processed=0;
  for (const item of queue) {
    const weight = Math.max(1,item.file.size);
    total+=weight;
    if(item.state==='done')done++;
    if(item.state==='error')failed++;
    if(item.state==='paused')paused++;
    if(item.state==='pending'||item.state==='queued')pending++;
    processed+=weight*(['done','error'].includes(item.state)?1:item.state==='uploading'?item.percent/100:0);
  }
  const percent=total?Math.floor(processed*100/total):0;
  return {done,failed,pending,paused,percent:done+failed===queue.length?percent:Math.min(99,percent)};
}
