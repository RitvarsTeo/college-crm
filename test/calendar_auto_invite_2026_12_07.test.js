// Calendar companies are invited (his rule 07.12.2026 "Bet visi kas ir kalendaru kompanijas, automatiski digital un physical invite
// iet!", "tur nav ko lemt", picks "Paliek Nē" and "Dmitrijam"): src/tcautoinvite.js
import test from 'node:test';
import assert from 'node:assert/strict';
const { openDb } = await import('../src/db.js');
const A = await import('../src/tcautoinvite.js');
const { nameKey } = await import('../src/tc.js');
const at = new Date().toISOString();

async function seed(db) {
  const co = async (name) => Number((await db.prepare(`INSERT INTO tc_companies (name, name_key, country, status, created_at) VALUES (?,?,?,?,?)`).run(name, nameKey(name), 'Latvia', 'not_contacted', at)).lastInsertRowid);
  const ids = {};
  for (const n of ['Undecided Example', 'Digital Example', 'Printed Example', 'Said No Example', 'Mixed Example', 'Nowhere Example', 'Empty Example', 'Baltic Example']) ids[n] = await co(n);
  let i = 0;
  const person = async (sender, companyId, company) => {
    i++;
    const ch = 'AI' + i, mail = `p${i}@ai.example`;
    await db.prepare(`INSERT INTO tc_company_contacts (company_id, name, email, ch_contact_id, created_at) VALUES (?,?,?,?,?)`).run(companyId, 'Person ' + i, mail, sender ? ch : null, at);
    if (sender) await db.prepare(`INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, first_name, company, position, country, email, link_code, gone, loaded_at, loaded_by)
      VALUES (?,?,?,?,?,?,?,?,?,0,?,?)`).run(ch, sender, 'Person ' + i, 'Person', company, '', 'Latvia', mail, 'ai' + i, at, 'test');
  };
  await person('JS', ids['Undecided Example'], 'Undecided Example');
  await person('MC', ids['Digital Example'], 'Digital Example');
  await person('MC', ids['Printed Example'], 'Printed Example');
  await person('MC', ids['Said No Example'], 'Said No Example');
  await person('DS', ids['Said No Example'], 'Said No Example');
  await person('AB', ids['Mixed Example'], 'Mixed Example');
  await person('JS', ids['Mixed Example'], 'Mixed Example');
  await person(null, ids['Nowhere Example'], 'Nowhere Example');
  await person(null, ids['Baltic Example'], 'Baltic Example');
  const pick = (s, id, d, w = null) => db.prepare(`INSERT INTO tc_go_company_picks (sender, company_key, decision, way, set_at, set_by) VALUES (?,?,?,?,?,?)`).run(s, 'id:' + id, d, w, at, 'test');
  await pick('MC', ids['Digital Example'], 'invite', 'digital');
  await pick('MC', ids['Printed Example'], 'invite', 'digital,printed');
  await pick('MC', ids['Said No Example'], 'no');
  await pick('AB', ids['Mixed Example'], 'no');
  await pick('JS', ids['Mixed Example'], 'invite', 'digital');
  const cal = (k, name, id) => db.prepare(`INSERT INTO tc_calendar_deliveries (source_key, season, name, company_id, how, kind, created_at, created_by) VALUES (?,?,?,?,?,?,?,?)`)
    .run(k, '2027', name, id, 'hand', 'business', at, 'test');
  let n = 0;
  for (const name of ['Undecided Example', 'Digital Example', 'Printed Example', 'Said No Example', 'Mixed Example', 'Nowhere Example', 'Empty Example']) await cal('LV:' + ++n, name, ids[name]);
  await cal('LV:99', 'Not In Intake Example', null);
  return ids;
}

test('plan: undecided -> Invite digital,printed; Invite gets printed added; a No stays; no list -> Dmitrijs; nothing written', async () => {
  const db = await openDb();
  const ids = await seed(db);
  const before = await db.prepare('SELECT sender, company_key, decision, way FROM tc_go_company_picks ORDER BY id').all();
  const P = await A.plan(db, [{ sheet_row: 140, name: 'Baltic Example', intake_company_id: ids['Baltic Example'] }, { sheet_row: 141, name: 'Gone Example', intake_company_id: null }]);
  assert.deepEqual(await db.prepare('SELECT sender, company_key, decision, way FROM tc_go_company_picks ORDER BY id').all(), before, 'a dry run writes nothing');
  const w = (name) => P.writes.filter((p) => p.companyId === ids[name]);
  assert.deepEqual(w('Undecided Example').map((p) => [p.code, p.next.way, p.kind]), [['JS', 'digital,printed', 'invited']]);
  assert.deepEqual(w('Digital Example').map((p) => [p.code, p.next.way, p.kind]), [['MC', 'digital,printed', 'printed_added']]);
  assert.equal(w('Printed Example').length, 0, 'already right');
  assert.equal(w('Said No Example').length, 0, 'his "Paliek Nē": a No nobody invited is untouched, on every list');
  assert.ok(P.counts.stayNo.includes('Said No Example'));
  assert.deepEqual(w('Mixed Example').map((p) => [p.code, p.kind]), [['JS', 'printed_added']], 'the No on AB stays No');
  assert.deepEqual(P.toDs.map((c) => c.name).sort(), ['Baltic Example', 'Empty Example', 'Nowhere Example']);
  assert.ok(P.counts.ds.noPeople.includes('Empty Example'), 'a company with no people cannot go on a list');
  assert.equal(P.place.length, 2);
  assert.deepEqual(P.counts.eeLt.notInIntake, ['Gone Example']);
  assert.equal(P.counts.calendarRowsNoCompany.rows, 1);
});

