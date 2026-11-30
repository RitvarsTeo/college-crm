// Unified audit 29.09.2026 item 1 (dev kit part 3): the Help center carries the tour and the
// questions and answers - search, the questions in the order of config/help.json (opens are still
// counted on the server, help_faq_opens: a count per question id and nothing about who, but the
// screen never reads them), heading "Questions and answers", and "Ask a question" opening the same
// feedback box on A question.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDb, pgSchemaSql, toPg } from '../src/db.js';
import { helpOpened, helpCounts, HELP_ID, BadScreenshot } from '../src/feedback.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
const SCHEMA = fs.readFileSync(path.join(ROOT, 'src', 'db.js'), 'utf8');   // the schema, as written
const HELP = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'help.json'), 'utf8'));

test('the help file: valid unique ids, plain-text answers, tour steps that name real things on screen', () => {
  const ids = HELP.faq.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  for (const f of HELP.faq) {
    assert.match(f.id, HELP_ID, f.id);
    assert.ok(f.q && f.a, f.id);
    assert.doesNotMatch(f.q + f.a, /[<>]/, 'plain text only: ' + f.id);
  }
  for (const s of HELP.tour) {
    assert.ok(s.title && s.body && s.target, s.title);
    if (s.target === '@theme-switch') continue;
    // Derived from the selector, not a hand-kept list. The list had to be edited every
    // time the menu changed, and a tour step pointing at a menu item that no longer
    // exists is exactly what this test is for - it should not also be the thing that
    // makes the test fail to compile its own expectation.
    const m = /^\.cnav a\[data-c="([a-z-]+)"\]$/.exec(s.target);
    const hook = m ? `data-c="${m[1]}"`
      : { '.cnav': 'class="cnav"', '#helpBtn': 'id="helpBtn"' }[s.target];
    assert.ok(hook, 'a known target: ' + s.target);
    assert.ok(APP.includes(hook), 'the target exists in the page: ' + s.target);
  }
});

test('counting: a count per question and nothing else; concurrent-safe upsert; a bad id refused', async () => {
  const db = await openDb();
  await helpOpened(db, 'install-as-app', '2026-09-29T09:00:00.000Z');
  await helpOpened(db, 'install-as-app', '2026-09-29T09:01:00.000Z');
  await helpOpened(db, 'time-zone', '2026-09-29T09:02:00.000Z');
  assert.deepEqual(await helpCounts(db), { 'install-as-app': 2, 'time-zone': 1 });
  await assert.rejects(helpOpened(db, '<script>', 'x'), BadScreenshot);
  await assert.rejects(helpOpened(db, 'Upper-Case', 'x'), BadScreenshot);
  const cols = (await db.prepare("SELECT name FROM pragma_table_info('help_faq_opens')").all()).map((c) => c.name);
  assert.deepEqual(cols, ['faq_id', 'opens', 'last_at'], 'no column that could say who opened it');
});

