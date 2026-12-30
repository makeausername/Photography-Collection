import { publicById } from './catalog.mjs';
import { resolveHeroSlides } from './hero.mjs';
import { featured } from './library.mjs';
import { protectionSettings } from './image-protection.mjs';

// Keep background work small even after a bulk publish. Only one job runs at a
// time and every job resolves the current snapshot before reading a source.
export function warmupPlan(db, previous) {
  const tasks = new Map();
  function add(work, variant, width) {
    if (!work || tasks.size >= 24) return;
    const key = JSON.stringify([work.image,work.kind,!!work.demo,variant,width]);
    if (!tasks.has(key)) tasks.set(key,{id:work.id,variant,width});
  }
  const hero = resolveHeroSlides(db).slice(0,3);
  for (const slide of hero) {
    const work = publicById(db,slide.workId,'photo');
    add(work,'image',1600);
    add(work,'image',0);
  }
  if (previous && db.works !== previous.works) {
    let count = 0;
    for (const work of db.works) {
      if (work.status === 'draft' || publicById(previous,work.id)?.image === work.image) continue;
      if (work.kind === 'panorama') add(work,'preview',0);
      else {
        add(work,'preview',480);
        add(work,'preview',960);
        add(work,'image',1600);
      }
      if (++count === 3) break;
    }
  }
  for (const item of [...featured(db,'photo'), ...featured(db,'panorama')]) {
    const work = publicById(db,item.id);
    add(work,'preview',0);
    if (work?.kind === 'panorama') continue;
    add(work,'preview',480);
    add(work,'preview',960);
  }
  return [...tasks.values()];
}

export function displayWarmup(snapshot, display, paused) {
  let tasks = [], timer, running = false;
  function schedule(delay) {
    if (tasks.length && !timer && !running) timer = setTimeout(run,delay).unref();
  }
  async function run() {
    timer = undefined;
    if (paused() || display.busy()) return schedule(500);
    const task = tasks.shift();
    if (!task) return;
    running = true;
    try {
      const db = snapshot(), work = publicById(db,task.id);
      if (work) await display(work,task.variant,protectionSettings(db.settings),task.width);
    } catch {
      // The normal request path can retry missing or temporarily unavailable files.
    } finally {
      running = false;
      schedule(150);
    }
  }
  return previous => {
    clearTimeout(timer);
    timer = undefined;
    tasks = warmupPlan(snapshot(),previous);
    schedule(1200);
  };
}
