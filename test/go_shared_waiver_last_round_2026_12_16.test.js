// HIS PICK 16.12.2026 ("Shared list = Take onto my list + Waiver; no more Pass on", then "uztaisi, lai būtu šādi"):
// (1) a Shared list card has Take onto my list + Waiver; Waiver there is the existing waiver route, kept as the per-director hide mark;
// (2) the last round letter, a dry run until the explicit send; (3) the black-listed companies stay out of all of it.
// Nothing is sent by these tests (the sender is a fake); every person and company is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './security_helpers.js';

const { openDb } = await import('../src/db.js');
const ml = await import('../src/tcmylist.js');
const pass = await import('../src/tcgopass.js');
const { TC } = await import('../src/tc.js');
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
const S2 = TC.grandOpening.stage2.senders;
let n = 0;
const row = async (db, sender, name, company = name + ' Example Co') => Number((await db.prepare(`INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, first_name, company, email, link_code, mail_kind, loaded_at)
  VALUES (?,?,?,?,?,?,?,?,?)`).run('LR' + (++n), sender, name, name.split(' ')[0], company, 'lr' + n + '@example.com', 'lrcode' + n, 'invite', '2026-12-16T08:00:00Z')).lastInsertRowid);
const open = (db) => (c) => ml.openCounts(db, c);
const plain = (x) => JSON.parse(JSON.stringify(x));
const COUNT_TABLES = ['tc_go_reminders', 'tc_go_waivers', 'tc_go_passes', 'tc_go_company_picks', 'tc_go_stage2', 'tc_go_people_out', 'tc_go_saves'];
const counts = async (db) => Object.fromEntries(await Promise.all(COUNT_TABLES.map(async (t) => [t, Number((await db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).n)])));
const onList = (L, id) => L.groups.some((g) => g.people.some((p) => Number(p.id) === Number(id)));

test('Waiver on a Shared card: the same waiver route; he stays on the shared list for colleagues and leaves this director\'s view, with Undo', async () => {
  const db = await openDb();
  const id = await row(db, 'AB', 'Sven Example');
  await pass.waive(db, 'AB', id, 'test');
  assert.deepEqual(await pass.waive(db, 'JS', id, 'test'), { state: 'hidden' }, 'JS does not know him either');
  assert.equal((await ml.myList(db, 'JS')).shared.find((x) => x.id === id).hidden, true, 'off his view (Show hidden brings him back)');
  assert.equal((await ml.myList(db, 'MC')).shared.find((x) => x.id === id).hidden, false, 'colleagues still see him');
  assert.equal(Number((await db.prepare("SELECT COUNT(*) AS n FROM tc_go_waivers WHERE stage2_id = ? AND state = 'open'").get(id)).n), 1, 'one shared-list entry, unchanged');
  assert.ok(!onList(await ml.myList(db, 'JS'), id) && !onList(await ml.myList(db, 'AB'), id), 'nobody\'s list gains or regains him');
  await pass.undo(db, 'JS', id, 'hide', '', 'test');
  assert.equal((await ml.myList(db, 'JS')).shared.find((x) => x.id === id).hidden, false, 'Undo');
  // the one who put him there has nothing to waive; a code that is not a list is refused
  await assert.rejects(pass.waive(db, 'AB', id, 'test'), /already on the shared list/);
  await assert.rejects(pass.waive(db, 'NOBODY', id, 'test'), /already on the shared list/);
  // taken by a colleague: no Waiver from the shared list any more
  await pass.take(db, 'MC', id, 'test');
  await assert.rejects(pass.waive(db, 'JS', id, 'test'), /Only the list this person is on/);
});

test('the Waiver route is guarded the same way as before: one of the list routes behind the owner check, calling tcgopass.waive', () => {
  const at = SERVER.indexOf("['/api/tc/go/mylist/pass', '/api/tc/go/mylist/accept', '/api/tc/go/mylist/waiver',");
  assert.ok(at > 0);
  const block = SERVER.slice(at, SERVER.indexOf('// ADD EMAIL on a list', at));
  assert.ok(block.indexOf("if (!tcmylist.mayOpen(me, admin, code)) return json(res, 403, { error: 'This list is not yours.' });") < block.indexOf("p.endsWith('/waiver')"));
  assert.ok(block.includes("if (p.endsWith('/waiver')) return json(res, 200, await tcgopass.waive(db, code, Number(b.id), actor));"));
});

