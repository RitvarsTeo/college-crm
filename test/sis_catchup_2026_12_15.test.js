// NUMBERS CORRECT FOR THAT YEAR (his answer 15.12.2026) and Intake follows the SIS: every SIS run moves a first contact
// that is later than the admission back to the admission, and closes a person whose every SIS application is withdrawn,
// also when the SIS made them that way. Invented people only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { syncSis, sisCatchUp } from '../src/sync.js';
import { receive } from '../src/intake.js';

const ENV = { SIS_API_TOKEN: 'test-sis-token-not-real-0000', CHANNEL_MODE_SIS: 'test' };
const app = (over = {}) => ({
  reference: 'ref-c', applicationId: 'app-c', givenName: 'Ilze', familyName: 'Paraugs',
  email: 'ilze.example@example.com', phone: '+371 29990088', programmeCode: 'NAV', status: 'withdrawn',
  registeredAt: '2026-12-10T06:00:00.000Z', submittedAt: '2026-12-10T06:05:00.000Z', changedAt: '2026-12-11T06:05:00.000Z', ...over,
});
const feed = (apps) => async () => ({ ok: true, status: 200, json: async () => ({ applicants: apps, nextCursor: null }) });
const run = (db, apps, day) => syncSis(db, { now: new Date(`2026-12-${day}T05:00:00Z`), env: ENV, fetchImpl: feed(apps) });
const me = (db) => db.prepare("SELECT id, status, closed_reason FROM people WHERE email = 'ilze.example@example.com'").get();

test('the SIS makes a person whose only application is withdrawn: Not proceeding, "Withdrew application"', async () => {
  const db = await openDb(':memory:');
  await run(db, [app()], '12');
  const p = await me(db);
  assert.equal(p.status, 'Not proceeding');
  assert.equal(p.closed_reason, 'Withdrew application');
});

test('a linked person left at New with every application withdrawn closes on the next run', async () => {
  const db = await openDb(':memory:');
  await run(db, [app()], '12');
  const p = await me(db);
  await db.prepare("UPDATE people SET status = 'New', closed_reason = NULL WHERE id = ?").run(p.id);
  await run(db, [], '13');
  assert.equal((await me(db)).status, 'Not proceeding');
});

