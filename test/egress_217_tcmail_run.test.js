// EGRESS 217 (15.12.2026, the Supabase alert at 2.61 of 5 GB): the training@ automation, run with every mail poll (66 times a day),
// read every open conversation, every skip and every automation row to find the few it can act on (~173 KB a run on production,
// nearly all of cron:gmail-poll). The rules now decide in the database; a quiet run reads a count row and nothing else. The counts
// (before, skipped) stay what they were. Invented people and addresses only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { recordTcMail, TC_MAILBOX } from '../src/tcmail.js';
import { processTcMail, START } from '../src/tcmailauto.js';

const m = (id, thread, mine, from, at, subject, body) => ({ id, threadId: thread, mine, from, fromName: null, to: [TC_MAILBOX], subject, body, sentAt: at, attachments: [] });
const T = (h) => new Date(Date.parse('2026-11-23T08:00:00Z') + h * 3600000).toISOString();

test('a quiet run returns no conversation rows; the counts stay', async () => {
  const db = await openDb();
  await db.prepare('INSERT INTO sync_state (name, value, ran_at) VALUES (?,?,?)').run(START, T(-10), T(0));
  await db.prepare(`INSERT INTO tc_companies (id, name, name_key, status, website, created_at) VALUES (10, 'Two Sites A', 'two sites a', 'contacted', 'twosites.lv', '2026-11-01T00:00:00Z')`).run();
  await db.prepare(`INSERT INTO tc_companies (id, name, name_key, status, website, created_at) VALUES (11, 'Two Sites B', 'two sites b', 'contacted', 'http://twosites.lv', '2026-11-01T00:00:00Z')`).run();
  // left to a person (two companies on one domain), answered before the start, and not answered yet
  await recordTcMail(db, [m('s1', 'tS', 'in', 'a@twosites.lv', T(0), 'Course', 'Hello, a course please.'), m('s2', 'tS', 'out', TC_MAILBOX, T(1), 'Re: Course', 'Here it is.'),
    m('b1', 'tB', 'in', 'b@example-port.test', T(-30), 'Old', 'Old question.'), m('b2', 'tB', 'out', TC_MAILBOX, T(-29), 'Re: Old', 'Old answer.'),
    m('w1', 'tW', 'in', 'w@example-port.test', T(0), 'Waiting', 'Nobody answered yet.')]);
  const first = await processTcMail(db, { at: T(2) });
  assert.deepEqual([first.processed, first.skipped, first.before], [0, 1, 1]);
  let rows = 0;
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => { const st = prepare(sql); const all = st.all.bind(st); st.all = async (...p) => { const r = await all(...p); rows += r.length; return r; }; return st; };
  const quiet = await processTcMail(db, { at: T(3) });
  assert.deepEqual([quiet.processed, quiet.skipped, quiet.before], [0, 1, 1], 'the same counts as before the change');
  assert.equal(rows, 0, 'no conversation, skip or automation row comes back on a quiet run (was every open one)');
});
