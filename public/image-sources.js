// Width descriptors describe the encoded image, including portrait and small sources.
export function imageSources(url, work, max) {
  const widthAt = edge => work.width && work.height ? Math.max(1,Math.round(work.width * Math.min(1,edge/Math.max(work.width,work.height)))) : edge;
  const bound = widthAt(max);
  const sources = new Map([[480,480],[960,960]]);
  if(max>1600)sources.set(widthAt(1600),1600);
  return [...[...sources].filter(([width])=>width<bound).sort(([a],[b])=>a-b)
    .map(([width,size])=>`${url}?w=${size} ${width}w`),`${url} ${bound}w`].join(', ');
}
