// AGENT STEPS 1 + 2 (his pick 17.12.2026; the SIS team's intake-agent.md): the knowledge feed copied daily (version
// replace, withdrawn deleted), the admin's shape-only look, the document checklist stored from the applicant rows, the
// 5-minute light poll, and the documents chips on the person card.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { documentsOf, toSisRow, toKnowledgeItem, KNOWLEDGE_URL } from '../lib/sis.js';
import { syncKnowledge, knowledgeLook, knowledgeHeld, sisDocumentsOf } from '../src/knowledge.js';
import { syncSis } from '../src/sync.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const VERCEL = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
const TOKEN = 'test-sis-token-not-real-2222';
const ENV = { SIS_API_TOKEN: TOKEN };

const item = (id, version, over = {}) => ({ id, source: 'article', topic: 'documents', version,
  title: { en: 'T ' + id, lv: 'V ' + id }, text: { en: 'secret text ' + id, lv: 'slepens ' + id }, ...over });
const feed = (version, items) => async (url, opts) => {
  assert.equal(String(url), KNOWLEDGE_URL, 'no parameters: any parameter is a 400');
  assert.equal(opts.headers.authorization, 'Bearer ' + TOKEN);
  return { ok: true, status: 200, json: async () => ({ audience: 'applicant', version, generatedAt: '2026-12-17T08:00:00Z', items }) };
};

test('documents: kind, label, state only; unknown states dropped; medical never more than received; null stays null', () => {
  const out = JSON.parse(documentsOf([
    { kind: 'passport', label: 'Passport', state: 'accepted', note: 'not carried' },
    { kind: 'medical_certificate', label: 'Medical', state: 'accepted' },
    { kind: 'medical_certificate', label: 'Medical 2', state: 'requested_again' },
    { kind: 'photo', label: 'Photo', state: 'lost' },
    { label: 'no kind', state: 'missing' },
  ]));
  assert.deepEqual(out, [{ kind: 'passport', label: 'Passport', state: 'accepted' },
    { kind: 'medical_certificate', label: 'Medical', state: 'received' }, { kind: 'medical_certificate', label: 'Medical 2', state: 'received' }]);
  assert.equal(documentsOf(null), null);
  assert.equal(documentsOf(undefined), null);
  const r = toSisRow({ reference: 'r1', applicationId: 'a1', status: 'submitted', changedAt: '2026-12-17T08:00:00Z',
    documents: [{ kind: 'photo', label: 'Photo', state: 'missing' }], documentsChangedAt: '2026-12-16T10:00:00Z' });
  assert.equal(r.documents, '[{"kind":"photo","label":"Photo","state":"missing"}]');
  assert.equal(r.documents_changed_at, '2026-12-16T10:00:00.000Z');
});

test('a knowledge item needs an id and a version; only the documented fields travel on', () => {
  assert.throws(() => toKnowledgeItem({ id: 'x' }));
  assert.throws(() => toKnowledgeItem({ version: '1' }));
  const k = toKnowledgeItem(item('a', '1', { extra: 'dropped' }));
  assert.deepEqual(Object.keys(k).sort(), ['id', 'source', 'text_en', 'text_lv', 'title_en', 'title_lv', 'topic', 'version']);
});

test('the daily sync: adds, replaces a moved version, deletes a withdrawn id, skips an unchanged top version', async () => {
  const db = await openDb(':memory:');
  const a = await syncKnowledge(db, { env: ENV, fetchImpl: feed('v1', [item('a', '1'), item('b', '1'), item('c', '1')]) });
  assert.deepEqual([a.added, a.replaced, a.deleted, a.items], [3, 0, 0, 3]);
  const same = await syncKnowledge(db, { env: ENV, fetchImpl: feed('v1', [item('a', '1')]) });
  assert.equal(same.changed, false, 'same top version: nothing read or written');
  const b = await syncKnowledge(db, { env: ENV, fetchImpl: feed('v2', [item('a', '2', { text: { en: 'new', lv: 'jauns' } }), item('b', '1')]) });
  assert.deepEqual([b.added, b.replaced, b.deleted], [0, 1, 1]);
  const rows = await db.prepare('SELECT id, version, text_en FROM sis_knowledge ORDER BY id').all();
  assert.deepEqual(rows.map((r) => [r.id, r.version, r.text_en]), [['a', '2', 'new'], ['b', '1', 'secret text b']]);
  assert.deepEqual(await knowledgeHeld(db), { items: 2, version: 'v2', syncedAt: (await knowledgeHeld(db)).syncedAt });
  // an empty list is never "everything withdrawn"
  const empty = await syncKnowledge(db, { env: ENV, fetchImpl: feed('v3', []) });
  assert.equal(empty.ok, false);
  assert.equal((await knowledgeHeld(db)).items, 2);
});

