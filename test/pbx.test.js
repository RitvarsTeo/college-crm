// The PBX incoming-call logger.
//
// NOTHING HERE TOUCHES THE REAL API AND NOTHING HERE NEEDS THE REAL TOKEN. Every
// test injects a fake token and a fake fetch, so the suite runs on any machine,
// in any timezone, with no secret configured.
//
// The timezone tests deliberately assert Europe/Riga behaviour rather than the
// machine's own zone, and cover both EET (+02:00) and EEST (+03:00) plus the two
// Sundays the clocks move.
//
// THE PBX ITSELF SPEAKS UTC (14.10.2026): a test call at 09:59 Riga came back as
// created_at 06:59. So the window sent to TeleGroup and every created_at read from
// it are UTC wall-clock (PBX_ZONE); Riga is for what people read.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  QUEUES, PBX_URL, WINDOW_MINUTES, PBX_ZONE,
  isOurs, toRow, rowsFrom, buildRequest, fetchCalls,
  authoriseCron, redact, requiredEnv, toSeconds,
  networkReason,
} from '../lib/pbx.js';
// the cron functions' settings: every key under api/cron/ (one per file, the Agent's weekly run has its own)
const CRONFN = (v) => { const ks = Object.keys(v.functions).filter((k) => k.startsWith('api/cron/')); assert.ok(ks.length); for (const k of ks) assert.deepEqual(v.functions[k].includeFiles, v.functions[ks[0]].includeFiles); return v.functions[ks[0]]; };
import { toRigaStamp, fromRigaStamp, offsetMinutesAt, pollWindow, ZONE } from '../lib/riga.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// A token shape that is obviously fake and could never be the real one.
const FAKE_TOKEN = 'test-token-not-a-real-secret-0000';
const ENV = {
  PBX_API_TOKEN: FAKE_TOKEN,
  CRON_SECRET: 'fake-cron-secret',
};

const call = (over = {}) => ({
  uniqueid: '1700000000.1',
  destination: 'incoming',
  queue: '1001*Q-ADMISSION',
  caller_num: '+37129111222',
  state: 'ANSWER',
  operator_name: 'Ieva',
  created_at: '2026-09-23 11:05:00',      // UTC wall-clock, as TeleGroup writes it: 14:05 Riga
  ...over,
});

const okFetch = (payload, status = 200) => async () => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => payload,
  text: async () => JSON.stringify(payload),
});

// ======================================================= 1-4. the filter ====

test('1. an incoming call on one of our queues is accepted', async () => {
  assert.equal(isOurs(call()), true);
});

test('2. an outgoing call is rejected', async () => {
  assert.equal(isOurs(call({ destination: 'outgoing' })), false);
  const { rows, skipped } = rowsFrom([call({ destination: 'outgoing' })]);
  assert.equal(rows.length, 0);
  assert.equal(skipped.notIncoming, 1);
});

test('3. each of the three allowed queues is accepted', async () => {
  assert.deepEqual(QUEUES, ['1001*Q-ADMISSION', '1001*Q-COORDINATORS', '1001*Q-OTHER']);
  for (const queue of QUEUES) {
    assert.equal(isOurs(call({ queue })), true, queue + ' must be kept');
  }
  const { rows } = rowsFrom(QUEUES.map((queue, i) => call({ queue, uniqueid: 'q' + i })));
  assert.equal(rows.length, 3);
});

test('4. any other queue is rejected', async () => {
  for (const queue of ['1001*Q-SALES', '1002*Q-ADMISSION', 'Q-ADMISSION', '', null]) {
    assert.equal(isOurs(call({ queue })), false, JSON.stringify(queue) + ' must be dropped');
  }
  const { skipped } = rowsFrom([call({ queue: '1001*Q-SALES' })]);
  assert.equal(skipped.otherQueue, 1);
});

// ======================================================= 5-9. the mapping ===

test('5. ANSWER maps to picked_up true', async () => {
  assert.equal(toRow(call({ state: 'ANSWER' })).picked_up, true);
});