test('the table: created only if missing (safe to run on every boot), and its Postgres form', async () => {
  assert.match(SCHEMA, /CREATE TABLE IF NOT EXISTS help_faq_opens \(\s*faq_id TEXT PRIMARY KEY,[^;]*opens INTEGER NOT NULL DEFAULT 0,\s*last_at TEXT\s*\);/);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crm-help-')), 'twice.db');
  try {
    const a = await openDb(file); await helpOpened(a, 'time-zone', 'x');
    const b = await openDb(file);   // the same schema run again on the same database
    assert.deepEqual(await helpCounts(b), { 'time-zone': 1 }, 'the second boot kept what was there');
    for (const d of [a, b]) if (d.close) await d.close();
  } finally { try { fs.rmSync(path.dirname(file), { recursive: true, force: true }); } catch { /* Windows may still hold the file; it is in the temp folder */ } }
  const pg = pgSchemaSql();
  assert.match(pg, /CREATE TABLE IF NOT EXISTS help_faq_opens \(\s*faq_id TEXT COLLATE "C" PRIMARY KEY,/);
  const upsert = toPg("INSERT INTO help_faq_opens (faq_id, opens, last_at) VALUES (?, 1, ?)\n    ON CONFLICT (faq_id) DO UPDATE SET opens = help_faq_opens.opens + 1, last_at = excluded.last_at");
  assert.match(upsert, /VALUES \(\$1, 1, \$2\)\s+ON CONFLICT \(faq_id\) DO UPDATE SET opens = help_faq_opens\.opens \+ 1, last_at = excluded\.last_at/);
});

test('the routes sit behind the sign-in door, and the config carries the help file', () => {
  const door = SERVER.indexOf("if (AUTH_ON && p.startsWith('/api/') && !openBeforeSignIn(p)");
  assert.ok(door > 0);
  for (const r of ["p === '/api/help/opened'", "p === '/api/help/counts'"]) {
    assert.ok(SERVER.indexOf(r) > door, r + ' comes after the door');
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8').match(/function openBeforeSignIn[\s\S]*?\n}\n/)[0], /api\/help/, 'not opened before sign-in');
  }
  assert.match(SERVER, /help: \{ flow: HELP\.flow, howto: HELP\.howto, tour: HELP\.tour, faq: HELP\.faq \}/, 'the flow and how-to travel with it (no map since 06.10)');
  for (const f of ['help-tour.js', 'help-center.js', 'help-center.css']) {
    assert.match(SERVER, new RegExp(`'${f.replace('.', '\\.')}': 'text/`), f + ' is served');
    assert.ok(fs.existsSync(path.join(ROOT, 'src', 'assets', f)), f);
    assert.ok(APP.includes(`/assets/${f}`), f + ' is loaded');
  }
});

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], {
      env: { ...process.env, PORT: '0', CRM_DB: ':memory:' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.stdout.on('data', (d) => { const m = String(d).match(/http:\/\/localhost:(\d+)/); if (m) resolve({ child, port: Number(m[1]) }); });
    child.on('exit', (code) => reject(new Error(`server exited (${code}): ${err}`)));
    setTimeout(() => reject(new Error('server did not start: ' + err)), 8000);
  });
}

test('the routes: open counts one, counts come back, a bad id is 400', async (t) => {
  const { child, port } = await startServer();
  t.after(() => child.kill());
  const base = `http://127.0.0.1:${port}`;
  const open = (id) => fetch(`${base}/api/help/opened`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) });
  assert.equal((await open('home-numbers')).status, 200);
  assert.equal((await open('home-numbers')).status, 200);
  assert.equal((await open('../etc')).status, 400);
  assert.deepEqual((await (await fetch(`${base}/api/help/counts`)).json()).counts, { 'home-numbers': 2 });
  const cfg = await (await fetch(`${base}/api/config`)).json();
  assert.deepEqual(cfg.help.faq.map((f) => f.id), HELP.faq.map((f) => f.id));
});

test('the Help center screen: tour button, heading exactly "Questions and answers", ask opens A question', () => {
  const view = APP.slice(APP.indexOf('function viewHelpC() {'), APP.indexOf('function cStartTour('));
  assert.match(view, /<h2 class="c-set-h">Questions and answers<\/h2>/);
  assert.doesNotMatch(APP, /asked most|ask most|most asked/i, 'never claims what people ask most');
  assert.match(view, /onclick="cStartTour\(this\)">Take the tour<\/button>/);
  assert.match(view, /HelpCenter\.mount\(document\.getElementById\('helpFaq'\), \{\s*faq: \(CFG\.help && CFG\.help\.faq\) \|\| \[\], onAsk: \(text\) => fbOpen\('QUESTION', text\) \}\)/);
  assert.match(view, /onclick="fbOpen\('BUG'\)">Report a problem<\/button>/);
});

