// PATCH 214 (01.12.2026, his pick "A: own meter", email at 2.5 GB and 4 GB of 5 GB). Invented names and addresses only.
// The database layer counts what it receives, per route group; the tally lands in egress_meter at most once a minute; a daily
// cron emails the people in config egressAlarm.to the first time the billing month (from the 20th) passes each level.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { wireBytes, withSource, sourceOf, tallied, meterFlush, _reset, FLUSH_MS } from '../src/meter.js';
import { cycleStart, monthSoFar, egressAlarm, alarmText, LEVELS } from '../src/egressreport.js';
import { ROOT } from './security_helpers.js';

const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('the estimate: values plus what Postgres adds around them', () => {
  assert.equal(wireBytes([]), 60);
  assert.equal(wireBytes(undefined), 60);
  const one = wireBytes([{ id: 12, name: 'Anna' }]);
  assert.equal(one, 60 + 2 * 20 + 11 + 4 + 2 + 4 + 4);
  assert.ok(wireBytes([{ b: Buffer.alloc(100) }]) > 200, 'bytea travels as hex');
  assert.ok(wireBytes(Array.from({ length: 1000 }, () => ({ s: 'x'.repeat(100) }))) > 100_000);
});

test('the source of a path is its route group', () => {
  assert.equal(sourceOf('/api/calls/events'), 'calls');
  assert.equal(sourceOf('/api/tc/video/go-list.mp4'), 'video');
  assert.equal(sourceOf('/api/video/admissions.mp4'), 'video');
  assert.equal(sourceOf('/api/tc/inbox'), 'tc:inbox');
  assert.equal(sourceOf('/api/people/p1'), 'people');
  assert.equal(sourceOf('/api/cron/pbx-calls'), 'cron:pbx-calls');
  assert.equal(sourceOf('/'), 'page');
});

test('every read is counted under its source; written at most once a minute, added to the day\'s row', async () => {
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO people (id, name, status) VALUES ('p1', 'Anna Example', 'New')`).run();
  _reset();   // opening the database reads too (its own checks); counted under 'other', not part of this test
  await withSource('people', async () => { await db.prepare('SELECT id, name FROM people').all(); await db.prepare('SELECT name FROM people WHERE id = ?').get('p1'); });
  await withSource('calls', () => db.prepare('SELECT MAX(id) n FROM call_events').get());
  const t = tallied();
  assert.equal(t.people.calls, 2); assert.ok(t.people.bytes > 100);
  assert.equal(t.calls.calls, 1);
  const now = new Date('2026-12-01T10:00:00Z');
  assert.equal((await meterFlush(db, { now, force: true })).flushed >= 2, true);
  assert.deepEqual(tallied(), {}, 'emptied after the write');
  await withSource('people', () => db.prepare('SELECT id FROM people').all());
  assert.equal((await meterFlush(db, { now: new Date(now.getTime() + FLUSH_MS - 1) })).flushed, 0, 'not twice within a minute');
  assert.equal((await meterFlush(db, { now: new Date(now.getTime() + FLUSH_MS + 1) })).flushed, 1);
  const rows = await db.prepare(`SELECT source, bytes, calls FROM egress_meter WHERE day = '2026-12-01' ORDER BY source`).all();
  assert.deepEqual(rows.map((r) => [r.source, r.calls]), [['calls', 1], ['people', 3]], 'the second write adds to the same day row');
});

test('a flush that cannot write never throws and never breaks the request', async () => {
  _reset();
  const broken = { prepare: () => ({ run: async () => { throw new Error('relation "egress_meter" does not exist'); } }) };
  await withSource('x', async () => { const db = await openDb(':memory:'); await db.prepare('SELECT 1 AS one').get(); });
  assert.deepEqual(await meterFlush(broken, { force: true }), { flushed: 0 });
});

test('the billing month starts on the 20th, Riga time', () => {
  assert.equal(cycleStart(new Date('2026-12-01T10:00:00Z')), '2026-11-20');
  assert.equal(cycleStart(new Date('2026-12-19T21:59:00Z')), '2026-11-20');
  assert.equal(cycleStart(new Date('2026-12-19T22:30:00Z')), '2026-12-20', '00:30 on the 20th in Riga');
  assert.equal(cycleStart(new Date('2027-01-05T10:00:00Z')), '2026-12-20');
  assert.equal(cycleStart(new Date('2027-01-25T10:00:00Z')), '2027-01-20');
});

async function withUsage(bytesBySource, day = '2026-11-25') {
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO crm_users (id, email, display_name, role, active, created_at) VALUES ('u1', 'owner@example.test', 'Ritvars', 'admin', 1, '2026-10-01')`).run();
  for (const [source, bytes] of Object.entries(bytesBySource)) {
    await db.prepare('INSERT INTO egress_meter (day, source, bytes, calls) VALUES (?, ?, ?, 1)').run(day, source, bytes);
  }
  await db.prepare(`INSERT INTO egress_meter (day, source, bytes, calls) VALUES ('2026-11-10', 'calls', 9000000000, 1)`).run();   // last month
  return db;
}

