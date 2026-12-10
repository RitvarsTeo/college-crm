// HIS PICK 10.12.2026 "Study check first (Recommended)": a hidden copy (edu@ in BCC) whose sender's own text shows study
// signals (patch 221's check) stays in the Academy Inbox - a student writing to several schools at once. A hidden copy
// without study signals (a mass course offer) is still set aside as Not a prospective student. Invented senders.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { receive, emailFilterWhy } from '../src/intake.js';

const at = (local, domain) => local + '@' + domain;
const STUDENT_TEXT = 'Hello, I would like to apply for the Navigation programme in 2027. What documents do I need?';
const OFFER_RU = 'Курсы целевого назначения\nЗдравствуйте! Предлагаем провести двухнедельные курсы по морской гидравлике.';
const OFFER_EN = 'Dear partners, we offer hydraulic systems training for your crews at special prices. Contact our sales team.';
let n = 0;
const mail = (db, email, body, recipients) => receive(db, { channel: 'gmail', email, name: 'Test Sender', body,
  externalId: 'b' + (++n), threadKey: 'gmail:b' + n, kind: 'email', filterWhy: emailFilterWhy(email), studyRule: true,
  recipients, joinOpenSender: true });
const row = (db, id) => db.prepare('SELECT state, archive_reason FROM inbound WHERE id = ?').get(id);

test('a student writing To themselves with edu@ in BCC, asking about a programme, arrives in the Inbox', async () => {
  const db = await openDb(':memory:');
  const me = at('student.bcc.test', 'gmail.com');
  const r = await mail(db, me, STUDENT_TEXT, [me]);
  const x = await row(db, r.id);
  assert.equal(x.state, 'new');
  assert.equal(x.archive_reason, null);
  await db.close();
});

test('a BCC mass course offer (the 8544 type, Russian and English) is still set aside as Not a prospective student', async () => {
  const db = await openDb(':memory:');
  for (const body of [OFFER_RU, OFFER_EN]) {
    const r = await mail(db, at('courses.offer.test', 'gmail.com'), body, [at('someone', 'school-test.ru')]);
    const x = await row(db, r.id);
    assert.equal(x.state, 'filtered', body.slice(0, 20));
    assert.equal(x.archive_reason, 'Not a prospective student');
  }
  await db.close();
});

test('a hidden copy needs a programme, study intent or education background: an Indian-style enquiry passes, a price question alone does not', async () => {
  const db = await openDb(':memory:');
  const enquiry = await mail(db, at('cadet.enquiry.test', 'gmail.com'),
    'Dear Sir, I am interested in your Marine Engineering course. My CDC and passport attached. Kindly send fees.', [at('other.college', 'example.in')]);
  assert.equal((await row(db, enquiry.id)).state, 'new');
  const prices = await mail(db, at('prices.test', 'gmail.com'), 'Hello, what are your prices?', []);
  assert.equal((await row(db, prices.id)).archive_reason, 'Not a prospective student');
  await db.close();
});