test('the tour rings the switch where it is on screen: the menu on a wide screen, the page bottom on a narrow one', () => {
  const src = APP.slice(APP.indexOf('function cStartTour('), APP.indexOf('\n}\n', APP.indexOf('function cStartTour(')) + 2);
  let made = null;
  const run = (narrow) => {
    const ctx = { CFG: { help: HELP }, window: { HelpTour: {}, matchMedia: () => ({ matches: narrow }) } };
    ctx.window.HelpTour.create = (o) => { made = o; return { open() {} }; };
    ctx.HelpTour = ctx.window.HelpTour;
    vm.runInNewContext(src + '\ncStartTour(null);', ctx);
    return made.steps.find((s) => s.title.startsWith('Light')).target;
  };
  assert.equal(run(false), '#cThemeBar .theme-switch');
  assert.equal(run(true), '#cThemeBar2 .theme-switch');
});

// THE HELP CENTER IS NOT A POPULARITY SYSTEM (the owner, 01.10.2026, dev kit part 3 README): the
// questions show in the order of config/help.json, whatever other people opened. The fake page
// answers every fetch with counts that would put the LAST question first, so any ordering by opens
// shows up as a changed order, and any read of the counts shows up as a call.
test('the Help center shows the questions in the order of help.json, never by most opened', async () => {
  const faq = HELP.faq;
  const last = faq[faq.length - 1].id;
  const calls = [];
  const fakeFetch = (url) => { calls.push(url);
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ counts: { [last]: 999, [faq[1].id]: 50 } }) }); };
  const list = { innerHTML: '' };
  let onInput = null;
  const input = { value: '', addEventListener: (e, fn) => { if (e === 'input') onInput = fn; } };
  const el = { innerHTML: '', addEventListener() {},
    querySelector: (s) => (s === '.hc-list' ? list : s === 'input' ? input : { addEventListener() {} }) };
  const ctx = { fetch: fakeFetch };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src', 'assets', 'help-center.js'), 'utf8'), ctx);
  ctx.HelpCenter.mount(el, { faq, fetch: fakeFetch });
  await new Promise((r) => setTimeout(r, 20));
  const ids = () => [...list.innerHTML.matchAll(/data-id="([a-z0-9-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids(), faq.map((f) => f.id), 'the order of config/help.json');
  assert.deepEqual(calls, [], 'mounting reads no counts and asks the server nothing');
  input.value = ''; onInput();
  assert.deepEqual(ids(), faq.map((f) => f.id), 'a cleared search keeps the same order');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'assets', 'help-center.js'), 'utf8');
  assert.ok(!/help\/counts|countsUrl|\.sort\(/.test(src), 'the Help center never fetches counts and never sorts');
  assert.doesNotMatch(APP, /help\/counts/, 'the app page never asks for the counts');
  assert.doesNotMatch(SERVER, /most opened come first/, 'the server no longer says the most opened come first');
  // the opens are still recorded per id, and the counts route stays (a separate decision)
  assert.ok(SERVER.includes("p === '/api/help/opened'") && SERVER.includes("p === '/api/help/counts'"));
});

// Q54 (the owner, 05.10.2026): "Also put in the help center the navigation of the app. Have a like a helper, how to
// where to, for what. Update it in other words".
// Q54's card grid of the menu's places left with the owner's pick of the flow (06.10.2026: "B - one flow"): the
// flow below names every place a person passes, each a click to it; the menu itself is the map of the rest.
test('Q54 -> Q56: no card grid of the menu, no "three steps" cards repeating the flow', () => {
  assert.equal(HELP.map, undefined, 'config/help.json has no map any more');
  assert.doesNotMatch(APP, /cHelpMap|c-hmap|Where things are|The work, in three steps|class="c-steps"/);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8'), /map: HELP\.map/, '/api/config does not send it');
});

