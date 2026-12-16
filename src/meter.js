// THE BYTE METER (patch 214, 01.12.2026, his pick "A: own meter", after the Supabase org ran over its 5 GB of outbound traffic).
//
// Supabase bills every byte the database sends out; its own figure is on the dashboard only, a day late, and nothing warned
// anybody. So Intake counts what its database sends it: every get()/all() (src/db.js) adds an estimate of the bytes on the
// wire to the tally of the request's SOURCE (the route group: calls, tc, video, cron:<name>...). At most once a minute per
// running copy the tally is added to egress_meter (day, source) and emptied. Nothing here ever fails or slows a request:
// a flush that cannot write keeps nothing and says nothing.
//
// The estimate: the values' bytes, plus what Postgres adds around them (about 11 bytes a row, 4 per value, and about 60 a
// statement + 20 per column for the row description). It reads LOW, not high: TLS and the pooler add a little, and other
// readers of the same database (the dashboard, the SQL editor, the backups) are not here; the PC adds the backups and TA
// (Projects/Backups/meter_sync.mjs). The daily report (src/egressreport.js) says so in its own words.
import { AsyncLocalStorage } from 'node:async_hooks';
import { localDate } from './bizday.js';

const ctx = new AsyncLocalStorage();
const TALLY = new Map();                 // source -> { bytes, calls }
const STATE = { lastFlush: 0, source: 'other' };
/** The source of this running copy when no request names one (a cron function names itself, src/crondb.js). */
export const setDefaultSource = (s) => { STATE.source = String(s || 'other').slice(0, 40); };
export const FLUSH_MS = 60_000;

/** The wire size of a result, estimated. rows = what get()/all() returned (one object, or an array). */
export function wireBytes(rows) {
  const list = rows == null ? [] : Array.isArray(rows) ? rows : [rows];
  let bytes = 60;
  if (list[0] && typeof list[0] === 'object') bytes += Object.keys(list[0]).length * 20;
  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    bytes += 11;
    for (const v of Object.values(r)) {
      bytes += 4;
      if (v == null) continue;
      if (typeof v === 'string') bytes += Buffer.byteLength(v);
      else if (v instanceof Uint8Array) bytes += v.length * 2 + 2;   // bytea travels as hex text
      else if (typeof v === 'number' || typeof v === 'bigint' || typeof v === 'boolean') bytes += String(v).length;
      else bytes += Buffer.byteLength(JSON.stringify(v) || '');
    }
  }
  return bytes;
}

/** Called by src/db.js with every result. */
export function meterRows(rows) {
  const store = ctx.getStore();
  const source = (store && store.source) || STATE.source;
  const n = wireBytes(rows);
  if (store) { store.bytes += n; store.calls += 1; }   // this request's own count (patch 215: the byte budget test reads it)
  const t = TALLY.get(source) || { bytes: 0, calls: 0 };
  t.bytes += n; t.calls += 1;
  TALLY.set(source, t);
}

/** Runs fn with every query it makes counted under `source`. */
export const withSource = (source, fn) => ctx.run({ source: String(source || 'other').slice(0, 40), bytes: 0, calls: 0 }, fn);

/** What the current request has read so far, estimated (0 outside a request). */
export const requestBytes = () => (ctx.getStore() ? ctx.getStore().bytes : 0);
/** How many reads the current request has made so far (0 outside a request); the byte budget test echoes it too. */
export const requestCalls = () => (ctx.getStore() ? ctx.getStore().calls : 0);

/** The source of an API path: the route group, so the report can name what reads most. */
export function sourceOf(p) {
  const s = String(p || '');
  if (/^\/api\/(tc\/)?video\//.test(s)) return 'video';
  if (s.startsWith('/api/cron/')) return 'cron:' + (s.split('/')[3] || '?');
  if (s.startsWith('/api/calls/')) return 'calls';
  const parts = s.split('/').filter(Boolean);
  if (parts[0] !== 'api') return 'page';
  if (parts[1] === 'tc' && parts[2]) return 'tc:' + parts[2];
  return parts[1] || 'api';
}

/** What is counted and not yet written (for tests and the report). */
export const tallied = () => Object.fromEntries([...TALLY].map(([k, v]) => [k, { ...v }]));

/**
 * Adds the tally to egress_meter (one row a day per source) and empties it: at most once a FLUSH_MS per running copy,
 * or now with force. Never throws. The flush writes with run(), which is not counted (only get/all results are).
 */
export async function meterFlush(db, { now = new Date(), force = false } = {}) {
  if (!force && now.getTime() - STATE.lastFlush < FLUSH_MS) return { flushed: 0 };
  STATE.lastFlush = now.getTime();
  const items = [...TALLY].filter(([, t]) => t.bytes > 0);
  TALLY.clear();
  if (!items.length) return { flushed: 0 };
  const day = localDate(now);
  try {
    for (const [source, t] of items) {
      await db.prepare(`INSERT INTO egress_meter (day, source, bytes, calls) VALUES (?, ?, ?, ?)
        ON CONFLICT (day, source) DO UPDATE SET bytes = egress_meter.bytes + excluded.bytes, calls = egress_meter.calls + excluded.calls`)
        .run(day, source, Math.round(t.bytes), t.calls);
    }
    return { flushed: items.length };
  } catch {
    return { flushed: 0 };
  }
}

export const _reset = () => { TALLY.clear(); STATE.lastFlush = 0; STATE.source = 'other'; };
