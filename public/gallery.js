import { acceptsEnquiries, bindContacts } from './contact.js';
import { emptyCollection, seriesCount } from './collection-copy.js';
import { readMedia, baseCache } from './panorama-stream.js';
import { mountPanorama,preloadScenes,clearScenes } from './panorama.js';
import { bindPhotoSwipe, bindPhotoPan } from './photo-gestures.js';
import { track } from './insights.js';
import { loadBrowseState, saveBrowseState } from './browse-state.js';
import { mountHero } from './hero.js';
import { openShare } from './share.js';
import { imageSources } from './image-sources.js';
const $ = s => document.querySelector(s);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const artwork='[data-artwork], .photo-frame, .pano-card, .panorama-player canvas';
document.addEventListener('contextmenu',event=>{
  if(document.body.classList.contains('protect-menu') && event.target.closest(artwork) &&
    !event.target.closest('button, input, textarea, .card-meta, .pano-content h3'))event.preventDefault();
},true);
document.addEventListener('dragstart',event=>{
  if(document.body.classList.contains('protect-images') && event.target.closest(artwork+', .photo-card'))event.preventDefault();
},true);
const page = document.body.dataset.page || 'home';
bindContacts(toast);
let seriesId = document.body.dataset.seriesId || '';
// Hold only offscreen images. A scroll or a restored URL takes priority over the cover.
const cover=$('#hero-image img');
const reveal=img=>{
  if(!img.dataset.src)return;
  img.srcset=img.dataset.srcset;img.src=img.dataset.src;
  delete img.dataset.src;delete img.dataset.srcset;
};
const nearby='IntersectionObserver' in window?new IntersectionObserver(entries=>{
  for(const {target,isIntersecting} of entries)if(isIntersecting){
    reveal(target);nearby.unobserve(target);
  }
},{rootMargin:'240px 0px'}):null;
function observeCard(img){
  if(!nearby)return reveal(img);
  nearby.observe(img);
}
const activate=()=>{
  document.querySelectorAll('img[data-src]').forEach(observeCard);
  removeEventListener('scroll',activate);
};
if(cover&&!cover.complete&&!scrollY){
  addEventListener('scroll',activate,{once:true,passive:true});
  cover.decode().catch(()=>{}).then(activate);
  setTimeout(activate,5000);
}else activate();
const browseKey=location.pathname+location.search;
const returning=performance.getEntriesByType('navigation')[0]?.type==='back_forward';
const savedBrowse=returning?loadBrowseState(browseKey):null;
let place=initialValue('location'),year=initialValue('year'),sort=page==='series'?'':initialValue('sort');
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
function image(work, preview = true, defer=false) {
  const img=el('img'),src=preview?work.preview:work.image;
  img.loading=preview?'lazy':'eager';img.decoding='async';
  img.alt=work.title;img.dataset.artwork='';img.draggable=portfolio.settings.imageGuard!=='on';
  if(work.width&&work.height){img.width=work.width;img.height=work.height;}
  img.sizes=preview&&work.kind!=='panorama'?'(max-width:700px) 90vw,30vw':'100vw';
  img.dataset.srcset=preview||work.kind==='photo'?imageSources(src,work,preview?1200:portfolio.settings.displayMax):'';
  img.dataset.src=src;
  if(defer)observeCard(img);else reveal(img);
  return img;
}
function workLink(work, cls) { const a=el('a',cls);a.href='/work/'+encodeURIComponent(work.id);a.dataset.workId=work.id;a.setAttribute('aria-label',(work.kind==='photo'?'查看作品：':'进入360度全景：')+work.title);a.onclick=e=>{if(e.button||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;e.preventDefault();open(work);};return a; }
function photoCard(work) { const a=workLink(work,'photo-card'), frame=el('div','photo-frame'), meta=el('div','card-meta');frame.append(image(work,true,true),el('span','photo-open','↗'));meta.append(el('h3','',work.title),el('p','',[work.location,work.year].filter(Boolean).join(' / ')));a.append(frame,meta);return a; }
function panoCard(work) { const a=workLink(work,'pano-card'), content=el('div','pano-content'), copy=el('div');copy.append(el('p','','360° 全景'),el('h3','',work.title),el('p','',work.location));content.append(copy,el('span','pano-enter','进入全景 ↗'));a.append(image(work,true,true),content);return a; }
function renderCollection(kind, data, append = false, restore = false) {
  const list = collections[kind];
  const {target, pagination, progress, button, card, firstPage} = list;
  const {works, total, limit} = data;
  const current=[...target.children];
  const reuse=!append&&works.length===current.length&&works.every((w,i)=>{
    const a=current[i],img=a.querySelector('img');
    return a.dataset.workId===w.id&&img?.alt===w.title&&
      (img.dataset.src||img.getAttribute('src'))===w.preview&&
      a.querySelector('p')?.textContent===[w.location,w.year].filter(Boolean).join(' / ');
  });
  const cards = reuse ? current : works.map(card);
  if(reuse)current.forEach((a,i)=>{
    const img=a.querySelector('img');
    img.draggable=portfolio.settings.imageGuard!=='on';
    if(kind==='photo'&&!a.querySelector('.photo-open'))img.after(el('span','photo-open','↗'));
    a.onclick=e=>{if(e.button||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;e.preventDefault();open(works[i]);};
  });
  if (append) {
    target.append(...cards);
    if (!restore) cards[0]?.focus({preventScroll:true});
  } else {
    if(!reuse){
      target.querySelectorAll('img[data-src]').forEach(img=>nearby?.unobserve(img));
      target.replaceChildren(...cards);
    }
    if (!works.length && !(page==='series' && !total)) {
      const filters = page === 'home' ? {} : { q: query, category: selected, location: place, year };
      target.append(el('p','empty-state',emptyCollection(kind,total,filters)));
    }
  }
  list.page = data.page;
  list.pages = data.pages;
  list.total = total;
  list.count = (append ? list.count : 0) + works.length;
  if (kind === 'photo') {
    $('#photo-count').hidden = page === 'home';
    if(page!=='series') $('#photo-count').textContent = page === 'home' ? '' : total+' 幅作品';
    if (!append) $('#demo-note').hidden = true;
    if (works.some(w=>w.demo)) $('#demo-note').hidden = false;
  } else if (page === 'series') target.closest('section').hidden = !total;
  if (page === 'home') return;
  pagination.hidden = !total;
  button.hidden = list.page >= list.pages;
  if (firstPage === 1) {
    progress.textContent = list.count+' / '+total+' 幅'+(list.count === total ? ' · 已全部显示' : '');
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
// Keep the server's published, series-specific subjects during filtering.
const seriesTags=page==='series' ? [...document.querySelectorAll('#filters .filter')].slice(1).map(b=>b.textContent) : null;
function filterButtons(){const target=$('#filters');if(!target)return;target.hidden=page==='home' || (!!seriesTags && !selected && seriesTags.length<2);target.replaceChildren(...['',...(seriesTags ?? portfolio.categories)].map(category=>{const b=el('button','filter'+(selected===category?' active':''),category||'全部');b.setAttribute('aria-pressed',String(selected===category));b.onclick=()=>{
    selected=category;updateURL();
    for(const item of target.children){
      item.classList.toggle('active',item===b);
      item.setAttribute('aria-pressed',String(item===b));
    }
    revealFilter(); loadLists();
  };return b;}));
  revealFilter();
  updateEdges();
}
const filterBar=$('#filters');
function updateEdges(){
  if(!filterBar)return;
  filterBar.classList.toggle('more-left',filterBar.scrollLeft>4);
  filterBar.classList.toggle('more-right',filterBar.scrollWidth-filterBar.clientWidth-filterBar.scrollLeft>1);
}
if(filterBar){
  filterBar.addEventListener('scroll',updateEdges,{passive:true});
  new ResizeObserver(updateEdges).observe(filterBar);
  document.fonts.ready.then(updateEdges);
}
function revealFilter(){
  const bar=$('#filters'),active=bar?.querySelector('.active');
  if(!active||bar.scrollWidth<=bar.clientWidth)return;
  bar.scrollLeft+=active.getBoundingClientRect().left-bar.getBoundingClientRect().left-(bar.clientWidth-active.offsetWidth)/2;
}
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
      if(!initialRender)$('#photo-count').textContent = '';
      $('#demo-note').hidden = true;
    }
    if (page === 'series') {
      list.total = null;
      if(!initialRender) target.hidden=target.closest('section').hidden=false;
    }
    // Server-rendered links already match the initial URL. Only clear stale results.
    if (!initialRender || (page!=='series' && !target.querySelector('[data-work-id],.empty-state'))) {
      target.replaceChildren(el('p','empty-state',kind === 'panorama' ? '正在加载全景…' : '正在加载照片…'));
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
        toast('作品有更新，正在刷新列表…');
        return loadList(kind,list.firstPage);
      }
      renderCollection(kind, data, !!list.page, !append);
    } while (list.page < restoreTo && list.page < list.pages);
  } catch {
    if (list.request !== request) return;
    if (list.page) {
      toast('没能加载更多作品，请再试一次。');
    } else {
      const retry = el('button','load-more','重新加载');
      retry.type='button';
      retry.onclick=async()=>{
        await loadList(kind,firstPage,restoreTo);
        if (document.activeElement === document.body) target.querySelector('a,button')?.focus();
      };
      target.closest('section').hidden=target.hidden=false;
      target.replaceChildren(el('p','empty-state',kind === 'panorama' ? '全景列表加载失败。' : '照片加载失败。'),retry);
    }
  } finally {
    clearTimeout(timeout);
    if (list.request === request) {
      list.request = null;
      if(page==='series') syncSeriesResults();
      target.removeAttribute('aria-busy');
      button.disabled = !list.page || list.page >= list.pages;
    }
  }
}
function syncSeriesResults(){
  const {photo,panorama}=collections;
  if(photo.request || panorama.request || photo.total==null || panorama.total==null)return;
  $('#photo-count').textContent=seriesCount(photo.total,panorama.total);
  photo.target.hidden=!photo.total && !!panorama.total;
  if(!photo.total && !panorama.total){
    photo.target.replaceChildren(el('p','empty-state',emptyCollection('work',0,{q:query,category:selected,location:place,year})));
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
  document.body.classList.toggle('protect-menu',(portfolio.settings.contextGuard??portfolio.settings.imageGuard)==='on');
  document.body.classList.toggle('protect-touch',(portfolio.settings.touchGuard??portfolio.settings.imageGuard)==='on');
  document.body.classList.toggle('protect-images',portfolio.settings.imageGuard==='on');
  for(const img of document.querySelectorAll('img[data-artwork]'))img.draggable=portfolio.settings.imageGuard!=='on';
  filterButtons();

  const search = $('#search-query');
  if (search) {
    search.value = query;
    $('#clear-search').hidden = !query;
    $('#public-search').onsubmit = event => {
      event.preventDefault();
      query = search.value.trim();
      updateURL();
      loadLists();
    };
    $('#clear-search').onclick = () => {
      search.value = query = '';
      updateURL();
      search.focus({preventScroll:true});
      loadLists();
    };
  }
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
  if(page==='about'&&initial.get('work')&&acceptsEnquiries(portfolio.settings)){
    try{const info=await fetchJSON('/api/work/'+encodeURIComponent(initial.get('work')));$('#contact-context').textContent='咨询作品：'+info.work.title+(portfolio.settings.wechat?' · 微信 '+portfolio.settings.wechat:'');const a=$('#licensing-email');if(a)a.href='mailto:'+portfolio.settings.email+'?subject='+encodeURIComponent('图片使用咨询 · '+info.work.title)+'&body='+encodeURIComponent('作品：'+info.work.title+'\n链接：'+location.origin+'/work/'+info.work.id+'\n用途：\n使用范围：');}catch{}
  }
}
for (const [kind,list] of Object.entries(collections)) {
  if (list.button) list.button.onclick = () => loadList(kind,list.firstPage,list.firstPage,true);
}
let trail=[];
function open(work, info = null, scope = page === 'home' ? 'featured' : 'library', prepared = null) {
  resetSwipe();
  resetPan();
  viewerRequest?.abort();
  viewerRequest = null;
  const ticket = ++viewerTicket;
  const keep=work.kind==='panorama' && !!player;
  const reuse=keep?player.release():null;
  player?.destroy(keep); player = null;
  bases.stopExcept(work.id);
  clearPosters();
  currentWork = work;track('view',work.id);
  if (!viewer.open) {
    lastFocus = document.activeElement;
    viewerScope = page === 'work' ? '' : scope;
    setImmersive(false);
    setInfo(!landscape.matches);
  }
  stage.before(navigationError,busy);
  stage.replaceChildren();
  stage.classList.remove('photo-zoomed');
  stage.style.setProperty('--frame-ratio', work.width && work.height ? work.width+' / '+work.height : '3 / 2');
  $('#viewer-info-panel').scrollTop=0;
  rights.open=false;
  $('#photo-zoom').hidden=work.kind!=='photo';
  $('#photo-zoom').textContent='放大';
  $('#photo-zoom').setAttribute('aria-label','放大');
  $('#photo-zoom').setAttribute('aria-pressed','false');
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
    if(acceptsEnquiries(portfolio.settings)){
      const contact = el('a', '', '咨询图片使用'); contact.href = '/about?work=' + encodeURIComponent(work.id) + '#contacts'; contact.dataset.workId=work.id;notice.append(contact);
    }else if(!work.vcgLicenseUrl&&!work.tuchongLicenseUrl){
      if(notice.textContent==='照片仅供浏览，使用请先联系授权。')notice.textContent='作品仅供欣赏，暂不接受授权申请。';
    }
    for(const [key,label]of [['vcgLicenseUrl','视觉中国授权 ↗'],['tuchongLicenseUrl','图虫授权 ↗']])if(work[key]){const a=el('a','',label);a.href=work[key];a.target='_blank';a.rel='noopener noreferrer';a.dataset.license='';a.dataset.workId=work.id;notice.append(a);}
  }
  rights.hidden=!notice.textContent;
  if (!viewer.open) viewer.showModal();
  document.body.style.overflow = 'hidden';
  const link=$('#viewer-page'), here=page==='work' && document.body.dataset.workId===work.id;
  link.href='/work/'+encodeURIComponent(work.id);
  link.textContent=here?'返回详情':'作品详情 ↗';
  link.setAttribute('aria-label',here?'返回详情':'作品详情');
  link.onclick=here?event=>{
    if(event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)return;
    event.preventDefault();
    viewer.close();
  }:null;
  neighbors = {};
  $('#viewer-error').hidden = true;
  busy.hidden=true;
  if (info) setNeighbors(info);
  else requestWork(work.id, true);
  if (work.kind === 'photo') {
    const preview=prepared?null:cardPoster(work.id);
    if(preview){
      preview.className='photo-poster';
      stage.append(preview);
    }
    function displayPhoto(img){
      img.loading='eager';
      img.onload=()=>{if(ticket===viewerTicket){preview?.remove();stage.style.setProperty('--frame-ratio',img.naturalWidth+' / '+img.naturalHeight);sizePhoto();}};
      img.onerror=()=>{
        if(ticket!==viewerTicket || !viewer.open)return;
        const retry=el('button','image-retry','图片加载失败，点此重试');
        retry.onclick=()=>{retry.remove();displayPhoto(image(work,false));};
        img.replaceWith(retry);
      };
      stage.append(img);
      if(img.complete && img.naturalWidth)preview?.remove();
    }
    displayPhoto(prepared || image(work,false));
    return;
  }
  stage.append(navigationError,busy);
  const poster=prepared || cardPoster(work.id) || image(work);

  player=mountPanorama(stage,work,poster,info?.panorama,()=>{
    if(ticket===viewerTicket)warmPosters();
  },bases,(id,back)=>requestWork(id,false,false,back?'back':'visit'),reuse,trail.at(-1));
  player.updateScenes(info?.scenes);
}

