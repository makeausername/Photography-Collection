// Deliberately opt in to this full-size exercise on memory-constrained hosts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,rm,mkdtemp,writeFile,readFile,unlink} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {prepareWorkImages} from '../lib/work-images.mjs';
import {panoramaPyramids} from '../lib/panorama-pyramid.mjs';
import {protectionSettings} from '../lib/image-protection.mjs';

test('16K 母版保存及 4K / 8K / 16K 真切片，重启无需重新解码',async t=>{
  const root=await mkdtemp('data/16k-check-');
  t.after(()=>rm(root,{recursive:true,maxRetries:5,force:true}));
  await mkdir(path.join(root,'uploads'));
  const storage={
    put:(key,data)=>writeFile(path.join(root,key),data),
    remove:key=>unlink(path.join(root,key)),
    imageSource:key=>path.join(root,key)
  };
  const input=await sharp({create:{width:16384,height:8192,channels:3,background:'#8badb0'}})
    .composite([{input:Buffer.from('<svg width="900" height="512"><path d="M0 0L900 511M900 0L0 511" stroke="red" stroke-width="12"/></svg>')}])
    .png({compressionLevel:1}).toBuffer();
  const work={id:'16k',kind:'panorama',...await prepareWorkImages(input,'panorama',storage)};
  assert.equal(work.width,16384);assert.equal(work.height,8192);
  const meta=await sharp(storage.imageSource(work.image.slice(1))).metadata();
  assert.equal(meta.width,16384);assert.equal(meta.format,'png');assert.equal(meta.exif,undefined);
  const hd=panoramaPyramids(path.join(root,'pyramid'),storage),s=protectionSettings({});
  const job=hd.schedule(work,s);await job.done;
  assert.equal(job.state,'ready');assert.equal(job.count,672);
  assert.deepEqual(job.levels.map(l=>l.width),[4096,8192,16384]);
  const central=await hd.tile(work,s,5,16,8);
  assert.equal((await sharp(central).metadata()).width,516);
  const apex=await hd.tile(work,s,5,31,15);
  assert.equal((await sharp(apex).metadata()).height,514);
  const restart=panoramaPyramids(path.join(root,'pyramid'),{read:()=>assert.fail('re-encoded master')});
  await restart.schedule(work,s).done;
  assert.equal(restart.describe(work,s).state,'ready');
  assert.deepEqual(await restart.tile(work,s,5,16,8),central);
  assert.ok((await readFile(path.join(job.folder,'current.json'))).length);
});
