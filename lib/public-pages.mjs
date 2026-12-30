import { publishedKind, workById } from './catalog.mjs';
import { categoryOptions } from '../public/categories.js';
import { acceptsEnquiries } from '../public/contact.js';
import { emptyCollection, seriesCount } from '../public/collection-copy.js';
import { resolveHeroSlides } from './hero.mjs';
import { seriesMembers, queryWorks, libraryPage, featured, publicSeries } from './library.mjs';
import { coverSize } from './share-cover.mjs';
import { imageSources, phoneMedia, phoneCover } from '../public/image-sources.js';
import { readFileSync } from 'node:fs';
import { pageShare } from './page-sharing.mjs';
import { journalEntries, journalList, journalArticle, journalExcerpt, journalWork } from './journal.mjs';

const titles = { home: '摄影作品集', works: '摄影作品', panoramas: '360° 全景', about: '关于摄影师', work: '作品', series: '旅行系列', journal:'随记', entry:'随记', notfound: '页面未找到' };
const views = new Map();
function readView(name) {
  if (!views.has(name)) views.set(name, readFileSync(new URL(`../views/${name}.html`, import.meta.url), 'utf8'));
  return views.get(name);
}
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const externalLink = (url, content) => `<a href="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer">${content}</a>`;

export function validSocialURL(value) {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password; } catch { return false; }
}

function contactLinks(settings, { showAddress = false } = {}) {
  const links = [];
  if (settings.email) {
    const email = escapeHTML(settings.email);
    links.push(showAddress
      ? `<span class="contact-email">
          <a id="licensing-email" href="mailto:${email}"><span>${email}</span> <span aria-hidden="true">↗</span></a>
          <button type="button" id="copy-email" aria-label="复制邮箱地址" title="复制邮箱地址" disabled>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
              <rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v9a1 1 0 0 0 1 1h1"/>
            </svg>
          </button>
        </span>`
      : `<a href="mailto:${email}">联系邮箱 ↗</a>`);
  }
  for (const [key,label] of [['vcgUrl','视觉中国'],['tuchongUrl','图虫']]) if (settings[key] && validSocialURL(settings[key])) links.push(externalLink(settings[key], label + ' ↗'));
  if (settings.xiaohongshuUrl && validSocialURL(settings.xiaohongshuUrl)) {
    links.push(`<a data-xhs-profile href="${escapeHTML(settings.xiaohongshuUrl)}" target="_blank" rel="noopener noreferrer">小红书 ↗</a>`);
  }
  return links.join('');
}

function contactSection(settings) {
  const open = acceptsEnquiries(settings);
  const context = [];
  if (settings.email) {
    context.push('照片里的地方，你去时是什么样子？');
    context.push('摄影交流、图片授权或拍摄合作，欢迎来信。');
  }
  if (settings.wechat) context.push('微信 ' + escapeHTML(settings.wechat));
  if (!open) context.push('作品仅供欣赏，暂不接受授权申请。');
  return `<section id="contacts" class="contact-section">
    <h2>${open ? '联系与图片使用' : '图片使用'}</h2>
    <p id="contact-context">${context.join('<br>')}</p>
    <div class="contacts">${contactLinks(settings, { showAddress: true })}</div>
  </section>`;
}

function filingHTML(settings) {
  const items = [];
  if (settings.icpNumber) items.push(externalLink('https://beian.miit.gov.cn/', escapeHTML(settings.icpNumber)));
  const policeCode = settings.policeNumber?.match(/公网安备\s*(\d{14})\s*号$/)?.[1];
  if (policeCode) items.push(externalLink(`https://beian.mps.gov.cn/#/query/webSearch?code=${policeCode}`, `<img src="/beian-police.png" width="20" height="20" alt="">${escapeHTML(settings.policeNumber)}`));
  return items.length ? `<div class="footer-filing" aria-label="网站备案信息">${items.join('')}</div>` : '';
}

