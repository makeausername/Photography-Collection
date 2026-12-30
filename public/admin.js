import { usageMap, statusOf } from './admin-usage.js';
import { metadataInputs, batchRows, similar, signature } from './admin-rows.js';
import { tourEditor } from './tour-editor.js';
import { pointsOf,checkPoints } from './panorama-hotspots.js';
import { acceptsEnquiries } from './contact.js';
import { mountPreview } from './admin-preview.js';
import { applyLibraryChange, reconcileEdit, reconcileSettings, withLockedControls, mergeConfig, conflictNotice } from './admin-drafts.js';
import { inspectPhoto, uploadFields, prepareUpload, uploadTargets, pauseUploads, selectUploadFiles, completeUpload, queueStats, mergeUploadedWorks } from './admin-metadata.js';
import { bindPicker, fillFacets, filterWorks, moveWork, rangeSelection, setLibrary } from './admin-library.js';
import { mountLifecycle, lifecycleDirty, beginReplacement, replacementBusy, replacementDirty } from './admin-lifecycle.js';
import { mountInsights } from './admin-insights.js';
import { mountJournalEditor, journalDirty, openJournal } from './admin-journal.js';
import { mountStudio, studioDirty } from './admin-studio.js';
import { categoryOptions } from './categories.js';
import { optimizePhoto, setUploadImage, comparePhoto } from './admin-compression.js';

const $ = s => document.querySelector(s);
const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
let state, portfolio, editingWork, deletingWork, saving = false;
let batchVersions, batchConflict=false, workConflicts=[];
let pageNumber = 1, settingsDirty = false, editDirty = false, batchDirty = false, uploading = false;
const PAGE_SIZE = 24;
let selectedIds = new Set();
let queue = [];
let uploadNeedsLogin = false, galleryNeedsRefresh = false, refreshingGallery = false;
function showLogin() {
  $('#dashboard').hidden = true;
  $('#login-screen').hidden = false;
  if ($('#upload-dialog').open) uploadNeedsLogin = true;
}
async function api(url, options = {}) {
  let response;
  try { response = await fetch(url, options); }
  catch { throw Error('网络连接中断，请检查网络后重试。'); }
  if (response.status === 401 && !url.endsWith('/login')) showLogin();
  let value; try { value = await response.json(); } catch { throw Error('服务器暂时无法响应，请稍后重试'); }
  if (!response.ok) throw Object.assign(Error(value.error || '操作失败，请重试'),{
    status:response.status,duplicate:value.duplicate,code:value.code,latest:value.latest
  });
  return value;
}
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
function toast(message) { $('#toast').textContent = message; $('#toast').hidden = false; setTimeout(() => $('#toast').hidden = true, 3500); }
function message(target, text, ok = false) { target.textContent = text; target.classList.toggle('success', ok); }
async function init() {
  try {
    state = await api('/api/session');
    if (state.authenticated) return dashboard();
    $('#login-screen').hidden = false;
    if (state.setupRequired) {
      $('#login-title').textContent = '创建管理员密码'; $('#login-button').textContent = '设置密码并进入';
      $('#login-note').textContent = state.canSetup ? '首次使用，请设置管理员密码，至少 12 个字符。' : '请在服务器本机访问后台完成首次设置，或配置 ADMIN_PASSWORD 后重启。';
      $('#login-password').minLength = 12; $('#login-password').autocomplete = 'new-password'; $('#login-button').disabled = !state.canSetup;
    }
  } catch (e) { message($('#login-message'), e.message); }
}
$('#login-form').onsubmit = async event => {
  event.preventDefault(); const button = $('#login-button'); button.disabled = true;
  try { await api(state.setupRequired ? '/api/setup' : '/api/login', json('POST', { password: $('#login-password').value })); $('#login-form').reset(); await dashboard(); }
  catch (e) { message($('#login-message'), e.message); } finally { button.disabled = false; }
};

