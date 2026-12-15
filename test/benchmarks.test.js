// BENCHMARKS on Reports > Conversion, variant A (the owner picked it 06.10.2026): our live step rate as a dot on the
// grey "typical" band, the value above, the working (a -> b) under the name, a small source label under the band.
// Pinned here: a drawn benchmark always has its source; values come only from config; our dot is the server's figure;
// the dot and the working open exactly the people they count.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { report, liveSteps, periodOf } from '../src/reports.js';
import { localDate } from '../src/bizday.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
const FNX = (name) => { const i = APP.indexOf(name); return APP.slice(i, APP.indexOf('\n}\n', i) + 2); };
const line = (start) => { const i = APP.indexOf(start); assert.ok(i >= 0, start); return APP.slice(i, APP.indexOf('\n', i)); };
const BLOCK = APP.slice(APP.indexOf('// ---------------------------------------------------- FULL REPORT, ONE LEVEL DEEPER (Q35)'),
  APP.indexOf('// apply.novikontas.org, from the SIS'));
const DAY = 86400000;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
// PARKED 07.10.2026 (config benchmarks.on false): the machinery below is tested with the switch ON, so it still works when
// the owner brings the benchmarks back; test/benchmarks_parked.test.js holds that Reports shows none today.
const ON = { ...CFG, benchmarks: { ...CFG.benchmarks, on: true } };
const NEEDS = ['definition', 'source', 'url', 'year', 'region', 'confidence'];

