export const statusOf = work => work.status || 'published';

export function usageMap(portfolio) {
  const {works,settings,series,journal,heroSlides} = portfolio;
  const uses = new Map();
  function mark(id,role) {
    if (!id) return;
    if (!uses.has(id)) uses.set(id,new Set());
    uses.get(id).add(role);
  }
  for(const [kind,key,max] of [['photo','featuredPhotos',6],['panorama','featuredPanoramas',3]]) {
    const ids = settings[key] || portfolio.autoFeatured?.[kind] || works.filter(w=>w.kind===kind && statusOf(w)==='published').slice(0,max).map(w=>w.id);
    for(const id of ids) mark(id,'精选');
  }
  for(const slide of heroSlides || []) mark(slide.workId,'轮播');
  for(const group of series || []) mark(group.coverWorkId,'系列封面');
  for(const item of journal || []) for(const version of [item.draft,item.live]) {
    mark(version?.coverWorkId,'随记');
    for(const block of version?.blocks || []) mark(block.workId,'随记');
  }
  mark(settings.coverWorkId,'备用封面');
  mark(settings.shareCoverWorkId,'分享封面');
  return uses;
}