test('apply: refuses without the hash; writes the picks, the people and a log line; a pick changed since the dry run is left alone', async () => {
  const db = await openDb();
  const ids = await seed(db);
  const P = await A.plan(db, []);
  await assert.rejects(() => A.apply(db, P, 'nope'), /dry run/);
  // a director decides after the dry run: his own choice wins
  await db.prepare(`INSERT INTO tc_go_company_picks (sender, company_key, decision, way, set_at, set_by) VALUES (?,?,?,?,?,?)`).run('JS', 'id:' + ids['Undecided Example'], 'no', null, at, 'him');
  const out = await A.apply(db, P, P.hash);
  assert.deepEqual(out.skipped, ['JS id:' + ids['Undecided Example']]);
  const pk = async (s, id) => db.prepare('SELECT decision, way FROM tc_go_company_picks WHERE sender = ? AND company_key = ?').get(s, 'id:' + id);
  assert.deepEqual({ ...(await pk('JS', ids['Undecided Example'])) }, { decision: 'no', way: null });
  assert.deepEqual({ ...(await pk('MC', ids['Digital Example'])) }, { decision: 'invite', way: 'digital,printed' });
  assert.deepEqual({ ...(await pk('MC', ids['Said No Example'])) }, { decision: 'no', way: null });
  assert.deepEqual({ ...(await pk('DS', ids['Nowhere Example'])) }, { decision: 'invite', way: 'digital,printed' });
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM tc_go_stage2 WHERE sender = 'DS' AND company = 'Nowhere Example'").get()).n, 1);
  assert.ok((await db.prepare("SELECT COUNT(*) AS n FROM tc_activities WHERE field IN ('go_invite', 'go_list')").get()).n >= 2);
});

// (3) "Izsvītro Maļinovski ..." + "Jā, visi 3"; (4) "Izveidot Intake": new companies, and the printed Excel finds them
test('Alma list: undecided -> Invite (digital, + printed with a calendar); the named Nos flip, no other No; new EE/LT companies print', async () => {
  const db = await openDb();
  const ids = await seed(db);
  const co = async (name) => Number((await db.prepare(`INSERT INTO tc_companies (name, name_key, country, status, created_at) VALUES (?,?,?,?,?)`).run(name, nameKey(name), 'Latvia', 'not_contacted', at)).lastInsertRowid);
  const free = await co('Free Example'), flip = await co('Flip Example GmbH'), keep = await co('Keep Example');
  let i = 100;
  for (const [id, name] of [[free, 'Free Example'], [flip, 'Flip Example GmbH'], [keep, 'Keep Example']]) {
    i++;
    await db.prepare(`INSERT INTO tc_company_contacts (company_id, name, email, ch_contact_id, created_at) VALUES (?,?,?,?,?)`).run(id, 'P' + i, `q${i}@ai.example`, 'AL' + i, at);
    await db.prepare(`INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, first_name, company, position, country, email, link_code, gone, loaded_at, loaded_by)
      VALUES (?,?,?,?,?,?,?,?,?,0,?,?)`).run('AL' + i, 'Alma', 'P' + i, 'P', name, '', 'Latvia', `q${i}@ai.example`, 'al' + i, at, 'test');
  }
  const pick = (s, id, d) => db.prepare(`INSERT INTO tc_go_company_picks (sender, company_key, decision, way, set_at, set_by) VALUES (?,?,?,?,?,?)`).run(s, 'id:' + id, d, null, at, 'test');
  await pick('Alma', flip, 'no'); await pick('Alma', keep, 'no');
  const P = await A.plan(db, [{ sheet_row: 200, name: 'Brand New Example OU', country: 'Estonia', intake_company_id: null }],
    { alma: { code: 'Alma', setBy: 'Ritvars (07.12 auto: Alma list)', flip: ['Flip Example'] } });
  const w = (id) => P.writes.filter((p) => p.companyId === id).map((p) => [p.code, p.next.way, p.kind]);
  assert.deepEqual(w(free), [['Alma', 'digital', 'alma']]);
  assert.deepEqual(w(flip), [['Alma', 'digital', 'no_flipped']]);
  assert.deepEqual(w(keep), [], 'a No not named stays');
  assert.deepEqual(P.create.map((c) => c.name), ['Brand New Example OU']);
  const out = await A.apply(db, P, P.hash);
  assert.equal(out.created, 1);
  assert.equal((await db.prepare("SELECT set_by FROM tc_go_company_picks WHERE sender = 'Alma' AND company_key = ?").get('id:' + free)).set_by, 'Ritvars (07.12 auto: Alma list)');
  const made = await db.prepare("SELECT id FROM tc_companies WHERE name = 'Brand New Example OU'").get();
  assert.ok(made);
  const cal = await import('../src/tccal.js');
  const extra = await cal.printedFromLists(db, 'everyone', new Set());
  assert.ok(extra.some((r) => r.name === 'Brand New Example OU' && r.how === 'Printed'), 'a company with no people prints from the Excel');
  assert.ok(extra.some((r) => r.name === 'Nowhere Example'));
  assert.ok(!extra.some((r) => r.name === 'Free Example'), 'digital only is not printed');
  // a twin is never made
  const P2 = await A.plan(db, [{ sheet_row: 201, name: 'Brand New Example OU', country: 'Estonia', intake_company_id: null }]);
  assert.deepEqual(P2.create, []);
  assert.equal(P2.counts.create.twins.length, 1);
});

