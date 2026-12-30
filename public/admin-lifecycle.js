import {renderBackupHealth,formatBytes} from './admin-monitor.js';
import {optimizePhoto,setUploadImage,comparePhoto} from './admin-compression.js';
import {withLockedControls,mergeConfig,conflictNotice} from './admin-drafts.js';
const $=selector=>document.querySelector(selector);
const node=(tag,text,cls)=>{const item=document.createElement(tag);if(text!==undefined)item.textContent=text;if(cls)item.className=cls;return item;};
let context,initialized=false,backupDirty=false,busy=false,replacing=false,replacementId='',previewURL='',poll;
let planSaving=false,backupRequest=0,planVersion,planBase;
export const lifecycleDirty=()=>backupDirty || planSaving || busy || replacing || !!$('#replace-image-form')?.elements.photo.files.length;
export const replacementBusy=()=>replacing;
export const replacementDirty=()=>!!$('#replace-image-form')?.elements.photo.files.length;
export function beginReplacement(id,kind=context.editKind()){
  replacementId=id;$('#replace-image-form').reset();$('#replace-image-message').textContent='';$('#replace-image-preview').hidden=true;
  const pano=kind==='panorama';
  $('#replace-quality-field').hidden=pano;
  $('#replace-pano-note').hidden=!pano;
  $('#replace-compare').hidden=true;
  $('.replace-image-box').open=false;if(previewURL)URL.revokeObjectURL(previewURL);previewURL='';
}
const date=value=>value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'暂无';
function renderTrash(){
  const target=$('#trash-list');target.replaceChildren();
  for(const work of context.portfolio.trash || []){
    const row=node('article',undefined,'trash-row'),img=node('img');img.src=work.preview;img.alt='';img.loading='lazy';
    const description=node('div'),days=Math.max(0,Math.ceil((Date.parse(work.deletedAt)+30*86400000-Date.now())/86400000));
    description.append(node('h3',work.title),node('p',`${work.status==='draft'?'未发布':'原为已发布'} · ${days?days+' 天后清理':'等待清理'}`,'field-help'));
    const actions=node('div',undefined,'storage-actions');
    for(const permanent of [false,true]){const b=node('button',permanent?'彻底删除':'恢复',permanent?'danger':'secondary');b.disabled=busy;b.setAttribute('aria-label',b.textContent+' '+work.title);b.onclick=()=>trashAction(work,permanent);actions.append(b);}
    row.append(img,description,actions);target.append(row);
  }
  if(!target.children.length)target.append(node('p','回收站是空的。','empty-library'));
}
async function confirmDuplicate(submit,question){
  try{return await submit({});}
  catch(error){
    if(error.status!==409||!error.duplicate?.id)throw error;
    if(!confirm('图库中已有相同图片「'+error.duplicate.title+'」。'+question))return null;
    return submit({allowDuplicate:true,duplicateId:error.duplicate.id});
  }
}
async function trashAction(work,permanent){
  if(busy)return;if(permanent&&!confirm(`彻底删除「${work.title}」？图片和资料将无法恢复。`))return;
  busy=true;renderTrash();$('#trash-message').textContent='正在处理…';
  try{
    const url='/api/admin/trash/'+work.id;
    const result=permanent?await context.api(url,context.json('DELETE',{confirm:true,editVersion:work.editVersion})):
      await confirmDuplicate(fields=>context.api(url+'/restore',context.json('POST',{...fields,editVersion:work.editVersion})),
        '仍要恢复「'+work.title+'」并保留两份吗？'+(work.status==='draft'?'':'恢复后会重新公开。'));
    if(!result){$('#trash-message').textContent='已取消恢复，作品仍在回收站。';return;}
    const synced=await context.syncCommitted(permanent?{purged:work.id}:{restored:result.work,index:result.index});
    const done=result.cleanupPending?'已移除，云端文件将稍后重试清理。':permanent?'已彻底删除。':'作品已恢复。';
    $('#trash-message').textContent=done+(synced?'':'完整列表暂未同步，关闭后可点击“刷新图库”。');
  }
  catch(error){
    if(error.code==='EDIT_CONFLICT'||error.status===404)await context.refresh().catch(()=>{});
    $('#trash-message').textContent=error.message;
  }finally{busy=false;renderTrash();}
}
function planFields(settings){
  const {enabled,hour,keep,keepLocal=keep,mode='portable'}=settings;
  return {enabled,hour,mode,retention:[keep,keepLocal]};
}
function showPlan({enabled,hour,mode,retention:[keep,keepLocal]}){
  const fields=$('#auto-backup-form').elements;
  fields.enabled.value=enabled?'on':'off';fields.hour.value=hour;fields.mode.value=mode;
  fields.keep.value=keep;fields.keepLocal.value=keepLocal;fields.keepLocal.max=keep;
}
function renderBackups(state){
  renderBackupHealth(state);
  if(!state.running && $('#auto-backup-message').textContent.startsWith('正在备份'))$('#auto-backup-message').textContent=state.lastError || '备份已完成。';
  const form=$('#auto-backup-form');
  if(!backupDirty){
    planBase=planFields(state.settings);planVersion=state.editVersion;
    showPlan(planBase);
  }
  for(const control of form.elements)control.disabled=state.running;
  // Server-only plans retain every copy. A second, independently validated
  // retention count would prevent changing the plan without an OSS target.
  form.elements.keepLocal.closest('label').hidden=!state.offsite;
  form.elements.keepLocal.disabled=state.running || !state.offsite;
  $('#run-auto-backup').disabled=state.running;$('#run-auto-backup').textContent=state.running?'备份进行中…':'立即备份';
  const capacity=state.volume?' · 所在分区可用 '+formatBytes(state.volume.free)+' / 总容量 '+formatBytes(state.volume.total):' · 暂无法读取分区容量';
  $('#backup-destination').textContent='服务器备份目录 '+state.destination+capacity+
    (state.offsite?' · 异地副本 '+state.offsite.bucket:'');
  $('#auto-backup-status').replaceChildren(node('p','最近完成：'+date(state.lastSuccess)),node('p',state.settings.enabled?'下次备份：'+date(state.nextRun)+'（北京时间）':'自动备份已关闭，可随时手动备份。'));
  $('#backup-warning').hidden=!state.lastError;$('#backup-warning').textContent=state.lastError || '';
  if(state.lastError)$('#auto-backup-status').append(node('p',state.lastError,'form-message'));
  const history=$('#backup-history');history.replaceChildren();
  for(const item of state.records){
    const row=node('div',undefined,'backup-history-row');
    const meta=node('div'),where=item.localRemoved?'仅异地':item.offsite?'本地 + 异地':'本地';
    meta.append(node('strong',date(item.createdAt)),node('small',(item.mode==='references'?'轻量':'完整')+' · '+where+' · '+formatBytes(item.bytes)));
    if(item.localIssue)meta.append(node('small',item.localIssue+'，请检查备份目录','admin-alert'));
    const checksum=node('details'),summary=node('summary','校验与恢复');
    checksum.append(summary,node('code',item.sha256),node('p',item.mode==='references'?'恢复需要保留云端图片。':'含图片，可独立恢复。','field-help'));
    row.append(meta);
    if(!item.localRemoved && !item.localIssue){
      const link=node('a','下载备份 ↓','text-link');
      link.setAttribute('aria-label','下载备份 '+date(item.createdAt));link.href='/api/admin/backups/'+encodeURIComponent(item.name)+'/download';row.append(link);
    }else row.append(node('span',item.offsite?'请从异地取回':'备份不可用','field-help'));
    row.append(checksum);history.append(row);
  }
  if(!state.records.length)history.append(node('p','还没有备份记录。','field-help'));
  clearTimeout(poll);if((state.running||state.firstPending)&&!document.hidden&&!$('#storage-panel').hidden)poll=setTimeout(loadBackups,state.running?2000:15000);
}
async function loadBackups(){
  if(planSaving)return;
  const request=++backupRequest;
  try{
    const state=await context.api('/api/admin/backups');
    if(request===backupRequest)renderBackups(state);
  }catch(error){
    if(request!==backupRequest)return;
    $('#backup-health').replaceChildren(node('p','备份状态读取失败，请刷新记录。','admin-alert'));
    $('#auto-backup-message').textContent=error.message;
  }
}
export function mountLifecycle(next){
  context=next;if($('#trash-dialog').open)renderTrash();if(initialized)return;initialized=true;
  const alert=node('p','','admin-alert');alert.id='backup-warning';alert.hidden=true;$('#dashboard').prepend(alert);
  const form=$('#auto-backup-form');
  const modeLabel=node('label','备份内容'),mode=node('select');mode.name='mode';for(const [v,t]of [['portable','完整备份 · 包含全部图片'],['references','轻量备份 · 仅资料和云端图片引用']]){const o=node('option',t);o.value=v;mode.append(o);}modeLabel.append(mode);
  const keepLabel=node('label','其中在本地保留'),keep=node('input');keep.name='keepLocal';keep.type='number';keep.min=1;keep.max=30;keep.value=7;keep.required=true;keepLabel.append(keep);
  form.querySelector('button').before(modeLabel,keepLabel,node('p','轻量备份仅适用于全部图片已迁入 OSS 的作品库。系统保留备份引用的图片，过期后再清理；请勿在云控制台手动删除这些文件。','field-help'));
  const guide=node('details',undefined,'backup-guidance');guide.append(node('summary','异地备份与恢复方法'),node('p','在服务器私有配置 .deployment/compose.override.yaml 中设置备份专用 OSS 地域、Bucket 和密钥。更新服务后执行一次备份，确认最近一份已同步。同步成功后才清理旧副本。恢复时下载备份、保存校验值，在新目录运行恢复命令。具体步骤见仓库《备份与恢复.md》。'));$('#backup-history').after(guide);
  for(const control of form.elements)control.disabled=true;
  loadBackups();
  $('#open-trash').onclick=async()=>{$('#trash-message').textContent='';try{const result=await context.api('/api/admin/trash');context.portfolio.trash=result.works;renderTrash();$('#trash-dialog').showModal();}catch(error){context.toast(error.message);}};
  $('#close-trash').onclick=()=>{if(!busy)$('#trash-dialog').close();};$('#trash-dialog').addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  const replacement=$('#replace-image-form').elements;
  replacement.qualityMode.replaceChildren(...Array.from($('#upload-quality').options,o=>o.cloneNode(true)));
  replacement.qualityMode.onchange=()=>{
    $('#replace-compare').hidden=!replacement.photo.files.length||context.editKind()==='panorama'||replacement.qualityMode.value==='full';
  };
  replacement.photo.onchange=()=>{
    if(previewURL)URL.revokeObjectURL(previewURL);
    const file=replacement.photo.files[0];
    previewURL=file?URL.createObjectURL(file):'';
    $('#replace-image-preview').hidden=!file;
    if(file)$('#replace-image-preview').src=previewURL;
    replacement.qualityMode.onchange();
  };
  $('#replace-compare').onclick=()=>comparePhoto(replacement.photo.files[0],replacement.qualityMode.value);
  $('#replace-image-form').onsubmit=async event=>{
    event.preventDefault();if(replacing)return;if(context.editDirty()){$('#replace-image-message').textContent='请先保存作品信息，再替换图片。';return;}
    const body=new FormData(event.target);
    body.set('editVersion',context.editVersion());
    replacing=true;$('#replace-image-message').textContent='正在处理新图片…';
    try{
      await withLockedControls($('#edit-dialog'),async()=>{
        const file=body.get('photo');
        const prepared=await optimizePhoto(file,context.editKind(),body.get('qualityMode'));
        setUploadImage(body,file,prepared);
        $('#replace-image-message').textContent='正在上传 · '+prepared.summary;
        let result;
        try{result=await confirmDuplicate(fields=>{
          for(const [key,value] of Object.entries(fields))body.set(key,value);
          return context.api('/api/works/'+replacementId+'/image',{method:'POST',body});
        },'仍要替换当前图片吗？替换后两幅作品将使用相同图片。');
        }catch(error){
          if(error.code!=='EDIT_CONFLICT')throw error;
          await context.reloadWork();
          $('#replace-image-message').textContent='其他窗口已修改作品，尚未替换。已保留所选图片，请核对新资料后再提交。';
          return;
        }
        if(!result){$('#replace-image-message').textContent='已取消替换，原图片未变。';return;}
        context.onReplaced(result.work);beginReplacement(replacementId);
        const synced=await context.syncCommitted({saved:[result.work]});
        $('#work-message').textContent=synced?'图片已替换，作品链接保持不变。':'图片已替换。完整图库暂未同步，关闭后可点击“刷新图库”。';
        $('#work-message').classList.add('success');
      });
    }catch(error){$('#replace-image-message').textContent=error.message;}
    finally{replacing=false;}
  };
  $('[data-tab="storage-panel"]').addEventListener('click',loadBackups);$('#refresh-backups').onclick=loadBackups;
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!$('#storage-panel').hidden)loadBackups();});
  const message=$('#auto-backup-message'),run=$('#run-auto-backup');
  form.oninput=()=>{
    backupDirty=true;form.elements.keepLocal.max=Number(form.elements.keep.value)||30;
    message.textContent='备份计划有未保存的修改';
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    if(planSaving||run.disabled)return;
    const fields=form.elements;
    const payload={editVersion:planVersion,enabled:fields.enabled.value==='on',hour:Number(fields.hour.value),
      keep:Number(fields.keep.value),keepLocal:Number(fields.keepLocal.disabled?fields.keep.value:fields.keepLocal.value),mode:fields.mode.value};
    planSaving=true;run.disabled=true;
    // Ignore any pending poll that started before this save.
    ++backupRequest;clearTimeout(poll);
    message.textContent='正在保存备份计划…';
    try{
      const state=await withLockedControls(form,()=>context.api('/api/admin/backups',context.json('PUT',payload)));
      backupDirty=false;
      renderBackups(state);
      message.textContent='备份计划已保存。';
    }catch(error){
      if(error.code==='EDIT_CONFLICT'&&error.latest){
        const previous=planBase;
        backupDirty=false;
        renderBackups(error.latest);
        const merged=mergeConfig(previous,planFields(payload),planBase);
        backupDirty=merged.dirty;showPlan(merged.fields);
        message.textContent=conflictNotice('备份计划',merged);
      }else{run.disabled=false;message.textContent=error.message;}
    }finally{planSaving=false;}
  };
  $('#run-auto-backup').onclick=async()=>{const b=$('#run-auto-backup');b.disabled=true;try{await context.api('/api/admin/backups/run',context.json('POST',{}));$('#auto-backup-message').textContent='正在备份，期间请稍候再修改作品。';await loadBackups();}catch(error){$('#auto-backup-message').textContent=error.message;b.disabled=false;}};
}
