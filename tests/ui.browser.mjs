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
  works[8].hotspotTarget=works[9].id;
  works[8].hotspotYaw=0;works[8].hotspotPitch=0;
  const repo=openPortfolio(dir);
  try {
    const db=repo.load();
    const settings={...db.settings,email:'photos+art@example.com',xiaohongshuUrl:'https://www.xiaohongshu.com/user/profile/0123456789abcdef01234567'};
    repo.save({...db,settings,works,series:[{id:'travel',title:'川西',description:'',status:'published'}]});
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
  async function page(width,height,deviceScaleFactor=1) {
    const p=await browser.newPage({viewport:{width,height},deviceScaleFactor,hasTouch:width<1000,isMobile:width<1000,locale:'zh-CN'});
    p.setDefaultTimeout(7000);
    p.on('pageerror',error=>errors.push(error.message));
    return p;
  }
  await t.test('邮箱复制和写信各自独立，剪贴板不可用时选中地址',async()=>{
    const p=await page(320,568);
    try {
      await p.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
        writeText:async value=>{window.copied=value;}
      }}));
      await p.goto(base+'/works');
      const work=await p.locator('.photo-card').first().getAttribute('href');
      await p.goto(base+'/about?work='+work.split('/').pop()+'#contacts');
      await p.waitForSelector('#licensing-email[href*="subject="]');
      const mail=await p.getAttribute('#licensing-email','href');
      for(const width of [320,375,390,430,1440]){
        await p.setViewportSize({width,height:700});
        for(const selector of ['#licensing-email','#copy-email','[data-xhs-profile]'])await checkHitArea(p,selector);
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      }
      await p.setViewportSize({width:320,height:568});
      await p.tap('#copy-email');
      await p.waitForSelector('#toast:has-text("邮箱地址已复制")');
      assert.equal(await p.evaluate(()=>window.copied),'photos+art@example.com');
      assert.equal(await p.getAttribute('#licensing-email','href'),mail);
      await p.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw new Error('denied')};});
      await p.locator('#copy-email').press('Enter');
      await p.waitForSelector('#toast:has-text("请手动复制邮箱地址")');
      assert.equal(await p.evaluate(()=>getSelection().toString()),'photos+art@example.com');
    } finally { await p.close(); }
  });
  await t.test('手机看图与方形分享封面：触区、间隔、焦点、横屏和按需加载', async()=>{
    const p=await page(402,874);
    try {
      const assets=[];
      p.on('request',req=>{if(/\/(cover\.jpg|poster\.jpg|qr\.svg)$/.test(req.url())) assets.push(req.url());});
      await p.route('**/api/share/*',async r=>{
        const response=await r.fetch();
        await r.fulfill({response,json:{...await response.json(),local:false}});
      });
      await p.goto(base+'/works');
      await p.waitForFunction(()=>document.querySelector('.photo-card')?.onclick);
      assert.equal(await p.locator('#filters').evaluate(e=>e.classList.contains('more-left')),false);
      await p.locator('.photo-card').first().tap();
      await p.waitForSelector('#viewer-next:enabled');
      assert.equal(await p.evaluate(()=>document.activeElement.id==='viewer-info'),false);
      const targets=async selector=>{
        const result=await p.locator(selector).evaluateAll(items=>{
          const bounds=items.map(e=>e.getBoundingClientRect());
          return bounds.every((b,i)=>b.width>=44 && b.height>=44 && b.top>=0 && b.bottom<=innerHeight &&
            b.left>=0 && b.right<=innerWidth &&
            items[i].contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)) &&
            bounds.slice(i+1).every(q=>Math.max(b.left-q.right,q.left-b.right,b.top-q.bottom,q.top-b.bottom)>=7.99));
        });
        assert.ok(result,selector+' '+JSON.stringify(p.viewportSize()));
      };
      for(const [width,height] of [[402,874],[320,568],[375,667],[430,932],[568,320],[667,375],[844,390],[390,844]]){
        await p.setViewportSize({width,height});
        await p.waitForFunction(w=>document.querySelector('#viewer-stage').clientWidth===w,width);
        await targets('.viewer-actions button:visible,.viewer-navigation button:visible,#viewer-page');
        if(width>height)assert.ok(await p.evaluate(()=>document.querySelector('#viewer-page').getBoundingClientRect().right+8<=document.querySelector('#viewer-position').getBoundingClientRect().left));
        if(height>width) await targets('.viewer-rights summary,#viewer-previous,#viewer-next,#viewer-page');
        await p.tap('#share-work');
        await p.waitForSelector('#share-content:visible');
        await p.waitForFunction(()=>document.querySelector('#share-card').naturalWidth===640);
        await targets('#copy-share-link,#save-poster,#system-share:visible,#close-share');
        await p.tap('#close-share');
      }
      assert.ok(assets.length && assets.every(url=>url.endsWith('/cover.jpg')));
      await p.tap('#share-work');
      await p.tap('#share-qr-details summary');
      await p.waitForFunction(()=>document.querySelector('#share-qr').naturalWidth>0);
      await p.tap('[data-share-platform=xhs]');
      await p.waitForFunction(()=>document.querySelector('#share-poster').naturalWidth===1080);
      await p.keyboard.press('Escape');
      await p.waitForSelector('#share-dialog',{state:'hidden'});
      await p.tap('#viewer-info');
      await p.waitForSelector('#viewer-info-panel',{state:'hidden'});
      await p.tap('#viewer-info');
      await p.tap('.viewer-rights summary');
      await p.waitForSelector('#viewer-protection');
      await p.setViewportSize({width:320,height:568});
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().tap();
      await p.waitForSelector('[aria-label="全景选项"]');
      await p.waitForSelector('.panorama-player[data-motion]');
      await targets('.viewer-rights summary,#viewer-previous,#viewer-next,#viewer-page,.pano-controls button:visible');
      await p.tap('.viewer-rights summary');
      await p.waitForSelector('#viewer-protection');
    } finally { await p.close(); }
  });
  await t.test('手机小行星开场、巡游、触摸接管、重播和减少动态效果',async()=>{
    const p=await page(390,844,2);
    try{
      await p.addInitScript(()=>{
        Object.defineProperty(navigator,'hardwareConcurrency',{value:8});
        Object.defineProperty(navigator,'deviceMemory',{value:8});
        Object.defineProperty(navigator,'connection',{value:undefined});
      });
      const open=async()=>{
        await p.goto(base+'/panoramas');
        await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
        await p.locator('.pano-card').first().tap();
        await p.waitForSelector('.panorama-player[data-engine=sphere]');
      };
      await open();
      await p.waitForSelector('[data-motion=intro]');
      assert.equal(await p.locator('.panorama-player canvas').count(),1);
      await p.waitForSelector('[data-motion=tour]',{timeout:15000});
      await p.tap('.panorama-player',{position:{x:90,y:80}});
      await p.waitForSelector('[data-motion=idle]');
      await open();
      await p.waitForSelector('[data-motion=idle]');
      await p.tap('[aria-label=全景选项]');
      await p.getByRole('button',{name:'小行星',exact:true}).tap();
      await p.waitForSelector('[data-motion=planet]');
      await p.getByRole('button',{name:'普通视角',exact:true}).tap();
      await p.getByRole('button',{name:'重播开场'}).tap();
      await p.waitForSelector('[data-motion=intro]');
      await p.tap('.pano-stop');
      await p.waitForSelector('[data-motion=idle]');
      await p.emulateMedia({reducedMotion:'reduce'});
      await p.evaluate(()=>sessionStorage.clear());
      await open();
      await p.waitForSelector('[data-motion=idle]');
      assert.equal(await p.locator('[data-planet]').count(),0);
    }finally{await p.close();}
  });
  await t.test('真实分级全景等待首帧，窗口全屏回退、退出、缺图重试和普通模式',async()=>{
    const p=await page(390,844);
    await p.addInitScript(()=>{Element.prototype.requestFullscreen=()=>Promise.reject(Error('unsupported'));});
    let release;
    const wait=new Promise(resolve=>{release=resolve;});
    const tiles='**/panorama/*/*/*/*/*.webp';
    const pack='**/panorama/*/base?*';
    await p.route(pack,r=>r.fulfill({status:503}));
    await p.route(tiles,async r=>{await wait;await r.continue();});
    await p.goto(base+'/panoramas?viewer=classic');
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
      await p.goto(base+'/panoramas?viewer=classic');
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
      await p.goto(base+'/panoramas?viewer=classic');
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
      await p.goto(base+'/panoramas?viewer=classic');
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
      await p.goto(base+'/panoramas?viewer=classic');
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
      await p.goto(base+'/panoramas?viewer=classic');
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
  await t.test('Photo Sphere Viewer · 8K 真切片、画质、旋转、热点、全屏及连续 30 次场景切换',async()=>{
    const p=await page(1280,720);
    try{
      const requests=[];
      p.on('request',r=>{if(r.url().includes('/hd/'))requests.push(r.url());});
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().click();
      const ready='.panorama-player[data-engine="sphere"]';
      await p.waitForSelector(ready);
      await p.waitForSelector('.pano-controls button:first-child:enabled');
      await p.click('.pano-controls [aria-label="全景选项"]');
      await p.selectOption('.pano-quality','ultra');
      await p.waitForFunction(()=>{const d=document.querySelector('.panorama-player').dataset;return d.level==='8192'&&+d.tiles>0;},null,{timeout:20000});
      assert.ok(requests.some(url=>/\/hd\/\w+\/4\//.test(url)));
      await p.click('.pano-tools button:has-text("自动旋转")');
      await p.waitForSelector('.pano-tools button[aria-pressed=true]');
      await p.mouse.move(860,330);await p.mouse.down();await p.mouse.move(450,315,{steps:8});await p.mouse.up();
      await p.waitForSelector('.pano-tools button:has-text("停止旋转")',{state:'hidden'});
      await p.click('.pano-controls button:has-text("复位")');
      await p.click('.pano-hotspot');
      await p.waitForFunction(()=>document.querySelector('#viewer-position').textContent==='2 / 3');
      await p.waitForSelector(ready);
      await p.waitForSelector('.pano-controls button:first-child:enabled');
      await p.click('[aria-label="全景选项"]');
      await p.click('.pano-tools button:has-text("场景")');
      assert.equal(await p.locator('.pano-scenes button').count(),2);
      await p.locator('.pano-scenes button').first().click();
      await p.waitForFunction(()=>document.querySelector('#viewer-position').textContent==='1 / 3');
      for(let i=0;i<30;i++){
        await p.waitForSelector(ready);
        await p.waitForSelector('.pano-controls button:first-child:enabled');
        await p.click(i%2?'#viewer-previous':'#viewer-next');
        await p.waitForFunction(n=>document.querySelector('#viewer-position').textContent===n+' / 3',i%2?1:2);
      }
      await p.waitForSelector(ready);
      await p.waitForSelector('.pano-controls button:first-child:enabled');
      assert.equal(await p.locator('.panorama-player canvas').count(),1);
      assert.ok(!await p.isVisible('#viewer-error'));
      assert.ok(requests.filter(url=>url.endsWith('base.webp')).length<=3);
      await p.click('#pano-fullscreen');
      await p.waitForFunction(()=>!!document.fullscreenElement||document.querySelector('#viewer-stage').classList.contains('window-full'));
      await p.keyboard.press('Escape');
      await p.click('#close-viewer');
      await p.waitForSelector(ready,{state:'detached'});
    }finally{await p.close();}
  });
  await t.test('高清漫游复用画布和已加载切片，返回保留画质，手机单击可重新显示控件',async()=>{
    const p=await page(390,844);
    const urls=[];
    p.on('request',req=>{if(req.url().includes('/hd/')&&!req.url().endsWith('base.webp'))urls.push(req.url());});
    try{
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().tap();
      const settled=()=>p.waitForFunction(()=>document.querySelector('.pano-detail')?.textContent==='8K');
      await p.waitForSelector('[data-engine=sphere]');
      await p.tap('[aria-label="全景选项"]');
      await p.selectOption('.pano-quality','ultra');
      await settled();
      const initial=new Set(urls.filter(u=>u.includes('/4/')));
      assert.ok(initial.size>0);
      const canvas=await p.locator('.panorama-player canvas').elementHandle();
      const pos=await canvas.boundingBox();
      const tap=()=>p.touchscreen.tap(pos.x+pos.width*.2,pos.y+pos.height*.32);
      await tap();await p.waitForSelector('.pano-controls',{state:'hidden'});
      await tap();await p.waitForTimeout(430);assert.ok(await p.isVisible('.pano-controls'));
      await p.tap('#pano-fullscreen');
      await p.waitForSelector('.pano-controls',{state:'hidden'});
      const box=await canvas.boundingBox();
      await p.touchscreen.tap(box.x+box.width*.2,box.y+box.height*.32);
      await p.waitForTimeout(450);assert.ok(await p.isVisible('#pano-fullscreen'));
      await p.tap('#pano-fullscreen');
      await p.waitForFunction(()=>!document.fullscreenElement);
      await settled();
      const start=urls.length;
      await p.tap('.pano-hotspot');
      await p.waitForSelector('.pano-back');
      await settled();
      await p.tap('.pano-back');
      await p.waitForFunction(()=>document.querySelector('#viewer-position').textContent==='1 / 3');
      await settled();
      assert.equal(await p.locator('.pano-quality').inputValue(),'ultra');
      assert.ok(await canvas.evaluate(c=>c===document.querySelector('.panorama-player canvas')));
      assert.equal(urls.slice(start).filter(u=>initial.has(u)).length,0);
      assert.equal(await p.isVisible('.pano-back'),false);
    }finally{await p.close();}
  });
  await t.test('全屏热点和返回路径的请求都可以在原地重试',async()=>{
    const p=await page(390,844);
    try{
      let fail=false;
      await p.route('**/api/work/**',r=>fail?r.fulfill({status:503}):r.continue());
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().tap();
      await p.waitForSelector('.pano-controls button:first-child:enabled');
      await p.tap('#pano-fullscreen');
      await p.waitForFunction(()=>document.fullscreenElement||document.querySelector('.window-full'));
      for(const [control,number] of [['.pano-hotspot',2],['.pano-back',1]]){
        fail=true;
        await p.tap(control);
        await p.waitForSelector('#viewer-stage #viewer-retry');
        assert.ok(await p.locator('#viewer-retry').evaluate(el=>!el.closest('[inert]')));
        fail=false;
        await p.tap('#viewer-retry');
        await p.waitForFunction(n=>document.querySelector('#viewer-position').textContent===n+' / 3',number);
        await p.waitForSelector('.pano-controls button:first-child:enabled');
        assert.equal(await p.isVisible('.pano-back'),number===2);
        assert.ok(await p.evaluate(()=>document.fullscreenElement!==null||!!document.querySelector('.window-full')));
      }
    }finally{await p.close();}
  });
  await t.test('移动端快速切景不等待淡入，单一画布且预取仅覆盖相邻中心',async()=>{
    const p=await page(390,844);
    try{
      await p.addInitScript(()=>Object.defineProperty(navigator,'connection',{value:undefined}));
      const ids=await fetch(base+'/api/library?kind=panorama').then(r=>r.json()).then(d=>d.works.map(w=>w.id));
      const warm=[];
      p.on('request',req=>{if(req.url().includes('/'+ids[1]+'/hd/')&&!req.url().endsWith('base.webp'))warm.push(req.url());});
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().tap();
      await p.waitForSelector('.pano-controls button:first-child:enabled');
      await p.waitForFunction(id=>performance.getEntriesByType('resource').filter(e=>e.name.includes('/'+id+'/hd/')&&!e.name.endsWith('base.webp')).length>=4,ids[1]);
      assert.equal(warm.length,4);
      const canvas=await p.locator('.panorama-player canvas').elementHandle();
      for(let i=0;i<14;i++){
        await p.tap(i%2?'#viewer-previous':'#viewer-next');
        await p.waitForFunction(n=>document.querySelector('#viewer-position').textContent===n+' / 3',i%2?1:2);
        assert.ok(await canvas.evaluate(c=>c===document.querySelector('.panorama-player canvas')));
      }
      await p.waitForSelector('.pano-controls button:first-child:enabled');
      assert.ok(await canvas.evaluate(c=>c===document.querySelector('.panorama-player canvas')));
      assert.ok(!await p.isVisible('#viewer-error'));
    }finally{await p.close();}
  });
  await t.test('鼠标折返拖动不切场景或隐藏控件，下一次正常点击仍然有效',async()=>{
    const p=await page(1280,720);
    try{
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().click();
      await p.waitForSelector('.pano-controls button:first-child:enabled');
      const drag=async(x,y)=>{
        await p.mouse.move(x,y);await p.mouse.down();
        await p.mouse.move(x+180,y,{steps:10});
        await p.mouse.move(x+3,y,{steps:10});
        await p.mouse.up();
        await p.waitForTimeout(450);
      };
      const box=await p.locator('.panorama-player canvas').boundingBox();
      await drag(box.x+box.width*.17,box.y+box.height*.32);
      assert.ok(await p.isVisible('.pano-controls'));
      await p.click('.pano-controls button:has-text("复位")');
      const hotspot=p.locator('.pano-hotspot');
      const b=await hotspot.boundingBox();
      await drag(b.x+b.width/2,b.y+b.height/2);
      assert.equal(await p.textContent('#viewer-position'),'1 / 3');
      await hotspot.click();
      await p.waitForFunction(()=>document.querySelector('#viewer-position').textContent==='2 / 3');
    }finally{await p.close();}
  });
  for(const [name,left,right] of [['相邻',-7,7],['屏幕边缘',-30,-4],['屏幕边缘进出',-32,-4]]){
  await t.test('陀螺仪轻晃时全屏'+name+'热点保持原有上下顺序，键盘仍能选择',async()=>{
    const p=await page(390,844,3);
    try{
      const c=await p.context().newCDPSession(p);
      const tilt=(alpha,beta)=>c.send('DeviceOrientation.setDeviceOrientationOverride',{alpha,beta,gamma:0});
      await tilt(90,90);
      const {works}=await fetch(base+'/api/library?kind=panorama').then(r=>r.json());
      await p.route('**/api/panorama/'+works[0].id,async route=>{
        const response=await route.fetch(),json=await response.json();
        json.hotspots=works.slice(1).map(({id},i)=>({id,title:i?'湖畔，环顾四周':'午后的草地',yaw:i?right:left,pitch:0}));
        await route.fulfill({response,json});
      });
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().tap();
      await p.tap('#pano-fullscreen');
      await p.waitForSelector('#pano-fullscreen[aria-pressed=true]');
      await p.tap('[aria-label="全景选项"]');
      await p.waitForSelector('[aria-label="全景选项"][aria-expanded=true]');
      await tilt(90.1,90);
      await p.tap('.pano-tools button:has-text("陀螺仪")');
      await p.waitForSelector('.pano-tools button[aria-pressed=true]');
      await p.waitForSelector('.pano-hotspot:visible');
      await p.evaluate(()=>{
        const [a,b]=document.querySelectorAll('.pano-hotspot');
        window.rows=[];
        new MutationObserver(()=>{
          const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();
          rows.push([x.y,y.y-x.y,getComputedStyle(b).visibility,getComputedStyle(a).visibility,x.x]);
        }).observe(b,{attributes:true,attributeFilter:['style']});
      });
      for(let i=0;i<105;i++){
        await tilt(90+2*Math.sin(i*.16),90+2*Math.sin(i*.08));
        await p.waitForTimeout(36);
      }
      const rows=await p.evaluate(()=>window.rows);
      assert.ok(rows.length>20&&Math.max(...rows.map(r=>r[0]))-Math.min(...rows.map(r=>r[0]))>4);
      if(left<-20)assert.ok(rows.some(r=>r[4]<=7));
      assert.ok(rows.every(([,dy,v,u])=>dy*rows[0][1]>0&&Math.abs(dy)>=49&&v==='visible'&&u==='visible'));
      await p.locator('.pano-hotspot').last().press('Enter');
      await p.waitForFunction(()=>document.querySelector('#viewer-position').textContent==='3 / 3');
    }finally{await p.close();}
  });
  }
  await t.test('小屏全屏横竖切换，工具栏和场景列表不遮挡热点或折叠选择器',async()=>{
    const p=await page(390,844,3);
    try{
      const {works}=await fetch(base+'/api/library?kind=panorama').then(r=>r.json());
      await p.route('**/api/panorama/'+works[0].id,async route=>{
        const response=await route.fetch(),json=await response.json();
        json.hotspots=works.slice(1).map(({id},i)=>({id,title:i?'湖畔，环顾四周':'午后的草地',yaw:i*14-7,pitch:0}));
        await route.fulfill({response,json});
      });
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().tap();
      await p.tap('#pano-fullscreen');
      await p.tap('[aria-label="全景选项"]');
      const clear=async(count)=>p.waitForFunction(n=>{
        const items=[...document.querySelectorAll('.pano-hotspot,.pano-hotspot-picker')].filter(el=>!el.hidden&&getComputedStyle(el).visibility==='visible');
        return (n?items.length===n:items.length>0)&&items.every(el=>{
          const b=el.getBoundingClientRect();
          return [.15,.5,.85].every(x=>[.2,.5,.8].every(y=>document.elementFromPoint(b.x+x*b.width,b.y+y*b.height)===el));
        });
      },count);
      for(const [width,height] of [[844,390],[320,568],[568,320]]){
        await p.setViewportSize({width,height});
        await p.waitForFunction(w=>document.querySelector('#viewer-stage').clientWidth===w,width);
        await clear(2);
        await p.tap('.pano-tools button:has-text("场景")');
        await p.waitForSelector('.pano-scenes:visible');await clear(0);
        await p.tap('.pano-tools button:has-text("场景")');
        await clear(2);
      }
      await p.locator('.panorama-player').press('ArrowUp');
      await p.waitForTimeout(350);
      await clear(2);
      const b=await p.locator('.pano-hotspot').last().boundingBox();
      await p.touchscreen.tap(b.x+b.width/2,b.y+b.height/2);
      await p.waitForFunction(()=>document.querySelector('#viewer-position').textContent==='3 / 3');
    }finally{await p.close();}
  });
  await t.test('手机相隔 14° 的标签均能点中，拥挤时可从列表选定目标',async()=>{
    const p=await page(390,844,3);
    try{
      const {works}=await fetch(base+'/api/library?kind=panorama').then(r=>r.json());
      let dense=false;
      await p.route('**/api/panorama/'+works[0].id,async route=>{
        const response=await route.fetch(),json=await response.json();
        json.hotspots=Array.from({length:dense?8:2},(_,i)=>{
          const {id,title}=works[1+i%2];
          return {id,title:title+' 目的地 '+i,yaw:dense?i*5-17:-7+i*14,pitch:0};
        });
        await route.fulfill({response,json});
      });
      for(const index of [0,1,2]){
        dense=index===2;
        await p.goto(base+'/panoramas');
        await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
        await p.locator('.pano-card').first().tap();
        await p.waitForSelector('.pano-controls button:first-child:enabled');
        if(dense){
          await p.selectOption('.pano-hotspot-picker',works[2].id);
        }else{
          if(index)await p.tap('#pano-fullscreen');
          await p.waitForFunction(()=>[...document.querySelectorAll('.pano-hotspot')].every(el=>{
            const b=el.getBoundingClientRect();
            return document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)===el;
          }));
          const buttons=p.locator('.pano-hotspot');
          const [a,b]=await buttons.evaluateAll(els=>els.map(el=>el.getBoundingClientRect().toJSON()));
          assert.ok(a.bottom<=b.top||b.bottom<=a.top);
          const box=index?b:a;
          await p.touchscreen.tap(box.x+box.width/2,box.y+box.height/2);
        }
        await p.waitForFunction(id=>document.querySelector('#viewer-page').href.endsWith('/'+id),works[index?2:1].id);
        await p.waitForSelector('.pano-back');
        if(index===1)await p.tap('#pano-fullscreen');
      }
    }finally{await p.close();}
  });
  await t.test('低性能手机快速转头后以每秒 9° 慢转，恢复高清后不再来回切换',async()=>{
    const p=await page(390,844,3);
    try{
      const c=await p.context().newCDPSession(p);
      await c.send('Emulation.setCPUThrottlingRate',{rate:4});
      const tilt=alpha=>c.send('DeviceOrientation.setDeviceOrientationOverride',{alpha,beta:90,gamma:0});
      await tilt(15);
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().tap();
      await p.waitForSelector('.pano-controls button:first-child:enabled');
      await p.tap('#pano-fullscreen');
      await p.tap('[aria-label="全景选项"]');
      await p.tap('.pano-tools button:has-text("陀螺仪")');
      await p.waitForSelector('.pano-tools button[aria-pressed=true]');
      await p.waitForFunction(()=>document.querySelector('.pano-detail')?.textContent==='8K');
      await p.evaluate(()=>{
        const el=document.querySelector('.panorama-player');
        window.tiers=[];
        new MutationObserver(()=>window.tiers.push(el.dataset.level)).observe(el,{attributes:true,attributeFilter:['data-level']});
      });
      const start=Date.now();
      while(Date.now()-start<7600){
        const t=(Date.now()-start)/1000;
        await tilt(15+95*Math.min(1.3,t)+9*Math.max(0,t-1.3));
        await p.waitForTimeout(22);
      }
      assert.deepEqual(await p.evaluate(()=>window.tiers),['4096','8192']);
      assert.ok(await p.isVisible('.pano-tools button[aria-pressed=true]'));
    }finally{await p.close();}
  });
  await t.test('传感器迟到时给出提示，不自动开启，来数据后仍能重试',async()=>{
    const p=await page(390,844,2);
    try{
      await p.addInitScript(()=>{
        Object.defineProperty(DeviceOrientationEvent,'requestPermission',{value:undefined,configurable:true});
        const add=window.addEventListener;
        const pending=new Set();
        window.addEventListener=function(type,fn,...args){
          if(type==='deviceorientation' && window.hold){pending.add(fn);return;}
          return add.call(this,type,fn,...args);
        };
        window.hold=true;
        window.sendSample=()=>{
          window.hold=false;
          for(const fn of pending)fn.call(window,new DeviceOrientationEvent('deviceorientation',{alpha:90,beta:90,gamma:0}));
          pending.clear();
        };
      });
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().tap();
      await p.tap('[aria-label="全景选项"]');
      const gyro=p.locator('.pano-tools button:has-text("陀螺仪")');
      await gyro.tap();
      await p.waitForSelector('.pano-sensor-message:has-text("未收到方向数据")');
      await p.evaluate(()=>window.sendSample());
      assert.equal(await gyro.getAttribute('aria-pressed'),'false');
      await gyro.tap();
      await p.waitForSelector('.pano-tools button:has-text("陀螺仪")[aria-pressed=true]');
      assert.equal(await p.getAttribute('.panorama-player','role'),'group');
    }finally{await p.close();}
  });
  await t.test('浏览器拒绝授权和授权后没有方向数据时都能继续手动浏览',async()=>{
    const p=await page(390,844,2);
    try{
      await p.addInitScript(()=>{
        Object.defineProperty(DeviceOrientationEvent,'requestPermission',{value:async()=>window.permission});
        window.permission='denied';
        const add=window.addEventListener;
        window.addEventListener=function(type,...args){
          if(type!=='deviceorientation')return add.call(this,type,...args);
        };
      });
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().tap();
      await p.tap('[aria-label="全景选项"]');
      const gyro=p.locator('.pano-tools button:has-text("陀螺仪")');
      await gyro.tap();
      await p.waitForSelector('.pano-sensor-message:has-text("请允许")');
      await p.evaluate(()=>window.permission='granted');
      await gyro.tap();
      await p.waitForSelector('.pano-sensor-message:has-text("未收到方向数据")');
      assert.equal(await gyro.getAttribute('aria-pressed'),'false');
      await p.tap('[aria-label="全景选项"]');
      await p.waitForSelector('.panorama-player canvas');
    }finally{await p.close();}
  });
  await t.test('陀螺仪持续晃动时仍能从基础预览补齐 8K',async()=>{
    const p=await page(390,844);
    let release;
    const gate=new Promise(resolve=>{release=resolve;});
    try{
      const c=await p.context().newCDPSession(p);
      const tilt=alpha=>c.send('DeviceOrientation.setDeviceOrientationOverride',{alpha,beta:90,gamma:0});
      await tilt(12);
      await p.route('**/hd/*/*/*/*.webp',async r=>{await gate;await r.continue().catch(()=>{});});
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().tap();
      await p.tap('[aria-label="全景选项"]');
      await p.selectOption('.pano-quality','ultra');
      await p.tap('.pano-tools button:has-text("陀螺仪")');
      await p.waitForSelector('.pano-tools button[aria-pressed=true]');
      release();
      for(let i=0;i<80;i++){
        await tilt(12+2*Math.sin(i*.07));
        await p.waitForTimeout(34);
      }
      assert.equal(await p.textContent('.pano-detail'),'8K');
      assert.ok(await p.isVisible('.pano-tools button[aria-pressed=true]'));
    }finally{release();await p.close();}
  });
  await t.test('浏览器缺少网络提示时，慢速首图降级后可空闲探测恢复，省流模式不探测',async()=>{
    // At DPR 1 a 390 px viewport can legitimately remain at 4K on fast Wi-Fi.
    const p=await page(390,844,3);
    try{
      await p.addInitScript(()=>Object.defineProperty(navigator,'connection',{
        value:sessionStorage.saveData?Object.assign(new EventTarget(),{saveData:true}):undefined
      }));
      const src=path.join(import.meta.dirname,'../demo/jordan-pond-panorama.jpg');
      const image=await sharp(src).resize(2048,1024).webp().toBuffer();
      const tiles=await Promise.all([93,50].map(quality=>sharp(src).resize(516,516).webp({quality}).toBuffer()));
      let requests=0;
      await p.route('**/hd/*/base.webp',async r=>{
        await new Promise(resolve=>setTimeout(resolve,1350));
        await r.fulfill({contentType:'image/webp',body:image});
      });
      await p.route('**/hd/*/4/*/*.webp',async r=>{
        const i=requests++%2;
        // Reproduce the observed ~83 KB / ~27 KB alternation at 8 Mbps.
        await new Promise(resolve=>setTimeout(resolve,i?125:180));
        await r.fulfill({contentType:'image/webp',body:tiles[i]});
      });
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().tap();
      await p.waitForFunction(()=>document.querySelector('.pano-detail')?.textContent==='4K · 省流');
      await p.waitForFunction(()=>document.querySelector('.pano-detail')?.textContent==='8K',null,{timeout:10000});
      assert.ok(requests>=3);
      requests=0;
      await p.evaluate(()=>sessionStorage.saveData='true');
      await p.reload();
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().tap();
      await p.waitForFunction(()=>document.querySelector('.pano-detail')?.textContent==='4K · 省流');
      await p.waitForTimeout(4500);
      assert.equal(requests,0);
      assert.equal(await p.evaluate(()=>performance.getEntriesByType('resource').some(r=>/\/hd\/[^/]+\/4\//.test(r.name))),false);
    }finally{await p.close();}
  });
  await t.test('持续 503 后反复转头不重置退避或重弹提示，仍可手动恢复',async()=>{
    const p=await page(390,844,3);
    try{
      let failed,broken=true;
      const attempts=[];
      await p.route('**/hd/*/4/*/*.webp',r=>{
        failed??=r.request().url();
        if(r.request().url()===failed){
          attempts.push(Date.now());
          if(broken)return r.fulfill({status:503});
        }
        return r.continue();
      });
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().tap();
      await p.tap('.pano-status button:has-text("关闭")');
      await p.evaluate(()=>{
        window.notices=0;
        const el=document.querySelector('.pano-status');
        new MutationObserver(()=>{if(!el.hidden)window.notices++;}).observe(el,{attributes:true,attributeFilter:['hidden']});
      });
      const canvas=p.locator('.panorama-player');
      for(let i=0;i<8;i++){
        await canvas.press(i%2?'ArrowRight':'ArrowLeft');
        await p.waitForTimeout(440);
      }
      assert.equal(await p.evaluate(()=>window.notices),0);
      assert.ok(attempts.length>=4&&attempts.length<=6);
      assert.ok(attempts[2]-attempts[1]>=1450);
      broken=false;
      await p.tap('[aria-label="全景选项"]');
      await p.tap('.pano-tools button:has-text("重试高清")');
      await p.waitForFunction(()=>document.querySelector('.pano-detail')?.textContent==='8K');
      assert.ok(!await p.isVisible('.pano-tools button:has-text("重试高清")'));
    }finally{await p.close();}
  });
  await t.test('弱网单片连续 503 后关闭提示，原地补片并在无网络通知时恢复 8K',async()=>{
    const p=await page(390,844,3);
    try{
      await p.addInitScript(()=>Object.defineProperty(navigator,'connection',{value:undefined}));
      const src=path.join(import.meta.dirname,'../demo/jordan-pond-panorama.jpg');
      const image=await sharp(src).resize(2048,1024).webp().toBuffer();
      const tile=await sharp(src).resize(516,516).webp({quality:93}).toBuffer();
      await p.route('**/hd/*/base.webp',async r=>{
        await new Promise(resolve=>setTimeout(resolve,1350));
        await r.fulfill({contentType:'image/webp',body:image});
      });
      let failed,attempts=0;
      await p.route('**/hd/*/3/*/*.webp',r=>{
        failed??=r.request().url();
        if(r.request().url()===failed&&++attempts<=2)return r.fulfill({status:503});
        return r.continue();
      });
      await p.route('**/hd/*/4/*/*.webp',r=>r.fulfill({contentType:'image/webp',body:tile}));
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().tap();
      await p.tap('.pano-status button:has-text("关闭")');
      await p.tap('[aria-label="全景选项"]');
      await p.waitForSelector('.pano-tools button:has-text("重试高清")');
      await p.waitForFunction(()=>document.querySelector('.pano-detail')?.textContent==='4K · 省流');
      assert.equal(attempts,3);
      assert.ok(!await p.isVisible('.pano-tools button:has-text("重试高清")'));
      await p.waitForFunction(()=>document.querySelector('.pano-detail')?.textContent==='8K',null,{timeout:11000});
      assert.ok(!await p.isVisible('.pano-status'));
    }finally{await p.close();}
  });
  await t.test('兼容模式细节切片失败后无须转动或重开，自动重绘并清除提示',async()=>{
    const p=await page(1280,720);
    try{
      let failed,attempts=0;
      await p.route('**/panorama/*/2/*/*/*.webp',r=>{
        failed??=r.request().url();
        if(r.request().url()===failed&&++attempts<=2)return r.fulfill({status:503});
        return r.continue();
      });
      await p.goto(base+'/panoramas?viewer=classic');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().click();
      await p.waitForSelector('.pano-status.detail-warning');
      await p.waitForSelector('.pano-status',{state:'hidden'});
      assert.equal(attempts,3);
      assert.ok(await p.isVisible('[data-engine=pannellum] canvas'));
    }finally{await p.close();}
  });
  await t.test('手机高清请求失败可重试，保护版本撤回后不再显示旧纹理',async()=>{
    const p=await page(390,844);
    try{
      let broken=true;
      await p.route('**/hd/*/*/*/*.webp',r=>broken?r.fulfill({status:503}):r.continue());
      await p.goto(base+'/panoramas');
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.locator('.pano-card').first().tap();
      await p.waitForSelector('[data-engine="sphere"]');
      await p.click('[aria-label="全景选项"]');
      await p.selectOption('.pano-quality','ultra');
      await p.waitForSelector('.pano-status.detail-warning');
      const surface=await p.locator('.panorama-player canvas').elementHandle();
      broken=false;
      await p.click('.pano-status button:has-text("重试")');
      assert.ok(await surface.evaluate(c=>c===document.querySelector('.panorama-player canvas')));
      await p.waitForFunction(()=>+document.querySelector('.panorama-player')?.dataset.tiles>0);
      const next=await p.evaluate(async()=>(await fetch('/api/library?kind=panorama').then(r=>r.json())).works[1].id);
      await p.route('**/panorama/'+next+'/hd/*/*/*/*.webp',r=>r.fulfill({status:404}));
      await p.keyboard.press('Tab');
      await p.click('#viewer-next');
      await p.waitForFunction(()=>document.querySelector('#viewer-position').textContent==='2 / 3');
      await p.waitForSelector('.pano-status:has-text("作品已变更")');
      assert.equal(await p.locator('.panorama-player canvas').count(),0);
      assert.ok(!await p.isVisible('.pano-poster'));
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
  await t.test('系列中只命中全景时首屏和交互结果一致，返回详情不重载',async()=>{
    const p=await page(390,844);
    try{
      const path=base+'/series/travel?q='+encodeURIComponent('影像 8');
      const html=await fetch(path).then(r=>r.text());
      assert.match(html,/1 幅全景/);
      assert.doesNotMatch(html,/没找到相关|筛选与排序/);
      await p.goto(path);
      await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
      await p.waitForSelector('#gallery[hidden]',{state:'attached'});
      assert.equal(await p.innerText('#photo-count'),'1 幅全景');
      assert.equal(await p.locator('.empty-state:visible').count(),0);
      await p.fill('#search-query','不存在');
      await p.press('#search-query','Enter');
      await p.waitForSelector('#gallery .empty-state:has-text("没找到相关作品")');
      assert.equal(await p.locator('.empty-state:visible').count(),1);
      await p.click('#clear-search');
      await p.waitForSelector('.photo-open');
      await p.goto(await p.locator('.photo-card').first().evaluate(a=>a.href));
      await p.waitForFunction(()=>document.querySelector('#detail-view').onclick);
      await p.click('#detail-view');
      const doc=await p.locator('body').elementHandle();
      await p.click('#viewer-page:has-text("返回详情")');
      await p.waitForSelector('#viewer-dialog',{state:'hidden'});
      assert.ok(await doc.evaluate(el=>el.isConnected));
    }finally{await p.close();}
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
  await t.test('窄屏搜索无结果时保留筛选，清除后焦点回到搜索框',async()=>{
    const p=await page(320,720);
    try {
      for(const [path,container,kind] of [['works','#gallery','照片'],['panoramas','#pano-gallery','全景']]){
        await p.goto(base+'/'+path+'?q=missing&year=2025');
        await p.waitForSelector('#clear-search:visible');
        await p.waitForSelector(container+':not([aria-busy]) .empty-state');
        assert.match(await p.innerText(container),new RegExp('没找到相关'+kind));
        assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        await checkHitArea(p,'#clear-search');
        await p.click('#clear-search');
        await p.waitForSelector(container+' [data-work-id]');
        assert.equal(await p.evaluate(()=>document.activeElement.id),'search-query');
        assert.equal(new URL(p.url()).search,'?year=2025');
      }
    } finally { await p.close(); }
  });
  await t.test('分享请求失败时不残留上次作品标题，重新打开可以恢复',async()=>{
    const p=await page(390,844);
    try {
      await p.goto(base+'/works');
      await p.waitForSelector('#load-more:enabled');
      await p.locator('.photo-card').first().click();
      await p.click('#share-work');
      await p.waitForSelector('#share-content:visible');
      assert.ok(await p.innerText('#share-title'));
      await p.click('#close-share');
      await p.route('**/api/share/*',route=>route.abort(),{times:1});
      await p.click('#share-work');
      await p.waitForSelector('#share-status:has-text("暂时无法分享")');
      assert.equal(await p.textContent('#share-title'),'');
      assert.ok(await p.isHidden('#share-content'));
      await p.click('#close-share');
      await p.click('#share-work');
      await p.waitForSelector('#share-content:visible');
      assert.ok(await p.innerText('#share-title'));
    } finally { await p.close(); }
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
  await t.test('手机后台预览并保存全景视角，生成高清切片，按条件选择并逐张编辑',async()=>{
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
    await p.waitForSelector('#angle-canvas[data-engine=sphere]');
    await p.click('#tour-add');
    await p.click('#tour-add');
    await p.locator('#tour-list input').first().fill('35');
    await p.getByRole('button',{name:'上移 · 镜头 2'}).click();
    await p.getByRole('button',{name:'移除 · 镜头 1'}).click();
    await p.getByRole('button',{name:'定位 · 镜头 1'}).click();
    await p.click('#tour-play');
    await p.waitForSelector('#angle-canvas[data-motion=tour]');
    await p.click('#tour-play');
    await p.waitForSelector('#angle-canvas[data-motion=idle]');
    await p.click('#angle-preview');
    await p.waitForSelector('#angle-canvas[data-engine=sphere]');
    await p.click('#add-hotspot');
    await p.click('#extra-hotspots .secondary');
    assert.equal(await p.locator('#extra-hotspots input').first().inputValue(),'45');
    await p.waitForSelector('#angle-canvas .pano-hotspot:visible');
    await p.click('#add-hotspot');
    assert.equal(await p.locator('#extra-hotspots select').count(),1);
    assert.match(await p.innerText('#hotspot-feedback'),/未添加/);
    await p.fill('#extra-hotspots input:first-of-type >> nth=0','0');
    assert.match(await p.innerText('#hotspot-feedback'),/重叠/);
    await p.click('#save-work');
    assert.ok(await p.isVisible('#edit-dialog'));
    await p.locator('#extra-hotspots input').first().fill('45');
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
    await p.waitForFunction(()=>document.querySelector('#tile-state').textContent.includes('160 / 160'),null,{timeout:30000});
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
    const cfg=await p.evaluate(async id=>(await fetch('/api/panorama/'+id)).json(),data.works[0].id);
    assert.ok(cfg.hotspots.some(point=>point.yaw===45));
    assert.equal(cfg.tour[0].yaw,35);
    assert.equal('extraHotspots' in data.works[0],false);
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
    assert.deepEqual(attempts,[0,0,1,0,1].map(n=>'travel-photo-'+n+'.webp'));
    assert.ok(!await p.isVisible('#start-upload'));
    await p.click('#queue-issues');
    await p.click('#start-upload');
    await p.waitForSelector('#queue-issues:visible');
    assert.equal(attempts.length,6);
    assert.equal(attempts.at(-1),'pending.webp');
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
        const guarded=await p.locator('.photo-card img').first().evaluate(img=>{
          const menu=node=>node.dispatchEvent(new MouseEvent('contextmenu',{cancelable:true,bubbles:true}));
          return [img.draggable,menu(img),menu(document.querySelector('.card-meta h3')),document.body.classList.contains('protect-touch')];
        });
        assert.deepEqual(guarded,[false,false,true,true]);
        assert.ok((await p.locator('.photo-card').first().boundingBox()).y<450);
        await p.goto(base+'/admin');
        await p.fill('#login-password',password);
        await p.click('#login-button');
        await p.waitForSelector('#dashboard');
        if (width<1000) await checkHitArea(p,'.admin-header a:last-child');
        await panel(p,'insights');
        await p.waitForSelector('.traffic-summary .traffic-metrics');
        assert.equal(await p.locator('.traffic-counts span').count(),4);
        await p.getByText('每日明细',{exact:true}).click();
        await p.waitForSelector('.traffic-summary details:last-of-type td');
        assert.ok(await p.locator('.traffic-summary').evaluate(el=>el.scrollWidth<=el.clientWidth));
        await panel(p,'settings');
        assert.equal(await p.inputValue('[name=watermark]'),'blind');
        await p.getByText('检测隐形水印',{exact:true}).click();
        await p.setInputFiles('#check-mark',{name:'invalid.jpg',mimeType:'image/jpeg',buffer:Buffer.from('invalid')});
        await p.waitForFunction(()=>document.querySelector('#mark-result').textContent.includes('有效'));
        assert.equal(await p.textContent('#settings-dirty'),'设置已保存');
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