test('the page: Shared cards Take onto my list + Waiver; Pass on is offered nowhere on My list', () => {
  const wv = APP.slice(APP.indexOf('function tcWvSection() {'), APP.indexOf('// one person, the way the bar does it'));
  assert.ok(wv.includes(`onclick="tcMlBulkRun([\${Number(x.id)}], 'take')">Take onto my list</button>\${x.hidden || x.mine ? '' : \`<button type="button" class="btn sm ghost" onclick="tcMlBulkRun([\${Number(x.id)}], 'waiver')">Waiver</button>\`}`));
  const list = APP.slice(APP.indexOf('function tcPoSection() {'), APP.indexOf('const tcMlWho ='));
  assert.doesNotMatch(list, />Pass on<\/button>/);
  assert.doesNotMatch(APP, /tcMlTip\('passOn'\)\} onclick/, 'not on the own list either');
  // the Undo of a Shared Waiver is the hide one
  assert.ok(APP.includes("if (how === 'waiver' && ids.length && ids.every((id) => (B.shared || []).some((x) => x.id === Number(id)))) how = 'hide';"));
});

// a black-listed company (16.12.2026): a GO "no" mark from one director, its people scratched out; invented here
async function blackListed(db) {
  const bl = await row(db, 'AB', 'Blocked Person', 'Blocked Example Holding');
  const bl2 = await row(db, 'JS', 'Second Blocked', 'Blocked Example Holding');
  const L = await ml.myList(db, 'AB');
  const key = L.groups.find((g) => g.people.some((p) => p.id === bl)).key;
  await ml.saveState(db, 'AB', { picks: { [key]: { decision: 'no', way: null } }, out: [bl], moves: {} }, 'test');
  return { bl, bl2 };
}

test('black list: nothing here resurfaces a black-listed or "no" marked person or company, in any list or the letter', async () => {
  const db = await openDb();
  const { bl, bl2 } = await blackListed(db);
  const sh = await row(db, 'MC', 'Shared Example');
  await pass.waive(db, 'MC', sh, 'test');
  await pass.waive(db, 'JS', sh, 'test');   // a Shared Waiver
  for (const s of S2) {
    const L = await ml.myList(db, s.code);
    assert.ok(!L.shared.some((x) => x.id === bl || x.id === bl2), s.code + ': not on the shared list');
    assert.ok(!L.passedToYou.some((x) => x.id === bl || x.id === bl2), s.code + ': not passed to anyone');
    for (const g of L.groups) if (g.people.some((p) => p.id === bl || p.id === bl2)) assert.ok(g.decision === 'no' || g.noBy.length, s.code + ': still No');
  }
  // JS has only the black-listed company open: he is no recipient; AB decided it: neither
  const r = await pass.lastCall(db, await ml.autoWaiverOpen(db), null, new Date(), 'round');
  assert.deepEqual((await open(db)('JS')).companies, 0);
  assert.ok(!r.mails.some((m) => m.code === 'JS' || m.code === 'AB'), 'no letter for a list whose only open company is black-listed');
});

async function lists() {
  const db = await openDb();
  for (let i = 0; i < 2; i++) await row(db, 'AB', 'Alfa Example' + i);
  const passed = await row(db, 'JS', 'Paul Passed');
  await pass.passOn(db, 'JS', passed, 'MC', 'test');   // a pass from before 16.12 still waiting: MC has someone open
  await row(db, 'Marcis', 'Done Example');
  const L = await ml.myList(db, 'Marcis');
  await ml.saveState(db, 'Marcis', { picks: Object.fromEntries(L.groups.map((g) => [g.key, { decision: 'no', way: null }])), out: [], moves: {} }, 'test');
  await row(db, 'DS', 'Final Example');
  return db;
}

