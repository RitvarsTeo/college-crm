// AN ANSWERED CALL WITH NO END (patch 218, HIS PICK 01.12.2026 "Yes, build it"; src/phoneevent.js settleCallsWithoutEnd).
// TeleGroup sometimes never sends status_hangup for an answered call, and a call is stored only when it ends. After 2 hours
// such a call is stored as answered, length not known; one older than 24 hours when found is history only (no Inbox card).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { settleCallsWithoutEnd, receivePhoneEvent, NO_END_MIN, NO_END_HISTORY_H } from '../src/phoneevent.js';
import { OUTAGE_WHY } from '../src/sync.js';
import { ROOT } from './egress_scan.js';

const Q = '1001*Q-COORDINATORS';
const NOW = new Date('2026-12-01T12:00:00Z');
const ago = (min) => new Date(NOW.getTime() - min * 60000).toISOString();
const ev = (db, id, event, at, over = {}) => db.prepare(`INSERT INTO call_events (call_id, event, at, queue, caller_num, operator, extension, source, received_at)
  VALUES (?,?,?,?,?,?,?,?,?)`).run(id, event, at, Q, over.caller ?? '+37120000001', over.operator ?? null, over.ext ?? null, 'provider', at);
const answered = async (db, id, ringAt, ansAt, caller) => {
  await ev(db, id, 'ringing', ringAt, { caller });
  await ev(db, id, 'answered', ansAt, { caller, operator: 'Student communication', ext: '206' });
};
const callRow = (db, id) => db.prepare('SELECT * FROM pbx_calls WHERE uniqueid = ?').get(id);

test('after 2 hours an answered call with no end is stored: answered, by whom, length not known', async () => {
  const db = await openDb(':memory:');
  await answered(db, 'c.fresh', ago(130), ago(129), '+37120000011');      // 2 h 9 min ago: settled, normal
  await answered(db, 'c.young', ago(60), ago(59), '+37120000012');        // 1 h ago: not yet
  await answered(db, 'c.ended', ago(200), ago(199), '+37120000013');      // has its end: not touched here
  await ev(db, 'c.ended', 'ended', ago(190));
  const r = await settleCallsWithoutEnd(db, { now: NOW });
  assert.deepEqual(r, { settled: 1, history: 0 });
  const c = await callRow(db, 'c.fresh');
  assert.equal(c.picked_up, 1);
  assert.equal(c.operator_name, 'Student communication');
  assert.equal(c.duration_sec, null, 'length not known, never the wait until it was answered');
  assert.equal(c.talk_sec, null);
  assert.equal(c.called_at, ago(130), 'the call time is when it started ringing');
  assert.ok(c.inbound_id, 'an unknown number answered 2 h ago: its card, as any answered call from a new number');
  assert.equal(await callRow(db, 'c.young'), undefined, 'under 2 hours: still waiting for its end');
  assert.equal(await callRow(db, 'c.ended'), undefined, 'a call with its end is the push\'s own business');
  // the next run finds nothing new
  assert.deepEqual(await settleCallsWithoutEnd(db, { now: NOW }), { settled: 0, history: 0 });
  assert.equal(NO_END_MIN, 120); assert.equal(NO_END_HISTORY_H, 24);
  const made = await db.prepare(`SELECT COUNT(*) AS n FROM call_events WHERE call_id = 'c.fresh' AND event = 'ended'`).get();
  assert.equal(Number(made.n), 0, 'no made-up end event: a real one arriving late is not a repeat, and no browser is knocked');
});

test('older than 24 hours when found (25.11, 30.11): history only - on a known person, never an Inbox card', async () => {
  const db = await openDb(':memory:');
  await db.prepare('INSERT INTO people (id, name, phone, status) VALUES (?,?,?,?)').run('p1', 'Known Caller', '+371 29 111 222', 'New');
  await answered(db, '1795594198.1649922', '2026-11-25T08:10:16.000Z', '2026-11-25T08:10:20.000Z', '+37129111222');   // known
  await answered(db, '1796029180.1660419', '2026-11-30T08:59:50.000Z', '2026-11-30T08:59:55.000Z', '+37120000021');   // unknown
  const r = await settleCallsWithoutEnd(db, { now: NOW });
  assert.deepEqual(r, { settled: 2, history: 2 });
  const known = await callRow(db, '1795594198.1649922');
  assert.equal(known.person_id, 'p1');
  const hist = await db.prepare(`SELECT COUNT(*) AS n FROM events WHERE person_id = 'p1' AND kind = 'call'`).get();
  assert.equal(Number(hist.n), 1, 'on the person\'s History');
  const unknown = await callRow(db, '1796029180.1660419');
  const card = await db.prepare('SELECT state FROM inbound WHERE id = ?').get(unknown.inbound_id);
  assert.equal(card.state, 'filtered', 'set aside (the history-only reason), never a waiting Inbox card');
  assert.match(OUTAGE_WHY, /history only/);
});

