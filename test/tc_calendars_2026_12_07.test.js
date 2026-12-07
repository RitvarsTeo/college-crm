// THE CALENDARS LIST (07.12.2026, src/tccal.js, scripts/import_calendars.mjs). The sheet "Planning of customers" read into
// tc_calendar_deliveries; one list per person next to the Grand Opening list; "Also a printed invitation? Yes" on a Grand Opening
// card reuses the card's own printed answer. Every company, person and address here is invented, except the list owners, whose
// accounts come from config/tc.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './security_helpers.js';
const { openDb } = await import('../src/db.js');
const cal = await import('../src/tccal.js');
const { nameKey } = await import('../src/tc.js');

const at = '2026-12-07T10:00:00.000Z';
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const SND = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'tc.json'), 'utf8')).grandOpening.stage2.senders;
const mailOf = (code) => String(SND.find((s) => s.code === code).email).toLowerCase();
const MARINA = 'marina.testa@example.org';

const LV = [
  'sheet_row,Company,Owner,Cal,Gift,W,ADDRESS,,PHONE,CONTACT PERSON,DONE,COMMENTS 2026,COMMENTS 2025,COMMENTS 2024,COMMENTS 2023',
  '4,Alpha Crew SIA,Māris,2,1,0,"Ostas iela 1, Rīga",,111,Anna Paraugs,False,Called in May,,,',
  '5,Delta Shipping SIA,Marina,1,0,0,Delta iela 2,,,,True,,,,',
  '6,Echo Marine SIA,Māris,3,0,0,Echo iela 3,,,,False,,,,',
  '7,Prime,Marina,1,0,0,,,,,False,,,,',
  '8,,,6,1,0,,,,,False,,,,',
  '9,LITHUANIA,,,,,,,,,,,,,',
  '10,Foxtrot UAB,All,1,0,0,Klaipėda,,,,False,,,,',
  '11,Golf Partner,Ilze,1,0,0,,,,,False,,,,',
].join('\n');
const FO = [
  'sheet_row,FOREIGN COMPANIES,Amount of calendars,COUNTRY,ADDRESS,Phone number,PERSON IN CHARGE,DONE,NJK RESPONSIBLE PERSONS',
  '30,Hotel Shipping BV,1,Netherlands,"Kade 1, Rotterdam",,Piet Voorbeeld,False,',
  '31,Jan De Null,1,Belgium,Haven 2,,,False,',
  '32,,2,Germany,Second office 3,,Karl Beispiel,False,',
  '33,,9,,,,,False,',
  '34,Ārzemju klienti,,,,,,,',
].join('\n');

test('the Latvia/Lithuania tab: LITHUANIA switches the tab, totals and labels are skipped, the comments become the note', () => {
  const r = cal.parseLvLt(LV);
  assert.deepEqual(r.map((x) => x.key), ['LV:4', 'LV:5', 'LV:6', 'LV:7', 'LT:10', 'LT:11']);
  assert.equal(r[0].how, 'hand');
  assert.deepEqual([r[0].calendars, r[0].gifts, r[0].ownerSheet, r[0].note], [2, 1, 'Māris', '2026: Called in May']);
  assert.equal(r[1].done, true);
});

test('the foreign tab: by post; a nameless row with an address is a second office of the company above; a total is skipped', () => {
  const r = cal.parseForeign(FO);
  assert.deepEqual(r.map((x) => x.key), ['F:30', 'F:31']);
  assert.equal(r[1].how, 'post');
  assert.deepEqual([r[1].calendars, r[1].offices], [3, 2]);
  assert.equal(r[1].address, 'Haven 2\nSecond office 3, Germany');
  assert.equal(r[1].contact, 'Karl Beispiel');
});

test('the match: legal forms and quotes do not count; a doubtful look-alike and two candidates are never guessed', () => {
  const cos = [{ id: 1, name: 'Alpha Crew Ltd' }, { id: 2, name: 'Prime' }, { id: 3, name: 'Kilo Marine Services' }, { id: 4, name: 'Kilo Marine Crewing' }];
  assert.equal(cal.normName('SIA "Alpha Crew"'), 'alpha crew');
  assert.deepEqual(cal.matchCompany('SIA "Alpha Crew"', cos), { id: 1, how: 'exact' });
  assert.equal(cal.matchCompany('Prime', cos).id, null, 'doubtful');
  assert.equal(cal.matchCompany('Kilo Marine', cos).id, null, 'two companies hold the name');
  assert.equal(cal.matchCompany('Nobody Here', cos).id, null);
});

