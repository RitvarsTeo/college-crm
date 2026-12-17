// EU / NON-EU (the owner, 07.12.2026: "In statistics and reports and journeys we need to Distinguesh clearly EU from
// non-EU!!!!"; his source pick "Read it from channels, use the telephone code and also have manual fix by hand"; his
// picture pick 4A: ONE switch All | EU | Non-EU, every number follows; the card's chip "EU · from the phone code +371"
// with Change). Pinned: the order (hand > nationality > form > phone > not known), the calling codes, the hand fix and
// its History line, All = EU + Non-EU + not known in the report and the people list, the column on an existing database.
// Synthetic people only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

for (const k of ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'CRM_DB_DATABASE_URL_UNPOOLED', 'INTAKE_DATABASE_URL']) process.env[k] = '';
const { openDb } = await import('../src/db.js');
const { report, reportRows } = await import('../src/reports.js');
const { euOf, euOfPhone, euOfText, euMap, setEuManual, EU_COUNTRIES } = await import('../src/eu.js');
const { localDate } = await import('../src/bizday.js');

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const fnBody = (name) => { const i = APP.indexOf(name); assert.ok(i >= 0, name); return APP.slice(i, APP.indexOf('\n}\n', i) + 2); };
const Y = Number(localDate().slice(0, 4));
const at = (m, d = 1) => `${Y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}T09:00:00.000Z`;

test('the EU list: 27 countries, each with an ISO code and a calling code', () => {
  assert.equal(EU_COUNTRIES.length, 27);
  assert.equal(new Set(EU_COUNTRIES.map((c) => c.iso)).size, 27);
  assert.ok(EU_COUNTRIES.find((c) => c.name === 'Latvia' && c.code === '371'));
});

test('the phone code: +371, +370, +372, +49 EU; +91, +995, +380, +44, +1, +7 non-EU; 00 is +; no code is not known', () => {
  for (const [ph, code] of [['+371 2000 0001', '+371'], ['+37061234567', '+370'], ['+372 5123 4567', '+372'], ['0049 30 123456', '+49'],
    ['+351 912 345 678', '+351'], ['+420 601 123 456', '+420'], ['20000001', '+371']]) {
    assert.deepEqual(euOfPhone(ph), { eu: true, detail: code }, ph);
  }
  for (const [ph, code] of [['+91 98765 43210', '+91'], ['+995 555 123 456', '+995'], ['+380 50 123 4567', '+380'], ['+44 7700 900123', '+44'],
    ['+1 202 555 0101', '+1'], ['+7 912 345 6789', '+7'], ['+354 555 1234', '+354'], ['+423 123 4567', '+423']]) {
    assert.deepEqual(euOfPhone(ph), { eu: false, detail: code }, ph);
  }
  for (const ph of ['', null, '12345', '0712345678']) assert.equal(euOfPhone(ph), null, String(ph));
});

test('words: a country, its people and EU / non-EU read; empty words say nothing', () => {
  assert.equal(euOfText('Latvia').eu, true);
  assert.equal(euOfText('latvian').eu, true);
  assert.equal(euOfText('LT').eu, true);
  assert.equal(euOfText('Latvian citizen').eu, true);
  assert.equal(euOfText('EU citizen').eu, true);
  assert.equal(euOfText('Non-EU').eu, false);
  assert.equal(euOfText('India').eu, false);
  assert.equal(euOfText('Ukrainian').eu, false);
  for (const v of ['', ' ', '-', 'unknown', 'N/A', null]) assert.equal(euOfText(v), null, String(v));
});

