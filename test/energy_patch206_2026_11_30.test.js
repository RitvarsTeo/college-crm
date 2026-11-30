// PATCH 206 (30.11.2026). His pick: "How our clients changed" on the Energy Client book = ENERGY ONLY (the same section,
// Energy figures). And an account that opens Training Centre only lands on Training Centre Home with "<- Start" on top;
// Start shows Training Centre and Energy (option B, recommended on his "recommend"). Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

for (const k of ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'CRM_DB_DATABASE_URL_UNPOOLED', 'INTAKE_DATABASE_URL']) process.env[k] = '';
const { openDb } = await import('../src/db.js');
const tc = await import('../src/tc.js');
const mr = await import('../src/tcmr.js');

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');

test('Energy only: the review totals, ratings and rows count review names matched to an Energy company, nothing else', async () => {
  const db = await openDb();
  await tc.addCompany(db, { name: 'Example Shipping SIA', country: 'Latvia', areas: ['TC'] }, 'T');
  await tc.addCompany(db, { name: 'Sample Wind GmbH', country: 'Germany', areas: ['ENERGY'] }, 'T');
  await tc.addCompany(db, { name: 'Demo Offshore Ltd', country: 'Denmark', areas: ['TC', 'ENERGY'] }, 'T');
  await mr.mrLoad(db, [
    { name: 'Example Shipping SIA', year: 2024, trainees: 100, rating: 4 }, { name: 'Example Shipping SIA', year: 2025, trainees: 120 },
    { name: 'Sample Wind GmbH', year: 2024, trainees: 30, rating: 5 }, { name: 'Sample Wind GmbH', year: 2025, trainees: 40 },
    { name: 'Demo Offshore Ltd', year: 2025, trainees: 7 },
    { name: 'Nobody Known', year: 2025, trainees: 9 },
  ], 'T', { apply: true });
  const all = await mr.trends(db, {});
  assert.deepEqual([all.review[2024], all.review[2025], all.total], [130, 176, 4], 'Training Centre unchanged');
  const en = await mr.trends(db, { area: 'ENERGY' });
  assert.deepEqual([en.review[2024], en.review[2025]], [30, 47], 'Sample Wind + Demo Offshore; the TC-only company and the unmatched name left out');
  assert.deepEqual(en.rows.map((r) => r.name).sort(), ['Demo Offshore Ltd', 'Sample Wind GmbH']);
  assert.deepEqual(en.ratingAvg, { 2024: 5 });
  assert.deepEqual(await mr.trends(db, { area: 'OPITO' }), { years: [], rows: [] }, 'a division with no review names: no section');
});

test('the route and the page ask for the division; the server takes only a known one', () => {
  const at = SERVER.indexOf("p === '/api/tc/trends' && req.method === 'GET'");
  const route = SERVER.slice(at, SERVER.indexOf('\n    }\n', at));
  assert.match(route, /tc\.AREA_IDS\.includes\(String\(url\.searchParams\.get\('area'\) \|\| ''\)\)/);
  assert.match(route, /tchome\.homeYear\(db, \{ me: await tcMe\(req, url\), area \}\)/);
  assert.match(route, /tcmr\.trends\(db, \{ all: url\.searchParams\.get\('all'\) === '1', excelByYear, area \}\)/);
  const load = APP.slice(APP.indexOf('async function tcTrendsLoad('), APP.indexOf('function tcTrendsHtml('));
  assert.match(load, /if \(T_DIV\) q\.set\('area', T_DIV\)/);
  assert.match(APP, /next to the TC Excel\$\{T_DIV \? ': Energy companies only' : ''\}\./);
});

test('Training Centre only: two Start tiles, so Start opens and Home carries "<- Start"; signing in still lands on Training Centre Home', () => {
  const line = APP.match(/const cStartTiles = [^\n]+/)[0];
  const tiles = (areas) => new Function('cAreas', line + '\nreturn cStartTiles();')(() => areas);
  assert.equal(tiles(['tc']), 2, 'Training Centre and Energy');
  assert.equal(tiles(['academy']), 1);
  assert.equal(tiles(['academy', 'tc']), 3);
  assert.equal(tiles(['academy', 'review']), 1, 'review is no tile');
  const route = APP.slice(APP.indexOf('async function cAreaRoute('), APP.indexOf('async function viewStart('));
  assert.match(route, /if \(cStartTiles\(\) < 2\) \{ location\.replace\(mine\.includes\('academy'\) \? '#\/home' : '#\/tc'\); return true; \}/);
  // landing (an empty address) still asks for two AREAS, so a Training Centre account lands on its Home
  assert.match(route, /if \(hash === '#\/start' \|\| \(!location\.hash && mine\.length > 1\)\) \{/);
  assert.match(route, /if \(!mine\.includes\('academy'\)\) \{ location\.replace\('#\/tc'\); return true; \}/);
  assert.match(APP, /brand\.setAttribute\('href', cStartTiles\(\) > 1 \? '#\/start' : home\)/);
});

test('TC Home, Trained by year: the inline legend wraps inside its own box, never under "click a year -> Clients"', () => {
  assert.match(APP, /html\.ui-c \.ksh \.klegend\.inline\{flex:1 1 auto;flex-wrap:wrap;justify-content:flex-end;row-gap:4px;min-width:0\}/);
});
