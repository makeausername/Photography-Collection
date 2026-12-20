import test from 'node:test';
import assert from 'node:assert/strict';
import { swipeDirection, bindPhotoSwipe } from '../public/photo-gestures.js';

test('切图识别短快滑、长拖和回撤，忽略轻触和纵向滚动', () => {
  assert.equal(swipeDirection(-35,4,-.7,390),1);
  assert.equal(swipeDirection(32,2,.6,390),-1);
  assert.equal(swipeDirection(35,2,.12,390),0);
  assert.equal(swipeDirection(-74,4,0,390),1);
  assert.equal(swipeDirection(-30,0,.9,390),0);
  assert.equal(swipeDirection(12,1,1,390),0);
  assert.equal(swipeDirection(85,80,1,390),0);
  assert.equal(swipeDirection(100,2,.01,1440),-1);
});

test('单指跟手，边界减速，取消和多指缩放不会触发切图', t => {
  const target={closest:()=>null}, listeners={}, img={style:{}}, moves=[];
  const surface={clientWidth:390,addEventListener(key,fn){listeners[key]=fn;}};
  const trigger=(type,x,timeStamp,n=1)=>{
    const point={clientX:x,clientY:50};
    listeners['touch'+type]({target,timeStamp,touches:Array(n).fill(point),changedTouches:[point]});
  };
  globalThis.window={visualViewport:{scale:1}};
  globalThis.matchMedia=()=>({matches:false});
  t.after(()=>{delete globalThis.window;delete globalThis.matchMedia;});
  bindPhotoSwipe(surface,()=>img,d=>d===1,d=>moves.push(d));
  trigger('start',200,0);trigger('move',160,40);
  assert.match(img.style.transform,/-40px/);
  trigger('cancel',160,50,0);
  assert.equal(img.style.transform,'');
  trigger('start',200,80);trigger('move',300,150);
  assert.match(img.style.transform,/18px/);
  trigger('end',300,160,0);
  trigger('start',200,200);trigger('move',120,260,2);trigger('end',100,270,0);
  window.visualViewport.scale=2;
  trigger('start',200,280);trigger('move',120,300);trigger('end',90,320,0);
  assert.deepEqual(moves,[]);
  window.visualViewport.scale=1;
  trigger('start',200,340);trigger('move',160,380);trigger('end',160,390,0);
  assert.deepEqual(moves,[1]);
});