// Mārcis's answer 07.12.2026 "ja ir kalendārs, tad liekam visiem invite digitāls + physical": a No on a calendar company on the
// named list becomes Invite digital,printed; then nobody else's undecided copy stays undecided either
// FINAL RULE 07.12.2026: only the Nos he named change; every other No stays
test('flipNos: only the named No on that list becomes Invite digital,printed; other Nos stay', async () => {
  const db = await openDb();
  const ids = await seed(db);
  const P = await A.plan(db, [], { flipNos: [{ code: 'MC', names: ['Said No'], setBy: 'test flip' }] });
  const w = P.writes.filter((p) => p.companyId === ids['Said No Example']).map((p) => [p.code, p.next.way, p.kind, p.setBy || null]).sort();
  assert.deepEqual(w, [['DS', 'digital,printed', 'invited', null], ['MC', 'digital,printed', 'no_flipped', 'test flip']]);
  assert.ok(!P.counts.stayNo.includes('Said No Example'));
  assert.ok(P.writes.every((p) => p.kind !== 'no_flipped' || p.code === 'MC'), 'no other No changes');
  assert.ok(!P.writes.some((p) => p.code === 'AB' && p.companyId === ids['Mixed Example']), "AB's No stays");
});

// his pick "AB" 07.12.2026: a person comes out through tc_go_people_out, never deleted
test('peopleOut: the named person is marked out, the list row stays', async () => {
  const db = await openDb();
  await seed(db);
  const P = await A.plan(db, [], { peopleOut: [{ code: 'AB', name: 'Person 6' }, { code: 'AB', name: 'Nobody' }] });
  assert.equal(P.peopleOut.length, 1);
  assert.equal(P.counts.peopleOutMissing.length, 1);
  await A.apply(db, P, P.hash, 'test');
  const id = P.peopleOut[0].stage2Id;
  const o = await db.prepare('SELECT out_flag FROM tc_go_people_out WHERE stage2_id = ?').get(id);
  assert.equal(Number(o.out_flag), 1);
  assert.ok(await db.prepare('SELECT id FROM tc_go_stage2 WHERE id = ?').get(id), 'never deleted');
});

// MASTER 07.12.2026 (Luminor): a person added with no e-mail ("pending", never guessed), on the list under the company
test('addPeople: added with e-mail pending (NULL); already on the list is not added twice', async () => {
  const db = await openDb();
  const ids = await seed(db);
  const P = await A.plan(db, [], { addPeople: [{ code: 'AB', company: 'Mixed', name: 'New Pending Person' }, { code: 'AB', company: 'Mixed', name: 'Person 6' }] });
  assert.equal(P.addPeople.length, 1);
  assert.match(P.counts.addPeopleMissing[0], /already on the list/);
  await A.apply(db, P, P.hash, 'test');
  const r = await db.prepare("SELECT * FROM tc_go_stage2 WHERE sender = 'AB' AND name = 'New Pending Person'").get();
  assert.ok(r);
  assert.equal(r.email, null);
  assert.equal(r.company, 'Mixed Example');
  const k = await db.prepare('SELECT company_id, email FROM tc_company_contacts WHERE ch_contact_id = ?').get(r.ch_contact_id);
  assert.equal(Number(k.company_id), ids['Mixed Example']);
  assert.equal(k.email, null);
});

