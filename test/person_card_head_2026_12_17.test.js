// THE PERSON CARD HEAD (HIS PICK 17.12.2026): chips under the name in place of the small stage line, the stage path as
// steps (existing stages only, the closed stage as the end state), and Details in headed sections, two short values to a
// row on the phone. Invented names.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
const FNX = (name) => { const i = APP.indexOf(name); assert.ok(i >= 0, name); return APP.slice(i, APP.indexOf('\n}\n', i) + 2); };

function load() {
  const ctx = {
    esc: (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
    CFG, cStage: (id) => ((CFG.stages || []).find((s) => s.id === id) || {}).label || id,
    C_WAIT_LABEL: { us: 'Waiting on us', student: 'Waiting on the student', sis: 'Waiting on the SIS' },
  };
  vm.createContext(ctx);
  vm.runInContext(FNX('function cPersonChips(') + FNX('function cStageSteps('), ctx);
  return ctx;
}

test('chips: stage, SIS status where linked, who has the next move, programme; escaped', () => {
  const c = load();
  const html = c.cPersonChips({ status: 'Application', sis: { label: 'Submitted' }, waiting: { waitingOn: 'sis' }, programme: 'NAV<b>', study_form: 'Full time' }, 'x');
  for (const want of ['Submitted application', 'SIS: Submitted', 'Waiting on the SIS', 'NAV&lt;b&gt;', 'Full time']) assert.ok(html.includes(want), want);
  const bare = c.cPersonChips({ status: 'New' }, '');
  assert.ok(!bare.includes('SIS:') && !bare.includes('Waiting'), 'no SIS or waiting chip when there is none');
  assert.ok(bare.includes('programme not said') && bare.includes('no email or phone recorded'));
});

test('steps: the existing stages in order, the closed stage only as the end state', () => {
  const c = load();
  const html = c.cStageSteps({ status: 'Follow-up' });
  const labels = [...html.matchAll(/c-step-lbl">([^<]+)</g)].map((m) => m[1]);
  const path_ = CFG.stages.filter((s) => s.id !== CFG.stageRoles.closed).map((s) => s.label);
  assert.deepEqual(labels, [...path_, 'Not proceeding']);
  assert.equal((html.match(/class="c-step done"/g) || []).length, 2, 'New and Contacted ticked');
  assert.match(html, /class="c-step now" aria-current="step"><div class="c-step-dot">3</);
  const closed = c.cStageSteps({ status: 'Not proceeding' });
  assert.match(closed, /c-step c-step-end now/);
  assert.ok(!/class="c-step done"/.test(closed) && !/class="c-step now"/.test(closed.replace(/c-step c-step-end now/, '')), 'a closed person has no step on the path');
  const admitted = c.cStageSteps({ status: 'Admitted' });
  assert.equal((admitted.match(/class="c-step done"/g) || []).length, path_.length, 'Admitted ticks every step, the last one too');
});

test('the card uses them; the old small stage line is gone', () => {
  assert.match(APP, /<h1 class="c-pname">\$\{esc\(p\.name\)\}<\/h1>\$\{cPersonChips\(p, contact\)\}/);
  assert.match(APP, /<div class="c-pmain">\s*\$\{cStageSteps\(p\)\}(\$\{cSisDocs\(p\)\})?(\$\{cLookAlike\(p\)\})?\$\{cLifeLine\(p\)\}/);
  assert.doesNotMatch(APP, /<p>\$\{esc\(cStage\(p\.status\)\)\} · \$\{esc\(p\.programme/);
});

test('Details: four headed sections; Email and EU full width; two to a row on the phone', () => {
  const f = FNX('function cPersonFacts(');
  for (const h of ['Contact', 'Study', 'Where they come from', 'Dates and owner']) assert.ok(f.includes(`sec('${h}'`), h);
  assert.match(f, /cell\('Email', [^\n]*, '', true\)/);
  assert.match(f, /cell\('EU', cEuChip\(p\), '', true\)/);
  assert.match(APP, /@media \(max-width:760px\)\{[\s\S]*?html\.ui-c \.c-fsec dl\{display:grid;grid-template-columns:1fr 1fr/);
  assert.ok(!/class="c-fcell/.test(f), 'not the Applications bar class');
});
