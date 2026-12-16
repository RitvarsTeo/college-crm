// EGRESS 217 (15.12.2026, the Supabase alert at 2.61 of 5 GB): every Inbox read took every admitted person's and SIS applicant's
// email and phone (~68 KB on production) to group the cards, also when the Inbox was empty or held only set-aside cards, which are
// never grouped by it. Now it is read only when a card can use it. Invented people only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { listInbound } from '../src/intake.js';

function watch(db) {
  const seen = [];
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => { if (/FROM people WHERE status IN|FROM sis_applicants WHERE status IN/.test(sql)) seen.push(sql); return prepare(sql); };
  return seen;
}

test('an empty Inbox, or only set-aside cards: the current-student index is not read; a waiting card still gets its group', async () => {
  const db = await openDb(':memory:');
  const seen = watch(db);
  assert.deepEqual(await listInbound(db, { state: 'new' }), []);
  await db.prepare(`INSERT INTO inbound (channel, received_at, surface_at, suggested, state, body, contact_email) VALUES ('gmail', '2026-12-01T09:00:00Z', '2026-12-01T09:00:00Z', 'raw', 'archived', 'Hello', 'a@example-port.test')`).run();
  const aside = await listInbound(db, { state: 'archived' });
  assert.equal(aside[0].senderKind, 'other');
  assert.equal(seen.length, 0, 'nothing for the index');
  await db.prepare(`INSERT INTO people (id, name, email, status, owner, created_at) VALUES ('px1', 'Admitted Example', 'b@example-port.test', 'Admitted', 'Admissions', '2026-01-01T00:00:00Z')`).run();
  await db.prepare(`INSERT INTO inbound (channel, received_at, surface_at, suggested, state, body, contact_email) VALUES ('gmail', '2026-12-02T09:00:00Z', '2026-12-02T09:00:00Z', 'raw', 'new', 'Hi', 'b@example-port.test')`).run();
  const waiting = await listInbound(db, { state: 'new' });
  assert.equal(waiting[0].senderKind, 'current_student', 'a waiting card from an admitted person: grouped as before');
  assert.ok(seen.length >= 1);
});