test('addPeople: a given address is stored (lower case) on the contact and the list row', async () => {
  const db = await openDb();
  await seed(db);
  const mail = 'New.Person' + String.fromCharCode(64) + 'ai.example';
  const P = await A.plan(db, [], { addPeople: [{ code: 'AB', company: 'Mixed', name: 'New Mail Person', email: mail }] });
  assert.match(P.counts.addPeople[0], /e-mail given/);
  await A.apply(db, P, P.hash, 'test');
  const r = await db.prepare("SELECT * FROM tc_go_stage2 WHERE name = 'New Mail Person'").get();
  assert.equal(r.email, mail.toLowerCase());
  const k = await db.prepare('SELECT email FROM tc_company_contacts WHERE ch_contact_id = ?').get(r.ch_contact_id);
  assert.equal(k.email, mail.toLowerCase());
});

// HIS PICK 07.12.2026 "Jā, izveidot": a calendar row with no company gets one; a look-alike is only proposed, never made
test('orgRows: a new name is created, linked and invited on the owner list; a look-alike is only proposed', async () => {
  const db = await openDb();
  await seed(db);
  const row = (k, name, how) => db.prepare(`INSERT INTO tc_calendar_deliveries (source_key, season, name, company_id, how, kind, address, country, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(k, '2027', name, null, how, 'business', 'Street 1', 'Latvia', at, 'test');
  await row('LV:90', 'Fresh Calendar Org', 'post');
  await row('LV:91', 'Mixed Example Holding', 'hand');
  await row('LV:92', 'Juridiska', 'hand');
  const P = await A.plan(db, [], { orgRows: {}, noNameOnSticker: ['Juridiska'] });
  assert.deepEqual(P.orgCreate.filter((c) => c.name.startsWith('Fresh')).map((c) => [c.name, c.codes]), [['Fresh Calendar Org', ['DS']]]);
  assert.equal(P.orgProposals.length, 1);
  assert.equal(P.orgProposals[0].name, 'Mixed Example Holding');
  await A.apply(db, P, P.hash, 'test');
  const c = await db.prepare("SELECT id, address, country FROM tc_companies WHERE name = 'Fresh Calendar Org'").get();
  assert.equal(c.address, 'Street 1');
  assert.equal(Number((await db.prepare("SELECT company_id FROM tc_calendar_deliveries WHERE source_key = 'LV:90'").get()).company_id), Number(c.id));
  assert.equal((await db.prepare("SELECT company_id FROM tc_calendar_deliveries WHERE source_key = 'LV:91'").get()).company_id, null);
  const pk = await db.prepare("SELECT decision, way FROM tc_go_company_picks WHERE sender = 'DS' AND company_key = ?").get('id:' + c.id);
  assert.deepEqual([pk.decision, pk.way], ['invite', 'digital,printed']);
});

// his picks 07.12.2026 "Link to the closest" and "Both same": a row linked by id is a calendar company like any other; an EE/LT
// row mapped by name is matched, not created
test('link map: a row linked by id is invited (owner list or Dmitrijs); eeMap matches instead of creating', async () => {
  const db = await openDb();
  const ids = await seed(db);
  const r = await db.prepare(`INSERT INTO tc_calendar_deliveries (source_key, season, name, company_id, how, kind, created_at, created_by) VALUES (?,?,?,?,?,?,?,?)`)
    .run('LV:95', '2027', 'Nowhere Look Alike', null, 'hand', 'business', at, 'test');
  const P = await A.plan(db, [{ sheet_row: 7, name: 'Baltic Look Alike UAB', country: 'Lithuania', intake_company_id: null }],
    { linkRows: [{ rowId: Number(r.lastInsertRowid), companyId: ids['Empty Example'] }], eeMap: { 'Baltic Look Alike UAB': ids['Baltic Example'] }, orgRows: {} });
  assert.deepEqual(P.links.map((l) => l.companyId), [ids['Empty Example']]);
  assert.ok(!P.orgCreate.some((c) => c.name === 'Nowhere Look Alike'));
  assert.ok(!P.orgProposals.some((c) => c.name === 'Nowhere Look Alike'));
  assert.deepEqual(P.create, []);
  assert.ok(P.toDs.some((c) => c.id === ids['Baltic Example']));
  await A.apply(db, P, P.hash, 'test');
  assert.equal(Number((await db.prepare('SELECT company_id FROM tc_calendar_deliveries WHERE id = ?').get(Number(r.lastInsertRowid))).company_id), ids['Empty Example']);
});
