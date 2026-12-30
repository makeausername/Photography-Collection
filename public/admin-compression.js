import { inspectPhoto } from './admin-metadata.js';
import { cleanImage } from './image-container.js';
import { formatBytes } from './admin-monitor.js';

const limit = 200*1024*1024;
const profiles = {
  studio:{edge:3840,quality:.95,name:'摄影级'},
  small:{edge:2560,quality:.88,name:'节省空间'}
};

function encode(canvas,type,quality) {
  return new Promise(resolve=>canvas.toBlob(resolve,type,quality));
}

async function resize(file,profile) {
  const bitmap=await createImageBitmap(file,{imageOrientation:'from-image'});
  const canvas=document.createElement('canvas');
  try {
    if(bitmap.width*bitmap.height>160000000)throw Error('照片不能超过 1.6 亿像素');
    const scale=Math.min(1,profile.edge/Math.max(bitmap.width,bitmap.height));
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));
    canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const ctx=canvas.getContext('2d',{colorSpace:'srgb'});
    if(!ctx)throw Error('本机无法处理这张照片，请在电脑浏览器重试');
    ctx.imageSmoothingEnabled=true;
    ctx.imageSmoothingQuality='high';
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    bitmap.close();
    let blob=await encode(canvas,'image/webp',profile.quality);
    // Browsers without a WebP encoder return PNG. Retain transparency for PNG/WebP.
    if(blob?.type==='image/png' && file.type==='image/jpeg')blob=await encode(canvas,'image/jpeg',profile.quality);
    if(!blob?.size)throw Error('本机压缩失败，请换浏览器重试');
    return {blob,width:canvas.width,height:canvas.height,orientation:1};
  } finally {
    canvas.width=canvas.height=0;
    bitmap.close();
  }
}

export async function optimizePhoto(file,kind,mode,metadata) {
  if(!file?.size || file.size>limit)throw Error('请选择不超过 200 MB 的图片');
  const meta=metadata??await inspectPhoto(file);
  if(meta.width*meta.height>160000000)throw Error('照片不能超过 1.6 亿像素');
  const pano=kind==='panorama';
  if(pano && meta.height && !meta.panorama)throw Error('全景需要宽高比为 2:1 的完整球形全景图');
  const full=pano || mode==='full';
  const profile=mode==='small'?profiles.small:profiles.studio;
  const bytes=new Uint8Array(await file.arrayBuffer());
  const {format,parts}=cleanImage(bytes);
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  const originalHash=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  // Never send the original as a fallback when canvas decoding/encoding fails.
  let result;
  if(full){
    result={blob:new Blob(parts,{type:'image/'+format}),width:meta.width,height:meta.height,orientation:meta.orientation||1};
  }else{
    try {result=await resize(file,profile);}
    catch(error){
      if(error.name==='InvalidStateError'||error.name==='TypeError')throw Error('浏览器无法解码这张照片，未发送原图。请检查文件或换浏览器重试');
      throw error;
    }
  }
  const {blob,width,height}=result;
  if(blob.size>limit)throw Error('处理后超过 200 MB，请重新导出照片');
  const saving=Math.round((1-blob.size/file.size)*100);
  const summary=[full?'保留原分辨率':profile.name,width&&height?width+' × '+height:'',
    formatBytes(file.size)+' → '+formatBytes(blob.size),saving>0?'节省 '+saving+'%':''].filter(Boolean).join(' · ');
  return {...result,summary,originalHash};
}

export function setUploadImage(body,file,result) {
  const ext=result.blob.type.split('/')[1].replace('jpeg','jpg');
  body.set('photo',result.blob,file.name.replace(/\.[^.]+$/,'')+'.'+ext);
  body.set('optimized','1');
  body.set('originalHash',result.originalHash);
  body.set('orientation',String(result.orientation));
}

// The modal owns the only full-size comparison and revokes both URLs on close.
export async function comparePhoto(file,mode,meta) {
  const dialog=document.querySelector('#quality-dialog');
  const stage=dialog.querySelector('.quality-stage'),frame=dialog.querySelector('.quality-frame');
  const [original,optimized]=frame.querySelectorAll('img');
  const summary=dialog.querySelector('p'),slider=dialog.querySelector('input');
  const zoom=dialog.querySelector('.quality-zoom');
  const token=Symbol();
  dialog.ticket=token;
  const urls=[];
  let observer;
  dialog.onclose=()=>{
    dialog.ticket=null;
    observer?.disconnect();
    slider.oninput=stage.onscroll=zoom.onclick=dialog.onclose=null;
    for(const image of [original,optimized])image.removeAttribute('src');
    for(const url of urls)URL.revokeObjectURL(url);
  };
  function url(blob) {const value=URL.createObjectURL(blob);urls.push(value);return value;}
  dialog.querySelector('.quality-close').onclick=()=>dialog.close();
  summary.textContent='正在本机生成对比图…';
  stage.hidden=zoom.hidden=slider.hidden=true;
  dialog.showModal();
  try {
    const result=await optimizePhoto(file,'photo',mode,meta);
    if(!dialog.open || dialog.ticket!==token)return;
    original.src=url(file);
    optimized.src=url(result.blob);
    await Promise.all([original.decode(),optimized.decode()]);
    if(!dialog.open || dialog.ticket!==token)return;
    summary.textContent='原图 '+original.naturalWidth+' × '+original.naturalHeight+' · '+result.summary;
    stage.hidden=zoom.hidden=slider.hidden=false;
    slider.value='50';
    const {width,height}=result;
    let actual=false;
    // Move the split across the visible portion, even when panned at 100%.
    const split=()=>{
      const x=stage.scrollLeft+Math.min(frame.clientWidth,stage.clientWidth)*Number(slider.value)/100;
      frame.style.setProperty('--split',x+'px');
    };
    slider.oninput=stage.onscroll=split;
    function scale() {
      const maxHeight=Math.round(window.innerHeight*.56);
      const ratio=actual?1:Math.min(1,stage.clientWidth/width,maxHeight/height);
      stage.style.height=Math.min(maxHeight,Math.round(height*ratio))+'px';
      frame.style.width=Math.round(width*ratio)+'px';
      frame.style.height=Math.round(height*ratio)+'px';
      stage.scrollLeft=(stage.scrollWidth-stage.clientWidth)/2;
      stage.scrollTop=(stage.scrollHeight-stage.clientHeight)/2;
      split();
      zoom.textContent=actual?'适应窗口':'100% 查看';
    }
    zoom.onclick=()=>{actual=!actual;scale();};
    observer=new ResizeObserver(scale);
    observer.observe(document.documentElement);
    scale();
  }catch(error){
    if(dialog.ticket===token)summary.textContent='无法生成对比图。'+error.message;
  }
}
