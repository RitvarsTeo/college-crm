// THE OFFICE PC RELAY (HIS PICK 17.12.2026). Vercel cannot reach the phone system's call list since 13.11 (connection
// timeout); a PC in Latvia can. Windows Task Scheduler runs this every 15 minutes in working hours. It asks Intake where
// to start, reads the call list in 15-minute pieces (the API refuses wide windows), and posts each piece to Intake, which
// stores the calls exactly as its own pull does (src/sync.js relayCalls). It also re-reads the last hour once, because a
// call is listed only when it ends but stamped when it started.
//
// Needs, in .env.local next to this file (never in git, never printed):
//   PBX_API_TOKEN      the phone system's call list token
//   PBX_RELAY_SECRET   the relay's own secret, the same value as in Intake's Vercel settings
//   INTAKE_URL         https://intake.novikontas.org (no secret)
// Node 18 or newer, nothing to install. Writes one line per run to relay.log next to this file; never a number, a name,
// the token or the secret.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PBX_URL = 'https://novikontas.tg.lv/api/crm/pbx/calls/list/';
export const PIECE_MINUTES = 15;
export const RECENT_MINUTES = 60;
export const RUN_BUDGET_MS = 10 * 60 * 1000;   // one run stops after 10 minutes; the next one carries on
export const PIECES_PER_POST = 8;              // 2 hours of calls per post

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function readEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

// the call list speaks UTC wall-clock: 'YYYY-MM-DD HH:MM:SS'
export const stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

export function redact(text, secrets) {
  let s = String(text ?? '');
  for (const v of secrets) if (v) s = s.split(v).join('[redacted]');
  return s.replace(/([?&]token=)[^&\s]*/gi, '$1[redacted]');
}

export async function readList(fromMs, toMs, { token, fetchImpl = fetch }) {
  const url = new URL(PBX_URL);
  url.searchParams.set('token', token);
  url.searchParams.set('dateFrom', stamp(fromMs));
  url.searchParams.set('dateTo', stamp(toMs));
  const res = await fetchImpl(url.toString(), { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`call list answered ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error('call list answered something that is not a list');
  return data;
}

async function intake(env, method, body, fetchImpl) {
  const res = await fetchImpl(new URL('/api/inbound/pbx-relay', env.INTAKE_URL).toString(), {
    method, headers: { authorization: `Bearer ${env.PBX_RELAY_SECRET}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Intake answered ${res.status}: ${String(json.error || '').slice(0, 120)}`);
  return json;
}

export async function run({ env, now = () => Date.now(), fetchImpl = fetch, log = () => {} }) {
  for (const k of ['PBX_API_TOKEN', 'PBX_RELAY_SECRET', 'INTAKE_URL']) if (!env[k]) throw new Error(`Missing ${k} in .env.local`);
  const started = now();
  const start = await intake(env, 'GET', null, fetchImpl);
  let from = Date.parse(start.from);
  const end = now();
  let posts = 0, fetched = 0, kept = 0;
  while (from < end && now() - started < RUN_BUDGET_MS) {
    const to = Math.min(from + PIECES_PER_POST * PIECE_MINUTES * 60000, end);
    const calls = [];
    for (let a = from; a < to; a += PIECE_MINUTES * 60000) calls.push(...await readList(a, Math.min(a + PIECE_MINUTES * 60000, to), { token: env.PBX_API_TOKEN, fetchImpl }));
    const r = await intake(env, 'POST', { from: new Date(from).toISOString(), to: new Date(to).toISOString(), calls }, fetchImpl);
    posts++; fetched += r.fetched || 0; kept += r.kept || 0;
    from = to;
  }
  // the last hour once more: long calls appear only when they end
  if (from >= end) {
    const a = end - RECENT_MINUTES * 60000;
    const calls = await readList(a, end, { token: env.PBX_API_TOKEN, fetchImpl });
    const r = await intake(env, 'POST', { from: new Date(a).toISOString(), to: new Date(end).toISOString(), calls }, fetchImpl);
    posts++; fetched += r.fetched || 0; kept += r.kept || 0;
  }
  const line = { at: new Date(end).toISOString(), from: start.from, reached: new Date(from).toISOString(), posts, fetched, kept, caughtUp: from >= end };
  log(line);
  return line;
}

// run as a script
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = { ...readEnv(path.join(HERE, '.env.local')) };
  // --check: one read-only call for the last 15 minutes, prints only whether it answered and how many calls (nothing sent)
  if (process.argv.includes('--check')) {
    const t = Date.now();
    readList(t - PIECE_MINUTES * 60000, t, { token: env.PBX_API_TOKEN || '' })
      .then((list) => { console.log(`call list answered: ${list.length} calls in the last ${PIECE_MINUTES} minutes`); process.exit(0); },
        (err) => { const c = err && err.cause && (err.cause.code || err.cause.message); console.log(`call list did not answer: ${redact(err && err.message, [env.PBX_API_TOKEN])}${c ? ' (' + redact(c, [env.PBX_API_TOKEN]) + ')' : ''}`); process.exit(1); });
  } else {
  const logFile = path.join(HERE, 'relay.log');
  const write = (o) => fs.appendFileSync(logFile, JSON.stringify(o) + '\n');
  run({ env, log: write }).then(() => process.exit(0), (err) => {
    write({ at: new Date().toISOString(), error: redact(err && err.message, [env.PBX_API_TOKEN, env.PBX_RELAY_SECRET]).slice(0, 200) });
    process.exit(1);
  });
  }
}
