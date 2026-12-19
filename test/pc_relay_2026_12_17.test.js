// THE OFFICE PC RELAY (HIS PICK 17.12.2026): a PC in Latvia reads the phone system's call list and posts it to
// /api/inbound/pbx-relay with its own secret; Intake stores it as its pull does, the bookmark moves on, the pull's outage
// ends, and the phone watch says the list is being read.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { relayCalls, relayStart, pbxRouteQueue, relayTokenHandout } from '../src/sync.js';
import { phoneWatch } from '../src/phonewatch.js';
import { run, stamp, redact, readEnv } from '../tools/pc-relay/pbx-relay.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NOW = new Date('2026-12-17T12:00:00Z');
const call = (id, at, over = {}) => ({ uniqueid: id, created_at: at, destination: 'incoming', queue: '1001*Q-ADMISSION', caller_num: '+37061234567',
  state: 'ANSWER', operator_name: 'Admission', duration: '90', duration_talk: '70', destination_num: '202', ...over });
const st = (db, n) => db.prepare('SELECT value, detail FROM sync_state WHERE name = ?').get(n);
const quiet = async (fn) => { const o = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = o; } };

test('a relayed piece is stored as the pull stores it; direct calls on a college extension too; another division never', async () => {
  const db = await openDb(':memory:');
  const r = await quiet(() => relayCalls(db, { from: '2026-12-17T09:00:00Z', to: '2026-12-17T11:00:00Z', now: NOW, env: { CHANNEL_MODE_PHONE: 'live' }, calls: [
    call('c.1', '2026-12-17 09:10:00'),
    call('c.2', '2026-12-17 09:20:00', { queue: '', destination_num: '206', operator_name: 'Student communication' }),
    call('c.3', '2026-12-17 09:30:00', { queue: '1001*Q-NOVIKONTAS', destination_num: '202' }),
    call('c.4', '2026-12-17 09:40:00', { queue: '1001*Q-NOV_ENER_LV', destination_num: '23111114' }),
    call('c.5', '2026-12-17 09:50:00', { destination: 'outgoing' }),
  ] }));
  assert.equal(r.ok, true);
  assert.equal(r.kept, 3);
  const q = async (id) => (await db.prepare('SELECT queue FROM pbx_calls WHERE uniqueid = ?').get(id) || {}).queue;
  assert.equal(await q('c.1'), '1001*Q-ADMISSION');
  assert.equal(await q('c.2'), '1001*Q-COORDINATORS');
  assert.equal(await q('c.3'), '1001*Q-ADMISSION');
  assert.equal(await q('c.4'), undefined);
  assert.equal((await st(db, 'pbx_until')).value, '2026-12-17T11:00:00.000Z');
  assert.ok(await st(db, 'pbx_relay'));
  assert.equal(pbxRouteQueue({ queue: '1001*Q-NOVIKONTAS_LT', destination_num: '202' }), null);
});

