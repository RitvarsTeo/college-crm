// A SMALL GROUP SHOWS NO MEDIAN OR RATE (MASTER 07.12.2026, his rule "no figure that makes us look bad": no early or tiny
// counts). On one side of the EU switch a median or conversion over fewer than MIN_GROUP people (benchmarks.minN, the
// app's existing small-sample line), or a conversion with nobody admitted, is left out: the screen shows nothing, never 0%.
// The All view is unchanged. Synthetic people only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

for (const k of ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'CRM_DB_DATABASE_URL_UNPOOLED', 'INTAKE_DATABASE_URL']) process.env[k] = '';
const { openDb } = await import('../src/db.js');
const { report, MIN_GROUP } = await import('../src/reports.js');
const { localDate } = await import('../src/bizday.js');
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
const Y = Number(localDate().slice(0, 4)) - 1;   // a whole year that has ended: everybody is matured
const at = (m, d = 1) => `${Y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}T09:00:00.000Z`;

async function seeded({ eu = 25, nonEu = 4, nonEuAdmitted = 0 } = {}) {
  const db = await openDb(':memory:');
  const add = (id, status, created, phone, adm) => db.prepare(`INSERT INTO people (id, name, phone, status, created_at, admitted_at, programme)
    VALUES (?,?,?,?,?,?,?)`).run(id, 'Person ' + id, phone, status, created, adm, 'NAV');
  for (let i = 0; i < eu; i += 1) await add('e' + i, i % 2 ? 'Admitted' : 'New', at(1, 2 + (i % 20)), '+371 2000 ' + String(1000 + i), i % 2 ? at(5) : null);
  for (let i = 0; i < nonEu; i += 1) await add('n' + i, i < nonEuAdmitted ? 'Admitted' : 'New', at(2, 2 + i), '+91 98765 ' + String(10000 + i), i < nonEuAdmitted ? at(9) : null);
  return db;
}

test('the line is the existing small-sample line (benchmarks.minN = 20)', () => {
  assert.equal(CFG.benchmarks.minN, 20);
  assert.equal(MIN_GROUP, 20);
});

test('Non-EU with a handful of people: no conversion, no median, no 0%, and the card says why in plain words', async () => {
  const db = await seeded({ nonEu: 4, nonEuAdmitted: 0 });
  const r = await report(db, { years: [Y], eu: 'non-eu' });
  assert.equal(r.summary.newLeads, 4, 'the counts stay');
  assert.equal(r.summary.conversionPct, null);
  assert.equal(r.summary.conversionHidden, true);
  assert.equal(r.summary.conversionA, null); assert.equal(r.summary.conversionB, null);
  assert.match(r.summary.conversionOf, /fewer than 20 people/);
  assert.ok(!JSON.stringify(r.summary).includes('"conversionPct":0'));
  await db.close();
});

test('a small group with admissions hides the median and its strip; the funnel waits on that side are left out too', async () => {
  const db = await seeded({ nonEu: 5, nonEuAdmitted: 3 });
  const r = await report(db, { years: [Y], eu: 'non-eu' });
  assert.equal(r.summary.medianDaysToAdmission, null);
  assert.equal(r.summary.medianHidden, true);
  assert.deepEqual(r.summary.admitDays, []);
  assert.ok(r.funnel.stages.every((s) => s.waitDays == null), 'fewer than 20 waits: no median wait');
  await db.close();
});

test('a group at the line shows its figures; the All view is never hidden', async () => {
  const db = await seeded({ eu: 44, nonEu: 4 });
  const eu = await report(db, { years: [Y], eu: 'eu' });
  assert.equal(eu.summary.conversionHidden, false);
  assert.equal(eu.summary.conversionPct, 50);
  assert.equal(eu.summary.medianHidden, false);
  assert.ok(eu.summary.medianDaysToAdmission > 0);
  const all = await report(db, { years: [Y] });
  assert.equal(all.summary.conversionHidden, false); assert.equal(all.summary.medianHidden, false);
  assert.ok(all.summary.conversionPct > 0);
  await db.close();
});

test('the screens: Home and Reports show the words, never "0 / 0" or a 0%', () => {
  assert.match(APP, /s\.conversionHidden \? esc\(s\.conversionOf\)/, 'Home card');
  assert.match(APP, /pct: S\.conversionHidden \? null/, 'Reports conversion');
  assert.match(APP, /days: S\.medianHidden \? null/, 'Reports median');
  assert.match(APP, /small: C\.hidden \? esc\(C\.hidden\)/, 'Reports card words');
  assert.match(APP, /\$\{C\.hidden \? '' : `\$\{cRepBlock\('By programme'/, 'no rate rows under a hidden conversion');
  assert.match(APP, /\$\{D\.hidden \? '' : cRepBlock\('By programme', `median days/, 'no median rows under a hidden median');
});