test('the owner: only when exactly one Intake user fits; All is everyone; anything else is listed as unmapped', () => {
  const U = [{ email: 'a', name: 'Māris Cīrulis' }, { email: 'b', name: 'Aleksejs Bogdaņecs' }, { email: 'c', name: 'Aleksejs Maļinovskis' }];
  assert.equal(cal.ownerOf('Maris', U), 'a');
  assert.equal(cal.ownerOf('Aleksejs', U), null, 'two fit');
  assert.equal(cal.ownerOf('Aleksejs B.', U), 'b');
  assert.equal(cal.ownerOf('Aleksejs M.', U), 'c');
  assert.equal(cal.ownerOf('All', U), 'all');
  assert.equal(cal.ownerOf('Ilze', U), null);
  assert.equal(cal.ownerOf('Maris Janis', U), null, 'two full words must both match');
});

test('the one Grand Opening chip of a calendar row', () => {
  assert.equal(cal.goChip({ company_id: null }, []).text, 'GO: not in Intake yet');
  assert.equal(cal.goChip({ company_id: 1 }, []).text, 'GO: not on a list');
  assert.equal(cal.goChip({ company_id: 1 }, [{ name: 'Jānis Sticenko', decision: 'invite', way: 'digital,printed' }]).text, 'GO: printed invitation');
  assert.equal(cal.goChip({ company_id: 1 }, [{ name: 'Jānis Sticenko', decision: 'invite', way: 'digital' }]).text, 'GO: digital (Jānis)');
  assert.equal(cal.goChip({ company_id: 1 }, [{ name: 'Aleksejs Bogdaņecs', decision: null, way: null }]).kind, 'open');
});

async function seed() {
  const db = await openDb();
  const user = (id, email, name) => db.prepare(`INSERT INTO crm_users (id, email, display_name, password_hash, role, active, session_version, created_at) VALUES (?,?,?,NULL,'user',1,0,?)`).run(id, email, name, at);
  await user('u_mc', mailOf('MC'), 'Maris Cirulis');
  await user('u_ds', mailOf('DS'), 'Dmitrijs Semjonovs');
  await user('u_ma', MARINA, 'Marina Testa');
  const co = async (name, id) => Number((await db.prepare(`INSERT INTO tc_companies (${id ? 'id, ' : ''}name, name_key, country, status, created_at) VALUES (${id ? '?,' : ''}?,?,?,?,?)`)
    .run(...(id ? [id] : []), name, nameKey(name), 'Latvia', 'not_contacted', at)).lastInsertRowid);
  const ids = { alpha: await co('Alpha Crew Ltd'), delta: await co('Delta Shipping'), echo: await co('Echo Marine'), prime: await co('Prime'), jdn: await co('Jan De Nul NV', 660) };
  const contact = (c, name, mail, ch) => db.prepare('INSERT INTO tc_company_contacts (company_id, name, position, email, ch_contact_id, created_at) VALUES (?,?,?,?,?,?)').run(c, name, 'Manager', mail, ch, at);
  await contact(ids.alpha, 'Anna Paraugs', 'anna@alpha.example', 'CA1');
  await contact(ids.delta, 'Dora Paraugs', 'dora@delta.example', null);
  await contact(ids.echo, 'Edgars Paraugs', 'edgars@echo.example', null);
  // Alpha is on Māris Cīrulis's list, invited by email only
  await db.prepare('INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, company, position, email, gone, loaded_at) VALUES (?,?,?,?,?,?,0,?)').run('CA1', 'MC', 'Anna Paraugs', 'Alpha Crew Ltd', 'Manager', 'anna@alpha.example', at);
  await db.prepare('INSERT INTO tc_go_company_picks (sender, company_key, decision, way, set_at, set_by) VALUES (?,?,?,?,?,?)').run('MC', 'id:' + ids.alpha, 'invite', 'digital', at, 'test');
  return { db, ids };
}

