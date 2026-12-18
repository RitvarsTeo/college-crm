// HIS PICK 16.12.2026: at Fri 18.12.2026 10:00 Riga time every contact still undecided on a director's My Grand Opening list (own,
// Passed to me, Shared) goes to Waiver by itself, through the Waiver button's own steps; decided people, the black list and scratched-out
// people stay as they are; the go-reminders cron runs it (no new cron); a second run does nothing. Every person here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './security_helpers.js';

const { openDb } = await import('../src/db.js');
const ml = await import('../src/tcmylist.js');
const pass = await import('../src/tcgopass.js');
const SERVER = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
const CRON = fs.readFileSync(path.join(ROOT, 'api', 'cron', 'go-reminders.js'), 'utf8');
let n = 0;
const row = async (db, sender, name, company = name + ' Example Co') => Number((await db.prepare(`INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, first_name, company, email, link_code, mail_kind, loaded_at)
  VALUES (?,?,?,?,?,?,?,?,?)`).run('AW' + (++n), sender, name, name.split(' ')[0], company, 'aw' + n + '@example.com', 'awcode' + n, 'invite', '2026-12-16T08:00:00Z')).lastInsertRowid);
const keyOf = (L, id) => L.groups.find((g) => g.people.some((p) => p.id === id)).key;
const BEFORE = new Date('2026-12-18T07:59:00Z'), AFTER = new Date('2026-12-18T08:00:00Z');
// the lists are set up before the deadline, whatever today's date (the clock is pinned, never the real one)
const SETUP = '2026-12-16T09:00:00.000Z';
const openW = async (db) => (await db.prepare("SELECT stage2_id FROM tc_go_waivers WHERE state = 'open' ORDER BY stage2_id").all()).map((r) => Number(r.stage2_id));
const COUNT_TABLES = ['tc_go_reminders', 'tc_go_waivers', 'tc_go_passes', 'tc_go_company_picks', 'tc_go_stage2', 'tc_go_people_out', 'tc_go_saves'];
const counts = async (db) => Object.fromEntries(await Promise.all(COUNT_TABLES.map(async (t) => [t, Number((await db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).n)])));

async function world() {
  const db = await openDb();
  const w = {};
  w.open = await row(db, 'JS', 'Open Person');                          // JS own, undecided
  w.invited = await row(db, 'JS', 'Invited Person');                    // JS own, Invite digital
  w.no = await row(db, 'JS', 'No Person');                              // JS own, No
  w.noWay = await row(db, 'JS', 'Noway Person');                        // JS own, Invite with no way picked (saved as digital, 23.11.2026)
  w.bl = await row(db, 'MC', 'Blocked Person', 'Blocked Example Holding');   // black list: MC says No
  w.bl2 = await row(db, 'JS', 'Second Blocked', 'Blocked Example Holding');  // the same company on JS: another's No
  let L = await ml.myList(db, 'JS');
  await ml.saveState(db, 'JS', { picks: { [keyOf(L, w.invited)]: { decision: 'invite', way: 'digital' }, [keyOf(L, w.no)]: { decision: 'no', way: null },
    [keyOf(L, w.noWay)]: { decision: 'invite', way: null } }, out: [], moves: {} }, 'test');
  L = await ml.myList(db, 'MC');
  await ml.saveState(db, 'MC', { picks: { [keyOf(L, w.bl)]: { decision: 'no', way: null } }, out: [w.bl], moves: {} }, 'test');
  w.passed = await row(db, 'Marcis', 'Passed Person');
  await pass.passOn(db, 'Marcis', w.passed, 'MC', 'test', SETUP);              // MC: Passed to me, unanswered
  w.shared = await row(db, 'Alma', 'Shared Person');
  await pass.waive(db, 'Alma', w.shared, 'test', SETUP);                       // on the shared list since before the deadline
  w.ab = await row(db, 'AB', 'Ab Own Person');                          // Aleksejs Bogdaņecs's own, undecided
  return { db, w };
}

test('before Fri 18.12 10:00 Riga it does nothing and reads nothing', async () => {
  const { db } = await world();
  const before = await counts(db);
  let reads = 0;
  const spy = { prepare: (...a) => { reads += 1; return db.prepare(...a); } };
  assert.deepEqual(await ml.autoWaiver(spy, BEFORE), { ran: false, why: 'before the deadline' });
  assert.equal(reads, 0);
  assert.deepEqual(await counts(db), before);
  assert.equal(ml.AUTO_WAIVER_AT.toISOString(), '2026-12-18T08:00:00.000Z');
});

test('the dry run counts per director and writes nothing', async () => {
  const { db } = await world();
  const before = await counts(db);
  const r = await ml.autoWaiverDryRun(db, BEFORE);
  assert.equal(r.dryRun, true);
  assert.equal(r.due, false);
  const by = Object.fromEntries(r.directors.map((d) => [d.code, d]));
  assert.deepEqual([by.JS.own, by.JS.passed, by.JS.shared], [1, 0, 1]);
  assert.deepEqual([by.MC.own, by.MC.passed, by.MC.shared], [0, 1, 1]);
  assert.deepEqual([by.AB.own, by.AB.shared], [1, 0], 'Aleksejs\'s own go; his shared list stays whole for the final pass');
  assert.equal(by.Alma.shared, 0, 'his own waiver is not his to mark');
  assert.equal(r.kept.blackList, 1, 'JS\'s person at a company MC said No to');
  assert.deepEqual(await counts(db), before, 'the dry run writes nothing');
});

