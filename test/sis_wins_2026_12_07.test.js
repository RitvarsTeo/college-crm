// SIS WINS (his decision 07.12.2026: "have to match!", popup "SIS wins"). The SIS's admitted or matriculated moves a person
// out of Not proceeding; the SIS programme is the person's once it holds an application; a withdrawal with nothing else
// active closes them as "Withdrew application" and closes their open steps. Invented people only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { syncSis } from '../src/sync.js';

const ENV = { SIS_API_TOKEN: 'test-sis-token-not-real-0000', CHANNEL_MODE_SIS: 'test' };
const app = (over = {}) => ({
  reference: 'ref-w', applicationId: 'app-w', givenName: 'Rūta', familyName: 'Piemēra',
  email: 'ruta.example@example.com', phone: '+371 29990077', programmeCode: 'NAV', status: 'submitted',
  registeredAt: '2026-11-01T06:00:00.000Z', submittedAt: '2026-11-01T06:05:00.000Z', changedAt: '2026-11-01T06:05:00.000Z', ...over,
});
const feed = (apps) => async () => ({ ok: true, status: 200, json: async () => ({ applicants: apps, nextCursor: null }) });
const run = (db, apps, day) => syncSis(db, { now: new Date(`2026-12-${day}T05:00:00Z`), env: ENV, fetchImpl: feed(apps) });
const me = (db) => db.prepare("SELECT id, status, programme, closed_reason, closed_tag FROM people WHERE email = 'ruta.example@example.com'").get();

test('the SIS says admitted or matriculated: Intake follows, even out of Not proceeding', async () => {
  const db = await openDb(':memory:');
  await run(db, [app()], '01');
  const p = await me(db);
  assert.equal(p.status, 'Application');
  await db.prepare("UPDATE people SET status = 'Not proceeding', closed_reason = 'No response', closed_tag = 'cold' WHERE id = ?").run(p.id);
  await run(db, [app({ status: 'matriculated', admittedOn: '2026-12-02', changedAt: '2026-12-02T08:00:00.000Z' })], '03');
  const q = await me(db);
  assert.equal(q.status, 'Admitted');
  assert.equal(q.closed_tag, null, 'no longer cold');
  const line = await db.prepare("SELECT body FROM events WHERE person_id = ? AND kind = 'status' AND new_value = 'Admitted'").get(p.id);
  assert.match(line.body, /the SIS wins over Not proceeding/);
});

test('the SIS still only submitted does not reopen a person the team closed', async () => {
  const db = await openDb(':memory:');
  await run(db, [app()], '01');
  const p = await me(db);
  await db.prepare("UPDATE people SET status = 'Not proceeding', closed_reason = 'No response' WHERE id = ?").run(p.id);
  await run(db, [app({ submittedAt: '2026-12-02T06:05:00.000Z', changedAt: '2026-12-02T08:00:00.000Z' })], '03');
  assert.equal((await me(db)).status, 'Not proceeding');
});

test('the programme of the furthest SIS application is the person\'s, with a History line', async () => {
  const db = await openDb(':memory:');
  await run(db, [app()], '01');
  const p = await me(db);
  await db.prepare("UPDATE people SET programme = 'ENG' WHERE id = ?").run(p.id);
  await run(db, [app({ status: 'admitted', changedAt: '2026-12-02T08:00:00.000Z' })], '03');
  const q = await me(db);
  assert.equal(q.programme, 'NAV');
  const e = await db.prepare("SELECT subject, actor FROM events WHERE person_id = ? AND field = 'programme'").get(p.id);
  assert.deepEqual({ ...e }, { subject: 'Programme: ENG -> NAV', actor: 'SIS' });
});

test('withdrawn with nothing else active: Not proceeding, "Withdrew application", open steps closed', async () => {
  const db = await openDb(':memory:');
  await run(db, [app()], '01');
  const p = await me(db);
  await db.prepare("INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES (?,'Follow up','2026-12-05T09:00:00Z','Admissions','2026-12-01T09:00:00Z')").run(p.id);
  await run(db, [app({ status: 'withdrawn', changedAt: '2026-12-02T08:00:00.000Z' })], '03');
  const q = await me(db);
  assert.equal(q.status, 'Not proceeding');
  assert.equal(q.closed_reason, 'Withdrew application');
  assert.equal(Number((await db.prepare('SELECT COUNT(*) n FROM tasks WHERE person_id = ? AND done_at IS NULL').get(p.id)).n), 0);
});

test('withdrawn while another application is still submitted: they stay', async () => {
  const db = await openDb(':memory:');
  await run(db, [app(), app({ applicationId: 'app-w2', programmeCode: 'ENG' })], '01');
  await run(db, [app({ status: 'withdrawn', changedAt: '2026-12-02T08:00:00.000Z' })], '03');
  const q = await me(db);
  assert.equal(q.status, 'Application');
  assert.equal(q.programme, 'ENG', 'the application still running decides the programme');
});
