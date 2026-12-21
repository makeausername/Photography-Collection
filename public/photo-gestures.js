// Native vertical scrolling and pinch zoom stay with the browser.
export function swipeDirection(dx, dy, speed, width) {
  const distance = Math.abs(dx);
  if (distance < 22 || distance <= Math.abs(dy) * 1.5) return 0;
  if (distance < Math.min(90, width * .17) && Math.sign(dx) * speed < .48) return 0;
  return dx < 0 ? 1 : -1;
}

export function bindPhotoSwipe(surface, getImage, canMove, move) {
  let drag, suppressUntil = 0;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const zoomed = () => (window.visualViewport?.scale || 1) > 1.01;
  function reset() {
    if (!drag) return;
    drag.img.style.transition = '';
    drag.img.style.transform = '';
    drag = null;
  }
  surface.addEventListener('touchstart', event => {
    reset();
    const img = getImage();
    if (!img || zoomed() || event.touches.length !== 1 || event.target.closest('button,a')) return;
    const {clientX:x, clientY:y} = event.touches[0];
    drag = {img, x, y, last:x, time:event.timeStamp, width:surface.clientWidth, speed:0};
  }, {passive:true});
  surface.addEventListener('touchmove', event => {
    if (!drag) return;
    if (event.touches.length !== 1 || zoomed()) return reset();
    const {clientX:x,clientY:y} = event.touches[0];
    const dx = x - drag.x, dy = y - drag.y;
    if (!drag.tracking) {
      if (Math.max(Math.abs(dx),Math.abs(dy)) < 7) return;
      if (Math.abs(dx) <= Math.abs(dy)*1.5) return reset();
      drag.tracking = true;
    }
    const dt = event.timeStamp - drag.time;
    if (dt >= 8) {
      drag.speed = (x - drag.last)/dt;
      drag.last = x;
      drag.time = event.timeStamp;
    }
    drag.img.style.transition = 'none';
    drag.img.style.transform = 'translate3d(' + dx*(canMove(dx < 0 ? 1 : -1) ? 1 : .18) + 'px,0,0)';
  }, {passive:true});
  surface.addEventListener('touchend', event => {
    if (!drag?.tracking || zoomed() || event.touches.length) return reset();
    const end = event.changedTouches[0];
    const speed = event.timeStamp - drag.time < 95 ? drag.speed : 0;
    const direction = swipeDirection(end.clientX-drag.x, end.clientY-drag.y, speed, drag.width);
    const img = drag.img;
    drag = null;
    suppressUntil = performance.now()+350;
    img.style.transition = reduced.matches ? 'none' : 'transform 180ms ease-out, opacity 180ms ease-out';
    img.style.transform = '';
    setTimeout(() => { if (drag?.img !== img) img.style.transition = ''; }, 200);
    if (direction && canMove(direction)) move(direction);
  }, {passive:true});
  surface.addEventListener('touchcancel', reset);
  surface.addEventListener('click', event => {
    if (event.detail && performance.now() < suppressUntil && !event.target.closest('a,button')) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  return reset;
}

// Touch uses the native scroll container (including inertia and pinch). Mouse
// and pen require explicit panning. A drag must never become a tap on release.
export function bindPhotoPan(surface,isPhoto){
  let drag,skipClick=false;
  const zoomed=()=>surface.classList.contains('photo-zoomed');
  function reset(){
    const id=drag?.id;
    drag=null;
    surface.classList.remove('is-panning');
    if(id!=null && surface.hasPointerCapture(id))surface.releasePointerCapture(id);
  }
  surface.addEventListener('pointerdown',e=>{
    if(!e.isPrimary){skipClick=true;reset();return;}
    reset();
    skipClick=false;
    if(!isPhoto() || e.button!==0 || e.target.closest('button,a'))return;
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:surface.scrollLeft,top:surface.scrollTop,
      manual:zoomed() && e.pointerType!=='touch'};
    if(drag.manual)surface.setPointerCapture(e.pointerId);
  });
  surface.addEventListener('dragstart',e=>{if(drag?.manual)e.preventDefault();});
  function pan(e){
    if(!drag || e.pointerId!==drag.id)return;
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
    if(!skipClick && Math.hypot(dx,dy)<6)return;
    skipClick=true;
    if(!drag.manual || !zoomed())return;
    surface.classList.add('is-panning');
    surface.scrollLeft=drag.left-dx;
    surface.scrollTop=drag.top-dy;
  }
  surface.addEventListener('pointermove',pan);
  surface.addEventListener('pointerup',e=>{
    if(e.pointerId!==drag?.id)return;
    pan(e);
    reset();
  });
  for(const type of ['pointercancel','lostpointercapture']){
    surface.addEventListener(type,e=>{if(e.pointerId===drag?.id){skipClick=true;reset();}});
  }
  surface.addEventListener('click',e=>{
    if(skipClick && e.detail && !e.target.closest('button,a')){
      skipClick=false;
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  },true);
  return reset;
}