test('the order: by hand > nationality > the form > the phone code > not known', () => {
  const ph = { phone: '+91 98765 43210' };
  assert.deepEqual(euOf(ph), { eu: false, from: 'phone', detail: '+91' });
  assert.deepEqual(euOf({ ...ph, country: 'Latvia' }), { eu: true, from: 'country', detail: 'Latvia' });
  assert.deepEqual(euOf({ ...ph, country: 'Latvia', nationality: 'Indian' }), { eu: false, from: 'nationality', detail: 'Indian' });
  assert.deepEqual(euOf({ ...ph, country: 'Latvia', nationality: 'Indian', eu_manual: 'eu' }), { eu: true, from: 'hand', detail: null });
  assert.deepEqual(euOf({ ...ph, eu_manual: 'unknown' }), { eu: null, from: 'hand', detail: null });
  assert.deepEqual(euOf({}), { eu: null, from: null, detail: null });
  assert.deepEqual(euOf({ nationality: '-', phone: '+371 2000 0001' }), { eu: true, from: 'phone', detail: '+371' }, 'an empty word falls through');
});

async function seeded() {
  const db = await openDb(':memory:');
  const add = (id, name, status, created, extra = {}) => db.prepare(`INSERT INTO people (id, name, email, phone, status, created_at, admitted_at,
    programme, nationality) VALUES (?,?,?,?,?,?,?,?,?)`).run(id, name, extra.email || null, extra.phone || null, status, created, extra.adm || null,
    extra.programme ?? 'NAV', extra.nationality ?? null);
  await add('p1', 'Anna Paraudzina', 'Admitted', at(1, 2), { phone: '+371 2000 0001', adm: at(3) });
  await add('p2', 'Ravi Example', 'Admitted', at(1, 3), { phone: '+91 98765 00001', adm: at(4) });
  await add('p3', 'Jonas Pavyzdys', 'New', at(1, 4), { phone: '+370 600 00001' });
  await add('p4', 'Giorgi Example', 'Follow-up', at(1, 5), { phone: '+995 555 000001' });
  await add('p5', 'Nobody Known', 'New', at(1, 6));
  await add('p6', 'Form Person', 'New', at(1, 7), { phone: '+44 7700 900001' });
  await add('p7', 'Typed Person', 'Not proceeding', at(1, 8), { phone: '+371 2000 0002', nationality: 'Ukrainian' });
  // p6's website form said Latvia: the form beats the phone code
  await db.prepare(`INSERT INTO inbound (channel, received_at, surface_at, body, suggested, state, person_id) VALUES (?,?,?,?,?,?,?)`)
    .run('website', at(1, 7), at(1, 7), 'Student: Future student\nCitizenship: Latvia\nContact by: Email', 'raw', 'qualified', 'p6');
  return db;
}

test('the people of the database, each on one side, from the channels', async () => {
  const db = await seeded();
  const m = await euMap(db);
  const side = (id) => m.get(id).eu;
  assert.deepEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'].map(side), [true, false, true, false, null, true, false]);
  assert.equal(m.get('p6').from, 'country');
  assert.equal(m.get('p7').from, 'nationality');
  await db.close();
});

test('the report: All = EU + Non-EU + not known, every figure on one side only, the download names the side', async () => {
  const db = await seeded();
  const all = await report(db, { years: [Y] });
  const eu = await report(db, { years: [Y], eu: 'eu' });
  const non = await report(db, { years: [Y], eu: 'non-eu' });
  assert.deepEqual(all.euSplit, { eu: 3, nonEu: 3, notKnown: 1 });
  assert.equal(all.summary.newLeads, 7);
  assert.equal(eu.summary.newLeads, 3);
  assert.equal(non.summary.newLeads, 3);
  assert.equal(all.summary.newLeads, eu.summary.newLeads + non.summary.newLeads + all.euSplit.notKnown);
  assert.equal(all.summary.admitted, eu.summary.admitted + non.summary.admitted);
  assert.equal(eu.summary.admitted, 1);
  const st = (r) => Object.fromEntries(r.breakdowns.stage.map((b) => [b.value, b.count]));
  assert.equal(st(non)['Not proceeding'], 1, 'the stage breakdown follows the side');
  assert.equal(st(eu)['Not proceeding'], undefined);
  assert.equal(JSON.stringify(eu.period).includes('SELECT'), false, 'the period sent to the page carries no SQL');
  assert.equal(all.eu, null);
  assert.equal(eu.eu, 'eu');
  const rows = await reportRows(db, { years: [Y], eu: 'non-eu', sections: ['summary'] });
  assert.ok(rows.some((r) => r[0] === 'People' && r[1] === 'Non-EU only'));
  assert.ok(!(await reportRows(db, { years: [Y], sections: ['summary'] })).some((r) => r[0] === 'People'));
  await db.close();
});

