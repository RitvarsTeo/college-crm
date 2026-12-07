// ONE ROW PER CHANNEL NAME (MASTER 07.12.2026): Reports > By channel showed "Email" twice (the values email and gmail,
// config channelAliases gmail -> Email), and "In person" twice (in_person and klatiene). Display only: an alias sits in its
// channel's row; the stored values stay. Synthetic people only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { report } from '../src/reports.js';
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


test('config: gmail is another name for Email and klatiene for In person', () => {
  assert.equal(CFG.channelAliases.gmail, CFG.channels.email);
  assert.equal(CFG.channelAliases.klatiene, CFG.channels.in_person);
});

test('Admitted, Leads and Conversion by channel: one Email row (email + gmail), one In person row (in_person + klatiene)', async () => {
  const db = await openDb(':memory:');
  const add = (id, ch, adm) => db.prepare(`INSERT INTO people (id, name, email, programme, status, created_at, admitted_at, source_channel)
    VALUES (?,?,?,?,?,?,?,?)`).run(id, 'Person ' + id, id + '@example.com', 'NAV', adm ? 'Admitted' : 'New', '2026-06-01T09:00:00.000Z', adm, ch);
  await add('a1', 'email', '2026-11-03T09:00:00.000Z'); await add('a2', 'email', '2026-11-04T09:00:00.000Z'); await add('a3', 'email', '2026-11-05T09:00:00.000Z');
  await add('a4', 'gmail', '2026-11-06T09:00:00.000Z');
  await add('a5', 'in_person', '2026-11-07T09:00:00.000Z'); await add('a6', 'klatiene', '2026-11-08T09:00:00.000Z');
  await add('a7', 'phone', '2026-11-09T09:00:00.000Z');
  const r = await report(db, { from: '2026-11-01', to: '2026-11-30' });
  const people = await db.prepare('SELECT * FROM people').all();
  const M = load().X.cRepModel(r, people, CFG, localDate(), '2026-11');
  const rows = (list) => Object.fromEntries(list.map((x) => [x.value, x.n ?? x.b]));
  assert.deepEqual(rows(M.admitted.byChannel), { email: 4, in_person: 2, phone: 1 });
  assert.ok(!M.admitted.byChannel.some((x) => ['gmail', 'klatiene'].includes(x.value)));
  const r2 = await report(db, { years: [2026] });
  const M2 = load().X.cRepModel(r2, people, CFG, localDate());
  assert.ok(!M2.leads.byChannel.some((x) => ['gmail', 'klatiene'].includes(x.value)), 'Leads too');
  assert.ok(!M2.conversion.byChannel.some((x) => ['gmail', 'klatiene'].includes(x.value)), 'Conversion too');
  const stored = await db.prepare(`SELECT COUNT(*) n FROM people WHERE source_channel IN ('gmail', 'klatiene')`).get();
  assert.equal(Number(stored.n), 2, 'the stored values stay');
  await db.close();
});

// his "Yes, merge" 07.12.2026: live Reports showed "Not recorded" 39 (unknown) and "not recorded" 1 (empty) as two rows
test('Leads by channel: an empty channel and unknown are one Not recorded row', async () => {
  const db = await openDb(':memory:');
  const add = (id, ch) => db.prepare(`INSERT INTO people (id, name, email, programme, status, created_at, source_channel)
    VALUES (?,?,?,?,?,?,?)`).run(id, 'Person ' + id, id + '@example.com', 'NAV', 'New', '2026-06-01T09:00:00.000Z', ch);
  await add('u1', 'unknown'); await add('u2', 'unknown'); await add('u3', null); await add('u4', 'phone');
  const r = await report(db, { years: [2026] });
  const people = await db.prepare('SELECT * FROM people').all();
  const M = load().X.cRepModel(r, people, CFG, localDate());
  const rows = Object.fromEntries(M.leads.byChannel.map((x) => [x.value, x.n ?? x.b]));
  assert.equal(rows.unknown, 3);
  assert.ok(!('(not recorded)' in rows), 'no second row');
  await db.close();
});
