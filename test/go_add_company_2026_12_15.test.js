// ADD COMPANY (his pick 15.12.2026, "B"): a person who came in with no company shows one grey line and a small Add company field;
// saved, the line goes, and a name that is an Intake company puts him under it. Every person and company here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './security_helpers.js';

const { openDb } = await import('../src/db.js');
const ml = await import('../src/tcmylist.js');
const pass = await import('../src/tcgopass.js');
const { TC, nameKey } = await import('../src/tc.js');
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
const [A, B, C] = TC.grandOpening.stage2.senders.map((s) => s.code);
const at = '2026-12-15T09:00:00Z';
let n = 0;
const row = async (db, sender, name, company) => Number((await db.prepare(`INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, first_name, company, email, link_code, mail_kind, loaded_at)
  VALUES (?,?,?,?,?,?,?,?,?)`).run('NC' + (++n), sender, name, name.split(' ')[0], company, 'nc' + n + '@example.com', 'nccode' + n, 'invite', at)).lastInsertRowid);
const co = async (db, name) => Number((await db.prepare('INSERT INTO tc_companies (name, name_key, country, status, created_at) VALUES (?,?,?,?,?)').run(name, nameKey(name), 'Latvia', 'not_contacted', at)).lastInsertRowid);
const personOf = async (db, code, id) => { for (const g of (await ml.myList(db, code)).groups) for (const p of g.people) if (p.id === id) return { ...p, group: g }; return null; };

test('the line shows only for a person with no company at all; a saved Intake company name puts him under it, and the line goes', async () => {
  const db = await openDb();
  const harbour = await co(db, 'Example Harbour Services SIA');
  const none = await row(db, A, 'Nora None', '');
  const has = await row(db, A, 'Hans Has', 'Example Dredging');
  assert.equal((await personOf(db, A, none)).noCompany, true);
  assert.equal((await personOf(db, A, has)).noCompany, false, 'a company text: no line');
  await assert.rejects(ml.addCompany(db, A, has, 'Other', 'test'), /already has a company/);
  await assert.rejects(ml.addCompany(db, B, none, 'Example Harbour Services SIA', 'test'), /not on this list/);
  await assert.rejects(ml.addCompany(db, A, none, ' ', 'test'), /Type the company name/);
  assert.deepEqual(await ml.addCompany(db, A, none, 'example harbour services sia', 'Admissions test'), { ok: true, company: 'Example Harbour Services SIA', intake: true });
  const p = await personOf(db, A, none);
  assert.equal(p.noCompany, false, 'the line is gone');
  assert.equal(p.group.key, 'id:' + harbour, 'under the Intake company');
  const mv = await db.prepare('SELECT from_key, to_key, by_name FROM tc_go_moves WHERE stage2_id = ?').get(none);
  assert.deepEqual({ ...mv }, { from_key: 'n:', to_key: 'id:' + harbour, by_name: 'Admissions test' }, 'who added it');
  await assert.rejects(ml.addCompany(db, A, none, 'Again', 'test'), /already has a company/);
});

test('a name that is no Intake company is kept as his company text; he leaves No company', async () => {
  const db = await openDb();
  const id = await row(db, A, 'Tess Text', '');
  assert.deepEqual(await ml.addCompany(db, A, id, 'Unknown Example Shipping', 'test'), { ok: true, company: 'Unknown Example Shipping', intake: false });
  const p = await personOf(db, A, id);
  assert.equal(p.noCompany, false);
  assert.equal(p.group.name, 'Unknown Example Shipping');
});

test('passed to me and on the shared list: the company shows (his Intake one when the field was empty); the line only when he has none; both can add it', async () => {
  const db = await openDb();
  const known = await co(db, 'Example Fleet AS');
  const linked = await row(db, A, 'Lina Linked', '');
  await db.prepare('INSERT INTO tc_company_contacts (company_id, name, email, ch_contact_id, created_at) VALUES (?,?,?,?,?)').run(known, 'Lina Linked', 'lina@example.com', 'NC' + n, at);
  const bare = await row(db, A, 'Ben Bare', '');
  await pass.passOn(db, A, linked, B, 'test');
  await pass.passOn(db, A, bare, B, 'test');
  const P = (await ml.myList(db, B)).passedToYou;
  assert.deepEqual(P.map((x) => [x.id, x.company]).sort(), [[linked, 'Example Fleet AS'], [bare, '']].sort());
  await assert.rejects(ml.addCompany(db, C, bare, 'X Example', 'test'), /not on this list/);
  await ml.addCompany(db, B, bare, 'Bare Example Ltd', 'test');
  assert.equal((await ml.myList(db, B)).passedToYou.find((x) => x.id === bare).company, 'Bare Example Ltd');
  const w = await row(db, A, 'Wes Waiver', '');
  await pass.waive(db, A, w, 'test');
  assert.equal((await ml.myList(db, C)).shared[0].company, '');
  await ml.addCompany(db, C, w, 'Waiver Example Co', 'test');
  assert.equal((await ml.myList(db, B)).shared[0].company, 'Waiver Example Co');
});

test('the page: one grey line and the Add email look; the route checks the list', () => {
  assert.ok(APP.includes('<p class="tcml-noco">This contact came in without a company. Add it if you know it.</p><form class="tcml-addmail" onsubmit="tcMlAddCompany(event, ${Number(p.id)})">'));
  assert.ok(APP.includes('placeholder="Add company"') && APP.includes('<button type="submit" class="btn sm ghost">Save</button></form>`;'));
  assert.ok(APP.includes("+ (p.noCompany ? tcMlNoCo(p) : '')"));
  assert.equal((APP.match(/\$\{x\.company \? `<span>\$\{esc\(x\.company\)\}<\/span>` : tcMlNoCo\(x\)\}/g) || []).length, 2, 'Passed to me and Shared');
  const at2 = SERVER.indexOf("if (p === '/api/tc/go/mylist/company' && req.method === 'POST')");
  assert.ok(at2 > 0 && SERVER.slice(at2, at2 + 400).includes("if (!tcmylist.mayOpen(me, admin, code)) return json(res, 403"));
});
