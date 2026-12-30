import {blind,visible,embed,markVersion} from './blind-watermark.mjs';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { responseImages } from './response-images.mjs';
import { imageCache } from './image-cache.mjs';
import path from 'node:path';

export const protectionDefaults = Object.freeze({ imageGuard: 'on', contextGuard: 'on', touchGuard: 'on', displayMax: 2400, watermark: 'blind', watermarkPosition: 'bottom-right', watermarkOpacity: 55, panoOpacity: 50, panoPosition: 62, panoSize: 100, copyrightNotice: '照片仅供浏览，使用请先联系授权。' });
export function protectionSettings(settings) { const guard=settings?.imageGuard ?? 'on';
  return { ...protectionDefaults, contextGuard:guard, touchGuard:guard, ...settings }; }
export function parseProtection(body, previous) {
  const values = {};
  const current = protectionSettings(previous);
  for (const key of Object.keys(protectionDefaults)) values[key] = body[key] ?? current[key];
  if (body.imageGuard && !('contextGuard' in body || 'touchGuard' in body)) values.touchGuard=values.contextGuard=values.imageGuard;
  if ([values.imageGuard,values.contextGuard,values.touchGuard].some(v=>!['on','off'].includes(v)) || !['on','off','blind','both'].includes(values.watermark)) throw Error('作品保护开关无效');
  values.displayMax = Number(values.displayMax); values.watermarkOpacity = Number(values.watermarkOpacity);
  if (![1600, 2000, 2400, 2560].includes(values.displayMax)) throw Error('展示图长边请选择 1600、2000、2400 或 2560 像素');
  if (!['bottom-right', 'bottom-left', 'center'].includes(values.watermarkPosition)) throw Error('水印位置无效');
  if (!Number.isInteger(values.watermarkOpacity) || values.watermarkOpacity < 25 || values.watermarkOpacity > 85) throw Error('水印不透明度应为 25～85');
  for(const [key,min,max] of [['panoOpacity',25,85],['panoPosition',40,75],['panoSize',70,140]]) {
    values[key]=Number(values[key]);
    if(!Number.isInteger(values[key]) || values[key]<min || values[key]>max) throw Error('全景水印设置超出范围');
  }
  if (typeof values.copyrightNotice !== 'string' || values.copyrightNotice.length > 150) throw Error('版权提示不能超过 150 个字符');
  values.copyrightNotice = values.copyrightNotice.trim();
  return values;
}

export function watermarkSVG(width, height, settings, demo, panoramic, stripHeight=height) {
  const fontSize = Math.max(panoramic?7:12, Math.round(width * (panoramic ? 0.0042*(settings.panoSize??100)/100 : 0.022)));
  const label = demo ? 'Watermark demo · KosmoYonder' : '© KosmoYonder';
  const margin = Math.round(Math.min(width, height) * 0.045);
  const position = settings.watermarkPosition;
  const y = position === 'center' ? Math.round(height / 2) : height - margin;
  const x = position === 'bottom-left' ? margin : position === 'center' ? width / 2 : width - margin;
  const text = (px, py, anchor) => `<text x="${px}" y="${py}" text-anchor="${anchor}" font-family="DejaVu Sans, Arial, sans-serif" font-size="${fontSize}" fill="white" stroke="black" stroke-width="${Math.max(0.6, fontSize / 32)}" paint-order="stroke" opacity="${(panoramic ? settings.panoOpacity??settings.watermarkOpacity : settings.watermarkOpacity) / 100}">${label}</text>`;
  // Four marks around the horizon keep lettering away from the distorted poles.
  const marks = panoramic ? [0.125, 0.375, 0.625, 0.875].map(r => text(Math.round(width * r), stripHeight===height?Math.round(height * (settings.panoPosition??57)/100):Math.round(stripHeight*.62), 'middle')).join('') : text(x, y, position === 'bottom-left' ? 'start' : position === 'center' ? 'middle' : 'end');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${stripHeight}">${marks}</svg>`);
}

export function displayImages(uploads, cacheDir, storage) {
  const memory = responseImages();
  const cache = imageCache(cacheDir);
  let running = 0;
  const queue = [];
  async function limited(job) {
    if (running >= 2) {
      if (queue.length >= 32) throw Error('图片处理繁忙');
      await new Promise(resolve => queue.push(resolve));
    } else running++;
    try { return await job(); }
    finally { const next = queue.shift(); if (next) next(); else running--; }
  }
  const display = async (work, variant, settings, width = 0, mobileX = null) => {
    if (!work.image?.startsWith('/uploads/')) throw Error('图片源无效');
    const source = path.join(uploads, path.basename(work.image));
    const assetKey = work.image.slice(1);
    const sourceStat = storage ? await storage.info(assetKey) : await stat(source);
    const options = Object.fromEntries(['displayMax', 'watermark', 'watermarkPosition', 'watermarkOpacity', 'panoOpacity', 'panoPosition', 'panoSize'].map(key => [key, settings[key]]));
    const key = createHash('sha256').update(JSON.stringify([blind(settings.watermark) && !work.demo ? [markVersion,work.id] : 8, assetKey, sourceStat.fingerprint || `${sourceStat.size}:${sourceStat.mtimeMs}`, work.kind, !!work.demo, variant, width, options, ...(mobileX===null?[]:['phone-v1',mobileX])])).digest('hex');
    return memory.get(key, async () => {
      const cached = await cache.get(key);
      if (cached) return cached;
      return limited(async () => {
        const panoramic = work.kind === 'panorama' && variant === 'image';
        const max = variant === 'preview' ? 1200 : panoramic ? 8192 : width===1600 ? Math.min(settings.displayMax,1600) : settings.displayMax;
        const input = storage?.imageSource ? await storage.imageSource(assetKey) : storage ? await storage.read(assetKey) : source;
        let { data, info } = await sharp(input, { limitInputPixels: 160000000 }).rotate().resize({ width: width || max, height: panoramic ? undefined : mobileX===null ? max : Math.min(900,max), fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
        if(mobileX!==null){
          // Crop decoded pixels before watermarking. No intermediate JPEG/WebP.
          const cropWidth=Math.min(info.width,Math.ceil(info.height*1.2));
          const left=Math.round((info.width-cropWidth)*mobileX/100);
          const stride=info.width*info.channels, bytes=cropWidth*info.channels;
          for(let y=0;y<info.height;y++){
            const start=y*stride+left*info.channels;
            data.copyWithin(y*bytes,start,start+bytes);
          }
          data=data.subarray(0,bytes*info.height);
          info.width=cropWidth;
        }
        if (blind(settings.watermark) && !work.demo) await embed(data,info,work);
        let output = sharp(data, { raw: info });
        if (visible(settings.watermark) || (work.demo && blind(settings.watermark))) output = output.composite([{ input: watermarkSVG(info.width, info.height, settings, work.demo, panoramic) }]);
        const detail = !panoramic && variant==='image' && (!width || width>960);
        const quality = detail ? (max<=1600 ? 90 : 92) : 85;
        const buffer = await output.webp({ quality, effort: 4, smartSubsample:detail }).toBuffer();
        await cache.put(key, buffer);
        return buffer;
      });
    });
  };
  display.jpeg = webp => memory.jpeg(webp, limited);
  display.busy = () => running > 0;
  return display;
}
