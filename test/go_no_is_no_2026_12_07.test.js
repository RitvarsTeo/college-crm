// A NO IS A NO (HIS RULE 07.12.2026 "Tur kur ir nē, tur ir nē!", his pick "the simplest way please" = picture A): a company that
// another director said No to is not "still to decide" on a list that has not decided it. It shows as a No card naming that
// director, counts under No, and Change opens it. Display only: no row is written, this list's own picks stay. Every company and
// person here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './security_helpers.js';
const { openDb } = await import('../src/db.js');
const ml = await import('../src/tcmylist.js');
const { nameKey, TC } = await import('../src/tc.js');

const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const BLOCK = APP.slice(APP.indexOf('// MLSTATE START'), APP.indexOf('// MLSTATE END'));
const P = new Function(`${BLOCK}; return { mlView, mlShows };`)();
const at = new Date().toISOString();
const nameOf = (code) => (TC.grandOpening.stage2.senders.find((s) => s.code === code) || {}).name;

async function seed(db) {
  const co = async (name) => Number((await db.prepare(`INSERT INTO tc_companies (name, name_key, country, status, created_at) VALUES (?,?,?,?,?)`).run(name, nameKey(name), 'Norway', 'not_contacted', at)).lastInsertRowid);
  const a = await co('Alphaship Example AS'), b = await co('Betaline Example SIA'), c = await co('Gammaport Example');
  const row = async (sender, ch, name, companyId, company) => {
    await db.prepare(`INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, first_name, company, position, country, email, link_code, gone, loaded_at, loaded_by)
      VALUES (?,?,?,?,?,?,?,?,?,0,?,?)`).run(ch, sender, name, name.split(' ')[0], company, '', 'Norway', ch.toLowerCase() + '@example.com', 'nn' + ch, at, 'test');
    await db.prepare(`INSERT INTO tc_company_contacts (company_id, name, email, ch_contact_id, created_at) VALUES (?,?,?,?,?)`).run(companyId, name, ch.toLowerCase() + '@example.com', ch, at);
  };
  await row('JS', 'NN1', 'Anna Example', a, 'Alphaship Example AS');
  await row('JS', 'NN2', 'Ben Example', a, 'Alphaship Example AS');
  await row('JS', 'NN3', 'Carla Example', b, 'Betaline Example SIA');
  await row('JS', 'NN4', 'Dora Example', c, 'Gammaport Example');
  const pick = (sender, key, decision, way = null) => db.prepare(`INSERT INTO tc_go_company_picks (sender, company_key, decision, way, set_at, set_by) VALUES (?,?,?,?,?,?)`).run(sender, key, decision, way, at, 'test');
  await pick('DS', 'id:' + a, 'no');                     // another director said No; JS has not decided
  await pick('MC', 'id:' + a, 'no');
  await pick('DS', 'id:' + b, 'no');                     // another director said No, but JS invited: JS's own choice stands
  await pick('JS', 'id:' + b, 'invite', 'digital');
  await pick('DS', 'id:' + c, 'invite', 'digital');      // an Invite elsewhere changes nothing
  return { A: 'id:' + a, B: 'id:' + b, C: 'id:' + c };
}

test('the list: another director\'s No names that director, counts under No, not under Still to decide; nothing is written', async () => {
  const db = await openDb();
  const { A, B, C } = await seed(db);
  const before = await db.prepare('SELECT sender, company_key, decision, way FROM tc_go_company_picks ORDER BY id').all();
  const L = await ml.myList(db, 'JS');
  const g = (k) => L.groups.find((x) => x.key === k);
  assert.deepEqual(g(A).noBy, [nameOf('DS'), nameOf('MC')].filter(Boolean).sort((x, y) => {
    const o = TC.grandOpening.stage2.senders.map((s) => s.name); return o.indexOf(x) - o.indexOf(y); }));
  assert.equal(g(A).decision, null, 'JS\'s own decision stays empty');
  assert.ok(g(A).people.every((p) => p.decision === null), 'the people keep no decision: nobody is sent anything because of it');
  assert.equal(g(B).decision, 'invite'); assert.deepEqual(g(C).noBy, []);
  // Alphaship's 2 people under No; Gammaport's 1 still to decide; Betaline's 1 invited
  assert.deepEqual(L.figures, { todo: 1, invite: 1, no: 2 });
  assert.deepEqual(await ml.openCounts(db, 'JS'), { companies: 1, passed: 0 });
  assert.deepEqual(await db.prepare('SELECT sender, company_key, decision, way FROM tc_go_company_picks ORDER BY id').all(), before, 'no row written or changed');
  // the director who said No sees his own No, unchanged
  const D = await ml.myList(db, 'DS');
  assert.ok(D.groups.every((x) => !x.noBy.includes(nameOf('DS'))), 'a list never names itself');
});

