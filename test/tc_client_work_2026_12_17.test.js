// CLIENT WORK (his picks 17.12.2026: "Inside Clients", layout A, "only b2b cliens for tc outreach"; src/tcclientwork.js).
// Invented names and addresses only.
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
  await co(3, 'Demo Offshore', 'not_contacted'); await ct(3, 'Liga Demo', 'liga@example.test');                       // never contacted: not new
  await co(4, 'Test Crew', 'met'); await ct(4, 'Oskars Test', 'oskars@example.test');                                 // new client
  await co(5, 'Example Rig', 'contacted'); await ct(5, 'No Mail', '');                                              // no email: in no group
  await co(6, 'Old Example', 'contacted'); await ct(6, 'Marta Old', 'marta@example.test'); await yr(6, 2019, 3);       // too long ago
  await co(7, 'Hidden Example', 'contacted'); await ct(7, 'Hid Den', 'hid@example.test'); await yr(7, 2023, 9);
  await db.prepare(`UPDATE tc_companies SET hidden_at = ? WHERE id = 7`).run(T);
  return db;
}

test('the two groups: win-back = last course 2-5 years ago, new = contacted and never trained; both need an email', async () => {
  const db = await seed();
  const W = await clientWork(db, { seg: 'winback', today: '2026-12-17' });
  assert.deepEqual(W.cards.map((c) => [c.key, c.total]), [['winback', 1], ['new', 1]]);
  assert.equal(W.cards[0].rule, 'last course 2021-2024, a contact with email');
  assert.deepEqual(W.rows.map((r) => [r.name, r.last, r.trained, r.step]), [['Example Shipping', 2023, 50, 'send']]);
  assert.ok(!('email' in W.rows[0]), 'no address goes to the page');
  assert.equal(W.rows[0].person, 'Anna Example', 'a named contact before a nameless office address');
  const N = await clientWork(db, { seg: 'new', today: '2026-12-17' });
  assert.deepEqual(N.rows.map((r) => r.name), ['Test Crew']);
  assert.deepEqual(W.steps, STEPS);
});

test('the step follows what happened: letter out, their reply, a meeting; never a click', async () => {
  const db = await seed();
  const step = async () => (await clientWork(db, { seg: 'winback', today: '2026-12-17' })).cards[0].steps;
  assert.equal((await step()).send, 1);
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
  assert.equal(s.meeting, 1); assert.equal(s.send, 0);
  // the other group is untouched by a win-back letter
  assert.equal((await clientWork(db, { seg: 'new', today: '2026-12-17' })).cards[1].steps.send, 1);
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