test('the first relay ends the pull\'s outage (calls inside it are history only); a later Vercel failure never makes a new window', async () => {
  const db = await openDb(':memory:');
  await db.prepare("INSERT INTO sync_state (name, value, ran_at) VALUES ('pbx_down_since', '2026-11-13T07:46:41.573Z', '2026-12-17T06:47:41Z')").run();
  const start = await relayStart(db, { now: NOW, backfillFrom: null });
  assert.equal(start.from, '2026-11-13T07:44:41.573Z', 'from where the last good pull ended');
  await quiet(() => relayCalls(db, { from: '2026-11-13T07:44:41Z', to: '2026-11-13T09:44:41Z', now: NOW, env: { CHANNEL_MODE_PHONE: 'live' }, calls: [] }));
  assert.equal(await st(db, 'pbx_down_since'), undefined);
  assert.match((await st(db, 'pbx_outage')).value, /^2026-11-13T07:46:41\.573Z\|2026-12-17T12:00:00/);
  assert.match((await st(db, 'pbx_outage')).detail, /office PC relay/);
  // the Vercel pull fails behind a working relay: its down mark is newer than the relay, so it is removed, no new window
  await db.prepare("INSERT INTO sync_state (name, value, ran_at) VALUES ('pbx_down_since', '2026-12-17T11:59:00Z', '2026-12-17T12:10:00Z')").run();
  await quiet(() => relayCalls(db, { from: '2026-11-13T09:44:41Z', to: '2026-11-13T11:44:41Z', now: new Date('2026-12-17T14:00:00Z'), env: { CHANNEL_MODE_PHONE: 'live' }, calls: [] }));
  assert.match((await st(db, 'pbx_outage')).value, /^2026-11-13T07:46:41\.573Z\|2026-12-17T12:00:00/, 'the window is kept');
  // the race seen live 18.12: a pull that started before a relay post notes its failure with an OLDER time, during the
  // catch-up (bookmark days old). Still no window: once a relay has run, a down mark never makes one.
  await db.prepare("INSERT INTO sync_state (name, value, ran_at) VALUES ('pbx_down_since', '2026-12-10T01:44:41Z', '2026-12-17T13:59:00Z')").run();
  await quiet(() => relayCalls(db, { from: '2026-11-13T11:44:41Z', to: '2026-11-13T13:44:41Z', now: new Date('2026-12-17T14:05:00Z'), env: { CHANNEL_MODE_PHONE: 'live' }, calls: [] }));
  assert.match((await st(db, 'pbx_outage')).value, /^2026-11-13T07:46:41\.573Z\|/, 'no false window');
  assert.equal(await st(db, 'pbx_down_since'), undefined);
});

test('bad pieces are refused: not a list, too many, to in the future, from after to', async () => {
  const db = await openDb(':memory:');
  const env = { CHANNEL_MODE_PHONE: 'live' };
  assert.equal((await relayCalls(db, { calls: 'x', from: '2026-12-17T09:00:00Z', to: '2026-12-17T10:00:00Z', now: NOW, env })).status, 400);
  assert.equal((await relayCalls(db, { calls: Array(5001).fill({}), from: '2026-12-17T09:00:00Z', to: '2026-12-17T10:00:00Z', now: NOW, env })).status, 413);
  assert.equal((await relayCalls(db, { calls: [], from: '2026-12-17T09:00:00Z', to: '2026-12-18T10:00:00Z', now: NOW, env })).status, 400);
  assert.equal((await relayCalls(db, { calls: [], from: '2026-12-17T11:00:00Z', to: '2026-12-17T10:00:00Z', now: NOW, env })).status, 400);
});

test('the phone watch: a relay in the last 30 minutes means the list is being read, whatever the Vercel pull says', async () => {
  const db = await openDb(':memory:');
  await db.prepare("INSERT INTO sync_state (name, value, ran_at) VALUES ('pbx_down_since', '2026-12-17T11:00:00Z', '2026-12-17T11:50:00Z')").run();
  await db.prepare("INSERT INTO sync_state (name, value, ran_at) VALUES ('pbx_relay', '2026-12-17T11:45:00Z', '2026-12-17T11:45:00Z')").run();
  const w = await phoneWatch(db, { now: NOW });
  assert.equal(w.pull.down, false);
  assert.equal(w.pull.relayFresh, true);
  assert.equal((await phoneWatch(db, { now: new Date('2026-12-17T12:30:00Z') })).pull.down, true, 'the relay stopped: down again');
});