test('a first contact later than the admission moves back to the admission, with a History line', async () => {
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO people (id, name, status, created_at, admitted_at) VALUES
    ('p-old', 'Vecais Students', 'Admitted', '2026-10-09T10:31:20.159Z', '2025-01-27T10:00:00.000Z'),
    ('p-new', 'Jaunais Students', 'Admitted', '2026-03-01T10:00:00.000Z', '2026-09-01T10:00:00.000Z'),
    ('p-back', 'Atgriezies Students', 'Follow-up', '2026-10-01T10:00:00.000Z', '2016-11-24T10:00:00.000Z')`).run();
  const stats = {};
  await sisCatchUp(db, '2026-12-15T05:00:00.000Z', stats);
  assert.equal(stats.arrival, 1);
  const rows = await db.prepare("SELECT id, created_at FROM people WHERE id IN ('p-old','p-new','p-back') ORDER BY id").all();
  assert.deepEqual(rows.map((r) => [r.id, r.created_at]), [['p-back', '2026-10-01T10:00:00.000Z'], ['p-new', '2026-03-01T10:00:00.000Z'], ['p-old', '2025-01-27T10:00:00.000Z']], 'a former student back at an open stage keeps this year');
  const e = await db.prepare("SELECT subject, actor FROM events WHERE person_id = 'p-old' AND field = 'created_at'").get();
  assert.deepEqual({ ...e }, { subject: 'First contact: 2026-10-09 -> 2025-01-27', actor: 'SIS' });
});

test('ARE YOU SURE: a hand move against the SIS returns what the SIS has; a move with it returns nothing', async () => {
  const { sisContradiction } = await import('../src/sync.js');
  const db = await openDb(':memory:');
  await run(db, [app({ status: 'matriculated', admittedOn: '2026-12-11', changedAt: '2026-12-11T08:00:00.000Z' })], '12');
  const p = await me(db);
  const no = await sisContradiction(db, p.id, 'Follow-up');
  assert.equal(no.sisStage, 'Admitted');
  assert.match(no.says, /application matriculated/);
  assert.equal(await sisContradiction(db, p.id, 'Admitted'), null);
  assert.ok(await sisContradiction(db, p.id, 'Not proceeding'), 'closing a matriculated student is asked too');
});

test('ARE YOU SURE: an application still running asks before a move back or a closing, never before a move on', async () => {
  const { sisContradiction } = await import('../src/sync.js');
  const db = await openDb(':memory:');
  await run(db, [app({ status: 'submitted' })], '12');
  const p = await me(db);
  assert.ok(await sisContradiction(db, p.id, 'Follow-up'));
  assert.ok(await sisContradiction(db, p.id, 'Not proceeding'));
  assert.equal(await sisContradiction(db, p.id, 'Admitted'), null);
  assert.equal(await sisContradiction(db, 'nobody', 'New'), null, 'nobody in the SIS: nothing to ask');
});

test('the page asks on every hand stage move: the move dialog, the closing and Cold', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
  assert.match(html, /if \(chk && chk\.sis && !\(await cSisDialog\(chk\.sis, to\)\)\) return null;/);
  assert.match(html, /if \(status === 'Not proceeding'\) return \(await cSisOk\(id, status\)\)/);
  assert.match(html, /if \(!\(await cSisOk\(personId, closed\)\)\) return null;/);
  assert.match(html, /<h3 style="margin:0">Are you sure\?<\/h3>/);
});

test('ARE YOU SURE: an old matriculation (a former student coming back, IEVA WINS 10.12.2026) is not asked about', async () => {
  const { sisContradiction } = await import('../src/sync.js');
  const db = await openDb(':memory:');
  await run(db, [app({ status: 'matriculated', admittedOn: '2016-11-24', submittedAt: '2016-11-20T06:05:00.000Z', changedAt: '2026-12-11T08:00:00.000Z' })], '12');
  const p = await me(db);
  assert.equal(await sisContradiction(db, p.id, 'Follow-up', '2026-12-15T09:00:00.000Z'), null);
});

test('the catch-up never closes a person staff added by hand (his rule 11.12.2026)', async () => {
  const db = await openDb(':memory:');
  await run(db, [app()], '12');
  const p = await me(db);
  await db.prepare("UPDATE people SET status = 'New', closed_reason = NULL WHERE id = ?").run(p.id);
  await db.prepare("UPDATE events SET origin = 'manual', actor = 'Admissions' WHERE person_id = ? AND kind = 'create'").run(p.id);
  await run(db, [], '13');
  assert.equal((await me(db)).status, 'New');
});

test('ONE SOURCE: Reports "Where everyone is now" and the Journey\'s Not proceeding read the server\'s arrivals, as Home', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
  assert.match(html, /everyone: fig\('now', 'Everybody', SA \? ids\(\[\.\.\.SA\.open, \.\.\.SA\.admitted, \.\.\.SA\.closed\]\) : all\)/);
  assert.match(html, /const np = C_JDATA && C_JDATA\.npIds \? C_JDATA\.npIds\.length/);
});

test('B: an archived SIS Inbox item links when the same email AND phone point to one person; less stays as left', async () => {
  const db = await openDb(':memory:');
  // the SIS record waits in the Inbox (someone with the same phone waits there), then a human archives it
  await receive(db, { channel: 'phone', externalId: 'x1', receivedAt: '2026-12-01T08:00:00Z', name: 'Zvans', phone: '+371 29990088', source: 'simulated' });
  await run(db, [app({ status: 'submitted' })], '12');
  assert.equal(await me(db), undefined, 'nobody created while a human decides');
  await db.prepare("UPDATE inbound SET state = 'archived' WHERE channel = 'sis'").run();
  await run(db, [], '13');
  assert.equal(Number((await db.prepare('SELECT COUNT(*) n FROM sis_applicants WHERE person_id IS NOT NULL').get()).n), 0, 'no match: left as the human left it');
  // a person with only the email: not sure, nothing links
  await db.prepare(`INSERT INTO people (id, name, email, status, created_at) VALUES ('p-e', 'Ilze Paraugs', 'ilze.example@example.com', 'Follow-up', '2026-11-01T08:00:00Z')`).run();
  await run(db, [], '14');
  assert.equal(Number((await db.prepare('SELECT COUNT(*) n FROM sis_applicants WHERE person_id IS NOT NULL').get()).n), 0, 'email only: not sure');
  // the same person also has the phone: sure, it links
  await db.prepare("UPDATE people SET phone = '+371 29990088' WHERE id = 'p-e'").run();
  await run(db, [], '15');
  assert.equal((await db.prepare("SELECT person_id FROM sis_applicants LIMIT 1").get()).person_id, 'p-e');
});
