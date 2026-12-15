// FIX AUTO-CLOSE (his pick 15.12.2026): "Move the date" pushed the step's due date past our reply, so the reply never closed
// the question. Asked = the earlier of made and due; a catch-up closes an open question with a real edu@ reply after it;
// a person who wrote again after our reply keeps it open. Invented people and mail only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../src/db.js';
import * as auto from '../src/mailauto.js';

const H = 3600000;
const ago = (h) => new Date(Date.now() - h * H).toISOString();
async function setUp({ made = ago(200), due = ago(-500) } = {}) {
  const db = await openDb(':memory:');
  await db.prepare("INSERT INTO people (id,name,email,status,owner,created_at) VALUES ('p1','Ilze Piemēra','ilze.example@inbox.lv','Follow-up','Admissions',?)").run(ago(500));
  await db.prepare("INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES ('p1','Answer the question',?,'Admissions',?)").run(due, made);
  return db;
}
const mail = (db, at, { mailbox = null, direction = 'out', id = 'm' + at } = {}) => db.prepare(`INSERT INTO mail_sent (external_id, thread_key, sent_at,
  to_email, subject, person_id, stored_at, direction, mailbox) VALUES (?,'T1',?,'x@example.com','Re',?,?,?,?)`).run(id, at, 'p1', at, direction, mailbox);
const openSteps = async (db) => (await db.prepare("SELECT id FROM tasks WHERE done_at IS NULL").all()).length;

test('asked = the earlier of made and due', () => {
  assert.equal(auto.askedAt({ created_at: '2026-11-01T10:00:00Z', due_at: '2027-01-07T09:00:00Z' }), '2026-11-01T10:00:00Z');
  assert.equal(auto.askedAt({ created_at: '2026-11-02T10:00:00Z', due_at: '2026-11-01T09:00:00Z' }), '2026-11-01T09:00:00Z');
});

test('a reply after a step whose date was moved into the future closes it now (it stayed open before)', async () => {
  const db = await setUp();
  assert.equal(await auto.closeAnswered(db, 'p1', { answeredAt: ago(100), how: 'We replied by email' }), 1);
});

test('the catch-up closes an answered question as of our edu@ reply, with one History line by Intake', async () => {
  const db = await setUp();
  await mail(db, ago(100));
  assert.equal(await auto.catchUpAnswered(db), 1);
  assert.equal(await openSteps(db), 0);
  const t = await db.prepare('SELECT done_at, outcome FROM tasks').get();
  assert.equal(t.outcome, 'Closed by Intake: We replied by email');
  const ev = await db.prepare("SELECT subject, field FROM events WHERE person_id = 'p1' AND actor = 'Intake'").all();
  assert.deepEqual(ev.map((e) => [e.subject, e.field]), [['Done: Answer the question', 'task_closed']]);
  assert.equal(await auto.catchUpAnswered(db), 0, 'once');
});

test('the catch-up leaves it open: no reply, a reply before the question, a colleague mailbox, or they wrote again after', async () => {
  const none = await setUp();
  assert.equal(await auto.catchUpAnswered(none), 0);
  const before = await setUp();
  await mail(before, ago(300));
  assert.equal(await auto.catchUpAnswered(before), 0);
  const own = await setUp();
  await mail(own, ago(100), { mailbox: 'someone' });
  assert.equal(await auto.catchUpAnswered(own), 0, 'only edu@ counts');
  const again = await setUp();
  await mail(again, ago(100));
  await mail(again, ago(50), { direction: 'in', id: 'their' });
  assert.equal(await auto.catchUpAnswered(again), 0, 'their new question stays');
});

test('the daily SIS run calls the catch-up', () => {
  const SYNC = fs.readFileSync(new URL('../src/sync.js', import.meta.url), 'utf8');
  assert.match(SYNC, /stats\.answeredClosed = await catchUpAnswered\(db, \{ at \}\);/);
});
