// His ask 17.12.2026: "i want the exhibitions hiden for now from tc side". One switch; the data stays; Calendars & gifts stay.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const app = fs.readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');

test('one switch hides the Training Centre exhibitions, and it is off', () => {
  assert.match(app, /^const TC_EXHIBITIONS_SHOWN = false;$/m);
});
test('Home draws no Next exhibition while the switch is off', () => {
  assert.match(app, /const ex = TC_EXHIBITIONS_SHOWN && D\.exhibition && D\.exhibition\.id != null \? D\.exhibition : null;/);
});
test('Season: no Exhibitions lane, no exhibition on the phone list or the undated line; Calendars & gifts stay', () => {
  assert.match(app, /const ex = TC_EXHIBITIONS_SHOWN \? S\.exhibitions : \{ events: \[\], companies: 0 \};/);
  assert.match(app, /\$\{TC_EXHIBITIONS_SHOWN \? lane\('Exhibitions'/);
  assert.match(app, /const undated = TC_EXHIBITIONS_SHOWN \? S\.undated : S\.undated\.filter\(\(e\) => e\.kind === 'calendars'\);/);
  assert.match(app, /lane\('Calendars & gifts', 'year-end'/);
});
test('an old exhibition link goes to Season; a Calendars & gifts page still opens', () => {
  assert.match(app, /if \(!TC_EXHIBITIONS_SHOWN && T_EVD\.kind !== 'calendars'\) \{ location\.replace\('#\/tc\/season'\); return; \}/);
});

// his asks 17.12.2026 "hide this also": TC Home's My clients box and Plan > Season
test('Season and My clients are hidden by their switches, both off; an old Season link opens My week', () => {
  assert.match(app, /^const TC_SEASON_SHOWN = false, TC_MY_CLIENTS_SHOWN = false;$/m);
  assert.equal((app.match(/season = typeof viewTcSeason === 'function' && TC_SEASON_SHOWN;/g) || []).length, 2, 'no Season tab in either menu');
  assert.match(app, /async function viewTcSeason\(sub\) \{\n  if \(!TC_SEASON_SHOWN\) \{ location\.replace\('#\/tc\/week'\); return; \}/);
  assert.match(app, /async function tcMyClients\(\) \{\n  if \(!TC_MY_CLIENTS_SHOWN\) return;/);
});