test('by hand: wins over everything, writes one History line with the actor, can go back to the channels', async () => {
  const db = await seeded();
  assert.deepEqual(await setEuManual(db, 'p2', 'eu', 'Ieva', at(5)), { changed: true });
  assert.deepEqual(await setEuManual(db, 'p2', 'eu', 'Ieva', at(5)), { changed: false }, 'the same value twice writes nothing');
  assert.equal((await setEuManual(db, 'p2', 'maybe', 'Ieva', at(5))).error, 'EU, Non-EU or Not known');
  assert.equal((await setEuManual(db, 'nobody', 'eu', 'Ieva', at(5))).error, 'not found');
  assert.deepEqual((await euMap(db)).get('p2'), { eu: true, from: 'hand', detail: null });
  const ev = await db.prepare(`SELECT * FROM events WHERE person_id = 'p2' AND field = 'eu_manual'`).all();
  assert.equal(ev.length, 1);
  assert.equal(ev[0].actor, 'Ieva');
  assert.equal(ev[0].origin, 'manual');
  assert.equal(ev[0].body, 'automatic -> EU');
  assert.equal((await report(db, { years: [Y], eu: 'eu' })).summary.newLeads, 4, 'the report follows the hand');
  await setEuManual(db, 'p2', null, 'Ieva', at(6));
  assert.deepEqual((await euMap(db)).get('p2'), { eu: false, from: 'phone', detail: '+91' }, 'back to the phone code');
  await db.close();
});

test('the column: an existing database without eu_manual gets it on boot, and nothing else is lost', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crm-eu-')), 'old.db');
  const first = await openDb(file);
  await first.prepare(`INSERT INTO people (id, name, status, created_at) VALUES ('k1', 'Kept Person', 'New', ?)`).run(at(1));
  await first.close();
  const raw = new DatabaseSync(file);
  raw.exec('ALTER TABLE people DROP COLUMN eu_manual');
  raw.close();
  const db = await openDb(file);
  assert.equal((await db.prepare(`SELECT COUNT(*) n FROM pragma_table_info('people') WHERE name = 'eu_manual'`).get()).n, 1);
  assert.equal((await db.prepare(`SELECT name FROM people WHERE id = 'k1'`).get()).name, 'Kept Person');
  await db.close();
  assert.match(fs.readFileSync(path.join(ROOT, 'src', 'db.js'), 'utf8'), /\['people', 'eu_manual', 'TEXT'\]/, 'in ADDED_COLUMNS: SQLite and Postgres alike');
});

// ---------------------------------------------------------------------------------------------------------- the page
function page(hash = '#/home', search = '') {
  const ctx = { cTodayIso: () => '2026-12-07', esc: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    UI: 'c', C_PCOHORT: null, location: { search, hash }, URLSearchParams, C_REP_MONTH: '', routed: 0 };
  ctx.route = () => { ctx.routed += 1; };
  ctx.cNavCounts = () => {};
  vm.runInNewContext(APP.slice(APP.indexOf('const C_SCOPED = '), APP.indexOf('// Desktop: the corner of the window')).replace(/^(const|let) /gm, 'var ')
    + '\n' + fnBody('function cScopeFromUrl() {') + '\n' + fnBody('function cPlace(page) {')
    + '\n' + [fnBody('function cEuWords(c) {')].join('\n'), ctx);
  ctx.cDrawScope = () => { ctx.drawn = ctx.cEuHtml(); };
  return ctx;
}

