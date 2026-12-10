// THE ACADEMY DAILY CHECK (safeguard B, 08.12.2026): read only, lists open Academy cards and people made in 7 days that look like
// no student. Invented addresses.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { academyCheck, checkLines, isFreeMail } from '../src/academycheck.js';

const AT = '2026-12-08T09:00:00.000Z';

test('free mail is not a company; a company or school domain is', () => {
  assert.equal(isFreeMail('student.test@gmail.com'), true);
  assert.equal(isFreeMail('a.test@inbox.lv'), true);
  assert.equal(isFreeMail('hr@shipco-test.com'), false);
});

test('a student on free mail, To edu@ only: nothing flagged', () => {
  const r = academyCheck({ cards: [{ id: 1, contact_name: 'Student', contact_email: 'student.test@gmail.com', received_at: AT }] });
  assert.equal(r.flagged.length, 0);
});

test('the 8544-like case: free mail, but the same mail also reached training@ -> flagged', () => {
  const r = academyCheck({ cards: [{ id: 8544, contact_name: 'Courses', contact_email: 'courses.test@gmail.com', received_at: AT }],
    tcMail: [{ from_addr: 'courses.test@gmail.com', at: '2026-12-08T09:00:05.000Z' }] });
  assert.deepEqual(r.flagged[0].why, ['the same mail also reached training@']);
});

test('a company domain and a TC company contact are both named', () => {
  const r = academyCheck({ cards: [{ id: 2, contact_name: 'HR', contact_email: 'HR@shipco-test.com', received_at: AT }], tcContacts: ['hr@shipco-test.com'] });
  assert.deepEqual(r.flagged[0].why, ['a company or school address (shipco-test.com)', 'a Training Centre company contact']);
});

test('an Academy person who also wrote to training@ is not flagged on an open card for that reason', () => {
  const r = academyCheck({ cards: [{ id: 3, contact_name: 'S', contact_email: 'known.test@gmail.com', received_at: AT }],
    tcMail: [{ from_addr: 'known.test@gmail.com', at: AT }], academyEmails: ['known.test@gmail.com'] });
  assert.equal(r.flagged.length, 0);
});

test('a person made in 7 days on a company domain is flagged; our own addresses and empty ones never', () => {
  const r = academyCheck({ people: [
    { id: 'p1', name: 'Partner', email: 'teacher@school-test.nl', created_at: AT },
    { id: 'p2', name: 'Colleague', email: 'x@novikontas.org', created_at: AT },
    { id: 'p3', name: 'Phone only', email: null, created_at: AT }] });
  assert.equal(r.flagged.length, 1);
  assert.equal(r.flagged[0].kind, 'PERSON');
});

test('plain lines: one header, one line per flag', () => {
  const lines = checkLines(academyCheck({ cards: [{ id: 2, contact_name: 'HR', contact_email: 'hr@shipco-test.com', received_at: AT }] }), '2026-12-08');
  assert.equal(lines[0], 'ACADEMY DAILY CHECK 2026-12-08: 1 open cards, 0 people made in 7 days, 1 look like no student');
  assert.equal(lines[1], 'CARD 2 08.12 HR <hr@shipco-test.com>: a company or school address (shipco-test.com)');
});

test('the script is read only and always exits 0 (source pin)', () => {
  const src = fs.readFileSync(new URL('../scripts/academy_daily_check.mjs', import.meta.url), 'utf8');
  assert.match(src, /BEGIN READ ONLY/);
  assert.doesNotMatch(src, /\b(INSERT|UPDATE|DELETE)\b/);
  assert.match(src, /process\.exitCode = 0/);
});