test('6. NOANSWER, and anything else, maps to picked_up false', async () => {
  for (const state of ['NOANSWER', 'BUSY', 'FAILED', '', null, undefined, 'answer']) {
    assert.equal(toRow(call({ state })).picked_up, false, JSON.stringify(state) + ' is not answered');
  }
});

test('7. operator_name is preserved when present', async () => {
  assert.equal(toRow(call({ operator_name: 'Laura' })).operator_name, 'Laura');
});

test('8. a missed call with no operator_name is allowed, and stored as null', async () => {
  const row = toRow(call({ state: 'NOANSWER', operator_name: '' }));
  assert.equal(row.picked_up, false);
  assert.equal(row.operator_name, null, 'empty string must not be stored as a name');
  assert.equal(toRow(call({ operator_name: undefined })).operator_name, null);
});

test('9. the mapping preserves uniqueid, and refuses a call without one', async () => {
  assert.equal(toRow(call({ uniqueid: '1758632400.42' })).uniqueid, '1758632400.42');
  assert.throws(() => toRow(call({ uniqueid: undefined })), /uniqueid/);
  assert.throws(() => toRow(call({ created_at: undefined })), /created_at/);
});

test('the row carries exactly the fields asked for, the call length included, and nothing else', async () => {
  const row = toRow(call({ recording: 'https://example/rec.mp3', recording_url: 'https://example/rec.mp3',
    duration: 96, duration_talk: '1:10', billsec: 70 }));
  assert.deepEqual(Object.keys(row).sort(),
    ['caller_num', 'created_at', 'operator_name', 'picked_up', 'queue', 'uniqueid', 'duration_sec', 'talk_sec'].sort(),
    'inserted_at is the database default; nothing else may be collected, never the recording');
  assert.equal(row.duration_sec, 96);
  assert.equal(row.talk_sec, 70);
  const none = toRow(call());
  assert.equal(none.duration_sec, null, 'no length sent = null');
  assert.equal(none.talk_sec, null);
});

// 14.10.2026: TeleGroup's duration / duration_talk, format not yet seen - read defensively
test('the call length: seconds as a number or digit string, MM:SS, H:MM:SS; anything else is null', () => {
  assert.equal(toSeconds(754), 754);
  assert.equal(toSeconds(0), 0);
  assert.equal(toSeconds(12.6), 13);
  assert.equal(toSeconds('754'), 754);
  assert.equal(toSeconds(' 25 '), 25);
  assert.equal(toSeconds('12:04'), 724);
  assert.equal(toSeconds('00:25'), 25);
  assert.equal(toSeconds('75:00'), 4500, 'minutes past an hour without an hour part');
  assert.equal(toSeconds('1:02:03'), 3723);
  assert.equal(toSeconds('01:02:03'), 3723);
  for (const bad of ['', '   ', null, undefined, 'abc', -5, '-5', '-0:25', NaN, Infinity, '12:60', '1:60:00', '12:4',
    '1:2:3', '12.5', '12s', true, {}, [], 90000, '90000']) {
    assert.equal(toSeconds(bad), null, JSON.stringify(bad) + ' is not a length');
  }
});

// ============================================== 10. duplicates and upsert ====

test('10. a duplicate uniqueid inside one batch is collapsed', async () => {
  const { rows, skipped } = rowsFrom([call(), call(), call({ uniqueid: 'other' })]);
  assert.equal(rows.length, 2);
  assert.equal(skipped.duplicateInBatch, 1);
});

