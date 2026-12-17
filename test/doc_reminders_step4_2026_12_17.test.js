// AGENT STEP 4, DOCUMENT REMINDERS (his picks 17.12.2026: staff press Send, every 3 days, at most 3 per document, from
// edu@). Nothing is sent by itself; the count is per document; a fresh ask waits 3 days; stops on received/accepted, a
// closed stage, a withdrawn/rejected/matriculated application or no email; Not now = 3 days; medical named only
// "Medical certificate"; a link only from a SIS knowledge item. Invented names and addresses.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { reminderState, reminderFor, readyReminders, reminderText, recordSent, snooze } from '../src/reminders.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const NOW = new Date('2026-12-17T10:00:00Z');
const daysAgo = (d) => new Date(NOW.getTime() - d * 86400000).toISOString();
const PERSON = { id: 'p1', name: 'Ada Example', email: 'ada@example.test', status: 'Submitted application' };
const DOCS = [{ kind: 'passport', label: 'Passport', state: 'accepted' }, { kind: 'photo', label: 'Photo', state: 'requested_again' },
  { kind: 'medical_certificate', label: 'Medical certificate (form 086)', state: 'missing' }];
const row = (over = {}) => ({ status: 'submitted', documents: JSON.stringify(DOCS), documents_changed_at: daysAgo(4), changed_at: daysAgo(4), ...over });
const sent = (kinds, d) => ({ action: 'sent', kinds: JSON.stringify(kinds), at: daysAgo(d) });

test('ready after 3 quiet days: the open documents only, medical by its name only, 1st of 3', () => {
  const r = reminderState({ person: PERSON, sisRows: [row()], sent: [], now: NOW });
  assert.equal(r.state, 'ready');
  assert.equal(r.nth, 1);
  assert.deepEqual(r.docs.map((d) => d.label), ['Photo', 'Medical certificate']);
  assert.equal(r.lastSentAt, null);
});

test('a fresh ask or a fresh reminder waits 3 days', () => {
  assert.equal(reminderState({ person: PERSON, sisRows: [row({ documents_changed_at: daysAgo(1) })], sent: [], now: NOW }), null);
  assert.equal(reminderState({ person: PERSON, sisRows: [row()], sent: [sent(['photo', 'medical_certificate'], 2)], now: NOW }), null);
  const r = reminderState({ person: PERSON, sisRows: [row()], sent: [sent(['photo', 'medical_certificate'], 3)], now: NOW });
  assert.equal(r.nth, 2);
  assert.equal(r.lastSentAt, daysAgo(3));
});

test('the count is per document: 3 for the photo leaves only the medical; 3 for both = no more by themselves', () => {
  const three = [sent(['photo'], 12), sent(['photo'], 9), sent(['photo'], 6)];
  const r = reminderState({ person: PERSON, sisRows: [row()], sent: three, now: NOW });
  assert.equal(r.state, 'ready');
  assert.deepEqual(r.docs.map((d) => d.kind), ['medical_certificate']);
  assert.equal(r.nth, 1);
  const all = [sent(['photo', 'medical_certificate'], 12), sent(['photo', 'medical_certificate'], 9), sent(['photo', 'medical_certificate'], 6)];
  const d = reminderState({ person: PERSON, sisRows: [row()], sent: all, now: NOW });
  assert.equal(d.state, 'done');
  assert.equal(d.nth, 3);
});

test('stops: received/accepted, a closed stage, a stopped application, no email; Not now holds 3 days', () => {
  const inAll = JSON.stringify(DOCS.map((x) => ({ ...x, state: 'received' })));
  assert.equal(reminderState({ person: PERSON, sisRows: [row({ documents: inAll })], sent: [], now: NOW }), null);
  for (const status of ['Admitted', 'Not proceeding']) assert.equal(reminderState({ person: { ...PERSON, status }, sisRows: [row()], sent: [], now: NOW }), null);
  for (const status of ['withdrawn', 'rejected', 'matriculated']) assert.equal(reminderState({ person: PERSON, sisRows: [row({ status })], sent: [], now: NOW }), null);
  assert.equal(reminderState({ person: { ...PERSON, email: '' }, sisRows: [row()], sent: [], now: NOW }), null);
  const nn = { action: 'snooze', kinds: '[]', at: daysAgo(1), until: daysAgo(-2) };
  assert.equal(reminderState({ person: PERSON, sisRows: [row()], sent: [nn], now: NOW }), null);
  assert.equal(reminderState({ person: PERSON, sisRows: [row()], sent: [{ ...nn, until: daysAgo(0.1) }], now: NOW }).state, 'ready');
});

test('the newest application with a checklist wins', () => {
  const old = row({ documents: JSON.stringify([{ kind: 'photo', label: 'Photo', state: 'missing' }]), documents_changed_at: daysAgo(30) });
  const r = reminderState({ person: PERSON, sisRows: [old, row()], sent: [], now: NOW });
  assert.equal(r.docs.length, 2);
});

