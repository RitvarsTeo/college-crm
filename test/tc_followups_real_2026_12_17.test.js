// A FOLLOW-UP IS REAL (HIS RULE + PICKS 17.12.2026: "overdue in Intake must be real overdue"). Of 141 overdue Training Centre items,
// all Intake's own training@ follow-ups: 77 had a later mail from training@ (never closed), 5 had only the company's reply, 77 were made
// already past due by the read-back of old mail. Invented companies and addresses.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { processTcMail, followUpMeets, reconcilePlan, reconcileApply, ANSWER_THEM, FOLLOW_UP, BY } from '../src/tcmailauto.js';
import { ROOT } from './security_helpers.js';

const AT = '2026-12-17T10:00:00.000Z';
async function company(db, name, email) {
  const c = await db.prepare("INSERT INTO tc_companies (name, name_key, status, created_at) VALUES (?,?,?,?)").run(name, name.toLowerCase(), 'prospect', '2026-10-01T00:00:00Z');
  const id = Number(c.lastInsertRowid);
  await db.prepare('INSERT INTO tc_company_contacts (company_id, name, email, created_at) VALUES (?,?,?,?)').run(id, 'Test Person', email, '2026-10-01T00:00:00Z');
  return id;
}
let n = 0;
const mail = (db, thread, direction, at, from, subject = 'Course question') => db.prepare(`INSERT INTO tc_mail (message_id, thread_id, direction, from_addr, from_name, subject, body, at, received_at)
  VALUES (?,?,?,?,?,?,?,?,?)`).run('m' + (++n), thread, direction, from, 'X', subject, 'Hello about BOSIET', at, at);
const task = (db, companyId, createdAt, label = FOLLOW_UP, due = '2026-12-01') => db.prepare(`INSERT INTO tc_tasks (company_id, label, due_at, created_at, created_by, kind) VALUES (?,?,?,?,?,?)`)
  .run(companyId, label, due, createdAt, BY, 'email');
const autoRow = (db, thread, companyId) => db.prepare(`INSERT INTO tc_mail_auto (thread_id, segment, rule, company_id, made, wrote, logged_to, at) VALUES (?,?,?,?,?,?,?,?)`)
  .run(thread, 'b2b', 'contact', companyId, '{}', '{"activities":[],"history":[],"tasks":[]}', '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z');
const taskRow = async (db, id) => db.prepare('SELECT label, due_at, done_at, outcome FROM tc_tasks WHERE id = ?').get(id);

test('training@ writes to them after the follow-up was made -> it closes by itself, with a History line naming the mail', async () => {
  const db = await openDb(':memory:');
  const c = await company(db, 'Alpha Shipping', 'p@alpha-ship.test');
  const t = Number((await task(db, c, '2026-11-24T00:00:00Z')).lastInsertRowid);
  const r = await followUpMeets(db, c, { direction: 'out', at: '2026-12-02T09:00:00Z', subject: 'BOSIET dates' }, AT);
  assert.deepEqual(r, { closed: t });
  const row = await taskRow(db, t);
  assert.ok(row.done_at);
  assert.match(row.outcome, /^Follow up closed by itself: training@ wrote to them on .+"BOSIET dates"$/);
  const line = await db.prepare("SELECT body, actor FROM tc_activities WHERE company_id = ? AND kind = 'note'").get(c);
  assert.equal(line.body, row.outcome);
  assert.equal(line.actor, BY);
  await db.close();
});

test('they write after it was made, nobody answered -> "Answer them", due one working day after their mail (not overdue)', async () => {
  const db = await openDb(':memory:');
  const c = await company(db, 'Beta Crew', 'p@beta-crew.test');
  const t = Number((await task(db, c, '2026-11-24T00:00:00Z')).lastInsertRowid);
  assert.deepEqual(await followUpMeets(db, c, { direction: 'in', at: '2026-12-16T09:00:00Z', subject: 'Dates?' }, AT), { answer: t });
  const row = await taskRow(db, t);
  assert.equal(row.label, ANSWER_THEM);
  assert.equal(row.done_at, null);
  assert.ok(row.due_at >= '2026-12-16', 'due after their mail, not the old date');
  // then training@ answers: it closes
  assert.deepEqual(await followUpMeets(db, c, { direction: 'out', at: '2026-12-17T08:00:00Z', subject: 'Re: Dates?' }, AT), { closed: t });
  assert.match((await taskRow(db, t)).outcome, /^Answer them closed by itself: training@ wrote/);
  await db.close();
});