// pollWindow itself: Riga by default (lib/riga.js), any zone when asked. The PBX asks it for UTC (below).
test('11. the window is 15 minutes, in Riga wall clock, in the API format', async () => {
  const now = new Date('2026-09-23T11:05:00.000Z');       // 14:05 Riga, EEST
  const w = pollWindow(WINDOW_MINUTES, now);
  assert.equal(w.dateTo, '2026-09-23 14:05:00');
  assert.equal(w.dateFrom, '2026-09-23 13:50:00');
  assert.match(w.dateFrom, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(w.to - w.from, 15 * 60000, 'fifteen real minutes, whatever the clock says');
  assert.equal(w.zone, 'Europe/Riga');
});

test('the window is Riga time, not the machine timezone or UTC', async () => {
  const now = new Date('2026-07-15T21:40:00.000Z');       // 00:40 on the 16th in Riga
  const w = pollWindow(15, now);
  assert.equal(w.dateTo, '2026-07-16 00:40:00', 'the Riga date has already rolled over');
  assert.notEqual(w.dateTo, '2026-07-15 21:40:00', 'UTC would be wrong');
});

test('EET, winter: Riga is two hours ahead of UTC', async () => {
  assert.equal(offsetMinutesAt(new Date('2026-01-15T12:00:00Z'), ZONE), 120);
  assert.equal(toRigaStamp('2026-01-15T12:00:00Z'), '2026-01-15 14:00:00');
  assert.equal(fromRigaStamp('2026-01-15 14:00:00').toISOString(), '2026-01-15T12:00:00.000Z');
});

test('EEST, summer: Riga is three hours ahead of UTC', async () => {
  assert.equal(offsetMinutesAt(new Date('2026-07-15T12:00:00Z'), ZONE), 180);
  assert.equal(toRigaStamp('2026-07-15T12:00:00Z'), '2026-07-15 15:00:00');
  assert.equal(fromRigaStamp('2026-07-15 15:00:00').toISOString(), '2026-07-15T12:00:00.000Z');
});

test('no offset is hardcoded anywhere in the timezone module', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'riga.js'), 'utf8');
  const code = src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  for (const bad of ['+02:00', '+03:00', '+0200', '+0300', '* 120', '* 180']) {
    assert.ok(!code.includes(bad), 'a fixed offset appears in the code: ' + bad);
  }
  assert.match(code, /timeZone: zone/, 'the offset is asked of the zone database');
});

test('the clocks going forward is handled, not guessed', async () => {
  // Latvia springs forward on the last Sunday in March 2026: 29 March,
  // 03:00 EET becomes 04:00 EEST.
  assert.equal(offsetMinutesAt(new Date('2026-03-29T00:00:00Z'), ZONE), 120, 'before: EET');
  assert.equal(offsetMinutesAt(new Date('2026-03-29T02:00:00Z'), ZONE), 180, 'after: EEST');

  // a window that straddles the change is still exactly 15 real minutes
  const now = new Date('2026-03-29T01:05:00.000Z');   // 04:05 EEST
  const w = pollWindow(15, now);
  assert.equal(w.to - w.from, 15 * 60000);
  assert.equal(w.dateTo, '2026-03-29 04:05:00');
  assert.equal(w.dateFrom, '2026-03-29 02:50:00', 'the wall clock jumped, the interval did not');
});

test('the clocks going back is handled, and the ambiguity is documented', async () => {
  // 25 October 2026: 04:00 EEST becomes 03:00 EET.
  assert.equal(offsetMinutesAt(new Date('2026-10-25T00:00:00Z'), ZONE), 180, 'before: EEST');
  assert.equal(offsetMinutesAt(new Date('2026-10-25T02:00:00Z'), ZONE), 120, 'after: EET');

  const now = new Date('2026-10-25T01:05:00.000Z');
  const w = pollWindow(15, now);
  assert.equal(w.to - w.from, 15 * 60000, 'still fifteen real minutes');

  // 03:30 happens twice; we take the first, and lib/riga.js says so in words
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'riga.js'), 'utf8');
  assert.match(src, /AMBIGUITY, STATED/);
  const first = fromRigaStamp('2026-10-25 03:30:00');
  assert.equal(offsetMinutesAt(first, ZONE), 180, 'the first occurrence, on the summer offset');
});

test('a round trip through Riga and back is the same instant, in both seasons', async () => {
  for (const iso of ['2026-01-15T08:17:31.000Z', '2026-07-15T08:17:31.000Z',
    '2026-03-29T00:30:00.000Z', '2026-10-25T00:30:00.000Z']) {
    const back = fromRigaStamp(toRigaStamp(iso)).toISOString();
    assert.equal(back.slice(0, 19), iso.slice(0, 19), 'round trip failed for ' + iso);
  }
});