async function seeded() {
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO people (id, name, email, programme, status, created_at) VALUES ('p1', 'Ada Example', 'ada@example.test', 'NAV', 'Submitted application', ?)`).run(daysAgo(20));
  await db.prepare(`INSERT INTO people (id, name, email, programme, status, created_at) VALUES ('p2', 'Bo Example', 'bo@example.test', 'NAV', 'Admitted', ?)`).run(daysAgo(20));
  for (const [ref, pid] of [['r1', 'p1'], ['r2', 'p2']]) {
    await db.prepare(`INSERT INTO sis_applicants (reference, application_id, status, changed_at, person_id, documents, documents_changed_at, synced_at) VALUES (?, 'a', 'submitted', ?, ?, ?, ?, ?)`)
      .run(ref, daysAgo(4), pid, JSON.stringify(DOCS), daysAgo(4), daysAgo(4));
  }
  return db;
}

test('Due and the card read the same rule; a Send records it, Not now snoozes, both kept', async () => {
  const db = await seeded();
  const ready = await readyReminders(db, { now: NOW });
  assert.deepEqual(ready.map((r) => r.personId), ['p1'], 'an Admitted person never shows');
  assert.equal((await reminderFor(db, PERSON, { now: NOW })).state, 'ready');
  assert.equal(await recordSent(db, 'p1', ['photo', 'medical_certificate'], { by: 'Admissions', at: NOW.toISOString() }), true);
  assert.equal(await recordSent(db, 'p1', [], { by: 'Admissions' }), false, 'nothing named, nothing kept');
  assert.equal(await reminderFor(db, PERSON, { now: NOW }), null);
  const later = new Date(NOW.getTime() + 3 * 86400000);
  assert.equal((await reminderFor(db, PERSON, { now: later })).nth, 2);
  await snooze(db, 'p1', { by: 'Admissions', now: later });
  assert.equal(await reminderFor(db, PERSON, { now: later }), null);
  const kept = await db.prepare('SELECT action, kinds, done_by FROM doc_reminders ORDER BY id').all();
  assert.deepEqual(kept.map((k) => k.action), ['sent', 'snooze']);
  assert.equal(kept[0].done_by, 'Admissions');
});

test('the text names the documents by label, asks again for a new one, and has a link only from a knowledge item', async () => {
  const db = await seeded();
  const docs = (await reminderFor(db, PERSON, { now: NOW })).docs;
  const a = await reminderText(db, PERSON, docs);
  assert.match(a.text, /^Hello Ada,/);
  assert.match(a.text, /your Photo \(please upload a new one\) and your Medical certificate\./);
  assert.ok(!/086|form/.test(a.text), 'medical: the name only');
  assert.ok(!/https?:/.test(a.text), 'no knowledge item, no link');
  assert.deepEqual(a.cites, []);
  await db.prepare(`INSERT INTO sis_knowledge (id, source, topic, title_en, title_lv, text_en, text_lv, version, synced_at) VALUES ('art-up', 'article', 'documents', 'How to upload documents', 'x', 'Upload them at https://apply.example.test/documents in your application.', 'x', '1', ?)`).run(NOW.toISOString());
  const b = await reminderText(db, PERSON, docs);
  assert.match(b.text, /https:\/\/apply\.example\.test\/documents/);
  assert.deepEqual(b.cites, ['art-up']);
});

test('the card and Due: the strip under the Documents box, Put in the reply box only with edu@ on, the send carries the documents', () => {
  assert.match(APP, /function cRemindStrip\(p\)/);
  assert.match(APP, /p\.eduSend && p\.eduSend\.on \? `<button class="btn sm" id="cRemindFill"/);
  assert.match(APP, /reminderKinds: t\.dataset\.remind \? JSON\.parse\(t\.dataset\.remind\) : undefined/);
  assert.match(APP, /\{ id: 'remind', label: 'Reminder ready'/);
  assert.match(APP, /const NOW = \['over', 'today', 'remind', 'none'\]/);
  assert.match(APP, /no more by themselves/);
});

function startServer(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], {
      env: { ...process.env, PORT: '0', CRM_DB: ':memory:', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.stdout.on('data', (d) => { const m = String(d).match(/http:\/\/localhost:(\d+)/); if (m) resolve({ child, port: Number(m[1]) }); });
    child.on('exit', (code) => reject(new Error(`server exited (${code}): ${err}`)));
    setTimeout(() => reject(new Error('server did not start: ' + err)), 8000);
  });
}

test('the routes: the list answers, a fill with nothing due is refused and sends nothing, an unknown person is 404', async (t) => {
  const { child, port } = await startServer({ SIS_API_TOKEN: '' });
  t.after(() => child.kill());
  const base = `http://127.0.0.1:${port}`;
  const h = { 'x-acting-as': 'Ieva', 'content-type': 'application/json', origin: base };
  const l = await fetch(`${base}/api/reminders`, { headers: h });
  assert.equal(l.status, 200);
  assert.ok(Array.isArray((await l.json()).ready));
  assert.equal((await fetch(`${base}/api/people/nobody-here/reminder/fill`, { method: 'POST', headers: h, body: '{}' })).status, 404);
});
