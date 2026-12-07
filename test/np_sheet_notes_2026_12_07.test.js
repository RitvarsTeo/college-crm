// SHEET NOTES ARE NOTES (MASTER 07.12.2026): a row imported from the Admissions sheet (actor "ADMISSIONS DATABASE")
// carries the team's own note on the first contact. On the Not proceeding list it reads "Note <date>:", never "Last
// message from them", it suggests no reason from its words, and it never counts as a reply ("No response" is not
// refused because of it). Synthetic people only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { suggestReason, toConfirm, correspondenceOf, repliedAfterUs, SHEET_IMPORT } from '../src/npreasons.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
const SHEET = fs.readFileSync(path.join(ROOT, 'src', 'sheetsync.js'), 'utf8');
const none = { lastIn: null, outEmails: 0, outCalls: 0, outOther: 0, firstOut: null, lastOut: null, sisWithdrawnAt: null };

test('the actor is the sheet import\'s own', () => {
  assert.equal(SHEET_IMPORT, 'ADMISSIONS DATABASE');
  assert.match(SHEET, /OLD_IMPORT = 'ADMISSIONS DATABASE'/);
});

test('a note alone: "Note dd.mm:", no reason from its words', () => {
  const s = suggestReason({ ...none, note: { at: '2026-01-08T00:00:00Z', text: 'Wants to start next year, send info' } }, CFG.closedReasons);
  assert.equal(s.evidence, 'Note 08.01: "Wants to start next year, send info"');
  assert.equal(s.reason, null, '"next year" in our own note is not their reason');
  assert.equal(s.contradiction, false);
});

async function fixture() {
  const db = await openDb(':memory:');
  const person = (id) => db.prepare(`INSERT INTO people (id, name, status, created_at) VALUES (?, ?, 'Not proceeding', '2026-01-08T00:00:00Z')`).run(id, 'Person ' + id);
  const sheet = (id, body) => db.prepare(`INSERT INTO events (person_id, kind, channel, direction, occurred_at, subject, body, actor, origin)
    VALUES (?, 'channel', 'in_person', 'in', '2026-01-08T00:00:00', 'First contact', ?, 'ADMISSIONS DATABASE', 'automatic')`).run(id, body);
  const out = (id, at) => db.prepare(`INSERT INTO events (person_id, kind, channel, direction, occurred_at, subject, origin, actor)
    VALUES (?, 'email', 'email', 'out', ?, 'Email reply sent', 'automatic', 'edu@')`).run(id, at);
  await person('n-note'); await sheet('n-note', 'Nosūtīt info par programmām, ļoti interesē, next year');
  await person('n-wrote'); await sheet('n-wrote', 'Interested'); await out('n-wrote', '2026-02-01T09:00:00Z'); await out('n-wrote', '2026-03-01T09:00:00Z');
  return db;
}

test('the list: the note reads as a note; with our emails after it, "No response" is suggested and not refused', async () => {
  const db = await fixture();
  const { rows } = await toConfirm(db, CFG);
  const row = (id) => rows.find((r) => r.id === id);
  assert.match(row('n-note').evidence, /^Note 08\.01: "Nosūtīt info/);
  assert.ok(!rows.some((r) => /from them/.test(r.evidence)), 'never "from them"');
  assert.equal(row('n-note').suggested, null);
  assert.equal(row('n-wrote').suggested, 'No response');
  const c = await correspondenceOf(db, 'n-wrote');
  assert.equal(c.lastIn, null, 'the sheet row is not a message from them');
  assert.equal(await repliedAfterUs(db, 'n-wrote'), false);
  await db.close();
});
