import {layoutHotspots} from '../public/panorama-hotspots.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {route,validateTour} from '../public/tour.js';
import {imageDelivery} from '../lib/response-images.mjs';
import {linkMonitor,patchVisible} from '../public/panorama-levels.js';
const first={yaw:170,pitch:20,hfov:70};
const next={yaw:-170,pitch:10,hfov:50,seconds:6};
test('巡游走短弧跨越经线，按秒到达并回到初始角度',()=>{
  const position=route(first,[next]);
  assert.deepEqual(position(3),{yaw:-180,pitch:15,hfov:60});
  assert.equal(position(6).yaw,-170);
  assert.deepEqual(position(12),first);
  assert.deepEqual(route(first,[])(0),first);
});
test('只接受有界的数值镜头，忽略额外字段',()=>{
  assert.deepEqual(validateTour([{...next,foo:'x'}]),[next]);
  for(const item of [null,'',{},[null],Array(17).fill(next),...[{yaw:190},{pitch:91},{seconds:0},{seconds:'4'},{hfov:Infinity}].map(p=>[{...next,...p}])]){
    assert.throws(()=>validateTour(item));
  }
});
test('单个慢切片不会降档，持续慢速后只由空闲探测恢复',()=>{
  const link=linkMonitor();
  const slow=()=>link.sample(75000,1800,3,true);
  slow();assert.equal(link.slow,false);
  slow();slow();assert.equal(link.slow,true);
  for(let i=0;i<4;i++)link.sample(85000,100,2,true);
  assert.equal(link.slow,true);
  assert.ok(link.probe([{bytes:80000,elapsed:100,headers:20},{bytes:80000,elapsed:150,headers:20}]));
  assert.equal(link.slow,false);
});
test('同内容签名按请求方法短时复用，权限每次核验，失效、错误和过期可重签',async()=>{
  let time=0,count=0,fail=false;
  const deliver=imageDelivery({provider:'oss',async deliveryURL(){if(fail)throw Error('断开');return String(++count);}},60,()=>time);
  function run(method='GET',allowed=true){
    return deliver({req:{method},redirect:(_,url)=>url,sendStatus:n=>n},Buffer.from('protected'),'webp',()=>allowed);
  }
  assert.deepEqual(await Promise.all([run(),run()]),['1','1']);
  assert.equal(await run('GET',false),404);
  assert.equal(await run('HEAD'),'2');
  time=30000;assert.equal(await run(),'3');
  deliver.clear();fail=true;await assert.rejects(run());fail=false;
  assert.equal(await run(),'4');
});
test('球面切片覆盖极点、接缝和视野边界，不能只凭四角丢弃细节',()=>{
  for(let i=0;i<16;i++)for(let j=0;j<8;j++){
    const cell={yaw:((i+.5)/16-.5)*2*Math.PI,du:1/16,v:j/8,dv:1/8};
    for(const u of [0,.32,1])for(const v of [0,.72,1]){
      const a=((i+u)/16-.5)*Math.PI*2,b=(.5-(j+v)/8)*Math.PI;
      const normal={x:-Math.cos(b)*Math.sin(a),y:Math.sin(b),z:Math.cos(b)*Math.cos(a)};
      assert.ok(patchVisible(cell,[{normal,constant:-10}]));
      assert.ok(!patchVisible({...cell,yaw:cell.yaw+Math.PI,v:(7-j)/8},[{normal,constant:-9}]));
    }
  }
});
test('横竖屏切换后陀螺仪边缘热点不闪烁，真正移出后隐藏',()=>{
  const point={x:-8,y:300,width:100,height:44};
  const place=(x,prev)=>layoutHotspots([{...point,x}],390,844,false,prev,[],0,true).placed;
  const initial=place(-8,[]);
  assert.equal(initial[0].x,6);
  assert.ok(place(-22,initial)[0]);
  assert.equal(place(-50,initial)[0],null);
  assert.equal(place(-8,[])[0].y,278);
});