// 14.10.2026: a test call at 09:59 Riga came back as 06:59, and across 71 stored calls the gap between
// the stated time and storage was never under 183 minutes. The stamp is UTC; reading it as Riga put
// every call 2 hours (winter) or 3 hours (summer) early.
test('a PBX created_at is read as UTC, not as Riga, in both seasons', async () => {
  assert.equal(PBX_ZONE, 'UTC');
  assert.equal(toRow(call({ created_at: '2026-01-15 12:00:00' })).created_at, '2026-01-15T12:00:00.000Z', 'EET');
  assert.equal(toRow(call({ created_at: '2026-07-15 12:00:00' })).created_at, '2026-07-15T12:00:00.000Z', 'EEST');
  // and a person still reads it in Riga: 14:00 in winter, 15:00 in summer
  assert.equal(toRigaStamp(toRow(call({ created_at: '2026-01-15 12:00:00' })).created_at), '2026-01-15 14:00:00');
  assert.equal(toRigaStamp(toRow(call({ created_at: '2026-07-15 12:00:00' })).created_at), '2026-07-15 15:00:00');
  // the old Riga reading, explicitly, is not what the map does any more
  assert.notEqual(toRow(call({ created_at: '2026-07-15 15:00:00' })).created_at, '2026-07-15T12:00:00.000Z');
});

test('the 14.10.2026 test call: stamped 06:59 UTC, stored as that instant, shown as 09:59 Riga', async () => {
  const row = toRow(call({ created_at: '2026-10-14 06:59:35' }));
  assert.equal(row.created_at, '2026-10-14T06:59:35.000Z');
  assert.equal(toRigaStamp(row.created_at).slice(11, 16), '09:59');
  // and a 2-minute window built at 07:00 UTC asks TeleGroup for 06:58 to 07:00, UTC wall-clock
  const u = new URL(buildRequest({ env: ENV, minutes: 2, now: new Date('2026-10-14T07:00:00Z') }).url);
  assert.equal(u.searchParams.get('dateFrom'), '2026-10-14 06:58:00');
  assert.equal(u.searchParams.get('dateTo'), '2026-10-14 07:00:00');
});

// ======================================== 12-14. failure, secrets, logging ===

test('12. a PBX failure is handled safely', async () => {
  await assert.rejects(
    fetchCalls({ env: ENV, fetchImpl: async () => ({ ok: false, status: 500, text: async () => '' }) }),
    /PBX returned 500/);
  await assert.rejects(
    fetchCalls({ env: ENV, fetchImpl: async () => { throw new Error('socket hang up'); } }),
    /PBX request failed/);
  await assert.rejects(
    fetchCalls({ env: ENV, fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad'); } }) }),
    /not JSON/);
  await assert.rejects(
    fetchCalls({ env: ENV, fetchImpl: okFetch({ message: 'no token' }) }),
    /not a list of calls/);
});

test('12b (16.11.2026). a network failure says its real reason - code and address - and never the token', async () => {
  const refused = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 193.110.8.106:443'),
    { code: 'ECONNREFUSED', address: '193.110.8.106', port: 443 }) });
  await assert.rejects(fetchCalls({ env: ENV, fetchImpl: async () => { throw refused; } }),
    (err) => { assert.equal(err.message, 'PBX request failed: fetch failed (ECONNREFUSED 193.110.8.106:443)'); return true; });
  const timeout = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) });
  await assert.rejects(fetchCalls({ env: ENV, fetchImpl: async () => { throw timeout; } }), /fetch failed \(UND_ERR_CONNECT_TIMEOUT\)$/);
  const many = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new AggregateError([
    Object.assign(new Error('a'), { code: 'ETIMEDOUT', address: '193.110.8.106', port: 443 }),
    Object.assign(new Error('b'), { code: 'ENETUNREACH', address: '2001:db8::1', port: 443 })]), { code: 'ETIMEDOUT' }) });
  await assert.rejects(fetchCalls({ env: ENV, fetchImpl: async () => { throw many; } }),
    /\(ETIMEDOUT 193\.110\.8\.106:443; ENETUNREACH 2001:db8::1:443\)$/);
  const leaky = Object.assign(new TypeError('fetch failed'), { cause: new Error(`bad url ?token=${FAKE_TOKEN}`) });
  await assert.rejects(fetchCalls({ env: ENV, fetchImpl: async () => { throw leaky; } }),
    (err) => { assert.ok(!err.message.includes(FAKE_TOKEN), 'the token never reaches the message'); return true; });
  assert.equal(networkReason(new Error('plain')), '', 'no cause, nothing added');
});