// ------------------------------------------------------------------- the route --
const SECRET = crypto.randomBytes(24).toString('hex');
const TOKEN = 'pbxtok-' + crypto.randomBytes(12).toString('hex');
function startServer(env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], { env: { ...process.env,
      PORT: '0', CRM_DB: ':memory:', DATASET: 'empty', CRM_AUTH: '1', CRM_SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
      CRM_INSECURE_COOKIE: '1', CRM_PUBLIC: '', DATABASE_URL: '', DATABASE_URL_UNPOOLED: '', CRM_DB_DATABASE_URL_UNPOOLED: '',
      APP_ORIGIN: '', CHANNEL_MODE_PHONE: 'live', PBX_RELAY_SECRET: SECRET, PBX_API_TOKEN: TOKEN, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const look = (d) => { out += d; const m = out.match(/http:\/\/localhost:(\d+)/); if (m) resolve({ child, base: `http://127.0.0.1:${m[1]}`, log: () => out }); };
    child.stdout.on('data', look); child.stderr.on('data', look);
    child.on('exit', () => reject(new Error(out)));
  });
}

test('the route: its own secret as a bearer token; wrong or missing = 401; no secret configured = 503; the secret is never logged', async (t) => {
  const s = await startServer();
  t.after(() => s.child.kill());
  const go = (auth, method = 'GET', body) => fetch(s.base + '/api/inbound/pbx-relay', { method, headers: { ...(auth ? { authorization: auth } : {}), 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  assert.equal((await go(null)).status, 401);
  assert.equal((await go('Bearer wrong')).status, 401);
  const g = await go('Bearer ' + SECRET);
  assert.equal(g.status, 200);
  assert.ok(g.body.from && g.body.to);
  const p = await go('Bearer ' + SECRET, 'POST', { from: new Date(Date.now() - 3600000).toISOString(), to: new Date().toISOString(), calls: [] });
  assert.equal(p.status, 200);
  assert.ok(!s.log().includes(SECRET));
  const tok = (auth, method = 'POST') => fetch(s.base + '/api/inbound/pbx-relay/token', { method, headers: auth ? { authorization: auth } : {} });
  assert.equal((await tok('Bearer wrong')).status, 401);
  assert.equal((await tok('Bearer ' + SECRET, 'GET')).status, 405);
  const t1 = await tok('Bearer ' + SECRET);
  assert.equal(t1.status, 200);
  assert.equal(t1.headers.get('cache-control'), 'no-store');
  assert.equal((await t1.json()).token, TOKEN);
  assert.equal((await tok('Bearer ' + SECRET)).status, 429, 'one answer per 10 minutes');
  assert.ok(!s.log().includes(TOKEN), 'the token is never logged');
  assert.match(s.log(), /"pbx_relay_token":"handed out"/);
  const closed = await startServer({ PBX_RELAY_SECRET: '' });
  t.after(() => closed.child.kill());
  const r = await fetch(closed.base + '/api/inbound/pbx-relay', { headers: { authorization: 'Bearer ' + SECRET } });
  assert.equal(r.status, 503, 'fails closed');
});

// ------------------------------------------------------------------ the script --
test('the PC script: asks where to start, reads 15-minute pieces, posts 2 hours at a time, then the last hour again; never logs a secret', async () => {
  const seen = [], posted = []; let tokenAsks = 0;
  const t0 = Date.parse('2026-12-17T08:00:00Z');
  const fake = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.hostname === 'novikontas.tg.lv') { seen.push([u.searchParams.get('dateFrom'), u.searchParams.get('dateTo')]); return { ok: true, json: async () => [] }; }
    if (u.pathname === '/api/inbound/pbx-relay/token') { tokenAsks++; return { ok: true, json: async () => ({ token: 'tok-xyz' }) }; }
    if (opts.method === 'GET') return { ok: true, json: async () => ({ from: new Date(t0).toISOString() }) };
    const b = JSON.parse(opts.body); posted.push(b);
    return { ok: true, json: async () => ({ ok: true, fetched: b.calls.length, kept: 0 }) };
  };
  const lines = [];
  const out = await run({ env: { PBX_RELAY_SECRET: 'sec-abc', INTAKE_URL: 'https://intake.example' }, now: () => t0 + 3 * 3600000, fetchImpl: fake, log: (l) => lines.push(l) });
  assert.equal(tokenAsks, 1, 'the token is asked for once per run');
  assert.equal(seen[0][0], '2026-12-17 08:00:00');
  assert.equal(seen[0][1], '2026-12-17 08:15:00');
  assert.equal(posted.length, 3, '2 h + 1 h + the last hour again');
  assert.equal(posted[0].to, '2026-12-17T10:00:00.000Z');
  assert.equal(out.caughtUp, true);
  assert.ok(!JSON.stringify(lines).includes('tok-xyz') && !JSON.stringify(lines).includes('sec-abc'));
  assert.equal(redact('https://x/?token=tok-xyz&a=1 sec-abc', ['sec-abc']), 'https://x/?token=[redacted]&a=1 [redacted]');
  assert.equal(stamp(Date.parse('2026-12-17T08:05:09Z')), '2026-12-17 08:05:09');
  assert.deepEqual(readEnv('no-such-file'), {});
  await assert.rejects(run({ env: {}, fetchImpl: fake }), /Missing PBX_RELAY_SECRET/);
});

test('the token handout: one answer per 10 minutes, claimed by one write; the row keeps the time, never the value; no token = 503', async () => {
  const db = await openDb(':memory:');
  const env = { PBX_API_TOKEN: 'tok-secret-value' };
  const a = await relayTokenHandout(db, { now: NOW, env });
  assert.equal(a.ok, true); assert.equal(a.token, 'tok-secret-value');
  assert.equal((await relayTokenHandout(db, { now: new Date(NOW.getTime() + 9 * 60000), env })).status, 429);
  assert.equal((await relayTokenHandout(db, { now: new Date(NOW.getTime() + 10 * 60000), env })).ok, true);
  const row = await st(db, 'pbx_relay_token');
  assert.ok(!JSON.stringify(row).includes('tok-secret-value'));
  assert.equal((await relayTokenHandout(db, { now: NOW, env: {} })).status, 503);
});

// 18.12.2026: a run stopped half-way (the PC shut down) wrote nothing to relay.log. Now: a progress line every 25 posts,
// every call has a time limit, and at the run's budget it sends what it read and stops cleanly with its line.
import { PROGRESS_EVERY, RUN_BUDGET_MS } from '../tools/pc-relay/pbx-relay.mjs';
test('the PC script: a progress line every 25 posts; at the budget it posts what it read and ends with its line', async () => {
  const t0 = Date.parse('2026-10-25T00:00:00Z');
  let clock = t0 + 60 * 86400000;           // "now" is 60 days later: a long back-fill
  const startedAt = clock;
  const posted = [];
  const fake = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.pathname === '/api/inbound/pbx-relay/token') return { ok: true, json: async () => ({ token: 't' }) };
    if (u.hostname === 'novikontas.tg.lv') { clock += 1000; return { ok: true, json: async () => [] }; }   // each list read takes 1 s
    if (opts.method === 'GET') return { ok: true, json: async () => ({ from: new Date(t0).toISOString() }) };
    const b = JSON.parse(opts.body); posted.push(b); return { ok: true, json: async () => ({ ok: true, fetched: 0, kept: 0 }) };
  };
  const lines = [];
  const out = await run({ env: { PBX_RELAY_SECRET: 's', INTAKE_URL: 'https://intake.example' }, now: () => clock, fetchImpl: fake, log: (l) => lines.push(l) });
  const progress = lines.filter((l) => l.progress);
  assert.equal(progress.length, Math.floor(posted.length / PROGRESS_EVERY));
  assert.ok(progress.length >= 2);
  assert.equal(out.caughtUp, false, 'out of time before the end');
  assert.ok(clock - startedAt <= RUN_BUDGET_MS + 2000, 'stops within one list read of the budget');
  const lastPost = posted[posted.length - 1];
  assert.equal(out.reached, lastPost.to, 'the line says exactly where the last post ended');
  assert.ok(Date.parse(lastPost.to) - Date.parse(lastPost.from) < 2 * 3600000, 'the last post is cut short at the budget, not lost');
});
