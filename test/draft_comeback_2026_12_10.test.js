// THE DRAFT COME-BACK (his pick 10.12.2026 "Build the come-back first"). A person set aside as "Only a draft in the SIS" comes
// back by itself when their SIS record is submitted or further: Application, the closing cleared, one open Follow up. A person
// closed for any other reason still does not reopen on submitted (the 07.12 rule stays). Invented people only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { syncSis, DRAFT_ONLY_REASON } from '../src/sync.js';

const ENV = { SIS_API_TOKEN: 'test-sis-token-not-real-0000', CHANNEL_MODE_SIS: 'test' };
const app = (over = {}) => ({
  reference: 'ref-d', applicationId: 'app-d', givenName: 'Daina', familyName: 'Piemēra',
  email: 'daina.example@example.com', phone: '+371 29990099', programmeCode: 'NAV', status: 'started',
  registeredAt: '2026-11-01T06:00:00.000Z', submittedAt: null, changedAt: '2026-11-01T06:05:00.000Z', ...over,
});
const feed = (apps) => async () => ({ ok: true, status: 200, json: async () => ({ applicants: apps, nextCursor: null }) });
const run = (db, apps, day) => syncSis(db, { now: new Date(`2026-12-${day}T05:00:00Z`), env: ENV, fetchImpl: feed(apps) });
const me = (db) => db.prepare("SELECT id, status, closed_reason, closed_tag FROM people WHERE email = 'daina.example@example.com'").get();
const close = (db, id, reason) => db.prepare("UPDATE people SET status = 'Not proceeding', closed_reason = ?, closed_tag = 'cold' WHERE id = ?").run(reason, id);
// A draft makes no person by itself (11.11 rule): the person is already in Intake (they phoned), and the draft links to them.
const known = (db) => db.prepare(`INSERT INTO people (id, name, email, status, created_at, owner) VALUES ('pd1', 'Daina Piemēra', 'daina.example@example.com', 'Follow-up', '2026-10-20T09:00:00.000Z', 'Ieva')`).run();
const submitted = { status: 'submitted', submittedAt: '2026-12-03T07:00:00.000Z', changedAt: '2026-12-03T07:00:00.000Z' };

test('set aside as only a draft, then they submit: back to Application, closing cleared, one Follow up step', async () => {
  const db = await openDb(':memory:');
  await known(db);
  await run(db, [app()], '01');
  const p = await me(db);
  await close(db, p.id, DRAFT_ONLY_REASON);
  await run(db, [app(submitted)], '04');
  const q = await me(db);
  assert.equal(q.status, 'Application');
  assert.equal(q.closed_reason, null);
  assert.equal(q.closed_tag, null);
  const steps = await db.prepare("SELECT label FROM tasks WHERE person_id = ? AND done_at IS NULL AND label = 'Follow up'").all(p.id);
  assert.equal(steps.length, 1);
  const line = await db.prepare("SELECT body, actor FROM events WHERE person_id = ? AND kind = 'status' AND new_value = 'Application' ORDER BY id DESC").get(p.id);
  assert.equal(line.actor, 'SIS');
  assert.match(line.body, /submitted after being set aside as only a draft/);
});

test('admitted later also brings them back (submitted or anything later)', async () => {
  const db = await openDb(':memory:');
  await known(db);
  await run(db, [app()], '01');
  const p = await me(db);
  await close(db, p.id, DRAFT_ONLY_REASON);
  await run(db, [app({ ...submitted, status: 'admitted' })], '04');
  assert.equal((await me(db)).status, 'Application');
});

test('closed for any other reason: submitted still does not reopen (the 07.12 rule stays)', async () => {
  const db = await openDb(':memory:');
  await known(db);
  await run(db, [app()], '01');
  const p = await me(db);
  await close(db, p.id, 'No response');
  await run(db, [app(submitted)], '04');
  const q = await me(db);
  assert.equal(q.status, 'Not proceeding');
  assert.equal(q.closed_reason, 'No response');
});

test('still only a draft: a person set aside as only a draft stays set aside', async () => {
  const db = await openDb(':memory:');
  await known(db);
  await run(db, [app()], '01');
  const p = await me(db);
  await close(db, p.id, DRAFT_ONLY_REASON);
  await run(db, [app({ changedAt: '2026-12-03T07:00:00.000Z' })], '04');
  assert.equal((await me(db)).status, 'Not proceeding');
});

// AUDIT 10.12.2026, fix E (subtle rule, 10.12): the come-back must be reachable, but the Not proceeding dropdown does not
// change. "Only a draft in the SIS" is an INTERNAL reason: the status route accepts it, the dropdown lists never show it.
test('audit E: "Only a draft in the SIS" is accepted by the server but never offered in the dropdown', async () => {
  const fs = await import('node:fs');
  const cfg = JSON.parse(fs.readFileSync(new URL('../config/prototype.json', import.meta.url), 'utf8'));
  const app = fs.readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
  const server = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.deepEqual(cfg.closedReasonsInternal, [DRAFT_ONLY_REASON]);
  assert.ok(!cfg.closedReasons.includes(DRAFT_ONLY_REASON), 'not in the dropdown list');
  for (const [stage, list] of Object.entries(cfg.closedReasonsByStage)) assert.ok(!list.includes(DRAFT_ONLY_REASON), 'not offered at ' + stage);
  assert.ok(!app.includes('closedReasonsInternal'), 'the screen never reads the internal list');
  assert.match(server, /\(CONFIG\.closedReasonsInternal \|\| \[\]\)\.includes\(b\.reason\)/, 'the status route accepts it');
});
