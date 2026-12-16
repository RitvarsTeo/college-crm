// EGRESS 217 (15.12.2026, the Supabase alert at 2.61 of 5 GB): a Save on My Grand Opening list read the whole list four times
// (before, inside the transaction, for the cards, and again for the answer) and each time every Stage 2 person for the "most likely"
// hint, plus the company list again inside the transaction. Now: the list as saved is read once and answered as it is, the hint's
// rows and the company list are reused while their stamp row stands, also inside the transaction. What the page gets is the same.
// Every person and company here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
const { openDb } = await import('../src/db.js');
const ml = await import('../src/tcmylist.js');
const rc = await import('../src/tcreadcache.js');
const { nameKey } = await import('../src/tc.js');
const { passOn } = await import('../src/tcgopass.js');

const at = new Date().toISOString();
async function seed(db) {
  const co = async (name) => Number((await db.prepare(`INSERT INTO tc_companies (name, name_key, country, status, created_at) VALUES (?,?,?,?,?)`)
    .run(name, nameKey(name), 'Norway', 'active', at)).lastInsertRowid);
  const a = await co('Alphaship Example AS'), b = await co('Betaline Example SIA');
  const row = async (sender, ch, name, company, email, companyId) => {
    const id = Number((await db.prepare(`INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, first_name, company, position, country, email, link_code, gone, loaded_at, loaded_by)
      VALUES (?,?,?,?,?,?,?,?,?,0,?,?)`).run(ch, sender, name, name.split(' ')[0], company, '', 'Norway', email, 'eg' + ch, at, 'test')).lastInsertRowid);
    if (companyId) await db.prepare(`INSERT INTO tc_company_contacts (company_id, name, email, ch_contact_id, created_at) VALUES (?,?,?,?,?)`).run(companyId, name, email, ch, at);
    return id;
  };
  const p1 = await row('JS', 'EG1', 'Anna Example', 'Alphaship Example AS', 'anna@alphaship-example.com', a);
  await row('JS', 'EG2', 'Carla Example', 'Betaline Example SIA', 'carla@betaline-example.com', b);
  await row('DS', 'EG3', 'Dora Example', 'Alphaship Example AS', 'dora@alphaship-example.com', a);
  return { A: 'id:' + a, B: 'id:' + b, p1 };
}
// counts the reads of the two whole reads by their SQL (SQLite: a transaction is the same object, so this sees inside it too)
function counting(db) {
  const n = { stage2: 0, companies: 0, rows: 0 };
  const prep = db.prepare.bind(db);
  db.prepare = (sql) => {
    const st = prep(sql), s = String(sql);
    const tag = /SELECT sender, company, email FROM tc_go_stage2 WHERE gone = 0/.test(s) ? 'stage2'
      : /SELECT id, name, country, address, city FROM tc_companies WHERE archived_at IS NULL/.test(s) ? 'companies'
        : /FROM tc_go_stage2 s LEFT JOIN tc_company_contacts k/.test(s) ? 'rows' : null;
    if (!tag) return st;
    return { ...st, all: async (...a) => { n[tag] += 1; return st.all(...a); }, get: (...a) => st.get(...a), run: (...a) => st.run(...a) };
  };
  return n;
}

test('a Save reads the whole list twice (before and as saved), never four times; the hint and the companies come from the cache', async () => {
  rc._clear();
  const db = await openDb();
  const { A } = await seed(db);
  await ml.myList(db, 'JS');                              // the page loaded the list: the cache is warm
  const n = counting(db);
  const out = await ml.saveState(db, 'JS', { picks: { [A]: { decision: 'invite', way: 'digital' } }, out: [], moves: {} }, 'Test Admin', 0, 'admin@example.test');
  assert.equal(n.rows, 2, 'the list rows: once before the Save and once as saved (was 4: also for the cards and the answer)');
  assert.equal(n.stage2, 0, 'the "most likely" rows: reused while the stamp stands (was 4 reads of every Stage 2 person)');
  assert.equal(n.companies, 0, 'the company list: reused inside the transaction too (was read again inside it and after it)');
  // what the page gets is exactly what a fresh read says
  const fresh = await ml.myList(db, 'JS', 'admin@example.test');
  const { conflicts, ...rest } = out;
  assert.deepEqual(conflicts, []);
  assert.deepEqual(rest, fresh);
  assert.equal(out.version.id > 0, true, 'the answer carries this Save\'s version');
  assert.equal(out.draft, null);
});

test('the hint is fresh at once after a pass on, a person gone or an email added (the stage2 stamp)', async () => {
  rc._clear();
  const db = await openDb();
  const { p1 } = await seed(db);
  const n = counting(db);
  await ml.myList(db, 'JS'); await ml.myList(db, 'JS');
  assert.equal(n.stage2, 1, 'the second load reuses');
  await passOn(db, 'JS', p1, 'DS', 'Test Admin');
  await ml.myList(db, 'JS');
  assert.equal(n.stage2, 1, 'a pass on still waiting moves nobody: the hint rows are the same');
  await db.prepare('UPDATE tc_go_stage2 SET sender = ? WHERE id = ?').run('DS', p1);   // what an accepted pass does (tcgopass moveTo)
  await ml.myList(db, 'JS');
  assert.equal(n.stage2, 2, 'a person moved to another list: read fresh');
  await db.prepare("UPDATE tc_go_stage2 SET email = 'new.address@example-port.test' WHERE ch_contact_id = 'EG2'").run();
  await ml.myList(db, 'JS');
  assert.equal(n.stage2, 3, 'an email changed: read fresh');
  await db.prepare("UPDATE tc_go_stage2 SET gone = 1 WHERE ch_contact_id = 'EG3'").run();
  await ml.myList(db, 'JS');
  assert.equal(n.stage2, 4, 'a person gone: read fresh');
  // ALWAYS FRESH (16.12.2026): an edit of the same length (the old stamp summed lengths and missed it) is fresh at once
  await db.prepare("UPDATE tc_go_stage2 SET email = 'new.addresz@example-port.test' WHERE ch_contact_id = 'EG2'").run();
  await ml.myList(db, 'JS');
  assert.equal(n.stage2, 5, 'an email changed by one letter: read fresh');
  await ml.myList(db, 'JS');
  assert.equal(n.stage2, 5, 'nothing changed: reused');
});