test('a late end event still fills the length in; a call outside the 14 days is left alone', async () => {
  const db = await openDb(':memory:');
  await answered(db, 'c.late', ago(180), ago(178), '+37120000031');
  await answered(db, 'c.old', ago(15 * 1440), ago(15 * 1440 - 1), '+37120000032');
  assert.deepEqual(await settleCallsWithoutEnd(db, { now: NOW }), { settled: 1, history: 0 });
  assert.equal(await callRow(db, 'c.old'), undefined, 'outside the look-back: never read');
  // TeleGroup's own status_hangup arrives after all (UTC wall-clock date, hold + talk seconds)
  const d = new Date(Date.parse(ago(170))).toISOString().slice(0, 19).replace('T', ' ');
  await receivePhoneEvent(db, { uniqueid: 'c.late', type: 'status_hangup', date: d, extraParams: { holdtime: '5', talktime: '480' } },
    { mode: 'live', now: NOW });
  const c = await callRow(db, 'c.late');
  assert.equal(c.picked_up, 1);
  assert.equal(c.talk_sec, 480, 'the length is filled in');
  assert.equal(c.duration_sec, 485);
});

test('the every-minute phone job runs it first, on its own, so the failing pull never stops it', () => {
  const cron = fs.readFileSync(path.join(ROOT, 'api', 'cron', 'pbx-calls.js'), 'utf8');
  assert.ok(cron.indexOf('settleCallsWithoutEnd(db)') < cron.indexOf('syncPbx(db)'));
  assert.match(cron, /settleCallsWithoutEnd\(db\)\.catch\(/);
  const src = fs.readFileSync(path.join(ROOT, 'src', 'phoneevent.js'), 'utf8');
  assert.match(src, /ORDER BY a\.at LIMIT \$\{NO_END_BATCH\}/, 'a bounded read');
});

// THE 48 HISTORY CALLS FROM TELEGROUP'S EXPORT (loaded 02.12.2026, uniqueid xls:<time>:<caller>) live in pbx_calls only, with no
// call events: the 2-hour rule reads only answered call events, so it never touches, counts or settles them again (MASTER 03.12).
test('history rows from the TeleGroup export (xls:%) are never touched or counted by the 2-hour rule', async () => {
  const db = await openDb(':memory:');
  const note = 'History from the TeleGroup export (13.11-23.11), loaded 02.12.2026';
  await db.prepare(`INSERT INTO pbx_calls (uniqueid, called_at, queue, caller_num, picked_up, operator_name, person_id, inbound_id, inserted_at, duration_sec, talk_sec, note)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('xls:2026-11-30T10:00:00:20000021', ago(48 * 60), Q, '20000021', 1, 'Laura Šķirmante', null, null, ago(10), 90, 60, note);
  await db.prepare(`INSERT INTO pbx_calls (uniqueid, called_at, queue, caller_num, picked_up, operator_name, person_id, inbound_id, inserted_at, duration_sec, talk_sec, note)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('xls:2026-11-30T11:00:00:20000022', ago(47 * 60), Q, '20000022', 0, null, null, null, ago(10), 30, 0, note);
  await answered(db, 'c.live', ago(150), ago(149), '+37120000031');   // one live answered call with no end, beside them
  const before = await db.prepare("SELECT uniqueid, picked_up, operator_name, duration_sec, talk_sec, inbound_id, note FROM pbx_calls WHERE uniqueid LIKE 'xls:%' ORDER BY uniqueid").all();
  const r = await settleCallsWithoutEnd(db, { now: NOW });
  assert.deepEqual(r, { settled: 1, history: 0 }, 'only the live call is settled');
  const after = await db.prepare("SELECT uniqueid, picked_up, operator_name, duration_sec, talk_sec, inbound_id, note FROM pbx_calls WHERE uniqueid LIKE 'xls:%' ORDER BY uniqueid").all();
  assert.deepEqual(after, before, 'the history rows are unchanged');
  assert.equal(Number((await db.prepare("SELECT COUNT(*) n FROM call_events WHERE call_id LIKE 'xls:%'").get()).n), 0, 'no call events made up for them');
  assert.deepEqual(await settleCallsWithoutEnd(db, { now: NOW }), { settled: 0, history: 0 }, 'a second run settles nothing again');
  assert.equal(Number((await db.prepare('SELECT COUNT(*) n FROM pbx_calls').get()).n), 3);
});
