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

test('the board: header chips, next step, the tiles in his order', () => {
  const draw = fn('function tcDrawCompany(');
  for (const part of ['tcb-hero', 'tcb-logo', 'tcb-pills', "'Latest communication'", "'Trained'", '`Key people`', "'Courses they take'", "'Company'", "'Family'", "'Grand Opening'", "'Information to send'"]) assert.ok(draw.includes(part), part);
  assert.match(draw, /\$\{hero\}<div class="tcb-board">\$\{latest\}\$\{trained\}\$\{ppl\}\$\{crs\}\$\{company\}\$\{fam\}\$\{goTile\}\$\{infoTile\}<\/div>/);
  assert.match(draw, /Client · \$\{tcN\(c\.delegates\)\} trained/);
  assert.match(draw, /Waiting on us/);
});

test('every tile opens its full sheet, and the full sheets keep every form', () => {
  const draw = fn('function tcDrawCompany(');
  for (const p of ['log', 'training', 'people', 'family', 'details']) assert.ok(draw.includes(`go('${p}',`) || draw.includes(`tcPanel('${p}')`), p);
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
  assert.match(board, /tcContactOpen\(\$\{Number\(k\.id\)\}\)/);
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
