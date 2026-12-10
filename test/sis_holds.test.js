// APPLICATIONS lane, item 2. DECIDED by Ritvars 01.10.2026 (popup, A "SIS holds them"):
// a person the SIS itself created, at started or later in the SIS, has no task and is NOT counted
// in "No next step" while the SIS has them. Registered-only stays a normal lead and still needs a
// step. A known lead who reaches started stays exactly as today.
//
// Measured before: local demo with two SIS-created people, /api/summary noNextAction = 2, and they
// were the only two. Every application-first person would have nagged Admissions.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { syncSis } from '../src/sync.js';
import { funnel } from '../src/intake.js';
import { report } from '../src/reports.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const SECRET = 'test-application-secret-not-real-0000';
const ENV = { SIS_API_TOKEN: 'test-sis-token-not-real-0000', CHANNEL_MODE_SIS: 'test' };

const app = (over = {}) => ({
  reference: 'ref-h', applicationId: 'app-h', givenName: 'Liene', familyName: 'Kalna',
  email: 'liene.kalna@example.com', phone: '+371 29990002', programmeCode: 'NAV', status: 'submitted',
  registeredAt: '2026-09-30T06:00:00.000Z', submittedAt: '2026-09-30T06:05:00.000Z',
  changedAt: '2026-09-30T06:05:00.000Z', ...over,
});
const registeredOnly = app({ reference: 'ref-r', applicationId: '', givenName: 'Elza', familyName: 'Ozola',
  email: 'elza.ozola@example.com', phone: null, programmeCode: null, status: 'registered', submittedAt: null });
const feed = (apps) => async () => ({ ok: true, status: 200, json: async () => ({ applicants: apps, nextCursor: null }) });

function start(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], { env: { ...process.env,
      PORT: '0', CRM_DB: ':memory:', DATASET: 'empty', CRM_AUTH: '', CRM_PUBLIC: '', DATABASE_URL: '',
      CRM_DB_DATABASE_URL_UNPOOLED: '', SIS_APPLICATION_SECRET: '', CHANNEL_MODE_SIS: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const look = (d) => { out += d; const m = out.match(/http:\/\/localhost:(\d+)/); if (m) resolve({ child, base: `http://127.0.0.1:${m[1]}` }); };
    child.stdout.on('data', look); child.stderr.on('data', look);
    child.on('exit', () => reject(new Error(out)));
  });
}

