// CALLS AND EMAILS, WHO ANSWERED (his pick 6A, 07.12.2026; src/contactstats.js). Button x answered-by counts with the meant-for
// people from config, the period = the data's first and last day, emails per side, and no TC figures without the TC area.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './security_helpers.js';
const { openDb } = await import('../src/db.js');
const { contactStats, canonName } = await import('../src/contactstats.js');
const { areaAllows, areaOfApi } = await import('../src/areas.js');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');

const call = (db, id, at, queue, picked, op) => db.prepare(`INSERT INTO pbx_calls (uniqueid, called_at, queue, caller_num, picked_up, operator_name, inserted_at)
  VALUES (?,?,?,?,?,?,?)`).run(id, at, queue, '+3712000' + id.replace(/\D/g, '').padStart(4, '0'), picked, op, at);
const Q1 = '1001*Q-ADMISSION', Q2 = '1001*Q-COORDINATORS', Q3 = '1001*Q-OTHER';

test('config: each button says who it is meant for, and Tetjana is Tetiana', () => {
  assert.deepEqual(CFG.callButtons.map((b) => [b.button, b.meantFor]), [[1, ['Ieva']], [2, ['Laura']], [3, ['Arina', 'Tetiana']]]);
  assert.equal(canonName('Tetjana Maksimoviča', CFG), 'Tetiana');
  assert.equal(canonName('Ieva Gudaneca', CFG), 'Ieva');
  assert.equal(canonName('Student communication line', CFG), 'Student communication line');
  assert.equal(canonName(null, CFG), 'No name');
});

test('calls: one row per button, all calls counted, answered by biggest first (a forward counts for who picked up), period = first to last day', async () => {
  const db = await openDb(':memory:');
  await call(db, 'c1', '2026-10-05T08:00:00Z', Q1, 1, 'Tetjana Maksimoviča');
  await call(db, 'c2', '2026-10-06T08:00:00Z', Q1, 1, 'Tetjana Maksimoviča');
  await call(db, 'c3', '2026-10-07T08:00:00Z', Q1, 1, 'Ieva Gudaneca');
  await call(db, 'c4', '2026-10-08T08:00:00Z', Q1, 0, null);                // missed: counted, nobody answered it
  await call(db, 'c5', '2026-11-25T08:00:00Z', Q2, 1, 'Student communication line');
  await call(db, 'c6', '2026-12-07T08:00:00Z', Q3, 1, null);                // answered, no name sent
  const S = await contactStats(db, { side: 'academy', kind: 'calls', cfg: CFG });
  assert.equal(S.from, '2026-10-05'); assert.equal(S.to, '2026-12-07'); assert.equal(S.total, 6);
  const [b1, b2, b3] = S.rows;
  assert.equal(b1.label, '1 Admissions'); assert.equal(b1.count, 4); assert.deepEqual(b1.meantFor, ['Ieva']);
  assert.deepEqual(b1.answeredBy, [{ name: 'Tetiana', n: 2 }, { name: 'Ieva', n: 1 }]);
  assert.deepEqual(b2.answeredBy, [{ name: 'Student communication line', n: 1 }]);
  assert.deepEqual(b3.answeredBy, [{ name: 'No name', n: 1 }]); assert.deepEqual(b3.meantFor, ['Arina', 'Tetiana']);
  assert.equal(b1.items[0].at, '2026-10-08T08:00:00Z', 'newest first'); assert.equal(b1.items[0].answered, false);
  assert.ok(!JSON.stringify(S).includes('+3712000'), 'never a caller number');
  // a chosen period: the shown period is the data's own first and last day inside it
  const P = await contactStats(db, { side: 'academy', kind: 'calls', from: '2026-10-06', to: '2026-11-30', cfg: CFG });
  assert.equal(P.from, '2026-10-06'); assert.equal(P.to, '2026-11-25'); assert.equal(P.total, 4);
  // no gap line (the owner 07.12.2026: drop it)
  assert.ok(!('gap' in S) && !/No calls arrived/.test(APP));
  // the Training Centre has no calls in Intake
  const T = await contactStats(db, { side: 'tc', kind: 'calls', cfg: CFG });
  assert.equal(T.total, 0); assert.equal(T.from, null);
});

