// GO LIST CLOSE-OUT, HIS PLAN 14.12.2026 ("Saglaba so planu! visam jabut gatavam prieks si"): (1) a last call email to every
// director with something open, a dry run until his word "sūti"; (2) Passed to you in bulk: Accept / Don't invite / Pass on;
// (3) every waiver can be double-checked: Show hidden. Nothing is sent by these tests (the sender is a fake); every person is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT } from './security_helpers.js';

const { openDb } = await import('../src/db.js');
const ml = await import('../src/tcmylist.js');
const pass = await import('../src/tcgopass.js');
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
let n = 0;
const row = (db, sender, name) => db.prepare(`INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, first_name, company, email, link_code, mail_kind, loaded_at)
  VALUES (?,?,?,?,?,?,?,?,?)`).run('C' + (++n), sender, name, name.split(' ')[0], name + ' Example Co', 'p' + n + '@example.com', 'code' + n, 'invite', '2026-12-14T08:00:00Z');
const plain = (x) => JSON.parse(JSON.stringify(x));
const open = (db) => (c) => ml.openCounts(db, c);

async function lists() {
  const db = await openDb();
  for (let i = 0; i < 3; i++) await row(db, 'AB', 'Alfa' + i);
  await row(db, 'JS', 'Jura');
  const passed = Number((await row(db, 'JS', 'Pauls Passed')).lastInsertRowid);
  await pass.passOn(db, 'JS', passed, 'AB', 'test');
  await row(db, 'MC', 'Done Person');
  const L = await ml.myList(db, 'MC');
  await ml.saveState(db, 'MC', { picks: Object.fromEntries(L.groups.map((g) => [g.key, { decision: 'no', way: null }])), out: [], moves: {} }, 'test');
  return db;
}

