// TWO HALVES ON SCREEN (19.10.2026, the owner's pick A): the start page with two identical tiles, the door between the
// halves, the Training Centre menu and screens, People and access. The SERVER is the boundary (security_guards (e));
// these check what the screen draws and where each click goes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const fn = (name) => { const at = APP.indexOf(name); assert.ok(at >= 0, name); return APP.slice(at, APP.indexOf('\n}\n', at) + 3); };
const line = (start) => { const at = APP.indexOf(start); assert.ok(at >= 0, start); return APP.slice(at, APP.indexOf('\n', at) + 1); };

function door({ areas, hash, on = true }) {
  const seen = { drawn: null, replaced: null, area: null };
  const ctx = {
    AUTH: { on, user: on ? { name: 'T', areas } : null },
    location: { hash, pathname: '/', search: '', replace: (h) => { seen.replaced = h; } },
    // 29.10.2026: the start page writes its own address (#/start) in place
    history: { state: null, replaceState: (s, t, u) => { seen.address = u; } },
    document: { documentElement: { dataset: {} }, querySelector: () => null, querySelectorAll: () => [] },
    $: () => null,
    tcInstallNav: () => {}, cDrawNoArea: () => { seen.drawn = 'none'; },
    viewStart: async () => { seen.drawn = 'start'; }, viewAccess: async () => { seen.drawn = 'access'; },
    tcRoute: async (h) => { seen.drawn = 'tc ' + h; },
  };
  vm.runInNewContext([line('const cAreas = '), line('const cStartTiles = '), 'var C_AREA = "";', fn('function cSetArea('), fn('async function cAreaRoute('),
    'this.go = cAreaRoute; this.area = () => C_AREA;'].join('\n').replace(/^const /gm, 'var '), ctx);
  return { ctx, seen, run: async () => { const r = await ctx.go(hash); seen.area = ctx.area(); return r; } };
}

test('the door: one area lands in it, two areas open on the tiles, a half you may not open is never drawn', async () => {
  let d = door({ areas: ['academy', 'tc'], hash: '' });
  assert.equal(await d.run(), true); assert.equal(d.seen.drawn, 'start', 'both halves: the start page first');
  assert.equal(d.seen.address, '/#/start', 'the start page owns #/start, so the Academy tile (#/home) is always a move');
  d = door({ areas: ['academy'], hash: '' });
  assert.equal(await d.run(), false, 'Academy only: straight into Academy, no extra click'); assert.equal(d.seen.area, 'academy');
  d = door({ areas: ['tc'], hash: '' });
  await d.run(); assert.equal(d.seen.replaced, '#/tc', 'Training Centre only: straight into it');
  // patch 206 (30.11.2026, option B): Training Centre only has two Start tiles (Training Centre, Energy), so #/start opens
  d = door({ areas: ['tc'], hash: '#/start' });
  await d.run(); assert.equal(d.seen.drawn, 'start', 'Training Centre only: Start with Training Centre and Energy');
  assert.equal(d.seen.replaced, null);
  d = door({ areas: ['academy'], hash: '#/start' });
  await d.run(); assert.equal(d.seen.replaced, '#/home', 'Academy only: one tile, no start page');
  d = door({ areas: ['academy'], hash: '#/tc/companies' });
  await d.run(); assert.equal(d.seen.replaced, '#/home', 'a Training Centre link for an Academy account goes to Academy');
  assert.equal(d.seen.drawn, null);
  d = door({ areas: ['tc'], hash: '#/journey' });
  await d.run(); assert.equal(d.seen.replaced, '#/tc');
  d = door({ areas: [], hash: '#/home' });
  await d.run(); assert.equal(d.seen.drawn, 'none', 'no area: the no-access card');
  d = door({ areas: ['academy', 'tc'], hash: '#/tc/next' });
  await d.run(); assert.equal(d.seen.drawn, 'tc #/tc/next'); assert.equal(d.seen.area, 'tc');
  d = door({ areas: [], hash: '', on: false });
  await d.run(); assert.equal(d.seen.drawn, 'start', 'a laptop copy with sign-in off opens both');
});

test('the router asks the door first, and an account without Academy never asks for Academy\'s settings', () => {
  assert.match(fn('async function routeMove('), /cRouteState\(hash, qs\);[^\n]*\n\s*\/\/[^\n]*\n\s*if \(UI === 'c' && await cAreaRoute\(hash\)\) return;/);
  const shell = fn('async function startShell(');
  assert.ok(shell.indexOf('return startShellTc();') < shell.indexOf("api('/api/config')"));
  const tc = fn('async function startShellTc(');
  assert.doesNotMatch(tc, /api\/config|callPopStart|scope\/years/, 'nothing of Academy');
  assert.match(fn('function installCScope('), /!AUTH\.user\.areas\.includes\('academy'\)\) return;/);
});

