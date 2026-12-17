// HIS PICKS F1-F7 (17.12.2026, after the overdue audit): steps close from real events, never by hand, each with Undo.
//   F1 an SIS submission closes the pre-application steps made before it; F4 a stage behind an unchanged SIS row is placed
//   again once a day; F2 a two-way email exchange closes a Follow up; F5 an outgoing call of 60 s+ closes the call steps;
//   F3 a card names another card with the same email or phone (nothing merges); F7 a ready follow-up when they are quiet.
// Made-up people, a fake SIS, a fake phone system.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../src/db.js';
import { syncSis, PRE_APPLICATION_STEPS } from '../src/sync.js';
import * as auto from '../src/mailauto.js';
import { receivePhoneEvent, OUT_MIN_TALK_SEC } from '../src/phoneevent.js';
import { followUpDraft, followUpText } from '../src/followupdraft.js';

const H = 3600000;
const ago = (h) => new Date(Date.now() - h * H).toISOString();
const ON = { SIS_API_TOKEN: 'test-sis-token-not-real-0000', CHANNEL_MODE_SIS: 'live' };
const app = (over = {}) => ({ reference: 'ref-1', applicationId: 'app-1', givenName: 'Paraugs', familyName: 'Studentiņš',
  email: 'paraugs@example.com', phone: null, programmeCode: 'NAV', status: 'submitted',
  registeredAt: ago(60), submittedAt: ago(48), changedAt: ago(47), ...over });
const sis = (apps) => async () => ({ ok: true, status: 200, json: async () => ({ applicants: apps, nextCursor: null }) });
async function person(db, { status = 'Follow-up', phone = null } = {}) {
  await db.prepare(`INSERT INTO people (id, name, email, phone, status, owner, created_at) VALUES ('p1','Paraugs Studentiņš','paraugs@example.com',?,?,'Admissions',?)`).run(phone, status, ago(500));
}
const step = (db, label, made, due = made) => db.prepare("INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES ('p1',?,?,'Admissions',?)").run(label, due, made);
const open = async (db) => (await db.prepare("SELECT label FROM tasks WHERE person_id = 'p1' AND done_at IS NULL ORDER BY id").all()).map((t) => t.label);
const closedBy = async (db) => (await db.prepare("SELECT outcome FROM tasks WHERE person_id = 'p1' AND done_at IS NOT NULL ORDER BY id").all()).map((t) => t.outcome);

// ------------------------------------------------------------------ F1 --
test('F1: they submit in the SIS, so the chase steps made before the submission close, each with an Intake History line', async () => {
  const db = await openDb(':memory:');
  await person(db);
  await step(db, 'Call and establish interest', ago(200));
  await step(db, 'Follow up', ago(100));
  await step(db, 'Follow up', ago(10));               // made after the submission on purpose: stays
  await step(db, 'Prepare the study contract', ago(200));   // not a pre-application step: stays
  await syncSis(db, { env: ON, fetchImpl: sis([app()]), light: true });
  assert.deepEqual(await open(db), ['Follow up', 'Prepare the study contract']);
  assert.deepEqual(await closedBy(db), ['Closed by Intake: The SIS says they applied', 'Closed by Intake: The SIS says they applied']);
  const ev = await db.prepare("SELECT id, subject, field FROM events WHERE person_id = 'p1' AND field = 'task_closed'").all();
  assert.equal(ev.length, 2);
  // Undo opens it again
  assert.deepEqual(await auto.undoIntake(db, 'p1', ev[0].id, 'Tester'), { ok: true });
  assert.equal((await open(db)).includes('Call and establish interest'), true);
});

test('F1: a registered or started SIS record closes nothing; the list of steps is the chase only', async () => {
  const db = await openDb(':memory:');
  await person(db);
  await step(db, 'Follow up', ago(200));
  await syncSis(db, { env: ON, fetchImpl: sis([app({ status: 'started', submittedAt: null })]), light: true });
  assert.equal((await open(db)).includes('Follow up'), true);
  assert.deepEqual(PRE_APPLICATION_STEPS.includes('Prepare the study contract'), false);
});

