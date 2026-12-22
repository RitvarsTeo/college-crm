// SECURITY GUARDS (KB 08 P11, 07.10.2026). Not one finding: the four rules every LATER change must keep,
// written against fix/security-2026-10-07 (Aigars). The findings themselves are proved, once each, in
// test/security_2026_10_07.test.js; this file is the tripwire for what comes next.
//
//   (a) every route that answers WITHOUT a session is in ONE list below, with its proof;
//   (b) no inline handler builds JavaScript out of data;
//   (c) every demo, reset and simulator write refuses on the live copy;
//   (d) a hosted copy without sign-in does not start.
//
// A NEW OPEN ROUTE WITHOUT AN ENTRY HERE FAILS THIS SUITE, three ways: the source of openBeforeSignIn is
// pinned, every route under an open prefix must be named, and a running copy is asked every route it
// has, without a session, and must refuse all but the listed ones.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, start, startHosted, adminCookie, startWithAreas } from './security_helpers.js';
import { areaOfApi } from '../src/areas.js';
import { synthFiles } from './tc_fixtures.js';
import { verifyRequest, channelIds, channelDef, acceptsWebhook, isActiveChannel, handshake } from '../src/inbound.js';
import { authoriseCron } from '../lib/pbx.js';
import { requireConfigured } from '../src/auth.js';

const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const SERVER = read('src', 'server.js');

// ------------------------------------------------------------------------------------------ (a)
const OPEN_API = {
  '/api/auth/login': { proof: 'none needed: it refuses every request (410), password sign-in is off', answers: true },
  '/api/auth/google/start': { proof: 'starts Google sign-in; mints a signed state + nonce cookie', answers: true },
  '/api/auth/google/callback': { proof: "Google's code + the state and nonce this browser was given", answers: true },
  '/api/auth/gmail/connect': { proof: 'a signed, expiring gmail-invite flow token', answers: true },
  '/api/auth/tcmail/connect': { proof: 'a random one-time token kept only as SHA-256, 48 hours, spent by one successful connect as training@ (patch 169)', answers: true },
  '/api/auth/me': { proof: 'says only whether the caller is signed in', answers: true },
  '/api/auth/review-link': { proof: 'the Meta reviewer link: a 32-byte token kept only as SHA-256, expiring, switchable off, failed tries rate-limited (429 after 20 in 15 min); its cookie opens only the review area (src/reviewlink.js)', answers: true },
  '/api/auth/logout': { proof: "ends only the caller's own session", answers: true },
  '/api/intake/application': { proof: 'the SIS shared secret header', answers: false },
  '/api/inbound/phone-event': { proof: 'PHONE_EVENT_SECRET (?token=, constant time) AND the TeleGroup source address 193.110.8.106', answers: false },
  '/api/inbound/whatsapp-tc': { proof: 'WHATSAPP_FORWARD_SECRET (?token=, constant time) AND the TeleGroup source address 193.110.8.106', answers: false },
  '/api/inbound/pbx-relay/token': { proof: 'PBX_RELAY_SECRET as a bearer token (sha-256, timingSafeEqual); none configured = 503; POST only; one answer per 10 minutes (429); cache-control no-store; never logged (his pick 18.12.2026)', answers: false },
  '/api/inbound/pbx-relay': { proof: 'PBX_RELAY_SECRET as a bearer token (sha-256, timingSafeEqual); none configured = 503 (the office PC relay, his pick 17.12.2026)', answers: false },
};
// What each delivery mechanism proves. A channel may be open to deliveries only with one of these.
const INBOUND_PROOF = {
  shared_secret_header: 'a shared secret header, compared in constant time',
  meta_app_secret_signature: "Meta's X-Hub-Signature-256 over the raw body",
  linkedin_signature: "LinkedIn's signature over the raw body",
  tiktok_signature: "TikTok's signature over the raw body",
  secret_in_url: 'a secret in the address the provider was given, compared in constant time',
  per_partner_token: 'a token issued to one partner',
};
// A provider's address check that must answer a stranger (the provider will not save the address
// otherwise) and therefore WRITES NOTHING unless the request carries our secret (P11 rule 3).
const MUST_ANSWER = { 'GET /api/inbound/mailchimp': 'Mailchimp saves a webhook only after a 200; recorded only with ?s=<secret>' };
// Pages outside /api: the app shell and its files, holding no data; every call they make goes through
// the sign-in door. `/access` is the shared demo copy's password form.
// `/data-deletion` (27.11.2026, Meta App Review): STATIC text on how to ask for deletion; it reads nothing (src/datadeletion.js).
// `/s/` (15.12.2026, Agent phase 0 surveys): the survey answer page, the one page outside /api that reads and writes data
// without a session, so it carries its proof in OPEN_PAGE_PROOF and is pinned by (i) below.
const OPEN_PAGES = ['/', '/index.html', '/healthz', '/sw.js', '/manifest.webmanifest', '/favicon.ico',
  '/console', '/console/', '/access', '/assets/', '/data-deletion', '/s/'];
const OPEN_PAGE_PROOF = {
  '/s/': 'the survey token alone: 32 random bytes made when the invite is sent, kept only as SHA-256, one use, 30 days; a wrong, used or expired token gets the same page and writes nothing; the page shows no personal data (src/surveys.js)',
};

// ONE running copy (sign-in on) for the read-only checks, so this file adds as little load as it can:
// several suites start servers at once, and a slow start fails somebody else's test.
let shared = null;
const sharedServer = () => (shared ||= start({ DATASET: 'empty', CHANNEL_MODE_GOOGLE_FORM: 'live', CHANNEL_MODE_OPEN_DAY: 'live',
  GOOGLE_FORM_SECRET: 'configured-secret-1', OPEN_DAY_SECRET: 'configured-secret-2' }));
after(async () => { if (shared) (await shared).child.kill(); });

test('(a) the door function is pinned: a new open path must be added here, with its proof', () => {
  const at = SERVER.indexOf('function openBeforeSignIn(');
  const body = SERVER.slice(at, SERVER.indexOf('\n}\n', at));
  const opens = body.split('\n').map((l) => l.replace(/\/\/.*$/, '').trim()).filter((l) => /return true;/.test(l));
  assert.deepEqual(opens, [
    "if (pathname.startsWith('/api/auth/')) return true;",
    "if (pathname.startsWith('/api/cron/')) return true;",
    'if (inbound && channelDef(inbound[1]) && acceptsWebhook(inbound[1])) return true;',
    "if (pathname === '/api/intake/application') return true;",
    "if (pathname === '/api/inbound/phone-event') return true;",
    "if (pathname === '/api/inbound/pbx-relay') return true;",
    "if (pathname === '/api/inbound/pbx-relay/token') return true;",
    "if (pathname === '/api/inbound/whatsapp-tc') return true;",
  ], 'openBeforeSignIn changed: add the new door to OPEN_API with its proof, then update this list');
});

