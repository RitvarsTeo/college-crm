// WAIVER FOR EVERY DIRECTOR (the owner, 15.12.2026: "I mean all directors in Grand Opening, that have contacts. The waiver list should
// be seen to them, they can take the people in their lists or pass on to someone. also when someone from pass on action, gets a person
// in their list, they have to be able to pass them onto waiver."). Every person here is invented.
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
const CODES = TC.grandOpening.stage2.senders.map((s) => s.code);
let n = 0;
const row = async (db, sender, name) => Number((await db.prepare(`INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, first_name, company, email, link_code, mail_kind, loaded_at)
  VALUES (?,?,?,?,?,?,?,?,?)`).run('W' + (++n), sender, name, name.split(' ')[0], name + ' Example Co', 'w' + n + '@example.com', 'wcode' + n, 'invite', '2026-12-15T08:00:00Z')).lastInsertRowid);
const [A, B, C, D] = CODES;

test('1. every GO director with contacts sees the whole shared list on his own list, each one checked by his code', async () => {
  const db = await openDb();
  for (const c of CODES) await row(db, c, 'Own ' + c);
  const w = await row(db, A, 'Wanda Shared');
  await pass.waive(db, A, w, 'test');
  for (const c of CODES) {
    const L = await ml.myList(db, c);
    assert.ok(L.people > 0, c + ' has contacts');
    assert.deepEqual(L.shared.map((x) => x.id), [w], c + ' sees the shared list');
  }
  const draw = APP.slice(APP.indexOf('${tcPoSection()}${tcWvSection()}') - 4, APP.indexOf('${tcPoSection()}${tcWvSection()}') + 40);
  assert.ok(draw.includes('${tcWvSection()}'), 'the page draws it for every list, no role check');
});

test('2. Pass on from the shared list: he leaves it and is in the colleague\'s Passed to you; never back to who put him there', async () => {
  const db = await openDb();
  const w = await row(db, A, 'Pavel Shared');
  await pass.waive(db, A, w, 'test');
  await assert.rejects(pass.passOn(db, B, w, A, 'test'), /already with that list owner/);
  await assert.rejects(pass.passOn(db, B, w, B, 'test'), /already with that list owner/);
  await assert.rejects(pass.passOn(db, B, w, '', 'test'), /Pick who/);
  assert.deepEqual(await pass.passOn(db, B, w, C, 'test'), { state: 'pending', to: C });
  assert.equal((await ml.myList(db, B)).shared.length, 0, 'off the shared list');
  assert.deepEqual((await ml.myList(db, C)).passedToYou.map((x) => x.id), [w]);
  await assert.rejects(pass.take(db, D, w, 'test'), /not on the shared list any more/);
  assert.equal((await pass.accept(db, C, w, 'test')).to, C);
  assert.ok((await ml.myList(db, C)).groups.some((g) => g.people.some((p) => Number(p.id) === w)), 'on his list after Accept');
});

test('3. a person passed to a director can go on the shared list (pending or accepted); the one who passed him cannot any more', async () => {
  const db = await openDb();
  const p = await row(db, A, 'Rita Passed');
  await pass.passOn(db, A, p, B, 'test');
  await assert.rejects(pass.waive(db, A, p, 'test'), /passed on already/);
  await assert.rejects(pass.waive(db, C, p, 'test'), /Only the list/);
  assert.deepEqual(await pass.waive(db, B, p, 'test'), { state: 'open' });
  assert.equal((await ml.myList(db, B)).passedToYou.length, 0, 'out of Passed to you');
  assert.deepEqual((await ml.myList(db, D)).shared.map((x) => [x.id, x.from]), [[p, B]], 'on the shared list, from him');
  assert.ok(!(await ml.myList(db, A)).groups.some((g) => g.people.some((x) => Number(x.id) === p)), 'not back on the first list');
  // the shared-list picker leaves out everyone who had him
  assert.deepEqual([...(await ml.myList(db, D)).shared[0].involved].sort(), [A, B].sort());
  const q = await row(db, A, 'Quinn Accepted');
  await pass.passOn(db, A, q, B, 'test');
  await pass.accept(db, B, q, 'test');
  assert.deepEqual(await pass.waive(db, B, q, 'test'), { state: 'open' }, 'accepted onto his list: Waiver as on his own people');
});

test('the page: Shared list cards and bar have Pass on; Passed to you cards and bar have Waiver; same words and look', () => {
  const wv = APP.slice(APP.indexOf('function tcWvSection() {'), APP.indexOf('// one person, the way the bar does it'));
  assert.ok(wv.includes("T_ML.po === 'sh' + x.id ? tcPoPick({ id: x.id, label: x.label, involved: [x.from, ...(x.involved || [])], likely: [] }, x.from)"), 'the same picker');
  assert.ok(wv.includes(`onclick="T_ML.po='sh\${Number(x.id)}';tcMlDraw()">Pass on</button>`));
  // since 15.12.2026 ("the least steps") the sections are Passed to me and Shared, with one set of words
  assert.ok(wv.includes(">Don't invite</button>"), "Don't invite kept");
  const po = APP.slice(APP.indexOf('function tcPoSection() {'), APP.indexOf('// WAIVER (patch 160, Aleksejs'));
  assert.ok(po.includes('<button type="button" class="btn sm ghost" onclick="tcWvAsk(${Number(x.id)})">Waiver</button>'));
  const bar = APP.slice(APP.indexOf('function tcMlBulkBar() {'), APP.indexOf('const tcMlWho ='));
  assert.ok(bar.includes(`onclick="tcPoBulkWvAsk()">Waiver</button>`));
  assert.ok(bar.includes(`onclick="tcWvBulkHideAsk()">Don't invite</button><button type="button" class="btn tcrv-place" onclick="tcMlBulkPassPick('shared')">Pass on</button>`));
  assert.ok(APP.includes("from === 'shared' ? 'leaves the shared list and goes' : from === 'in' ? 'goes on' : 'leaves your list and goes'"));
});