test('13. a missing PBX_API_TOKEN fails clearly and names only the variable', async () => {
  assert.throws(() => buildRequest({ env: {} }), (err) => {
    assert.match(err.message, /Missing required environment variable PBX_API_TOKEN/);
    assert.ok(!err.message.includes(FAKE_TOKEN));
    return true;
  });
  assert.throws(() => requiredEnv('ANYTHING', {}), /Missing required environment variable ANYTHING/);
});

test('14. no secret reaches a log, an error or a returned value', async () => {
  // the redactor removes the token by value AND any token= in a url
  assert.equal(redact(`x ${FAKE_TOKEN} y`, FAKE_TOKEN), 'x [redacted] y');
  assert.match(redact('https://p/?token=abc123&dateFrom=x'), /token=\[redacted\]/);
  assert.ok(!redact('https://p/?token=abc123').includes('abc123'));

  // the request the poller offers for logging never carries it
  const req = buildRequest({ env: ENV, now: new Date('2026-09-23T11:05:00Z') });
  assert.ok(req.url.includes(FAKE_TOKEN), 'the real request does carry it, in the query string');
  assert.ok(!req.safeUrl.includes(FAKE_TOKEN), 'the loggable one does not');
  assert.match(req.safeUrl, /token=\[redacted\]/);

  // an upstream error that quotes the url back at us is still safe
  await assert.rejects(
    fetchCalls({ env: ENV, fetchImpl: async () => ({ ok: false, status: 503, text: async () => `bad url ?token=${FAKE_TOKEN}` }) }),
    (err) => {
      assert.ok(!err.message.includes(FAKE_TOKEN), 'the token leaked into an error');
      return true;
    });

  // and a successful fetch hands back only the redacted url as loggable
  const result = await fetchCalls({
    env: ENV, now: new Date('2026-09-23T11:05:00Z'),
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => [call()], text: async () => '[]' }),
  });
  assert.ok(!result.safeUrl.includes(FAKE_TOKEN));
});

test('no real-looking secret is committed in any source file', async () => {
  // The needle is assembled at runtime, so this test cannot match its own source
  // and report itself as a leak - which is exactly what a naive version did.
  const NAME = ['PBX', 'API', 'TOKEN'].join('_');
  const assigned = new RegExp(NAME + String.raw`\s*[:=]\s*["'][^"']{12,}["']`);
  const anyLongSecret = /(?:token|secret|service_key)["']?\s*[:=]\s*["'][A-Za-z0-9._-]{24,}["']/i;

  for (const rel of ['lib/pbx.js', 'lib/riga.js', 'lib/sis.js', 'src/sync.js', 'api/cron/pbx-calls.js',
    'api/cron/sis-sync.js', 'vercel.json', '.env.example']) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(!assigned.test(text), rel + ' assigns a literal value to ' + NAME);
    assert.ok(!anyLongSecret.test(text), rel + ' looks like it holds a secret');
  }
  // the test file itself may only carry a token that is obviously not real
  assert.match(FAKE_TOKEN, /test|fake|not-a-real/i, 'the test token must announce itself as fake');
});

// =============================================== 15. the cron authorisation ==