test('the admin look: counts, topics, sources, languages, version; never a title, a text or the token', async () => {
  const look = await knowledgeLook({ env: ENV, fetchImpl: feed('v9', [item('a', '1'), item('b', '1', { topic: 'fees', source: 'college_fact', text: { en: 'only en' } })]) });
  assert.equal(look.items, 2);
  assert.equal(look.version, 'v9');
  assert.deepEqual(look.topics, { documents: 1, fees: 1 });
  assert.deepEqual(look.sources, { article: 1, college_fact: 1 });
  assert.deepEqual(look.languages, { en: 2, lv: 1 });
  const text = JSON.stringify(look);
  for (const v of ['secret text', 'slepens', 'T a', TOKEN]) assert.ok(!text.includes(v), 'not in the look: ' + v);
});

test('404 from the knowledge feed is a plain sentence without the token', async () => {
  await assert.rejects(knowledgeLook({ env: ENV, fetchImpl: async () => ({ ok: false, status: 404 }) }),
    (e) => e.status === 404 && /token is wrong or revoked/.test(e.message) && !e.message.includes(TOKEN));
});

const applicant = (over = {}) => ({ reference: 'ref-1', applicationId: 'app-1', status: 'submitted', programmeCode: 'NAV',
  registeredAt: '2026-12-01T08:00:00Z', submittedAt: '2026-12-02T08:00:00Z', changedAt: '2026-12-17T08:00:00Z', ...over });
const page = (list) => async () => ({ ok: true, status: 200, json: async () => ({ applicants: list, nextCursor: null }) });

test('the light poll stores the checklist; a run with nothing new writes nothing', async () => {
  const db = await openDb(':memory:');
  await db.prepare("INSERT INTO channel_mode (channel, mode, changed_at) VALUES ('sis', 'live', '2026-12-17T00:00:00Z')").run();
  const docs = [{ kind: 'photo', label: 'Photo', state: 'missing' }, { kind: 'passport', label: 'Passport', state: 'accepted' }];
  const r = await syncSis(db, { env: ENV, light: true, fetchImpl: page([applicant({ documents: docs, documentsChangedAt: '2026-12-16T09:00:00Z' })]) });
  assert.equal(r.light, true);
  assert.equal(r.stored, 1);
  const row = await db.prepare('SELECT documents, documents_changed_at FROM sis_applicants WHERE reference = ?').get('ref-1');
  assert.deepEqual(JSON.parse(row.documents).map((d) => d.state), ['missing', 'accepted']);
  const before = await db.prepare("SELECT ran_at FROM sync_state WHERE name = 'sis'").get();
  await syncSis(db, { env: ENV, light: true, now: new Date('2026-12-17T09:00:00Z'), fetchImpl: page([]) });
  const after = await db.prepare("SELECT ran_at FROM sync_state WHERE name = 'sis'").get();
  assert.equal(after.ran_at, before.ran_at, 'an empty light run leaves the bookmark row untouched');
});

test('the person card reads the newest checklist; label + state only', () => {
  const d = sisDocumentsOf([
    { documents: '[{"kind":"photo","label":"Photo","state":"missing"}]', documents_changed_at: '2026-12-01T00:00:00Z' },
    { documents: '[{"kind":"passport","label":"Passport","state":"received"}]', documents_changed_at: '2026-12-10T00:00:00Z' },
    { documents: 'not json', documents_changed_at: '2026-12-15T00:00:00Z' },
  ]);
  assert.deepEqual(d, { changedAt: '2026-12-10T00:00:00Z', items: [{ kind: 'passport', label: 'Passport', state: 'received' }] });
  assert.equal(sisDocumentsOf([]), null);
});

test('crons: the 5-minute light poll beside the daily full run; the daily run also syncs the knowledge', () => {
  assert.ok(VERCEL.crons.some((c) => c.path === '/api/cron/sis-poll' && c.schedule === '*/5 * * * *'));
  assert.ok(VERCEL.crons.some((c) => c.path === '/api/cron/sis-sync' && c.schedule === '0 5 * * *'));
  const poll = fs.readFileSync(path.join(ROOT, 'api', 'cron', 'sis-poll.js'), 'utf8');
  assert.match(poll, /authoriseCron/);
  assert.match(poll, /light: true/);
  const daily = fs.readFileSync(path.join(ROOT, 'api', 'cron', 'sis-sync.js'), 'utf8');
  assert.match(daily, /syncKnowledge\(db\)/);
});

