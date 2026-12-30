import { track } from './insights.js';
import { shareEnvironment, sendToSystem } from './share-support.js';
const $ = s => document.querySelector(s);
let current, returnFocus, loadId=0;
const environment = () => shareEnvironment(navigator.userAgent, typeof navigator.share === 'function', window.isSecureContext);
export async function openShare(work) {track('share',work.id);return openShareEndpoint('/api/share/'+encodeURIComponent(work.id),'分享作品');}
async function openShareEndpoint(endpoint,heading) {
  $('#share-heading').textContent=heading;
  returnFocus=document.activeElement; const ticket=++loadId;
  $('#share-title').textContent='';
  $('#share-status').textContent='正在准备分享…'; $('#share-content').hidden=true;
  $('#share-dialog').showModal();
  $('#share-dialog').scrollTop=0;
  $('.share-link-details').open=false;
  try {
    const response=await fetch(endpoint);
    if(!response.ok) throw Error();
    const info=await response.json(); if(ticket!==loadId || !$('#share-dialog').open)return;
    current=info; $('#system-share').disabled=false;
    $('#share-link').value=info.url; $('#share-caption').value=info.caption;
    $('#share-title').textContent=info.title;
    $('#share-local').hidden=!info.local;
    $('#share-qr-details').hidden=info.local; $('#share-qr-details').open=false;
    $('#share-qr-details').ontoggle=()=>{
      if($('#share-qr-details').open && !info.local) $('#share-qr').src=info.qr;
    };
    $('#share-card').src=info.card;
    $('#save-poster').href=info.poster;
    $('#share-content').hidden=false;
    choose('wechat');
  } catch {if(ticket===loadId)$('#share-status').textContent='暂时无法分享，请稍后再试。';}
}
function choose(platform) {
  if(platform==='xhs' && $('#share-poster').src!==current.poster) $('#share-poster').src=current.poster;
  $('#share-status').textContent='';
  for(const b of document.querySelectorAll('[data-share-platform]')) b.setAttribute('aria-pressed',String(b.dataset.sharePlatform===platform));
  $('#share-wechat').hidden=platform!=='wechat'; $('#share-xhs').hidden=platform!=='xhs';
  $('#share-image-label').textContent=platform==='wechat'?'链接封面':'海报预览';
  $('#share-card').hidden=platform!=='wechat'; $('#share-poster').hidden=platform!=='xhs';
  $('#save-poster').textContent='保存海报';
  const env=environment();
  $('#system-share').hidden=!env.native || env.wechat;
  $('#wechat-menu').hidden=!env.wechat;
  const atWork = location.pathname === new URL(current.url).pathname;
  $('#wechat-menu').textContent=atWork?'如何转发':'打开原页';
  $('#wechat-help').textContent=env.wechat
    ? atWork?'点右上角「···」，选择发送给朋友或朋友圈。':'打开原页后，点右上角「···」转发。'
    : !current.local && matchMedia('(pointer:fine)').matches ? '展开二维码，用微信扫一扫，或直接复制链接。'
    : env.native?'在分享菜单里选微信，也可以复制链接。':'复制链接发给朋友，或保存海报发朋友圈。';
}
async function copy(value, fallback, message='已复制') {
  try { await navigator.clipboard.writeText(value); $('#share-status').textContent=message; }
  catch { $(fallback).closest('details')?.setAttribute('open',''); $(fallback).focus(); $(fallback).select(); $('#share-status').textContent='请手动复制选中内容。'; }
}
$('#system-share').onclick=async()=>{
  const ticket=loadId; $('#system-share').disabled=true;
  const outcome=await sendToSystem(navigator,{title:current.title,url:current.url});
  if(ticket!==loadId || !$('#share-dialog').open)return;
  $('#system-share').disabled=false;
  if(outcome==='unavailable') {
    $('#system-share').hidden=true;
    $('#share-status').textContent='暂时无法打开分享菜单，请复制链接发送。';
  }
};
$('#wechat-menu').onclick=()=>{
  if(location.pathname!==new URL(current.url).pathname) {
    const url=new URL(current.url);url.searchParams.set('share','wechat');location.assign(url.href);
  } else $('#share-status').textContent='点微信右上角「···」，选择发送给朋友或朋友圈。';
};
for(const button of document.querySelectorAll('[data-share-platform]'))button.onclick=()=>choose(button.dataset.sharePlatform);
$('#copy-share-link').onclick=()=>copy(current.url,'#share-link','链接已复制');
$('#copy-share-caption').onclick=()=>copy(current.caption,'#share-caption','配文已复制');
$('#close-share').onclick=()=>$('#share-dialog').close();
$('#share-dialog').addEventListener('close',()=>{loadId++;returnFocus?.focus();});
for(const id of ['share-poster','share-card'])$('#'+id).onerror=()=>{$('#share-status').textContent='图片没能加载，请重新打开分享页。';};

for(const button of document.querySelectorAll('[data-page-share]'))button.onclick=()=>{const series=button.dataset.pageShare==='series'?document.body.dataset.seriesId:'';openShareEndpoint('/api/page-share'+(series?'?series='+encodeURIComponent(series):''),series?'分享系列':'分享网站');};
