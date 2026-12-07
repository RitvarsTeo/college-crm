// NOT PROCEEDING NEEDS A REAL REASON (his rule + pick "Intake suggests, team ok", 07.12.2026; src/npreasons.js).
// Intake suggests a reason from each person's correspondence; Admissions confirms or changes it; nothing is written
// before that click. "No response" is refused when they wrote to us after our last message.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { suggestReason, toConfirm, confirmReason, repliedAfterUs, CONFIRM_FIELD, NO_RESPONSE_REFUSED } from '../src/npreasons.js';
import { start, get, post, userCookie } from './security_helpers.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
const R = CFG.closedReasons;
const none = { lastIn: null, outEmails: 0, outCalls: 0, outOther: 0, firstOut: null, lastOut: null, sisWithdrawnAt: null };

test('config: "Withdrew application" is a reason, before "Duplicate"', () => {
  assert.ok(R.indexOf('Withdrew application') >= 0 && R.indexOf('Withdrew application') < R.indexOf('Duplicate'));
});

test('suggestions: SIS withdrawn, postponing, money, another school, changed plans, never answered, no match', () => {
  const s1 = suggestReason({ ...none, sisWithdrawnAt: '2026-11-28T10:00:00Z', lastIn: { at: '2026-11-01T10:00:00Z', text: 'next year' } }, R);
  assert.equal(s1.reason, 'Withdrew application'); assert.equal(s1.evidence, 'SIS 28.11: application withdrawn');
  const s2 = suggestReason({ ...none, lastIn: { at: '2026-11-02T10:00:00Z', text: 'Thank you. I start a job in January, maybe next year.' } }, R);
  assert.equal(s2.reason, 'Timing / postponed'); assert.match(s2.evidence, /^Last message from them 02\.11: "Thank you/);
  assert.match(s2.note, /start a job in January/);
  assert.equal(suggestReason({ ...none, lastIn: { at: '2026-11-02T10:00:00Z', text: 'Sorry, I cannot afford the fees.' } }, R).reason, 'Financial reasons');
  assert.equal(suggestReason({ ...none, lastIn: { at: '2026-11-02T10:00:00Z', text: 'I went to another college.' } }, R).reason, 'Chose another institution');
  assert.equal(suggestReason({ ...none, lastIn: { at: '2026-11-02T10:00:00Z', text: 'I changed my mind about it.' } }, R).reason, 'Changed study plans');
  const s3 = suggestReason({ ...none, outEmails: 3, firstOut: '2026-10-12T09:00:00Z', lastOut: '2026-11-20T09:00:00Z' }, R);
  assert.equal(s3.reason, 'No response'); assert.equal(s3.note, '3 emails, no answer');
  assert.equal(s3.evidence, 'We wrote 3 times since 12.10, no answer');
  const s4 = suggestReason({ ...none, outEmails: 1, lastOut: '2026-10-01T00:00:00Z', lastIn: { at: '2026-11-02T10:00:00Z', text: 'Which documents do I need?' } }, R);
  assert.equal(s4.reason, null, 'they wrote and nothing matches: the team picks');
  assert.equal(s4.contradiction, true);
  assert.equal(suggestReason(none, R).reason, null, 'no messages either way: no suggestion');
  assert.equal(suggestReason({ ...none, sisWithdrawnAt: '2026-11-28T10:00:00Z' }, R.filter((x) => x !== 'Withdrew application')).reason, null,
    'a reason not in config is never suggested');
});

async function fixture() {
  const db = await openDb(':memory:');
  const person = async (id, name, reason = null) => {
    await db.prepare(`INSERT INTO people (id, name, email, status, closed_reason, created_at) VALUES (?, ?, ?, 'Not proceeding', ?, '2026-09-01T00:00:00Z')`)
      .run(id, name, id + '@example.com', reason);
    await db.prepare(`INSERT INTO events (person_id, kind, direction, occurred_at, subject, origin, actor, field, old_value, new_value)
      VALUES (?, 'status', 'note', '2026-11-25T00:00:00Z', 'Status', 'manual', 'Ieva', 'status', 'Contacted', 'Not proceeding')`).run(id);
  };
  const out = (id, at) => db.prepare(`INSERT INTO events (person_id, kind, channel, direction, occurred_at, subject, origin, actor)
    VALUES (?, 'email', 'email', 'out', ?, 'Email reply sent', 'automatic', 'edu@')`).run(id, at);
  const wrote = async (id, at, body) => {
    const r = await db.prepare(`INSERT INTO inbound (channel, received_at, surface_at, suggested, state, person_id, body) VALUES ('whatsapp', ?, ?, 'raw', 'qualified', ?, ?)`).run(at, at, id, body);
    const iid = Number(r.lastInsertRowid ?? (await db.prepare('SELECT MAX(id) n FROM inbound').get()).n);
    await db.prepare(`INSERT INTO inbound_line (inbound_id, seq, channel, received_at, kind, body) VALUES (?, 1, 'whatsapp', ?, 'message', ?)`).run(iid, at, body);
  };
  await person('p-silent', 'Anna Silent', 'No response');
  for (const at of ['2026-10-12T09:00:00Z', '2026-10-20T09:00:00Z', '2026-11-01T09:00:00Z']) await out('p-silent', at);
  await person('p-job', 'Boris Job', 'No response');
  await out('p-job', '2026-10-30T09:00:00Z');
  await wrote('p-job', '2026-11-02T09:00:00Z', 'Thank you, I start a job in January, maybe next year.');
  await person('p-empty', 'Cara Empty', null);
  await person('p-sis', 'Dita Sis', 'No response');
  await db.prepare(`INSERT INTO sis_applicants (reference, application_id, status, changed_at, person_id, synced_at) VALUES ('R1', 'A1', 'withdrawn', '2026-11-28T10:00:00Z', 'p-sis', '2026-11-28T10:00:00Z')`).run();
  await db.prepare(`INSERT INTO people (id, name, status, created_at) VALUES ('p-open', 'Edgars Open', 'Contacted', '2026-09-01T00:00:00Z')`).run();
  return { db, wrote, out };
}

test('the list: every Not proceeding person not yet confirmed, with evidence and suggestion; nobody else', async () => {
  const { db } = await fixture();
  const { count, rows } = await toConfirm(db, CFG);
  assert.equal(count, 4);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by['p-open'], undefined, 'an open stage is not in the list');
  assert.equal(by['p-silent'].suggested, 'No response'); assert.equal(by['p-silent'].suggestedNote, '3 emails, no answer');
  assert.equal(by['p-silent'].evidence, 'We wrote 3 times since 12.10, no answer');
  assert.equal(by['p-job'].suggested, 'Timing / postponed'); assert.equal(by['p-job'].contradiction, true);
  assert.equal(by['p-sis'].suggested, 'Withdrew application');
  assert.equal(by['p-empty'].suggested, null); assert.equal(by['p-empty'].evidence, 'No messages either way');
  const n = await db.prepare(`SELECT COUNT(*) n FROM events WHERE field = ?`).get(CONFIRM_FIELD);
  assert.equal(Number(n.n), 0, 'reading the list writes nothing');
});