test('the start page: two identical tiles with NO figures (owner 20.10: nothing that says someone is late), only the halves you open', () => {
  const v = fn('async function viewStart(');
  assert.match(v, /mine\.includes\('academy'\) \? tile\('#\/home', C_ICON\.adm, 'Academy', 'Open Academy'\)/);
  assert.match(v, /mine\.includes\('tc'\) \? tile\('#\/tc', TC_TILE_ICON, 'Training Centre', 'Open Training Centre'\)/);
  for (const word of ['Due today', 'New in the Inbox', 'Active leads', 'Due this week', 'Overdue contacts', 'Active clients', 'fig(', 'cHomeData', '/api/tc/home']) {
    assert.ok(!v.includes(word), `no figure on the door: ${word}`);
  }
  // identical at rest: one tile function, one class, no variant
  assert.equal((v.match(/class="dl-tile"/g) || []).length, 1);
  assert.match(APP, /html\.ui-c \.dl-tile\{display:flex;flex-direction:column;gap:18px;padding:24px 26px 20px;border-radius:16px;background:var\(--surface\);/);
});

test('the Training Centre menu: Home, Companies (no sub-items since 26.10.2026), the Help center; the logo goes to the tiles', () => {
  const nav = fn('function tcInstallNav(');
  for (const h of ['#/tc"', '#/tc/companies"', '#/tc/help"']) assert.ok(nav.includes(h), h);
  assert.doesNotMatch(nav, /data-c="tc-next"|data-c="tc-clients"|data-c="tc-prospects"|data-c="tc-review"/, 'the owner 26.10: "too much tabs"');
  assert.match(nav, /<div class="cnav tcnav"/, 'the Academy menu\'s own look');
  assert.match(nav, /<div class="ctabs tctabs"/, 'and its phone tabs');
  assert.match(fn('function cSetArea('), /brand\.setAttribute\('href', (cAreas\(\)\.length|cStartTiles\(\)) > 1 \? '#\/start'/);   // Start tiles: patch 206
  assert.match(APP, /html\.ui-c\[data-area="tc"\] \.shell > nav > \.cnav:not\(\.tcnav\), html\.ui-c:not\(\[data-area="tc"\]\) \.shell > nav > \.tcnav\{display:none!important\}/);
  assert.match(APP, /html\.ui-c\[data-area="tc"\] #cScope/, 'the Year filter is Academy\'s');
});

// 20.10.2026: TC Home became the owner's pick M1 (test/tc_home3_2026_10_20.test.js pins it); its figures still open
// the companies they count
test('Training Centre Home: the year first, Today, four cards, every one opening the companies it counts', () => {
  const h = fn('async function viewTcHome(');
  assert.match(h, /need\('Planned today', D\.today\.planned/);
  assert.match(h, /need\('This week', D\.today\.week/);
  for (const label of ['Trained', 'Client companies', 'New clients', 'Countries']) assert.match(h, new RegExp(`<span>${label}</span>`), label);
  assert.doesNotMatch(h, /Overdue/, 'no overdue figure on Home');
});

test('Companies, the company page, Next contacts and People and access are built from Intake\'s own parts', () => {
  const list = fn('function tcDrawCompanies(');
  // patch 176: the rows are grouped by letter (tcAzRows, the same row parts in Intake's p-rows) instead of cPoolRows
  for (const part of ['cPoolFrame(', 'cPoolFilters(', 'cPoolSelect(', 'tcAzRows(']) assert.ok(list.includes(part), part);
  // his pick 06.11.2026 "Remove from the list": no status filter on the list; it stays on the company page
  assert.ok(!list.includes("box('status'"));
  for (const f of ["'Area'", "'Country'", "'Person in charge'", "'Client'"]) assert.ok(list.includes(f), f);
  // the owner 26.10.2026, "B but with filters": Mine or All, every filter behind one Filters button, no status chart
  assert.ok(!/band: /.test(list) && !list.includes('tcAddnStrip'), 'no status chart, and no New additions strip (removed in patch 178, 24.11.2026)');
  assert.match(list, /onclick="tcFilter\('pic','me'\)">Mine <b>/);
  assert.match(list, /<summary class="btn ghost">Filters\$\{nf \? ` · \$\{nf\}` : ''\} ▾<\/summary>/);
  assert.match(list, /placeholder="Search company, city, country or person"/, "the box finds people too (the owner, 26.10.2026)");
  const page = fn('function tcDrawCompany(');
  for (const part of ['c-pgrid', 'c-pmain', 'c-pside', 'Next communication', 'Log a communication', 'Contacts', 'Courses per year', 'Communications and changes']) {
    assert.ok(page.includes(part), part);
  }
  assert.ok(fn('function tcDrawNext(').includes('cPoolCards('), 'Next contacts is Due\'s card band');
  const access = fn('async function viewAccess(');
  assert.match(access, /if \(!isAdmin\(\)\)/);
  assert.match(access, /api\('\/api\/admin\/access'\)/);
  assert.match(fn('async function cHelpAdmin('), /<a href="#\/access"[^>]*>People and access<\/a>/, 'in the Help center admin pills');
  assert.match(fn('function viewTcHelp('), /isAdmin\(\) \? '<h2 class="c-set-h">For admins<\/h2><div class="c-helpadmin"><a href="#\/access">People and access<\/a><a href="#\/tc\/review">Review list \(imported contacts\)<\/a>/);
});

test('Help keeps up: the Training Centre answers are one sentence each, and Academy says why there are two tiles', () => {
  const HELP = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'help.json'), 'utf8'));
  assert.ok(HELP.tc.faq.length >= 8);
  for (const f of [...HELP.tc.faq, HELP.faq.find((x) => x.id === 'two-tiles')]) {
    assert.match(f.id, /^[a-z0-9-]+$/);
    assert.doesNotMatch(f.a.replace(/\b(e\.g|i\.e)\./g, ''), /\.\s+\S/, 'one sentence: ' + f.id);
    assert.doesNotMatch(f.q + f.a, /[<>]/);
  }
  const ids = [...HELP.faq, ...HELP.tc.faq].map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length, 'ids unique across both halves');
  for (const h of HELP.tc.howto) assert.match(h.href, /^#\/tc(\/|$)/);
});
