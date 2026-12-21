import { sortable, reorder, journalState, matchEntry } from './admin-workflow.js';
import { bindPicker } from './admin-library.js';
import { emptyDraft, flushDraft, linkableSeries } from './admin-drafts.js';
const $=selector=>document.querySelector(selector);
const node=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
let context,mounted=false,entries=[],current=null,blocks=[],dirty=false,busy=false,timer,generation=0,conflict=false;
let pending=null,switching=false,deleting=false,navigation=0;
export const journalDirty=()=>dirty||busy||deleting;
const button=(text,fn,cls='secondary')=>{const b=node('button',text,cls);b.type='button';b.onclick=fn;return b;};
const option=(value,text)=>{const o=node('option',text);o.value=value;return o;};
const tell=text=>{$('#journal-save-status').textContent=text;};
const form=()=>$('#journal-editor');
function draft(){return {title:form().elements.title.value,excerpt:form().elements.excerpt.value,coverWorkId:form().elements.coverWorkId.value,seriesId:form().elements.seriesId.value,blocks:structuredClone(blocks)};}
function scheduleSave(){
  clearTimeout(timer);
  if(dirty&&!conflict&&!busy)timer=setTimeout(()=>save().catch(()=>{}),1200);
}
function changed(){
  generation++;
  dirty=busy||!!current.id||!emptyDraft(draft());
  renderStatus();
  tell(dirty?'尚未保存':'输入内容后自动保存草稿');
  scheduleSave();
}
const history = new Map();
const dateText = value=> value ? new Date(value).toLocaleString('zh-CN',{hour12:false}) : '';
function remember(entry) {
  const versions=history.get(entry.id)||[];
  if (JSON.stringify(versions[0]?.draft)===JSON.stringify(entry.draft))return;
  versions.unshift({draft:structuredClone(entry.draft),time:entry.updatedAt});
  history.set(entry.id,versions.slice(0,12));
}
function renderStatus() {
  if(!current)return;
  const state=journalState(current,draft());
  const info=$('#journal-state');
  info.dataset.state=state;
  info.textContent=state;
  $('#journal-date').textContent=current.live?'首次发布 '+dateText(current.live.publishedAt):'仅自己可见';
  $('#journal-delete-empty').hidden=!current.id||!!current.live||dirty||busy||conflict||!emptyDraft(current.draft);
  $('#journal-preview').hidden=!current.id;
  const historySelect=$('#journal-history');
  const versions=history.get(current.id)||[];
  historySelect.replaceChildren(option('','选择可恢复的版本'),...(current.live?[option('live','当前公开版本')]:[]),
    ...versions.map((v,i)=>option(String(i),dateText(v.time)+' · '+(v.draft.title||'未命名随记'))));
  $('#journal-restore').disabled=busy||conflict||!historySelect.value;
}
function restore(){
  const key=$('#journal-history').value;
  if(!key||busy||conflict)return;
  const version=key==='live'?current.live:history.get(current.id)?.[Number(key)]?.draft;
  if(!version || !confirm('用所选版本替换编辑区并自动保存为草稿？公开内容保持不变。'))return;
  remember({...current,draft:draft(),updatedAt:new Date().toISOString()});
  const original=current;
  fill({...current,draft:structuredClone(version)});
  current=original;changed();
}
function resetFilters(){
  $('#journal-search').value=$('#journal-filter').value='';
}
function matches(entry){
  return matchEntry(entry,$('#journal-search').value,$('#journal-filter').value);
}
function renderList(){
  const results=entries.filter(matches);
  const list=$('#journal-admin-list');
  list.replaceChildren(...results.map(entry=>{
    const b=button('',()=>choose({id:entry.id}),'journal-entry-choice');
    b.classList.toggle('active',current?.id===entry.id);
    const state=journalState(entry);
    b.append(node('strong',entry.draft.title||'未命名随记'),node('span',state),node('small',dateText(entry.updatedAt)));
    b.dataset.state=state;
    return b;
  }));
  if(!results.length)list.append(node('p',entries.length?'没有符合条件的随记。':'还没有随记。','field-help'));
}
function previewDraft(){
  const data=draft(),modal=node('dialog',undefined,'draft-screen');
  const tools=node('div',undefined,'screen-tools'),article=node('article',undefined,'preview-paper');
  const resize=mode=>{article.dataset.screen=mode;for(const b of tools.querySelectorAll('[data-mode]'))b.setAttribute('aria-pressed',String(mode===b.dataset.mode));};
  for(const [mode,label] of [['wide','电脑'],['narrow','手机']]){
    const b=button(label,()=>resize(mode));b.dataset.mode=mode;tools.append(b);
  }
  tools.append(button('关闭预览',()=>modal.close(),'quiet'));resize('wide');
  article.append(node('small','草稿 · 排版预览'),node('h1',data.title||'未命名随记'),node('p',context.portfolio.settings.name,'field-help'));
  for(const block of data.blocks){
    if(block.type==='image') {
      const work=context.portfolio.works.find(w=>w.id===block.workId&&w.status!=='draft');
      if(!work)continue;
      const figure=node('figure'),img=node('img'),link=node('a');
      link.href='/work/'+encodeURIComponent(work.id);link.target='_blank';link.rel='noopener';
      img.alt=block.caption||work.title;img.loading='lazy';
      img.src='/media/'+encodeURIComponent(work.id)+(work.kind==='panorama'?'/preview':'/image')+'.jpg?w=960';
      link.append(img);figure.append(link);
      if(block.caption)figure.append(node('figcaption',block.caption));
      article.append(figure);
    }else if(block.text.trim())article.append(node({heading:'h2',quote:'blockquote',text:'p'}[block.type],block.text));
  }
  const series=linkableSeries(context.portfolio).find(s=>s.id===data.seriesId);
  if(series)article.append(node('p','关联组图 · '+series.title,'field-help'));
  modal.append(tools,article);document.body.append(modal);modal.onclose=()=>modal.remove();modal.showModal();
}
function moveBlock(from,to){
  blocks=reorder(blocks,from,to);changed();renderBlocks();
  $('#journal-blocks').children[to]?.scrollIntoView({block:'nearest'});
}
function addBlock(type,at=blocks.length){
  if(blocks.length>=200){tell('每篇最多 200 段');return;}
  blocks.splice(at,0,type==='image'?{type,workId:'',caption:''}:{type,text:''});
  changed();renderBlocks();
  const field=$('#journal-blocks').children[at];
  field.scrollIntoView({block:'center'});
  field.querySelector('textarea,.photo-field')?.focus({preventScroll:true});
}
function renderBlocks(){
  $('#journal-blocks').replaceChildren(...blocks.map((block,index)=>{
    const field=node('section',undefined,'journal-edit-block'),top=node('div',undefined,'journal-block-top');
    const label={text:'正文',heading:'小标题',quote:'引用',image:'照片'}[block.type];const grip=node('span',`⠿　${index+1} / ${label}`);top.append(grip);
    sortable(field,grip,index,moveBlock);
    for(const [text,step]of [['上移',-1],['下移',1]]){const b=button(text,()=>moveBlock(index,index+step),'quiet');b.disabled=index+step<0||index+step>=blocks.length;b.setAttribute('aria-label',`${text}第 ${index+1} 段`);top.append(b);}
    top.append(button('移除',()=>{if((block.text||block.workId)&&!confirm('移除这一段？未保存的文字会被清除。'))return;blocks.splice(index,1);changed();renderBlocks();},'quiet'));top.lastElementChild.setAttribute('aria-label','移除第 '+(index+1)+' 段');field.append(top);
    if(block.type==='image'){
      const select=node('select'),img=node('img');select.setAttribute('aria-label',`第 ${index+1} 段照片`);
      const works=context.portfolio.works.filter(w=>w.status!=='draft');select.append(option('','选择作品库照片'),...works.map(w=>option(w.id,w.title)));
      if(block.workId&&!works.some(w=>w.id===block.workId))select.append(option(block.workId,'原照片已隐藏或移除，请重选'));
      select.value=block.workId;img.className='journal-block-image';img.alt='所选照片';
      const update=()=>{img.hidden=!works.some(w=>w.id===block.workId);if(!img.hidden)img.src='/media/'+encodeURIComponent(block.workId)+'/preview.jpg?w=480';};update();
      select.onchange=()=>{block.workId=select.value;update();changed();};
      const caption=node('input');caption.value=block.caption;caption.maxLength=300;caption.placeholder='图注（可不填）';caption.setAttribute('aria-label',`第 ${index+1} 段图注`);caption.oninput=()=>{block.caption=caption.value;changed();};field.append(select,img,caption);bindPicker(select,'选择第 '+(index+1)+' 段照片');
    }else{
      const input=node('textarea');input.value=block.text;input.rows=block.type==='heading'?2:6;input.maxLength=15000;input.setAttribute('aria-label',`第 ${index+1} 段${label}`);input.placeholder=block.type==='text'?'从这里开始写。':label;
      input.oninput=()=>{block.text=input.value;changed();};field.append(input);
    }
    const insert=node('select',undefined,'journal-insert');
    insert.setAttribute('aria-label','在第 '+(index+1)+' 段后插入');
    insert.append(option('','＋ 在此段后插入'),option('text','正文'),option('image','照片或全景'),option('quote','引用'),option('heading','小标题'));
    insert.onchange=()=>{if(insert.value)addBlock(insert.value,index+1);};
    field.append(insert);
    return field;
  }));
}
function refreshReferences({coverWorkId,seriesId}){
  const cover=form().elements.coverWorkId,series=form().elements.seriesId;
  const photos=context.portfolio.works.filter(w=>w.status!=='draft');
  const groups=linkableSeries(context.portfolio);
  const available=new Set(groups.map(group=>group.id));
  cover.replaceChildren(option('','不使用封面'),...photos.map(w=>option(w.id,w.title)));
  if(coverWorkId&&!photos.some(w=>w.id===coverWorkId))cover.append(option(coverWorkId,'原照片已隐藏或移除'));
  cover.value=coverWorkId||'';
  bindPicker(cover,'选择随记封面');
  series.replaceChildren(option('','不关联组图'),...groups.map(s=>option(s.id,s.title)));
  for(const item of context.portfolio.series){
    if(item.status!=='published'||available.has(item.id))continue;
    const empty=option(item.id,item.title+'（暂无已发布作品）');
    empty.disabled=true;
    series.append(empty);
  }
  if(seriesId&&!available.has(seriesId)){
    if(![...series.options].some(item=>item.value===seriesId)){
      const missing=option(seriesId,'原组图已隐藏或移除');
      missing.disabled=true;
      series.append(missing);
    }
    $('.journal-options').open=true;
  }
  series.value=seriesId||'';
  updateSeriesNotice();
}
function updateSeriesNotice(){
  const select=form().elements.seriesId;
  $('#journal-series-notice').hidden=!select.selectedOptions[0]?.disabled;
}
function fill(entry){
  clearTimeout(timer);current=entry;dirty=false;conflict=false;generation++;form().hidden=false;
  if(entry.id)$('#journal-preview').href='/admin/journal/'+entry.id+'/preview';
  const data=entry.draft;for(const name of ['title','excerpt'])form().elements[name].value=data[name];
  refreshReferences(data);
  blocks=structuredClone(data.blocks);renderBlocks();renderList();buttons();tell(entry.id?'已保存':'输入内容后自动保存草稿');
}
function buttons(){
  renderStatus();
  $('#journal-publish').textContent=current?.live?'更新发布':'发布随记';
  $('#journal-unpublish').hidden=!current?.live;
  for(const b of document.querySelectorAll('[data-journal-action]'))b.disabled=busy||conflict;
}
async function writeDraft(action){
  const id=current.id,version=generation;busy=true;buttons();tell(action==='save'?'正在保存…':'正在处理…');
  try{
    const payload={revision:current.revision,draft:draft(),action};
    const entry=await context.api('/api/admin/journal'+(id?'/'+id:''),context.json(id?'PUT':'POST',payload));
    if(id){
      remember(current);
      entries=entries.map(e=>e.id===id?entry:e);
    }else{
      entries.unshift(entry);
      $('#journal-preview').href='/admin/journal/'+entry.id+'/preview';
    }
    current=entry;context.portfolio.journal=entries;dirty=generation!==version;
    // An edit can change the title or publication status used by a filter.
    if(!switching&&!matches(entry))resetFilters();
    renderList();
    tell(action==='publish'?'已发布':action==='unpublish'?'已撤下，草稿仍保留':dirty?'尚有修改等待保存':'草稿已保存');
  }catch(error){
    dirty=!!id||!emptyDraft(draft());conflict=error.message.includes('别处修改');
    tell(error.message+' 内容仍保留在编辑器中。');throw error;
  }
}
async function save(action='save'){
  clearTimeout(timer);
  if(!current||deleting)return;
  if(pending)return pending;
  if(conflict)throw Error('保存冲突，请复制内容后刷新。');
  if(!current.id&&emptyDraft(draft())){dirty=false;tell('请先输入随记内容');return;}
  if(!dirty&&action==='save')return;
  pending=writeDraft(action);
  try{await pending;}
  finally{pending=null;busy=false;buttons();}
  scheduleSave();
}
async function choose({id,create=false}={}){
  if(deleting)return;
  const request=++navigation;
  switching=true;
  try{
    if(loading)await loading;
    if(request!==navigation)return;
    await flushDraft(pending,()=>dirty,save);
    // Search can change several times while the previous draft is saving.
    if(request!==navigation)return;
    if(create){
      resetFilters();
      fill({id:null,live:null,draft:{title:'',excerpt:'',coverWorkId:'',seriesId:'',blocks:[{type:'text',text:''}]}});
      form().elements.title.focus();
      return;
    }
    const entry=entries.find(e=>e.id===(id||current?.id)&&matches(e))||entries.find(matches);
    if(!entry){form().hidden=true;renderList();}
    else if(entry.id!==current?.id)fill(entry);
    else{form().hidden=false;renderList();}
  }catch(error){
    if(request!==navigation)return;
    resetFilters();renderList();form().hidden=!current;
    if(current)tell(error.message+' 内容仍保留在编辑器中。');
    else context.toast(error.message);
  }finally{if(request===navigation)switching=false;}
}
function filterJournal(){
  if(deleting)return;
  renderList();
  if(!current?.id||!matches(current))form().hidden=true;
  if(!switching&&!form().hidden)return;
  return choose();
}
async function deleteEmpty(){
  if(!current?.id||current.live||dirty||busy||switching||deleting||!emptyDraft(draft()))return;
  if(!confirm('确定删除这篇空白草稿？删除后无法恢复。'))return;
  deleting=true;
  form().inert=true;
  try{
    const {id,revision}=current;
    await context.api('/api/admin/journal/'+id,context.json('DELETE',{revision}));
    history.delete(id);
    entries=entries.filter(entry=>entry.id!==id);
    context.portfolio.journal=entries;
    const next=entries.find(matches);
    if(next)fill(next);
    else{current=null;form().hidden=true;renderList();}
    context.toast('空白草稿已删除');
  }catch(error){context.toast(error.message);}
  finally{deleting=false;form().inert=false;}
}
export function mountJournalEditor(next){
  context=next;
  if(mounted) {
    // Keep the draft and its pending edits when the work library refreshes.
    if (current) {
      const fields=form().elements;
      refreshReferences({coverWorkId:fields.coverWorkId.value,seriesId:fields.seriesId.value});
      renderBlocks();
    }
    return;
  }
  mounted=true;
  const panel=node('section',undefined,'admin-panel');panel.id='journal-panel';panel.hidden=true;
  panel.innerHTML=`<div class="journal-admin-heading"><div><h2>随记</h2><p class="field-help">写旅途见闻，也写偶尔冒出来的想法。</p></div><button type="button" class="primary" id="journal-new">写一篇随记</button></div><div class="journal-filters"><input type="search" id="journal-search" placeholder="搜索标题、摘要或正文" aria-label="搜索随记"><select id="journal-filter" aria-label="随记状态"><option value="">全部状态</option><option>草稿</option><option>有修改待发布</option><option>已发布</option></select></div><div class="journal-admin-layout"><aside id="journal-admin-list" aria-label="我的随记"></aside><form id="journal-editor" hidden>
    <div class="entry-info"><strong id="journal-state"></strong><small id="journal-date"></small><button type="button" class="quiet" id="journal-delete-empty" hidden>删除空白草稿</button><button type="button" class="secondary" id="layout-preview">排版预览</button></div>
    <details class="version-details"><summary>恢复草稿版本</summary><p class="field-help">可恢复当前公开版本，以及本次打开后台期间最近 12 个草稿版本。刷新后清空临时历史。</p>
    <div><select id="journal-history" aria-label="历史版本"></select><button type="button" class="secondary" id="journal-restore">恢复为草稿</button></div></details><label>标题<input name="title" maxlength="120" placeholder="给这篇随记起个名字"></label><label>摘要（选填）<textarea name="excerpt" maxlength="240" rows="2" placeholder="留空时，使用正文开头作为摘要"></textarea></label><details class="journal-options"><summary>封面与关联组图（选填）</summary><label>封面<select name="coverWorkId"></select></label><label>关联组图<select name="seriesId"></select></label><p class="field-help">照片直接引用作品库，不会重复占用存储空间。隐藏或移除的照片不对访客显示。</p></details><div id="journal-blocks"></div><div class="journal-add-blocks" aria-label="添加内容"></div><div class="journal-editor-actions"><p id="journal-save-status" role="status"></p><div><button type="button" class="secondary" id="journal-save" data-journal-action>保存草稿</button><a id="journal-preview" class="secondary" target="_blank" rel="noopener">预览草稿 ↗</a><button type="button" class="primary" id="journal-publish" data-journal-action>发布随记</button><button type="button" class="quiet" id="journal-unpublish" data-journal-action>撤下文章</button></div><p class="field-help">输入停顿后自动保存草稿。已发布的文章，点击“更新发布”才会对访客生效。</p></div></form></div>`;
  $('#dashboard').append(panel);
  const notice=node('p','当前组图无法访问。请先公开系列和其中至少一幅作品，或取消关联后再发布。','form-message');
  notice.id='journal-series-notice';notice.hidden=true;
  $('.journal-options').append(notice);
  form().elements.seriesId.onchange=updateSeriesNotice;
  const tab=button('随记',()=>{
    document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',b===tab));document.querySelectorAll('.admin-panel').forEach(p=>p.hidden=p!==panel);
    if(!current)loadJournal().catch(()=>{});
  });tab.dataset.tab='journal-panel';document.querySelector('[data-tab="series-panel"]').after(tab);
  $('#journal-search').oninput=$('#journal-filter').onchange=filterJournal;
  $('#layout-preview').onclick=previewDraft;
  $('#journal-restore').onclick=restore;
  $('#journal-history').onchange=e=>{$('#journal-restore').disabled=!e.target.value||busy||conflict;};
  form().onsubmit=event=>event.preventDefault();
  for(const name of ['title','excerpt','coverWorkId','seriesId'])form().elements[name].addEventListener('input',changed);
  for(const [type,label]of [['text','＋ 正文'],['heading','＋ 小标题'],['image','＋ 照片或全景'],['quote','＋ 引用']])$('.journal-add-blocks').append(button(label,()=>addBlock(type),'secondary'));
  $('#journal-new').onclick=()=>choose({create:true});
  $('#journal-delete-empty').onclick=deleteEmpty;
  for(const [id,action]of [['journal-save','save'],['journal-publish','publish'],['journal-unpublish','unpublish']])$('#'+id).onclick=()=>{
    if(action==='unpublish'&&!confirm('从前台撤下这篇随记？草稿将继续保留。'))return;
    const series=form().elements.seriesId;
    if(action==='publish'&&series.value&&!linkableSeries(context.portfolio).some(item=>item.id===series.value)){
      $('.journal-options').open=true;series.focus();
      tell('关联组图未公开或没有已发布作品，请重新选择或取消关联。');return;
    }
    if(action==='publish'&&!confirm('确认发布当前内容？保存后访客即可看到这篇随记。'))return;
    save(action).catch(()=>{});
  };
  $('#journal-preview').onclick=event=>{if(dirty||busy){event.preventDefault();tell('请等待草稿保存完成，再打开预览。');if(!busy)save().catch(()=>{});}};
}

let loading;
function loadJournal(){
  if(!loading)loading=context.api('/api/admin/journal').then(result=>{
    entries=result.entries;
    renderList();
    const first=entries.find(matches);
    if(first&&!current)fill(first);
  }).catch(error=>{$('#journal-admin-list').textContent=error.message;throw error;}).finally(()=>{loading=null;});
  return loading;
}
export async function openJournal({id,create=false}={}){
  const tab=$('[data-tab="journal-panel"]');
  tab.click();
  try{
    if(loading)await loading;
    resetFilters();
    renderList();
    await choose({id,create});
    if(id&&!form().hidden)form().scrollIntoView({block:'start'});
    else if(!create)window.scrollTo(0,0);
  }catch(e){context.toast(e.message);}
}
