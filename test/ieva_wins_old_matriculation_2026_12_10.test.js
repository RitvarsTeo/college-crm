// IEVA WINS (his pick 10.12.2026, the Andrey Kinal case): a former student, matriculated years ago, comes back. Admissions moves
// them to Follow-up by hand. An SIS matriculation dated before this intake year never overrides that hand-set stage; a
// matriculation in this year still does (SIS wins, 07.12.2026). Invented people only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { syncSis, oldMatriculation } from '../src/sync.js';

const ENV = { SIS_API_TOKEN: 'test-sis-token-not-real-0000', CHANNEL_MODE_SIS: 'test' };
const app = (over = {}) => ({
  reference: 'ref-k', applicationId: 'app-k', givenName: 'Andris', familyName: 'Piemērs',
  email: 'andris.example@example.com', phone: '+371 29990088', programmeCode: 'NAV', status: 'matriculated',
  registeredAt: '2026-10-05T10:24:50.000Z', submittedAt: '2016-11-24T09:00:00.000Z', changedAt: '2026-10-05T10:24:53.000Z', ...over,
});
const feed = (apps) => async () => ({ ok: true, status: 200, json: async () => ({ applicants: apps, nextCursor: null }) });
const run = (db, apps, day) => syncSis(db, { now: new Date(`2026-12-${day}T05:00:00Z`), env: ENV, fetchImpl: feed(apps) });
const me = (db) => db.prepare("SELECT id, status FROM people WHERE email = 'andris.example@example.com'").get();
// Admissions moves them by hand, as the app logs it (origin manual, a member of staff)
async function byHand(db, id, to) {
  const p = await db.prepare('SELECT status FROM people WHERE id = ?').get(id);
  await db.prepare('UPDATE people SET status = ? WHERE id = ?').run(to, id);
  await db.prepare(`INSERT INTO events (person_id, kind, direction, occurred_at, subject, body, actor, origin, field, old_value, new_value)
    VALUES (?, 'status', 'note', '2026-12-02T08:00:00.000Z', ?, 'Former student, coming back', 'Ieva Test', 'manual', 'status', ?, ?)`)
    .run(id, `Status: ${p.status} -> ${to}`, p.status, to);
}

test('an old matriculation (2016) does not override a stage Admissions set by hand', async () => {
  const db = await openDb(':memory:');
  await run(db, [app()], '01');
  const p = await me(db);
  assert.equal(p.status, 'Admitted', 'the SIS made them Admitted on first sight');
  await byHand(db, p.id, 'Follow-up');
  await run(db, [app({ changedAt: '2026-12-03T08:00:00.000Z' })], '04');
  assert.equal((await me(db)).status, 'Follow-up');
});

test('a matriculation in this intake year still wins over a hand-set stage (SIS wins)', async () => {
  const db = await openDb(':memory:');
  await run(db, [app({ status: 'submitted', submittedAt: '2026-09-01T09:00:00.000Z' })], '01');
  const p = await me(db);
  await byHand(db, p.id, 'Follow-up');
  await run(db, [app({ submittedAt: '2026-09-01T09:00:00.000Z', admittedOn: '2026-12-03', changedAt: '2026-12-03T08:00:00.000Z' })], '04');
  assert.equal((await me(db)).status, 'Admitted');
});

test('an old matriculation still moves a stage nobody set by hand (the SIS-made student stays Admitted)', async () => {
  const db = await openDb(':memory:');
  await run(db, [app()], '01');
  await run(db, [app({ changedAt: '2026-12-03T08:00:00.000Z' })], '04');
  assert.equal((await me(db)).status, 'Admitted');
});

test('oldMatriculation: dated before this year = old; this year, undated or not matriculated = not', () => {
  const at = '2026-12-10T09:00:00.000Z';
  assert.equal(oldMatriculation({ status: 'matriculated', submitted_at: '2016-11-24T09:00:00.000Z', registered_at: '2026-10-05T10:24:50.000Z', changed_at: '2026-10-05T10:24:53.000Z' }, at), true);
  assert.equal(oldMatriculation({ status: 'matriculated', admitted_on: '2026-09-01' }, at), false);
  assert.equal(oldMatriculation({ status: 'matriculated' }, at), false);
  assert.equal(oldMatriculation({ status: 'admitted', submitted_at: '2016-11-24T09:00:00.000Z' }, at), false);
});
