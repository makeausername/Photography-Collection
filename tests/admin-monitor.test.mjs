import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { insights } from '../lib/insights.mjs';
import { backupSummary, formatBytes } from '../public/admin-monitor.js';
import { chartShape } from '../public/admin-insights.js';
import { previewImages } from '../public/admin-preview.js';
import { storageInfo } from '../lib/backup.mjs';

test('统计以北京时间分日，补齐空日期，保留站点事件，排除区间外的记录',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'admin-overview-'));
  const stats=insights(dir);
  t.after(async()=>{stats.close();await rm(dir,{recursive:true,force:true});});
  const now=Date.parse('2026-01-01T16:10:00Z'), day=86400000;
  const works=[{id:'a',title:'雪山'}];
  stats.record('a','view','x',now-89*day);
  stats.record('a','view','x',now-7*day);
  stats.record('a','view','x',now-6*day);
  stats.record('a','share','y',now-15*60000);
  stats.record('a','share','y',now);
  stats.record('','contact','z',now);
  stats.record('a','view','x',now+day);
  const report=stats.report(works,now,7);
  assert.equal(report.since,'2025-12-27');
  assert.equal(report.until,'2026-01-02');
  assert.equal(report.daily.length,7);
  assert.equal(report.daily.at(-2).share,1);
  assert.equal(report.daily.at(-1).share,0);
  assert.equal(report.daily.at(-1).contact,1);
  assert.equal(report.daily[2].view,0);
  assert.equal(report.works[0].contact,0);
  assert.deepEqual(report.totals,{view:1,share:1,contact:1});
  assert.equal(stats.report(works,now).totals.view,2);
  assert.equal(stats.report(works,now,90).totals.view,3);
  assert.throws(()=>stats.report(works,now,8));
  const disk=await storageInfo(dir,{works:[]});
  assert.ok(disk.totalBytes===null || disk.totalBytes>=disk.freeBytes);
});
test('图表对全零区间和峰值都给出有效比例',()=>{
  const blank=chartShape([{view:0},{view:0}],'view');
  assert.deepEqual(blank.points,[[0,140],[1000,140]]);
  const chart=chartShape([{share:0},{share:20},{share:10}],'share');
  assert.deepEqual(chart.points,[[0,140],[500,0],[1000,70]]);
});
test('异地独存不计入本地占用，最近失败与停用可区分',()=>{
  const state={settings:{enabled:false},records:[{bytes:32},{bytes:100,offsite:{},localRemoved:true}]};
  const info=backupSummary(state);
  assert.equal(info.localCount,1);assert.equal(info.localBytes,32);assert.equal(info.remoteCount,1);
  assert.equal(info.summary,'自动备份已关闭');
  assert.equal(backupSummary({...state,lastError:'error'}).summary,'最近一次失败');
  assert.equal(formatBytes(null),'暂不可用');
  assert.equal(formatBytes(1024**3),'1.00 GiB');
});
test('预览沿用网站备用封面、轮播和分享覆盖规则，过滤未发布图片',()=>{
  const portfolio={works:['a','b','c'].map(id=>({id,kind:'photo',status:id==='c'?'draft':'published'})),settings:{heroSlides:[{workId:'b'}]},heroSlides:[{workId:'b'}]};
  const preview=previewImages(portfolio,{coverWorkId:'c'});
  assert.equal(preview.fallback.id,'a');assert.equal(preview.share.id,'b');
  assert.equal(previewImages(portfolio,{shareCoverWorkId:'a'}).share.id,'a');
  assert.ok(!previewImages({works:[],settings:{}},{}).first);
});

test('首次备份、未配置、旧目标与当前异地副本明确区分',()=>{
  const data={settings:{enabled:true},firstPending:true,records:[]};
  assert.equal(backupSummary(data).summary,'空闲后首次备份');
  assert.equal(backupSummary(data).remoteStatus,'未配置');
  data.firstPending=false;
  data.offsite={bucket:'current',region:'oss',prefix:'folder'};
  data.records.push({bytes:45,offsite:{...data.offsite,bucket:'old'}});
  assert.equal(backupSummary(data).remoteStatus,'等待同步');
  data.records[0].offsite=data.offsite;
  assert.equal(backupSummary(data).remoteStatus,'最近一份已同步');
});

test('仅服务器留存时按实际可用副本统计，损坏时提示',()=>{
  const data={settings:{enabled:true},lastSuccess:'2026-01-01',records:[{bytes:16}]};
  assert.equal(backupSummary(data).warning,false);
  data.records.push({bytes:8,localIssue:'文件大小异常'},{bytes:16,localIssue:'文件不可用'});
  const health=backupSummary(data);
  assert.equal(health.warning,true);
  assert.equal(health.invalid,2);
  assert.equal(health.localCount,1);
  assert.equal(health.localBytes,16);
});
