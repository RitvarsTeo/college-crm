// THE TC / ENERGY CALLS PAGE, read side, and the Called back button (his picks 18.12.2026 "Calls in TC menu" and "yes, add a
// Called back button for TC"): src/tccalls.js over division_calls + division_call_marks.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { openDb } = await import('../src/db.js');
const { storeDivisionCall, forgetDivisionCall } = await import('../src/divisioncalls.js');
const { divisionCallStats, markCalledBack } = await import('../src/tccalls.js');
const NOW = new Date('2026-12-18T15:00:00Z');

async function seeded() {
  const db = await openDb(':memory:');
  const put = (o) => storeDivisionCall(db, { source: 'pull', at: NOW.toISOString(), ...o });
  await put({ callId: 'a1', division: 'tc', queue: 'q', extension: '400', line: 'Training', callerNum: '+37120000001', calledAt: '2026-12-15T08:00:00.000Z', answered: true, talkSec: 60, endedAt: '2026-12-15T08:01:20.000Z' });
  await put({ callId: 'a2', division: 'tc', queue: 'q', extension: '411', line: 'Training', callerNum: '+37120000002', calledAt: '2026-12-16T09:00:00.000Z', answered: true, talkSec: 30, endedAt: '2026-12-16T09:01:10.000Z' });
  await put({ callId: 'm1', division: 'tc', queue: 'q', extension: '400', line: 'Training', callerNum: '+37120000003', calledAt: '2026-12-17T10:00:00.000Z', answered: false });
  await put({ callId: 'e1', division: 'energy', queue: 'qe', extension: '500', line: 'Energy', callerNum: '+37120000004', calledAt: '2026-12-17T11:00:00.000Z', answered: false });
  await put({ callId: 'f1', division: 'energy', queue: 'qe', extension: '62444442', line: '', callerNum: '+37120000005', calledAt: '2026-12-17T12:00:00.000Z', answered: true, talkSec: 10, endedAt: '2026-12-17T12:00:30.000Z' });
  await db.prepare("INSERT INTO pbx_extensions (extension, person_name, set_by, set_at) VALUES ('400', 'Anna', 'admin', '2026-12-01T00:00:00Z')").run();
  return db;
}

test('the figures: calls, answered, time to answer (call length minus talk), who answered by extension, missed with the mark', async () => {
  const db = await seeded();
  const s = await divisionCallStats(db, { division: 'tc', now: NOW });
  assert.equal(s.total, 3); assert.equal(s.answered, 2);
  assert.equal(s.answerSec, 30, 'rings of 20 s and 40 s: the median of two is their middle');
  assert.deepEqual(s.byWho, [{ name: 'Anna', n: 1 }, { name: 'Training', n: 1 }], 'a person set on the extension, else the line name');
  assert.deepEqual(s.missed.map((m) => [m.id, m.calledBackAt]), [['m1', null]]);
  assert.equal(s.missedOpen, 1); assert.equal(s.marks, true);
  assert.equal(s.days.length, 3); assert.equal(s.hours.reduce((a, b) => a + b, 0), 3);
  const e = await divisionCallStats(db, { division: 'energy', now: NOW });
  assert.equal(e.total, 2, 'Energy sees only its own calls');
  assert.deepEqual(e.byWho, [{ name: 'Forwarded', n: 1 }], 'his pick 19.12: an outside number shows as Forwarded, never the number');
  assert.ok(!JSON.stringify(e.byWho).includes('62444442'));
  assert.equal(e.marks, true); assert.equal(e.missedOpen, 1, 'his pick 21.12 "Yes, Energy too": Energy has the Called back button');
  assert.equal(e.missed[0].calledBackAt, null); assert.equal(e.missed[0].callerNum, '+37120000004', 'his pick 21.12: the caller\'s number is shown');
  assert.deepEqual(s.days.map((d) => d.ringSec).filter((x) => x != null).sort(), [20, 40], 'time to answer per day');
  const last = await divisionCallStats(db, { division: 'tc', period: 'last', now: NOW });
  assert.equal(last.total, 0, 'nothing last month');
});

test('Called back: a missed TC or Energy call, once, with who and when; answered and unknown calls refused', async () => {
  const db = await seeded();
  const r = await markCalledBack(db, 'm1', { by: 'Anna', at: '2026-12-18T12:00:00Z' });
  assert.deepEqual(r, { ok: true, calledBackAt: '2026-12-18T12:00:00Z', calledBackBy: 'Anna' });
  const again = await markCalledBack(db, 'm1', { by: 'Bob' });
  assert.equal(again.already, true); assert.equal(again.calledBackBy, 'Anna', 'the first mark stands');
  assert.equal((await markCalledBack(db, 'a1', { by: 'Anna' })).error, 'this call was answered');
  assert.equal((await markCalledBack(db, 'e1', { by: '' })).calledBackBy, 'Energy', 'an Energy missed call takes the mark too');
  assert.equal((await markCalledBack(db, 'f1', { by: 'Anna' })).error, 'this call was answered');
  assert.equal((await markCalledBack(db, 'nope', { by: 'Anna' })).error, 'not found');
  const s = await divisionCallStats(db, { division: 'tc', now: NOW });
  assert.equal(s.missedOpen, 0); assert.equal(s.missed[0].calledBackBy, 'Anna');
});

test('a mark whose call is gone (the Academy took it later) simply does not show, and nothing breaks', async () => {
  const db = await seeded();
  await markCalledBack(db, 'm1', { by: 'Anna' });
  // the Academy lane's condition: its forgetDivisionCall DELETE runs un-caught in the pull/relay loops, so a marked call must still delete
  await assert.doesNotReject(forgetDivisionCall(db, 'm1'));
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM division_calls WHERE call_id = 'm1'").get()).n, 0, 'the call row is gone');
  const s = await divisionCallStats(db, { division: 'tc', now: NOW });
  assert.equal(s.total, 2); assert.equal(s.missed.length, 0); assert.equal(s.missedOpen, 0);
  assert.equal((await markCalledBack(db, 'm1', { by: 'Anna' })).error, 'not found');
});

test('the table is in the schema (row security switches on with the rest); the routes live under the Training Centre gate', () => {
  const db = fs.readFileSync(new URL('../src/db.js', import.meta.url), 'utf8');
  assert.match(db, /CREATE TABLE IF NOT EXISTS division_call_marks \(/);
  assert.ok([...db.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]).includes('division_call_marks'));
  assert.doesNotMatch(db.slice(db.indexOf('CREATE TABLE IF NOT EXISTS division_call_marks')).split(');')[0], /REFERENCES/, 'no foreign key');
  const srv = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(srv, /p === '\/api\/tc\/calls' && req\.method === 'GET'/);
  assert.match(srv, /\/\^\\\/api\\\/tc\\\/calls\\\/\[\^\/\]\+\\\/called-back\$\//);
  assert.match(srv, /markCalledBack\(db, callId, \{ by: await actorOf\(req, b\) \}\)/, 'who comes from the session, never the page');
});
