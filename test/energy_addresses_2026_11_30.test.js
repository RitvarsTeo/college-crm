// ENERGY ADDRESSES (30.11.2026). Energy reuses the Training Centre's screens under #/en/..., so every check of "which page
// am I on" reads an Energy address as the Training Centre page it shows. Before this, inside Energy: the year picker on the
// Client book drew Home, a plan saved on My week or Season did not redraw it, and my Grand Opening list did not autosave.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');

function fnSource(name) {
  const at = APP.indexOf('function ' + name + '(');
  assert.ok(at > 0, name + ' exists');
  return APP.slice(at, APP.indexOf('\n', at));
}
const tcHashTc = new Function(fnSource('tcHashTc') + '\nreturn tcHashTc;')();

test('an Energy address reads as its Training Centre page; nothing else changes', () => {
  assert.equal(tcHashTc('#/en'), '#/tc');
  assert.equal(tcHashTc('#/en/book'), '#/tc/book');
  assert.equal(tcHashTc('#/en/mylist/ABC'), '#/tc/mylist/ABC');
  assert.equal(tcHashTc('#/en?x=1'), '#/tc?x=1');
  assert.equal(tcHashTc('#/tc/week'), '#/tc/week');
  assert.equal(tcHashTc('#/home'), '#/home');
  assert.equal(tcHashTc('#/enrol'), '#/enrol', 'only the #/en area, never a page that starts with the letters');
  assert.equal(tcHashTc(undefined), '');
});

test('no page check looks for #/tc/... alone any more', () => {
  // every startsWith / equality on a #/tc address goes through tcHashTc
  const raw = APP.match(/(?:String\(location\.hash(?: \|\| '')?\)|location\.hash|String\(T_ML\.hash[^)]*\)|\bpath)(?:\.split\('\?'\)\[0\])?(?:\.startsWith\('#\/tc|\s*===\s*'#\/tc\/)/g) || [];
  assert.deepEqual(raw, []);
  // the update popup stays off Energy pages too, and my Grand Opening list in Energy keeps its one "<- Home" line
  assert.match(APP, /if \(force === null && tcHashTc\(location\.hash\)\.startsWith\('#\/tc'\)\) return;/);
  assert.match(APP, /if \(tcHashTc\(path\)\.startsWith\('#\/tc\/mylist'\)\)/);
  assert.match(fnSource('tcSetYear'), /tcHashTc\(location\.hash\)\.split\('\?'\)\[0\] === '#\/tc\/book'/);
  const leave = APP.slice(APP.indexOf('function tcMlMayLeave('), APP.indexOf('async function tcMlLeave('));
  assert.match(leave, /tcHashTc\(hash\)\.split\('\?'\)\[0\] === tcHashTc\(T_ML\.hash\)\.split\('\?'\)\[0\]/,
    'the same list under #/tc and #/en is the same page, never a "leave with unsaved changes"');
});

test('Energy Home: My clients counts Energy companies only, like the list its "All of mine" opens', () => {
  const at = APP.indexOf('async function tcMyClients(');
  const body = APP.slice(at, APP.indexOf('\n}\n', at));
  assert.match(body, /\(T_DIV \? '&div=' \+ encodeURIComponent\(T_DIV\) : ''\)/);
});

test('Energy keeps its own shell: Home carries "<- Start", People and access and the clips stay in Energy', () => {
  assert.match(APP, /path === '#\/home' \|\| path === '#\/tc' \|\| path === '#\/en'\) && cStartTiles\(\) > 1/);   // patch 206: counted in Start tiles
  for (const h of ['#/access', '#/clips']) {
    const at = APP.indexOf(`if (hash === '${h}')`);
    assert.ok(at > 0, h);
    assert.match(APP.slice(at, at + 300), /\['academy', 'tc', 'en'\]\.includes\(C_AREA\)/, h);
  }
});
