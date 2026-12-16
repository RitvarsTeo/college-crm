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
  const { ids, ...nums } = counts;
  assert.deepEqual(nums, { us: by('us'), student: by('student'), sis: by('sis'), open: 10, unknown: 1 });
  // every figure opens its list (16.12.2026): the ids behind each count are exactly the people the rule names
  const of = (v) => Object.keys(want).filter((k) => want[k] === v && k !== 'j').sort();
  assert.deepEqual([...ids.us].sort(), of('us'));
  assert.deepEqual([...ids.student].sort(), of('student'));
  assert.deepEqual([...ids.sis].sort(), of('sis'));
  assert.deepEqual(ids.unknown, ['i']);
});

test('Reports and the person page carry it; the counts are one row (no personal data in them)', async () => {
  const { report } = await import('../src/reports.js');
  const db = await openDb(':memory:');
  await person(db, 'a'); await theyWrote(db, 'a', T(6));
  const r = await report(db, {});
  assert.deepEqual(Object.keys(r.waiting).sort(), ['ids', 'open', 'sis', 'student', 'unknown', 'us']);
  assert.deepEqual(r.waiting.ids.us, ['a'], 'the people behind On us, for the click');
  assert.equal(r.waiting.us, 1);
});

// ------------------------------------------------------------------------------------------ surveys
import fs from 'node:fs';
import { logEvent, AUTOMATIC, MANUAL } from '../src/history.js';
import { queueSurvey, surveysFor, surveyReport, answerSurvey, surveyPage, hashToken, readAnswers, FOUND_CHOICES } from '../src/surveys.js';
import { sendDueSurveys, surveysSendOn } from '../src/surveysend.js';

const statusMove = (db, id, from, to, at = new Date().toISOString(), origin = MANUAL) => logEvent(db, { personId: id, kind: 'status', direction: 'note',
  at, origin, actor: 'Someone', subject: `Status: ${from} -> ${to}`, field: 'status', oldValue: from, newValue: to });

test('a move to Admitted or Not proceeding queues one invite by itself; other stages and repeats add nothing', async () => {
  const db = await openDb(':memory:');
  await person(db, 'a', 'Admitted'); await person(db, 'b', 'Not proceeding'); await person(db, 'c', 'Contacted');
  await statusMove(db, 'a', 'Application', 'Admitted', undefined, AUTOMATIC);
  await statusMove(db, 'a', 'Application', 'Admitted');
  await statusMove(db, 'b', 'Contacted', 'Not proceeding');
  await statusMove(db, 'c', 'New', 'Contacted');
  const rows = await db.prepare('SELECT person_id, kind, token_hash, sent_at FROM survey_invites ORDER BY id').all();
  assert.deepEqual(rows.map((r) => [r.person_id, r.kind, r.token_hash, r.sent_at]), [['a', 'admitted', null, null], ['b', 'not_proceeding', null, null]],
    'queued only: no token and no send until sending is switched on');
  assert.equal(await queueSurvey(db, 'a', 'Admitted'), false, 'one per person and kind');
  const shown = await surveysFor(db, 'a');
  assert.equal(shown.length, 1);
  assert.ok(!('token_hash' in shown[0]) && !JSON.stringify(shown).includes('hash'), 'the person page never carries the hash');
});

function fakeSender({ on = true } = {}) {
  const sent = [];
  return { sent, asked: 0,
    async state() { this.asked += 1; return { on }; },
    async token() { return { token: 'fake' }; },
    async send(m) { sent.push(Buffer.from(m.raw, 'base64url').toString('utf8')); return { ok: true, id: 'g' + sent.length }; } };
}

