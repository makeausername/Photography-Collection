// Local comparison only: use the same browser, demo, viewport and gestures for both engines.
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,mkdir,copyFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {openPortfolio} from '../lib/database.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const dir=await mkdtemp(path.join(os.tmpdir(),'kosmo-bench-'));
const port=45000+Math.floor(Math.random()*10000);
let browser,server;
try{
  await mkdir(path.join(dir,'uploads'));
  await copyFile('demo/jordan-pond-panorama.jpg',path.join(dir,'uploads/demo.jpg'));
  const db=openPortfolio(dir);
  db.save({...db.load(),works:['demo','second'].map(id=>({id,demo:true,kind:'panorama',title:'Jordan Pond',status:'published',category:'山川湖海',width:4096,height:2048,image:'/uploads/demo.jpg',preview:'/uploads/demo.jpg'}))});
  db.close();
  server=spawn(process.execPath,['server.mjs'],{windowsHide:true,env:{...process.env,DATA_DIR:dir,HOST:'127.0.0.1',PORT:String(port),STORAGE_PROVIDER:'local',BACKUP_DIR:'',PUBLIC_BASE_URL:'',TRUST_PROXY:''},stdio:['ignore','pipe','inherit']});
  await once(server.stdout,'data',{signal:AbortSignal.timeout(15000)});
  browser=await chromium.launch({channel:'chrome'});
  const p=await browser.newPage({viewport:{width:1280,height:720}});
  p.on('pageerror',console.error);
  p.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,180));});
  await p.goto('http://127.0.0.1:'+port+'/panoramas'+(process.argv[2]||''));
  await p.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
  if(!process.argv[2]){
    await p.waitForFunction(async()=>{
      const state=(await fetch('/api/panorama/demo').then(r=>r.json())).sphere?.state;
      return !state||state==='ready'||state==='error';
    },null,{polling:450,timeout:30000});
  }
  await p.waitForTimeout(3200);
  let release;
  if(!process.argv[2]){
    const gate=new Promise(resolve=>release=resolve);
    await p.route('**/hd/*/*/*/*.webp',async route=>{await gate;await route.continue().catch(()=>{});});
  }
  const start=Date.now();
  await p.locator('.pano-card').first().click();
  await p.waitForSelector('.pano-controls button:first-child:enabled',{timeout:15000});
  const openMs=Date.now()-start;
  if(release){
    // Compare the same real-world crop before and after the HD tiles arrive.
    // Exclude the hint, controls and any text outside the rendered canvas.
    const box=await p.locator('.panorama-player canvas').boundingBox();
    const clip={x:Math.round(box.x+box.width/2-270),y:Math.round(box.y+box.height*.5-55),width:540,height:110};
    async function sharpness(){
      const pixels=await sharp(await p.screenshot({clip})).greyscale().raw().toBuffer();
      let total=0;
      const w=clip.width;
      for(let i=w+1;i<pixels.length-w-1;i++)if(i%w>0&&i%w<w-1){
        total+=(4*pixels[i]-pixels[i-1]-pixels[i+1]-pixels[i-w]-pixels[i+w])**2;
      }
      return Math.sqrt(total/pixels.length);
    }
    const before=await sharpness();
    release();
    await p.waitForFunction(()=>document.querySelector('.pano-detail')?.textContent.startsWith('4K')&&!document.querySelector('.pano-detail').textContent.includes('加载'));
    await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const after=await sharpness();
    console.log({before,after});
    assert.ok(after>before*1.08,'Expected a measurable improvement over the 2K base');
  }else await p.waitForTimeout(2200);
  const surface=p.locator('.panorama-player canvas').first();
  if(process.env.PANO_DEBUG){
    console.log(await p.locator('.panorama-player').evaluate(e=>({...e.dataset})));
    await p.screenshot({path:'data/bench-sphere.png'});
  }
  const b=await surface.boundingBox();
  const stats=await p.evaluate(()=>{
    const times=[]; window.sample=times;
    requestAnimationFrame(function step(t){ if(window.sample){times.push(t);requestAnimationFrame(step);} });
    return document.querySelector('.panorama-player').dataset.engine||'pannellum';
  });
  await p.mouse.move(b.x+b.width*.8,b.y+b.height/2);
  await p.mouse.down();
  for(let i=0;i<100;i++){
    await p.mouse.move(b.x+b.width*(.5+.3*Math.cos(i/18)),b.y+b.height/2);
    await p.waitForTimeout(12);
  }
  await p.mouse.up();
  const result=await p.evaluate(()=>{
    const t=window.sample;window.sample=null;
    const intervals=t.slice(1).map((v,i)=>v-t[i]).sort((a,b)=>a-b);
    return {frames:t.length,meanFPS:Math.round((t.length-1)*1000/(t.at(-1)-t[0])),p95:Math.round(intervals[Math.floor(intervals.length*.95)]),tiles:performance.getEntriesByType('resource').filter(r=>r.name.includes('/panorama/')).length};
  });
  console.log({engine:stats,openMs,...result});
  if(release){
    assert.ok(result.frames>=30&&result.p95<50,'Desktop drag frame interval regression');
    await p.waitForTimeout(900);
    const canvas=await surface.elementHandle();
    const gaps=[];
    for(let i=0;i<4;i++){
      await p.evaluate(()=>{
        const times=window.timestamps=[];
        requestAnimationFrame(function sample(t){if(window.timestamps===times){times.push(t);requestAnimationFrame(sample);}});
      });
      const begin=Date.now();
      await p.click(i%2?'#viewer-previous':'#viewer-next');
      await p.waitForFunction(id=>document.querySelector('#viewer-page').getAttribute('href').endsWith('/'+id)&&
        document.querySelector('.panorama-player[data-engine=sphere]')&&document.querySelector('.pano-controls button:first-child:enabled'),i%2?'demo':'second');
      const ms=Date.now()-begin;
      assert.ok(await canvas.evaluate(el=>el===document.querySelector('.panorama-player canvas')));
      await p.waitForTimeout(300);
      const gap=await p.evaluate(()=>{const t=window.timestamps;window.timestamps=null;return Math.max(...t.slice(1).map((x,j)=>x-t[j]));});
      gaps.push({ms,maxCallbackGap:Math.round(gap)});
    }
    console.log({switches:gaps});
    assert.ok(gaps.every(g=>g.ms<1000&&g.maxCallbackGap<250),'Cached scene transition stalled');
    await p.close();
    const phone=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,deviceScaleFactor:3});
    const c=await phone.context().newCDPSession(phone);
    await c.send('Emulation.setCPUThrottlingRate',{rate:4});
    await phone.goto('http://127.0.0.1:'+port+'/panoramas');
    await phone.waitForFunction(()=>document.querySelector('.pano-card')?.onclick);
    await phone.locator('.pano-card').first().tap();
    const hd=()=>phone.waitForFunction(()=>document.querySelector('.pano-detail')?.textContent==='4K',null,{timeout:4500});
    await hd();
    await phone.tap('#pano-fullscreen');
    await phone.waitForSelector('.pano-controls',{state:'hidden',timeout:6500});
    const touch=(type,x)=>c.send('Input.dispatchTouchEvent',{type,touchPoints:x?[{x,y:390}]:[]});
    await phone.evaluate(()=>{
      window.framesDuringDrag=[];
      requestAnimationFrame(function tick(t){
        if(window.framesDuringDrag){window.framesDuringDrag.push(t);requestAnimationFrame(tick);}
      });
    });
    const startDrag=Date.now();
    await touch('touchStart',320);
    while(Date.now()-startDrag<2600){
      await touch('touchMove',Math.round(195+125*Math.cos(.67+(Date.now()-startDrag)/330)));
      await phone.waitForTimeout(7);
    }
    const data=await phone.evaluate(()=>{
      const t=window.framesDuringDrag;window.framesDuringDrag=null;
      const gaps=t.slice(1).map((v,i)=>v-t[i]).sort((a,b)=>a-b);
      const el=document.querySelector('.panorama-player canvas');
      return {p95:gaps[Math.floor(.95*gaps.length)],max:gaps.at(-1),pixels:el.width*el.height};
    });
    await touch('touchEnd');
    const endDrag=Date.now();
    await hd();
    await phone.waitForFunction(()=>document.querySelector('.panorama-player canvas').width>=760,null,{timeout:2500});
    console.log({mobile:data,recoverMs:Date.now()-endDrag});
    assert.ok(data.p95<50&&data.max<200&&data.pixels<=410000,'Mobile fullscreen drag exceeded budget');
  }
}finally{
  await browser?.close();
  if(server?.exitCode===null){server.kill();await once(server,'exit');}
  await rm(dir,{recursive:true,force:true,maxRetries:3});
}