test('the import: a dry run first; the hash is required; nothing is created but the rows; Dmitrijs gets only the four owners\' companies', async () => {
  const { db, ids } = await seed();
  const companies = (await db.prepare('SELECT COUNT(*) AS n FROM tc_companies').get()).n;
  const P = await cal.plan(db, LV, FO);
  const by = Object.fromEntries(P.rows.map((r) => [r.key, r]));
  assert.equal(by['F:31'].companyId, 660, 'linked by hand wins over the name match');
  assert.equal(by['F:31'].match, 'by hand');
  assert.equal(by['LV:7'].companyId, null, 'Prime is a doubtful look-alike: not linked');
  assert.equal(by['LV:4'].bucket, 'digital');
  assert.equal(by['LV:4'].owner, mailOf('MC'));
  assert.equal(by['LV:6'].target, 'open_director', 'a director\'s company on no list stays for him to decide');
  assert.equal(by['LV:5'].target, 'DS');
  assert.equal(by['LT:11'].target, 'DS', 'Ilze has no Intake user and still counts for Dmitrijs (not in Intake: waits)');
  assert.equal(by['F:30'].target, 'no_rule', 'by post, no owner: no rule yet');
  assert.equal(by['LT:10'].owner, 'all');
  assert.deepEqual(P.unmapped, ['Ilze']);
  assert.deepEqual(P.place.map((p) => [p.companyId, p.email]), [[ids.delta, 'dora@delta.example']]);
  await assert.rejects(cal.apply(db, P, 'wrong'), /dry run/);
  await assert.rejects(cal.apply(db, P, undefined), /dry run/);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM tc_calendar_deliveries').get()).n, 0, 'a refused apply writes nothing');
  const out = await cal.apply(db, P, P.hash);
  assert.deepEqual(out, { rows: P.rows.length, people: 1, companies: 1 });
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM tc_companies').get()).n, companies, 'no company created');
  const pick = await db.prepare("SELECT decision, way, set_by FROM tc_go_company_picks WHERE sender = 'DS' AND company_key = ?").get('id:' + ids.delta);
  assert.deepEqual({ ...pick }, { decision: 'invite', way: 'digital,printed', set_by: 'calendar import' });
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM tc_go_stage2 WHERE sender = 'DS'").get()).n, 1);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM tc_go_stage2 WHERE sender = 'MC'").get()).n, 1, 'no director\'s list changed');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM tc_go_company_picks WHERE company_key = ?").get('id:' + ids.echo)).n, 0, 'no printed flag set by itself');
  const again = await cal.plan(db, LV, FO);
  assert.equal(again.counts.new, 0, 'run twice, written once');
  assert.equal(again.place.length, 0);
});

