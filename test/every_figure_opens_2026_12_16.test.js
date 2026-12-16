// EVERY FIGURE OPENS ITS LIST (his rule, said again 16.12.2026: every number must be clickable and lead somewhere).
// The Waiting on whom and Surveys blocks on Reports (Agent phase 0) showed plain numbers; each is now a link to exactly the
// people behind it. Invented ids.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const FNX = (name) => { const i = APP.indexOf(name); assert.ok(i >= 0, name); return APP.slice(i, APP.indexOf('\n}\n', i) + 2); };

function load() {
  const ctx = {
    C_REP_COH: {}, opened: [],
    esc: (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
    cDdMm: (s) => String(s || '').slice(8, 10) + '.' + String(s || '').slice(5, 7),
  };
  ctx.cGoCohort = (k) => ctx.opened.push(k);
  vm.createContext(ctx);
  vm.runInContext(['function cAgentFig', 'function cWaitReportHtml', 'function cSurveyReportHtml'].map(FNX).join('\n') + '\nthis.W = cWaitReportHtml;', ctx);
  return ctx;
}
const links = (html) => [...html.matchAll(/<a class="rp-go"[^>]*data-coh="([^"]+)"[^>]*>([^<]*)<\/a>/g)].map((m) => [m[1], m[2]]);

test('Waiting on whom: every number is a link to exactly its people', () => {
  const ctx = load();
  const html = ctx.W({ waiting: { us: 2, student: 1, sis: 0, unknown: 1, open: 4, ids: { us: ['p1', 'p2'], student: ['p3'], sis: [], unknown: ['p4'] } } });
  assert.deepEqual(links(html), [['wait:us', '2'], ['wait:student', '1'], ['wait:unknown', '1']]);
  assert.match(html, /<span>On the SIS<\/span><b>0<\/b>/, 'a zero opens nothing: there is nobody to show');
  assert.deepEqual(ctx.C_REP_COH['wait:us'].ids, ['p1', 'p2']);
  assert.match(ctx.C_REP_COH['wait:us'].label, /On us/);
  assert.match(html, /onclick="cGoCohort\(&quot;wait:us&quot;\);return false"/);
});

test('Surveys: queued, sent, answered, the ease and each way they found us open their people', () => {
  const ctx = load();
  const html = ctx.W({ waiting: { us: 0, student: 0, sis: 0, unknown: 0, open: 0, ids: {} },
    surveys: { admitted: { queued: 1, sent: 2, answered: 1, easeAvg: 4, easeOf: 1, found: [{ value: 'Website', count: 1 }] },
      notProceeding: { queued: 0, sent: 1, answered: 0 }, slow: [], reasons: [],
      ids: { 'admitted:queued': ['a'], 'admitted:sent': ['b', 'c'], 'admitted:answered': ['b'], 'admitted:ease': ['b'],
        'admitted:found:Website': ['b'], 'not_proceeding:sent': ['d'] } } });
  const L = Object.fromEntries(links(html));
  assert.equal(L['survey:admitted:queued'], '1');
  assert.equal(L['survey:admitted:sent'], '2');
  assert.equal(L['survey:admitted:answered'], '1');
  assert.equal(L['survey:admitted:ease'], '1', 'the "of N" opens the people who answered it; the average 4 opens them too');
  assert.match(html, /data-coh="survey:admitted:ease"[^>]*>4<\/a>/);
  assert.equal(L['survey:admitted:found:Website'], '1');
  assert.equal(L['survey:not_proceeding:sent'], '1');
  assert.deepEqual(ctx.C_REP_COH['survey:admitted:sent'].ids, ['b', 'c']);
});
