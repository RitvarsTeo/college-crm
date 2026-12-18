// TRAINING CENTRE AND ENERGY CALLS (his pick 17.12.2026 "Calls in TC menu"): the other divisions' calls are kept in
// division_calls (src/divisioncalls.js), from the push, the pull and the office PC relay, by the config map
// (phoneRouting.divisionQueues / divisionExtensions). Never in call_events or pbx_calls, so never in the Academy Inbox,
// pop-ups, tasks, phone watch, figures or Reports. A queue in neither list (Q-NOVIKONTAS_LT) is kept out.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../src/db.js';
import { receivePhoneEvent } from '../src/phoneevent.js';
import { relayCalls } from '../src/sync.js';
import { divisionFor } from '../src/divisioncalls.js';
import { phoneWatch } from '../src/phonewatch.js';

const NOW = new Date('2026-12-18T10:00:00Z');
const ev = (type, id, over = {}) => ({ type, uniqueid: id, caller_sip: '', caller_num: '+37061234567', destination_sip: '', destination_num: '',
  destination_name: '', date: '2026-12-18 09:59:00', ...over });
const ring = (id, ext, line) => ev('dial_ringing', id, { destination_sip: '1001*' + ext, destination_num: ext, destination_name: line });
const answer = (id, ext, line) => ev('dial_connected', id, { destination_sip: '1001*' + ext, destination_num: ext, destination_name: line, date: '2026-12-18 09:59:08' });
const hang = (id, ext, line) => ev('status_hangup', id, { destination_sip: '1001*' + ext, destination_num: ext, destination_name: line, date: '2026-12-18 10:01:00',
  extraParams: { holdtime: '8', talktime: '112' } });
const quiet = async (fn) => { const o = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = o; } };
const send = (db, e) => quiet(() => receivePhoneEvent(db, e, { mode: 'live', now: NOW }));
const div = (db, id) => db.prepare('SELECT division, queue, extension, line, answered, talk_sec, ended_at, source FROM division_calls WHERE call_id = ?').get(id);
const n = async (db, t) => Number((await db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).n);

test('a main-line call that rings a Training Centre extension is a TC call: answered, talk time, the line; nothing Academy', async () => {
  const db = await openDb(':memory:');
  await send(db, ev('join_queue', 't.1', { queue: '1001*Q-NOVIKONTAS' }));
  assert.equal(await div(db, 't.1'), undefined, 'the main line alone decides nothing yet');
  for (const e of [ring('t.1', '400', 'Sertifikacija'), answer('t.1', '400', 'Sertifikacija'), hang('t.1', '400', 'Sertifikacija')]) await send(db, e);
  const r = await div(db, 't.1');
  assert.equal(r.division, 'tc'); assert.equal(r.queue, '1001*Q-NOVIKONTAS'); assert.equal(r.extension, '400'); assert.equal(r.line, 'Sertifikacija');
  assert.equal(Number(r.answered), 1); assert.equal(Number(r.talk_sec), 112); assert.ok(r.ended_at); assert.equal(r.source, 'push');
  assert.equal(await n(db, 'call_events'), 0); assert.equal(await n(db, 'pbx_calls'), 0);
  assert.equal((await phoneWatch(db, { now: NOW })).push.lastAt, null, 'a TC call never feeds the Academy phone watch');
});

test('Energy is its own; a missed main-line call no college extension took is the main line\'s division; LT is kept out', async () => {
  const db = await openDb(':memory:');
  await send(db, ev('join_queue', 'e.1', { queue: '1001*Q-NOV_ENER_LV' }));
  for (const e of [ring('e.1', '500', 'Energy'), hang('e.1', '500', 'Energy')]) await send(db, e);
  assert.equal((await div(db, 'e.1')).division, 'energy');
  assert.equal(Number((await div(db, 'e.1')).answered), 0);
  await send(db, ev('join_queue', 'm.1', { queue: '1001*Q-NOVIKONTAS' }));
  await send(db, ev('missed', 'm.1', { queue: '1001*Q-NOVIKONTAS' }));
  assert.equal((await div(db, 'm.1')).division, 'tc');
  await send(db, ev('join_queue', 'l.1', { queue: '1001*Q-NOVIKONTAS_LT' }));
  for (const e of [ring('l.1', '777', 'LT'), hang('l.1', '777', 'LT')]) await send(db, e);
  assert.equal(await div(db, 'l.1'), undefined);
  assert.equal(await n(db, 'call_events'), 0);
});

