import { createHash } from 'node:crypto';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import sharp from 'sharp';

// A matched pattern, not EXIF. The random private upload name binds the mark
// to this particular edition of a work. Renaming the work leaves it intact.
const side = 64, cells = side * 2, count = side * side;
export const blind = mode => mode === 'blind' || mode === 'both';
export const visible = mode => mode === 'on' || mode === 'both';
export const markVersion = 'ky1';
function pattern(work) {
  return createHash('shake256', {outputLength:count})
    .update(JSON.stringify([markVersion,'KosmoYonder','kosmoyonder.com',work.id,work.image])).digest();
}

// Each symbol has four opposite quadrants. Their signed difference suppresses
// the local average and linear gradients, including those in skies.
export async function embed(data, {width,height,channels}, work) {
  if (Math.min(width,height) < cells) return;
  const bits = pattern(work);
  const xs = Array.from({length:cells+1},(_,i)=>Math.round(i*width/cells));
  const pixels = new Uint8ClampedArray(data.buffer,data.byteOffset,data.byteLength);
  for (let row=0; row<cells; row++) {
    const top=Math.round(row*height/cells), bottom=Math.round((row+1)*height/cells);
    for (let col=0; col<cells; col++) {
      const left=xs[col], right=xs[col+1];
      const sign=(bits[(row>>1)*side+(col>>1)] ^ row ^ col) & 1 ? 1 : -1;
      for(let y=top;y<bottom;y++) {
        let p=(y*width+left)*channels;
        for(let x=left;x<right;x++,p+=channels) {
          pixels[p]+=sign;
          if(channels>=3){pixels[p+1]+=sign;pixels[p+2]+=sign;}
        }
      }
    }
    if ((row+1)%8===0) await yieldTurn();
  }
}

// Use a bounded repeating overlay in libvips for large panoramas, keeping
// the 16K pyramid streaming. Align the period with the 512 px tile grid.
export const period=1024;
export function panoramaMark(work,height) {
  const step=Math.min(8,Math.floor(height/cells));
  if(!step)return null;
  const size=step*cells;
  const bits=pattern(work), input=Buffer.alloc(size*size*4);
  for(let y=0;y<cells;y++) {
    const offset=y*step*size*4;
    for(let x=0;x<cells;x++) {
      const white=(bits[(y>>1)*side+(x>>1)]^x^y)&1;
      const start=offset+x*step*4;
      input.fill(white?light:dark,start,start+step*4);
    }
    for(let i=1;i<step;i++)input.copy(input,offset+i*size*4,offset,offset+size*4);
  }
  return {input,raw:{width:size,height:size,channels:4},tile:true,gravity:'northwest',blend:'over'};
}
const light=Buffer.from([255,255,255,2]),dark=Buffer.from([0,0,0,2]);

export async function features(image) {
  const pixels=await image.resize(cells,cells,{fit:'fill',kernel:'linear'}).greyscale().removeAlpha().raw().toBuffer();
  const values=new Float32Array(count);
  let energy=0;
  for(let y=0;y<side;y++)for(let x=0;x<side;x++) {
    const i=2*(y*cells+x);
    const d=pixels[i]-pixels[i+1]-pixels[i+cells]+pixels[i+cells+1];
    const v=d/Math.sqrt(25+d*d);
    values[y*side+x]=v;
    energy+=v*v;
  }
  return {values,norm:Math.sqrt(energy)};
}

export function score({values,norm},work) {
  if(norm<1)return 0;
  const bits=pattern(work);
  let sum=0;
  for(let i=0;i<count;i++) sum+=bits[i]&1?values[i]:-values[i];
  return sum/norm;
}

// Detection is admin-only and needs no source download. Reject weak or
// ambiguous correlations rather than guessing the nearest work.
export async function identify(buffer, works) {
  const magic=buffer.subarray(0,12).toString('hex');
  if(!/^(?:ffd8ff|89504e470d0a1a0a|52494646.{8}57454250)/.test(magic))throw Error('INVALID_IMAGE');
  const image=sharp(buffer,{limitInputPixels:40000000,failOn:'warning'});
  const {format,width,height,pages}=await image.metadata();
  if(!['webp','jpeg','png'].includes(format)||pages>1||Math.min(width,height)<cells)throw Error('INVALID_IMAGE');
  const whole=await features(image.clone().rotate());
  const samples=[whole];
  if(Math.abs(width/height-2)<0.04 && works.some(w=>w.kind==='panorama')) {
    const tile=Math.min(period,Math.floor(height/cells)*cells);
    for(const size of new Set([tile,512,256])) {
      if (size<=height) samples.push(await features(image.clone().extract({top:0,left:0,width:size,height:size})));
    }
  }
  let best=0,next=0,match=null;
  for(let i=0;i<works.length;i++) {
    const work=works[i];
    if(work.demo)continue;
    let value=score(whole,work);
    if(work.kind==='panorama')for(let j=1;j<samples.length;j++)value=Math.max(value,score(samples[j],work));
    if(value>best){next=best;best=value;match=work;}
    else next=Math.max(next,value);
    if(i%64===63)await yieldTurn();
  }
  return best>=8 && best-next>=2 ? {id:match.id,title:match.title} : null;
}
