import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { cleanImage } from '../public/image-container.js';
import { optimizePhoto } from '../public/admin-compression.js';
import { prepareWorkImages, uploadHash } from '../lib/work-images.mjs';

function fixture() {
  const files=new Map();
  return {
    files,
    async put(key,data,type){files.set('/'+key,{data,type});},
    async remove(key){files.delete('/'+key);}
  };
}
const pattern=Buffer.from('<svg width="240" height="120"><rect width="240" height="120" fill="#336699"/><circle cx="100" cy="28" r="25" fill="#fff"/></svg>');
const pixels=buffer=>sharp(buffer).rotate().toColourspace('srgb').removeAlpha().raw().toBuffer();
const strip=buffer=>Buffer.concat(cleanImage(buffer).parts);

for(const format of ['jpeg','png','webp']){
  test(format+' 全景去除拍摄信息、附加文件且不改变像素及分辨率',async()=>{
    const raw=await sharp(pattern).withExif({IFD0:{Artist:'PRIVATE-NAME'}}).withXmp('<x:xmpmeta>PRIVATE-XMP</x:xmpmeta>')
      .toFormat(format,{progressive:true}).toBuffer();
    const input=Buffer.concat([raw,Buffer.from('PRIVATE-TAIL')]);
    const store=fixture();
    const result=await optimizePhoto(new File([input],'test.'+format),'panorama','small');
    const wire=Buffer.from(await result.blob.arrayBuffer());
    assert.ok(!wire.includes('PRIVATE-'));
    assert.equal(uploadHash(wire,{optimized:'1',originalHash:result.originalHash}),uploadHash(input,{}));
    assert.equal(uploadHash(wire,{optimized:'1',originalHash:'bad'}),uploadHash(wire,{}));
    const w=await prepareWorkImages(input,'panorama',store);
    const {data,type}=store.files.get(w.image);
    assert.deepEqual(data,wire);
    assert.equal(type,'image/'+format);
    assert.equal(w.width,240);
    assert.equal(w.height,120);
    assert.deepEqual(await pixels(data),await pixels(input));
    const meta=await sharp(data).metadata();
    assert.equal(meta.exif,undefined);
    assert.equal(meta.xmp,undefined);
    assert.deepEqual(strip(data),data);
    assert.equal((await sharp(store.files.get(w.preview).data).metadata()).format,'webp');
  });
}

test('八种 EXIF 方向与 Sharp 自动旋转结果一致，包括浏览器已清理 EXIF 的全景',async()=>{
  for(let orientation=1;orientation<=8;orientation++){
    const input=await sharp(pattern).rotate(orientation>=5?90:0).withMetadata({orientation}).jpeg().toBuffer();
    for(const local of [false,true]){
      const store=fixture();
      const w=await prepareWorkImages(local?strip(input):input,'panorama',store,undefined,
        local?{optimized:'1',orientation:String(orientation)}:{});
      assert.deepEqual([w.width,w.height],[240,120]);
      const data=store.files.get(w.image).data;
      const expected=await pixels(input);
      assert.ok((await pixels(data)).equals(expected),'orientation '+orientation+' local '+local);
      assert.equal((await sharp(data).metadata()).orientation,undefined);
    }
  }
});

test('普通照片本地编码不再有损转码，服务端限制尺寸，原分辨率单独选择',async()=>{
  const input=await sharp(pattern).resize(4200,2100).webp({quality:95}).toBuffer();
  for(const [mode,width] of [['small',2560],['studio',3840],['full',4200]]){
    const store=fixture();
    const w=await prepareWorkImages(input,'photo',store,undefined,{qualityMode:mode,optimized:'1'});
    assert.equal(w.width,width);
    assert.equal((await sharp(store.files.get(w.preview).data).metadata()).width,600);
    if(mode==='full')assert.deepEqual(store.files.get(w.image).data,input);
  }
  const small=await sharp(pattern).webp({quality:95}).toBuffer();
  const store=fixture();
  const w=await prepareWorkImages(small,'photo',store,undefined,{optimized:'1'});
  assert.deepEqual(store.files.get(w.image).data,small);
});

test('拒绝损坏文件、动画和比例错误，预览写入失败撤销母版',async()=>{
  const jpg=await sharp(pattern).jpeg().toBuffer();
  const png=await sharp(pattern).png().toBuffer();
  const store=fixture();
  assert.throws(()=>strip(jpg.subarray(0,-2)));
  assert.throws(()=>strip(png.subarray(0,-4)));
  assert.throws(()=>strip(Buffer.concat([png.subarray(0,8),Buffer.alloc(4),Buffer.from('acTL'),Buffer.alloc(4)])),/动画/);
  await assert.rejects(prepareWorkImages(await sharp(pattern).resize(100,100).jpeg().toBuffer(),'panorama',store),/2:1/);
  const save=store.put;
  store.put=async(...args)=>{if(args[0].includes('-preview'))throw Error('write');await save(...args);};
  await assert.rejects(prepareWorkImages(jpg,'panorama',store),/write/);
  assert.equal(store.files.size,0);
});
