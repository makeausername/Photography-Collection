import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {shareCover,coverSize} from '../lib/share-cover.mjs';
import {identify} from '../lib/blind-watermark.mjs';
import {protectionSettings} from '../lib/image-protection.mjs';

const settings=protectionSettings({});
const work={id:'lake',image:'/uploads/moraine-lake.jpg',kind:'photo'};
test('方形缩略图不补边，照片和小行星复用缓存并保留数字水印',async()=>{
  for(const [kind,file] of [['photo','moraine-lake'],['panorama','jordan-pond-panorama']]){
    const source=await sharp('demo/'+file+'.jpg').resize(1200).webp().toBuffer();
    const item={...work,kind};
    const generate=()=>shareCover(item,settings,source);
    const [first,second]=await Promise.all([generate(),generate()]);
    assert.equal(first,second);
    assert.equal(first,await generate());
    const meta=await sharp(first).metadata();
    assert.deepEqual([meta.format,meta.width,meta.height],['jpeg',coverSize,coverSize]);
    assert.equal((await identify(first,[item]))?.id,item.id);
    const replacement=await shareCover({...item,id:'new'},settings,source);
    assert.ok(!first.equals(replacement));
  }
});
test('全景方形封面以地面为中心，正前方在上，转向后正确跨接缝',async()=>{
  const width=800,height=400;
  const data=Buffer.alloc(width*height*3);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=(y*width+x)*3;
    data[i]=Math.abs(x-width/2)<100?255:0;
    data[i+1]=x>width/2?255:0;
    data[i+2]=y>height*.9?255:0;
  }
  const image=await sharp(data,{raw:{width,height,channels:3}}).png().toBuffer();
  const at=(pixels,x,y,c)=>pixels[3*(y*coverSize+x)+c];
  const render=async yaw=>sharp(await shareCover({...work,kind:'panorama',yaw},settings,image)).raw().toBuffer();
  const normal=await render(0);
  assert.ok(at(normal,320,320,2)>240);
  assert.ok(at(normal,320,140,0)>240);
  assert.ok(at(normal,500,320,1)>240);
  assert.ok(at(normal,140,320,1)<15);
  const turn=await render(180);
  assert.ok(at(turn,320,140,0)<15);
  assert.ok(at(turn,320,500,0)>240);
});
test('普通横图和竖图的四角都是画面内容',async()=>{
  for(const [width,height] of [[640,320],[320,640]]){
    const source=await sharp({create:{width,height,channels:3,background:'#eb9432'}}).png().toBuffer();
    const pixels=await sharp(await shareCover(work,settings,source)).raw().toBuffer();
    for(const i of [0,coverSize-1,coverSize*(coverSize-1),coverSize*coverSize-1])
      assert.ok(pixels[i*3]>215 && pixels[i*3+1]>120);
  }
});
