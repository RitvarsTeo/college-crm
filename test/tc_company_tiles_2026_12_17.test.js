// THE COMPANY TILE BOARD (HIS PICK 17.12.2026 "B - Tile board", after "NOt all in one long list, thats whack. i need something
// modern!"): the header with chips, the next step, one tile per part; each tile opens that part's full sheet and comes back.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const fn = (name) => { const at = APP.indexOf(name); assert.ok(at >= 0, name); return APP.slice(at, APP.indexOf('\n}\n', at) + 3); };

test('not everything at once (HIS PICK 17.12.2026 "A small tiles"): latest communication + Trained, then small tiles that open', () => {
  const draw = fn('function tcDrawCompany(');
  for (const part of ['tcb-hero', 'tcb-logo', 'tcb-pills', "'Latest communication'", "'Trained'", "'Key people'", "'Courses they take'", "'Company details'", "'Family'", "'Grand Opening'", "'Information to send'"]) assert.ok(draw.includes(part), part);
  assert.match(draw, /<div class="tcb-board">\$\{latest\}\$\{trained\}<\/div><div class="tcb-minis">\$\{minis\}<\/div>/);
  assert.match(draw, /class="tcb-mini" onclick="tcPanel\(\$\{esc\(JSON\.stringify\(String\(panel/);
  assert.match(draw, /P === 'go' \? /, 'Grand Opening opens its own sheet');
  assert.match(draw, /Client · \$\{tcN\(c\.delegates\)\} trained/);
  assert.match(draw, /Waiting on us/);
});

test('every tile opens its full sheet, and the full sheets keep every form', () => {
  const draw = fn('function tcDrawCompany(');
  for (const p of ['log', 'training', 'people', 'family', 'details']) assert.ok(draw.includes(`go('${p}',`) || draw.includes(`mini('${p}',`) || draw.includes(`tcPanel('${p}')`), p);
  assert.match(draw, /onclick="tcPanel\(\$\{esc\(JSON\.stringify\(String\(panel/, 'the panel name goes through esc(JSON.stringify(...))');
  assert.match(draw, /P === 'log' \? `<div class="c-pgrid"><div class="c-pmain">\$\{logBox\}\$\{logSheet\}/);
  assert.match(draw, /P === 'people' \? `<div class="tcb-one">\$\{contacts\}/);
  assert.match(draw, /P === 'training' \? `<div class="c-pgrid"><div class="c-pmain">\$\{perYear\}\$\{tcMrCard\(\)\}<\/div><aside class="c-pside">\$\{courses\}/);
  assert.match(draw, /onclick="tcPanel\(null\)">← /, 'the way back to the board');
  assert.match(fn('function tcPanel('), /T_CO_PANEL = p;/);
  assert.match(fn('async function viewTcCompany('), /T_CO_PANEL = null;/, 'another company opens on its board');
});

test('the tiles stay safe: every value escaped, a person opens the same drawer, nothing sends', () => {
  const draw = fn('function tcDrawCompany(');
  const board = draw.slice(draw.indexOf('const msgRow = (e) =>'));
  assert.doesNotMatch(board, /\$\{(k\.name|m\.name|c\.name|e\.body|c\.notes|c\.infoToSend)\}/, 'no raw value');
  assert.doesNotMatch(board, /post\(|fetch\(|mailto:/, 'the board only reads');
  assert.match(APP, /@media \(max-width:760px\)\{\n\s*\.tcb-hero\{flex-wrap:wrap/, 'the phone layout');
});

test('the page script parses (a name declared twice stops the whole app)', () => {
  const scripts = [...APP.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 1);
  for (const s of scripts) assert.doesNotThrow(() => new Function(s));
});

test('no next step bar on the company card (HIS PICK 17.12.2026 "Remove it"); follow-ups close from the mail', () => {
  const draw = fn('function tcDrawCompany(');
  assert.doesNotMatch(draw, /c-next|Next communication|tcOpenDone\(|tcOpenNext\(/);
  assert.doesNotMatch(draw, /\$\{next\}/);
});

test('the Latest communication count counts communications only (release 265 check: "Nothing yet." beside "All 1")', () => {
  const draw = fn('function tcDrawCompany(');
  assert.match(draw, /talk\.length \? go\('log', \`All \$\{tcN\(talk\.length\)\} →\`\) : c\.log\.length \? go\('log', 'Changes →'\) : ''/);
  assert.doesNotMatch(draw, /All \$\{tcN\(c\.log\.length\)\}/);
});

test('the contact page (his ask 17.12.2026 "everything Academy has"): Academy person card look, own history, Edit keeps the drawer', () => {
  const page = fn('function tcPersonPage(');
  for (const part of ['tcb-hero', 'c-pname', 'tcb-pills', 'c-hlatest', 'c-fsec', "'Contact'", "'Company'", "'Dates'", 'c-pgrid', 'tcb-phist', 'Show all'])
    assert.ok(page.includes(part), part);
  assert.match(page, /Number\(e\.contact_id\) === Number\(k\.id\)/, 'only this person\'s history');
  assert.match(page, /tcContactOpen\(\$\{Number\(k\.id\)\}\)/, 'Edit opens the existing drawer');
  assert.doesNotMatch(page, /\$\{k\.(name|email|phone|position|notes)\}/, 'every contact value escaped');
  const draw = fn('function tcDrawCompany(');
  assert.match(draw, /P === 'person'/);
  assert.match(draw, /class="tc-kname" title="Open" onclick="tcPerson\(\$\{Number\(k\.id\)\}\)"/);
});

test('his words 18.12.2026 "more contrast here as well" / "there is no difference actually": TC history + Details, both themes', () => {
  assert.match(APP, /html\.ui-c \.tc-hist \.c-evt-body\{color:#1f2a3d\}/);
  assert.match(APP, /html\.ui-c \.c-sheet\.tc-hist \.c-evt-body\{font-size:14\.5px/);
  assert.match(APP, /html\.ui-c\[data-theme="dark"\] \.tc-hist \.c-evt-body\{color:#eef4fa\}/);
  assert.match(APP, /\.c-sheet\.tc-hist \.c-evt,html\.ui-c\[data-theme="dark"\] \.c-sheet\.tc-hist \.c-fsec dl\{background:#071a30\}/);
  for (const k of ['const logSheet = `<div class="c-sheet tc-hist">', 'const hist = `<div class="c-sheet tc-hist">', 'const facts = `<div class="c-sheet c-facts tc-hist">']) assert.ok(APP.includes(k), k);
});

test('the People list (HIS PICK 18.12.2026 "People list"): a Clients tab, read only, Energy its own, rows open the contact page', async () => {
  assert.match(APP, /\['#\/tc\/people', 'people', 'People'\]/);
  assert.match(APP, /else if \(place === 'people'\) await viewTcPeople\(\);/);
  const draw = fn('function tcDrawPeople(');
  assert.match(draw, /tcPeopleOpen\(\$\{Number\(k\.companyId\)\}, \$\{Number\(k\.id\)\}\)/);
  assert.doesNotMatch(draw, /\$\{k\.(name|email|phone|position|company|pic)\}/, 'every value escaped');
  assert.doesNotMatch(draw, /withContact/, 'no "with a communication" figure on screen');
  assert.match(fn('async function viewTcPeople('), /if \(T_DIV\) qs\.set\('div', T_DIV\)/);
  const SRV = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
  assert.match(SRV, /p === '\/api\/tc\/people\/all' && req\.method === 'GET'/);
  const tc = await import('../src/tc.js');
  assert.equal(typeof tc.listPeople, 'function');
});

test('HIS PICK 18.12.2026 "B by who wrote": email rows start From them / From us, ours blue with the brand edge', () => {
  const ev = fn('function tcEv(');
  assert.match(ev, /class="c-evt\$\{who \? ' tc-' \+ who : ''\}"/);
  assert.match(ev, /who === 'them' \? 'From them' : 'From us'/);
  assert.match(APP, /const tcWho = \(e\) => \(e\.kind !== 'email' \|\| \(e\.field && e\.kind !== 'task'\) \? '' : \/\^\(They wrote\|Email from\)\/\.test/);
  assert.match(APP, /html\.ui-c \.c-sheet\.tc-hist \.tc-us\{border-left:4px solid var\(--c-sis\)/);
  assert.match(APP, /html\.ui-c\[data-theme="dark"\] \.tc-hist \.tc-us \.c-evt-what,html\.ui-c\[data-theme="dark"\] \.tc-hist \.tc-us \.c-evt-body\{color:#8fd8f8\}/);
});

test('Reports (HIS PICK 18.12.2026 "A figures on top"): the figures, from them / from us, time to answer, topics, weeks, Energy its own', async () => {
  const { openDb } = await import('../src/db.js');
  const tc = await import('../src/tc.js');
  const db = await openDb();
  const a = (await tc.addCompany(db, { name: 'Alpha Shipping', country: 'Latvia', areas: ['ENERGY'] }, 'tester')).id;
  const b = (await tc.addCompany(db, { name: 'Beta Crew', country: 'Norway' }, 'tester')).id;
  const k = (await tc.addContact(db, a, { name: 'Anna Ozola', email: 'anna@alpha.example' }, 'tester')).id;
  const put = (co, at, body, topics = null, contact = null) => db.prepare(`INSERT INTO tc_activities (company_id, contact_id, kind, occurred_at, topics, body, actor, origin)
    VALUES (?,?,?,?,?,?,?,?)`).run(co, contact, 'email', at, topics, body, 'Intake', 'automatic');
  await put(a, '2026-12-14T08:00:00.000Z', 'They wrote back: the price please', 'the price, the dates', k);
  await put(a, '2026-12-14T08:20:00.000Z', 'training@ replied: here it is', null, k);
  await put(b, '2026-12-15T09:00:00.000Z', 'Email from Beta: dates?', 'the dates');
  await put(b, '2026-12-15T10:00:00.000Z', 'training@ replied: the dates', null);
  await put(b, '2026-12-16T10:00:00.000Z', 'Our send-out: January schedule', null);
  const r = await tc.emailReport(db, {});
  assert.equal(r.them, 2); assert.equal(r.us, 3);
  assert.equal(r.answerMin, 60, 'the median of 20 min and 60 min, the upper middle');
  assert.equal(r.companies.length, 2); assert.equal(r.companies[0].name, 'Beta Crew', 'most emails first');
  assert.deepEqual(r.people.map((p) => [p.name, p.them, p.us]), [['Anna Ozola', 1, 1]]);
  assert.deepEqual(r.topics.map((t) => [t.t, t.ids.length]), [['the dates', 2], ['the price', 1]]);
  assert.deepEqual(r.weeks.map((w) => [w.w, w.them, w.us]), [['2026-12-14', 2, 3]]);
  const en = await tc.emailReport(db, { div: 'ENERGY' });
  assert.deepEqual(en.companies.map((c) => c.name), ['Alpha Shipping'], 'Energy counts only its own companies');
  const last = await tc.emailReport(db, { period: 'last' });
  assert.equal(last.them + last.us, 0, 'nothing last month');
});

test('Reports page: menu item under Clients, a route, five figures, every figure and row opens what is behind it, all text escaped', () => {
  assert.match(APP, /<a href="#\/tc\/reports" data-c="tc-reports"[^>]*>\$\{C_ICON\.rep\}<span>Reports<\/span><\/a>/);
  assert.match(APP, /more\('#\/tc\/reports', C_ICON\.rep, 'Reports'\)/, 'the phone More sheet');
  assert.match(APP, /else if \(place === 'reports'\) await viewTcReports\(\);/);
  const draw = fn('function tcDrawReports(');
  for (const f of ['Emails from companies', 'Our emails', 'Time to answer', 'Companies in contact', 'People in contact', 'Emails per week', 'What they wrote about', 'By person in charge', 'Most emails']) assert.ok(draw.includes(f), f);
  for (const o of ["tcRepOpen('week'", "tcRepOpen('topic'", "tcRepOpen('pic'", "tcRepOpen('cos'"]) assert.ok(draw.includes(o), o);
  assert.ok(draw.indexOf('tcr-kpis') < draw.indexOf('Emails per week'), 'the figures on top (pick A)');
  assert.match(draw, /\$\{esc\(p\.p\)\}/); assert.match(draw, /\$\{esc\(c\.name\)\}/);
  const behind = fn('function tcRepBehind(');
  assert.match(behind, /tcPeopleOpen\(\$\{Number\(k\.companyId\)\}, \$\{Number\(k\.id\)\}\)/);
  assert.match(behind, /href="#\/tc\/company\/\$\{Number\(c\.id\)\}"/);
  assert.match(behind, /\$\{esc\(title\)\}/);
  assert.match(draw, /tcRepOpen\(\$\{esc\(JSON\.stringify\(String\(kind\)\)\)\}, 0\)/, 'the figure kind goes through esc(JSON.stringify(...))');
  assert.match(behind, /tcRepOpen\(\$\{esc\(JSON\.stringify\(String\(o\.kind\)\)\)\}/);
});
