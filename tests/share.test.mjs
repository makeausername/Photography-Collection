import { shareInfo } from '../lib/sharing.mjs';
import { pageShare } from '../lib/page-sharing.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { shareEnvironment, sendToSystem } from '../public/share-support.js';
test('微信内与系统分享按能力分流，不假定浏览器能指定微信',()=>{
  assert.deepEqual(shareEnvironment('Windows MicroMessenger',true,true),{wechat:true,native:true});
  assert.deepEqual(shareEnvironment('iPhone Safari',true,true),{wechat:false,native:true});
  assert.equal(shareEnvironment('Windows Chrome',false,true).native,false);
  assert.equal(shareEnvironment('Android Chrome',true,false).native,false);
});
test('系统分享保持当前作品链接，取消不当作失败或已发送',async()=>{
  const data={title:'雪山',url:'https://example.com/work/1'}; let sent;
  assert.equal(await sendToSystem({share:async d=>{sent=d;}},data),'opened');
  assert.deepEqual(sent,data);
  assert.equal(await sendToSystem({share:async()=>{throw Object.assign(Error(),{name:'AbortError'});}},data),'cancelled');
  assert.equal(await sendToSystem({share:async()=>{throw Object.assign(Error(),{name:'NotAllowedError'});}},data),'unavailable');
  assert.equal(await sendToSystem({},data),'unavailable');
  assert.equal(await sendToSystem({canShare:()=>false,share:()=>assert.fail()},data),'unavailable');
});
test('分享配文保留作品说明、拍摄信息和署名，示例图不署站长名',()=>{
  const work={id:'a',kind:'panorama',title:'《湖畔》',description:'  水边。  ',location:'青海',year:'2025'};
  const origin='https://example.com',settings={name:'K'};
  const info=shareInfo(work,settings,origin);
  assert.equal(info.caption,['《湖畔》','水边。','青海 · 2025 · 360° 全景\n摄影 / K',info.url].join('\n\n'));
  const demo=shareInfo({id:'b',title:'山',demo:true,credit:'原作者'},settings,origin);
  assert.equal(demo.caption,['《山》','示例图片 · 原作者',demo.url].join('\n\n'));
});
test('网站分享使用首页短介，系列配文和海报分别保留正文和拍摄信息',()=>{
  const origin='https://example.com',db={works:[{id:'a',seriesId:'s',title:'山',kind:'photo',status:'published'}],
    series:[{id:'s',title:'山行',description:'沿山路。',location:'江西',period:'七月',status:'published'}],
    settings:{name:'K',homeIntro:'首页短介',subtitle:'风光'}};
  assert.equal(pageShare(db,origin).info.caption,'K\n\n首页短介\n\nhttps://example.com/');
  const {info}=pageShare(db,origin,'s');
  assert.equal(info.context,'江西 · 七月');
  assert.equal(info.caption,['《山行》','沿山路。','江西 · 七月\n摄影 / K',info.url].join('\n\n'));
});
