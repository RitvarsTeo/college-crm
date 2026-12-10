// PATCH 222, part 3 (HIS RULE 08.12.2026: training@ mail never reaches the Academy; his pick 10.12.2026 "Yes, build 222").
// Mail To training@ with edu@ only in Cc is the Training Centre's: set aside as "Not a prospective student" (Bring back
// stays). edu@ or info@ in To stays ours. No To line known = no ruling. Invented senders and mail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { receive, emailFilterWhy, otherDivisionWhy } from '../src/intake.js';
import { toAdapterShape } from '../lib/gmail.js';

const EDU = 'edu' + '@' + 'novikontas.org';
const INFO = 'info' + '@' + 'novikontas.org';
const TRAINING = 'training' + '@' + 'novikontas.org';
const SENDER = 'kapteinis.paraugs' + '@' + 'gmail.com';
const ASK = 'Hello, I would like to book STCW refresher courses for next month. Is there a place?';
let n = 0;
const mail = (db, toOnly, recipients) => receive(db, { channel: 'gmail', email: SENDER, name: 'Test Sender', body: ASK,
  externalId: 'd' + (++n), threadKey: 'gmail:d' + n, kind: 'email', filterWhy: emailFilterWhy(SENDER), studyRule: true,
  recipients, toOnly, joinOpenSender: true });
const row = (db, id) => db.prepare('SELECT state, archive_reason, archive_note, processed_by FROM inbound WHERE id = ?').get(id);

test('the rule: To training@ and edu@ not in To = another division; edu@ or info@ in To = ours; unknown To = no ruling', () => {
  assert.match(otherDivisionWhy([TRAINING]), /Another division's mail/);
  assert.match(otherDivisionWhy([TRAINING, 'someone@example.com']), /Another division's mail/);
  assert.equal(otherDivisionWhy([TRAINING, EDU]), null, 'edu@ in To too: ours');
  assert.equal(otherDivisionWhy([INFO, TRAINING]), null, 'info@ counts as ours (his pick 08.12)');
  assert.equal(otherDivisionWhy([EDU]), null);
  assert.equal(otherDivisionWhy(null), null);
  assert.equal(otherDivisionWhy([]), null, 'an empty To line is the hidden-copy rule\'s case, not this one');
});

test('To training@, edu@ in Cc: set aside as Not a prospective student, by the machine, with its reason', async () => {
  const db = await openDb(':memory:');
  const r = await mail(db, [TRAINING], [TRAINING, EDU]);
  const x = await row(db, r.id);
  assert.equal(x.state, 'filtered');
  assert.equal(x.archive_reason, 'Not a prospective student');
  assert.match(x.archive_note, /To training@, edu@ only in Cc/);
});

test('To edu@ with training@ in Cc: ours, the sorting decides as before', async () => {
  const db = await openDb(':memory:');
  const r = await mail(db, [EDU], [EDU, TRAINING]);
  assert.notEqual((await row(db, r.id)).archive_note || '', "Another division's mail: To training@, edu@ only in Cc");
});

test('the Gmail adapter gives the To line alone, lower case; no To header = null', () => {
  const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url');
  const msg = (headers) => ({ id: 'm1', threadId: 't1', internalDate: String(Date.now()), labelIds: ['INBOX'],
    payload: { headers: [{ name: 'From', value: `Test <${SENDER}>` }, { name: 'Subject', value: 'Courses' }, ...headers],
      parts: [{ mimeType: 'text/plain', body: { data: b64(ASK) } }] } });
  assert.deepEqual(toAdapterShape(msg([{ name: 'To', value: `Training <${TRAINING.toUpperCase()}>` }, { name: 'Cc', value: EDU }])).toOnly, [TRAINING]);
  assert.equal(toAdapterShape(msg([{ name: 'Cc', value: EDU }])).toOnly, null);
});
