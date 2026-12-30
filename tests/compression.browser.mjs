// Run with Playwright on NODE_PATH and Chrome installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID,createHash } from 'node:crypto';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const {chromium}=createRequire(import.meta.url)('playwright');
test('浏览器本地优化、画质对比、混合队列、跨画质查重及替换',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'portfolio-compress-'));
  const port=String(41000+Math.floor(Math.random()*3000));
  const base='http://127.0.0.1:'+port,password=randomUUID();
  const server=spawn(process.execPath,['server.mjs'],{
    cwd:path.resolve(import.meta.dirname,'..'),windowsHide:true,
    env:{...process.env,HOST:'127.0.0.1',PORT:port,DATA_DIR:dir,ADMIN_PASSWORD:password,STORAGE_PROVIDER:'local',BACKUP_DIR:'',TRUST_PROXY:'',PUBLIC_BASE_URL:''},
    stdio:['ignore','pipe','inherit']
  });
  let browser;
  t.after(async()=>{
    await browser?.close();
    if(server.exitCode===null && !server.signalCode){
      const stopped=once(server,'exit');server.kill();await stopped;
    }
    await rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  await once(server.stdout,'data',{signal:AbortSignal.timeout(15000)});
  browser=await chromium.launch({channel:'chrome',headless:true});
  const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const errors=[],posted=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(15000);
  await p.goto(base+'/admin');
  await p.fill('#login-password',password);
  await p.click('#login-button');
  await p.waitForSelector('#dashboard');
  if(!await p.isVisible('#studio-tabs'))await p.click('#studio-menu');
  await p.click('[data-tab="work-panel"]');
  await p.route('**/api/works',route=>{
    if(route.request().method()==='POST')posted.push(route.request().postDataBuffer());
    return route.continue();
  });
  const raw=await sharp('demo/seljalandsfoss.jpg').resize(4608)
    .withExif({IFD0:{Artist:'PRIVATE-NAME'},IFD2:{DateTimeOriginal:'2025:06:18 10:11:12'}}).jpeg({quality:99}).toBuffer();
  const panorama=await sharp('demo/jordan-pond-panorama.jpg').withExif({IFD0:{Artist:'PRIVATE-NAME'}}).jpeg({quality:94}).toBuffer();
  const first={name:'waterfall.jpg',mimeType:'image/jpeg',buffer:raw};
  await p.click('#new-work');
  assert.equal(await p.inputValue('#upload-quality'),'studio');
  await p.selectOption('#upload-category',{index:1});
  await p.setInputFiles('#photo-input',[first,{name:'lake.jpg',mimeType:'image/jpeg',buffer:panorama}]);
  await p.waitForSelector('#start-upload:enabled');
  await p.click('#queue-compact');
  await p.selectOption('[aria-label="作品类型：lake.jpg"]','panorama');
  assert.equal(await p.locator('.quality-compare:visible').count(),1);
  await p.click('.quality-compare:visible');
  await p.waitForSelector('.quality-stage:visible');
  assert.match(await p.innerText('#quality-dialog p'),/4608.*3840/);
  for(const [width,height] of [[390,844],[1360,860],[320,568]]){
    await p.setViewportSize({width,height});
    await p.click('.quality-zoom');
    await p.locator('.quality-stage').evaluate(el=>{el.scrollLeft+=30;});
    await p.waitForFunction(()=>{
      const frame=document.querySelector('.quality-frame'),stage=frame.parentElement;
      return frame.clientWidth===3840 && Math.abs(parseFloat(getComputedStyle(frame,'::after').left)-stage.scrollLeft-stage.clientWidth/2)<2;
    });
    await p.click('.quality-zoom');
    await p.waitForFunction(()=>{
      const frame=document.querySelector('.quality-frame'),stage=frame.parentElement;
      return stage.scrollWidth===stage.clientWidth && Math.abs(parseFloat(getComputedStyle(frame,'::after').left)-frame.clientWidth/2)<2;
    });
    assert.ok(await p.locator('#quality-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if(process.env.QUALITY_SCREENSHOTS)await p.screenshot({path:'data/quality-'+width+'.png'});
  }
  await p.locator('.quality-controls input').press('ArrowRight');
  assert.equal(await p.inputValue('.quality-controls input'),'51');
  await p.keyboard.press('Escape');
  assert.equal(posted.length,0);
  await p.click('#start-upload');
  await p.waitForSelector('#organize-batch:visible',{timeout:45000});
  assert.equal(posted.length,2);
  assert.ok(posted[0].includes('image/webp') && posted[0].length<raw.length);
  assert.ok(posted[1].includes('image/jpeg'));
  assert.ok(posted.every(body=>!body.includes('PRIVATE-NAME')));
  const library=async()=> (await (await p.request.get(base+'/api/admin/portfolio')).json()).works;
  const works=await library();
  const photo=works.find(w=>w.kind==='photo'),pano=works.find(w=>w.kind==='panorama');
  assert.equal(photo.year,'2025-06-18');
  assert.equal(photo.width,3840);
  assert.equal(photo.sourceHash,createHash('sha256').update(raw).digest('hex'));
  assert.equal(pano.width,4096);
  const master=await readFile(path.join(dir,photo.image));
  assert.ok(posted[0].includes(master),'WebP was encoded again');
  const jpeg=await readFile(path.join(dir,pano.image));
  assert.ok(posted[1].includes(jpeg));
  assert.ok((await sharp(jpeg).raw().toBuffer()).equals(await sharp(panorama).raw().toBuffer()));
  t.diagnostic('JPEG '+raw.length+' bytes -> WebP '+master.length+' bytes, panorama '+panorama.length+' -> '+jpeg.length);
  await p.click('#upload-dialog .dialog-actions .close-upload');
  await p.click('#new-work');
  await p.selectOption('#upload-category',{index:1});
  await p.selectOption('#upload-quality','small');
  await p.setInputFiles('#photo-input',first);
  await p.click('#start-upload:enabled');
  await p.getByText('仍要另存一份',{exact:true}).waitFor();
  assert.equal((await library()).length,2);
  p.once('dialog',d=>d.accept());
  await p.click('#upload-dialog .dialog-actions .close-upload');
  await p.setViewportSize({width:1360,height:860});
  await p.fill('#work-search','waterfall');
  await p.locator('.admin-card-actions button').first().click();
  await p.click('.replace-image-box summary');
  assert.equal(await p.inputValue('#replace-image-form [name=qualityMode]'),'studio');
  await p.selectOption('#replace-image-form [name=qualityMode]','small');
  await p.setInputFiles('#replace-image-form input[type=file]',first);
  await p.click('#replace-compare');
  await p.waitForSelector('.quality-stage:visible');
  assert.match(await p.innerText('#quality-dialog p'),/2560/);
  await p.click('.quality-close');
  await p.click('#replace-image-form button.secondary');
  await p.waitForFunction(()=>document.querySelector('#work-message').textContent.includes('图片已替换'));
  const updated=(await library()).find(w=>w.id===photo.id);
  assert.equal(updated.width,2560);
  assert.equal(updated.title,photo.title);
  assert.notEqual(updated.image,photo.image);
  await p.keyboard.press('Escape');
  await p.fill('#work-search','lake');
  if(!await p.isVisible('#filter-kind'))await p.click('#filter-toggle');
  await p.selectOption('#filter-kind','panorama');
  await p.locator('.admin-card-actions button').first().click();
  await p.click('.replace-image-box summary');
  assert.ok(await p.isHidden('#replace-quality-field'));
  assert.ok(await p.isVisible('#replace-pano-note'));
  await p.setInputFiles('#replace-image-form input[type=file]','demo/jordan-pond-panorama.jpg');
  await p.click('#replace-image-form button.secondary');
  await p.waitForFunction(()=>document.querySelector('#work-message').textContent.includes('图片已替换'));
  const newPano=(await library()).find(w=>w.id===pano.id);
  assert.deepEqual([newPano.width,newPano.height],[4096,2048]);
  assert.notEqual(newPano.image,pano.image);
  assert.match(newPano.image,/\.jpg$/);
  await p.keyboard.press('Escape');
  await p.click('#new-work');
  await p.selectOption('#upload-category',{index:1});
  await p.setInputFiles('#photo-input',{name:'invalid.jpg',mimeType:'image/jpeg',buffer:Buffer.from('broken')});
  const count=posted.length;
  await p.click('#start-upload:enabled');
  await p.waitForSelector('#queue-issues:visible');
  assert.equal(posted.length,count,'could not optimize but still transmitted original bytes');
  await t.test('原分辨率、竖图纠正、浏览器无 WebP 编码器和编码失败',async()=>{
    const input=await sharp('demo/moraine-lake.jpg').withMetadata({orientation:6}).jpeg().toBuffer();
    const fileField=p.locator('#replace-image-form input[type=file]');
    await fileField.setInputFiles({name:'portrait.jpg',mimeType:'image/jpeg',buffer:input});
    const result=await fileField.evaluate(async field=>{
      const { optimizePhoto }=await import('/admin-compression.js');
      const file=field.files[0];
      const full=await optimizePhoto(file,'photo','full');
      const original=HTMLCanvasElement.prototype.toBlob;
      try{
        HTMLCanvasElement.prototype.toBlob=function(cb,type,q){
          return original.call(this,cb,type==='image/webp'?'image/png':type,q);
        };
        const fallback=await optimizePhoto(file,'photo','studio');
        HTMLCanvasElement.prototype.toBlob=cb=>cb(null);
        const failed=await optimizePhoto(file,'photo','studio').then(()=>false,()=>true);
        return {full:[full.width,full.height,full.orientation,full.blob.type],
          fallback:[fallback.width,fallback.height,fallback.orientation,fallback.blob.type],failed};
      }finally{HTMLCanvasElement.prototype.toBlob=original;}
    });
    assert.deepEqual(result,{full:[1536,2048,6,'image/jpeg'],fallback:[1536,2048,1,'image/jpeg'],failed:true});
  });
  assert.deepEqual(errors,[]);
});
