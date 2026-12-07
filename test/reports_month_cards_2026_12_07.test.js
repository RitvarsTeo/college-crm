// THE MONTH CARDS (the owner's pick 7A, 07.12.2026). Reports with ONE month chosen drew two empty cards: Conversion needs
// 60+ days, and Applications had no figure. Option A: with a month chosen, Conversion reads "Submitted applications" (the
// people whose application was submitted in the month, "in November"), the Applications card shows its count, and each
// figure opens its people. With the whole year chosen nothing changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { report, submittedInPeriod, periodOf } from '../src/reports.js';
import { localDate } from '../src/bizday.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
const FNX = (name) => { const i = APP.indexOf(name); assert.ok(i >= 0, name); return APP.slice(i, APP.indexOf('\n}\n', i) + 2); };
const line = (start) => { const i = APP.indexOf(start); assert.ok(i >= 0, start); return APP.slice(i, APP.indexOf('\n', i)); };
const BLOCK = APP.slice(APP.indexOf('// ---------------------------------------------------- FULL REPORT, ONE LEVEL DEEPER (Q35)'),
  APP.indexOf('// apply.novikontas.org, from the SIS'));

function load() {
  const riga = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Riga', year: 'numeric', month: '2-digit', day: '2-digit' });
  const ctx = {
    CFG, location: { hash: '#/reports' }, C_RPT_PRESET: 'year', RPT: { from: '', to: '' }, C_PCOHORT: null, C_PF: {}, C_PQ: '', C_PEDIT: null, C_PMSG: '', C_PTAB: 'all',
    C_PF_EMPTY: () => ({}), C_JP: { col: null, view: 'board' }, C_STAGE_OF: new Map(), C_OUT_TAG: null, C_OUT_REASON: null, C_OUT_FILTER: null,
    C_JF_EMPTY: () => ({}), cPoolRouteJourney() {},
    esc: (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
    cDay: (iso) => (iso ? riga.format(new Date(iso)) : ''),
    cStage: (id) => ((CFG.stages || []).find((s) => s.id === id) || {}).label || id || '',
    cChannel: (c) => (!c || c === 'unknown' ? ['Not recorded', 'no source was kept'] : [c, '']),
    cSheetNotice: () => '', cTodayIso: () => localDate(),
    cScopeWord: () => '2026', cScopeList: () => [2026], cScopeAllYears: () => [2026], cNowYear: () => 2026,
    C_SCOPE_YEARS: [], C_MONTHS_LONG: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  };
  vm.runInNewContext([line('const C_MONTHS ='), line('const C_TERMINAL ='), line('const cPersonName ='), FNX('function cOnePerPerson('), FNX('function cAdmittedOnce('), BLOCK,
    'this.X = { cRepModel, cRepHtml, cRepEcho, cRepBody, setCh: (c) => { C_REP_CH = c; }, coh: () => C_REP_COH, setCoh: (c) => { C_REP_COH = c; } };'].join('\n'), ctx);
  return ctx;
}

// November 2026: two people submitted (one through the SIS with two applications, one moved by hand), plus everything
// that must NOT count: a hand-typed SIS record, an October submission the pull echoed in November, a set-aside SIS
// reference, a test person. One SIS application in November has nobody linked yet.
async function fixture() {
  const db = await openDb(':memory:');
  const person = (id, name, programme, status, created) => db.prepare(`INSERT INTO people (id, name, email, programme, status, created_at)
    VALUES (?,?,?,?,?,?)`).run(id, name, `${id}@example.com`, programme, status, created);
  await person('p1', 'Anna Berzina', 'NAV', 'Application', '2026-09-01T09:00:00.000Z');
  await person('p2', 'Janis Ozols', 'ENG', 'Application', '2026-08-15T09:00:00.000Z');
  await person('p3', 'Andris Vecais', 'NAV', 'Admitted', '2025-01-01T09:00:00.000Z');
  await person('p4', 'Peteris Kalns', 'ENG', 'Application', '2026-07-01T09:00:00.000Z');
  await person('p5', 'Test Person', 'NAV', 'Application', '2026-11-01T09:00:00.000Z');
  const sis = (ref, app, pid, status, reg, sub, chg, inbound = null) => db.prepare(`INSERT INTO sis_applicants (reference, application_id, person_id, status,
    registered_at, submitted_at, changed_at, inbound_id, synced_at) VALUES (?,?,?,?,?,?,?,?,?)`).run(ref, app, pid, status, reg, sub, chg, inbound, chg);
  await sis('R1', 'A1', 'p1', 'submitted', '2026-10-30T10:00:00Z', '2026-11-05T10:00:00Z', '2026-11-05T10:00:00Z');
  await sis('R1', 'A2', 'p1', 'submitted', '2026-10-30T10:00:00Z', '2026-11-06T10:00:00Z', '2026-11-06T10:00:00Z');
  await sis('R3', 'A3', 'p3', 'matriculated', '2026-11-09T08:00:00Z', '2026-11-09T08:00:10Z', '2026-11-09T08:00:20Z');   // typed in one go
  await sis('R4', 'A4', 'p4', 'submitted', '2026-10-01T10:00:00Z', '2026-10-20T10:00:00Z', '2026-11-02T10:00:00Z');
  await sis('R5', 'A5', null, 'submitted', '2026-11-10T10:00:00Z', '2026-11-12T10:00:00Z', '2026-11-12T10:00:00Z');       // nobody linked yet
  const ib = await db.prepare(`INSERT INTO inbound (channel, received_at, surface_at, suggested, state) VALUES ('sis', ?, ?, 'raw', 'archived')`)
    .run('2026-11-13T10:00:00Z', '2026-11-13T10:00:00Z');
  await sis('R6', 'A6', null, 'submitted', '2026-11-13T10:00:00Z', '2026-11-14T10:00:00Z', '2026-11-14T10:00:00Z', Number(ib.lastInsertRowid ?? 1));
  const moved = (pid, at) => db.prepare(`INSERT INTO events (person_id, kind, occurred_at, new_value) VALUES (?, 'status', ?, 'Application')`).run(pid, at);
  await moved('p2', '2026-11-10T12:00:00.000Z');   // by hand: no SIS date
  await moved('p4', '2026-11-02T10:05:00.000Z');   // the pull's echo of an October submission
  await moved('p5', '2026-11-03T10:00:00.000Z');   // a test person
  return db;
}

test('the server: submitted in November = the SIS submit date, or the day moved by hand; applications counted apart', async () => {
  const db = await fixture();
  const s = await submittedInPeriod(db, periodOf('2026-11-01', '2026-11-30'));
  assert.deepEqual(s.people.map((p) => p.id).sort(), ['p1', 'p2']);
  assert.deepEqual(s.people.find((p) => p.id === 'p1').programme, 'NAV');
  assert.equal(s.applications, 3, 'A1, A2 and the unlinked A5; never hand-typed A3, October A4 or set-aside A6');
  assert.deepEqual(s.appPeople, ['p1']);
  const oct = await submittedInPeriod(db, periodOf('2026-10-01', '2026-10-31'));
  assert.deepEqual(oct.people.map((p) => p.id), ['p4'], 'October has the October submission');
  assert.equal(oct.applications, 1);
  const r = await report(db, { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(r.submitted, s, '/api/report carries it');
});

async function page(month, period, ch = null) {
  const db = await fixture();
  const r = await report(db, period);
  const people = await db.prepare('SELECT * FROM people').all();
  const ctx = load();
  ctx.X.setCh(ch);
  const M = ctx.X.cRepModel(r, people, CFG, localDate(), month);
  ctx.X.setCoh(M.coh);
  const [from, to] = r.period.label.split(' to ');
  return { M, ctx, html: ctx.X.cRepHtml(M, from, to) };
}
const tab = (html, id) => { const i = html.indexOf(`id="rep-tab-${id}"`); return html.slice(i, html.indexOf('</div>', i)); };
const cohOf = (ctx, html) => { const k = (html.match(/data-coh="(q\d+)"/) || [])[1]; return k ? [...ctx.X.coh()[k].ids].sort() : null; };

test('a month chosen: Submitted applications 2 "in November", Applications 3, each opens its people', async () => {
  const { M, ctx, html } = await page('2026-11', { from: '2026-11-01', to: '2026-11-30' }, 'conversion');
  const conv = tab(html, 'conversion');
  assert.match(conv, /<span>Submitted applications<\/span><b><a class="rp-go"[^>]*data-n="2"[^>]*>2<\/a><\/b><small>in November<\/small>/);
  assert.doesNotMatch(conv, /Conversion|%/);
  assert.deepEqual(cohOf(ctx, conv), ['p1', 'p2'], 'the figure opens exactly its people');
  const apps = tab(html, 'applications');
  assert.match(apps, /<span>Applications<\/span><b><a class="rp-go"[^>]*data-n="3"[^>]*>3<\/a><\/b><small>in November · <a[^>]*data-n="1"[^>]*>1<\/a> person<\/small>/);
  assert.doesNotMatch(apps, /rp-nofig/, 'never a blank card');
  assert.deepEqual(cohOf(ctx, apps), ['p1']);
  // the open tab is not blank: the submitted people by programme, each bar opening its people
  const body = ctx.X.cRepBody('conversion', M);
  assert.match(body, /By programme/);
  const bars = [...body.matchAll(/<div class="kbar"[^>]*data-n="(\d+)" data-coh="(q\d+)"[^>]*><span class="kbl">([^<]+)</g)]
    .map((m) => [m[3], Number(m[1]), [...ctx.X.coh()[m[2]].ids]]).filter((x) => x[1]);
  assert.deepEqual(bars.sort(), [['ENG', 1, ['p2']], ['NAV', 1, ['p1']]]);
  assert.doesNotMatch(html, /—/, 'no em dash');
});

test('the whole year: nothing changes (Conversion and the plain Applications card)', async () => {
  const { M, html } = await page('', { years: [2026] });
  assert.equal(M.month, null);
  assert.match(tab(html, 'conversion'), /<span>Conversion<\/span>/);
  assert.match(tab(html, 'applications'), /<span>Applications<\/span><b class="rp-nofig"><\/b><small>Academy Application form → SIS<\/small>/);
  const app = FNX('async function viewReportsC() {');
  assert.match(app, /cRepModel\(r, people, CFG, cTodayIso\(\), P\.month \|\| ''\)/, 'the page passes the chosen month');
});
