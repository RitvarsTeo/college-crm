// TRAINING CENTRE <-> N3 COMPANY LINKS (his rule 19.12.2026; src/tcn3.js, scripts/tc_n3_links.mjs). Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../src/db.js';
import { nameKey, groupKey, matchCompanies, planLinks, applyLinks, decidePair, lastSentByTcCompany } from '../src/tcn3.js';

test('the name key drops country tags, legal forms, accents and punctuation', () => {
  assert.equal(nameKey('Example Tankers /LV/'), nameKey('SIA Example Tankers'));
  assert.equal(nameKey('LV/ Sample Döhle Ltd.'), 'sampledohle');
  assert.equal(groupKey('Exampleline - Exampleline Flavia'), 'exampleline');
  assert.equal(groupKey('Baltic - Some Vessel'), '', 'a common first word is no group');
});

test('only an exact or normalised name links by itself; look-alikes and doubles go to review; a "not" pair never links', () => {
  const tc = [{ id: 1, name: 'Example Tankers' }, { id: 2, name: 'Twin Marine' }, { id: 3, name: 'Twin Marine' }, { id: 4, name: 'Exampleline' }];
  const n3 = [{ id: 'A', name: 'Example Tankers /LV/' }, { id: 'B', name: 'Twin Marine' }, { id: 'C', name: 'Exampleline - Exampleline Flavia' },
    { id: 'D', name: 'Example Tankers' }];
  const { links, review } = matchCompanies(tc, n3, [{ n3_company_id: 'D', tc_company_id: 1, how: 'not' }]);
  assert.deepEqual(links.map((l) => [l.n3Id, l.tcId, l.how]), [['A', 1, 'normalised']]);
  assert.deepEqual(review.map((r) => [r.n3Id, r.candidates.map((c) => c.tcId)]), [['B', [2, 3]], ['C', [4]]]);
});

test('Intake holding one client twice: the linked N3 company\'s other look-alike waits for a check, never left as a win-back', () => {
  const tc = [{ id: 1, name: 'Exampleline' }, { id: 2, name: 'Exampleline Group' }];
  const { links, review } = matchCompanies(tc, [{ id: 'A', name: 'Exampleline' }]);
  assert.deepEqual(links.map((l) => [l.n3Id, l.tcId]), [['A', 1]]);
  assert.deepEqual(review.map((r) => [r.n3Id, r.linked, r.candidates.map((c) => c.tcId)]), [['A', true, [2]]]);
});

async function seeded() {
  const db = await openDb();
  const T = '2026-12-01T00:00:00Z';
  for (const [id, name] of [[1, 'Example Tankers'], [4, 'Exampleline'], [5, 'Quiet Marine']])
    await db.prepare('INSERT INTO tc_companies (id, name, name_key, status, created_at) VALUES (?,?,?,?,?)').run(id, name, name.toLowerCase(), 'contacted', T);
  await db.exec("ATTACH DATABASE ':memory:' AS n3");
  await db.exec('CREATE TABLE n3.registrations (id INTEGER PRIMARY KEY, company_id TEXT, company_name TEXT, start_date TEXT, removed_at TEXT)');
  for (const [c, n, d] of [['A', 'Example Tankers /LV/', '2026-11-01'], ['C', 'Exampleline - Exampleline Flavia', '2026-09-01'], ['E', 'Quiet Ocean Holding', '2026-08-01']])
    await db.prepare('INSERT INTO n3.registrations (company_id, company_name, start_date) VALUES (?,?,?)').run(c, n, d);
  return db;
}

test('the seed: preview with a hash, the hand check accepts a look-alike, apply writes only new rows; the read is one grouped query', async () => {
  const db = await seeded();
  const plan = await planLinks(db, { active: [{ tcId: 4, name: 'Exampleline' }, { tcId: 5, name: 'Quiet Marine' }] });
  assert.deepEqual(plan.rows.map((r) => [r.n3Id, r.tcId, r.how]), [['A', 1, 'normalised'], ['C', 4, 'hand'], ['E', 5, 'review']]);
  assert.match(plan.hash, /^[0-9a-f]{12}$/);
  assert.equal((await applyLinks(db, plan, { by: 'test' })).added, 3);
  assert.equal((await applyLinks(db, plan, { by: 'test' })).added, 0, 'never twice');
  const last = await lastSentByTcCompany(db);
  assert.deepEqual([...last.entries()].sort(), [[1, '2026-11-01'], [4, '2026-09-01']], 'a review row is no link');
  const src = fs.readFileSync(new URL('../src/tcn3.js', import.meta.url), 'utf8');
  for (const m of src.matchAll(/FROM n3\.registrations[\s\S]*?`/g)) assert.match(m[0], /GROUP BY company_id/, 'N3 is read grouped, never as rows');
  assert.doesNotMatch(src, /INSERT INTO n3\.|UPDATE n3\.|DELETE FROM n3\./, 'N3 is read only');
});

test('a person answers a look-alike: Same company links it and closes the others; Not this never comes back', async () => {
  const db = await seeded();
  await applyLinks(db, { rows: [{ n3Id: 'E', n3Name: 'Quietmarine Holding', tcId: 5, how: 'review' }, { n3Id: 'E', n3Name: 'Quietmarine Holding', tcId: 1, how: 'review' }] }, { by: 'seed' });
  assert.deepEqual(await decidePair(db, { n3Id: 'E', tcId: 5, same: true, by: 'Anna' }), { ok: true, how: 'person' });
  const rows = await db.prepare("SELECT tc_company_id AS t, how, by_name AS b FROM tc_company_n3_links WHERE n3_company_id = 'E' ORDER BY t").all();
  assert.deepEqual(rows.map((r) => [r.t, r.how, r.b]), [[1, 'not', 'Anna'], [5, 'person', 'Anna']]);
  assert.equal((await decidePair(db, { n3Id: 'E', tcId: 5, same: false, by: 'Bob' })).error, 'This pair was already decided.');
  assert.equal((await decidePair(db, { n3Id: 'Z', tcId: 5, same: true })).error, 'not found');
  const plan = await planLinks(db, { active: [] });
  assert.ok(!plan.rows.some((r) => r.n3Id === 'E' && r.tcId === 1), 'a "not" pair is never planned again');
});

test('the table is in the schema with no foreign key; the decide route is under the Training Centre routes, who from the session', () => {
  const db = fs.readFileSync(new URL('../src/db.js', import.meta.url), 'utf8');
  const def = db.slice(db.indexOf('CREATE TABLE IF NOT EXISTS tc_company_n3_links')).split(');')[0];
  assert.ok(def.length > 50); assert.doesNotMatch(def, /REFERENCES/);
  const srv = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(srv, /p === '\/api\/tc\/n3-links\/decide' && req\.method === 'POST'/);
  assert.match(srv, /decidePair\(db, \{ n3Id: b\.n3Id, tcId: b\.tcId, same: b\.same === true, by: await actorOf\(req, b\) \}\)/);
  const app = fs.readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
  assert.match(app, /tcWorkSame\(\$\{esc\(JSON\.stringify\(String\(l\.n3Id\)\)\)\}, \$\{Number\(h\.id\)\}, true\)/);
});
