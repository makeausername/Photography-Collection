import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { automaticBackups, nextBackupAt } from '../lib/automatic-backup.mjs';
import { recycleWork, restoreWork, expiredTrash, referencedFiles } from '../lib/work-lifecycle.mjs';

test('30 天回收期限、共享图片引用与恢复资料',()=>{
  const now=Date.parse('2026-09-26T00:00:00Z'),work={id:'a',image:'/uploads/shared.webp',preview:'/uploads/preview.webp',status:'published',seriesId:'s'};
  const db={settings:{},series:[{id:'s'}],works:[work,{...work,id:'b'}]};
  const recycled=recycleWork(db,'a',now);assert.equal(recycled.works.length,1);assert.equal(expiredTrash(recycled,now+30*86400000-1).length,0);assert.equal(expiredTrash(recycled,now+30*86400000).length,1);
  assert.equal(referencedFiles(recycled).size,2);assert.deepEqual(restoreWork(recycled,'a').works,db.works);
  recycled.series=[];assert.equal(restoreWork(recycled,'a').works[0].seriesId,'');
});
test('北京时间日计划、错过计划补跑与备份保留',async()=>{
  assert.equal(nextBackupAt(3,Date.parse('2026-09-25T18:00:00Z')),'2026-09-25T19:00:00.000Z');
  assert.equal(nextBackupAt(3,Date.parse('2026-09-25T19:00:00Z')),'2026-09-26T19:00:00.000Z');
  const dir=await mkdtemp(path.join(os.tmpdir(),'backup-lifecycle-'));let now=Date.parse('2026-09-26T00:00:00Z'),blocked=false,fail=false,locked=false;
  const options={dataDir:dir,snapshot:()=>({settings:{},works:[]}),now:()=>now,acquire:()=>{if(blocked||locked)return false;locked=true;return true;},release:()=>{locked=false;},exporter:async(a,b,output)=>{if(fail)throw Error('synthetic failure');output.end('complete backup');}};
  const manager=await automaticBackups(options);
  const saving=manager.configure({enabled:true,hour:3,keep:2});
  assert.equal(manager.status().settings.enabled,false);
  assert.equal(manager.start(true),false);
  await assert.rejects(manager.configure({enabled:false,hour:5,keep:2}),/正在保存/);
  await saving;
  assert.equal(manager.status().settings.enabled,true);
  for(let i=0;i<3;i++){now++;assert.equal(manager.start(true),true);assert.equal(manager.start(true),false);await manager.wait();}
  assert.equal(manager.status().records.length,2);assert.equal((await readdir(path.join(dir,'auto-backups'))).length,2);
  const previous=structuredClone(manager.status().records);fail=true;manager.start(true);await manager.wait();assert.deepEqual(manager.status().records,previous);assert.ok(manager.status().lastError);assert.equal(locked,false);
  assert.equal(await readFile(await manager.file(previous[0].name),'utf8'),'complete backup');await assert.rejects(manager.file('../secret'));
  fail=false;now=Date.parse(manager.status().nextRun)+1000;const restarted=await automaticBackups(options);blocked=true;assert.equal(restarted.tick(),false);blocked=false;assert.equal(restarted.tick(),true);await restarted.wait();assert.equal(restarted.status().lastError,'');assert.equal(restarted.status().records.length,2);
});

test('首份备份等待图库写入空闲，异地故障保留可恢复的首份本地副本',async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'first-backup-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let now=Date.parse('2026-09-26T00:00:00Z'),fail=true;
  const works=[];
  const remote={describe:()=>({bucket:'first'}),put:async()=>{if(fail)throw Error('offline');},remove:async()=>{}};
  const manager=await automaticBackups({dataDir:dir,now:()=>now,snapshot:()=>({works}),acquire:()=>true,
    release:()=>{},offsite:remote,exporter:async(a,b,stream)=>stream.end('test backup')});
  await manager.configure({enabled:true,keep:3,hour:3});
  now+=70000;
  assert.equal(manager.tick(),false);
  works.push({id:'new'});manager.noteWrite();
  now+=59999;
  assert.equal(manager.tick(),false);
  assert.ok(manager.status().firstPending);
  now++;
  assert.ok(manager.tick());await manager.wait();
  const state=manager.status();
  assert.match(state.lastError,/异地同步失败/);
  assert.equal(state.lastSuccess,null);
  assert.equal(await readFile(await manager.file(state.records[0].name),'utf8'),'test backup');
  assert.equal(manager.tick(),false);
  fail=false;now=Date.parse(state.nextRun);
  assert.ok(manager.tick());await manager.wait();
  assert.ok(manager.status().lastSuccess);
  assert.equal(manager.status().records[0].offsite.bucket,'first');
  assert.equal(manager.status().firstPending,false);
});

test('服务器备份按实际目标统计分区，报告丢失和截断的副本，不更改记录',async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'backup-volume-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const manager=await automaticBackups({dataDir:dir,directory:path.join(dir,'separate-volume'),
    snapshot:()=>({works:[]}),acquire:()=>true,release:()=>{},exporter:async(a,b,res)=>res.end('archive')});
  assert.equal((await manager.inspect()).volume,null);
  manager.start(true);await manager.wait();
  const good=await manager.inspect();
  assert.equal(good.records[0].localIssue,'');
  assert.ok(good.volume.total>0);
  const file=await manager.file(good.records[0].name);
  await writeFile(file,'x');
  assert.equal((await manager.inspect()).records[0].localIssue,'文件大小异常');
  await assert.rejects(manager.file(good.records[0].name),/文件大小异常/);
  await rm(file);
  assert.equal((await manager.inspect()).records[0].localIssue,'文件不可用');
  assert.equal(manager.status().records[0].localIssue,undefined);
});
