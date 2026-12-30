import { $,element as el } from './admin-monitor.js';

export function previewImages(portfolio,fields){
  const works=portfolio.works.filter(w=>w.status!=='draft');
  const photos=works.filter(w=>w.kind==='photo');
  const fallback=photos.find(w=>w.id===fields.coverWorkId)||photos[0];
  const slide=portfolio.heroSlides?.[0];
  const usesCarousel=Array.isArray(portfolio.settings.heroSlides)&&!!slide;
  const first=usesCarousel ? photos.find(w=>w.id===slide.workId)||fallback : fallback;
  return {fallback,first,usesCarousel,share:works.find(w=>w.id===fields.shareCoverWorkId)||first||works[0]};
}

let portfolio,form,panel,modal,tab='site',mobile=false;
const pages={site:'首页',about:'关于',protection:'水印',share:'分享'};
function imagePanel(work,fields){
  const frame=el('div','proof-image');
  if(!work){frame.append(el('p','field-help','还没有可预览的已发布照片'));return frame;}
  // Reuse the protected preview instead of reloading it on every keystroke.
  const previous=panel.querySelector('.proof-image img');
  const image=previous?.getAttribute('src')===work.preview?previous:el('img');
  if(image!==previous)image.src=work.preview;
  image.alt=work.title;
  frame.append(image);
  if(['on','both'].includes(fields.watermark) && work.kind==='photo'){
    const stamp=el('span','proof-stamp',work.demo?'Watermark demo · KosmoYonder':'© KosmoYonder');
    stamp.dataset.at=fields.watermarkPosition;
    stamp.style.opacity=String(Math.min(85,Math.max(25,Number(fields.watermarkOpacity)||55))/100);
    frame.append(stamp);
  }
  return frame;
}
function draw(){
  const data=Object.fromEntries(new FormData(form));
  const {fallback,share,usesCarousel}=previewImages(portfolio,data);
  const screen=panel.querySelector('.proof-screen');
  screen.dataset.mobile=String(mobile);
  const content=el('div','proof-page'),brand=el('strong','proof-brand',data.name||'网站名称');
  const note=panel.querySelector('.proof-note');
  note.textContent='仅在后台预览，保存后才对访客生效。';
  if(tab==='site'){
    content.append(brand,el('p','proof-subtitle',data.subtitle),imagePanel(fallback,data));
    if(data.homeIntro)content.append(el('p','proof-intro',data.homeIntro));
    if(data.icpNumber||data.policeNumber)content.append(el('small','proof-foot',[data.icpNumber,data.policeNumber].filter(Boolean).join(' · ')));
    note.textContent=usesCarousel?'这里展示备用封面。已有轮播时，访客会先看到轮播照片。':'展示当前封面和首页简介的排版示意。';
  }else if(tab==='about'){
    content.append(brand);
    if(portfolio.settings.profilePhoto) {
      const photo=panel.querySelector('.proof-profile') || el('img','proof-profile');if(!photo.src)photo.src='/profile.webp';photo.alt='当前个人介绍照片';content.append(photo);
    }
    content.append(el('p','proof-intro',data.bio||'尚未填写个人介绍'));
    for(const [key,label] of [['email','联系邮箱'],['xiaohongshuUrl','小红书'],['vcgUrl','视觉中国'],['tuchongUrl','图虫']]){
      if(data[key])content.append(el('p','proof-contact',label+'　'+data[key]));
    }
  }else if(tab==='protection'){
    content.append(imagePanel(fallback,data),el('p','proof-intro',data.copyrightNotice),
      el('small','proof-foot','长边 '+data.displayMax+' px · '+(data.imageGuard==='on'?'限制拖拽':'允许拖拽')));
    note.textContent=({blind:'隐形水印写入展示图，画面上不显示文字。',both:'已选隐形水印和文字署名。这里仅示意署名位置。',on:'署名位置与透明度为示意，请保存后查看展示图。',off:'当前未开启水印。'})[data.watermark];
  }else{
    content.append(imagePanel(share,{...data,watermark:'off'}),brand,el('p','proof-subtitle',data.subtitle));
    note.textContent='展示分享封面选图和标题。实际卡片以保存后生成的图片为准。';
  }
  screen.replaceChildren(content);
  for(const b of panel.querySelectorAll('[data-proof]'))b.setAttribute('aria-pressed',String(b.dataset.proof===tab));
  for(const b of panel.querySelectorAll('[data-device]'))b.setAttribute('aria-pressed',String((b.dataset.device==='mobile')===mobile));
}
export function mountPreview(next){
  if(portfolio?.settings.profilePhoto!==next.settings.profilePhoto)panel?.querySelector('.proof-profile')?.remove();
  portfolio=next;
  if(panel){draw();return;}
  form=$('#settings-form');
  panel=el('aside','live-proof');
  panel.innerHTML='<div class="proof-heading"><h3>实时预览</h3><div><button data-device="desktop">电脑</button><button data-device="mobile">手机</button></div></div>'+
    '<div class="proof-tabs"></div><div class="proof-screen"></div><p class="proof-note field-help"></p><p class="field-help">预览不会自动保存。</p>';
  for(const [key,name] of Object.entries(pages)){
    const b=el('button','',name);b.dataset.proof=key;
    b.onclick=()=>{tab=key;draw();};
    panel.querySelector('.proof-tabs').append(b);
  }
  for(const b of panel.querySelectorAll('[data-device]'))b.onclick=()=>{mobile=b.dataset.device==='mobile';draw();};
  form.after(panel);
  modal=el('dialog','preview-modal');
  const close=el('button','secondary','关闭预览');close.onclick=()=>modal.close();modal.append(close);
  document.body.append(modal);
  const launch=el('button','secondary launch-proof','预览');launch.type='button';
  launch.onclick=()=>{modal.prepend(panel);draw();modal.showModal();};
  modal.onclose=()=>form.after(panel);
  form.querySelector('.settings-save .primary').before(launch);
  form.addEventListener('input',e=>{
    const key=e.target.name;
    if(key==='shareCoverWorkId')tab='share';
    else if(['bio','email','xiaohongshuUrl','vcgUrl','tuchongUrl'].includes(key))tab='about';
    else if(['watermark','watermarkOpacity','watermarkPosition','displayMax','imageGuard','touchGuard','contextGuard','copyrightNotice'].includes(key))tab='protection';
    else tab='site';
    draw();
  });
  draw();
}
