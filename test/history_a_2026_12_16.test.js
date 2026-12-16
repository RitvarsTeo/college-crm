// HISTORY A (HIS PICK 16.12.2026): the person card's History says at a glance what happened last. Oldest on top stays (his
// 20.11 pick); a Latest box on top (what, how long ago, who has the next move, a jump to it); one compact row per entry with
// the date in its own column and an icon; a long text cut to one line with Show all. Invented names.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const FNX = (name) => { const i = APP.indexOf(name); assert.ok(i >= 0, name); return APP.slice(i, APP.indexOf('\n}\n', i) + 2); };
const line = (start) => { const i = APP.indexOf(start); assert.ok(i >= 0, start); return APP.slice(i, APP.indexOf('\n', i)); };

function load(today = '2026-12-16') {
  const ctx = {
    esc: (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
    cStamp: (s) => String(s || '').slice(0, 16).replace('T', ' '), cDay: (s) => String(s || '').slice(0, 10), cTodayIso: () => today,
    C_WAIT_LABEL: { us: 'Waiting on us', student: 'Waiting on the student', sis: 'Waiting on the SIS' },
  };
  vm.createContext(ctx);
  vm.runInContext([line('const C_HIST_LONG'), line('const cMailBubble'), FNX('function cHistKind'), FNX('function cHistRow'), FNX('function cHistAgo'), FNX('function cHistLatest')].join('\n')
    + '\nthis.R = cHistRow; this.L = cHistLatest; this.M = cMailBubble; this.A = cHistAgo;', ctx);
  return ctx;
}
const P = { name: 'Example Student', waiting: { waitingOn: 'student' } };

test('the Latest box: what happened last, how long ago, who has the next move, and a jump to it', () => {
  const c = load();
  const mail = { at: '2026-12-07T09:23:00Z', m: { dir: 'out', who: 'edu@', at: '2026-12-07T09:23:00Z', body: 'Good day!' } };
  const h = c.L(mail, P);
  assert.match(h, /class="c-hlatest"/);
  assert.match(h, /✉ Email from us/);
  assert.match(h, /9 days ago/);
  assert.match(h, /Waiting on the student/);
  assert.match(h, /getElementById\('cHistLast'\)/);
  assert.equal(c.A('2026-12-16T08:00:00Z'), 'today');
  assert.equal(c.A('2026-12-15T08:00:00Z'), 'yesterday');
  const call = { at: '2026-12-01T10:00:00Z', e: { kind: 'call', direction: 'in', subject: 'Incoming call, answered' } };
  assert.match(c.L(call, { name: 'X' }), /☎ Incoming call, answered/);
  assert.doesNotMatch(c.L(call, { name: 'X' }), /c-hchip/, 'no wait chip when it is not known');
  assert.equal(c.L(undefined, P), '');
});

test('one compact row per entry: date column, icon by direction, the latest marked, a long text cut with Show all', () => {
  const c = load();
  const long = 'x'.repeat(200);
  const mail = { at: '2026-12-07T09:23:00Z', m: { dir: 'out', who: 'edu@', at: '2026-12-07T09:23:00Z', body: long } };
  const r = c.R(mail, c.M(mail.m, P), true);
  assert.match(r, /class="c-hrow c-long last" id="cHistLast"/);
  assert.match(r, /<div class="c-hdate">07\.12<small>09:23<\/small><\/div>/);
  assert.match(r, /<div class="c-hic out">✉<\/div>/);
  assert.match(r, />Show all<\/button>/);
  assert.match(r, /Email from us · edu@/);
  const short = c.R({ at: '2026-11-02T11:05:00Z', m: { dir: 'in', who: 'Example Student', at: '2026-11-02T11:05:00Z', body: 'Hello' } }, 'x', false);
  assert.match(short, /class="c-hrow"/);
  assert.match(short, /c-hic in/);
  assert.doesNotMatch(short, /Show all/);
  const old = c.R({ at: '2026-10-14T09:50:00Z', e: { kind: 'call', subject: 'Set aside: Old call, before calls were live' } }, 'x', false);
  assert.match(old, /class="c-hrow old"/, 'a set-aside entry is greyed');
  // an entry that carries buttons (a stage set from an email, a call note) is never cut
  const auto = c.R({ at: '2026-11-03T10:00:00Z', e: { kind: 'status', field: 'status', origin: 'automatic', body: long } }, 'x', false);
  assert.doesNotMatch(auto, /c-long/);
});

test('the page: oldest on top stays, the Latest box above the rows, the wait line moves into it', () => {
  assert.match(APP, /const C_ONE_NEWEST_FIRST = false;/);
  assert.match(APP, /\$\{cHistLatest\(C_ONE_NEWEST_FIRST \? tl\[0\] : tl\[tl\.length - 1\], p\)\}/);
  assert.match(APP, /\$\{cLifeLine\(p\)\}\$\{next\}\$\{tl\.length \? '' : cWaitLine\(p\)\}/);
  assert.match(APP, /html\.ui-c\[data-theme="dark"\] \.c-hlatest/);
});
