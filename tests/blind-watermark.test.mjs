import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import {embed,identify} from '../lib/blind-watermark.mjs';
import {protectionSettings,displayImages} from '../lib/image-protection.mjs';
import {panoramaPyramids} from '../lib/panorama-pyramid.mjs';

const work={id:'lake',title:'湖面',image:'/uploads/moraine-lake.jpg',kind:'photo'};
const other={...work,id:'second'};
const settings=protectionSettings({});
async function cache(t){
  const dir=await mkdtemp(path.join(os.tmpdir(),'ky-mark-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}));
  return dir;
}

test('像素变化上限为一级，透明度与极小图保持不变',async()=>{
  for(const width of [127,513]){
    const data=Buffer.alloc(width*320*4,127);
    await embed(data,{width,height:320,channels:4},work);
    assert.ok(data.every((v,i)=>Math.abs(v-127)===(i%4===3||width<128?0:1)));
  }
  assert.equal(protectionSettings({imageGuard:'off'}).touchGuard,'off');
  assert.equal(protectionSettings({watermark:'on'}).watermark,'on');
});

test('真实照片：图像级识别、缩小重编码、换图隔离与缓存复用',async t=>{
  let reads=0;
  const show=displayImages('',await cache(t),{
    info:async()=>({fingerprint:'same'}),
    imageSource:async()=>{reads++;return 'demo/moraine-lake.jpg';}
  });
  const first=await show(work,'image',settings);
  assert.deepEqual(first,await show({...work,title:'新标题'},'image',settings));
  assert.equal(reads,1);
  const mobile=await show(work,'image',settings,0,75);
  const {width,height}=await sharp(mobile).metadata();
  assert.ok(height<=900 && width===Math.ceil(height*1.2));
  assert.equal((await identify(mobile,[other,work]))?.id,work.id);
  assert.deepEqual(mobile,await show(work,'image',settings,0,75));
  assert.equal(reads,2);
  assert.notDeepEqual(mobile,await show(work,'image',settings,0,0));
  const second=await show(other,'image',settings);
  assert.notDeepEqual(first,second);
  const resized=await sharp(first).resize(1000).jpeg({quality:75}).toBuffer();
  for(const buffer of [first,resized,await show(work,'preview',settings,480)]){
    assert.equal((await identify(buffer,[other,work]))?.id,work.id);
  }
  assert.equal(await identify(second,[work]),null);
  assert.equal(await identify(first,[{...work,image:'/uploads/replaced.webp'}]),null);
  assert.equal(await identify(first,[{...work,demo:true}]),null);
  assert.equal(await identify(await show(work,'image',{...settings,watermark:'off'}),[other,work]),null);
});

test('全景底图与高清切片可识别，检测不读取母版',async t=>{
  let reads=0;
  const hd=panoramaPyramids(await cache(t),{read:async()=>{reads++;return 'demo/jordan-pond-panorama.jpg';}});
  const pano={...work,width:4096,height:2048,kind:'panorama'};
  const data=await hd.base(pano,settings);
  assert.equal((await identify(data,[other,pano]))?.id,work.id);
  assert.equal(reads,1);
  const job=hd.schedule(pano,settings);
  await job.done;
  assert.equal(job.state,'ready');
  // Recover one complete pattern from four encoded tiles, excluding overlaps.
  const parts=[];
  for(let y=0;y<2;y++)for(let x=0;x<2;x++){
    const tile=await hd.tile(pano,settings,job.levels.at(-1).index,x,y);
    const input=await sharp(tile).extract({left:x*2,top:y*2,width:512,height:512}).png().toBuffer();
    parts.push({input,left:x*512,top:y*512});
  }
  const patch=await sharp({create:{width:1024,height:1024,channels:3,background:'#000'}})
    .composite(parts).png().toBuffer();
  assert.equal((await identify(patch,[other,pano]))?.id,work.id);
  assert.equal(reads,2);
});
