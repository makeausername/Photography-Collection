import { resolveHeroSlides, varied } from './hero.mjs';
import { categoryOptions } from '../public/categories.js';
import { catalogOf, memoized, publishedKind } from './catalog.mjs';
import { orderSeriesWorks, sortSeriesWorks } from './work-lifecycle.mjs';

export const isPublished = work => work.status !== 'draft';
export const workYear = work => String(work.year || '').match(/\b(?:19|20)\d{2}\b/)?.[0] || String(work.year || '');
export const publicWork = ({ uploadId, sourceHash, tour, extraHotspots,hotspotTarget,hotspotYaw,hotspotPitch, ...work }) => ({ ...work, image: `/media/${encodeURIComponent(work.id)}/image.jpg`, preview: `/media/${encodeURIComponent(work.id)}/preview.jpg` });
export function seriesMembers(db, id) {
  return orderSeriesWorks(db,id).filter(work=>isPublished(work) && work.seriesId===id);
}
export function queryWorks(db, query = {}) {
  const kind = query.kind === 'panorama' ? 'panorama' : 'photo';
  const q = typeof query.q === 'string' ? query.q.trim().toLocaleLowerCase().slice(0, 100) : '';
  const candidates = publishedKind(db,kind);
  const ordered = query.series ? orderSeriesWorks(db,query.series) : query.sort === 'latest' ? [...candidates].sort((a,b)=>(b.createdAt || '').localeCompare(a.createdAt || '')) : candidates;
  if (!query.series && !query.location && !query.year && !query.category && !q) return ordered;
  return ordered.filter(work => isPublished(work) && work.kind === kind &&
    (!query.location || work.location === query.location) && (!query.year || workYear(work) === query.year) &&
    (!query.category || work.category === query.category) && (!query.series || work.seriesId === query.series) &&
    (!q || [work.title, work.location, work.year].join(' ').toLocaleLowerCase().includes(q)));
}
export function libraryPage(db, query = {}) {
  const page = Math.max(1, Math.min(1000000, Number.parseInt(query.page, 10) || 1));
  const works = queryWorks(db, query);
  const limit = query.kind === 'panorama' ? 3 : works.length>24 ? 12 : 6;
  return { works: works.slice((page - 1) * limit, page * limit).map(publicWork), total: works.length, page, pages: Math.ceil(works.length / limit), limit };
}
export function featured(db,kind) {
  return memoized(db,kind === 'panorama' ? 'featuredPanoramas' : 'featuredPhotos',()=>selectFeatured(db,kind));
}
function selectFeatured(db, kind) {
  const key = kind === 'panorama' ? 'featuredPanoramas' : 'featuredPhotos', max = kind === 'panorama' ? 3 : 6;
  const candidates = publishedKind(db,kind);
  if(kind==='photo' && candidates.length>=12 && !Array.isArray(db.settings[key])){
    const heroIds=new Set(resolveHeroSlides(db).map(slide=>slide.workId));
    return varied(candidates,max,candidates.filter(w=>heroIds.has(w.id))).map(publicWork);
  }
  return (Array.isArray(db.settings[key]) ? db.settings[key].map(id => candidates.find(work => work.id === id)).filter(Boolean) : candidates.slice(0, max)).map(publicWork);
}
export function publicSeries(db) {
  return memoized(db, 'series', () => collectSeries(db));
}
function collectSeries(db) {
  const entries = (db.series || []).filter(series => series.status === 'published');
  if (!entries.length) return [];
  const { bySeries } = catalogOf(db);
  return entries.flatMap(series => {
    const works = sortSeriesWorks([...(bySeries.get(series.id) || [])],series);
    if (!works.length) return [];
    const cover = works.find(work => work.id === series.coverWorkId) || works[0];
    return [{ id: series.id, title: series.title, description: series.description, location:series.location || '', period:series.period || '', count: works.length, cover: publicWork(cover) }];
  });
}
export function siteData(db, settings) {
  const photos = publishedKind(db,'photo');
  const categories = categoryOptions(photos,settings,true);
  const hero = photos.find(work => work.id === settings.coverWorkId) || photos[0];
  const heroSlides = resolveHeroSlides(db).map(slide => ({...slide, work: publicWork(photos.find(work => work.id === slide.workId))}));
  return { settings, categories, heroSlides, hero: hero ? publicWork(hero) : null, photos: featured(db, 'photo'), panoramas: featured(db, 'panorama'), series: publicSeries(db), totalPhotos: photos.length, totalPanoramas: publishedKind(db,'panorama').length };
}