test('Q54 how to: short task links, each opens a real place', () => {
  const places = ['#/home', '#/leads', '#/due', '#/journey', '#/reports', '#/calls', '#/settings', '#/help'];
  // 06.10.2026, the standing rule "the help center must always keep up with any changes in the app"; 24.11.2026 the
  // tutorial update (his pick B): Handled and the Calls page (the suggested reply went 27.11.2026, HIS DECISION "noņem draftus")
  assert.deepEqual(HELP.howto.map((h) => h.do), ['Find a person', 'Add a lead', 'Make a lead from a message', 'Set a message aside',
    'See what was handled',
    'Bring a set-aside message back', 'Act on what is due', 'Move a step to another day', 'Move someone back a stage', 'See who came from a channel', 'See a Home number in depth',
    'See how the phone line is doing', 'Use the keyboard', 'Look at other years', 'See one month']);
  for (const h of HELP.howto) assert.ok(places.includes(h.href.split('?')[0]) && h.where, h.do);
  assert.ok(APP.includes('placeholder="Search name, email or phone"') && APP.includes('>Add lead</button>') && APP.includes("'Came from'"),
    'what the how-to names exists on screen');
  assert.ok(APP.includes('>Make a lead</button>') && APP.includes('>Set aside</button>') && APP.includes('>Bring back</button>') && APP.includes('class="c-drop t-drop" data-col="${g.id}"') && APP.includes("if (k === '?')"),
    'and so do the Inbox card actions, Today\'s drop columns and the ? key');
  assert.doesNotMatch(JSON.stringify(HELP.howto), /year switch|year picker/i, 'nothing about features not built');
});

test('Q54 no tour or answer names a menu place that no longer exists', () => {
  const text = JSON.stringify({ tour: HELP.tour, faq: HELP.faq, flow: HELP.flow, howto: HELP.howto });
  for (const gone of ['Next steps', 'All people', 'Outcomes', 'New Leads', /\bPeople\b/]) {
    assert.doesNotMatch(text, gone instanceof RegExp ? gone : new RegExp(gone), 'still named: ' + gone);
  }
  const view = APP.slice(APP.indexOf('function viewHelpC() {'), APP.indexOf('function cStartTour('));
  assert.doesNotMatch(view, /<b>Outcomes<\/b>|<b>People<\/b>|href="#\/outcomes"/);
});

// Q56 (the owner, 06.10.2026, on the Q54 card grid: "whats the point of just showing replicated cards on help
// center???"): ONE flow of how a person moves through Intake, every stop a click to its place. The default since his
// pick, 06.10.2026: "B - one flow, but becomes a person needs to be polished!"
const PROTO = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
const fnSrc = (name) => {
  const at = APP.indexOf(`function ${name}(`);
  if (at >= 0) return APP.slice(at, APP.indexOf('\n}\n', at) + 3);
  const c = APP.indexOf(`const ${name} = `);
  return APP.slice(c, APP.indexOf('\n', c) + 1);
};
const helpCtx = (search) => {
  const view = { innerHTML: '' };
  const ctx = { CFG: { help: HELP, stages: PROTO.stages, stageRoles: PROTO.stageRoles }, C_TERMINAL: ['Admitted', 'Not proceeding'],
    C_ICON: new Proxy({}, { get: (t, k) => `<svg data-i="${String(k)}"></svg>` }), location: { search }, URLSearchParams,
    $: () => view, view, window: {}, scenes: 0, cHelpAdmin: () => {} };
  ctx.cScenes = () => { ctx.scenes += 1; };
  ctx.C_KEYS = [['?', 'This list']];   // Q61: the shortcuts listed under How to
  vm.runInNewContext(['esc', 'cHelpFlow', 'cHelpHowTo', 'cKeysRows', 'cKeysHelp', 'viewHelpC'].map(fnSrc).join('\n')
    .replace(/^const (esc) = /gm, 'var $1 = '), ctx);
  return ctx;
};

test('step 2 reads "New lead" everywhere, short and plain; nothing says "becomes a person" any more', () => {
  // the owner, 06.10.2026: "becomes a person needs to be polished!"
  const two = HELP.flow[1];
  assert.equal(two.name, 'New lead');
  assert.equal(two.for, 'In Admissions, with a first step');
  const code = APP.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');   // his own words in comments stay
  const all = JSON.stringify(HELP) + code;
  assert.doesNotMatch(all, /becomes? a person|Becomes a person/i, 'flow, tour, questions and the page');
  assert.match(HELP.faq.find((f) => f.id === 'inbox-in-detail').a, /Make a lead: say the programme and the next step on the card - Follow up on a date, or Cold - and add the email or phone the message did not bring, so their next message finds them\. What they wrote stays on their History\. A message from somebody already in Intake goes on their history with Answer the question for today, on every channel, also when they are admitted or not proceeding\. A card that says Joins and a name: Add to them\. Anything else: Set aside, and pick why: Not a prospective student, Supplier or vendor, Internal or Spam\. It is kept, and can be brought back; who, when and why stay on record\./);
});

