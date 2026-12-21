// HIS RULE 21.12.2026 ("MAKE A SAFEGUARD"): a number not in our list still never lands on students. (1) a number held by 3 or
// more people or cards is no evidence and is never written onto a person; (2) a phone is read only from what the sender
// wrote, never from a signature or a quoted message; (3) a daily self-check counts shared numbers for the Admin bar and
// queues one email per number, counts only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { onePersonFor, findMatches } from '../src/identity.js';
import { receive, qualify } from '../src/intake.js';
import { ownWrittenText } from '../src/emailtext.js';
import { sharedNumbers, sharedNumbersCheck, sharedNumbersState } from '../src/sharednumbers.js';
import { queueSharedNumbers } from '../src/notify.js';

const AGENCY = '+371 29990000';   // a number nobody listed: an agency's line
const person = (db, id, phone) => db.prepare(`INSERT INTO people (id, name, email, phone, status, owner, created_at)
  VALUES (?,?,?,?,?,?,?)`).run(id, 'P ' + id, id + '@example.com', phone, 'Admitted', 'Admissions', '2026-12-01T00:00:00Z');
const quiet = async (fn) => { const l = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = l; } };
const mail = (db, n, body) => quiet(() => receive(db, { channel: 'email', externalId: 'm-' + n, receivedAt: '2026-12-21T08:0' + n + ':00Z',
  email: `sender${n}@example.com`, name: 'Sender ' + n, body }));

test('(1) a number 3 people hold is nobody: it never matches any of them', async () => {
  const db = await openDb(':memory:');
  for (const id of ['a', 'b', 'c']) await person(db, id, AGENCY);
  assert.equal((await findMatches(db, { phone: AGENCY })).length, 0);
  await person(db, 'd', '+37120000004');
  assert.equal((await onePersonFor(db, { phone: '20000004' })).id, 'd', 'a number one person holds still finds them');
});

test('(1) a number on one person and two other senders\' cards: the daily check makes it nobody\'s', async () => {
  const db = await openDb(':memory:');
  await person(db, 'a', AGENCY);
  await mail(db, 1, `Subject\nHello, call me on ${AGENCY} please.`);
  await mail(db, 2, `Subject\nGood day, my agent's number is ${AGENCY}.`);
  assert.equal((await onePersonFor(db, { phone: AGENCY })).id, 'a', 'before the check one person holds it');
  await sharedNumbersCheck(db, { now: new Date('2026-12-21T09:00:00Z') });
  assert.equal(await onePersonFor(db, { phone: AGENCY }), null);
});

test('(1) it is never written onto a person: the third holder does not get it', async () => {
  const db = await openDb(':memory:');
  await person(db, 'a', AGENCY); await person(db, 'b', AGENCY);
  const card = await mail(db, 3, `Subject\nHello, I want to study. My number ${AGENCY}`);
  const made = await qualify(db, card.id, { qualification: 'lead', createPerson: true, by: 'Test', nextAction: 'First call' });
  assert.equal((await db.prepare('SELECT phone FROM people WHERE id = ?').get(made.personId)).phone || null, null, 'not on the profile');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM field_values WHERE person_id = ? AND field = 'phone'").get(made.personId)).n, 0);
});

test('(1) one student\'s own number on their profile and their own cards is not shared', async () => {
  const db = await openDb(':memory:');
  for (const n of [4, 5, 6]) await quiet(() => receive(db, { channel: 'email', externalId: 'own-' + n, receivedAt: '2026-12-21T08:0' + n + ':00Z',
    email: 'same.student@example.com', name: 'Same', body: `Subject ${n}\nQuestion ${n}, my phone +371 20000007` }));
  assert.equal((await sharedNumbers(db)).length, 0);
});

test('(2) a phone in a signature or a quoted message is never the sender\'s', async () => {
  const signed = 'Subject\nCan I still apply?\n\nBest regards,\nJohn Smith\nAgency Ltd\nT: +371 29990000';
  assert.equal(ownWrittenText(signed).includes('2999'), false);
  const quoted = 'Subject\nYes, thank you.\n\nOn Mon, 21 Dec 2026 at 09:00, Somebody <x@example.com> wrote:\n> call +371 29990000';
  assert.equal(ownWrittenText(quoted).includes('2999'), false);
  const db = await openDb(':memory:');
  const card = await mail(db, 7, signed);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM field_values WHERE inbound_id = ? AND field = 'phone'").get(card.id)).n, 0);
  const own = await mail(db, 8, 'Subject\nPlease call me on +371 20000008.\n\nRegards,\nAnna');
  assert.equal((await db.prepare("SELECT value FROM field_values WHERE inbound_id = ? AND field = 'phone'").get(own.id)).value, '+37120000008', 'a number they wrote still counts');
});

test('(3) the daily self-check: ONE digest with counts, only when the set grew; 13 numbers never mean 13 emails', async () => {
  const db = await openDb(':memory:');
  const env = { ...process.env };
  const cfg = { on: true, to: ['x@example.org'] };
  for (let n = 0; n < 13; n++) for (const id of ['a', 'b', 'c']) await person(db, `${id}${n}`, '+371 2999' + String(1000 + n));
  const digests = () => db.prepare("SELECT subject, plain FROM notify_outbox WHERE event IN ('sharedNumbers', 'sharedNumber')").all();
  await queueSharedNumbers(db, { now: new Date('2026-12-21T09:00:00Z'), env, cfg });
  const st = await sharedNumbersState(db);
  assert.equal(st.numbers, 13); assert.equal(st.people, 39);
  assert.equal(await sharedNumbersCheck(db, { now: new Date('2026-12-21T15:00:00Z') }), null, 'not twice the same day');
  let rows = await digests();
  assert.equal(rows.length, 1, 'one email for 13 numbers');
  assert.match(rows[0].plain, /^13 shared numbers, 39 people, 0 Inbox cards/);
  assert.equal(/2999/.test(rows[0].plain), false, 'never a number');
  await queueSharedNumbers(db, { now: new Date('2026-12-22T09:00:00Z'), env, cfg });
  assert.equal((await digests()).length, 1, 'the next day, nothing new: no email');
  for (const id of ['a', 'b', 'c']) await person(db, id + 'new', '+371 29995555');
  await queueSharedNumbers(db, { now: new Date('2026-12-23T09:00:00Z'), env, cfg });
  rows = await digests();
  assert.equal(rows.length, 2, 'the set grew: one more digest');
  assert.match(rows[1].plain, /^14 shared numbers/);
});

test('(3) after release 280: the numbers it already mailed one by one are not mailed again', async () => {
  const db = await openDb(':memory:');
  for (const id of ['a', 'b', 'c']) await person(db, id, AGENCY);
  await db.prepare(`INSERT INTO notify_outbox (dedupe_key, event, to_list, subject, html, created_at, status) VALUES ('sharedNumber:29990000', 'sharedNumber', 'x@example.org', 's', 'h', '2026-12-21T14:30:00Z', 'sent')`).run();
  assert.equal(await queueSharedNumbers(db, { now: new Date('2026-12-22T09:00:00Z'), env: { ...process.env }, cfg: { on: true, to: ['x@example.org'] } }), 0);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM notify_outbox WHERE event = 'sharedNumbers'").get()).n, 0);
});
