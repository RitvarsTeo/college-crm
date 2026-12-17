// AGENT PHASE 1 (15.12.2026, HIS PICK "Analītiķis + melnraksti"): the weekly analyst and reply drafts on the Claude API.
// Two gates, both off by default. Every client here is a fake: no test touches the network. Invented names and addresses.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { agentState, clientFor, runAnalyst, draftReply, latestRun, analystInput, looksPersonal, checkResult,
  MODEL, BETAS, NOT_CONNECTED, NO_PERSONAL, ANALYST_SCHEMA } from '../src/agent.js';
import { start, adminCookie, userCookie, post, ROOT } from './security_helpers.js';

const KEY = { ANTHROPIC_API_KEY: 'test-key-not-real' };
const GATE = { ...KEY, AGENT_PERSONAL_DATA: 'on' };

// a fake SDK: counts constructions and calls, keeps every request, answers what it is told
function fakeFactory(answer) {
  const f = { made: 0, calls: [], make: null };
  f.make = () => { f.made += 1; return { beta: { messages: { create: async (req) => { f.calls.push(req); return typeof answer === 'function' ? answer(req) : answer; } } } }; };
  return f;
}
const textAnswer = (text, extra = {}) => ({ model: MODEL, stop_reason: 'end_turn', usage: { input_tokens: 1200, output_tokens: 300 },
  content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }], ...extra });

// seeded people with everything personal the analyst must never carry
const SECRET = { name: 'Zelmira Quintessa-Example', email: 'zelmira.q@example.test', phone: '+37129998877',
  message: 'I want to ask about the bosun scholarship for my nephew', note: 'Called twice, prefers evenings', closedNote: 'went to her cousin in Tallinn' };
async function seeded() {
  const db = await openDb(':memory:');
  const now = new Date();
  const d = (days) => new Date(now.getTime() - days * 86400000).toISOString();
  await db.prepare(`INSERT INTO people (id, name, email, phone, programme, status, source_channel, created_at, notes, first_channel)
    VALUES ('p1', ?, ?, ?, 'NAV', 'Contacted', 'website', ?, ?, 'website')`).run(SECRET.name, SECRET.email, SECRET.phone, d(10), SECRET.note);
  await db.prepare(`INSERT INTO people (id, name, email, status, programme, source_channel, created_at, closed_reason, closed_note)
    VALUES ('p2', 'Another Example', 'another@example.test', 'Not proceeding', 'Typed free text programme', 'a free text channel', ?, 'A reason typed by hand', ?)`).run(d(20), SECRET.closedNote);
  await db.prepare(`INSERT INTO people (id, name, email, status, programme, created_at, admitted_at) VALUES ('p3', 'Third Example', 'third@example.test', 'Admitted', 'ENG', ?, ?)`).run(d(30), d(5));
  const r = await db.prepare(`INSERT INTO inbound (channel, received_at, surface_at, suggested, state, person_id, body, contact_name, contact_email, contact_phone)
    VALUES ('website', ?, ?, 'warm', 'qualified', 'p1', ?, ?, ?, ?)`).run(d(2), d(2), SECRET.message, SECRET.name, SECRET.email, SECRET.phone);
  await db.prepare(`INSERT INTO inbound_line (inbound_id, seq, channel, received_at, kind, body) VALUES (?, 1, 'website', ?, 'message', ?)`)
    .run(Number(r.lastInsertRowid), d(2), SECRET.message);
  await db.prepare(`INSERT INTO survey_invites (person_id, kind, created_at, sent_at, answered_at, answers, ease, found) VALUES ('p3', 'admitted', ?, ?, ?, ?, 4, 'Website')`)
    .run(d(5), d(5), d(4), JSON.stringify({ slow: 'the visa letter from ' + SECRET.name, ease: 4, found: 'Website' }));
  return db;
}

test('NO KEY = not connected: zero client constructions, zero calls, 409 with the plain words', async () => {
  const db = await seeded();
  const f = fakeFactory(textAnswer('{}'));
  assert.deepEqual(agentState({}), { connected: false, personal: false });
  assert.deepEqual(agentState({ AGENT_PERSONAL_DATA: 'on' }), { connected: false, personal: false }, 'the gate alone opens nothing');
  assert.equal(clientFor({}, f.make), null);
  assert.deepEqual(await runAnalyst(db, { env: {}, makeClient: f.make }), { status: 409, error: NOT_CONNECTED });
  assert.deepEqual(await draftReply(db, 'p1', { env: { AGENT_PERSONAL_DATA: 'on' }, makeClient: f.make }), { status: 409, error: NOT_CONNECTED });
  assert.equal(f.made, 0, 'no client was built');
  assert.equal(f.calls.length, 0, 'no call was made');
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM agent_runs').get()).n, 0, 'nothing stored');
});

