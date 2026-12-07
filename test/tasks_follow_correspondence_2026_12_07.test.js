// TASKS FOLLOW THE CORRESPONDENCE (his rule 07.12.2026: "the tasks and levels should match the intake from the correspondance
// in emails!! ... make sure that the stages are automatically completed for the people in intake"). Our reply closes the
// question they asked before it; an answered call closes the question and the call-back; the SIS finishing somebody closes
// their open steps; our mail stored while the card waited joins the person. Each a History line by Intake, with Undo.
// Invented people and mail only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { recordSentMail, receive } from '../src/intake.js';
import { toSentShape } from '../lib/gmail.js';
import * as auto from '../src/mailauto.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
const SYNC = fs.readFileSync(path.join(ROOT, 'src', 'sync.js'), 'utf8');
const H = 3600000;
const ago = (h) => new Date(Date.now() - h * H).toISOString();
const OWN = 'edu' + '@' + 'novikontas.org';
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url');
const sent = (id, thread, at, to) => toSentShape({ id, threadId: thread, labelIds: ['SENT'], internalDate: String(Date.parse(at)),
  payload: { headers: [{ name: 'Date', value: new Date(at).toUTCString() }, { name: 'From', value: `Novikontas Academy <${OWN}>` },
    { name: 'To', value: to }, { name: 'Subject', value: 'Re: Studijas' }], parts: [{ mimeType: 'text/plain', body: { data: b64('Labdien! Atbilde.') } }] } });

async function withPerson(status = 'Contacted') {
  const db = await openDb(':memory:');
  await db.prepare("INSERT INTO people (id,name,email,phone,status,owner,created_at) VALUES ('p1','Ilze Piemēra','ilze.example@inbox.lv','+37120000001',?,'Admissions',?)").run(status, ago(500));
  return db;
}
const open = (db, pid = 'p1') => db.prepare('SELECT id, label FROM tasks WHERE person_id = ? AND done_at IS NULL ORDER BY id').all(pid);
const lines = (db, pid = 'p1') => db.prepare("SELECT id, subject, body, field, old_value FROM events WHERE person_id = ? AND actor = 'Intake' AND field IN ('task_closed','mail_linked') ORDER BY id").all(pid);

test('our email reply closes the question they asked before it, with a History line and Undo', async () => {
  const db = await withPerson();
  const r = await receive(db, { channel: 'gmail', externalId: 'in-1', threadKey: 'T1', receivedAt: ago(48), email: 'ilze.example@inbox.lv', name: 'Ilze',
    body: 'Kad sākas mācības?', attachTo: 'p1' });
  assert.equal(r.attached, true);
  assert.deepEqual((await open(db)).map((t) => t.label), ['Answer the question']);
  await recordSentMail(db, sent('s1', 'T1', ago(24), 'ilze.example@inbox.lv'));
  const left = await open(db);
  assert.ok(!left.some((t) => t.label === 'Answer the question'), 'the answered question is done');
  assert.deepEqual(left.map((t) => t.label), ['Follow up'], 'and the follow-up seven days after our reply is the next step');
  const [l] = await lines(db);
  assert.equal(l.subject, 'Done: Answer the question');
  assert.match(l.body, /^We replied by email \d\d\.\d\d - set by Intake$/);
  // Undo opens it again, once
  assert.deepEqual(await auto.undoIntake(db, 'p1', l.id, 'Ieva'), { ok: true });
  assert.ok((await open(db)).some((t) => t.label === 'Answer the question'));
  assert.match((await auto.undoIntake(db, 'p1', l.id, 'Ieva')).error, /changed since/);
  assert.match((await auto.undoIntake(db, 'p1', l.id, '')).error, /who/);
});

test('a question written AFTER our reply stays open', async () => {
  const db = await withPerson();
  await db.prepare("INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES ('p1','Answer the question',?, 'Admissions', ?)").run(ago(2), ago(2));
  assert.equal(await auto.closeAnswered(db, 'p1', { answeredAt: ago(10), how: 'We replied by email' }), 0);
  assert.equal((await open(db)).length, 1);
});

