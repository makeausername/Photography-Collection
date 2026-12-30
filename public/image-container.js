// Losslessly copy image data and colour information, never thumbnails, location,
// text or appended files. Shared by the upload page and the server. The server
// also validates and decodes the result with Sharp before committing anything.
const ascii = new TextDecoder('latin1');
function check(ok) {
  if (!ok) throw Error('图片格式不完整，请重新导出静态 JPG、PNG 或 WebP');
}

function jpeg(bytes, view) {
  const parts = [bytes.subarray(0,2)];
  let p = 2, scanned = false;
  while (p < bytes.length) {
    check(bytes[p] === 255);
    while (bytes[p] === 255) p++;
    const mark = bytes[p++], start = p-2;
    if (mark === 0xd9) {
      check(scanned);
      parts.push(bytes.subarray(start,p));
      return parts;
    }
    check(p+2 <= bytes.length);
    const length = view.getUint16(p);
    check(length >= 2 && p+length <= bytes.length);
    const tag = ascii.decode(bytes.subarray(p+2,p+14));
    // Keep ICC profiles and Adobe's colour transform. APP0 can contain a thumbnail.
    const keep = (mark === 0xe2 && tag === 'ICC_PROFILE\0') ||
      (mark === 0xee && length === 14 && tag.startsWith('Adobe')) ||
      (mark !== 0xfe && (mark < 0xe0 || mark > 0xef));
    p += length;
    if (mark === 0xda) {
      scanned = true;
      // A progressive JPEG can have additional metadata between scans.
      while (p < bytes.length) {
        p = bytes.indexOf(255,p);
        check(p >= 0);
        const next = bytes[p+1];
        if (next !== 0 && !(next >= 0xd0 && next <= 0xd7)) break;
        p += 2;
      }
    }
    if (keep) parts.push(bytes.subarray(start,p));
  }
  check(false);
}

export function cleanImage(bytes) {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  check(bytes.length >= 12);
  if (view.getUint16(0) === 0xffd8) return {format:'jpeg',parts:jpeg(bytes,view)};
  const webp = view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250;
  check(webp || (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a));
  const header = new Uint8Array(bytes.subarray(0,webp?12:8));
  const parts = [header];
  let p = header.length, pixels = false;
  const end = webp ? view.getUint32(4,true)+8 : bytes.length;
  check(end <= bytes.length);
  while (p+8 <= end) {
    const offset = p+(webp?0:4);
    const type = ascii.decode(bytes.subarray(offset,offset+4));
    const len = view.getUint32(p+(webp?4:0),webp);
    const next = p+len+(webp ? 8+len%2 : 12);
    check(next <= end);
    if (['acTL','ANIM','ANMF'].includes(type)) throw Error('请选择静态图片，暂不支持动画');
    if (webp) {
      if (type === 'VP8X') {
        check(len === 10 && !(bytes[p+8]&2));
        const ext = new Uint8Array(bytes.subarray(p,next));
        ext[8] &= ~12; // Clear the EXIF and XMP flags.
        parts.push(ext);
      } else if (['ICCP','ALPH','VP8 ','VP8L'].includes(type)) {
        if (type.startsWith('VP8')) pixels = true;
        parts.push(bytes.subarray(p,next));
      }
    } else if (['IHDR','PLTE','tRNS','iCCP','sRGB','gAMA','cHRM','cICP','IDAT','IEND'].includes(type)) {
      parts.push(bytes.subarray(p,next));
      if (type === 'IDAT') pixels = true;
      if (type === 'IEND') {
        check(pixels && !len);
        return {format:'png',parts};
      }
    }
    p = next;
  }
  check(webp && pixels && p === end);
  new DataView(header.buffer).setUint32(4,parts.reduce((n,b)=>n+b.length,0)-8,true);
  return {format:'webp',parts};
}
