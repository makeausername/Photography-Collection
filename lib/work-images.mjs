import sharp from 'sharp';
import { randomUUID, createHash } from 'node:crypto';
import { cleanImage } from '../public/image-container.js';

// A client digest is only a duplicate hint for authenticated uploads. Storage
// paths and all integrity checks are independent of it.
export function uploadHash(buffer,body) {
  if (body.optimized==='1' && typeof body.originalHash==='string' && /^[a-f0-9]{64}$/.test(body.originalHash)) return body.originalHash;
  return createHash('sha256').update(buffer).digest('hex');
}

export async function prepareWorkImages(buffer,kind,storage,sourceHash=uploadHash(buffer,{}),body={}) {
  const options={limitInputPixels:160000000};
  const meta=await sharp(buffer,options).metadata();
  if(!['jpeg','png','webp'].includes(meta.format)||(meta.pages || 1)>1)throw Error('请选择静态 JPG、PNG 或 WebP 图片');
  const optimized=body.optimized==='1';
  const orientation=meta.orientation || (optimized && /^[1-8]$/.test(body.orientation) ? Number(body.orientation) : 1);
  const rotated=[5,6,7,8].includes(orientation),ratio=rotated?meta.height/meta.width:meta.width/meta.height;
  if(kind==='panorama'&&Math.abs(ratio-2)>0.03)throw Error('全景需要宽高比为 2:1 的完整球形全景图');
  const full=kind==='panorama'||(optimized&&body.qualityMode==='full');
  const max=body.qualityMode==='small'?2560:3840;
  const passthrough=orientation===1 && (full || (optimized && Math.max(meta.width,meta.height)<=max));
  // Recheck containers on the server, even for files prepared by our own UI.
  const {parts}=cleanImage(buffer);
  const clean=Buffer.concat(parts);
  const pipeline=sharp(clean,options);
  // EXIF has been removed. Flips are applied before rotation in libvips.
  if([2,7].includes(orientation))pipeline.flop();
  if([4,5].includes(orientation))pipeline.flip();
  if(orientation===3)pipeline.rotate(180);
  if([5,6,7].includes(orientation))pipeline.rotate(90);
  if(orientation===8)pipeline.rotate(270);
  const format=passthrough?meta.format:full?'png':'webp';
  const id=randomUUID(),image=`uploads/${id}.${format==='jpeg'?'jpg':format}`,preview=`uploads/${id}-preview.webp`;
  try {
    const thumb=await pipeline.clone().resize({width:600,height:600,fit:'inside',withoutEnlargement:true}).webp({quality:85,effort:4}).toBuffer();
    const {data,info}=passthrough?{data:clean,info:meta}:await (full
      ? pipeline.toColourspace('srgb').png({compressionLevel:2})
      : pipeline.resize({width:max,height:max,fit:'inside',withoutEnlargement:true}).webp({quality:max===2560?88:95,effort:4})
    ).toBuffer({resolveWithObject:true});
    await storage.put(image,data,'image/'+format);
    await storage.put(preview,thumb,'image/webp');
    return {image:'/'+image,preview:'/'+preview,width:info.width,height:info.height,sourceHash,imageUpdatedAt:new Date().toISOString()};
  } catch(error) {for(const key of [image,preview])await storage.remove(key).catch(()=>{});throw error;}
}