function option(value, label) { const node = make('option', '', label); node.value = value; return node; }
function categories(selector, firstLabel, firstValue = '') {
  const target = $(selector), current = target.value;
  target.replaceChildren(option(firstValue, firstLabel), ...categoryOptions(portfolio.works,portfolio.settings).map(c => option(c, c)));
  if ([...target.options].some(o => o.value === current)) target.value = current;
}
const syncNotice=make('div','admin-alert');
const retrySync=make('button','secondary','刷新图库');
retrySync.type='button';syncNotice.hidden=true;
syncNotice.append('修改已保存，作品库还没刷新。 ',retrySync);
$('#dashboard').prepend(syncNotice);
retrySync.onclick=async()=>{
  retrySync.disabled=true;
  try{await dashboard();toast('图库已刷新。');}
  catch{toast('读取失败，请稍后再试。');}
  finally{retrySync.disabled=false;}
};
let readSequence=0;
async function dashboard() {
  const request=++readSequence;
  const next=await api('/api/admin/portfolio',{signal:AbortSignal.timeout(15000)});
  if(request!==readSequence)return;
  portfolio=next;
  uploadNeedsLogin = false;
  galleryNeedsRefresh = false;
  syncNotice.hidden=true;
  renderDashboard();
}
async function syncCommitted(change){
  portfolio=applyLibraryChange(portfolio,change);
  try{await dashboard();return true;}
  catch{
    galleryNeedsRefresh=true;
    syncNotice.hidden=false;
    if(!$('#dashboard').hidden)renderDashboard();
    return false;
  }
}
function renderDashboard() {
  $('#admin-studio-name').textContent = portfolio.settings.name; document.title = '作品管理 · ' + portfolio.settings.name; $('#login-screen').hidden = true; $('#dashboard').hidden = false;
  const keepSettings = settingsDirty || settingsSaving;
  const coverValue = keepSettings ? $('#cover-work').value : portfolio.settings.coverWorkId || '';
  $('#cover-work').replaceChildren(option('', '自动使用排序最前的已发布照片'), ...portfolio.works.filter(w => w.kind === 'photo' && statusOf(w)==='published').map(w => option(w.id, [w.title, w.location].filter(Boolean).join(' / '))));
  $('#cover-work').value = coverValue;
  const shareValue=keepSettings?$('#share-cover-work').value:portfolio.settings.shareCoverWorkId || '';
  $('#share-cover-work').replaceChildren(option('','跟随首页封面'),...portfolio.works.filter(w=>statusOf(w)==='published').map(w=>option(w.id,w.title)));$('#share-cover-work').value=shareValue;
  if (!keepSettings) {
    $('#settings-form').reset();
    for (const [key, value] of Object.entries(portfolio.settings)) if ($('#settings-form').elements[key]) $('#settings-form').elements[key].value = value;
  }
  setLibrary(portfolio);
  bindPicker($('#cover-work'),'选择备用封面');
  bindPicker($('#share-cover-work'),'选择网站分享封面');
  if(!keepSettings){
    settingsBase=readSettings();
    settingsVersion=portfolio.versions.settings;
  }
  fillFacets($('#filter-fields'),portfolio.works,portfolio.series);
  if (restoring) restoreFilters();
  categories('#work-category', '请选择题材'); categories('#upload-category', '请选择题材'); categories('#batch-category', '请选择题材');
  for (const id of selectedIds) if (!portfolio.works.some(w => w.id === id)) selectedIds.delete(id);
  renderWorks();
  mountInsights({api,portfolio,edit,openLibrary,openJournal});
  mountPreview(portfolio);
  mountJournalEditor({portfolio,api,json,toast});
  mountStudio({portfolio,api,json,refresh:dashboard,syncCommitted,toast});
  mountLifecycle({portfolio,api,json,refresh:dashboard,syncCommitted,toast,editDirty:()=>editDirty,
    editVersion:()=>editingWork.editVersion,editKind:()=>editingWork.kind,reloadWork:reloadWorkDraft,
    onReplaced:work=>{editingWork=work;$('#edit-preview').src=work.preview;$('#edit-credit').textContent='';}});
  if (restoring) restorePanel();
  observeFooters();
}
const gallery = $('#admin-works'), sort = $('#work-sort'), size = $('#thumb-size');
const facets = [...document.querySelectorAll('#filter-fields select')];
const menu = $('#studio-menu');
let anchor, review = false, dragId, viewMode = 'grid', order = [];
const locationKey = 'studio.navigation.v1';
let restoring = true;
function readLocation() {
  try { return JSON.parse(sessionStorage.getItem(locationKey)) || {}; }
  catch { return {}; }
}
function rememberLocation() {
  if (restoring) return;
  const panel = $('#studio-tabs .active')?.dataset.tab;
  try {
    sessionStorage.setItem(locationKey, JSON.stringify({
      panel, facets:filters(), search:$('#work-search').value,
      expanded:!$('#filter-fields').hidden, page:review ? priorPage : pageNumber
    }));
  } catch { /* A disabled session store must not block editing. */ }
}
function restoreFilters() {
  const saved = readLocation();
  for (const field of facets) {
    const value = saved.facets?.[field.id.slice(7)];
    if ([...field.options].some(option => option.value === value)) field.value = value;
  }
  if (typeof saved.search === 'string') $('#work-search').value = saved.search;
  if (Number.isSafeInteger(saved.page) && saved.page > 0) pageNumber = saved.page;
  $('#filter-fields').hidden = !saved.expanded;
  $('#filter-toggle').setAttribute('aria-expanded', String(!!saved.expanded));
}
function restorePanel() {
  const panel = readLocation().panel;
  restoring = false;
  const target = [...document.querySelectorAll('#studio-tabs [data-tab]')].find(tab => tab.dataset.tab === panel);
  if (target && !target.classList.contains('active')) target.click();
  else $('#studio-tabs .active')?.setAttribute('aria-current','page');
}
const prefsKey = 'studio.library.v1';
try {
  const prefs = JSON.parse(localStorage.getItem(prefsKey) || '{}');
  if (Array.isArray(prefs.order)) order = prefs.order;
  if (prefs.view === 'list') viewMode = 'list';
  if (['small','medium','large'].includes(prefs.size)) size.value = prefs.size;
  if ([...sort.options].some(o=>o.value===prefs.sort)) sort.value = prefs.sort;
} catch { /* Storage may be disabled. */ }
function remember() {
  try { localStorage.setItem(prefsKey,JSON.stringify({order,view:viewMode,size:size.value,sort:sort.value})); }
  catch { toast('浏览器未能保存布局，本次浏览仍然有效'); }
}
function filters() {
  return Object.fromEntries(facets.map(s=>[s.id.slice(7),s.value]));
}
function filteredWorks() {
  return review ? portfolio.works.filter(w=>selectedIds.has(w.id)) :
    filterWorks(portfolio.works,{...filters(),search:$('#work-search').value,sort:sort.value},order);
}
function currentWorks(works = filteredWorks()) {
  return works.slice((pageNumber-1)*PAGE_SIZE,pageNumber*PAGE_SIZE);
}
function selectionState() {
  const visible = currentWorks(), count = visible.filter(w => selectedIds.has(w.id)).length;
  const outside = selectedIds.size - count;
  $('.selection-bar').hidden = !selectedIds.size;
  $('#selection-count').textContent = '已选 '+selectedIds.size+' 幅'+(outside?' · 本页外 '+outside+' 幅':'');
  $('#only-selected').textContent = review ? '返回图库' : '查看所选';
  $('#only-selected').setAttribute('aria-pressed',String(review));
  $('#select-page').checked = !!visible.length && count === visible.length;
  $('#select-page').indeterminate = count > 0 && count < visible.length;
  $('#select-page').disabled = !visible.length;
}
function syncSelection() {
  if (review) {renderWorks();return;}
  for (const card of gallery.querySelectorAll('article')) {
    const checked = selectedIds.has(card.dataset.id);
    card.classList.toggle('selected',checked);
    card.querySelector('input').checked = checked;
  }
  selectionState();
}
function orderedIds() {
  return filterWorks(portfolio.works,{sort:'custom'},order).map(w=>w.id);
}
function reorder(id, index) {
  order = moveWork(orderedIds(),id,index);
  remember();
  renderWorks();
  toast('本机顺序已更新');
}
const details = $('#work-details');
details.querySelector('button').onclick = ()=>details.close();
function action(parent, label, fn, cls='') {
  const button = make('button',cls,label);
  button.type='button';
  button.onclick=async()=>{
    button.disabled=true;
    try { await fn(); } catch(e) { toast(e.message); } finally { button.disabled=false; }
  };
  parent.append(button);
  return button;
}
function showDetails(work,uses,group) {
  const content = $('#detail-content'), actions = $('#detail-actions');
  const photo = make('img','upload-preview'), bytes = make('span','','读取中…');
  photo.src=work.preview;photo.alt=work.title;
  const dimensions = work.width && work.height ? work.width+' × '+work.height+' px' : '尺寸未知';
  const info = make('p','field-help', dimensions+'  ·  ');
  info.append(bytes);
  content.replaceChildren(photo,make('h3','',work.title), info,
    make('p','',[work.category,work.location,work.year].filter(Boolean).join(' · ')),
    make('p','','旅行系列　'+(group || '未加入系列')),
    make('p','','使用位置　'+(uses.join('、') || '未引用')));
  if(work.createdAt) content.append(make('p','','上传时间　'+new Date(work.createdAt).toLocaleString('zh-CN')));
  // Query one stored WebP on demand. No original file is downloaded to the browser.
  fetch(work.image,{method:'HEAD'}).then(r=>{
    const n = r.ok && Number(r.headers.get('content-length'));
    bytes.textContent = n ? (n<1048576 ? (n/1024).toFixed(1)+' KB' : (n/1048576).toFixed(2)+' MB')+'（存储文件）' : '大小未知';
  }).catch(()=>{bytes.textContent='大小未知';});
  actions.replaceChildren();
  if(sort.value==='custom' && !review) {
    const position = make('input');
    position.type='number';position.min=1;position.max=portfolio.works.length;
    position.value=orderedIds().indexOf(work.id)+1;position.required=true;
    position.setAttribute('aria-label','本机排序位置');
    actions.append(position);
    action(actions,'移到本机指定位置',()=>{
      if(position.reportValidity()){details.close();reorder(work.id,Number(position.value)-1);}
    },'secondary');
  }
  if(statusOf(work)==='published') {
    const link = make('a','secondary','查看前台 ↗');
    link.href='/work/'+encodeURIComponent(work.id);link.target='_blank';link.rel='noopener';
    actions.append(link);
  }
  action(actions,'移至作品库最前',async()=>{
    if(!confirm('移至作品库最前？这会更改作品库顺序，并影响前台默认排序。')) return;
    details.close();
    const {first}=await api('/api/works/'+work.id+'/first',json('POST',{}));
    if(!sort.value)pageNumber=1;
    const synced=await syncCommitted({first});
    toast(synced?'作品库顺序已更新':'已移至作品库最前，完整图库暂未同步。请点击“刷新图库”。');
  },'secondary');
  action(actions,'移入回收站',()=>{
    details.close();deletingWork=work;$('#delete-description').textContent=work.title;
    message($('#delete-message'),'');$('#delete-dialog').showModal();
  },'quiet trash-link');
  details.showModal();
}
function renderWorks() {
  if (!selectedIds.size) { if (review) pageNumber=priorPage; review=false; }
  const photos = portfolio.works.filter(w => w.kind === 'photo').length, drafts = portfolio.works.filter(w => statusOf(w) === 'draft').length;
  $('#work-count').textContent = photos+' 幅照片 · '+(portfolio.works.length-photos)+' 幅全景 · '+drafts+' 幅未发布';
  $('#admin-demo-note').hidden = !portfolio.works.some(w => w.demo);
  const filtered = filteredWorks(), pages = Math.max(1,Math.ceil(filtered.length/PAGE_SIZE));
  pageNumber=Math.min(pageNumber,pages);
  rememberLocation();
  const count=facets.filter(s=>s.value).length;
  $('#filter-toggle').textContent=count?'筛选 · '+count:'筛选';
  $('#reset-query').hidden=review || !(count || $('#work-search').value);
  $('#filter-result').textContent=(review?'所选 ':'共 ')+filtered.length+' 幅';
  $('#select-filtered').disabled=!filtered.length;
  $('#page-info').textContent='第 '+pageNumber+' / '+pages+' 页';
  $('#previous-page').disabled=pageNumber===1;$('#next-page').disabled=pageNumber===pages;
  const custom=sort.value==='custom'&&!review;
  $('#order-note').hidden=!custom;
  $('.library-filters').hidden=review;
  $('#select-page').parentElement.hidden=review;
  gallery.dataset.view=viewMode;
  gallery.dataset.size=size.value;
  $('#view-grid').setAttribute('aria-pressed',String(viewMode==='grid'));
  $('#view-list').setAttribute('aria-pressed',String(viewMode==='list'));
  const references=usageMap(portfolio), groups=new Map(portfolio.series.map(s=>[s.id,s.title]));
  gallery.replaceChildren(...currentWorks(filtered).map(work=>{
    const card=make('article','admin-card'), frame=make('div','admin-card-frame'), img=make('img');
    img.src=work.preview; img.alt=work.title; img.loading='lazy';img.draggable=false;
    card.dataset.id=work.id;
    const checkLabel=make('label','card-select'), check=make('input');
    check.type='checkbox';check.checked=selectedIds.has(work.id);check.setAttribute('aria-label','选择作品：'+work.title);
    check.onclick=e=>{
      const next=rangeSelection(selectedIds,filtered,e.shiftKey?anchor:null,work.id,check.checked);
      if(!next){check.checked=false;toast('每次最多选择 200 幅');return;}
      selectedIds=next;anchor=work.id;syncSelection();
    };
    checkLabel.append(check);
    frame.append(img,checkLabel,make('span','status-badge '+statusOf(work),statusOf(work)==='draft'?'未发布':'已发布'));
    card.classList.toggle('selected',check.checked);
    const body=make('div','admin-card-body'), actions=make('div','admin-card-actions');
    const group=groups.get(work.seriesId), uses=[...(references.get(work.id)||[])];
    const title=make('h3','',work.title);
    title.title=work.title;
    const meta=[work.kind==='panorama'?'360°':null,work.location,work.year].filter(Boolean);
    body.append(title,make('p','card-line',meta.join(' · ') || work.category));
    const tags=make('p','work-tags');
    if (work.category) tags.append(make('span','',work.category));
    const places = uses.length + Number(!!group);
    if (places) {
      const references = make('button','usage-link','引用 '+places+' 处');
      references.type='button';
      references.setAttribute('aria-label',work.title+'，查看 '+places+' 处引用');
      references.onclick=()=>showDetails(work,uses,group);
      tags.append(references);
    }
    body.append(tags);
    if(viewMode==='list') body.append(make('p','card-extra',[group,work.width&&work.height?work.width+' × '+work.height:null].filter(Boolean).join(' · ')));
    action(actions,'编辑',()=>edit(work));
    action(actions,statusOf(work)==='draft'?'发布':'隐藏',async()=>{
      try{
        const result=await api('/api/works/batch',json('PATCH',{ids:[work.id],versions:{[work.id]:work.editVersion},changes:{status:statusOf(work)==='draft'?'published':'draft'}}));
        await syncCommitted({saved:result.works});toast(statusOf(work)==='draft'?'作品已发布':'作品已隐藏');
      }catch(error){
        if(error.code==='EDIT_CONFLICT')await dashboard();
        throw error;
      }
    });
    const more=action(actions,'更多',()=>showDetails(work,uses,group));
    more.title='作品详情、前台预览与排序';
    for(const button of actions.children)button.setAttribute('aria-label',button.textContent+' '+work.title);
    if(custom){
      card.draggable=true;
      card.ondragstart=e=>{dragId=work.id;e.dataTransfer.setData('text/plain',work.id);e.dataTransfer.effectAllowed='move';};
      card.ondragover=e=>{if(dragId){e.preventDefault();card.classList.add('drop-target');}};
      card.ondragleave=()=>card.classList.remove('drop-target');
      card.ondragend=()=>{dragId=null;gallery.querySelectorAll('.drop-target').forEach(c=>c.classList.remove('drop-target'));};
      card.ondrop=e=>{
        e.preventDefault();card.classList.remove('drop-target');
        const from=dragId;dragId=null;
        if(from && from!==work.id)reorder(from,orderedIds().indexOf(work.id));
      };
    }
    card.append(frame,body,actions);
    return card;
  }));
  if(!filtered.length)gallery.append(make('p','empty-state',portfolio.works.length?'没有符合条件的作品，请调整筛选。':'从上传第一组作品开始。'));
  selectionState();
}
function openLibrary(kind){
  $('[data-tab="work-panel"]').click();
  review=false;
  $('#work-search').value='';
  for(const field of facets)field.value='';
  if(kind==='draft')$('#filter-status').value='draft';
  else $('#filter-kind').value=kind;
  $('#filter-fields').hidden=!kind;
  $('#filter-toggle').setAttribute('aria-expanded',String(!!kind));
  refreshResults();window.scrollTo(0,0);
}
function refreshResults() {pageNumber=1;anchor=null;renderWorks();}
for(const field of facets) field.onchange=refreshResults;
$('#work-search').oninput=refreshResults;
$('#filter-toggle').onclick=()=>{
  const fields=$('#filter-fields');
  fields.hidden=!fields.hidden;
  $('#filter-toggle').setAttribute('aria-expanded',String(!fields.hidden));
  rememberLocation();
};
$('#reset-query').onclick=$('#clear-filters').onclick=()=>{
  for(const field of facets)field.value='';
  $('#work-search').value='';refreshResults();
};
for(const mode of ['grid','list']) $('#view-'+mode).onclick=()=>{viewMode=mode;remember();renderWorks();};
size.onchange=()=>{remember();renderWorks();};
sort.onchange=()=>{remember();refreshResults();};
$('#reset-order').onclick=()=>{if(confirm('恢复本机默认顺序？')){order=[];remember();refreshResults();}};
$('#select-filtered').onclick=()=>{
  const matches=filteredWorks();
  if(!matches.length)return;
  const next=new Set([...selectedIds,...matches.map(w=>w.id)]);
  if(next.size>200)return toast('每次最多选择 200 幅，请缩小筛选范围');
  selectedIds=next;anchor=null;renderWorks();
};
$('#select-page').onchange=()=>{
  const checked=$('#select-page').checked, works=currentWorks();
  if(checked&&new Set([...selectedIds,...works.map(w=>w.id)]).size>200){toast('每次最多选择 200 幅');selectionState();return;}
  for(const w of works)checked?selectedIds.add(w.id):selectedIds.delete(w.id);
  anchor=null;renderWorks();
};
let priorPage=1;
$('#only-selected').onclick=()=>{
  if(!review)priorPage=pageNumber;
  review=!review;pageNumber=review?1:priorPage;anchor=null;
  renderWorks();$('.library-summary').scrollIntoView({block:'start'});
};
$('#clear-selection').onclick=()=>{if(review)pageNumber=priorPage;selectedIds.clear();anchor=null;renderWorks();};
for(const [id,step] of [['previous-page',-1],['next-page',1]]) $('#'+id).onclick=()=>{
  pageNumber+=step;renderWorks();$('.library-summary').scrollIntoView({block:'start'});
};
menu.onclick=()=>menu.setAttribute('aria-expanded',String(menu.getAttribute('aria-expanded')!=='true'));
$('.admin-tabs').addEventListener('click',event=>{
  const tab=event.target.closest('[data-tab]');
  if(!tab)return;
  for (const item of $('#studio-tabs').querySelectorAll('[data-tab]')) {
    if(item === tab)item.setAttribute('aria-current','page');
    else item.removeAttribute('aria-current');
  }
  rememberLocation();
  menu.textContent='☰　'+tab.textContent;menu.setAttribute('aria-expanded','false');
  if(tab.dataset.tab==='work-panel')renderWorks();
  $('.dashboard-heading h1').textContent=tab.dataset.tab==='work-panel'?'我的作品':tab.textContent;
});
for (const button of document.querySelectorAll('[data-tab]')) button.onclick=()=>{for(const item of document.querySelectorAll('[data-tab]')) item.classList.toggle('active',item===button);for(const panel of document.querySelectorAll('.admin-panel')) panel.hidden=panel.id!==button.dataset.tab;};
function hasUnsaved() { return journalDirty() || lifecycleDirty() || studioDirty() || settingsDirty || settingsSaving || saving || editDirty || batchDirty || uploading || queue.some(i=>i.state!=='done'); }
window.addEventListener('beforeunload',e=>{if(hasUnsaved()){e.preventDefault();e.returnValue='';}});
$('#logout').onclick=async()=>{if(hasUnsaved()&&!confirm('还有未保存的修改或未完成的上传，确定退出？'))return;try{await api('/api/logout',json('POST',{}));settingsDirty=editDirty=batchDirty=false;queue=[];try{sessionStorage.removeItem(locationKey);}catch{}location.reload();}catch(e){toast(e.message);}};
let tilePoll, tileToken=0, angleView, angleRequest, viewerScript, angleToken=0;
let angleObserver,angleFrame;
const itinerary=tourEditor($('#work-form'),()=>angleView,()=>$('#angle-preview').onclick());
function fitAnglePreview(){
  cancelAnimationFrame(angleFrame);
  angleFrame=requestAnimationFrame(()=>{
    const canvas=$('#angle-canvas'),apply=$('#angle-apply');
    if(!angleView || canvas.hidden || !canvas.clientWidth)return;
    angleView.resize();
    const viewport=canvas.closest('.dialog-scroll');
    const top=canvas.getBoundingClientRect().top;
    const bottom=apply.getBoundingClientRect().bottom;
    const height=viewport.clientHeight;
    // Scroll the editor only; the fixed footer lies outside this viewport.
    const offset=top-viewport.getBoundingClientRect().top;
    viewport.scrollTop+=offset-Math.max(0,(height-(bottom-top))/2);
  });
}
function closeAngles(){
  angleObserver?.disconnect();
  angleObserver=null;
  cancelAnimationFrame(angleFrame);
  angleToken++;
  angleRequest?.abort();
  angleRequest=null;
  const canvas=$('#angle-canvas');
  delete canvas.dataset.engine;delete canvas.dataset.level;delete canvas.dataset.tiles;
  angleView?.destroy();
  $('#hotspot-layout').hidden=true;
  angleView=null;canvas.replaceChildren();
  $('#angle-canvas').hidden=$('#angle-apply').hidden=true;
  $('#angle-help').textContent='';
}
function loadAngleTools(){
  if(window.pannellum)return Promise.resolve();
  if(!viewerScript)viewerScript=new Promise((resolve,reject)=>{
    const css=make('link');
    css.rel='stylesheet';
    css.href='/vendor/pannellum/pannellum.css';
    const script=make('script');
    script.src='/vendor/pannellum/pannellum.js';
    script.onload=resolve;
    script.onerror=()=>{viewerScript=null;reject(Error());};
    document.head.append(css,script);
  });
  return viewerScript;
}
$('#angle-preview').onclick=async()=>{
  const work=editingWork;
  const help=$('#angle-help'),fields=$('#work-form').elements;
  closeAngles();
  const ticket=angleToken;
  help.textContent='正在准备视角预览…';
  try{
    const canvas=$('#angle-canvas');
    const active=()=>ticket===angleToken&&work===editingWork&&$('#edit-dialog').open;
    const yaw=+fields.yaw.value,pitch=+fields.pitch.value,hfov=+fields.hfov.value;
    const instructions='拖动或缩放预览图，选好角度后点击使用并保存作品。';
    function loaded(){
      if(!active())return;
      help.textContent=instructions;
      $('#angle-apply').hidden=false;
      angleObserver=new ResizeObserver(fitAnglePreview);
      angleObserver.observe(canvas);
      angleObserver.observe(canvas.closest('.dialog-scroll'));
      fitAnglePreview();
    }
    const controller=angleRequest=new AbortController();
    const {signal}=controller;
    try{
      const [engine,info]=await Promise.all([import('/vendor/sphere.js'),
        api('/api/admin/tiles/'+encodeURIComponent(work.id)+'?engine=sphere',{signal})]);
      if(!active())return;
      canvas.hidden=false;
      const unavailable=()=>{if(active())help.textContent='高清预览已过期，请重新打开预览。';};
      const view=await engine.sphere({container:canvas,work,config:{sphere:{...info,private:true}},
        yaw,pitch,hfov,signal,callbacks:{quality:'ultra',spin(){},gyro(){},motion:value=>itinerary.state(value==='tour'),removed:unavailable,
          warning(){if(active())help.textContent='部分高清细节未加载，可重新打开预览。';},
          recovered(){if(active())help.textContent=instructions;},
          crowded(value){
            const note=$('#hotspot-layout');
            if(note.hidden===value)note.hidden=!value;
          }}});
      if(!active())return;
      angleView=view;
      updateHotspots();
      canvas.addEventListener('keydown',e=>{
        const delta={ArrowLeft:[-5,0],ArrowRight:[5,0],ArrowUp:[0,5],ArrowDown:[0,-5]}[e.key];
        if(delta){e.preventDefault();view.turn(...delta);}
      },{signal});
      loaded();
      return;
    }catch(error){
      if(!active()||[401,403,404].includes(error.status))throw error;
      controller.abort();
      canvas.replaceChildren();
      await loadAngleTools();
      if(!active())return;
    }
    canvas.hidden=false;
    angleView=window.pannellum.viewer(canvas,{type:'equirectangular',panorama:work.preview,autoLoad:true,showControls:false,
      yaw,pitch,hfov,minHfov:40,maxHfov:120});
    angleView.on('load',loaded);
    angleView.on('error',()=>{if(ticket===angleToken)help.textContent='无法显示预览，仍可手动输入角度。';});
  }catch{if(ticket===angleToken)help.textContent='无法显示预览，仍可手动输入角度。';}
};
$('#angle-apply').onclick=()=>{
  if(!angleView)return;
  const fields=$('#work-form').elements;
  fields.yaw.value=Math.round(angleView.getYaw());
  fields.pitch.value=Math.round(angleView.getPitch());
  fields.hfov.value=Math.max(40,Math.min(120,Math.round(angleView.getHfov())));
  editDirty=true;
  $('#angle-help').textContent='已填入下方视角，保存作品后生效。';
};
async function showTiles(work,action='check'){
  clearTimeout(tilePoll);
  const token=++tileToken;
  const button=$('#rebuild-tiles'),label=$('#tile-state');
  button.disabled=true;
  label.textContent='正在检查全景…';
  try{
    const progress=await api('/api/admin/tiles/'+encodeURIComponent(work.id)+'?engine=sphere'+(action==='poll'?'&poll=1':''),action==='refresh'?json('POST',{}):{});
    if(token!==tileToken)return;
    const {state,count,total,reason}=progress,busy=state==='queued'||state==='running';
    const source=work.width+' × '+work.height+' · ';
    label.textContent=source+(state==='error'?'生成失败 · '+reason:state==='queued'?'等待处理':
      (state==='running'?'正在生成':'已就绪')+(total?' · 高清切片 '+count+' / '+total:' · 整图'));
    button.hidden=false;
    button.textContent=state==='error'?'重试生成':total?'重新生成高清切片':'重新生成画面';
    button.disabled=busy;
    if(busy&&$('#edit-dialog').open)tilePoll=setTimeout(()=>showTiles(work,'poll'),700);
  }catch{
    if(token===tileToken){button.disabled=false; label.textContent='检查失败，请稍后重试';}
  }
}
$('#edit-dialog').addEventListener('close',()=>{closeAngles();tileToken++;clearTimeout(tilePoll);});
const workLabels={tour:'巡游路线',extraHotspots:'其他漫游热点',hotspotTarget:'热点目标',hotspotYaw:'热点水平角',hotspotPitch:'热点俯仰角',yaw:'水平角',pitch:'俯仰角',hfov:'视野',title:'标题',category:'题材',location:'地点',year:'时间',description:'描述',seriesId:'所属系列',vcgLicenseUrl:'视觉中国链接',tuchongLicenseUrl:'图虫链接',panoramaMode:'全景加载方式',status:'发布状态'};
const workValues=work=>({...work,tour:JSON.stringify(work.tour||[]),extraHotspots:JSON.stringify(work.extraHotspots||[]),hotspotTarget:work.hotspotTarget||'',hotspotYaw:String(work.hotspotYaw??0),hotspotPitch:String(work.hotspotPitch??0),yaw:String(work.yaw??0),pitch:String(work.pitch??0),hfov:String(work.hfov??100),status:statusOf(work),panoramaMode:work.panoramaMode||'auto'});
function draftPoints(){
  const f=$('#work-form').elements;
  return pointsOf({hotspotTarget:f.hotspotTarget.value,hotspotYaw:f.hotspotYaw.value,hotspotPitch:f.hotspotPitch.value,
    extraHotspots:JSON.parse(f.extraHotspots.value||'[]')});
}
function updateHotspots(){
  const points=draftPoints();
  const {error,warning}=checkPoints(points);
  const feedback=$('#hotspot-feedback');
  feedback.textContent=error||warning||'';
  feedback.hidden=!feedback.textContent;
  if(angleView?.setHotspots){
    const targets=Array.from($('#work-form').elements.hotspotTarget.options);
    angleView.setHotspots(points.map(p=>({...p,title:targets.find(option=>option.value===p.id)?.text||'目标不可用'})));
  }
  return error&&JSON.stringify(points)!==JSON.stringify(pointsOf(editingWork))?error:'';
}
function renderExtraHotspots(fields){
  const list=$('#extra-hotspots'),add=$('#add-hotspot');
  const points=JSON.parse(fields.extraHotspots.value||'[]');
  const targets=Array.from(fields.hotspotTarget.options).filter(o=>o.value);
  function sync(){
    fields.extraHotspots.value=JSON.stringify(points);
    editDirty=true;
    updateHotspots();
  }
  function render(){
    list.replaceChildren();
    add.disabled=!targets.length||points.length>=11;
    points.forEach((point,index)=>{
      const row=make('div','hotspot-row');
      const label=make('label','','热点 '+(index+2)+' · 点击后前往');
      const target=make('select');
      for(const option of targets)target.add(new Option(option.text,option.value));
      target.value=point.id;
      target.required=true;
      target.onchange=()=>{point.id=target.value;sync();};
      label.append(target);
      const angles=make('div','angle-fields');
      const inputs={};
      for(const [key,name,limit] of [['yaw','水平角 °',180],['pitch','俯仰角 °',90]]){
        const field=make('label','',name);
        const input=inputs[key]=make('input');
        Object.assign(input,{type:'number',min:-limit,max:limit,step:'any',required:true,value:point[key]});
        input.oninput=()=>{point[key]=input.valueAsNumber;sync();};
        field.append(input);angles.append(field);
      }
      const use=make('button','secondary','用预览中心定位'),remove=make('button','quiet','删除此热点');
      use.type=remove.type='button';
      use.onclick=()=>{
        if(!angleView){$('#angle-preview').click();return;}
        inputs.yaw.value=point.yaw=Math.round(angleView.getYaw());
        inputs.pitch.value=point.pitch=Math.round(angleView.getPitch());
        sync();
      };
      remove.onclick=()=>{points.splice(index,1);sync();render();};
      angles.append(use);row.append(label,angles,remove);list.append(row);
    });
  }
  add.onclick=()=>{
    const next=targets.find(o=>o.value!==fields.hotspotTarget.value&&!points.some(p=>p.id===o.value))||targets[0];
    if(!next||points.length>=11)return;
    const point={id:next.value,yaw:Math.round(angleView?.getYaw()??0),pitch:Math.round(angleView?.getPitch()??0)};
    const {error}=checkPoints([...draftPoints(),point]);
    if(error){
      const feedback=$('#hotspot-feedback');
      feedback.hidden=false;
      feedback.textContent='未添加热点。请先移动预览中心或调整已有热点的位置。';
      return;
    }
    points.push(point);
    sync();render();list.lastElementChild.querySelector('select').focus();
  };
  render();
}
function fillWork(work,values){
  closeAngles();
  editingWork=work;$('#edit-preview').src=work.preview;$('#edit-preview').alt=work.title;
  const fields=$('#work-form').elements;
  fields.hotspotTarget.replaceChildren(new Option('不添加热点',''));
  for(const target of portfolio.works.filter(w=>w.kind==='panorama'&&w.id!==work.id)){
    fields.hotspotTarget.add(new Option(target.title+(statusOf(target)==='draft'?'（草稿，暂不展示）':''),target.id));
  }
  fields.hotspotTarget.onchange=()=>{$('#hotspot-fields').hidden=!fields.hotspotTarget.value;updateHotspots();};
  fields.hotspotYaw.oninput=fields.hotspotPitch.oninput=updateHotspots;
  $('#hotspot-apply').onclick=()=>{
    if(!angleView){$('#angle-preview').click();return;}
    fields.hotspotYaw.value=Math.round(angleView.getYaw());
    fields.hotspotPitch.value=Math.round(angleView.getPitch());
    updateHotspots();
    editDirty=true;
  };
  for(const key of Object.keys(workLabels))$('#work-form').elements[key].value=values[key]??'';
  fields.hotspotTarget.onchange();
  renderExtraHotspots(fields);
  itinerary.load();
  $('#pano-editor').hidden=work.kind!=='panorama';
  if(work.kind==='panorama'){
    const mode=$('#work-form').elements.panoramaMode;
    mode.onchange=()=>{
      const tiles=mode.value==='tiles' || (mode.value==='auto' && work.width>=4096);
      $('#panorama-mode-help').textContent=(mode.value==='auto'?'已根据图片尺寸选择加载方式。':'')+
        (tiles?'先显示全景，再加载当前视野内的高清细节。':'一次加载整张全景图，无需切片。');
    };
    mode.onchange();
    $('#rebuild-tiles').onclick=()=>showTiles(work,'refresh');
    $('#view-published').hidden=statusOf(work)!=='published';
    $('#view-published').href='/work/'+encodeURIComponent(work.id);
    showTiles(work);
  }
  $('#panorama-mode-field').hidden=$('#panorama-mode-help').hidden=work.kind!=='panorama';
  $('#work-form .extra-fields summary').textContent=work.kind==='panorama'?'图片授权与全景设置':'图片授权';
  $('#edit-credit').textContent=work.demo?'示例图片 · '+(work.credit||''):'';
}
function edit(work) {
  beginReplacement(work.id,work.kind);editDirty=false;workConflicts=[];$('#work-form').reset();
  fillWork(work,workValues(work));message($('#work-message'),'');$('#edit-dialog').showModal();$('#edit-dialog .dialog-scroll').scrollTop=0;
}
async function reloadWorkDraft(){
  const base=editingWork;
  const draft=Object.fromEntries(Object.keys(workLabels).map(key=>[key,$('#work-form').elements[key].value]));
  await dashboard();
  const latest=portfolio.works.find(w=>w.id===base.id);
  if(!latest)throw Error('作品已移出图库，未提交修改。请先复制需要保留的内容。');
  const {fields,conflicts}=reconcileEdit(workValues(base),draft,workValues(latest));
  workConflicts=conflicts;
  fillWork(latest,fields);
  const changed=conflicts.length?'双方都改了'+conflicts.map(k=>workLabels[k]).join('、')+'，请核对。':'';
  message($('#work-message'),'其他窗口已更新作品，本次未保存。已保留本地编辑，发布状态沿用最新版（'+
    (fields.status==='draft'?'未发布':'已发布')+'）。'+changed+'请核对后再提交。');
}
$('#work-form').oninput=()=>{editDirty=true;};
function closeEdit() { if(saving || replacementBusy())return;if((editDirty || replacementDirty())&&!confirm('放弃未保存的作品修改？'))return;editDirty=false;beginReplacement(editingWork.id);$('#edit-dialog').close(); }
for(const b of document.querySelectorAll('.close-edit')) b.onclick=closeEdit;
$('#edit-dialog').addEventListener('cancel',e=>{e.preventDefault();closeEdit();});
async function saveWorks(batch,request){
  if(saving||replacementBusy())return;
  saving=true;
  const dialog=$(batch?'#batch-dialog':'#edit-dialog');
  const status=$(batch?'#batch-message':'#work-message');
  message(status,batch?'正在应用修改…':'正在保存…');
  try{
    await withLockedControls(dialog,async()=>{
      let saved;
      try{saved=await request();}
      catch(error){
        if(error.code!=='EDIT_CONFLICT')throw error;
        if(!batch)return reloadWorkDraft();
        await dashboard();
        batchVersions=selectedVersions();batchConflict=true;
        message(status,'所选作品有变化，整批均未修改。请核对最新状态后再应用。');
        return;
      }
      if(batch){batchDirty=false;selectedIds.clear();}
      else {editDirty=false;editingWork=saved;workConflicts=[];}
      const keepOpen=!batch&&replacementDirty();
      let result=batch?'所选作品已更新':keepOpen?'作品信息已保存，可以继续替换图片':'作品已更新';
      if(!await syncCommitted({saved:batch?saved.works:[saved]}))result='修改已保存，完整图库暂未同步。';
      if (keepOpen) message(status,result,true);
      else {
        message(status,'');
        dialog.close();
        toast(result);
      }
    });
  }catch(error){message(status,error.message);}
  finally{saving=false;}
}
$('#work-form').onsubmit=event=>{
  event.preventDefault();
  if(editingWork.kind==='panorama'&&updateHotspots()){
    $('#pano-editor').closest('details')?.setAttribute('open','');
    $('#hotspot-feedback').scrollIntoView({block:'center'});
    return;
  }
  const payload=Object.fromEntries(new FormData(event.target));
  const conflicts=workConflicts.filter(key=>payload[key]!==workValues(editingWork)[key]);
  if(conflicts.length&&!confirm('以下字段在其他窗口也已修改，确定使用当前表单覆盖？\n'+
    conflicts.map(k=>workLabels[k]+'（线上最新值） '+(editingWork[k]||'空')).join('\n')))return;
  payload.tour=JSON.parse(payload.tour||'[]');
  payload.extraHotspots=JSON.parse(payload.extraHotspots||'[]');
  payload.editVersion=editingWork.editVersion;
  return saveWorks(false,()=>api('/api/works/'+editingWork.id,json('PUT',payload)));
};
$('#cancel-delete').onclick=()=>$('#delete-dialog').close();
$('#confirm-delete').onclick=async()=>{
  const b=$('#confirm-delete');b.disabled=true;
  try{
    const result=await api('/api/works/'+deletingWork.id,json('DELETE',{editVersion:deletingWork.editVersion}));
    $('#delete-dialog').close();await syncCommitted({trashed:result.work});toast('作品已移入回收站');
  }catch(e){
    if(e.code==='EDIT_CONFLICT'){$('#delete-dialog').close();toast(e.message);await dashboard().catch(()=>toast('请刷新后核对作品。'));}
    else message($('#delete-message'),e.message);
  }finally{b.disabled=false;}
};
let rowChanges=new Map();
const selectedVersions=()=>Object.fromEntries(portfolio.works.filter(w=>selectedIds.has(w.id)).map(w=>[w.id,w.editVersion]));
$('#batch-edit').onclick=()=>{batchDirty=false;batchConflict=false;batchVersions=selectedVersions();$('#batch-form').reset();
  $('#row-editor').open=false;
  rowChanges=batchRows(portfolio.works.filter(w=>selectedIds.has(w.id)),portfolio,$('#batch-rows'));
  const outside=selectedIds.size-currentWorks().filter(w=>selectedIds.has(w.id)).length;
  $('#batch-summary').textContent=outside?' 包括本页外的 '+outside+' 幅，请先核对所选作品。':'';
  for(const key of ['category','location','status','seriesId']) $('#batch-form').elements[key].disabled=true;$('#batch-title').textContent='批量编辑 '+selectedIds.size+' 幅作品';message($('#batch-message'),'');$('#batch-dialog').showModal();$('#batch-dialog .dialog-scroll').scrollTop=0;};
