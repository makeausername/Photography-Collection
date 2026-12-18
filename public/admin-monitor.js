export const $ = selector=>document.querySelector(selector);
export function element(tag,cls,text) {
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!==undefined)el.textContent=text;
  return el;
}
export function formatBytes(value){
  if(!Number.isFinite(value)||value<0)return '暂不可用';
  if(!value)return '0 B';
  const scale=Math.min(4,Math.max(0,Math.floor(Math.log(value)/Math.log(1024))));
  return (value/1024**scale).toFixed(scale>2?2:scale?1:0)+' '+['B','KiB','MiB','GiB','TiB'][scale];
}
export const dateText=value=>value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'暂无';
export function backupSummary(data) {
  const records=data.records||[];
  const local=records.filter(item=>!item.localRemoved);
  const remote=records.filter(item=>item.offsite);
  const enabled=data.settings.enabled;
  const summary=data.running?'备份进行中':data.lastError?'最近一次失败':!enabled?'自动备份已关闭':!data.lastSuccess?'等待首次备份':'自动备份已开启';
  return {summary,localCount:local.length,remoteCount:remote.length,
    localBytes:local.reduce((sum,item)=>sum+item.bytes,0),
    warning:!data.running && (!!data.lastError || !enabled || !data.lastSuccess)};
}
function labelValue(label,value,detail) {
  const card=element('div','monitor-metric');
  card.append(element('span','',label),element('strong','',value));
  if(detail)card.append(element('small','',detail));
  return card;
}
export function renderBackupHealth(data) {
  const health=backupSummary(data);
  const state=labelValue('备份计划',health.summary, data.settings.enabled?'下次 '+dateText(data.nextRun):'可手动备份');
  if(health.warning)state.classList.add('needs-review');
  $('#backup-health').replaceChildren(state,
    labelValue('上次成功 · 北京时间',dateText(data.lastSuccess),data.records[0]?.mode==='references'?'轻量备份，恢复需要云端图片':data.records.length?'完整备份，含作品图片':'尚无备份记录'),
    labelValue('本地留存',health.localCount+' 份', formatBytes(health.localBytes)+' · 按备份记录统计'),
    labelValue('异地副本',data.offsite?'已配置':'未配置',health.remoteCount?'已记录 '+health.remoteCount+' 份副本':'暂无异地副本记录'));
}
function meter(label,used,total) {
  const line=element('div','space-line');
  const heading=element('div');
  const text=Number.isFinite(used)&&total>0 ? formatBytes(used)+' / '+formatBytes(total) : formatBytes(used);
  heading.append(element('span','',label),element('span','',text));
  line.append(heading);
  if(total>0 && Number.isFinite(used)){
    const gauge=element('progress');
    gauge.max=total;gauge.value=Math.min(used,total);gauge.setAttribute('aria-label',label);
    line.append(gauge);
  }
  return line;
}
export function renderStorage(target,info){
  const files=info.sourceBytes+info.previewBytes,cache=info.cacheBytes+info.panoramaCacheBytes;
  const warning=info.freeBytes!==null&&info.freeBytes<2*1024**3;
  const cards=element('div','monitor-cards');
  cards.append(labelValue('本地图片',formatBytes(files),'含缩略图 '+formatBytes(info.previewBytes)),
    labelValue('可再生成的缓存',formatBytes(cache),'闲置 7 天后自动清理'),
    labelValue('磁盘可用空间',formatBytes(info.freeBytes),info.totalBytes?'总容量 '+formatBytes(info.totalBytes):'作品库所在分区'));
  if(info.provider==='oss')cards.append(labelValue('OSS 作品文件',formatBytes(info.remoteBytes),'仅统计本站登记文件'));
  const box=element('section','monitor-box');
  box.append(element('h3','','本地空间用量'));
  if(info.totalBytes && info.freeBytes!==null)box.append(meter('磁盘已用及保留',info.totalBytes-info.freeBytes,info.totalBytes));
  const columns=element('div','meter-columns');
  columns.append(meter('照片展示缓存',info.cacheBytes,info.cacheLimit),meter('全景切片缓存',info.panoramaCacheBytes,info.panoramaCacheLimit));
  box.append(columns,element('p','field-help','本地作品文件 '+formatBytes(info.sourceBytes)+'，缩略图 '+formatBytes(info.previewBytes)+'。磁盘容量包括同一分区的其他文件。'));
  target.replaceChildren(cards,box);
  if(warning)target.prepend(element('p','admin-alert','磁盘可用空间不足 2 GiB，建议先腾出空间或扩容。'));
  if(info.provider==='oss')target.append(element('p','field-help',info.bucket+' · '+info.region+'。云端缓存与实际费用请在阿里云查看。'));
  if(info.pendingDeletes)target.append(element('p','admin-alert','还有 '+info.pendingDeletes+' 个文件等待清理。'));
}
