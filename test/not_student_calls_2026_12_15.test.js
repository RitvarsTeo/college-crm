// CALLS FROM SOMEBODY SET ASIDE AS NOT A PROSPECTIVE STUDENT (his answer 15.12.2026: "the call should be logged, but its just
// a stat that it was not a student and it doesnt go into student call statistics"). Stored and logged, set aside by itself,
// counted as not a student, left out of every student call figure. Invented numbers only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../src/db.js';
import { receive, archive, isSetAsideAgainWhy } from '../src/intake.js';
import { storeCall } from '../src/sync.js';
import { callMetrics } from '../src/callmetrics.js';
import { contactStats } from '../src/contactstats.js';

const CFG = JSON.parse(fs.readFileSync(new URL('../config/prototype.json', import.meta.url), 'utf8'));
const Q = '1001*Q-ADMISSION';
const out = () => ({ seen: 0, logged: 0, inbox: 0, again: 0, filtered: 0, noNumber: 0, callBack: 0 });

test('a call from a number set aside as Not a prospective student is stored, goes aside, and is not a student call figure', async () => {
  const db = await openDb(':memory:');
  const first = await receive(db, { channel: 'phone', externalId: 'k0', phone: '+37126669901', body: 'call', source: 'provider', receivedAt: '2026-12-01T08:00:00.000Z' });
  await archive(db, first.id, { reason: 'Not a prospective student', by: 'Ieva', at: '2026-12-01T09:00:00.000Z' });
  const o = out();
  await storeCall(db, { uniqueid: 'k1', created_at: '2026-12-03T08:00:00.000Z', queue: Q, caller_num: '+37126669901', picked_up: true, operator_name: 'Laura' }, 'live', '2026-12-03T09:00:00.000Z', o);
  await storeCall(db, { uniqueid: 'k2', created_at: '2026-12-03T08:30:00.000Z', queue: Q, caller_num: '+37126669902', picked_up: true, operator_name: 'Laura' }, 'live', '2026-12-03T09:00:00.000Z', o);
  assert.equal(o.filtered, 1); assert.equal(o.inbox, 1);
  const stored = await db.prepare(`SELECT c.uniqueid, i.state, i.archive_reason, i.archive_note FROM pbx_calls c JOIN inbound i ON i.id = c.inbound_id WHERE c.uniqueid = 'k1'`).get();
  assert.equal(stored.state, 'filtered', 'stored and logged, set aside by the machine, not waiting in the Inbox');
  assert.equal(stored.archive_reason, 'Not a prospective student');
  assert.ok(isSetAsideAgainWhy(stored.archive_note));
  const M = await callMetrics(db, { now: new Date('2026-12-04T10:00:00Z') });
  assert.deepEqual([M.figures.calls, M.figures.answered, M.figures.missed, M.figures.notStudent], [1, 1, 0, 1]);
  const S = await contactStats(db, { side: 'academy', kind: 'calls', cfg: CFG });
  assert.equal(S.total, 1, 'the call-button stat counts the student call only');
});