// Reuse decoded, protected pixels. Don't request the no-store card again.
function cardSource(id){
  if(page==='work' && id===document.body.dataset.workId)return $('#detail-view img');
  return [...document.querySelectorAll('a[data-work-id]')].find(a=>a.dataset.workId===id && a.querySelector('img'))?.querySelector('img');
}
function cardPoster(id){
  const source=cardSource(id);
  if(!source?.naturalWidth)return;
  const poster=el('canvas');
  poster.width=source.naturalWidth;
  poster.height=source.naturalHeight;
  poster.getContext('2d').drawImage(source,0,0);
  return poster;
}

// Only adjacent small previews, only while this viewer is open. Navigation
// still checks publication and scope on the server before showing a frame.
const bases=baseCache();
let warmTimer;
const posters=new Map();
function clearPosters(){
  clearTimeout(warmTimer);
  for(const poster of posters.values())poster.removeAttribute('src');
  posters.clear();
}
function warmPosters(){
  if(!viewer.open || viewerRequest || currentWork.kind!=='panorama' || document.hidden ||
    navigator.connection?.saveData || navigator.connection?.effectiveType?.includes('2g'))return;
  if(neighbors.preload?.length){
    clearTimeout(warmTimer);
    const items=neighbors.preload;
    const current=currentWork;
    warmTimer=setTimeout(()=>{
      if(!viewer.open || viewerRequest || currentWork!==current || document.hidden) return;
      if(player?.sphere) preloadScenes(neighbors.scenes||[]);
      else bases.warm(items);
    },350);
  }
  for(const id of [neighbors.next,neighbors.previous]){
    if(!id || posters.has(id) || cardSource(id)?.naturalWidth)continue;
    const img=el('img');
    img.fetchPriority='low';
    img.src='/media/'+encodeURIComponent(id)+'/preview.jpg?w=480';
    posters.set(id,img);
  }
}
function nextPoster(work){
  const img=posters.get(work.id);
  posters.delete(work.id);
  if(img?.naturalWidth){img.alt=work.title;return img;}
  const card=cardPoster(work.id);
  if(card){img?.removeAttribute('src');return card;}
  if(img && !img.complete){img.alt=work.title;return img;}
  return image(work);
}

