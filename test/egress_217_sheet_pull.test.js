// EGRESS 217 (15.12.2026, the Supabase alert at 2.61 of 5 GB): the hourly sheet pull read each row's last copy (~430 bytes of JSON,
// 280 rows, ~120 KB a run) to find that nearly every row had not changed. Now the database compares and sends the copy only when it
// differs. What the pull does is the same: an unchanged row is unchanged, a changed one is applied. A fake sheet; nothing real.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { rowsOf } from '../lib/sheetpull.js';
import { applyRows } from '../src/sheetsync.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
const HEAD = ['No.', 'Lead Name Surname', 'Study Program', 'Education', 'First contact (dd/mm/yyyy)', 'Lead Phone', 'Lead Email',
  'Source', 'Status (HOT/WARM/COLD)', 'Notes', 'Next action date', 'Docs', 'Onboarding'];
const row = (o) => ['1', o.name, o.programme || '', '', o.first || '', o.phone || '', o.email || '', o.source || '', o.status || '', o.notes || '', o.next || '', '', ''];
const tab = (rows) => ({ tab: 'NAV/ENG ADMISSIONS', rows: rowsOf([['ADMISSIONS'], HEAD, ...rows.map(row)]).rows });
const opts = { now: new Date('2026-10-12T10:00:00Z'), cfg: CFG };
const A = { name: 'Anna Paraugs', email: 'anna@example-port.test', programme: 'NAV', first: '03/10/2026', status: 'WARM', next: '14/10/2026', notes: 'calls back Tuesday' };

test('an unchanged row: its last copy does not come back from the database; a changed row is applied as before', async () => {
  const db = await openDb(':memory:');
  await applyRows(db, [tab([A])], opts);
  const texts = [];
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => { const st = prepare(sql); if (/FROM sheet_rows WHERE tab = \? AND row_key = \?/.test(sql)) { const get = st.get.bind(st); st.get = async (...p) => { const r = await get(...p); texts.push(r && r.applied); return r; }; } return st; };
  const same = await applyRows(db, [tab([A])], opts);
  assert.equal(same.unchanged, 1);
  assert.deepEqual(texts, [null], 'the same row: no JSON over the wire');
  const changed = await applyRows(db, [tab([{ ...A, notes: 'wants the January group' }])], opts);
  assert.deepEqual([changed.unchanged, changed.notes], [0, 1], 'a changed row is applied: its note goes on the history');
  assert.match(String(texts[1]), /calls back Tuesday/, 'the changed row: the last copy comes back to compare against');
  const again = await applyRows(db, [tab([{ ...A, notes: 'wants the January group' }])], opts);
  assert.equal(again.unchanged, 1);
});
