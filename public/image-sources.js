// Two proportional crops (server and CSS) share the same object-position.
export const phoneMedia='(max-width: 500px) and (max-aspect-ratio: 4/7) and (min-resolution: 1.5dppx)';
export const phoneCover=work=>work.width>=1400 && work.width/work.height>1.45;

// Width descriptors describe the encoded image, including portrait and small sources.
export function imageSources(url, work, max) {
  const widthAt = edge => work.width && work.height ? Math.max(1,Math.round(work.width * Math.min(1,edge/Math.max(work.width,work.height)))) : edge;
  const bound = widthAt(max);
  const sources = new Map([[480,480],[960,960]]);
  if(max>1600)sources.set(widthAt(1600),1600);
  return [...[...sources].filter(([width])=>width<bound).sort(([a],[b])=>a-b)
    .map(([width,size])=>`${url}?w=${size} ${width}w`),`${url} ${bound}w`].join(', ');
}
