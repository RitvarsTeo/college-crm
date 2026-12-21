// HIS WORDS 21.12.2026: "dont send notifications on weekends" / "please disable notifications sent on weekend days", and
// "yes automatic": a missed call's Call back goes to whoever has the person's open business.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openDb } from '../src/db.js';
import { isWeekend, hoursOutsideWeekend } from '../src/weekend.js';
import { drain, holdFeedback } from '../src/notify.js';
import { knock } from '../src/webpush.js';
import { relayCalls } from '../src/sync.js';
import { callBackOwner } from '../src/callbackroute.js';

const SAT = new Date('2026-12-19T10:00:00Z');        // Saturday 12:00 in Riga
const MON8 = new Date('2026-12-21T06:00:00Z');       // Monday 08:00 in Riga
const CFG = { on: true, to: ['staff@example.org'], maxAgeHours: 24 };
const fake = () => { const sent = []; return { sent, send: async (m) => { sent.push(m); return { ok: true }; } }; };
const row = (db, key, createdAt, event = 'sisNew') => db.prepare(`INSERT INTO notify_outbox (dedupe_key, event, ref, to_list, subject, html, plain, created_at, status, tries)
  VALUES (?, ?, 'R', 'staff@example.org', 's', 'h', 'p', ?, 'queued', 0)`).run(key, event, createdAt);
const quiet = async (fn) => { const l = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = l; } };

test('the weekend is Saturday and Sunday in Riga, not in UTC', () => {
  assert.equal(isWeekend(new Date('2026-12-18T22:30:00Z')), true, 'Friday 22:30 UTC is Saturday 00:30 in Riga');
  assert.equal(isWeekend(new Date('2026-12-20T22:30:00Z')), false, 'Sunday 22:30 UTC is Monday in Riga');
  assert.equal(isWeekend(MON8), false);
  assert.equal(Math.round(hoursOutsideWeekend('2026-12-19T10:00:00Z', MON8)), 8, 'held on Saturday: 8 hours old on Monday 08:00');
});

test('Saturday: held, nothing sent; Monday 08:00: sent once; a stale one is dropped', async () => {
  const db = await openDb(':memory:');
  await row(db, 'sat', SAT.toISOString());
  await row(db, 'thu', '2026-12-17T10:00:00Z');
  const f = fake();
  const sat = await quiet(() => drain(db, { now: SAT, cfg: CFG, send: f.send }));
  assert.equal(sat.held, true);
  assert.equal(f.sent.length, 0, 'nothing on Saturday');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM notify_outbox WHERE status = 'queued'").get()).n, 2, 'both wait');
  const mon = await quiet(() => drain(db, { now: MON8, cfg: CFG, send: f.send }));
  assert.equal(f.sent.length, 1, 'the Saturday one goes on Monday');
  assert.equal(mon.stale, 1, 'Thursday is two working days old: dropped');
  await quiet(() => drain(db, { now: new Date(MON8.getTime() + 600000), cfg: CFG, send: f.send }));
  assert.equal(f.sent.length, 1, 'once');
});