function load(cfg = CFG) {
  const ctx = {
    CFG: cfg, location: { hash: '#/reports' }, C_RPT_PRESET: 'year', RPT: { from: '', to: '' }, C_PCOHORT: null, C_PF: {}, C_PQ: '', C_PEDIT: null, C_PMSG: '', C_PTAB: 'journey',
    C_PF_EMPTY: () => ({}), viewJourneyPool() {}, C_JP: { col: null, view: 'board' }, C_STAGE_OF: new Map(),
    C_OUT_TAG: null, C_OUT_REASON: null, C_OUT_FILTER: null, C_JF_EMPTY: () => ({ stage: [] }), cPoolRouteJourney() {},
    esc: (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
    cDay: (iso) => String(iso || '').slice(0, 10),
    cStage: (id) => ((CFG.stages || []).find((s) => s.id === id) || {}).label || id || '',
    cChannel: (c) => [c || 'Not recorded', ''], cSheetNotice: () => '', cTodayIso: () => localDate(),
    cScopeWord: () => localDate().slice(0, 4), cScopeDates: () => [localDate().slice(0, 4) + '-01-01', ''],
    // Q59: the corner's set of years (here the current year alone) and the month list Reports builds from it
    cScopeList: () => [Number(localDate().slice(0, 4))], cScopeAllYears: () => [Number(localDate().slice(0, 4))], cNowYear: () => Number(localDate().slice(0, 4)),
    C_SCOPE_YEARS: [], C_MONTHS_LONG: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  };
  vm.runInNewContext([line('const C_MONTHS ='), line('const C_TERMINAL ='), line('const cPersonName ='), FNX('function cOnePerPerson('), FNX('function cAdmittedOnce('), BLOCK,
    'this.X = { cRepModel, cRepHtml, cRepBench, cRepBenchRows, getCoh: () => C_REP_COH, setCoh: (c) => { C_REP_COH = c; } };'].join('\n'), ctx);
  return ctx;
}

// people: [id, daysAgo, status now, admitted?, stages they were moved to (History)]
async function dataset(rows) {
  const db = await openDb(':memory:');
  for (const [id, d, status, admitted, moved = []] of rows) {
    await db.prepare(`INSERT INTO people (id,name,status,owner,source_channel,created_at,last_contact_at,admitted_at) VALUES (?,?,?,?,?,?,?,?)`)
      .run(id, 'Paraugs ' + id, status, 'Admissions', 'website', ago(d), ago(d), admitted ? ago(d - 30) : null);
    let from = 'New';
    for (const to of moved) {
      await db.prepare(`INSERT INTO events (person_id,kind,direction,occurred_at,subject,body,actor,origin,field,old_value,new_value)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, 'status', 'note', ago(d - 1), `Status: ${from} -> ${to}`, '', 'Admissions', 'manual', 'status', from, to);
      from = to;
    }
  }
  return db;
}
const YEAR_TO_TODAY = () => ({ from: '2000-01-01', to: localDate() });
const ROWS = [
  // arrived long ago
  ['m1', 200, 'Admitted', true, ['Application', 'Contract', 'Admitted']],
  ['m2', 150, 'Not proceeding', false, ['Application', 'Contract', 'Not proceeding']],   // reached Contract, then stopped
  ['m3', 120, 'Not proceeding', false, ['Contacted', 'Application', 'Not proceeding']],   // reached Application only
  ['m4', 100, 'Contacted', false, ['Contacted']],
  ['m5', 90, 'Application', false, ['Application', 'Contract', 'Application']],   // moved back when Contract was removed
  ['m6', 70, 'New', false],
  // arrived recently: counted too (live, 15.12.2026)
  ['y1', 20, 'Application', false, ['Application']],
  ['y2', 5, 'Admitted', true, ['Application', 'Contract', 'Admitted']],
];

test('config: every benchmark carries its value, definition and full source, next to targets', () => {
  const keys = Object.keys(CFG);
  assert.equal(keys.indexOf('benchmarks'), keys.indexOf('targets') + 2, 'beside targets (after its _note)');
  assert.equal(CFG.benchmarks.minN, 20);
  const rows = CFG.benchmarks.rows;
  assert.deepEqual(rows.map((b) => [b.id, b.step, b.low ?? b.value, b.high ?? b.unit]), [
    ['lead_to_application', 'leadToApplication', 15, 35], ['contract_to_admitted', 'applicationToAdmitted', 88, 93],
    ['first_reply', 'firstReply', 198, 'min']], 'the first-reply row (07.10.2026): 3 h 18 min, on a 24 h track');
  for (const b of rows) {
    for (const f of NEEDS) assert.ok(b[f] != null && String(b[f]).trim(), `${b.id}: ${f}`);
    assert.match(b.url, /^https:\/\//, b.id);
  }
  for (const b of rows.slice(0, 2)) { assert.match(b.source, /Noel-Levitz, 2010/); assert.equal(b.year, 2010); }
  assert.match(rows[2].source, /UPCEA, Secret Shopper Benchmarking Study 2025/);
  assert.deepEqual([rows[2].year, rows[2].scale.max], [2025, 1440]);
});

test('a benchmark without its source is never drawn, and the page holds no benchmark value of its own', () => {
  const { X } = load(ON);
  // the contract row is OFF since the Contract stage was removed (Q75, 07.10.2026); switched on here to test the rule
  const rows = ON.benchmarks.rows.map((b) => (b.id === 'contract_to_admitted' ? { ...b, on: true } : b));
  const BON = { ...ON.benchmarks, rows };
  const steps = { leadToApplication: { of: 30, pct: 40, ofIds: [], reachedIds: [] }, applicationToAdmitted: { of: 5, pct: 80, ofIds: [], reachedIds: [] } };
  assert.equal(X.cRepBenchRows(steps, BON).length, 2);
  assert.equal(X.cRepBenchRows(steps, ON.benchmarks).length, 1, 'the parked contract row is not drawn');
  for (const f of NEEDS) {
    const bad = { ...BON, rows: rows.map((b, i) => (i === 0 ? { ...b, [f]: '' } : b)) };
    assert.deepEqual(X.cRepBenchRows(steps, bad).map((x) => x.b.id), ['contract_to_admitted'], `no ${f}: not drawn`);
  }
  assert.equal(X.cRepBenchRows({}, ON.benchmarks).length, 0, 'no server figure: not drawn');
  // values live in config only
  const page = APP.slice(APP.indexOf('const C_BENCH_NEEDS'), APP.indexOf('// One figure, drawn as the click to its people.'));
  for (const hard of ['15', '35', '88', '93', 'Noel', '2010', 'typical colleges']) assert.ok(!page.includes(hard), 'hard-coded: ' + hard);
});

test('server: the step rates count everyone who arrived and EVER reached the stage, from History too', async () => {
  const db = await dataset(ROWS);
  const s = (await liveSteps(db, periodOf(YEAR_TO_TODAY().from, YEAR_TO_TODAY().to))).steps;
  assert.deepEqual([s.leadToApplication.of, s.leadToApplication.reached, s.leadToApplication.pct], [8, 6, 75],
    'm1 m2 m3 m5 y1 y2 reached Application (m2 m3 stopped later); nobody is left out for being recent');
  assert.deepEqual([...s.leadToApplication.reachedIds].sort(), ['m1', 'm2', 'm3', 'm5', 'y1', 'y2']);
  assert.deepEqual([s.applicationToAdmitted.of, s.applicationToAdmitted.reached, s.applicationToAdmitted.pct], [6, 2, 33.3],
    'm1 m2 m3 m5 y1 y2 reached Submitted application; m1 and y2 admitted');
  assert.deepEqual([...s.applicationToAdmitted.ofIds].sort(), ['m1', 'm2', 'm3', 'm5', 'y1', 'y2']);
  assert.equal(s.contractToAdmitted, undefined, 'no step from a stage that no longer exists');
  const r = await report(db, YEAR_TO_TODAY());
  assert.deepEqual(r.steps.leadToApplication.reachedIds, s.leadToApplication.reachedIds, 'the report carries the same figure');
});

test('the page: our dot is the server figure; the track (dot) and the working open exactly its people; "~" and hollow under minN', async () => {
  const db = await dataset(ROWS);
  const r = await report(db, YEAR_TO_TODAY());
  const people = await db.prepare('SELECT * FROM people').all();
  const ctx = load(ON);
  const M = ctx.X.cRepModel(r, people, ON, localDate());
  const B = M.conversion.bench;
  assert.deepEqual(B.map((x) => [x.b.id, x.pct, x.few]), [['lead_to_application', 75, true]], 'the parked contract row is not drawn');
  for (const x of B) {
    const s = r.steps[x.b.step];
    assert.equal(x.pct, s.pct, 'dot = server');
    assert.deepEqual([...M.coh[x.won.k].ids], s.reachedIds, 'the dot opens who reached');
    assert.deepEqual([...M.coh[x.base.k].ids], s.ofIds, 'the working opens the base');
  }
  const html = ctx.X.cRepBench(B);
  const row = (id) => html.slice(html.indexOf(`data-bench="${id}"`), html.indexOf('</div></div>', html.indexOf(`data-bench="${id}"`)));
  const a = row('lead_to_application');
  assert.match(a, /<b>Lead to application<\/b><small><a class="rp-go"[^>]*data-coh="(q\d+)"[^>]*>8<\/a> &rarr; <a class="rp-go"[^>]*>6<\/a><\/small>/, 'working in word order, both open their people');
  assert.match(a, /<span class="bm-band" style="left:15%;width:20%"><\/span>/);
  assert.match(a, />15-35% typical<small>US 4-year colleges, 2010<\/small>/);
  const won = B[0].won.k;
  assert.match(a, new RegExp(`<div class="bm-trackbox" tabindex="0" role="button" data-coh="${won}" data-kgo="cohort\|${won}" data-tip="Lead to application\|~75%\|15-35% typical · US 4-year colleges, 2010">`),
    'the whole track, dot included, is one click to the people the dot counts');
  assert.match(a, /<span class="bm-dot few" style="left:75%" data-v="~75%"><b>~75%<\/b><i><\/i><\/span>/, 'hollow and "~" under minN');
  assert.match(a, /<span class="bm-end bm-0">0<\/span><span class="bm-end bm-100">100%<\/span>/, 'the track says its scale');
  // enough people: solid dot, no "~"
  const many = ctx.X.cRepBench([{ ...B[0], few: false }]);
  assert.match(many, /<span class="bm-dot" style="left:75%" data-v="75%"><b>75%<\/b>/);
  // nobody arrived: no dot, the band still there
  const none = ctx.X.cRepBench([{ ...B[0], pct: null }]);
  assert.ok(!none.includes('bm-dot') && none.includes('bm-band'));
});

test('on Reports > Conversion, above Where the rest are now, the old Reached block gone; colours from the metric palette, light and dark', async () => {
  assert.match(APP, /return `\$\{cRepBench\(C\.bench\)\}<div class="c-rgrid">\$\{cRepBlock\('Where the rest are now'/);
  assert.ok(!APP.includes("cRepBlock('Reached'") && !APP.includes('reachedApplication'), 'the old Reached block is gone: one figure, not two (06.10)');
  const css = APP.slice(APP.indexOf('/* BENCHMARKS on Reports > Conversion'), APP.indexOf('@media (max-width:700px){ html.ui-c .bm-row'));
  assert.match(css, /\.bm-dot i\{[^}]*background:#29a8df/);
  assert.match(css, /html\.ui-c\{--bm-band:#c9d3de;--bm-ring:#fff\}/);
  const dark = [...APP.matchAll(/html\.ui-c\[data-theme="dark"\]\{([^}]*)\}/g)].map((m) => m[1]);
  assert.equal(dark.length, 1, 'inside the one dark palette');
  assert.match(dark[0], /--bm-band:#3f5f80;--bm-ring:var\(--surface\)/);
  assert.ok(!/<p[ >]/.test(load().X.cRepBench([{ b: CFG.benchmarks.rows[0], few: false, pct: 40, base: { k: 'q1', n: 10 }, won: { k: 'q2', n: 4 } }])), 'no paragraphs');
});
