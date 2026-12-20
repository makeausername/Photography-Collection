// Reordering stays inside one editor. Arrow controls remain available for keyboard users.
export function sortable(row,handle,index,move) {
  row.dataset.sortIndex=String(index);
  handle.classList.add('sort-handle');
  handle.title='拖动排序';
  handle.onpointerdown = event=>{
    if(!event.isPrimary || event.button!==0 || event.target.closest('button,input,textarea,select,a,summary'))return;
    const group=row.parentElement;
    if(!group)return;
    const start=event.clientY;
    let target,frame,y=start,x=event.clientX;
    const reset=()=>{
      cancelAnimationFrame(frame);
      row.classList.remove('moving');
      target?.classList.remove('move-to');
      handle.onpointermove=handle.onpointerup=handle.onpointercancel=handle.onlostpointercapture=null;
    };
    function point(){
      const hit=document.elementFromPoint(x,y)?.closest('[data-sort-index]');
      target?.classList.remove('move-to');
      target=hit?.parentElement===group && hit!==row ? hit : null;
      if (target) {
        target.dataset.dropSide = Number(target.dataset.sortIndex) < index ? 'before' : 'after';
        target.classList.add('move-to');
      }
    }
    function tick(){
      const dy=y<90?-10:y>window.innerHeight-70?10:0;
      if (dy) {window.scrollBy(0,dy);point();}
      frame=requestAnimationFrame(tick);
    }
    handle.setPointerCapture(event.pointerId);
    handle.onpointermove=e=>{
      if(e.pointerId!==event.pointerId)return;
      x=e.clientX;y=e.clientY;
      if(!frame && Math.abs(y-start)<4)return;
      if(!frame){row.classList.add('moving');frame=requestAnimationFrame(tick);}
      point();
    };
    handle.onpointercancel=handle.onlostpointercapture=reset;
    handle.onpointerup=e=>{
      if(e.pointerId!==event.pointerId)return;
      reset();
      if(target && row.isConnected)move(index,Number(target.dataset.sortIndex));
    };
  };
  for(const image of handle.querySelectorAll('img')) image.draggable=false;
  if(handle.tagName==='IMG')handle.draggable=false;
}

export function reorder(items,from,to) {
  const next=items.slice();
  if(from>=0&&from<next.length&&to>=0&&to<next.length)next.splice(to,0,...next.splice(from,1));
  return next;
}

export function journalState(entry,draft=entry.draft) {
  if(!entry.live)return '草稿';
  const normalized=value=>JSON.stringify([
    value.title.trim(),value.excerpt.trim(),value.coverWorkId,value.seriesId,
    value.blocks.map(b=>b.type==='image'?[b.type,b.workId,b.caption.trim()]:[b.type,b.text.trim()])
  ]);
  return normalized(draft)===normalized(entry.live)?'已发布':'有修改待发布';
}
export function matchEntry(entry,query,status) {
  if(status && journalState(entry)!==status)return false;
  const q=query.trim().toLocaleLowerCase();
  return !q || [entry.draft.title,entry.draft.excerpt,entry.live?.title,...entry.draft.blocks.map(b=>b.text||b.caption)].some(t=>t?.toLocaleLowerCase().includes(q));
}
