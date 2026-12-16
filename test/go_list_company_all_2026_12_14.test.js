// BULK WITH TICKS on My Grand Opening list (Aleksejs 14.12.2026; his picks 14.12 "Build it (Recommended)", "make it possible to do
// bulk actions! with ticks.", "for everyone make this update", "dont invite or pass on to someone else or waiver", "nononon make
// better dont invite"): ticks on people (across companies) and on the shared list; one bar runs the existing per-person routes.
// Don't invite on the shared list hides a person for the owner who pressed it only. Every person is invented.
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
const row = (db, ch, sender, name, company) => db.prepare(`INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, first_name, company, email, link_code, mail_kind, loaded_at)
  VALUES (?,?,?,?,?,?,?,?,?)`).run(ch, sender, name, name.split(' ')[0], company, name.split(' ')[0].toLowerCase() + '@example.com', 'code' + ch, 'invite', '2026-12-14T08:00:00Z');
const plain = (x) => JSON.parse(JSON.stringify(x));   // out of the vm's realm

// the page's own bulk code, run in a vm against a fake server
function page(refuse = {}) {
  const a = APP.indexOf('const TCML_ALREADY ='), b = APP.indexOf('\n}\n', APP.indexOf('async function tcMlBulkRun(')) + 3;
  const calls = [], asked = [];
  const T_ML = { code: 'Marcis', demo: false, dirty: false, tick: new Set(), wtick: new Set(), ctick: new Set(), ptick: new Set(), undo: [], W: { out: [] }, base: { groups: [], owners: [], shared: [] } };
  const ctx = { T_ML, calls, asked, tcN: String, esc: String, mlClone: (x) => JSON.parse(JSON.stringify(x)),
    mlApply: (W, act) => ({ ...W, out: [...W.out, act.id] }), tcMlMarkDirty: () => { T_ML.dirty = true; },
    tcMlAsk: (title, line, yes, onYes) => { asked.push(title); onYes(); },
    tcMlSure: (title, line, yes, onYes) => { asked.push(title); onYes(); }, tcMlPersonOf: () => null,
    post: async (url, body) => { calls.push([url.split('/').pop(), body.id, body.to ?? null]); if (refuse[body.id]) throw new Error(refuse[body.id]); return { ok: true }; },
    tcMlAutosave: async () => {}, tcMlReload: async () => {}, tcMlDraw: () => {} };
  vm.createContext(ctx);
  vm.runInContext(APP.slice(a, b) + '\nObject.assign(this, { tcMlTick, tcWvTick, tcMlBulkOutAsk, tcMlBulkWvAsk, tcWvBulkHideAsk, tcWvBulkRun, tcMlBulkRun });', ctx);
  ctx.settle = () => new Promise((r) => setTimeout(r, 0));
  return ctx;
}

test('every list owner gets the ticks: the tick, Tick all and the bar depend on nobody\'s name or code', () => {
  const tile = APP.slice(APP.indexOf('// BULK WITH TICKS (his picks 14.12.2026'), APP.indexOf('const ppl = open ?'));
  assert.ok(tile.includes('<label class="tcrv-tick"><input type="checkbox"') && tile.includes(' Tick all</label>'));
  assert.doesNotMatch(tile, /T_ML\.code|\bAB\b|Aleksejs|admin/);
  assert.ok(APP.includes('<div class="tcml-tiles">${shown.length ? tcMlLetters(shown, tile)') && APP.includes('</div>${tcMlBulkBar()}`;'));
  assert.ok(APP.includes('<div class="tcrv-bulk tcml-bulk" role="region" aria-label="Chosen">'), 'the 20.10 Table with bulk bar, no new look');
  const bar = APP.slice(APP.indexOf('function tcMlBulkBar()'), APP.indexOf('const tcMlWho ='));
  // HIS PICK 16.12.2026: no more Pass on; the shared list bar is Take onto my list + Waiver
  assert.ok(bar.indexOf(">Don't invite<") < bar.indexOf('>Waiver<') && !bar.includes('>Pass on<'), 'his order');
  assert.ok(bar.includes(`onclick="tcWvBulkRun('take')">Take onto my list</button><button type="button" class="btn tcrv-place" onclick="tcWvBulkRun('waiver')">Waiver<`), 'the shared list bar');
});

test('bulk moves only the ticked people, across companies; ticking one list clears the other', async () => {
  const c = page();
  c.tcMlTick([1, 2], true);          // company A
  c.tcMlTick([7], true);             // company B
  c.tcMlTick([2], false);
  c.tcWvTick([50], true);
  assert.deepEqual(plain([...c.T_ML.tick]), [], 'a shared list tick clears the list ticks');
  c.tcMlTick([1, 7, 9], true);
  assert.equal(c.T_ML.wtick.size, 0);
  c.tcMlBulkWvAsk();
  await c.settle();
  assert.deepEqual(plain(c.calls), [['waiver', 1, null], ['waiver', 7, null], ['waiver', 9, null]]);
  assert.equal(c.T_ML.tick.size, 0, 'the ticks clear after');
  const d = page();
  d.tcMlTick([3, 4], true);
  await d.tcMlBulkRun([...d.T_ML.tick], 'pass', 'JS', 'Jānis');
  assert.deepEqual(plain(d.calls), [['pass', 3, 'JS'], ['pass', 4, 'JS']]);
});