test('the switch: All | EU | Non-EU on Home, Reports and the Journey only; "N not known" only when N > 0', () => {
  for (const h of ['#/home', '#/reports', '#/journey', '#/people']) assert.match(page(h).cEuHtml(), /aria-label="EU or non-EU"/, h);
  for (const h of ['#/due', '#/leads', '#/person/p1', '#/help']) assert.equal(page(h).cEuHtml(), '', h);
  const ctx = page('#/home');
  const html = ctx.cEuHtml();
  assert.deepEqual([...html.matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map((m) => m[1]), ['All', 'EU', 'Non-EU']);
  assert.match(html, /aria-pressed="true" onclick="cSetEu\(''\)">All/);
  assert.doesNotMatch(html, /not known/, 'nothing said when every person is placed');
  ctx.C_EU_UNKNOWN = 4;
  assert.match(ctx.cEuHtml(), /<span class="c-eu-nk">4 not known<\/span>/);
  ctx.cSetEu('non-eu');
  assert.equal(ctx.C_EU, 'non-eu');
  assert.equal(ctx.routed, 1, 'the page is drawn again on the new side');
  assert.equal(ctx.cEu('/api/report?years=2026'), '/api/report?years=2026&eu=non-eu');
  assert.equal(ctx.cEu('/api/summary'), '/api/summary?eu=non-eu');
  assert.equal(ctx.cEuQs(), 'eu=non-eu');
  ctx.cSetEu('rubbish');
  assert.equal(ctx.C_EU, '');
  assert.equal(ctx.cEu('/api/summary'), '/api/summary');
  const linked = page('#/home', '?eu=eu');
  linked.cScopeFromUrl();
  assert.equal(linked.C_EU, 'eu', '?eu=eu in the link opens on EU');
});

test('the card: "EU · from the phone code +371", the other sources in plain words, no em dashes', () => {
  const ctx = page();
  assert.equal(ctx.cEuWords({ eu: true, from: 'phone', detail: '+371' }), 'EU · from the phone code +371');
  assert.equal(ctx.cEuWords({ eu: false, from: 'nationality', detail: 'Indian' }), 'Non-EU · from the nationality');
  assert.equal(ctx.cEuWords({ eu: true, from: 'country', detail: 'Latvia' }), 'EU · from the form');
  assert.equal(ctx.cEuWords({ eu: false, from: 'hand' }), 'Non-EU · set by hand');
  assert.equal(ctx.cEuWords({ eu: null, from: null }), 'Not known');
  assert.equal(ctx.cEuWords(null), 'Not known');
  const block = APP.slice(APP.indexOf('// EU / NON-EU ON THE CARD'), APP.indexOf('function cPersonFacts(p) {'));
  assert.doesNotMatch(block, /—/, 'no em dash');
  assert.match(block, /Change<\/button>/);
  assert.match(block, /<option value="eu">EU<\/option><option value="non-eu">Non-EU<\/option><option value="unknown">Not known<\/option>/);
  assert.match(APP, /cell\('EU', cEuChip\(p\), '', true\)/, 'the chip sits in Details (full width, his pick 17.12)');
  assert.match(fnBody('function cEuChip(p) {'), /esc\(cEuWords\(p\.euSide\)\)/, 'escaped');
});

test('Home, the Journey, Reports and the download all ask on the chosen side', () => {
  assert.match(fnBody('async function cHomeData() {'), /api\(cEu\('\/api\/report\?' \+ cScopeReportQs\(\)\)(?:, \{ share: \d+ \})?\),\n\s+cPeopleRows\(cEuQs\(\)\),\n\s+api\(cEu\('\/api\/summary'\)\)/);
  assert.match(fnBody('async function viewJourneyC() {'), /cPeopleRows\(cEuQs\(\)\), api\(cEu\('\/api\/tasks\?scope=open'\)\)/);
  assert.match(fnBody('async function viewJourneyC() {'), /api\(cEu\('\/api\/journey\/exits'\)\)/);
  assert.match(fnBody('async function viewJourneyPool() {'), /cPeopleRows\(cEuQs\(\)\), api\(cEu\('\/api\/tasks\?scope=open'\)\)/);
  assert.match(fnBody('async function viewReportsC() {'), /if \(C_EU\) qs\.set\('eu', C_EU\)/);
  assert.match(fnBody('function doExport('), /qs\.set\('eu', C_EU\)/);
});

// ---------------------------------------------------------------------------------------------------------- the server
function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], {
      env: { ...process.env, PORT: '0', CRM_DB: ':memory:', DATASET: 'synthetic', CRM_AUTH: '', DATABASE_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.stdout.on('data', (d) => { const m = String(d).match(/http:\/\/localhost:(\d+)/); if (m) resolve({ child, port: Number(m[1]) }); });
    child.on('exit', (code) => reject(new Error(`server exited (${code}): ${err}`)));
    setTimeout(() => reject(new Error('server did not start: ' + err)), 15000);
  });
}

