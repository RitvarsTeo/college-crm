// CLIENT WORK (his picks 17.12.2026: "Inside Clients", layout A, "only b2b cliens for tc outreach"; src/tcclientwork.js).
// Invented names and addresses only. Since his rule 19.12.2026 the groups read N3 (src/tcn3.js): here an in-memory database
// attached as "n3" stands in for the n3 schema, with the same table and columns.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../src/db.js';
import { clientWork, letterFor, STEPS } from '../src/tcclientwork.js';

const T = '2026-12-01T00:00:00Z';
async function seed() {
  const db = await openDb();
  const co = (id, name, status) => db.prepare(`INSERT INTO tc_companies (id, name, name_key, status, created_at) VALUES (?,?,?,?,?)`).run(id, name, name.toLowerCase(), status, T);
  const ct = (company, name, email) => db.prepare(`INSERT INTO tc_company_contacts (company_id, name, position, email, created_at) VALUES (?,?,?,?,?)`).run(company, name, 'Crewing', email, T);
  const yr = (company, year, n) => db.prepare(`INSERT INTO tc_company_courses (company_id, year, attendees, recorded_at) VALUES (?,?,?,?)`).run(company, year, n, T);
  await co(1, 'Example Shipping', 'contacted'); await ct(1, '', 'office@example.test'); await ct(1, 'Anna Example', 'anna@example.test'); await yr(1, 2023, 40); await yr(1, 2022, 10);
  await co(2, 'Sample Marine', 'contacted'); await ct(2, 'Peter Sample', 'peter@example.test'); await yr(2, 2025, 5);   // trained last year: not win-back
  await co(3, 'Demo Offshore', 'not_contacted'); await ct(3, 'Liga Demo', 'liga@example.test');                       // never contacted, never trained, an outreach research contact: new
  await db.prepare("UPDATE tc_company_contacts SET source = 'outreach_research_2026_12' WHERE company_id = 3").run();
  await co(4, 'Test Crew', 'met'); await ct(4, 'Oskars Test', 'oskars@example.test');                                 // picked into the outreach: new client
  await db.prepare("INSERT INTO tc_outreach_picks (company_id, why, by_name, at) VALUES (4, 'criteria check', 'test', ?)").run(T);
  await co(10, 'Pool Example', 'contacted'); await ct(10, 'Pia Pool', 'pia@example.test');                          // never trained, not in the outreach: in no group (his words 22.12)
  await co(5, 'Example Rig', 'contacted'); await ct(5, 'No Mail', '');                                              // no email: in no group
  await co(6, 'Old Example', 'contacted'); await ct(6, 'Marta Old', 'marta@example.test'); await yr(6, 2019, 3);       // too long ago
  await co(7, 'Hidden Example', 'contacted'); await ct(7, 'Hid Den', 'hid@example.test'); await yr(7, 2023, 9);
  await db.prepare(`UPDATE tc_companies SET hidden_at = ? WHERE id = 7`).run(T);
  await co(8, 'Lookalike Lines', 'contacted'); await ct(8, 'Ilze Look', 'ilze@example.test'); await yr(8, 2020, 4);       // N3 look-alike: held
  await co(9, 'Lapsed Tankers', 'contacted'); await ct(9, 'Juris Lapsed', 'juris@example.test');                     // N3 only, last 05.2025
  await db.exec("ATTACH DATABASE ':memory:' AS n3");
  await db.exec('CREATE TABLE n3.registrations (id INTEGER PRIMARY KEY, company_id TEXT, company_name TEXT, start_date TEXT, removed_at TEXT)');
  const reg = (cid, name, d, removed = null) => db.prepare('INSERT INTO n3.registrations (company_id, company_name, start_date, removed_at) VALUES (?,?,?,?)').run(cid, name, d, removed);
  await reg('N2', 'Sample Marine /LV/', '2026-06-01');                  // a seafarer this year: existing client
  await reg('N9', 'Lapsed Tankers', '2025-05-01'); await reg('N9', 'Lapsed Tankers', '2026-11-01', '2026-10-20');   // removed: not counted
  await reg('N8', 'Lookalike Lines Group', '2026-10-01');
  const link = (n3, tc, how) => db.prepare('INSERT INTO tc_company_n3_links (n3_company_id, tc_company_id, n3_name, how, by_name, at) VALUES (?,?,?,?,?,?)').run(n3, tc, n3, how, 'test', T);
  await link('N2', 2, 'normalised'); await link('N9', 9, 'exact'); await link('N8', 8, 'review');
  return db;
}

