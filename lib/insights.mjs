import { DatabaseSync } from 'node:sqlite';
import { trafficMeter } from './traffic.mjs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

// Aggregate counts only; IP addresses and visitor identifiers are never persisted.
export function insights(directory) {
  const sql=new DatabaseSync(path.join(directory,'insights.sqlite'));
  sql.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS events(day TEXT,work TEXT,event TEXT,count INTEGER,PRIMARY KEY(day,work,event))');
  const seen=new Map(),salt=randomBytes(32);
  const meter=trafficMeter(sql);
  const statement=sql.prepare('INSERT INTO events VALUES(?,?,?,1) ON CONFLICT(day,work,event) DO UPDATE SET count=count+1');
  let cleaned='';
  return {
    media:meter.media, traffic:meter.traffic,
    record(work,event,address,now=Date.now()) {
      if(!['view','share','contact'].includes(event))return false;
      const day=new Date(now+8*3600000).toISOString().slice(0,10);
      const key=createHash('sha256').update(salt).update(address+'|'+work+'|'+event).digest('hex');
      if((seen.get(key)||0)>now)return false;
      for(const [k,expiry]of seen)if(expiry<=now)seen.delete(k);
      if(seen.size>=10000)return false;
      seen.set(key,now+30*60000);statement.run(day,work,event);
      if(cleaned!==day){sql.prepare('DELETE FROM events WHERE day<?').run(new Date(now-365*86400000).toISOString().slice(0,10));cleaned=day;}
      return true;
    },
    report(works,now=Date.now(),days=30) {
      if (![7,30,90].includes(days)) throw new RangeError('统计区间无效');
      const dayAt = offset => new Date(now+8*3600000-offset*86400000).toISOString().slice(0,10);
      const counts = () => ({view:0,share:0,contact:0});
      const daily = Array.from({length:days},(_,i)=>({day:dayAt(days-1-i),...counts()}));
      const byDay = new Map(daily.map(row=>[row.day,row]));
      const since=daily[0].day, until=daily.at(-1).day;
      const totals=counts(), byWork=new Map(), titles=new Map(works.map(w=>[w.id,w.title]));
      const rows=sql.prepare('SELECT day,work,event,count FROM events WHERE day BETWEEN ? AND ?');
      for(const {day,work,event,count} of rows.iterate(since,until)) {
        if (!byDay.has(day)||!Object.hasOwn(totals,event)) continue;
        totals[event]+=count;
        byDay.get(day)[event]+=count;
        if (!titles.has(work))continue;
        if (!byWork.has(work))byWork.set(work,{id:work,title:titles.get(work),...counts()});
        byWork.get(work)[event]+=count;
      }
      const ranked=[...byWork.values()].sort((a,b)=>b.view-a.view||b.share-a.share||b.contact-a.contact);
      return {since,until,days,totals,daily,works:ranked.slice(0,30)};
    },
    close(){meter.flush();sql.close();}
  };
}
