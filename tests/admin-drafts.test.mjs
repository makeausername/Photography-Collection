import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDraft, flushDraft, reconcileSettings, withLockedControls, linkableSeries, mergeSeriesOrder, reconcileEdit, applyLibraryChange } from '../public/admin-drafts.js';
import { parseSeriesOrder } from '../lib/work-lifecycle.mjs';
import { publicSeries } from '../lib/library.mjs';
import { mergeConfig } from '../public/admin-drafts.js';
import { uploadTargets } from '../public/admin-metadata.js';

test('已删除任务不进入自动重试，普通网络失败仍可继续',()=>{
  const retry={state:'error'};
  assert.deepEqual(uploadTargets([retry,{state:'error',retired:true},{state:'error',duplicate:{id:'x'}}],true),[retry]);
});
test('置顶、系列和个人照片断网回执支持重复应用，不重复插入、不覆盖其他设置',()=>{
  const a={id:'a'},b={id:'b'},first={...b,title:'最新资料'};
  const view={works:[a,b],series:[{id:'s'}],settings:{name:'保留'}};
  const change={first,series:{id:'t',title:'新系列'},profile:{profilePhoto:true,profilePhotoKey:'profile.webp'}};
  const once=applyLibraryChange(view,change),twice=applyLibraryChange(once,change);
  assert.deepEqual(twice,once);assert.deepEqual(once.works,[first,a]);
  assert.deepEqual(once.series,[{id:'s'},change.series]);
  assert.deepEqual(once.settings,{...view.settings,...change.profile});
  assert.deepEqual(applyLibraryChange(once,{series:{id:'s',title:'改名'}}).series,[{id:'s',title:'改名'},change.series]);
  assert.deepEqual(view.works,[a,b]);
});

test('配置冲突后保留独立修改，双改顺序取最新，旧窗口不能关闭备份',()=>{
  const plan=mergeConfig({enabled:false,hour:3},{enabled:false,hour:5},{enabled:true,hour:3});
  assert.deepEqual(plan.fields,{enabled:true,hour:5});assert.ok(plan.dirty);
  const order=mergeConfig({photo:[1,2,3]},{photo:[1,3,2]},{photo:[2,3]});
  assert.deepEqual(order.fields.photo,[2,3]);assert.deepEqual(order.conflicts,['photo']);assert.equal(order.dirty,false);
  const site=mergeConfig({email:'',subtitle:''},{email:'',subtitle:'new'},{email:'a@b.cc',subtitle:''});
  assert.deepEqual(site.fields,{email:'a@b.cc',subtitle:'new'});
});

test('旧窗口合并编辑时保留输入、标出双改字段，不能自动重新发布',()=>{
  const base={title:'旧标题',location:'甲地',description:'原文',status:'published'};
  const draft={...base,title:'新标题',description:'编辑中'};
  const latest={...base,location:'乙地',description:'外部修改',status:'draft'};
  assert.deepEqual(reconcileEdit(base,draft,latest),{
    fields:{...draft,location:'乙地',status:'draft'},conflicts:['description']
  });
  assert.equal(reconcileEdit(latest,{status:'published'},latest).fields.status,'draft');
  assert.equal(reconcileEdit(base,{status:'draft'},base).fields.status,'draft');
});
test('完整列表断网时，依据写入回执同步恢复位置、替换图、移除和回收站状态',()=>{
  const a={id:'a'}, b={id:'b',preview:'old'},c={id:'c'};
  const initial={works:[a,c],trash:[b]};
  const restore={restored:b,index:1};
  const back=applyLibraryChange(applyLibraryChange(initial,restore),restore);
  assert.deepEqual(back,{works:[a,b,c],trash:[]});
  const updated={...b,preview:'new',editVersion:'next'};
  const changed=applyLibraryChange(back,{saved:[updated]});
  assert.deepEqual(changed.works,[a,updated,c]);
  const bin=applyLibraryChange(changed,{trashed:updated});
  assert.deepEqual(bin,{works:[a,c],trash:[updated]});
  assert.deepEqual(applyLibraryChange(bin,{purged:b.id}),{works:[a,c],trash:[]});
  assert.deepEqual(initial,{works:[a,c],trash:[b]});
});

