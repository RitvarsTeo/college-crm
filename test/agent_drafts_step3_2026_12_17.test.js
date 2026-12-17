// AGENT STEP 3 (his GO + pick D3, 17.12.2026): drafts answer only from the SIS knowledge, cite real ids, hand over when
// they cannot, never reach the applicant, are kept with the approver at Send, and are made by themselves once per real
// Academy enquiry. Every client is a fake: no test touches the network. Invented names and addresses.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { draftReply, openDraft, markDraftSent, clearDraft, resetKnowledgeCache, DRAFT_SYSTEM, DRAFT_MODEL } from '../src/agent.js';
import { runAutoDrafts, newEnquiries } from '../src/agentdrafts.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const AGENT_SRC = fs.readFileSync(path.join(ROOT, 'src', 'agent.js'), 'utf8');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
const VERCEL = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
const GATE = { ANTHROPIC_API_KEY: 'test-key-not-real', AGENT_PERSONAL_DATA: 'on' };
const NOW = new Date('2026-12-17T10:00:00Z');
const ago = (h) => new Date(NOW.getTime() - h * 3600_000).toISOString();

function fake(answer) {
  const f = { calls: [], make: null };
  f.make = () => ({ beta: { messages: { create: async (req) => { f.calls.push(req); if (answer instanceof Error) throw answer; return typeof answer === 'function' ? answer(req) : answer; } } } });
  return f;
}
const json = (o, extra = {}) => ({ model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 900, output_tokens: 120, cache_read_input_tokens: 800 },
  content: [{ type: 'text', text: JSON.stringify(o) }], ...extra });
const ok = (over = {}) => json({ text: 'Hello, we still need your photo.', knowledgeIds: ['art-docs'], couldAnswer: true, needsHuman: false, lang: 'en', reason: '', ...over });

