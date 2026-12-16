// WHOLE-TABLE READS, REUSED (patch 188, 26.11.2026, his "Yes, hand them over": the database's monthly transfer ran over). The company
// list, the company websites, the course rows and the Grand Opening Stage 2 hint rows were read whole on every call (the company
// list alone 1,882 times). Each caller gets its own copies.
//
// ALWAYS FRESH (16.12.2026, his pick): a copy is reused only while it is PROVABLY the same as a fresh read. The check is a
// fingerprint of the very rows the read returns, worked out in the database (Postgres: an md5 of every returned row, one short
// row back, ~60 bytes). Any change to any returned value, by anybody, changes it, so the next read is fresh at once. There is no
// time window: the old check (counts and latest times, kept up to 60 s) could miss an edit made in the same second or one that
// did not move a time, and show another person's list as it was.
import { createHash } from 'node:crypto';
import { meterRows } from './meter.js';

const KINDS = new Set(['companies', 'courses', 'stage2']);
const CACHE = new Map();   // key -> { db, stamp, rows }

// a transaction reads the same database as its parent (Postgres: one pool, src/db.js transaction()); keyed on the pool, a Save no
// longer reads the whole company list again inside its transaction and once more after it (15.12.2026, egress). The fingerprint is
// still read through the caller, so a transaction that changed the table sees its own change and reads fresh.
const sameDb = (db) => (db && db.pool) || db;

/** The fingerprint of what `sql` returns now: its row count and an md5 over every row, order-free. */
export async function rowsStamp(db, sql, params = []) {
  if (db.kind === 'pg') {
    const st = await db.prepare(`SELECT COUNT(*) AS n, md5(COALESCE(string_agg(h, ',' ORDER BY h), '')) AS h
      FROM (SELECT md5(CAST(q AS text)) AS h FROM (${sql}) q) z`).get(...params);
    return st.n + ':' + st.h;
  }
  // SQLite (tests, local runs): the same fingerprint worked out here from the rows; nothing leaves a machine for it, and the
  // meter counts it as the short row Postgres sends back.
  const rows = db.raw.prepare(sql).all(...params);
  const hs = rows.map((r) => createHash('md5').update(JSON.stringify(Object.values(r))).digest('hex')).sort();
  const st = { n: rows.length, h: createHash('md5').update(hs.join(',')).digest('hex') };
  meterRows(st);
  return st.n + ':' + st.h;
}

/** One fingerprint over several reads (no params), in ONE round trip: each read's rowsStamp, joined. */
export async function rowsStampAll(db, sqls) {
  if (db.kind === 'pg') {
    const cols = sqls.map((sql, i) => `(SELECT CAST(COUNT(*) AS text) || ':' || md5(COALESCE(string_agg(h, ',' ORDER BY h), ''))
      FROM (SELECT md5(CAST(q AS text)) AS h FROM (${sql}) q) z) AS s${i}`);
    const st = await db.prepare(`SELECT ${cols.join(', ')}`).get();
    return sqls.map((_, i) => st['s' + i]).join('|');
  }
  const out = [];
  for (const sql of sqls) out.push(await rowsStamp(db, sql));
  return out.join('|');
}
export { sameDb };

/** db.prepare(sql).all(...params), reused only while the rows it returns are provably unchanged (rowsStamp). */
export async function cachedAll(db, kind, sql, ...params) {
  if (!KINDS.has(kind)) throw new Error('unknown cache kind ' + kind);
  const stamp = await rowsStamp(db, sql, params);
  const key = kind + '\n' + sql + '\n' + JSON.stringify(params);
  const c = CACHE.get(key);
  if (!(c && c.db === sameDb(db) && c.stamp === stamp)) {
    CACHE.set(key, { db: sameDb(db), stamp, rows: await db.prepare(sql).all(...params) });
  }
  return CACHE.get(key).rows.map((r) => ({ ...r }));
}
export const _clear = () => CACHE.clear();
