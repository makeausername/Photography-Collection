import test from 'node:test';
import assert from 'node:assert/strict';
import { filterWorks, rangeSelection, moveWork, yearOf } from '../public/admin-library.js';

const works = [
  {id:'a',kind:'photo',title:'晨雾',location:'鲁山',category:'山川',year:'2024 年 9 月',seriesId:'s',createdAt:'2026-03-01'},
  {id:'b',kind:'panorama',title:'Dawn',location:'鲁山',year:'2024-10-01',status:'draft',createdAt:'2026-01-01'},
  {id:'c',kind:'photo',title:'晨光',createdAt:'2026-02-01'}
];
const ids = rows=>rows.map(w=>w.id);
test('图库和选图共用查询，年份及未分类作品可组合筛选',()=>{
  assert.equal(yearOf(works[2]),'');
  assert.deepEqual(ids(filterWorks(works,{search:' 晨 ',year:'2024',location:'鲁山',category:'山川',series:'s',status:'published'})),['a']);
  assert.deepEqual(ids(filterWorks(works,{search:'dawn',kind:'panorama',series:'-',status:'draft'})),['b']);
  assert.deepEqual(ids(filterWorks(works,{status:'published',series:'-'})),['c']);
});
test('日期与本机排序不修改作品库，新作品保留原有相对顺序',()=>{
  assert.deepEqual(ids(filterWorks(works,{sort:'taken'})),['b','a','c']);
  assert.deepEqual(ids(filterWorks(works,{sort:'upload'})),['a','c','b']);
  const order = moveWork(ids(works),'c',0);
  assert.deepEqual(order,['c','a','b']);
  assert.deepEqual(moveWork(order,'c',2),['a','b','c']);
  assert.deepEqual(ids(filterWorks(works,{sort:'custom'},['b'])),['b','a','c']);
  assert.deepEqual(ids(works),['a','b','c']);
});
test('Shift 连选支持反向、取消与跨筛选，并遵守 200 幅上限',()=>{
  const selected = rangeSelection(new Set(['x']),works,'c','a',true);
  assert.deepEqual([...selected],['x','a','b','c']);
  assert.deepEqual([...rangeSelection(selected,works,'a','b',false)],['x','c']);
  const many=Array.from({length:201},(_,i)=>({id:String(i)}));
  assert.equal(rangeSelection(new Set(),many,'0','200',true),null);
  assert.equal(rangeSelection(new Set(),many,'0','199',true).size,200);
});
