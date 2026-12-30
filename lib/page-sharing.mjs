import { resolveHeroSlides } from './hero.mjs';
import { publicSeries } from './library.mjs';
import { shareInfo, shareArtwork, shareCaption, workTitle } from './sharing.mjs';
import { publicById } from './catalog.mjs';
import sharp from 'sharp';

export function pageShare(db,origin,seriesId='') {
  const series=seriesId?publicSeries(db).find(item=>item.id===seriesId):null;
  if(seriesId&&!series)return null;
  const cover = series ? publicById(db,series.cover.id) :
    publicById(db,db.settings.shareCoverWorkId) || publicById(db,resolveHeroSlides(db)[0]?.workId) ||
    db.works.find(work=>work.status!=='draft');
  const title=series?.title || db.settings.name || 'KosmoYonder';
  const description=series ? series.description || '' : db.settings.homeIntro || db.settings.subtitle || '风光与旅行摄影';
  const context=series ? [series.location,series.period].filter(Boolean).join(' · ') : '';
  const base=origin+(series?'/series/'+encodeURIComponent(series.id):'/');
  const caption=shareCaption(series ? workTitle(title) : title, description, context, series && db.settings.name && '摄影 / '+db.settings.name, base);
  const assetBase=origin+(series?'/share/series/'+encodeURIComponent(series.id):'/share/site');
  const local=shareInfo({id:'',title:''},db.settings,origin).local;
  return {cover,info:{type:series?'series':'site',title,description,url:base,card:assetBase+(cover?'/cover.jpg':'/card.jpg'),poster:assetBase+'/poster.jpg',qr:assetBase+'/qr.svg',local,caption,context}};
}
export async function pageShareArtwork(settings,value,source,poster=false) {
  if(!source)source=await sharp({create:{width:1200,height:900,channels:3,background:'#243c33'}}).webp().toBuffer();
  return shareArtwork({title:value.info.type==='site'?(settings.subtitle || value.info.title):value.info.title,location:value.info.type==='site'?'摄影作品集':value.info.context,kind:value.cover?.kind || 'photo',demo:value.cover?.demo,credit:value.cover?.credit},settings,value.info,source,poster);
}
