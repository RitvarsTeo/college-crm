// EGRESS 217 (15.12.2026, the Supabase alert at 2.61 of 5 GB): the menu's NEW counts re-read the whole People list and the Inbox on
// every move in the app (route() -> markCNav -> cNavCounts, and refreshBadge read the Inbox and the summary again), on top of the
// page's own reads: opening one person cost about 1 MB from the database. Now those reads are shared (api(path, { share })).
// ALWAYS FRESH (16.12.2026): a finished read is reused only inside the same move (one route()), never across moves, so the menu
// NEW counts and the Journey Arrived figure show a colleague's change at once. Only last year's report is kept 10 minutes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT } from './security_helpers.js';

const html = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const from = html.indexOf('const C_SHARED = new Map();');
const to = html.indexOf('const post = (path, data) =>');
const code = html.slice(from, to) + '\nconst post = (path, data) => api(path, { method: "POST", body: JSON.stringify(data || {}) });';

function page() {
  const calls = [];
  const ctx = { calls, structuredClone, Date, Map, Error, console,
    cSafeHeaders: (o) => o, busy: () => {}, cScoped: (p) => p, ACTOR: 'Test', AUTH: { on: false }, signedOut: () => {},
    fetch: async (p, o) => { calls.push(((o && o.method) || 'GET') + ' ' + p); await new Promise((r) => setTimeout(r, 5));
      return { ok: true, status: 200, json: async () => ({ path: p, rows: [{ id: 'p1' }] }) }; } };
  vm.createContext(ctx);
  vm.runInContext(code + '\nthis.api = api; this.post = post; this.C_SHARED = C_SHARED; this.setMove = (v) => { C_MOVE = v; };', ctx);
  return ctx;
}

test('inside one move a shared read is joined or reused; each caller gets its own copy', async () => {
  const P = page();
  P.setMove({});
  const [a, b] = await Promise.all([P.api('/api/people', { share: 0 }), P.api('/api/people', { share: 0 })]);
  assert.deepEqual(P.calls, ['GET /api/people'], 'the counts and the page asked at the same time: one read');
  a.rows[0].id = 'changed';
  assert.equal(b.rows[0].id, 'p1', 'copies, not one shared object');
  await P.api('/api/people', { share: 0 });
  assert.equal(P.calls.length, 1, 'the badge later in the same move reuses it');
  await P.api('/api/people');
  assert.equal(P.calls.length, 2, 'a read without share is never shared');
});

test('ALWAYS FRESH: a finished read is never reused after its move, or outside a move', async () => {
  const P = page();
  P.setMove({});
  await P.api('/api/intake', { share: 0 });
  P.setMove({});                                 // the next move: what a colleague changed meanwhile must show
  await P.api('/api/intake', { share: 0 });
  assert.equal(P.calls.length, 2, 'a new move reads fresh, at once (no minute of staleness)');
  P.setMove(null);                               // between moves (a redraw, a click on a pool)
  await P.api('/api/intake', { share: 0 });
  await P.api('/api/intake', { share: 0 });
  assert.equal(P.calls.length, 4, 'outside a move every finished read is fresh');
  const [x, y] = await Promise.all([P.api('/api/intake', { share: 0 }), P.api('/api/intake', { share: 0 })]);
  assert.equal(P.calls.length, 5, 'two asks at the same moment still share the one on its way');
  assert.ok(x && y);
});

test('any write empties the shared reads, so the next count is fresh even inside the move', async () => {
  const P = page();
  P.setMove({});
  await P.api('/api/intake', { share: 0 });
  await P.post('/api/people/p1/note', { body: 'x' });
  await P.api('/api/intake', { share: 0 });
  assert.deepEqual(P.calls, ['GET /api/intake', 'POST /api/people/p1/note', 'GET /api/intake']);
});

test('last year (share > 0) is kept for its time across moves; nothing else is', async () => {
  const P = page();
  P.setMove({});
  await P.api('/api/report?asof=end', { share: 600000 });
  P.setMove(null);
  await P.api('/api/report?asof=end', { share: 600000 });
  assert.equal(P.calls.length, 1);
  assert.equal((html.match(/share: [1-9]\d*/g) || []).join(','), 'share: 600000', 'the only time-kept read is last year\'s report');
});

test('a move is one route(): opened at its start and closed at its end', () => {
  assert.match(html, /async function route\(\) \{\n  const mv = \{\}; C_MOVE = mv;\n  try \{ return await routeMove\(\); \} finally \{ if \(C_MOVE === mv\) C_MOVE = null; \}\n\}\nasync function routeMove\(\) \{/);
});

test('the menu counts, the badge and the pages that read the same lists use it', () => {
  assert.match(html, /api\('\/api\/intake', \{ share: 0 \}\), api\('\/api\/tasks\?scope=open', \{ share: 0 \}\), api\('\/api\/people', \{ share: 0 \}\)/);
  // the badge starts both reads at once, while the move is still on (an await between them read the Inbox after the move)
  assert.match(html, /const sP = api\('\/api\/summary', \{ share: 0 \}\); const iP = api\('\/api\/intake', \{ share: 0 \}\);/);
  assert.match(html, /api\('\/api\/people' \+ \(qs \? '\?' \+ qs : ''\), \{ share: 0 \}\)/);
  assert.match(html, /if \(opts && opts\.method && opts\.method !== 'GET'\) C_SHARED\.clear\(\);/);
});

test('the report: Home and the Journey band share it only within one move; last year is kept 10 minutes', () => {
  assert.match(html, /api\(cEu\('\/api\/report\?' \+ cScopeReportQs\(\)\), \{ share: 0 \}\),/);
  assert.match(html, /api\(cEu\('\/api\/report\?' \+ cScopeReportQs\(\)\), \{ share: 0 \}\)\.catch\(\(\) => null\)\]\);/);
  assert.match(html, /asof=end`\), \{ share: 600000 \}\)/);
});