export function renderPublicPage(page, settings = {}, work, sharing, context = {}) {
  if (!Object.hasOwn(titles, page)) throw new Error('Unknown public page');
  const home = page === 'home';
  const sections = home ? ['intro', 'works', 'panoramas', 'about-preview'] : page === 'series' ? ['works','panoramas'] : [page];
  const breadcrumb = home ? '' : `<div class="page-breadcrumb section-shell"><a href="/">首页</a><span aria-hidden="true">/</span><span>${titles[page]}</span></div>`;
  const siteName = escapeHTML(settings.name || 'KosmoYonder');
  const subtitle = escapeHTML(settings.subtitle || '风光与旅行摄影');
  const homeIntro = escapeHTML(settings.homeIntro || '自然风光与旅行摄影。');
  let content = breadcrumb + sections.filter(name => !['work','notfound','journal','entry'].includes(name)).map(name => readView(name).replace(/\{\{(headingTag|siteName|homeIntro|subtitle|bio)\}\}/g, (_, key) => ({ headingTag: home || page === 'series' ? 'h2' : 'h1', siteName, homeIntro, subtitle, bio: escapeHTML(settings.bio || '') })[key])).join('\n');
  if(page==='journal')content+=journalList(context.db,{page:context.journalPage||1});
  if(page==='entry')content=journalArticle(context.db,context.entry,{preview:context.preview});
  if (work) content = `<section class="work-detail"><p class="eyebrow">${work.kind === 'panorama' ? '360° / PANORAMA' : 'PHOTOGRAPHY / JOURNEYS'}</p><h1>${escapeHTML(work.title)}</h1><p class="work-place">${escapeHTML([work.location, work.year, work.category].filter(Boolean).join(' / '))}</p><button id="detail-view" class="detail-image" aria-label="${work.kind === 'panorama' ? '进入全景' : '查看大图'}"><img data-artwork draggable="false" src="/media/${encodeURIComponent(work.id)}/${work.kind === 'panorama' ? 'preview' : 'image'}.jpg" srcset="${imageSources(`/media/${encodeURIComponent(work.id)}/${work.kind === 'panorama' ? 'preview' : 'image'}.jpg`, work, work.kind === 'panorama' ? 1200 : (settings.displayMax || 2400))}" sizes="(max-width: 1200px) 92vw, 1120px" decoding="async" fetchpriority="high" alt="${escapeHTML(work.title)}"><span>${work.kind === 'panorama' ? '360° 进入全景' : '查看大图 ↗'}</span></button><div class="detail-toolbar"><button id="detail-share" class="share-trigger">↗ 分享作品</button><a href="${work.kind === 'panorama' ? '/panoramas' : '/works'}">浏览更多作品 →</a></div><p class="detail-description">${escapeHTML(work.description)}</p>${work.demo ? `<p class="detail-credit">示例图片 · ${escapeHTML(work.credit)} ${work.source && validSocialURL(work.source) ? externalLink(work.source, '查看来源') : ''} ${work.licenseUrl && validSocialURL(work.licenseUrl) ? externalLink(work.licenseUrl, '许可协议') : ''}</p>` : ''}</section>`;
  if (page === 'series') { let searchForms = 0; content = content.replace(/<form id="public-search"[\s\S]*?<\/form>/g, html => ++searchForms === 1 ? html : ''); }
  if (home) content = content.replace(/<form id="public-search"[\s\S]*?<\/form>/g, '');
  if (page === 'notfound') content = `<section class="not-found section-shell"><p class="eyebrow">404</p><h1>找不到这个页面</h1><p>链接可能有误，或作品已被移除。</p><a class="text-link" href="/works">浏览摄影作品 →</a></section>`;
  if (page === 'about') {
    if (settings.profilePhoto) content = content.replace('<p class="about-motto">', '<img class="profile-photo" src="/profile.webp" alt="'+siteName+' 的个人照片" loading="lazy"><p class="about-motto">');
    content = content.replace('<div id="contacts" class="contacts"></div>', () => contactSection(settings));
  }
  if (context.db) {
    if (home) {
      const first = resolveHeroSlides(context.db)[0];
      if (first) {
        const item = workById(context.db, first.workId);
        const src = `/media/${encodeURIComponent(item.id)}/image.jpg`;
        const cover = `<img class="is-active" data-artwork draggable="false" src="${src}" srcset="${imageSources(src,item,settings.displayMax || 2400)}" sizes="100vw" fetchpriority="high" decoding="async" alt="" style="--hero-x:${first.x}%;--hero-y:${first.y}%;--hero-mx:${first.mobileX}%;--hero-my:${first.mobileY}%">`;
        content = content.replace('<div id="hero-image" class="hero-image" aria-hidden="true"></div>', `<div id="hero-image" class="hero-image" aria-hidden="true">${phoneCover(item)?`<picture><source media="${phoneMedia}" srcset="${src}?cover=phone">${cover}</picture>`:cover}</div>`)
          .replace('id="hero-caption" class="hero-caption" href="/works" hidden', `id="hero-caption" class="hero-caption" href="/work/${encodeURIComponent(item.id)}"`)
          .replace('<span id="hero-title" class="hero-title"></span>', `<span id="hero-title" class="hero-title">${escapeHTML(item.title)}</span>`)
          .replace('<span id="hero-location" class="hero-location"></span>', `<span id="hero-location" class="hero-location">${escapeHTML(item.location)}</span>`);
      } else content = content.replace('class="intro"', 'class="intro" hidden');
      content = content.replace('id="photo-count" class="work-count"', 'id="photo-count" class="work-count" hidden');
    }
    const cardImage = (item,pano,index) => {
      const src=escapeHTML(item.preview),set=escapeHTML(imageSources(item.preview,item,1200));
      const attrs=`data-artwork draggable="false" sizes="${pano ? '100vw' : '(max-width:700px) 90vw,30vw'}" decoding="async" alt="${escapeHTML(item.title)}"`;
      const img=`<img ${attrs} srcset="${set}" src="${src}" loading="lazy" fetchpriority="${index ? 'low':'high'}">`;
      if(!home && index===0)return img;
      return `<img ${attrs} data-srcset="${set}" data-src="${src}" loading="lazy" fetchpriority="low"><noscript>${img}</noscript>`;
    };
    const cards = (works, pano = false) => works.map((item,index) => `<a class="${pano ? 'pano-card' : 'photo-card'}" data-work-id="${escapeHTML(item.id)}" href="/work/${encodeURIComponent(item.id)}" aria-label="${pano ? '进入360度全景：' : '查看作品：'}${escapeHTML(item.title)}">${pano ? '' : '<div class="photo-frame">'}${cardImage(item,pano,index)}${pano?'':'</div>'}<div class="${pano ? 'pano-content' : 'card-meta'}"><h3>${escapeHTML(item.title)}</h3><p>${escapeHTML([item.location,item.year].filter(Boolean).join(' / '))}</p>${pano ? '<span class="pano-enter">进入全景 ↗</span>' : ''}</div></a>`).join('');
    const section = (name,kind) => !sections.includes(name) ? {works:[]} :
      home ? {works:featured(context.db,kind)} : libraryPage(context.db,{...context.query,kind});
    const photoList = section('works','photo'), panoList = section('panoramas','panorama');
    const series = page==='series';
    const onlyPanos = series && !photoList.total && panoList.total;
    if(series && !panoList.total) content=content.replace('<section id="panoramas"', '<section id="panoramas" hidden');
    const collection = (list,kind) => {
      if(list.works.length)return cards(list.works,kind==='panorama');
      if(series && !list.total && (kind==='panorama' || onlyPanos))return '';
      const subject=series && !list.total ? 'work' : kind;
      return `<p class="empty-state">${emptyCollection(subject,list.total,home ? {} : context.query)}</p>`;
    };
    content = content.replace(/<div id="gallery"[^>]*>[\s\S]*?<\/div>/, () =>
      `<div id="gallery" class="gallery" aria-live="polite"${onlyPanos?' hidden':''}>${collection(photoList,'photo')}</div>`);
    content = content.replace('<div id="pano-gallery"></div>', () =>
      `<div id="pano-gallery" aria-live="polite">${collection(panoList,'panorama')}</div>`);
    const seriesList = page==='works' ? publicSeries(context.db) : [];
    if (home) content = content.replace('<section id="about"',journalList(context.db,{home:true})+'<section id="about"');
    if(page==='works'&&seriesList.length)content=content.replace('<div class="collection-toolbar"',`<details class="series-directory"><summary>按系列浏览</summary><div>${seriesList.map(s=>`<a href="/series/${encodeURIComponent(s.id)}">${escapeHTML(s.title)} <span>${s.count} 幅 ↗</span></a>`).join('')}</div></details><div class="collection-toolbar"`);
    if (page === 'series') content = `<section class="series-intro section-shell"><a href="/works">← 摄影作品</a><p class="eyebrow">ON THE ROAD</p><h1>${escapeHTML(context.series.title)}</h1><p class="series-trip-meta">${escapeHTML([context.series.location,context.series.period].filter(Boolean).join(" / "))}</p><p class="series-story">${escapeHTML(context.series.description)}</p><button class="page-share-button" data-page-share="series">分享系列 ↗</button></section>` + content.replace('<h2 id="works-title">摄影作品</h2>','<h2 id="works-title">系列作品</h2>');
    if (['works','panoramas','series'].includes(page)) {
      const list = page==='panoramas' || (series && panoList.pages>photoList.pages) ? panoList : photoList;
      // Match the interactive toolbar on first paint, before either API responds.
      const category=context.query?.category || '';
      const tags=categoryOptions(series ? seriesMembers(context.db,context.series.id) : publishedKind(context.db,'photo'),settings,true);
      if(series && !category && tags.length<2)content=content.replace('id="filters"', 'id="filters" hidden');
      const filters=['',...tags].map(tag=>`<button class="filter${tag===category?' active':''}" aria-pressed="${tag===category}">${escapeHTML(tag||'全部')}</button>`).join('');
      content=content.replace('aria-label="筛选作品分类"></div>',()=>`aria-label="筛选作品分类">${filters}</div>`)
        .replace('class="work-count"></span>',`class="work-count">${series ? seriesCount(photoList.total,panoList.total) : list.total+' 幅作品'}</span>`)
        .replace(/<form id="public-search"[\s\S]*?<\/form>(?:<details class="series-directory">[\s\S]*?<\/details>)?/,
          form=>`<div class="browse-tools">${form.replace('</form>','</form><details class="browse-filters"><summary>'+(series?'筛选':'筛选与排序')+'</summary></details>')}</div>`);
      const base = page==='series'?'/series/'+encodeURIComponent(context.series.id):'/'+page;
      const makePage = number => { const params = new URLSearchParams(); for (const key of ['q','category','location','year','sort']) if (typeof context.query?.[key]==='string') params.set(key,context.query[key]); params.set('page',String(number)); return base+'?'+params.toString(); };
      content += `<nav class="page-links section-shell" aria-label="作品翻页">${list.page>1?`<a href="${escapeHTML(makePage(list.page-1))}">上一页</a>`:''}${list.page<list.pages?`<a href="${escapeHTML(makePage(list.page+1))}">下一页 →</a>`:''}</nav>`;
    }
    if (work) {
      const related=journalEntries(context.db).filter(entry=>entry.blocks.some(b=>b.type==='image'&&b.workId===work.id)||(work.seriesId&&entry.seriesId===work.seriesId)).slice(0,3);
      if(related.length)content+=`<aside class="work-journal section-shell"><h2>相关随记</h2>${related.map(entry=>`<a href="/journal/${encodeURIComponent(entry.id)}">${escapeHTML(entry.title)} ↗</a>`).join('')}</aside>`;
      const activeSeries=publicSeries(context.db).some(s=>s.id===work.seriesId)?work.seriesId:'';
      const siblings=queryWorks(context.db,{kind:work.kind,series:activeSeries}),index=siblings.findIndex(item=>item.id===work.id);
      content += `<nav class="work-neighbors section-shell" aria-label="浏览相邻作品">${index>0?`<a href="/work/${encodeURIComponent(siblings[index-1].id)}">← 上一幅</a>`:'<span></span>'}${index<siblings.length-1?`<a href="/work/${encodeURIComponent(siblings[index+1].id)}">下一幅 →</a>`:''}</nav>`;
      const more=siblings.filter(w=>w.id!==work.id&&(activeSeries||(work.location&&work.location===w.location)||w.category===work.category)).slice(0,3);
      if(more.length)content+='<aside class="related-works section-shell"><h2>相关作品</h2><div>'+cards(more.map(w=>({...w,preview:'/media/'+encodeURIComponent(w.id)+'/preview.jpg'})))+'</div></aside>';
      if (!work.demo && acceptsEnquiries(settings)) content = content.replace('<div class="detail-toolbar">',`<div class="detail-toolbar"><a href="/about?work=${encodeURIComponent(work.id)}#contacts">咨询图片使用 ↗</a>`);
    }
  }
  if(work&&!work.demo){
    const links=[['vcgLicenseUrl','在视觉中国获取授权 ↗'],['tuchongLicenseUrl','在图虫获取授权 ↗']].filter(([key])=>validSocialURL(work[key])).map(([key,label])=>'<a data-license data-work-id="'+escapeHTML(work.id)+'" href="'+escapeHTML(work[key])+'" target="_blank" rel="noopener noreferrer">'+label+'</a>').join('');
    if(!links&&!acceptsEnquiries(settings))content=content.replace('<p class="detail-description">','<p class="detail-credit">作品仅供欣赏，暂不接受授权申请。</p><p class="detail-description">');
    if(links)content=content.replace('<p class="detail-description">','<div class="license-links">'+links+'</div><p class="detail-description">');
  }
  const route = home ? '/' : page === 'work' ? '/work/'+encodeURIComponent(work.id) : page === 'series' ? '/series/'+encodeURIComponent(context.series.id) : '/'+page;
  const descriptions = { home: settings.homeIntro || 'KosmoYonder 的风光与旅行摄影作品。', works: 'KosmoYonder 的风光与人像摄影，可按题材、地点和年份查找照片。', panoramas: 'KosmoYonder 的 360° 全景摄影。', about: settings.bio?.split('\n')[0] || '关于 KosmoYonder 和照片使用。', series: context.series?.description || context.series?.title, work: work ? [work.title,work.location,work.description].filter(Boolean).join(' · ') : '', notfound:'页面不存在或作品已移除。' };
  const squareMeta = '<meta property="og:image:width" content="'+coverSize+'"><meta property="og:image:height" content="'+coverSize+'"><meta name="twitter:card" content="summary">';
  const values = {
    shareMeta: sharing ? `<link rel="canonical" href="${escapeHTML(sharing.url)}"><meta property="og:type" content="article"><meta property="og:title" content="${escapeHTML(work.title)} · ${siteName}"><meta property="og:description" content="${escapeHTML([work.location, [...(work.description || settings.subtitle || '')].slice(0,100).join('')].filter(Boolean).join(' / '))}"><meta property="og:url" content="${escapeHTML(sharing.url)}"><meta property="og:image" content="${escapeHTML(sharing.card)}">${squareMeta}` : (context.origin ? `<link rel="canonical" href="${escapeHTML(context.origin+route)}">` : '') + (page === 'notfound' ? '<meta name="robots" content="noindex">' : ''), workId: escapeHTML(work?.id || ''), seriesId: escapeHTML(context.series?.id || ''),
    content, page, title: `${siteName} · ${work ? escapeHTML(work.title) : home ? subtitle : page === 'series' ? escapeHTML(context.series.title) : titles[page]}`, pageClass: home ? '' : 'collection-page',
    worksCurrent: page === 'works' ? ' aria-current="page"' : '',
    panoramasCurrent: page === 'panoramas' ? ' aria-current="page"' : '',
    aboutCurrent: page === 'about' ? ' aria-current="page"' : '',
    journalNav:context.db&&(journalEntries(context.db).length||page==='journal'||page==='entry')?`<a href="/journal"${['journal','entry'].includes(page)?' aria-current="page"':''}>随记</a>`:'',
    siteName, subtitle, description: escapeHTML(descriptions[page]?.slice(0,180) || settings.subtitle), year: new Date().getFullYear(), footerContacts: page === 'about' ? '' : contactLinks(settings), filing: filingHTML(settings),
  };
  if(!sharing && !['notfound','journal','entry'].includes(page) && context.db && context.origin){
    const info=pageShare(context.db,context.origin,page==='series'?context.series.id:'')?.info;
    if(info)values.shareMeta+=`<meta property="og:type" content="website"><meta property="og:title" content="${escapeHTML(page==='series'?info.title:settings.name)}"><meta property="og:description" content="${escapeHTML(descriptions[page])}"><meta property="og:url" content="${escapeHTML(context.origin+route)}"><meta property="og:image" content="${escapeHTML(info.card)}">${info.card.endsWith('/cover.jpg')?squareMeta:'<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">'}`;
  }
  if(page==='journal')values.description='旅途随记与拍摄手记。';
  if(page==='entry'){
    const entry=context.entry,url=context.origin+'/journal/'+encodeURIComponent(entry.id),cover=journalWork(context.db,entry.coverWorkId);
    values.title=escapeHTML(entry.title||'草稿预览')+' · '+siteName;
    values.description=escapeHTML(journalExcerpt(entry));
    values.shareMeta=context.preview?'<meta name="robots" content="noindex,nofollow">':`<link rel="canonical" href="${escapeHTML(url)}"><meta property="og:type" content="article"><meta property="og:title" content="${escapeHTML(entry.title)}"><meta property="og:description" content="${values.description}"><meta property="og:url" content="${escapeHTML(url)}">${cover?`<meta property="og:image" content="${escapeHTML(context.origin+'/work/'+encodeURIComponent(cover.id)+'/cover.jpg')}">${squareMeta}`:''}`;
  }
  if(work&&!work.demo&&context.origin){
    const agency=[work.vcgLicenseUrl,work.tuchongLicenseUrl].find(validSocialURL);
    const contact=acceptsEnquiries(settings)?context.origin+'/about?work='+encodeURIComponent(work.id)+'#contacts':undefined;
    const metadata={'@context':'https://schema.org','@type':'ImageObject',name:work.title,description:work.description || work.title,contentUrl:context.origin+'/media/'+encodeURIComponent(work.id)+'/image.jpg',creator:{'@type':'Person',name:settings.name || 'KosmoYonder'},creditText:settings.name || 'KosmoYonder',copyrightNotice:settings.copyrightNotice || '版权所有，使用请先联系授权。',license:agency || (contact?context.origin+'/about#contacts':undefined),acquireLicensePage:agency || contact};
    values.shareMeta+='<script type="application/ld+json">'+JSON.stringify(metadata).replaceAll('<','\\u003c')+'</script>';
  }
  return (context.layout || readView('layout')).replace(/\{\{(\w+)\}\}/g, (_, key) => values[key] ?? '');
}