test('the last round dry run: recipients from the data, his text word for word, no count in it; sends nothing and writes nothing', async () => {
  const db = await lists();
  const before = await counts(db);
  const r = await pass.lastCall(db, await ml.autoWaiverOpen(db), null, new Date(), 'round');
  assert.equal(r.dryRun, true);
  assert.deepEqual(r.mails.map((m) => m.code), ['DS', 'MC'], 'still to decide or passed to him; a done list (Marcis) and JS (passed him on) get nothing');
  assert.deepEqual(plain(r.notSent.map((x) => x.code)), ['AB'], 'his pick 16.12: Aleksejs Bogdaņecs does the final pass; Dmitrijs gets this letter');
  const ds = r.mails.find((m) => m.code === 'DS');
  assert.equal(ds.subject, 'Grand Opening: pēdējais saraksta apgājiens');
  assert.equal(ds.greeting, 'Labdien, Dmitrij!');
  assert.equal(ds.text, 'Labdien, Dmitrij!\n\n'
    + 'Lūdzu, vēlreiz izejiet savu Grand Opening sarakstu Intake: https://intake.novikontas.org/#/tc/mylist/DS.\n\n'
    + 'Katram kontaktam ir divas iespējas: Invite, ja pazīstat, vai Waiver, ja neatpazīstat. Citiem vairs neko nenododam.\n\n'
    + 'Ja līdz piektdienai, 18.12. plkst. 10:00 kontakts nav izlemts, tas automātiski nonāk Waiver.\n\n'
    + 'Pēc tam Aleksejs pēdējo reizi iziet visu sarakstu, un ielūgumi aiziet.\n\n'
    + 'Paldies!\n\nŠī ir automātiska Intake ziņa.\n');
  assert.equal(r.mails.find((m) => m.code === 'MC').greeting, 'Labdien, Māri!');
  for (const m of r.mails) assert.doesNotMatch(m.text, /\d+ (uzņēm|cilvēk)/, 'no open count in the letter');
  assert.deepEqual(await counts(db), before, 'the dry run writes nothing');
  const page = pass.lastCallPage(r, (x) => String(x).replace(/</g, '&lt;'));
  assert.ok(page.includes('<title>Last round, dry run</title>') && page.includes('Last round, dry run: 2 directors · nothing is sent'));
  assert.ok(page.includes('Greeting: Labdien, Dmitrij!') && page.includes('Greeting: Labdien, Māri!'), 'the dry run shows every greeting');
});

test('the last round send, only with a sender: each director once, its own kind; the 14.12 last call does not count for it', async () => {
  const db = await lists();
  await db.prepare("INSERT INTO tc_go_reminders (sender, kind, sent_at, companies, passed) VALUES ('MC','last_call_final','2026-12-14T10:00:00Z',2,0)").run();
  const sent = [];
  const fake = async (m) => { sent.push(m.subject); return { ok: true }; };
  assert.equal((await pass.lastCall(db, await ml.autoWaiverOpen(db), fake, new Date(), 'round')).sent, 2);
  assert.equal((await pass.lastCall(db, await ml.autoWaiverOpen(db), fake, new Date(), 'round')).sent, 0, 'never twice');
  assert.deepEqual(sent, ['Grand Opening: pēdējais saraksta apgājiens', 'Grand Opening: pēdējais saraksta apgājiens']);
  assert.equal(Number((await db.prepare("SELECT COUNT(*) AS n FROM tc_go_reminders WHERE kind = 'last_round_2026_12_16'").get()).n), 2);
  assert.throws(() => pass.letterOf('constructor'), /no such letter/);
});

test('the route: admins only; GET (?letter=round) is the dry run; only POST {"send": true} sends; an unknown letter is refused', () => {
  const at = SERVER.indexOf("if (p === '/api/admin/tc/go/last-call'");
  const block = SERVER.slice(at, SERVER.indexOf('// THE TILDA CARDS ALREADY WAITING', at));
  assert.ok(block.indexOf('if (!admin) return refuseNotAdmin(res);') < block.indexOf('const letter'));
  assert.ok(block.includes("if (!Object.hasOwn(tcgopass.LETTERS, letter)) return json(res, 400, { error: 'There is no such letter.' });"));
  assert.ok(block.includes("const send = req.method === 'POST' && b.send === true ?"), 'a GET never sends');
  assert.ok(block.includes('await tcgopass.lastCall(db, open, send ? (mail) => send(db, mail) : null, new Date(), letter);'));
  assert.ok(block.includes("const open = letter === 'round' ? await tcmylist.autoWaiverOpen(db) : (code) => tcmylist.openCounts(db, code);"), 'the round letter reads the auto-waiver');
});
