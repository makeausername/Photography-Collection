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

export function imageDelivery(storage, ttl=Number(process.env.OSS_URL_TTL||300), now=Date.now) {
  // Cache only the destination for immutable protected bytes. The redirect
  // itself stays no-store and the caller's current visibility check still runs.
  const signed=new Map();
  const reuse=storage.provider==='oss'&&!process.env.CDN_BASE_URL ? Math.min(ttl-30,270)*1000 : 0;
  function destination(key,buffer,type,method){
    const sign=()=>storage.deliveryURL(key,buffer,type,method);
    if(!(reuse>0))return sign();
    const id=method+':'+key,hit=signed.get(id),time=now();
    if(hit && time>=hit.start && time-hit.start<reuse)return hit.url;
    if(signed.size>=512)signed.delete(signed.keys().next().value);
    const entry={start:time,url:Promise.resolve().then(sign)};
    signed.set(id,entry);
    entry.url.catch(()=>{if(signed.get(id)===entry)signed.delete(id);});
    return entry.url;
  }
  const deliver=async (res,buffer,format,allowed=()=>true,revalidate=false) => {
    const type = format === 'webp' ? 'image/webp' : 'image/jpeg';
    const hash = digest(buffer);
    // Use the exact protected derivative, never the source. Validate publication
    // even on a browser cache hit. A 304 needs no host bandwidth or OSS signature.
    const budget = res.locals?.previewBudget;
    if (budget && storage.provider === 'oss' && !process.env.CDN_BASE_URL) {
      if (!allowed()) return res.sendStatus(404);
      const etag = '"'+hash+'"';
      const matches = res.req.get('If-None-Match') === etag;
      if (matches) res.set('ETag',etag);
      const unchanged = matches && res.req.fresh;
      if (!unchanged) res.locals.admitted = budget.admit(buffer.length);
      if (unchanged || res.locals.admitted) {
        return res.set('Cache-Control','private, no-cache, must-revalidate').set('ETag',etag).type(type).send(buffer);
      }
      if (matches) res.removeHeader('ETag');
    }
    const url = await destination(hash+'.'+format,buffer,type,res.req.method==='HEAD'?'HEAD':'GET');
    // Even a conditional request must still be authorized after asynchronous I/O.
    if (!allowed()) return res.sendStatus(404);
    if (url) {
      if (res.locals) res.locals.remoteBytes = buffer.length;
      return res.redirect(302,url);
    }
    if (revalidate && storage.provider === 'local') res.set('Cache-Control','private, no-cache, must-revalidate');
    res.set('ETag','"'+hash+'"').type(type).send(buffer);
  };
  deliver.clear=()=>signed.clear();
  return deliver;
}
