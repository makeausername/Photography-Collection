import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes,randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { initializeDeployment } from '../scripts/deploy-state.mjs';
import { restoreBackup } from '../scripts/restore-backup.mjs';
import { openPortfolio } from '../lib/database.mjs';

const source=path.resolve(import.meta.dirname,'..');
const read=async file=>JSON.parse(await readFile(file,'utf8'));

test('生产模式从空库初始化、替换图片、备份、重启，再从独立目录恢复并登录', {timeout:60000},async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'portfolio-accept-'));
  const data=path.join(directory,'data'),backups=path.join(directory,'backups');
  let server,base,cookie;
  async function stop(){
    if(server && server.exitCode===null && !server.signalCode){
      const done=once(server,'exit');server.kill();await done;
    }
    server=null;
  }
  t.after(async()=>{await stop();await rm(directory,{recursive:true,force:true});});
  initializeDeployment({directory,domain:'photos.example.com',instanceId:randomBytes(16).toString('hex'),source});
  // A task retired by the scheduled trash cleanup must also stay retired
  // after the portable backup has been restored into an empty directory.
  const expiredId=randomUUID(),repository=openPortfolio(data);
  try{
    repository.save({...repository.load(),trash:[{id:randomUUID(),uploadId:expiredId,kind:'photo',
      status:'published',deletedAt:new Date(Date.now()-31*86400000).toISOString()}]});
  }finally{repository.close();}
  const {password}=await read(path.join(directory,'credentials.json'));
  async function start(folder,initial=''){
    const probe=createServer().listen(0,'127.0.0.1');
    await once(probe,'listening');
    const port=String(probe.address().port);
    probe.close();await once(probe,'close');
    base='http://127.0.0.1:'+port;cookie='';
    server=spawn(process.execPath,['server.mjs'],{cwd:source,windowsHide:true,stdio:['ignore','pipe','inherit'],
      env:{...process.env,NODE_ENV:'production',PORT:port,HOST:'127.0.0.1',DATA_DIR:folder,BACKUP_DIR:folder===data?backups:'',
        STORAGE_PROVIDER:'local',ADMIN_PASSWORD:initial,BACKUP_OSS_BUCKET:'',TRUST_PROXY:'',PUBLIC_BASE_URL:''}});
    await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('生产模式启动失败');})]);
    const login=await call('/api/login',{password:initial||password});
    cookie=login.headers.get('set-cookie').split(';')[0];
    assert.equal((await (await call('/api/session')).json()).authenticated,true);
  }
  async function call(url,body,status=200){
    const json=body && !(body instanceof FormData);
    const response=await fetch(base+url,{method:body?'POST':'GET',signal:AbortSignal.timeout(10000),
      headers:{Origin:base,Cookie:cookie,...(json?{'Content-Type':'application/json'}:{})},body:json?JSON.stringify(body):body});
    assert.equal(response.status,status,url);
    return response;
  }
  async function picture(color){
    const bytes=await sharp({create:{width:1280,height:900,channels:3,background:color}}).jpeg().toBuffer();
    const form=new FormData();form.set('photo',new Blob([bytes],{type:'image/jpeg'}),'sample.jpg');return form;
  }
  await start(data);
  const html=await (await call('/admin')).text();
  assert.match(html,/admin\.js/);
  for(const file of ['admin.js','admin-drafts.js','admin-lifecycle.js','admin-library.js','admin-metadata.js','admin-workflow.js','admin-monitor.js','admin-preview.js']){
    assert.match((await call('/'+file)).headers.get('content-type'),/javascript/);
  }
  const upload=await picture('navy');
  for(const [key,value] of Object.entries({title:'恢复验收',kind:'photo',category:'风景',uploadId:randomUUID(),status:'draft'}))upload.set(key,value);
  const work=await (await call('/api/works',upload,201)).json();
  const replacement=await picture('teal');replacement.set('editVersion',work.editVersion);
  const updated=(await (await call('/api/works/'+work.id+'/image',replacement)).json()).work;
  assert.notEqual(work.preview,updated.preview);
  const image=async()=>Buffer.from(await (await call(updated.preview)).arrayBuffer());
  const bytes=await image();assert.ok(bytes.length>0);
  const plan=async()=> (await call('/api/admin/backups')).json();
  assert.equal((await plan()).settings.enabled,true);
  await call('/api/admin/backups/run',{},202);
  let state=await plan();
  for(let i=0;i<200&&state.running;i++){await delay(50);state=await plan();}
  assert.equal(state.running,false);assert.equal(state.lastError,'');
  const record=state.records[0],archive=path.join(backups,record.name);
  async function verify(){
    const portfolio=await (await call('/api/admin/portfolio')).json();
    assert.deepEqual(portfolio.works,[updated]);
    assert.deepEqual(portfolio.trash,[]);
    const retry=await picture('purple');
    for(const [key,value] of Object.entries({title:'过期任务',kind:'photo',category:'风景',uploadId:expiredId,status:'published'}))retry.set(key,value);
    const rejected=await (await call('/api/works',retry,410)).json();
    assert.equal(rejected.code,'UPLOAD_DELETED');
    assert.deepEqual(await image(),bytes);
    assert.equal((await (await call('/api/portfolio')).json()).works.length,0);
  }
  await stop();await start(data);await verify();
  assert.equal((await plan()).records[0].sha256,record.sha256);
  await stop();
  const target=path.join(directory,'restored');
  await assert.rejects(restoreBackup({archive,target,sha256:'0'.repeat(64)}),/校验失败/);
  const result=await restoreBackup({archive,target,sha256:record.sha256});
  assert.equal(result.mode,'portable');
  await start(target,randomBytes(24).toString('hex'));await verify();
});
