// ARE YOU SURE ON MY GRAND OPENING LIST (patch 210). His pick 24.11.2026 and his words 01.12.2026: "Are you sure was finalized a time
// ago! its for the pass and waiver (explaining what those will accomplish if clicked yes). Or what will happen if a person is scratched
// out. or what happens if you click physical invitation, marketing will prepare print files to be printed." Four questions, one plain
// line each on what Yes does, Yes / Cancel. Pass on and Waiver keep the 24.11.2026 lines (fc657f3) word for word.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const fn = (head) => { const at = APP.indexOf(head); assert.ok(at >= 0, head); return APP.slice(at, APP.indexOf('\n}\n', at) + 2); };

test('one dialog: the title, one line on what Yes does, Yes and Cancel', () => {
  const a = fn('function tcMlAsk(');
  assert.match(a, /modal\(title, `<p class="tcml-ask">\$\{line\}<\/p>/);
  assert.ok(a.includes('onclick="tcMlAskDone(true)">${yes}</button><button type="button" class="btn ghost" onclick="tcMlAskDone(false)">Cancel</button>'), 'Yes / Cancel, no code built from data');
});

test('1. Pass on, after the colleague is picked: the 24.11 line word for word', () => {
  const a = fn('function tcPoAsk(');
  assert.ok(a.includes("tcMlSure('Pass on?', `${who} ${from === 'shared' ? 'leaves the shared list and goes' : from === 'in' ? 'goes on' : 'leaves your list and goes'} to ${toName}, under Passed to you. ${toName} accepts or passes ${who} on.`,"), 'from his list the 24.11 words; 15.12 the shared list and Passed to you say where from');
  assert.ok(a.includes('`Pass on to ${toName}`, () => tcPoPass(Number(id))'));
  assert.ok(fn('async function tcPoPass(').includes('if (!ask) return;'), 'nothing is passed without the question');
});

// 15.12.2026: the question sits behind one switch (his 01.12 words keep it on until he answers the "least steps" ask)
test('0. the questions above are asked while the switch is on', () => {
  assert.ok(APP.includes('const TCML_SURE = true;'));
  assert.ok(APP.includes('function tcMlSure(title, line, yes, onYes, onNo = null) { if (TCML_SURE) tcMlAsk(title, line, yes, onYes, onNo); else onYes(); }'));
});

test('2. Waiver: the 24.11 line word for word', () => {
  assert.ok(APP.includes('onclick="tcWvAsk(${Number(p.id)})">Waiver</button>'));
  assert.ok(fn('function tcWvAsk(').includes("tcMlSure('Put on the shared list?', `${who} ${from === 'in' ? 'goes' : 'leaves your list and goes'} onto the shared list. A colleague who knows ${who} can take them onto their list.`,"));
});

test('3. Scratching a person out asks what happens; bringing them back does not', () => {
  assert.ok(APP.includes('onclick="tcMlOutAsk(${Number(p.id)})"><b>${esc(p.label)}'));
  const a = fn('function tcMlOutAsk(');
  assert.ok(a.includes("if ((T_ML.W.out || []).includes(Number(id))) return tcMlDo({ type: 'out', id: Number(id) });"));
  assert.ok(a.includes("tcMlSure('Leave out?', `${who} gets no Grand Opening invitation from your list. Tap the name again to bring ${who} back.`,"));
});

test('4. The printed invitation says Marketing prepares the print files; turning it off does not ask', () => {
  assert.ok(APP.includes('onclick="tcMlWayAsk(${esc(JSON.stringify(String(g.key)))}, ${esc(JSON.stringify(String(w)))})">'));
  const a = fn('function tcMlWayAsk(');
  assert.ok(a.includes("if (way !== 'printed' || mlPrinted(pick.way)) return tcMlDo({ type: 'way', key, way });"));
  assert.ok(a.includes("tcMlAsk('A printed invitation too?', `Marketing will prepare the print files to be printed for ${co}. The digital invitation goes as well.`,"));
});

// HIS PICK 01.12.2026 "write just Digital Invitation": the Invite button says what it sends
test('the Invite button reads "Digital Invitation"', () => {
  assert.ok(APP.includes(`decision: 'invite' })">Digital Invitation</button>`));
  assert.ok(!APP.includes(`decision: 'invite' })">Invite</button>`));
});
