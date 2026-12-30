import {tileStream,readMedia,baseCache,unpackBases} from '../public/panorama-stream.js';
import {panoramaRenderer} from '../lib/panorama-renderer.mjs';
import {direction} from '../lib/panorama-worker.mjs';
import {panoramaTiles} from '../lib/panorama-tiles.mjs';
import {mkdtemp, readdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import test from 'node:test';
import assert from 'node:assert/strict';
import { libraryPage,siteData } from '../lib/library.mjs';
import { profileAppLink } from '../public/contact.js';
import { categoryFields,categoryOptions } from '../public/categories.js';
import { prepareUpload } from '../public/admin-metadata.js';
import { similar } from '../public/admin-rows.js';
import { parseProtection } from '../lib/image-protection.mjs';
import { viewAngles,warmPanoramas } from '../lib/panorama-tiles.mjs';
import { renderPublicPage } from '../lib/public-pages.mjs';

test('首屏分别说明空图库、无匹配结果和越界页，排除排序参数和隐藏作品',()=>{
  const db={settings:{},works:[{id:'a',title:'山',kind:'photo',location:'鲁山'},
    {id:'b',title:'不公开',kind:'panorama',status:'draft'}],series:[]};
  const render=(page,query)=>renderPublicPage(page,db.settings,null,null,{db,query});
  assert.match(render('panoramas',{sort:'latest'}),/还没有全景。/);
  assert.match(render('panoramas',{q:'海'}),/没找到相关全景/);
  assert.match(render('works',{q:'海'}),/没找到相关照片/);
  assert.match(render('works',{location:'其他地点'}),/没有符合条件的照片/);
  assert.match(render('works',{page:2}),/这一页没有作品/);
  assert.doesNotMatch(render('home',{q:'海'}),/换个关键词|不公开/);
});

test('宽幅封面首屏使用手机专用构图，普通图片保留响应式候选',()=>{
  const render=width=>{
    const db={settings:{},works:[{id:'sun',kind:'photo',title:'日落',width,height:1200}]};
    return renderPublicPage('home',db.settings,null,null,{db});
  };
  const wide=render(2820);
  assert.match(wide,/<picture><source media="[^"]+min-resolution:[^"]+" srcset="\/media\/sun\/image.jpg\?cover=phone"><img/);
  assert.match(wide,/image.jpg\?w=1600 1600w/);
  assert.doesNotMatch(render(1200),/cover=phone/);
});

test('系列首屏的标题、作品名和作者简介无需脚本改写',()=>{
  const series={id:'trip',title:'冬日',status:'published'};
  const db={settings:{bio:'我只拍山。'},series:[series],works:[
    {id:'x',kind:'photo',title:'山 $& <日落>',seriesId:'trip'}]};
  const html=renderPublicPage('series',db.settings,null,null,{db,series,query:{series:'trip'}});
  assert.match(html,/<h2 id="works-title">系列作品<\/h2>/);
  assert.match(html,/山 \$&amp; &lt;日落&gt;/);
  assert.equal(html.match(/id="public-search"/g)?.length,1);
  assert.match(renderPublicPage('about',db.settings,null,null,{db}),/我只拍山。/);
});

test('大图库自动轮播与精选错开，手工选择优先，分页不丢作品',()=>{
  const works=Array.from({length:32},(_,n)=>({id:String(n),kind:'photo',location:'地点'+Math.floor(n/4),category:'风光'}));
  const db={works,settings:{}};
  const view=siteData(db,{});
  assert.equal(view.heroSlides.length,5);
  assert.equal(new Set(view.heroSlides.map(s=>s.work.location)).size,5);
  assert.equal(new Set([...view.heroSlides.map(s=>s.workId),...view.photos.map(w=>w.id)]).size,11);
  assert.deepEqual([1,2,3].flatMap(page=>libraryPage(db,{page}).works.map(w=>w.id)),works.map(w=>w.id));
  works[0].status='draft';
  db.settings={heroSlides:[{workId:'9'}],featuredPhotos:['0','21','14']};
  const manual=siteData(db,db.settings);
  assert.deepEqual(manual.photos.map(w=>w.id),['21','14']);
  assert.deepEqual(manual.heroSlides.map(s=>s.workId),['9']);
});
test('隐藏题材只影响筛选条，旧题材仍可编辑',()=>{
  const settings=categoryFields({categoryOrder:'江南园林，旧题材、旧题材',hiddenCategories:'城市建筑'},{});
  const works=['城市建筑','旧题材','江南园林'].map(category=>({category}));
  assert.deepEqual(categoryOptions(works,settings,true),['江南园林','旧题材']);
  assert.ok(categoryOptions(works,settings).includes('城市建筑'));
  assert.throws(()=>categoryFields({categoryOrder:['注入']},{}));
});
test('没有联系方式时不引向空白咨询页，保留合法授权渠道和关联作品',()=>{
  const work={id:'a',title:'山',category:'山',kind:'photo'};
  const db={works:[work,{...work,id:'b'},{...work,id:'c',status:'draft'}],settings:{}};
  const render=settings=>renderPublicPage('work',settings,work,null,{origin:'https://example.com',db});
  assert.doesNotMatch(render({}),/about\?work=/);
  assert.doesNotMatch(renderPublicPage('about',{}),/联系与图片使用/);
  assert.match(renderPublicPage('about',{email:'photo@example.com'}),/联系与图片使用/);
  assert.match(render({}),/作品仅供欣赏，暂不接受授权申请/);
  assert.doesNotMatch(render({}),/work\/c"/);
  assert.match(render({wechat:'摄影'}),/about\?work=a/);
  work.vcgLicenseUrl='https://example.com/image';
  assert.match(render({}),/在视觉中国获取授权/);
});
test('逐张资料覆盖只影响当前行，重试沿用首批状态，近似提示不自动淘汰',()=>{
  const item={state:'pending',overrides:{category:'园林',location:'苏州',seriesId:'',status:'published'}};
  const base={category:'山川',location:'川西',seriesId:'s',status:'draft',year:'2025',kind:'photo'};
  assert.deepEqual(prepareUpload(item,base,false),{...base,category:'园林',location:'苏州',seriesId:''});
  item.overrides={};item.state='error';
  assert.deepEqual(prepareUpload(item,{...base,status:'published'},false),base);
  const pixels=Array.from({length:72},(_,i)=>i*3);
  assert.ok(similar(pixels,pixels.map(v=>v+6)));
  assert.ok(!similar(pixels,[...pixels].reverse()));
});
test('全景参数边界、独立水印和保护设置',()=>{
  assert.deepEqual(viewAngles({yaw:'-89.4',pitch:30}),{yaw:-89.4,pitch:30,hfov:100});
  for(const values of [{yaw:181},{pitch:-91},{hfov:NaN},{hfov:0},{yaw:[]}])assert.throws(()=>viewAngles(values));
  assert.throws(()=>parseProtection({panoOpacity:0},{}));
  const settings=parseProtection({panoSize:'80',panoPosition:'65'},{watermarkOpacity:78});
  assert.equal(settings.watermarkOpacity,78);
  assert.equal(settings.panoSize,80);
});
test('基础面优先朝向、重复任务合并、过期任务终止',async()=>{
  const work={id:'1',kind:'panorama',width:8192,image:'a',yaw:90};
  let latest={work,settings:{}};
  const calls=[];
  const run=warmPanoramas(async(w,s,tile)=>{calls.push(tile.face);return true;},()=>latest);
  const job=run(work,{},'fill');
  assert.equal(run(work,{},'fill'),job);
  for(let i=0;i<10&&job.state==='running';i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(job.state,'ready');assert.equal(job.count,6);
  assert.equal(calls[0],'r');assert.equal(new Set(calls).size,6);
  run(work,{},'refresh');
  latest={work:{...work,image:'b'},settings:{}};
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,6);
});

test('全景六面十二条接缝对应同一方向，天空和地面不能纵向镜像',()=>{
  for(const t of [-1,-.7,-.1,.35,.9,1]){
    const edge=(a,b)=>assert.deepEqual(a,b);
    for(const [a,b] of [['f','r'],['r','b'],['b','l'],['l','f']]){
      edge(direction(a,1,t),direction(b,-1,t));
    }
    for(const sign of [-1,1]){
      const face=sign===1?'u':'d';
      edge(direction('f',t,-sign),direction(face,t,sign));
      edge(direction('b',t,-sign),direction(face,-t,-sign));
      edge(direction('r',t,-sign),direction(face,1,-sign*t));
      edge(direction('l',t,-sign),direction(face,-1,sign*t));
    }
  }
});

test('损坏的基础面不能计入完成数，可重新生成，水印变化不复用旧缓存',async()=>{
  const folder=await mkdtemp(path.join(tmpdir(),'base-tiles-'));
  const source=await sharp({create:{width:128,height:64,channels:3,background:'navy'}}).webp().toBuffer();
  const tile=panoramaTiles(folder,async()=>source,{info:async()=>({fingerprint:'demo'})});
  const work={image:'/uploads/a.webp',width:8192,id:'a'},params={face:'f',level:1,x:0,y:0};
  const options={watermark:'on',panoOpacity:55};
  const first=await tile(work,options,params);
  const check={...params,check:true};
  assert.deepEqual(await tile(work,options,check),first);
  assert.equal(await tile(work,{...options,panoOpacity:50},check),null);
  const file=(await readdir(folder)).find(name=>name.endsWith('.webp'));
  await writeFile(path.join(folder,file),first.subarray(0,40));
  assert.equal(await tile(work,options,check),null);
  assert.deepEqual(await tile(work,options,params),first);
});

test('全景调度只在六面纹理就绪后发出高清请求，视角改变、切图和关闭均取消旧请求',async()=>{
  assert.match(panoramaRenderer(),/renderer.scheduleTiles = initialConfig.scheduleTiles/);
  const life=new AbortController(),ongoing=[];
  const read=(url,signal)=>{
    const job=Promise.withResolvers();
    ongoing.push({signal,url,...job});
    signal.addEventListener('abort',()=>job.reject(Error('cancelled')));
    return job.promise;
  };
  const fail=()=>assert.fail('取消不应被当作加载失败');
  const stream=tileStream({signal:life.signal,read,onBaseError:fail,onDetailError:fail});
  const base=[...'fbrlud'].map(side=>({path:side,level:1}));
  const hd=Array.from({length:5},(_,n)=>({path:'detail'+n,level:2}));
  const render=(nodes=hd)=>stream.schedule([...base,...nodes],node=>node.textureLoaded=2);
  render();
  assert.equal(ongoing.length,6);
  for(const task of ongoing.slice(1))task.resolve({});
  await Promise.resolve();render();
  assert.equal(stream.ready,false);
  assert.equal(ongoing.length,6);
  ongoing[0].resolve({});await Promise.resolve();render();
  assert.ok(stream.ready);
  assert.equal(ongoing.length,9);
  render(hd.slice(3));
  assert.ok(ongoing.slice(6,9).every(task=>task.signal.aborted));
  stream.pause(true);render();
  assert.ok(ongoing.slice(6).every(task=>task.signal.aborted));
  stream.pause(false);render();
  assert.ok(!ongoing.at(-1).signal.aborted);
  life.abort();render();
  assert.ok(ongoing.at(-1).signal.aborted);
});
test('全景元数据与切片仅对短暂错误重试，取消及撤回发布后不重试',async t=>{
  let count=0,status=503;
  t.mock.method(globalThis,'fetch',async()=>{count++;return new Response('ok',{status});});
  const controller=new AbortController(),read=()=>readMedia('/test',controller.signal,r=>r.text());
  await assert.rejects(read(),/503/);assert.equal(count,2);
  status=404;await assert.rejects(read(),/404/);assert.equal(count,3);
  controller.abort();await assert.rejects(read());assert.equal(count,3);
});

test('排队时关闭的全景不会再解码源图，仍有访客时保留共享任务',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'panorama-cancel-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const source=await sharp({create:{width:128,height:64,channels:3,background:'teal'}}).webp().toBuffer();
  let decodes=0,checks=0;
  const tile=panoramaTiles(dir,async()=>{decodes++;return source;},{info:async()=>({fingerprint:'stable'})});
  const work={id:'view',width:4096,image:'/uploads/view.webp'};
  const options={level:2,x:0,y:0,face:'b'};
  const cancelled=await tile(work,{}, {...options,needed:()=>++checks===1});
  assert.equal(cancelled,null);
  assert.equal(decodes,0);
  const [a,b]=await Promise.all([tile(work,{},options),tile(work,{},options)]);
  assert.equal(decodes,1);
  assert.ok(a.length);assert.deepEqual(a,b);
});

test('六面缓存限三幅，版本变化、撤回、异常包与退出均不复用旧画面',async()=>{
  const face=await sharp({create:{width:64,height:64,channels:3,background:'pink'}}).webp().toBuffer();
  const bytes=Buffer.concat(Array(6).fill(face));
  const buffer=Uint8Array.from(bytes).buffer;
  assert.throws(()=>unpackBases('a',buffer.slice(0,-1)),/不完整/);
  assert.throws(()=>unpackBases('a',Uint8Array.from([...bytes,0]).buffer),/数量不符/);
  const requests=[];
  const cache=baseCache(async(url,signal,parse)=>{
    requests.push(url);
    if(url.endsWith('withdrawn'))throw Object.assign(Error('withdrawn'),{status:404});
    if(url.endsWith('slow'))return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('cancel'))));
    return parse(new Response(bytes));
  });
  const controller=new AbortController();
  const get=(id,rev='1')=>cache.get(id,rev,controller.signal);
  const a=await get('a');
  assert.equal(a.size,6);
  await get('b');await get('c');
  assert.equal(await get('a'),a);
  assert.equal(requests.length,3);
  await get('d');await get('b');
  assert.equal(requests.length,5);
  assert.notEqual(await get('a','2'),a);
  await assert.rejects(get('a','withdrawn'),/withdrawn/);
  const late=get('a','slow');
  cache.stopExcept('b');
  assert.equal((await late).size,0);
  const b=await get('b');
  cache.clear();
  assert.notEqual(await get('b'),b);
});

