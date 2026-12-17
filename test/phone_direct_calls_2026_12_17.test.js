// DIRECT CALLS (17.12.2026): from 06:47 UTC college calls stopped naming a college queue. A queue-less call that rings a
// college extension (config phoneRouting.extensionButton) is an Academy call on that line's button; one that came through
// a main-line queue (Q-NOVIKONTAS) too; one that came through another division's queue never is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { receivePhoneEvent } from '../src/phoneevent.js';

const NOW = new Date('2026-12-17T10:00:00Z');
const ev = (type, id, over = {}) => ({ type, uniqueid: id, caller_sip: '', caller_num: '+37061234567', destination_sip: '', destination_num: '',
  destination_name: '', date: '2026-12-17 09:59:00', ...over });
const ring = (id, ext, line) => ev('dial_ringing', id, { destination_sip: '1001*' + ext, destination_num: ext, destination_name: line });
const answer = (id, ext, line) => ev('dial_connected', id, { destination_sip: '1001*' + ext, destination_num: ext, destination_name: line, date: '2026-12-17 09:59:08' });
const hang = (id, ext, line) => ev('status_hangup', id, { destination_sip: '1001*' + ext, destination_num: ext, destination_name: line, date: '2026-12-17 10:01:00',
  extraParams: { holdtime: '8', talktime: '112' } });
const quiet = async (fn) => { const o = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = o; } };
const send = (db, e) => quiet(() => receivePhoneEvent(db, e, { mode: 'live', now: NOW }));
const call = (db, id) => db.prepare('SELECT queue, picked_up FROM pbx_calls WHERE uniqueid = ?').get(id);

test('a call that rings 202 (Admission) directly is an Admissions call; 206 is Student coordination', async () => {
  const db = await openDb(':memory:');
  for (const e of [ring('a.1', '202', 'Admission'), answer('a.1', '202', 'Admission'), hang('a.1', '202', 'Admission')]) await send(db, e);
  for (const e of [ring('a.2', '206', 'Student communication'), hang('a.2', '206', 'Student communication')]) await send(db, e);
  assert.equal((await call(db, 'a.1')).queue, '1001*Q-ADMISSION');
  assert.ok(Number((await call(db, 'a.1')).picked_up));
  assert.equal((await call(db, 'a.2')).queue, '1001*Q-COORDINATORS');
  assert.ok(!Number((await call(db, 'a.2')).picked_up), 'rang, nobody answered: a missed call');
});

test('a call that came through the main line (Q-NOVIKONTAS) and rings a college extension is ours', async () => {
  const db = await openDb(':memory:');
  await send(db, ev('join_queue', 'm.1', { queue: '1001*Q-NOVIKONTAS' }));
  for (const e of [ring('m.1', '206', 'Student communication'), answer('m.1', '206', 'Student communication'), hang('m.1', '206', 'Student communication')]) await send(db, e);
  assert.equal((await call(db, 'm.1')).queue, '1001*Q-COORDINATORS');
});

test('another division\'s call is never ours, even on a shared extension; an unknown extension is not ours', async () => {
  const db = await openDb(':memory:');
  await send(db, ev('join_queue', 'e.1', { queue: '1001*Q-NOV_ENER_LV' }));
  for (const e of [ring('e.1', '23111114', ''), hang('e.1', '23111114', '')]) await send(db, e);
  for (const e of [ring('x.1', '299', 'Somebody'), hang('x.1', '299', 'Somebody')]) await send(db, e);
  assert.equal(await call(db, 'e.1'), undefined);
  assert.equal(await call(db, 'x.1'), undefined);
});

test('an outgoing call is still not an incoming one, whatever extension it is from', async () => {
  const db = await openDb(':memory:');
  await send(db, ev('dial_ringing', 'o.1', { caller_sip: '1001*202', destination_num: '202' }));
  assert.equal(Number((await db.prepare("SELECT COUNT(*) n FROM call_events WHERE call_id = 'o.1'").get()).n), 0);
});
