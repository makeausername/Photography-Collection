// Run separately from the regression suite. All writes go to a temporary library.
import { openPortfolio } from '../lib/database.mjs';
import { renderPublicPage } from '../lib/public-pages.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

function median(run, count = 11) {
  run();
  const samples = Array.from({ length: count }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  });
  return +samples.sort((a,b) => a-b)[Math.floor(count / 2)].toFixed(3);
}

const works = Array.from({ length: 5000 }, (_, i) => {
  const id = '00000000-0000-4000-8000-' + String(i).padStart(12,'0');
  return { id, title:'鲁山的早晨 '+i, status:'published', description:'清晨的光与山雾。',
    width:3840, height:2500, image:'/uploads/'+id+'.webp', preview:'/uploads/'+id+'-preview.webp',
    kind:'photo', category:'山川湖海', sourceHash:'a'.repeat(64), year:'2026', location:'鲁山',
    createdAt:'2026-01-01T00:00:00.000Z', seriesId:'' };
});
console.log(process.version, 'median ms');
for (const count of [100, 1000, 5000]) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'portfolio-bench-'));
  const repo = openPortfolio(dir);
  try {
    let db = { ...repo.load(), works: works.slice(0,count) };
    repo.save(db);
    let i = 0;
    const save = median(() => {
      db = { ...db, works: db.works.map((w,j) => j === 1 ? {...w, title:'修改标题 '+ ++i} : w) };
      repo.save(db, {immutable:true});
    });
    const home = () => renderPublicPage('home', db.settings, undefined, undefined, {db, query:{}, origin:'http://localhost'});
    const automatic = median(home);
    if (count <= 1000) {
      db.settings.featuredPhotos = works.slice(0,6).map(w=>w.id);
      db.settings.coverWorkId = works[49].id;
      const fallback = median(home, 5);
      db.settings.shareCoverWorkId = db.settings.coverWorkId;
      console.log({count, save, automatic, fallback, explicitShare:median(home)});
    } else console.log({count, save, automatic});
  } finally {
    repo.close();
    await rm(dir, {recursive:true,force:true});
  }
}
