// PATCH 222, part 4 (HIS RULE 08.12.2026 "answered with no write-back = set aside automatically as answered with
// information, not a lead, not a reject"; his pick 10.12.2026 "Yes, build 222"). A waiting email card edu@ answered, from
// nobody in Intake, with no word from them in seven days, is set aside by Intake as "Answered with information". If they
// write again in that conversation the card comes back to the Inbox with their message - no dead end. Invented mail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { receive, emailFilterWhy, asideAnsweredWithInfo, ANSWERED_INFO_REASON } from '../src/intake.js';

const D = 86400000;
const NOW = new Date('2026-12-10T08:00:00.000Z');
const ago = (days) => new Date(NOW.getTime() - days * D).toISOString();
const SENDER = 'jautatajs.paraugs' + '@' + 'gmail.com';

async function card(db, { thread, receivedDaysAgo, repliedDaysAgo, theirLaterDaysAgo = null, person = null }) {
  await db.prepare(`INSERT INTO inbound (channel, thread_key, external_id, received_at, surface_at, suggested, state, source, contact_email, body, first_reply_at, person_id)
    VALUES ('gmail', ?, ?, ?, ?, 'unclear', 'new', 'provider', ?, 'Cik maksā kopmītne?', ?, ?)`)
    .run(thread, 'x-' + thread, ago(receivedDaysAgo), ago(receivedDaysAgo), SENDER, repliedDaysAgo == null ? null : ago(repliedDaysAgo), person);
  const id = Number((await db.prepare('SELECT MAX(id) n FROM inbound').get()).n);
  await db.prepare(`INSERT INTO inbound_line (inbound_id, seq, channel, external_id, received_at, kind, body) VALUES (?,1,'gmail',?,?,'message','Cik maksā kopmītne?')`)
    .run(id, 'l1-' + thread, ago(receivedDaysAgo));
  if (theirLaterDaysAgo != null) {
    await db.prepare(`INSERT INTO inbound_line (inbound_id, seq, channel, external_id, received_at, kind, body) VALUES (?,2,'gmail',?,?,'message','Paldies, un kad sākas?')`)
      .run(id, 'l2-' + thread, ago(theirLaterDaysAgo));
  }
  return id;
}
const row = (db, id) => db.prepare('SELECT state, archive_reason, archive_note, processed_by FROM inbound WHERE id = ?').get(id);

test('answered 8 days ago, no word since: set aside by Intake as Answered with information; the others stay', async () => {
  const db = await openDb(':memory:');
  const quiet = await card(db, { thread: 'q', receivedDaysAgo: 9, repliedDaysAgo: 8 });
  const wroteBack = await card(db, { thread: 'w', receivedDaysAgo: 9, repliedDaysAgo: 8, theirLaterDaysAgo: 2 });
  const recent = await card(db, { thread: 'r', receivedDaysAgo: 4, repliedDaysAgo: 3 });
  const unanswered = await card(db, { thread: 'u', receivedDaysAgo: 9, repliedDaysAgo: null });
  await db.prepare(`INSERT INTO people (id, name, status, created_at) VALUES ('pk', 'Known Paraugs', 'Contacted', ?)`).run(ago(20));
  const known = await card(db, { thread: 'k', receivedDaysAgo: 9, repliedDaysAgo: 8, person: 'pk' });
  assert.deepEqual((await asideAnsweredWithInfo(db, { now: NOW, apply: false })).would, [quiet], 'the preview lists only the quiet one');
  assert.deepEqual(await asideAnsweredWithInfo(db, { now: NOW }), { setAside: 1 });
  const q = await row(db, quiet);
  assert.equal(q.state, 'filtered');
  assert.equal(q.archive_reason, ANSWERED_INFO_REASON);
  assert.equal(q.processed_by, 'machine');
  assert.match(q.archive_note, /^We answered \d\d\.\d\d; no answer from them in 7 days$/);
  const h = await db.prepare("SELECT action, actor, reason FROM inbound_history WHERE inbound_id = ?").get(quiet);
  assert.deepEqual({ ...h }, { action: 'set_aside', actor: 'Intake', reason: ANSWERED_INFO_REASON });
  for (const id of [wroteBack, recent, unanswered, known]) assert.equal((await row(db, id)).state, 'new', 'stays waiting: ' + id);
  assert.deepEqual(await asideAnsweredWithInfo(db, { now: NOW }), { setAside: 0 }, 'a second run changes nothing');
});

test('they write again in that conversation: the card comes back to the Inbox with their new message', async () => {
  const db = await openDb(':memory:');
  const quiet = await card(db, { thread: 'gmail:q2', receivedDaysAgo: 9, repliedDaysAgo: 8 });
  await asideAnsweredWithInfo(db, { now: NOW });
  assert.equal((await row(db, quiet)).state, 'filtered');
  const r = await receive(db, { channel: 'gmail', email: SENDER, name: 'Jautātājs', body: 'Labdien, vēl viens jautājums par dokumentiem.',
    externalId: 'again-1', threadKey: 'gmail:q2', kind: 'email', filterWhy: emailFilterWhy(SENDER), studyRule: true, recipients: null, toOnly: null });
  assert.equal(r.id, quiet, 'joined the same card');
  assert.equal((await row(db, quiet)).state, 'new', 'back in the Inbox');
  const back = await db.prepare("SELECT actor FROM inbound_history WHERE inbound_id = ? AND action = 'brought_back'").get(quiet);
  assert.equal(back.actor, 'Intake');
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM inbound_line WHERE inbound_id = ?').get(quiet)).n, 2, 'their new message is on it');
});
