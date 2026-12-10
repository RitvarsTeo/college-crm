// MARINA 10.12.2026 ("why does it sometimes show who answered the call, and sometimes not?"), his pick "Show the line": an
// answered call with no person named reads "Answered on <extension>" - the extension from the call's own answered event -
// instead of a bare "Answered". With a person it stays "Answered by <person>"; no extension known stays "Answered". Read in
// the existing call queries (no new request). Invented calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { callsFor } from '../src/intake.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const fn = (name) => { const i = APP.indexOf(name); assert.ok(i >= 0, name); return APP.slice(i, APP.indexOf('\n}\n', i) + 2); };
const what = (() => {
  const ctx = { esc: (s) => String(s ?? '') };
  vm.runInNewContext(fn('function cCallLen(') + fn('function cCallWhat(') + '\nthis.w = cCallWhat;', ctx);
  return ctx.w;
})();

test('the call line: by a person, on an extension, or plain Answered', () => {
  assert.equal(what({ answered: true, operator: 'Laura', answeredOn: '23111114', talkSec: 125 }), 'Answered by Laura · 2:05');
  assert.equal(what({ answered: true, operator: null, answeredOn: '23111114', talkSec: 125 }), 'Answered on 23111114 · 2:05');
  assert.equal(what({ answered: true, operator: null, answeredOn: null, talkSec: null }), 'Answered');
  assert.equal(what({ answered: false, operator: null, answeredOn: null, durationSec: 25 }), 'Missed · rang 0:25');
});

test('callsFor reads the answering extension from the call\'s answered event, in the same query', async () => {
  const db = await openDb(':memory:');
  const at = '2026-12-10T09:46:18.000Z';
  const call = (id, op) => db.prepare(`INSERT INTO pbx_calls (uniqueid, called_at, queue, caller_num, picked_up, operator_name, inbound_id, inserted_at, talk_sec)
    VALUES (?, ?, 'q1', '+37100000000', 1, ?, 7, ?, 60)`).run(id, at, op, at);
  const ev = (id, event, ext) => db.prepare(`INSERT INTO call_events (call_id, event, at, extension, source, received_at)
    VALUES (?, ?, ?, ?, 'provider', ?)`).run(id, event, at, ext, at);
  await call('c-ext', null); await ev('c-ext', 'ringing', null); await ev('c-ext', 'answered', '23111114'); await ev('c-ext', 'ended', '23111114');
  await call('c-none', null);
  await call('c-op', 'Laura'); await ev('c-op', 'answered', '202');
  const got = Object.fromEntries((await callsFor(db, 7)).map((c) => [c.id, c]));
  assert.equal(got['c-ext'].answeredOn, '23111114');
  assert.equal(got['c-none'].answeredOn, null, 'no events: stays plain Answered');
  assert.equal(what(got['c-op']), 'Answered by Laura · 1:00', 'a person named wins');
  assert.equal(what(got['c-ext']), 'Answered on 23111114 · 1:00');
});

test('the Calls page passes the extension to the same line', () => {
  assert.match(APP, /cCallWhat\(\{ answered: c\.answered, operator: c\.operator, answeredOn: c\.answeredOn,/);
  const cm = fs.readFileSync(path.join(ROOT, 'src', 'callmetrics.js'), 'utf8');
  assert.match(cm, /answeredOn: r\.answered_ext \|\| null/);
});
