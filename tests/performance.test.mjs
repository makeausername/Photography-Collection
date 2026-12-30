import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { openPortfolio } from '../lib/database.mjs';
import { indexSnapshot, publicById } from '../lib/catalog.mjs';
import { resolveHeroSlides } from '../lib/hero.mjs';
import { pageShare } from '../lib/page-sharing.mjs';
import { publicSeries, queryWorks } from '../lib/library.mjs';
import { warmupPlan } from '../lib/display-warmup.mjs';
import { responseImages } from '../lib/response-images.mjs';
import { usageMap } from '../public/admin-usage.js';

const photo = id => ({id, title:id, kind:'photo', image:'/uploads/'+id+'.webp', seriesId:'s'});
test('首页、分享与系列按已提交版本更新，未发布作品不参与', () => {
  const works = ['a','b','c','d'].map(photo);
  const a = indexSnapshot({works,series:[{id:'s',status:'published',workOrder:['b','c']}],
    settings:{coverWorkId:'b',featuredPhotos:['b','missing','a','d']}});
  assert.deepEqual(resolveHeroSlides(a).map(s=>s.workId),['b','a','d']);
  assert.equal(pageShare(a,'http://localhost').cover.id,'b');
  assert.equal(publicSeries(a)[0].cover.id,'b');
  const b = indexSnapshot({...a,works:works.map(w=>w.id==='b'?{...w,status:'draft'}:w)},a);
  assert.equal(publicById(b,'b'),undefined);
  assert.equal(pageShare(b,'http://localhost').cover.id,'a');
  assert.equal(publicSeries(b)[0].cover.id,'c');
  assert.deepEqual(queryWorks(b,{series:'s'}).map(w=>w.id),['c','a','d']);
  const c = indexSnapshot({...b,settings:{...b.settings,coverWorkId:'d'}},b);
  assert.equal(pageShare(c,'http://localhost').cover.id,'d');
  assert.equal(publicById(a,'b').id,'b');
  assert.deepEqual([...usageMap(a).get('b')],['精选','备用封面']);
});

test('预热数量有界、跳过草稿和全景大图、相同源文件合并',()=>{
  const works = Array.from({length:500},(_,i)=>photo(String(i)));
  works[1].status='draft';
  works[2].kind='panorama';
  works[3].image=works[0].image;
  const db = indexSnapshot({works,settings:{coverWorkId:'1'}});
  const plan = warmupPlan(db,indexSnapshot({works:[],settings:{}}));
  assert.ok(plan.length<=24);
  assert.ok(plan.some(t=>t.id==='0' && t.variant==='image' && t.width===1600));
  assert.ok(plan.some(t=>t.id==='2' && t.variant==='preview'));
  assert.ok(plan.every(t=>t.id!=='1' && (t.id!=='2' || t.variant==='preview')));
  const keys = plan.map(t=>[publicById(db,t.id).image,t.variant,t.width].join('/'));
  assert.equal(new Set(keys).size,keys.length);
});

test('展示缓存合并并发请求、错误可重试，按字节和最近访问淘汰',async()=>{
  const cache = responseImages(10);
  let calls = 0;
  const load = () => Buffer.alloc(5,++calls);
  const [first,second]=await Promise.all([cache.get('a',load),cache.get('a',load)]);
  assert.equal(first,second);
  assert.equal(calls,1);
  await cache.get('b',load);
  await cache.get('a',load);
  await cache.get('c',load);
  assert.equal(await cache.get('a',load),first);
  assert.equal((await cache.get('b',load))[0],4);
  await assert.rejects(cache.get('retry',()=>{throw Error('test');}));
  assert.equal((await cache.get('retry',load))[0],5);
  const big=()=>Buffer.alloc(6);
  assert.notEqual(await cache.get('big',big),await cache.get('big',big));
});

test('增量保存兼容原地修改、置顶、删除、失败回滚、跨连接更新和重启',async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'portfolio-delta-'));
  let repo=openPortfolio(dir);
  t.after(async()=>{repo.close();await rm(dir,{recursive:true,force:true});});
  const db={...repo.load(),works:['a','b','c'].map(photo)};
  repo.save(db);
  db.works[1].title='原地修改';
  repo.save(db);
  assert.deepEqual(repo.load(),db);
  const immutable={immutable:true};
  const next={...db,works:[photo('new'),...db.works]};
  repo.save(next,immutable);
  const reordered={...next,works:[next.works[3],next.works[1],next.works[0]]};
  assert.throws(()=>repo.save({...reordered,series:[{id:'s',bad:1n}]},immutable));
  assert.deepEqual(repo.load(),next);
  repo.save(reordered,immutable);
  assert.deepEqual(repo.load(),reordered);
  const other=openPortfolio(dir);
  try { other.save({...next,works:[photo('other')]}); } finally { other.close(); }
  repo.save(reordered,immutable);
  repo.close();
  repo=openPortfolio(dir);
  assert.deepEqual(repo.load(),reordered);
});