test("Don't invite on the list = the per-person Leave out on each ticked person, asked once, one Undo", () => {
  const c = page();
  c.T_ML.W.out = [5];
  c.tcMlTick([4, 5, 6], true);
  c.tcMlBulkOutAsk();
  assert.deepEqual(plain(c.asked), ["Don't invite?"]);
  assert.deepEqual(plain(c.T_ML.W.out), [5, 4, 6], 'one already out stays out (Leave out toggles, so it is not applied twice)');
  assert.equal(c.T_ML.undo.length, 1);
  assert.equal(c.calls.length, 0, 'saved by the normal autosave, no route of its own');
});

test('a person already moved meanwhile is skipped quietly; any other refusal is said on the page', async () => {
  let c = page({ 1: 'This person is already on the shared list.' });
  await c.tcMlBulkRun([1, 2], 'waiver');
  assert.equal(c.calls.length, 2, 'the rest still moves');
  assert.equal(c.T_ML.error, '');
  c = page({ 2: 'A colleague has just taken this person.' });
  await c.tcMlBulkRun([1, 2], 'take');
  assert.equal(c.T_ML.error, '');
  c = page({ 2: 'This list is not yours.' });
  await c.tcMlBulkRun([1, 2], 'waiver');
  assert.equal(c.T_ML.error, '1 not moved: This list is not yours.');
});

test('the server: bulk waiver of ticked people across two companies; a second run is refused with the words the page skips', async () => {
  const db = await openDb();
  const a1 = Number((await row(db, 'A1', 'Marcis', 'Anna Tick', 'Alpha Example')).lastInsertRowid);
  const a2 = Number((await row(db, 'A2', 'Marcis', 'Arvis Tick', 'Alpha Example')).lastInsertRowid);
  const b1 = Number((await row(db, 'B1', 'Marcis', 'Berta Tick', 'Beta Example')).lastInsertRowid);
  for (const id of [a1, b1]) await pass.waive(db, 'Marcis', id, 'Mārcis');
  const L = await ml.myList(db, 'Marcis');
  assert.deepEqual(L.groups.flatMap((g) => g.people.map((p) => Number(p.id))), [a2], 'only the unticked one stays');
  const again = await pass.waive(db, 'Marcis', a1, 'Mārcis').then(() => '', (e) => e.message);
  assert.match(again, new RegExp(APP.match(/const TCML_ALREADY = \/(.+)\/;/)[1]));
});

test("the server: Don't invite on the shared list hides the person for the presser only; the other owner still sees and takes him", async () => {
  const db = await openDb();
  const id = Number((await row(db, 'S1', 'Marcis', 'Sandra Shared', 'Shared Example')).lastInsertRowid);
  const id2 = Number((await row(db, 'S2', 'Marcis', 'Sergejs Shared', 'Shared Example')).lastInsertRowid);
  for (const x of [id, id2]) await pass.waive(db, 'Marcis', x, 'Mārcis');
  assert.equal((await ml.myList(db, 'JS')).shared.length, 2);
  assert.equal((await ml.myList(db, 'AB')).shared.length, 2);
  await pass.hide(db, 'JS', id, 'Jānis');
  await pass.hide(db, 'JS', id, 'Jānis');   // twice is harmless
  // since HIS PLAN 14.12 step 3 the server sends his hidden ones flagged; the page leaves them out unless Show hidden is on
  assert.deepEqual((await ml.myList(db, 'JS')).shared.filter((x) => !x.hidden).map((x) => x.id), [id2], 'hidden for the presser, "Shared list · N" drops');
  assert.deepEqual((await ml.myList(db, 'JS')).shared.filter((x) => x.hidden).map((x) => x.id), [id], 'flagged, for Show hidden');
  assert.deepEqual((await ml.myList(db, 'AB')).shared.filter((x) => !x.hidden).map((x) => x.id).sort(), [id, id2].sort(), 'still there for another owner');
  assert.equal((await pass.take(db, 'AB', id, 'Aleksejs')).to, 'AB', 'and he can take him');
  assert.equal((await ml.myList(db, 'AB')).people, 1);
  const hides = await db.prepare("SELECT sender, decision FROM tc_go_company_picks WHERE company_key LIKE 'hide:%'").all();
  assert.deepEqual(plain(hides), [{ sender: 'JS', decision: null }], 'one row, no decision, nothing deleted');
  assert.ok(!(await ml.decidedKeys(db)).has('JS|hide:' + id), 'never counts as a decided company');
  await assert.rejects(pass.hide(db, 'JS', id, 'Jānis'), /not on the shared list any more/, 'once taken, there is nothing to hide');
  await assert.rejects(pass.hide(db, 'NOPE', id2, 'x'), /no such list/);
});