test('the page: a No card under No, out of Still to decide; this list\'s own choice wins; Change opens it', () => {
  const base = { groups: [
    { key: 'id:1', name: 'Alphaship', noBy: ['Aleksejs Maļinovskis'], people: [{ id: 1 }, { id: 2 }] },
    { key: 'id:2', name: 'Betaline', noBy: ['Aleksejs Maļinovskis'], people: [{ id: 3 }] },
    { key: 'id:3', name: 'Gammaport', noBy: [], people: [{ id: 4 }] }] };
  const W = { picks: { 'id:2': { decision: 'invite', way: 'digital' } }, out: [], moves: {}, settled: [] };
  const V = P.mlView(base, W);
  assert.deepEqual(V.figures, { todo: 1, invite: 1, no: 2, postcard: 0 });
  assert.deepEqual(V.groups.filter((g) => P.mlShows(g, 'todo')).map((g) => g.name), ['Gammaport']);
  assert.deepEqual(V.groups.filter((g) => P.mlShows(g, 'no')).map((g) => g.name), ['Alphaship']);
  assert.equal(V.groups.find((g) => g.name === 'Betaline').theirNo, false, 'his own Invite stands');
  // once this list decides, it is its own decision
  const V2 = P.mlView(base, { ...W, picks: { ...W.picks, 'id:1': { decision: 'invite', way: 'digital' } } });
  assert.deepEqual(V2.figures, { todo: 1, invite: 3, no: 0, postcard: 0 });
  // a list loaded before this change (no noBy) reads as before
  assert.deepEqual(P.mlView({ groups: [{ key: 'id:9', name: 'X', people: [{ id: 9 }] }] }, { picks: {}, out: [], moves: {}, settled: [] }).figures, { todo: 1, invite: 0, no: 0, postcard: 0 });
});

test('the card as pictured: "✕ No · <director>" with Change, and Done skips it', () => {
  assert.ok(APP.includes('<div class="tcml-res">✕ No · ${esc(g.noBy.join(\', \'))}</div>'));
  assert.ok(APP.includes('if (g.theirNo && !T_ML.edit.has(g.key)) {'));
  assert.ok(APP.includes('.find((x) => !mlDone(x) && !x.theirNo);'));
});

// his pick "Yes, same rule" (07.12.2026): the Calendars list chip reads another director's No, never "still to decide"
test('calendar chip: a No from one director beats an undecided list', async () => {
  const { goChip } = await import('../src/tccal.js');
  const c = goChip({ company_id: 5 }, [{ name: 'Dmitrijs Semjonovs', decision: null, way: '' }, { name: 'Aleksejs Maļinovskis', decision: 'no', way: '' }]);
  assert.equal(c.kind, 'no');
  assert.match(c.text, /^GO: No \(/);
  assert.doesNotMatch(c.text, /still to decide/);
});

// his "Cant you just do it?" (07.12.2026): a list person filed by company name (not linked to an Intake contact) is found by email,
// so the Calendars label reads the real list and not "GO: not on a list"
test('companiesOnLists finds a person filed by company name through the email', async () => {
  const db = await openDb();
  const id = Number((await db.prepare(`INSERT INTO tc_companies (name, name_key, country, status, created_at) VALUES (?,?,?,?,?)`).run('Deltaway Example UAB', nameKey('Deltaway Example UAB'), 'Lithuania', 'not_contacted', at)).lastInsertRowid);
  await db.prepare(`INSERT INTO tc_company_contacts (company_id, name, email, ch_contact_id, created_at) VALUES (?,?,?,?,?)`).run(id, 'Eva Example', 'eva@deltaway.example', 'intake:x1', at);
  await db.prepare(`INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, first_name, company, position, country, email, link_code, gone, loaded_at, loaded_by)
    VALUES (?,?,?,?,?,?,?,?,?,0,?,?)`).run('CH-OTHER', 'DS', 'Eva Example', 'Eva', 'Deltaway', '', 'Lithuania', 'eva@deltaway.example', 'nnD1', at, 'test');
  const before = await db.prepare('SELECT COUNT(*) AS n FROM tc_go_company_picks').get();
  const L = (await ml.companiesOnLists(db)).get(id) || [];
  assert.equal(L.length, 1);
  assert.equal(L[0].code, 'DS');
  assert.equal(L[0].decision, null);
  assert.deepEqual(await db.prepare('SELECT COUNT(*) AS n FROM tc_go_company_picks').get(), before);
});

// his rule 07.12.2026 "Visi kuriem būs kalendārs būs arī fizisks uzaicinājums": the export route exists behind the list's own access
test('the printed invitations export is read only and checks the list access', () => {
  const SRV = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
  const i = SRV.indexOf("p === '/api/tc/calendars/printed.xlsx'");
  assert.ok(i > 0);
  const block = SRV.slice(i, SRV.indexOf('return res.end(file);', i));
  assert.match(block, /mayOpenCal\(me, admin, key\)/);
  assert.doesNotMatch(block, /INSERT|UPDATE|DELETE/);
});
