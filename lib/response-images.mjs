import { createHash } from 'node:crypto';
import sharp from 'sharp';

const digests = new WeakMap();
export function digest(buffer) {
  if (!digests.has(buffer)) digests.set(buffer, createHash('sha256').update(buffer).digest('hex'));
  return digests.get(buffer);
}

// Only final, protected bytes are retained. The JPEG fallback shares the budget
// and the encoder slots with WebP, without adding another persistent copy.
export function responseImages(maxBytes = 16 * 1024 * 1024) {
  const entries = new Map(), pending = new Map();
  let bytes = 0;
  function remember(key, buffer) {
    if (buffer.length > maxBytes / 2) return buffer;
    while (bytes + buffer.length > maxBytes || entries.size >= 256) {
      const oldest = entries.keys().next().value;
      bytes -= entries.get(oldest).length;
      entries.delete(oldest);
    }
    entries.set(key,buffer);
    bytes += buffer.length;
    return buffer;
  }
  async function get(key, load) {
    const hit = entries.get(key);
    if (hit) {
      entries.delete(key);
      entries.set(key, hit);
      return hit;
    }
    if (!pending.has(key)) {
      const job = Promise.resolve().then(load).then(buffer=>remember(key,buffer))
        .finally(()=>pending.delete(key));
      pending.set(key, job);
    }
    return pending.get(key);
  }
  return {
    get,
    jpeg: (webp, limited) => get('jpeg:'+digest(webp), () =>
      limited(() => sharp(webp).jpeg({quality:90}).toBuffer()))
  };
}

export function imageDelivery(storage) {
  return async (res,buffer,format,allowed=()=>true,revalidate=false) => {
    const type = format === 'webp' ? 'image/webp' : 'image/jpeg';
    const hash = digest(buffer);
    const url = await storage.deliveryURL(hash+'.'+format,buffer,type,res.req.method==='HEAD'?'HEAD':'GET');
    // Even a conditional request must still be authorized after asynchronous I/O.
    if (!allowed()) return res.sendStatus(404);
    if (url) return res.redirect(302,url);
    if (revalidate && storage.provider === 'local') res.set('Cache-Control','private, no-cache, must-revalidate');
    res.set('ETag','"'+hash+'"').type(type).send(buffer);
  };
}
