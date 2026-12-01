// PATCH 211 (01.12.2026, the owner's pick "Yes, fix them", Supabase egress): the call pop-up asks every 3 seconds from every
// open screen. A quiet tick (nothing new) now reads one number, and a ring reads only the people whose phone can match.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { receivePhoneEvent } from '../src/phoneevent.js';
import { whoIsCalling, callFeed } from '../src/callpop.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const Q = '1001*Q-ADMISSION';

/** The database, counting the statements run and the rows they return. */
function counted(db) {
  const log = [];
  return {
    log,
    prepare(sql) {
      const st = db.prepare(sql);
      const note = (rows) => { log.push({ sql: sql.replace(/\s+/g, ' ').trim(), rows: rows.length }); return rows; };
      return { get: async (...a) => { const r = await st.get(...a); note(r ? [r] : []); return r; },
        all: async (...a) => note(await st.all(...a)), run: (...a) => st.run(...a) };
    },
  };
}

async function seeded() {
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO people (id, name, phone, status, owner) VALUES ('p1', 'Anna Ozola', '29990001', 'Contacted', 'Ieva')`).run();
  for (let i = 0; i < 300; i++) await db.prepare(`INSERT INTO people (id, name, phone, status) VALUES (?, ?, ?, 'New')`).run(`x${i}`, `Test Person ${i}`, `+371 2${String(1000000 + i * 37).slice(0, 7)}`);
  return db;
}
const ev = (call_id, event, caller, extra = {}) => ({ call_id, event, caller, queue: Q, at: '2026-10-04T08:00:00Z', ...extra });

test('a quiet tick reads one number and never the colleagues\' names', async () => {
  const db = await seeded();
  const now = new Date('2026-10-04T08:00:30Z');
  const open = await callFeed(db, { viewer: 'Ieva', users: ['Ieva'], now });
  const c = counted(db);
  let asked = 0;
  const out = await callFeed(c, { after: open.last, viewer: 'Ieva', users: async () => { asked++; return ['Ieva']; }, now });
  assert.deepEqual(out, { last: open.last, events: [] });
  assert.equal(c.log.length, 1, `one statement on a quiet tick, got: ${c.log.map((l) => l.sql).join(' | ')}`);
  assert.match(c.log[0].sql, /MAX\(id\)/);
  assert.equal(asked, 0, 'the names are not read when there is nothing to show');
});

test('a ring still pops for its line, and the names are read then', async () => {
  const db = await seeded();
  const now = new Date('2026-10-04T08:00:30Z');
  const open = await callFeed(db, { viewer: 'Ieva', users: ['Ieva'], now });
  await receivePhoneEvent(db, ev('u1', 'ringing', '+371 29990001'), { mode: 'test', now });
  let asked = 0;
  const out = await callFeed(db, { after: open.last, viewer: 'Ieva', users: async () => { asked++; return ['Ieva', 'Laura']; }, now });
  assert.equal(out.events.length, 1); assert.equal(out.events[0].who.name, 'Anna Ozola');
  assert.equal(asked, 1);
});

test('who is calling reads only the people whose phone can match, and finds the same person', async () => {
  const db = await seeded();
  const c = counted(db);
  const who = await whoIsCalling(c, '0037129990001');
  assert.equal(who.kind, 'person'); assert.equal(who.name, 'Anna Ozola');
  const people = c.log.find((l) => /FROM people/.test(l.sql));
  assert.ok(people.rows <= 2, `rows read from people: ${people.rows} of 301`);
  const none = counted(db);
  assert.equal((await whoIsCalling(none, '+37126660003')).kind, 'unknown');
  assert.equal(none.log.find((l) => /FROM people/.test(l.sql)).rows, 0);
});

test('the route reads the names lazily and keeps the phone switch a minute', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
  const route = src.slice(src.indexOf("p === '/api/calls/events'"), src.indexOf("p === '/api/calls/events'") + 1600);
  assert.match(route, /async \(\) => \(await db\.prepare\('SELECT display_name FROM crm_users/);
  assert.match(route, /phoneModeKept\(\)/);
  assert.match(src, /if \(id === 'phone'\) PHONE_MODE\.mode = null;/, 'saving the switch clears the kept value');
});