test('the server: people, summary, tasks, exits and the report agree on each side; Change writes History', async (t) => {
  const { child, port } = await startServer();
  t.after(() => child.kill());
  const get = async (u) => (await fetch(`http://127.0.0.1:${port}${u}`)).json();
  const all = await get('/api/people');
  const eu = await get('/api/people?eu=eu');
  const non = await get('/api/people?eu=non-eu');
  assert.ok(all.rows.length > 0);
  assert.ok(eu.rows.length > 0 && non.rows.length > 0, `both sides hold people (EU ${eu.rows.length}, non-EU ${non.rows.length}, not known ${all.euNotKnown})`);
  assert.ok(all.rows.every((r) => 'eu' in r && 'eu_from' in r));
  assert.equal(all.rows.length, eu.rows.length + non.rows.length + all.euNotKnown, 'All = EU + Non-EU + not known');
  assert.ok(eu.rows.every((r) => r.eu === true) && non.rows.every((r) => r.eu === false));
  assert.equal(eu.euNotKnown, all.euNotKnown, 'the not-known count is of the chosen years, whichever side');
  const sum = (s) => s.byStage.reduce((a, b) => a + Number(b.n), 0);
  const sA = await get('/api/summary'), sE = await get('/api/summary?eu=eu'), sN = await get('/api/summary?eu=non-eu');
  assert.ok(sum(sA) >= sum(sE) + sum(sN));
  assert.equal(sum(sE), eu.rows.length);
  const tA = await get('/api/tasks?scope=open'), tE = await get('/api/tasks?scope=open&eu=eu'), tN = await get('/api/tasks?scope=open&eu=non-eu');
  const euIds = new Set(eu.rows.map((r) => r.id));
  assert.ok(tE.every((x) => euIds.has(x.person_id)));
  assert.ok(tA.length >= tE.length + tN.length);
  const xA = await get('/api/journey/exits'), xE = await get('/api/journey/exits?eu=eu'), xN = await get('/api/journey/exits?eu=non-eu');
  assert.ok(xA.total >= xE.total + xN.total);
  const yrs = [...new Set(all.rows.map((r) => Number(String(r.created_at).slice(0, 4))))].filter(Boolean).join(',');
  const rA = await get('/api/report?years=' + yrs), rE = await get('/api/report?years=' + yrs + '&eu=eu'), rN = await get('/api/report?years=' + yrs + '&eu=non-eu');
  assert.equal(rA.summary.newLeads >= rE.summary.newLeads + rN.summary.newLeads, true);
  assert.equal(rE.euSplit.nonEu, 0);
  assert.equal(rN.euSplit.eu, 0);
  // Change, by hand
  const one = (non.rows[0] || all.rows[0]).id;
  const res = await fetch(`http://127.0.0.1:${port}/api/people/${encodeURIComponent(one)}/eu`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-acting-as': 'Ieva' }, body: JSON.stringify({ value: 'eu' }) });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.deepEqual(out.person.euSide, { eu: true, from: 'hand', detail: null });
  assert.ok(out.person.timeline.some((e) => e.field === 'eu_manual' && e.subject === 'EU set by hand'));
  const bad = await fetch(`http://127.0.0.1:${port}/api/people/${encodeURIComponent(one)}/eu`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: 'maybe' }) });
  assert.equal(bad.status, 400);
});
