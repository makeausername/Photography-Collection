import { bindPhotoSwipe } from './photo-gestures.js';
import { track } from './insights.js';
import { loadBrowseState, saveBrowseState } from './browse-state.js';
import { mountHero } from './hero.js';
import { openShare } from './share.js';
import { imageSources } from './image-sources.js';
const $ = s => document.querySelector(s);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const page = document.body.dataset.page || 'home';
let seriesId = document.body.dataset.seriesId || '';
const browseKey=location.pathname+location.search;
const returning=performance.getEntriesByType('navigation')[0]?.type==='back_forward';
const savedBrowse=returning?loadBrowseState(browseKey):null;
let place=initialValue('location'),year=initialValue('year'),sort=initialValue('sort');
function initialValue(key){return new URLSearchParams(location.search).get(key)||'';}
const initial = new URLSearchParams(location.search);
let selected = initial.get('category') || '', query = initial.get('q') || '', portfolio, player, currentWork, lastFocus, toastTimer, neighbors = {}, viewerTicket = 0;
const initialPage = Math.max(1, Math.min(1000000, parseInt(initial.get('page'), 10) || 1));
const collections = {
  photo: { target:$('#gallery'), pagination:$('#gallery-pagination'), progress:$('#gallery-progress'), button:$('#load-more'), card:photoCard },
  panorama: { target:$('#pano-gallery'), pagination:$('#pano-pagination'), progress:$('#pano-progress'), button:$('#pano-load-more'), card:panoCard }
};
let viewerScope, viewerRequest;
async function fetchJSON(url) { const response = await fetch(url); if (!response.ok) throw Error('暂时无法加载，请重试。'); return response.json(); }
function toast(message) { const notice = $('#toast'); (document.fullscreenElement || ($('#viewer-dialog').open ? $('#viewer-dialog') : document.body)).append(notice); notice.textContent = message; notice.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => notice.hidden = true, 3500); }
function params(kind, number) { const p = new URLSearchParams(); if(kind)p.set('kind',kind);if(number)p.set('page',number);if(selected)p.set('category',selected);if(query)p.set('q',query);if(seriesId)p.set('series',seriesId);if(place)p.set('location',place);if(year)p.set('year',year);if(sort)p.set('sort',sort);return p; }
function image(work, preview = true) { const img = el('img'); img.src = preview ? work.preview : work.image; if(preview || work.kind === 'photo'){img.srcset = imageSources(img.getAttribute('src'),work,preview?1200:portfolio.settings.displayMax);img.sizes=preview?'(max-width:700px) 90vw,30vw':'100vw';} if(work.width && work.height){img.width=work.width;img.height=work.height;}img.alt=work.title;img.loading='lazy';img.decoding='async';img.dataset.artwork='';img.draggable=portfolio.settings.imageGuard!=='on';return img; }
function workLink(work, cls) { const a=el('a',cls);a.href='/work/'+encodeURIComponent(work.id);a.dataset.workId=work.id;a.setAttribute('aria-label',(work.kind==='photo'?'查看作品：':'进入360度全景：')+work.title);a.onclick=e=>{if(e.button||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;e.preventDefault();open(work);};return a; }
function photoCard(work) { const a=workLink(work,'photo-card'), frame=el('div','photo-frame'), meta=el('div','card-meta');frame.append(image(work),el('span','photo-open','↗'));meta.append(el('h3','',work.title),el('p','',[work.location,work.year].filter(Boolean).join(' / ')));a.append(frame,meta);return a; }
function panoCard(work) { const a=workLink(work,'pano-card'), content=el('div','pano-content'), copy=el('div');copy.append(el('p','','360° 全景'),el('h3','',work.title),el('p','',work.location));content.append(copy,el('span','pano-enter','进入全景 ↗'));a.append(image(work),content);return a; }
function renderCollection(kind, data, append = false, restore = false) {
  const list = collections[kind];
  const {target, pagination, progress, button, card, firstPage} = list;
  const {works, total, limit} = data;
  const cards = works.map(card);
  if (append) {
    target.append(...cards);
    if (!restore) cards[0]?.focus({preventScroll:true});
  } else {
    target.replaceChildren(...cards);
    if (!works.length) target.append(el('p','empty-state',total ? '这一页没有作品。' : '没有符合条件的作品。'));
  }
  list.page = data.page;
  list.pages = data.pages;
  list.total = total;
  list.count = (append ? list.count : 0) + works.length;
  if (kind === 'photo') {
    $('#photo-count').hidden = page === 'home';
    $('#photo-count').textContent = page === 'home' ? '' : total+' 幅作品';
    if (!append) $('#demo-note').hidden = true;
    if (works.some(w=>w.demo)) $('#demo-note').hidden = false;
  } else if (page === 'series') target.closest('section').hidden = !total;
  if (page === 'home') return;
  pagination.hidden = !total;
  button.hidden = list.page >= list.pages;
  if (firstPage === 1) {
    progress.textContent = '已显示 '+list.count+' / '+total+' 幅'+(list.count === total ? ' · 已全部显示' : '');
  } else {
    const offset = (firstPage-1)*limit;
    progress.textContent = list.count ? '第 '+(offset+1)+'–'+(offset+list.count)+' 幅 / 共 '+total+' 幅' : '共 '+total+' 幅';
    if (!append && total) {
      const prev = el('a','load-more',list.count ? '← 上一页' : '返回第一页');
      const url = new URL(location.href);
      if (list.count && firstPage > 2) url.searchParams.set('page',firstPage-1);
      else url.searchParams.delete('page');
      prev.href = url.href;
      button.before(prev);
    }
  }
}
function filterButtons(){const target=$('#filters');if(!target)return;target.hidden=page==='home';target.replaceChildren(...['',...portfolio.categories].map(category=>{const b=el('button','filter'+(selected===category?' active':''),category||'全部');b.setAttribute('aria-pressed',String(selected===category));b.onclick=()=>{selected=category;updateURL();filterButtons();loadLists();};return b;}));}
function updateURL(){const p=params();p.delete('series');history.replaceState(null,'',location.pathname+(p.size?'?'+p:'')+location.hash);$('#clear-search')?.toggleAttribute('hidden',!query);}
// A new filter owns both the cards and the pager. Only commit a page after it loads.
async function loadList(kind, firstPage = 1, restoreTo = firstPage, append = false) {
  const list = collections[kind];
  const {target, pagination, button} = list;
  if (!target) return;
  if (append && (list.request || !list.page || list.page >= list.pages)) return;
  list.request?.abort();
  const request = list.request = new AbortController();
  let timeout;
  button.disabled = true;
  target.setAttribute('aria-busy','true');
  if (!append) {
    const initialRender = list.firstPage === undefined;
    list.firstPage = firstPage;
    list.page = list.pages = list.count = 0;
    pagination.hidden = true;
    pagination.querySelector('a')?.remove();
    if (kind === 'photo') {
      $('#photo-count').textContent = '';
      $('#demo-note').hidden = true;
    }
    if (page === 'series') target.closest('section').hidden = false;
    // Server-rendered links already match the initial URL. Only clear stale results.
    if (!initialRender || !target.querySelector('[data-work-id]')) {
      target.replaceChildren(el('p','empty-state','正在加载作品…'));
    }
  }
  try {
    do {
      const number = list.page ? list.page+1 : firstPage;
      timeout = setTimeout(()=>request.abort(),12000);
      const response = await fetch('/api/library?'+params(kind,number), {signal:request.signal});
      if (!response.ok) throw Error();
      const data = await response.json();
      clearTimeout(timeout);
      if (list.request !== request) return;
      if (list.page && data.total !== list.total) {
        toast('作品数量有变化，已重新加载列表。');
        return loadList(kind,list.firstPage);
      }
      renderCollection(kind, data, !!list.page, !append);
    } while (list.page < restoreTo && list.page < list.pages);
  } catch {
    if (list.request !== request) return;
    if (list.page) {
      toast('暂时无法加载，请再次点击加载更多。');
    } else {
      const retry = el('button','load-more','重新加载');
      retry.type='button';
      retry.onclick=async()=>{
        await loadList(kind,firstPage,restoreTo);
        if (document.activeElement === document.body) target.querySelector('a,button')?.focus();
      };
      target.replaceChildren(el('p','empty-state','暂时无法加载，请重试。'),retry);
    }
  } finally {
    clearTimeout(timeout);
    if (list.request === request) {
      list.request = null;
      target.removeAttribute('aria-busy');
      button.disabled = !list.page || list.page >= list.pages;
    }
  }
}
async function loadLists(firstPage = 1, saved = null) {
  await Promise.all(Object.keys(collections).map(kind =>
    loadList(kind,firstPage,Math.min(saved?.[kind === 'photo' ? 'photoPage' : 'panoPage'] || firstPage,firstPage+99))));
}
function renderHome() {
  for (const [kind,works,total,href,label] of [
    ['photo',portfolio.photos,portfolio.totalPhotos,'/works','浏览全部摄影作品 →'],
    ['panorama',portfolio.panoramas,portfolio.totalPanoramas,'/panoramas','浏览全部全景 →']
  ]) {
    renderCollection(kind,{works,total});
    const target = collections[kind].pagination;
    target.hidden = false;
    const a = el('a','text-link',label);
    a.href = href;
    target.replaceChildren(a);
  }
}
async function init(){
  portfolio=await fetchJSON('/api/site');
  if (['works','panoramas','series'].includes(page)) {
    for (const nav of document.querySelectorAll('.page-links')) nav.hidden = true;
  }
  document.body.classList.toggle('protect-images',portfolio.settings.imageGuard==='on');
  for(const img of document.querySelectorAll('img[data-artwork]'))img.draggable=portfolio.settings.imageGuard!=='on';
  filterButtons();
  if(page==='series')$('#works-title').textContent='系列作品';
  if($('#search-query')){$('#search-query').value=query;$('#clear-search').hidden=!query;$('#public-search').onsubmit=e=>{e.preventDefault();query=$('#search-query').value.trim();updateURL();loadLists();};$('#clear-search').onclick=()=>{$('#search-query').value=query='';updateURL();loadLists();};}
  if(page==='home'){
    mountHero(portfolio.heroSlides || [], portfolio.settings, work => open(work, null, 'hero'));
    renderHome();
  }else if(['works','panoramas','series'].includes(page)){
    void mountBrowseFilters();
    await loadLists(initialPage,savedBrowse);
    if (savedBrowse && browseKey === location.pathname+location.search) {
      await Promise.all([...document.querySelectorAll('main img')].filter(img=>img.getBoundingClientRect().top<savedBrowse.y+innerHeight).map(img=>Promise.race([img.decode().catch(()=>{}),new Promise(r=>setTimeout(r,1500))])));
      if (browseKey === location.pathname+location.search && !viewer.open) scrollTo(0,savedBrowse.y||0);
    }
  }
  if(page==='work'){
    const info=await fetchJSON('/api/work/'+encodeURIComponent(document.body.dataset.workId));seriesId=info.work.seriesId || '';track('view',info.work.id);$('#detail-view').onclick=()=>open(info.work, info);$('#detail-share').onclick=()=>openShare(info.work);
    if(initial.get('share')==='wechat'){history.replaceState(null,'',location.pathname);openShare(info.work);}
  }
  if(page==='about'&&initial.get('work')){
    try{const info=await fetchJSON('/api/work/'+encodeURIComponent(initial.get('work')));$('#contact-context').textContent='咨询作品：'+info.work.title;const a=$('#licensing-email');if(a)a.href='mailto:'+portfolio.settings.email+'?subject='+encodeURIComponent('图片使用咨询 · '+info.work.title)+'&body='+encodeURIComponent('作品：'+info.work.title+'\n链接：'+location.origin+'/work/'+info.work.id+'\n用途：\n使用范围：');}catch{}
  }
}
for (const [kind,list] of Object.entries(collections)) {
  if (list.button) list.button.onclick = () => loadList(kind,list.firstPage,list.firstPage,true);
}
async function open(work, info = null, scope = page === 'home' ? 'featured' : 'library', prepared = null) {
  resetSwipe();
  viewerRequest?.abort();
  viewerRequest = null;
  const ticket = ++viewerTicket;
  player?.destroy(); player = null;
  currentWork = work;track('view',work.id);
  if (!viewer.open) {
    lastFocus = document.activeElement;
    viewerScope = page === 'work' ? '' : scope;
    setImmersive(false);
    setInfo(!landscape.matches);
  }
  stage.replaceChildren();
  $('#viewer-title').textContent = work.title; $('#viewer-description').textContent = work.description;
  const series = page === 'work' && portfolio.series.find(s => s.id === work.seriesId);
  $('#viewer-kind').textContent = series?.title || (work.kind === 'panorama' ? '360° 全景作品' : '摄影作品');
  viewer.classList.toggle('is-photo', work.kind === 'photo');
  $('#viewer-meta').textContent = [work.location, work.year, work.category].filter(Boolean).join(' / ');
  const credit = $('#viewer-credit'); credit.replaceChildren();
  if (work.demo) { credit.append(document.createTextNode('示例图片 · ' + (work.credit || ''))); for (const [url, label] of [[work.source, ' 查看来源'], [work.licenseUrl, ' 许可协议']]) if (url && /^https:\/\//.test(url)) { const a = el('a', '', label); a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; credit.append(a); } }
  const notice = $('#viewer-protection'); notice.replaceChildren();
  if (!work.demo) {
    notice.append(document.createTextNode(portfolio.settings.copyrightNotice || ''));
    const contact = el('a', '', '咨询图片使用'); contact.href = '/about?work=' + encodeURIComponent(work.id) + '#contacts'; contact.dataset.workId=work.id;notice.append(contact);for(const [key,label]of [['vcgLicenseUrl','视觉中国授权 ↗'],['tuchongLicenseUrl','图虫授权 ↗']])if(work[key]){const a=el('a','',label);a.href=work[key];a.target='_blank';a.rel='noopener noreferrer';a.dataset.license='';a.dataset.workId=work.id;notice.append(a);}
  }
  if (!$('#viewer-dialog').open) $('#viewer-dialog').showModal(); document.body.style.overflow = 'hidden';
  $('#viewer-page').href = '/work/' + encodeURIComponent(work.id);
  neighbors = {};
  $('#viewer-error').hidden = true;
  if (info) setNeighbors(info);
  else requestWork(work.id, true);
  if (work.kind === 'photo') {
    const img = prepared || image(work, false);
    img.loading = 'eager';
    img.onerror = () => {
      if (ticket !== viewerTicket || !viewer.open) return;
      const retry = el('button','image-retry','图片加载失败，点击重试');
      retry.onclick = () => {
        const replacement = image(work,false);
        replacement.loading = 'eager';
        replacement.onerror = img.onerror;
        stage.replaceChildren(replacement);
      };
      stage.replaceChildren(retry);
    };
    stage.append(img);
    return;
  }
  const canvas = el('div', 'panorama-player'); stage.append(canvas);
  try {
    let panoConfig;try{panoConfig=await fetchJSON('/api/panorama/'+encodeURIComponent(work.id));}catch{panoConfig={type:'equirectangular',panorama:work.image};}
    if(ticket!==viewerTicket||!$('#viewer-dialog').open)return;
    player = pannellum.viewer(canvas, { ...panoConfig, autoLoad: true, showControls: false, hfov: 100, minHfov: 40, maxHfov: 120, mouseZoom: true, compass: false, strings: { loadingLabel: '正在加载全景…', bylineLabel: '作者：%s', noWebGLError: '当前设备无法显示交互全景，请使用支持 WebGL 的浏览器。', genericWebGLError: '全景显示失败，请重试。', textureSizeError: '照片分辨率超出此设备的显示能力。', fileAccessError: '全景图片加载失败。', malformedURLError: '全景图片地址无效。' } });
    const hint = el('span', 'pano-hint', '拖动查看四周 · 滚轮或双指缩放');
    const controls = el('div', 'pano-controls');
    const actions = [['放大', () => player.setHfov(player.getHfov() - 15)], ['缩小', () => player.setHfov(player.getHfov() + 15)], ['复位', () => { player.setYaw(0); player.setPitch(0); player.setHfov(100); }], ['全屏', () => { if (document.fullscreenElement) document.exitFullscreen().catch(() => toast('请使用浏览器退出全屏')); else if (stage.requestFullscreen) stage.requestFullscreen().catch(() => toast('当前浏览器暂不支持全屏')); else toast('当前已使用窗口内最大视图'); }]];
    for (const [label, fn] of actions) { const b = el('button', '', label); b.onclick = fn; if (label === '全屏') b.id = 'pano-fullscreen'; controls.append(b); }
    stage.append(hint, controls); player.on('error', () => { controls.hidden = true; hint.hidden = true;const retry=el('button','pano-fallback','使用普通模式打开');retry.onclick=()=>{player?.destroy();player=pannellum.viewer(canvas,{type:'equirectangular',panorama:work.image,autoLoad:true,showControls:true});retry.remove();};stage.append(retry); });
  } catch { stage.replaceChildren(el('p', '', '全景播放器加载失败，请刷新页面或更换浏览器。')); }
}

const viewer = $('#viewer-dialog'), stage = $('#viewer-stage');
const landscape = matchMedia('(orientation:landscape) and (max-height:540px)');
const previous = $('#viewer-previous'), next = $('#viewer-next'), retry = $('#viewer-retry');
function setNeighbors(info) {
  neighbors = info;
  $('#viewer-position').textContent = info.position ? info.position+' / '+info.total : '';
  previous.disabled = !info.previous;
  next.disabled = !info.next;
}
async function requestWork(id, initial = false, animate = false) {
  if (viewerRequest?.workId === id) return;
  viewerRequest?.abort();
  const request = viewerRequest = new AbortController();
  request.workId = id;
  const timeout = setTimeout(() => request.abort(), 12000);
  const p = page === 'work' ? new URLSearchParams() : params();
  if (viewerScope) p.set('scope', viewerScope);
  if (initial) setNeighbors({});
  $('#viewer-error').hidden = true;
  viewer.setAttribute('aria-busy','true');
  try {
    const response = await fetch('/api/work/'+encodeURIComponent(id)+'?'+p, {signal:request.signal});
    if (!response.ok) throw Error();
    const info = await response.json();
    if (request !== viewerRequest || !viewer.open) return;
    if (initial) setNeighbors(info);
    else {
      // Keep the old frame and its metadata together until the next image is ready.
      let prepared;
      if (info.work.kind === 'photo') {
        prepared = image(info.work,false);
        prepared.loading = 'eager';
        await Promise.race([prepared.decode(),new Promise((_,reject)=>{
          request.signal.addEventListener('abort',reject,{once:true});
        })]);
        if (request !== viewerRequest || !viewer.open) return;
        if (animate) prepared.classList.add('manual-frame');
      }
      open(info.work,info,viewerScope,prepared);
    }
  } catch {
    if (request !== viewerRequest || !viewer.open) return;
    $('#viewer-error').hidden = false;
    retry.onclick = () => requestWork(id, initial, animate);
  } finally {
    clearTimeout(timeout);
    if (request === viewerRequest) viewerRequest = null;
    if (!viewerRequest) viewer.removeAttribute('aria-busy');
  }
}
function navigateWork(direction, animate = true) {
  const id = neighbors[direction];
  if (id) requestWork(id, false, animate);
}
previous.onclick = () => navigateWork('previous');
next.onclick = () => navigateWork('next');
function setInfo(show) {
  $('#viewer-info-panel').hidden = !show;
  $('#viewer-info').setAttribute('aria-expanded', String(show));
  if (player) requestAnimationFrame(() => player?.resize());
}
function setImmersive(value) {
  viewer.classList.toggle('immersive',value);
  if (value) $('#close-viewer').focus({preventScroll:true});
}
$('#viewer-info').onclick = () => setInfo($('#viewer-info-panel').hidden);
landscape.addEventListener('change', () => { if (viewer.open) setInfo(!landscape.matches); });
stage.addEventListener('click', event => {
  if (currentWork?.kind === 'photo' && !event.target.closest('button,a') && !(window.visualViewport?.scale > 1.01))
    setImmersive(!viewer.classList.contains('immersive'));
});
// Pannellum consumes Escape on its container. Keep the browser's native
// Escape handling for full screen and the topmost dialog, including fallback mode.
stage.addEventListener('keydown', event => {
  if (event.key === 'Escape' && event.target.closest('.panorama-player')) event.stopPropagation();
}, true);
document.addEventListener('keydown', event => {
  if (!viewer.open || $('#share-dialog').open || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey ||
      event.target.closest('.panorama-player,input,textarea,select,[contenteditable]')) return;
  if (event.key === 'Tab') setImmersive(false);
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    navigateWork(event.key === 'ArrowLeft' ? 'previous' : 'next', false);
  }
});
const directionName = step => step > 0 ? 'next' : 'previous';
const resetSwipe = bindPhotoSwipe(stage, () => stage.querySelector(':scope > img'),
  step => !!neighbors[directionName(step)], step => navigateWork(directionName(step)));
$('#close-viewer').onclick = () => viewer.close();
viewer.addEventListener('close', () => {
  if (viewer.open) return;
  viewerTicket++;
  retry.onclick = null;
  viewerRequest?.abort();
  viewerRequest = null;
  viewer.removeAttribute('aria-busy');
  resetSwipe();
  player?.destroy();
  player = null;
  document.body.append($('#toast'));
  $('#toast').hidden = true;
  stage.replaceChildren();
  document.body.style.overflow = '';
  lastFocus?.focus({preventScroll:true});
});
$('#share-work').onclick=()=>{if(currentWork)openShare(currentWork);};
init().catch(error=>toast(error.message));

async function mountBrowseFilters(){
  const search=$('#public-search');if(!search)return;
  const tools=el('div','browse-tools'), directory=$('.series-directory');
  search.before(tools);
  tools.append(search);
  if(directory)tools.append(directory);
  const details=el('details','browse-filters'),summary=el('summary','','筛选与排序');details.append(summary);details.open=!!(place||year||sort);
  const row=el('div','browse-filter-fields');details.append(row);search.after(details);
  const showCount=()=>{
    const count=[place,year,sort].filter(Boolean).length;
    summary.textContent='筛选与排序'+(count?' · '+count:'');
  };
  showCount();
  row.addEventListener('change',showCount);
  let facets;try{facets=await fetchJSON('/api/library-facets?'+new URLSearchParams({kind:page==='panoramas'?'panorama':'photo',...(seriesId?{series:seriesId}:{})}));}catch{details.remove();return;}
  for(const [key,label,values,current]of [['sort','排序',[['','精选排序'],['latest','最新发布']],sort],['location','地点',[['','全部地点'],...facets.locations.map(v=>[v,v])],place],['year','年份',[['','全部年份'],...facets.years.map(v=>[v,v])],year]]){
    if(key==='sort'&&seriesId)continue;
    const field=el('label','',label),select=el('select');select.name=key;for(const [v,t]of values){const option=el('option','',t);option.value=v;select.append(option);}select.value=current;field.append(select);row.append(field);
    select.onchange=()=>{if(key==='sort')sort=select.value;else if(key==='location')place=select.value;else year=select.value;updateURL();loadLists();};
  }
}
window.addEventListener('pagehide',()=>{if(['works','panoramas','series'].includes(page))saveBrowseState(location.pathname+location.search,{photoPage:collections.photo.page,panoPage:collections.panorama.page,y:scrollY});});
