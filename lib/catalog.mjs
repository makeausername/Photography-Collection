// Only committed, immutable server snapshots are indexed. Migration scripts and
// tests may still edit their plain snapshots in place.
const snapshots = new WeakMap();

export function indexSnapshot(db, previous) {
  const prior = previous && snapshots.get(previous);
  const catalog = prior && previous.works === db.works ? prior.catalog : build(db.works);
  snapshots.set(db, { catalog });
  return db;
}

function build(works) {
  const byId = new Map(), bySeries = new Map(), photo = [], panorama = [];
  for (const work of works) {
    byId.set(work.id, work);
    if (work.status === 'draft') continue;
    if (work.kind === 'photo') photo.push(work);
    if (work.kind === 'panorama') panorama.push(work);
    if (work.seriesId) {
      if (!bySeries.has(work.seriesId)) bySeries.set(work.seriesId, []);
      bySeries.get(work.seriesId).push(work);
    }
  }
  return { byId, bySeries, photo, panorama };
}

export const catalogOf = db => snapshots.get(db)?.catalog ?? build(db.works);
export function publishedKind(db,kind) {
  return snapshots.get(db)?.catalog[kind] ?? db.works.filter(w=>w.kind===kind && w.status!=='draft');
}
export function workById(db,id) {
  const snapshot = snapshots.get(db);
  return snapshot ? snapshot.catalog.byId.get(id) : db.works.find(w=>w.id===id);
}
export function publicById(db,id,kind) {
  const work = workById(db,id);
  if (work && work.status !== 'draft' && (!kind || work.kind === kind)) return work;
}
export function memoized(db, key, compute) {
  const snapshot = snapshots.get(db);
  if (!snapshot) return compute();
  return snapshot[key] ??= compute();
}
