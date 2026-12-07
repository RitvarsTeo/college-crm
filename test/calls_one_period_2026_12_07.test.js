// ONE PERIOD ON THE CALLS PAGE (MASTER 07.12.2026, KB 08 P14 rule 3): the five cards start on callStatsFrom (05.10.2026), the same
// day the who-answered table starts, so the page states one period. Invented calls only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './security_helpers.js';
const { openDb } = await import('../src/db.js');
const cm = await import('../src/callmetrics.js');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
const SERVER = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');

const add = (db, id, at, picked) => db.prepare(`INSERT INTO pbx_calls (uniqueid, called_at, queue, caller_num, picked_up, operator_name, inserted_at, duration_sec, talk_sec)
  VALUES (?,?,?,?,?,?,?,?,?)`).run(id, at, '1001*Q-ADMISSION', '+37120000000', picked, picked ? 'Laura' : null, at, 40, 20);

test('the cards skip the setup calls before callStatsFrom and start on that day', async () => {
  const db = await openDb();
  await add(db, 'setup1', '2026-09-29T08:00:00Z', 0);
  await add(db, 'setup2', '2026-10-02T08:00:00Z', 1);
  await add(db, 'real1', '2026-10-05T08:00:00Z', 1);
  await add(db, 'real2', '2026-10-06T08:00:00Z', 1);
  const M = await cm.callMetrics(db, { now: new Date('2026-10-07T12:00:00Z'), statsFrom: '2026-10-05' });
  assert.equal(M.from, '2026-10-05');
  assert.equal(M.figures.calls, 2); assert.equal(M.figures.answeredPct, 100);
  assert.ok(M.series.every((s) => s.day >= '2026-10-05'));
  const all = await cm.callMetrics(db, { now: new Date('2026-10-07T12:00:00Z') });
  assert.equal(all.figures.calls, 4, 'without statsFrom nothing is skipped');
});

test('the server passes the shipped callStatsFrom to the cards', () => {
  assert.equal(CFG.callStatsFrom, '2026-10-05');
  assert.match(SERVER, /callMetrics\(db, \{[^\n]*statsFrom: INTAKE_CONFIG\.callStatsFrom/);
});
