// THE GO LIST, SIMPLE (the owner, 15.12.2026: "LEts do the least steps, least vital info, the simplest way to understand without a lot of
// reading."): one set of words everywhere a person is (Invite · Don't invite · Pass on · Waiver), Invite and Don't invite act at once
// with Undo, the cards show the name and the company. Every person here is invented.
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
const [A, B, C] = TC.grandOpening.stage2.senders.map((s) => s.code);
let n = 0;
const row = async (db, sender, name) => Number((await db.prepare(`INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, first_name, company, email, link_code, mail_kind, loaded_at)
  VALUES (?,?,?,?,?,?,?,?,?)`).run('S' + (++n), sender, name, name.split(' ')[0], name + ' Example Co', 's' + n + '@example.com', 'scode' + n, 'invite', '2026-12-15T08:00:00Z')).lastInsertRowid);
const onList = async (db, code, id) => (await ml.myList(db, code)).groups.some((g) => g.people.some((p) => Number(p.id) === id));

test('Undo of Invite from Passed to me: passed to him again, back on the list he was on; a stranger list or a later step refuses', async () => {
  const db = await openDb();
  const id = await row(db, A, 'Una Passed');
  await pass.passOn(db, A, id, B, 'test');
  const holder = (await ml.myList(db, B)).passedToYou[0].holder;
  assert.equal(holder, A);
  await pass.accept(db, B, id, 'test');
  await assert.rejects(pass.undo(db, B, id, 'accept', C, 'test'), /no such list/, 'never onto a list outside his chain');
  await assert.rejects(pass.undo(db, C, id, 'accept', A, 'test'), /can not be undone/, 'only the list that did it');
  assert.deepEqual(await pass.undo(db, B, id, 'accept', holder, 'test'), { state: 'pending', to: B });
  assert.deepEqual((await ml.myList(db, B)).passedToYou.map((x) => x.id), [id]);
  assert.equal(await onList(db, B, id), false);
  await pass.accept(db, B, id, 'test');
  await pass.waive(db, B, id, 'test');
  await assert.rejects(pass.undo(db, B, id, 'accept', holder, 'test'), /can not be undone/, 'a later step on him: no undo');
});

test('Undo of Invite from Shared: back on the shared list, back where he was; Undo of Waiver: back on the list or back in Passed to me', async () => {
  const db = await openDb();
  const id = await row(db, A, 'Wim Shared');
  await pass.waive(db, A, id, 'test');
  const sh = (await ml.myList(db, B)).shared[0];
  assert.equal(sh.holder, A);
  await pass.take(db, B, id, 'test');
  assert.deepEqual(await pass.undo(db, B, id, 'take', sh.holder, 'test'), { state: 'open' });
  assert.deepEqual((await ml.myList(db, C)).shared.map((x) => x.id), [id]);
  assert.equal(await onList(db, B, id), false);
  // Waiver undo by the one who put him there: back on his list
  assert.deepEqual(await pass.undo(db, A, id, 'waiver', '', 'test'), { state: 'back' });
  assert.equal(await onList(db, A, id), true);
  assert.equal((await ml.myList(db, B)).shared.length, 0);
  // Waiver of a person passed to me, undone: back in Passed to me
  const p = await row(db, A, 'Pia Passed');
  await pass.passOn(db, A, p, B, 'test');
  await pass.waive(db, B, p, 'test');
  await assert.rejects(pass.undo(db, C, p, 'waiver', '', 'test'), /can not be undone/);
  assert.deepEqual(await pass.undo(db, B, p, 'waiver', '', 'test'), { state: 'pending' });
  assert.deepEqual((await ml.myList(db, B)).passedToYou.map((x) => x.id), [p]);
});

test('Undo of Don\'t invite on Shared: he shows again for that list only', async () => {
  const db = await openDb();
  const id = await row(db, A, 'Hugo Hidden');
  await pass.waive(db, A, id, 'test');
  await pass.hide(db, B, id, 'test');
  assert.equal((await ml.myList(db, B)).shared[0].hidden, true);
  await pass.undo(db, B, id, 'hide', '', 'test');
  assert.equal((await ml.myList(db, B)).shared[0].hidden, false);
});

test('the route: /undo is one of the list routes, behind the same owner check', () => {
  const at = SERVER.indexOf("'/api/tc/go/mylist/undo'].includes(p) && req.method === 'POST'");
  assert.ok(at > 0);
  assert.ok(SERVER.slice(at, at + 400).includes("if (!tcmylist.mayOpen(me, admin, code)) return json(res, 403"));
});

test('the page: the same words in the same order; Invite acts at once with Undo; the cards show name and company only', () => {
  const po = APP.slice(APP.indexOf('function tcPoSection() {'), APP.indexOf('// WAIVER (patch 160, Aleksejs'));
  const order = (s, words) => words.map((w) => s.indexOf('>' + w + '</button>')).every((i, k, a) => i > 0 && (k === 0 || i > a[k - 1]));
  // HIS PICK 16.12.2026 ("Shared list = Take onto my list + Waiver; no more Pass on")
  assert.ok(order(po, ['Invite', "Don't invite", 'Waiver']) && !po.includes('>Pass on</button>'), 'Passed to me: in order, no Pass on');
  assert.ok(po.includes('<h2>Passed to me · ${tcN(L.length)}'));
  assert.doesNotMatch(po, /Passed on by|x\.when|x\.position/);
  const wv = APP.slice(APP.indexOf('function tcWvSection() {'), APP.indexOf('// one person, the way the bar does it'));
  assert.ok(order(wv, ['Take onto my list', 'Waiver']) && !wv.includes('>Pass on</button>') && !wv.includes(">Don't invite</button>"), 'Shared: Take onto my list + Waiver');
  assert.ok(wv.includes('<h2>Shared · ${tcN(A.length - hiddenN)}') && wv.includes('<span class="tcpo-from">from ${esc(first(x))}</span>'));
  assert.doesNotMatch(wv, /You most likely know|x\.when|x\.position/);
  const bar = APP.slice(APP.indexOf('function tcMlBulkBar() {'), APP.indexOf('const tcMlWho ='));
  assert.ok(bar.includes(`onclick="tcPoBulkAcceptAsk(false)">Invite</button>`) && bar.includes(`onclick="tcWvBulkRun('take')">Take onto my list</button><button type="button" class="btn tcrv-place" onclick="tcWvBulkRun('waiver')">Waiver</button>`));
  assert.ok(APP.includes("if (!out) { tcMlBulkRun(tcMlIds(T_ML.ptick), 'accept'); return; }"), 'Invite never asks');
  assert.ok(APP.includes("if (['accept', 'take', 'waiver', 'hide'].includes(how)) tcMlSrvMark(how, ids, thenOut)"));
  assert.ok(APP.includes('${esc(TCML_SRV_UNDO.said)} <button type="button" class="btn sm ghost" onclick="tcMlSrvUndo()">Undo</button>'));
  assert.ok(APP.includes("post('/api/tc/go/mylist/undo', { sender: T_ML.code, id: it.id, how: u.how, prev: it.prev })"));
  // the picker: the pick does it; his 01.12 question stays behind one switch until he answers
  assert.ok(APP.includes('value="${esc(o.code)}" onchange="tcPoAsk(${Number(p.id)})"'));
  assert.ok(APP.includes('const TCML_SURE = true;'));
  assert.ok(APP.includes('<h2 class="tcml-h">My list</h2>'));
});