test('held, then no longer true by Monday (the step was done): it is not sent', async () => {
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO people (id, name, status, owner, created_at) VALUES ('p1', 'P', 'Lead', 'Admissions', '2026-12-01T00:00:00Z')`).run();
  const t = await db.prepare(`INSERT INTO tasks (person_id, label, due_at, owner, created_at) VALUES ('p1', 'x', '2026-12-18T00:00:00Z', 'Admissions', '2026-12-18T00:00:00Z')`).run();
  await db.prepare(`INSERT INTO notify_outbox (dedupe_key, event, ref, to_list, subject, html, plain, created_at, status, tries)
    VALUES ('o', 'overdue', ?, 'staff@example.org', 's', 'h', 'p', ?, 'queued', 0)`).run(String(t.lastInsertRowid), SAT.toISOString());
  await db.prepare('UPDATE tasks SET done_at = ? WHERE person_id = ?').run('2026-12-20T09:00:00Z', 'p1');
  const f = fake();
  const mon = await quiet(() => drain(db, { now: MON8, cfg: CFG, send: f.send }));
  assert.equal(f.sent.length, 0); assert.equal(mon.cancelled, 1);
});

test('the feedback email on a weekend waits in the outbox and goes on Monday', async () => {
  const db = await openDb(':memory:');
  assert.equal(await holdFeedback(db, { id: 7, kind: 'bug', body: 'x', by: 'Tester' }, { now: SAT }), true);
  const f = fake();
  await quiet(() => drain(db, { now: SAT, cfg: CFG, send: f.send }));
  assert.equal(f.sent.length, 0);
  await quiet(() => drain(db, { now: MON8, cfg: CFG, send: f.send }));
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].subject, /feedback/i);
});

test('the call pop-up push is not sent on a weekend', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pub = publicKey.export({ format: 'jwk' });
  const env = { VAPID_PUBLIC_KEY: Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')]).toString('base64url'),
    VAPID_PRIVATE_KEY: privateKey.export({ format: 'jwk' }).d, VAPID_SUBJECT: 'mailto:test@example.com' };
  const db = await openDb(':memory:');
  let asked = 0;
  const r = await knock(db, { event: 'ringing' }, { env, users: ['Ieva'], now: SAT, fetchImpl: async () => { asked++; return { ok: true, status: 201 }; } });
  assert.equal(asked, 0);
  assert.match(r.skipped, /weekend/);
});

// ------------------------------------------------------------------------------------------------ the route --
async function person(db) {
  await db.prepare(`INSERT INTO people (id, name, email, phone, status, owner, created_at) VALUES ('p1', 'P One', 'p1@example.com', '+37120000001', 'Admitted', 'Admissions', '2026-12-01T00:00:00Z')`).run();
  return db;
}
test('route a): their open email step decides', async () => {
  const db = await person(await openDb(':memory:'));
  await db.prepare(`INSERT INTO tasks (person_id, label, due_at, owner, created_at) VALUES ('p1', 'Answer the question', '2026-12-18T00:00:00Z', 'Student Coordinator', '2026-12-18T00:00:00Z')`).run();
  assert.deepEqual(await callBackOwner(db, 'p1', { queue: '1001*Q-ADMISSION', callerNum: '+37120000001' }),
    { owner: 'Student Coordinator', reason: 'their open email (Answer the question)' });
});
test('route b) through the relay: extension 206 called them, then their missed call: the step is the student office\'s, with the reason on History', async () => {
  const db = await person(await openDb(':memory:'));
  const r = await quiet(() => relayCalls(db, { from: '2026-12-21T08:00:00Z', to: '2026-12-21T09:00:00Z', now: new Date('2026-12-21T09:05:00Z'),
    env: { CHANNEL_MODE_PHONE: 'live' }, backfillRun: 99, calls: [
      { uniqueid: 'o1', created_at: '2026-12-21 08:10:00', destination: 'outgoing', queue: '', caller_num: '+37167399999', caller_sip: '1001*206',
        recipient: '+37120000001', destination_num: '+37120000001', state: 'NOANSWER', duration: '30', duration_talk: '0' },
      { uniqueid: 'i1', created_at: '2026-12-21 08:30:00', destination: 'incoming', queue: '1001*Q-ADMISSION', caller_num: '+37120000001',
        state: 'NOANSWER', duration: '40', duration_talk: '0' },
    ] }));
  assert.equal(r.callBack, 1);
  const t = await db.prepare("SELECT owner FROM tasks WHERE label = 'Call back'").get();
  assert.equal(t.owner, 'Student Coordinator', 'the role, never a person');
  const h = await db.prepare("SELECT subject FROM events WHERE subject LIKE 'Call back for%'").get();
  assert.equal(h.subject, 'Call back for Student Coordinator: extension 206 called them 21.12');
});
test('route c) and d): the line they pressed, else their owner', async () => {
  const db = await person(await openDb(':memory:'));
  assert.deepEqual(await callBackOwner(db, 'p1', { queue: '1001*Q-COORDINATORS', callerNum: '+37120000001' }),
    { owner: 'Student Coordinator', reason: 'they rang the Student Coordinator line' });
  assert.deepEqual(await callBackOwner(db, 'p1', { queue: 'SOMETHING', callerNum: '+37120000001' }), { owner: 'Admissions', reason: 'their owner' });
});