test('F1 catch-up: the daily full run closes chase steps already open for somebody the SIS holds as submitted', async () => {
  const db = await openDb(':memory:');
  await person(db, { status: 'Application' });
  await syncSis(db, { env: ON, fetchImpl: sis([app()]), light: true });
  await step(db, 'Follow up', ago(100));               // made before the submission, but after the row was placed
  await syncSis(db, { env: ON, fetchImpl: sis([]) });
  assert.deepEqual(await open(db), []);
});

// ------------------------------------------------------------------ F4 --
test('F4: the 5-minute poll moves the stage of a changed row; the daily run places a stage behind an unchanged row', async () => {
  const db = await openDb(':memory:');
  await person(db, { status: 'Contacted' });
  await syncSis(db, { env: ON, fetchImpl: sis([app()]), light: true });
  assert.equal((await db.prepare("SELECT status FROM people WHERE id = 'p1'").get()).status, 'Application', 'the light poll moves it');
  await db.prepare("UPDATE people SET status = 'Follow-up' WHERE id = 'p1'").run();   // somebody (or a failed run) put it back
  await syncSis(db, { env: ON, fetchImpl: sis([]), light: true });
  assert.equal((await db.prepare("SELECT status FROM people WHERE id = 'p1'").get()).status, 'Follow-up', 'no changed row, no move');
  const r = await syncSis(db, { env: ON, fetchImpl: sis([]) });
  assert.equal((await db.prepare("SELECT status FROM people WHERE id = 'p1'").get()).status, 'Application', 'the daily run follows the SIS');
  assert.equal(r.sisWins, 1);
});

// ------------------------------------------------------------------ F2 --
const mail = (db, at, { direction = 'out', id = 'm' + at, subject = 'Re' } = {}) => db.prepare(`INSERT INTO mail_sent (external_id, thread_key, sent_at,
  to_email, subject, person_id, stored_at, direction) VALUES (?,'T1',?,'x@example.com',?,'p1',?,?)`).run(id, at, subject, at, direction);

test('F2: they answer our email, so a Follow up made before our email is done', async () => {
  const db = await openDb(':memory:');
  await person(db);
  await step(db, 'Follow up', ago(100));
  await mail(db, ago(50));
  await auto.afterTheirAnswer(db, { personId: 'p1', at: ago(10), body: 'thanks' });
  assert.deepEqual(await closedBy(db), ['Closed by Intake: They answered our email']);
});

test('F2: we reply to their message, so a Follow up made before their message is done (and the next one is set)', async () => {
  const db = await openDb(':memory:');
  await person(db);
  await step(db, 'Follow up', ago(100));
  await mail(db, ago(30), { direction: 'in', id: 'their' });
  await auto.afterOurReply(db, { personId: 'p1', sentAt: ago(5) });
  assert.deepEqual(await closedBy(db), ['Closed by Intake: We wrote back and forth by email']);
  assert.deepEqual(await open(db), ['Follow up'], 'a fresh Follow up, 7 days after our email');
});

test('F2 catch-up: both our email and theirs after the Follow up was made close it; one side alone or a forward does not', async () => {
  const both = await openDb(':memory:');
  await person(both);
  await step(both, 'Follow up', ago(100));
  await mail(both, ago(50));
  await mail(both, ago(20), { direction: 'in', id: 'their' });
  assert.equal(await auto.catchUpFollowUps(both), 1);
  const oneSide = await openDb(':memory:');
  await person(oneSide);
  await step(oneSide, 'Follow up', ago(100));
  await mail(oneSide, ago(50));
  assert.equal(await auto.catchUpFollowUps(oneSide), 0);
  const fwd = await openDb(':memory:');
  await person(fwd);
  await step(fwd, 'Follow up', ago(100));
  await mail(fwd, ago(50), { subject: 'Fwd: their question' });
  await mail(fwd, ago(20), { direction: 'in', id: 'their' });
  assert.equal(await auto.catchUpFollowUps(fwd), 0, 'a forward to a colleague is not our email to them');
});

// ------------------------------------------------------------------ F5 --
const outCall = (over = {}) => ({ type: 'status_hangup', uniqueid: '1795422200.1642301', caller_sip: '1001*501', caller_num: '501',
  caller_name: 'Agente Paraudziņa', destination_sip: '', destination_num: '+37120000001', destination_name: '',
  date: new Date(Date.now() - 60000).toISOString().slice(0, 19).replace('T', ' '), extraParams: { talktime: 180 }, ...over });

