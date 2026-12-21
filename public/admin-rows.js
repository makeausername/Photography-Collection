import {categoryOptions} from './categories.js';

// A blank override follows the batch. Explicit clearing must remain distinct.
export function metadataInputs(portfolio, values, change, label, overrides=false) {
  const container=document.createElement('div');
  container.className='metadata-row';
  const inputs={};
  for(const [key,title,options] of [
    ['category','题材',categoryOptions(portfolio.works,portfolio.settings).map(c=>[c,c])],
    ['location','地点'],
    ['seriesId','系列',[['','不加入系列'],...portfolio.series.map(s=>[s.id,s.title])]]
  ]){
    const field=document.createElement('label');
    field.textContent=title;
    const input=inputs[key]=document.createElement(options?'select':'input');
    input.setAttribute('aria-label',label+' · '+title);
    if(options){
      if(overrides)input.append(new Option('跟随统一设置',''));
      for(const [id,text] of options)input.append(new Option(text,overrides&&!id?'-':id));
    }else{
      input.placeholder=overrides?'空白跟随统一设置':'拍摄地点';
      input.maxLength=100;
    }
    input.value=overrides&&key==='seriesId'&&values[key]===''?'-':values[key]||'';
    input.oninput=()=>change(key,overrides&&!input.value?undefined:input.value==='-'&&key==='seriesId'?'':input.value);
    field.append(input);
    container.append(field);
  }
  return {container,inputs};
}

export function batchRows(works,portfolio,container){
  const rows=new Map();
  const tools=document.createElement('div'),list=document.createElement('div');
  tools.className='row-tools';
  tools.innerHTML='<input type="search" placeholder="搜索标题或地点" aria-label="逐张查找作品">'+
    '<button type="button" class="quiet" aria-pressed="false">只看已修改</button>'+
    '<select aria-label="跳至作品组"></select><span role="status"></span>';
  const search=tools.querySelector('input'),modified=tools.querySelector('button');
  const group=tools.querySelector('select'),status=tools.querySelector('span');
  const limit=6;
  let matches=works;
  const count=()=>{status.textContent=matches.length+' 幅 · 已修改 '+rows.size+' 幅';};
  const render=(locate=true)=>{
    const offset=Number(group.value)||0;
    list.replaceChildren(...matches.slice(offset,offset+limit).map(makeRow));
    if(!matches.length)list.textContent='没有符合条件的作品。';
    count();
    // The tools stick to the scrollport. Anchor the first result itself,
    // without moving the page behind the dialog or stealing search focus.
    if(locate && container.getClientRects().length){
      const viewport=container.closest('.dialog-scroll');
      const top=viewport.getBoundingClientRect().top;
      viewport.scrollTop+=list.getBoundingClientRect().top-top-tools.offsetHeight-10;
    }
  };
  function filter(locate=true){
    const q=search.value.trim().toLowerCase();
    const changed=modified.getAttribute('aria-pressed')==='true';
    matches=works.filter(w=>{
      const patch=rows.get(w.id);
      return (!changed || patch) && [w.title,w.location,patch?.title,patch?.location]
        .some(text=>text?.toLowerCase().includes(q));
    });
    group.replaceChildren();
    for(let i=0;i<matches.length;i+=limit){
      group.append(new Option('第 '+(i+1)+'–'+Math.min(matches.length,i+limit)+' 幅',String(i)));
    }
    group.hidden=matches.length<=limit;
    render(locate);
  }
  search.oninput=()=>filter();
  search.onkeydown=event=>{if(event.key==='Enter')event.preventDefault();};
  group.onchange=()=>render();
  modified.onclick=()=>{
    modified.setAttribute('aria-pressed',String(modified.getAttribute('aria-pressed')!=='true'));
    filter();
  };
  tools.hidden=works.length<=limit;
  container.replaceChildren(tools,list);
  filter(false);
  return rows;

  function makeRow(work){
    const values={...work,...rows.get(work.id)};
    const row=document.createElement('div');
    row.className='batch-row';
    const img=document.createElement('img');
    img.src=work.preview;img.loading='lazy';img.alt='';
    const title=document.createElement('input');
    title.value=values.title;title.maxLength=80;title.setAttribute('aria-label','作品标题 · '+work.title);
    const change=(key,value)=>{
      const patch=rows.get(work.id)||{};
      if(value===(work[key]??''))delete patch[key];else patch[key]=value;
      if(Object.keys(patch).length)rows.set(work.id,patch);else rows.delete(work.id);
      row.classList.toggle('is-changed',rows.has(work.id));
      count();
    };
    title.oninput=()=>change('title',title.value);
    row.classList.toggle('is-changed',rows.has(work.id));
    row.append(img,title,metadataInputs(portfolio,values,change,work.title).container);
    return row;
  }
}

// Compare only local pixels. No file names, hashes or suggestions leave the browser.
export function signature(bitmap){
  const canvas=document.createElement('canvas');
  canvas.width=9;canvas.height=8;
  const ctx=canvas.getContext('2d');
  ctx.imageSmoothingQuality='high';
  ctx.drawImage(bitmap,0,0,9,8);
  const data=ctx.getImageData(0,0,9,8).data;
  const gray=[];
  for(let i=0;i<data.length;i+=4)gray.push((data[i]*3+data[i+1]*6+data[i+2])/10);
  return gray;
}
export function similar(a,b){
  if(!a||!b||Math.max(...a)-Math.min(...a)<25)return false;
  let distance=0,delta=0;
  for(let i=0;i<72;i++){
    delta+=Math.abs(a[i]-b[i]);
    if(i%9 && (a[i]>a[i-1])!==(b[i]>b[i-1]))distance++;
  }
  return distance<=6 && delta<72*18;
}
