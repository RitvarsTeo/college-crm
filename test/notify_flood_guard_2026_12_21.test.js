// 21.12.2026, his words "why did i receive so many notifications from intake wtf???": at most 3 emails of one event to one
// recipient a day; anything over that goes into ONE digest, never one by one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { drain, FLOOD_PER_DAY } from '../src/notify.js';

const MON = new Date('2026-12-21T10:00:00Z');
const CFG = { on: true, to: ['staff@example.org'], maxAgeHours: 24 };
const quiet = async (fn) => { const l = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = l; } };
const queue = (db, n, event = 'sisNew', to = 'staff@example.org') => db.prepare(`INSERT INTO notify_outbox (dedupe_key, event, ref, to_list, subject, html, plain, created_at, status, tries)
  VALUES (?, ?, 'R', ?, ?, 'h', 'p', ?, 'queued', 0)`).run(`${event}:${to}:${n}`, event, to, `Intake · item ${n}`, MON.toISOString());

test('13 of one event to one person: 3 one by one, the other 10 in ONE digest', async () => {
  const db = await openDb(':memory:');
  for (let n = 0; n < 13; n++) await queue(db, n);
  const sent = [];
  const send = async (m) => { sent.push(m); return { ok: true }; };
  const r = await quiet(() => drain(db, { now: MON, cfg: CFG, send }));
  assert.equal(FLOOD_PER_DAY, 3);
  assert.equal(sent.length, 4, '3 + one digest');
  assert.equal(r.digests, 1);
  assert.match(sent[3].subject, /10 more/);
  assert.equal(sent[3].plain.split('\n').length, 10);
  await quiet(() => drain(db, { now: new Date(MON.getTime() + 600000), cfg: CFG, send }));
  assert.equal(sent.length, 4, 'nothing again');
});

test('the limit is per event and per recipient; more over the limit after today\'s digest waits for tomorrow\'s', async () => {
  const db = await openDb(':memory:');
  for (let n = 0; n < 5; n++) await queue(db, n);
  for (let n = 0; n < 2; n++) await queue(db, n, 'overdueX');
  for (let n = 0; n < 2; n++) await queue(db, n, 'sisNew', 'other@example.org');
  const sent = [];
  const send = async (m) => { sent.push(m); return { ok: true }; };
  await quiet(() => drain(db, { now: MON, cfg: CFG, send }));
  assert.equal(sent.length, 3 + 1 + 2 + 2, '3 + a digest of 2, the other event 2, the other person 2');
  for (let n = 5; n < 8; n++) await queue(db, n);
  await quiet(() => drain(db, { now: new Date(MON.getTime() + 3600000), cfg: CFG, send }));
  assert.equal(sent.length, 8, 'today\'s digest went already: these wait');
  await quiet(() => drain(db, { now: new Date('2026-12-22T07:00:00Z'), cfg: CFG, send }));
  assert.equal(sent.length, 9, 'tomorrow: one digest of the three');
  assert.match(sent[8].subject, /3 more/);
});