test('Q56 the flow: six stops in order, each a link to the right route, stages and ends a click to their column', () => {
  assert.deepEqual(HELP.flow.map((m) => [m.name, m.href]), [['Inbox', '#/leads'], ['New lead', '#/journey'], ['Due', '#/due'],
    ['Journey', '#/journey'], ['The end', '#/journey'], ['Reports', '#/reports']]);
  for (const m of HELP.flow) {
    assert.ok(m.name.split(/\s+/).length <= 4, 'a short label: ' + m.name);
    assert.ok(!m.for || m.for.split(/\s+/).length <= 6, 'at most one short line: ' + m.name);
    assert.ok(APP.includes(`  ${m.icon}: '<svg`), 'a real icon: ' + m.icon);
  }
  const html = helpCtx('').cHelpFlow();
  const steps = [...html.matchAll(/<li class="hf-step[^"]*"[^>]*data-step="(\d)">\s*<a class="hf-node" href="([^"]+)"[^>]*>.*?<b>([^<]+)<\/b>/gs)]
    .map((m) => [Number(m[1]), m[2], m[3]]);
  assert.deepEqual(steps, HELP.flow.map((m, i) => [i + 1, m.href, m.name]), 'drawn in order, each a click to its place');
  const chips = [...html.matchAll(/<a class="hf-chip[^"]*" href="#\/journey" data-stage="([^"]+)"\s+onclick="cHelpGo\(this\.dataset\.stage\);return false">/g)].map((m) => m[1]);
  assert.deepEqual(chips, ['New', 'Contacted', 'Follow-up', 'Application', 'Admitted', 'Not proceeding'], 'the stages, then the two ends (Contract removed, Q75)');
  const journey = html.slice(html.indexOf('data-step="4"'), html.indexOf('data-step="5"'));
  assert.doesNotMatch(journey, /data-stage="(Admitted|Not proceeding)"/, 'the ends are their own stop');
  assert.match(html, /data-step="2">\s*<a class="hf-node" href="#\/journey" onclick="cGoPeople\(\{\}\);return false">/, 'New lead opens everyone');
  assert.doesNotMatch(html, /<p[ >]/, 'no paragraphs');
  // a stage click lands on the Journey, on that column; an end also sets the outcome it shows
  const go = vm.runInNewContext(fnSrc('cHelpGo') + `; const seen = []; cGoStage = (id) => seen.push(id); cHelpGo('Application'); cHelpGo('Admitted'); ({ seen, C_OUTCOME })`,
    { C_PF: { stage: 'x' }, C_PF_EMPTY: () => ({}), C_PQ: 'q', C_PCOHORT: {}, C_TERMINAL: ['Admitted', 'Not proceeding'], C_OUTCOME: null, cGoStage: null });
  assert.deepEqual([...go.seen], ['Application', 'Admitted']);
  assert.equal(go.C_OUTCOME, 'Admitted');
  assert.match(APP, /function cGoStage\(id\) \{[\s\S]*?C_JP\.col = id;[\s\S]*?location\.hash = '#\/journey'/, 'cGoStage opens that column');
});

test('Q56 the flow is THE Help center: no switch, no card grid, no three steps; how-to and questions below it', () => {
  assert.doesNotMatch(APP.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n'), /helpflow/, 'no ?helpflow switch left');
  for (const search of ['', '?helpflow=1', '?helpflow=0']) {
    const on = helpCtx(search); on.viewHelpC();
    assert.match(on.view.innerHTML, /class="kflow jband c-hflow m-scene"/, 'the flow, whatever the address says');
    assert.doesNotMatch(on.view.innerHTML, /c-hmap|Where things are|three steps|c-step/, 'no card grid, no step cards');
    assert.match(on.view.innerHTML, /<h2 class="c-set-h">How to<\/h2>/, 'the how-to links stay');
    assert.ok(on.view.innerHTML.indexOf('c-hflow') < on.view.innerHTML.indexOf('>How to<'), 'below the flow');
    assert.ok(on.view.innerHTML.indexOf('>How to<') < on.view.innerHTML.indexOf('>Questions and answers<'), 'then the questions');
    assert.equal(on.scenes, 1, 'the flow plays its one entrance');
  }
  // phone: the same line stands up
  assert.match(APP, /@media \(max-width:760px\)\{\s*html\.ui-c \.hf-row\{grid-template-columns:1fr/);
});

// 06.10.2026, the owner: "the help center must always keep up with any changes in the app". Settings left the app
// that day: no flow stop, how-to, tour step or answer may send anybody there again.
test('the Help center never names Settings as a place; light or dark points to the left card', () => {
  assert.doesNotMatch(JSON.stringify(HELP), /\bsettings\b/i, 'flow, how-to, tour and answers');
  assert.match(HELP.faq.find((q) => q.id === 'light-dark-system').a, /left card/);
  const code = APP.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(code, /href="#\/settings"|<span>Settings<\/span>|\bin Settings\b|'Settings'\)/, 'and the app shows no way there');
});

// THE STANDING RULE (Ritvars, 06.10.2026: "the help center must always keep up with any changes in the app"). The Inbox
// is a board of cards (Q62): its actions are "Make a lead" and "Set aside"; "not relevant" is not an action anybody sees.
test('the Help center follows the Inbox board: Make a lead and Set aside, never "not relevant" as an action', () => {
  const words = JSON.stringify(HELP).toLowerCase();
  assert.ok(!words.includes('not relevant'), 'help.json names no "not relevant" action');
  const inbox = HELP.faq.find((f) => f.id === 'inbox-in-detail').a;
  // 24.11.2026: the columns are calendar weeks since 09.11 (Today, Earlier this week, Last week, Before last week)
  assert.match(inbox, /column of the week it arrived: Today, Earlier this week, Last week or Before last week/, 'the columns by arrival week');
  assert.match(inbox, /Make a lead/); assert.match(inbox, /Set aside/); assert.match(inbox, /kept, and can be brought back/);   // 07.10.2026, "Keep the text" + Bring back
  assert.deepEqual(HELP.howto.filter((h) => h.href === '#/leads').map((h) => h.do), ['Make a lead from a message', 'Set a message aside',
    'See what was handled']);
  // "late" says the Q50 rule, not the 23.09 one
  const late = HELP.faq.find((q) => q.id === 'late-in-new-leads').a;
  assert.match(late, /end of the working day/); assert.match(late, /09:00 to 17:00 Riga/); assert.match(late, /"answer now"/);
  assert.doesNotMatch(late, /before today|past 09:00 Riga time, and nobody/, 'the old rule is gone');
  // Today's drag and the keyboard
  assert.match(HELP.faq.find((f) => f.id === 'due-in-detail').a, /Drag a card to Due today or Coming up/);
  assert.equal(HELP.howto.find((h) => h.do === 'Use the keyboard').where, 'Press ? for the shortcuts');
});

// THE TUTORIAL (24.11.2026, the owner's pick B "A + short videos"): the tour and the questions match the app as it is
// after patches 160-171. Intake holds every client, so no help line names Client Hub.
test('24.11 the help names no Client Hub, and the tour walks every menu place on both sides', () => {
  assert.doesNotMatch(JSON.stringify({ tour: HELP.tour, faq: HELP.faq, howto: HELP.howto, flow: HELP.flow, tc: HELP.tc }), /Client Hub/);
  assert.doesNotMatch(APP.slice(APP.indexOf('function viewTcHelp('), APP.indexOf('\n}\n', APP.indexOf('function viewTcHelp('))), /Client Hub/);
  assert.deepEqual(HELP.tour.map((t) => t.title), ['The left card', 'Home', 'Inbox', 'Due', 'Journey', 'Reports', 'Calls', 'Light, System or Dark', 'Stuck, or have an idea?']);
  assert.deepEqual(HELP.tc.tour.map((t) => t.title), ['Home', 'Inbox', 'Plan', 'Clients', 'Help center']);
  for (const t of HELP.tc.tour) {
    const m = /^\.tcnav \[data-c="([a-z-]+)"\]$/.exec(t.target);
    assert.ok(m && APP.includes(`data-c="${m[1]}"`), 'a real Training Centre menu item: ' + t.target);
  }
  const all = JSON.stringify(HELP);
  assert.doesNotMatch(all, /—/, 'no em dash');
  assert.doesNotMatch(all, /\b(AI|Claude|automation|machine learning)\b/, 'no AI wording');
  for (const id of ['email-moves-the-stage', 'stage-move-note', 'search-other-years', 'calls-page']) assert.ok(HELP.faq.some((f) => f.id === id), id);
  assert.ok(!HELP.faq.some((f) => f.id === 'suggested-reply'), 'the suggested reply is gone (27.11.2026, HIS DECISION "noņem draftus")');
  for (const id of ['tc-inbox', 'tc-my-go-list']) assert.ok(HELP.tc.faq.some((f) => f.id === id), id);
});

// Patch 172 (24.11.2026): the Private clients tab and the client statuses are gone, so the help names neither
test('172: no help line names Private clients, B2C or the client statuses', () => {
  const tcText = JSON.stringify(HELP.tc);
  assert.doesNotMatch(tcText, /Private client|B2C|private person/);
  assert.ok(!HELP.tc.faq.some((f) => f.id === 'tc-statuses'), 'no statuses question');
  assert.doesNotMatch(tcText, /To contact, Contacted, Met/);
});

// HIS PICK B (24.11.2026, "The tutorial has to be more understandable! Make cuts maybe, point out a direct actions, tell
// options!"): every tour step is one line, at most three direct actions and the options; the long texts are questions now
test('pick B: short tour steps with direct actions and options; the details live in the "in detail" questions', () => {
  for (const s of [...HELP.tour, ...HELP.tc.tour]) {
    assert.ok(s.body.split(/\s+/).length <= 20, 'one short line: ' + s.title);
    assert.ok(!s.do || (s.do.length <= 3 && s.do.every((d) => d.act && d.what && !/[<>]/.test(d.act + d.what))), 'at most three actions: ' + s.title);
    assert.ok(!s.options || s.options.every((o) => typeof o === 'string' && o.length <= 25), 'options are short chips: ' + s.title);
  }
  for (const id of ['inbox-in-detail', 'due-in-detail', 'journey-in-detail']) assert.ok(HELP.faq.find((f) => f.id === id).a.length > 200, id);
  const TOUR = fs.readFileSync(path.join(ROOT, 'src', 'assets', 'help-tour.js'), 'utf8');
  assert.match(TOUR, /'<li><b>' \+ esc\(d\.act\) \+ '<\/b> - ' \+ esc\(d\.what\) \+ '<\/li>'/, 'escaped');
  assert.match(TOUR, /esc\(s\.optionsLabel \|\| 'Options'\)/);
});

// Patch 178 (his words 24.11.2026 "delete the tab!", "also remove the tab new additions"): the Same company? and New additions tabs,
// their routes and the approvals are gone, so the help names none of them (found 30.11.2026: the help still pointed at both)
test('178: no help line names Same company?, New additions or the approvers', () => {
  const tcText = JSON.stringify(HELP.tc);
  assert.doesNotMatch(tcText, /Same company\?|New additions|#\/tc\/same|#\/tc\/additions|approver/i);
  assert.ok(!HELP.tc.faq.some((f) => f.id === 'tc-same-company'), 'no Same company? question');
  const clients = HELP.tc.tour.find((t) => t.title === 'Clients');
  assert.deepEqual(clients.options, ['Companies', 'Client book'], 'the tour names the two Clients tabs the menu has');
});
