// His words 21.12.2026, "please disable notifications sent on weekend days": the Grand Opening reminders do not run on Saturday
// or Sunday (Riga); on a weekday they run as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { remindersRun } from '../api/cron/go-reminders.js';

test('Saturday: the reminders are not run and nothing is sent', async () => {
  const db = await openDb(':memory:');
  let sent = 0;
  const r = await remindersRun(db, { now: new Date('2026-12-19T10:00:00Z'), send: async () => { sent++; return { ok: true }; } });
  assert.equal(sent, 0);
  assert.equal(r.why, 'weekend: no notifications');
});

test('a weekday: the reminders run (here they find no deadline or a passed one)', async () => {
  const db = await openDb(':memory:');
  const r = await remindersRun(db, { now: new Date('2026-12-21T10:00:00Z'), send: async () => ({ ok: true }) });
  assert.notEqual(r.why, 'weekend: no notifications');
});
