import {maxStops,validateTour} from './tour.js';

export function tourEditor(form,view,openPreview){
  const field=form.elements.tour,box=form.querySelector('#tour-list');
  const play=form.querySelector('#tour-play'),add=form.querySelector('#tour-add');
  const note=form.querySelector('#tour-note');
  let stops=[];
  const state=playing=>{
    play.textContent=playing?'停止试播':'试播路线';
    play.setAttribute('aria-pressed',String(playing));
  };
  const capture=player=>({
    yaw:Math.round(player.getYaw()),pitch:Math.round(player.getPitch()),
    hfov:Math.min(120,Math.max(40,Math.round(player.getHfov())))
  });
  function commit(){
    field.value=JSON.stringify(stops);
    field.dispatchEvent(new Event('input',{bubbles:true}));
    note.textContent=stops.length?'从初始视角出发，按顺序移动，最后回到起点。':'未添加镜头时，自动环绕一周。';
  }
  async function preview(){
    const original=field.value;
    if(!view())await openPreview();
    if(!form.closest('dialog').open||field.value!==original)return null;
    if(!view()){note.textContent='请先打开全景预览。';return null;}
    return view();
  }
  add.onclick=async()=>{
    const player=await preview();
    if(!player||stops.length>=maxStops)return;
    player.stop?.();
    stops.push({...capture(player),seconds:8});
    commit();render();
    note.textContent='已记录镜头 '+stops.length+'。拖动画面，继续取景。';
  };
  play.onclick=async()=>{
    if(play.getAttribute('aria-pressed')==='true'){view()?.stop();return;}
    const player=await preview();
    if(!player?.tour){note.textContent='当前预览不支持巡游试播。';return;}
    const first=Object.fromEntries(['yaw','pitch','hfov'].map(k=>[k,Number(form.elements[k].value)]));
    try{validateTour([{...first,seconds:8}]);validateTour(stops);}
    catch(e){note.textContent=e.message;return;}
    player.tour(stops,first);
    form.querySelector('#angle-canvas').scrollIntoView({block:'center'});
  };
  function render(){
    box.replaceChildren();
    add.disabled=stops.length>=maxStops;
    stops.forEach((stop,i)=>{
      const row=document.createElement('li'),number=i+1;
      const controls=document.createElement('div');
      function button(label,action,disabled=false){
        const b=document.createElement('button');
        b.type='button';b.textContent=label;b.className='quiet';b.disabled=disabled;
        b.setAttribute('aria-label',label+' · 镜头 '+number);
        b.onclick=action;controls.append(b);
      }
      const caption=document.createElement('strong');
      caption.textContent='镜头 '+String(number).padStart(2,'0');
      row.append(caption,controls);
      function update(index,remove=false){
        view()?.stop?.();
        stops.splice(i,1);
        if(!remove)stops.splice(index,0,stop);
        commit();render();
        (box.children[Math.min(index,stops.length-1)]?.querySelector('button')||add).focus();
      }
      button('定位',async()=>{
        const player=await preview();
        if(!player)return;
        player.lookAt(stop.pitch,stop.yaw,stop.hfov,0);
        form.querySelector('#angle-canvas').scrollIntoView({block:'center'});
      });
      button('上移',()=>update(i-1),i===0);
      button('下移',()=>update(i+1),i===stops.length-1);
      button('移除',()=>update(i,true));
      const inputs=document.createElement('div');inputs.className='tour-fields';
      for(const [key,text,min,max] of [['yaw','水平 °',-180,180],['pitch','俯仰 °',-90,90],['hfov','视野 °',40,120],['seconds','用时 / 秒',2,60]]){
        const label=document.createElement('label'),input=document.createElement('input');
        label.textContent=text;
        Object.assign(input,{type:'number',min,max,step:'any',required:true,value:stop[key]});
        input.setAttribute('aria-label','镜头 '+number+' '+text);
        input.oninput=()=>{view()?.stop?.();stop[key]=input.valueAsNumber;commit();};
        label.append(input);inputs.append(label);
      }
      row.append(inputs);box.append(row);
    });
  }
  return {state,load(){
    stops=JSON.parse(field.value||'[]');
    note.textContent=stops.length?'按顺序移动，最后回到初始视角。':'未添加镜头时，自动环绕一周。';
    state(false);render();
  }};
}