test('Confirm writes the reason, the note and a History line by the signed-in user; the row leaves the list', async () => {
  const { db } = await fixture();
  const r = await confirmReason(db, CFG, 'p-silent', { reason: 'No response', note: '3 emails, no answer', by: 'Ieva Example', at: '2026-12-07T10:00:00Z' });
  assert.equal(r.ok, true);
  const p = await db.prepare('SELECT closed_reason, closed_note FROM people WHERE id = ?').get('p-silent');
  assert.deepEqual({ ...p }, { closed_reason: 'No response', closed_note: '3 emails, no answer' });
  const e = await db.prepare(`SELECT kind, origin, actor, subject, field, old_value, new_value FROM events WHERE person_id = ? AND field = ?`).get('p-silent', CONFIRM_FIELD);
  assert.deepEqual({ ...e }, { kind: 'edit', origin: 'manual', actor: 'Ieva Example', subject: 'Reason confirmed: No response (3 emails, no answer)',
    field: CONFIRM_FIELD, old_value: 'No response', new_value: 'No response' });
  assert.ok(!(await toConfirm(db, CFG)).rows.some((x) => x.id === 'p-silent'));
});

test('Change: another reason from the list, with a note; "Other" needs one; a reason not in the list is refused', async () => {
  const { db } = await fixture();
  assert.equal((await confirmReason(db, CFG, 'p-empty', { reason: 'Made up', by: 'Ieva' })).status, 400);
  assert.equal((await confirmReason(db, CFG, 'p-empty', { reason: 'Other', note: ' ', by: 'Ieva' })).error, '"Other" needs an explanation.');
  assert.equal((await confirmReason(db, CFG, 'p-open', { reason: 'Financial reasons', by: 'Ieva' })).status, 409, 'only Not proceeding');
  const r = await confirmReason(db, CFG, 'p-empty', { reason: 'Financial reasons', note: 'said on the phone', by: 'Ieva', at: '2026-12-07T10:00:00Z' });
  assert.equal(r.ok, true);
  const e = await db.prepare(`SELECT old_value, new_value FROM events WHERE person_id = 'p-empty' AND field = ?`).get(CONFIRM_FIELD);
  assert.deepEqual([e.old_value, e.new_value], [null, 'Financial reasons']);
  assert.ok(!(await toConfirm(db, CFG)).rows.some((x) => x.id === 'p-empty'));
});

