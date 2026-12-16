// EGRESS 217 (15.12.2026, the Supabase alert at 2.61 of 5 GB): the menu's NEW counts re-read the whole People list and the Inbox on
// every move in the app (route() -> markCNav -> cNavCounts, and refreshBadge read the Inbox and the summary again), on top of the
// page's own reads: opening one person cost about 1 MB from the database. Now those reads are shared (api(path, { share })): one on
// its way is joined, one finished within a minute is reused, and any write empties it so the user's own change shows at once.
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
  vm.runInContext(code + '\nthis.api = api; this.post = post; this.C_SHARED = C_SHARED;', ctx);
  return ctx;
}

test('a shared read joins one on its way and reuses one within its time; each caller gets its own copy', async () => {
  const P = page();
  const [a, b] = await Promise.all([P.api('/api/people', { share: 60000 }), P.api('/api/people', { share: 0 })]);
  assert.deepEqual(P.calls, ['GET /api/people'], 'the counts and the page asked at the same time: one read');
  a.rows[0].id = 'changed';
  assert.equal(b.rows[0].id, 'p1', 'copies, not one shared object');
  await P.api('/api/people', { share: 60000 });
  assert.equal(P.calls.length, 1, 'within a minute the counts reuse it');
  await P.api('/api/people', { share: 0 });
  assert.equal(P.calls.length, 2, 'share 0 (a page) always reads fresh when nothing is on its way');
  await P.api('/api/people');
  assert.equal(P.calls.length, 3, 'a read without share is never shared');
});

test('any write empties the shared reads, so the next count is fresh', async () => {
  const P = page();
  await P.api('/api/intake', { share: 60000 });
  await P.post('/api/people/p1/note', { body: 'x' });
  await P.api('/api/intake', { share: 60000 });
  assert.deepEqual(P.calls, ['GET /api/intake', 'POST /api/people/p1/note', 'GET /api/intake']);
});

test('the menu counts, the badge and the pages that read the same lists use it', () => {
  assert.match(html, /api\('\/api\/intake', \{ share: 60000 \}\), api\('\/api\/tasks\?scope=open', \{ share: 60000 \}\), api\('\/api\/people', \{ share: 60000 \}\)/);
  assert.match(html, /await api\('\/api\/summary', \{ share: 60000 \}\)/);
  assert.match(html, /const i = await api\('\/api\/intake', \{ share: 60000 \}\)/);
  assert.match(html, /api\('\/api\/people' \+ \(qs \? '\?' \+ qs : ''\), \{ share: 0 \}\)/);
  assert.match(html, /if \(opts && opts\.method && opts\.method !== 'GET'\) C_SHARED\.clear\(\);/);
});

test('the report: Home reads it fresh and leaves it; the Journey band reuses it up to a minute; last year is kept 10 minutes', () => {
  assert.match(html, /api\(cEu\('\/api\/report\?' \+ cScopeReportQs\(\)\), \{ share: 0 \}\),/);
  assert.match(html, /api\(cEu\('\/api\/report\?' \+ cScopeReportQs\(\)\), \{ share: 60000 \}\)\.catch\(\(\) => null\)\]\);/);
  assert.match(html, /asof=end`\), \{ share: 600000 \}\)/);
});
