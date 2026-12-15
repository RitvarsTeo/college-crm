// AGENT PHASE 0 (15.12.2026, College CRM/Agent/AGENT_CONCEPT.md): waiting on whom, and the two surveys. Invented names
// and addresses only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { waitingOn, waitingOnFor, waitingCounts } from '../src/waiting.js';

const T = (d) => `2026-12-${String(d).padStart(2, '0')}T10:00:00.000Z`;
const TODAY = '2026-12-15T00:00:00.000Z';

async function person(db, id, status = 'Contacted', extra = {}) {
  await db.prepare('INSERT INTO people (id, name, email, phone, status, created_at, first_channel) VALUES (?,?,?,?,?,?,?)')
    .run(id, extra.name || 'Example ' + id, extra.email || id + '@example.test', extra.phone || null, status, T(1), extra.first || 'website');
}
async function theyWrote(db, pid, at, kind = 'message') {
  const r = await db.prepare(`INSERT INTO inbound (channel, received_at, surface_at, suggested, state, person_id, body)
    VALUES ('website', ?, ?, 'warm', 'qualified', ?, 'hello')`).run(at, at, pid);
  await db.prepare(`INSERT INTO inbound_line (inbound_id, seq, channel, received_at, kind, body) VALUES (?, 1, 'website', ?, ?, 'hello')`)
    .run(Number(r.lastInsertRowid), at, kind);
}
async function weWrote(db, pid, at, subject = 'Re: your question') {
  await db.prepare(`INSERT INTO mail_sent (external_id, sent_at, subject, body, person_id, stored_at) VALUES (?,?,?,?,?,?)`)
    .run('m-' + pid + at, at, subject, 'answer', pid, at);
}

test('the rule: their newest message unanswered = us; overdue step = us; SIS submitted = sis; we wrote last = student', () => {
  assert.equal(waitingOn({ status: 'Contacted', theirs: T(10), ours: T(9) }), 'us');
  assert.equal(waitingOn({ status: 'Contacted', theirs: T(10), ours: null }), 'us');
  assert.equal(waitingOn({ status: 'Contacted', theirs: T(9), ours: T(10) }), 'student');
  assert.equal(waitingOn({ status: 'Contacted', theirs: T(9), ours: T(10), overdue: 1 }), 'us');
  assert.equal(waitingOn({ status: 'Application', theirs: null, ours: T(10), sis: 1 }), 'sis');
  assert.equal(waitingOn({ status: 'Application', theirs: T(11), ours: T(10), sis: 1 }), 'us', 'an unanswered message outranks the SIS');
  assert.equal(waitingOn({ status: 'New' }), null, 'nothing either way: not known');
  assert.equal(waitingOn({ status: 'Admitted', theirs: T(11) }), null, 'not open');
  assert.equal(waitingOn({ status: 'Not proceeding', theirs: T(11) }), null, 'not open');
});

test('from the data: messages, calls, emails, steps and the SIS; the person and the counts agree', async () => {
  const db = await openDb(':memory:');
  await person(db, 'a');            // wrote after our answer -> us
  await weWrote(db, 'a', T(5)); await theyWrote(db, 'a', T(6));
  await person(db, 'b');            // we answered last -> student
  await theyWrote(db, 'b', T(5)); await weWrote(db, 'b', T(6));
  await person(db, 'c');            // we answered, but a forward is not an answer -> us
  await theyWrote(db, 'c', T(5)); await weWrote(db, 'c', T(6), 'Fwd: their question');
  await person(db, 'd');            // a missed call after our email -> us
  await weWrote(db, 'd', T(5));
  await db.prepare(`INSERT INTO pbx_calls (uniqueid, called_at, queue, picked_up, person_id, inserted_at) VALUES ('u1', ?, 'q', 0, 'd', ?)`).run(T(7), T(7));
  await person(db, 'e');            // an answered call last -> student
  await theyWrote(db, 'e', T(5));
  await db.prepare(`INSERT INTO pbx_calls (uniqueid, called_at, queue, picked_up, person_id, inserted_at) VALUES ('u2', ?, 'q', 1, 'e', ?)`).run(T(7), T(7));
  await person(db, 'f');            // we wrote last but our step is overdue -> us
  await theyWrote(db, 'f', T(5)); await weWrote(db, 'f', T(6));
  await db.prepare(`INSERT INTO tasks (person_id, label, due_at, created_at) VALUES ('f', 'Follow up', ?, ?)`).run(T(10), T(6));
  await person(db, 'g', 'Application');   // the SIS says submitted -> sis
  await weWrote(db, 'g', T(6));
  await db.prepare(`INSERT INTO sis_applicants (reference, application_id, status, changed_at, synced_at, person_id) VALUES ('R1', 'A1', 'submitted', ?, ?, 'g')`).run(T(6), T(6));
  await person(db, 'h', 'Application');   // matriculated in the SIS: not waiting on the SIS -> student
  await weWrote(db, 'h', T(6));
  await db.prepare(`INSERT INTO sis_applicants (reference, application_id, status, changed_at, synced_at, person_id) VALUES ('R2', 'A2', 'matriculated', ?, ?, 'h')`).run(T(6), T(6));
  await person(db, 'i');            // nothing either way -> not known
  await person(db, 'j', 'Admitted'); await theyWrote(db, 'j', T(9));   // closed: not counted
  await person(db, 'k');            // a step somebody logged as a call counts as ours
  await theyWrote(db, 'k', T(5));
  await db.prepare(`INSERT INTO events (person_id, kind, direction, occurred_at, origin) VALUES ('k', 'call', 'note', ?, 'manual')`).run(T(6));

  const want = { a: 'us', b: 'student', c: 'us', d: 'us', e: 'student', f: 'us', g: 'sis', h: 'student', i: null, j: null, k: 'student' };
  for (const [id, w] of Object.entries(want)) assert.equal((await waitingOnFor(db, id, { today: TODAY })).waitingOn, w, id);
  const counts = await waitingCounts(db, { today: TODAY });
  const by = (v) => Object.values(want).filter((x, i) => x === v && Object.keys(want)[i] !== 'j').length;
  assert.deepEqual(counts, { us: by('us'), student: by('student'), sis: by('sis'), open: 10, unknown: 1 });
});

test('Reports and the person page carry it; the counts are one row (no personal data in them)', async () => {
  const { report } = await import('../src/reports.js');
  const db = await openDb(':memory:');
  await person(db, 'a'); await theyWrote(db, 'a', T(6));
  const r = await report(db, {});
  assert.deepEqual(Object.keys(r.waiting).sort(), ['open', 'sis', 'student', 'unknown', 'us']);
  assert.equal(r.waiting.us, 1);
});
