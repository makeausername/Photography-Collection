// Capture the payload before locking. Disabled fields are omitted by FormData.
// Restore only the controls we locked, including on a rejected request.
export async function withLockedControls(container, submit) {
  const controls = [...container.querySelectorAll('input, select, textarea, button')]
    .filter(control => !control.disabled);
  container.setAttribute('aria-busy', 'true');
  for (const control of controls) control.disabled = true;
  try {
    return await submit();
  } finally {
    for (const control of controls) control.disabled = false;
    container.removeAttribute('aria-busy');
  }
}

export function linkableSeries({works, series = []}) {
  const visible = new Set(works.filter(work => work.status !== 'draft').map(work => work.seriesId));
  return series.filter(item => item.status === 'published' && visible.has(item.id));
}

// Preserve the editor's ordering for surviving members, then append newcomers.
export function mergeSeriesOrder(order, members) {
  const remaining = new Set(members.map(work => work.id));
  const kept = order.filter(id => remaining.delete(id));
  return [...kept, ...remaining];
}

// Rebase only edits the user actually made. A stale form never inherits
// permission to publish over a newer visibility decision.
export function reconcileEdit(base, draft, latest) {
  const fields = {}, conflicts = [];
  for (const [key, value] of Object.entries(draft)) {
    const before = base[key] ?? '', now = latest[key] ?? '';
    if (value === before) fields[key] = now;
    else if (key === 'status') fields[key] = value === 'draft' ? 'draft' : now;
    else {
      fields[key] = value;
      if (before !== now && now !== value) conflicts.push(key);
    }
  }
  return {fields, conflicts};
}

// Only apply acknowledged writes. The subsequent GET can fail independently.
export function applyLibraryChange(portfolio, {saved = [], restored, index, trashed, purged, first, series, profile}) {
  const updates = new Map(saved.map(work => [work.id,work]));
  const works = portfolio.works.filter(w => w.id !== trashed?.id && w.id !== restored?.id && w.id !== first?.id)
    .map(w => updates.get(w.id) || w);
  if (restored) works.splice(Math.min(index ?? 0,works.length),0,restored);
  if (first) works.unshift(first);
  const trash = (portfolio.trash || []).filter(w => w.id !== restored?.id && w.id !== purged && w.id !== trashed?.id && w.id !== first?.id);
  if (trashed) trash.unshift(trashed);
  const next={...portfolio,works,trash};
  if(series){
    next.series=[...(portfolio.series||[])];
    const position=next.series.findIndex(s=>s.id===series.id);
    if(position<0)next.series.push(series);
    else next.series[position]=series;
  }
  if(profile)next.settings={...portfolio.settings,...profile};
  return next;
}

export function emptyDraft(draft) {
  return ![draft.title, draft.excerpt, draft.coverWorkId, draft.seriesId].some(value => value?.trim())
    && draft.blocks.every(block => !block.text?.trim() && !block.workId?.trim() && !block.caption?.trim());
}

// A save may finish with more edits in the editor. Never replace it until those
// edits have an acknowledged revision, including when autosave was already busy.
export async function flushDraft(pending, isDirty, save) {
  if (pending) await pending;
  while (isDirty()) await save();
}

// Three-way merge, treating each ordered list as one field. Never retry a
// rejected write automatically or reapply an older selection over a newer one.
export function mergeConfig(base, draft, latest) {
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const fields={},conflicts=[];
  let dirty=false;
  for(const [key,value] of Object.entries(draft)){
    const changed=!same(value,base[key]);
    const external=!same(latest[key],base[key]);
    if(changed && external && !same(value,latest[key]))conflicts.push(key);
    fields[key]=changed && !external ? value : latest[key];
    if(!same(fields[key],latest[key]))dirty=true;
  }
  return {fields,conflicts,dirty};
}
export function conflictNotice(name,merged){
  return name+'已在其他窗口更新，本次未保存。'+
    (merged.conflicts.length?'冲突项使用了最新版。':'')+
    (merged.dirty?'已保留其余修改，请核对后再保存。':'已载入最新内容，请核对。');
}

export function reconcileSettings(submitted, current, saved) {
  const fields = {};
  let dirty = false;
  for (const [key, value] of Object.entries(current)) {
    const stored = String(saved[key] ?? '');
    fields[key] = value === submitted[key] ? stored : value;
    if (fields[key] !== stored) dirty = true;
  }
  return { fields, dirty };
}
