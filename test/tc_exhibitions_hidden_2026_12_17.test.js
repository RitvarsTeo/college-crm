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
test('Season is hidden by its switch (an old Season link opens My week); My clients is back, from the Grand Opening list', () => {
  assert.match(app, /^const TC_SEASON_SHOWN = false, TC_MY_CLIENTS_SHOWN = true;$/m);
  assert.match(app, /api\('\/api\/tc\/my-clients\?size=6'\)/, 'the box reads the owner\'s own Grand Opening list');
  assert.match(app, /<a class="kgo" href="#\/tc\/mylist">All \$\{tcN\(L\.total\)\} of mine →<\/a>/);
  assert.match(app, /const go = !T_DIV;/, 'Energy keeps its own companies in charge');
  assert.equal((app.match(/season = typeof viewTcSeason === 'function' && TC_SEASON_SHOWN;/g) || []).length, 2, 'no Season tab in either menu');
  assert.match(app, /async function viewTcSeason\(sub\) \{\n  if \(!TC_SEASON_SHOWN\) \{ location\.replace\('#\/tc\/week'\); return; \}/);
  assert.match(app, /async function tcMyClients\(\) \{\n  if \(!TC_MY_CLIENTS_SHOWN\) return;/);
});

// his word 17.12.2026: "the same clients from the sorting of grand opening, who got who ... those clients should appear for those managers"
test('My clients = the Intake companies on the owner\'s own Grand Opening list, in its order; no list = none', async () => {
  const { myClients } = await import('../src/tcmylist.js');
  assert.deepEqual(await myClients(null, null), { total: 0, rows: [] });
  assert.deepEqual(await myClients(null, 'no-such-list'), { total: 0, rows: [] });
  const src = fs.readFileSync(new URL('../src/tcmylist.js', import.meta.url), 'utf8');
  assert.match(src, /L\.groups\.filter\(\(g\) => g\.intake && g\.key\.startsWith\('id:'\)\)/);
  const server = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(server, /p === '\/api\/tc\/my-clients' && req\.method === 'GET'[\s\S]{0,200}tcmylist\.myClients\(db, tcmylist\.ownCode\(me\)/);
});
