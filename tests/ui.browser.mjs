// Optional browser suite: node --test tests/ui.browser.mjs
// Requires Playwright on NODE_PATH (or installed locally) and Chrome.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { openPortfolio } from '../lib/database.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const password = randomUUID();
const port = 45000 + Math.floor(Math.random()*10000);
const base = 'http://127.0.0.1:'+port;

async function fixture(dir) {
  await mkdir(path.join(dir,'uploads'));
  const works = [];
  for (let n=0; n<11; n++) {
    const id=randomUUID(), pano=n>=8, width=pano?8192:600, height=pano?width/2:400;
    const file = id+'.webp';
    await sharp({create:{width,height,channels:3,background:{r:n*22,g:80,b:95}}})
      .webp().toFile(path.join(dir,'uploads',file));
    works.push({id,panoramaMode:n===8?'tiles':'auto',kind:pano?'panorama':'photo',title:'影像 '+n,category:['山川湖海','云海雾景','朝霞晚霞','星空银河','城市建筑'][n%5],
      location:n%2?'青海':'川西',seriesId:n%2||n===10?'':'travel',year:'2025',status:'published',
      width,height,image:'/uploads/'+file,preview:'/uploads/'+file,description:'旅行'});
  }
  const repo=openPortfolio(dir);
  try {
    repo.save({...repo.load(),works,series:[{id:'travel',title:'川西',description:'',status:'published'}]});
  } finally { repo.close(); }
}