test('the card draws one chip per document; medical words are only "not in yet" or "received"', () => {
  assert.match(APP, /\$\{cStageSteps\(p\)\}\$\{cSisDocs\(p\)\}/);
  assert.match(APP, /function cSisDocs\(p\)/);
  assert.match(APP, /missing: \['not in yet'/);
  assert.match(APP, /requested_again: \['asked again'/);
  assert.match(APP, /\$\{inN\} of \$\{d\.items\.length\} in/);
  assert.ok(!/c-doc[^"]*#29a8df/.test(APP), 'data blue only through var(--c-sis)');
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

test('the knowledge-look route: refused for a non-admin; an admin without a token is told so, with what Intake holds', async (t) => {
  const { child, port } = await startServer({ SIS_API_TOKEN: '' });
  t.after(() => child.kill());
  const url = `http://127.0.0.1:${port}/api/admin/sis/knowledge-look`;
  assert.equal((await fetch(url, { headers: { 'x-acting-as': 'Ieva' } })).status, 403);
  const r = await fetch(url, { headers: { 'x-acting-as': 'Ritvars' } });
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.ok, false);
  assert.match(b.error, /SIS_API_TOKEN/);
  assert.equal(b.held.items, 0);
});

test('a stored row without documents gets them on the next read, and a document move is stored though changedAt did not move', async () => {
  const db = await openDb(':memory:');
  await db.prepare("INSERT INTO channel_mode (channel, mode, changed_at) VALUES ('sis', 'live', '2026-12-17T00:00:00Z')").run();
  await syncSis(db, { env: ENV, light: true, fetchImpl: page([applicant()]) });
  assert.equal((await db.prepare("SELECT documents FROM sis_applicants WHERE reference = 'ref-1'").get()).documents, null);
  const docs = [{ kind: 'photo', label: 'Photo', state: 'missing' }];
  const a = await syncSis(db, { env: ENV, light: true, fetchImpl: page([applicant({ documents: docs, documentsChangedAt: '2026-12-16T09:00:00Z' })]) });
  assert.equal(a.stored, 1, 'same changedAt, first checklist: stored');
  const moved = [{ kind: 'photo', label: 'Photo', state: 'received' }];
  const b = await syncSis(db, { env: ENV, light: true, fetchImpl: page([applicant({ documents: moved, documentsChangedAt: '2026-12-17T09:30:00Z' })]) });
  assert.equal(b.stored, 1, 'documents moved: stored');
  assert.match((await db.prepare("SELECT documents FROM sis_applicants WHERE reference = 'ref-1'").get()).documents, /received/);
  const c = await syncSis(db, { env: ENV, light: true, fetchImpl: page([applicant({ documents: moved, documentsChangedAt: '2026-12-17T09:30:00Z' })]) });
  assert.equal(c.stored, 0, 'nothing moved: not stored again');
});

test('the one-time fill: a full read with no bookmark gives stored rows their checklist; the bookmark never moves back; a second press stores nothing', async () => {
  const db = await openDb(':memory:');
  await db.prepare("INSERT INTO channel_mode (channel, mode, changed_at) VALUES ('sis', 'live', '2026-12-17T00:00:00Z')").run();
  await syncSis(db, { env: ENV, fetchImpl: page([applicant()]) });
  await db.prepare("UPDATE sync_state SET value = '2026-12-18T00:00:00.000Z' WHERE name = 'sis'").run();
  const urls = [];
  const docs = [{ kind: 'photo', label: 'Photo', state: 'missing' }];
  const fetchImpl = async (url) => { urls.push(String(url)); return { ok: true, status: 200, json: async () => ({ applicants: [applicant({ documents: docs, documentsChangedAt: '2026-12-16T09:00:00Z' })], nextCursor: null }) }; };
  const a = await syncSis(db, { env: ENV, full: true, fetchImpl });
  assert.doesNotMatch(urls[0], /since=/, 'no bookmark on a full read');
  assert.equal(a.stored, 1);
  assert.match((await db.prepare("SELECT documents FROM sis_applicants WHERE reference = 'ref-1'").get()).documents, /Photo/);
  assert.equal((await db.prepare("SELECT value FROM sync_state WHERE name = 'sis'").get()).value, '2026-12-18T00:00:00.000Z', 'the bookmark did not move back');
  const b = await syncSis(db, { env: ENV, full: true, fetchImpl });
  assert.equal(b.stored, 0, 'idempotent');
});

test('the fill route: admins only; {"full": true} without a token says so and crashes nothing', async (t) => {
  const { child, port } = await startServer({ SIS_API_TOKEN: '' });
  t.after(() => child.kill());
  const url = `http://127.0.0.1:${port}/api/admin/sis/sync`;
  const opts = (who) => ({ method: 'POST', headers: { 'x-acting-as': who, 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }, body: JSON.stringify({ full: true }) });
  assert.equal((await fetch(url, opts('Ieva'))).status, 403);
  const r = await fetch(url, opts('Ritvars'));
  assert.equal(r.status, 200);
  const j = await r.json();
  // a fresh copy has the SIS channel off: nothing runs, nothing breaks
  assert.ok(j.ok === false || j.ran === false, JSON.stringify(j));
});