test('(a) every route under an open prefix is named in the list, and nothing named is stale', () => {
  const authRoutes = new Set([...SERVER.matchAll(/p === '(\/api\/auth\/[^']+)'/g)].map((m) => m[1]));
  const listed = Object.keys(OPEN_API).filter((k) => k.startsWith('/api/auth/'));
  assert.deepEqual([...authRoutes].sort(), listed.sort(), 'a route under /api/auth/ is open to everybody: list it with its proof');
  assert.ok(!/\/\^\\\/api\\\/auth\\\//.test(SERVER), 'no pattern-matched routes under /api/auth/ (each must be named)');
  for (const k of Object.keys(OPEN_API)) assert.ok(SERVER.includes(`'${k}'`), `${k} is listed but no longer exists`);
});

test('(a) every cron function demands CRON_SECRET before it does anything', () => {
  const files = fs.readdirSync(path.join(ROOT, 'api', 'cron')).filter((f) => f.endsWith('.js'));
  assert.ok(files.length > 0);
  for (const f of files) {
    const handler = read('api', 'cron', f).slice(read('api', 'cron', f).indexOf('export default'));
    assert.match(handler, /authoriseCron\(/, `${f} does not check CRON_SECRET`);
    assert.match(handler, /if \(!auth\.ok\)/, `${f} does not stop on a refused CRON_SECRET`);
  }
  assert.equal(authoriseCron('Bearer x', {}).ok, false, 'no CRON_SECRET configured refuses everything');
  assert.equal(authoriseCron('', { CRON_SECRET: 's3cret' }).ok, false);
  assert.equal(authoriseCron('Bearer wrong!', { CRON_SECRET: 's3cret' }).ok, false);
  assert.equal(authoriseCron('Bearer s3cret', { CRON_SECRET: 's3cret' }).ok, true);
});

test('(a) every channel open to deliveries is active, proves itself, and its verifier refuses an unproven request', () => {
  for (const id of channelIds()) {
    if (!acceptsWebhook(id)) continue;
    const def = channelDef(id);
    assert.ok(isActiveChannel(id), `${id} is ${def.lifecycle} but still open`);
    assert.ok(INBOUND_PROOF[def.auth], `${id} is open with "${def.auth}", which proves nothing listed: name its proof here`);
    const url = new URL(`http://localhost/api/inbound/${id}`);
    assert.equal(verifyRequest(id, { headers: {} }, { secret: 'a-configured-secret', rawBody: '{"x":1}', url }).ok, false,
      `${id}: a request with no proof was accepted`);
    assert.equal(verifyRequest(id, { headers: {} }, { secret: '', rawBody: '{}', url }).ok, false, `${id}: no secret configured must refuse`);
  }
});

test('(a) the address checks that must answer a stranger write nothing without our secret', () => {
  const env = { MAILCHIMP_WEBHOOK_SECRET: 'the-configured-secret' };
  const stranger = handshake('mailchimp', new URL('http://x/api/inbound/mailchimp'), env);
  assert.equal(stranger.status, 200);
  assert.equal(stranger.record, false, 'a GET from a stranger must not be recorded as "Mailchimp checked our URL"');
  assert.equal(handshake('mailchimp', new URL('http://x/api/inbound/mailchimp?s=the-configured-secret'), env).record, true);
  assert.equal(handshake('linkedin', new URL('http://x/api/inbound/linkedin?challengeCode=not-a-uuid'), { LINKEDIN_CLIENT_SECRET: 'k' }).ok, false);
  assert.deepEqual(Object.keys(MUST_ANSWER), ['GET /api/inbound/mailchimp']);
});

// The routes the server has, as paths that can be asked for: literals, and patterns with a sample.
function routePaths() {
  const out = new Set([...SERVER.matchAll(/p === '(\/api\/[^']+)'/g)].map((m) => m[1]));
  for (const m of SERVER.matchAll(/\/\^(\\\/api\\\/[^\s]*?)\$\/\.(?:test|exec)\(p\)/g)) {
    const sample = m[1].replace(/\\\//g, '/').replace(/\\\./g, '.').replace(/\[\^\/\]\+/g, 'x1').replace(/\\d\+/g, '1')
      .replace(/\[a-z_\]\+/g, 'website').replace(/\[a-z-\]\+/g, 'go-list').replace(/\(([^|()]*)\|[^)]*\)/g, '$1').replace(/[()]/g, '');
    assert.ok(!/[\\[\]*+?|{}^$]/.test(sample), `could not make a sample path for /^${m[1]}$/: teach routePaths()`);
    out.add(sample);
  }
  for (const id of channelIds()) { out.add(`/api/inbound/${id}`); out.add(`/api/inbound/${id}/simulate`); }
  out.add('/api/admin/channels/website');
  // the tutorial clips (24.11.2026), matched by clipOfPath: one of each half in every sweep
  out.add('/api/video/admissions.mp4'); out.add('/api/video/admissions.vtt');
  out.add('/api/tc/video/go-list.mp4'); out.add('/api/tc/video/training-centre.vtt');
  return [...out];
}
const openListed = (p) => Boolean(OPEN_API[p]) || (/^\/api\/inbound\/([a-z_]+)$/.test(p) && acceptsWebhook(p.split('/')[3]));

test('(a) a running copy, asked every route without a session, refuses all but the listed doors', async () => {
  const s = await sharedServer();
  const leaks = [];
  for (const p of routePaths()) {
    for (const method of ['GET', 'POST']) {
      const r = await fetch(s.base + p, { method, redirect: 'manual',
        headers: { origin: s.base, 'content-type': 'application/json', accept: 'application/json' }, ...(method === 'POST' ? { body: '{}' } : {}) });
      await r.arrayBuffer();
      if (r.status === 401 || r.status === 404) continue;
      if (openListed(p)) {
        if (MUST_ANSWER[`${method} ${p}`]) continue;
        if (!(OPEN_API[p] && OPEN_API[p].answers) && r.status >= 200 && r.status < 300) leaks.push(`${method} ${p} answered ${r.status} with no proof`);
        continue;
      }
      leaks.push(`${method} ${p} answered ${r.status} without a session and is not in OPEN_API`);
    }
  }
  assert.deepEqual(leaks, []);
});

test('(a) a channel that is not active has no door on a running copy', async () => {
  const s = await sharedServer();
  for (const id of channelIds().filter((c) => !isActiveChannel(c))) {
    const r = await fetch(`${s.base}/api/inbound/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"x"}' });
    await r.arrayBuffer();
    assert.ok([401, 404].includes(r.status), `${id} (${channelDef(id).lifecycle}) answered ${r.status}`);
  }
});

test('(a) the pages outside /api are only the app shell and its files', () => {
  const pages = new Set([...SERVER.matchAll(/p === '(\/(?!api\/)[^']*)'/g)].map((m) => m[1]));
  for (const m of SERVER.matchAll(/p\.startsWith\('(\/(?!api\/)[^']*)'\)/g)) pages.add(m[1]);
  assert.deepEqual([...pages].sort(), [...OPEN_PAGES].sort(), 'a new page outside /api: list it in OPEN_PAGES and say why it holds no data');
});

// ------------------------------------------------------------------------------------------ (b)
// Inside an on*="..." attribute every ${...} must be a JSON literal (esc(JSON.stringify(...)) or jsq),
// a Number(), or one of the values below, each read on 07.10.2026. A NEW one fails until it is made a
// literal or reviewed into this list with its reason.
const REVIEWED = new Map(Object.entries({
  // numbers, booleans, counts, years
  'r.id': 'database row id (number)', 'id': 'database row id (number)', 't.id': 'task id (number)', 'openTask.id': 'task id (number)',
  'taskId': 'task id (number)', 'item.taskId': 'task id (number)', 'i': 'loop index', 'y': 'a year (number)', 'items.length': 'a count',
  'p.notes.length': 'a count', 'done': 'boolean', 'more': 'boolean', 'out.year': 'a year (number)',
  "r.handledAt ? 'false' : 'true'": 'boolean literal', "MORE_FILTERS ? 'false' : 'true'": 'boolean literal',
  '\n        C_TERMINAL.includes((byId.get(t.person_id) || {}).status)': 'boolean',
  'on(c.id)': 'boolean', 'on(out.admLabel)': 'boolean', 'on(out.npLabel)': 'boolean',
  // fixed pieces of code the screen itself chose
  'pick': 'a function name from the screen', 'go': 'a call the screen itself wrote (the start page and Training Centre Home figures, 19.10.2026)', 'set': 'code from the screen', 'clear': 'code from the screen', 'toggle': 'code from the screen',
  // ids from the screen's own constants (columns, groups, filter keys), never from data
  'which': 'a fixed panel name', 'col': 'a board column id', 'g.id': 'a Today group id', 'c.id': 'an Inbox column id', 'k': 'a filter key',
  // person ids: made only by the server (newPersonId, crypto.randomUUID), never taken from input
  'r.person_id': 'server-made person id', 'r.personId': 'server-made person id', 't.person_id': 'server-made person id',
  'esc(pid)': 'server-made person id', 'esc(p.id)': 'server-made person id', 'esc(ts[0].person_id)': 'server-made person id',
  'esc(t.person_id)': 'server-made person id', 'esc(r.id)': 'server-made id', 'esc(m.id)': 'server-made person id',
  'esc(id)': 'a channel id from config/channels.json (console)', 'esc(s.id)': 'a scenario id from config (console)',
  // the classic view (?ui=classic), read 07.10.2026: the same kinds of value, quoted the old way
  'p.id': 'server-made person id', 'personId': 'server-made person id', 'item.person_id': 'server-made person id',
  'item.id': 'server-made id', 's.id': 'a scenario id from config', 'c.open': 'an app address built from a server-made id (todayCard)',
  'key': 'a fixed column key', 'v': 'a fixed history filter', 'p': "a theme name: 'light' | 'system' | 'dark'",
  'f.go': "a report figure key the server builds ('outcome|...')", 'f.k': 'a cohort key the server builds from a date',
  "TODAY_VIEW === 'table' ? 'card' : 'table'": 'a fixed view name',
}));

function handlerExprs(src) {
  const out = [];
  const re = /\son[a-z]+="/g; let m;
  while ((m = re.exec(src))) {
    let i = m.index + m[0].length;
    while (i < src.length && src[i] !== '"') {
      if (src[i] === '$' && src[i + 1] === '{') {
        let d = 1, j = i + 2;
        while (j < src.length && d) { if (src[j] === '{') d++; else if (src[j] === '}') d--; j++; }
        out.push({ expr: src.slice(i + 2, j - 1), line: src.slice(0, m.index).split('\n').length });
        i = j; continue;
      }
      i++;
    }
  }
  return out;
}
const literal = (e) => /^(jsq|Number)\(/.test(e) || /^esc\(JSON\.stringify\(/.test(e)
  || /^C_PEDIT === p\.id \? 'null' : `\$\{esc\(JSON\.stringify\(/.test(e);

test('(b) no inline handler builds JavaScript out of data', () => {
  for (const f of ['app.html', 'console.html']) {
    const bad = handlerExprs(read('src', f)).filter(({ expr }) => !literal(expr) && !REVIEWED.has(expr));
    assert.deepEqual(bad.map((b) => `${f}:${b.line} \${${b.expr.trim().slice(0, 60)}}`), [],
      'make it ${esc(JSON.stringify(String(x ?? \'\')))} or Number(...), or review it into REVIEWED with its reason');
  }
});

test('(b) a JSON literal keeps a hostile value one harmless string', () => {
  const src = read('src', 'app.html');
  const esc = new Function(`${src.match(/^const esc = .*$/m)[0]}; return esc;`)();
  const v = esc(JSON.stringify(String("'); alert(1)//\" onmouseover=x")));
  assert.ok(!v.includes('"') && !v.includes("'"), 'no raw quote survives into the attribute');
});

// ------------------------------------------------------------------------------------------ (c)
// The words that mark a reset, a demo or a simulator. Every POST route matching them must be a demo
// write (DEMO_WRITES / isDemoWrite in src/server.js) and answer 410 on the live copy, even to an admin.
const DANGER = /reset|wipe|demo|scenario|dataset|\/sim\/|simulate|console\/(mode|send|phone-event)|intake\/receive/;
// Matched by the words but reviewed 07.10.2026 as harmless: read-only lists, behind sign-in.
// /api/tc/go/demo and /api/tc/go/demo-access (05.11.2026): the Grand Opening demo page and its files, GET only, for five named
// accounts (src/godemo.js); they write nothing, and a POST to them falls through to 404.
const REVIEWED_READ_ONLY = new Set(['/api/console/scenarios', '/api/sim/providers', '/api/sim/events', '/api/sim/events/1', '/api/tc/go/demo', '/api/tc/go/demo-access']);

test('(c) on the live copy every reset, demo and simulator write answers 410, even to an admin', async (t) => {
  const s = await startHosted();
  t.after(() => s.child.kill());
  const cookie = adminCookie();
  const writes = routePaths().filter((p) => DANGER.test(p) && !REVIEWED_READ_ONLY.has(p));
  assert.ok(writes.length >= 10, 'the danger list found the demo writes');
  const open = [];
  for (const p of writes) {
    const r = await fetch(s.base + p, { method: 'POST', headers: { origin: s.base, 'content-type': 'application/json', cookie }, body: '{}' });
    await r.arrayBuffer();
    if (r.status !== 410) open.push(`POST ${p} answered ${r.status}`);
  }
  assert.deepEqual(open, [], 'add it to DEMO_WRITES in src/server.js, or review it into REVIEWED_READ_ONLY');
});

// ------------------------------------------------------------------------------------------ (d)
test('(d) a hosted copy without sign-in does not start (the boot itself: security_2026_10_07 C2)', () => {
  assert.equal(requireConfigured({ VERCEL: '1' }).ok, false);
  assert.equal(requireConfigured({ VERCEL: '1', CRM_AUTH: '0' }).ok, false);
  assert.match(SERVER, /requireConfigured\(/, 'server.js still asks it at boot');
});

// ------------------------------------------------------------------------------------------ (e)
// THE AREAS (19.10.2026). Intake holds two halves, Academy and Training Centre, and an account opens only the halves an
// admin gave it. The gate in src/server.js asks src/areas.js on EVERY /api/ request; this pins what it says and asks a
// running copy as each kind of account.
const AREAS_SRC = read('src', 'areas.js');
const SHARED_API = {
  "if (pathname.startsWith('/api/auth/')) return 'shared';": 'signing in and out, and who am I',
  "if (pathname === '/api/whoami') return 'shared';": 'says only who is asking',
  "if (pathname === '/api/feedback') return 'shared';": 'a bug report can come from either half',
  "if (pathname === '/api/feedback/waiting') return 'shared';": 'a count, and only for the feedback readers',
  "if (pathname.startsWith('/api/help/')) return 'shared';": 'the Help center open counts, a number per question',
  "if (pathname === '/api/admin/access') return 'shared';": 'People and access: the admin ROLE is checked in the route',
};
const TC_API = [
  "if (pathname === '/api/tc' || pathname.startsWith('/api/tc/')) return 'tc';",
  "if (pathname.startsWith('/api/admin/tc/')) return 'tc';",
];

test('(e) the area function is pinned: a shared path or a Training Centre prefix must be added here with its reason', () => {
  const at = AREAS_SRC.indexOf('export function areaOfApi(');
  const fnSrc = AREAS_SRC.slice(at, AREAS_SRC.indexOf('\n}\n', at));
  const lines = fnSrc.split('\n').map((l) => l.replace(/\/\/.*$/, '').trim()).filter((l) => /return '/.test(l));
  // 27.11.2026: the Meta reviewer's area; a reviewer-only account gets ONLY these and signing in/out (areaAllows)
  assert.deepEqual(lines, ["if (pathname === '/api/review' || pathname.startsWith('/api/review/')) return 'review';",
    ...Object.keys(SHARED_API), ...TC_API, "return 'academy';"],
    'areaOfApi changed: list the new shared path or tc prefix here with its reason');
  assert.match(SERVER, /if \(AUTH_ON && p\.startsWith\('\/api\/'\) && !openBeforeSignIn\(p\) && !areas\.areaAllows\(await currentUser\(req\), p\)\)/,
    'the gate is asked on every /api/ request after the sign-in door');
  assert.ok(SERVER.indexOf('areas.areaAllows(') < SERVER.indexOf("p === '/api/auth/me'"), 'and before any route');
  assert.equal(areaOfApi('/api/people'), 'academy', 'anything not named is Academy: fail closed');
  assert.equal(areaOfApi('/api/tcx'), 'academy');
});

test('(e) a running copy, as each kind of account: every route of the other half answers 403', async (t) => {
  const s = await startWithAreas();
  t.after(() => { s.child.kill(); });
  const ask = async (p, method, who) => {
    const r = await fetch(s.base + p, { method, redirect: 'manual', headers: { origin: s.base, 'content-type': 'application/json',
      accept: 'application/json', cookie: s.cookie(who) }, ...(method === 'POST' ? { body: '{}' } : {}) });
    await r.arrayBuffer();
    return r.status;
  };
  const paths = routePaths().filter((p) => !openListed(p) && !/^\/api\/(auth|cron)\//.test(p));
  const tcPaths = paths.filter((p) => areaOfApi(p) === 'tc');
  assert.ok(tcPaths.length >= 8, 'the Training Centre routes were found: ' + tcPaths.length);
  const wrong = [];
  for (const p of paths) {
    const need = areaOfApi(p);
    for (const method of ['GET', 'POST']) {
      if (need === 'academy') for (const who of ['tc', 'none']) { const st = await ask(p, method, who); if (st !== 403) wrong.push(`${who} ${method} ${p} -> ${st}`); }
      if (need === 'tc') for (const who of ['academy', 'none']) { const st = await ask(p, method, who); if (st !== 403) wrong.push(`${who} ${method} ${p} -> ${st}`); }
    }
  }
  assert.deepEqual(wrong, []);
  // a user WITH the area gets through the gate (the route answers, never the gate's 403)
  assert.equal(await ask('/api/tc/home', 'GET', 'tc'), 200);
  assert.equal(await ask('/api/summary', 'GET', 'academy'), 200);
  assert.equal(await ask('/api/tc/home', 'GET', 'admin'), 200);
  // no area: only the shared paths
  assert.equal(await ask('/api/whoami', 'GET', 'none'), 200);
  const me = await (await fetch(s.base + '/api/auth/me', { headers: { cookie: s.cookie('none') } })).json();
  assert.deepEqual(me.user.areas, [], 'the screen is told: no area yet');
  const both = await (await fetch(s.base + '/api/auth/me', { headers: { cookie: s.cookie('admin') } })).json();
  assert.deepEqual(both.user.areas, ['academy', 'tc']);
});

test('(e) admin-only routes refuse users, whichever half they open; the import apply needs an admin AND the preview hash', async (t) => {
  const s = await startWithAreas();
  t.after(() => { s.child.kill(); });
  const call = async (p, who, body) => {
    const r = await fetch(s.base + p, { method: body ? 'POST' : 'GET', headers: { origin: s.base, 'content-type': 'application/json', cookie: s.cookie(who) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    return [r.status, await r.json().catch(() => ({}))];
  };
  // the N3 phone directory (06.11.2026): admins only, both ways; it must be in the sweep
  assert.ok(routePaths().includes('/api/admin/n3-directory'), 'the route sweep finds the N3 phone directory');
  // the SIS knowledge look (Agent step 1, 17.12.2026): admins only, read-only; it must be in the sweep
  assert.ok(routePaths().includes('/api/admin/sis/knowledge-look'), 'the route sweep finds the SIS knowledge look');
  // the one-time SIS fill (his word "Release + fill", 17.12.2026): POST {"full": true} is admins only
  assert.ok(routePaths().includes('/api/admin/sis/sync'), 'the route sweep finds the SIS run');
  // the phone events set aside (17.12.2026): admins only, read-only; it must be in the sweep
  assert.ok(routePaths().includes('/api/admin/phone-events/ignored'), 'the route sweep finds the phone events set aside');
  for (const who of ['tc', 'academy', 'none']) {
    assert.equal((await call('/api/admin/sis/sync', who, { full: true }))[0], 403, `${who} POST /api/admin/sis/sync full`);
    assert.equal((await call('/api/admin/sis/sync', who, {}))[0], 403, `${who} POST /api/admin/sis/sync`);
  }
  for (const p of routePaths().filter((x) => x.startsWith('/api/admin/tc/') || x === '/api/admin/access' || x === '/api/admin/n3-directory' || x === '/api/admin/sis/knowledge-look' || x === '/api/admin/phone-events/ignored')) {
    for (const who of ['tc', 'academy', 'none']) {
      assert.equal((await call(p, who))[0], 403, `${who} GET ${p}`);
      assert.equal((await call(p, who, {}))[0], 403, `${who} POST ${p}`);
    }
  }
  const { files } = synthFiles({ n: 4 });
  const [st1, noHash] = await call('/api/admin/tc/import', 'admin', { files, apply: true });
  assert.equal(st1, 400);
  assert.match(noHash.error, /preview first/);
  const [, pv] = await call('/api/admin/tc/import', 'admin', { files });
  const [st2] = await call('/api/admin/tc/import', 'admin', { files, apply: true, hash: pv.hash.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')) });
  assert.equal(st2, 400, 'another hash is refused');
  assert.equal((await call('/api/tc/home', 'admin'))[1].cards.companies, 0, 'nothing was written by a refusal');
  // People and access: an admin ticks, the change is logged, and it holds on the very next request
  const [, list] = await call('/api/admin/access', 'admin');
  const none = list.users.find((u) => u.email === 'no.area@novikontas.org');
  assert.deepEqual(none.areas, []);
  const [st3, after] = await call('/api/admin/access', 'admin', { userId: none.id, area: 'tc', on: true });
  assert.equal(st3, 200);
  assert.equal(after.log[0].action, 'grant');
  assert.equal(after.log[0].area, 'tc');
  assert.equal((await call('/api/tc/home', 'none'))[0], 200, 'the next click opens it');
  await call('/api/admin/access', 'admin', { userId: none.id, area: 'tc', on: false });
  assert.equal((await call('/api/tc/home', 'none'))[0], 403, 'and taking it away works on the next click too');
});

test('(e) the Client Hub review list: the Training Centre team and admins open and place, only an admin loads it, nobody else gets in', async (t) => {
  const s = await startWithAreas();
  t.after(() => { s.child.kill(); });
  const call = async (p, who, body) => {
    const r = await fetch(s.base + p, { method: body ? 'POST' : 'GET', redirect: 'manual', headers: { origin: s.base, 'content-type': 'application/json',
      accept: 'application/json', ...(who ? { cookie: s.cookie(who) } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    await r.arrayBuffer();
    return r.status;
  };
  const got = {};
  for (const [p, body] of [['/api/tc/review'], ['/api/tc/review/place', { items: [] }], ['/api/tc/review/set-aside', { ids: [] }], ['/api/admin/tc/review-load', { files: {} }]]) {
    for (const who of ['tc', 'admin', 'academy', 'none', null]) got[`${who || 'nobody'} ${p}`] = await call(p, who, body);
  }
  assert.deepEqual(got, {
    'tc /api/tc/review': 200, 'admin /api/tc/review': 200, 'academy /api/tc/review': 403, 'none /api/tc/review': 403, 'nobody /api/tc/review': 401,
    'tc /api/tc/review/place': 400, 'admin /api/tc/review/place': 400, 'academy /api/tc/review/place': 403, 'none /api/tc/review/place': 403, 'nobody /api/tc/review/place': 401,
    'tc /api/tc/review/set-aside': 400, 'admin /api/tc/review/set-aside': 400, 'academy /api/tc/review/set-aside': 403, 'none /api/tc/review/set-aside': 403, 'nobody /api/tc/review/set-aside': 401,
    'tc /api/admin/tc/review-load': 403, 'admin /api/admin/tc/review-load': 400, 'academy /api/admin/tc/review-load': 403, 'none /api/admin/tc/review-load': 403, 'nobody /api/admin/tc/review-load': 401,
  }, '400 = through every gate and refused in words (nothing to place, no files)');
});

test('(e) the Grand Opening: the Training Centre team and admins open the page and its lists, only an admin imports, nobody else gets in', async (t) => {
  const s = await startWithAreas();
  t.after(() => { s.child.kill(); });
  const call = async (p, who, body) => {
    const r = await fetch(s.base + p, { method: body ? 'POST' : 'GET', redirect: 'manual', headers: { origin: s.base, 'content-type': 'application/json',
      accept: 'application/json', ...(who ? { cookie: s.cookie(who) } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    await r.arrayBuffer();
    return r.status;
  };
  const got = {};
  for (const [p, body] of [['/api/tc/go'], ['/api/tc/go/people'], ['/api/tc/go/sends'], ['/api/admin/tc/go-import', { files: {} }]]) {
    for (const who of ['tc', 'admin', 'academy', 'none', null]) got[`${who || 'nobody'} ${p}`] = await call(p, who, body);
  }
  assert.deepEqual(got, {
    'tc /api/tc/go': 200, 'admin /api/tc/go': 200, 'academy /api/tc/go': 403, 'none /api/tc/go': 403, 'nobody /api/tc/go': 401,
    'tc /api/tc/go/people': 200, 'admin /api/tc/go/people': 200, 'academy /api/tc/go/people': 403, 'none /api/tc/go/people': 403, 'nobody /api/tc/go/people': 401,
    'tc /api/tc/go/sends': 200, 'admin /api/tc/go/sends': 200, 'academy /api/tc/go/sends': 403, 'none /api/tc/go/sends': 403, 'nobody /api/tc/go/sends': 401,
    'tc /api/admin/tc/go-import': 403, 'admin /api/admin/tc/go-import': 400, 'academy /api/admin/tc/go-import': 403, 'none /api/admin/tc/go-import': 403, 'nobody /api/admin/tc/go-import': 401,
  }, '400 = through every gate and refused in words (no files)');
});

test('(e) the Calendars list (07.12.2026): the Training Centre team and admins open it, a user only their own list and rows, nobody else gets in', async (t) => {
  const s = await startWithAreas();
  t.after(() => { s.child.kill(); });
  const call = async (p, who, body) => {
    const r = await fetch(s.base + p, { method: body ? 'POST' : 'GET', redirect: 'manual', headers: { origin: s.base, 'content-type': 'application/json',
      accept: 'application/json', ...(who ? { cookie: s.cookie(who) } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    await r.arrayBuffer();
    return r.status;
  };
  const got = {};
  for (const [p, body] of [['/api/tc/calendars'], ['/api/tc/calendars?owner=MC'], ['/api/tc/calendars/row', { id: 999999, calendars: 1 }]]) {
    for (const who of ['tc', 'admin', 'academy', 'none', null]) got[`${who || 'nobody'} ${p}`] = await call(p, who, body);
  }
  assert.deepEqual(got, {
    'tc /api/tc/calendars': 200, 'admin /api/tc/calendars': 200, 'academy /api/tc/calendars': 403, 'none /api/tc/calendars': 403, 'nobody /api/tc/calendars': 401,
    'tc /api/tc/calendars?owner=MC': 403, 'admin /api/tc/calendars?owner=MC': 200, 'academy /api/tc/calendars?owner=MC': 403, 'none /api/tc/calendars?owner=MC': 403, 'nobody /api/tc/calendars?owner=MC': 401,
    'tc /api/tc/calendars/row': 400, 'admin /api/tc/calendars/row': 400, 'academy /api/tc/calendars/row': 403, 'none /api/tc/calendars/row': 403, 'nobody /api/tc/calendars/row': 401,
  }, '403 for a user on another person\'s list; 400 = through every gate and refused in words (no such row)');
  // the import is a script run by hand, never a route; the new tables are closed to the public roles like every crm table
  assert.doesNotMatch(SERVER, /import_calendars|tccal\.apply\(/);
  const sql = read('sql', '003_tc_calendar_deliveries.sql');
  assert.match(sql, /tc_calendar_deliveries ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql, /tc_calendar_log ENABLE ROW LEVEL SECURITY/i);
  assert.doesNotMatch(sql, /\bGRANT\b|CREATE POLICY/i);
});

test('(e) no Training Centre row is ever deleted: no DELETE route, no DELETE FROM tc_ outside the area tags', () => {
  assert.doesNotMatch(SERVER, /req\.method === 'DELETE'/, 'no DELETE handler');
  for (const f of fs.readdirSync(path.join(ROOT, 'src')).filter((x) => x.endsWith('.js'))) {
    const hits = (read('src', f).match(/DELETE FROM tc_\w+/g) || []).filter((h) => h !== 'DELETE FROM tc_company_areas'
      // 29.10.2026: a person's own Google connection key (not a record) is deleted on Disconnect, as a secret should be
      && !(f === 'tcgoogle.js' && h === 'DELETE FROM tc_google_links'));
    assert.deepEqual(hits, [], f + ': a company, contact, course, log line or step is archived or closed, never deleted');
  }
  // the one allowed: an area TAG taken off a company, and every change of tags is a line in its log (src/tc.js editCompany)
  assert.match(read('src', 'tc.js'), /DELETE FROM tc_company_areas[\s\S]{0,400}field: 'areas'/);
});

test('(e) My week and Season: a Training Centre user plans, logs and moves; only an admin changes an event or runs the season seed', async (t) => {
  const s = await startWithAreas();
  t.after(() => { s.child.kill(); });
  const call = async (p, who, body) => {
    const r = await fetch(s.base + p, { method: body ? 'POST' : 'GET', headers: { origin: s.base, 'content-type': 'application/json', cookie: s.cookie(who) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    return [r.status, await r.json().catch(() => ({}))];
  };
  const [, co] = await call('/api/tc/companies', 'admin', { name: 'Guard Week Shipping', country: 'Latvia' });
  // a weekday at least 3 days ahead: My week shows Monday to Friday (3 days from a Wednesday is a Saturday)
  let ahead = new Date(Date.now() + 3 * 86400000); while ([0, 6].includes(ahead.getUTCDay())) ahead = new Date(ahead.getTime() + 86400000);
  const day = ahead.toISOString().slice(0, 10);
  const [st1, planned] = await call(`/api/tc/companies/${co.id}/plan`, 'tc', { due: day, kind: 'call', topic: 'Guard topic' });
  assert.equal(st1, 200, 'a Training Centre user plans');
  assert.equal((await call(`/api/tc/companies/${co.id}/plan`, 'academy', { due: day }))[0], 403, 'Academy only: the gate');
  const [, w] = await call(`/api/tc/week?scope=team&from=${day}`, 'tc');
  assert.ok(w.days.some((d) => d.cards.some((c) => c.taskId === planned.id)));
  assert.equal((await call(`/api/tc/tasks/${planned.id}`, 'tc'))[1].topic, 'Guard topic');
  const [st2, logged] = await call(`/api/tc/tasks/${planned.id}/log`, 'tc', { what: 'call', result: 'reached', next: '1w', note: 'ok' });
  assert.equal(st2, 200);
  assert.ok(logged.next.due);
  assert.equal((await call(`/api/tc/tasks/${planned.id}/log`, 'tc', { what: 'call', result: 'reached', next: '1w' }))[0], 400, 'not twice');
  // the season seed: an admin, a preview hash, once; refused to everybody else
  for (const who of ['tc', 'academy', 'none']) assert.equal((await call('/api/admin/tc/season-seed', who, { apply: true }))[0], 403, who);
  const [, pv] = await call('/api/admin/tc/season-seed', 'admin');
  assert.equal(pv.preview, true);
  assert.equal((await call('/api/admin/tc/season-seed', 'admin', { apply: true }))[0], 400, 'no hash, nothing written');
  const [st3, ap] = await call('/api/admin/tc/season-seed', 'admin', { apply: true, hash: pv.hash });
  assert.equal(st3, 200);
  assert.equal(ap.applied, true);
  assert.equal((await call('/api/admin/tc/season-seed', 'admin', { apply: true, hash: pv.hash }))[0], 400, 'once');
  const [, season] = await call('/api/tc/season', 'tc');
  const ev = season.exhibitions.events[0] || season.calendars.events[0];
  assert.ok(ev, 'the seed made the events');
  assert.equal((await call(`/api/tc/events/${ev.id}/edit`, 'tc', { startsOn: '2026-09-01' }))[0], 403, 'an admin changes the dates');
  assert.equal((await call(`/api/tc/events/${ev.id}/edit`, 'admin', { startsOn: ev.startsOn, dateConfirmed: true }))[0], 200);
  const [st4, added] = await call(`/api/tc/events/${ev.id}/companies`, 'tc', { companyId: co.id });
  assert.equal(st4, 200, 'a Training Centre user puts a company on a list');
  assert.equal((await call(`/api/tc/event-companies/${added.id}/stage`, 'tc', { stage: 'nonsense' }))[0], 400);
  assert.equal((await call(`/api/tc/event-companies/${added.id}/remove`, 'academy', {}))[0], 403);
  assert.equal((await call(`/api/tc/event-companies/${added.id}/remove`, 'tc', {}))[0], 200);
});

test('(e) Ieva 21.10: Maybe the same person and With the SIS are Academy routes - the sweeps above reach them, and a person needs a session and Academy', async (t) => {
  const s = await startWithAreas();
  t.after(() => { s.child.kill(); });
  const paths = routePaths();
  for (const p of ['/api/people/x1/maybe-same', '/api/people/x1/not-same', '/api/people/x1/with-sis']) {
    assert.ok(paths.includes(p), p + ' is found by the route sweep');
    assert.equal(areaOfApi(p), 'academy');
  }
  const call = async (p, who, body) => (await fetch(s.base + p, { method: body ? 'POST' : 'GET', redirect: 'manual',
    headers: { origin: s.base, 'content-type': 'application/json', ...(who ? { cookie: s.cookie(who) } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })).status;
  for (const who of ['tc', 'none']) {
    assert.equal(await call('/api/people/x1/maybe-same', who), 403, who);
    assert.equal(await call('/api/people/x1/with-sis', who, {}), 403, who);
  }
  assert.equal(await call('/api/people/x1/not-same', null, { otherId: 'x2' }), 401, 'no session');
  assert.equal(await call('/api/people/x1/maybe-same', 'academy'), 404, 'Academy reaches the route');
});

test('(e2) his picks 10.12.2026: Sent to agent and its Undo are Academy routes - the sweep reaches it; no session = 401, TC or none = 403', async (t) => {
  const s = await startWithAreas();
  t.after(() => { s.child.kill(); });
  for (const p of ['/api/people/x1/to-agent', '/api/people/x1/not-agent']) {   // Sent to agent and its Undo
    assert.ok(routePaths().includes(p), p + ' is found by the route sweep');
    assert.equal(areaOfApi(p), 'academy');
    const call = async (who) => (await fetch(s.base + p, { method: 'POST', redirect: 'manual',
      headers: { origin: s.base, 'content-type': 'application/json', ...(who ? { cookie: s.cookie(who) } : {}) }, body: JSON.stringify({ agent: 'x' }) })).status;
    assert.equal(await call(null), 401, p + ' no session');
    for (const who of ['tc', 'none']) assert.equal(await call(who), 403, p + ' ' + who);
    assert.equal(await call('academy'), 404, p + ' Academy reaches the route (nobody x1)');
  }
});

test('(f) every SQL file for the shared database grants intake_app only what it names: the cards (patch 147) = one view + one function', () => {
  // 16.11.2026, his pick "A: card table (Rec.)": SELECT on intake_go.cards and EXECUTE on intake_go.card_link, nothing else;
  // anon and authenticated get nothing; the schema is not one the Data API publishes. A new grant must be added here, with its reason.
  const dir = path.join(ROOT, 'docs', 'client-hub');
  const all = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).flatMap((f) => [...fs.readFileSync(path.join(dir, f), 'utf8')
    .replace(/--[^\n]*/g, '').toLowerCase().matchAll(/\bgrant\s+[^;]+;/g)].map((m) => m[0].replace(/\s+/g, ' ')).filter((g) => /\bintake_app\b/.test(g)).map((g) => `${f}: ${g}`));
  assert.deepEqual(all, [
    'intake_go_cards.sql: grant usage on schema intake_go to intake_app;',
    'intake_go_cards.sql: grant select on intake_go.cards to intake_app;',
    'intake_go_cards.sql: grant execute on function intake_go.card_link(text, text, text) to intake_app;',
    // patch 148, the door (screen 4): link THIS card to a company that has none yet
    'intake_go_cards_door.sql: grant execute on function intake_go.card_link_code(text, text, text, text) to intake_app;',
    // patch 163 (his pick "Auto obvious, tick rest"): two companies merged keep ONE card, any other card is freed; a reserved card
    // or one with a registration is refused inside the function
    'intake_go_cards_merge.sql: grant execute on function intake_go.card_merge(text, text, text, text, text) to intake_app;',
    // patch 153: the same view and the same two functions again (reserve cards; a card held by name is never free), no new grant
    'intake_go_cards_reserve.sql: grant select on intake_go.cards to intake_app;',
    'intake_go_cards_reserve.sql: grant execute on function intake_go.card_link(text, text, text) to intake_app;',
    'intake_go_cards_reserve.sql: grant execute on function intake_go.card_link_code(text, text, text, text) to intake_app;',
    // patch 146 (his pick "Yes, build it (Rec.)"): a personal code for every person on a list with an email
    'intake_go_person_codes.sql: grant execute on function intake_go.person_code_issue(text, text, text) to intake_app;',
  ]);
  for (const f of ['intake_go_cards.sql', 'intake_go_cards_door.sql', 'intake_go_cards_reserve.sql', 'intake_go_cards_merge.sql']) {
    const cards = fs.readFileSync(path.join(dir, f), 'utf8').toLowerCase();
    assert.ok(!/grant[^;]*\b(anon|authenticated|public)\s*;/.test(cards.replace(/--[^\n]*/g, '')), f + ': nothing to anon, authenticated or public');
    assert.ok(/security definer\s+set search_path = pg_catalog, public/.test(cards), f + ': a definer function with a fixed path');
  }
});

test('(f) the landing page prefill (patch 146) is the ONE thing anon gets from these files: execute on std_go_prefill, exact match only', () => {
  const dir = path.join(ROOT, 'docs', 'client-hub');
  const anon = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).flatMap((f) => [...fs.readFileSync(path.join(dir, f), 'utf8')
    .replace(/--[^\n]*/g, '').toLowerCase().matchAll(/\bgrant\s+[^;]+;/g)].map((m) => m[0].replace(/\s+/g, ' ')).filter((g) => /\b(anon|authenticated)\b/.test(g)).map((g) => `${f}: ${g}`));
  assert.deepEqual(anon, ['intake_go_person_codes.sql: grant execute on function public.std_go_prefill(text, text) to anon, authenticated;']);
  const sql = fs.readFileSync(path.join(dir, 'intake_go_person_codes.sql'), 'utf8').replace(/--[^\n]*/g, '').toLowerCase();
  const fn = sql.slice(sql.indexOf('create or replace function public.std_go_prefill'), sql.indexOf('$$;', sql.indexOf('create or replace function public.std_go_prefill')));
  assert.ok(/security definer\s+set search_path = pg_catalog, public/.test(fn), 'a definer function with a fixed path');
  assert.ok(!/\blike\b|\bilike\b|~\*|similar to/.test(fn.replace(/v_card !~|v_code ~/g, '')), 'exact match only: no pattern search on data');
  assert.ok(fn.includes("where c.code = v_card and c.company_key is not null") && fn.includes('and s.link_code = v_code'), 'card and code by equality');
  assert.ok(fn.includes("= v_key"), 'the person only under THIS card\'s company');
  assert.ok(/>= 600 then return null/.test(fn), 'a cap on lookups');
  assert.ok(!/\b(insert|update|delete)\b[^;]*\b(std_go_cards|std_linkedin_links|tc_go_stage2)\b/.test(fn), 'it writes nothing but its own counter');
  assert.ok(sql.includes('revoke all on public.std_go_prefill_hits from public, anon, authenticated;'));
});

// ------------------------------------------------------------------------------------------ (g)
// TELEGROUP'S CALL EVENTS (23.11.2026, patch 161): the open route checks the token AND the source address before it reads
// the body or touches the database, fails closed without the secret, and never logs the token.
test('(g) phone events: the gate is the first thing the route does; token AND address; fails closed; the token is never logged', async () => {
  const at = SERVER.indexOf("if (req.method === 'POST' && p === '/api/inbound/phone-event') {");
  assert.ok(at > 0);
  const body = SERVER.slice(at, SERVER.indexOf('\n    }\n', at));
  const lines = body.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'));
  assert.equal(lines[1], 'const gate = phoneEventGate(req, url);', 'the gate comes first');
  assert.match(lines[2], /^if \(!gate\.ok\) return json\(res, gate\.status/);
  assert.ok(body.indexOf('phoneEventGate(') < body.indexOf('channelMode(') && body.indexOf('phoneEventGate(') < body.indexOf('rawText('));
  const { phoneEventGate, TELEGROUP_IPS } = await import('../src/phoneevent.js');
  assert.deepEqual([...TELEGROUP_IPS], ['193.110.8.106']);
  const req = (ip) => ({ headers: { 'x-real-ip': ip } });
  const url = (t) => new URL('http://x/api/inbound/phone-event?token=' + t);
  const env = { VERCEL: '1', PHONE_EVENT_SECRET: 'a-configured-secret' };
  assert.equal(phoneEventGate(req('193.110.8.106'), url('a-configured-secret'), env).ok, true);
  assert.equal(phoneEventGate(req('203.0.113.9'), url('a-configured-secret'), env).ok, false, 'the token alone is not enough');
  assert.equal(phoneEventGate(req('193.110.8.106'), url('a-configured-secreT'), env).ok, false, 'the address alone is not enough');
  assert.equal(phoneEventGate(req('193.110.8.106'), url(''), { VERCEL: '1' }).ok, false, 'no secret configured refuses');
  assert.equal(phoneEventGate(req('127.0.0.1'), url('a-configured-secret'), { ...env, PHONE_EVENT_LOCAL_IPS: '127.0.0.1' }).ok, false, 'no extra address on Vercel');
  assert.ok(!/console\.(log|error|warn)\([^)]*req\.url/.test(SERVER), 'no log line writes the request address (it carries the token)');
});

// ------------------------------------------------------------------------------------------ (h)
// THE TRAINING CENTRE WHATSAPP (23.11.2026, patch 165): its OWN secret, the token AND the address, the gate first, fails closed.
test('(h) the forwarded WhatsApp: own secret, token AND address, the gate first; PHONE_EVENT_SECRET never opens it', async () => {
  const at = SERVER.indexOf("if (req.method === 'POST' && p === '/api/inbound/whatsapp-tc') {");
  assert.ok(at > 0);
  const lines = SERVER.slice(at, SERVER.indexOf('\n    }\n', at)).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'));
  assert.equal(lines[1], 'const gate = whatsappForwardGate(req, url);', 'the gate comes first');
  const { whatsappForwardGate } = await import('../src/tcwhatsapp.js');
  const req = (ip) => ({ headers: { 'x-real-ip': ip } });
  const url = (t) => new URL('http://x/api/inbound/whatsapp-tc?token=' + t);
  const env = { VERCEL: '1', WHATSAPP_FORWARD_SECRET: 'wa-configured-secret', PHONE_EVENT_SECRET: 'phone-configured-secret' };
  assert.equal(whatsappForwardGate(req('193.110.8.106'), url('wa-configured-secret'), env).ok, true);
  assert.equal(whatsappForwardGate(req('193.110.8.106'), url('phone-configured-secret'), env).ok, false, 'the phone secret is not this one');
  assert.equal(whatsappForwardGate(req('203.0.113.9'), url('wa-configured-secret'), env).status, 403);
  const none = whatsappForwardGate(req('193.110.8.106'), url('x'), { VERCEL: '1', PHONE_EVENT_SECRET: 'phone-configured-secret' });
  assert.deepEqual([none.ok, none.status, none.missing], [false, 503, 'WHATSAPP_FORWARD_SECRET']);
});

// ------------------------------------------------------------------------------------------ (i)
// THE SURVEY PAGE (15.12.2026, Agent phase 0): open without a session, so its proof is pinned here. A running copy: a wrong,
// a used and an expired token all get the same page and write nothing; the right one writes once; nothing personal shows.
test('(i) /s/<token>: the hashed one-use token is the only proof; wrong, used or expired write nothing; no personal data', async (t) => {
  assert.ok(OPEN_PAGE_PROOF['/s/'] && OPEN_PAGES.includes('/s/'));
  const { openDb } = await import('../src/db.js');
  const { hashToken, newToken } = await import('../src/surveys.js');
  const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-guard-'));
  const file = path.join(dir, 'crm.db');
  const db = await openDb(file);
  await db.prepare("INSERT INTO people (id, name, email, phone, status, created_at) VALUES ('sg1', 'Guard Example Person', 'guard.person@example.test', '+37120000001', 'Admitted', '2026-12-01T10:00:00Z')").run();
  const good = newToken(), used = newToken(), old = newToken();
  const future = new Date(Date.now() + 86400000).toISOString(), past = new Date(Date.now() - 1000).toISOString();
  const ins = db.prepare('INSERT INTO survey_invites (person_id, kind, token_hash, created_at, sent_at, expires_at, answered_at) VALUES (?,?,?,?,?,?,?)');
  await ins.run('sg1', 'admitted', hashToken(good), past, past, future, null);
  await ins.run('sg1', 'not_proceeding', hashToken(used), past, past, future, past);
  await db.prepare("INSERT INTO people (id, name, status, created_at) VALUES ('sg2', 'Second Example', 'Admitted', '2026-12-01T10:00:00Z')").run();
  await ins.run('sg2', 'admitted', hashToken(old), past, past, past, null);
  await db.close();
  const s = await start({ CRM_DB: file, DATASET: '' });
  t.after(async () => {
    // on Windows the database file stays locked until the copy has stopped
    const gone = new Promise((ok) => s.child.once('exit', ok)); s.child.kill(); await gone;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  const snap = async () => {
    const d = await openDb(file);
    const rows = await d.prepare('SELECT id, answered_at, answers FROM survey_invites ORDER BY id').all();
    await d.close();
    return JSON.stringify(rows);
  };
  const before = await snap();
  const form = (body) => fetch(s.base + '/s/' + body.t, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body.f).toString() });
  for (const tok of ['x', newToken(), used, old, good.slice(0, -1) + (good.endsWith('A') ? 'B' : 'A')]) {
    const g = await fetch(s.base + '/s/' + tok);
    const html = await g.text();
    assert.equal(g.status, 404, 'GET ' + tok.slice(0, 6));
    assert.match(html, /expired or was already used/);
    const pr = await form({ t: tok, f: { ease: '5', why: 'x' } });
    assert.equal(pr.status, 404);
    await pr.arrayBuffer();
  }
  assert.equal(await snap(), before, 'nothing was written by a wrong, used or expired token');
  const page = await fetch(s.base + '/s/' + good);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy') || '', /default-src 'none'/);
  for (const secret of ['Guard Example', 'guard.person', '+37120000001', 'sg1']) assert.ok(!html.includes(secret), 'no personal data: ' + secret);
  const hostile = '<script>alert(1)</script>';
  const bad = await form({ t: good, f: { slow: hostile, ease: '9' } });
  assert.equal(bad.status, 400);
  const badHtml = await bad.text();
  assert.ok(!badHtml.includes(hostile) && badHtml.includes('&lt;script&gt;'), 'what was typed comes back escaped');
  assert.equal(await snap(), before, 'a refused answer writes nothing');
  const ok = await form({ t: good, f: { slow: 'the documents step', ease: '4', found: 'Website' } });
  assert.equal(ok.status, 200);
  await ok.arrayBuffer();
  const again = await form({ t: good, f: { slow: 'twice', ease: '1' } });
  assert.equal(again.status, 404, 'one use');
  await again.arrayBuffer();
  const after = JSON.parse(await snap());
  assert.deepEqual(JSON.parse(after[0].answers), { slow: 'the documents step', ease: 4, found: 'Website' });
  assert.equal(after.filter((r) => r.answered_at).length, 2, 'only the right token wrote, once');
});

test('(i) the office PC relay: the gate is the first thing the route does; no secret = refused; constant time', () => {
  const at = SERVER.indexOf("if (p === '/api/inbound/pbx-relay') {");
  assert.ok(at > 0);
  const body = SERVER.slice(at, SERVER.indexOf('\n    }\n', at));
  const lines = body.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'));
  assert.equal(lines[1], 'const gate = authoriseRelay(req.headers.authorization);', 'the gate comes first');
  assert.match(lines[2], /^if \(!gate\.ok\) return json\(res, gate\.status/);
  const fn = SERVER.slice(SERVER.indexOf('function authoriseRelay('), SERVER.indexOf('function authoriseRelay(') + 700);
  assert.match(fn, /if \(!secret\) return \{ ok: false, status: 503/);
  assert.match(fn, /timingSafeEqual/);
});

test('(i) the token handout: the gate first, POST only, no-store, the value never in a log line', () => {
  const at = SERVER.indexOf("if (p === '/api/inbound/pbx-relay/token') {");
  assert.ok(at > 0);
  const body = SERVER.slice(at, SERVER.indexOf("if (p === '/api/inbound/pbx-relay') {", at));
  const lines = body.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'));
  assert.equal(lines[1], 'const gate = authoriseRelay(req.headers.authorization);');
  assert.match(lines[2], /^if \(!gate\.ok\) return json\(res, gate\.status/);
  assert.match(body, /'cache-control': 'no-store'/);
  assert.ok(!/console\.[a-z]+\([^)]*t\.token/.test(body));
});

test('(j) the other divisions\' calls (division_calls, his pick 17.12.2026): a table of the crm schema, so row security is switched on with the rest; no route reads it yet', () => {
  const db = read('src', 'db.js');
  assert.match(db, /CREATE TABLE IF NOT EXISTS division_calls \(/);
  // tableNames(SCHEMA) is what the boot switches row security on for: the table must be found by the same pattern
  const names = [...db.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]);
  assert.ok(names.includes('division_calls'));
  assert.doesNotMatch(SERVER, /division_calls/, 'a route that shows these calls comes with its own area gate and guard');
});

test('(e) shared numbers (21.12.2026): the daily check reaches admins only; a user never gets the numbers', async (t) => {
  const s = await startWithAreas();
  t.after(() => { s.child.kill(); });
  const watch = async (who) => (await fetch(s.base + '/api/calls/watch', { headers: { accept: 'application/json', cookie: s.cookie(who) } })).json();
  assert.equal('shared' in (await watch('academy')), false, 'an Academy user is not told');
  assert.equal('shared' in (await watch('admin')), true, 'an admin is');
});

test('(e) document reminders are gone (HIS RULE 22.12.2026): a signed-in Academy user gets 404 from the old routes, nobody gets 401', async (t) => {
  const s = await startWithAreas();
  t.after(() => { s.child.kill(); });
  const call = async (p, who, post) => {
    const r = await fetch(s.base + p, { method: post ? 'POST' : 'GET', redirect: 'manual', headers: { origin: s.base, 'content-type': 'application/json',
      accept: 'application/json', ...(who ? { cookie: s.cookie(who) } : {}) }, ...(post ? { body: '{}' } : {}) });
    await r.arrayBuffer();
    return r.status;
  };
  const got = {};
  for (const [p, post] of [['/api/reminders'], ['/api/people/p1/reminder/fill', true], ['/api/people/p1/reminder/snooze', true]]) {
    for (const who of ['academy', null]) got[`${who || 'nobody'} ${p}`] = await call(p, who, post);
  }
  assert.deepEqual(got, { 'academy /api/reminders': 404, 'nobody /api/reminders': 401, 'academy /api/people/p1/reminder/fill': 404,
    'nobody /api/people/p1/reminder/fill': 401, 'academy /api/people/p1/reminder/snooze': 404, 'nobody /api/people/p1/reminder/snooze': 401 });
});

test('(e) reply on Instagram / Messenger (22.12.2026): nobody signed in is refused; a signed-in Academy user gets through the gates', async (t) => {
  const s = await startWithAreas();
  t.after(() => { s.child.kill(); });
  const call = async (who) => {
    const r = await fetch(s.base + '/api/intake/999999/meta-reply', { method: 'POST', redirect: 'manual', headers: { origin: s.base,
      'content-type': 'application/json', accept: 'application/json', ...(who ? { cookie: s.cookie(who) } : {}) }, body: JSON.stringify({ text: 'x' }) });
    await r.arrayBuffer();
    return r.status;
  };
  assert.equal(await call(null), 401, 'never without sign-in');
  assert.equal(await call('academy'), 404, 'through every gate: no such card');
});

// ------------------------------------------------------------------------------------------ (k)
// ASK INTAKE AGENT (22.12.2026, src/ask.js + src/assets/ask-agent.js). The agent is behind the sign-in door and the
// Academy area; its log is for admins; the cadet's files come through the one /assets/ door by exact name; the app shell
// carries the agreed Content-Security-Policy; the cadet script talks to nobody but /api/ask and its own pictures.
test('(k) Ask Intake Agent: no session = 401, Training Centre or no area = 403, the log is admin only', async (t) => {
  const s = await startWithAreas({ ANTHROPIC_API_KEY: '', AGENT_PERSONAL_DATA: '' });
  t.after(() => { s.child.kill(); });
  const call = async (method, p, who, body = {}) => {
    const r = await fetch(s.base + p, { method, redirect: 'manual', headers: { origin: s.base, 'content-type': 'application/json',
      ...(who ? { cookie: s.cookie(who) } : {}) }, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, text: await r.text() };
  };
  for (const [m, p] of [['POST', '/api/ask'], ['GET', '/api/ask/state'], ['POST', '/api/ask/suggest'], ['GET', '/api/ask/log']]) {
    assert.equal(areaOfApi(p), 'academy', p);
    assert.ok(!OPEN_PAGES.includes(p) && !OPEN_API[p], p + ' is in no open list');
    assert.equal((await call(m, p, null)).status, 401, p + ' no session');
    for (const who of ['tc', 'none']) assert.equal((await call(m, p, who)).status, 403, `${p} ${who}`);
  }
  // fails closed: no key = 503 and the plain words, for anybody in Academy
  const no = await call('POST', '/api/ask', 'academy', { question: 'Who waits longest?' });
  assert.equal(no.status, 503);
  assert.match(no.text, /not connected/);
  assert.equal((await call('GET', '/api/ask/log', 'academy')).status, 403, 'a user may not read the log');
  assert.equal((await call('GET', '/api/ask/log', 'admin')).status, 200, 'an admin may');
});

test('(k) the app shell carries the agreed Content-Security-Policy; the cadet files come by exact name only', async () => {
  const s = await sharedServer();
  const r = await fetch(s.base + '/');
  await r.arrayBuffer();
  const csp = r.headers.get('content-security-policy');
  const want = ["default-src 'self'", "script-src 'self' 'unsafe-inline' https://connect.facebook.net", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com", "img-src 'self' data: blob: https://*.facebook.com", "media-src 'self' blob:",
    "connect-src 'self' https://*.facebook.com", "frame-src 'self' https://*.facebook.com", "worker-src 'self'", "manifest-src 'self'",
    "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"].join('; ');
  assert.equal(csp, want);
  for (const p of ['/index.html']) { const x = await fetch(s.base + p); await x.arrayBuffer(); assert.equal(x.headers.get('content-security-policy'), want, p); }
  // every cadet name in the server's list exists and is served as WebP; a near miss is 404 (no pattern, no path built)
  const names = [...['idle', 'point', 'sleep', 'talk', 'think', 'walk', 'wave'].flatMap((x) => [`cadet-${x}-160.v2.webp`, `cadet-${x}-320.v2.webp`]),
    'cadet-nap-96.v2.webp', 'cadet-nap-192.v2.webp', 'cadet-peek-72.v2.webp', 'cadet-peek-144.v2.webp'];
  assert.deepEqual(fs.readdirSync(path.join(ROOT, 'src', 'assets')).filter((f) => /^cadet-/.test(f)).sort(), [...names].sort(), 'the files on disk are exactly the served list');
  for (const n of names) {
    const x = await fetch(`${s.base}/assets/${n}`);
    assert.equal(x.status, 200, n);
    assert.equal(x.headers.get('content-type'), 'image/webp');
    assert.match(x.headers.get('cache-control'), /immutable/);
    await x.arrayBuffer();
  }
  for (const n of ['cadet-idle-161.v2.webp', 'cadet-idle-160.v1.webp', 'cadet-idle-160.v3.webp', 'cadet-..-160.v2.webp', 'cadet-idle-160.v2.png']) {
    const x = await fetch(`${s.base}/assets/${n}`); await x.arrayBuffer();
    assert.equal(x.status, 404, n);
  }
});

test('(k) the cadet files: WebP with alpha, under 400 KB together; the cadet script names no other origin and sends no behaviour', () => {
  const dir = path.join(ROOT, 'src', 'assets');
  const files = fs.readdirSync(dir).filter((f) => /^cadet-.*\.webp$/.test(f));
  let total = 0;
  for (const f of files) {
    const b = fs.readFileSync(path.join(dir, f));
    total += b.length;
    assert.equal(b.subarray(0, 4).toString(), 'RIFF', f);
    assert.equal(b.subarray(8, 12).toString(), 'WEBP', f);
    assert.equal(b.subarray(12, 16).toString(), 'VP8X', f + ' is the extended format');
    assert.ok(b[20] & 0x10, f + ' carries alpha');
  }
  assert.ok(total < 400 * 1024, `the cadet files are ${Math.round(total / 1024)} KB`);
  const js = read('src', 'assets', 'ask-agent.js');
  const hosts = [...js.matchAll(/https?:\/\/[^\s'"`)]+/g)].map((m) => m[0]).filter((u) => u !== 'http://www.w3.org/2000/svg');
  assert.deepEqual(hosts, [], 'no URL to another origin');
  // the only network calls: the chat's two routes (through the app's own post()) and the pictures
  assert.deepEqual([...js.matchAll(/post\('([^']+)'/g)].map((m) => m[1]).sort(), ['/api/ask', '/api/ask/suggest']);
  assert.ok(!/\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource/.test(js), 'no other request');
  // what is kept in the browser: the four display settings, nothing about time on a page or hops
  assert.deepEqual([...js.matchAll(/'(askCadet\.[a-zA-Z]+)'/g)].map((m) => m[1]).sort(), ['askCadet.hideDay', 'askCadet.never', 'askCadet.spot', 'askCadet.still']);
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML|document\.write/.test(js), 'every text goes in as text (textContent), never as markup');
  assert.ok(!/\son[a-z]+=/.test(js), 'no inline handler');
  // reduced motion: no sway and no slide
  assert.match(read('src', 'assets', 'ask-agent.css'), /@media \(prefers-reduced-motion:reduce\)\{\s*#cadet \.cd-i\.sway\{animation:none\}\s*#cadet \.cd-o,#cadet \.cd-peek\{transition:none!important\}/);
});

test('(k) Ask Intake Agent writes nothing but its log row and a marked Feedback row', () => {
  const src = read('src', 'ask.js');
  const writes = [...src.matchAll(/\b(INSERT INTO|UPDATE|DELETE FROM|DROP|ALTER|CREATE)\s+([a-z_]+)/gi)].map((m) => `${m[1].toUpperCase()} ${m[2]}`);
  assert.deepEqual(writes, ['INSERT INTO ask_log']);
  const route = SERVER.slice(SERVER.indexOf("p === '/api/ask/suggest'"), SERVER.indexOf("p === '/api/ask/log'"));
  assert.match(route, /saveFeedback\(db, \{ kind: 'IDEA', body: s\.body/);
  assert.ok(!/sendFeedbackEmail|holdFeedback/.test(route), 'no email from a suggestion');
});
