import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import {unpackBases} from '../public/panorama-stream.js';
import { Readable } from 'node:stream';
const root = path.resolve(import.meta.dirname, '..');
const base = 'http://127.0.0.1:4187';
const password = randomBytes(24).toString('hex');
let server, cookie, dir;
async function start() {
  server = spawn(process.execPath, ['server.mjs'], { cwd: root, env: { ...process.env, DATA_DIR: dir, PORT: '4187', HOST: '127.0.0.1', ADMIN_PASSWORD: '', TRUST_PROXY: '', STORAGE_PROVIDER:'local', BACKUP_DIR:'', PUBLIC_BASE_URL:'' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(Error('测试服务器启动超时')), 10000); server.stdout.once('data', () => { clearTimeout(timer); resolve(); }); server.once('exit', code => { clearTimeout(timer); reject(Error('启动失败 ' + code)); }); server.once('error', reject); });
}
async function stop() { if (!server || server.exitCode !== null) return; const done = new Promise(resolve => server.once('exit', resolve)); server.kill(); await done; }
function rawRequest(url, method = 'GET', body, authenticated = true, origin = base) { return fetch(base + url, { method, headers: { ...(method !== 'GET' ? { Origin: origin } : {}), ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...(authenticated && cookie ? { Cookie: cookie } : {}) }, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined }); }
// Normal edits start from a fresh admin view. Conflict tests use rawRequest
// to send the exact version held by each independent editor.
async function request(url,method='GET',body,authenticated=true,origin=base){
  if(authenticated&&cookie&&method==='PUT'&&['/api/settings','/api/hero','/api/featured','/api/admin/backups'].includes(url)){
    const plan=url==='/api/admin/backups';
    const state=await rawRequest(plan?url:'/api/admin/portfolio').then(r=>r.json());
    body={editVersion:plan?state.editVersion:state.versions?.[url.slice(5)],...body};
  }
  const match=url.match(/^\/api\/(works|series|admin\/trash)\/([^/]+)(?:\/(image|restore))?$/);
  if(match&&authenticated&&method!=='GET'&&cookie){
    const state=await rawRequest('/api/admin/portfolio').then(r=>r.json());
    const list=state[match[1]==='admin/trash'?'trash':match[1]]||[];
    if(match[2]==='batch'){
      body={versions:Object.fromEntries(list.map(w=>[w.id,w.editVersion])),...body};
    }else{
      const editVersion=list.find(w=>w.id===match[2])?.editVersion;
      if(body instanceof FormData){if(editVersion&&!body.has('editVersion'))body.set('editVersion',editVersion);}
      else body={editVersion,...body};
    }
  }
  return rawRequest(url,method,body,authenticated,origin);
}
test('中文后台上传、访问控制、持久化及删除', async t => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'photo-portfolio-test-')); await start(); t.after(stop);
  await t.test('前后台静态文件指纹、gzip、旧版本回退与 HTML 缓存隔离', async () => {
    for (const [route,name] of [['/','gallery'],['/admin','admin']]) {
      const page = await request(route);
      assert.doesNotMatch(page.headers.get('cache-control') || '',/immutable/);
      const html = await page.text();
      const script = html.match(/src="(\/(?:gallery|admin)\.js\?v=[a-f0-9]{20})"/)[1];
      assert.ok(script.startsWith('/'+name+'.js'));
      const css = html.match(/href="(\/style\.css\?v=[a-f0-9]{20})"/)[1];
      for (const file of [script,css]) {
        const fresh = await fetch(base+file,{headers:{'Accept-Encoding':'gzip'}});
        assert.equal(fresh.headers.get('content-encoding'),'gzip');
        assert.match(fresh.headers.get('cache-control'),/immutable/);
        const uncompressed = await fetch(base+file,{headers:{'Accept-Encoding':'identity'}});
        assert.equal(uncompressed.headers.get('content-encoding'), null);
        assert.equal(await fresh.text(),await uncompressed.text());
        assert.equal((await request(file+'0')).headers.get('cache-control'),'no-cache');
      }
    }
  });
  await t.test('公共页面可直接访问且仅包含对应栏目', async () => {
    for (const [route, section] of [['/works', 'works'], ['/panoramas', 'panoramas'], ['/about', 'about']]) {
      const response = await request(route, 'GET', undefined, false);
      assert.equal(response.status, 200);
      const html = await response.text();
      assert.match(html, new RegExp(`<section id="${section}"`));
      assert.equal((html.match(/<h1\b/g) || []).length, 1);
      assert.match(html, new RegExp(`href="${route}" aria-current="page"`));
      assert.ok(!html.includes('{{'));
      for (const other of ['works', 'panoramas', 'about'].filter(name => name !== section)) {
        assert.ok(!html.includes(`<section id="${other}"`));
      }
    }
    const home = await request('/').then(r => r.text());
    for (const section of ['works', 'panoramas', 'about']) assert.ok(home.includes(`<section id="${section}"`));
    assert.equal((await request('/missing-page')).status, 404);
  });
  await t.test('首次设置与登录保护', async () => {
    assert.equal((await request('/api/session').then(r => r.json())).setupRequired, true);
    assert.equal((await request('/api/settings', 'PUT', { name: '非法修改' }, false)).status, 401);
    assert.equal((await request('/api/setup', 'POST', { password }, false, 'https://example.com')).status, 403);
    assert.equal((await request('/api/setup', 'POST', { password: 'short' }, false)).status, 400);
    const result = await request('/api/setup', 'POST', { password }, false); assert.equal(result.status, 200); cookie = result.headers.get('set-cookie').split(';')[0];
    assert.match(result.headers.get('set-cookie'), /HttpOnly/); assert.match(result.headers.get('set-cookie'), /SameSite=Strict/);
    assert.equal((await request('/api/setup', 'POST', { password }, false)).status, 409);
    assert.equal((await request('/data/admin.json')).status, 404);
    assert.equal((await request('/api/login', 'POST', { password: 'incorrect' }, false)).status, 401);
  });
  let photo, pano;
  const jpeg = await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#416d52' } }).jpeg().toBuffer();
  const eq = await sharp({ create: { width: 2048, height: 1024, channels: 3, background: '#5686ac' } }).jpeg().toBuffer();
  function form(buffer, kind) { const f = new FormData(); f.set('photo', new Blob([buffer], { type: 'image/jpeg' }), '测试.jpg'); f.set('title', '中文作品'); f.set('category', '测试分类'); f.set('kind', kind); f.set('status', 'published'); f.set('allowDuplicate', 'true'); return f; }
  await t.test('200 MB 照片可上传并压缩，超过一字节拒绝', async () => {
    // Stream a small valid JPEG with padding: exercise the real multipart boundary
    // without allocating another 200 MiB fixture in the test process.
    async function paddedUpload(size) {
      const boundary = 'photo-size-boundary';
      const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="title"\r\n\r\n大小测试\r\n--${boundary}\r\nContent-Disposition: form-data; name="category"\r\n\r\n测试\r\n--${boundary}\r\nContent-Disposition: form-data; name="photo"; filename="large.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`);
      const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
      const padding = Buffer.alloc(64 * 1024);
      async function* body() {
        yield head; yield jpeg;
        for (let left = size - jpeg.length; left > 0; left -= padding.length) yield padding.subarray(0, Math.min(left, padding.length));
        yield tail;
      }
      return fetch(base + '/api/works', {method:'POST', duplex:'half', headers:{Origin:base, Cookie:cookie, 'Content-Type':`multipart/form-data; boundary=${boundary}`, 'Content-Length':String(head.length + size + tail.length)}, body:Readable.from(body())});
    }
    const accepted = await paddedUpload(200 * 1024 * 1024);
    assert.equal(accepted.status, 201);
    const work = await accepted.json();
    const stored = await request(work.image);
    assert.equal(stored.status, 200);
    assert.ok((await stored.arrayBuffer()).byteLength < 1024 * 1024);
    const rejected = await paddedUpload(200 * 1024 * 1024 + 1);
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).error, '图片不能超过 200 MB');
    assert.equal((await request('/api/works/'+work.id, 'DELETE')).status, 200);
    assert.equal((await request('/api/admin/trash/'+work.id, 'DELETE', {confirm:true})).status, 200);
  });
  await t.test('验证图片格式及全景比例', async () => {
    assert.equal((await request('/api/works', 'POST', form(jpeg, 'photo'), false)).status, 401);
    assert.equal((await request('/api/works', 'POST', form(jpeg, 'panorama'))).status, 400);
    assert.equal((await request('/api/works', 'POST', form(Buffer.from('<script>bad</script>'), 'photo'))).status, 400);
    const result = await request('/api/works', 'POST', form(jpeg, 'photo')); assert.equal(result.status, 201); photo = await result.json();
    const pr = await request('/api/works', 'POST', form(eq, 'panorama')); assert.equal(pr.status, 201); pano = await pr.json();
    assert.equal((await request(photo.image)).status, 200); assert.equal((await request(pano.preview)).status, 200);
  });
  await t.test('私有全景母版与新引擎分级接口校验版本、发布状态和管理权限',async()=>{
    assert.match(pano.image,/\.jpg$/);
    const privateJpeg=Buffer.from(await (await request(pano.image)).arrayBuffer());
    assert.deepEqual(await sharp(privateJpeg).raw().toBuffer(),await sharp(eq).raw().toBuffer());
    assert.equal((await request(pano.image,'GET',undefined,false)).status,404);
    const config=await request('/api/panorama/'+pano.id).then(r=>r.json());
    const prefix='/panorama/'+pano.id+'/hd/'+config.sphere.revision;
    const url=prefix+'/base.webp';
    const image=await rawRequest(url,'GET',undefined,false);
    assert.equal(image.status,200);
    assert.match(image.headers.get('cache-control'),/no-store/);
    assert.equal((await sharp(Buffer.from(await image.arrayBuffer())).metadata()).width,2048);
    assert.equal((await request(prefix+'/3/0/0.webp')).status,404);
    assert.equal((await request('/api/admin/tiles/'+pano.id+'?engine=sphere','POST',{},false)).status,401);
    assert.equal((await request('/api/admin/tiles/'+pano.id+'?engine=sphere')).status,200);
    await request('/api/works/'+pano.id,'PUT',{status:'draft'});
    assert.equal((await request(url)).status,404);
    assert.equal((await rawRequest('/api/admin'+url,'GET',undefined,false)).status,401);
    assert.equal((await request('/api/admin'+url)).status,200);
    await request('/api/works/'+pano.id,'PUT',{status:'published',panoramaMode:'tiles'});
    assert.equal((await request(url)).status,404);
    await request('/api/works/'+pano.id,'PUT',{panoramaMode:'auto'});
  });
  await t.test('多个漫游热点只向访客展示已发布目标，保留旧单点格式并拒绝无效目标',async()=>{
    const item=await request('/api/works','POST',form(eq,'panorama')).then(r=>r.json());
    const update=changes=>request('/api/works/'+pano.id,'PUT',changes);
    const get=()=>request('/api/panorama/'+pano.id).then(r=>r.json());
    const point={id:item.id,yaw:-40,pitch:12};
    assert.equal((await update({extraHotspots:[{...point,id:pano.id}]})).status,400);
    assert.equal((await update({extraHotspots:[{...point,pitch:91}]})).status,400);
    assert.equal((await update({extraHotspots:Array(12).fill(point)})).status,400);
    assert.equal((await update({extraHotspots:[point,point]})).status,400);
    assert.equal((await update({hotspotTarget:item.id,hotspotYaw:179,extraHotspots:[{...point,yaw:-179,pitch:0}]})).status,400);
    assert.equal((await update({hotspotTarget:item.id,hotspotPitch:7,extraHotspots:[point]})).status,200);
    const cfg=await get();
    assert.equal(cfg.hotspots.length,2);
    assert.deepEqual(cfg.hotspot,cfg.hotspots[0]);assert.equal(cfg.hotspots[1].yaw,-40);
    await request('/api/works/'+item.id,'PUT',{status:'draft'});
    assert.deepEqual((await get()).hotspots,[]);
    const detail=await request('/api/work/'+pano.id).then(r=>r.json());
    assert.equal('extraHotspots' in detail.work,false);
    await update({hotspotTarget:'',extraHotspots:[]});
    await request('/api/works/'+item.id,'DELETE');
    await request('/api/admin/trash/'+item.id,'DELETE',{confirm:true});
  });
  await t.test('逐张编辑和统一资料原子保存，拒绝越界或空标题',async()=>{
    const batch=rows=>request('/api/works/batch','PATCH',{ids:[photo.id,pano.id],changes:{location:'共同地点'},rows});
    assert.equal((await batch({[pano.id]:{title:' '}})).status,400);
    assert.equal((await batch({outside:{title:'越界'}})).status,400);
    assert.equal((await batch({[photo.id]:{status:'draft'}})).status,400);
    const before=await request('/api/admin/portfolio').then(r=>r.json());
    assert.notEqual(before.works.find(w=>w.id===photo.id).location,'共同地点');
    const result=await batch({[pano.id]:{location:'例外地点'}}).then(r=>r.json());
    assert.equal(result.works.find(w=>w.id===photo.id).location,'共同地点');
    assert.equal(result.works.find(w=>w.id===pano.id).location,'例外地点');
    await batch({[photo.id]:{location:photo.location},[pano.id]:{location:pano.location}});
  });
  await t.test('授权链接、筛选、全景分块和统计访问隔离',async()=>{
    assert.equal((await request('/api/works/'+photo.id,'PUT',{vcgLicenseUrl:'javascript:alert(1)'})).status,400);
    assert.equal((await request('/api/works/'+photo.id,'PUT',{vcgLicenseUrl:'https://example.com/photo',year:'2026',location:'四川'})).status,200);
    const html=await request('/work/'+photo.id).then(r=>r.text());assert.match(html,/data-license/);assert.match(html,/ImageObject/);
    assert.equal((await request('/api/library?location='+encodeURIComponent('四川')+'&year=2026').then(r=>r.json())).total,1);
    assert.equal((await request('/api/library-facets').then(r=>r.json())).years.includes('2026'),true);
    await request('/api/works/'+pano.id,'PUT',{panoramaMode:'tiles'});
    assert.equal((await request('/api/panorama/'+pano.id).then(r=>r.json())).type,'multires');
    const jobs='/api/admin/tiles/'+pano.id;
    assert.equal((await request(jobs,'POST',{},false)).status,401);
    assert.equal((await request(jobs,'POST',{})).status,200);
    let state;
    for(let i=0;i<100;i++){
      state=await request(jobs+'?poll=1').then(r=>r.json());
      if(state.state!=='running')break;
      await new Promise(resolve=>setTimeout(resolve,75));
    }
    assert.deepEqual(state,{state:'ready',count:6});
    assert.equal((await request('/api/works/'+pano.id,'PUT',{hfov:200})).status,400);
    const angle=await request('/api/works/'+pano.id,'PUT',{yaw:-60,pitch:5,hfov:78}).then(r=>r.json());
    assert.equal(angle.yaw,-60);
    const {baseRevision}=await request('/api/panorama/'+pano.id).then(r=>r.json());
    const bundle='/panorama/'+pano.id+'/base?v='+baseRevision;
    const packed=await request(bundle,'GET',undefined,false);
    assert.equal(packed.status,200);
    assert.match(packed.headers.get('cache-control'),/no-store/);
    const contents=await packed.arrayBuffer();
    const faces=unpackBases(pano.id,contents);
    assert.equal(faces.size,6);
    for(const [url,blob] of faces){
      const image=Buffer.from(await blob.arrayBuffer());
      assert.equal((await sharp(image).metadata()).width,512);
      assert.deepEqual(image,Buffer.from(await (await request(url)).arrayBuffer()));
    }
    assert.throws(()=>unpackBases(pano.id,contents.slice(0,-5)));
    assert.equal((await request(bundle+'old')).status,409);
    const tile=await request('/panorama/'+pano.id+'/1/f/0/0.webp');assert.equal(tile.status,200);assert.equal((await sharp(Buffer.from(await tile.arrayBuffer())).metadata()).width,512);
    assert.equal((await request('/panorama/'+pano.id+'/99/f/0/0.webp')).status,404);
    await request('/api/works/'+pano.id,'PUT',{status:'draft'});
    assert.equal((await request(bundle)).status,404);
    assert.equal((await request('/panorama/'+pano.id+'/1/f/0/0.webp')).status,404);await request('/api/works/'+pano.id,'PUT',{status:'published',panoramaMode:'auto'});
    assert.equal((await request('/api/admin/insights','GET',undefined,false)).status,401);
    await request('/api/events','POST',{event:'view',work:photo.id},false);await request('/api/events','POST',{event:'view',work:photo.id},false);
    const report=await request('/api/admin/insights').then(r=>r.json());
    assert.equal(report.totals.view,1);
    assert.equal(report.daily.length,30);
    assert.equal(report.daily.at(-1).view,1);
    assert.equal((await request('/api/admin/insights?days=90').then(r=>r.json())).daily.length,90);
    assert.equal((await request('/api/admin/insights?days=0')).status,400);
    assert.equal((await request('/api/events','POST',{event:'view',work:'missing'},false)).status,404);
  });
  await t.test('随记真实路由鉴权、图片可读及公开入口撤回',async()=>{
    assert.equal((await request('/api/admin/journal','POST',{},false)).status,401);
    assert.equal((await request('/api/admin/journal','POST',{},true,'https://example.com')).status,403);
    let entry=await request('/api/admin/journal','POST',{}).then(r=>r.json());
    const draft={...entry.draft,title:'测试随记',coverWorkId:photo.id,blocks:[{type:'text',text:'文章正文'},{type:'image',workId:photo.id,caption:'照片图注'}]};
    entry=await request('/api/admin/journal/'+entry.id,'PUT',{revision:entry.revision,draft,action:'publish'}).then(r=>r.json());
    const html=await request('/journal/'+entry.id).then(r=>r.text());assert.match(html,/文章正文/);
    const source=html.match(/<figure>[\s\S]*?<img src="([^"]+)"/)[1];assert.equal((await request(source)).status,200);
    const card=html.match(/property="og:image" content="([^"]+)"/)[1];assert.equal((await request(new URL(card).pathname)).status,200);
    assert.match(await request('/').then(r=>r.text()),/id="journal"/);assert.ok((await request('/sitemap.xml').then(r=>r.text())).includes('/journal/'+entry.id));
    assert.ok(!(await request('/api/site').then(r=>r.text())).includes('文章正文'));
    await request('/api/admin/journal/'+entry.id,'PUT',{revision:entry.revision,draft,action:'unpublish'});
    assert.equal((await request('/journal/'+entry.id)).status,404);assert.ok(!(await request('/').then(r=>r.text())).includes('id="journal"'));assert.ok(!(await request('/sitemap.xml').then(r=>r.text())).includes('/journal/'+entry.id));
  });
  await t.test('编辑信息、顺序、网站名称', async () => {
    const edited = await request('/api/works/' + photo.id, 'PUT', { title: '<img src=x onerror=alert(1)>', category: '中文分类', description: '描述\n第二行', location: '测试地点' }); assert.equal(edited.status, 200);
    assert.equal((await request(`/api/works/${photo.id}/first`, 'POST', {})).status, 200);
    assert.equal((await request('/api/settings', 'PUT', { name: '测试摄影师', headline: '中文标题', email: 'invalid' })).status, 400);
    assert.equal((await request('/api/settings', 'PUT', { name: '测试摄影师', headline: '中文标题', bio: '个人介绍' })).status, 200);
    const data = await request('/api/portfolio').then(r => r.json()); assert.equal(data.works[0].id, photo.id); assert.equal(data.settings.name, '测试摄影师');
    assert.equal((await request('/api/settings', 'PUT', { name: '恶意网站' }, true, 'https://example.com')).status, 403);
  });
  await t.test('重启后作品与密码仍保留，旧会话失效', async () => {
    await stop(); await start();
    const data = await request('/api/portfolio').then(r => r.json()); assert.equal(data.works.length, 2); assert.equal(data.settings.name, '测试摄影师');
    assert.equal((await request('/api/settings', 'PUT', { name: '未授权' })).status, 401);
    const result = await request('/api/login', 'POST', { password }, false); assert.equal(result.status, 200); cookie = result.headers.get('set-cookie').split(';')[0];
    assert.ok(!(await readFile(path.join(dir, 'admin.json'), 'utf8')).includes(password));
  });
  await t.test('页脚备案直接输出、链接安全与设置清空', async () => {
    const settings = (await request('/api/portfolio').then(r => r.json())).settings;
    const configured = { ...settings, icpNumber: '沪ICP备2025140939号-1', policeNumber: '沪公网安备31000000000000号', homeIntro: '<script>test</script>', xiaohongshuUrl: 'https://www.xiaohongshu.com/user/profile/demo' };
    for (const fields of [{ xiaohongshuUrl: 'javascript:alert(1)' }, { xiaohongshuUrl: 'https://user:password@example.com/' }, { icpNumber: '<img src=x>' }, { policeNumber: '沪公网安备123号' }]) {
      assert.equal((await request('/api/settings', 'PUT', { ...configured, ...fields })).status, 400);
    }
    assert.equal((await request('/api/settings', 'PUT', configured)).status, 200);
    for (const route of ['/', '/works', '/panoramas', '/about']) {
      const html = await request(route).then(r => r.text());
      assert.match(html, /href="https:\/\/beian.miit.gov.cn\/" target="_blank" rel="noopener noreferrer">沪ICP备2025140939号-1<\/a>/);
      assert.match(html, /https:\/\/beian.mps.gov.cn\/#\/query\/webSearch\?code=31000000000000/);
      assert.match(html, /src="\/beian-police.png"/);
      assert.ok(!html.includes('href="/admin"'));
      assert.ok(!html.includes('<script>test</script>'));
      if (route === '/') assert.match(html, /&lt;script&gt;test&lt;\/script&gt;/);
    }
    assert.equal((await request('/beian-police.png')).headers.get('content-type'), 'image/png');
    await stop(); await start();
    assert.match(await request('/').then(r => r.text()), /沪ICP备2025140939号-1/);
    const result = await request('/api/login', 'POST', { password }, false);
    cookie = result.headers.get('set-cookie').split(';')[0];
    assert.equal((await request('/api/settings', 'PUT', { ...settings, icpNumber: '', policeNumber: '', homeIntro: '', xiaohongshuUrl: '' })).status, 200);
    assert.ok(!(await request('/').then(r => r.text())).includes('class="footer-filing"'));
  });
  await t.test('封面独立指定、校验与持久化', async () => {
    const settings = (await request('/api/portfolio').then(r => r.json())).settings;
    assert.equal((await request('/api/settings', 'PUT', { ...settings, coverWorkId: pano.id })).status, 400);
    assert.equal((await request('/api/settings', 'PUT', { ...settings, coverWorkId: 'missing' })).status, 400);
    assert.equal((await request('/api/settings', 'PUT', { ...settings, coverWorkId: photo.id })).status, 200);
    await request(`/api/works/${pano.id}/first`, 'POST', {});
    let data = await request('/api/portfolio').then(r => r.json());
    assert.equal(data.works[0].id, pano.id);
    assert.equal(data.settings.coverWorkId, photo.id);
    await stop(); await start();
    data = await request('/api/portfolio').then(r => r.json());
    assert.equal(data.settings.coverWorkId, photo.id);
    const result = await request('/api/login', 'POST', { password }, false);
    cookie = result.headers.get('set-cookie').split(';')[0];
  });
  await t.test('草稿隔离、批量修改、发布和上传重试', async () => {
    assert.equal((await request('/api/admin/portfolio', 'GET', undefined, false)).status, 401);
    const f = form(jpeg, 'photo'); f.delete('status'); f.set('uploadId', '11111111-1111-4111-8111-111111111111');
    const created = await request('/api/works','POST',f).then(r=>r.json());
    assert.equal(created.status,'draft');
    f.set('status','published');f.set('year','2026');f.set('title','重试时的新标题');
    const retried=await request('/api/works','POST',f).then(r=>r.json());
    assert.equal(retried.id,created.id);
    assert.equal(retried.status,'draft');
    assert.equal(retried.title,created.title);
    assert.equal(retried.year,created.year);
    const pub = await request('/api/portfolio','GET',undefined,false).then(r=>r.json());
    assert.ok(!pub.works.some(w=>w.id===created.id));
    assert.equal((await request(created.image,'GET',undefined,false)).status,404);
    assert.equal((await request(created.preview,'GET',undefined,false)).status,404);
    assert.equal((await request(created.image)).status,200);
    assert.equal((await request(created.image)).headers.get('cache-control'),'private, no-store');
    const adminData = await request('/api/admin/portfolio').then(r=>r.json());
    assert.ok(adminData.works.some(w=>w.id===created.id));
    const batch = {ids:[photo.id,created.id],changes:{category:'星空银河',location:'四川 · 牛背山'}};
    assert.equal((await request('/api/works/batch','PATCH',batch,false)).status,401);
    assert.equal((await request('/api/works/batch','PATCH',{...batch,ids:[photo.id,'missing']})).status,404);
    assert.equal((await request('/api/works/batch','PATCH',{...batch,changes:{category:''}})).status,400);
    assert.equal((await request('/api/works/batch','PATCH',{...batch,changes:{status:'unknown'}})).status,400);
    assert.equal((await request('/api/works/batch','PATCH',{...batch,changes:{title:'不允许'}})).status,400);
    assert.equal((await request('/api/works/batch','PATCH',batch)).status,200);
    let data=await request('/api/admin/portfolio').then(r=>r.json());
    assert.equal(data.works.find(w=>w.id===photo.id).title,'<img src=x onerror=alert(1)>');
    assert.equal(data.works.find(w=>w.id===created.id).category,'星空银河');
    assert.equal((await request('/api/works/batch','PATCH',{ids:[created.id],changes:{status:'published'}})).status,200);
    assert.ok((await request('/api/portfolio','GET',undefined,false).then(r=>r.json())).works.some(w=>w.id===created.id));
    assert.equal((await request(created.image,'GET',undefined,false)).status,404);
    const displayURL = `/media/${created.id}/image.jpg`;
    assert.equal((await request(displayURL,'GET',undefined,false)).status,200);
    await request('/api/works/batch','PATCH',{ids:[photo.id,created.id],changes:{status:'draft',location:''}});
    assert.equal((await request(displayURL,'GET',undefined,false)).status,404);
    assert.equal((await request('/api/portfolio').then(r=>r.json())).settings.coverWorkId,'');
    await stop(); await start();
    const login=await request('/api/login','POST',{password},false);cookie=login.headers.get('set-cookie').split(';')[0];
    data=await request('/api/admin/portfolio').then(r=>r.json());
    assert.equal(data.works.find(w=>w.id===created.id).status,'draft');
    assert.equal(data.works.find(w=>w.id===photo.id).location,'');
    assert.equal((await request(created.image,'GET',undefined,false)).status,404);
    await request('/api/works/'+created.id,'DELETE');
  });
  await t.test('展示图水印、源文件隔离、尺寸和设置生效', async () => {
    const settings = (await request('/api/admin/portfolio').then(r => r.json())).settings;
    assert.equal(settings.watermark, 'blind');
    for (const patch of [{displayMax: 9000}, {watermark: 'bad'}, {touchGuard:'bad'}, {contextGuard:'bad'}, {watermarkOpacity: 0}, {watermarkPosition: 'top'}, {copyrightNotice: {}}]) {
      assert.equal((await request('/api/settings', 'PUT', {...settings, ...patch})).status, 400);
    }
    const portrait = await sharp(path.join(root,'demo','moraine-lake.jpg')).resize(1800,3200).jpeg().toBuffer();
    const added = await request('/api/works','POST',form(portrait,'photo')).then(r=>r.json());
    const source = path.join(dir,'uploads',path.basename(added.image));
    const before = await readFile(source);
    const pub = await request('/api/portfolio','GET',undefined,false).then(r=>r.json());
    const visible = pub.works.find(w=>w.id===added.id);
    assert.ok(!JSON.stringify(pub).includes('/uploads/'));
    assert.equal((await request(added.image,'GET',undefined,false)).status,404);
    assert.equal((await request(added.preview,'GET',undefined,false)).status,404);
    const response = await request(visible.image,'GET',undefined,false);
    assert.equal(response.status,200); assert.equal(response.headers.get('cache-control'),'private, no-store');
    const marked = Buffer.from(await response.arrayBuffer());
    const meta = await sharp(marked).metadata(); assert.equal(meta.height,2560); assert.ok(meta.width<2560);
    const check=(bytes,authorized=true)=>{
      const data=new FormData();
      data.append('photo',new Blob([bytes]),'check.webp');
      return rawRequest('/api/admin/watermark/check','POST',data,authorized);
    };
    assert.equal((await check(marked,false)).status,401);
    assert.equal((await check(Buffer.from('<svg/>'))).status,400);
    assert.deepEqual(await check(marked).then(r=>r.json()),{match:{id:added.id,title:added.title}});
    assert.deepEqual(await check(before).then(r=>r.json()),{match:null});
    const revalidate = tag => fetch(base+visible.image+'?w=1600',{headers:{
      Accept:'image/webp','If-None-Match':tag,'Cache-Control':'max-age=0'
    }});
    const mobile=await fetch(base+visible.image+'?w=1600',{headers:{Accept:'image/webp'}});
    assert.equal((await sharp(Buffer.from(await mobile.arrayBuffer())).metadata()).height,1600);
    const originalTag = mobile.headers.get('etag');
    assert.match(originalTag,/^"[a-f0-9]{64}"$/);
    assert.equal(mobile.headers.get('cache-control'),'private, no-cache, must-revalidate');
    const unchanged = await revalidate(originalTag);
    assert.equal(unchanged.status,304);
    assert.equal((await unchanged.arrayBuffer()).byteLength,0);
    assert.equal((await request(visible.preview+'?w=1600')).status,400);
    assert.equal((await request('/api/settings','PUT',{...settings,displayMax:2400})).status,200);
    const legacy=await request(visible.image,'GET',undefined,false);
    assert.equal((await sharp(Buffer.from(await legacy.arrayBuffer())).metadata()).height,2400);
    const thumb = await request(visible.preview,'GET',undefined,false).then(r=>r.arrayBuffer());
    assert.equal((await sharp(Buffer.from(thumb)).metadata()).height,1200);
    assert.equal((await request('/api/settings','PUT',{...settings,watermark:'off'})).status,200);
    const unmarked=await revalidate(originalTag);
    assert.equal(unmarked.status,200);
    assert.notEqual(unmarked.headers.get('etag'),originalTag);
    await unmarked.arrayBuffer();
    const clean = Buffer.from(await request(visible.image,'GET',undefined,false).then(r=>r.arrayBuffer()));
    assert.notDeepEqual(marked,clean);
    assert.deepEqual(await check(clean).then(r=>r.json()),{match:null});
    for(const watermark of ['on','both']){
      assert.equal((await request('/api/settings','PUT',{...settings,watermark,contextGuard:'off'})).status,200);
      const changed=await request('/api/site').then(r=>r.json());
      assert.equal(changed.settings.contextGuard,'off');
      assert.equal(changed.settings.touchGuard,'on');
      const picture=Buffer.from(await request(visible.image,'GET',undefined,false).then(r=>r.arrayBuffer()));
      assert.notDeepEqual(picture,marked);
      assert.equal((await check(picture).then(r=>r.json())).match?.id,watermark==='both'?added.id:undefined);
    }
    assert.equal((await request('/api/settings','PUT',settings)).status,200);
    assert.deepEqual(Buffer.from(await request(visible.image+'?old=1','GET',undefined,false).then(r=>r.arrayBuffer())),marked);
    assert.deepEqual(await readFile(source),before);
    const panorama = pub.works.find(w=>w.id===pano.id);
    const panoramaMeta = await sharp(Buffer.from(await request(panorama.image,'GET',undefined,false).then(r=>r.arrayBuffer()))).metadata();
    assert.equal(panoramaMeta.width,2048); assert.equal(panoramaMeta.height,1024);
    assert.equal((await request(`/media/${added.id}/original.jpg`,'GET',undefined,false)).status,404);
    assert.equal((await revalidate(originalTag)).status,304);
    await request('/api/works/'+added.id,'DELETE');
    assert.equal((await revalidate(originalTag)).status,404);
    assert.equal((await request(visible.image,'GET',undefined,false)).status,404);
  });
  await t.test('WebP 存储、响应式尺寸、JPEG 兼容和缓存不重复存储', async () => {
    await request('/api/works/batch','PATCH',{ids:[photo.id],changes:{status:'published'}});
    const source = await sharp(await readFile(path.join(dir, 'uploads', path.basename(photo.image)))).metadata();
    assert.equal(source.format, 'webp');
    const adminPreview = await sharp(await readFile(path.join(dir, 'uploads', path.basename(photo.preview)))).metadata();
    assert.equal(adminPreview.format, 'webp'); assert.equal(adminPreview.width, 600);
    const url = `/media/${photo.id}/preview.jpg?w=480`;
    const response = await fetch(base+url,{headers:{Accept:'image/webp,image/jpeg;q=0.8'}});
    assert.equal(response.headers.get('content-type'),'image/webp');
    assert.match(response.headers.get('vary'),/Accept/);
    const webp = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
    assert.equal(webp.format,'webp'); assert.equal(webp.width,480);
    const cached = (await readdir(path.join(dir,'display-cache'))).sort();
    const fallback = await fetch(base+url,{headers:{Accept:'image/webp;q=0,image/jpeg'}});
    assert.equal(fallback.headers.get('content-type'),'image/jpeg');
    assert.equal((await sharp(Buffer.from(await fallback.arrayBuffer())).metadata()).width,480);
    assert.deepEqual((await readdir(path.join(dir,'display-cache'))).sort(),cached);
    assert.ok(cached.every(name=>name.endsWith('.webp')));
    assert.equal((await request(`/media/${photo.id}/preview.jpg?w=123`)).status,400);
    assert.equal((await request(`/media/${pano.id}/image.jpg?w=480`)).status,400);
    const panoramaResponse = await fetch(base+`/media/${pano.id}/image.webp`);
    const panorama = await sharp(Buffer.from(await panoramaResponse.arrayBuffer())).metadata();
    assert.equal(panorama.format,'webp'); assert.equal(panorama.width/panorama.height,2);
    await request('/api/works/batch','PATCH',{ids:[photo.id],changes:{status:'draft'}});
    assert.equal((await fetch(base+url,{headers:{Accept:'image/webp'}})).status,404);
  });
  await t.test('精选独立排序、分页搜索、系列、联系设置和服务器渲染链接', async () => {
    const added=[];
    for(let i=1;i<=8;i++){const f=form(jpeg,'photo');f.set('title','分页作品-'+i);f.set('location',i<4?'川西':'青海');f.set('category','云海雾景');added.push(await request('/api/works','POST',f).then(r=>r.json()));}
    const first=await request('/api/library?q='+encodeURIComponent('分页作品')+'&kind=photo').then(r=>r.json());
    assert.equal(first.total,8);assert.equal(first.works.length,6);assert.equal(first.pages,2);
    const second=await request('/api/library?q='+encodeURIComponent('分页作品')+'&page=2').then(r=>r.json());assert.equal(second.works.length,2);assert.ok(second.works.every(w=>!first.works.some(a=>a.id===w.id)));
    const location=await request('/api/library?q='+encodeURIComponent('川西')).then(r=>r.json());assert.equal(location.total,3);
    const ids=added.slice(0,6).map(w=>w.id);
    assert.equal((await request('/api/featured','PUT',{featuredPhotos:ids,featuredPanoramas:[pano.id]},false)).status,401);
    assert.equal((await request('/api/featured','PUT',{featuredPhotos:[...ids,added[6].id],featuredPanoramas:[]})).status,400);
    assert.equal((await request('/api/featured','PUT',{featuredPhotos:ids,featuredPanoramas:[pano.id]})).status,200);
    await request('/api/works/'+added[7].id+'/first','POST',{});
    let site=await request('/api/site').then(r=>r.json());assert.deepEqual(site.photos.map(w=>w.id),ids);assert.ok(site.categories.includes('云海雾景'));assert.ok(!JSON.stringify(site).includes('sourceHash'));assert.ok(!JSON.stringify(site).includes('/uploads/'));
    assert.ok((await request('/').then(r=>r.text())).includes('href="/work/'+ids[0]+'"'));
    const series=await request('/api/series','POST',{title:'沿途 <script>no</script>',description:'一段真实的旅途',status:'published'}).then(r=>r.json());
    assert.equal((await request('/api/works/batch','PATCH',{ids:[ids[0],ids[1],pano.id],changes:{seriesId:series.id}})).status,200);
    assert.equal((await request('/api/library?series='+series.id).then(r=>r.json())).total,2);
    const seriesHTML=await request('/series/'+series.id).then(r=>r.text());assert.ok(seriesHTML.includes('&lt;script&gt;no&lt;/script&gt;'));assert.equal((seriesHTML.match(/<h1\b/g)||[]).length,1);assert.ok(seriesHTML.includes('/work/'+ids[0]));
    // The same image can belong to several, differently ordered, public lists.
    const neighborsFor=async (id,query)=>request('/api/work/'+id+'?'+query).then(r=>r.json());
    for(const query of ['q='+encodeURIComponent('分页作品'),'sort=latest&category='+encodeURIComponent('云海雾景'),'location='+encodeURIComponent('川西')]){
      const list=await request('/api/library?'+query).then(r=>r.json());
      const rows=[...list.works];
      if(list.pages>1) rows.push(...(await request('/api/library?'+query+'&page=2').then(r=>r.json())).works);
      for(const [index,row] of rows.entries()){
        const result=await neighborsFor(row.id,'scope=library&'+query);
        assert.equal(result.total,list.total);
        assert.equal(result.position,index+1);
        assert.equal(result.previous,rows[index-1]?.id??null);
        assert.equal(result.next,rows[index+1]?.id??null);
      }
    }
    const feature=await neighborsFor(ids[0],'scope=featured');
    assert.deepEqual([feature.total,feature.next],[ids.length,ids[1]]);
    const {heroSlides}=await request('/api/site').then(r=>r.json());
    const slide=await neighborsFor(heroSlides[0].work.id,'scope=hero');
    assert.equal(slide.next,heroSlides[1]?.work.id??null);
    assert.equal(slide.total,heroSlides.length);
    const direct=await neighborsFor(ids[0],'');
    assert.equal(direct.total,2);
    const scoped=await neighborsFor(ids[0],'scope=library&series='+series.id);
    assert.equal(scoped.total,2);
    assert.equal(scoped.previous,ids[1]);
    const neighbors=await request('/api/work/'+ids[0]+'?series='+series.id).then(r=>r.json());assert.equal(neighbors.total,2);assert.equal(neighbors.previous,ids[1]);
    const settings=(await request('/api/admin/portfolio').then(r=>r.json())).settings;
    assert.equal((await request('/api/settings','PUT',{...settings,email:'test@example.com',vcgUrl:'https://www.vcg.com/example',tuchongUrl:'https://tuchong.com/example',wechat:''})).status,200);
    assert.deepEqual((await request('/api/site').then(r=>r.json())).photos.map(w=>w.id),ids);
    const about=await request('/about').then(r=>r.text());assert.ok(about.includes('mailto:test@example.com'));assert.ok(about.includes('https://www.vcg.com/example'));assert.ok(about.includes('https://tuchong.com/example'));
    const sitemap=await request('/sitemap.xml').then(r=>r.text());assert.ok(sitemap.includes('/series/'+series.id));assert.ok(sitemap.includes('/work/'+ids[0]));
    await request('/api/works/batch','PATCH',{ids:[ids[0]],changes:{status:'draft'}});
    assert.ok(!(await request('/sitemap.xml').then(r=>r.text())).includes('/work/'+ids[0]));assert.ok(!(await request('/api/site').then(r=>r.json())).photos.some(w=>w.id===ids[0]));
    await request('/api/series/'+series.id,'PUT',{title:'沿途',status:'draft'});assert.equal((await request('/series/'+series.id)).status,404);assert.equal((await request('/api/library?series='+series.id)).status,404);
    assert.match(await request('/robots.txt').then(r=>r.text()),/Sitemap:/);
    const missing=await request('/missing-page');assert.equal(missing.status,404);assert.match(await missing.text(),/找不到这个页面/);
    for(const work of added)await request('/api/works/'+work.id,'DELETE');
    await request('/api/works/batch','PATCH',{ids:[pano.id],changes:{seriesId:''}});
    await request('/api/settings','PUT',settings);
    await request('/api/featured','PUT',{featuredPhotos:[],featuredPanoramas:[]});
  });
  await t.test('封面轮播校验、独立排序、裁切持久化和下架回退', async group => {
    await request('/api/works/batch','PATCH',{ids:[photo.id],changes:{status:'published'}});
    const another=await request('/api/works','POST',form(jpeg,'photo')).then(r=>r.json());
    const slides=[{workId:another.id,x:25,y:70,mobileX:80,mobileY:35},{workId:photo.id,x:50,y:50,mobileX:50,mobileY:50}];
    assert.equal((await request('/api/hero','PUT',{slides},false)).status,401);
    for(const invalid of [[{...slides[0],workId:pano.id}],[slides[0],slides[0]],[{...slides[0],x:101}],[{...slides[0],mobileX:'20'}],Array(6).fill(slides[0]),null]) assert.equal((await request('/api/hero','PUT',{slides:invalid})).status,400);
    for (const playback of [{heroAutoplay:'yes'},{heroAutoplay:false},{heroInterval:2},{heroInterval:31},{heroInterval:7.5},{heroInterval:'bad'}]) assert.equal((await request('/api/hero','PUT',{slides,...playback})).status,400);
    assert.equal((await request('/api/hero','PUT',{slides,heroAutoplay:'off',heroInterval:10})).status,200);
    await group.test('旧窗口不能覆盖邮箱、精选和轮播，各编辑区互不干扰',async()=>{
      const read=()=>rawRequest('/api/admin/portfolio').then(r=>r.json());
      const {versions,settings}=await read();
      const fields={
        settings:{...settings,email:'new@example.org'},
        featured:{featuredPhotos:[photo.id],featuredPanoramas:[]},
        hero:{slides:[...slides].reverse(),heroInterval:10}
      };
      for(const [key,body] of Object.entries(fields)){
        const url='/api/'+key;
        assert.equal((await rawRequest(url,'PUT',body)).status,428);
        const saved=await rawRequest(url,'PUT',{...body,editVersion:versions[key]});
        assert.equal(saved.status,200);
        assert.equal((await saved.json()).editVersion,(await read()).versions[key]);
      }
      for(const [key,body] of Object.entries({
        settings:{...settings,subtitle:'older'},featured:{featuredPhotos:[another.id],featuredPanoramas:[]},hero:{slides,heroInterval:15}
      })){
        const conflict=await rawRequest('/api/'+key,'PUT',{...body,editVersion:versions[key]});
        assert.equal(conflict.status,409);
        const result=await conflict.json();assert.equal(result.code,'EDIT_CONFLICT');
        if(key==='settings')assert.equal(result.latest.email,'new@example.org');
      }
      const current=await read();
      assert.equal(current.settings.email,'new@example.org');
      assert.deepEqual(current.settings.featuredPhotos,[photo.id]);
      assert.deepEqual(current.heroSlides,[...slides].reverse());
      assert.equal(current.settings.heroInterval,10);
      assert.equal((await request('/api/settings','PUT',settings)).status,200);
      assert.equal((await request('/api/featured','PUT',{featuredPhotos:[],featuredPanoramas:[]})).status,200);
    });
    // Older callers updating only slides must preserve the playback preferences.
    assert.equal((await request('/api/hero','PUT',{slides})).status,200);
    let site=await request('/api/site').then(r=>r.json());assert.deepEqual(site.heroSlides.map(s=>s.work.id),[another.id,photo.id]);assert.equal(site.heroSlides[0].mobileX,80);assert.deepEqual(site.photos,[]);assert.equal(site.settings.heroAutoplay,'off');assert.equal(site.settings.heroInterval,10);
    assert.ok(!JSON.stringify(site.heroSlides).includes('/uploads/'));
    const home=await request('/').then(r=>r.text());assert.ok(!home.includes('hero-previous'));assert.ok(!home.includes('hero-next'));assert.ok(!home.includes('hero-position'));assert.match(home,/id="hero-toggle"/);assert.match(home,/id="photo-count" class="work-count" hidden/);assert.ok(!home.includes('>拖动查看四周。</p>'));assert.match(home,/--hero-mx:80%/);assert.match(home,new RegExp('/media/'+another.id+'/image.jpg'));assert.ok(!home.includes('<img src=x onerror=alert(1)>'));
    await stop();await start();
    const login=await request('/api/login','POST',{password},false);cookie=login.headers.get('set-cookie').split(';')[0];
    const persisted=await request('/api/admin/portfolio').then(r=>r.json());assert.deepEqual(persisted.heroSlides,slides);assert.equal(persisted.settings.heroAutoplay,'off');assert.equal(persisted.settings.heroInterval,10);
    await request('/api/works/batch','PATCH',{ids:[another.id],changes:{status:'draft'}});
    site=await request('/api/site').then(r=>r.json());assert.deepEqual(site.heroSlides.map(s=>s.work.id),[photo.id]);
    assert.equal((await request('/api/hero','PUT',{slides:[slides[0]]})).status,400);
    await request('/api/hero','PUT',{slides:[]});assert.equal((await request('/api/site').then(r=>r.json())).heroSlides.length,1);
    assert.deepEqual((await request('/api/admin/portfolio').then(r=>r.json())).heroSlides,[]);
    await request('/api/works/'+another.id,'DELETE');
  });
  await t.test('重复上传提示、个人照片、空间统计与可还原备份', async () => {
    const duplicate=form(eq,'panorama');duplicate.delete('allowDuplicate');const duplicateResponse=await request('/api/works','POST',duplicate);assert.equal(duplicateResponse.status,409);assert.equal((await duplicateResponse.json()).duplicate.id,pano.id);
    assert.equal((await request('/api/admin/storage','GET',undefined,false)).status,401);assert.equal((await request('/api/admin/backup','GET',undefined,false)).status,401);
    assert.equal((await request('/api/admin/storage/check','POST',{},false)).status,401);
    assert.equal((await request('/api/admin/storage/retry-deletes','POST',{},false)).status,401);
    assert.equal((await request('/api/admin/storage/check','POST',{})).status,200);
    const profile=new FormData();profile.set('photo',new Blob([jpeg],{type:'image/jpeg'}),'profile.jpg');assert.equal((await request('/api/profile-photo','POST',profile)).status,200);
    const publicProfile=await request('/profile.webp','GET',undefined,false);assert.equal(publicProfile.status,200);assert.equal(publicProfile.headers.get('content-type'),'image/webp');
    assert.match(await request('/about').then(r=>r.text()),/class="profile-photo"/);
    const storage=await request('/api/admin/storage').then(r=>r.json());assert.ok(storage.sourceBytes>0);assert.ok(storage.previewBytes>0);assert.ok(storage.cacheLimit>=storage.cacheBytes);
    const exported=await request('/api/admin/backup');assert.equal(exported.status,200);assert.match(exported.headers.get('content-disposition'),/attachment/);
    const backupFile=path.join(dir,'test-backup.tar.gz');await writeFile(backupFile,Buffer.from(await exported.arrayBuffer()));
    const restored=await mkdtemp(path.join(os.tmpdir(),'portfolio-restore-test-'));
    const extraction=spawnSync('tar',['-xzf',backupFile,'-C',restored],{windowsHide:true});assert.equal(extraction.status,0,extraction.stderr.toString());
    const snapshot=JSON.parse(await readFile(path.join(restored,'portfolio.json'),'utf8'));assert.equal(snapshot.works.length,(await request('/api/admin/portfolio').then(r=>r.json())).works.length);
    assert.ok((await readdir(restored)).includes('portfolio.sqlite'));
    assert.equal(storage.database,'sqlite');assert.equal(storage.provider,'local');
    assert.ok(!(await readdir(restored)).includes('admin.json'));assert.ok(!(await readdir(restored)).includes('display-cache'));
    for(const work of snapshot.works)assert.deepEqual(await readFile(path.join(restored,'uploads',path.basename(work.image))),await readFile(path.join(dir,'uploads',path.basename(work.image))));
    assert.deepEqual(await readFile(path.join(restored,'profile.webp')),await readFile(path.join(dir,'profile.webp')));
    assert.equal((await readdir(path.join(dir,'.exports'))).length,0);
  });
  await t.test('独立分享页、卡片尺寸、注入防护与隐藏后撤回', async () => {
    await request('/api/works/batch','PATCH',{ids:[photo.id],changes:{status:'published'}});
    const info = await request('/api/share/'+photo.id,'GET',undefined,false).then(r=>r.json());
    assert.equal(info.url,base+'/work/'+photo.id); assert.equal(info.local,true);
    assert.ok(!JSON.stringify(info).includes('/uploads/'));
    const html = await request('/work/'+photo.id,'GET',undefined,false).then(r=>r.text());
    assert.ok(html.includes('property="og:image"')); assert.ok(html.includes(info.card));
    assert.ok(!html.includes('<img src=x onerror=alert(1)>')); assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
    for (const [asset,width,height] of [['cover.jpg',640,640],['card.jpg',1200,630],['poster.jpg',1080,1440]]) {
      const response = await request('/work/'+photo.id+'/'+asset,'GET',undefined,false);
      assert.equal(response.status,200); assert.equal(response.headers.get('cache-control'),'private, no-store');
      const meta = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
      assert.equal(meta.width,width); assert.equal(meta.height,height);
    }
    const qr=await request('/work/'+photo.id+'/qr.svg','GET',undefined,false);
    assert.equal(qr.status,200); assert.match(await qr.text(),/<svg/);
    await request('/api/works/batch','PATCH',{ids:[photo.id],changes:{status:'draft'}});
    for (const url of ['/api/share/'+photo.id,'/work/'+photo.id,'/work/'+photo.id+'/cover.jpg','/work/'+photo.id+'/card.jpg','/work/'+photo.id+'/poster.jpg','/work/'+photo.id+'/qr.svg']) assert.equal((await request(url,'GET',undefined,false)).status,404);
  });
  await t.test('替换图片保持链接和资料，失败保留原图', async () => {
    await request('/api/works/batch','PATCH',{ids:[photo.id],changes:{status:'published'}});
    const previous=(await request('/api/admin/portfolio').then(r=>r.json())).works.find(w=>w.id===photo.id);
    const media = base+'/media/'+photo.id+'/preview.jpg?w=480';
    const old = await fetch(media,{headers:{Accept:'image/webp'}});
    assert.equal(old.status,200);
    await old.arrayBuffer();
    const invalid=await request('/api/works/'+photo.id+'/image','POST',form(Buffer.from('invalid'),'photo'));assert.equal(invalid.status,400);
    assert.equal((await request('/api/admin/portfolio').then(r=>r.json())).works.find(w=>w.id===photo.id).image,previous.image);
    assert.equal((await request('/api/works/'+pano.id+'/image','POST',form(jpeg,'photo'))).status,400);
    const changed=await sharp({create:{width:900,height:600,channels:3,background:'#7c3841'}}).jpeg().toBuffer();
    const response=await request('/api/works/'+photo.id+'/image','POST',form(changed,'photo'));assert.equal(response.status,200);
    const updated = await fetch(media,{headers:{Accept:'image/webp','If-None-Match':old.headers.get('etag'),'Cache-Control':'max-age=0'}});
    assert.equal(updated.status,200);
    assert.notEqual(updated.headers.get('etag'),old.headers.get('etag'));
    await updated.arrayBuffer();
    const replacement=(await response.json()).work;assert.notEqual(replacement.image,previous.image);assert.equal(replacement.id,photo.id);
    for(const key of ['title','category','description','status','seriesId'])assert.equal(replacement[key],previous[key]);
    assert.equal((await request(previous.image)).status,404);assert.equal((await request(replacement.image)).status,200);photo=replacement;
  });
  await t.test('系列顺序独立保存与站点、系列分享卡片', async () => {
    await request('/api/works/batch','PATCH',{ids:[photo.id],changes:{status:'published'}});
    const second=await request('/api/works','POST',form(jpeg,'photo')).then(r=>r.json());
    const series=await request('/api/series','POST',{title:'旅行 <山海>',status:'published'}).then(r=>r.json());
    await request('/api/works/batch','PATCH',{ids:[photo.id,second.id],changes:{seriesId:series.id}});
    const initial=(await request('/api/admin/portfolio').then(r=>r.json())).works.map(w=>w.id);
    assert.equal((await request('/api/series/'+series.id,'PUT',{title:series.title,workOrder:[second.id,second.id]})).status,409);
    assert.equal((await request('/api/series/'+series.id,'PUT',{title:series.title,workOrder:[second.id]})).status,409);
    assert.equal((await request('/api/series/'+series.id,'PUT',{title:series.title,workOrder:[photo.id,second.id]})).status,200);
    assert.deepEqual((await request('/api/library?series='+series.id).then(r=>r.json())).works.map(w=>w.id),[photo.id,second.id]);
    assert.deepEqual((await request('/api/admin/portfolio').then(r=>r.json())).works.map(w=>w.id),initial);
    for(const query of ['', '?series='+series.id]){
      const info=await request('/api/page-share'+query,'GET',undefined,false).then(r=>r.json());assert.ok(!JSON.stringify(info).includes('/uploads/'));
      const html=await request(query?'/series/'+series.id:'/').then(r=>r.text());assert.ok(html.includes(info.card));
      for(const [asset,w,h] of [['card',640,640],['poster',1080,1440]]){const response=await fetch(info[asset]);assert.equal(response.status,200);const meta=await sharp(Buffer.from(await response.arrayBuffer())).metadata();assert.equal(meta.width,w);assert.equal(meta.height,h);}
    }
    await request('/api/series/'+series.id,'PUT',{title:series.title,status:'draft'});assert.equal((await request('/api/page-share?series='+series.id)).status,404);assert.equal((await request('/share/series/'+series.id+'/card.jpg')).status,404);
    await request('/api/works/'+second.id,'DELETE');
  });
  await t.test('回收站隔离、重启恢复及彻底删除', async () => {
    const before=(await readdir(path.join(dir,'uploads'))).length;
    assert.equal((await request('/api/works/'+photo.id,'DELETE')).status,200);
    assert.equal((await request('/api/admin/trash','GET',undefined,false)).status,401);
    for(const route of ['/api/work/'+photo.id,'/media/'+photo.id+'/image.jpg','/work/'+photo.id,photo.image])assert.equal((await request(route,'GET',undefined,false)).status,404);
    assert.equal((await request(photo.image)).status,200);assert.equal((await readdir(path.join(dir,'uploads'))).length,before);
    await stop();await start();cookie=(await request('/api/login','POST',{password},false)).headers.get('set-cookie').split(';')[0];
    assert.ok((await request('/api/admin/trash').then(r=>r.json())).works.some(w=>w.id===photo.id));
    assert.equal((await request('/api/admin/trash/'+photo.id+'/restore','POST',{})).status,200);
    assert.equal((await request('/work/'+photo.id)).status,200);
    assert.equal((await request('/api/admin/portfolio').then(r=>r.json())).works.find(w=>w.id===photo.id).image,photo.image);
    await request('/api/works/'+photo.id,'DELETE');
    assert.equal((await request('/api/admin/trash/'+photo.id,'DELETE',{})).status,400);
    assert.equal((await request('/api/admin/trash/'+photo.id,'DELETE',{confirm:true})).status,200);
    assert.equal((await request(photo.image)).status,404);assert.equal((await readdir(path.join(dir,'uploads'))).length,before-2);
  });
  await t.test('多窗口并发上传同图只保存一份，原请求重放与明确另存仍可用', async () => {
    const source=await sharp({create:{width:1600,height:800,channels:3,background:'#537245'}}).jpeg().toBuffer();
    function send(id,copy=false,kind='photo'){
      const f=form(source,kind);
      f.set('status','draft');f.set('uploadId',id);
      if(!copy)f.delete('allowDuplicate');
      return request('/api/works','POST',f);
    }
    const results=await Promise.all([send(randomUUID()),send(randomUUID()),send(randomUUID())]);
    assert.deepEqual(results.map(r=>r.status).sort(),[201,409,409]);
    const saved=await results.find(r=>r.status===201).json();
    for(const r of results.filter(r=>r.status===409)){
      assert.equal((await r.json()).duplicate.id,saved.id);
    }
    const replay=await send(saved.uploadId);
    assert.equal(replay.status,200);
    assert.equal((await replay.json()).id,saved.id);
    const snapshot=await request('/api/admin/portfolio').then(r=>r.json());
    assert.equal(snapshot.works.filter(w=>w.sourceHash===saved.sourceHash).length,1);
    assert.equal((await send(randomUUID(),true)).status,201);
    assert.equal((await send(randomUUID(),false,'panorama')).status,201);
  });
  function draftForm(buffer,confirmation){
    const f=form(buffer,'photo');
    f.set('status','draft');
    f.delete('allowDuplicate');
    if(confirmation){f.set('allowDuplicate','true');f.set('duplicateId',confirmation);}
    return f;
  }
  const sample=background=>sharp({create:{width:840,height:600,channels:3,background}}).jpeg().toBuffer();
  const snapshot=()=>request('/api/admin/portfolio').then(r=>r.json());
  await t.test('两个窗口修改作品及系列时旧版不能重新公开或覆盖排序，批量写入原子拒绝',async()=>{
    const group=await rawRequest('/api/series','POST',{title:'冲突测试',status:'published'}).then(r=>r.json());
    async function member(color){
      const data=draftForm(await sample(color));
      data.set('seriesId',group.id);data.set('status','published');
      return rawRequest('/api/works','POST',data).then(r=>r.json());
    }
    const a=await member('#ea3287'),b=await member('#23abca');
    const work='/api/works/'+a.id,series='/api/series/'+group.id;
    const workPage='/api/work/'+a.id,seriesPage='/series/'+group.id;
    const publicGet=url=>rawRequest(url,'GET',undefined,false);
    for(const url of [workPage,seriesPage])assert.equal((await publicGet(url)).status,200);
    assert.equal((await publicGet(workPage).then(r=>r.text())).includes('editVersion'),false);
    const newGroup=await rawRequest(series,'PUT',{title:group.title,status:'draft',workOrder:[b.id,a.id],editVersion:group.editVersion}).then(r=>r.json());
    assert.notEqual(newGroup.editVersion,group.editVersion);
    const outdated={title:'旧页改名',status:'published',workOrder:[a.id,b.id]};
    assert.equal((await rawRequest(series,'PUT',outdated)).status,428);
    assert.equal((await rawRequest(series,'PUT',{...outdated,editVersion:group.editVersion})).status,409);
    const stored=(await snapshot()).series.find(s=>s.id===group.id);
    assert.deepEqual(stored.workOrder,[b.id,a.id]);
    assert.equal((await publicGet(seriesPage)).status,404);
    const versions={[a.id]:a.editVersion,[b.id]:b.editVersion};
    const hidden=await rawRequest('/api/works/batch','PATCH',{ids:[a.id],versions,changes:{status:'draft'}}).then(r=>r.json());
    const stale={title:'只改标题',status:'published'};
    assert.equal((await rawRequest(work,'PUT',stale)).status,428);
    const conflict=await rawRequest(work,'PUT',{...stale,editVersion:a.editVersion});
    assert.equal(conflict.status,409);
    assert.equal((await conflict.json()).code,'EDIT_CONFLICT');
    const batch={ids:[b.id,a.id],versions,changes:{status:'published',location:'不能部分生效'}};
    assert.equal((await rawRequest('/api/works/batch','PATCH',batch)).status,409);
    assert.equal((await snapshot()).works.find(w=>w.id===b.id).location,b.location);
    assert.equal((await publicGet(workPage)).status,404);
    const image=draftForm(await sample('#179121'));image.set('editVersion',a.editVersion);
    assert.equal((await rawRequest(work+'/image','POST',image)).status,409);
    assert.equal((await rawRequest(work,'DELETE',{editVersion:a.editVersion})).status,409);
    const reviewed=await rawRequest(work,'PUT',{title:'核对后改名',editVersion:hidden.works[0].editVersion});
    assert.equal(reviewed.status,200);assert.equal((await reviewed.json()).status,'draft');
    assert.equal((await publicGet(workPage)).status,404);
  });
  await t.test('恢复和替换回执提供可重建图库的真实位置、预览和后续编辑版本',async()=>{
    const work=await rawRequest('/api/works','POST',draftForm(await sample('#badbaa'))).then(r=>r.json());
    const url='/api/works/'+work.id,restore='/api/admin/trash/'+work.id+'/restore';
    const gone=await rawRequest(url,'DELETE',{editVersion:work.editVersion}).then(r=>r.json());
    assert.equal((await rawRequest(restore,'POST',{editVersion:work.editVersion})).status,409);
    const restored=await rawRequest(restore,'POST',{editVersion:gone.work.editVersion}).then(r=>r.json());
    assert.deepEqual((await snapshot()).works[restored.index],restored.work);
    const image=draftForm(await sample('#1abc57'));image.set('editVersion',restored.work.editVersion);
    const result=await rawRequest(url+'/image','POST',image).then(r=>r.json());
    assert.notEqual(result.work.preview,work.preview);
    assert.notEqual(result.work.editVersion,restored.work.editVersion);
    assert.deepEqual((await snapshot()).works[restored.index],result.work);
    assert.equal((await rawRequest(url,'PUT',{title:'替换后保存',editVersion:result.work.editVersion})).status,200);
  });
  await t.test('同图恢复和替换需确认，取消不写库不改图片，替换排除作品自身',async()=>{
    const source=await sample('#fedcba');
    const original=await request('/api/works','POST',draftForm(source)).then(r=>r.json());
    assert.equal((await request('/api/works/'+original.id+'/image','POST',draftForm(source))).status,200);
    assert.equal((await request('/api/works/'+original.id,'DELETE')).status,200);
    const copy=await request('/api/works','POST',draftForm(source)).then(r=>r.json());
    const target=await request('/api/works','POST',draftForm(await sample('#ae2233'))).then(r=>r.json());
    const restore='/api/admin/trash/'+original.id+'/restore';
    const replace='/api/works/'+target.id+'/image';
    const files=await readdir(path.join(dir,'uploads'));
    for(const response of [await request(restore,'POST',{}),await request(replace,'POST',draftForm(source))]){
      assert.equal(response.status,409);
      assert.equal((await response.json()).duplicate.id,copy.id);
    }
    const before=await snapshot();
    assert.ok(before.trash.some(w=>w.id===original.id));
    assert.equal(before.works.find(w=>w.id===target.id).image,target.image);
    assert.deepEqual(await readdir(path.join(dir,'uploads')),files);
    assert.equal((await request(restore,'POST',{allowDuplicate:true,duplicateId:'stale'})).status,409);
    assert.equal((await request(restore,'POST',{allowDuplicate:true,duplicateId:copy.id})).status,200);
    const conflict=await request(replace,'POST',draftForm(source));
    assert.equal(conflict.status,409);
    const confirmed=await request(replace,'POST',draftForm(source,(await conflict.json()).duplicate.id));
    assert.equal(confirmed.status,200);
    assert.equal((await confirmed.json()).work.id,target.id);
    const after=await snapshot();
    assert.equal(after.works.filter(w=>w.sourceHash===original.sourceHash).length,3);
    assert.ok(!after.trash.some(w=>w.id===original.id));
  });
  await t.test('上传、回收站恢复、替换同时提交同一张原图，只允许一项直接成功',async()=>{
    const source=await sample('#def198');
    const original=await request('/api/works','POST',draftForm(source)).then(r=>r.json());
    const target=await request('/api/works','POST',draftForm(await sample('#105483'))).then(r=>r.json());
    assert.equal((await request('/api/works/'+original.id,'DELETE')).status,200);
    const responses=await Promise.all([
      request('/api/works','POST',draftForm(source)),
      request('/api/admin/trash/'+original.id+'/restore','POST',{}),
      request('/api/works/'+target.id+'/image','POST',draftForm(source))
    ]);
    assert.equal(responses.filter(r=>r.ok).length,1);
    const matches=(await snapshot()).works.filter(w=>w.sourceHash===original.sourceHash);
    assert.equal(matches.length,1);
    for(const r of responses.filter(r=>!r.ok)){
      assert.equal(r.status,409);
      assert.equal((await r.json()).duplicate.id,matches[0].id);
    }
  });
  await t.test('回收、恢复及彻底删除后重放同一上传任务不会复活照片或重复公开',async()=>{
    for(const status of ['published','draft']){
      const id=randomUUID(),source=await sample(status==='draft'?'#198822':'#982123');
      const send=(key=id)=>{
        const f=draftForm(source);f.set('uploadId',key);f.set('status',status);f.set('allowDuplicate','true');
        return rawRequest('/api/works','POST',f);
      };
      await send(); // The first response never reached the queue.
      const work=(await snapshot()).works.find(w=>w.uploadId===id);
      const route='/api/works/'+work.id,bin='/api/admin/trash/'+work.id;
      await request(route,'DELETE');
      const files=await readdir(path.join(dir,'uploads'));
      for(const response of await Promise.all([send(),send()])){
        assert.equal(response.status,409);assert.equal((await response.json()).code,'UPLOAD_TRASHED');
      }
      assert.deepEqual(await readdir(path.join(dir,'uploads')),files);
      assert.equal((await snapshot()).works.some(w=>w.uploadId===id),false);
      assert.equal((await snapshot()).trash.filter(w=>w.uploadId===id).length,1);
      assert.equal((await request(bin+'/restore','POST',{})).status,200);
      const replay=await send();assert.equal(replay.status,200);assert.equal((await replay.json()).id,work.id);
      await request(route,'DELETE');await request(bin,'DELETE',{confirm:true});
      await stop();await start();
      const login=await rawRequest('/api/login','POST',{password},false);cookie=login.headers.get('set-cookie').split(';')[0];
      const retired=await send();assert.equal(retired.status,410);assert.equal((await retired.json()).code,'UPLOAD_DELETED');
      const view=await snapshot();
      assert.equal(view.works.some(w=>w.uploadId===id),false);
      assert.equal(view.retiredUploadIds,undefined);
      const fresh=await send(randomUUID());assert.equal(fresh.status,201);
      const newWork=await fresh.json();assert.notEqual(newWork.id,work.id);
      await request('/api/works/'+newWork.id,'DELETE');
    }
  });
  await t.test('隐藏、批量下架、移除封面及移出系列后，设置和系列仍可保存',async()=>{
    const group=await rawRequest('/api/series','POST',{title:'封面验收'}).then(r=>r.json());
    const route='/api/series/'+group.id;
    for(const [mode,color] of [['single','#d813af'],['batch','#88a7fa'],['trash','#4ed133'],['move','#4b3588']]){
      const data=draftForm(await sample(color));data.set('status','published');data.set('seriesId',group.id);
      const w=await rawRequest('/api/works','POST',data).then(r=>r.json());
      const settings={...(await snapshot()).settings,coverWorkId:w.id,shareCoverWorkId:w.id};
      assert.equal((await request('/api/settings','PUT',settings)).status,200);
      const series=await request(route,'PUT',{title:group.title,coverWorkId:w.id}).then(r=>r.json());
      const before=await snapshot();
      if(mode==='trash')await request('/api/works/'+w.id,'DELETE');
      else if(mode==='batch')await request('/api/works/batch','PATCH',{ids:[w.id],changes:{status:'draft'}});
      else await request('/api/works/'+w.id,'PUT',mode==='move'?{seriesId:''}:{status:'draft'});
      const after=await snapshot(),latest=after.series.find(s=>s.id===group.id);
      assert.equal(latest.coverWorkId,'');
      assert.equal((await rawRequest(route,'PUT',series)).status,409);
      assert.equal((await rawRequest(route,'PUT',{...latest,description:mode})).status,200);
      for(const key of ['coverWorkId','shareCoverWorkId'])assert.equal(after.settings[key],mode==='move'?w.id:'');
      if(mode!=='move'){
        const stale=await rawRequest('/api/settings','PUT',{...settings,editVersion:before.versions.settings});
        assert.equal(stale.status,409);assert.equal((await stale.json()).latest.shareCoverWorkId,'');
        assert.equal((await request('/api/settings','PUT',{...after.settings,coverWorkId:w.id})).status,400);
      }
      const {coverWorkId,shareCoverWorkId,...rest}=after.settings;
      assert.equal((await request('/api/settings','PUT',{...rest,subtitle:mode})).status,200);
      if(mode!=='trash')await request('/api/works/'+w.id,'DELETE');
    }
  });
  await t.test('置顶和个人照片回执足以在刷新失败时更新后台',async()=>{
    const view=await snapshot(),last=view.works.at(-1);
    const result=await request('/api/works/'+last.id+'/first','POST',{}).then(r=>r.json());
    assert.deepEqual(result.first,(await snapshot()).works[0]);assert.equal(result.first.id,last.id);
    const f=new FormData();f.set('photo',new Blob([await sample('#a667a2')],{type:'image/jpeg'}),'test.jpg');
    const saved=await request('/api/profile-photo','POST',f).then(r=>r.json());
    assert.equal(saved.profile.profilePhoto,true);
    assert.equal(saved.profile.profilePhotoKey,(await snapshot()).settings.profilePhotoKey);
  });
  await t.test('自动备份鉴权、计划保存和归档恢复', async () => {
    assert.equal((await request('/api/admin/backups','GET',undefined,false)).status,401);
    assert.equal((await request('/api/admin/backups/run','POST',{},false)).status,401);
    assert.equal((await request('/api/admin/backups','PUT',{enabled:true,hour:24,keep:7})).status,400);
    const url='/api/admin/backups';
    const plan=await rawRequest(url).then(r=>r.json());
    const changes={enabled:true,hour:3,keep:7};
    assert.equal((await rawRequest(url,'PUT',changes)).status,428);
    const enabled=await rawRequest(url,'PUT',{...changes,editVersion:plan.editVersion});
    assert.equal(enabled.status,200);
    const stale=await rawRequest(url,'PUT',{...plan.settings,hour:4,editVersion:plan.editVersion});
    assert.equal(stale.status,409);
    assert.equal((await stale.json()).latest.settings.enabled,true);
    assert.equal((await rawRequest(url).then(r=>r.json())).settings.enabled,true);
    assert.equal((await request('/api/admin/backups','PUT',{enabled:false,hour:4,keep:2})).status,200);
    assert.equal((await request('/api/admin/backups/run','POST',{})).status,202);
    let state;for(let i=0;i<100;i++){state=await request('/api/admin/backups').then(r=>r.json());if(!state.running)break;await new Promise(resolve=>setTimeout(resolve,50));}
    assert.equal(state.running,false);assert.equal(state.lastError,'');assert.equal(state.records.length,1);assert.equal(state.records[0].sha256.length,64);
    assert.ok(state.volume.total>=state.volume.free && state.volume.free>0);
    assert.equal(state.records[0].localIssue,'');
    const route='/api/admin/backups/'+state.records[0].name+'/download';assert.equal((await request(route,'GET',undefined,false)).status,401);
    const archive=await request(route);assert.equal(archive.status,200);const file=path.join(dir,'automatic-test.tar.gz');await writeFile(file,Buffer.from(await archive.arrayBuffer()));
    const restored=await mkdtemp(path.join(os.tmpdir(),'portfolio-auto-restore-'));const extraction=spawnSync('tar',['-xzf',file,'-C',restored],{windowsHide:true});assert.equal(extraction.status,0);
    const snapshot=JSON.parse(await readFile(path.join(restored,'portfolio.json'),'utf8'));assert.ok(snapshot.trash.length>0);
    for(const work of [...snapshot.works,...snapshot.trash])assert.deepEqual(await readFile(path.join(restored,work.image)),await readFile(path.join(dir,work.image)));
    assert.equal((await request('/api/logout','POST',{})).status,200);assert.equal((await request('/api/works/'+pano.id,'DELETE')).status,401);
  });
});
