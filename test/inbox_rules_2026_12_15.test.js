// THE INBOX, HIS PICK 15.12.2026 (letter D): a reaction is not an enquiry; an answered call is never late; a CV with nothing
// about studying goes aside; an address set aside as Spam before counts as marked. Invented people only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { receive, listInbound, archive, isReactionOnly, jobApplicationWhy, REACTION_WHY, JOB_APPLICATION_WHY } from '../src/intake.js';

test('a reaction (a heart, emoji only) on a chat channel is set aside; a word, a lead form or a contact stays', async () => {
  for (const t of ['❤', '👍', ' ❤️ ', '😀😀']) assert.equal(isReactionOnly(t), true, t);
  for (const t of ['hi', 'Sveiki', 'Привет', '5']) assert.equal(isReactionOnly(t), false, t);
  const db = await openDb(':memory:');
  const r = await receive(db, { channel: 'messenger', externalId: 'm1', handle: 'psid-1', body: '❤', source: 'provider' });
  assert.equal(r.filtered, true);
  assert.equal((await db.prepare('SELECT archive_note FROM inbound WHERE id = ?').get(r.id)).archive_note, REACTION_WHY);
  assert.equal((await receive(db, { channel: 'messenger', externalId: 'm2', handle: 'psid-2', body: 'Hello, NAV?', source: 'provider' })).filtered, false);
  assert.equal((await receive(db, { channel: 'gmail', externalId: 'm3', email: 'x@example.com', body: '❤', source: 'provider' })).filtered, false, 'email never meets it');
});

test('a CV or job application with nothing about studying goes aside; with a study signal it stays', () => {
  assert.equal(jobApplicationWhy('jobs.example@example.com', 'Hello, please find my CV attached for any vacancy.'), JOB_APPLICATION_WHY);
  assert.equal(jobApplicationWhy('stud.example@example.com', 'I want to study navigation, my CV and diploma are attached.'), null);
  assert.equal(jobApplicationWhy('x@example.com', 'When does the course start?'), null);
});

test('an answered phone call is an answer: never late, not waiting; a missed call stays late', async () => {
  const db = await openDb(':memory:');
  const a = await receive(db, { channel: 'phone', externalId: 'c1', phone: '+371 20001111', body: 'call', source: 'provider', receivedAt: '2026-12-01T08:00:00.000Z' });
  const b = await receive(db, { channel: 'phone', externalId: 'c2', phone: '+371 20002222', body: 'call', source: 'provider', receivedAt: '2026-12-01T08:00:00.000Z' });
  await db.prepare(`INSERT INTO pbx_calls (uniqueid, called_at, queue, picked_up, operator_name, inbound_id, inserted_at) VALUES ('u1', '2026-12-01T08:00:00.000Z', 'Q', 1, 'Laura', ?, '2026-12-01T08:00:00.000Z')`).run(a.id);
  await db.prepare(`INSERT INTO pbx_calls (uniqueid, called_at, queue, picked_up, operator_name, inbound_id, inserted_at) VALUES ('u2', '2026-12-01T08:00:00.000Z', 'Q', 0, NULL, ?, '2026-12-01T08:00:00.000Z')`).run(b.id);
  const rows = await listInbound(db, { state: 'new', now: '2026-12-15T08:00:00.000Z' });
  const ra = rows.find((r) => r.id === a.id), rb = rows.find((r) => r.id === b.id);
  assert.deepEqual([ra.answered && ra.answered.by, ra.aged], ['Laura', false]);
  assert.deepEqual([rb.answered, rb.aged], [null, true]);
});

test('an address set aside as Spam by a person counts as marked: its next email is set aside', async () => {
  const db = await openDb(':memory:');
  const a = await receive(db, { channel: 'gmail', externalId: 's1', email: 'offers@spam.example', body: 'I want to study navigation', source: 'provider' });
  await archive(db, a.id, { reason: 'Spam', by: 'Ieva' });
  await db.prepare('DELETE FROM contact_marks').run();   // as before marks existed (14.10.2026)
  const b = await receive(db, { channel: 'gmail', externalId: 's2', email: 'offers@spam.example', body: 'Programme NAV offer', source: 'provider' });
  assert.equal(b.filtered, true);
});
