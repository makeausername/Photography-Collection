import { displayWarmup } from './lib/display-warmup.mjs';
import { imageDelivery } from './lib/response-images.mjs';
import { indexSnapshot, workById, publicById, memoized } from './lib/catalog.mjs';
import { mountAssets } from './lib/static-assets.mjs';
import { panoramaPyramids, revision, tileName, pyramidLevels } from './lib/panorama-pyramid.mjs';
import { validateTour } from './public/tour.js';
import { checkPoints,pointsOf } from './public/panorama-hotspots.js';
import { phoneCover } from './public/image-sources.js';
import { categoryFields } from './public/categories.js';
import { offsiteBackup } from './lib/offsite-backup.mjs';
import { mountJournal, journalEntries } from './lib/journal.mjs';
import { panoramaConfig, panoramaTiles, warmPanoramas, viewAngles } from './lib/panorama-tiles.mjs';
import { insights } from './lib/insights.mjs';
import { mediaPolicy } from './lib/media-policy.mjs';
import { resolveHeroSlides, parseHeroSlides, parseHeroPlayback } from './lib/hero.mjs';
import { libraryPage, seriesMembers, queryWorks, featured, publicWork, publicSeries, siteData, workYear } from './lib/library.mjs';
import { exportBackup, storageInfo } from './lib/backup.mjs';
import { openPortfolio } from './lib/database.mjs';
import { createStorage } from './lib/storage.mjs';
import { acquireDataLock } from './lib/runtime-lock.mjs';
import { recycleWork, restoreWork, expiredTrash, referencedFiles, parseSeriesOrder, TRASH_DAYS } from './lib/work-lifecycle.mjs';
import { prepareWorkImages,uploadHash } from './lib/work-images.mjs';
import { automaticBackups } from './lib/automatic-backup.mjs';
import { pageShare, pageShareArtwork } from './lib/page-sharing.mjs';
import express from 'express';
import { identify } from './lib/blind-watermark.mjs';
import multer from 'multer';
import sharp from 'sharp';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderPublicPage as renderPage, validSocialURL } from './lib/public-pages.mjs';
import { shareCover } from './lib/share-cover.mjs';
import { shareInfo, shareArtwork, qrImage } from './lib/sharing.mjs';
import { protectionSettings, parseProtection, displayImages } from './lib/image-protection.mjs';

