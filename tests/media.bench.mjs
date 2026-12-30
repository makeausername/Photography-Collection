// Run from the project root with Chrome and Playwright. Optional first argument
// is a directory for screenshots. Never start the server against a real library.
import { openPortfolio } from '../lib/database.mjs';
import { prepareWorkImages } from '../lib/work-images.mjs';
import { mkdtemp, readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

const { chromium } = createRequire(import.meta.url)('playwright');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const dir = await mkdtemp(path.join(os.tmpdir(),'portfolio-http-'));
const port = 46000 + Math.floor(Math.random()*6000);
const url = 'http://127.0.0.1:'+port, password = randomUUID(), output = process.argv[2];
const log = data => console.log(JSON.stringify(data));
let browser, server;

async function seed() {
  await mkdir(path.join(dir,'uploads'));
  const storage = {put:(key,data)=>writeFile(path.join(dir,key),data),remove:async()=>{}};
  const works = [];
  const id = () => '00000000-0000-4000-8000-'+String(works.length+1).padStart(12,'0');
  for (const name of ['seljalandsfoss','wan-caza-dunes','moraine-lake']) {
    const file = await prepareWorkImages(await readFile('demo/'+name+'.jpg'),'photo',storage);
    for (let j=0;j<10;j++) works.push({...file,kind:'photo',status:'published',category:'山川湖海',
      id:id(),title:name+j,location:name});
  }
  const raw = await readFile('demo/jordan-pond-panorama.jpg');
  const pano = {...await prepareWorkImages(raw,'panorama',storage),id:id(),kind:'panorama',
    status:'published',title:'Pano',category:'山川湖海'};
  works.push(pano);
  const repo = openPortfolio(dir);
  try {
    const db = repo.load();
    repo.save({...db,works,settings:{...db.settings,heroAutoplay:'off'}});
  } finally { repo.close(); }
  return {works,pano};
}

async function sample(name,route,accept='image/webp',count=25) {
  const request = async () => {
    const start = performance.now();
    const res = await fetch(url+route,{headers:{accept}});
    assert.equal(res.status,200,route);
    const bytes = Buffer.from(await res.arrayBuffer());
    return {ms:performance.now()-start,bytes};
  };
  const first = await request(), times = [];
  for (let i=0;i<count;i++) times.push((await request()).ms);
  times.sort((a,b)=>a-b);
  log({name,bytes:first.bytes.length,first:+first.ms.toFixed(2),
    median:+times[Math.floor(count/2)].toFixed(2), p95:+times[Math.floor(count*.95)].toFixed(2),
    hash:accept.startsWith('image/') ? digest(first.bytes) : undefined});
}

async function visit(width,route) {
  const mobile = width===390;
  const page = await browser.newPage({viewport:{width,height:844},deviceScaleFactor:mobile?3:1,
    isMobile:mobile,hasTouch:mobile,reducedMotion:'reduce'});
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url+route,{waitUntil:'networkidle'});
  if (route==='/admin') {
    await page.fill('#login-password',password);
    await page.click('#login-button');
    await page.waitForSelector('#dashboard');
    if (!await page.isVisible('#studio-tabs')) await page.click('#studio-menu');
    await page.click('[data-tab="work-panel"]');
    await page.waitForSelector('.admin-card');
    await page.waitForLoadState('networkidle');
  }
  await page.evaluate(async()=>{
    await document.fonts.ready;
    await Promise.all([...document.images].filter(i=>i.getBoundingClientRect().top<innerHeight &&
      i.getBoundingClientRect().width>0).map(i=>i.decode()));
  });
  const layout = await page.evaluate(()=>[...document.body.querySelectorAll('*')].flatMap(el=>{
    const {x,y,width,height} = el.getBoundingClientRect();
    return width && height ? [[el.tagName,x,y,width,height]] : [];
  }));
  if (output) await page.screenshot({path:path.join(output,width+route.replaceAll('/','_')+'.png'),animations:'disabled'});
  const usage = () => page.evaluate(()=>{
    const all = performance.getEntriesByType('resource');
    const images = all.filter(r=>r.name.includes('/media/'));
    const assets = all.filter(r=>/\.(js|css)$/.test(new URL(r.name).pathname));
    const sum = (list,key) => list.reduce((n,r)=>n+r[key],0);
    return {requests:all.length,assetBytes:sum(assets,'encodedBodySize'),
      assetTransfer:sum(assets,'transferSize'),mediaTransfer:sum(images,'transferSize'),
      sphere:assets.some(r=>r.name.includes('sphere.js'))};
  });
  const first = await usage();
  await page.goto(url+route,{waitUntil:'networkidle'});
  log({width,route,layout:digest(JSON.stringify(layout)),first,repeat:await usage()});
  assert.deepEqual(errors,[]);
  await page.close();
}

try {
  const {works,pano} = await seed();
  server = spawn(process.execPath,['server.mjs'],{windowsHide:true,env:{...process.env,
    DATA_DIR:dir,HOST:'127.0.0.1',PORT:String(port),NODE_ENV:'production',STORAGE_PROVIDER:'local',
    BACKUP_DIR:'',ADMIN_PASSWORD:password,PUBLIC_BASE_URL:'',TRUST_PROXY:''},stdio:['ignore','pipe','inherit']});
  await once(server.stdout,'data',{signal:AbortSignal.timeout(15000)});
  let sphere;
  for (let i=0;i<120;i++) {
    sphere = (await fetch(url+'/api/panorama/'+pano.id).then(r=>r.json())).sphere;
    if (sphere.state==='ready') break;
    await delay(150);
  }
  assert.equal(sphere.state,'ready');
  await delay(8500); // Same idle period for both versions. First visit is not cold server startup.
  await sample('home','/','text/html');
  await sample('site','/api/site','application/json');
  await sample('library','/api/library','application/json');
  const src = '/media/'+works[0].id;
  await sample('cover',src+'/image.jpg');
  await sample('mobile',src+'/image.jpg?w=1600');
  await sample('jpeg',src+'/image.jpg','image/jpeg',7);
  await sample('card',src+'/preview.jpg?w=960');
  for (const i of [10,20]) await sample('cover'+i,'/media/'+works[i].id+'/image.jpg');
  const hd = '/panorama/'+pano.id+'/hd/'+sphere.revision;
  await sample('base',hd+'/base.webp');
  await sample('tile',hd+'/3/2/2.webp');
  browser = await chromium.launch({channel:'chrome',headless:true,args:['--disable-gpu']});
  for (const width of [390,1360]) {
    for (const route of ['/','/works','/panoramas','/admin','/work/'+works[0].id]) await visit(width,route);
  }
} finally {
  await browser?.close();
  if (server?.exitCode===null) {
    const wait = once(server,'exit');
    server.kill();
    await wait;
  }
  await rm(dir,{recursive:true,force:true,maxRetries:3});
}
