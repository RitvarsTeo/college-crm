// META APP REVIEW AS STEP 4 (patch 209, HIS PICK 01.12.2026 "A: Step 4 per channel"; src/metareview.js). Messenger, Instagram
// and WhatsApp show where Meta's App Review stands; an admin sets Meta's answer on the page; every change is a logged row.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, startWithAreas } from './security_helpers.js';
import { openDb } from '../src/db.js';
import * as mr from '../src/metareview.js';

const T0 = new Date('2026-12-21T09:00:00Z');

test('the state: Submitted 2026-11-27 (his words 01.12) before any row, then the newest logged row; bad input refused', async () => {
  const db = await openDb();
  assert.deepEqual(await mr.current(db, 'messenger'), { channel: 'messenger', state: 'submitted', on: '2026-11-27', by: null, at: null, set: false });
  assert.equal((await mr.current(db, 'instagram')).state, 'submitted');
  assert.equal((await mr.current(db, 'whatsapp')).state, 'not_submitted');
  assert.equal(await mr.current(db, 'phone'), null, 'not a Meta channel');
  assert.ok((await mr.setAnswer(db, { channel: 'phone', state: 'approved', on: '2026-12-21', by: 'A' })).error);
  assert.ok((await mr.setAnswer(db, { channel: 'messenger', state: 'great', on: '2026-12-21', by: 'A' })).error);
  assert.ok((await mr.setAnswer(db, { channel: 'messenger', state: 'approved', on: '', by: 'A' })).error, 'a date is required');
  assert.ok((await mr.setAnswer(db, { channel: 'messenger', state: 'approved', on: '21.12.2026', by: 'A' })).error, 'YYYY-MM-DD only');
  assert.ok((await mr.setAnswer(db, { channel: 'messenger', state: 'approved', on: '2026-12-21' })).error, 'who is required');
  const r = await mr.setAnswer(db, { channel: 'messenger', state: 'approved', on: '2026-12-21', by: 'Ritvars', now: T0 });
  assert.deepEqual(r, { channel: 'messenger', state: 'approved', on: '2026-12-21', by: 'Ritvars', at: T0.toISOString(), set: true });
  await mr.setAnswer(db, { channel: 'messenger', state: 'changes', on: '2026-12-22', by: 'Aigars', now: new Date('2026-12-22T09:00:00Z') });
  assert.equal((await mr.current(db, 'messenger')).state, 'changes', 'the newest row wins');
  assert.equal((await mr.current(db, 'instagram')).state, 'submitted', 'one channel at a time');
  const log = await mr.history(db, 'messenger');
  assert.deepEqual(log.map((x) => [x.state, x.by]), [['changes', 'Aigars'], ['approved', 'Ritvars']], 'every change kept, newest first');
  assert.equal((await mr.setAnswer(db, { channel: 'whatsapp', state: 'not_submitted', on: '2026-12-22', by: 'A' })).on, null, 'no day for "not submitted yet"');
});

test('a running copy: the channel page carries the review; only an admin sets it; a non-Meta channel has none', async (t) => {
  const s = await startWithAreas();
  t.after(() => s.child.kill());
  const call = async (p, { method = 'GET', cookie = '', body } = {}) => {
    const r = await fetch(s.base + p, { method, redirect: 'manual', headers: { origin: s.base, 'content-type': 'application/json', accept: 'application/json', ...(cookie ? { cookie } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const admin = s.cookie('admin');
  assert.equal((await call('/api/admin/channels/messenger', { cookie: admin })).json.metaReview.state, 'submitted');
  assert.equal((await call('/api/admin/channels/whatsapp', { cookie: admin })).json.metaReview.state, 'not_submitted');
  assert.equal((await call('/api/admin/channels/phone', { cookie: admin })).json.metaReview, null);
  assert.equal((await call('/api/admin/channels/phone/meta-review', { cookie: admin })).status, 404);
  assert.equal((await call('/api/admin/channels/instagram/meta-review', { method: 'POST', cookie: s.cookie('academy'), body: { state: 'approved', on: '2026-12-21' } })).status, 403);
  assert.equal((await call('/api/admin/channels/instagram/meta-review', { method: 'POST', cookie: admin, body: { state: 'approved' } })).status, 400);
  const ok = await call('/api/admin/channels/instagram/meta-review', { method: 'POST', cookie: admin, body: { state: 'approved', on: '2026-12-21' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.review.state, 'approved');
  assert.equal((await call('/api/admin/channels/instagram', { cookie: admin })).json.metaReview.on, '2026-12-21');
  const got = (await call('/api/admin/channels/instagram/meta-review', { cookie: admin })).json;
  assert.equal(got.log.length, 1);
  assert.ok(got.log[0].by, 'who set it is logged');
});

test('the screen: Step 4 "Meta review" on the three Meta pages, the answer form; WhatsApp reads like the other two (review first)', () => {
  const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
  assert.match(APP, /step\('4', mr\.state === 'approved', mr\.state === 'not_approved', 'Meta review'/);
  assert.match(APP, /\$\{s1\}\$\{s2\}\$\{s3\}\$\{s4\}<div id="chMetaForm"><\/div>/);
  assert.match(APP, />Set Meta's answer<\/button>/);
  assert.ok(!/Connect the Admissions phone first/.test(APP), 'HIS PICK 01.12 "Yes, review first": no connect-first line');
  assert.ok(!/Ieva/.test(APP.slice(APP.indexOf('function chMetaLine('), APP.indexOf('async function chMetaSave('))), 'the role, never a name');
});
