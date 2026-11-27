// THE META REVIEWER LINK (27.11.2026, his pick "One-time reviewer link"; src/reviewlink.js). One link, made by an admin on
// People and access, that opens ONLY the review Inbox (patch 193), read-only: the token is stored only as a hash, expires,
// is switched off with one click, every use is logged, failed tries are rate-limited, and it reaches no other route.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, startWithAreas } from './security_helpers.js';
import { openDb } from '../src/db.js';
import * as rl from '../src/reviewlink.js';

const SERVER = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
const T0 = new Date('2026-11-27T12:00:00Z');

test('the link: 32 random bytes, only the hash stored, one at a time, expires, switched off, wrong or tired tries refused', async () => {
  const db = await openDb();
  assert.ok((await rl.createLink(db, {})).error, 'who made it is required');
  const a = await rl.createLink(db, { by: 'Ritvars', now: T0 });
  assert.equal(Buffer.from(a.token, 'base64url').length, 32);
  assert.equal(a.days, 30);
  const stored = JSON.stringify(await db.prepare('SELECT * FROM review_links').all()) + JSON.stringify(await db.prepare('SELECT * FROM review_link_log').all());
  assert.ok(!stored.includes(a.token), 'the token itself is never stored');
  const st = await rl.status(db, { now: T0 });
  assert.equal(st.on, true);
  assert.ok(!JSON.stringify(st).includes(a.token) && !JSON.stringify(st).includes('token_hash'), 'the status never carries the token or its hash');
  assert.equal((await rl.openWithToken(db, a.token, { now: T0 })).ok, true);
  assert.equal((await rl.openWithToken(db, a.token.slice(0, -2) + 'xx', { now: T0 })).status, 401);
  assert.equal((await rl.openWithToken(db, '', { now: T0 })).status, 401);
  assert.equal((await rl.openWithToken(db, a.token, { now: new Date(T0.getTime() + 31 * 86400000) })).status, 401, 'expired');
  // a new link switches the old one off
  const b = await rl.createLink(db, { by: 'Ritvars', days: 7, now: T0 });
  assert.equal(b.days, 7);
  assert.equal((await rl.openWithToken(db, a.token, { now: T0 })).status, 401, 'the old link is off');
  assert.equal((await rl.openWithToken(db, b.token, { now: T0 })).ok, true);
  assert.equal((await rl.switchOff(db, { by: 'Ritvars', now: T0 })).wasOn, true);
  assert.equal((await rl.openWithToken(db, b.token, { now: T0 })).status, 401, 'switched off');
  // more than 20 failed tries in 15 minutes: 429 for everybody, the right token included
  const c = await rl.createLink(db, { by: 'Ritvars', now: T0 });
  for (let i = 0; i < 20; i++) await rl.openWithToken(db, 'wrong-' + 'x'.repeat(40) + i, { now: T0 });
  assert.equal((await rl.openWithToken(db, c.token, { now: T0 })).status, 429);
  assert.equal((await rl.openWithToken(db, c.token, { now: new Date(T0.getTime() + 16 * 60000) })).ok, true, 'the window passes');
});

test('the cookie: signed link id + expiry; a changed or expired cookie is nothing', () => {
  const v = rl.signCookie(3, '2026-12-27T12:00:00.000Z', 'secret-1');
  assert.deepEqual(rl.readCookie(`a=b; crm_rv=${v}`, 'secret-1', T0), { linkId: 3, expiresMs: Date.parse('2026-12-27T12:00:00.000Z') });
  assert.equal(rl.readCookie(`crm_rv=${v.replace(/^3\./, '4.')}`, 'secret-1', T0), null, 'another link id');
  assert.equal(rl.readCookie(`crm_rv=${v}`, 'secret-2', T0), null, 'another secret');
  assert.equal(rl.readCookie(`crm_rv=${v}`, 'secret-1', new Date('2026-12-28T00:00:00Z')), null, 'expired');
  assert.equal(rl.readCookie('', 'secret-1', T0), null);
  assert.match(rl.cookieHeader(v, 60), /HttpOnly; SameSite=Lax; Max-Age=60; Secure$/);
});

