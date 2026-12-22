// ASK INTAKE AGENT (22.12.2026, src/ask.js): seven fixed read-only tools, checkAnswer, ask_log, the two gates, and the
// cadet's pure parts (src/assets/ask-agent.js). Every Claude client here is a fake: no test touches the network.
// Invented names and addresses only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { openDb } from '../src/db.js';
import { ask, levelOf, grantOf, namesOf, runTool, validateArgs, checkAnswer, refBook, askLog, readQuestion, suggestionBody, TOOLS, REFUSED, SUGGESTION_MARK } from '../src/ask.js';
import { NOT_CONNECTED } from '../src/agent.js';
import { ROOT } from './security_helpers.js';

const KEY = { ANTHROPIC_API_KEY: 'test-key-not-real' };
const NOW = new Date('2026-12-22T10:00:00Z');
const ago = (days) => new Date(NOW.getTime() - days * 86400000).toISOString();
const SECRET = { name: 'Quilla Examplewood', email: 'quilla.e@example.test', phone: '+37129990011' };

async function seeded() {
  const db = await openDb(':memory:');
  const add = (id, name, status, created, last, owner = 'Admissions', extra = {}) => db.prepare(`INSERT INTO people (id, name, email, phone, status, owner,
    created_at, last_contact_at, first_channel, source_channel) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, name, extra.email || null, extra.phone || null,
    status, owner, created, last, extra.ch || 'website', extra.ch || 'website');
  await add('p1', SECRET.name, 'Contacted', ago(40), ago(30), 'Admissions', { email: SECRET.email, phone: SECRET.phone });
  await add('p2', 'Bram Sample', 'Contacted', ago(20), ago(5));
  await add('p3', 'Cyra Placeholder', 'Contacted', ago(25), ago(20), 'Marketing');
  await add('p4', 'Dov Fixture', 'Application', ago(60), ago(2));
  await add('p5', 'Esk Testcase', 'Admitted', ago(90), ago(10));
  await add('p6', 'Old Year', 'New', '2025-03-01T10:00:00Z', '2025-03-02T10:00:00Z', 'Admissions', { ch: 'instagram' });
  await db.prepare(`INSERT INTO events (person_id, kind, channel, direction, occurred_at, body) VALUES ('p1', 'channel', 'email', 'in', ?, ?)`)
    .run(ago(30), 'a private message from ' + SECRET.name);
  await db.prepare(`INSERT INTO events (person_id, kind, occurred_at, new_value) VALUES ('p4', 'status', ?, 'Application')`).run(ago(3));
  await db.prepare(`INSERT INTO tasks (person_id, label, due_at, owner, created_at) VALUES ('p1', 'Call back', ?, 'Admissions', ?)`).run(ago(2), ago(10));
  await db.prepare(`INSERT INTO sis_applicants (reference, application_id, status, changed_at, synced_at, person_id, documents) VALUES ('R1', 'A1', 'submitted', ?, ?, 'p4', ?)`)
    .run(ago(3), ago(3), JSON.stringify([{ kind: 'passport', label: 'Passport', state: 'missing' }, { kind: 'photo', label: 'Photo', state: 'accepted' }]));
  return db;
}
const ctxOf = (level = 'user', queue = null, years = [2026]) => ({ refs: refBook(), stories: new Map(), grant: grantOf(level), queue, now: NOW, years });

// a fake SDK: plays a script of answers, keeps every request
function fake(script) {
  const f = { made: 0, calls: [], make: null };
  f.make = () => { f.made += 1; let i = 0; return { beta: { messages: { create: async (req) => { f.calls.push(structuredClone(req)); const s = script[Math.min(i, script.length - 1)]; i += 1; return typeof s === 'function' ? s(req, f) : s; } } } }; };
  return f;
}
const toolUse = (name, input, id = 'tu1') => ({ model: 'claude-opus-5-5', stop_reason: 'tool_use', usage: { input_tokens: 900, output_tokens: 40 },
  content: [{ type: 'thinking', thinking: '' }, { type: 'tool_use', id, name, input }] });
const final = (obj) => ({ model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 1500, output_tokens: 200 },
  content: [{ type: 'text', text: JSON.stringify(obj) }] });
// the answer reads the refs the tool really gave (from the tool_result in the last request)
const lastResult = (req) => JSON.parse(req.messages[req.messages.length - 1].content[0].content);

test('the tools: stage waits per open stage, over the chosen years, with refs for the people behind each count', async () => {
  const db = await seeded();
  const ctx = ctxOf();
  const r = await runTool(db, 'stage_waits', {}, ctx);
  const contacted = r.result.rows.find((x) => x.stage === 'Contacted');
  assert.equal(contacted.people, 3);
  assert.equal(contacted.medianDays, 20);
  assert.equal(contacted.overTarget, 2, 'p1 (30 days) and p3 (20 days) wait longer than 14 days');
  assert.deepEqual(ctx.refs.book.get(contacted.overTargetRef).ids.sort(), ['p1', 'p3']);
  assert.equal(r.result.rows.find((x) => x.stage === 'New').people, 0, '2025 is out of the chosen year');
  const all = await runTool(db, 'stage_waits', { years: [2025, 2026] }, ctxOf());
  assert.equal(all.result.rows.find((x) => x.stage === 'New').people, 1);
  assert.ok(!r.result.rows.some((x) => ['Admitted', 'Not proceeding'].includes(x.stage)), 'open stages only');
});

test('the tools: stuck, owners, SIS documents, funnel, response times; a person only through a ref this answer made', async () => {
  const db = await seeded();
  const ctx = ctxOf();
  const stuck = await runTool(db, 'stuck_by_stage', { stage: 'Contacted', limit: 2 }, ctx);
  assert.deepEqual(stuck.result.rows.map((x) => x.daysSinceLastContact), [30, 20]);
  assert.equal(stuck.result.rows[0].nextStep.overdue, true);
  assert.ok(!('name' in stuck.result.rows[0]), 'gate off: no name');
  const story = await runTool(db, 'person_story', { ref: stuck.result.rows[0].ref }, ctx);
  assert.equal(story.result.stage, 'Contacted');
  assert.equal(story.result.events[0].channel, 'email');
  assert.ok(!JSON.stringify(story.result).includes('private message'), 'no message text');
  assert.match((await runTool(db, 'person_story', { ref: 'st99' }, ctx)).result.error, /No such person/);
  const owners = await runTool(db, 'owner_load', {}, ctx);
  const adm = owners.result.rows.find((x) => x.owner === 'Admissions');
  assert.equal(adm.openPeople, 3);
  assert.equal(adm.overdueSteps, 1);
  const docs = await runTool(db, 'sis_documents_missing', {}, ctx);
  assert.deepEqual(docs.result.rows.map((x) => [x.stage, x.document, x.missing]), [['Application', 'passport', 1]]);
  const fun = await runTool(db, 'funnel', {}, ctx);
  const total = fun.result.byChannel.reduce((n, x) => n + x.arrived, 0);
  assert.equal(total, 5);
  assert.equal(fun.result.byChannel.reduce((n, x) => n + x.application, 0), 2, 'Application and Admitted reached it');
  const rt = await runTool(db, 'response_times', {}, ctx);
  assert.equal(rt.result.enquiries, 0);
});

test('arguments are checked against the fixed schema before anything runs', () => {
  assert.match(validateArgs('free_sql', {}).error, /unknown tool/);
  assert.match(validateArgs('stage_waits', { sql: 'x' }).error, /unknown argument/);
  assert.match(validateArgs('stuck_by_stage', { stage: 'Admitted' }).error, /stage must be/);
  assert.match(validateArgs('stuck_by_stage', { stage: 'New', limit: 51 }).error, /limit/);
  assert.match(validateArgs('funnel', { channel: "web'; drop" }).error, /channel must be/);
  assert.match(validateArgs('stage_waits', { years: ['2026 or 1=1'] }).error, /whole years/);
  assert.match(validateArgs('person_story', { ref: 'p1' }).error, /ref/);
  assert.deepEqual(validateArgs('stage_waits', {}, { defaultYears: [2026] }).args, { years: [2026] });
  assert.equal(TOOLS.length, 7);
});

test('NO KEY = not connected: 503, no client built, no call, nothing logged', async () => {
  const db = await seeded();
  const f = fake([final({ text: 'x', figures: [], followups: [] })]);
  const r = await ask(db, { question: 'Who waits?' }, { env: {}, makeClient: f.make, now: NOW });
  assert.deepEqual(r, { status: 503, error: NOT_CONNECTED });
  assert.equal(f.made, 0);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM ask_log').get()).n, 0);
});

test('USER LEVEL, no queue: no name, address, phone or message text reaches the API; the figure carries the people; one log row', async () => {
  const db = await seeded();
  const f = fake([toolUse('stuck_by_stage', { stage: 'Contacted', limit: 5 }), toolUse('stage_waits', {}, 'tu2'), (req) => {
    const res = lastResult(req);
    const row = res.rows.find((x) => x.stage === 'Contacted');
    return final({ text: `${row.people} people wait in Contacted; ${row.overTarget} of them longer than 14 days, the longest 30 days.`,
      figures: [{ value: row.overTarget, ref: row.overTargetRef, label: 'over 14 days' }], followups: ['Who owns them?'] });
  }]);
  const r = await ask(db, { question: 'Who waits longest in Contacted?' }, { env: KEY, makeClient: f.make, now: NOW, years: [2026], user: { email: 'u@example.test', role: 'user' } });
  assert.equal(r.status, 200);
  assert.equal(r.answer.ok, true, JSON.stringify(r.answer));
  assert.deepEqual(r.answer.figures[0].ids.sort(), ['p1', 'p3']);
  assert.deepEqual(r.answer.tools, ['stuck_by_stage', 'stage_waits']);
  const sent = JSON.stringify(f.calls);
  for (const v of [SECRET.name, SECRET.email, SECRET.phone, 'private message', 'Bram', '"p1"', '"p3"']) assert.ok(!sent.includes(v), 'absent: ' + v);
  // the request: the model, fallbacks, adaptive thinking, the tools, structured output
  const req = f.calls[0];
  assert.equal(req.model, 'claude-opus-5-5');
  assert.equal(req.fallbacks, 'default');
  assert.deepEqual(req.thinking, { type: 'adaptive' });
  assert.equal(req.output_config.format.type, 'json_schema');
  assert.equal(req.tools.length, 7);
  const log = await askLog(db);
  assert.equal(log.length, 1);
  assert.equal(log[0].ok, true);
  assert.equal(log[0].answer, null, 'below the creator the answer text is not kept');
  assert.equal(log[0].role, 'user');
  assert.deepEqual(log[0].tools.map((t) => [t.name, t.args]), [['stuck_by_stage', { years: [2026], stage: 'Contacted', limit: 5 }], ['stage_waits', { years: [2026] }]]);
  assert.equal(log[0].inputTokens, 900 + 900 + 1500);
});

test('checkAnswer: an invented number, a foreign ref or a wrong value is refused, and nothing invented is shown', async () => {
  const db = await seeded();
  const ctx = ctxOf();
  const r = await runTool(db, 'stage_waits', {}, ctx);
  const row = r.result.rows.find((x) => x.stage === 'Contacted');
  const base = { results: [r], book: ctx.refs.book, question: 'Who waits?' };
  assert.equal(checkAnswer({ text: `${row.people} wait`, figures: [{ value: row.people, ref: row.peopleRef }] }, base).ok, true);
  assert.deepEqual(checkAnswer({ text: '47 wait', figures: [] }, base).unknownNumbers, [47]);
  assert.equal(checkAnswer({ text: 'many', figures: [{ value: row.people, ref: 'zz9' }] }, base).ok, false, 'a ref no tool made');
  assert.equal(checkAnswer({ text: 'many', figures: [{ value: row.people + 1, ref: row.peopleRef }] }, base).ok, false, 'a value that is not the row');
  // through ask(): the refusal is the plain sentence, no figure, and it is logged with the reason
  const f = fake([toolUse('stage_waits', {}), final({ text: '47 people wait.', figures: [], followups: [] })]);
  const a = await ask(db, { question: 'How many wait?' }, { env: KEY, makeClient: f.make, now: NOW, years: [2026] });
  assert.equal(a.answer.ok, false);
  assert.equal(a.answer.text, REFUSED);
  assert.deepEqual(a.answer.figures, []);
  assert.match((await askLog(db))[0].refused, /47/);
});

test('a question holding an email or a phone number is refused before any call below the creator', async () => {
  const db = await seeded();
  const f = fake([final({ text: 'x', figures: [], followups: [] })]);
  const r = await ask(db, { question: `Where is ${SECRET.email}?` }, { env: KEY, makeClient: f.make, now: NOW });
  assert.equal(r.status, 400);
  assert.equal(f.made, 0);
  assert.equal((await askLog(db))[0].refused, 'personal data in the question');
});

test('CREATOR: names may go to the model and the answer text is kept in the log', async () => {
  const db = await seeded();
  const f = fake([toolUse('stuck_by_stage', { stage: 'Contacted', limit: 1 }), (req) => {
    const row = lastResult(req).rows[0];
    return final({ text: `${row.name} has waited ${row.daysSinceLastContact} days.`, figures: [{ value: row.daysSinceLastContact, ref: row.ref, label: 'days' }], followups: [] });
  }]);
  const r = await ask(db, { question: 'Who waits longest?' }, { env: KEY, level: 'creator', makeClient: f.make, now: NOW, years: [2026] });
  assert.equal(r.answer.ok, true);
  assert.ok(JSON.stringify(f.calls[1]).includes(SECRET.name));
  assert.equal((await askLog(db))[0].answer, `${SECRET.name} has waited 30 days.`);
});

test('fails closed on the model side: a refusal, a cut-off answer, an API error or endless tool rounds = the plain refusal', async () => {
  const db = await seeded();
  for (const [script, why] of [[[{ stop_reason: 'refusal', content: [] }], /declined/], [[{ stop_reason: 'max_tokens', content: [] }], /cut off/],
    [[() => { throw Object.assign(new Error('x'), { status: 529 }); }], /529/], [[toolUse('funnel', {})], /Too many tool rounds/],
    [[final({ text: 'x' }).content ? { stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }] } : null], /not the JSON/]]) {
    const f = fake(script);
    const r = await ask(db, { question: 'How is the funnel?' }, { env: KEY, makeClient: f.make, now: NOW });
    assert.equal(r.answer.ok, false);
    assert.match(r.answer.refused, why);
  }
});

test('the question and the history are capped; a suggestion is marked and bounded', () => {
  assert.match(readQuestion({ question: '' }).error, /Ask/);
  assert.match(readQuestion({ question: 'x'.repeat(4001) }).error, /4000/);
  const h = readQuestion({ question: 'q', history: Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: 't' + i })).concat([{ role: 'system', text: 'x' }]) });
  assert.equal(h.history.length, 19);
  assert.ok(h.history.every((m) => ['user', 'assistant'].includes(m.role)));
  assert.equal(suggestionBody('Add a column for the passport').body, SUGGESTION_MARK + 'Add a column for the passport');
  assert.match(suggestionBody('x').error, /Write/);
});

// ---------------------------------------------------------------- the cadet's pure parts
function cadet() {
  const sandbox = { globalThis: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src', 'assets', 'ask-agent.js'), 'utf8'), sandbox);
  const C = sandbox.ASK_CADET;
  // values made in the other context, compared as plain data
  return { ...C, pick: (...a) => JSON.parse(JSON.stringify(C.pick(...a))) };
}

test('the cadet: states 1-7 map to his poses; slide time is distance at 300 px/s within 0.6-1.6 s; he faces where he goes', () => {
  const C = cadet();
  assert.deepEqual(JSON.parse(JSON.stringify(C.STATE_POSE)), { idle: 'idle', moving: 'walk', pointing: 'point', speaksFirst: 'think', greeting: 'wave', answering: 'talk',
    stepAside: 'walk', menu: 'idle', asleep: 'sleep' });
  assert.equal(C.poseOf('nonsense'), 'idle');
  assert.equal(C.durationOf(30, 0), 0.6);
  assert.equal(C.durationOf(300, 0), 1);
  assert.equal(C.durationOf(3000, 0), 1.6);
  assert.equal(C.flipFor(500, 200), true);
  assert.equal(C.flipFor(200, 500), false);
  assert.equal(C.isPhone(390), true);
  assert.equal(C.isPhone(1440), false);
  assert.equal(C.calm(true, false), true, 'reduced motion = no slide');
  assert.equal(C.calm(false, true), true, 'Stay still = no slide');
});

test('the cadet: never = off (no picture requested), hidden today = the nap tab, else on', () => {
  const C = cadet();
  const store = (o) => ({ getItem: (k) => (k in o ? o[k] : null) });
  assert.equal(C.mode(store({ 'askCadet.never': '1' }), '2026-12-22'), 'off');
  assert.equal(C.mode(store({ 'askCadet.hideDay': '2026-12-22' }), '2026-12-22'), 'nap');
  assert.equal(C.mode(store({ 'askCadet.hideDay': '2026-12-21' }), '2026-12-22'), 'on', 'hidden yesterday = back today');
  assert.equal(C.mode(store({}), '2026-12-22'), 'on');
});

test('the cadet: he stands only where nothing is covered, inside the view, nearest to what was clicked', () => {
  const C = cadet();
  const rects = [{ left: 300, top: 300, right: 600, bottom: 500 }, { left: 800, top: 300, right: 1100, bottom: 500 }];
  const view = { left: 250, top: 56, right: 1400, bottom: 892 };
  const all = () => true;
  assert.deepEqual(C.pick(rects, 78, 160, view, all), { x: 514, y: 144 }, 'the first anchor, on its top right');
  assert.deepEqual(C.pick(rects, 78, 160, view, all, { x: 1100, y: 300 }), { x: 1014, y: 144 }, 'the clicked one first');
  const notTop = (x, y) => y > 200;
  assert.deepEqual(C.pick(rects, 78, 160, view, notTop), { x: 610, y: 340 }, 'a covered spot is skipped for the next');
  assert.equal(C.pick(rects, 78, 160, view, () => false), null, 'nowhere free = he does not stand on the page');
  // the keep-out test of one point: a link, a button, a figure or a text is covered; a plain card is not
  const node = (tag, text) => ({ closest: (sel) => (sel.split(',').map((s) => s.trim()).includes(tag) ? {} : null), childNodes: text ? [{ nodeType: 3, textContent: text }] : [] });
  assert.equal(C.clearAt([node('div')]), true);
  assert.equal(C.clearAt([node('a')]), false);
  assert.equal(C.clearAt([node('button')]), false);
  assert.equal(C.clearAt([node('.num')]), false);
  assert.equal(C.clearAt([node('div', 'Overdue')]), false);
  assert.equal(C.hopsTrip([1, 2, 3, 4, 5].map((s) => 100000 + s * 1000), 110000), true, '5 hops in a minute');
  assert.equal(C.hopsTrip([1, 2, 3, 4].map((s) => 100000 + s * 1000), 110000), false);
});

test('time: no new call after the budget, so a question never runs past the app function (300 s)', async () => {
  const db = await seeded();
  let t = 0;
  const f = fake([toolUse('funnel', {}), toolUse('funnel', {}, 'tu2'), final({ text: 'x', figures: [], followups: [] })]);
  const r = await ask(db, { question: 'How is the funnel?' }, { env: KEY, makeClient: f.make, now: NOW, clock: () => { t += 150_000; return t; } });
  assert.equal(r.answer.ok, false);
  assert.match(r.answer.refused, /too long/);
  assert.ok(f.calls.length <= 2);
});

test('the cadet: his home in the menu is the largest free gap between its items, feet 8 px above the next item', () => {
  const C = cadet();
  const items = [{ top: 100, bottom: 130 }, { top: 140, bottom: 170 }, { top: 400, bottom: 430 }, { top: 700, bottom: 760 }];
  assert.equal(C.gapSpot(items, 0, 900, 160), 532, 'between 430 and 700: he stands on 692');
  assert.equal(C.gapSpot([{ top: 100, bottom: 800 }], 0, 900, 160), null, 'no room = no home spot');
});

test('the cadet: the phone peek takes the free height nearest the middle, and none when every height is taken', () => {
  const C = cadet();
  assert.equal(C.peekSpot(100, 700, 72, () => true), 364, 'the middle when it is free');
  assert.equal(C.peekSpot(100, 700, 72, (y) => y > 500), 508, 'down first');
  assert.equal(C.peekSpot(100, 700, 72, () => false), null);
});

test('the chat header is the face and the label only (his ask 22.12: no subtitle line)', () => {
  const src = fs.readFileSync(new URL('../src/assets/ask-agent.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /changes nothing/);
});


// ---------------------------------------------------------------- the access levels (HIS PICK 22.12.2026) --
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
const ACC = CFG.agent.askAccess;

test('levels: one creator, three management ids from config; any other id, or none, is a user', () => {
  assert.equal(ACC.creator.length, 1);
  assert.equal(ACC.management.length, 3);
  assert.equal(levelOf(ACC.creator[0]), 'creator');
  for (const id of ACC.management) assert.equal(levelOf(id), 'management');
  for (const id of ['', null, undefined, 'u-unknown', 'creator', 'management', ACC.creator[0] + ' ', ACC.creator[0].toUpperCase()]) assert.equal(levelOf(id), 'user', String(id));
});

async function storyFor(db, level, queue) {
  const ctx = ctxOf(level, queue);
  const stuck = await runTool(db, 'stuck_by_stage', { stage: 'Contacted', limit: 10 }, ctx);
  const byDays = Object.fromEntries(stuck.result.rows.map((r) => [r.daysSinceLastContact, r]));
  const p1 = byDays[30];                          // p1, Admissions, holds the address, phone and message
  const story = await runTool(db, 'person_story', { ref: p1.ref }, ctx);
  return { stuck, rows: stuck.result.rows, p1row: p1, p3row: byDays[20], story };
}

test('levels: what each one gets from the tools (names, contact details, notes and message text)', async () => {
  const db = await seeded();
  await db.prepare("UPDATE people SET notes = 'a private note' WHERE id = 'p1'").run();
  // creator: everything
  const c = await storyFor(db, 'creator', null);
  assert.equal(c.story.result.name, SECRET.name);
  assert.equal(c.story.result.email, SECRET.email);
  assert.equal(c.story.result.phone, SECRET.phone);
  assert.equal(c.story.result.notes, 'a private note');
  assert.ok(JSON.stringify(c.story.result.events).includes('private message'));
  assert.equal(c.p3row.name, 'Cyra Placeholder');
  // management: every name, nothing else
  const m = await storyFor(db, 'management', null);
  assert.equal(m.story.result.name, SECRET.name);
  assert.equal(m.p3row.name, 'Cyra Placeholder');
  for (const v of [SECRET.email, SECRET.phone, 'private note', 'private message']) assert.ok(!JSON.stringify([m.stuck, m.story]).includes(v), 'management: ' + v);
  // user on the Admissions queue: the Admissions person by name, the Marketing one by figures only
  const u = await storyFor(db, 'user', 'Admissions');
  assert.equal(u.p1row.name, SECRET.name);
  assert.equal(u.p3row.name, undefined);
  assert.ok(Number.isInteger(u.p3row.daysSinceLastContact));
  for (const v of [SECRET.email, SECRET.phone, 'private note', 'private message', 'Cyra']) assert.ok(!JSON.stringify([u.stuck, u.story]).includes(v), 'user: ' + v);
  // a user with no queue: figures only
  const n = await storyFor(db, 'user', null);
  for (const v of [SECRET.name, 'Bram', 'Cyra', SECRET.email, 'private']) assert.ok(!JSON.stringify([n.stuck, n.story]).includes(v), 'no queue: ' + v);
  // every level gets all seven tools
  for (const lv of ['creator', 'management', 'user']) for (const t of TOOLS) {
    const r = await runTool(db, t.name, t.name === 'stuck_by_stage' ? { stage: 'Contacted' } : t.name === 'person_story' ? { ref: 'zz1' } : {}, ctxOf(lv, 'Admissions'));
    assert.ok(r.result || /ref/.test(r.error), lv + ' ' + t.name + ' ' + r.error);
  }
});

test('levels: the names under a figure on the screen are cut the same way', async () => {
  const db = await seeded();
  const ids = ['p1', 'p2', 'p3'];
  assert.equal((await namesOf(db, ids, { level: 'creator' })).length, 3);
  assert.equal((await namesOf(db, ids, { level: 'management' })).length, 3);
  assert.deepEqual((await namesOf(db, ids, { level: 'user', queue: 'Admissions' })).map((x) => x.id).sort(), ['p1', 'p2']);
  assert.equal((await namesOf(db, ids, { level: 'user' })).length, 0);
  assert.equal((await namesOf(db, ids)).length, 0, 'no level = user with no queue');
  assert.equal((await namesOf(db, ids, { level: 'creator ', queue: 'Admissions' })).length, 2, 'an unknown level = user');
});

test('levels: the level comes from the server only; a body or a bad value cannot raise it, and a personal question is for the creator only', async () => {
  const db = await seeded();
  const play = () => fake([toolUse('stuck_by_stage', { stage: 'Contacted', limit: 5 }), final({ text: 'ok', figures: [], followups: [] })]);
  const f1 = play();
  await ask(db, { question: 'Who waits?', level: 'creator', grant: { names: 'all' }, queue: 'Admissions' }, { env: KEY, makeClient: f1.make, now: NOW, years: [2026] });
  for (const v of [SECRET.name, 'Bram', 'Cyra']) assert.ok(!JSON.stringify(f1.calls).includes(v), 'body cannot raise: ' + v);
  const f2 = play();
  await ask(db, { question: 'Who waits?' }, { env: KEY, level: 'admin', makeClient: f2.make, now: NOW, years: [2026] });
  assert.ok(!JSON.stringify(f2.calls).includes('Bram'), 'an unknown level is a user');
  const q = { question: `Where is ${SECRET.email}?` };
  for (const lv of ['management', 'user']) { const f = play(); const r = await ask(db, q, { env: KEY, level: lv, makeClient: f.make, now: NOW }); assert.equal(r.status, 400, lv); assert.equal(f.made, 0); }
  const fc = play();
  const rc = await ask(db, q, { env: KEY, level: 'creator', makeClient: fc.make, now: NOW });
  assert.equal(rc.status, 200);
  assert.equal(fc.made, 1);
  assert.equal((await askLog(db)).at(0).role, 'creator');
});

test('levels: the route reads the level and the queue from the signed session only', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
  const route = src.slice(src.indexOf("p === '/api/ask')"), src.indexOf("p === '/api/ask/state'"));
  assert.match(route, /const level = askAgent\.levelOf\(me \? me\.id : null\);/);
  assert.match(route, /const queue = me \? roleOf\(me\.name\) : null;/);
  assert.doesNotMatch(route, /b\.(level|queue|grant|role)|x-acting-as|searchParams/);
  assert.match(route, /namesOf\(db, f\.ids, \{ level, queue \}\)/);
});

test('the answer bubbles read "Intake Agent"; the chat header and the menu keep "Ask Intake Agent"', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'assets', 'ask-agent.js'), 'utf8');
  assert.doesNotMatch(src, /card\('Ask Intake Agent'|card\(ans\.ok \? 'Ask Intake Agent'/);
  assert.match(src, /card\(ans\.ok \? 'Intake Agent'/);
  assert.match(src, /el\('b', null, 'Ask Intake Agent'\)/);
  assert.match(src, /el\('span', null, 'Ask Intake Agent'\)/);
});

test('SIS documents are the SIS\'s (his rule 22.12): never offered, answered only when asked', async () => {
  const { ASK_SYSTEM } = await import('../src/ask.js');
  const js = fs.readFileSync(path.join(ROOT, 'src', 'assets', 'ask-agent.js'), 'utf8');
  assert.doesNotMatch(js, /SIS/, 'the greeting does not offer SIS documents');
  assert.doesNotMatch(ASK_SYSTEM.split('\n')[1], /SIS/, 'not in the list of what staff ask');
  assert.match(ASK_SYSTEM, /only when the user asks about them/);
  assert.match(TOOLS.find((t) => t.name === 'sis_documents_missing').description, /^Only when asked/);
});
