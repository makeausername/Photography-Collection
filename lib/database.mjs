import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const defaults = { settings: { displayMax:2560, name: '光屿', subtitle: '摄影作品集', bio: '', email: '', wechat: '' }, works: [], series: [] };

// Keep the route-level snapshot API while storing/updating individual records transactionally.
export function openPortfolio(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'portfolio.sqlite');
  const sql = new DatabaseSync(file);
  sql.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS works (id TEXT PRIMARY KEY, position INTEGER NOT NULL, payload TEXT NOT NULL,
      kind TEXT, status TEXT, category TEXT, series_id TEXT);
    CREATE INDEX IF NOT EXISTS works_filter ON works(kind,status,category,series_id);
    CREATE TABLE IF NOT EXISTS series (id TEXT PRIMARY KEY, position INTEGER NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS assets (key TEXT PRIMARY KEY, payload TEXT NOT NULL);
    PRAGMA user_version=1;`);
  const getMeta = sql.prepare('SELECT value FROM metadata WHERE key=?');
  const setMeta = sql.prepare('INSERT INTO metadata VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value<>excluded.value');
  const upsertWork = sql.prepare(`INSERT INTO works VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    position=excluded.position,payload=excluded.payload,kind=excluded.kind,status=excluded.status,category=excluded.category,series_id=excluded.series_id
    WHERE payload<>excluded.payload OR position<>excluded.position`);
  const upsertSeries = sql.prepare('INSERT INTO series VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET position=excluded.position,payload=excluded.payload WHERE payload<>excluded.payload OR position<>excluded.position');
  const getAsset = sql.prepare('SELECT payload FROM assets WHERE key=?');
  const version = sql.prepare('PRAGMA data_version');
  function table(name, upsert) {
    const read = sql.prepare(`SELECT id,position,payload FROM ${name}`);
    const move = sql.prepare(`UPDATE ${name} SET position=? WHERE id=?`);
    const remove = sql.prepare(`DELETE FROM ${name} WHERE id=?`);
    let committed;
    return (items, immutable, refresh) => {
      const previous = !refresh && committed || new Map(read.all().map(row=>[row.id,row]));
      const next = new Map();
      // Positions only define order. Anchor the unchanged tail on prepend so
      // publishing one photo does not renumber the entire library.
      const tail = previous.get(items.at(-1)?.id);
      const head = previous.get(items[0]?.id);
      const offset = head?.position ?? (tail ? tail.position - items.length + 1 : 0);
      for (const [index,item] of items.entries()) {
        const position = offset + index;
        if (!item || typeof item.id !== 'string' || !item.id || next.has(item.id)) throw Error('作品或系列标识无效');
        const old = previous.get(item.id);
        const payload = immutable && old?.ref === item ? old.payload : JSON.stringify(item);
        if (!old || old.payload !== payload) {
          if (name === 'works') upsert.run(item.id,position,payload,item.kind || '',item.status || 'published',item.category || '',item.seriesId || '');
          else upsert.run(item.id,position,payload);
        } else if (old.position !== position) move.run(position,item.id);
        next.set(item.id, immutable && old?.ref === item && old.position === position ?
          old : {position,payload,ref:immutable ? item : undefined});
      }
      for (const id of previous.keys()) if (!next.has(id)) remove.run(id);
      // A later write in this transaction can still fail.
      return () => { committed = next; };
    };
  }
  const updateWorks = table('works',upsertWork), updateSeries = table('series',upsertSeries);
  let dataVersion;
  function save(snapshot, {immutable = false} = {}) {
    if (!snapshot?.settings || !Array.isArray(snapshot.works) || (snapshot.series && !Array.isArray(snapshot.series))) throw Error('作品数据格式无效');
    sql.exec('BEGIN IMMEDIATE');
    try {
      const current = version.get().data_version;
      const { works, series = [], ...rest } = snapshot;
      setMeta.run('portfolio', JSON.stringify(rest));
      const commitWorks = updateWorks(works,immutable,current !== dataVersion);
      const commitSeries = updateSeries(series,immutable,current !== dataVersion);
      sql.exec('COMMIT');
      commitWorks();
      commitSeries();
      dataVersion = current;
    } catch (error) { sql.exec('ROLLBACK'); throw error; }
  }
  try {
    if (!getMeta.get('portfolio')) {
      const legacy = path.join(dataDir,'portfolio.json');
      save(existsSync(legacy) ? JSON.parse(readFileSync(legacy,'utf8')) : defaults);
      // Leave the legacy JSON untouched as a pre-migration recovery copy.
    }
  } catch (error) { sql.close(); throw error; }
  return {
    file, save,
    load() { return { ...JSON.parse(getMeta.get('portfolio').value), works:sql.prepare('SELECT payload FROM works ORDER BY position').all().map(row=>JSON.parse(row.payload)), series:sql.prepare('SELECT payload FROM series ORDER BY position').all().map(row=>JSON.parse(row.payload)) }; },
    asset(key) { const row=getAsset.get(key); return row ? JSON.parse(row.payload) : null; },
    assets() { return sql.prepare('SELECT key,payload FROM assets').all().map(row=>({key:row.key,...JSON.parse(row.payload)})); },
    setAsset(key, value) { sql.prepare('INSERT INTO assets VALUES (?,?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload').run(key,JSON.stringify(value)); },
    removeAsset(key) { sql.prepare('DELETE FROM assets WHERE key=?').run(key); },
    close() { sql.close(); }
  };
}