test('the route: /hide sits on the mylist route with its sign-in and list-owner check', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
  assert.ok(src.includes("'/api/tc/go/mylist/take', '/api/tc/go/mylist/hide', '/api/tc/go/mylist/undo'].includes(p) && req.method === 'POST'"));
  assert.ok(src.includes("if (p.endsWith('/hide')) return json(res, 200, await tcgopass.hide(db, code, Number(b.id), actor));"));
});

// COMPANY TICKS (his words 14.12.2026 "kompanijam ari bulk actions"): the tile's own choices for every ticked company at once
function coPage() {
  const s = (from, to) => APP.slice(APP.indexOf(from), APP.indexOf(to));
  const src = s('const ML_PHYSICAL =', '/** The same state whatever the order')
    + s('const mlDecided =', 'function tcMlFinish(')
    + s('function tcMlCoTick(', 'function tcMlBulkBar(');
  let saves = 0;
  const base = { groups: [
    { key: 'a', name: 'Alpha Example', noBy: [], people: [{ id: 1 }, { id: 2, fresh: 1 }] },
    { key: 'b', name: 'Beta Example', noBy: [], people: [{ id: 3 }] },
    { key: 'c', name: 'Gamma Example', noBy: ['Jānis Sticenko'], people: [{ id: 4 }] },
    { key: 'd', name: 'Delta Example', noBy: [], people: [{ id: 5 }] } ] };
  const T_ML = { base, W: { picks: { d: { decision: 'invite', way: 'digital' } }, out: [], moves: {}, settled: [] }, undo: [], edit: new Set(), open: new Set(), tick: new Set([9]), wtick: new Set(), ctick: new Set(), ptick: new Set(), said: '' };
  const ctx = { T_ML, tcN: String, mlPostcard: () => false, tcMlDraw: () => {}, tcMlMarkDirty: () => { saves += 1; } };
  vm.createContext(ctx);
  vm.runInContext(src + '\nObject.assign(this, { tcMlCoTick, tcMlCoBulk, mlView });', ctx);
  ctx.saves = () => saves;
  ctx.view = () => Object.fromEntries(ctx.mlView(T_ML.base, T_ML.W).groups.map((g) => [g.key, g.decision || null]));
  return ctx;
}

test('company ticks: Invite / No reach the ticked companies only, one Undo and one autosave each press; a set never toggles back', () => {
  const c = coPage();
  c.tcMlCoTick(['a', 'd'], true);
  assert.equal(c.T_ML.tick.size, 0, 'a company tick clears the people ticks');
  c.tcMlCoBulk('invite');
  assert.deepEqual(plain(c.view()), { a: 'invite', b: null, c: null, d: 'invite' }, 'Delta was invited already and stays invited');
  assert.equal(c.T_ML.undo.length, 1);
  assert.equal(c.saves(), 1);
  c.tcMlCoBulk('no');
  assert.deepEqual(plain(c.view()), { a: 'no', b: null, c: null, d: 'no' });
  assert.equal(c.saves(), 2);
  c.tcMlCoBulk('done');
  assert.deepEqual(plain(c.T_ML.W.settled), [2], 'Done settles the waiting new person, as tcMlFinish does');
  assert.equal(c.T_ML.edit.size, 0, 'Done folds them');
  assert.equal(c.T_ML.ctick.size, 0);
});

test('company ticks: a company another director said No to is skipped and said; Done on an undecided one is skipped too', () => {
  const c = coPage();
  c.tcMlCoTick(['b', 'c'], true);
  c.tcMlCoBulk('invite');
  assert.deepEqual(plain(c.view()), { a: null, b: 'invite', c: null, d: 'invite' });
  assert.equal(c.T_ML.said, '1 not changed: Gamma Example: No from Jānis Sticenko');
  const d = coPage();
  d.tcMlCoTick(['a'], true);
  d.tcMlCoBulk('done');
  assert.match(d.T_ML.said, /^1 not changed: Alpha Example: choose Digital Invitation or No first$/);
  assert.equal(d.saves(), 0, 'nothing changed, nothing saved');
  assert.ok(APP.includes('<label class="tcrv-tick tcml-ctick"><input type="checkbox" aria-label="Tick ${esc(g.name)}"'));
  assert.equal(APP.split('${drop}>${ctk}<b>${esc(g.name)}</b>').length - 1, 3, 'the tick on every tile: open, done and No card');
});