test('the alarm: once at 2.5 GB, once at 4 GB, a new month starts again, only to the named account', async () => {
  const now = new Date('2026-12-01T06:30:00Z');
  const sent = [];
  const send = async (m) => { sent.push(m); return { ok: true }; };
  const quiet = await withUsage({ calls: 1.0e9, backups: 0.5e9 });
  assert.deepEqual((await egressAlarm(quiet, { now, to: ['Ritvars'], send })).sent, []);
  assert.equal((await monthSoFar(quiet, now)).total, 1.5e9, 'last month is not counted');
  const db = await withUsage({ calls: 1.6e9, video: 0.6e9, backups: 0.4e9 });
  assert.deepEqual((await egressAlarm(db, { now, to: ['Ritvars'], send })).sent, [2.5e9]);
  assert.deepEqual(sent[0].to, ['owner@example.test']);
  assert.match(sent[0].subject, /2\.60 GB of 5 GB this month \(52%\)/);
  assert.deepEqual((await egressAlarm(db, { now, to: ['Ritvars'], send })).sent, [], 'not twice');
  await db.prepare(`INSERT INTO egress_meter (day, source, bytes, calls) VALUES ('2026-11-30', 'tc:inbox', 1500000000, 1)`).run();
  assert.deepEqual((await egressAlarm(db, { now, to: ['Ritvars'], send })).sent, [4e9]);
  assert.equal(sent.length, 2);
  const next = new Date('2026-12-21T06:30:00Z');
  await db.prepare(`INSERT INTO egress_meter (day, source, bytes, calls) VALUES ('2026-12-21', 'calls', 4100000000, 1)`).run();
  const out = await egressAlarm(db, { now: next, to: ['Ritvars'], send });
  assert.deepEqual(out.sent, [4e9], 'a new month: both levels passed at once = one email, the higher one');
  assert.equal(sent.length, 3);
});

test('the alarm keeps trying when it could not send, and says why when nobody is named', async () => {
  const now = new Date('2026-12-01T06:30:00Z');
  const db = await withUsage({ calls: 3e9 });
  assert.deepEqual((await egressAlarm(db, { now, to: ['Nobody'], send: async () => ({ ok: true }) })).skipped, ['nobody to send to']);
  assert.deepEqual((await egressAlarm(db, { now, to: ['Ritvars'], send: async () => ({ ok: false, why: 'not connected' }) })).skipped, ['not connected']);
  assert.deepEqual((await egressAlarm(db, { now, to: ['Ritvars'], send: async () => ({ ok: true }) })).sent, [2.5e9], 'sent on the next day it can');
});

test('the email says the figure, the sources and that it reads low; neutral words only', () => {
  const m = { from: '2026-11-20', total: 2.6e9, sources: [{ source: 'calls', bytes: 1.6e9 }, { source: 'backups', bytes: 0.4e9 }] };
  const { subject, text } = alarmText(m, LEVELS[0]);
  assert.match(text, /from 20\.11\.2026/);
  assert.match(text, /calls: 1\.60 GB/);
  assert.match(text, /backups: 400 MB/);
  assert.match(text, /reads lower than the\s+Supabase dashboard/);
  assert.match(subject, /Supabase traffic/);
});

test('wired: every request and every cron is counted; the cron is daily; the recipient is a name, not an address', () => {
  const server = read('src', 'server.js');
  const entry = server.slice(server.indexOf('export const handle = async (req, res) => {'), server.indexOf('export const handle = async (req, res) => {') + 600);
  assert.match(entry, /^export const handle = async \(req, res\) => \{\s*await meterFlush\(db\);/);
  assert.match(entry, /return withSource\(sourceOf\(at\), \(\) => \{[\s\S]*return handleRequest\(req, res\);/);
  for (const f of fs.readdirSync(path.join(ROOT, 'api', 'cron'))) {
    const src = read('api', 'cron', f);
    assert.match(src, new RegExp(`cronDb\\(process\\.env, 'cron:${f.replace(/\.js$/, '')}'\\)`), f);
  }
  const crons = JSON.parse(read('vercel.json')).crons;
  assert.deepEqual(crons.find((c) => c.path === '/api/cron/egress-report'), { path: '/api/cron/egress-report', schedule: '30 6 * * *' });
  const cfg = JSON.parse(read('config', 'prototype.json'));
  assert.deepEqual(cfg.egressAlarm.to, ['Ritvars']);
  assert.doesNotMatch(JSON.stringify(cfg.egressAlarm), /@/);
  const db = read('src', 'db.js');
  assert.match(db, /CREATE TABLE IF NOT EXISTS egress_meter/);
});