test('SENDING IS OFF by default and fails closed: no setting, or edu@ not connected, or no APP_ORIGIN = nothing sent or written', async () => {
  const db = await openDb(':memory:');
  await person(db, 'a', 'Admitted');
  await queueSurvey(db, 'a', 'Admitted');
  const before = JSON.stringify(await db.prepare('SELECT * FROM survey_invites').all());
  assert.equal(surveysSendOn({}), false);
  assert.equal(surveysSendOn({ SURVEYS_SEND: 'yes' }), false, 'only the word on');
  const s1 = fakeSender();
  assert.equal((await sendDueSurveys(db, { env: {}, sender: s1 })).off, true);
  assert.equal(s1.asked, 0, 'off: edu@ is not even asked');
  const s2 = fakeSender({ on: false });
  assert.equal((await sendDueSurveys(db, { env: { SURVEYS_SEND: 'on', APP_ORIGIN: 'https://intake.example.test' }, sender: s2 })).off, true);
  const s3 = fakeSender();
  assert.equal((await sendDueSurveys(db, { env: { SURVEYS_SEND: 'on' }, sender: s3 })).off, true, 'no APP_ORIGIN, no link');
  assert.equal(s2.sent.length + s3.sent.length, 0);
  assert.equal(JSON.stringify(await db.prepare('SELECT * FROM survey_invites').all()), before);
  // the daily run only calls it behind the switch
  const cron = fs.readFileSync(new URL('../api/cron/lead-answers.js', import.meta.url), 'utf8');
  assert.match(cron, /if \(surveysSendOn\(process\.env\)\) \{\s*try \{ result\.surveys = await sendDueSurveys\(db\); \}/);
});

test('switched on and connected: sent from edu@ with a link; only the SHA-256 of the token is stored; the link answers once', async () => {
  const db = await openDb(':memory:');
  await person(db, 'a', 'Admitted'); await person(db, 'b', 'Not proceeding'); await person(db, 'c', 'Contacted');
  await person(db, 'd', 'Admitted', { email: 'old@example.test' });
  const now = new Date();
  await queueSurvey(db, 'a', 'Admitted', now.toISOString());
  await queueSurvey(db, 'b', 'Not proceeding', now.toISOString());
  await queueSurvey(db, 'c', 'Admitted', now.toISOString());            // moved back since: never mailed
  await queueSurvey(db, 'd', 'Admitted', new Date(now.getTime() - 20 * 86400000).toISOString());   // an old move: never mailed
  const s = fakeSender();
  const r = await sendDueSurveys(db, { env: { SURVEYS_SEND: 'on', APP_ORIGIN: 'https://intake.example.test' }, sender: s, now });
  assert.deepEqual([r.sent, r.skipped, r.failed], [2, 1, 0]);
  const tokens = s.sent.map((raw) => {
    const body = Buffer.from(raw.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8');
    return /https:\/\/intake\.example\.test\/s\/([A-Za-z0-9_-]{43})/.exec(body)[1];
  });
  const rows = await db.prepare('SELECT person_id, kind, token_hash, sent_at, expires_at FROM survey_invites ORDER BY id').all();
  const stored = JSON.stringify(rows);
  for (const t of tokens) { assert.ok(!stored.includes(t), 'the token itself is never stored'); assert.ok(stored.includes(hashToken(t))); }
  assert.equal(Date.parse(rows[0].expires_at) - Date.parse(rows[0].sent_at), 30 * 86400000);
  const page = await surveyPage(db, tokens[0], { now: now.toISOString() });
  assert.equal(page.status, 200);
  assert.match(page.html, /How easy/);
  const done = await answerSurvey(db, tokens[0], new URLSearchParams({ slow: 'documents', ease: '3', found: 'Website' }), { now: now.toISOString() });
  assert.equal(done.status, 200);
  assert.equal((await answerSurvey(db, tokens[0], new URLSearchParams({ ease: '1' }), { now: now.toISOString() })).status, 404, 'one use');
  await answerSurvey(db, tokens[1], new URLSearchParams({ why: 'Chose a school nearer home' }), { now: now.toISOString() });
  const rep = await surveyReport(db);
  assert.deepEqual([rep.admitted.queued, rep.admitted.sent, rep.admitted.answered, rep.admitted.easeAvg], [2, 1, 1, 3]);
  assert.deepEqual(rep.admitted.found, [{ value: 'Website', count: 1 }]);
  assert.deepEqual(rep.reasons.map((x) => x.text), ['Chose a school nearer home']);
  assert.deepEqual(rep.slow.map((x) => x.text), ['documents']);
  assert.ok(!JSON.stringify(rep).includes('example.test'), 'the Reports block names nobody');
  // every figure opens its list (16.12.2026): ids only, one list per number shown
  assert.deepEqual(rep.ids['admitted:answered'], ['a']);
  assert.deepEqual(rep.ids['admitted:ease'], ['a']);
  assert.deepEqual(rep.ids['admitted:found:Website'], ['a']);
  assert.equal(rep.ids['admitted:queued'].length, rep.admitted.queued);
  assert.equal(rep.ids['not_proceeding:answered'].length, rep.notProceeding.answered);
  const shown = await surveysFor(db, 'a');
  assert.deepEqual(shown[0].answers, { slow: 'documents', ease: 3, found: 'Website' });
  const hist = await db.prepare("SELECT subject FROM events WHERE person_id = 'a' AND subject LIKE 'Survey%'").all();
  assert.deepEqual(hist.map((h) => h.subject), ['Survey sent from edu@']);
});

test('answers are checked: ease 1-5, how they found us from the channel list, text length', () => {
  assert.ok(FOUND_CHOICES().includes('Website') && FOUND_CHOICES().includes('Other'));
  const f = (o) => new URLSearchParams(o);
  assert.ok(readAnswers('admitted', f({ ease: '0' })).error);
  assert.ok(readAnswers('admitted', f({ ease: '5', found: 'Somewhere else' })).error);
  assert.ok(readAnswers('admitted', f({ ease: '5', slow: 'x'.repeat(2001) })).error);
  assert.ok(readAnswers('not_proceeding', f({ why: '   ' })).error);
  assert.deepEqual(readAnswers('admitted', f({ ease: '2' })).answers, { slow: '', ease: 2, found: null });
});
