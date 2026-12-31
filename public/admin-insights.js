import { $,element as el,backupSummary,dateText,formatBytes } from './admin-monitor.js';
import { journalState } from './admin-workflow.js';
const metrics={view:'作品浏览',share:'分享点击',contact:'联系点击'};
let ctx,mounted=false,overviewRun=0;
// Both panels display the same report, with different amounts of detail.
let key='view',period=30;
function button(text,cls,action){
  const b=el('button',cls,text);b.type='button';b.onclick=action;return b;
}
function show(id){
  document.querySelector('[data-tab="'+id+'-panel"]').click();
  window.scrollTo(0,0);
}
function heading(text,link,action){
  const line=el('div','monitor-heading');line.append(el('h3','',text));
  if(link)line.append(button(link+' ↗','quiet',action));
  return line;
}
export function chartShape(rows,key){
  const peak=Math.max(1,...rows.map(row=>row[key]));
  const step=Math.max(1,Math.ceil(peak/4)),max=4*step;
  const points=rows.map((row,index)=>[index*1000/Math.max(1,rows.length-1),140-140*row[key]/max]);
  return {points,max};
}
function chart(container,rows,key) {
  container.replaceChildren();
  if(!rows?.length){
    container.append(el('p','stats-empty','当前服务只提供区间合计，重启新版服务后可查看每日数据。'));return;
  }
  const {points,max}=chartShape(rows,key);
  const status=el('div','chart-tip'),area=el('div','chart-area');
  const graphic=(name,attrs)=>{
    const item=document.createElementNS('http://www.w3.org/2000/svg',name);
    for(const [k,v] of Object.entries(attrs))item.setAttribute(k,v);
    return item;
  };
  const svg=graphic('svg',{viewBox:'0 -5 1000 150',preserveAspectRatio:'none','aria-hidden':'true'});
  const coordinates=points.map(p=>p.join(',')).join(' ');
  svg.append(graphic('polygon',{points:'0,140 '+coordinates+' 1000,140',fill:'#dce9db','fill-opacity':'.66'}),
    graphic('polyline',{points:coordinates,stroke:'#38664e',fill:'none','stroke-width':2,'stroke-linejoin':'round','vector-effect':'non-scaling-stroke'}));
  const marker=el('span','chart-marker'),slider=el('input','chart-control');
  slider.type='range';slider.min=0;slider.max=rows.length-1;slider.value=rows.length-1;
  slider.setAttribute('aria-label','查看每日'+metrics[key]+'，可用左右方向键切换');
  function display(i){
    const row=rows[i], text=row.day+'　'+metrics[key]+' '+row[key]+' 次';
    status.textContent=text;slider.setAttribute('aria-valuetext',text);slider.value=i;
    marker.style.left=points[i][0]/10+'%';marker.style.top=(points[i][1]+5)*100/150+'%';
  }
  slider.oninput=()=>display(+slider.value);
  slider.onpointermove=e=>{
    if(e.pointerType!=='mouse')return;
    const r=slider.getBoundingClientRect();
    display(Math.round(Math.min(1,Math.max(0,(e.clientX-r.left)/r.width))*(rows.length-1)));
  };
  for(let n=0;n<=4;n++){
    const line=el('span','chart-gridline',String(max*(4-n)/4));
    line.style.top=(5+n*35)*100/150+'%';area.append(line);
  }
  const dates=el('div','chart-dates');
  for(let i=0;i<=4;i++)dates.append(el('span','',rows[Math.round(i*(rows.length-1)/4)].day.slice(5).replace('-','/')));
  area.append(svg,marker,slider);
  if(!rows.some(row=>row[key]))area.prepend(el('span','chart-blank','这段时间暂无'+metrics[key]+'记录'));
  container.append(status,area,dates);
  display(rows.length-1);
}
function ranking(parent,data,limit){
  const works=data.works.slice(0,limit);
  parent.replaceChildren();
  if(!works.length){
    parent.append(el('p','stats-empty','还没有作品访问记录。管理员浏览不计入统计。'));return;
  }
  const table=el('table','insight-table'),head=el('tr');
  for(const title of ['作品','浏览','分享','联系'])head.append(el('th','',title));
  table.append(head);
  for(const item of works){
    const row=el('tr'),name=el('td'),work=ctx.portfolio.works.find(w=>w.id===item.id);
    if(work){
      const thumb=el('img');thumb.src=work.preview;thumb.alt='';thumb.loading='lazy';name.append(thumb);
    }
    name.append(el('span','',item.title));row.append(name);
    for(const key of Object.keys(metrics))row.append(el('td','',String(item[key])));
    table.append(row);
  }
  parent.append(table);
}
function trafficSummary(data) {
  const section=el('section','monitor-box traffic-summary');
  const {totals:t,types,top,daily}=data;
  section.append(heading('图片流量'));
  if(!daily.length){
    section.append(el('p','stats-empty','这段时间还没有图片请求。流量从功能启用后开始记录。'));
    return section;
  }
  const metrics=el('dl','traffic-metrics');
  const price=t.remote/1024**3*.5;
  const fee=!price?'¥0.00':price<.01?'不足 ¥0.01':'¥'+price.toFixed(2);
  for(const [label,value] of [
    ['服务器发送',formatBytes(t.host)],['OSS 估算',formatBytes(t.remote)],
    ['预计外网费',fee],['缓存复用',t.validated.toLocaleString()+' 次']
  ]){
    const item=el('div','');
    item.append(el('dt','',label),el('dd','',value));metrics.append(item);
  }
  const counts=el('div','traffic-counts');
  for(const [label,n] of [['成功请求',t.requests],['OSS 跳转',t.redirects],['站外拦截',t.external],['频率限制',t.limited]]){
    counts.append(el('span','',label+' '+n.toLocaleString()+' 次'));
  }
  section.append(metrics,counts);
  const table=(name,rows,expanded=false)=>{
    if(!rows.length)return;
    const details=el('details','traffic-table'),body=el('table','');
    details.open=expanded;
    details.append(el('summary','',name));
    const header=el('tr','');
    for(const label of ['项目','服务器','OSS 估算'])header.append(el('th','',label));
    body.append(header);
    for(const [label,item] of rows){
      const row=el('tr','');
      row.append(el('th','',label),el('td','',formatBytes(item.host)),el('td','',formatBytes(item.remote)));
      body.append(row);
    }
    details.append(body);section.append(details);
  };
  const names={photo:'照片与封面',preview:'小图与预览',panorama:'全景切片与底图',share:'分享图片'};
  table('按图片类型',Object.entries(names).filter(([k])=>types[k]).map(([k,label])=>[label,types[k]]),true);
  table('流量最高的作品',top.map(item=>[item.title,item]));
  table('每日明细',daily.map(item=>[item.day,item]));
  section.append(el('p','field-help','仅统计本站公开图片接口，含管理员访问。缓存复用只计服务器确认未变的请求。OSS 按跳转文件大小和 ¥0.50/GB 估算，未扣除浏览器缓存，未计直接访问签名链接的流量和请求费。实际费用以阿里云账单为准。'));
  return section;
}

