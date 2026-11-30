// HIS DECISION 27.11.2026: "lets just have, print physical invitation for this company! By post or hands lets decide later for now we
// need just send digital and do you also want physical printed for this company?" - one "Also a printed invitation?" per company.
// And the save never fails or hangs on a counter left behind by a data fix (27.11.2026: three saves on Mārcis's list failed on
// "duplicate key ... _pkey"), nor waits forever.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WAYS, wayNorm, healIdClash } from '../src/tcmylist.js';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const fn = (name) => { const i = APP.indexOf(`function ${name}(`); return APP.slice(i, APP.indexOf('\n}\n', i) + 2); };
const line = (start) => APP.slice(APP.indexOf(start), APP.indexOf('\n', APP.indexOf(start)));
const P = new Function([line('const ML_PHYSICAL = '), line('const mlPrinted = '), fn('mlWayParts'), fn('mlWayNorm'), 'const mlClone = (w) => JSON.parse(JSON.stringify(w));', fn('mlApply'),
  'return { mlPrinted, mlApply, mlWayNorm };'].join('\n'))();
const W = (way) => ({ picks: { k: { decision: 'invite', way } }, out: [], moves: {}, settled: [] });

test('the card asks one question: "Also a printed invitation?" (no Hand over in person / Send by post)', () => {
  assert.ok(APP.includes("const TCML_EXTRAS = [['printed', 'Also a printed invitation?']];"));
  assert.ok(!APP.includes("'Hand over in person'") && !APP.includes("'Send by post'"));
  assert.ok(!APP.includes('<div class="tcml-also">Also</div>'), 'the question carries its own "Also"');
  assert.ok(APP.includes("fig('postcard', F.postcard, 'Printed invitation')"));
  assert.ok(APP.includes("postcard: 'Printed invitation',"));
  assert.ok(APP.includes("printed: 'Besides the email invitation, this company also gets a printed invitation. How it reaches them is decided later.',"));
});

test('older picks in person / by mail count as printed: yes; the toggle turns printed on and every printed way off', () => {
  assert.equal(P.mlPrinted('digital,in_person'), true);
  assert.equal(P.mlPrinted('digital,post'), true);
  assert.equal(P.mlPrinted('digital,printed'), true);
  assert.equal(P.mlPrinted('digital'), false);
  assert.equal(P.mlApply(W('digital'), { type: 'way', key: 'k', way: 'printed' }).picks.k.way, 'digital,printed');
  assert.equal(P.mlApply(W('digital,printed'), { type: 'way', key: 'k', way: 'printed' }).picks.k.way, 'digital');
  assert.equal(P.mlApply(W('digital,in_person,post'), { type: 'way', key: 'k', way: 'printed' }).picks.k.way, 'digital', 'off clears the old answers too');
});

test('the server keeps "printed" (Digital always included), and lists it among the printed ones', () => {
  assert.ok(WAYS.includes('printed'));
  assert.equal(wayNorm('invite', 'printed'), 'digital,printed');
  assert.equal(wayNorm('invite', null), 'digital', 'a plain Invite (way null) is saved as digital: not related to the failed save');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'tcmylist.js'), 'utf8');
  assert.ok(src.includes("wayHas(w, 'printed') ? 'printed' : null"));
});

test('a duplicate key on a table id moves that counter on, once per clash; anything else is left alone', async () => {
  const ran = [];
  const db = { kind: 'pg', schema: 'crm', prepare: (sql) => ({ get: async () => { ran.push(sql); return { v: 404 }; } }) };
  const clash = Object.assign(new Error('duplicate key value violates unique constraint "tc_go_company_picks_pkey"'), { code: '23505', constraint: 'tc_go_company_picks_pkey' });
  assert.equal(await healIdClash(db, clash), true);
  assert.equal(ran[0], "SELECT setval(pg_get_serial_sequence('crm.tc_go_company_picks', 'id'), (SELECT COALESCE(MAX(id), 0) + 1 FROM crm.tc_go_company_picks), false) AS v");
  assert.equal(await healIdClash(db, Object.assign(new Error('x'), { code: '23505', constraint: 'tc_go_company_picks_one' })), false, 'a real duplicate (same company twice) is not touched');
  assert.equal(await healIdClash(db, Object.assign(new Error('x'), { code: '23503', constraint: 'tc_go_saves_pkey' })), false);
  assert.equal(await healIdClash({ ...db, kind: 'sqlite' }, clash), false, 'only on Postgres');
  assert.equal(await healIdClash(db, Object.assign(new Error('x'), { code: '23505', constraint: "x'; drop table y; --_pkey" })), false, 'no odd names in SQL');
  assert.equal(ran.length, 1);
});

test('the save tries again after a healed clash (up to three times) and never waits forever on the page', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'tcmylist.js'), 'utf8');
  assert.ok(src.includes('try { await db.transaction(write); break; } catch (e) { if (i >= 3 || !(await healIdClash(db, e))) throw e; }'));
  assert.ok(APP.includes('const TCML_SAVE_MS = 20000;'));
  const s = fn('tcMlSave');
  assert.ok(s.includes("Promise.race([post('/api/tc/go/mylist/save'"));
  assert.ok(s.includes('No answer from the server in 20 seconds. Your changes are kept here: press Retry.'));
  assert.ok(s.includes('T_ML.unsaved = true'), 'a timeout goes the Not saved way: red bar and Retry');
});