test('a running copy: an admin makes the link; it opens ONLY the review Inbox; every other route 403; off = 401 at once; uses logged', async (t) => {
  const s = await startWithAreas();
  t.after(() => s.child.kill());
  const call = async (p, { method = 'GET', cookie = '', body } = {}) => {
    const r = await fetch(s.base + p, { method, redirect: 'manual', headers: { origin: s.base, 'content-type': 'application/json', accept: 'application/json', ...(cookie ? { cookie } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : method === 'POST' ? { body: '{}' } : {}) });
    return { status: r.status, json: await r.json().catch(() => null), setCookie: r.headers.get('set-cookie') };
  };
  // only an admin makes it
  assert.equal((await call('/api/admin/review-link', { method: 'POST', cookie: s.cookie('academy'), body: { action: 'create' } })).status, 403);
  const made = await call('/api/admin/review-link', { method: 'POST', cookie: s.cookie('admin'), body: { action: 'create' } });
  assert.equal(made.status, 200);
  const token = made.json.token;
  assert.ok(token && token.length >= 43);
  assert.ok(!JSON.stringify((await call('/api/admin/review-link', { cookie: s.cookie('admin') })).json).includes(token), 'shown once, never again');
  // a wrong token: 401, no cookie
  const bad = await call('/api/auth/review-link', { method: 'POST', body: { token: 'x'.repeat(43) } });
  assert.equal(bad.status, 401); assert.equal(bad.setCookie, null);
  // the right one: a cookie
  const open = await call('/api/auth/review-link', { method: 'POST', body: { token } });
  assert.equal(open.status, 200);
  const rv = /crm_rv=[^;]+/.exec(open.setCookie)[0];
  assert.match(open.setCookie, /HttpOnly/);
  // with it: the review Inbox, and who-am-I says review only
  assert.equal((await call('/api/review/inbox', { cookie: rv })).status, 200);
  assert.equal((await call('/api/review/inbox', { method: 'POST', cookie: rv })).status, 405);
  assert.deepEqual((await call('/api/auth/me', { cookie: rv })).json.user.areas, ['review']);
  // and NOTHING else: every route the server has, GET and POST
  const paths = [...new Set([...SERVER.matchAll(/p === '(\/api\/[^']+)'/g)].map((m) => m[1]))]
    .filter((p) => !/^\/api\/(auth|cron|inbound|intake\/application|review)\b/.test(p) && p !== '/api/whoami');
  assert.ok(paths.length > 100);
  const open2 = [];
  for (const p of paths) for (const m of ['GET', 'POST']) { const r = await call(p, { method: m, cookie: rv }); if (r.status !== 403) open2.push(`${m} ${p} -> ${r.status}`); }
  assert.deepEqual(open2, [], 'the reviewer link reaches nothing but the review Inbox');
  // uses are logged
  const st = (await call('/api/admin/review-link', { cookie: s.cookie('admin') })).json;
  assert.ok(st.link.uses >= 1);
  assert.ok(st.log.some((l) => l.action === 'open' && !l.ok) && st.log.some((l) => l.action === 'use' && l.path === '/api/review/inbox'));
  // switched off: the same cookie is nobody, at once
  assert.equal((await call('/api/admin/review-link', { method: 'POST', cookie: s.cookie('admin'), body: { action: 'off' } })).status, 200);
  assert.equal((await call('/api/review/inbox', { cookie: rv })).status, 401);
  assert.equal((await call('/api/auth/review-link', { method: 'POST', body: { token } })).status, 401);
  // sign-out clears the reviewer cookie too
  assert.match((await call('/api/auth/logout', { method: 'POST', cookie: rv })).setCookie || '', /crm_rv=; /);
});

test('the screen: the token is read from the #fragment, posted once, and the address rewritten before anything else', () => {
  const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
  const fn = APP.slice(APP.indexOf('async function cOpenReviewLink('), APP.indexOf('async function loadAuth('));
  assert.ok(fn.indexOf("history.replaceState(null, '', location.pathname + '#/review')") < fn.indexOf("fetch('/api/auth/review-link'"), 'the token leaves the address first');
  assert.match(APP, /async function loadAuth\(\) \{\n  await cOpenReviewLink\(\);/);
  assert.match(APP, /Copy it now\. It is shown only this once\./);
});