test('"No response" is refused while they wrote after our last message, and comes back to the list if they write later', async () => {
  const { db, wrote, out } = await fixture();
  assert.equal(await repliedAfterUs(db, 'p-job'), true);
  const r = await confirmReason(db, CFG, 'p-job', { reason: 'No response', by: 'Ieva' });
  assert.equal(r.status, 400); assert.equal(r.error, NO_RESPONSE_REFUSED);
  assert.equal(await repliedAfterUs(db, 'p-silent'), false);
  await confirmReason(db, CFG, 'p-silent', { reason: 'No response', note: '', by: 'Ieva', at: '2026-12-07T10:00:00Z' });
  await wrote('p-silent', '2026-12-08T10:00:00Z', 'Hello, is there still a place?');
  assert.ok((await toConfirm(db, CFG)).rows.some((x) => x.id === 'p-silent'), 'a reply after the confirm puts them back');
  await out('p-silent', '2026-12-09T10:00:00Z');
  assert.equal(await repliedAfterUs(db, 'p-silent'), false, 'we answered: no contradiction any more');
});

test('a move to Not proceeding by hand is confirmed at once; "No response" is refused there too (running server)', async (t) => {
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], {
    env: { ...process.env, PORT: '0', CRM_DB: ':memory:', DATASET: 'empty', CRM_AUTH: '', DATABASE_URL: '', DATABASE_URL_UNPOOLED: '',
      CRM_DB_DATABASE_URL_UNPOOLED: '', INTAKE_DATABASE_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  const port = await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => { const m = String(d).match(/http:\/\/localhost:(\d+)/); if (m) resolve(Number(m[1])); });
    child.on('exit', (code) => reject(new Error('server exited ' + code)));
  });
  const base = `http://127.0.0.1:${port}`;
  const h = { 'content-type': 'application/json', 'x-acting-as': 'Ieva' };
  const send = async (u, b) => { const r = await fetch(base + u, { method: 'POST', headers: h, body: JSON.stringify(b) }); return [r.status, await r.json()]; };
  const [, a] = await send('/api/intake/receive', { channel: 'gmail', externalId: 'np-a', email: 'np.a@example.com', name: 'Zane Wrote', body: 'Which documents do I need?' });
  const [, q] = await send(`/api/intake/${a.id}/qualify`, { qualification: 'lead', createPerson: true, nextAction: 'Follow up', nextActionDue: '2026-12-20T09:00:00.000Z', stated: { interest: CFG.programmes[0] } });
  const id = q.landed.id;
  const [s1, r1] = await send(`/api/people/${id}/status`, { status: 'Not proceeding', reason: 'No response', closedTag: 'reject' });
  assert.equal(s1, 400); assert.equal(r1.error, NO_RESPONSE_REFUSED);
  const [s2] = await send(`/api/people/${id}/status`, { status: 'Not proceeding', reason: 'Programme not suitable', closedTag: 'reject' });
  assert.equal(s2, 200);
  const list = await (await fetch(base + '/api/not-proceeding/to-confirm', { headers: h })).json();
  assert.ok(!list.rows.some((x) => x.id === id), 'picked by hand from the list = confirmed');
  const [s3, r3] = await send(`/api/people/${encodeURIComponent(id)}/confirm-reason`, { reason: 'Financial reasons', note: 'fees' });
  assert.equal(s3, 200, JSON.stringify(r3));
});

test('both routes need sign-in', async (t) => {
  const s = await start({ DATASET: 'empty' });
  t.after(() => s.child.kill());
  assert.equal((await get(s, '/api/not-proceeding/to-confirm')).status, 401);
  assert.equal((await post(s, '/api/people/x/confirm-reason', { body: { reason: 'Other', note: 'x' } })).status, 401);
  const ok = await get(s, '/api/not-proceeding/to-confirm', { cookie: userCookie() });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).count, 0);
});

test('the screen: count link on Not proceeding, one list, Confirm and Change, everything escaped', () => {
  assert.match(APP, /\$\{C_NPC\.count\} to confirm<\/button>/);
  assert.match(APP, /<h3>\$\{d\.count\} to confirm · Not proceeding<\/h3>/);
  assert.match(APP, /\$\{esc\(r\.name\)\}/); assert.match(APP, /\$\{esc\(r\.evidence \|\| ''\)\}/); assert.match(APP, /\$\{esc\(r\.suggested\)\}/);
  assert.match(APP, />Confirm<\/button>/); assert.match(APP, />Change<\/button>/);
  assert.match(APP, /\$\{cNpcChip\(npB\)\}/, 'on the board'); assert.match(APP, /cNpcChip\(isNp\)/, 'and on the List');
  assert.match(SERVER, /p === '\/api\/not-proceeding\/to-confirm'/);
  assert.doesNotMatch(APP.slice(APP.indexOf('function cNpcList'), APP.indexOf('async function cNpcSave')), /—/, 'no em dash');
});
