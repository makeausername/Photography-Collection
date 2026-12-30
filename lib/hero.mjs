import { memoized, publishedKind } from './catalog.mjs';

const photo = work => work.kind === 'photo' && work.status !== 'draft';
const center = id => ({ workId: id, x: 50, y: 50, mobileX: 50, mobileY: 50 });

// Favour a different place and subject for each automatic pick. Stable tie order.
export function varied(photos,count,chosen=[]){
  const result=[],used=new Set(chosen.map(w=>w.id));
  const places=new Set(chosen.map(w=>w.location)),subjects=new Set(chosen.map(w=>w.category));
  while(result.length<count){
    let best,score=-1;
    for(const work of photos){
      if(used.has(work.id))continue;
      const value=(work.location&&!places.has(work.location)?2:0)+(work.category&&!subjects.has(work.category)?1:0);
      if(value>score){best=work;score=value;}
    }
    if(!best)break;
    result.push(best);used.add(best.id);places.add(best.location);subjects.add(best.category);
  }
  return result;
}

export function resolveHeroSlides(db) {
  return memoized(db, 'slides', () => selectSlides(db));
}

function selectSlides(db) {
  const photos = publishedKind(db,'photo');
  const fallback = photos.find(work => work.id === db.settings.coverWorkId) || photos[0];
  const configured = db.settings.heroSlides;
  if (Array.isArray(configured)) {
    const slides = configured.filter(slide => photos.some(work => work.id === slide.workId)).slice(0, 5);
    return slides.length ? slides : fallback ? [center(fallback.id)] : [];
  }
  if(photos.length>=12 && !db.settings.featuredPhotos){
    return [fallback,...varied(photos,4,[fallback])].map(work=>center(work.id));
  }
  if (!fallback) return [];
  const ids = new Set([fallback.id]);
  const eligible = new Set(photos.map(work => work.id));
  for (const id of db.settings.featuredPhotos || []) {
    if (eligible.has(id)) ids.add(id);
    if (ids.size === 3) break;
  }
  for (const id of eligible) {
    if (ids.size === 3) break;
    ids.add(id);
  }
  return [...ids].map(center);
}

export function parseHeroSlides(slides, works) {
  if (!Array.isArray(slides) || slides.length > 5) throw Error('封面轮播最多选择 5 张照片');
  const ids = new Set();
  return slides.map(slide => {
    if (!slide || typeof slide !== 'object' || ids.has(slide.workId) || !works.some(work => work.id === slide.workId && photo(work))) throw Error('请选择不重复的已发布照片');
    ids.add(slide.workId);
    const result = { workId: slide.workId };
    for (const key of ['x', 'y', 'mobileX', 'mobileY']) {
      const value = slide[key];
      if (!Number.isInteger(value) || value < 0 || value > 100) throw Error('画面位置应在 0～100 之间');
      result[key] = value;
    }
    return result;
  });
}

export function parseHeroPlayback(body, previous = {}) {
  const heroAutoplay = body.heroAutoplay ?? previous.heroAutoplay ?? 'on';
  const heroInterval = Number(body.heroInterval ?? previous.heroInterval ?? 7);
  if (!['on', 'off'].includes(heroAutoplay)) throw Error('请选择是否自动播放');
  if (!Number.isInteger(heroInterval) || heroInterval < 3 || heroInterval > 30) throw Error('每张照片的停留时间应为 3～30 秒');
  return { heroAutoplay, heroInterval };
}
