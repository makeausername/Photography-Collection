import { sortable, reorder } from './admin-workflow.js';
import { slotPicker } from './admin-library.js';
import { mergeConfig, conflictNotice } from './admin-drafts.js';
const $ = selector => document.querySelector(selector);
const node = (tag, text, cls) => { const e=document.createElement(tag); if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e; };
let context, slides=[], initialized=false, dirty=false, busy=false;
let base,version;
function readHero(){
  const {portfolio}=context;
  version=portfolio.versions.hero;
  base={slides:structuredClone(portfolio.heroSlides || []),heroAutoplay:portfolio.settings.heroAutoplay??'on',heroInterval:portfolio.settings.heroInterval??7};
}
function showHero(fields){
  slides=structuredClone(fields.slides);
  $('#hero-autoplay').value=fields.heroAutoplay;
  $('#hero-interval').value=fields.heroInterval;
  $('#hero-dirty').textContent=dirty?'有未保存的修改':'轮播已保存';
}
export const heroDirty = () => dirty || busy;
const markDirty = () => { dirty=true; $('#hero-dirty').textContent='有未保存的修改'; $('#hero-message').textContent=''; };
function render() {
  const target=$('#hero-slides-list'); target.replaceChildren();
  const select=$('#choose-hero-photo');
  const candidates=context.portfolio.works.filter(w=>w.kind==='photo' && w.status!=='draft');
  const ids=slides.map(slide=>slide.workId);
  select.replaceChildren(new Option('选择已发布照片',''),...candidates.filter(w=>!ids.includes(w.id))
    .map(work=>new Option([work.title,work.location].filter(Boolean).join(' / '),work.id)));
  const replaceSlot=slotPicker(select,'选择轮播照片',candidates,ids,5,$('#add-hero-photo'));
  slides.forEach((slide,index) => {
    const work=context.portfolio.works.find(work=>work.id===slide.workId);
    if(!work||work.status==='draft'){
      const remove=node('button','移除失效的轮播作品','secondary');remove.type='button';
      remove.onclick=()=>{slides.splice(index,1);markDirty();render();};target.append(remove);return;
    }
    const card=node('article',undefined,'hero-editor-card'), header=node('div',undefined,'hero-editor-heading');
    const thumb=node('img'); thumb.src=work.preview;thumb.alt='';
    const title=node('h3',`${String(index+1).padStart(2,'0')} / ${work.title}`), actions=node('div',undefined,'hero-editor-actions');
    for(const [label,step] of [['上移',-1],['下移',1],['移除',0]]) {
      const b=node('button',label,'quiet'); b.type='button'; b.setAttribute('aria-label',`${label}轮播照片 ${work.title}`);
      b.disabled=step!==0 && (index+step<0 || index+step>=slides.length);
      b.onclick=()=>{if(!step)slides.splice(index,1);else [slides[index],slides[index+step]]=[slides[index+step],slides[index]];markDirty();render();};actions.append(b);
    }
    replaceSlot(actions,work,id=>{
      if(busy || slides[index]!==slide)return;
      slides[index]={workId:id,x:50,y:50,mobileX:50,mobileY:50};
      markDirty();render();
    });
    sortable(card,thumb,index,(from,to)=>{if(!busy){slides=reorder(slides,from,to);markDirty();render();}});
    header.append(thumb,title,actions); card.append(header);
    const details=node('details'),summary=node('summary','调整画面位置'),previews=node('div',undefined,'hero-crop-grid');
    summary.setAttribute('aria-label','调整画面位置 '+work.title);details.append(summary,previews);
    for(const [name,x,y,cls] of [['电脑','x','y','desktop'],['手机','mobileX','mobileY','mobile']]) {
      const pane=node('div',undefined,'hero-crop-pane');pane.append(node('p',name));
      const frame=node('div',undefined,'hero-crop-preview '+cls),image=node('img');image.src=work.preview;image.alt=`${work.title} · ${name}裁切预览`;image.loading='lazy';frame.append(image);
      const update=()=>{image.style.objectPosition=`${slide[x]}% ${slide[y]}%`;};update();pane.append(frame);
      for(const [key,axis] of [[x,'水平'],[y,'垂直']]) {
        const label=node('label',`${axis}位置`),input=node('input'),value=node('output',slide[key]+'%');
        input.type='range';input.min='0';input.max='100';input.step='1';input.value=slide[key];input.setAttribute('aria-label',`${name}${axis}位置 · ${work.title}`);
        input.oninput=()=>{slide[key]=Number(input.value);value.textContent=input.value+'%';update();markDirty();};label.append(value,input);pane.append(label);
      }
      previews.append(pane);
    }
    details.append(node('p','拖动滑块，调整照片在画面中的位置。不同屏幕比例会略有差异。','field-help'));card.append(details);target.append(card);
  });
  if(!slides.length)target.append(node('p','还没有选择轮播照片，将显示备用封面。','field-help'));
}
export function mountHeroEditor(value) {
  context=value;
  if(!dirty){readHero();showHero(base);}
  render();
  if(initialized)return; initialized=true;
  $('#hero-autoplay').onchange=markDirty; $('#hero-interval').oninput=markDirty;
  $('#add-hero-photo').onclick=()=>{const id=$('#choose-hero-photo').value;if(!id||slides.length>=5)return;slides.push({workId:id,x:50,y:50,mobileX:50,mobileY:50});markDirty();render();};
  $('#hero-form').onsubmit=async event=>{
    event.preventDefault();if(busy)return;busy=true;
    const form=$('#hero-form'),message=$('#hero-message');
    const draft={slides,heroAutoplay:$('#hero-autoplay').value,heroInterval:Number($('#hero-interval').value)};
    const previous=base;
    form.inert=true;
    try {
      const saved=await context.api('/api/hero',context.json('PUT',{...draft,editVersion:version}));
      const p=context.portfolio;
      p.versions.hero=saved.editVersion;
      p.heroSlides=structuredClone(slides);
      Object.assign(p.settings,{heroSlides:p.heroSlides,heroInterval:draft.heroInterval,heroAutoplay:draft.heroAutoplay});
      dirty=false;
      message.textContent=await context.syncCommitted({})?'封面轮播已更新。':'封面轮播已保存，完整图库暂未同步。';
    } catch(error) {
      if(error.code!=='EDIT_CONFLICT'){message.textContent=error.message;return;}
      try{await context.refresh();}
      catch{message.textContent='其他窗口已更新轮播，本次未保存。读取失败，请联网后重试。';return;}
      readHero();
      const merged=mergeConfig(previous,draft,base);
      dirty=merged.dirty;showHero(merged.fields);render();
      message.textContent=conflictNotice('轮播',merged);
    } finally {busy=false;form.inert=false;}
  };
}