for(const [check,key] of [['changeCategory','category'],['changeLocation','location'],['changeStatus','status'],['changeSeries','seriesId']]) $('#batch-form').elements[check].onchange=()=>{$('#batch-form').elements[key].disabled=!$('#batch-form').elements[check].checked;};
$('#batch-form').oninput=event=>{if(!event.target.closest('.row-tools'))batchDirty=true;};
function closeBatch(){if(saving)return;if(batchDirty&&!confirm('放弃未应用的批量修改？'))return;batchDirty=false;$('#batch-dialog').close();}
for(const b of document.querySelectorAll('.close-batch')) b.onclick=closeBatch;
$('#batch-dialog').addEventListener('cancel',e=>{e.preventDefault();closeBatch();});
$('#batch-form').onsubmit=event=>{
  event.preventDefault();
  const fields=event.target.elements,changes={};
  for(const [check,key] of [['changeCategory','category'],['changeLocation','location'],['changeStatus','status'],['changeSeries','seriesId']]){
    if(fields[check].checked)changes[key]=fields[key].value;
  }
  if(!Object.keys(changes).length&&!rowChanges.size){message($('#batch-message'),'请勾选至少一个需要修改的字段');return;}
  if(batchConflict&&!confirm('所选作品已更新。确认对 '+selectedIds.size+' 幅作品应用当前勾选的修改？'+(changes.status==='published'?'这些作品将全部公开。':'')))return;
  const payload={ids:[...selectedIds],changes,rows:Object.fromEntries(rowChanges),versions:batchVersions};
  return saveWorks(true,()=>api('/api/works/batch',json('PATCH',payload)));
};
$('#check-mark').onchange=async event=>{
  const input=event.currentTarget,file=input.files[0],result=$('#mark-result');
  if(!file)return;
  input.value='';
  if(file.size>20*1024*1024){result.textContent='请选择不超过 20 MB 的图片。';return;}
  input.disabled=true;
  result.textContent='正在比对…';
  try{
    const body=new FormData();
    body.append('photo',file);
    const {match}=await api('/api/admin/watermark/check',{method:'POST',body});
    result.textContent=match?'可能来自《'+match.title+'》 · '+match.id+'。结果仅供核对。':'未找到可靠匹配。请尽量使用未经裁剪的展示图。';
  }catch(error){result.textContent=error.message;}
  finally{input.disabled=false;}
};
const settingsForm=$('#settings-form');
let settingsSaving=false,settingsBase={},settingsVersion;
const readSettings=()=>Object.fromEntries(new FormData(settingsForm));
function setSettingsBase(saved,current){
  const {editVersion,...values}=saved;
  Object.assign(portfolio.settings,values);
  settingsVersion=portfolio.versions.settings=editVersion;
  settingsBase=Object.fromEntries(Object.keys(current).map(key=>[key,String(values[key]??'')]));
  $('#admin-studio-name').textContent=values.name;
  document.title='作品管理 · '+values.name;
}
function applySettings(merged){
  for(const [name,value] of Object.entries(merged.fields)){
    const input=settingsForm.elements[name];
    if(input.tagName==='SELECT' && value && ![...input.options].some(o=>o.value===value)){
      input.append(option(value,'其他窗口选择的作品（请刷新图库核对）'));
    }
    if(input.value!==value)input.value=value;
  }
  settingsDirty=merged.dirty;
  bindPicker($('#cover-work'),'选择备用封面');
  bindPicker($('#share-cover-work'),'选择网站分享封面');
  mountPreview(portfolio);
}
function settingsStatus(){
  $('#contact-help').hidden=acceptsEnquiries(readSettings());
  $('#settings-dirty').textContent=settingsSaving?'正在保存…':settingsDirty?'有未保存的修改':'设置已保存';
}
settingsForm.oninput=()=>{
  settingsDirty=[...new FormData(settingsForm)].some(([key,value])=>value!==settingsBase[key]);
  message($('#settings-message'),'');
  settingsStatus();
};
settingsForm.onsubmit=async e=>{
  e.preventDefault();
  if(settingsSaving)return;
  const button=settingsForm.querySelector('button.primary');
  const submitted=readSettings();
  button.disabled=settingsSaving=true;
  message($('#settings-message'),'');
  settingsStatus();
  try{
    const saved=await api('/api/settings',json('PUT',{...submitted,editVersion:settingsVersion}));
    const current=readSettings();
    setSettingsBase(saved,current);
    applySettings(reconcileSettings(submitted,current,saved));
    message($('#settings-message'),settingsDirty?'保存期间有新修改，请再次保存。':'已保存。',!settingsDirty);
  }catch(error){
    if(error.code==='EDIT_CONFLICT'&&error.latest){
      const base=settingsBase,current=readSettings();
      setSettingsBase(error.latest,current);
      const merged=mergeConfig(base,current,settingsBase);
      applySettings(merged);
      message($('#settings-message'),conflictNotice('网站设置',merged));
    }else message($('#settings-message'),error.message);
  }finally{
    button.disabled=settingsSaving=false;
    settingsStatus();
  }
};
let comparison=0;
function clearQueue() {
  comparison++;
  $('#compare-result').hidden=true;
  $('#compare-library').disabled=false;
  for(const item of queue) URL.revokeObjectURL(item.url);
  queue=[];
}
const uploadForm=$('#upload-form'), dateField=uploadForm.elements.year;
const exifToggle=$('#read-date'), progressSummary=$('#upload-summary');
const startUpload=$('#start-upload'),retryUploads=make('button','secondary');
const resumeUploads=make('button','primary'),refreshGallery=make('button','secondary','刷新图库');
for(const button of [refreshGallery,retryUploads,resumeUploads]){
  button.type='button';button.hidden=true;startUpload.before(button);
}
const loginHint=make('div','upload-login');
const loginLink=make('a','','在新标签页登录');
loginLink.href='/admin';loginLink.target='_blank';loginLink.rel='noopener';
loginHint.append('登录已过期，请',loginLink,'，再回到这里继续。请保留本页。');
loginHint.hidden=true;progressSummary.prepend(loginHint);
// Validate just the fields used by the requested operation. Appended files
// must not block a single retry, and a retry does not use the current defaults.
uploadForm.noValidate=true;
uploadForm.addEventListener('keydown',event=>{
  // Editing a failed row must not submit unrelated pending photos.
  if(event.key==='Enter'&&!event.isComposing&&event.target.matches('input[type="text"], input:not([type])')){
    event.preventDefault();
  }
});
$('#upload-options').after(make('p','field-help upload-policy',
  '统一设置只用于新上传。继续上传和重试时，沿用首次发布状态和默认资料，可逐张覆盖题材、地点及系列。'));