test('his rule 19.12: win-back = trained, no seafarer in 12 months (N3); new = never trained and in the outreach, any status (his words 21.12 / 22.12); existing and look-alikes in neither; email needed', async () => {
  const db = await seed();
  const W = await clientWork(db, { seg: 'winback', today: '2026-12-17' });
  assert.equal(W.cut, '2025-12-17', 'the 12 months roll from today');
  assert.deepEqual(W.cards.map((c) => [c.key, c.total]), [['winback', 3], ['new', 2]]);
  assert.equal(W.cards[0].rule, 'trained with us, no seafarer since 17.12.2025, a contact with email');
  assert.deepEqual(W.rows.map((r) => [r.name, r.last, r.trained, r.step]), [['Example Shipping', 2023, 50, 'send'], ['Old Example', 2019, 3, 'send'],
    ['Lapsed Tankers', 2025, 0, 'send']]);
  assert.equal(W.existing, 1, 'Sample Marine sent a seafarer in June 2026: an existing client, in neither list');
  assert.ok(!W.rows.some((r) => r.name === 'Sample Marine'));
  assert.deepEqual(W.held.map((h) => [h.name, h.looks.map((l) => [l.n3Name, l.last])]), [['Lookalike Lines', [['N8', '2026-10-01']]]], 'a look-alike waits for a person');
  assert.equal(W.unmatched, 4, 'Example Shipping, Old Example, Demo Offshore and Test Crew have no N3 link');
  assert.ok(!('email' in W.rows[0]), 'no address goes to the page');
  assert.equal(W.rows[0].person, 'Anna Example', 'a named contact before a nameless office address');
  const N = await clientWork(db, { seg: 'new', today: '2026-12-17' });
  assert.deepEqual(N.rows.map((r) => r.name), ['Demo Offshore', 'Test Crew'], 'the outreach research contact and the picked company; the rest of the pool does not show (his words 22.12)');
  assert.ok(!N.rows.some((r) => r.name === 'Pool Example'));
  assert.equal(N.cards[1].rule, 'in the outreach, never trained with us, a contact with email');
  assert.deepEqual(W.steps, STEPS);
});

test('the step follows what happened: letter out, their reply, a meeting; never a click', async () => {
  const db = await seed();
  const step = async () => (await clientWork(db, { seg: 'winback', today: '2026-12-17' })).cards[0].steps;
  assert.equal((await step()).send, 3);
  await db.prepare(`INSERT INTO tc_sendout_letters (segment, company_id, letter, at, by_name) VALUES ('winback', 1, 1, '2026-12-18T09:00:00Z', 'x')`).run();
  assert.equal((await step()).l1, 1);
  // a reply BEFORE the letter does not count
  await db.prepare(`INSERT INTO tc_mail (message_id, thread_id, direction, from_addr, at, received_at) VALUES ('m0','t0','in','anna@example.test','2026-12-10T09:00:00Z','2026-12-10T09:00:00Z')`).run();
  assert.equal((await step()).l1, 1);
  await db.prepare(`INSERT INTO tc_sendout_letters (segment, company_id, letter, at, by_name) VALUES ('winback', 1, 2, '2026-12-28T09:00:00Z', 'x')`).run();
  assert.equal((await step()).l2, 1);
  await db.prepare(`INSERT INTO tc_mail (message_id, thread_id, direction, from_addr, at, received_at) VALUES ('m1','t1','in','Anna@Example.test','2026-12-29T09:00:00Z','2026-12-29T09:00:00Z')`).run();
  assert.equal((await step()).replied, 1);
  await db.prepare(`INSERT INTO tc_activities (company_id, kind, occurred_at, origin) VALUES (1, 'digital_meeting', '2027-01-08T10:00:00Z', 'manual')`).run();
  const s = await step();
  assert.equal(s.meeting, 1); assert.equal(s.send, 2);
  // the other group is untouched by a win-back letter
  assert.equal((await clientWork(db, { seg: 'new', today: '2026-12-17' })).cards[1].steps.send, 2);
});

test('the letter is a filled preview; what Intake cannot know stays in brackets; nothing is sent', async () => {
  const db = await seed();
  const L = await letterFor(db, { seg: 'winback', id: 1, today: '2026-12-17' });
  assert.equal(L.subject, 'It has been a while');
  assert.equal(L.body[0], 'Hello Anna,');
  assert.match(L.body[1], /until 2023\./);
  assert.match(L.body[1], /\[one change that fits their fleet\]/);
  assert.match(L.body[2], /for Example Shipping today/);
  assert.equal((await letterFor(db, { seg: 'new', id: 1, today: '2026-12-17' })).error, 'This company is not in this group.');
  assert.equal((await letterFor(db, { seg: 'b2c', id: 1 })).error, 'Which group?');
  const src = fs.readFileSync(new URL('../src/tcclientwork.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /sendMail|gmail|INSERT INTO tc_sendout_letters/i, 'this file never sends or marks a letter');
});

test('the page: a third Clients tab in the Training Centre only, GET routes only, no private people', () => {
  const app = fs.readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
  assert.match(app, /\.\.\.\(T_DIV \? \[\] : \[\['#\/tc\/work', 'work', 'Client work'\]\]\)/);
  assert.match(app, /else if \(place === 'work' && !T_DIV\) await viewTcWork\(arg\);/);
  assert.match(app, /api\('\/api\/tc\/client-work\?seg='/);
  assert.doesNotMatch(app.slice(app.indexOf('async function viewTcWork'), app.indexOf('async function viewTcBook')), /Private people|B2C/);
  const server = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(server, /p === '\/api\/tc\/client-work' && req\.method === 'GET'/);
  assert.match(server, /p === '\/api\/tc\/client-work\/letter' && req\.method === 'GET'/);
  assert.doesNotMatch(server, /\/api\/tc\/client-work[^']*' && req\.method === 'POST'/);
});

test('no N3 here: no lists and a plain line, never a guess', async () => {
  const db = await openDb();
  const W = await clientWork(db, { seg: 'winback', today: '2026-12-17' });
  assert.equal(W.n3, false); assert.deepEqual(W.cards, []);
  const app = fs.readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
  assert.match(app, /if \(!W\.n3\) \{/);
});

