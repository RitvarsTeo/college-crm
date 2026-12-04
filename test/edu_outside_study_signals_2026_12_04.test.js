// AN OUTSIDE PERSON WITH STUDY SIGNALS REACHES THE INBOX (patch 221, his pick 04.12.2026 "Fix it now"). 965 edu@ mails were set
// aside 01.10-30.11 although the suggester found study signals, mostly by the study reading alone ("Not about studying"), e.g. a
// sailor asking whether STCW certificates can be got online. Forward only. Invented senders and texts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { receive, emailFilterWhy, studySignalsFromOutside, emailStudyWhy } from '../src/intake.js';

const STCW = 'Good day. I am a sailor and I would like to know if it is possible to get all STCW certificates online.';
let n = 0;
// as the Gmail pull calls receive() for unlabelled edu@ mail (src/sync.js)
const mail = (db, email, body) => receive(db, { channel: 'gmail', email, name: 'Test Sender', body, externalId: 'm' + (++n), threadKey: 'gmail:t' + n,
  kind: 'email', filterWhy: emailFilterWhy(email), studyRule: true, attachTo: null, joinOpenSender: true });
const row = (db, id) => db.prepare('SELECT state, archive_note FROM inbound WHERE id = ?').get(id);

test('the case: before this patch the study reading alone set it aside', () => {
  assert.equal(emailStudyWhy(STCW), 'Not about studying');
});

test('an outside person (gmail.com) with study signals -> the Inbox, a normal card', async () => {
  const db = await openDb(':memory:');
  const r = await mail(db, 'sailor.test@gmail.com', STCW);
  const x = await row(db, r.id);
  assert.equal(x.state, 'new');
  assert.equal(x.archive_note, null);
  await db.close();
});

test('a google.com notification with the same words -> still set aside', async () => {
  const db = await openDb(':memory:');
  const r = await mail(db, 'workspace-team@google.com', STCW);
  assert.equal((await row(db, r.id)).state, 'filtered');
  await db.close();
});

test('a colleague @novikontas.org -> still set aside', async () => {
  const db = await openDb(':memory:');
  const r = await mail(db, 'colleague@novikontas.org', STCW);
  assert.equal((await row(db, r.id)).state, 'filtered');
  await db.close();
});

test('an outside person without study signals -> as today (set aside by the study reading)', async () => {
  const db = await openDb(':memory:');
  const r = await mail(db, 'someone.test@gmail.com', 'Hi, are you coming to the party on Friday? Bring snacks.');
  const x = await row(db, r.id);
  assert.equal(x.state, 'filtered');
  assert.equal(x.archive_note, 'Not about studying');
  await db.close();
});

test('only a plain "Not about studying" is overruled: a company or supplier email stays set aside', async () => {
  const db = await openDb(':memory:');
  const r = await mail(db, 'crewing@shipco-test.com', 'Please book the Basic Safety course for 6 crew members. Purchase order attached.');
  const x = await row(db, r.id);
  assert.equal(x.state, 'filtered');
  assert.match(x.archive_note, /^A company or supplier email, not about studying/);
  await db.close();
});

test('the other filters keep their say: an authority, an automatic sender', async () => {
  const db = await openDb(':memory:');
  assert.equal((await row(db, (await mail(db, 'office@pmlp.gov.lv', STCW)).id)).state, 'filtered', 'agency / authority');
  assert.equal((await row(db, (await mail(db, 'no-reply@example-school.lv', STCW)).id)).state, 'filtered', 'automatic sender');
  await db.close();
});

test('who counts: an outside person, with study signals in their OWN new text', () => {
  assert.equal(studySignalsFromOutside('a@gmail.com', STCW), true);
  assert.equal(studySignalsFromOutside('a@gmail.com', 'Hi, are you coming to the party on Friday?'), false);
  assert.equal(studySignalsFromOutside('a@novikontas.lv', STCW), false);
  assert.equal(studySignalsFromOutside('x@docs.google.com', STCW), false);
  assert.equal(studySignalsFromOutside('noreply@school.lv', STCW), false);
  assert.equal(studySignalsFromOutside('', STCW), false);
  assert.equal(studySignalsFromOutside('sales@shop.lv', 'Autumn offer\nOur new chairs are in stock'), false, 'a season word alone is no study signal');
  assert.equal(studySignalsFromOutside('sales@shop.lv', 'Re: delivery\nDelivered on Monday.\n\nOn Mon, 19 Oct 2026 at 10:00, Novikontas <edu@novikontas.org> wrote:\n> Novikontas cancellation policy<https://novikontas.org/course-cancel>'), false, 'study words only in our quoted reply do not count');
});
