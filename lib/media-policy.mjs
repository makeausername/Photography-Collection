// This is a ceiling for *additional* small previews, not a bandwidth reservation.
// Large responses already sent by the app (notably HD tiles) consume it first.
export function previewBudget(now = Date.now) {
  const burst = 32 * 1024, perSecond = 48 * 1024;
  let credit = burst, last = now();
  function update() {
    const time = now();
    credit = Math.min(burst, credit + Math.max(0,time-last)*perSecond/1000);
    last = time;
  }
  return {
    admit(size) {
      update();
      if (size > 24 * 1024 || size > credit) return false;
      credit -= size;
      return true;
    },
    busy(size) {
      update();
      credit = Math.max(-2*perSecond,credit-size);
    }
  };
}

// No IPs are written to disk. Separate limits for the tile renderer, which
// legitimately requests many small files in a burst. Bound memory on busy days.
export function requestLimit(capacity, perSecond, now = Date.now) {
  const buckets = new Map();
  return key => {
    const time = now();
    const prior = buckets.get(key);
    const left = prior ? Math.min(capacity,prior.left+Math.max(0,time-prior.time)*perSecond/1000) : capacity;
    if (left < 1) return false;
    buckets.delete(key);
    if (buckets.size >= 4096) buckets.delete(buckets.keys().next().value);
    buckets.set(key,{time,left:left-1});
    return true;
  };
}

export function foreignEmbed(req) {
  if (req.get('sec-fetch-mode') === 'navigate' && req.get('sec-fetch-dest') === 'document') return false;
  const site = req.get('sec-fetch-site');
  if (site === 'cross-site') return true;
  if (site === 'same-origin' || site === 'none') return false;
  const source = req.get('origin') || req.get('referer');
  if (!source) return false; // Privacy browsers and link preview crawlers.
  try {
    const ref = new URL(source);
    if (ref.host === req.get('host')) return false;
    return !process.env.PUBLIC_BASE_URL || ref.origin !== new URL(process.env.PUBLIC_BASE_URL).origin;
  } catch { return true; }
}

export function mediaPolicy(stats, isAdmin) {
  const ordinary = requestLimit(200, 12);
  const tiles = requestLimit(1200, 120);
  const budget = previewBudget();
  return (req,res,next) => {
    const {id,variant,asset} = req.params;
    const tile = req.path.startsWith('/panorama/');
    const share = Boolean(asset);
    const small = variant === 'preview.jpg' || (variant === 'image.jpg' && req.query.w === '480');
    const kind = tile ? 'panorama' : share ? 'share' : small ? 'preview' : 'photo';
    const work = (variant || tile || req.path.startsWith('/work/')) ? id : '';
    const deny = (status,reason) => {
      stats.media(kind,reason,0,'');
      res.set('Cache-Control','private, no-store');
      if (status === 429) res.set('Retry-After','5');
      res.sendStatus(status);
    };
    // OG artwork is intentionally embeddable. Never use this exception for masters.
    if (!share && foreignEmbed(req)) return deny(403,'external');
    if (!isAdmin(req) && !(tile ? tiles : ordinary)(req.ip)) return deny(429,'limited');
    if (req.method !== 'GET') return next();
    if (small) res.locals.previewBudget = budget;
    res.once('finish', () => {
      const size = Number(res.getHeader('content-length')) || 0;
      if (res.statusCode === 302 && res.locals.remoteBytes) {
        stats.media(kind,'remote',res.locals.remoteBytes,work);
      } else if (res.statusCode === 200 && size) {
        if (!res.locals.admitted) budget.busy(size);
        stats.media(kind,'host',size,work);
      } else if (res.statusCode === 304) {
        stats.media(kind,'validated',0,work);
      }
    });
    next();
  };
}