test('a call the Academy takes is the Academy\'s alone, even after it rang a TC extension first', async () => {
  const db = await openDb(':memory:');
  await send(db, ev('join_queue', 'x.1', { queue: '1001*Q-NOVIKONTAS' }));
  await send(db, ring('x.1', '411', 'Registracija'));
  assert.equal((await div(db, 'x.1')).division, 'tc');
  for (const e of [ring('x.1', '202', 'Admission'), answer('x.1', '202', 'Admission'), hang('x.1', '202', 'Admission')]) await send(db, e);
  assert.equal(await div(db, 'x.1'), undefined);
  assert.equal((await db.prepare('SELECT queue FROM pbx_calls WHERE uniqueid = ?').get('x.1')).queue, '1001*Q-ADMISSION');
});

test('the relay (and the pull) keep TC and Energy calls apart: counted, never in pbx_calls, never on the phone watch', async () => {
  const db = await openDb(':memory:');
  const row = (id, queue, ext, over = {}) => ({ uniqueid: id, created_at: '2026-12-18 09:10:00', destination: 'incoming', queue, caller_num: '+37061234567',
    state: 'ANSWER', operator_name: 'x', destination_name: 'line', destination_num: ext, duration: '90', duration_talk: '70', ...over });
  const r = await quiet(() => relayCalls(db, { from: '2026-12-18T09:00:00Z', to: '2026-12-18T10:00:00Z', now: NOW, env: { CHANNEL_MODE_PHONE: 'live' }, calls: [
    row('p.1', '1001*Q-NOVIKONTAS', '467'), row('p.2', '1001*Q-NOV_ENER_LV', '500', { state: 'NO ANSWER', duration_talk: '0' }),
    row('p.3', '1001*Q-NOVIKONTAS_LT', '777'), row('p.4', '1001*Q-NOVIKONTAS', '206'),
  ] }));
  assert.deepEqual(r.division, { tc: 1, energy: 1 });
  assert.equal(r.kept, 1, 'only the Academy call');
  assert.equal((await div(db, 'p.1')).division, 'tc'); assert.equal((await div(db, 'p.1')).source, 'pull');
  assert.equal(Number((await div(db, 'p.2')).answered), 0);
  assert.equal(await div(db, 'p.3'), undefined);
  assert.equal(await n(db, 'pbx_calls'), 1);
});

test('the map is config, not code; every Academy reader reads only the Academy tables', () => {
  const src = fs.readFileSync(new URL('../src/divisioncalls.js', import.meta.url), 'utf8');
  assert.ok(!/Q-NOVIKONTAS|Q-NOV_ENER|'400'|'411'|'467'/.test(src.replace(/^\/\/.*$/gm, '')), 'no queue or extension in the code');
  assert.equal(divisionFor({ queue: '1001*Q-NOV_ENER_LV' }), 'energy');
  assert.equal(divisionFor({ queue: '1001*Q-NOVIKONTAS', extension: '400' }), 'tc');
  assert.equal(divisionFor({ queue: '1001*Q-NOVIKONTAS_LT', extension: '400' }), null, 'an unlisted queue decides alone: out');
  // only the phone pipeline may touch division_calls; nothing that draws the Academy reads it
  const dir = new URL('../src/', import.meta.url);
  const readers = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && fs.readFileSync(new URL(f, dir), 'utf8').replace(/\/\/.*$/gm, '').replace(/^--.*$/gm, '').includes('division_calls'));
  assert.deepEqual(readers.sort(), ['db.js', 'divisioncalls.js']);
});
