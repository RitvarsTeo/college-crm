// WHY A PUSH WAS SET ASIDE (17.12.2026: TeleGroup's pushes were answered 200 yet nothing was stored after 06:47 UTC). Every
// set-aside or repeated event = one console line (reason, event word, queue, outgoing, field NAMES; never a number, a
// name or the token) and a count per day in sync_state phone_event_ignored, which admins see on Calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../src/db.js';
import { receivePhoneEvent, IGNORED_STATE } from '../src/phoneevent.js';

const NOW = new Date('2026-12-17T10:00:00Z');
const join = (over = {}) => ({ type: 'join_queue', uniqueid: '1795422011.1642230', caller_sip: '', caller_num: '+37061234567', caller_name: 'Some Body',
  queue: '1001*Q-ADMISSION', date: '2026-12-17 09:59:00', ...over });
async function capture(fn) {
  const lines = []; const orig = console.log;
  console.log = (...a) => { lines.push(a.join(' ')); };
  try { await fn(); } finally { console.log = orig; }
  return lines;
}
const counts = async (db) => JSON.parse((await db.prepare('SELECT detail FROM sync_state WHERE name = ?').get(IGNORED_STATE)).detail).counts;

test('a push for another queue: one log line with the reason, word, queue and field names only; counted for the day', async () => {
  const db = await openDb(':memory:');
  const lines = await capture(() => receivePhoneEvent(db, join({ queue: '1001*Q-SOMETHING-NEW' }), { mode: 'live', now: NOW }));
  const line = JSON.parse(lines.find((l) => l.includes('phone_event_ignored')));
  assert.equal(line.phone_event_ignored, 'not a college queue');
  assert.equal(line.type, 'join_queue');
  assert.equal(line.queue, '1001*Q-SOMETHING-NEW');
  assert.equal(line.outgoing, false);
  assert.ok(line.keys.includes('caller_num'));
  const all = lines.join('\n');
  assert.ok(!all.includes('+37061234567') && !all.includes('Some Body'), 'never a number or a name');
  assert.deepEqual(await counts(db), { 'not a college queue | 1001*Q-SOMETHING-NEW | join_queue': 1 });
});

test('unknown words, events with no known queue and repeats are counted; a stored event is not', async () => {
  const db = await openDb(':memory:');
  await capture(async () => {
    await receivePhoneEvent(db, join({ type: 'queue_join_v2' }), { mode: 'live', now: NOW });
    await receivePhoneEvent(db, { ...join({ type: 'dial_ringing' }), queue: undefined, uniqueid: 'x.1' }, { mode: 'live', now: NOW });
    await receivePhoneEvent(db, join(), { mode: 'live', now: NOW });   // stored
    await receivePhoneEvent(db, join(), { mode: 'live', now: NOW });   // repeat
  });
  assert.deepEqual(await counts(db), {
    'unknown event type "" | 1001*Q-ADMISSION | queue_join_v2': 1,
    'no college queue for this call | (no queue) | dial_ringing': 1,
    'duplicate | 1001*Q-ADMISSION | join_queue': 1,
  });
  assert.equal(Number((await db.prepare('SELECT COUNT(*) n FROM call_events').get()).n), 1);
});

test('a new day starts the counts again', async () => {
  const db = await openDb(':memory:');
  await capture(() => receivePhoneEvent(db, join({ queue: 'Q-X' }), { mode: 'live', now: NOW }));
  await capture(() => receivePhoneEvent(db, join({ queue: 'Q-X' }), { mode: 'live', now: new Date('2026-12-18T08:00:00Z') }));
  const row = await db.prepare('SELECT value FROM sync_state WHERE name = ?').get(IGNORED_STATE);
  assert.equal(row.value, '2026-12-18');
  assert.deepEqual(await counts(db), { 'not a college queue | Q-X | join_queue': 1 });
});

test('the route logs every refusal without the token; admins read the counts on Calls', () => {
  const SERVER = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const APP = fs.readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
  assert.match(SERVER, /phone_event_refused: status, why:/);
  assert.match(SERVER, /if \(!gate\.ok\) return json\(res, gate\.status, phoneRefused\(/);
  assert.match(SERVER, /if \(p === '\/api\/admin\/phone-events\/ignored'\) \{\n\s+if \(!\(await adminOf\(req\)\)\) return refuseNotAdmin\(res\);/);
  assert.match(APP, /cPhoneIgnoredMount\(\);/);
});

test('a set-aside event says whether its operator answers college calls (yes/no, never the name)', async () => {
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO pbx_calls (uniqueid, called_at, queue, caller_num, picked_up, operator_name, inserted_at) VALUES ('u1','2026-12-16T08:00:00Z','1001*Q-ADMISSION','+371000',1,'Agent One','2026-12-16T08:00:00Z')`).run();
  const ring = (name) => ({ type: 'dial_ringing', uniqueid: 'n.' + name, caller_sip: '', caller_num: '+37061234567', destination_name: name, destination_num: '201', date: '2026-12-17 09:59:00' });
  const lines = await capture(async () => {
    await receivePhoneEvent(db, ring('Agent One'), { mode: 'live', now: NOW });
    await receivePhoneEvent(db, ring('Someone Else'), { mode: 'live', now: NOW });
  });
  const got = lines.filter((l) => l.includes('phone_event_ignored')).map((l) => JSON.parse(l));
  assert.deepEqual(got.map((l) => l.collegeAgent), [true, false]);
  assert.ok(!lines.join('\n').includes('Agent One') && !lines.join('\n').includes('Someone Else'), 'never the name');
  assert.deepEqual(await counts(db), { 'no college queue for this call | (no queue) | dial_ringing | college operator': 1, 'no college queue for this call | (no queue) | dial_ringing | other operator': 1 });
});

test('the log line names the internal extension it rings (destination_sip only, that shape only) and the hangup figures present', async () => {
  const db = await openDb(':memory:');
  const base = { uniqueid: 'd.1', caller_sip: '', caller_num: '+37061234567', destination_name: 'Agent One', destination_num: '299', date: '2026-12-17 09:59:00' };
  const lines = await capture(async () => {
    await receivePhoneEvent(db, { ...base, type: 'dial_ringing', destination_sip: '1001*299' }, { mode: 'live', now: NOW });
    await receivePhoneEvent(db, { ...base, type: 'status_hangup', destination_sip: '+37069965728', extraParams: { talktime: '61', holdtime: '' } }, { mode: 'live', now: NOW });
  });
  const got = lines.filter((l) => l.includes('phone_event_ignored')).map((l) => JSON.parse(l));
  assert.equal(got[0].destination_sip, '1001*299');
  assert.equal(got[1].destination_sip, '(other shape)', 'an outside number is never written');
  assert.deepEqual(got[1].has, { talktime: true, holdtime: false, duration: false });
  assert.match(got[0].call, /^[0-9a-f]{8}$/);
  assert.equal(got[0].call, got[1].call, 'one call, one tag');
  assert.ok(!lines.join('\n').includes('d.1"'), 'the call id itself is not written');
  const all = lines.join('\n');
  assert.ok(!all.includes('69965728') && !all.includes('61234567') && !all.includes('Agent One'));
});
