import sharp from 'sharp';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { responseImages, digest } from './response-images.mjs';
import { blind, embed, visible } from './blind-watermark.mjs';
import { watermarkSVG } from './image-protection.mjs';

const covers = responseImages(6 * 1024 * 1024);
export const coverSize = 640;

// Inverse stereographic lens at the nadir, matching the near view in
// lib/planet.js. Longitude wraps at the seam, latitude clamps at the poles.
async function planet(source, yaw) {
  const { data, info: { width, height } } = await sharp(source)
    .removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject:true });
  const side = coverSize, pixels = Buffer.alloc(side * side * 3);
  const scale = 1.8 * 2 / side;
  for (let j = 0; j < side; j++) {
    const y = (j + .5 - side / 2) * scale;
    for (let i = 0; i < side; i++) {
      const x = (i + .5 - side / 2) * scale;
      const u = width * (.5 + yaw / 360 + Math.atan2(x,-y) / (2 * Math.PI)) - .5;
      const v = Math.min(height - 1, height * (1 - 2 * Math.atan(Math.sqrt(x*x+y*y)) / Math.PI) - .5);
      const col = Math.floor(u), row = Math.floor(v);
      const a = ((col % width) + width) % width, b = (a+1) % width;
      const top = row * width, bottom = Math.min(row+1,height-1) * width;
      const dx = u - col, dy = v - row;
      for (let c=0; c<3; c++) {
        const left = data[3*(top+a)+c]*(1-dy) + data[3*(bottom+a)+c]*dy;
        const right = data[3*(top+b)+c]*(1-dy) + data[3*(bottom+b)+c]*dy;
        pixels[3*(j*side+i)+c] = Math.round(left*(1-dx)+right*dx);
      }
    }
    if (j % 24 === 23) await yieldTurn();
  }
  return {data:pixels,info:{width:side,height:side,channels:3}};
}

export function shareCover(work, settings, source) {
  const key = JSON.stringify([digest(source), work.id, work.image, work.kind, work.yaw, !!work.demo, settings]);
  return covers.get(key, async () => {
    const {data,info} = work.kind === 'panorama'
      ? await planet(source, Number(work.yaw) || 0)
      : await sharp(source).resize(coverSize,coverSize,{fit:'cover',position:sharp.strategy.attention})
          .removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});
    // A crop/projection changes the watermark grid. Stamp the final pixels.
    if (blind(settings.watermark) && !work.demo) await embed(data,info,work);
    const output = sharp(data,{raw:info});
    if (visible(settings.watermark) || work.demo) {
      output.composite([{input:watermarkSVG(coverSize,coverSize,settings,work.demo,false)}]);
    }
    return output.jpeg({quality:92,chromaSubsampling:'4:4:4'}).toBuffer();
  });
}
