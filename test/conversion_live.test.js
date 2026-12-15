// The owner's rule 15.12.2026: "we need real live data, not 60 days before or after". Conversion = admitted / everyone
// who arrived in the period, as it stands today. No cutoff anywhere. It replaces the 05.10.2026 rule that left out the
// people who arrived in the last 60 days. One definition (src/reports.js liveConversion), read by Home, Reports and the export.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { report, liveConversion, periodOf } from '../src/reports.js';
import { localDate } from '../src/bizday.js';   // the app's own day (Riga); a UTC date is yesterday between 00:00 and 03:00

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
const R = fs.readFileSync(path.join(ROOT, 'src', 'reports.js'), 'utf8');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
const DAY = 86400000;

async function people(rows) {
  const db = await openDb(':memory:');
  for (const [id, created, admitted] of rows) {
    await db.prepare(`INSERT INTO people (id,name,status,owner,source_channel,created_at,last_contact_at,admitted_at) VALUES (?,?,?,?,?,?,?,?)`)
      .run(id, 'Paraugs ' + id, admitted ? 'Admitted' : 'New', 'Admissions', 'website', created, created, admitted || null);
  }
  return db;
}
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

test('no cutoff setting is left in config or code', () => {
  assert.equal(CFG.conversion, undefined, 'config.conversion (maturedDays) is gone');
  for (const [name, src] of [['reports.js', R], ['server.js', SERVER], ['app.html', APP]]) {
    assert.doesNotMatch(src, /maturedDays|MATURED_DAYS|maturedConversion|maturedSteps|maturedBasis|conversionCutoff|conversionDays/, name);
    assert.doesNotMatch(src, /60\+ days/, `${name}: no "60+ days" wording`);
  }
});

test('everyone who arrived is the base, last week included, live as of today', async () => {
  const db = await people([
    ['old-won', ago(120), ago(30)], ['old-open', ago(90)], ['edge', ago(61)],
    ['last-week', ago(7)], ['last-week-won', ago(6), ago(1)], ['young', ago(40)]]);
  const r = await report(db, { from: '2000-01-01', to: localDate() });
  assert.equal(r.summary.newLeads, 6);
  assert.equal(r.summary.conversionB, 6, 'every arrival is in the base');
  assert.equal(r.summary.conversionA, 2, 'every admission counts, last week\'s too');
  assert.equal(r.summary.conversionPct, 33.3);
  assert.equal(r.summary.conversionWho, 'who arrived');
  assert.equal(r.summary.conversionOf, '2 of 6 people who arrived');
  // nobody arrived: a dash, never 0%
  const none = await openDb(':memory:');
  const f = (await report(none, { from: '2000-01-01', to: localDate() })).summary;
  assert.equal(f.conversionB, 0);
  assert.equal(f.conversionPct, null);
});

test('one definition: the server report, the core metric, Home and Reports all read it', () => {
  // asOfEnd: Home's "Last year around this time" counts admissions up to that day (05.11.2026); the rule is the same one
  assert.match(R, /const conv = await liveConversion\(db, p, \{ asOfEnd \}\);/, 'the report');
  assert.match(SERVER, /const conv = await liveConversion\(db, periodOf\(\)\);/, '/api/metrics/core');
  assert.doesNotMatch(SERVER, /cohortAdmitted/, 'the old all-arrivals rule is gone');
  assert.match(APP, /<div><span>Conversion<\/span><b>\$\{s\.conversionPct == null \? '-' : s\.conversionPct \+ '%'\}<\/b><small>\$\{s\.conversionHidden \? esc\(s\.conversionOf\) : `\$\{s\.conversionA \?\? 0\} \/ \$\{s\.conversionB \?\? 0\} \$\{esc\(s\.conversionWho \|\| 'who arrived'\)\}`\}\$\{s\.conversionHidden \? '' : cReachedWords\(D\.steps\.leadToApplication, /);
  // Reports: every arrival is the base, one click away
  const model = APP.slice(APP.indexOf('function cRepModel('), APP.indexOf('// One figure, drawn as the click to its people.'));
  assert.match(model, /const won = arr\.filter\(\(p\) => p\.admitted_at\);/);
  assert.match(model, /base: fig\('conversion:arrived', `Leads · \$\{pw\} · \$\{who\}`, arr\)/, 'the base is everyone who arrived');
});

test('Reports counts the same people as the server', async () => {
  const db = await people([['old-won', ago(120), ago(30)], ['old-open', ago(90)], ['last-week', ago(7)], ['last-week-won', ago(6), ago(1)]]);
  const conv = await liveConversion(db, periodOf('2000-01-01', localDate()));
  assert.deepEqual([conv.admitted, conv.of], [2, 4]);
  const rows = await db.prepare('SELECT * FROM people').all();
  assert.deepEqual(rows.filter((p) => p.admitted_at).map((p) => p.id).sort(), ['last-week-won', 'old-won']);
});