test('1. the dry run: one email per director with something open, his own counts and link; a done list gets none; nothing is sent or stamped', async () => {
  const db = await lists();
  const r = await pass.lastCall(db, open(db));
  assert.equal(r.dryRun, true);
  assert.deepEqual(plain(r.mails.map((m) => [m.code, m.companies, m.passed])), [['AB', 3, 1], ['JS', 1, 0]]);
  const ab = r.mails[0];
  assert.match(ab.text, /^Tavā Grand Opening sarakstā vēl palicis:\n\nVēl jāizlemj: 3 uzņēmumi\nNodoti tev: 1 cilvēks\nLūdzu izdari līdz piektdienai, 18\. decembrim\.\n\nhttps:\/\/intake\.novikontas\.org\/#\/tc\/mylist\/AB\n\nŠī ir automātiska Intake ziņa\.\n$/);
  assert.equal(ab.subject, 'Intake: pēdējais atgādinājums par Grand Opening sarakstu');
  assert.doesNotMatch(r.mails[1].text, /Nodoti tev/, 'no line for a zero');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM tc_go_reminders').get()).n, 0, 'a dry run writes nothing');
  const page = pass.lastCallPage(r, (x) => String(x).replace(/</g, '&lt;'));
  assert.ok(page.includes('Last call, dry run: 2 directors · nothing is sent'));
});

test('1. the send, only when asked: each director once; a second run sends nobody again', async () => {
  const db = await lists();
  const sent = [];
  const fake = async (m) => { sent.push(m.subject); return { ok: true }; };
  assert.equal((await pass.lastCall(db, open(db), fake)).sent, 2);
  assert.equal((await pass.lastCall(db, open(db), fake)).sent, 0);
  assert.equal(sent.length, 2);
  assert.ok((await pass.lastCall(db, open(db))).mails.every((m) => m.sentBefore), 'the dry run then says already sent');
});

test('1. the route: admins only; GET is the dry run, only POST {"send": true} sends', () => {
  const at = SERVER.indexOf("if (p === '/api/admin/tc/go/last-call'");
  const block = SERVER.slice(at, SERVER.indexOf('// THE TILDA CARDS ALREADY WAITING', at));
  assert.ok(at > 0 && block.includes('const admin = await adminOf(req);\n      if (!admin) return refuseNotAdmin(res);'));
  assert.ok(block.includes("req.method === 'POST' && b.send === true ?"), 'a GET never sends');
});

// the page's own bulk code, run in a vm against a fake server
function page(onListAfter = []) {
  const a = APP.indexOf('const TCML_ALREADY ='), b = APP.indexOf('\n}\n', APP.indexOf('async function tcMlBulkRun(')) + 3;
  const calls = [];
  let T_ML = { code: 'AB', demo: false, dirty: false, tick: new Set(), wtick: new Set(), ctick: new Set(), ptick: new Set(), undo: [], W: { out: [] },
    base: { groups: [], owners: [], shared: [], passedToYou: [] } };
  const ctx = { calls, tcN: String, esc: String, mlClone: (x) => JSON.parse(JSON.stringify(x)),
    mlApply: (W, act) => ({ ...W, out: [...W.out, act.id] }), tcMlMarkDirty: () => { ctx.T_ML.dirty = true; ctx.saved = (ctx.saved || 0) + 1; },
    tcMlAsk: (title, line, yes, onYes) => onYes(), tcMlSure: (title, line, yes, onYes) => onYes(), tcMlPersonOf: () => null,
    post: async (url, body) => { calls.push([url.split('/').pop(), body.id]); return { ok: true }; },
    tcMlAutosave: async () => {}, tcMlDraw: () => {},
    // the reload brings a fresh list: the accepted people are on it now
    tcMlReload: async () => { ctx.T_ML = T_ML = { ...T_ML, tick: new Set(), wtick: new Set(), ctick: new Set(), ptick: new Set(), undo: [], W: { out: [] },
      base: { ...T_ML.base, groups: [{ key: 'k', people: onListAfter.map((id) => ({ id })) }] } }; } };
  ctx.T_ML = T_ML;
  vm.createContext(ctx);
  vm.runInContext('Object.defineProperty(this, "T_ML", { get: () => this.__t(), set: (v) => this.__s(v) });', Object.assign(ctx, { __t: () => ctx._T, __s: (v) => { ctx._T = v; } }));
  ctx._T = T_ML;
  vm.runInContext(APP.slice(a, b) + '\nObject.assign(this, { tcPoTick, tcMlTick, tcPoBulkAcceptAsk, tcMlBulkRun });', ctx);
  return ctx;
}

test('2. Passed to you: ticks; Accept and Don\'t invite run the accept route for the ticked only; Don\'t invite then leaves them out, one Undo', async () => {
  const c = page([11, 12]);
  c.tcPoTick([11, 12, 13], true);
  c.tcPoTick([13], false);
  c.tcMlTick([5], true);
  assert.equal(c._T.ptick.size, 0, 'a list tick clears the Passed to you ticks');
  c.tcPoTick([11, 12], true);
  assert.equal(c._T.tick.size, 0);
  c.tcPoBulkAcceptAsk(true);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(plain(c.calls), [['accept', 11], ['accept', 12]]);
  assert.deepEqual(plain(c._T.W.out), [11, 12], 'on his list, not invited');
  assert.equal(c._T.undo.length, 1);
  const d = page([21]);
  d.tcPoTick([21], true);
  d.tcPoBulkAcceptAsk(false);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(plain(d.calls), [['accept', 21]]);
  assert.deepEqual(plain(d._T.W.out), [], 'Accept invites as the company decides');
});

// HIS PICK 16.12.2026 ("Shared list = Take onto my list + Waiver; no more Pass on"): Pass on is offered nowhere on My list
test('2. the bar and the look: Passed to you has ticks, Tick all and Invite / Don\'t invite / Waiver in the tcrv-bulk bar, no Pass on', () => {
  const sec = APP.slice(APP.indexOf('function tcPoSection() {'), APP.indexOf('// WAIVER (patch 160, Aleksejs'));
  assert.ok(sec.includes('<label class="tcrv-tick"><input type="checkbox"') && sec.includes(' Tick all</label>'));
  const bar = APP.slice(APP.indexOf('  if (pt) return `'), APP.indexOf('  if (c) return `'));
  assert.ok(bar.includes('class="tcrv-bulk tcml-bulk"'));
  assert.ok(bar.indexOf('>Invite<') < bar.indexOf(">Don't invite<") && bar.indexOf(">Don't invite<") < bar.indexOf('>Waiver<'));
  assert.ok(!bar.includes('>Pass on<') && !bar.includes('tcMlBulkPassPick('), 'no Pass on any more');
});

test('2. the server: Pass on of people passed to him goes on down the chain', async () => {
  const db = await lists();
  const id = (await ml.myList(db, 'AB')).passedToYou[0].id;
  await pass.passOn(db, 'AB', id, 'MC', 'test');
  assert.equal((await ml.myList(db, 'AB')).passedToYou.length, 0);
  assert.equal((await ml.myList(db, 'MC')).passedToYou.length, 1);
});

test('3. every waiver can be double-checked: his hidden ones come flagged; Show hidden brings them back, still with Take', async () => {
  const db = await lists();
  const w = Number((await row(db, 'JS', 'Wanda Waiver')).lastInsertRowid);
  await pass.waive(db, 'JS', w, 'test');
  await pass.hide(db, 'AB', w, 'test');
  const mine = (await ml.myList(db, 'AB')).shared;
  assert.deepEqual(plain(mine.map((x) => [x.id, x.hidden])), [[w, true]]);
  assert.deepEqual(plain((await ml.myList(db, 'MC')).shared.map((x) => [x.id, x.hidden])), [[w, false]], 'others never see his hide');
  assert.equal((await pass.take(db, 'AB', w, 'test')).to, 'AB', 'a hidden one can still be taken');
  const sec = APP.slice(APP.indexOf('function tcWvSection() {'), APP.indexOf('// BULK WITH TICKS (Aleksejs 14.12.2026; his picks'));
  assert.ok(sec.includes("L = A.filter((x) => T_ML.showHidden || !x.hidden)"));
  assert.ok(sec.includes('`Show hidden · ${tcN(hiddenN)}`') && sec.includes("'Hide them again'"));
  assert.ok(sec.includes('<h2>Shared · ${tcN(A.length - hiddenN)}'), 'the count is the visible ones');
  assert.ok(sec.includes("' <em class=\"tcwv-hid\">Hidden</em>'"));
});

test('1. "Except Dmitrijs" (the owner, 14.12.2026): the DS list never gets the last call, in the dry run or the send; the dry run says so', async () => {
  const db = await lists();
  await row(db, 'DS', 'Dora Open');
  const r = await pass.lastCall(db, open(db));
  assert.ok(!r.mails.some((m) => m.code === 'DS'), 'not in the dry run');
  assert.deepEqual(plain(r.notSent), [{ code: 'DS', name: 'Dmitrijs', why: 'his word' }]);
  assert.ok(pass.lastCallPage(r, String).includes('<p class="k">Not sent: Dmitrijs (his word)</p>'));
  const to = [];
  await pass.lastCall(db, open(db), async (m) => { to.push(m.text); return { ok: true }; });
  assert.ok(to.length === 2 && to.every((t) => !t.includes('/tc/mylist/DS')), 'never sent');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM tc_go_reminders WHERE sender = 'DS'").get()).n, 0);
});

test('1. the deadline (his pick 14.12.2026, "Fri 18.12"): one line right after the counts, also when only one count is shown', () => {
  const t = pass.lastCallMail({ code: 'JS' }, { companies: 2, passed: 0 }).text;
  assert.ok(t.includes('Vēl jāizlemj: 2 uzņēmumi\nLūdzu izdari līdz piektdienai, 18. decembrim.\n\nhttps://'));
  assert.equal(t.split('Lūdzu izdari').length, 2, 'once');
});