function mountChart(panel,compact){
  const title=heading(compact?'访问趋势':'作品访问趋势',compact?'详细统计':null,()=>show('insights'));
  const filters=el('div','period-options'),stats=el('div','metric-options'),plot=el('div','trend-plot');
  const rank=el('div','rank-rows'),box=el('section','monitor-box'),top=el('section','monitor-box top-works');
  const note=el('p','field-help');
  box.append(title,filters,stats,plot,note);
  top.append(heading(compact?'热门作品 · 前 5 幅':'作品排行 · 最多 30 幅'),rank);
  panel.replaceChildren(box,top);
  let request=0,data;
  function draw(){
    stats.replaceChildren();
    for(const [metric,label] of Object.entries(metrics)){
      const b=button('','metric-option',()=>{key=metric;draw();stats.querySelector('[aria-pressed=true]').focus({preventScroll:true});});
      b.setAttribute('aria-pressed',String(metric===key));
      b.append(el('span','',label),el('strong','',String(data.totals[metric])));
      stats.append(b);
    }
    chart(plot,data.daily,key);ranking(rank,data,compact?5:30);
    note.textContent='北京时间 · '+data.since+' 至 '+(data.until||'今天')+'，含今天。';
  }
  async function load(days=period){
    const seq=++request;
    period=days;
    for(const b of filters.children)b.setAttribute('aria-pressed',String(+b.dataset.days===period));
    stats.replaceChildren();rank.replaceChildren();note.textContent='';
    panel.querySelector('.traffic-summary')?.remove();
    plot.replaceChildren(el('p','stats-empty','正在读取访问记录…'));
    try{
      const result=await ctx.api('/api/admin/insights?days='+period);
      if(seq!==request || days!==period)return;
      data=result;
      if(!data.daily && period!==30){plot.replaceChildren(el('p','stats-empty','当前服务仅提供 30 天统计，请重启新版服务。'));return;}
      draw();
      if(!compact && data.traffic) top.before(trafficSummary(data.traffic));
    }catch{
      if(seq===request)plot.replaceChildren(button('读取失败，重试','secondary',()=>load()));
    }
  }
  for(const n of [7,30,90]){
    const b=button(n+' 天','',()=>load(n));b.dataset.days=n;filters.append(b);
  }
  return load;
}
function recent(){
  const {works,journal=[],series=[]}=ctx.portfolio;
  const photos=works.filter(w=>w.kind==='photo').length;
  const counts=$('#overview-counts');
  counts.replaceChildren();
  for(const [title,value,kind] of [['照片',photos,'photo'],['全景',works.length-photos,'panorama'],['未发布作品',works.filter(w=>w.status==='draft').length,'draft'],['旅行系列',series.length,'series'],['随记',journal.length,'journal']]){
    const b=button('','overview-count',()=>{
      if(kind==='journal')return ctx.openJournal();
      if(kind==='series')return show(kind);
      ctx.openLibrary(kind);
    });
    b.append(el('span','',title),el('strong','',String(value)));counts.append(b);
  }
  const uploads=$('#overview-uploads');
  uploads.replaceChildren(heading('最近上传','全部作品',()=>ctx.openLibrary('')));
  const strip=el('div','recent-work-grid');
  for(const work of [...works].sort((a,b)=>(b.createdAt||'').localeCompare(a.createdAt||'')).slice(0,4)){
    const b=button('','recent-work',()=>ctx.edit(work)),img=el('img');
    img.src=work.preview;img.alt='';b.title='编辑 '+work.title;
    b.append(img,el('strong','',work.title),el('small','',work.status==='draft'?'未发布':dateText(work.createdAt).split(' ')[0]));
    strip.append(b);
  }
  uploads.append(works.length?strip:el('p','stats-empty','还没有上传作品。'));
  const notes=$('#overview-journal');
  notes.replaceChildren(heading('最近编辑的随记','全部随记',()=>ctx.openJournal()));
  for(const entry of [...journal].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,3)){
    const b=button('','recent-entry',()=>ctx.openJournal({id:entry.id}));
    b.append(el('strong','',entry.draft.title||'未命名随记'),el('small','',journalState(entry)+' · '+dateText(entry.updatedAt)));notes.append(b);
  }
  if(!journal.length)notes.append(el('p','stats-empty','暂无随记'));
}
async function health(){
  const seq=++overviewRun;
  const target=$('#overview-health');
  target.replaceChildren(heading('存储与备份','查看详情',()=>show('storage')));
  const [storage,backups]=await Promise.allSettled([ctx.api('/api/admin/storage'),ctx.api('/api/admin/backups')]);
  if(seq!==overviewRun)return;
  function row(label,value,warn=false){
    const p=el('div','health-line');
    p.append(el('span','',label),el('strong',warn?'attention':'',value));target.append(p);
  }
  const disk=storage.value,backup=backups.value;
  if(disk){
    row('磁盘可用',formatBytes(disk.freeBytes),disk.freeBytes!=null&&disk.freeBytes<2*1024**3);
    row('图片存储',disk.provider==='oss'?'阿里云 OSS':'本地 · '+formatBytes(disk.sourceBytes+disk.previewBytes));
  } else row('空间用量','读取失败',true);
  if(backup){
    const status=backupSummary(backup);
    row('备份计划',status.summary,status.warning);
    row('最近成功',dateText(backup.lastSuccess));
    if(backup.offsite)row('异地备份',status.remoteStatus,!status.synced);
    else row('服务器备份',status.localCount+' 份'+(status.invalid?' · '+status.invalid+' 份异常':''),status.invalid>0);
  } else row('备份状态','读取失败',true);
}
let refreshChart;
export function mountInsights(value){
  ctx=value;
  if(!mounted){
    mounted=true;
    refreshChart=mountChart($('#overview-chart'),true);
    const detailed=mountChart($('#analytics-detail'),false);
    $('[data-tab="insights-panel"]').addEventListener('click',()=>detailed());
    $('[data-tab="overview-panel"]').addEventListener('click',()=>{recent();health();refreshChart();});
    $('#overview-add').onclick=()=>{show('work');$('#new-work').click();};
    $('#overview-write').onclick=()=>ctx.openJournal({create:true});
    $('#refresh-stats').onclick=()=>detailed();
  }
  if(!$('#overview-panel').hidden){recent();health();refreshChart();}
}