sharp.cache({ files: 0 });
const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(process.env.DATA_DIR || path.join(root, 'data'));
acquireDataLock(dataDir);
const uploads = path.join(dataDir, 'uploads');
mkdirSync(uploads, { recursive: true });
const repository = openPortfolio(dataDir);
const storage = await createStorage(dataDir, repository);
const stats = insights(dataDir);
const media = mediaPolicy(stats, isAdmin);
const displayImage = displayImages(uploads, path.join(dataDir, 'display-cache'), storage);
const tileImage=panoramaTiles(path.join(dataDir,'panorama-cache'),displayImage,storage);
const authPath = path.join(dataDir, 'admin.json');
const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
function writeJSON(file, value) {
  writeFileSync(file + '.tmp', JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(file + '.tmp', file);
}
let db = indexSnapshot(repository.load());
const hd=panoramaPyramids(path.join(dataDir,'panorama-pyramids'),storage);
const warmDisplay = storage.provider === 'local' ?
  displayWarmup(()=>db, displayImage, ()=>exporting || maintenance || activeWrites || hd.busy()) : () => {};
const deliverImage = imageDelivery(storage);
const syncHD=()=>hd.sync(db.works,protectionSettings(db.settings));
const warm=warmPanoramas(tileImage,id=>({work:workById(db,id),settings:protectionSettings(db.settings)}));
function precompute(work) {
  if(work.kind==='panorama')hd.schedule(work,protectionSettings(db.settings));
}
let auth = existsSync(authPath) ? JSON.parse(readFileSync(authPath, 'utf8')) : null;
function save(next) {
  const previous = db;
  repository.save(next, {immutable:next !== previous});
  db = indexSnapshot(next, previous);
  backups.noteWrite();
  if (previous.works !== db.works || previous.settings !== db.settings) {
    deliverImage.clear();
    syncHD();
    warmDisplay(previous);
  }
}
function setPassword(password) {
  const salt = randomBytes(32).toString('hex');
  auth = { salt, hash: scryptSync(password, salt, 64).toString('hex') };
  writeJSON(authPath, auth);
}
if (!auth && process.env.ADMIN_PASSWORD) {
  if (process.env.ADMIN_PASSWORD.length < 12) throw new Error('ADMIN_PASSWORD 至少需要 12 个字符');
  setPassword(process.env.ADMIN_PASSWORD);
}
const sessions = new Map();
const attempts = new Map();
const cleanup = setInterval(() => {
  for (const [key, val] of sessions) if (val < Date.now()) sessions.delete(key);
  for (const [key, val] of attempts) if (val.until < Date.now()) attempts.delete(key);
}, 60000).unref();
function token(req) { return (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('portfolio_session='))?.split('=')[1]; }
function isAdmin(req) { return (sessions.get(token(req)) || 0) > Date.now(); }
function local(req) { return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && ['127.0.0.1', 'localhost', '[::1]'].includes(req.hostname) && !req.headers['x-forwarded-for']; }
function admin(req, res, next) { if (!isAdmin(req)) return res.status(401).json({ error: '请先登录管理后台' }); next(); }
function session(req, res) {
  const id = randomBytes(32).toString('hex');
  sessions.set(id, Date.now() + 12 * 3600000);
  res.cookie('portfolio_session', id, { httpOnly: true, sameSite: 'strict', secure: req.secure, maxAge: 12 * 3600000, path: '/' });
}
let exporting = false, activeWrites = 0, maintenance = false;
app.use((req, res, next) => {
  const mediaOrigins=storage.origins.join(' ');
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: ${mediaOrigins}; connect-src 'self' ${mediaOrigins}; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'` });
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const origin = req.headers.origin;
    if (!origin || origin !== `${req.protocol}://${req.get('host')}`) return res.status(403).json({ error: '请求来源无效，请从本站页面操作' });
    if (exporting || maintenance) return res.status(409).json({error:'正在备份或清理回收站，请完成后再修改作品'});
    activeWrites++;
    let released=false;
    const release=()=>{if(!released){released=true;activeWrites--;}};
    res.once('finish',release);res.once('close',release);
  }
  next();
});
app.use(express.json({ limit: '256kb' }));
const layout = await mountAssets(app,root);
function renderPublicPage(page,settings,work,sharing,context) {
  return renderPage(page,settings,work,sharing,{...context,layout});
}
const published = work => work.status !== 'draft';
app.get('/api/portfolio', (req, res) => {
  const works = db.works.filter(published).map(publicWork);
  const settings = { ...protectionSettings(db.settings), coverWorkId: works.some(w => w.id === db.settings.coverWorkId) ? db.settings.coverWorkId : '' };
  res.json({ settings, works });
});
app.post('/api/events',(req,res)=>{
  const {work='',event}=req.body || {};
  if(typeof work!=='string'||work.length>80||!['view','share','contact'].includes(event))return res.sendStatus(400);
  if(work&&!publicById(db,work))return res.sendStatus(404);
  if(!isAdmin(req)&&req.get('DNT')!=='1')stats.record(work,event,req.ip || '');
  res.sendStatus(204);
});
app.get('/api/admin/insights',admin,(req,res)=>{
  const period=req.query.days ?? '30';
  if(!['7','30','90'].includes(period))return res.status(400).json({error:'请选择 7、30 或 90 天'});
  const report = stats.report(db.works,Date.now(),Number(period));
  report.traffic = stats.traffic(report.since,report.until,db.works);
  res.set('Cache-Control','private, no-store').json(report);
});
app.get('/api/library-facets',(req,res)=>{
  if(req.query.series&&!publicSeries(db).some(s=>s.id===req.query.series))return res.sendStatus(404);
  const works=req.query.series ? seriesMembers(db,req.query.series) : queryWorks(db,{kind:req.query.kind});
  const values=key=>[...new Set(works.map(w=>key==='year'?workYear(w):w[key]).filter(Boolean))].sort((a,b)=>b.localeCompare(a,'zh-CN'));
  res.json({locations:values('location'),years:values('year')});
});
app.get('/api/site', (req, res) => res.json(memoized(db,'site',()=>siteData(db, protectionSettings(db.settings)))));
mountJournal(app,{admin,snapshot:()=>db,save,render:renderPublicPage,origin:req=>publicOrigin(req)});
app.get('/api/library', (req, res) => {
  if (req.query.series && !publicSeries(db).some(series => series.id === req.query.series)) return res.sendStatus(404);
  res.json(libraryPage(db, req.query));
});
app.get('/api/work/:id', (req, res) => {
  const work = publicById(db,req.params.id);
  if (!work) return res.sendStatus(404);
  // A list owns its order. Only standalone permalinks infer a series.
  const { scope, series } = req.query;
  let works;
  if (scope === 'featured') works = featured(db, work.kind);
  else if (scope === 'hero') works = resolveHeroSlides(db).map(slide => ({ id: slide.workId }));
  else {
    const selectedSeries = series && publicSeries(db).some(item => item.id === series)
      ? series : scope === 'library' ? '' : pageSeries(work);
    works = queryWorks(db, { ...req.query, series: selectedSeries, kind: work.kind });
  }
  const index = works.findIndex(item => item.id === work.id);
  const previous=index>0?works[index-1].id:null;
  const next=index>=0 && index<works.length-1?works[index+1].id:null;
  const info={work:publicWork(work),previous,next,position:index+1,total:works.length};
  if(work.kind==='panorama'){
    // Opaque revisions guard session-only preloads across replacement and
    // protection changes. Only include neighbours in this published scope.
    info.panorama=viewerConfig(work);
    info.revision=panoramaRevision(work);
    info.scenes=[previous,next].flatMap(id=>{
      const item=publicById(db,id,'panorama');
      if(!item)return [];
      const {levels,size,ready}=hd.describe(item,protectionSettings(db.settings));
      return [{id,title:item.title,preview:publicWork(item).preview,tiled:!!panoramaConfig(item).multiRes,
        revision:revision(item,protectionSettings(db.settings)),yaw:item.yaw,pitch:item.pitch,size,levels:ready?levels:[]}];
    });
    info.preload=[next,previous].filter(Boolean).flatMap(id=>{
      const item=publicById(db,id,'panorama');
      return item && panoramaConfig(item).multiRes?[{id,revision:panoramaRevision(item)}]:[];
    });
  }
  res.json(info);
});
app.put('/api/featured', admin, (req, res) => {
  if (!checkEdit(res, featuredSelection(), req.body?.editVersion)) return;
  const patch = {};
  for (const [key, kind, max] of [['featuredPhotos', 'photo', 6], ['featuredPanoramas', 'panorama', 3]]) {
    const ids = req.body[key];
    if (!Array.isArray(ids) || ids.length > max || new Set(ids).size !== ids.length || ids.some(id => !publicById(db,id,kind))) return res.status(400).json({ error: '精选只能选择已发布作品，照片最多六张，全景最多三个' });
    patch[key] = ids;
  }
  save({ ...db, settings: { ...db.settings, ...patch } });
  res.json({ok:true, editVersion:editVersion(featuredSelection())});
});
app.put('/api/hero', admin, (req, res) => {
  if (!checkEdit(res, heroSelection(), req.body?.editVersion)) return;
  try {
    const heroSlides = parseHeroSlides(req.body.slides, db.works);
    const playback = parseHeroPlayback(req.body, db.settings);
    save({...db, settings:{...db.settings, heroSlides, ...playback}});
    res.json({ok:true, editVersion:editVersion(heroSelection())});
  } catch (error) { res.status(400).json({error:error.message}); }
});
app.get('/api/admin/storage', admin, async (req, res, next) => {
  try { res.json({...await storageInfo(dataDir, db),panoramaPyramidBytes:hd.bytes(), ...storage.describe()}); } catch (error) { next(error); }
});
app.post('/api/admin/storage/check', admin, async (req,res) => {
  try {res.json(await storage.check());}catch {res.status(503).json({error:'存储连接检查失败，请核对服务器上的 OSS 配置和读写权限'});}
});
app.post('/api/admin/storage/retry-deletes', admin, async (req,res) => {
  try {res.json({removed:await storage.retryDeletes()});}catch {res.status(503).json({error:'清理未完成，请检查 OSS 连接后重试'});}
});
app.get('/api/admin/backup', admin, async (req, res) => {
  if (exporting || maintenance || activeWrites) return res.status(409).json({ error: '正在保存作品或导出备份，请稍后再试' });
  exporting = true;
  try { await exportBackup(dataDir, structuredClone(db), res, storage); }
  catch { if (!res.headersSent) res.status(503).json({ error: '备份未完成，请检查磁盘空间及 tar 是否可用，再重新下载' }); else res.destroy(); }
  finally { exporting = false; }
});
const backups=await automaticBackups({dataDir,directory:process.env.BACKUP_DIR || undefined,snapshot:()=>db,storage,offsite:await offsiteBackup(),
  acquire:manual=>{if(exporting||maintenance||activeWrites>(manual?1:0))return false;exporting=true;return true;},release:()=>{exporting=false;}});