test('关于页只显示一次邮箱与小红书，作品咨询能定位邮箱，其他页面保留页脚联系入口',()=>{
  const settings={email:'photo+art@example.com',xiaohongshuUrl:'https://www.xiaohongshu.com/user/profile/example'};
  const about=renderPublicPage('about',settings);
  assert.equal(about.match(/href="mailto:/g)?.length,1);
  assert.match(about,/id="licensing-email" href="mailto:photo\+art@example.com"><span>photo\+art@example.com<\/span>/);
  assert.match(about,/id="copy-email" aria-label="复制邮箱地址"/);
  assert.doesNotMatch(renderPublicPage('about',{}),/id="copy-email"/);
  assert.equal(about.match(/小红书 ↗/g)?.length,1);
  assert.ok(about.includes(`href="${settings.xiaohongshuUrl}" target="_blank" rel="noopener noreferrer"`));
  assert.doesNotMatch(about.match(/<section id="contacts"[\s\S]*?<\/section>/)[0],/微信|视觉中国|图虫/);
  assert.match(renderPublicPage('home',settings),/联系邮箱 ↗[\s\S]*小红书 ↗/);
  assert.doesNotMatch(renderPublicPage('about',{wechat:'摄影'}),/mailto:|欢迎来信/);
});

test('小红书仅唤起本站配置的官方主页，安卓 Chrome 附网页回退地址',()=>{
  const id='0123456789abcdef01234567';
  const href='https://www.xiaohongshu.com/user/profile/'+id;
  assert.equal(profileAppLink(href,'iPhone Safari'),'xhsdiscover://user/'+id);
  assert.equal(profileAppLink(href+'/?source=web','Android MiuiBrowser Chrome/108'),'xhsdiscover://user/'+id);
  assert.equal(profileAppLink(href,'Android Chrome/131 Mobile'),
    'intent://user/'+id+'#Intent;scheme=xhsdiscover;package=com.xingin.xhs;S.browser_fallback_url='+encodeURIComponent(href)+';end');
  for (const ua of ['Windows Chrome/135','iPhone MicroMessenger','Android; wv) Chrome/131','iPad QQ/8','iPhone XiaoHongShu']) {
    assert.equal(profileAppLink(href,ua),undefined);
  }
  for (const url of [href+'/note',href+'xyz',href.replace('.com','.com.example.org'),href.replace('https:','http:')]) {
    assert.equal(profileAppLink(url,'iPhone'),undefined);
  }
});