async function seeded({ knowledge = true } = {}) {
  resetKnowledgeCache();
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO people (id, name, email, programme, status, created_at) VALUES ('p1', 'Ada Example', 'ada@example.test', 'NAV', 'Contacted', ?)`).run(ago(100));
  await db.prepare(`INSERT INTO people (id, name, email, programme, status, created_at) VALUES ('p2', 'Bo Example', 'bo@example.test', 'NAV', 'Admitted', ?)`).run(ago(100));
  await db.prepare(`INSERT INTO people (id, name, programme, status, created_at) VALUES ('p3', 'No Email Example', 'NAV', 'Contacted', ?)`).run(ago(100));
  for (const [pid, state, h] of [['p1', 'qualified', 2], ['p2', 'qualified', 2], ['p3', 'new', 2]]) {
    const r = await db.prepare(`INSERT INTO inbound (channel, received_at, surface_at, suggested, state, person_id, body) VALUES ('gmail', ?, ?, 'warm', ?, ?, 'Which documents do I still need?')`).run(ago(h), ago(h), state, pid);
    await db.prepare(`INSERT INTO inbound_line (inbound_id, seq, channel, received_at, kind, body) VALUES (?, 1, 'gmail', ?, 'message', 'Which documents do I still need?')`).run(Number(r.lastInsertRowid), ago(h));
  }
  // filtered mail: archived, never drafted
  const f = await db.prepare(`INSERT INTO inbound (channel, received_at, surface_at, suggested, state, person_id, body, archive_reason) VALUES ('gmail', ?, ?, 'raw', 'archived', 'p1', 'newsletter', 'Filtered automatically')`).run(ago(1), ago(1));
  await db.prepare(`INSERT INTO inbound_line (inbound_id, seq, channel, received_at, kind, body) VALUES (?, 1, 'gmail', ?, 'message', 'newsletter')`).run(Number(f.lastInsertRowid), ago(1));
  await db.prepare(`INSERT INTO sis_applicants (reference, application_id, status, changed_at, person_id, documents, synced_at) VALUES ('r1', 'a1', 'submitted', ?, 'p1', ?, ?)`)
    .run(ago(5), JSON.stringify([{ kind: 'photo', label: 'Photo', state: 'requested_again' }, { kind: 'medical_certificate', label: 'Medical certificate', state: 'missing' }]), ago(5));
  if (knowledge) {
    for (const [id, title] of [['art-docs', 'Documents you need to apply'], ['fact-fees', 'Fees']]) {
      await db.prepare(`INSERT INTO sis_knowledge (id, source, topic, title_en, title_lv, text_en, text_lv, version, synced_at) VALUES (?, 'article', 'documents', ?, ?, 'text ' || ?, 'teksts', '1', ?)`).run(id, title, title, id, ago(1));
    }
    await db.prepare("INSERT INTO sync_state (name, value, ran_at) VALUES ('sis_knowledge', 'v1', ?)").run(ago(1));
  }
  return db;
}

test('the request: knowledge in the system prompt behind a cache breakpoint, the applicant row after it, no college facts in code', async () => {
  const db = await seeded();
  const f = fake(ok());
  const r = await draftReply(db, 'p1', { env: GATE, makeClient: f.make, now: NOW });
  assert.equal(r.status, 200);
  const q = f.calls[0];
  assert.equal(q.model, DRAFT_MODEL());
  assert.equal(q.model, CFG.agent.model, 'the model id comes from configuration');
  assert.equal(q.system.length, 2);
  assert.equal(q.system[0].text, DRAFT_SYSTEM);
  assert.deepEqual(q.system[1].cache_control, { type: 'ephemeral' });
  assert.match(q.system[1].text, /art-docs/);
  assert.equal(q.output_config.format.type, 'json_schema');
  const user = q.messages[0].content;
  assert.match(user, /"sisStatus":"submitted"/);
  assert.match(user, /"label":"Photo","state":"requested_again"/);
  assert.ok(!/ada@example\.test/.test(user), 'no email address in the request');
  assert.ok(!/programmes/.test(user), 'no programme list from config');
  assert.ok(!/CFG\.programmes/.test(AGENT_SRC.slice(AGENT_SRC.indexOf('reply drafts --'))), 'the draft code never reads the programme list');
});

test('a ready draft: real cited ids only, kept, shown on the person page with the titles', async () => {
  const db = await seeded();
  const r = await draftReply(db, 'p1', { env: GATE, makeClient: fake(ok({ knowledgeIds: ['art-docs', 'made-up-id'] })).make, now: NOW, by: 'Staff A' });
  assert.equal(r.draft.status, 'ready');
  assert.deepEqual(r.draft.cites, [{ id: 'art-docs', title: 'Documents you need to apply' }]);
  const row = await db.prepare('SELECT status, cited_ids, made_by, cache_read_tokens, lang FROM agent_drafts').get();
  assert.deepEqual([row.status, row.cited_ids, row.made_by, row.cache_read_tokens, row.lang], ['ready', '["art-docs"]', 'Staff A', 800, 'en']);
  const open = await openDraft(db, 'p1');
  assert.equal(open.text, 'Hello, we still need your photo.');
  assert.equal(open.cites[0].title, 'Documents you need to apply');
});

test('handover, never text: no real citation, could not answer, needs a person, refusal, API error, no knowledge', async () => {
  const cases = [
    [ok({ knowledgeIds: ['made-up-id'] }), /named no real SIS knowledge item/],
    [ok({ couldAnswer: false, text: '', reason: 'They ask about instalments.' }), /instalments/],
    [ok({ needsHuman: true, text: 'x', reason: 'They want to speak to a person.' }), /speak to a person/],
    [json({}, { stop_reason: 'refusal' }), /could not draft/],
    [Object.assign(new Error('boom'), { status: 529 }), /not reachable/],
  ];
  for (const [answer, re] of cases) {
    const db = await seeded();
    const r = await draftReply(db, 'p1', { env: GATE, makeClient: fake(answer).make, now: NOW });
    assert.equal(r.status, 200);
    assert.equal(r.draft.status, 'handover');
    assert.equal(r.draft.text, '');
    assert.match(r.draft.reason, re);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM agent_drafts WHERE status = 'handover' AND text IS NULL").get()).n, 1);
  }
  const db = await seeded({ knowledge: false });
  const f = fake(ok());
  const r = await draftReply(db, 'p1', { env: GATE, makeClient: f.make, now: NOW });
  assert.equal(r.draft.status, 'handover');
  assert.equal(f.calls.length, 0, 'no knowledge = no API call');
});

test('both languages: the answer language is kept; the prompt says reply in their language', async () => {
  const db = await seeded();
  const r = await draftReply(db, 'p1', { env: GATE, makeClient: fake(ok({ lang: 'lv', text: 'Labdien, mums vēl vajag jūsu foto.' })).make, now: NOW });
  assert.equal(r.draft.lang, 'lv');
  assert.match(DRAFT_SYSTEM, /language the person wrote their latest message in/);
  assert.match(DRAFT_SYSTEM, /Never mention anything medical beyond/);
});

test('Send keeps the draft as sent with the approver and whether it was edited; Clear keeps it as cleared', async () => {
  const db = await seeded();
  const r = await draftReply(db, 'p1', { env: GATE, makeClient: fake(ok()).make, now: NOW });
  await markDraftSent(db, 'p1', { draftId: r.draft.id, by: 'Staff B', text: 'Hello, we still need your photo. Thanks!' });
  const row = await db.prepare('SELECT status, sent_by, edited FROM agent_drafts WHERE id = ?').get(r.draft.id);
  assert.deepEqual([row.status, row.sent_by, row.edited], ['sent', 'Staff B', 1]);
  assert.equal(await openDraft(db, 'p1'), null);
  const r2 = await draftReply(db, 'p1', { env: GATE, makeClient: fake(ok()).make, now: NOW });
  assert.equal(await clearDraft(db, 'p1', { by: 'Staff C' }), 1);
  assert.equal((await db.prepare('SELECT status FROM agent_drafts WHERE id = ?').get(r2.draft.id)).status, 'cleared');
});

test('by themselves: only open people with an email, waiting on us, on live cards; once per message; off without the gates', async () => {
  const db = await seeded();
  assert.deepEqual((await newEnquiries(db, ago(48))).map((e) => e.person_id).sort(), ['p1', 'p2', 'p3'], 'archived (filtered) lines never count');
  const f = fake(ok());
  const a = await runAutoDrafts(db, { env: GATE, now: NOW, makeClient: f.make });
  assert.equal(a.drafted, 1, 'only p1: p2 is Admitted, p3 has no email');
  assert.equal(a.skipped, 2);
  assert.equal(f.calls.length, 1);
  const again = await runAutoDrafts(db, { env: GATE, now: NOW, makeClient: f.make });
  assert.equal(f.calls.length, 1, 'the same message is never drafted twice');
  assert.equal(again.found, 0);
  const none = await runAutoDrafts(await seeded(), { env: { ANTHROPIC_API_KEY: 'k' }, now: NOW, makeClient: f.make });
  assert.equal(none.ran, false);
});

test('two handovers in a row with no staff reply between: the Agent stops drafting that person by itself', async () => {
  const db = await seeded();
  const nope = fake(ok({ couldAnswer: false, text: '', reason: 'Not covered.' }));
  await draftReply(db, 'p1', { env: GATE, makeClient: nope.make, now: NOW });
  await draftReply(db, 'p1', { env: GATE, makeClient: nope.make, now: NOW });
  const r = await runAutoDrafts(db, { env: GATE, now: NOW, makeClient: nope.make });
  assert.equal(r.drafted + r.handovers, 0);
  assert.equal(nope.calls.length, 2);
});

test('the cron: every 10 minutes in the working day, 300 s, CRON_SECRET; the card strip and the Send carry the draft id', () => {
  assert.ok(VERCEL.crons.some((c) => c.path === '/api/cron/agent-drafts' && c.schedule === '*/10 5-15 * * *'));
  assert.equal(VERCEL.functions['api/cron/agent-drafts.js'].maxDuration, 300);
  const cron = fs.readFileSync(path.join(ROOT, 'api', 'cron', 'agent-drafts.js'), 'utf8');
  assert.match(cron, /authoriseCron/);
  assert.match(APP, /function cDraftStrip\(p\)/);
  assert.match(APP, /Agent: please answer this one yourself/);
  assert.match(APP, /draftId: t\.dataset\.draft \|\| null/);
  assert.match(APP, /Answers from/);
});

test('every link and address must come from a cited item: one that does not = handover (not stripped)', async () => {
  const db = await seeded();
  await db.prepare("UPDATE sis_knowledge SET text_en = 'Upload them in your application at apply.example.test under Documents.' WHERE id = 'art-docs'").run();
  resetKnowledgeCache();
  const good = await draftReply(db, 'p1', { env: GATE, makeClient: fake(ok({ text: 'Please upload it at https://apply.example.test/ under Documents.' })).make, now: NOW });
  assert.equal(good.draft.status, 'ready', 'a link from the cited item is fine');
  for (const text of ['See www.other.example.test for more.', 'Upload it at apply.example.test or write to someone@other.example.test.']) {
    const bad = await draftReply(db, 'p1', { env: GATE, makeClient: fake(ok({ text })).make, now: NOW });
    assert.equal(bad.draft.status, 'handover', text);
    assert.match(bad.draft.reason, /link or address that is not in the SIS knowledge/);
    assert.equal(bad.draft.text, '');
  }
  // a link that lives only in an item the draft did NOT cite still counts as unsupported
  await db.prepare("UPDATE sis_knowledge SET text_en = 'Fees are on fees.example.test' WHERE id = 'fact-fees'").run();
  resetKnowledgeCache();
  const uncited = await draftReply(db, 'p1', { env: GATE, makeClient: fake(ok({ text: 'See fees.example.test.' })).make, now: NOW });
  assert.equal(uncited.draft.status, 'handover');
});