test('KEY WITHOUT THE GATE: the analyst sends only anonymised aggregates (no name, address, phone, message, note or written answer)', async () => {
  const db = await seeded();
  const f = fakeFactory(textAnswer(JSON.stringify({ waitLongest: [{ where: 'Contacted', number: 3, basedOn: 'people.arrived' }], dropOff: [],
    fixes: [{ fix: 'a', number: 3, basedOn: 'people.arrived' }, { fix: 'b', number: 1, basedOn: 'people.admitted' }, { fix: 'c', number: 999, basedOn: 'made up' }] })));
  const r = await runAnalyst(db, { env: KEY, makeClient: f.make, by: 'Ritvars' });
  assert.equal(r.status, 200);
  assert.equal(f.calls.length, 1);
  const sent = JSON.stringify(f.calls[0]);
  for (const v of Object.values(SECRET)) assert.ok(!sent.includes(v), 'absent from the payload: ' + v);
  for (const v of ['Zelmira', 'example.test', '29998877', 'Another Example', 'Typed free text programme', 'a free text channel', 'A reason typed by hand', 'visa letter'])
    assert.ok(!sent.includes(v), 'absent from the payload: ' + v);
  assert.ok(!looksPersonal(f.calls[0].messages));
  // the request: the model, the fallbacks beta, adaptive thinking, effort high, structured output, 16000 tokens
  const q = f.calls[0];
  assert.equal(q.model, 'claude-opus-5-5');
  assert.deepEqual(q.betas, BETAS);
  assert.deepEqual(q.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(q.fallbacks, 'default');
  assert.deepEqual(q.thinking, { type: 'adaptive' });
  assert.equal(q.output_config.effort, 'high');
  assert.deepEqual(q.output_config.format, { type: 'json_schema', schema: ANALYST_SCHEMA });
  assert.equal(q.max_tokens, 16000);
  assert.match(q.system, /Use ONLY the numbers in the JSON\. Never invent/);
  assert.match(q.system, /exactly 3 proposed fixes/);
  // the run is kept: what was sent, the answer with its check, tokens
  const L = await latestRun(db);
  assert.equal(L.ranBy, 'Ritvars');
  assert.equal(L.outputTokens, 300);
  assert.equal(L.result.fixes.length, 3);
  assert.deepEqual(L.result.check.unknownNumbers, [999], 'a number not in the figures sent is flagged');
  assert.equal(L.result.check.ok, false);
  const stored = (await db.prepare('SELECT input_summary FROM agent_runs').get()).input_summary;
  assert.equal(stored, JSON.stringify(await analystInput(db)), 'the input kept is exactly what was sent');
  // drafts stay closed without the gate, and make no call
  const n = f.calls.length;
  assert.deepEqual(await draftReply(db, 'p1', { env: KEY, makeClient: f.make }), { status: 409, error: NO_PERSONAL });
  assert.equal(f.calls.length, n);
});

test('KEY AND THE GATE: a draft request carries the conversation; the draft waits for staff, nothing is sent', async () => {
  const db = await seeded();
  await db.prepare(`INSERT INTO sis_knowledge (id, source, topic, title_en, text_en, version, synced_at) VALUES ('k1', 'article', 'scholarships', 'Scholarships', 'About scholarships', '1', ?)`).run(new Date().toISOString());
  await db.prepare("INSERT INTO sync_state (name, value, ran_at) VALUES ('sis_knowledge', 'v1', ?)").run(new Date().toISOString());
  const f = fakeFactory(textAnswer(JSON.stringify({ text: 'Labdien! Paldies par jautājumu.', knowledgeIds: ['k1'], couldAnswer: true, needsHuman: false, lang: 'lv', reason: '' })));
  const before = (await db.prepare('SELECT COUNT(*) n FROM mail_sent').get()).n;
  const r = await draftReply(db, 'p1', { env: GATE, makeClient: f.make });
  assert.equal(r.status, 200);
  assert.equal(r.draft.status, 'ready');
  assert.equal(r.draft.text, 'Labdien! Paldies par jautājumu.');
  const q = f.calls[0];
  assert.ok(JSON.stringify(q.messages).includes(SECRET.message), 'the message is in the request');
  assert.equal(q.output_config.effort, 'medium');
  assert.deepEqual(q.thinking, { type: 'adaptive' });
  assert.equal(q.fallbacks, 'default');
  assert.deepEqual(q.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(q.max_tokens, 16000);
  assert.match(q.system[0].text, /language the person wrote/);
  assert.match(q.system[0].text, /Never promise a place/);
  assert.match(q.system[0].text, /Admissions team/);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM mail_sent').get()).n, before, 'a draft sends nothing');
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM agent_runs').get()).n, 0, 'no analyst run');
});

test('stop_reason is read before the content: a refusal or a cut-off answer is an error, never a draft or a result', async () => {
  const db = await seeded();
  const refused = fakeFactory(textAnswer('partial', { stop_reason: 'refusal', stop_details: { category: null } }));
  // a refused draft is a handover for staff (Agent step 3, 17.12.2026), never text for the applicant
  { const d = await draftReply(db, 'p1', { env: GATE, makeClient: refused.make }); assert.equal(d.status, 200); assert.equal(d.draft.status, 'handover'); assert.equal(d.draft.text, ''); }
  const cut = fakeFactory(textAnswer('{"waitLongest":', { stop_reason: 'max_tokens' }));
  const r = await runAnalyst(db, { env: KEY, makeClient: cut.make });
  assert.equal(r.status, 502);
  assert.match(r.run.error, /cut off/);
  assert.equal((await latestRun(db)).error, r.run.error, 'the failed run is kept with its error');
  const boom = { make: () => ({ beta: { messages: { create: async () => { throw Object.assign(new Error('x'), { status: 529 }); } } } }) };
  assert.equal((await runAnalyst(db, { env: KEY, makeClient: boom.make })).status, 502);
});

test('the check: exactly three fixes, and every number one of the input\'s', () => {
  const input = { a: 3, b: { c: [7, 12.5] } };
  assert.equal(checkResult({ waitLongest: [{ number: 12.5 }], dropOff: [], fixes: [{ number: 3 }, { number: 7 }, { number: 3 }] }, input).ok, true);
  assert.equal(checkResult({ waitLongest: [], dropOff: [], fixes: [{ number: 3 }] }, input).threeFixes, false);
  assert.ok(looksPersonal({ x: 'write to someone@example.test' }));
  assert.ok(looksPersonal({ x: '+37120000000' }));
  assert.ok(!looksPersonal({ period: { from: '2026-09-17', to: '2026-12-15' }, n: 1234567 }));
});

test('the routes on a running copy: no key = 409 "not connected"; admins only for the panel; a session for everything', async (t) => {
  const s = await start({ ANTHROPIC_API_KEY: '', AGENT_PERSONAL_DATA: 'on' });
  t.after(() => s.child.kill());
  const admin = adminCookie();
  const run = await post(s, '/api/agent/run', { cookie: admin });
  assert.equal(run.status, 409);
  assert.deepEqual(await run.json(), { error: NOT_CONNECTED });
  const draft = await post(s, '/api/people/x1/draft', { cookie: admin });
  assert.equal(draft.status, 409);
  assert.deepEqual(await draft.json(), { error: NOT_CONNECTED });
  const panel = await fetch(s.base + '/api/agent', { headers: { cookie: admin } });
  assert.equal(panel.status, 200);
  assert.deepEqual((await panel.json()).state, { connected: false, personal: false });
  assert.equal((await post(s, '/api/agent/run', { cookie: userCookie() })).status, 403, 'a user is not an admin');
  assert.equal((await fetch(s.base + '/api/agent', { headers: { cookie: userCookie() } })).status, 403);
  for (const p of ['/api/agent/run', '/api/people/x1/draft']) assert.equal((await post(s, p)).status, 401, p + ' needs a session');
});

test('wiring: the SDK is a dependency, the weekly cron demands CRON_SECRET and builds nothing without the key, the page shows the gates', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.dependencies['@anthropic-ai/sdk']);
  const cron = fs.readFileSync(path.join(ROOT, 'api', 'cron', 'agent-weekly.js'), 'utf8');
  const h = cron.slice(cron.indexOf('export default'));
  assert.ok(h.indexOf('authoriseCron(') < h.indexOf('agentState(') && h.indexOf('agentState(') < h.indexOf('cronDb('), 'secret first, then the key, then the database');
  const v = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.deepEqual(v.crons.find((c) => c.path === '/api/cron/agent-weekly'), { path: '/api/cron/agent-weekly', schedule: '0 6 * * 1' }, 'once a week');
  const app = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
  assert.match(app, /Agent: not connected/);
  assert.match(app, /if \(!a\.drafts\) return '';/, 'Draft a reply only with both gates on');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'agent.js'), 'utf8');
  assert.ok(!/—/.test(src) && !/—/.test(app.slice(app.indexOf('function cDraftBtn'), app.indexOf('function cDraftBtn') + 3000)), 'no em dashes');
});

