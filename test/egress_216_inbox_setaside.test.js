// PATCH 216 (01.12.2026, his pick "fix the top reads", Supabase egress): the Admissions Inbox read every set-aside card in Intake
// on every load (~570 KB). It now asks only for the set-aside cards a waiting card can point at, and every "Set aside before"
// stays the same: proved here against the old whole read, on numbers and addresses written many ways. Invented contacts only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { listInbound } from '../src/intake.js';
import { contactKeys } from '../src/phonefilter.js';

/** The old index, verbatim in its rule: every set-aside card read. */
async function oldIndex(db) {
  const aside = await db.prepare(`SELECT id, contact_phone, contact_email, processed_at, processed_by, archive_reason FROM inbound
    WHERE state = 'archived' ORDER BY processed_at DESC, id DESC`).all();
  const byKey = new Map();
  for (const a of aside) for (const k of contactKeys({ phone: a.contact_phone, email: a.contact_email })) { if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(a); }
  return (r) => {
    let best = null;
    for (const k of contactKeys({ phone: r.contact_phone, email: r.contact_email })) {
      const hit = (byKey.get(k) || []).find((a) => Number(a.id) < Number(r.id));
      if (hit && (!best || String(hit.processed_at) > String(best.processed_at))) best = hit;
    }
    return best ? { at: best.processed_at, by: best.processed_by || null, reason: best.archive_reason || null } : null;
  };
}

const PHONES = (i) => [`+371 2${String(1000000 + i).slice(1)}`, `00371-2${String(1000000 + i).slice(1)}`, `2${String(1000000 + i).slice(1)}`, `(+371) 2 ${String(1000000 + i).slice(1, 4)} ${String(1000000 + i).slice(4)}`];
const EMAILS = (i) => [`lead${i}@example.test`, ` Lead${i}@Example.TEST `, `LEAD${i}@example.test`];

async function seeded() {
  const db = await openDb(':memory:');
  const add = (state, i, v, at, by) => db.prepare(`INSERT INTO inbound (channel, received_at, surface_at, suggested, state, contact_phone, contact_email, processed_at, processed_by, archive_reason)
    VALUES ('phone', ?, ?, 'new', ?, ?, ?, ?, ?, ?)`).run(at, at, state, v % 2 ? PHONES(i)[v % 4] : null, v % 3 ? EMAILS(i)[v % 3] : null, state === 'archived' ? at : null, state === 'archived' ? ['Ieva', 'Laura'][v % 2] : null, state === 'archived' ? 'Not a prospective student' : null);
  let n = 0;
  for (let i = 0; i < 60; i++) for (let v = 0; v < 3; v++) await add('archived', i, v + i, `2026-10-${String(1 + ((n++) % 28)).padStart(2, '0')}T10:00:00.000Z`);
  for (let i = 1000; i < 1400; i++) await add('archived', i, i, '2026-09-01T10:00:00.000Z');   // set aside, nobody waiting writes again
  for (let i = 0; i < 80; i += 2) await add('new', i, i + 1, '2026-11-20T10:00:00.000Z');       // half of them came back
  await add('new', 9999, 1, '2026-11-21T10:00:00.000Z');                                           // a first contact
  return db;
}

test('every "Set aside before" is the same as with the old whole read', async () => {
  const db = await seeded();
  const rows = await listInbound(db, { state: 'new' });
  const old = await oldIndex(db);
  let shown = 0;
  for (const r of rows) {
    assert.deepEqual(r.setAsideBefore ?? null, old(r), `card ${r.id}`);
    if (r.setAsideBefore) shown++;
  }
  assert.ok(shown >= 20, `cards that came back: ${shown}`);
});

test('it reads only the set-aside cards a waiting card can point at', async () => {
  const base = await seeded();
  const log = [];
  const db = { ...base, prepare(sql) { const st = base.prepare(sql); return { ...st, get: st.get.bind(st), run: st.run.bind(st),
    all: async (...a) => { const r = await st.all(...a); log.push({ sql, rows: r.length }); return r; } }; } };
  await listInbound(db, { state: 'new' });
  const aside = log.find((l) => /state = 'archived'/.test(l.sql));
  assert.ok(aside.rows <= 180, `set-aside rows read: ${aside.rows} of 580`);
  assert.ok(aside.rows > 0);
});
