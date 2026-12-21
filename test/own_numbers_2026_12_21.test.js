// 21.12.2026: our own public lines had been read out of email signatures onto 42 and 30 people. Our own number is never
// evidence of who somebody is and is never written onto a person (src/identity.js isOwnPhone), like our own addresses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { isOwnPhone, onePersonFor, findMatches } from '../src/identity.js';

const person = (db, id, phone) => db.prepare(`INSERT INTO people (id, name, email, phone, status, owner, created_at)
  VALUES (?,?,?,?,?,?,?)`).run(id, 'P ' + id, id + '@example.com', phone, 'Admitted', 'Admissions', '2026-12-01T00:00:00Z');
const extra = (db, id, value) => db.prepare(`INSERT INTO field_values (person_id, field, value, provenance, recorded_at)
  VALUES (?,?,?,?,?)`).run(id, 'phone', value, 'extracted', '2026-12-01T00:00:00Z');

test('our own lines are recognised in every written form; a student number is not', () => {
  assert.equal(isOwnPhone('+371 67399999'), true);
  assert.equal(isOwnPhone('67399999'), true);
  assert.equal(isOwnPhone('+37123111114'), true);
  assert.equal(isOwnPhone('+371 20000001'), false);
  assert.equal(isOwnPhone(''), false);
});

test('a student who holds our line as a second phone is found by their own number only, never by ours', async () => {
  const db = await openDb(':memory:');
  await person(db, 'a', '+37120000001'); await extra(db, 'a', '+37167399999');
  await person(db, 'b', '+37120000002'); await extra(db, 'b', '23111114');
  assert.equal((await onePersonFor(db, { phone: '+371 20000001' })).id, 'a');
  assert.equal(await onePersonFor(db, { phone: '+371 67399999' }), null, 'a call from our main line is nobody');
  assert.equal((await findMatches(db, { phone: '+37123111114' })).length, 0);
});

test('a profile phone that is our own line never matches either', async () => {
  const db = await openDb(':memory:');
  await person(db, 'c', '+371 23111114');
  assert.equal(await onePersonFor(db, { phone: '23111114' }), null);
});

test('an email signed with our line: the lead made from it does not get our number', async () => {
  const { receive, qualify } = await import('../src/intake.js');
  const db = await openDb(':memory:');
  const card = await receive(db, { channel: 'email', externalId: 'm-1', receivedAt: '2026-12-21T08:00:00Z', email: 'student.x@example.com', name: 'Student X',
    body: 'Hello, I would like to study.\n\n> On Mon, Novikontas Academy wrote:\n> T: +371 67399999 M: +371 23111114' });
  const made = await qualify(db, card.id, { qualification: 'lead', createPerson: true, by: 'Test', nextAction: 'First call' });
  const p = await db.prepare('SELECT phone FROM people WHERE id = ?').get(made.personId);
  assert.ok(!isOwnPhone(p.phone), 'not on the profile');
  const fv = await db.prepare("SELECT value FROM field_values WHERE person_id = ? AND field = 'phone'").all(made.personId);
  assert.equal(fv.filter((r) => isOwnPhone(r.value)).length, 0, 'not among their other contacts');
});