test('15. the cron route refuses a missing or wrong secret', async () => {
  assert.equal(authoriseCron(`Bearer ${ENV.CRON_SECRET}`, ENV).ok, true);
  assert.equal(authoriseCron(undefined, ENV).ok, false);
  assert.equal(authoriseCron('', ENV).ok, false);
  assert.equal(authoriseCron('Bearer wrong-secret-x', ENV).ok, false);
  assert.equal(authoriseCron(ENV.CRON_SECRET, ENV).ok, false, 'the Bearer prefix is required');
  assert.equal(authoriseCron(`Bearer ${ENV.CRON_SECRET}x`, ENV).ok, false);
  assert.equal(authoriseCron(`bearer ${ENV.CRON_SECRET}`, ENV).ok, false);
});

test('a missing CRON_SECRET closes the route rather than opening it', async () => {
  const r = authoriseCron('Bearer anything', {});
  assert.equal(r.ok, false);
  assert.equal(r.status, 500);
  assert.match(r.error, /Missing required environment variable CRON_SECRET/);
});

test('a refusal says Unauthorized and nothing about the secret', async () => {
  const r = authoriseCron('Bearer nope', ENV);
  assert.equal(r.status, 401);
  assert.equal(r.error, 'Unauthorized');
  assert.ok(!r.error.includes(ENV.CRON_SECRET));
});

test('the request goes to the documented endpoint, with the token as a query parameter', async () => {
  const req = buildRequest({ env: ENV, now: new Date('2026-09-23T11:05:00Z') });   // 14:05 Riga
  const u = new URL(req.url);
  assert.equal(u.origin + u.pathname, PBX_URL);
  assert.equal(u.searchParams.get('token'), FAKE_TOKEN, 'query param, because headers are refused by this API');
  // UTC wall-clock, because TeleGroup speaks UTC (14.10.2026), not the Riga 13:50-14:05
  assert.equal(u.searchParams.get('dateFrom'), '2026-09-23 10:50:00');
  assert.equal(u.searchParams.get('dateTo'), '2026-09-23 11:05:00');
  // and in winter too: no offset either way
  const w = new URL(buildRequest({ env: ENV, now: new Date('2026-01-15T12:00:00Z') }).url);
  assert.equal(w.searchParams.get('dateTo'), '2026-01-15 12:00:00');
});

test('the window asked for is short, because a wide one makes the API fail', async () => {
  assert.equal(WINDOW_MINUTES, 15);
  assert.ok(WINDOW_MINUTES <= 60, 'never ask this API for months or years');
});

// ================================================== the cron wiring itself ===