const viewer = $('#viewer-dialog'), stage = $('#viewer-stage');
const landscape = matchMedia('(orientation:landscape) and (max-height:540px)');
const previous = $('#viewer-previous'), next = $('#viewer-next'), retry = $('#viewer-retry');
const navigationError=$('#viewer-error');
const busy=el('span','viewer-busy','正在切换作品…');
busy.hidden=true;
busy.setAttribute('role','status');
viewer.append(busy);
function setNeighbors(info) {
  neighbors = info;
  $('#viewer-position').textContent = info.position ? info.position+' / '+info.total : '';
  previous.disabled = !info.previous;
  next.disabled = !info.next;
}
async function requestWork(id, initial = false, animate = false, route='browse') {
  if (viewerRequest?.workId === id) return;
  viewerRequest?.abort();
  const request = viewerRequest = new AbortController();
  request.workId = id;
  const pano=currentWork.kind==='panorama';
  busy.hidden=initial;
  if(!initial){
    clearTimeout(warmTimer);
    bases.stopExcept(id);
    player?.pause(true);
  }
  const timeout = setTimeout(() => request.abort(), pano?16500:12000);
  const p = page === 'work' ? new URLSearchParams() : params();
  if (viewerScope) p.set('scope', viewerScope);
  if (initial) setNeighbors({});
  $('#viewer-error').hidden = true;
  viewer.setAttribute('aria-busy','true');
  try {
    const info = await readMedia('/api/work/'+encodeURIComponent(id)+'?'+p,request.signal,
      response=>response.json(),pano?{timeout:7000}:{timeout:12000,retries:0});
    // During a PSV fade only the newest navigation may claim the next frame.
    // The metadata fetch can overlap the fade without creating another WebGL context.
    if(!initial && info.work.kind==='panorama' && player?.switching)await player.switching;
    if (request !== viewerRequest || !viewer.open) return;
    request.signal.throwIfAborted();
    if (initial){setNeighbors(info);player?.updateScenes(info.scenes);}
    else if(info.work.kind==='panorama'){
      if(route==='back')trail.pop();
      else if(route==='visit')trail=[...trail.slice(-19),currentWork.id];
      else trail=[];
      open(info.work,info,viewerScope,nextPoster(info.work));
    }else {
      // Keep the old frame and its metadata together until the next image is ready.
      const prepared = image(info.work,false);
      prepared.loading = 'eager';
      const cancel=()=>{prepared.removeAttribute('srcset');prepared.removeAttribute('src');};
      request.signal.addEventListener('abort',cancel,{once:true});
      try{await prepared.decode();}
      finally{request.signal.removeEventListener('abort',cancel);}
      if (request !== viewerRequest || !viewer.open) return;
      if (animate) prepared.classList.add('manual-frame');
      open(info.work,info,viewerScope,prepared);
    }
  } catch {
    if (request !== viewerRequest || !viewer.open) return;
    player?.pause(false);
    $('#viewer-error').hidden = false;
    retry.onclick = () => requestWork(id, initial, animate, route);
  } finally {
    clearTimeout(timeout);
    if (request === viewerRequest) viewerRequest = null;
    if (!viewerRequest){
      busy.hidden=true;
      viewer.removeAttribute('aria-busy');
      if(initial && player?.ready)warmPosters();
    }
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
const zoomButton=el('button','photo-zoom','放大');
zoomButton.id='photo-zoom';
$('#viewer-page').before(zoomButton);
const compactViewer = matchMedia('(max-width:700px), (max-height:540px) and (orientation:landscape)');
const rights=el('details','viewer-rights');
rights.append(el('summary','','授权说明'));
const positionLabel=$('#viewer-position'), copyright=$('#viewer-protection');
const meta=$('#viewer-meta'), caption=$('#viewer-description');
const topNavigation=matchMedia('(orientation:landscape) and (max-height:540px) and (min-width:511px)');
topNavigation.addEventListener('change',arrangeViewer);
function arrangeViewer(){
  if(compactViewer.matches){
    $('#viewer-kind').after(positionLabel);
    caption.before(meta);
    rights.append(copyright);
    caption.after(rights);
    next.after(zoomButton,$('#viewer-page'));
    if(topNavigation.matches)$('#viewer-page').after(positionLabel);
  }else{
    previous.after(positionLabel);
    next.before(zoomButton,$('#viewer-page'));
    $('#viewer-info-panel').append(meta);
    caption.after(copyright);
    rights.remove();
  }
}
compactViewer.addEventListener('change',arrangeViewer);
arrangeViewer();
function sizePhoto(){
  const img=stage.querySelector(':scope > img:not(.pano-poster)');
  if(!img || !viewer.classList.contains('is-photo'))return;
  if(!stage.classList.contains('photo-zoomed')){
    img.style.removeProperty('width');
    img.style.removeProperty('height');
    return;
  }
  const w=img.naturalWidth || currentWork.width,h=img.naturalHeight || currentWork.height;
  if(!w || !h)return;
  const scale=2*Math.min(stage.clientWidth/w,stage.clientHeight/h);
  img.style.width=Math.round(w*scale)+'px';
  img.style.height=Math.round(h*scale)+'px';
  stage.scrollTo((stage.scrollWidth-stage.clientWidth)/2,(stage.scrollHeight-stage.clientHeight)/2);
}
new ResizeObserver(sizePhoto).observe(stage);
zoomButton.onclick=()=>{
  const zoom=stage.classList.toggle('photo-zoomed');
  zoomButton.textContent=zoom?'适应':'放大';
  zoomButton.setAttribute('aria-pressed',String(zoom));
  zoomButton.setAttribute('aria-label',zoom?'适应屏幕':'放大');
  sizePhoto();
};
stage.addEventListener('click', event => {
  if(event.target.closest('button,a'))return;
  if(stage.classList.contains('photo-zoomed')){zoomButton.click();return;}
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
const resetPan=bindPhotoPan(stage,()=>currentWork?.kind==='photo');
const resetSwipe = bindPhotoSwipe(stage, () => !stage.classList.contains('photo-zoomed') && stage.querySelector(':scope > img:not(.pano-poster)'),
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
  resetPan();
  clearPosters();
  bases.clear();clearScenes();trail=[];
  player?.destroy();
  player = null;
  stage.before(navigationError,busy);
  document.body.append($('#toast'));
  $('#toast').hidden = true;
  stage.replaceChildren();
  document.body.style.overflow = '';
  lastFocus?.focus({preventScroll:true});
});
$('#share-work').onclick=()=>{if(currentWork)openShare(currentWork);};
init().catch(()=>toast('页面没能完整加载，请刷新重试。'));

async function mountBrowseFilters(){
  const search=$('#public-search');if(!search)return;
  const details=$('.browse-filters'),summary=details.querySelector('summary');
  details.open=!!(place||year||sort);
  const row=el('div','browse-filter-fields');details.append(row);search.after(details);
  const clear=el('button','clear-filters','清除全部筛选');
  clear.type='button';
  clear.onclick=()=>{
    place=year=sort=selected=query='';
    for(const select of row.querySelectorAll('select'))select.value='';
    $('#search-query').value='';
    updateURL();filterButtons();showCount();loadLists();summary.focus();
  };
  const showCount=()=>{
    const count=[place,year,sort].filter(Boolean).length;
    summary.textContent=(seriesId?'筛选':'筛选与排序')+(count?' · '+count:'');
  };
  showCount();
  row.addEventListener('change',showCount);
  let facets;try{facets=await fetchJSON('/api/library-facets?'+new URLSearchParams({kind:page==='panoramas'?'panorama':'photo',...(seriesId?{series:seriesId}:{})}));}catch{details.remove();return;}
  for(const [key,label,values,current]of [['sort','排序',[['','精选排序'],['latest','最新发布']],sort],['location','地点',[['','全部地点'],...facets.locations.map(v=>[v,v])],place],['year','年份',[['','全部年份'],...facets.years.map(v=>[v,v])],year]]){
    if(seriesId && (key==='sort' || (values.length<=2 && !current)))continue;
    const field=el('label','',label),select=el('select');select.name=key;for(const [v,t]of values){const option=el('option','',t);option.value=v;select.append(option);}select.value=current;field.append(select);row.append(field);
    select.onchange=()=>{if(key==='sort')sort=select.value;else if(key==='location')place=select.value;else year=select.value;updateURL();loadLists();};
  }
  if(!row.childElementCount){details.remove();return;}
  row.append(clear);
}
window.addEventListener('pagehide',()=>{if(['works','panoramas','series'].includes(page))saveBrowseState(location.pathname+location.search,{photoPage:collections.photo.page,panoPage:collections.panorama.page,y:scrollY});});
