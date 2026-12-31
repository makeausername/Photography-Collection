import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {mediaPolicy,previewBudget,requestLimit} from '../lib/media-policy.mjs';
import {imageDelivery} from '../lib/response-images.mjs';
import {trafficMeter} from '../lib/traffic.mjs';

test('小图预算限制突发量，优先留出全景和封面带宽',()=>{
  let time=0;
  const budget=previewBudget(()=>time);
  assert.equal(budget.admit(25*1024),false);
  assert.equal(budget.admit(24*1024),true);
  assert.equal(budget.admit(9*1024),false);
  time+=500;
  assert.equal(budget.admit(24*1024),true);
  budget.busy(600000);
  time+=1000;
  assert.equal(budget.admit(1),false);
  time+=2000;
  assert.equal(budget.admit(24000),true);
});

test('分来源限流，时间恢复，来源互不影响',()=>{
  let time=0;
  const pass=requestLimit(2,1,()=>time);
  assert.deepEqual(['a','a','a','b'].map(pass),[true,true,false,true]);
  time=999;assert.equal(pass('a'),false);
  time=1000;assert.equal(pass('a'),true);
});

test('混合分发只发送展示字节，验证缓存前核准发布状态，拒绝站外嵌图，保留分享和直接访问',async t=>{
  const db=new DatabaseSync(':memory:'),meter=trafficMeter(db);
  const app=express(),media=mediaPolicy(meter,()=>false);
  const bytes=Buffer.alloc(20140,27),remote=Buffer.alloc(44000,21);
  let published=true,signs=0;
  const deliver=imageDelivery({provider:'oss',async deliveryURL(){ signs++;return 'https://example.org/test'; }});
  app.get('/media/:id/:variant',media,(req,res)=>{
    res.set('Cache-Control','private, no-store');
    return deliver(res,req.params.variant==='preview.jpg'?bytes:remote,'webp',()=>published);
  });
  app.get('/work/:id/:asset',media,(req,res)=>res.type('jpg').send(bytes));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();meter.flush();db.close();});
  const get=(path,headers={},method='GET')=>fetch('http://127.0.0.1:'+server.address().port+path,{redirect:'manual',headers,method});
  const small='/media/a/preview.jpg',headers={referer:'https://foreign.example/page'};
  assert.equal((await get(small,headers)).status,403);
  const first=await get(small);
  assert.equal(first.status,200);
  assert.deepEqual(Buffer.from(await first.arrayBuffer()),bytes);
  assert.equal(first.headers.get('cache-control'),'private, no-cache, must-revalidate');
  const condition={'If-None-Match':first.headers.get('etag'),'Cache-Control':'max-age=0'};
  assert.equal((await get('/work/a/cover.jpg',headers)).status,200);
  assert.equal((await get(small,condition)).status,304);
  published=false;
  assert.equal((await get(small,condition)).status,404);
  assert.equal(signs,0);
  published=true;
  const large=await get('/media/a/image.jpg');
  assert.equal(large.status,302);
  assert.equal(large.headers.get('cache-control'),'private, no-store');
  await get('/media/a/image.jpg',{},'HEAD');
  const report=meter.traffic('2000-01-01','2099-12-31',[{id:'a',title:'测试'}]);
  assert.deepEqual(report.totals,{host:bytes.length*2,remote:remote.length,requests:4,redirects:1,validated:1,external:1,limited:0});
  assert.equal(report.top[0].title,'测试');
  assert.equal(report.types.share.host,bytes.length);
  assert.equal(report.types.preview.validated,1);
  assert.equal(JSON.stringify(report).includes('foreign'),false);
});

test('按北京时间记录，统计范围隔离，重建统计器不丢记录，不显示已删除作品标题',t=>{
  const db=new DatabaseSync(':memory:'),meter=trafficMeter(db);
  t.after(()=>db.close());
  const now=Date.now(),day=new Date(now+8*3600000).toISOString().slice(0,10);
  const midnight=Date.parse(day+'T00:00:00+08:00');
  meter.media('photo','remote',2048,'a',midnight-1);
  meter.media('photo','host',1024,'a',midnight);
  meter.media('photo','host',1024,'a',midnight);
  meter.media('photo','limited',0,'',midnight);
  meter.flush();
  const report=trafficMeter(db).traffic(day,day,[]);
  assert.equal(report.daily.length,1);
  assert.equal(report.totals.host,2048);
  assert.equal(report.totals.limited,1);
  assert.equal(report.totals.requests,2);
  assert.equal(report.totals.remote,0);
  assert.equal(report.top.length,0);
});
