// THE OUTREACH PICKS AND LINKS (his picks 22.12.2026 "16 + the 3" and "Yes, link them"; src/tcoutreach.js).
// Invented names only. Preview first with a hash; the apply writes exactly the previewed rows; nothing is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../src/db.js';
import { planOutreach, applyOutreach, outreachIds } from '../src/tcoutreach.js';

const T = '2026-12-01T00:00:00Z';
async function seed() {
  const db = await openDb();
  const co = (id, name, source = null) => db.prepare('INSERT INTO tc_companies (id, name, name_key, status, source, created_at) VALUES (?,?,?,?,?,?)').run(id, name, name.toLowerCase(), 'contacted', source, T);
  await co(1, 'Example Tankers'); await co(2, 'Sample Wind'); await co(3, 'Demo Lines', 'outreach_research_2026_12'); await co(4, 'Group Example');
  await db.prepare("INSERT INTO tc_company_n3_links (n3_company_id, tc_company_id, n3_name, how, by_name, at) VALUES ('N7', 4, 'Group Example Two', 'review', 'matcher', ?)").run(T);
  return db;
}
const FILE = { picks: [{ tcId: 1, name: 'Example Tankers' }, { tcId: 2, name: 'Sample Wind' }], links: [{ tcId: 4, name: 'Group Example', n3: ['N6', 'N7'] }] };

test('the preview writes nothing; the apply writes the picks and the links once; a second run has nothing left', async () => {
  const db = await seed();
  assert.deepEqual([...await outreachIds(db)], [3], 'before: only the outreach research company');
  const p = await planOutreach(db, FILE);
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.picks.map((x) => x.tcId), [1, 2]);
  assert.deepEqual(p.links.map((l) => [l.n3, l.from]), [['N6', 'new'], ['N7', 'review']], 'a look-alike waiting for a person becomes his decision');
  assert.deepEqual([...await outreachIds(db)].sort(), [3], 'the preview wrote nothing');
  assert.deepEqual(await applyOutreach(db, p, { by: 'Tester', why: 'criteria' }), { picks: 2, links: 2 });
  assert.deepEqual([...await outreachIds(db)].sort((a, b) => a - b), [1, 2, 3]);
  const links = await db.prepare('SELECT n3_company_id AS n, how, by_name AS b FROM tc_company_n3_links WHERE tc_company_id = 4 ORDER BY n3_company_id').all();
  assert.deepEqual(links.map((l) => [l.n, l.how, l.b]), [['N6', 'person', 'Tester'], ['N7', 'person', 'Tester']]);
  const again = await planOutreach(db, FILE);
  assert.equal(again.picks.length + again.links.length, 0, 'nothing twice');
});

test('a name that does not match Intake stops the apply', async () => {
  const db = await seed();
  const p = await planOutreach(db, { picks: [{ tcId: 1, name: 'Other Name' }, { tcId: 99, name: 'Gone' }], links: [] });
  assert.equal(p.problems.length, 2);
  await assert.rejects(() => applyOutreach(db, p, { by: 'Tester' }), /does not match Intake/);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM tc_outreach_picks').get()).n, 0);
});

test('the decision file has his 19 picks and 7 links; the module never sends', async () => {
  const f = JSON.parse(fs.readFileSync(new URL('../scripts/tc_outreach_2026_12_22.json', import.meta.url), 'utf8'));
  assert.equal(f.picks.length, 19);
  assert.equal(f.links.length, 7);
  assert.equal(new Set(f.picks.map((p) => p.tcId)).size, 19);
  const src = fs.readFileSync(new URL('../src/tcoutreach.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /sendMail|gmail|fetch\(/i);
});
