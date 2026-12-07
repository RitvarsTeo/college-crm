// PIPELINE + 14-DAY TARGET (the owner's pick A "funnel rows", 07.12.2026: "the full pipeline so we can see where people
// fall off or wait. median should be 14 days"). Reports > Median time to admission opens with one row per stage: the
// people of the period who ever REACHED it (src/reports.js pipeline), the median days they stayed in it, every row a
// click to its people; under it the median time to admission against the target from config (targets.medianDays).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { pipeline, report, periodOf } from '../src/reports.js';
import { localDate } from '../src/bizday.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
const FNX = (name) => { const i = APP.indexOf(name); assert.ok(i >= 0, name); return APP.slice(i, APP.indexOf('\n}\n', i) + 2); };
const line = (start) => { const i = APP.indexOf(start); assert.ok(i >= 0, start); return APP.slice(i, APP.indexOf('\n', i)); };
const BLOCK = APP.slice(APP.indexOf('// ---------------------------------------------------- FULL REPORT, ONE LEVEL DEEPER (Q35)'),
  APP.indexOf('// apply.novikontas.org, from the SIS'));

const D = (s) => `2026-${s}T10:00:00.000Z`;
// a: New -> Contacted (3 d) -> Follow-up (14 d) -> Application (10 d) -> Admitted
// b: New -> Contacted (5 d) -> Not proceeding: reached New + Contacted only
// c: New, still there (no events)
// d: arrived and admitted by the SIS (first_channel sis): reached every stage, left out of the median to admission
// e: arrived before the period: not counted
// f: New -> Follow-up directly (Contacted reached, no stay known there), still in Follow-up
async function fixture() {
  const db = await openDb(':memory:');
  const add = (id, name, created, status, extra = {}) => db.prepare(`INSERT INTO people (id, name, email, created_at, status, admitted_at, first_channel)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, name, `${id}@example.com`, created, status, extra.admitted_at || null, extra.first_channel || null);
  const move = (id, at, to) => db.prepare(`INSERT INTO events (person_id, kind, direction, occurred_at, field, new_value) VALUES (?, 'status', 'note', ?, 'status', ?)`).run(id, at, to);
  await add('a', 'Anna Alpha', D('10-01'), 'Admitted', { admitted_at: D('11-10') });
  await move('a', D('10-03'), 'Contacted'); await move('a', D('10-06'), 'Follow-up'); await move('a', D('10-20'), 'Application'); await move('a', D('10-30'), 'Admitted');
  await add('b', 'Bruno Beta', D('10-02'), 'Not proceeding');
  await move('b', D('10-02'), 'Contacted'); await move('b', D('10-07'), 'Not proceeding');
  await add('c', 'Carla Gamma', D('10-05'), 'New');
  await add('d', 'Dmitri Delta', D('10-08'), 'Admitted', { admitted_at: D('10-08'), first_channel: 'sis' });
  await add('e', 'Eva Epsilon', '2025-06-01T10:00:00.000Z', 'Admitted', { admitted_at: D('10-15') });
  await add('f', 'Filip Phi', D('10-10'), 'Follow-up');
  await move('f', D('10-12'), 'Follow-up');
  return db;
}
const P = () => periodOf('2026-10-01', '2026-11-30');
const NOW = new Date(D('11-21'));

test('server: reached counts per stage, ever, with ids; Not proceeding counts where it passed through', async () => {
  const db = await fixture();
  const pl = await pipeline(db, P(), { now: NOW });
  assert.equal(pl.of, 5, 'the people who arrived in the period');
  const by = Object.fromEntries(pl.stages.map((s) => [s.id, s]));
  assert.deepEqual(pl.stages.map((s) => s.id), CFG.stageOrder);
  assert.deepEqual(by.New.reachedIds, ['a', 'b', 'c', 'd', 'f']);
  assert.deepEqual(by.Contacted.reachedIds, ['a', 'b', 'd', 'f']);
  assert.deepEqual(by['Follow-up'].reachedIds, ['a', 'd', 'f']);
  assert.deepEqual(by.Application.reachedIds, ['a', 'd']);
  assert.deepEqual(by.Admitted.reachedIds, ['a', 'd']);
  for (const s of pl.stages) assert.equal(s.reached, s.reachedIds.length);
});

test('server: median days in each stage; an unknown start is left out, never 0; nobody waits in Admitted', async () => {
  const db = await fixture();
  const by = Object.fromEntries((await pipeline(db, P(), { now: NOW })).stages.map((s) => [s.id, s]));
  // New: a 2, b 0, c 47 (still there, to today), d unknown end (no event, not New now), f 2 -> [0, 2, 2, 47] -> 2
  assert.deepEqual([by.New.waitDays, by.New.waitOf], [2, 4]);
  // Contacted: a 3, b 5 (to Not proceeding); f never had a Contacted event -> [3, 5] -> upper middle 5
  assert.deepEqual([by.Contacted.waitDays, by.Contacted.waitOf], [5, 2]);
  // Follow-up: a 14, f still there since 12.10 -> 40 -> [14, 40] -> 40
  assert.deepEqual([by['Follow-up'].waitDays, by['Follow-up'].waitOf], [40, 2]);
  assert.deepEqual([by.Application.waitDays, by.Application.waitOf], [10, 1]);
  assert.deepEqual([by.Admitted.waitDays, by.Admitted.waitOf], [null, 0]);
});

test('server: /api/report carries the pipeline; the median to admission keeps the SIS rule', async () => {
  const db = await fixture();
  const r = await report(db, { from: '2026-10-01', to: '2026-11-30' });
  assert.ok(r.pipeline && r.pipeline.stages.length === CFG.stageOrder.length);
  assert.equal(r.summary.medianOf, 2, 'a and e: d (SIS) is left out');
});

test('config: the 14-day target lives in config.targets, never in the page', () => {
  assert.equal(CFG.targets.medianDays, 14);
  assert.doesNotMatch(BLOCK, /target <strong class="ktgt-goal">14</);
  assert.match(BLOCK, /cfg\.targets\.medianDays/);
});

function load() {
  const ctx = {
    CFG, location: { hash: '#/reports' },
    esc: (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
    cDay: (iso) => (iso ? String(iso).slice(0, 10) : ''),
    cStage: (id) => ((CFG.stages || []).find((s) => s.id === id) || {}).label || id || '',
    cChannel: (c) => [c || 'Not recorded', ''], cSheetNotice: () => '', cTodayIso: () => '2026-11-21',
    cScopeWord: () => '2026', cScopeList: () => [2026], cScopeAllYears: () => [2026], cNowYear: () => 2026, C_SCOPE_YEARS: [],
    C_MONTHS_LONG: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  };
  vm.runInNewContext([line('const C_MONTHS ='), line('const C_TERMINAL ='), line('const cPersonName ='), FNX('function cOnePerPerson('), FNX('function cAdmittedOnce('), BLOCK,
    'this.X = { cRepModel, cRepBody, cRepPipe };'].join('\n'), ctx);
  return ctx.X;
}

test('page: funnel rows on one scale, each a click to its people, the longest stay in the mustard, then the target line', async () => {
  const db = await fixture();
  const r = await report(db, { from: '2026-10-01', to: '2026-11-30' });
  const people = await db.prepare('SELECT * FROM people').all();
  const X = load();
  const M = X.cRepModel(r, people, CFG, '2026-11-21');
  assert.equal(M.median.days, r.summary.medianDaysToAdmission, 'one median, the server\'s rule');
  assert.deepEqual(M.median.pipeline.map((x) => [x.id, x.n]), [['New', 5], ['Contacted', 4], ['Follow-up', 3], ['Application', 2], ['Admitted', 2]]);
  for (const x of M.median.pipeline) assert.deepEqual(M.coh[x.k].ids, r.pipeline.stages.find((s) => s.id === x.id).reachedIds, 'the row opens exactly its people');
  const html = X.cRepBody('median', M);   // report() runs to today: f is still in Follow-up, so its stay grows
  assert.ok(html.indexOf('<h2>Pipeline</h2>') >= 0 && html.indexOf('<h2>Pipeline</h2>') < html.indexOf('<h2>Spread</h2>'), 'the top block of the chapter');
  const rows = [...html.matchAll(/<div class="kbar" tabindex="0" role="button" data-n="(\d+)" data-coh="(q\d+)"[^>]*data-kgo="cohort\|\2"><span class="kbl">([^<]+)<\/span><span class="kbt"><i style="width:([\d.]+)%"><\/i><\/span><b>\d+<\/b><small class="rp-wait( late)?">([^<]*)<\/small>/g)];
  assert.deepEqual(rows.map((m) => [m[3], m[1], m[6], !!m[5]]), [['New', '5', '2 d', false], ['Contacted', '4', '5 d', false],
    ['Follow-up', '3', `${Math.round((Date.now() - Date.parse(D('10-12'))) / 86400000)} d`, true], ['Submitted application', '2', '10 d', false], ['Admitted', '2', '', false]]);
  assert.equal(rows[0][4], '100', 'one scale: the first stage is the full bar');
  assert.match(html, /<div class="ktgt rp-medt"[^>]*>.*<s style="left:[\d.]+%;right:auto"><\/s>/s, 'the target tick');
  assert.match(html, /Median time to admission<\/span> <strong><a class="rp-go"[^>]*data-coh="q\d+"[^>]*>\d+<\/a><\/strong> days/);
  assert.match(html, /target <strong class="ktgt-goal">14<\/strong>/);
  assert.doesNotMatch(html, /—|CRM/, 'no em dash, the app is Intake');
});

test('page: a stage nobody reached is not drawn; no median or no target draws no target line', () => {
  const X = load();
  assert.match(X.cRepPipe({ pipeline: [] }), /Nobody in this period/);
  const one = X.cRepPipe({ pipeline: [{ id: 'New', n: 3, k: 'q1', wait: null }], days: null, target: 14 });
  assert.doesNotMatch(one, /ktgt/);
  assert.match(one, /<small class="rp-wait"><\/small>/, 'an unknown stay shows nothing, never 0');
  const M = { pipeline: [{ id: 'New', n: 3, k: 'q1', wait: 2 }], days: 20, target: null, over: { k: 'q9', n: 1 } };
  assert.doesNotMatch(X.cRepPipe(M), /ktgt/);
});