test('编辑系列期间上传或移出照片，保留原排序并合并成员，可通过服务端校验',()=>{
  const current=['new2','new1','a','b'].map(id=>({id,seriesId:'s'}));
  const order=['b','removed','a','b'];
  const merged=mergeSeriesOrder(order,current);
  assert.deepEqual(merged,['b','a','new2','new1']);
  assert.deepEqual(mergeSeriesOrder(merged,current),merged);
  assert.deepEqual(parseSeriesOrder(merged,current,'s'),merged);
  assert.deepEqual(mergeSeriesOrder(merged,[]),[]);
});

test('保存时锁定表单，成功和失败都恢复原有的禁用状态及输入',async()=>{
  const controls=[{disabled:false,value:'原输入'},{disabled:true},{disabled:false}];
  const container={
    querySelectorAll:()=>controls,
    setAttribute(key,value){this[key]=value;},
    removeAttribute(key){delete this[key];}
  };
  for(const fail of [false,true]){
    const request=Promise.withResolvers();
    const pending=withLockedControls(container,()=>request.promise);
    assert.ok(controls.every(control=>control.disabled));
    assert.equal(container['aria-busy'],'true');
    if(fail){
      request.reject(Error('模拟失败'));
      await assert.rejects(pending,/模拟失败/);
    }else{
      request.resolve('已保存');
      assert.equal(await pending,'已保存');
    }
    assert.equal(container['aria-busy'],undefined);
    assert.deepEqual(controls.map(c=>c.disabled),[false,true,false]);
    assert.equal(controls[0].value,'原输入');
  }
});

test('随记关联选项与可访问的系列一致，随成员和发布状态实时更新',()=>{
  const db={
    series:['empty','hidden','draft-only','panorama'].map(id=>({id,status:id==='hidden'?'draft':'published'})),
    works:[{id:'a',seriesId:'hidden'},{id:'b',seriesId:'draft-only',status:'draft'},{id:'c',seriesId:'panorama',kind:'panorama'}]
  };
  function check(expected){
    assert.deepEqual(linkableSeries(db).map(s=>s.id),expected);
    assert.deepEqual(publicSeries(db).map(s=>s.id),expected);
  }
  check(['panorama']);
  db.works[0].seriesId='empty';
  db.works[1].status='published';
  check(['empty','draft-only','panorama']);
  db.works=[];check([]);
});

test('切换随记等待自动保存及其间的连续输入，保存失败时中止切换', async () => {
  const pending = Promise.withResolvers();
  let current='第一版', stored='', writes=[];
  const switching=flushDraft(pending.promise,()=>current!==stored,async()=>{
    const snapshot=current;
    writes.push(snapshot);
    await Promise.resolve();
    if(writes.length===1)current='第三版';
    stored=snapshot;
  });
  current='第二版';
  stored='第一版';
  pending.resolve();
  await switching;
  assert.deepEqual(writes,['第二版','第三版']);
  assert.equal(stored,current);
  await assert.rejects(flushDraft(null,()=>true,async()=>{throw Error('保存冲突');}),/保存冲突/);
});

test('空白随记忽略空格，保留摘要、图片、图注及关联信息',()=>{
  const draft={title:'  ',blocks:[{type:'text',text:'\n'},{type:'image',workId:'',caption:''}]};
  assert.ok(emptyDraft(draft));
  for(const field of ['title','excerpt','seriesId','coverWorkId'])assert.ok(!emptyDraft({...draft,[field]:'1'}));
  for(const field of ['text','caption','workId'])assert.ok(!emptyDraft({blocks:[{[field]:'1'}]}));
});

test('网站设置只回填未继续修改的字段，新输入、清空和改回原值均需重新保存',()=>{
  const sent={name:'甲',bio:' 简介 ',coverWorkId:'p',watermarkOpacity:'50'};
  const saved={...sent,bio:'简介',watermarkOpacity:50};
  for(const changes of [{name:'乙'},{name:'原始值'},{coverWorkId:''}]){
    const result=reconcileSettings(sent,{...sent,...changes},saved);
    assert.equal(result.dirty,true);
    assert.deepEqual(result.fields,{...sent,bio:'简介',...changes});
    assert.equal(reconcileSettings(result.fields,result.fields,result.fields).dirty,false);
  }
  assert.equal(reconcileSettings(sent,sent,saved).dirty,false);
});
