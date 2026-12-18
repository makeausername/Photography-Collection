import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {inspectPhoto,queueStats,uploadFields,prepareUpload,uploadTargets,pauseUploads,selectUploadFiles,completeUpload,mergeUploadedWorks} from '../public/admin-metadata.js';
import {matchEntry,journalState,reorder} from '../public/admin-workflow.js';

for(const type of ['jpeg','png','webp']) {
  test(type+' 识别 2:1 比例及可用的拍摄元数据',async()=>{
    const file=await sharp({create:{width:200,height:100,channels:3,background:'red'}})
      .withExif({IFD0:{Model:'DemoCamera'},IFD2:{DateTimeOriginal:'2026:04:03 12:34:56',FNumber:'28/10',ExposureTime:'1/250',LensModel:'TestLens'}})
      .toFormat(type).toBuffer();
    const data=await inspectPhoto(new Blob([file]));
    assert.equal(data.panorama,true);
    if(type!=='png' || file.includes(Buffer.from('eXIf'))){
      assert.equal(data.date,'2026-04-03');
      assert.match(data.equipment,/DemoCamera/);
      assert.match(data.equipment,/1\/250/);
      assert.match(data.equipment,/TestLens/);
    }
  });
}
test('损坏的文件可跳过解析，旋转图片按正确方向识别',async()=>{
  assert.equal((await inspectPhoto(new Blob([new Uint8Array([255,216,255,225,255,255])]))).panorama,false);
  const file=await sharp({create:{width:100,height:200,channels:3,background:'blue'}}).withMetadata({orientation:6}).jpeg().toBuffer();
  const data=await inspectPhoto(new Blob([file]));
  assert.equal(data.panorama,true);
});
test('逐张日期允许留空，优先于默认日期与 EXIF，不自动改变全景类型',()=>{
  const item={meta:{date:'2025-03-12',equipment:'Only local',panorama:true}};
  const base={kind:'photo',year:''};
  assert.deepEqual(uploadFields(item,base,true),{kind:'photo',year:'2025-03-12'});
  assert.deepEqual(uploadFields(item,base,false),base);
  base.year='2026';
  assert.deepEqual(uploadFields(item,base,true),base);
  item.dateOverride='';item.kind='panorama';
  assert.deepEqual(uploadFields(item,base,true),{kind:'panorama',year:''});
});
test('图库读取中断时使用已保存的实际资料，重放不重复插入也不移动既有作品',()=>{
  const old=[{id:'a'},{id:'b',title:'原名'}];
  const saved=[{id:'new1',status:'draft'},{id:'b',title:'已改名'},{id:'new2',seriesId:'s'}];
  const result=mergeUploadedWorks(old,saved);
  assert.deepEqual(result,[saved[2],saved[0],old[0],saved[1]]);
  assert.deepEqual(mergeUploadedWorks(result,saved),result);
  assert.equal(old[1].title,'原名');
});
test('队列汇总反映各项处理进度及失败数量',()=>{
  const input=['done','error','pending','uploading'].map(state=>({state,file:{size:1},percent:40}));
  assert.deepEqual(queueStats(input),{pending:1,paused:0,failed:1,done:1,percent:60});
});
test('登录过期只暂停当前和未发送项，续传保留原资料且不会混入失败项和新照片',()=>{
  const original={category:'山川湖海',year:'2020',kind:'photo',status:'draft',seriesId:'a'};
  const items=['done','uploading','queued'].map((state,id)=>({state,id,original,percent:100,file:{size:1}}));
  items[1].dateOverride='2021';
  assert.equal(queueStats([items[1]]).percent,99);
  pauseUploads(items);
  assert.deepEqual(queueStats(items),{done:1,failed:0,pending:0,paused:2,percent:33});
  assert.match(items[1].pauseReason,/登录已过期/);
  assert.match(items[2].pauseReason,/尚未发送/);
  const extra={state:'pending',file:{size:1}},failure={state:'error',file:{size:1}};
  const queue=[...items,extra,failure];
  pauseUploads(queue);
  assert.deepEqual(uploadTargets(queue),[extra]);
  assert.deepEqual(uploadTargets(queue,true),[failure]);
  const paused=queue.filter(item=>item.state==='paused');
  assert.deepEqual(paused.map(item=>[item.id,item.percent]),[[1,0],[2,0]]);
  assert.deepEqual(prepareUpload(paused[0],null,false),{...original,year:'2021'});
  assert.deepEqual(prepareUpload(paused[1],null,false),original);
});
test('旧草稿失败后追加公开照片，开始上传与失败重试互不串项',()=>{
  const original={status:'draft',category:'山川湖海',location:'甲地',seriesId:'a',kind:'photo',year:'2020'};
  const newer={status:'published',category:'街头',location:'乙地',seriesId:'b',kind:'panorama',year:'2026'};
  const old={state:'pending',title:'旧照片',dateOverride:'2021-06-18'};
  const first=prepareUpload(old,original,true);
  old.state='error';
  const fresh={state:'pending'};
  const queue=[old,fresh,{state:'done'},{state:'error',duplicate:{id:'duplicate'}}];
  assert.deepEqual(uploadTargets(queue),[fresh]);
  assert.deepEqual(prepareUpload(fresh,newer,true),newer);
  assert.deepEqual(uploadTargets(queue,true),[old]);
  assert.deepEqual(prepareUpload(old,newer,false),{...original,year:'2021-06-18'});
  assert.deepEqual(uploadFields(old,newer,false),first);
  old.kind='panorama';old.dateOverride='';
  assert.deepEqual(prepareUpload(old,null,false),{...original,year:'',kind:'panorama'});
  delete old.dateOverride;delete old.kind;
  assert.deepEqual(prepareUpload(old,null,true),original);
  assert.throws(()=>prepareUpload({state:'error'},newer,true),/缺少/);
});
test('重试沿用首次 EXIF 开关和日期，允许手动改写、清空和恢复',()=>{
  for(const readDate of [true,false]){
    const item={state:'pending',meta:{date:'2020-05-01'}};
    const common={category:'山川湖海',year:'',kind:'photo',status:'draft'};
    const expected=readDate?'2020-05-01':'';
    assert.equal(prepareUpload(item,common,readDate).year,expected);
    item.state='error';
    common.year='2026';common.status='published';
    for(const value of ['2021-06-18','']){
      item.dateOverride=value;
      assert.equal(uploadFields(item,common,!readDate).year,value);
      assert.equal(prepareUpload(item,null,!readDate).year,value);
    }
    delete item.dateOverride;
    assert.equal(uploadFields(item,common,!readDate).year,expected);
    assert.equal(prepareUpload(item,null,!readDate).status,'draft');
  }
});
test('图片排队限制区分空文件、无效格式、超限和剩余容量',()=>{
  const valid={name:'a.JPEG',size:200*1024*1024,type:''};
  const other={name:'b',type:'image/webp',size:1};
  const files=[{name:'bad.txt',size:20},{...valid,size:0},{...valid,size:valid.size+1},valid,other];
  assert.deepEqual(selectUploadFiles(files,99),{added:[valid],invalid:2,oversize:1,overflow:1});
  assert.deepEqual(selectUploadFiles([other],100),{added:[],invalid:0,oversize:0,overflow:1});
  assert.deepEqual(selectUploadFiles([other],0).added,[other]);
});
test('重试重置处理进度，服务端返回此前已保存作品时显示实际资料',()=>{
  const item={title:'第二次标题',fields:{status:'published',year:'2026',kind:'photo'},file:{size:3},state:'queued',percent:100};
  const done={state:'done',file:{size:1}};
  assert.deepEqual(queueStats([item,done]),{done:1,failed:0,pending:1,paused:0,percent:25});
  assert.throws(()=>completeUpload(item,{}),/作品编号/);
  completeUpload(item,{id:'existing',title:'原始标题',status:'draft',year:'2020',kind:'photo'});
  assert.equal(item.recovered,true);
  assert.equal(item.workId,'existing');
  assert.equal(item.title,'原始标题');
  assert.deepEqual(item.fields,{status:'draft',year:'2020',kind:'photo'});
  assert.equal(queueStats([item,done]).percent,100);
  assert.deepEqual(uploadTargets([item,done],true),[]);
});
test('随记状态比较正文和图注，忽略公开时间，支持搜索和筛选',()=>{
  const draft={title:'日落',excerpt:'',coverWorkId:'',seriesId:'',blocks:[{type:'image',workId:'id',caption:'太行山'}]};
  const entry={draft};
  assert.equal(journalState(entry),'草稿');
  entry.live={...structuredClone(draft),publishedAt:'2026-01-01'};
  assert.equal(journalState(entry),'已发布');
  draft.blocks[0].caption='鲁山';
  assert.equal(journalState(entry),'有修改待发布');
  assert.ok(matchEntry(entry,'鲁山','有修改待发布'));
  assert.ok(!matchEntry(entry,'日落','草稿'));
});
test('拖动段落或照片不直接更改原数组',()=>{
  const ids=['a','b','c'];
  assert.deepEqual(reorder(ids,2,0),['c','a','b']);
  assert.deepEqual(reorder(ids,0,2),['b','c','a']);
  assert.deepEqual(ids,['a','b','c']);
});