test('an answered call closes the question and the call-back from before it; a finished person too', async () => {
  const db = await withPerson('Admitted');
  for (const [label, h] of [['Answer the question', 30], ['Call back', 20], ['Follow up', 10]])
    await db.prepare("INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES ('p1',?,?,'Admissions',?)").run(label, ago(h), ago(h));
  const n = await auto.closeAnswered(db, 'p1', { answeredAt: ago(5), how: 'We spoke on the phone', labels: [auto.ANSWERED_LABEL, auto.CALL_BACK_LABEL] });
  assert.equal(n, 2);
  assert.deepEqual((await open(db)).map((t) => t.label), ['Follow up'], 'only the two answer steps');
  assert.match(SYNC, /if \(r\.picked_up\) \{[\s\S]{0,400}closeAnswered\(db, personId, \{ answeredAt: r\.created_at, how: 'We spoke on the phone', labels: \[ANSWERED_LABEL, CALL_BACK_LABEL\]/,
    'the PBX path calls it for an answered call');
});

test('the SIS finishing somebody closes their open steps (Admitted or Not proceeding)', async () => {
  const db = await withPerson('Application');
  for (const label of ['Answer the question', 'Follow up'])
    await db.prepare("INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES ('p1',?,?,'Admissions',?)").run(label, ago(30), ago(30));
  assert.equal(await auto.closeOnFinish(db, 'p1', 'Application'), 0, 'not finished: nothing');
  assert.equal(await auto.closeOnFinish(db, 'p1', 'Admitted', { by: 'SIS' }), 2);
  assert.equal((await open(db)).length, 0);
  const ls = await lines(db);
  assert.deepEqual(ls.map((l) => l.subject), ['Done: Answer the question', 'Done: Follow up']);
  assert.match(ls[0].body, /^The person is Admitted \(SIS\) - set by Intake$/);
  assert.match(SYNC, /await closeOnFinish\(db, personId, target, \{ by: 'SIS', at \}\);/, 'advanceTo calls it');
});

test('our reply stored while the card waited joins the person it became, with Undo', async () => {
  const db = await withPerson();
  await db.prepare(`INSERT INTO mail_sent (external_id, thread_key, sent_at, to_email, subject, person_id, inbound_id, stored_at, direction)
    VALUES ('m1','T7',?,'x@example.com','Re: Jautājums',NULL,42,?, 'out')`).run(ago(10), ago(10));
  assert.equal(await auto.linkThreadMail(db, 'p1', { inboundId: 42 }), 1);
  assert.equal((await db.prepare("SELECT person_id FROM mail_sent WHERE external_id = 'm1'").get()).person_id, 'p1');
  assert.equal(await auto.linkThreadMail(db, 'p1', { inboundId: 42 }), 0, 'once');
  const [l] = await lines(db);
  assert.equal(l.subject, 'Our email joined this person');
  assert.deepEqual(await auto.undoIntake(db, 'p1', l.id, 'Ieva'), { ok: true });
  assert.equal((await db.prepare("SELECT person_id FROM mail_sent WHERE external_id = 'm1'").get()).person_id, null);
});

test('the screen: Intake\'s lines read "set by Intake" with Undo; the route is behind sign-in like undo-stage', () => {
  assert.match(APP, /const byIntake = \(e\) => e && e\.actor === 'Intake' && e\.origin === 'automatic' && \(e\.field === 'task_closed' \|\| e\.field === 'mail_linked'\);/);
  assert.match(APP, /async function cUndoIntake\(pid, eventId\) \{\n  try \{ await post\(`\/api\/people\/\$\{encodeURIComponent\(pid\)\}\/undo-intake`/);
  const i = SERVER.indexOf("/undo-intake$/"), j = SERVER.indexOf("/undo-stage$/");
  assert.ok(i > 0 && j > 0 && Math.abs(i - j) < 1500, 'next to undo-stage, in the same signed-in block');
});