test('a mail from before the follow-up, or a contact a person planned, is left alone', async () => {
  const db = await openDb(':memory:');
  const c = await company(db, 'Gamma Tankers', 'p@gamma.test');
  const t = Number((await task(db, c, '2026-11-24T00:00:00Z')).lastInsertRowid);
  assert.equal(await followUpMeets(db, c, { direction: 'out', at: '2026-11-20T09:00:00Z' }, AT), null);
  assert.equal((await taskRow(db, t)).done_at, null);
  const mine = Number((await db.prepare(`INSERT INTO tc_tasks (company_id, label, due_at, created_at, created_by, kind) VALUES (?,?,?,?,?,?)`)
    .run(c, 'Call about 2027', '2026-12-20', '2026-12-01T00:00:00Z', 'Mārcis', 'call')).lastInsertRowid);
  await db.prepare('UPDATE tc_tasks SET done_at = ? WHERE id = ?').run(AT, t);
  assert.equal(await followUpMeets(db, c, { direction: 'out', at: '2026-12-10T09:00:00Z' }, AT), null, 'a person\'s planned contact is theirs to log');
  assert.equal((await taskRow(db, mine)).done_at, null);
  await db.close();
});

test('the read-back of old mail never makes a follow-up already past due; a fresh reply still makes one', async () => {
  const db = await openDb(':memory:');
  await db.prepare("INSERT INTO sync_state (name, value, ran_at) VALUES ('tc_mail_auto_from', '2026-10-25T00:00:00.000Z', ?)").run(AT);
  const old = await company(db, 'Delta Marine', 'p@delta.test');
  await mail(db, 'th-old', 'in', '2026-10-28T09:00:00Z', 'p@delta.test');
  await mail(db, 'th-old', 'out', '2026-10-28T12:00:00Z', 'training@novikontas.org');
  const fresh = await company(db, 'Epsilon Offshore', 'p@epsilon.test');
  await mail(db, 'th-new', 'in', '2026-12-16T09:00:00Z', 'p@epsilon.test');
  await mail(db, 'th-new', 'out', '2026-12-16T12:00:00Z', 'training@novikontas.org');
  await processTcMail(db, { at: AT });
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM tc_tasks WHERE company_id = ?').get(old)).n, 0, 'no born-overdue follow-up');
  const f = await db.prepare('SELECT label, due_at FROM tc_tasks WHERE company_id = ?').get(fresh);
  assert.equal(f.label, FOLLOW_UP);
  assert.equal(f.due_at, '2026-12-23');
  await db.close();
});

test('the one-off pass: plan first (read only, with a hash), then exactly that plan, after a backup of the touched rows', async () => {
  const db = await openDb(':memory:');
  const b = await company(db, 'Zeta Ships', 'p@zeta.test');      // training@ wrote again -> close
  const cc = await company(db, 'Eta Crewing', 'p@eta.test');      // only they wrote -> Answer them
  const a = await company(db, 'Theta Lines', 'p@theta.test');     // nothing since -> stays
  const tb = Number((await task(db, b, '2026-11-24T00:00:00Z')).lastInsertRowid);
  const tc2 = Number((await task(db, cc, '2026-11-24T00:00:00Z')).lastInsertRowid);
  const ta = Number((await task(db, a, '2026-11-24T00:00:00Z')).lastInsertRowid);
  await autoRow(db, 'tb', b); await mail(db, 'tb', 'out', '2026-12-05T09:00:00Z', 'training@novikontas.org', 'Offer');
  await autoRow(db, 'tc', cc); await mail(db, 'tc', 'in', '2026-12-04T09:00:00Z', 'p@eta.test', 'Prices?');
  const plan = await reconcilePlan(db);
  assert.equal(plan.open, 3);
  assert.deepEqual(plan.close.map((r) => r.id), [tb]);
  assert.deepEqual(plan.answer.map((r) => r.id), [tc2]);
  assert.equal(plan.stays, 1);
  assert.equal((await taskRow(db, tb)).done_at, null, 'the plan writes nothing');
  await assert.rejects(reconcileApply(db, { hash: 'nope', by: 'MASTER' }), /plan changed/);
  const r = await reconcileApply(db, { hash: plan.hash, by: 'MASTER', at: AT, today: '2026-12-17' });
  assert.deepEqual([r.closed, r.answer], [1, 1]);
  assert.ok((await taskRow(db, tb)).done_at);
  assert.deepEqual([(await taskRow(db, tc2)).label, (await taskRow(db, tc2)).due_at], [ANSWER_THEM, '2026-12-17']);
  assert.equal((await taskRow(db, ta)).done_at, null);
  const bk = await db.prepare('SELECT rows FROM tc_task_backups WHERE id = ?').get(r.backup);
  assert.deepEqual(JSON.parse(bk.rows).map((x) => Number(x.id)).sort(), [tb, tc2].sort(), 'only the touched rows, as they were');
  assert.equal(JSON.parse(bk.rows).find((x) => Number(x.id) === tb).done_at, null);
  await db.close();
});

test('the pass is for admins only', () => {
  const server = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
  const i = server.indexOf("p === '/api/admin/tc-followups'");
  assert.ok(i > 0);
  assert.ok(server.slice(i, i + 300).includes("if (!me) return json(res, 403, { error: 'The follow-up pass is for admins only.' });"));
});
