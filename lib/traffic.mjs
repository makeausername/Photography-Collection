const localDay = now => new Date(now+8*3600000).toISOString().slice(0,10);
const counters = () => ({requests:0, host:0, remote:0, redirects:0, validated:0, external:0, limited:0});

// Aggregate in the existing analytics DB. No access logs, referrers, IPs,
// signed URLs or per-visitor identifiers. Keep writes off the response path.
export function trafficMeter(sql) {
  sql.exec(`CREATE TABLE IF NOT EXISTS media_usage(
    day TEXT, work TEXT, kind TEXT, route TEXT, requests INTEGER, bytes INTEGER,
    PRIMARY KEY(day,work,kind,route)
  ) WITHOUT ROWID`);
  const add=sql.prepare(`INSERT INTO media_usage VALUES (?,?,?,?,?,?)
    ON CONFLICT(day,work,kind,route) DO UPDATE SET
    requests=requests+excluded.requests, bytes=bytes+excluded.bytes`);
  const pending=new Map();
  let cleaned='', timer;
  function flush() {
    clearTimeout(timer);
    timer=undefined;
    if (!pending.size) return;
    try {
      sql.exec('BEGIN');
      for (const item of pending.values()) add.run(...item);
      const now=Date.now(), day=localDay(now);
      if (cleaned!==day) sql.prepare('DELETE FROM media_usage WHERE day<?').run(localDay(now-89*86400000));
      sql.exec('COMMIT');
      cleaned=day;
    } catch {
      if (sql.isTransaction) sql.exec('ROLLBACK');
      console.warn('图片流量统计写入失败，本批次未记录。');
    } finally { pending.clear(); }
  }
  return {
    flush,
    media(kind,route,bytes,work='',now=Date.now()) {
      const day=localDay(now);
      const key=JSON.stringify([day,work,kind,route]);
      const item=pending.get(key) || [day,work,kind,route,0,0];
      item[4]++;
      item[5]+=bytes;
      pending.set(key,item);
      timer ??= setTimeout(flush,2000).unref();
    },
    traffic(since,until,works) {
      flush();
      const totals=counters(), daily=new Map(), byWork=new Map(), types={};
      const titles=new Map(works.map(w=>[w.id,w.title]));
      const rows=sql.prepare('SELECT * FROM media_usage WHERE day BETWEEN ? AND ?');
      for(const {day,work,kind,route,requests,bytes} of rows.iterate(since,until)) {
        const date=daily.get(day) || {day,...counters()};
        daily.set(day,date);
        const targets=[totals,date];
        if(route==='host'||route==='remote'||route==='validated'){
          targets.push(types[kind] ??= counters());
          if (titles.has(work)) {
            const item=byWork.get(work) || {title:titles.get(work),...counters()};
            byWork.set(work,item);
            targets.push(item);
          }
        }
        for(const target of targets) {
          if (route==='external'||route==='limited') {target[route]+=requests;continue;}
          target.requests+=requests;
          if(route==='validated') target.validated+=requests;
          if(route==='remote') {target.remote+=bytes;target.redirects+=requests;}
          if(route==='host') target.host+=bytes;
        }
      }
      return {totals,types,daily:[...daily.values()].reverse(),
        top:[...byWork.values()].sort((a,b)=>b.host+b.remote-a.host-a.remote).slice(0,5)};
    }
  };
}