async function panel(p,name) {
  if (!await p.isVisible('#studio-tabs')) await p.click('#studio-menu');
  await p.click('[data-tab="'+name+'-panel"]');
  await p.waitForSelector('#'+name+'-panel');
}
async function focusVisible(p, selector) {
  await p.focus(selector);
  await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const visible=await p.locator(selector).first().evaluate(e=>{
    const box=e.getBoundingClientRect();
    return [.15,.5,.85].every(k=>e.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height*k)));
  });
  assert.ok(visible,selector+' should not be behind the footer');
}
async function checkHitArea(p,selector) {
  const box=await p.locator(selector).first().boundingBox();
  assert.ok(box && box.width>=44 && box.height>=44,selector+' touch target: '+JSON.stringify(box));
}
async function checkNotice(p,selector) {
  await p.waitForFunction(s=>document.querySelector(s)?.textContent.includes('请稍后重试'),selector);
  const visible=await p.locator(selector).evaluate(e=>{
    const r=e.getBoundingClientRect();
    return r.top>=0 && r.bottom<=innerHeight && e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  });
  assert.ok(visible,selector+' must be visible without scrolling');
}
async function queueFiles(p,n) {
  const buffer=await sharp({create:{width:120,height:80,channels:3,background:'navy'}}).jpeg().toBuffer();
  await p.setInputFiles('#photo-input',Array.from({length:n},(_,i)=>({
    name:'travel-photo-'+i+'.jpg',mimeType:'image/jpeg',buffer
  })));
  await p.waitForSelector('#start-upload:enabled');
  assert.equal(await p.locator('.queue-toggle').count(),n);
}
test('前后台浏览器回归（临时库）',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'portfolio-browser-'));
  let server,browser;
  t.after(async()=>{
    await browser?.close();
    if(server && server.exitCode===null && !server.signalCode){
      const exited=once(server,'exit'); server.kill(); await exited;
    }
    await rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  await fixture(dir);
  server=spawn(process.execPath,['server.mjs'],{
    cwd:path.resolve(import.meta.dirname,'..'),windowsHide:true,
    env:{...process.env,DATA_DIR:dir,HOST:'127.0.0.1',PORT:String(port),STORAGE_PROVIDER:'local',
      ADMIN_PASSWORD:password,BACKUP_DIR:'',PUBLIC_BASE_URL:'',TRUST_PROXY:''},
    stdio:['ignore','pipe','inherit']
  });
  await once(server.stdout,'data',{signal:AbortSignal.timeout(15000)});
  browser=await chromium.launch({channel:'chrome',headless:true});
  const errors=[];
  async function page(width,height) {
    const p=await browser.newPage({viewport:{width,height},hasTouch:width<1000,isMobile:width<1000,locale:'zh-CN'});
    p.setDefaultTimeout(7000);
    p.on('pageerror',error=>errors.push(error.message));
    return p;
  }
  await t.test('真实分级全景等待首帧，窗口全屏回退、退出、缺图重试和普通模式',async()=>{
    const p=await page(390,844);
    await p.addInitScript(()=>{Element.prototype.requestFullscreen=()=>Promise.reject(Error('unsupported'));});
    let release;
    const wait=new Promise(resolve=>{release=resolve;});
    const tiles='**/panorama/*/*/*/*/*.webp';
    const pack='**/panorama/*/base?*';
    await p.route(pack,r=>r.fulfill({status:503}));
    await p.route(tiles,async r=>{await wait;await r.continue();});
    await p.goto(base+'/panoramas');
    await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
    await p.locator('.pano-card').first().click();
    await p.waitForSelector('.panorama-player canvas');
    assert.ok(await p.isVisible('.pano-poster'));
    assert.ok(await p.isVisible('.pano-status'));
    release();
    await p.waitForSelector('.pano-controls button:first-child:enabled',{timeout:12000});
    assert.ok(!await p.isVisible('.pano-poster'));
    await p.click('#pano-fullscreen');
    await p.waitForSelector('#viewer-stage.window-full');
    assert.equal(await p.innerText('#pano-fullscreen'),'退出全屏');
    assert.equal(Math.round((await p.locator('#viewer-stage').boundingBox()).height),844);
    await p.keyboard.press('Escape');
    assert.ok(await p.isVisible('#viewer-dialog'));
    assert.equal(await p.innerText('#pano-fullscreen'),'全屏');
    await p.unroute(tiles);
    await p.route(tiles,r=>r.fulfill({status:503}));
    await p.click('#viewer-next');
    await p.waitForFunction(()=>document.querySelector('#viewer-position').textContent==='2 / 3');
    await p.waitForSelector('.pano-controls button:first-child:enabled');
    assert.ok(!await p.isVisible('.pano-poster'));
    assert.match(await p.innerText('.pano-status'),/普通模式/);
    await p.unroute(pack);await p.unroute(tiles);
    await p.getByRole('button',{name:'恢复高清'}).click();
    await p.waitForSelector('.pano-controls button:first-child:enabled');
    assert.ok(!await p.isVisible('.pano-status'));
    await p.click('#viewer-previous');
    await p.waitForFunction(()=>document.querySelector('#viewer-position').textContent==='1 / 3');
    await p.waitForSelector('.pano-controls button:first-child:enabled');
    await p.click('#close-viewer');
    await p.close();
  });
  await t.test('8K 六面全部到齐才可交互，高清阻塞时快速旋转不露底，切换自动重试',async()=>{
    const p=await page(1280,720);
    const back=Promise.withResolvers(),detail=Promise.withResolvers();
    const faces=new Set();
    let details=0,attempts=0;
    try{
      // Deliberately corrupt the combined response to exercise individual repair.
      await p.route('**/panorama/*/base?*',r=>r.fulfill({status:200,body:'invalid'}));
      await p.route('**/panorama/*/*/*/*/*.webp',async route=>{
        const [,level,face]=route.request().url().match(/panorama\/[^/]+\/(\d+)\/(\w)\//);
        if(level==='1'){
          faces.add(face);
          if(face==='b')await back.promise;
        }else{
          details++;
          await detail.promise;
        }
        await route.continue().catch(()=>{});
      });
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().click();
      await p.waitForFunction(()=>performance.getEntriesByType('resource').filter(e=>/\/panorama\/[^/]+\/1\//.test(e.name)).length>=5);
      assert.equal(faces.size,6);
      assert.equal(details,0);
      assert.ok(await p.isVisible('.pano-poster'));
      assert.ok(await p.isDisabled('.pano-controls button:first-child'));
      const high=p.waitForRequest(r=>r.url().includes('/panorama/') && r.url().includes('/2/'));
      back.resolve();
      await p.waitForSelector('.pano-controls button:first-child:enabled');
      await high;
      const box=await p.locator('.panorama-player canvas').boundingBox();
      const drag=async(x,y,x2,y2)=>{
        await p.mouse.move(box.x+x*box.width,box.y+y*box.height);
        await p.mouse.down();await p.mouse.move(box.x+x2*box.width,box.y+y2*box.height,{steps:4});
        await p.mouse.up();
        const clip={x:box.x+box.width*.15,y:box.y+box.height*.2,width:box.width*.7,height:box.height*.6};
        const sample=await sharp(await p.screenshot({clip})).resize(48,24).removeAlpha().raw().toBuffer();
        let black=0;
        for(let i=0;i<sample.length;i+=3)if(sample[i]+sample[i+1]+sample[i+2]<35)black++;
        assert.equal(black,0,'完整基础层不能露出黑色背景');
      };
      await drag(.86,.5,.09,.5);await drag(.86,.5,.09,.5);
      await drag(.5,.85,.5,.1);await drag(.5,.1,.5,.85);
      await p.route('**/api/work/**',r=>++attempts===1?r.fulfill({status:503}):r.continue());
      await p.click('#viewer-next');
      await p.waitForFunction(()=>document.querySelector('#viewer-position').textContent==='2 / 3');
      assert.equal(attempts,2);
      assert.ok(!await p.isVisible('#viewer-error'));
      await p.waitForSelector('.pano-controls button:first-child:enabled');
      await p.click('#close-viewer');
    }finally{back.resolve();detail.resolve();await p.close();}
  });
  await t.test('相邻全景低优先级预取限于基础面，返回时复用且仍核对发布状态',async()=>{
    const p=await page(844,390);
    const faces=[];
    try{
      p.on('request',r=>{if(r.url().includes('/base?v=')||/\/panorama\/[^/]+\/1\//.test(r.url()))faces.push(r.url());});
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').last().click();
      await p.waitForSelector('.pano-controls button:first-child:enabled');
      await p.waitForFunction(()=>performance.getEntriesByType('resource').filter(e=>e.name.includes('/base?v=')).length===2);
      await p.route('**/api/work/**',route=>route.fulfill({status:404}),{times:1});
      await p.click('#viewer-previous');
      await p.waitForSelector('#viewer-error');
      assert.equal(await p.innerText('#viewer-position'),'3 / 3');
      await p.click('#viewer-retry');
      await p.waitForFunction(()=>document.querySelector('#viewer-position').textContent==='2 / 3');
      await p.waitForSelector('.pano-controls button:first-child:enabled');
      assert.equal(faces.length,2);
    }finally{await p.close();}
  });
  await t.test('三幅 8K 快速往返 21 次，旧请求迟到时只显示最后的高清全景',async()=>{
    const p=await page(1280,720);
    const gate=Promise.withResolvers(), errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    try{
      await p.route('**/panorama/*/base?*',async route=>{
        await gate.promise;
        await route.continue().catch(()=>{});
      });
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().click();
      await p.waitForSelector('#viewer-next:enabled');
      for(let i=0;i<21;i++){
        await p.click(i%4<2?'#viewer-next':'#viewer-previous');
        await p.waitForFunction(n=>document.querySelector('#viewer-position').textContent===n+' / 3',[2,3,2,1][i%4]);
      }
      gate.resolve();
      await p.waitForSelector('.pano-controls button:first-child:enabled',{timeout:12000});
      assert.equal(await p.innerText('#viewer-title'),'影像 9');
      assert.equal(await p.locator('.panorama-player canvas').count(),1);
      assert.ok(!await p.isVisible('.pano-status') && !await p.isVisible('#viewer-error'));
      await p.click('#close-viewer');
      assert.deepEqual(errors,[]);
    }finally{gate.resolve();await p.close();}
  });
  await t.test('慢网超时自动降级，作品撤回后重试不再使用预览或旧切片',async()=>{
    const p=await page(390,844);
    const gate=Promise.withResolvers();
    try{
      const hold=async route=>{await gate.promise;await route.abort().catch(()=>{});};
      await p.route('**/panorama/*/base?*',hold);
      await p.route('**/panorama/*/1/*/0/0.webp',hold);
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.waitForFunction(()=>document.querySelector('.pano-card img')?.naturalWidth);
      await p.locator('.pano-card').first().click();
      const restore=p.getByRole('button',{name:'恢复高清'});
      await restore.waitFor({timeout:13500});
      assert.ok(await p.isEnabled('.pano-controls button:first-child'));
      await p.route('**/api/panorama/*',r=>r.fulfill({status:404}));
      await restore.click();
      await p.getByText('作品已变更或不可用').waitFor();
      assert.ok(!await p.isVisible('.pano-poster'));
      assert.equal(await p.locator('.panorama-player canvas').count(),0);
    }finally{gate.resolve();await p.close();}
  });
  await t.test('单面故障自动转普通模式，恢复高清时仅补缺面',async()=>{
    const p=await page(390,844);
    const requests=[];
    let broken=true;
    try{
      await p.route('**/panorama/*/base?*',route=>route.fulfill({status:503}));
      await p.route('**/panorama/*/1/*/0/0.webp',route=>{
        const side=route.request().url().split('/').at(-3);
        requests.push(side);
        return broken && side==='b'?route.fulfill({status:503}):route.continue();
      });
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().click();
      const restore=p.getByRole('button',{name:'恢复高清'});
      await restore.waitFor();
      assert.equal(requests.sort().join(''),'bbdflru');
      broken=false;
      await restore.click();
      await p.waitForSelector('.pano-controls button:first-child:enabled');
      assert.ok(!await p.isVisible('.pano-status'));
      assert.equal(requests.join(''),'bbdflrub');
    }finally{await p.close();}
  });
  await t.test('鼠标拖动放大照片不误触适应，松开后仍能单击退出',async()=>{
    for(const [width,height] of [[320,568],[390,844],[1280,720]]){
      const p=await page(width,height);
      try{
        await p.goto(base+'/works');
        await p.waitForSelector('.photo-open');
        await p.locator('.photo-card').first().click();
        const stage=p.locator('#viewer-stage');
        await p.waitForFunction(()=>document.querySelector('#viewer-stage > img:not(.photo-poster)')?.naturalWidth);
        await p.click('#photo-zoom');
        const box=await stage.boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2;
        const offset=()=>stage.evaluate(e=>[e.scrollLeft,e.scrollTop]);
        const before=await offset();
        await p.mouse.move(x,y);await p.mouse.down();
        await p.mouse.move(x-70,y-70,{steps:5});await p.mouse.up();
        assert.equal(await p.getAttribute('#photo-zoom','aria-pressed'),'true');
        assert.ok((await offset()).some((v,i)=>v>before[i]+30));
        await p.mouse.click(x,y);
        assert.equal(await p.getAttribute('#photo-zoom','aria-pressed'),'false');
        assert.ok(!await p.isVisible('#viewer-dialog.immersive'));
      }finally{await p.close();}
    }
  });
  await t.test('首屏预留工具栏，分类溢出提示，照片复用缩略图并按真实比例缩放',async()=>{
    const p=await page(390,844);
    const site=Promise.withResolvers(),photo=Promise.withResolvers();
    try{
      await p.route('**/api/site',async r=>{await site.promise;await r.continue();});
      await p.goto(base+'/works',{waitUntil:'domcontentloaded'});
      const top=async()=>(await p.locator('.photo-card').first().boundingBox()).y;
      const before=await top();
      site.resolve();
      await p.waitForSelector('.photo-open');
      await p.waitForSelector('#filters.more-right');
      assert.ok(Math.abs(await top()-before)<2,'首张照片不应在初始化后下移');
      await p.waitForFunction(()=>document.querySelector('.photo-card img').naturalWidth>0);
      await p.route('**/media/*/image.jpg*',async r=>{await photo.promise;await r.continue().catch(()=>{});});
      await p.locator('.photo-card').first().click();
      assert.ok(await p.isVisible('.photo-poster'));
      photo.resolve();
      await p.waitForSelector('.photo-poster',{state:'detached'});
      await p.click('#photo-zoom');
      await p.waitForFunction(()=>{
        const stage=document.querySelector('#viewer-stage'),img=stage.querySelector('img');
        return stage.scrollWidth>stage.clientWidth && stage.scrollHeight===stage.clientHeight &&
          Math.abs(img.clientWidth/img.clientHeight-1.5)<.01;
      });
    }finally{site.resolve();photo.resolve();await p.close();}
  });
  await t.test('入口顺序、失败重试、单次请求、缩放与全景键盘隔离',async()=>{
    const p=await page(390,844);
    await p.goto(base+'/works');
    await p.waitForSelector('.photo-open');
    let calls=0;
    p.on('request',req=>{if(req.url().includes('/api/work/'))calls++;});
    await p.route('**/api/work/**',r=>r.fulfill({status:503}),{times:1});
    await p.locator('.photo-card').first().click();
    await p.click('#viewer-retry');
    await p.waitForSelector('#viewer-next:enabled');
    assert.equal(await p.innerText('#viewer-position'),'1 / 8');
    await p.click('#photo-zoom');
    assert.ok(await p.isVisible('#viewer-stage.photo-zoomed'));
    await p.click('#photo-zoom');
    await p.keyboard.press('ArrowRight');
    await p.waitForFunction(()=>document.querySelector('#viewer-position').textContent==='2 / 8');
    assert.equal(await p.innerText('#viewer-title'),'影像 1');
    assert.ok(await p.locator('#viewer-stage img').evaluate(img=>img.naturalWidth>0 && !!img.currentSrc));
    assert.equal(calls,3);
    await p.route('**/api/work/**',r=>r.abort(),{times:1});
    await p.click('#viewer-next');
    await p.waitForSelector('#viewer-error');
    assert.equal(await p.innerText('#viewer-title'),'影像 1');
    await p.click('#viewer-retry');
    await p.waitForFunction(()=>document.querySelector('#viewer-position').textContent==='3 / 8');
    await p.setViewportSize({width:844,height:390});
    await p.waitForSelector('#viewer-info-panel',{state:'hidden'});
    assert.ok((await p.locator('#viewer-stage').boundingBox()).height>=300);
    await p.tap('#viewer-stage');
    await p.waitForSelector('.immersive');
    assert.ok(await p.isVisible('#close-viewer'));
    await p.tap('#viewer-stage');
    await p.click('#close-viewer');
    await p.route('**/api/work/**',async route=>{
      const response=await route.fetch();
      await new Promise(resolve=>setTimeout(resolve,160));
      await route.fulfill({response});
    },{times:1});
    await p.locator('.photo-card').first().click();
    await p.click('#close-viewer');
    await p.locator('.photo-card').nth(1).click();
    await p.waitForFunction(()=>document.querySelector('#viewer-position').textContent==='2 / 8');
    await p.waitForTimeout(220);
    assert.equal(await p.innerText('#viewer-position'),'2 / 8');
    await p.goto(base+'/series/travel');
    await p.waitForSelector('.photo-open');
    await p.locator('.photo-card').first().click();
    await p.waitForSelector('#viewer-next:enabled');
    assert.equal(await p.innerText('#viewer-position'),'1 / 4');
    await p.goto(base+'/panoramas');
    await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
    await p.locator('.pano-card').first().click();
    await p.waitForSelector('#viewer-next:enabled');
    await p.focus('.panorama-player');
    const before=calls;
    await p.keyboard.press('ArrowRight');
    await p.evaluate(()=>new Promise(r=>requestAnimationFrame(r)));
    assert.equal(calls,before);
    await p.keyboard.press('Escape');
    await p.waitForSelector('#viewer-dialog',{state:'hidden'});
    assert.ok(await p.locator('.pano-card').first().evaluate(el=>el===document.activeElement));
    await p.close();
  });
  await t.test('搜索失败禁用旧分页，重试及追加失败不跳页，快速换条件不混入旧卡片',async()=>{
    const p=await page(390,844);
    await p.goto(base+'/works');
    await p.waitForSelector('.photo-open');
    const search=async text=>{
      await p.fill('#search-query',text);
      await p.press('#search-query','Enter');
    };
    await p.route('**/api/library?*',r=>r.fulfill({status:503}),{times:1});
    await search('影像');
    await p.waitForSelector('#gallery button');
    assert.equal(await p.locator('.photo-card').count(),0);
    assert.ok(!await p.isVisible('#gallery-pagination'));
    assert.ok(await p.isDisabled('#load-more'));
    assert.equal(await p.innerText('#photo-count'),'');
    await p.click('#gallery button');
    await p.waitForSelector('#load-more:enabled');
    assert.equal(await p.locator('.photo-card').count(),6);
    await p.route('**/api/library?*',r=>r.abort(),{times:1});
    await p.click('#load-more');
    await p.waitForSelector('#load-more:enabled');
    assert.equal(await p.locator('.photo-card').count(),6);
    await p.click('#load-more');
    await p.waitForFunction(()=>document.querySelectorAll('.photo-card').length===8);
    assert.equal(new Set(await p.locator('.photo-card h3').allTextContents()).size,8);
    assert.match(await p.innerText('#gallery-progress'),/8 .*8 幅.*全部显示/);
    const gate=Promise.withResolvers();
    await p.route('**/api/library?*',async r=>{
      await gate.promise;
      await r.continue();
    },{times:1});
    await search('青海');
    await p.waitForSelector('#gallery[aria-busy=true]');
    assert.equal(await p.locator('.photo-card').count(),0);
    await search('川西');
    await p.waitForSelector('.photo-open');
    gate.resolve();
    assert.deepEqual(await p.locator('.photo-card h3').allTextContents(),['影像 0','影像 2','影像 4','影像 6']);
    await p.locator('.photo-card').first().click();
    await p.waitForSelector('#viewer-next:enabled');
    assert.equal(await p.innerText('#viewer-position'),'1 / 4');
    let requests=0;
    const next=Promise.withResolvers();
    await p.route('**/api/work/**',async route=>{
      requests++;
      await next.promise;
      await route.continue();
    });
    await p.keyboard.press('ArrowRight');
    await p.keyboard.press('ArrowRight');
    next.resolve();
    await p.waitForFunction(()=>document.querySelector('#viewer-position').textContent==='2 / 4');
    assert.equal(requests,1);
    await p.close();
  });
  await t.test('分页直达、越界返回、筛选保留与作品详情触控',async()=>{
    const p=await page(390,844);
    await p.goto(base+'/works?page=2&q=2025');
    await p.waitForSelector('#gallery-pagination a');
    assert.equal(await p.innerText('#gallery-progress'),'第 7–8 幅 / 共 8 幅');
    assert.equal(await p.locator('.photo-card').count(),2);
    assert.ok(!await p.isVisible('#load-more'));
    await p.click('#gallery-pagination a');
    await p.waitForSelector('.photo-open');
    assert.equal(await p.inputValue('#search-query'),'2025');
    await p.click('#load-more');
    await p.waitForFunction(()=>document.querySelectorAll('.photo-card').length===8);
    const detail=await p.locator('.photo-card').last().getAttribute('href');
    await p.goto(base+detail);
    for(const selector of ['.detail-toolbar a','#detail-share','.work-neighbors a'])await checkHitArea(p,selector);
    await p.goBack();
    await p.waitForFunction(()=>document.querySelectorAll('.photo-card').length===8);
    await p.goto(base+'/about');
    await checkHitArea(p,'.page-breadcrumb a');
    await p.goto(base+'/panoramas?page=99');
    await p.waitForSelector('#pano-pagination a');
    assert.equal(await p.innerText('#pano-pagination a'),'返回第一页');
    await p.click('#pano-pagination a');
    await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
    assert.equal(await p.locator('.pano-card').count(),3);
    await p.close();
  });
  await t.test('系列中照片和全景独立重试，不重置另一栏',async()=>{
    const p=await page(390,844);
    await p.route('**/api/library?kind=panorama*',r=>r.fulfill({status:503}),{times:1});
    await p.goto(base+'/series/travel');
    await p.waitForSelector('#pano-gallery button');
    await p.waitForSelector('.photo-open');
    const first=await p.locator('.photo-card').first().elementHandle();
    await p.click('#pano-gallery button');
    await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
    assert.ok(await first.evaluate(el=>el.isConnected));
    await p.close();
  });
  await t.test('减少动态效果时停止轮播，分享和大图依次关闭',async()=>{
    const p=await page(390,844);
    await p.emulateMedia({reducedMotion:'reduce'});
    await p.goto(base+'/');
    await p.waitForSelector('#hero-toggle[aria-label="播放轮播"]');
    assert.equal(await p.locator('#hero-image img').first().evaluate(img=>getComputedStyle(img).transitionDuration),'0s');
    await p.click('#hero-caption');
    await p.waitForSelector('#viewer-next:enabled');
    await p.click('#share-work');
    await p.waitForSelector('#share-dialog[open]');
    await p.keyboard.press('Escape');
    await p.waitForSelector('#share-dialog',{state:'hidden'});
    assert.ok(await p.isVisible('#viewer-dialog'));
    await p.keyboard.press('Escape');
    await p.waitForSelector('#viewer-dialog',{state:'hidden'});
    await p.close();
  });
  await t.test('服务器备份计划只需填写一个保留份数，分区用量与实际副本状态可见',async()=>{
    const p=await page(390,844);
    try{
      await p.goto(base+'/admin');
      await p.fill('#login-password',password);await p.click('#login-button');
      await p.waitForSelector('#dashboard');await panel(p,'storage');
      await p.waitForSelector('#auto-backup-form [name=keep]:enabled');
      assert.ok(!await p.isVisible('#auto-backup-form [name=keepLocal]'));
      await p.fill('#auto-backup-form [name=keep]','5');
      const save=p.waitForRequest(r=>r.method()==='PUT' && r.url().endsWith('/api/admin/backups'));
      await p.click('#auto-backup-form button');
      assert.equal((await save).postDataJSON().keepLocal,5);
      await p.getByText('备份计划已保存。').waitFor();
      await p.click('#run-auto-backup');
      await p.waitForSelector('#backup-history a',{timeout:15000});
      assert.match(await p.innerText('#backup-destination'),/所在分区可用.*总容量/);
      assert.match(await p.innerText('#backup-health'),/服务器留存\s*1 份/);
    }finally{await p.close();}
  });
  await t.test('小屏操作名称、零结果、分组编辑、上传帮助和满额精选替换',async()=>{
    const p=await page(320,720);
    await p.goto(base+'/admin');
    await p.fill('#login-password',password);await p.click('#login-button');
    await p.waitForSelector('#dashboard');await panel(p,'work');
    await p.click('#filter-toggle');
    await p.fill('#work-search','不存在的标题');
    await p.waitForSelector('#select-filtered:disabled');
    await p.click('#reset-query');
    assert.equal(await p.getByRole('button',{name:'编辑 影像 0',exact:true}).count(),1);
    await p.click('#select-filtered');await p.click('#batch-edit');await p.click('#row-editor summary');
    assert.equal(await p.locator('.batch-row').count(),6);
    const title=p.locator('.batch-row>input').first();
    await title.fill('改过的标题');
    await p.locator('.batch-row').last().scrollIntoViewIfNeeded();
    await p.selectOption('.row-tools select','6');
    const firstVisible=()=>p.evaluate(()=>{
      const bounds=s=>document.querySelector(s).getBoundingClientRect();
      return bounds('.batch-row>input').top>=bounds('.row-tools').bottom-1 &&
        bounds('.batch-row>input').bottom<=bounds('#batch-dialog .dialog-actions').top;
    });
    await p.waitForFunction(()=>document.querySelector('.batch-row>input').getBoundingClientRect().top>=
      document.querySelector('.row-tools').getBoundingClientRect().bottom-1);
    assert.ok(await firstVisible());
    assert.equal(await p.locator('.batch-row').count(),5);
    await p.locator('.batch-row .metadata-row input').first().fill('第二组资料');
    await p.click('.row-tools button');
    assert.equal(await p.locator('.batch-row').count(),2);
    assert.equal(await title.inputValue(),'改过的标题');
    await p.fill('.row-tools input','第二组资料');
    assert.equal(await p.locator('.batch-row').count(),1);
    await p.press('.row-tools input','Enter');
    assert.ok(await p.isVisible('#batch-dialog'));
    // Escape in a native search field clears its query before dismissing a dialog.
    await p.keyboard.press('Escape');
    assert.equal(await p.inputValue('.row-tools input'),'');
    assert.equal(await p.locator('.batch-row').count(),2);
    let payload;
    await p.route('**/api/works/batch',async r=>{
      payload=r.request().postDataJSON();
      await r.fulfill({status:503,json:{error:'测试失败，保留编辑'}});
    });
    await p.click('#save-batch');
    await p.waitForSelector('#save-batch:enabled');
    assert.deepEqual(Object.values(payload.rows),[{title:'改过的标题'},{location:'第二组资料'}]);
    p.once('dialog',dialog=>dialog.accept());
    await p.click('#batch-dialog .dialog-actions .close-batch');
    await p.waitForSelector('#batch-dialog',{state:'hidden'});
    await p.click('#clear-selection');await p.click('#new-work');
    await p.selectOption('#work-kind','panorama');
    assert.ok(await p.isVisible('#pano-upload-help'));
    assert.ok(!await p.isVisible('#photo-ratio-help'));
    await p.keyboard.press('Escape');await p.click('#new-work');
    assert.ok(await p.isVisible('#photo-ratio-help'));
    await p.keyboard.press('Escape');
    await panel(p,'featured');
    assert.ok(await p.isDisabled('#choose-featured-panorama + .photo-field'));
    assert.match(await p.innerText('#choose-featured-panorama + .photo-field'),/已选全部/);
    assert.ok(await p.isDisabled('#choose-featured-photo + .photo-field'));
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const row=p.locator('#featured-photos .featured-row').first();
    const first=await row.innerText();
    await row.locator('.replace-slot').click();
    assert.ok(await p.isDisabled('.picker-done'));
    await p.locator('.picker-tile').first().click();await p.click('.picker-done');
    assert.notEqual(await row.innerText(),first);
    await p.click('#reset-featured');
    assert.equal(await row.innerText(),first);
    const hero=p.locator('.hero-editor-heading').first();
    const previous=await hero.innerText();
    await hero.locator('.replace-slot').click();
    await p.locator('.picker-tile').first().click();await p.click('.picker-done');
    assert.notEqual(await hero.innerText(),previous);
    assert.match(await p.innerText('#hero-dirty'),/未保存/);
    await p.close();
  });
  await t.test('手机后台预览并保存全景视角，生成六面，按条件选择并逐张编辑',async()=>{
    const p=await page(320,760);
    await p.goto(base+'/admin');
    await p.fill('#login-password',password);
    await p.click('#login-button');
    await p.waitForSelector('#dashboard');
    await panel(p,'work');
    await p.click('#filter-toggle');
    await p.selectOption('#filter-kind','panorama');
    await p.locator('.admin-card-actions button').first().click();
    await p.click('#work-form .extra-fields summary');
    await p.fill('[name=yaw]','45');
    await p.click('#angle-preview');
    await p.waitForSelector('#angle-apply');
    for(const [width,height] of [[568,320],[320,568],[844,390]]){
      await p.setViewportSize({width,height});
      await p.waitForFunction(()=>{
        const box=s=>document.querySelector(s).getBoundingClientRect();
        return box('#angle-canvas').top>=box('#edit-dialog .dialog-scroll').top-1 &&
          box('#angle-apply').bottom<=box('#edit-dialog .dialog-actions').top+1;
      });
    }
    await p.waitForFunction(()=>{
      const c=document.querySelector('#angle-canvas canvas');
      return c && c.width===c.clientWidth && c.height===c.clientHeight;
    });
    await p.setViewportSize({width:320,height:760});
    await p.click('#angle-apply');
    assert.equal(await p.inputValue('[name=yaw]'),'45');
    await p.click('#rebuild-tiles');
    await p.waitForFunction(()=>document.querySelector('#tile-state').textContent.includes('6 / 6'));
    await p.click('#save-work');
    await p.waitForSelector('#edit-dialog',{state:'hidden'});
    await p.click('#select-filtered');
    await p.click('#batch-edit');
    await p.click('#row-editor summary');
    assert.equal(await p.locator('.batch-row').count(),3);
    await p.locator('.batch-row .metadata-row input').first().fill('雪山与湖泊');
    await p.click('#save-batch');
    await p.waitForSelector('#batch-dialog',{state:'hidden'});
    const data=await p.evaluate(()=>fetch('/api/library?kind=panorama').then(r=>r.json()));
    assert.equal(data.works[0].location,'雪山与湖泊');
    assert.equal(data.works[0].yaw,45);
    assert.equal(data.works[1].location,'青海');
    await p.close();
  });
  await t.test('上传队列比对相似图、逐张覆盖资料与统一设置隔离',async()=>{
    const p=await page(390,844);
    await p.goto(base+'/admin');
    await p.fill('#login-password',password);
    await p.click('#login-button');
    await p.waitForSelector('#dashboard');
    await panel(p,'work');
    await p.click('#new-work');
    const buffer=await sharp(Buffer.from('<svg width="180" height="90"><rect fill="black" width="180" height="90"/><rect fill="white" width="75" height="90"/></svg>')).jpeg().toBuffer();
    await p.setInputFiles('#photo-input',['one.jpg','two.jpg'].map(name=>({name,mimeType:'image/jpeg',buffer})));
    await p.click('#compare-library');
    await p.waitForFunction(()=>document.querySelector('#compare-result').textContent.includes('已比对 2 张'));
    assert.match(await p.innerText('#compare-result'),/发现 1 张可能相似/);
    await p.selectOption('#upload-category','山川湖海');
    await p.click('#queue-compact');
    const row=p.locator('#upload-queue .metadata-row').first();
    await row.locator('input').fill('江南');
    await row.locator('select').first().selectOption('江南园林');
    await row.locator('select').last().selectOption('travel');
    const bodies=[];
    await p.route('**/api/works',r=>{
      bodies.push(r.request().postDataBuffer().toString('utf8'));
      return r.fulfill({status:503,json:{error:'测试上传失败'}});
    });
    await p.click('#start-upload');
    await p.waitForFunction(()=>document.querySelector('#upload-counts').textContent.includes('失败 2'));
    assert.equal(bodies.length,2);
    assert.ok(bodies[0].includes('江南园林')&&bodies[0].includes('travel'));
    assert.ok(bodies[1].includes('山川湖海')&&!bodies[1].includes('江南'));
    await p.close();
  });
  await t.test('暂停续传和重试只处理异常项，恢复显示后才允许提交新照片',async()=>{
    const p=await page(390,844);
    await p.goto(base+'/admin');
    await p.fill('#login-password',password);
    await p.click('#login-button');
    await p.waitForSelector('#dashboard');
    await panel(p,'work');
    await p.click('#new-work');
    await queueFiles(p,2);
    await p.selectOption('#upload-category',{index:1});
    const attempts=[];
    await p.route('**/api/works',route=>{
      attempts.push(route.request().postDataBuffer().toString('latin1').match(/filename="([^"]+)"/)?.[1]);
      return route.fulfill({status:attempts.length===1?401:503,json:{error:'请稍后重试'}});
    });
    await p.click('#start-upload');
    await p.waitForSelector('#queue-issues:visible');
    assert.match(await p.innerText('#upload-counts'),/暂停 2/);
    const buffer=await sharp({create:{width:120,height:80,channels:3,background:'teal'}}).jpeg().toBuffer();
    await p.setInputFiles('#photo-input',{name:'pending.jpg',mimeType:'image/jpeg',buffer});
    await p.waitForSelector('#start-upload:enabled');
    await p.click('#queue-issues');
    await p.getByText('继续上传（2）',{exact:true}).click();
    await p.waitForSelector('#queue-issues:visible');
    assert.equal(await p.locator('.upload-row:visible').count(),2);
    assert.ok(await p.isDisabled('#start-upload'));
    await p.getByText('重试失败项（2）',{exact:true}).click();
    await p.waitForSelector('#queue-issues:visible');
    assert.deepEqual(attempts,[0,0,1,0,1].map(n=>'travel-photo-'+n+'.jpg'));
    assert.ok(!await p.isVisible('#start-upload'));
    await p.click('#queue-issues');
    await p.click('#start-upload');
    await p.waitForSelector('#queue-issues:visible');
    assert.equal(attempts.length,6);
    assert.equal(attempts.at(-1),'pending.jpg');
    await p.close();
  });
  await t.test('手机端封面和系列保存失败时提示可见，随记版本控件可点按',async()=>{
    const p=await page(390,844);
    await p.goto(base+'/admin');
    await p.fill('#login-password',password);
    await p.click('#login-button');
    await p.waitForSelector('#dashboard');
    const fail=route=>route.fulfill({status:503,json:{error:'保存失败，请稍后重试。'}});
    await panel(p,'featured');
    await p.route('**/api/hero',fail);
    await p.click('.hero-editor-save .primary');
    await checkNotice(p,'#hero-message');
    await panel(p,'journal');
    await p.click('#journal-new');
    await checkHitArea(p,'.version-details summary');
    await panel(p,'series');
    await p.fill('#series-form [name=title]','新系列');
    await p.route('**/api/series*',fail);
    await p.click('#series-form .dialog-actions .primary');
    await checkNotice(p,'#series-message');
    assert.equal(await p.inputValue('#series-form [name=title]'),'新系列');
    await p.close();
  });
  for (const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]) {
    await t.test(width+'px · 首图、栏目恢复、表单焦点及批量上传',async()=>{
      const p=await page(width,height);
      try {
        await p.goto(base+'/works');
        await p.waitForSelector('.photo-open');
        assert.ok((await p.locator('.photo-card').first().boundingBox()).y<450);
        await p.goto(base+'/admin');
        await p.fill('#login-password',password);
        await p.click('#login-button');
        await p.waitForSelector('#dashboard');
        if (width<1000) await checkHitArea(p,'.admin-header a:last-child');
        await panel(p,'settings');
        await focusVisible(p,'[name=homeIntro]');
        const failSave=route=>route.fulfill({status:503,json:{error:'保存失败，请稍后重试。'}});
        await p.route('**/api/settings',failSave,{times:1});
        await p.click('#settings-form .settings-save button.primary');
        await checkNotice(p,'#settings-message');
        await panel(p,'work');
        await p.click('#filter-toggle');
        await p.selectOption('#filter-kind','photo');
        await p.fill('#work-search','川西');
        await p.reload();
        await p.waitForSelector('#work-panel');
        assert.equal(await p.inputValue('#filter-kind'),'photo');
        assert.equal(await p.inputValue('#work-search'),'川西');
        assert.equal(await p.locator('#admin-works article').count(),4);
        if(width<1000) await checkHitArea(p,'.usage-link');
        await p.locator('.usage-link').first().click();
        await p.waitForSelector('#work-details');
        await p.keyboard.press('Escape');
        await p.locator('.admin-card-actions button').first().click();
        const workTitle='#work-form [name=title]';
        const original=await p.inputValue(workTitle);
        await p.fill(workTitle,'未保存的标题');
        await p.route('**/api/works/*',failSave,{times:1});
        await p.click('#save-work');
        await checkNotice(p,'#work-message');
        assert.equal(await p.inputValue(workTitle),'未保存的标题');
        await p.fill(workTitle,original);
        await focusVisible(p,'#work-form [name=description]');
        await p.click('#save-work');
        await p.waitForSelector('#edit-dialog',{state:'hidden'});
        await p.locator('#admin-works input[type=checkbox]').first().check();
        await p.click('#batch-edit');
        await p.check('#batch-form [name=changeLocation]');
        await focusVisible(p,'#batch-form [name=location]');
        await p.route('**/api/works/batch',failSave,{times:1});
        await p.click('#batch-form .primary');
        await checkNotice(p,'#batch-message');
        await p.uncheck('#batch-form [name=changeLocation]');
        p.once('dialog',dialog=>dialog.accept());
        await p.keyboard.press('Escape');
        await p.click('#clear-selection');
        await p.click('#new-work');
        const count=width===320?100:width===768?50:width===1440?8:2;
        await queueFiles(p,count);
        await p.click('#jump-queue');
        assert.ok((await p.locator('.upload-row').first().boundingBox()).height<110);
        await p.locator('.queue-toggle').first().click();
        await p.locator('.upload-row input').first().fill('自定标题');
        await focusVisible(p,'.upload-row input');
        await p.locator('.queue-toggle').first().click();
        await p.locator('.queue-toggle').first().click();
        assert.equal(await p.locator('.upload-row input').first().inputValue(),'自定标题');
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth===innerWidth &&
          [...document.querySelectorAll('#upload-dialog,.dialog-scroll')].every(el=>el.scrollWidth<=el.clientWidth+1)));
        if(width===390) {
          await p.selectOption('#upload-category',{index:1});
          const title=p.locator('.upload-row input').first();
          await title.fill('   ');
          await p.locator('.queue-toggle').first().click();
          await p.click('#start-upload');
          assert.ok(await title.isVisible());
          await title.fill('自定标题');
          await p.click('#start-upload');
          await p.waitForSelector('#queue-issues:visible');
          await p.click('#queue-issues');
          assert.equal(await p.locator('.upload-row:visible').count(),1);
          assert.match(await p.innerText('#upload-counts'),/成功 1 · 失败 1/);
          assert.ok(await p.getByText('仍要另存一份',{exact:true}).isVisible());
          await p.click('#queue-issues');
          assert.equal(await p.locator('.upload-row:visible').count(),2);
          const buffer=await sharp({create:{width:120,height:80,channels:3,background:'teal'}}).jpeg().toBuffer();
          await p.setInputFiles('#photo-input',{name:'new.jpg',mimeType:'image/jpeg',buffer});
          await p.waitForSelector('#start-upload:enabled');
          await p.click('#queue-issues');
          assert.equal(await p.locator('.upload-row:visible').count(),1);
          assert.ok(!await p.isVisible('#start-upload'));
          assert.ok(await p.isDisabled('#start-upload'));
          let posts=0;
          await p.route('**/api/works',r=>{posts++;return failSave(r);});
          await p.evaluate(()=>document.querySelector('#upload-form').requestSubmit());
          await p.press('.upload-row:visible input:first-of-type >> nth=0','Enter');
          assert.equal(await p.innerText('#upload-counts'),'共 3 张 · 成功 1 · 失败 1 · 等待 1');
          await p.click('#queue-issues');
          await p.waitForSelector('#start-upload:enabled');
          assert.equal(posts,0);
          await p.click('#start-upload');
          await p.waitForFunction(()=>document.querySelector('#upload-counts').textContent.includes('失败 2'));
          assert.equal(posts,1);
          await p.click('#queue-issues');
          await p.getByText('重试失败项（1）',{exact:true}).click();
          await p.waitForSelector('#queue-issues:visible');
          assert.equal(posts,2);
        }
      } finally {await p.close();}
    });
  }
  assert.deepEqual(errors,[]);
});
