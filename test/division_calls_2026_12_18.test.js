// TRAINING CENTRE AND ENERGY CALLS (his pick 17.12.2026 "Calls in TC menu"): the other divisions' calls are kept in
// division_calls (src/divisioncalls.js), from the push, the pull and the office PC relay, by the config map
// (phoneRouting.divisionQueues / divisionExtensions). Never in call_events or pbx_calls, so never in the Academy Inbox,
// pop-ups, tasks, phone watch, figures or Reports. A queue in neither list (Q-NOVIKONTAS_LT) is kept out.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../src/db.js';
import { receivePhoneEvent } from '../src/phoneevent.js';
import { relayCalls, relayStart } from '../src/sync.js';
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
  const w = await phoneWatch(db, { now: NOW });
  assert.equal(w.push.academyAt, null, 'a TC call is never an Academy call event');
  assert.ok(w.push.lastAt, 'but it is a sign of life for the phone alarm (21.12.2026: TeleGroup is pushing)');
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
  // tccalls.js (18.12.2026): the Training Centre / Energy Calls page, behind the Training Centre gate (/api/tc/calls); no Academy view
  assert.deepEqual(readers.sort(), ['db.js', 'divisioncalls.js', 'tccalls.js']);
});

// THE ONE-OFF BACK-FILL (his yes 18.12.2026): the TC and Energy calls from 25.10, read once through the office PC relay.
test('the back-fill: claimed once; the relay starts from its cursor; an Academy row in it makes no task and no pbx_calls row; done for good', async () => {
  const db = await openDb(':memory:');
  const BF_NOW = new Date('2026-12-18T12:00:00Z');
  await db.prepare("INSERT INTO sync_state (name, value, ran_at) VALUES ('pbx_until', '2026-12-18T11:45:00Z', '2026-12-18T11:45:00Z')").run();
  const s1 = await relayStart(db, { now: BF_NOW, backfillFrom: '2026-10-25T00:00:00Z' });
  assert.equal(s1.from, '2026-10-25T00:00:00.000Z');
  assert.equal(s1.backfill.until, '2026-12-18T11:45:00.000Z', "up to where the bookmark stood: everything later is the normal relay's");
  const tasks0 = await n(db, 'tasks');
  const row = (id, queue, ext, at) => ({ uniqueid: id, created_at: at, destination: 'incoming', queue, caller_num: '+37061234567',
    state: 'ANSWER', operator_name: 'x', destination_name: 'line', destination_num: ext, duration: '90', duration_talk: '70' });
  const r = await quiet(() => relayCalls(db, { from: '2026-10-25T00:00:00Z', to: '2026-10-25T02:00:00Z', now: BF_NOW, env: { CHANNEL_MODE_PHONE: 'live' }, calls: [
    row('b.1', '1001*Q-NOVIKONTAS', '400', '2026-10-25 08:00:00'), row('b.2', '1001*Q-NOV_ENER_LV', '500', '2026-10-25 09:00:00'),
    row('b.3', '1001*Q-ADMISSION', '202', '2026-10-25 09:30:00'),
  ] }));
  assert.deepEqual(r.division, { tc: 1, energy: 1 });
  assert.equal(r.backfill.academySkipped, 1);
  assert.equal(await n(db, 'pbx_calls'), 0, 'an Academy row in the back-fill: no pbx_calls row');
  assert.equal(await n(db, 'tasks'), tasks0, 'and no task');
  assert.equal((await db.prepare("SELECT value FROM sync_state WHERE name = 'pbx_until'").get()).value, '2026-12-18T11:45:00Z', 'the bookmark untouched');
  assert.equal(await db.prepare("SELECT 1 FROM sync_state WHERE name = 'pbx_outage'").get(), undefined, 'no outage');
  const s2 = await relayStart(db, { now: BF_NOW, backfillFrom: '2026-10-01T00:00:00Z' });
  assert.equal(s2.from, '2026-10-25T02:00:00.000Z', 'from its cursor; a changed date later claims nothing new');
  // the post that crosses the end: rows before it skipped for the Academy, rows after it stored as always; then done
  await quiet(() => relayCalls(db, { from: '2026-12-18T10:00:00Z', to: '2026-12-18T12:00:00Z', now: BF_NOW, env: { CHANNEL_MODE_PHONE: 'live' }, calls: [
    row('b.4', '1001*Q-ADMISSION', '202', '2026-12-18 11:00:00'), row('b.5', '1001*Q-ADMISSION', '202', '2026-12-18 11:50:00'),
  ] }));
  assert.deepEqual((await db.prepare('SELECT uniqueid FROM pbx_calls ORDER BY uniqueid').all()).map((x) => x.uniqueid), ['b.5']);
  const s3 = await relayStart(db, { now: new Date('2026-12-18T12:15:00Z') });
  assert.equal(s3.backfill.done, true);
  assert.equal(s3.from, '2026-12-17T12:13:00.000Z', 'back to the normal start (the last 24 hours)');
});