test('the list: own rows + All; the printed boxes; every fact changeable, each change logged; another person\'s row is refused', async () => {
  const { db, ids } = await seed();
  const P = await cal.plan(db, LV, FO);
  await cal.apply(db, P, P.hash);
  const mc = { email: mailOf('MC') };
  const L = await cal.calList(db, mailOf('MC'), { me: mc });
  assert.deepEqual(L.lists, [mailOf('MC')], 'a user opens only their own list');
  assert.deepEqual(L.rows.map((r) => r.key).sort(), ['LT:10', 'LV:4', 'LV:6']);
  // his rule 07.12.2026 "Visi kuriem būs kalendārs būs arī fizisks uzaicinājums": every calendar takes a printed invitation (no No here)
  assert.deepEqual(L.figures, { all: 3, printed: 3, only: 0, missing: 0, notOnList: 1, done: 0 });
  const alpha = L.rows.find((r) => r.key === 'LV:4');
  assert.equal(alpha.go.text, 'GO: digital (Māris)');
  assert.equal(alpha.printed, true);
  assert.equal(alpha.needsPrinted, false);
  const other = (await cal.calList(db, MARINA, { me: { email: MARINA } })).rows.find((r) => r.key === 'LV:5');
  await assert.rejects(cal.editRow(db, other.id, { calendars: 5 }, 'Māris Cīrulis', { me: mc }), (e) => e.status === 403);
  await assert.rejects(cal.editRow(db, alpha.id, { calendars: 1000 }, 'x', { me: mc }), /0 to 999/);
  await assert.rejects(cal.editRow(db, alpha.id, { kind: 'nonsense' }, 'x', { me: mc }), /kind/);
  await assert.rejects(cal.editRow(db, alpha.id, { how: 'drone' }, 'x', { me: mc }), /hand or by mail/);
  await assert.rejects(cal.editRow(db, alpha.id, { owner: 'someone@example.org' }, 'x', { me: mc }), /owner/);
  await assert.rejects(cal.editRow(db, alpha.id, { company: 'No Such Company' }, 'x', { me: mc }), /No Intake company/);
  await cal.editRow(db, alpha.id, { calendars: 4, gifts: 2, address: 'Jauna iela 9', kind: 'partner', done: true, company: 'Echo Marine' }, 'Māris Cīrulis', { me: mc });
  const row = await db.prepare('SELECT calendars, gifts, address, kind, done_by, company_id FROM tc_calendar_deliveries WHERE id = ?').get(alpha.id);
  assert.deepEqual({ ...row }, { calendars: 4, gifts: 2, address: 'Jauna iela 9', kind: 'partner', done_by: 'Māris Cīrulis', company_id: ids.echo });
  const log = (await db.prepare('SELECT field FROM tc_calendar_log WHERE delivery_id = ? ORDER BY id').all(alpha.id)).map((x) => x.field).sort();
  assert.deepEqual(log, ['address', 'calendars', 'company_id', 'done', 'gifts', 'kind']);
  assert.deepEqual(await cal.editRow(db, alpha.id, { calendars: 4 }, 'x', { me: mc }), { ok: true, unchanged: true });
  const admin = await cal.calList(db, 'everyone', { admin: true });
  assert.equal(admin.rows.length, P.rows.length, 'an admin opens Everyone');
  const go = await cal.goCalendars(db);
  assert.deepEqual(go['id:' + ids.delta], [{ owner: 'Marina Testa', how: 'hand', calendars: 1 }]);
});

test('"Also a printed invitation? Yes" on a Grand Opening card is the card\'s own printed answer, saved with the list', () => {
  const fn = (name) => { const i = APP.indexOf(`function ${name}(`); return APP.slice(i, APP.indexOf('\n}\n', i) + 2); };
  const line = (start) => APP.slice(APP.indexOf(start), APP.indexOf('\n', APP.indexOf(start)));
  assert.match(fn('tcMlCalYes'), /tcMlDo\(\{ type: 'way', key, way: 'printed' \}\)/);
  const P = new Function([line('const ML_PHYSICAL = '), line('const mlPrinted = '), fn('mlWayParts'), fn('mlWayNorm'), 'const mlClone = (w) => JSON.parse(JSON.stringify(w));', fn('mlApply'),
    'return { mlApply, mlPrinted };'].join('\n'))();
  const W = { picks: { k: { decision: 'invite', way: 'digital' } }, out: [], moves: {}, settled: [] };
  const after = P.mlApply(W, { type: 'way', key: 'k', way: 'printed' });
  assert.equal(after.picks.k.way, 'digital,printed');
  assert.equal(P.mlPrinted(after.picks.k.way), true);
  // asked only where it is still missing: a calendar, invited, digital only
  assert.match(line('const tcMlCalNp = '), /g\.decision === 'invite' && !mlPrinted\(g\.way\)/);
  assert.ok(APP.includes("onclick=\"tcMlCalYes(${esc(JSON.stringify(String(g.key)))})\""), 'the key is escaped into the handler');
});

test('the screen: one switch "Grand Opening | Calendars", no explanatory subtitle, no em dash in the new text', () => {
  const block = APP.slice(APP.indexOf('function tcCalSwitch('), APP.indexOf('// THE DEMO (05.11.2026'));
  assert.ok(block.length > 1000);
  assert.ok(block.includes('Grand Opening') && block.includes('Calendars'));
  assert.doesNotMatch(block.replace(/\/\/[^\n]*/g, ''), /—/, 'no em dash in UI text');
});