test('emails: Academy = edu@ Inbox email rows answered by our first reply; TC = training@ by B2B / B2C', async () => {
  const db = await openDb(':memory:');
  const inb = (id, at, thread, state = 'new', email = 'student@example.com') => db.prepare(`INSERT INTO inbound (id, channel, thread_key, received_at, surface_at, contact_email, suggested, state)
    VALUES (?,?,?,?,?,?,?,?)`).run(id, 'gmail', thread, at, at, email, 'raw', state);
  await inb(1, '2026-11-02T08:00:00Z', 't1');
  await inb(2, '2026-11-03T08:00:00Z', 't2');
  await inb(3, '2026-11-04T08:00:00Z', 't3');
  await inb(4, '2026-11-05T08:00:00Z', 't4', 'filtered');                   // junk filter: not an email to answer
  const sent = (thread, at, name) => db.prepare(`INSERT INTO mail_sent (external_id, thread_key, sent_at, from_name, stored_at) VALUES (?,?,?,?,?)`)
    .run('m' + thread + at, thread, at, name, at);
  await sent('t1', '2026-11-02T09:00:00Z', 'Ieva Gudaneca');
  await sent('t2', '2026-11-03T09:00:00Z', null);                          // no name on From: edu@
  await sent('t2', '2026-11-03T10:00:00Z', 'Marina');                      // a later reply in the same thread does not count again
  const A = await contactStats(db, { side: 'academy', kind: 'emails', cfg: CFG });
  assert.equal(A.from, '2026-11-02'); assert.equal(A.to, '2026-11-04');
  assert.equal(A.rows.length, 1); assert.equal(A.rows[0].label, 'edu@'); assert.equal(A.rows[0].count, 3);
  assert.deepEqual(A.rows[0].answeredBy, [{ name: 'edu@', n: 1 }, { name: 'Ieva', n: 1 }]);

  const tc = (id, thread, dir, at, name = null) => db.prepare(`INSERT INTO tc_mail (message_id, thread_id, direction, from_name, at, received_at) VALUES (?,?,?,?,?,?)`)
    .run(id, thread, dir, name, at, at);
  await tc('a', 'x1', 'in', '2026-11-10T08:00:00Z'); await tc('b', 'x1', 'out', '2026-11-10T09:00:00Z', 'Oksana');
  await tc('c', 'x2', 'in', '2026-11-11T08:00:00Z'); await tc('d', 'x2', 'out', '2026-11-11T09:00:00Z');
  await tc('e', 'x3', 'in', '2026-11-12T08:00:00Z');
  await db.prepare(`INSERT INTO tc_mail_auto (thread_id, segment, rule, at) VALUES ('x1','b2b','contact','2026-11-10T09:00:00Z')`).run();
  await db.prepare(`INSERT INTO tc_mail_auto (thread_id, segment, rule, at) VALUES ('x2','b2c','mailbox','2026-11-11T09:00:00Z')`).run();
  const T = await contactStats(db, { side: 'tc', kind: 'emails', cfg: CFG });
  assert.equal(T.from, '2026-11-10'); assert.equal(T.to, '2026-11-12'); assert.equal(T.total, 3);
  assert.deepEqual(T.rows.map((r) => [r.label, r.count, r.answeredBy]), [
    ['B2B', 1, [{ name: 'Oksana', n: 1 }]], ['B2C', 1, [{ name: 'training@', n: 1 }]], ['Other', 1, []]]);
});

test('area access: TC figures only on a /api/tc/ path, which needs the TC area; the route is inside the gate', () => {
  assert.equal(areaOfApi('/api/tc/contact-stats'), 'tc');
  assert.equal(areaOfApi('/api/calls/stats'), 'academy');
  assert.equal(areaAllows({ areas: ['academy'] }, '/api/tc/contact-stats'), false, 'no TC area, no TC figures');
  assert.equal(areaAllows({ areas: ['academy', 'tc'] }, '/api/tc/contact-stats'), true);
  assert.equal(areaAllows({ areas: ['tc'] }, '/api/calls/stats'), false);
  assert.ok(SERVER.indexOf("p === '/api/tc/contact-stats'") > SERVER.indexOf('areas.areaAllows(await currentUser(req), p)'), 'after the area gate');
  assert.ok(/side: p === '\/api\/calls\/stats' \? 'academy' : 'tc'/.test(SERVER), 'the side comes from the path, never from the query');
});

test('the page: two switches, the period once, Meant for next to Answered by, TC switch only with the TC area, escaped', () => {
  assert.ok(APP.includes("['calls', 'Calls'], ['emails', 'Emails']"));
  assert.ok(APP.includes("cAreas().includes('tc') ? [['tc', 'Training Centre']]"));
  assert.ok(APP.includes('<th>Meant for</th>') && APP.includes('<th>Answered by</th>'));
  assert.ok(APP.includes("cCsDate(S.from))} - ${esc(cCsDate(S.to))}"));
});

test('calls start on the first real day (callStatsFrom 05.10.2026) and Marina Prokopenko reads Marina', async () => {
  assert.equal(CFG.callStatsFrom, '2026-10-05');
  assert.equal(canonName('Marina Prokopenko', CFG), 'Marina');
  const db = await openDb(':memory:');
  await call(db, 'e1', '2026-09-30T08:00:00Z', Q1, 1, 'Ieva Gudaneca');      // a setup call before the line went live
  await call(db, 'e2', '2026-10-05T08:00:00Z', Q1, 1, 'Marina Prokopenko');
  const S = await contactStats(db, { side: 'academy', kind: 'calls', cfg: CFG });
  assert.equal(S.from, '2026-10-05'); assert.equal(S.total, 1);
  assert.deepEqual(S.rows[0].answeredBy, [{ name: 'Marina', n: 1 }]);
});

test('the Calls page never shows "No calls yet" beside the table (MASTER 07.12.2026): empty = the table says "No calls." itself', () => {
  assert.ok(!/No calls yet/.test(APP));
  assert.match(APP, /No \$\{calls \? 'calls' : 'emails'\}\./);
});