// 11.11.2026: a registered-only record from somebody we do not know makes no person any more, so it adds nobody here
test('holds: the Home count leaves out the person the SIS holds; a registered-only stranger is nobody yet', async (t) => {
  const s = await start({ CHANNEL_MODE_SIS: 'test', SIS_APPLICATION_SECRET: SECRET });
  t.after(() => s.child.kill());
  for (const a of [app(), registeredOnly]) {
    const r = await fetch(s.base + '/api/intake/application', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-crm-application-secret': SECRET }, body: JSON.stringify(a) });
    assert.equal(r.status, 200, await r.text());
  }
  const sum = await fetch(s.base + '/api/summary', { headers: { 'x-acting-as': 'Ieva' } }).then((r) => r.json());
  assert.equal(sum.openPeople, 1, 'only the submitted one is a person');
  assert.equal(sum.noNextAction, 0, 'the submitted one is held');
});

test('holds: the funnel and the report count the same way', async () => {
  const db = await openDb(':memory:');
  await syncSis(db, { now: new Date('2026-09-30T07:00:00Z'), env: ENV, fetchImpl: feed([app(), registeredOnly]) });
  assert.equal((await funnel(db)).noNextAction, 0, 'the registered-only person has the call step (07.10)');
  assert.equal((await report(db, {})).summary.noNextAction, 0);
});

test('holds: a known lead who reaches the SIS is NOT held, and still needs her step', async () => {
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO people (id, name, email, status, first_channel) VALUES ('p1','Liene Kalna',
    'liene.kalna@example.com','Contacted','phone')`).run();
  await syncSis(db, { now: new Date('2026-09-30T07:00:00Z'), env: ENV, fetchImpl: feed([app()]) });
  assert.equal((await db.prepare('SELECT status FROM people WHERE id = ?').get('p1')).status, 'Application');
  assert.equal((await funnel(db)).noNextAction, 1);
});

// Was "a human's to close" until 07.12.2026: his decision "SIS wins" makes a withdrawal close them by itself (Not
// proceeding, "Withdrew application"), so nobody is left without a step; a rejection is still a human's to close.
test('holds: withdrawn in the SIS closes them (07.12.2026); rejected is a human\'s to close, so it counts again', async () => {
  const db = await openDb(':memory:');
  await syncSis(db, { now: new Date('2026-09-30T07:00:00Z'), env: ENV, fetchImpl: feed([app()]) });
  assert.equal((await funnel(db)).noNextAction, 0);
  await syncSis(db, { now: new Date('2026-10-01T05:00:00Z'), env: ENV,
    fetchImpl: feed([app({ status: 'withdrawn', changedAt: '2026-09-30T09:00:00.000Z' })]) });
  assert.equal((await funnel(db)).noNextAction, 0, 'withdrawn: finished by the SIS');
  const p = await db.prepare("SELECT status, closed_reason FROM people LIMIT 1").get();
  assert.deepEqual({ ...p }, { status: 'Not proceeding', closed_reason: 'Withdrew application' });
  const db2 = await openDb(':memory:');
  await syncSis(db2, { now: new Date('2026-09-30T07:00:00Z'), env: ENV, fetchImpl: feed([app()]) });
  await syncSis(db2, { now: new Date('2026-10-01T05:00:00Z'), env: ENV,
    fetchImpl: feed([app({ status: 'rejected', changedAt: '2026-09-30T09:00:00.000Z' })]) });
  assert.equal((await funnel(db2)).noNextAction, 1, 'rejected: a person decides');
});

// The page's own rule, run from src/app.html.
function pageRule() {
  const stmt = (start) => { const i = APP.indexOf(start); assert.ok(i >= 0, start); return APP.slice(i, APP.indexOf(';\n', i) + 2); };
  const ctx = {};
  vm.runInNewContext(stmt('const C_SIS_HOLDS =') + stmt('const cSisHolds =') + 'this.holds = cSisHolds;', ctx);
  return ctx.holds;
}

test('holds: the page uses the same rule as the server', () => {
  const holds = pageRule();
  const sis = (status) => ({ status, label: status });
  assert.equal(holds({ first_channel: 'sis', sis: sis('submitted') }), true);
  assert.equal(holds({ first_channel: 'sis', sis: sis('started') }), false, 'a form only started needs a call (07.10)');
  assert.equal(holds({ first_channel: 'sis', sis: sis('registered') }), false);
  assert.equal(holds({ first_channel: 'sis', sis: sis('withdrawn') }), false);
  assert.equal(holds({ first_channel: 'phone', sis: sis('submitted') }), false);
  assert.equal(holds({ first_channel: 'sis', sis: null }), false);
});

test('holds: every "No next step" on the page asks the rule first', () => {
  // Next Steps list, People cell and filter, the person card, the person page, the Journey card
  for (const where of ['const none = open.filter(', "if (f.due === 'none')", 'function cPersonCard(',
    '<div class="c-next none"><b>Next step</b>No next step', 'function cStepState(p, t) {']) {
    const i = APP.indexOf(where);
    assert.ok(i >= 0, where);
    const near = APP.slice(Math.max(0, i - 400), i + 900);
    assert.match(near, /cSisHolds\(|cHeld\(/, `${where} does not ask the held rule (cSisHolds, or cHeld = SIS or agent since 10.12)`);
  }
});

test('holds: the Journey filter leaves the held person out of "No next step"', () => {
  // the summary's step-kind bars left on 06.10.2026 (the owner's pick); the board's filter rule stays
  assert.ok(!APP.includes('const kindOf = (p) =>'), 'the step-kind bars are gone');
  for (const where of ["if (!kept('group', t ?"]) {
    const i = APP.indexOf(where);
    assert.ok(i >= 0, where);
    assert.match(APP.slice(i, APP.indexOf('\n', i)), /cHeld\(p\) \? null : 'No next step'/, where);
  }
});

test('an SIS account only reads "Account only, no form yet", since its date, with no next guess (23.10, Ieva)', async () => {
  const { sisProgress, SIS_ACCOUNT_ONLY } = await import('../src/lifecycle.js');
  const p = sisProgress([{ status: 'registered', changed_at: '2026-10-20T11:05:12.172Z' }]);
  assert.equal(SIS_ACCOUNT_ONLY, 'Account only, no form yet');
  assert.deepEqual([p.label, p.next, p.since], [SIS_ACCOUNT_ONLY, null, '2026-10-20T11:05:12.172Z']);
  const s = sisProgress([{ status: 'started', changed_at: '2026-10-20T11:05:12.172Z' }]);
  assert.deepEqual([s.label, s.next], ['Form started', 'Submitted'], 'a begun form keeps its words');
});
