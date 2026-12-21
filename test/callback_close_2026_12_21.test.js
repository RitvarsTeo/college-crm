// HIS RULE 21.12.2026 ("this info has to be automated, not ask me each time"): the office PC relay's call list closes
// "Call back" steps by itself when a later call with that person CONNECTS (in or out, any line, any length), or when the
// missed call turns out answered elsewhere. Nothing else is stored.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { relayCalls } from '../src/sync.js';
import { closeCallBacksFromList } from '../src/callbackclose.js';

const NOW = new Date('2026-12-21T13:00:00Z');
const ENV = { CHANNEL_MODE_PHONE: 'live' };
const quiet = async (fn) => { const l = console.log, e = console.error; console.log = () => {}; console.error = () => {}; try { return await fn(); } finally { console.log = l; console.error = e; } };

async function setup() {
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO people (id, name, email, phone, status, owner, created_at) VALUES ('p1', 'P One', 'p1@example.com', '+37120000001', 'Admitted', 'Admissions', '2026-12-01T00:00:00Z')`).run();
  await db.prepare(`INSERT INTO tasks (person_id, label, due_at, owner, created_at) VALUES ('p1', 'Call back', '2026-12-21T08:00:00Z', 'Admissions', '2026-12-21T08:00:00Z')`).run();
  return db;
}
const open = async (db) => (await db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE label = 'Call back' AND done_at IS NULL").get()).n;
// the list writes UTC wall-clock (lib/pbx.js PBX_ZONE)
const out = (id, at, state, talk, num = '+37120000001') => ({ uniqueid: id, created_at: at, destination: 'outgoing', queue: '', caller_num: '+37167399999',
  recipient: num, destination_num: num, caller_sip: '1001*411', state, duration: String(Number(talk) + 5), duration_talk: String(talk) });

test('our outgoing call that connects, even for 20 s, closes the Call back; its outcome names the time and the source', async () => {
  const db = await setup();
  assert.equal(await closeCallBacksFromList(db, [out('o1', '2026-12-21 09:30:00', 'ANSWER', 20)], { at: NOW.toISOString() }), 1);
  const t = await db.prepare("SELECT done_at, outcome FROM tasks WHERE label = 'Call back'").get();
  assert.equal(t.outcome, 'Closed by Intake: called back 21.12 11:30 (phone system call list)');
  const h = await db.prepare("SELECT COUNT(*) AS n FROM events WHERE field = 'task_closed'").get();
  assert.equal(Number(h.n), 1, 'one History line, with Undo like every automatic close');
  assert.equal(Number((await db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'call'").get()).n), 0, 'no call row of its own');
});

test('a call that did not connect, a call before the step, or a call with someone else closes nothing', async () => {
  const db = await setup();
  const n = await closeCallBacksFromList(db, [
    out('o2', '2026-12-21 09:30:00', 'NOANSWER', 0),
    out('o3', '2026-12-21 07:30:00', 'ANSWER', 90),
    out('o4', '2026-12-21 09:40:00', 'ANSWER', 90, '+37120000009'),
  ], { at: NOW.toISOString() });
  assert.equal(n, 0);
  assert.equal(Number(await open(db)), 1);
});

test('our own line is never the person: a row whose only match would be our number closes nothing', async () => {
  const db = await setup();
  await db.prepare("INSERT INTO field_values (person_id, field, value, provenance, recorded_at) VALUES ('p1', 'phone', '+37167399999', 'extracted', '2026-12-01T00:00:00Z')").run();
  const n = await closeCallBacksFromList(db, [out('o5', '2026-12-21 09:30:00', 'ANSWER', 60, '+37129999999')], { at: NOW.toISOString() });
  assert.equal(n, 0, 'caller_num is our main line, the other side is a stranger');
});

test('through the relay: they ring back and are answered on a Training Centre line, the Academy Call back closes', async () => {
  const db = await setup();
  const r = await quiet(() => relayCalls(db, { from: '2026-12-21T09:00:00Z', to: '2026-12-21T10:00:00Z', now: NOW, env: ENV, backfillRun: 99, calls: [
    { uniqueid: 'i1', created_at: '2026-12-21 09:20:00', destination: 'incoming', queue: 'NOVIKONTAS', caller_num: '+37120000001', state: 'ANSWER',
      operator_name: 'x', destination_name: 'line', destination_num: '411', duration: '70', duration_talk: '60' },
  ] }));
  assert.equal(r.callBackClosed, 1);
  assert.equal(Number(await open(db)), 0);
});

test('the missed call answered on another leg of the same call: its own Call back closes', async () => {
  const db = await setup();
  await db.prepare(`INSERT INTO pbx_calls (uniqueid, called_at, queue, caller_num, picked_up, person_id, inserted_at) VALUES ('m1', '2026-12-21T07:59:00Z', '1001*Q-COORDINATORS', '+37120000001', 0, 'p1', '2026-12-21T08:00:00Z')`).run();
  const n = await closeCallBacksFromList(db, [{ uniqueid: 'm1', created_at: '2026-12-21 07:59:00', destination: 'incoming', queue: '1001*Q-COORDINATORS',
    caller_num: '+37120000001', state: 'ANSWER', destination_num: '206', duration: '40', duration_talk: '30' }], { at: NOW.toISOString() });
  assert.equal(n, 1, 'the step was made from this very call, a minute after it started');
});

// HIS ANSWER 21.12.2026 "Yes (Recommended)": spoken with them, then within 10 minutes a missed call from them made the step
async function spokenSetup(missedAt) {
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO people (id, name, email, phone, status, owner, created_at) VALUES ('p1', 'P One', 'p1@example.com', '+37120000001', 'Admitted', 'Admissions', '2026-12-01T00:00:00Z')`).run();
  for (const [i, m] of missedAt.entries()) {
    await db.prepare(`INSERT INTO pbx_calls (uniqueid, called_at, queue, caller_num, picked_up, person_id, inserted_at) VALUES (?, ?, '1001*Q-COORDINATORS', '+37120000001', 0, 'p1', ?)`).run('m' + i, m, m);
    await db.prepare(`INSERT INTO tasks (person_id, label, due_at, owner, created_at) VALUES ('p1', 'Call back', ?, 'Admissions', ?)`).run(m, new Date(Date.parse(m) + 60000).toISOString());
  }
  return db;
}
test('spoken 3 minutes before the missed call: its Call back closes, and the outcome says so', async () => {
  const db = await spokenSetup(['2026-12-21T09:03:00Z']);
  assert.equal(await closeCallBacksFromList(db, [out('s1', '2026-12-21 09:00:00', 'ANSWER', 114)], { at: NOW.toISOString() }), 1);
  const t = await db.prepare("SELECT outcome FROM tasks WHERE label = 'Call back'").get();
  assert.equal(t.outcome, 'Closed by Intake: spoken 21.12 11:00, minutes before the missed call (phone system call list)');
});
test('a missed call more than 10 minutes after the talk, or a later second one, keeps its step open', async () => {
  const late = await spokenSetup(['2026-12-21T09:15:00Z']);
  assert.equal(await closeCallBacksFromList(late, [out('s2', '2026-12-21 09:00:00', 'ANSWER', 114)], { at: NOW.toISOString() }), 0);
  const again = await spokenSetup(['2026-12-21T09:03:00Z', '2026-12-21T11:30:00Z']);
  assert.equal(await closeCallBacksFromList(again, [out('s3', '2026-12-21 09:00:00', 'ANSWER', 114)], { at: NOW.toISOString() }), 0);
  assert.equal(Number(await open(again)), 2, 'the later missed call is a new question');
});
test('through the relay: the talk at the end of one post, the missed call in the next, the step still closes', async () => {
  const { relayCalls } = await import('../src/sync.js');
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO people (id, name, email, phone, status, owner, created_at) VALUES ('p1', 'P One', 'p1@example.com', '+37120000001', 'Admitted', 'Admissions', '2026-12-01T00:00:00Z')`).run();
  const post = (from, to, calls) => quiet(() => relayCalls(db, { from, to, now: NOW, env: ENV, backfillRun: 99, calls }));
  await post('2026-12-21T08:45:00Z', '2026-12-21T09:00:00Z', [out('e1', '2026-12-21 08:58:00', 'ANSWER', 60)]);
  await db.prepare(`INSERT INTO tasks (person_id, label, due_at, owner, created_at) VALUES ('p1', 'Call back', '2026-12-21T09:03:00Z', 'Admissions', '2026-12-21T09:03:00Z')`).run();
  const r = await post('2026-12-21T09:00:00Z', '2026-12-21T09:15:00Z', [{ uniqueid: 'e2', created_at: '2026-12-21 09:02:00', destination: 'incoming',
    queue: '1001*Q-COORDINATORS', caller_num: '+37120000001', state: 'NOANSWER', duration: '40', duration_talk: '0' }]);
  assert.equal(r.callBackClosed, 1);
  assert.equal(Number(await open(db)), 0);
});