test('after: undecided to Waiver, decided untouched, the black list untouched, Aleksejs sees them; a second run is a no-op', async () => {
  const { db, w } = await world();
  const r = await ml.autoWaiver(db, AFTER);
  assert.equal(r.ran, true);
  assert.equal(r.partial, false);
  const shared = await openW(db);
  for (const id of [w.open, w.passed, w.shared, w.ab]) assert.ok(shared.includes(id), id + ' on the shared list');
  for (const id of [w.invited, w.no, w.noWay, w.bl, w.bl2]) assert.ok(!shared.includes(id), id + ' untouched');
  const JS = await ml.myList(db, 'JS');
  assert.ok(JS.groups.some((g) => g.people.some((p) => p.id === w.invited && p.decision === 'invite')));
  assert.ok(JS.groups.some((g) => g.people.some((p) => p.id === w.bl2)), 'the black-listed person stays where he is');
  assert.equal((await ml.myList(db, 'MC')).passedToYou.length, 0);
  assert.equal(JS.shared.find((x) => x.id === w.shared).hidden, true, 'the Shared Waiver mark');
  const AB = await ml.myList(db, 'AB');
  for (const id of [w.open, w.passed, w.shared]) assert.equal(AB.shared.find((x) => x.id === id).hidden, false, 'Aleksejs sees ' + id);
  const marks = await db.prepare('SELECT sender FROM tc_go_reminders WHERE kind = ?').all(ml.AUTO_WAIVER_KIND);
  assert.equal(marks.length, 6, 'one marker per director');
  const before = await counts(db);
  assert.deepEqual(await ml.autoWaiver(db, new Date('2026-12-18T08:10:00Z')), { ran: false, why: 'done already' });
  assert.deepEqual(await counts(db), before);
  const dry = await ml.autoWaiverDryRun(db, AFTER);
  assert.equal(dry.total, 0, 'nothing undecided is left');
});

test('a run cut short by time goes on next time, never twice', async () => {
  const { db, w } = await world();
  const r = await ml.autoWaiver(db, AFTER, -1);
  assert.equal(r.partial, true);
  await ml.autoWaiver(db, new Date('2026-12-18T08:10:00Z'));
  const shared = await openW(db);
  for (const id of [w.open, w.passed, w.shared, w.ab]) assert.ok(shared.includes(id));
  assert.equal(Number((await db.prepare("SELECT COUNT(*) AS n FROM tc_go_waivers WHERE state = 'open'").get()).n), 4);
});

test('the cron route: no new cron, CRON_SECRET first; the admin dry run is admin-only and GET-only', () => {
  assert.ok(CRON.indexOf('authoriseCron(') < CRON.indexOf('autoWaiver(db)'));
  const at = SERVER.indexOf("if (p === '/api/admin/tc/go/auto-waiver') {");
  assert.ok(at > 0);
  const block = SERVER.slice(at, at + 400);
  assert.ok(block.indexOf('if (!admin) return refuseNotAdmin(res);') < block.indexOf("if (req.method !== 'GET') return json(res, 405"));
  assert.ok(block.indexOf("if (req.method !== 'GET') return json(res, 405") < block.indexOf('autoWaiverDryRun'));
});

test('the last round letter goes to exactly the directors the auto-waiver moves contacts for, minus Aleksejs Bogdaņecs', async () => {
  const { db } = await world();
  const dry = await ml.autoWaiverDryRun(db, BEFORE);
  const want = dry.directors.filter((d) => d.total > 0 && d.code !== 'AB').map((d) => d.code);
  const r = await pass.lastCall(db, await ml.autoWaiverOpen(db), null, BEFORE, 'round');
  assert.deepEqual(r.mails.map((m) => m.code), want);
  assert.ok(want.includes('DS') && want.includes('JS'), 'Dmitrijs (shared only) and Jānis get it');
  assert.ok(dry.directors.find((d) => d.code === 'AB').total > 0 && !want.includes('AB'), 'Aleksejs Bogdaņecs has some and still gets none');
  assert.equal(r.mails.find((m) => m.code === 'DS').greeting, 'Labdien, Dmitrij!');
  for (const m of r.mails) assert.equal(m.waiver, dry.directors.find((d) => d.code === m.code).total);
  // a director with only a black-listed person passed to him (the old rule counted him) gets nothing now
  const db2 = await openDb();
  const blk = await row(db2, 'MC', 'Only Blocked', 'Blocked Two Holding');
  const L = await ml.myList(db2, 'MC');
  await ml.saveState(db2, 'MC', { picks: { [keyOf(L, blk)]: { decision: 'no', way: null } }, out: [], moves: {} }, 'test');
  const other = await row(db2, 'Marcis', 'Other Blocked', 'Blocked Two Holding');
  await pass.passOn(db2, 'Marcis', other, 'JS', 'test', SETUP);
  assert.equal((await ml.openCounts(db2, 'JS')).passed, 1, 'the old rule saw one open');
  assert.ok(!(await pass.lastCall(db2, await ml.autoWaiverOpen(db2), null, BEFORE, 'round')).mails.some((m) => m.code === 'JS'));
});