test('F5: we called them and spoke 60 s or more, so their call steps made before the call close; a History line says so', async () => {
  const db = await openDb(':memory:');
  await person(db, { phone: '+371 20000001' });
  await step(db, 'Call back', ago(30));
  await step(db, 'Send the invoice', ago(30));          // not a call step
  const r = await receivePhoneEvent(db, outCall(), { mode: 'live' });
  assert.equal(r.outgoing, true);
  assert.deepEqual(await open(db), ['Send the invoice']);
  assert.deepEqual(await closedBy(db), ['Closed by Intake: We called them and spoke 3 min']);
  const line = await db.prepare("SELECT subject, direction, actor FROM events WHERE person_id = 'p1' AND kind = 'call'").get();
  assert.deepEqual({ ...line }, { subject: 'Call: we called them, spoke 3 min', direction: 'out', actor: 'Agente Paraudziņa' });
  assert.equal((await receivePhoneEvent(db, outCall(), { mode: 'live' })).duplicate, true, 'once per call');
  assert.equal(Number((await db.prepare('SELECT COUNT(*) n FROM call_events').get()).n), 0, 'pop-ups stay incoming only');
});

test('F5: a short call, the ringing of an outgoing call, or a number nobody has, closes nothing', async () => {
  const db = await openDb(':memory:');
  await person(db, { phone: '+371 20000001' });
  await step(db, 'Call back', ago(30));
  assert.match((await receivePhoneEvent(db, outCall({ extraParams: { talktime: OUT_MIN_TALK_SEC - 1 } }), { mode: 'live' })).ignored, /under 60 s/);
  assert.equal((await receivePhoneEvent(db, outCall({ type: 'dial_ringing' }), { mode: 'live' })).ignored, 'an outgoing call');
  assert.match((await receivePhoneEvent(db, outCall({ destination_num: '+37129999999' }), { mode: 'live' })).ignored, /nobody known/);
  assert.deepEqual(await open(db), ['Call back']);
});

// ------------------------------------------------------------------ F3 --
test('F3: the card names another card with the same email or phone; the add past the warning is written in History', () => {
  const SERVER = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const APP = fs.readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
  assert.match(SERVER, /p\.lookAlikes = /);
  assert.match(SERVER, /subject: 'Added as a different person'/);
  assert.match(APP, /function cLookAlike\(p\)/);
  assert.match(APP, /\$\{cStageSteps\(p\)\}\$\{cSisDocs\(p\)\}\$\{cLookAlike\(p\)\}/, 'under the stage steps (his pick: the steps on top)');
  assert.doesNotMatch(SERVER, /lookAlikes[\s\S]{0,400}(DELETE FROM people|UPDATE people SET)/, 'nothing merges');
});

// ------------------------------------------------------------------ F7 --
test('F7: the Follow up is due and they have been quiet since our email: a ready follow-up; not when they answered or it is not due', async () => {
  const db = await openDb(':memory:');
  await person(db);
  await step(db, 'Follow up', ago(24 * 7), ago(1));
  await mail(db, ago(24 * 7));
  const p = await db.prepare("SELECT * FROM people WHERE id = 'p1'").get();
  const d = await followUpDraft(db, p);
  assert.ok(d && d.taskId);
  assert.match(d.text, /^Hello Paraugs,\n\nI am following up on my email of \d\d\.\d\d\.\d{4}\. Do you have any questions I can help with\?\n\nNovikontas Academy Admissions$/);
  await mail(db, ago(2), { direction: 'in', id: 'their' });
  assert.equal(await followUpDraft(db, p), null, 'they answered');
  const later = await openDb(':memory:');
  await person(later);
  await step(later, 'Follow up', ago(24), ago(-48));
  await mail(later, ago(24));
  assert.equal(await followUpDraft(later, await later.prepare("SELECT * FROM people WHERE id = 'p1'").get()), null, 'not due yet');
  assert.match(followUpText({ name: '' }, ago(1)), /^Hello,\n/);
});

test('F7: sent from the card, the due Follow up is done by the sender', () => {
  const EDU = fs.readFileSync(new URL('../src/edusend.js', import.meta.url), 'utf8');
  const APP = fs.readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
  assert.match(EDU, /if \(followUp\) \{/);
  assert.match(APP, /followUp: t\.dataset\.followup === '1'/);
});