const issueFilter = $('#queue-issues');
const isIssue = item => item.state === 'error' || item.state === 'paused';
const showingIssues = () => issueFilter.getAttribute('aria-pressed') === 'true';
function filterQueue(issuesOnly) {
  issueFilter.setAttribute('aria-pressed',String(issuesOnly));
  issueFilter.textContent = issuesOnly ? '显示全部' : '只看异常';
  for (const item of queue) item.row.hidden = issuesOnly && !isIssue(item) && item.state!=='queued' && item.state!=='uploading';
}
function jumpToItem(item) {
  item?.row.scrollIntoView({block:'center'});
  item?.toggle.focus({preventScroll:true});
}
issueFilter.onclick = () => {
  const only = !showingIssues();
  filterQueue(only);
  updateSummary();
  jumpToItem(only ? queue.find(isIssue) : queue[0]);
};
$('#jump-queue').onclick = () => {
  jumpToItem(queue.find(i=>i.state==='uploading') || queue.find(isIssue) || queue.find(i=>!i.row.hidden));
};
const defaults=()=>({year:dateField.value,kind:$('#work-kind').value,qualityMode:$('#upload-quality').value});
$('#new-work').onclick=()=>{
  clearQueue();uploadForm.reset();$('#upload-options').disabled=false;updateDefaults();
  message($('#upload-message'),'');renderQueue();$('#upload-dialog').showModal();$('#upload-dialog .dialog-scroll').scrollTop=0;
};
let inspections=Promise.resolve();
function chooseFiles(files) {
  if(uploading||refreshingGallery)return;
  comparison++;
  $('#compare-library').disabled=false;
  $('#compare-result').hidden=true;
  filterQueue(false);
  const {added,invalid,oversize,overflow}=selectUploadFiles(files,queue.length);
  for (const file of added) {
    const item={file,id:crypto.randomUUID(),url:URL.createObjectURL(file),title:file.name.replace(/\.[^.]+$/,'').slice(0,80),state:'pending',percent:0,error:''};
    queue.push(item);
    inspections=inspections.then(async()=>{
      if(!queue.includes(item))return;
      const metadata=await inspectPhoto(file);
      try{
        const bitmap=await createImageBitmap(file,{resizeWidth:90,resizeHeight:80,resizeQuality:'high'});
        item.signature=signature(bitmap);
        bitmap.close();
        let match=queue.find(other=>other!==item&&similar(other.signature,item.signature))?.title;
        if(!match)for(const thumb of document.querySelectorAll('.admin-card-frame img')){
          if(thumb.naturalWidth&&similar(signature(thumb),item.signature)){match=thumb.alt;break;}
        }
        if(match)item.similar=match;
      }catch{ /* Unsupported formats still go through the normal upload validation. */ }
      item.meta=metadata;
      if(queue.includes(item)){item.refreshMeta();updateSummary();}
    }).catch(()=>{item.meta={};if(queue.includes(item))updateSummary();});
  }
  const warnings=[invalid&&('空文件或格式不支持 '+invalid+' 个'),oversize&&('超过 200 MB '+oversize+' 个'),
    overflow&&('超过每批 100 张的上限 '+overflow+' 个')].filter(Boolean);
  message($('#upload-message'),warnings.length?'未加入队列：'+warnings.join('，')+'。':'');
  renderQueue();
}
$('#photo-input').onchange=e=>{chooseFiles(e.target.files);e.target.value='';};
$('#upload-zone').ondragover=e=>e.preventDefault();
$('#upload-zone').ondrop=e=>{e.preventDefault();chooseFiles(e.dataTransfer.files);};
function updateDefaults(){
  const panorama=$('#work-kind').value==='panorama';
  $('#pano-upload-help').hidden=!panorama;
  $('#photo-ratio-help').hidden=panorama;
  $('#quality-field').hidden=panorama && !queue.some(item=>item.kind==='photo');
  for(const item of queue)if(item.state==='pending')item.refreshMeta();
}
$('#upload-quality').onchange=$('#work-kind').onchange=exifToggle.onchange=dateField.oninput=updateDefaults;
function updateSummary(){
  const {done,failed,pending,paused,percent}=queueStats(queue);
  const scanning=queue.filter(i=>!i.meta).length;
  progressSummary.hidden=!queue.length;
  issueFilter.hidden=uploading || !(failed+paused);
  $('#upload-form .dialog-actions .close-upload').textContent=done && done===queue.length?'完成并关闭':'关闭';
  $('#upload-total').value=percent;
  $('#upload-counts').textContent='共 '+queue.length+' 张 · 成功 '+done+' · 失败 '+failed+' · 等待 '+pending+(paused?' · 暂停 '+paused:'')+(scanning?' · 读取信息 '+scanning:'');
  loginHint.hidden=!uploadNeedsLogin;
  refreshGallery.hidden=uploading||!(galleryNeedsRefresh||uploadNeedsLogin&&done);
  resumeUploads.hidden=uploading||!paused;
  resumeUploads.textContent='继续上传（'+paused+'）';
  const retries=uploadTargets(queue,true).length;
  startUpload.disabled=uploading||showingIssues()||!!scanning||!pending;
  startUpload.hidden=showingIssues() || (!!queue.length&&!pending&&!uploading);
  startUpload.textContent=uploading?'处理中 '+Math.min(99,percent)+'%':failed||paused?'上传新照片（'+pending+'）':'开始上传';
  retryUploads.hidden=uploading||!retries;
  retryUploads.textContent='重试失败项（'+retries+'）';
  $('#organize-batch').hidden=uploading || !done || done!==queue.length;
  $('#photo-input').disabled=uploading||queue.length>=100;
}
// Full-library matching is explicit: never fetch an entire private library
// merely because the user selected a file. Process thumbnails sequentially.
$('#compare-library').onclick=async()=>{
  const button=$('#compare-library'),result=$('#compare-result');
  const ticket=++comparison;
  button.disabled=true;
  result.hidden=false;
  result.textContent='正在读取所选照片…';
  await inspections;
  const works=portfolio.works.slice(),items=queue.filter(item=>item.signature&&item.state!=='done');
  let missed=0;
  try{
    for(const [index,work] of works.entries()){
      if(ticket!==comparison||uploading||!items.length)return;
      result.textContent='正在比对图库 '+(index+1)+' / '+works.length;
      try{
        const image=new Image();
        image.src=work.preview;
        await image.decode();
        if(ticket!==comparison)return;
        const pixels=signature(image);
        for(const item of items){
          if(!item.similar&&similar(pixels,item.signature)){
            item.similar=work.title;
            item.refreshMeta();
          }
        }
      }catch{missed++;}
    }
  }finally{
    if(ticket===comparison){
      result.textContent=uploading?'已停止比对。':!items.length?'没有可比对的待上传照片。':
        '已比对 '+items.length+' 张，发现 '+items.filter(i=>i.similar).length+' 张可能相似。请人工核对。'+(missed?'有 '+missed+' 张缩略图无法读取。':'');
      button.disabled=false;
    }
  }
};
$('#queue-compact').onclick=()=>{
  const show=queue.some(item=>!item.expanded);
  for(const item of queue)item.expand(show);
  $('#queue-compact').textContent=show?'收起全部资料':'展开全部资料';
};
function renderQueue(){
  $('#compare-library').hidden=uploading||!queue.length||!portfolio.works.length;
  $('#queue-compact').hidden=!queue.length;
  $('#queue-compact').textContent=queue.every(item=>item.expanded)?'收起全部资料':'展开全部资料';
  $('#upload-queue').replaceChildren(...queue.map(item=>{
    const row=make('div','upload-row'),img=make('img');
    img.loading='lazy';img.decoding='async';img.src=item.url;img.alt='';
    const content=make('div','upload-row-content'),title=make('input');
    title.value=item.title;title.maxLength=80;title.required=true;
    title.setAttribute('aria-label','作品标题：'+item.file.name);
    title.oninput=()=>{item.title=title.value;title.setCustomValidity('');};
    item.titleInput=title;
    const progress=make('progress');progress.max=100;progress.value=item.percent;progress.setAttribute('aria-label',item.file.name+' 上传进度');item.progress=progress;
    const status=make('span','upload-item-status');item.statusNode=status;
    const meta=make('p','photo-notes'),options=make('div','item-fields'),kind=make('select'),date=make('input');
    kind.setAttribute('aria-label','作品类型：'+item.file.name);
    kind.append(new Option('跟随统一类型',''),new Option('摄影照片','photo'),new Option('360° 全景','panorama'));
    kind.value=item.kind||'';
    kind.onchange=()=>{
      const previous=uploadFields(item,defaults(),exifToggle.checked).kind;
      item.kind=kind.value;
      if(item.duplicate&&previous!==uploadFields(item,defaults(),exifToggle.checked).kind){
        item.duplicate=null;item.error='类型已更改，请单独重试';renderQueue();
      }else item.refreshMeta();
      updateDefaults();
    };
    date.maxLength=20;date.placeholder='拍摄日期（选填）';date.setAttribute('aria-label','拍摄日期：'+item.file.name);
    date.oninput=()=>{item.dateOverride=date.value;};
    const reset=make('button','quiet',item.original?'恢复原默认':'跟随默认');reset.type='button';
    const {container,inputs}=metadataInputs(portfolio,item.overrides||{},(key,value)=>{
      item.overrides??={};
      if(value===undefined)delete item.overrides[key];else item.overrides[key]=value;
    },item.file.name,true);
    reset.onclick=()=>{
      delete item.dateOverride;delete item.overrides;
      for(const input of Object.values(inputs))input.value='';
      kind.value='';kind.onchange();
    };
    const quality=make('p','photo-notes');
    const compare=make('button','quiet quality-compare','对比画质');
    compare.type='button';
    compare.onclick=()=>comparePhoto(item.file,(item.original||defaults()).qualityMode,item.meta);
    item.refreshMeta=()=>{
      const m=item.meta;
      const values=item.state==='done'?item.fields:uploadFields(item,defaults(),exifToggle.checked);
      if(date.value!==values.year)date.value=values.year;
      const base=item.original||defaults();
      kind.options[0].textContent=(item.original?'原默认':'统一')+' · '+(base.kind==='panorama'?'全景':'照片');
      if(item.state==='done')kind.value=values.kind;
      const full=values.kind==='panorama'||values.qualityMode==='full';
      compare.hidden=full||uploading||item.state==='done'||!m;
      quality.textContent=item.result && item.resultKind===values.kind ? item.result :
        full?'保留原分辨率，移除拍摄信息':values.qualityMode==='small'?'节省空间 · 长边不超过 2560 px':'摄影级 · 长边不超过 3840 px';
      hint.textContent = m?.panorama && values.kind !== 'panorama' ? '2:1 · 请确认类型' : '';
      if(item.similar)hint.textContent+=' 画面相似：'+item.similar;
      meta.textContent=m?[m.width&&m.height?m.width+' × '+m.height:'',m.panorama && values.kind!=='panorama'?'疑似 2:1 全景，请确认类型':'',m.date?'EXIF '+m.date:'',m.equipment].filter(Boolean).join(' · ') || '无可用拍摄信息':'读取拍摄信息…';
    };
    for(const control of [title,kind,date,reset,...Object.values(inputs)])control.disabled=uploading||item.state==='done'||!!item.retired;
    reset.hidden=item.state==='done'||!!item.retired;
    const toggle=make('button','queue-toggle');
    toggle.type='button';
    const name=make('span','queue-name',item.title || item.file.name);
    const label=make('span','queue-label');
    const hint=make('span','queue-hint');
    const summary=make('span','queue-caption');
    const indicator=make('span','queue-indicator');
    label.append(name,hint);
    summary.append(label,status);
    toggle.append(img,summary,indicator);
    content.id='upload-fields-'+item.id;
    toggle.setAttribute('aria-controls',content.id);
    function expand(show) {
      item.expanded=show;
      content.hidden=!show;
      toggle.setAttribute('aria-expanded',String(show));
      indicator.textContent=show?'收起':'展开';
    }
    toggle.onclick=()=>expand(!item.expanded);
    item.row=row;
    item.toggle=toggle;
    item.expand=expand;
    expand(!!item.expanded);
    title.addEventListener('input',()=>{name.textContent=title.value || item.file.name;});
    options.append(kind,date,reset);
    content.append(title,meta,options,quality,compare);
    if(item.state!=='done')content.append(container);

    const saved=item.state==='done'?item.fields:item.original;
    if(saved){
      const group=saved.seriesId?portfolio.series.find(s=>s.id===saved.seriesId)?.title||'原系列不可用':'不加入系列';
      const visibility=saved.status==='published'?'公开':'未发布';
      content.append(make('p','upload-context',[
        item.state==='done'?visibility:'上传后'+visibility,saved.category,saved.location||'未填地点',group
      ].join(' · ')));
    }
    row.append(toggle,progress,content);item.refreshMeta();
    const controls=make('div','item-actions');
    if(item.state!=='done'&&!uploading){
      const remove=action(controls,'移除',()=>{queue=queue.filter(i=>i!==item);URL.revokeObjectURL(item.url);message($('#upload-message'),'');renderQueue();},'quiet');
      remove.setAttribute('aria-label','移除 '+item.file.name);
      if(item.state==='error'&&!item.retired){
        const duplicate=!!item.duplicate;
        const again=action(controls,duplicate?'仍要另存一份':'重试',()=>runUploads([item],duplicate),'secondary');
        again.setAttribute('aria-label',again.textContent+' '+item.file.name);
      }
    }
    if(controls.childElementCount)content.append(controls);
    if (isIssue(item) && !uploading && !item.seenIssue) {
      expand(true);
      item.seenIssue=true;
    }
    updateItem(item);return row;
  }));
  // Reorder the presentation only. Sending and retrying follow the original queue.
  if (!uploading) {
    const issues=queue.filter(isIssue);
    if (issues.length) $('#upload-queue').prepend(...issues.map(item=>item.row));
  }
  // Keep unrelated pending rows out of view during a retry and after a repeated failure.
  filterQueue(showingIssues() && (uploading || queue.some(isIssue)));
  updateSummary();
}
function updateItem(item) {
  item.progress.hidden=item.state!=='uploading';
  item.progress.value=item.percent;
  item.statusNode.textContent=item.state==='done'?(item.recovered?'此前已保存，已显示实际资料。请在作品库核对。':'已完成'):
    item.state==='paused'?item.pauseReason:item.state==='error'?item.error:
    item.state==='uploading'?(item.optimizing?'正在本机处理…':item.percent===100?'正在保存图片…':'上传中 '+item.percent+'%'):'等待上传';
  item.statusNode.classList.toggle('upload-error',item.state==='error');
  if(uploading)updateSummary();
}
async function uploadOne(item,allowDuplicate){
  item.optimizing=true;
  updateItem(item);
  let result;
  try {
    result=await optimizePhoto(item.file,item.fields.kind,item.fields.qualityMode,item.meta);
    item.result=result.summary;
    item.resultKind=item.fields.kind;
    item.refreshMeta();
  } finally { item.optimizing=false; }
  return new Promise((resolve,reject)=>{
    const body=new FormData();
    setUploadImage(body,item.file,result);
    body.set('title',item.title);body.set('uploadId',item.id);
    if(allowDuplicate){
      body.set('allowDuplicate','true');
      if(item.duplicate?.id)body.set('duplicateId',item.duplicate.id);
    }
    for(const [key,value]of Object.entries(item.fields))body.set(key,value);
    const xhr=new XMLHttpRequest();
    xhr.open('POST','/api/works');xhr.timeout=20*60*1000;
    xhr.upload.onprogress=event=>{
      if(event.lengthComputable&&event.total){
        item.percent=Math.round(event.loaded/event.total*100);updateItem(item);
      }
    };
    xhr.onload=()=>{
      if(xhr.status===401){reject(Object.assign(Error('登录已过期'),{status:401}));return;}
      let result;
      try{result=JSON.parse(xhr.responseText);}catch{reject(Error('服务器返回异常，请重试'));return;}
      if(xhr.status>=200&&xhr.status<300){resolve(result);return;}
      item.retired=['UPLOAD_TRASHED','UPLOAD_DELETED'].includes(result?.code);
      item.duplicate=result?.duplicate;
      const error=Error(result?.error||'上传失败，请重试');
      error.status=xhr.status;
      reject(error);
    };
    xhr.onerror=()=>reject(Error('连接中断，可单独重试'));
    xhr.onabort=()=>reject(Error('上传中断，可单独重试'));
    xhr.ontimeout=()=>reject(Error('处理超时，请稍后重试'));
    xhr.send(body);
  });
}
async function runUploads(items,allowDuplicate=false){
  if(uploading||refreshingGallery||!items.length||items.some(item=>!item.meta||item.retired))return;
  // Also enforce the visible scope for implicit form submissions and row actions.
  if (showingIssues() && items.some(item=>!isIssue(item))) return;
  const retry=items[0].state!=='pending';
  if(!retry){
    for(const field of $('#upload-options').elements)if(!field.reportValidity())return;
  }
  for(const item of items){
    if(!item.title.trim()){
      item.expand(true);
      item.titleInput.setCustomValidity('请填写作品标题');
      item.titleInput.reportValidity();return;
    }
  }
  const publicRetries=items.filter(item=>item.original?.status==='published').length;
  if(publicRetries&&!confirm('沿用首次设置，其中 '+publicRetries+' 幅成功后会直接公开。确认继续？'))return;
  const fields=retry?null:Object.fromEntries(new FormData(uploadForm));
  const readDate=exifToggle.checked;
  const notice=$('#upload-message');
  message(notice,'');
  uploading=true;$('#upload-options').disabled=true;
  for(const b of document.querySelectorAll('.close-upload'))b.disabled=true;
  const savedWorks=[];
  try{
    // Reconcile earlier successes before sending another file. An expired
    // session cannot read the private gallery or its thumbnails.
    if(uploadNeedsLogin){
      renderQueue();
      await dashboard();
    }
    for(const item of items){
      item.fields=prepareUpload(item,fields,readDate);
      item.state='queued';item.percent=0;
    }
    renderQueue();
    for(const item of items){
      item.state='uploading';updateItem(item);
      try{
        const saved=await uploadOne(item,allowDuplicate&&items.length===1);
        completeUpload(item,saved);
        savedWorks.push(saved);
      }catch(error){
        if(error.status===401){
          pauseUploads(items);
          showLogin();
          break;
        }
        item.state='error';item.error=error.message;
      }
      updateItem(item);
    }
    if(savedWorks.length&&!uploadNeedsLogin){
      try{await dashboard();}
      catch{
        galleryNeedsRefresh=true;
        syncNotice.hidden=false;
        if(!uploadNeedsLogin){
          portfolio.works=mergeUploadedWorks(portfolio.works,savedWorks);
          renderDashboard();
          message(notice,'已保存的作品已加入图库。完整列表暂时无法读取，可点击“刷新图库”，无需重新上传。');
        }
      }
    }
  }catch(error){message(notice,error.message);}
  finally{
    for(const item of items)if(item.state==='queued'){
      item.state='error';item.error='尚未上传，请重试';
    }
    uploading=false;$('#upload-options').disabled=false;
    for(const b of document.querySelectorAll('.close-upload'))b.disabled=false;
    renderQueue();
  }
  const {done,failed,pending,paused}=queueStats(queue);
  if(!notice.textContent){
    const info=['已完成 '+done+' / '+queue.length+' 幅'];
    if(pending)info.push('还有 '+pending+' 幅等待上传');
    if(paused)info.push(paused+' 幅已暂停，已保留原设置');
    if(queue.some(item=>item.retired))info.push('已删除作品的原上传任务已停止，可移除该任务');
    if(failed&&queue.some(item=>item.state==='error'&&!item.retired))info.push('失败项保留原设置，重复图片需逐张确认');
    if(!failed&&!pending&&!paused)info.push('可关闭窗口继续整理');
    message(notice,info.join('，')+'。',done===queue.length);
  }
}
uploadForm.onsubmit=event=>{
  event.preventDefault();
  return runUploads(uploadTargets(queue));
};
retryUploads.onclick=()=>runUploads(uploadTargets(queue,true));
resumeUploads.onclick=()=>runUploads(queue.filter(item=>item.state==='paused'));
async function refreshUploadGallery(){
  if(uploading||refreshingGallery)return false;
  const notice=$('#upload-message');
  refreshingGallery=true;uploadForm.inert=true;
  message(notice,'正在刷新图库…');
  try{
    await dashboard();
    message(notice,'图库已刷新。',true);
    return true;
  }catch(error){
    message(notice,uploadNeedsLogin?error.message:'图库刷新失败，已保存的作品不会丢失，请稍后再试。');
    return false;
  }finally{
    refreshingGallery=false;uploadForm.inert=false;updateSummary();
  }
}
refreshGallery.onclick=refreshUploadGallery;
$('#organize-batch').onclick=async()=>{
  if(uploading||refreshingGallery||!queue.length||queue.some(i=>i.state!=='done'))return;
  const ids=queue.map(i=>i.workId);
  const missing=()=>ids.some(id=>!portfolio.works.some(w=>w.id===id));
  if(missing()||galleryNeedsRefresh||uploadNeedsLogin){
    if(!await refreshUploadGallery())return;
    if(missing())return message($('#upload-message'),'本批有作品已不在图库，请关闭窗口后核对。');
  }
  if(selectedIds.size && !confirm('切换到本批作品？原来的勾选将清空。'))return;
  selectedIds=new Set(ids);anchor=null;
  priorPage=pageNumber;pageNumber=1;review=true;
  closeUpload();renderWorks();$('.library-summary').scrollIntoView({block:'start'});
};
async function closeUpload(){
  if(uploading||refreshingGallery)return;
  if(queue.some(i=>i.state!=='done')&&!confirm('还有未完成的上传，确定关闭？已完成的作品会保留。'))return;
  if(galleryNeedsRefresh||uploadNeedsLogin){
    const refreshed=await refreshUploadGallery();
    if(!refreshed){
      if(uploadNeedsLogin)message($('#login-message'),'请登录后重新读取已保存的作品。');
      else toast('已保留上传结果，完整图库暂时无法刷新。');
    }
  }
  clearQueue();$('#upload-queue').replaceChildren();$('#upload-dialog').close();
}
for(const b of document.querySelectorAll('.close-upload'))b.onclick=closeUpload;
$('#upload-dialog').addEventListener('cancel',e=>{e.preventDefault();closeUpload();});
$('#password-form').onsubmit = async event => {
  event.preventDefault();
  const form=event.target;
  if(form.hasAttribute('aria-busy'))return;
  const fields=Object.fromEntries(new FormData(form));
  try {
    if(fields.password!==fields.confirm)throw Error('两次输入的新密码不一致');
    await withLockedControls(form,()=>api('/api/password',json('POST',fields)));
    form.reset();message($('#password-message'),'密码已更新。',true);
  }catch(error){message($('#password-message'),error.message);}
};
// Sticky actions can change height when status text wraps. Reserve their
// actual height for keyboard focus and native form-validation scrolling.
const footerSelector = '.settings-save,.feature-save,.selection-bar,.journal-editor-actions,#series-form .dialog-actions';
function reserveFooterSpace() {
  const bars = [...document.querySelectorAll(footerSelector)].filter(bar =>
    bar.offsetHeight && getComputedStyle(bar).bottom !== 'auto');
  const height = Math.max(0, ...bars.map(bar=>bar.offsetHeight));
  document.documentElement.style.setProperty('--bottom-space', (height + 14)+'px');
}
const footers = new ResizeObserver(reserveFooterSpace);
function observeFooters() {
  document.querySelectorAll(footerSelector).forEach(bar => footers.observe(bar));
}
document.addEventListener('focusin', event => {
  const field = event.target;
  if (field.closest('dialog,'+footerSelector)) return;
  requestAnimationFrame(() => {
    if (document.activeElement !== field) return;
    const bounds = field.getBoundingClientRect();
    for (const bar of document.querySelectorAll(footerSelector+',.admin-header')) {
      if (!bar.offsetHeight || !['fixed','sticky'].includes(getComputedStyle(bar).position)) continue;
      const rect = bar.getBoundingClientRect();
      if (rect.left < bounds.right && rect.right > bounds.left && rect.top < bounds.bottom && rect.bottom > bounds.top) {
        field.scrollIntoView({block:'center',behavior:'instant'});
        break;
      }
    }
  });
});
init();