// 18.12.2026, read from one day of the call list: the pull and the relay name queues by display name, the push by code.
test('the call list\'s own queue names: NOVIKONTAS = main line (TC unless a college extension), NOVIKONTAS ENERGY LV = Energy, ENERGY LT kept out', async () => {
  const db = await openDb(':memory:');
  const row = (id, queue, ext) => ({ uniqueid: id, created_at: '2026-12-18 09:10:00', destination: 'incoming', queue, caller_num: '+37061234567',
    state: 'ANSWER', operator_name: 'x', destination_name: 'line', destination_num: ext, duration: '90', duration_talk: '70' });
  const r = await quiet(() => relayCalls(db, { from: '2026-12-18T09:00:00Z', to: '2026-12-18T10:00:00Z', now: NOW, env: { CHANNEL_MODE_PHONE: 'live' }, backfillRun: 99, calls: [
    row('n.1', 'NOVIKONTAS', '411'), row('n.2', 'NOVIKONTAS', ''), row('n.3', 'NOVIKONTAS ENERGY LV', '37120000000'),
    row('n.4', 'NOVIKONTAS ENERGY LT', '503'), row('n.5', 'NOVIKONTAS', '206'),
  ] }));
  assert.deepEqual(r.division, { tc: 2, energy: 1 });
  assert.equal(await div(db, 'n.4'), undefined);
  assert.equal((await db.prepare('SELECT queue FROM pbx_calls WHERE uniqueid = ?').get('n.5')).queue, '1001*Q-COORDINATORS', 'the main line ringing a college extension stays the Academy\'s');
});

test('a new back-fill run (config divisionBackfillRun) claims its own row once; the old one is left as it was', async () => {
  const db = await openDb(':memory:');
  const T = new Date('2026-12-18T15:00:00Z');
  await db.prepare("INSERT INTO sync_state (name, value, ran_at) VALUES ('pbx_until', '2026-12-18T14:45:00Z', '2026-12-18T14:45:00Z')").run();
  await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES ('pbx_backfill', '2026-12-18T14:15:00Z', '2026-12-18T14:20:00Z', ?)`)
    .run(JSON.stringify({ from: '2026-10-25T00:00:00Z', until: '2026-12-18T14:15:00Z', done: true, calls: { tc: 64 } }));
  assert.equal((await relayStart(db, { now: T, backfillFrom: '2026-10-25T00:00:00Z', backfillRun: 1 })).backfill.done, true, 'run 1 is done');
  const s2 = await relayStart(db, { now: T, backfillFrom: '2026-10-25T00:00:00Z', backfillRun: 2 });
  assert.equal(s2.from, '2026-10-25T00:00:00.000Z'); assert.equal(s2.backfill.done, false);
  assert.ok(await db.prepare("SELECT 1 FROM sync_state WHERE name = 'pbx_backfill_2'").get());
  assert.match((await db.prepare("SELECT detail FROM sync_state WHERE name = 'pbx_backfill'").get()).detail, /"tc":64/);
});

// HIS PICK 19.12.2026 "Energy (Recommended)": who answered decides. A main-line call answered on 412 / 413 is Energy.
test('answered on an Energy extension = Energy: on the push (rang TC first, answered on 412) and on the call list (re-tags a stored row)', async () => {
  const db = await openDb(':memory:');
  await send(db, ev('join_queue', 'g.1', { queue: '1001*Q-NOVIKONTAS' }));
  await send(db, ring('g.1', '400', 'Sertifikacija'));
  assert.equal((await div(db, 'g.1')).division, 'tc');
  await send(db, answer('g.1', '412', 'Energy LV'));
  assert.equal((await div(db, 'g.1')).division, 'energy', 'who answered wins over the first extension rung');
  await send(db, hang('g.1', '412', 'Energy LV'));
  assert.equal((await div(db, 'g.1')).division, 'energy', 'a later unanswered event never turns it back');
  // a row stored as TC under the old map is re-tagged when the call list brings it again
  await db.prepare(`INSERT INTO division_calls (call_id, division, queue, extension, called_at, answered, source, updated_at)
    VALUES ('g.2', 'tc', 'NOVIKONTAS', '413', '2026-11-01T09:00:00Z', 1, 'pull', '2026-12-18T14:00:00Z')`).run();
  const r = await quiet(() => relayCalls(db, { from: '2026-11-01T08:00:00Z', to: '2026-11-01T10:00:00Z', now: NOW, env: { CHANNEL_MODE_PHONE: 'live' }, backfillRun: 99, calls: [
    { uniqueid: 'g.2', created_at: '2026-11-01 09:00:00', destination: 'incoming', queue: 'NOVIKONTAS', caller_num: '+37061234567', state: 'ANSWER',
      operator_name: 'x', destination_name: 'Energy LV 2', destination_num: '413', duration: '90', duration_talk: '70' },
  ] }));
  assert.deepEqual(r.division, { energy: 1 });
  assert.equal((await div(db, 'g.2')).division, 'energy');
  assert.equal(divisionFor({ queue: 'NOVIKONTAS', extension: '412' }), 'energy');
  assert.equal(divisionFor({ queue: 'NOVIKONTAS', extension: '400' }), 'tc');
});