const backupView=state=>({...state,editVersion:editVersion(state.settings)});
app.get('/api/admin/backups',admin,async(req,res)=>res.json(backupView(await backups.inspect())));
app.put('/api/admin/backups',admin,async(req,res)=>{
  const state=backups.status();
  if(!checkEdit(res,state.settings,req.body?.editVersion,backupView(state)))return;
  try{await backups.configure(req.body);res.json(backupView(await backups.inspect()));}
  catch(error){res.status(400).json({error:error.message});}
});
app.post('/api/admin/backups/run',admin,(req,res)=>{if(!backups.start(true))return res.status(409).json({error:'正在保存或备份，请稍后重试'});res.status(202).json({ok:true});});
app.get('/api/admin/backups/:name/download',admin,async(req,res)=>{try{res.set('Cache-Control','private, no-store');res.download(await backups.file(req.params.name));}catch{try{const stream=await backups.remote(req.params.name);res.attachment(req.params.name);stream.on('error',()=>res.destroy());stream.pipe(res);}catch{res.status(404).json({error:'备份文件暂时无法读取，请检查备份目录或存储配置'});}}});
// Only admin responses carry edit versions. Hash the committed record, not
// its list position, so unrelated uploads and restarts do not invalidate it.
const editVersion = record => createHash('sha256').update(JSON.stringify(record)).digest('hex');
const editable = record => ({...record, editVersion:editVersion(record)});
// Version the data shown in each independent editor, including automatic
// selections. Unrelated writes and backup history must not expire a draft.
// The version and the form must describe the same effective choices. A
// hidden or removed cover is no longer selectable, even in a legacy database.
function adminSettings(){
  const settings=protectionSettings(db.settings);
  const usable=(id,photoOnly)=>id&&publicById(db,id,photoOnly?'photo':undefined);
  if(!usable(settings.coverWorkId,true))settings.coverWorkId='';
  if(!usable(settings.shareCoverWorkId,false))settings.shareCoverWorkId='';
  return settings;
}
function adminSeries(series){
  if(!series.coverWorkId||publicById(db,series.coverWorkId)?.seriesId===series.id)return series;
  return {...series,coverWorkId:''};
}
function siteFields(settings=adminSettings()){
  const {featuredPhotos,featuredPanoramas,heroSlides,heroAutoplay,heroInterval,profilePhoto,profilePhotoKey,...fields}=settings;
  return fields;
}
function featuredSelection(){
  const selected=kind=>featured(db,kind).map(work=>work.id);
  return {photo:selected('photo'),panorama:selected('panorama')};
}
function heroSelection(){
  const {heroSlides,heroAutoplay='on',heroInterval=7}=db.settings;
  const slides=Array.isArray(heroSlides)?heroSlides.filter(slide=>publicById(db,slide.workId,'photo')):resolveHeroSlides(db);
  return {slides,heroAutoplay,heroInterval};
}
function checkEdit(res, record, version, latest) {
  if (version && record && version === editVersion(record)) return true;
  res.status(version ? 409 : 428).json({
    code:'EDIT_CONFLICT',latest,
    error:version ? '内容已在其他窗口变更，本次修改未提交，请核对最新内容。' : '缺少编辑版本，请刷新后台后再操作。'
  });
  return false;
}
app.post('/api/series', admin, (req, res) => {
  const title = text(req.body.title, 80), status = req.body.status || 'draft';
  if (!title || !['draft', 'published'].includes(status)) return res.status(400).json({error:'请填写系列名称并选择发布状态'});
  const entry = { id: randomUUID(), title, location:text(req.body.location,100), period:text(req.body.period,80), description: text(req.body.description, 1500), status };
  save({ ...db, series: [...(db.series || []), entry] }); res.status(201).json(editable(entry));
});
app.put('/api/series/:id', admin, (req, res) => {
  const current = (db.series || []).find(item => item.id === req.params.id);
  if (!current) return res.sendStatus(404);
  if (!checkEdit(res,adminSeries(current),req.body?.editVersion)) return;
  const title = text(req.body.title, 80), status = req.body.status || current.status;
  if (!title || !['draft', 'published'].includes(status)) return res.status(400).json({error:'请填写系列名称并选择发布状态'});
  const coverWorkId = text(req.body.coverWorkId, 80);
  if (coverWorkId && publicById(db,coverWorkId)?.seriesId !== current.id) return res.status(400).json({error:'封面请选择该系列已发布的作品'});
  let workOrder=current.workOrder;
  if(req.body.workOrder!==undefined) {try{workOrder=parseSeriesOrder(req.body.workOrder,db.works,current.id);}catch(error){return res.status(409).json({code:'MEMBERS_CHANGED',error:error.message});}}
  const updated = {...current, title, location:text(req.body.location,100), period:text(req.body.period,80), description:text(req.body.description,1500), status, coverWorkId,...(workOrder?{workOrder}:{})};
  save({...db,series:db.series.map(item=>item.id===current.id?updated:item)}); res.json(editable(updated));
});
// Only compare against this site's current editions. No object storage I/O.
const checkUpload = multer({storage:multer.memoryStorage(),limits:{fileSize:20*1024*1024,files:1,fields:0}}).single('photo');
let checkingMark=false;
app.post('/api/admin/watermark/check',admin,async(req,res)=>{
  if(checkingMark)return res.status(429).json({error:'正在检测另一张图片，请稍后再试。'});
  checkingMark=true;
  res.set('Cache-Control','no-store');
  try{
    await new Promise((resolve,reject)=>checkUpload(req,res,error=>error?reject(error):resolve()));
    if(!req.file)throw Error('INVALID_IMAGE');
    const works=db.works;
    const match=await identify(req.file.buffer,works);
    if(works!==db.works)return res.status(409).json({error:'作品有更新，请重新检测。'});
    res.json({match});
  }catch{
    res.status(400).json({error:'请选择有效的单张 JPG、PNG 或 WebP。短边至少 128 像素，不超过 20 MB 和 4000 万像素。'});
  }finally{checkingMark=false;}
});
app.get('/api/admin/portfolio', admin, (req, res) => {
  const {retiredUploadIds,...view}=db;
  const settings=adminSettings(),hero=heroSelection();
  res.json({
    ...view, works:db.works.map(editable), series:(db.series||[]).map(item=>editable(adminSeries(item))), trash:(db.trash||[]).map(editable),
    settings, autoFeatured:featuredSelection(), heroSlides:hero.slides,
    versions:{settings:editVersion(siteFields(settings)),featured:editVersion(featuredSelection()),hero:editVersion(hero)}
  });
});
app.get('/api/session', (req, res) => res.json({ authenticated: isAdmin(req), setupRequired: !auth, canSetup: !auth && local(req) }));
app.post('/api/setup', (req, res) => {
  if (auth) return res.status(409).json({ error: '管理员密码已经设置' });
  if (!local(req)) return res.status(403).json({ error: '首次设置需从服务器本机访问，或由管理员配置 ADMIN_PASSWORD' });
  const password = req.body.password;
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) return res.status(400).json({ error: '请设置 12～128 个字符的密码' });
  setPassword(password); session(req, res); res.json({ ok: true });
});
app.post('/api/login', (req, res) => {
  const key = req.ip;
  const attempt = attempts.get(key) || { count: 0, until: Date.now() + 15 * 60000 };
  if (attempt.count >= 10 && attempt.until > Date.now()) return res.status(429).json({ error: '尝试次数过多，请 15 分钟后重试' });
  const password = req.body.password;
  if (!auth || typeof password !== 'string' || password.length > 128 || !timingSafeEqual(Buffer.from(auth.hash, 'hex'), scryptSync(password, auth.salt, 64))) {
    attempt.count++; attempts.set(key, attempt); return res.status(401).json({ error: '密码不正确' });
  }
  attempts.delete(key); session(req, res); res.json({ ok: true });
});
app.post('/api/logout', admin, (req, res) => { sessions.delete(token(req)); res.clearCookie('portfolio_session', { path: '/' }); res.json({ ok: true }); });
function text(value, max = 200) { return typeof value === 'string' ? value.trim().slice(0, max) : ''; }
function pageSeries(work) { return publicSeries(db).some(s=>s.id===work.seriesId) ? work.seriesId : ''; }
function workFields(body,kind=body.kind,sourceId) {
  const title = text(body.title, 80), category = text(body.category, 40);
  if (!title || !category) throw new Error('请填写作品标题和分类');
  const seriesId = text(body.seriesId, 80);
  if (seriesId && !(db.series || []).some(series => series.id === seriesId)) throw Error('旅行系列不存在');
  const licensing={};
  for(const key of ['vcgLicenseUrl','tuchongLicenseUrl']) { licensing[key]=text(body[key],500); if(licensing[key]&&!validSocialURL(licensing[key]))throw Error('授权链接请填写 HTTPS 地址'); }
  const panoramaMode=body.panoramaMode || 'auto';if(!['auto','single','tiles'].includes(panoramaMode))throw Error('全景显示方式无效');
  const link={};
  if(kind==='panorama'){
    if(body.tour!==undefined)link.tour=validateTour(body.tour);
    link.hotspotTarget=text(body.hotspotTarget,80);
    const validateTarget=id=>{
      if(!id||id===sourceId||workById(db,id)?.kind!=='panorama')throw Error('请选择另一幅有效的全景作品');
    };
    if(link.hotspotTarget)validateTarget(link.hotspotTarget);
    const extra=body.extraHotspots??[];
    if(!Array.isArray(extra)||extra.length>11)throw Error('最多可添加 12 个漫游热点');
    link.extraHotspots=extra.map(item=>{
      const id=text(item?.id,80);
      validateTarget(id);
      const {yaw,pitch}=viewAngles({yaw:item.yaw,pitch:item.pitch});
      return {id,yaw,pitch};
    });
    const point=viewAngles({yaw:body.hotspotYaw??0,pitch:body.hotspotPitch??0});
    link.hotspotYaw=point.yaw;link.hotspotPitch=point.pitch;
    const points=pointsOf(link),{error}=checkPoints(points);
    if(error){
      const old=workById(db,sourceId);
      if(!old||JSON.stringify(pointsOf(old))!==JSON.stringify(points))throw Error(error);
    }
  }
  return { ...licensing, ...link, ...(kind==='panorama'?viewAngles(body):{}), panoramaMode, title, category, seriesId, description: text(body.description, 1500), location: text(body.location, 100), year: text(body.year, 20) };
}
function workStatus(value, fallback = 'draft') {
  if (value === undefined) return fallback;
  if (!['draft', 'published'].includes(value)) throw Error('作品状态无效');
  return value;
}
const pendingUploads = new Set();
const pendingImages = new Map();
// Upload, restore and replacement share one lock per type and original file.
// Legacy works without a source hash cannot be compared by original bytes.
async function lockSource(kind, sourceHash) {
  if (!sourceHash) return () => {};
  const key = kind + ':' + sourceHash;
  while (pendingImages.has(key)) await pendingImages.get(key);
  const { promise, resolve } = Promise.withResolvers();
  pendingImages.set(key, promise);
  return () => { pendingImages.delete(key); resolve(); };
}
function rejectDuplicate(req, res, kind, sourceHash, excludeId) {
  if (!sourceHash) return false;
  const duplicate = db.works.find(work => work.id !== excludeId && work.sourceHash === sourceHash && work.kind === kind);
  if (!duplicate) return false;
  const {allowDuplicate, duplicateId} = req.body || {};
  if ((allowDuplicate === 'true' || allowDuplicate === true) && (!duplicateId || duplicateId === duplicate.id)) return false;
  res.status(409).json({ error: '这张图片已经上传：' + duplicate.title, duplicate: { id: duplicate.id, title: duplicate.title } });
  return true;
}
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024, files: 1, fields: 18 } });
app.post('/api/profile-photo', admin, upload.single('photo'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({error:'请选择照片'});
    const meta = await sharp(req.file.buffer, { limitInputPixels: 160000000 }).metadata();
    if (!['jpeg','png','webp'].includes(meta.format) || (meta.pages || 1) > 1) return res.status(400).json({error:'请选择静态 JPG、PNG 或 WebP 照片'});
    const previous=db.settings.profilePhotoKey || 'profile.webp';
    const key=storage.provider==='oss' ? `uploads/profile-${randomUUID()}.webp` : 'profile.webp';
    const buffer=await sharp(req.file.buffer).rotate().resize({width:1400,height:1400,fit:'inside',withoutEnlargement:true}).webp({quality:90}).toBuffer();
    await storage.put(key,buffer);
    save({...db, settings:{...db.settings,profilePhoto:true,profilePhotoKey:key}});
    if(previous!==key)await storage.remove(previous).catch(()=>{});
    res.json({ok:true,profile:{profilePhoto:true,profilePhotoKey:key}});
  } catch (error) { next(error); }
});
app.get('/profile.webp', media, async (req,res) => {
  if (!db.settings.profilePhoto) return res.sendStatus(404);
  res.set('Cache-Control','private, no-store');
  try {await deliverImage(res,await storage.read(db.settings.profilePhotoKey || 'profile.webp'),'webp');}
  catch {res.sendStatus(503);}
});
app.post('/api/works', admin, upload.single('photo'), async (req, res, next) => {
  let image, preview, uploadId, releaseImage;
  try {
    if (req.body.uploadId) {
      if (!/^[a-f0-9-]{36}$/.test(req.body.uploadId)) return res.status(400).json({ error: '上传标识无效，请重新选择文件' });
      if(db.trash?.some(w=>w.uploadId===req.body.uploadId))return res.status(409).json({
        code:'UPLOAD_TRASHED',error:'原上传已移入回收站，未重新上传。需要恢复时请前往回收站。'
      });
      if(db.retiredUploadIds?.includes(req.body.uploadId))return res.status(410).json({
        code:'UPLOAD_DELETED',error:'原上传已彻底删除，旧任务已停止。如需重新上传，请重新选择文件。'
      });
      const existing = db.works.find(work => work.uploadId === req.body.uploadId);
      if (existing) return res.json(editable(existing));
      if (pendingUploads.has(req.body.uploadId)) return res.status(409).json({ error: '这张照片仍在处理，请稍后重试' });
      uploadId = req.body.uploadId; pendingUploads.add(uploadId);
    }
    const fields = workFields(req.body);
    const status = workStatus(req.body.status);
    if (!req.file) return res.status(400).json({ error: '请选择照片' });
    const kind = req.body.kind === 'panorama' ? 'panorama' : 'photo';
    const sourceHash = uploadHash(req.file.buffer,req.body);
    releaseImage = await lockSource(kind, sourceHash);
    if (rejectDuplicate(req, res, kind, sourceHash)) return;
    const prepared=await prepareWorkImages(req.file.buffer,kind,storage,sourceHash,req.body);
    image=path.basename(prepared.image); preview=path.basename(prepared.preview);
    const work = { id:randomUUID(), ...fields, ...prepared, kind, status, ...(uploadId ? { uploadId } : {}), demo: false, createdAt: new Date().toISOString() };
    save({ ...db, works: [work, ...db.works] }); res.status(201).json(editable(work));
  } catch (error) {
    for (const file of [image, preview].filter(Boolean)) await storage.remove('uploads/'+file).catch(()=>{});
    if (/标题|分类|状态|系列|授权|全景|图片|静态|Input|image|pixel|buffer|unsupported|corrupt/i.test(error.message)) return res.status(400).json({ error: /标题|分类|状态|系列|授权|全景|^请选择静态|^图片格式/.test(error.message) ? error.message : '图片无法读取或像素过大，请导出为 JPG 后重试（最大 1.6 亿像素）' });
    next(error);
  } finally {
    releaseImage?.();
    if (uploadId) pendingUploads.delete(uploadId);
  }
});
app.patch('/api/works/batch', admin, (req, res) => {
  const { ids, changes, rows={} } = req.body;
  if(!rows||typeof rows!=='object'||Array.isArray(rows)||Object.keys(rows).some(id=>!Array.isArray(ids)||!ids.includes(id)))return res.status(400).json({error:'逐张编辑范围无效'});
  if (!Array.isArray(ids) || !ids.length || ids.length > 200 || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) return res.status(400).json({ error: '请选择 1～200 幅作品' });
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || (!Object.keys(changes).length && !Object.keys(rows).length) || Object.keys(changes).some(key => !['category', 'location', 'status', 'seriesId'].includes(key))) return res.status(400).json({ error: '请选择要修改的题材、地点或发布状态' });
  if (ids.some(id => !workById(db,id))) return res.status(404).json({ error: '部分作品已不存在，请刷新后重新选择' });
  try {
    const patch = {};
    if ('category' in changes) { patch.category = text(changes.category, 40); if (!patch.category) throw Error('作品题材不能为空'); }
    if ('location' in changes) { if (typeof changes.location !== 'string') throw Error('拍摄地点无效'); patch.location = text(changes.location, 100); }
    if ('status' in changes) patch.status = workStatus(changes.status);
    if ('seriesId' in changes) { patch.seriesId = text(changes.seriesId,80); if (patch.seriesId && !(db.series || []).some(series=>series.id===patch.seriesId)) throw Error('旅行系列不存在'); }
    const selected = new Set(ids);
    for(const work of db.works){
      if(selected.has(work.id)&&!checkEdit(res,work,req.body.versions?.[work.id]))return;
    }
    const works=db.works.map(work=>{
      if(!selected.has(work.id))return work;
      const row=Object.hasOwn(rows,work.id)?rows[work.id]:{};
      if(!row||typeof row!=='object'||Array.isArray(row)||Object.entries(row).some(([key,v])=>!['title','category','location','seriesId'].includes(key)||typeof v!=='string'))throw Error('逐张编辑字段无效');
      const result={...work,...patch};
      for(const [key,value] of Object.entries(row)){
        const max={title:80,category:40,location:100,seriesId:80}[key];
        if(value.length>max||(['title','category'].includes(key)&&!value.trim()))throw Error('请核对作品标题、题材和地点');
        result[key]=value.trim();
      }
      if(row.seriesId&&!(db.series||[]).some(s=>s.id===result.seriesId))throw Error('旅行系列不存在');
      return result;
    });
    save({...db,works});
    res.json({ updated: ids.length, works:db.works.filter(w=>selected.has(w.id)).map(editable) });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.put('/api/works/:id', admin, (req, res) => {
  const work = workById(db,req.params.id);
  if (!work) return res.status(404).json({ error: '作品不存在' });
  if(!checkEdit(res,work,req.body?.editVersion))return;
  try { const updated = { ...work, ...workFields({ ...work, ...req.body }, work.kind,work.id), status: workStatus(req.body.status, work.status || 'published') }; save({ ...db, works: db.works.map(w => w.id === work.id ? updated : w) }); res.json(editable(updated)); }
  catch (error) { res.status(400).json({ error: error.message }); }
});
app.post('/api/works/:id/first', admin, (req, res) => {
  const index = db.works.findIndex(x => x.id === req.params.id);
  if (index < 0) return res.status(404).json({ error: '作品不存在' });
  if(index!==0)save({ ...db, works: [db.works[index], ...db.works.filter((_, i) => i !== index)] });
  res.json({ok:true,first:editable(db.works[0])});
});
app.delete('/api/works/:id', admin, (req, res) => {
  const current=workById(db,req.params.id);
  if(!current)return res.status(404).json({error:'作品不存在'});
  if(!checkEdit(res,current,req.body?.editVersion))return;
  try{save(recycleWork(db,req.params.id));res.json({ok:true,retentionDays:TRASH_DAYS,work:editable(db.trash[0])});}
  catch(error){res.status(404).json({error:error.message});}
});
app.get('/api/admin/trash',admin,(req,res)=>res.json({works:(db.trash || []).map(editable),retentionDays:TRASH_DAYS}));
app.post('/api/admin/trash/:id/restore',admin,async(req,res)=>{
  const work=db.trash?.find(item=>item.id===req.params.id);
  if(!work)return res.status(404).json({error:'回收站中没有这幅作品'});
  const release=await lockSource(work.kind,work.sourceHash);
  try{
    const current=db.trash?.find(item=>item.id===work.id);
    if(!checkEdit(res,current,req.body?.editVersion))return;
    if(rejectDuplicate(req,res,work.kind,work.sourceHash))return;
    save(restoreWork(db,work.id));
    const index=db.works.findIndex(item=>item.id===work.id);
    res.json({ok:true,work:editable(db.works[index]),index});
  }finally{release();}
});
async function removeUnusedFiles(urls) {
  const referenced=referencedFiles(db);let pending=false;
  for(const url of new Set(urls))if(url?.startsWith('/uploads/')&&!referenced.has(url.slice(1))) {try{await storage.remove(url.slice(1));}catch{pending=true;}}
  return pending;
}
async function purgeWork(id) {
  const work=(db.trash || []).find(item=>item.id===id);if(!work)throw Error('回收站中没有这幅作品');
  // Retire the task in the same transaction as manual or scheduled purge.
  // Only the opaque upload ID survives, never the file or its metadata.
  const next={...db,trash:db.trash.filter(item=>item.id!==id)};
  if(work.uploadId)next.retiredUploadIds=[...new Set([...(db.retiredUploadIds||[]),work.uploadId])];
  save(next);
  return removeUnusedFiles([work.image,work.preview]);
}
app.delete('/api/admin/trash/:id',admin,async(req,res)=>{
  if(req.body.confirm!==true)return res.status(400).json({error:'请确认永久删除，删除后无法恢复'});
  if(!checkEdit(res,db.trash?.find(w=>w.id===req.params.id),req.body.editVersion))return;
  try{res.json({ok:true,cleanupPending:await purgeWork(req.params.id)});}catch(error){res.status(404).json({error:error.message});}
});
const replacing=new Set();
app.post('/api/works/:id/image',admin,upload.single('photo'),async(req,res)=>{
  const work=workById(db,req.params.id);
  if(!work)return res.status(404).json({error:'作品不存在'});
  if(!req.file)return res.status(400).json({error:'请选择替换图片'});
  if(!checkEdit(res,work,req.body.editVersion))return;
  if(replacing.has(work.id))return res.status(409).json({error:'这幅作品正在替换，请稍后重试'});
  replacing.add(work.id);let prepared,switched=false,release;
  try {
    const sourceHash=uploadHash(req.file.buffer,req.body);
    release=await lockSource(work.kind,sourceHash);
    if(rejectDuplicate(req,res,work.kind,sourceHash,work.id))return;
    prepared=await prepareWorkImages(req.file.buffer,work.kind,storage,sourceHash,req.body);
    const current=workById(db,work.id);
    if(!checkEdit(res,current,req.body.editVersion))return;
    const updated={...current,...prepared,demo:false};
    if(current.demo)for(const key of ['credit','source','licenseUrl'])delete updated[key];
    save({...db,works:db.works.map(item=>item.id===work.id?updated:item)});switched=true;
    const cleanupPending=await removeUnusedFiles([work.image,work.preview]);
    res.json({work:editable(updated),cleanupPending});
  } catch {res.status(400).json({error:'替换未完成。请检查图片格式、全景比例和存储连接；原图片仍保留。'});}
  finally {
    release?.();
    replacing.delete(work.id);
    if(prepared&&!switched)await removeUnusedFiles([prepared.image,prepared.preview]);
  }
});
app.put('/api/settings', admin, (req, res) => {
  const body = req.body;
  const fields=siteFields();
  if(!checkEdit(res,fields,body?.editVersion,editable(fields)))return;
  let protection;
  try { protection = {...parseProtection(body, db.settings),...categoryFields(body,db.settings)}; } catch (error) { return res.status(400).json({ error: error.message }); }
  if (!text(body.name, 40)) return res.status(400).json({ error: '请填写网站名称' });
  const email = text(body.email, 150);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: '邮箱格式不正确' });
  const coverWorkId = body.coverWorkId === undefined ? fields.coverWorkId : text(body.coverWorkId, 80);
  if (coverWorkId && !publicById(db,coverWorkId,'photo')) return res.status(400).json({ error: '请选择已发布的普通照片作为首页封面' });
  const shareCoverWorkId=body.shareCoverWorkId===undefined?fields.shareCoverWorkId:text(body.shareCoverWorkId,80);
  if(shareCoverWorkId&&!publicById(db,shareCoverWorkId))return res.status(400).json({error:'分享封面请选择已发布作品'});
  const footer = Object.fromEntries([['homeIntro', 180], ['xiaohongshuUrl', 500], ['vcgUrl', 500], ['tuchongUrl', 500], ['icpNumber', 60], ['policeNumber', 60]].map(([key, max]) => [key, text(body[key] ?? db.settings[key], max)]));
  for (const key of ['vcgUrl','tuchongUrl']) if (footer[key] && !validSocialURL(footer[key])) return res.status(400).json({error:'请填写有效的 HTTPS 图库主页链接'});
  if (footer.xiaohongshuUrl && !validSocialURL(footer.xiaohongshuUrl)) return res.status(400).json({ error: '请填写有效的 HTTPS 小红书主页链接' });
  if (footer.icpNumber && !/^[\u4e00-\u9fff]ICP备\d{6,20}号(?:-\d+)?$/.test(footer.icpNumber)) return res.status(400).json({ error: '请填写完整 ICP 备案号，例如：沪ICP备2025140939号-1' });
  if (footer.policeNumber && !/^[\u4e00-\u9fff]+公网安备\s*\d{14}\s*号$/.test(footer.policeNumber)) return res.status(400).json({ error: '请填写完整公安备案号，包含 14 位数字和末尾的“号”' });
  save({ ...db, settings: { ...db.settings, name: text(body.name, 40), subtitle: text(body.subtitle, 60), headline: text(body.headline ?? db.settings.headline, 100), coverWorkId, shareCoverWorkId, bio: text(body.bio, 1500), email, wechat: text(body.wechat ?? db.settings.wechat, 80), ...footer, ...protection } });
  res.json(editable(siteFields()));
});
app.post('/api/password', admin, (req, res) => {
  const { current, password } = req.body;
  if (typeof current !== 'string' || current.length > 128 || !timingSafeEqual(Buffer.from(auth.hash, 'hex'), scryptSync(current, auth.salt, 64))) return res.status(400).json({ error: '当前密码不正确' });
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) return res.status(400).json({ error: '新密码需要 12～128 个字符' });
  setPassword(password); sessions.clear(); session(req, res); res.json({ ok: true });
});
async function tileStatus(req,res){
  const work=db.works.find(w=>w.id===req.params.id&&w.kind==='panorama');
  if(!work)return res.sendStatus(404);
  if(req.query.engine==='sphere'){
    const settings=protectionSettings(db.settings);
    hd.schedule(work,settings,req.method==='POST');
    return res.json(await hd.progress(work,settings));
  }
  const {state,count}=warm(work,protectionSettings(db.settings),req.method==='POST'?'refresh':req.query.poll?'poll':'check');
  res.json({state,count});
}
app.get('/api/admin/tiles/:id',admin,tileStatus);
app.post('/api/admin/tiles/:id',admin,tileStatus);
function panoramaRevision(work){
  return editVersion([work.image,work.demo,work.panoramaMode,protectionSettings(db.settings)]);
}
function viewerConfig(work){
  const config=panoramaConfig(work);
  config.sphere=hd.describe(work,protectionSettings(db.settings));
  if(work.tour)config.tour=work.tour;
  const points=[{id:work.hotspotTarget,yaw:work.hotspotYaw,pitch:work.hotspotPitch},...(work.extraHotspots||[])];
  config.hotspots=points.flatMap(point=>{
    const target=point.id!==work.id && publicById(db,point.id,'panorama');
    return target?[{id:target.id,title:target.title,yaw:point.yaw??0,pitch:point.pitch??0}]:[];
  });
  if(config.hotspots.length)config.hotspot=config.hotspots[0];
  if(config.multiRes)config.baseRevision=panoramaRevision(work);
  return config;
}
// Admin preview uses the same protected derivatives. Never grant draft access
// to the public route, even for a browser with an admin cookie.
const hdRoutes=['/panorama/:id/hd/:rev/base.webp','/panorama/:id/hd/:rev/:l/:x/:y.webp'];
app.get(hdRoutes,media,serveHD(false));
app.get(hdRoutes.map(route=>'/api/admin'+route),admin,serveHD(true));
function serveHD(preview){return async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  const {id,rev,l,x,y}=req.params;
  const resolve=()=>{
    const w=workById(db,id);
    if(w?.kind==='panorama' && (preview||published(w)) && revision(w,protectionSettings(db.settings))===rev) return w;
  };
  const w=resolve();
  if(!w || (l!==undefined && ![l,x,y].every(v=>/^\d{1,3}$/.test(v))))return res.sendStatus(404);
  const settings=protectionSettings(db.settings);
  try{
    if(l!==undefined && !tileName(pyramidLevels(w),+l,+x,+y))return res.sendStatus(404);
    const buffer=l===undefined?await hd.base(w,settings):await hd.tile(w,settings,+l,+x,+y);
    if(!resolve())return res.sendStatus(404);
    if(!buffer)return res.sendStatus(503);
    if (!preview && storage.provider==='oss') res.set('Cache-Control','private, no-cache, must-revalidate');
    res.type('webp').send(buffer);
  }catch{res.sendStatus(503);}
};}
app.get('/panorama/:id/base',media,async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  const lookup=()=>publicById(db,req.params.id,'panorama');
  const work=lookup();
  if(!work||!panoramaConfig(work).multiRes)return res.sendStatus(404);
  const revision=panoramaRevision(work);
  if(req.query.v!==revision)return res.sendStatus(409);
  const settings=protectionSettings(db.settings);
  const needed=()=>!res.destroyed&&!res.writableEnded;
  try{
    const faces=await Promise.all([...'frlbud'].map(face=>
      tileImage(work,settings,{level:1,face,x:0,y:0,needed})));
    if(!needed())return;
    const latest=lookup();
    if(!latest||panoramaRevision(latest)!==revision)return res.sendStatus(404);
    if(faces.some(face=>!face))return res.sendStatus(503);
    if (storage.provider==='oss') res.set('Cache-Control','private, no-cache, must-revalidate');
    res.type('application/octet-stream').send(Buffer.concat(faces));
  }catch{if(needed())res.sendStatus(503);}
});
app.get('/api/panorama/:id',(req,res)=>{
 const work=publicById(db,req.params.id,'panorama');
 if(!work)return res.sendStatus(404);
 res.json(viewerConfig(work));
 // Existing portfolios may predate tiling. Complete their unseen base faces too.
 precompute(work);
});
app.get('/panorama/:id/:level/:face/:x/:tile',media,async(req,res)=>{
 res.set('Cache-Control','private, no-store');
 const work=publicById(db,req.params.id,'panorama');
 if(!work||!/^\d+\.webp$/.test(req.params.tile))return res.sendStatus(404);
 const settings=protectionSettings(db.settings),same=()=>(publicById(db,work.id)?.image===work.image)&&JSON.stringify(protectionSettings(db.settings))===JSON.stringify(settings);
 try{
   const buffer=await tileImage(work,settings,{
     level:Number(req.params.level),face:req.params.face,x:Number(req.params.x),
     y:Number(req.params.tile.split('.')[0]),needed:()=>!res.destroyed
   });
   if(res.destroyed)return;
   if(!buffer||!same())return res.sendStatus(404);
   await deliverImage(res,buffer,'webp',same);
 }catch(error){
   if(!res.destroyed)res.sendStatus(error.message==='INVALID_TILE'?404:503);
 }
});
app.get('/media/:id/:variant', media, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const work = publicById(db,req.params.id);
  if (!work || !['image.jpg', 'preview.jpg', 'image.webp'].includes(req.params.variant)) return res.sendStatus(404);
  const width = req.query.w === undefined ? 0 : Number(req.query.w);
  if (req.query.w !== undefined && !['480', '960', '1600'].includes(req.query.w)) return res.sendStatus(400);
  if (width && work.kind === 'panorama' && req.params.variant.startsWith('image.')) return res.sendStatus(400);
  const settings = protectionSettings(db.settings);
  if(width===1600 && (req.params.variant==='preview.jpg' || work.kind!=='photo'))return res.sendStatus(400);
  let mobileX=null;
  if(req.query.cover!==undefined){
    if(req.query.cover!=='phone' || req.params.variant!=='image.jpg' || width)return res.sendStatus(400);
    const slide=resolveHeroSlides(db).find(item=>item.workId===work.id);
    // A slideshow that changed since the page was opened can still use its regular public image.
    if(slide && phoneCover(work))mobileX=slide.mobileX ?? 50;
  }
  res.vary('Accept');
  try {
    const webp = await displayImage(work, req.params.variant.split('.')[0], settings, width, mobileX);
    // Old clients receive JPEG without retaining another disk copy.
    const format = req.params.variant.endsWith('.webp') ? 'webp' : req.accepts(['image/webp', 'image/jpeg']) === 'image/webp' && /image\/webp/i.test(req.get('Accept') || '') ? 'webp' : 'jpg';
    const content = format === 'webp' ? webp : await displayImage.jpeg(webp);
    if (!publicById(db,work.id)) return res.sendStatus(404);
    if (JSON.stringify(settings) !== JSON.stringify(protectionSettings(db.settings))) return res.sendStatus(503);
    // Use the existing fixed-bandwidth host and disk cache. Never publish
    // additional mobile crops to object storage.
    if(mobileX!==null){
      if(publicById(db,work.id)?.image!==work.image)return res.sendStatus(404);
      return res.set('Cache-Control','private, no-cache').type(format).send(content);
    }
    await deliverImage(res,content,format,()=>publicById(db,work.id)?.image===work.image &&
      JSON.stringify(settings)===JSON.stringify(protectionSettings(db.settings)),format==='webp');
  } catch { res.status(503).send('图片暂时无法显示，请稍后重试'); }
});
const publicOrigin = req => {
  const url = new URL(process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw Error('网站公开地址无效');
  return url.origin;
};
app.get('/api/page-share',(req,res)=>{
  const value=pageShare(db,publicOrigin(req),typeof req.query.series==='string'?req.query.series:'');
  if(!value)return res.sendStatus(404);res.json(value.info);
});
// Share previews use the existing protected derivative and local bandwidth.
async function shareSource(work, settings, asset) {
  const square = asset === 'cover.jpg' || (asset === 'poster.jpg' && work.kind === 'panorama');
  if (!square) return displayImage(work,'preview',{...settings,watermark:'on'});
  const source = await displayImage(work,'preview',settings);
  return shareCover(work,settings,source);
}
let pageShareJobs=0;
async function pageShareAsset(req,res){
  res.set('Cache-Control','private, no-store');
  const origin=publicOrigin(req),seriesId=req.params.id || '',value=pageShare(db,origin,seriesId);
  if(!value||!['card.jpg','cover.jpg','poster.jpg','qr.svg'].includes(req.params.asset))return res.sendStatus(404);
  if(pageShareJobs>=4)return res.sendStatus(503);pageShareJobs++;
  const settings=protectionSettings(db.settings),same=()=>JSON.stringify(pageShare(db,origin,seriesId))===JSON.stringify(value)&&JSON.stringify(protectionSettings(db.settings))===JSON.stringify(settings);
  try {
    if(req.params.asset==='qr.svg'){const svg=await qrImage(value.info.url);if(!same())return res.sendStatus(404);return res.type('svg').send(svg);}
    const source=value.cover?await shareSource(value.cover,settings,req.params.asset):null;
    if(req.params.asset==='cover.jpg'){
      if(!source || !same())return res.sendStatus(404);
      return res.type('jpg').send(source);
    }
    const buffer=await pageShareArtwork(settings,value,source,req.params.asset==='poster.jpg');
    await deliverImage(res,buffer,'jpg',same);
  }catch{res.status(503).send('分享封面暂时无法显示，请稍后重试');}
  finally{pageShareJobs--;}
}
app.get('/share/site/:asset',media,pageShareAsset);
app.get('/share/series/:id/:asset',media,pageShareAsset);
app.get('/api/share/:id', (req,res) => {
  const work = publicById(db,req.params.id);
  if (!work) return res.sendStatus(404);
  res.json(shareInfo(work, db.settings, publicOrigin(req)));
});
app.get('/work/:id', (req,res) => {
  res.set('Cache-Control', 'private, no-store');
  const work = publicById(db,req.params.id);
  if (!work) return res.status(404).type('html').send(renderPublicPage('notfound', db.settings));
  res.type('html').send(renderPublicPage('work', db.settings, work, shareInfo(work,db.settings,publicOrigin(req)), { origin: publicOrigin(req), db }));
});
let shareJobs = 0;
app.get('/work/:id/:asset', media, async (req,res) => {
  res.set('Cache-Control','private, no-store');
  const work = publicById(db,req.params.id);
  if (!work || !['card.jpg','cover.jpg','poster.jpg','qr.svg'].includes(req.params.asset)) return res.sendStatus(404);
  if (shareJobs >= 4) return res.status(503).send('分享图片正在准备，请稍后重试');
  shareJobs++;
  const settings = protectionSettings(db.settings);
  try {
    const info = shareInfo(work, settings, publicOrigin(req));
    let content;
    if (req.params.asset === 'qr.svg') content = await qrImage(info.url);
    else {
      const source = await shareSource(work,settings,req.params.asset);
      if (req.params.asset === 'cover.jpg') {
        const current = publicById(db,work.id);
        if (!current || current.image!==work.image || current.yaw!==work.yaw ||
            JSON.stringify(settings)!==JSON.stringify(protectionSettings(db.settings))) return res.sendStatus(404);
        return res.type('jpg').send(source);
      }
      content = await shareArtwork(work,settings,info,source,req.params.asset === 'poster.jpg');
    }
    if (!publicById(db,work.id)) return res.sendStatus(404);
    if (JSON.stringify(settings) !== JSON.stringify(protectionSettings(db.settings))) return res.sendStatus(503);
    if(req.params.asset.endsWith('.svg'))res.type('svg').send(content);
    else await deliverImage(res,content,'jpg',()=>(publicById(db,work.id)?.image===work.image) && JSON.stringify(settings)===JSON.stringify(protectionSettings(db.settings)));
  } catch { res.status(503).send('分享图片生成失败，请稍后重试'); }
  finally { shareJobs--; }
});
app.use('/uploads', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const url = '/uploads' + req.path;
  if (![...db.works,...(db.trash || [])].some(work => (work.image === url || work.preview === url) && isAdmin(req))) return res.sendStatus(404);
  try {res.type(path.extname(url)).send(await storage.read(url.slice(1)));}catch {res.sendStatus(503);}
});
app.use('/vendor/pannellum', express.static(path.join(root, 'node_modules/pannellum/build'), { maxAge: '1d' }));