test('egress: the Claude API is reached from ONE module (src/agent.js), and its database reads are small and named', () => {
  const users = [];
  for (const d of ['src', 'lib', 'api']) {
    const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p); else if (/\.m?js$/.test(e.name) && /@anthropic-ai\/sdk|api\.anthropic\.com/.test(fs.readFileSync(p, 'utf8'))) users.push(path.relative(ROOT, p).replace(/\\/g, '/')); } };
    walk(path.join(ROOT, d));
  }
  assert.deepEqual(users, ['src/agent.js']);
  const src = fs.readFileSync(path.join(ROOT, 'src', 'agent.js'), 'utf8');
  assert.match(src, /FROM agent_runs\s+WHERE kind = 'analyst' ORDER BY id DESC LIMIT 1/, 'the panel reads one row');
});

test('time: an effort-high run fits the function (300 s on the Pro plan), and every cron file has exactly one settings key', () => {
  const v = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const SRC = fs.readFileSync(path.join(ROOT, 'src', 'agent.js'), 'utf8');
  const { TIMEOUT_MS, FUNCTION_SECONDS } = AGENT_CONSTS(SRC);
  assert.equal(v.functions['api/index.js'].maxDuration, FUNCTION_SECONDS, 'Run now and the draft run inside the app function');
  assert.equal(v.functions['api/cron/agent-weekly.js'].maxDuration, FUNCTION_SECONDS, 'the weekly analyst');
  assert.equal(v.functions['api/cron/agent-drafts.js'].maxDuration, FUNCTION_SECONDS, 'the drafts by themselves');
  assert.ok(FUNCTION_SECONDS <= 800, 'the Pro plan ceiling');
  assert.ok(TIMEOUT_MS <= (FUNCTION_SECONDS - 20) * 1000, 'the call gives up before the function is stopped');
  assert.match(SRC, /maxRetries: 0/, 'no retry that would run past the end');
  // brace and star globs only (what vercel.json uses here): each file in api/cron is matched by ONE key, so no
  // precedence question arises; the other crons keep their 60 s guard
  const re = (g) => new RegExp('^' + g.replace(/[.]/g, '\\.').replace(/\{([^}]+)\}/g, (_, a) => '(' + a.split(',').join('|') + ')').replace(/\*/g, '[^/]*') + '$');
  const keys = Object.keys(v.functions);
  for (const f of fs.readdirSync(path.join(ROOT, 'api', 'cron')).filter((n) => n.endsWith('.js'))) {
    const hits = keys.filter((k) => re(k).test('api/cron/' + f));
    assert.equal(hits.length, 1, `${f}: ${hits.join(', ')}`);
    // the reply drafts by themselves (Agent step 3, 17.12.2026) call the API like the weekly analyst: the same 300 s
    if (f !== 'agent-weekly.js' && f !== 'agent-drafts.js') assert.equal(v.functions[hits[0]].maxDuration, 60, f);
  }
  for (const k of keys) assert.ok(fs.readdirSync(path.join(ROOT, 'api', 'cron')).some((f) => re(k).test('api/cron/' + f)) || k === 'api/index.js', `${k} matches a file`);
});
const AGENT_CONSTS = (src) => ({
  TIMEOUT_MS: Number(src.match(/export const TIMEOUT_MS = ([\d_]+);/)[1].replace(/_/g, '')),
  FUNCTION_SECONDS: Number(src.match(/export const FUNCTION_SECONDS = (\d+);/)[1]),
});
