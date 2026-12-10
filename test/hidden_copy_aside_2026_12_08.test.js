// HIDDEN COPY = ASIDE (Ritvars 08.12.2026, his pick "Hidden copy = aside": "academy should have only prospective student talks
// in intake"). The case: inbound 8544, a mass course offer To one outside address with edu@ and training@ only as hidden
// copies (Bcc), sorted 'unclear', waiting in the Academy Inbox "Late 8 d". An edu@ email where edu@ is in neither To nor Cc
// is set aside by the machine as Not a prospective student; a person already in Intake is the exception. Invented senders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../src/db.js';
import { receive, emailFilterWhy, hiddenCopyWhy } from '../src/intake.js';
import { toAdapterShape } from '../lib/gmail.js';

const OFFER = 'Курсы целевого назначения\nЗдравствуйте! Предлагаем провести двухнедельные курсы по морской гидравлике.';
const STUDENT = 'Hello, I would like to apply for the Navigation programme in 2027. What documents do I need?';
let n = 0;
// as the Gmail pull calls receive() for unlabelled edu@ mail (src/sync.js)
const mail = (db, email, body, recipients, attachTo = null) => receive(db, { channel: 'gmail', email, name: 'Test Sender', body,
  externalId: 'h' + (++n), threadKey: 'gmail:h' + n, kind: 'email', filterWhy: emailFilterWhy(email), studyRule: true,
  recipients, attachTo, joinOpenSender: true });
const row = (db, id) => db.prepare('SELECT state, archive_reason, archive_note, processed_by, person_id FROM inbound WHERE id = ?').get(id);

test('the case 8544: To one outside address, edu@ only as a hidden copy -> set aside as Not a prospective student', async () => {
  const db = await openDb(':memory:');
  const r = await mail(db, 'courses.test@gmail.com', OFFER, ['someone@school-test.ru']);
  const x = await row(db, r.id);
  assert.equal(x.state, 'filtered');
  assert.equal(x.archive_reason, 'Not a prospective student');
  assert.equal(x.archive_note, 'A hidden copy: edu@ is not in To or Cc');
  assert.equal(x.processed_by, 'machine');
  await db.close();
});

test('no To at all (undisclosed recipients) -> a hidden copy too', async () => {
  const db = await openDb(':memory:');
  const r = await mail(db, 'courses.test@gmail.com', OFFER, []);
  assert.equal((await row(db, r.id)).archive_reason, 'Not a prospective student');
  await db.close();
});

test('a student writing To edu@ still arrives in the Inbox', async () => {
  const db = await openDb(':memory:');
  const r = await mail(db, 'student.test@gmail.com', STUDENT, ['edu@novikontas.org']);
  const x = await row(db, r.id);
  assert.equal(x.state, 'new');
  assert.equal(x.archive_reason, null);
  await db.close();
});

test('edu@ in Cc (any case) counts as addressed to us', async () => {
  const db = await openDb(':memory:');
  const r = await mail(db, 'student.test@gmail.com', STUDENT, ['training@novikontas.org', 'EDU@novikontas.org']);
  assert.equal((await row(db, r.id)).state, 'new');
  await db.close();
});

test('a person already in Intake is never set aside by it: the email lands on their profile', async () => {
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO people (id, name, email, status, created_at) VALUES ('p_known', 'Known Student', 'known.test@gmail.com', 'Contacted', '2026-12-01T10:00:00Z')`).run();
  const r = await mail(db, 'known.test@gmail.com', STUDENT, ['someone@school-test.ru'], 'p_known');
  assert.ok(r.attached, 'attached to the known person');
  await db.close();
});

test('recipients unknown (older shape, a simulation) -> no ruling, as before', () => {
  assert.equal(hiddenCopyWhy(null), null);
  assert.equal(hiddenCopyWhy(undefined), null);
  assert.equal(hiddenCopyWhy(['someone@x.test']), 'A hidden copy: edu@ is not in To or Cc');
});

test('the Gmail inbox shape carries To + Cc, lower case', () => {
  const msg = { id: 'x1', threadId: 't1', payload: { headers: [
    { name: 'From', value: 'Курсы <courses.test@gmail.com>' },
    { name: 'To', value: 'Someone <Someone@School-Test.ru>' },
    { name: 'Cc', value: 'edu@novikontas.org' },
  ] } };
  assert.deepEqual(toAdapterShape(msg).recipients, ['someone@school-test.ru', 'edu@novikontas.org']);
});

test('"undisclosed-recipients:;" = no address = a hidden copy; no To and no Cc header at all = unknown', () => {
  const head = (h) => ({ id: 'x2', threadId: 't2', payload: { headers: [{ name: 'From', value: 'a.test@gmail.com' }, ...h] } });
  assert.deepEqual(toAdapterShape(head([{ name: 'To', value: 'undisclosed-recipients:;' }])).recipients, []);
  assert.equal(toAdapterShape(head([])).recipients, null);
});

test('the Gmail pull passes the recipients to the edu@ email rule (source pin)', () => {
  const src = fs.readFileSync(new URL('../src/sync.js', import.meta.url), 'utf8');
  assert.match(src, /studyRule: true, listHeaders: shaped\.listHeaders \|\| null,\s*recipients: Array\.isArray\(shaped\.recipients\)/);
});

// his pick 08.12.2026 "Count info@ as ours": info@ forwards into edu@, so mail To info@ is addressed to us
test('a student writing To info@ still arrives in the Inbox (info@ counts as ours)', async () => {
  const db = await openDb(':memory:');
  const r = await mail(db, 'student.info@gmail.com', STUDENT, ['info@novikontas.org']);
  assert.notEqual((await row(db, r.id)).state, 'filtered');
  assert.equal(hiddenCopyWhy(['INFO@novikontas.org']), null);
  await db.close();
});