for (const [route, page] of [['/', 'home'], ['/works', 'works'], ['/panoramas', 'panoramas'], ['/about', 'about']]) {
  app.get(route, (req, res) => res.type('html').send(renderPublicPage(page, db.settings, undefined, undefined, { origin: publicOrigin(req), db, query: req.query })));
}
app.get('/series/:id', (req,res) => {
  const series = publicSeries(db).find(item=>item.id===req.params.id);
  if (!series) return res.status(404).type('html').send(renderPublicPage('notfound',db.settings));
  res.type('html').send(renderPublicPage('series',db.settings,undefined,undefined,{origin:publicOrigin(req),db,series,query:{...req.query,series:series.id}}));
});
app.get('/robots.txt', (req,res) => res.type('text').send(`User-agent: *\nDisallow: /admin\nDisallow: /api/\nDisallow: /uploads/\nSitemap: ${publicOrigin(req)}/sitemap.xml\n`));
app.get('/sitemap.xml', (req,res) => {
  const urls = ['/', '/works', '/panoramas', '/about', ...(journalEntries(db).length?['/journal',...journalEntries(db).map(entry=>'/journal/'+encodeURIComponent(entry.id))]:[]), ...db.works.filter(published).map(work=>'/work/'+encodeURIComponent(work.id)), ...publicSeries(db).map(series=>'/series/'+encodeURIComponent(series.id))];
  const escape = value => value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[char]));
  res.type('application/xml').send('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+urls.map(url=>'<url><loc>'+escape(publicOrigin(req)+url)+'</loc></url>').join('')+'</urlset>');
});
app.use(express.static(path.join(root, 'public'), { maxAge: 0 }));
app.use('/api', (req, res) => res.status(404).json({ error: '接口不存在' }));
app.use((req,res) => res.status(404).type('html').send(renderPublicPage('notfound',db.settings)));
app.use((error, req, res, next) => {
  if (error instanceof multer.MulterError) return res.status(400).json({ error: error.code === 'LIMIT_FILE_SIZE' ? '图片不能超过 200 MB' : '上传内容不符合要求，请每次选择一张照片' });
  if (error.type === 'entity.too.large' || error instanceof SyntaxError) return res.status(400).json({ error: '请求内容无效或过大' });
  // SDK errors may contain signed URLs or credentials; never echo/log the raw error.
  console.error('请求失败:', error instanceof multer.MulterError ? 'upload' : 'storage-or-server'); res.status(500).json({ error: '保存失败，请检查存储连接和可用空间后重试' });
});
// Fill dimensions for older libraries once, sharing reads when demo works reuse a source.
const dimensions = new Map();
let dimensionsChanged = false;
for (const work of db.works) {
  if (work.width && work.height || !work.image?.startsWith('/uploads/')) continue;
  const source = path.join(uploads, path.basename(work.image));
  if (!dimensions.has(source)) dimensions.set(source, await storage.read(work.image.slice(1)).then(buffer=>sharp(buffer).metadata()).catch(() => null));
  const meta = dimensions.get(source);
  if (meta?.width && meta?.height) {
    const rotated = [5, 6, 7, 8].includes(meta.orientation);
    work.width = rotated ? meta.height : meta.width; work.height = rotated ? meta.width : meta.height;
    dimensionsChanged = true;
  }
}
if (dimensionsChanged) save(db);
const port = Number(process.env.PORT || 4173), host = process.env.HOST || '127.0.0.1';
const httpServer = app.listen(port, host, () => console.log(`摄影作品集已启动：http://${host}:${port}\n中文后台：http://${host}:${port}/admin`));
// Allow large uploads over slower connections (Node defaults to five minutes).
httpServer.requestTimeout = 20 * 60 * 1000;
backups.listen();
syncHD();
warmDisplay();
async function cleanExpiredTrash(){
  if(exporting||maintenance||activeWrites)return;
  maintenance=true;
  try{for(const work of expiredTrash(db))await purgeWork(work.id);}catch{console.error('回收站清理未完成，稍后重试');}
  finally{maintenance=false;}
}
setInterval(cleanExpiredTrash,3600000).unref();
await cleanExpiredTrash();