// THE CRONS ARE DECLARED, 28.09.2026: Ritvars decided the project moves to Vercel Pro,
// which runs a cron every five minutes. On Hobby this vercel.json fails the deploy, so
// this branch deploys only after the upgrade. Both targets are their own functions and
// need src/ and config/ bundled, because they open the CRM's database themselves.
// 29.09.2026: the CRM is on Vercel Hobby, which refuses a deployment whose cron runs more often than
// once a day, so the */5 schedule waits for Vercel Pro (docs/PBX_SIS_SYNC.md). The SIS runs once a day
// until then; the phone runs at 05:15 UTC (08:15 Riga in summer) and catches up the whole day.
test('both poller routes exist and bundle what they need; the schedule waits for Vercel Pro', async () => {
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  // Q91 (13.10.2026): the project is in a Pro team; the email pull runs every 10 minutes in the working day (29.10.2026), the only */10 cron
  // + the Grand Opening deadline reminders (patch 152, 16.11.2026), every 10 minutes 08:00-17:50 Riga
  assert.deepEqual((vercel.crons || []).filter((c) => /\*\/10/.test(c.schedule)).map((c) => c.path), ['/api/cron/gmail-poll', '/api/cron/go-reminders', '/api/cron/agent-drafts']);   // + Agent step 3 drafts (17.12.2026)
  // once a day is what Hobby allows (08:00 Riga); it also gives the Vercel Cron Jobs page a Run button that
  // sends CRON_SECRET itself, so a run by hand never needs the secret typed anywhere
  assert.deepEqual(vercel.crons, [{ path: '/api/cron/sis-sync', schedule: '0 5 * * *' },
    { path: '/api/cron/sis-poll', schedule: '*/5 * * * *' },   // Agent step 2 (17.12.2026): the SIS's changes, light run, every 5 minutes
    { path: '/api/cron/pbx-calls', schedule: '* 5-15 * * *' },     // Q92 every minute; 08:00-17:00 Latvian time only (29.10.2026)
    { path: '/api/cron/gmail-poll', schedule: '*/10 5-15 * * *' },   // C3, 30.09.2026; every 10 minutes, 08:00-17:00 Latvian time (29.10.2026)
    // patch 182 (24.11.2026): training@ only, out of hours, only while it is catching up (test/tc_mail_catchup_hours_2026_11_24)
    { path: '/api/cron/tc-mail-catchup', schedule: '5,15,25,35,45,55 * * * *' },
    { path: '/api/cron/lead-answers', schedule: '45 5 * * *' },   // C2 + C7, 30.09.2026
    { path: '/api/cron/sheet-pull', schedule: '0 * * * *' },     // Q89: the admissions sheet, every hour (Pro team since 13.10.2026)
    { path: '/api/cron/go-reminders', schedule: '*/10 6-15 * * *' },   // patch 152: the two deadline reminders
    { path: '/api/cron/egress-report', schedule: '30 6 * * *' },   // patch 214: the database traffic alarm, once a day
    { path: '/api/cron/agent-drafts', schedule: '*/10 5-15 * * *' },   // Agent step 3 (17.12.2026): drafts by themselves, 07-17 Riga in winter
    { path: '/api/cron/agent-weekly', schedule: '0 6 * * 1' }]);   // Agent phase 1 (15.12.2026): the analyst, Mondays 08:00 Riga
  for (const f of ['pbx-calls.js', 'sis-sync.js', 'gmail-poll.js']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'api', 'cron', f)), f + ' must exist');
  }
  assert.match(CRONFN(vercel).includeFiles, /config/);
  assert.match(CRONFN(vercel).includeFiles, /lib/);
});

test('calls are stored in the CRM database, not in a separate REST table', async () => {
  assert.ok(!fs.existsSync(path.join(ROOT, 'sql', '001_pbx_incoming_calls.sql')), 'the old destination is gone');
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'pbx.js'), 'utf8');
  assert.ok(!/rest\/v1|SUPABASE_/.test(src), 'lib/pbx.js no longer writes anywhere');
});

test('the env example names every variable and gives none of them a value', async () => {
  const env = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  for (const name of ['PBX_API_TOKEN', 'SIS_API_TOKEN', 'CRON_SECRET']) {
    assert.match(env, new RegExp('^' + name + '=\\s*$', 'm'), name + ' must be named and empty');
  }
});

// The cron routes behind a REAL Node server. Vercel hands these functions Node's own
// response, without Express's res.status()/res.json(); both routes crashed on every
// request in production with "res.status is not a function" (28.09.2026), while the
// tests passed on a fake response that had those methods. This one has no helpers.
test('both cron routes answer through a plain Node response, and refuse without the secret', async (t) => {
  const http = await import('node:http');
  const old = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'test-cron-secret-not-real';
  t.after(() => { if (old === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = old; });
  for (const rel of ['../api/cron/pbx-calls.js', '../api/cron/sis-sync.js', '../api/cron/gmail-poll.js']) {
    const { default: handler } = await import(rel);
    const server = http.createServer((req, res) => { handler(req, res); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const quick = { signal: AbortSignal.timeout(5000) };   // a crashed handler never answers
      const none = await fetch(base, quick);
      assert.equal(none.status, 401, rel + ' without a secret');
      assert.match(none.headers.get('content-type'), /application\/json/);
      assert.deepEqual(await none.json(), { error: 'Unauthorized' });
      const wrong = await fetch(base, { ...quick, headers: { authorization: 'Bearer wrong-secret-x' } });
      assert.equal(wrong.status, 401, rel + ' with a wrong secret');
      const put = await fetch(base, { ...quick, method: 'PUT' });
      assert.equal(put.status, 405, rel + ' refuses other methods');
    } finally { server.close(); }
  }
});
