// Shared, read-only views of the authenticated work library.
const el = (tag, text, cls) => {
  const item = document.createElement(tag);
  if (text) item.textContent = text;
  if (cls) item.className = cls;
  return item;
};
export const yearOf = work => work.year?.match(/\d{4}/)?.[0] || '';
const dateKey = work => {
  const parts = work.year?.match(/(\d{4})(?:\D+(\d{1,2}))?(?:\D+(\d{1,2}))?/);
  return parts ? +parts[1]*10000 + (+parts[2] || 0)*100 + (+parts[3] || 0) : 0;
};
export function filterWorks(works, filters, order = []) {
  const q = filters.search?.trim().toLocaleLowerCase();
  const matches = works.filter(w =>
    (!q || [w.title,w.location].join(' ').toLocaleLowerCase().includes(q)) &&
    (!filters.status || (w.status || 'published') === filters.status) &&
    (!filters.year || yearOf(w) === filters.year) &&
    (!filters.series || (w.seriesId || '-') === filters.series) &&
    ['kind','category','location'].every(key => !filters[key] || w[key] === filters[key]));
  const ranks = new Map(order.map((id,i)=>[id,i]));
  const compare = {
    upload: (a,b)=>(b.createdAt || '').localeCompare(a.createdAt || ''),
    taken: (a,b)=>dateKey(b)-dateKey(a),
    location: (a,b)=> (a.location || '\uffff').localeCompare(b.location || '\uffff','zh-CN'),
    custom: (a,b)=>(ranks.get(a.id) ?? Infinity)-(ranks.get(b.id) ?? Infinity)
  }[filters.sort];
  return compare ? matches.sort(compare) : matches;
}
export function moveWork(ids, id, target) {
  const result = [...ids], index = ids.indexOf(id);
  if (index !== -1 && target >= 0 && target < ids.length) {
    result.splice(index,1);
    result.splice(target,0,id);
  }
  return result;
}
export function rangeSelection(selected, works, anchor, end, checked) {
  const from = works.findIndex(w=>w.id===anchor), to = works.findIndex(w=>w.id===end);
  const next = new Set(selected);
  const range = from < 0 || to < 0 ? [{id:end}] : works.slice(Math.min(from,to),Math.max(from,to)+1);
  for (const {id} of range) checked ? next.add(id) : next.delete(id);
  return next.size > 200 ? null : next;
}
export function fillFacets(container, works, series) {
  const unique = fn => [...new Set(works.map(fn).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
  const facets = {
    kind: [['photo','摄影照片'],['panorama','360° 全景']],
    category: unique(w=>w.category),
    year: unique(yearOf).reverse(),
    location: unique(w=>w.location),
    series: [...(works.some(w=>!w.seriesId) ? [['-','未加入系列']] : []),
      ...series.filter(s=>works.some(w=>w.seriesId===s.id)).map(s=>[s.id,s.title])]
  };
  for (const select of container.querySelectorAll('[data-facet]')) {
    const value = select.value;
    const choices = facets[select.dataset.facet];
    select.replaceChildren(select.options[0], ...choices.map(v => Array.isArray(v) ? new Option(v[1],v[0]) : new Option(v,v)));
    select.value = [...select.options].some(o=>o.value===value) ? value : '';
  }
}

let portfolio;
export function setLibrary(data) { portfolio = data; }

// The existing forms keep their own validation, autosave and submit handlers.
export function bindPicker(select, title, unavailable='') {
  select.hidden = true;
  // An unmatched value looks empty but is omitted entirely by FormData.
  if(select.selectedIndex<0 && select.options[0]?.value==='')select.selectedIndex=0;
  let trigger = select.nextElementSibling;
  if (!trigger?.classList.contains('photo-field')) {
    trigger = el('button', '', 'photo-field');
    trigger.type = 'button';
    select.after(trigger);
  }
  trigger.setAttribute('aria-haspopup','dialog');
  trigger.disabled=!!unavailable;
  trigger.classList.toggle('picker-unavailable',!!unavailable);
  if(unavailable){
    trigger.textContent=unavailable;
    trigger.setAttribute('aria-label',title+'，'+unavailable);
    trigger.onclick=null;
    return;
  }
  const selected = portfolio.works.find(w=>w.id===select.value && w.status!=='draft');
  const label = select.selectedOptions[0]?.textContent || select.options[0]?.textContent || '选择作品';
  trigger.replaceChildren();
  if (selected) {
    const image = el('img');
    image.alt = '';
    image.src = selected.preview;
    trigger.append(image);
  }
  trigger.append(el('span',label),el('b','选图'));
  trigger.setAttribute('aria-label',title + '，' + label);
  trigger.onclick = () => {
    const ids = new Set([...select.options].map(o=>o.value));
    openPicker(title, portfolio.works.filter(w=>ids.has(w.id) && w.status!=='draft'),select.value,select.options[0]?.textContent,id=>{
      if (select.selectedIndex>=0 && select.value === id) return;
      select.value = id;
      select.dispatchEvent(new Event('input',{bubbles:true}));
      select.dispatchEvent(new Event('change',{bubbles:true}));
      bindPicker(select,title);
    });
  };
}

// Exclude occupied slots for both add and replace. Replacements are staged
// locally, with the same explicit save and conflict handling as reordering.
export function slotPicker(select,title,candidates,ids,limit,add){
  const available=candidates.filter(w=>!ids.includes(w.id));
  const full=ids.length>=limit;
  const all=candidates.length && !available.length;
  const message=all?'已选全部 '+ids.length+' 幅':!candidates.length?'暂无已发布作品':full?'已达 '+limit+' 幅上限，可在上方替换':'';
  bindPicker(select,title,message);
  add.disabled=!!message;
  return (parent,current,replace)=>{
    if(!available.length)return;
    const change=el('button','替换','quiet replace-slot');
    change.type='button';
    change.setAttribute('aria-label','替换 '+current.title);
    change.onclick=()=>openPicker('替换「'+current.title+'」',available,'','选择替换作品',id=>{
      if(id && available.some(w=>w.id===id))replace(id);
    });
    parent.append(change);
  };
}

export function openPicker(title, works, initial, fallback, apply) {
  const modal = el('dialog', '', 'photo-picker');
  modal.setAttribute('aria-labelledby','picker-title');
  modal.innerHTML = '<header><h2 id="picker-title"></h2><button type="button" aria-label="关闭选图">×</button></header>' +
    '<div class="picker-controls"><input type="search" aria-label="搜索图库" placeholder="搜索作品名或拍摄地点" autofocus><button class="secondary" aria-expanded="false">筛选</button></div>' +
    '<div class="picker-facets" hidden></div><div class="picker-result" role="status"></div><div class="picker-scroll"><div class="picker-grid"></div></div>' +
    '<footer><button class="quiet picker-reset">恢复默认</button><span></span><button class="secondary picker-cancel">取消</button><button class="primary picker-done">确认选择</button></footer>';
  const find = s=>modal.querySelector(s);
  const grid = find('.picker-grid'), facets = find('.picker-facets'), search = find('input');
  let chosen = initial;
  find('h2').textContent = title;
  for (const [key, label] of Object.entries({kind:'全部类型',category:'全部题材',location:'全部地点',year:'全部年份',series:'全部系列'})) {
    const field = el('select');
    field.dataset.facet = key;
    field.setAttribute('aria-label',label);
    field.append(new Option(label,''));
    facets.append(field);
  }
  fillFacets(facets,works,portfolio.series || []);
  const clear = el('button','重置筛选','quiet');
  facets.append(clear);
  const more = find('.picker-controls button');
  more.onclick = ()=>{
    facets.hidden = !facets.hidden;
    more.setAttribute('aria-expanded',String(!facets.hidden));
  };
  const update = ()=>{
    const chosenWork = works.find(w=>w.id===chosen);
    find('footer span').textContent = chosenWork?.title || (!chosen ? fallback : '请重新选择');
    find('.picker-done').disabled = chosen ? !chosenWork : !initial;
    for(const button of grid.querySelectorAll('[data-id]')) button.setAttribute('aria-pressed',String(button.dataset.id===chosen));
  };
  const render = ()=>{
    const filters = Object.fromEntries([...facets.querySelectorAll('select')].map(s=>[s.dataset.facet,s.value]));
    const count = Object.values(filters).filter(Boolean).length;
    more.textContent = count ? '筛选 · '+count : '筛选';
    const results = filterWorks(works,{...filters,search:search.value});
    find('.picker-result').textContent = results.length ? results.length+' 幅可选' : works.length ? '没有符合条件的作品，请调整搜索或筛选。' : '暂无可选作品，请检查发布状态或所属系列。';
    grid.replaceChildren();
    find('.picker-scroll').scrollTop = 0;
    let offset = 0;
    const append = ()=>{
      const batch = results.slice(offset,offset+36);
      for(const work of batch) {
        const card = el('button','','picker-tile'), image = el('img');
        image.loading = 'lazy';
        image.src = work.preview;
        image.alt = '';
        card.dataset.id = work.id;
        const detail = [work.status==='draft'?'未发布':null,work.kind==='panorama'?'360°':null,work.location,work.year].filter(Boolean).join(' · ');
        card.append(image,el('strong',work.title),el('small',detail || work.category));
        card.onclick = ()=>{chosen=work.id;update();};
        grid.append(card);
      }
      offset += batch.length;
      if(offset < results.length) {
        const load = el('button','加载更多作品','secondary picker-load');
        load.onclick = ()=>{
          const start=offset;
          load.remove();append();
          grid.children[start]?.focus({preventScroll:true});
        };
        grid.append(load);
      }
      update();
    };
    append();
  };
  clear.onclick = ()=>{search.value='';for(const s of facets.querySelectorAll('select')) s.value='';render();};
  search.oninput = facets.onchange = render;
  find('.picker-reset').textContent = initial ? '清除选择' : '使用默认';
  find('.picker-reset').title = fallback;
  find('.picker-reset').hidden = !initial;
  find('.picker-reset').onclick = ()=>{chosen='';update();};
  find('.picker-cancel').onclick = find('header button').onclick = ()=>modal.close();
  find('.picker-done').onclick = ()=>{modal.close();apply(chosen);};
  modal.onclose = ()=>modal.remove();
  document.body.append(modal);
  render();
  modal.showModal();
}
