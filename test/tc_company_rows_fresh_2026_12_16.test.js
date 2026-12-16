// TC HOME AND THE CLIENTS LIST, ALWAYS FRESH (16.12.2026, his pick): the company rows behind them (src/tc.js companyRows) are
// reused only while an md5 of every row they are built from is unchanged; there is no 60 s window. Invented names.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../src/db.js';

const tc = await import('../src/tc.js');

test('companyRows: reused while nothing changed, fresh at once after any edit, even one that moves no time', async () => {
  const db = await openDb();
  await db.prepare(`INSERT INTO tc_companies (id, name, name_key, status, created_at) VALUES (1, 'Example A', 'example a', 'to_contact', '2026-11-01T00:00:00Z')`).run();
  await db.prepare(`INSERT INTO tc_tasks (company_id, due_at, label, owner, created_at) VALUES (1, '2026-12-20', 'Call', '', '2026-12-01T00:00:00Z')`).run();
  let reads = 0;
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => { const st = prepare(sql); if (/^SELECT id, name, name_key, country/.test(sql)) { const all = st.all.bind(st); st.all = (...p) => { reads++; return all(...p); }; } return st; };
  const first = await tc.companyFacts(db);
  assert.equal(first[0].next.label, 'Call');
  first[0].name = 'changed by a caller';
  const again = await tc.companyFacts(db);
  assert.equal(reads, 1, 'nothing changed: the second call reuses the first read');
  assert.equal(again[0].name, 'Example A', 'a caller cannot change what others get');
  // the old check (counts, latest times, label lengths) missed these: same length, no time moved
  await db.prepare(`UPDATE tc_tasks SET label = 'Mail' WHERE company_id = 1`).run();
  assert.equal((await tc.companyFacts(db))[0].next.label, 'Mail', 'a same-length task edit: fresh at once');
  await db.prepare(`UPDATE tc_companies SET city = 'Riga' WHERE id = 1`).run();
  assert.equal((await tc.companyFacts(db))[0].city, 'Riga', 'a city edit with no time moved: fresh at once');
  await db.prepare(`UPDATE tc_companies SET pic_name = 'Someone' WHERE id = 1`).run();
  assert.equal((await tc.companyFacts(db))[0].pic, 'Someone', 'the person in charge: fresh at once');
  assert.equal(reads, 4);
  await tc.companyFacts(db);
  assert.equal(reads, 4, 'nothing changed: reused, with no time limit');
});

test('no time window is left in src/tc.js', () => {
  const src = fs.readFileSync(new URL('../src/tc.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /ROWS_TTL_MS|Date\.now\(\) - C\.at/);
  assert.match(src, /rowsStampAll\(db, ROWS_SQLS\)/);
});
