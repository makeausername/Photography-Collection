import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {protectionSettings} from '../lib/image-protection.mjs';
import {panoramaPyramids,pyramidLevels,tileName,revision} from '../lib/panorama-pyramid.mjs';
import {blobPool,linkMonitor,geometryFor,chooseLevel,pixelBudget,shortestTurn,gyroMotion,centerTiles} from '../public/panorama-levels.js';
import {checkPoints,pointsOf,layoutHotspots,movedPast,pickerPosition} from '../public/panorama-hotspots.js';
import {tileRecovery,tileStream} from '../public/panorama-stream.js';
import {publicWork} from '../lib/library.mjs';

const makeWork=width=>({id:'pano',width,height:width/2,kind:'panorama',image:'/uploads/w.webp',panoramaMode:'auto'});
const settings=protectionSettings({watermark:'on'});
test('失败切片有限退避，暂停、离开视野及切场景不补旧片，手动重试可重置次数',t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const life=new AbortController(),active=new Set(['a','b']);
  let paused=false,wakes=0,warnings=0,clears=0;
  const r=tileRecovery({signal:life.signal,needed:k=>active.has(k),paused:()=>paused,
    wake:()=>wakes++,warning:()=>warnings++,recovered:()=>clears++});
  const fail=k=>r.fail(k,{status:503});
  const tick=ms=>t.mock.timers.tick(ms);
  fail('a');fail('b');
  assert.equal(warnings,1);
  tick(1499);assert.equal(wakes,0);
  paused=true;r.update();tick(3000);
  assert.equal(wakes,0);
  active.delete('b');paused=false;r.update();tick(1);
  assert.equal(wakes,1);
  assert.ok(r.blocked('b'),'离开视野后不再请求或预取失败项');
  for(const delay of [4000,10000]){
    fail('a');tick(delay-1);assert.ok(r.blocked('a'));
    tick(1);assert.ok(!r.blocked('a'));
  }
  fail('a');tick(9999);assert.equal(wakes,3);
  assert.ok(r.blocked('a'));
  r.retry();assert.equal(clears,1);
  fail('a');tick(1500);assert.equal(wakes,4);
  r.done('a');assert.equal(clears,2);
  r.fail('a',{status:400});tick(60000);assert.equal(wakes,4);
  r.retry();fail('a');life.abort();tick(60000);assert.equal(wakes,4);
});
test('同一版本来回切档保留退避与关闭状态，耗尽后仅单片低频探测，成功后补齐',t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const life=new AbortController(),warnings=[];
  let visible=true,wakes=0;
  const r=tileRecovery({signal:life.signal,needed:()=>visible,paused:()=>false,
    wake:()=>wakes++,warning:silent=>warnings.push(silent)});
  const fail=()=>{for(const k of ['a','b'])r.fail(k,{status:503});};
  fail();r.dismiss();
  for(let i=0;i<8;i++){
    visible=false;r.update();t.mock.timers.tick(100);
    visible=true;r.update();assert.ok(r.blocked('a'));
  }
  assert.equal(warnings.filter(s=>!s).length,1);
  for(const delay of [700,4000,10000]){
    t.mock.timers.tick(delay);
    assert.ok(!r.blocked('a')&&!r.blocked('b'));
    fail();
  }
  assert.equal(wakes,3);
  visible=false;r.update();t.mock.timers.tick(30000);assert.equal(wakes,3);
  visible=true;r.update();t.mock.timers.tick(1);
  assert.equal(wakes,4);
  assert.equal(r.retries('a'),0);
  assert.ok(!r.blocked('a')&&r.blocked('b'));
  r.done('a');assert.ok(!r.blocked('b'));r.done('b');
  fail();assert.equal(warnings.filter(s=>!s).length,2);
  life.abort();
});
test('兼容播放器重建同路径节点时遵守原截止时间，离开后不误唤醒',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const life=new AbortController(),bases=[...'fbrlud'].map(path=>({level:1,path,textureLoaded:2}));
  let count=0;
  const s=tileStream({signal:life.signal,onDetailError(){},read:async()=>{
    if(++count===1)throw Object.assign(Error(),{status:503});
    return {};
  }});
  const draw=()=>s.schedule([...bases,{level:2,path:'a'}],node=>node.textureLoaded=2);
  draw();await Promise.resolve();
  s.schedule(bases,()=>{});draw();assert.equal(count,1);
  t.mock.timers.tick(1500);draw();assert.equal(count,2);
  await Promise.resolve();life.abort();
});
test('边缘进出和水平临界抖动不反复拆行，空间稳定后释放，避免按钮与列表被工具栏盖住',()=>{
  const a={x:8,y:422,width:100,height:44},b={x:172,y:422,width:126,height:44};
  let rows=layoutHotspots([a,b],390,844).placed;
  for(let i=0;i<100;i++){
    const dx=10*Math.sin(i*.18);
    rows=layoutHotspots([{...a,x:dx},{...b,x:b.x+dx}],390,844,false,rows,[],i*40+1).placed;
    assert.ok(rows[0]&&rows[1].y-rows[0].y===50);
  }
  const apart=[{...a,x:-80},{...b,x:280}];
  rows=layoutHotspots(apart,390,844,false,rows,[],4100).placed;
  assert.ok(!rows[0]&&rows[1].displaced);
  rows=layoutHotspots(apart,390,844,false,rows,[],4401).placed;
  assert.ok(!rows[1].displaced);
  const bar={x:281,y:212,width:276,height:44};
  rows=layoutHotspots([{...a,x:270,y:170},{...b,x:298,y:170}],568,320,false,[],[bar]).placed;
  assert.ok(rows.every(r=>r.y+r.height+6<=bar.y));
  const list={x:200,y:100,width:350,height:100};
  const pos=pickerPosition(568,320,150,44,[bar,list]);
  assert.ok(pos&&(pos.x+75<list.x||pos.y+22<list.y||pos.y-22>bar.y+bar.height));
});
test('冷热区边界、亚像素漂移和上下避让等距时，标签保持顺序且遇屏幕边缘能换行',()=>{
  for(const preview of [false,true]){
    const a={x:140,y:280,width:100,height:44},b={...a,x:190};
    let rows=layoutHotspots([a,b],390,564,preview).placed;
    const direction=Math.sign(rows[1].y-rows[0].y);
    for(let i=0;i<200;i++){
      const y=280+15*Math.sin(i*.09);
      rows=layoutHotspots([{...a,y},{...b,y:y+Math.sin(i)*2}],390,564,preview,rows).placed;
      assert.ok((rows[1].y-rows[0].y)*direction>=49.99);
    }
    rows=layoutHotspots([a,{...b,x:247}],390,564,preview,rows).placed;
    assert.ok(rows[1].displaced);
    const y=direction>0?560:5;
    rows=layoutHotspots([{...a,y},{...b,y}],390,564,preview,rows).placed;
    assert.ok((rows[1].y-rows[0].y)*direction<0);
    rows=layoutHotspots([a,{...b,x:300}],390,564,preview,rows).placed;
    assert.equal(rows[0].y,rows[1].y);
  }
});
test('合并指针事件中即使最终回到起点也要保留拖动，微小抖动允许点击',()=>{
  const point={x:100,y:50},event={clientX:103,clientY:51};
  assert.equal(movedPast(point,event,8),false);
  assert.equal(movedPast(point,{...event,getCoalescedEvents:()=>[{clientX:140,clientY:50},event]},10),true);
});
test('低帧率方向更新成批到达，快速转头后 9°/秒的慢转只恢复一次高清',()=>{
  const motion=gyroMotion();
  let yaw=6.1,t=0,previous=false;
  const changes=[];
  function sample(dt,degrees){
    yaw=(yaw+degrees*Math.PI/180)%(2*Math.PI);
    t+=dt;
    const moving=motion({yaw,pitch:0},t);
    if(moving!==previous)changes.push(moving);
    previous=moving;
  }
  sample(0,0);
  for(let i=0;i<24;i++)sample(45,95*.045);
  for(let i=0;i<75;i++){
    // Each 80 ms packet is applied in one 8 ms frame.
    sample(72,0);sample(8,.72);
  }
  assert.deepEqual(changes,[true,false]);
});
test('8 Mbps 含延迟的大小切片合并测速，弱网及省流量不会错误升档',()=>{
  const link=linkMonitor();
  link.sample(62000,1500);
  const slow={bytes:24492,elapsed:378,headers:228};
  assert.equal(link.probe([slow,slow,slow]),false);
  const large={bytes:81334,elapsed:177,headers:82};
  const small={bytes:26310,elapsed:125,headers:83};
  assert.equal(link.probe([large]),false);
  assert.equal(link.probe([large,small,{...small,elapsed:1400}]),false);
  assert.ok(link.limited());
  assert.ok(link.probe([large,small,{bytes:82730,elapsed:189,headers:87}]));
  assert.equal(link.limited({effectiveType:'3g'}),false);
  assert.equal(link.limited({saveData:true}),true);
});
test('弱网只复用完整缓存的可见高清层，不改变省流设置或跨版本命中',()=>{
  const levels=pyramidLevels(makeWork(16384));
  const pool=blobPool(20);
  const view={width:2500,height:1000,hFov:80,vFov:48,quality:'auto',weak:true};
  const cachedView=l=>['a','b'].every(key=>pool.has('rev/'+l.width+'/'+key));
  pool.put('rev/8192/a',new Blob(['a']));
  pool.put('old/8192/b',new Blob(['b']));
  assert.equal(chooseLevel(levels,{...view,cachedView}).width,4096);
  pool.put('rev/8192/b',new Blob(['b']));
  assert.equal(chooseLevel(levels,{...view,cachedView}).width,8192);
  assert.equal(chooseLevel(levels,view).width,4096);
  assert.equal(chooseLevel(levels,{...view,cachedView,moving:true}),null);
});
test('投影标签按实际像素避让，视口边缘不裁切，密集热点改用列表',()=>{
  const a={x:171,y:260,width:100,height:44},b={x:219,y:260,width:126,height:44};
  for(const preview of [true,false]){
    const {placed,crowded}=layoutHotspots([a,b,null,{...a,x:-1}],390,564,preview);
    assert.ok(crowded);
    assert.ok(Math.abs(placed[0].y-placed[1].y)>=50);
    assert.equal(placed[2],null);assert.equal(placed[3],null);
  }
  const edge=layoutHotspots([{...a,x:1},{...b,x:389}],390,564);
  assert.ok(edge.placed[0].x>=0&&edge.placed[1].x+b.width<=390);
  assert.equal(layoutHotspots(Array(12).fill({...a,y:120}),320,240).placed,null);
});
test('陀螺仪的微动、跨接缝、快速俯仰和低速恢复不依赖静止事件',()=>{
  const motion=gyroMotion();
  for(let i=0;i<120;i++)assert.equal(motion({yaw:(Math.sin(i/10)*.03+2*Math.PI)%(2*Math.PI),pitch:0},i*16),false);
  assert.equal(motion({yaw:0,pitch:.15},1920),true);
  assert.equal(motion({yaw:0,pitch:.151},1936),true);
  for(let i=1;i<=14;i++)motion({yaw:0,pitch:.151+i*.001},1936+16*i);
  assert.equal(motion({yaw:.001,pitch:.166},2176),false);
  assert.equal(motion(null,2200),false);
  for(const [w,h] of [[390,844],[844,390],[430,932]]){
    const pixels=stress=>pixelBudget(w,h,3,true,true,stress)**2*w*h;
    assert.ok(pixels(true)<=270001&&pixels(true)<pixels(false)&&pixels(false)<=410001);
  }
});
test('相邻预取最多四块，覆盖经度接缝并遵守高清档位',()=>{
  const info={levels:pyramidLevels(makeWork(16384)),size:512,yaw:180};
  assert.deepEqual(centerTiles(info,'auto').sort(),['4/0/3.webp','4/0/4.webp','4/15/3.webp','4/15/4.webp']);
  assert.ok(centerTiles(info,'ultra').every(path=>path.startsWith('5/')));
  assert.ok(centerTiles({...info,levels:pyramidLevels(makeWork(12000))},'hd').every(path=>path.startsWith('4/')));
  assert.deepEqual(centerTiles({levels:[]}),[]);
});
test('热点碰撞检查经度接缝和极点，兼容同场景不同方向的入口',()=>{
  const a={id:'one',yaw:179,pitch:0},b={id:'two',yaw:-179,pitch:0};
  assert.ok(checkPoints([a,b]).error);
  assert.ok(checkPoints([{...a,pitch:90},{...b,yaw:0,pitch:90}]).error);
  assert.ok(checkPoints([a,{...a,yaw:0}]).warning);
  assert.ok(checkPoints([a,{...b,yaw:172}]).warning);
  assert.equal(checkPoints([a,{...b,yaw:0}]).error,undefined);
  assert.deepEqual(pointsOf({hotspotTarget:'one',hotspotYaw:179,extraHotspots:[b]}),[a,b]);
});
test('高清缓存按字节淘汰，保护版本隔离，关闭后清空',()=>{
  const pool=blobPool(10);
  const a=new Blob(['1234']),b=new Blob(['5678']);
  pool.put('rev1/a',a);pool.put('rev1/b',b);
  assert.equal(pool.get('rev1/a'),a);
  pool.put('rev2/b',b);
  assert.equal(pool.get('rev1/b'),undefined);
  assert.equal(pool.get('rev1/a'),a);
  assert.equal(pool.get('rev2/a'),undefined);
  assert.equal(pool.bytes,8);
  pool.put('huge',new Blob(['abcdefghijk']));
  assert.equal(pool.bytes,8);
  pool.clear();assert.equal(pool.bytes,0);
});
test('快速实测覆盖过期的网络提示，保留用户省流量选择',()=>{
  const state=linkMonitor(),hint={effectiveType:'3g',rtt:520};
  assert.equal(state.limited(hint),true);
  state.sample(310000,40);
  assert.equal(state.limited(hint),false);
  assert.equal(state.limited({...hint,saveData:true}),true);
  state.sample(100000,1600);assert.equal(state.limited(hint),true);
  state.sample(70000,31);assert.equal(state.limited(hint),true);
  state.sample(70000,30);state.sample(70000,30);
  assert.equal(state.limited(hint),false);
});
test('实际低吞吐覆盖错误的 4G 标记，连续恢复才升档',()=>{
  const state=linkMonitor();
  state.sample(180000,1450);assert.ok(state.slow);
  state.sample(40000,50);state.sample(40000,50);assert.ok(state.slow);
  state.sample(40000,50);assert.equal(state.slow,false);
  state.sample(50000,550);assert.ok(state.slow);
  state.reset();assert.equal(state.slow,false);
  assert.ok(pixelBudget(390,564,3,true,true)<pixelBudget(390,564,3,true,false));
  const level=chooseLevel(pyramidLevels(makeWork(12000)),{width:2500,height:1000,hFov:90,vFov:50,moving:true,quality:'auto'});
  assert.equal(level.width,3000);
});
test('分级保留非标准宽度、12K 和 16K，不扩大低像素图片',()=>{
  for(const width of [4096,6000,7680,8190,8192,12000,12288,16384]){
    const levels=pyramidLevels(makeWork(width));
    assert.equal(levels.at(-1).width,width);
    for(const l of levels){
      assert.equal(l.cols,Math.ceil(l.width/512));
      assert.ok(tileName(levels,l.index,l.cols-1,l.rows-1));
      assert.equal(tileName(levels,l.index,l.cols,0),null);
      assert.equal(tileName(levels,l.index,-1,0),null);
    }
  }
  assert.deepEqual(pyramidLevels({...makeWork(16384),panoramaMode:'single'}),[]);
  assert.deepEqual(pyramidLevels(makeWork(3200)),[]);
  assert.equal(pyramidLevels({...makeWork(3200),panoramaMode:'tiles'}).at(-1).width,3200);
});
test('DZI 不规则边缘及纹理重叠只在过滤时采样，接缝连续',()=>{
  const l=pyramidLevels(makeWork(6000)).at(-1);
  for(let y=0;y<l.rows;y++){
    let u=0;
    for(let x=0;x<l.cols;x++){
      const g=geometryFor(l,x,y,512,2);
      assert.ok(Math.abs(g.u-u)<1e-9);
      assert.ok(g.offsetY>=-1e-9&&g.offsetX+g.scaleX<=1+1e-9);
      u+=g.du;
      if(y===l.rows-1)assert.ok(Math.abs(1-g.v-g.dv)<1e-9);
    }
    assert.ok(Math.abs(u-1)<1e-9);
  }
  assert.ok(Math.abs(shortestTurn(.001,2*Math.PI-.001)-.002)<1e-6);
});
test('转动、弱网、手动超清和高 DPI 手机的像素预算独立',()=>{
  const levels=pyramidLevels(makeWork(16384));
  const choose=overrides=>chooseLevel(levels,{width:2100,height:1200,hFov:85,vFov:58,quality:'auto',...overrides})?.width;
  assert.equal(choose({}),16384);assert.equal(choose({quality:'hd'}),8192);
  assert.equal(choose({moving:true}),4096);assert.equal(choose({weak:true}),4096);
  assert.equal(choose({weak:true,moving:true}),undefined);
  assert.equal(choose({quality:'ultra',weak:true}),16384);
  assert.ok(pixelBudget(390,844,3,true,true)<pixelBudget(390,844,3,true,false));
});
test('水印及换图使旧版本失效，热点私有字段不出现在作品列表',()=>{
  const work=makeWork(8192),id=revision(work,settings);
  for(const change of [{watermark:'off'},{panoSize:120},{panoOpacity:35},{panoPosition:68}])
    assert.notEqual(revision(work,{...settings,...change}),id);
  assert.notEqual(revision({...work,image:'/uploads/new.png'},settings),id);
  assert.equal(revision({...work,title:'新标题',yaw:150},settings),id);
  const info=publicWork({...work,hotspotTarget:'private-id',hotspotYaw:30,hotspotPitch:15});
  assert.ok(!JSON.stringify(info).includes('private-id'));
});
test('旧 4096 全景生成、原子重建、缺块自修复、失败重试和母版不变',async t=>{
  const root=await mkdtemp('data/test-hd-');
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}));
  const w=makeWork(4096);
  const input=await sharp({create:{width:w.width,height:w.height,channels:3,background:'#aaa'}}).webp().toBuffer();
  let fail=false;
  const hd=panoramaPyramids(root,{read:async()=>{if(fail)throw Error('offline');return input;}});
  const j=hd.schedule(w,settings);
  assert.equal(hd.schedule(w,settings,true),j);
  await j.done;
  assert.equal(j.state,'ready');assert.equal(j.count,32);
  const tile=await hd.tile(w,settings,3,1,2);
  assert.equal((await sharp(tile).metadata()).width,516);
  const pixels=await sharp(tile).stats();
  assert.ok(pixels.channels[0].max>180,'watermark retained on the panorama');
  assert.equal(await hd.tile(w,settings,3,8,0),null);
  const file=path.join(j.directory,tileName(j.levels,3,1,2));
  await writeFile(file,'truncated');
  assert.equal(await hd.tile(w,settings,3,1,2),null);
  const rebuilt=hd.schedule(w,settings);
  await rebuilt.done;
  assert.notEqual(rebuilt.directory,j.directory);
  assert.deepEqual(await hd.tile(w,settings,3,1,2),tile);
  fail=true;
  const broken=hd.schedule(w,settings,true);await broken.done;
  assert.equal(broken.state,'error');
  assert.deepEqual(await hd.tile(w,settings,3,1,2),tile);
  fail=false;
  const retry=hd.schedule(w,settings,true);await retry.done;
  assert.equal(retry.state,'ready');
  assert.equal((await readFile(path.join(retry.folder,'current.json'),'utf8')).includes(retry.key),true);
});
