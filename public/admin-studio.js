import {renderStorage} from './admin-monitor.js';
import {mergeSeriesOrder,reconcileEdit,withLockedControls,mergeConfig,conflictNotice} from './admin-drafts.js';
import { sortable, reorder } from './admin-workflow.js';
import { bindPicker, openPicker, slotPicker } from './admin-library.js';
import { mountHeroEditor, heroDirty } from './admin-hero.js';
const $ = selector => document.querySelector(selector);
const node = (tag, text, cls) => { const e=document.createElement(tag); if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e; };
let context, initialized=false, seriesId='', dirty=false, busy=false, seriesOrder=[];
let seriesBase=null,orderDirty=false,seriesConflicts=[];
const seriesLabels={title:'系列名称',description:'旅途记录',status:'发布状态',coverWorkId:'系列封面',location:'旅途地点',period:'旅行时间',workOrder:'作品顺序'};
export const studioDirty = () => dirty || busy || !!featuredDraft || savingFeatured || heroDirty();
const option=(value,label)=>{const e=node('option',label);e.value=value;return e;};
const published=work=>work.status!=='draft';
const savedSelection = kind => {
  const {portfolio}=context, key=kind==='photo'?'featuredPhotos':'featuredPanoramas';
  return (portfolio.settings[key] || portfolio.autoFeatured?.[kind] || portfolio.works.filter(w=>published(w)&&w.kind===kind).slice(0,kind==='photo'?6:3).map(w=>w.id)).filter(id=>portfolio.works.some(w=>w.id===id&&published(w)));
};
let featuredDraft=null, savingFeatured=false,featuredBase,featuredVersion,featuredNotice='';
function readFeatured(){
  featuredBase={photo:savedSelection('photo'),panorama:savedSelection('panorama')};
  featuredVersion=context.portfolio.versions.featured;
}
function selected(kind) {
  return featuredDraft?.[kind] ?? savedSelection(kind);
}
function stageFeatured(kind,ids) {
  if(savingFeatured)return;
  if(!featuredDraft)readFeatured();
  featuredNotice='';
  featuredDraft={...(featuredDraft||featuredBase),[kind]:ids};
  renderFeatured(kind);
}
function resetFeatured(){
  featuredNotice='';
  featuredDraft=null;
  renderFeatured('photo');renderFeatured('panorama');
}
async function saveFeatured(){
  if(!featuredDraft||savingFeatured)return;
  savingFeatured=true;
  const section=$('.featured-columns');
  section.inert=true;
  $('#save-featured').disabled=$('#reset-featured').disabled=true;
  try {
    const body={featuredPhotos:selected('photo'),featuredPanoramas:selected('panorama')};
    const saved=await context.api('/api/featured',context.json('PUT',{...body,editVersion:featuredVersion}));
    context.portfolio.versions.featured=saved.editVersion;
    featuredDraft=null;Object.assign(context.portfolio.settings,body);
    featuredNotice=await context.syncCommitted({})?'':'精选已保存，完整图库暂未同步。';
    context.toast(featuredNotice||'首页精选已保存');
  } catch(error){
    if(error.code!=='EDIT_CONFLICT'){context.toast(error.message);return;}
    try{await context.refresh();}
    catch{featuredNotice='其他窗口已更新精选，本次未保存。读取失败，请联网后重试。';return;}
    const previous=featuredBase;
    readFeatured();
    const merged=mergeConfig(previous,featuredDraft,featuredBase);
    featuredDraft=merged.dirty?merged.fields:null;
    featuredNotice=conflictNotice('精选',merged);
    context.toast(featuredNotice);
  }
  finally {savingFeatured=false;section.inert=false;renderFeatured('photo');renderFeatured('panorama');}
}
function previewWorks(title,ids) {
  const modal=node('dialog',undefined,'draft-screen');
  const header=node('div',undefined,'screen-tools'),close=node('button','关闭预览','secondary');
  header.append(node('strong',title),close);modal.append(header);
  close.onclick=()=>modal.close();
  const works=ids.map(id=>context.portfolio.works.find(w=>w.id===id)).filter(w=>w&&published(w));
  for(const kind of ['photo','panorama']){
    const group=works.filter(w=>w.kind===kind);
    if(!group.length)continue;
    modal.append(node('h3',kind==='photo'?'摄影作品':'360° 全景'));
    const grid=node('div',undefined,'order-preview');
    for(const work of group){
      const img=node('img'),item=node('figure');
      img.loading='lazy';img.src=work.preview;img.alt=work.title;
      item.append(img,node('figcaption',work.title));grid.append(item);
    }
    modal.append(grid);
  }
  if(!works.length)modal.append(node('p','暂无已发布作品。','field-help'));
  document.body.append(modal);modal.onclose=()=>modal.remove();modal.showModal();
}
function renderFeatured(kind){
  $('#save-featured').disabled=$('#reset-featured').disabled=!featuredDraft || savingFeatured;
  $('#featured-change').textContent=featuredNotice||(featuredDraft?'有未保存的修改':'精选已保存');
  const ids=selected(kind),container=$(kind==='photo'?'#featured-photos':'#featured-panoramas');
  const select=$('#choose-featured-'+kind);
  const candidates=context.portfolio.works.filter(w=>published(w)&&w.kind===kind);
  select.replaceChildren(option('','选择已发布作品'),...candidates.filter(w=>!ids.includes(w.id)).map(w=>option(w.id,w.title)));
  const replaceSlot=slotPicker(select,kind==='photo'?'选择精选照片':'选择精选全景',candidates,ids,
    kind==='photo'?6:3,$('#add-featured-'+kind));
  container.replaceChildren(...ids.map((id,index)=>{
    const work=context.portfolio.works.find(w=>w.id===id);
    if(!work||!published(work)){
      const missing=node('div','作品已隐藏或移除，请还原后重新排序。','field-help');
      return missing;
    }
    const row=node('div',undefined,'featured-row'),img=node('img');img.src=work.preview;img.alt='';row.append(img,node('span',`${index+1}. ${work.title}`));
    sortable(row,img,index,(from,to)=>stageFeatured(kind,reorder(ids,from,to)));
    for(const [label,step]of [['上移',-1],['下移',1],['移除',0]]){const b=node('button',label,'quiet');b.type='button';b.disabled=step!==0&&(index+step<0||index+step>=ids.length);b.setAttribute('aria-label',label+' '+work.title);b.onclick=()=>{const next=[...ids];if(!step)next.splice(index,1);else[next[index],next[index+step]]=[next[index+step],next[index]];stageFeatured(kind,next);};row.append(b);}
    replaceSlot(row,work,replacement=>{
      const next=[...ids];next[index]=replacement;
      stageFeatured(kind,next);
    });
    return row;
  }));
  if(!ids.length)container.append(node('p','还没有选择作品。','field-help'));
}
function markSeries(){
  dirty=true;
  $('#series-message').textContent='有未保存的修改';
}
function moveMember(from,to){
  if(busy)return;
  seriesOrder=reorder(seriesOrder,from,to);
  orderDirty=true;
  markSeries();renderSeriesOrder();
}
async function changeMember(work,add){
  if(!work || !seriesId || busy)return;
  if(dirty){context.toast('请先保存系列资料和排序，再调整成员');return;}
  const prior=context.portfolio.series.find(s=>s.id===work.seriesId);
  const notice=add?(prior?'从「'+prior.title+'」移到此系列':'加入此系列'):'移出此系列，保留作品';
  if(!confirm('将「'+work.title+'」'+notice+'？成员变更会立即生效。'))return;
  busy=true;
  $('#series-form').inert=true;$('#series-list').inert=true;
  try{
    const result=await context.api('/api/works/batch',context.json('PATCH',{ids:[work.id],versions:{[work.id]:work.editVersion},changes:{seriesId:add?seriesId:''}}));
    await context.syncCommitted({saved:result.works});context.toast(add?'已加入系列':'已移出系列');
  }catch(e){
    if(e.code==='EDIT_CONFLICT')await context.refresh().catch(()=>{});
    context.toast(e.message);
  }
  finally{busy=false;$('#series-form').inert=false;$('#series-list').inert=false;}
}
function addMember(){
  if(!seriesId||busy)return;
  if(dirty){context.toast('请先保存系列资料和排序，再添加作品');return;}
  const works=context.portfolio.works.filter(w=>w.seriesId!==seriesId);
  openPicker('添加作品到系列',works,'','请选择一幅作品',id=>changeMember(works.find(w=>w.id===id),true));
}
function editSeries(item){
  if(dirty&&!confirm('放弃未保存的系列修改？'))return;
  seriesBase=item;orderDirty=false;seriesConflicts=[];
  seriesId=item?.id||'';dirty=false;const form=$('#series-form');form.reset();$('#series-form-title').textContent=item?'编辑系列':'新建系列';
  for(const key of ['title','description','status','location','period'])if(item?.[key])form.elements[key].value=item[key];
  $('#series-message').textContent='';
  syncSeriesMembers(item?.workOrder||[],item?.coverWorkId||'');
}
async function reloadSeriesDraft(body){
  const base=seriesBase;
  const {workOrder,editVersion,...draft}=body;
  await context.refresh();
  const latest=context.portfolio.series.find(s=>s.id===seriesId);
  if(!latest)throw Error('系列已不存在');
  const {fields,conflicts}=reconcileEdit(base,draft,latest);
  const changedOrder=JSON.stringify(base.workOrder||[])!==JSON.stringify(latest.workOrder||[]);
  if(changedOrder&&orderDirty)conflicts.push('workOrder');
  const form=$('#series-form');
  for(const [key,value] of Object.entries(fields))if(key!=='coverWorkId')form.elements[key].value=value;
  syncSeriesMembers(orderDirty?workOrder:latest.workOrder||[],fields.coverWorkId);
  seriesBase=latest;seriesConflicts=conflicts;
  const warning=conflicts.length?'双方都改了'+conflicts.map(k=>seriesLabels[k]).join('、')+'。':'';
  $('#series-message').textContent='系列已在其他窗口更新，本次未保存。已保留本地编辑，当前'+
    (fields.status==='published'?'公开':'暂不公开')+'。'+warning+'请核对资料和顺序后再保存。';
}
function syncSeriesMembers(order,coverId){
  const members=seriesId?context.portfolio.works.filter(work=>work.seriesId===seriesId):[];
  const cover=$('#series-cover');
  cover.replaceChildren(option('','使用第一幅作品'),...members.filter(published).map(w=>option(w.id,w.title)));
  const unavailable=coverId&&!members.some(w=>w.id===coverId&&published(w));
  cover.value=unavailable?'':coverId;
  bindPicker(cover,'选择系列封面');
  seriesOrder=mergeSeriesOrder(order,members);
  renderSeriesOrder();
  if(dirty){
    const changed=order.length!==seriesOrder.length||order.some((id,i)=>seriesOrder[i]!==id);
    if(changed||unavailable)$('#series-message').textContent=(unavailable?'原封面已不可用，已改用第一幅作品。':'')+
      '已同步系列成员，保留了未保存的资料和排序，请核对后保存。';
  }
}
function renderSeriesOrder(){
  const target=$('#series-order-list');target.replaceChildren();
  $('#add-member').disabled=$('#preview-series').disabled=!seriesId;
  if(!seriesId){target.append(node('p','保存系列后，把作品加入这里即可排序。','field-help'));return;}
  for(const [index,id] of seriesOrder.entries()){
    const work=context.portfolio.works.find(work=>work.id===id);if(!work)continue;
    const row=node('div',undefined,'series-order-row'),img=node('img');img.src=work.preview;img.alt='';img.loading='lazy';
    sortable(row,img,index,moveMember);
    row.append(img,node('span',`${index+1}. ${work.title}${work.status==='draft'?' · 未发布':''}`));
    for(const [label,step] of [['上移',-1],['下移',1]]){const b=node('button',label,'quiet');b.type='button';b.disabled=index+step<0||index+step>=seriesOrder.length;b.setAttribute('aria-label',label+'系列作品 '+work.title);b.onclick=()=>moveMember(index,index+step);row.append(b);}
    const remove=node('button','移出','quiet');
    remove.type='button';remove.setAttribute('aria-label','移出系列 '+work.title);
    remove.onclick=()=>changeMember(work,false);row.append(remove);
    target.append(row);
  }
  if(!seriesOrder.length)target.append(node('p','这个系列还没有作品。','field-help'));
}
function renderSeries(){
  $('#series-list').replaceChildren(...(context.portfolio.series||[]).map(item=>{const card=node('article',undefined,'series-admin-card');const count=context.portfolio.works.filter(w=>w.seriesId===item.id).length;card.append(node('h3',item.title),node('p',`${count} 幅作品 · ${item.status==='published'?'公开':'暂不公开'}`,'field-help'));const b=node('button','编辑系列','secondary');b.onclick=()=>{if(!busy){editSeries(item);$('#series-form').scrollIntoView({block:'start'});}};card.append(b);return card;}));
  if(!$('#series-list').children.length)$('#series-list').append(node('p','先创建系列，再把作品加入其中。','field-help'));
  for(const id of ['edit-series','upload-series','batch-series']){const select=$('#'+id),value=select.value;select.replaceChildren(option('','不加入系列'),...(context.portfolio.series||[]).map(item=>option(item.id,item.title)));select.value=value;}
}
async function storage(){
  const target=$('#storage-summary');target.replaceChildren(node('p','正在读取…'));
  try{
    const info=await context.api('/api/admin/storage');
    $('#storage-mode').textContent=`作品资料：SQLite · 图片：${info.provider==='oss'?'阿里云 OSS':'本地存储'}${info.cdn?' · CDN 已配置':''}`;
    $('#retry-storage-cleanup').hidden=!info.pendingDeletes;
    renderStorage(target,info);
  }catch(error){target.replaceChildren(node('p',error.message));}
}
export function mountStudio(value){
  context=value;
  if(!$('#series-form [name="location"]')) {const row=node('div',undefined,'form-row');for(const [name,label,placeholder]of [['location','旅途地点','例如：川西 · 甘孜'],['period','旅行时间','例如：2026 年秋']]){const l=node('label',label),input=node('input');input.name=name;input.maxLength=name==='location'?100:80;input.placeholder=placeholder;l.append(input);row.append(l);}$('#series-form [name="description"]').closest('label').before(row);$('#series-form [name="description"]').placeholder='记下这趟旅行里想留下的几件事。可以是一次等待、一段路，或拍下照片时的心情。';}
  mountHeroEditor(value);renderFeatured('photo');renderFeatured('panorama');renderSeries();
  if(!dirty)editSeries(context.portfolio.series.find(s=>s.id===seriesId));
  else if(seriesId)syncSeriesMembers(seriesOrder,$('#series-cover').value);
  $('#profile-preview').hidden=!context.portfolio.settings.profilePhoto;if(context.portfolio.settings.profilePhoto)$('#profile-preview').src='/profile.webp';
  if(initialized)return;initialized=true;
  for(const kind of ['photo','panorama'])$('#add-featured-'+kind).onclick=()=>{const id=$('#choose-featured-'+kind).value;if(id)stageFeatured(kind,[...selected(kind),id]);};
  $('#reset-featured').onclick=resetFeatured;
  $('#save-featured').onclick=saveFeatured;
  $('#preview-featured').onclick=()=>previewWorks('首页精选预览',[...selected('photo'),...selected('panorama')]);
  $('#add-member').onclick=addMember;
  $('#preview-series').onclick=()=>previewWorks('系列顺序预览',seriesOrder);
  $('#series-form').oninput=markSeries;$('#new-series').onclick=()=>editSeries();
  $('#series-form').onsubmit=async event=>{
    event.preventDefault();
    if(busy)return;
    busy=true;
    const form=event.currentTarget,button=form.querySelector('button.primary'),notice=$('#series-message');
    const body=Object.fromEntries(new FormData(form));
    button.disabled=true;form.inert=true;
    try{
      if(seriesId){
        body.workOrder=seriesOrder;
        body.editVersion=seriesBase.editVersion;
        const conflicts=seriesConflicts.filter(k=>k==='workOrder'||body[k]!==seriesBase[k]);
        if(conflicts.length&&!confirm('其他窗口也改了'+conflicts.map(k=>seriesLabels[k]).join('、')+'。确定用当前编辑内容覆盖这些修改吗？'))return;
      }
      const saved=await context.api('/api/series'+(seriesId?'/'+seriesId:''),context.json(seriesId?'PUT':'POST',body));
      dirty=false;seriesId=saved.id;seriesBase=saved;seriesConflicts=[];orderDirty=false;
      notice.textContent=await context.syncCommitted({series:saved})?'已保存。':'系列已保存，完整图库暂未同步。请点击“刷新图库”。';
    }catch(error){
      notice.textContent=error.message;
      if(error.code==='EDIT_CONFLICT'&&seriesId){
        dirty=true;
        try{await reloadSeriesDraft(body);}
        catch{notice.textContent='其他窗口已更新系列，未提交修改。最新资料读取失败，请稍后再试。';}
      }else if(error.code==='MEMBERS_CHANGED'&&seriesId){
        dirty=true;
        notice.textContent='作品列表已更新，请核对排序后再次保存。';
        try{
          await context.refresh();
        }catch{notice.textContent='读取新成员失败，修改仍保留，请稍后再次保存。';}
      }
    }finally{busy=false;button.disabled=false;form.inert=false;}
  };
  $('[data-tab="storage-panel"]').addEventListener('click',storage);$('#refresh-storage').onclick=storage;
  for(const [id,route,message] of [['check-storage','check','连接正常，文件读写与清理检查通过。'],['retry-storage-cleanup','retry-deletes','待清理文件已处理。']]){
    $('#'+id).onclick=async()=>{const button=$('#'+id);button.disabled=true;$('#storage-message').textContent='正在检查…';try{const result=await context.api('/api/admin/storage/'+route,context.json('POST',{}));$('#storage-message').textContent=result.provider==='local'?'本地存储已启用。':message;await storage();}catch(error){$('#storage-message').textContent=error.message;}finally{button.disabled=false;}};
  }

  $('#profile-form').onsubmit=async event=>{
    event.preventDefault();if(busy)return;
    const form=event.target,body=new FormData(form);
    busy=true;
    try{
      const saved=await withLockedControls(form,()=>context.api('/api/profile-photo',{method:'POST',body}));
      form.reset();
      $('#profile-message').textContent=await context.syncCommitted({profile:saved.profile})?'照片已更新。':'照片已更新，完整图库暂未同步。请点击“刷新图库”。';
    }catch(error){$('#profile-message').textContent=error.message;}
    finally{busy=false;}
  };
}
