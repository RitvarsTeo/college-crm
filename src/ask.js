// ASK INTAKE AGENT (HIS PICKS 22.12.2026: a small cadet that opens a chat; every user, scoped to their role; the name
// "Ask Intake Agent"). A question about admissions, answered by Claude from SEVEN FIXED READ-ONLY TOOLS. No free SQL,
// nothing is written except the ask_log row (and a Feedback row when the user hands over a suggestion).
//
// FAILS CLOSED:
//   ANTHROPIC_API_KEY  not set = 503 "not connected", no client is built, no call is made.
//   THE ACCESS LEVEL   (HIS PICK 22.12.2026 "par limeniem ok!"), from the signed-in session's crm_users id, never from
//                      the request (config agent.askAccess). It replaces AGENT_PERSONAL_DATA for Ask:
//     creator     everything: names, contact details, notes and message text; a question may hold an address or a phone.
//     management  every figure and names; no contact details, notes or message text.
//     user        every figure; names only of the people on their own queue (their role is the owner); nothing else.
//   An unknown or missing id = user. Below the creator, a question holding an email address or a phone number is refused
//   before any call, and a tool result that holds one is not sent.
// Every count the model may show is a REF: an opaque token the server made for one tool row. The model cites the ref and
// its value; the server checks the value against that row and only then attaches the people behind it (person ids never
// go to the API). Any number in the text that no tool returned = the answer is refused (checkAnswer).
import { agentState, clientFor, looksPersonal, BETAS, NOT_CONNECTED, TARGET_DAYS, DRAFT_MODEL } from './agent.js';
import { REAL_PEOPLE } from './realpeople.js';
import { yearsOf, yearRanges, rangesSql } from './yearscope.js';
import { firstReply, periodOfYears } from './reports.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));

export const MAX_QUESTION = 4000;
export const MAX_HISTORY = 10;
export const MAX_ROUNDS = 6;
export const CALL_TIMEOUT_MS = 60_000;
export const BUDGET_MS = 200_000;
export const MAX_TOKENS = 8000;
export const REFUSED = 'I could not back that answer with Intake data.';
const CLOSED = ['Admitted', 'Not proceeding'];
const OPEN_STAGES = () => (CFG.stages || []).map((s) => s.id).filter((s) => !CLOSED.includes(s));
const ALL_STAGES = () => (CFG.stages || []).map((s) => s.id);
const CHANNELS = () => Object.keys(CFG.channels || {});
const OWNERS = () => new Set(CFG.owners || []);
const ACCESS = () => (CFG.agent && CFG.agent.askAccess) || {};

// ------------------------------------------------------------------ the access level --
export const LEVELS = ['creator', 'management', 'user'];
/** The level of a crm_users id (from the server session). Anything not listed, or no id, is a user. */
export function levelOf(userId) {
  const id = String(userId || '');
  if (!id) return 'user';
  if ((ACCESS().creator || []).includes(id)) return 'creator';
  if ((ACCESS().management || []).includes(id)) return 'management';
  return 'user';
}
/** What a level may see. names: all | queue (people whose owner is their role) | none. */
export function grantOf(level) {
  if (level === 'creator') return { names: 'all', contacts: true, notes: true, personalQuestion: true, keepAnswer: true };
  if (level === 'management') return { names: 'all', contacts: false, notes: false, personalQuestion: false, keepAnswer: false };
  return { names: 'queue', contacts: false, notes: false, personalQuestion: false, keepAnswer: false };
}
const nameAllowed = (ctx, owner) => ctx.grant.names === 'all' || (ctx.grant.names === 'queue' && !!ctx.queue && owner === ctx.queue);
const nameOf = (ctx, p) => (nameAllowed(ctx, p.owner) ? { name: p.name } : {});
const MISSING_DOC = ['missing', 'requested_again'];

// ------------------------------------------------------------------ small helpers --
const DAY = 86400000;
const daysSince = (at, now) => (at ? Math.max(0, Math.floor((now.getTime() - Date.parse(at)) / DAY)) : null);
function quantile(sorted, q) {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo));
}
const ymd = (at) => (at ? String(at).slice(0, 10) : null);

/** The people in scope: real people, arrived in the chosen whole years (none = every year). */
function scope(years) {
  const ranges = years && years.length ? yearRanges(years) : null;
  const [where, args] = rangesSql('pe.created_at', ranges);
  return { from: `${REAL_PEOPLE} pe`, where, args };
}

// A refs book for one question: ref -> { value, ids }. Made by the tools, read by checkAnswer and the screen.
export function refBook() {
  const book = new Map();
  let n = 0;
  return {
    book,
    add(tool, value, ids) { n += 1; const ref = `${tool.slice(0, 2)}${n}`; book.set(ref, { tool, value, ids: [...new Set(ids.map(String))] }); return ref; },
  };
}

// ------------------------------------------------------------------ the seven tools --
const YEARS_ARG = { type: 'array', items: { type: 'integer', minimum: 2000, maximum: 2100 }, maxItems: 10,
  description: 'Whole calendar years of arrival to count. Leave out for the years the user has chosen on screen.' };
export const TOOLS = [
  { name: 'stage_waits', description: 'Per open stage: how many people, the median and the 90th-percentile days since the last contact, and how many have waited longer than the target days.',
    input_schema: { type: 'object', additionalProperties: false, properties: { years: YEARS_ARG } } },
  { name: 'stuck_by_stage', description: 'The people who have waited longest in one open stage: days since the last contact, the last event and the next step.',
    input_schema: { type: 'object', additionalProperties: false, required: ['stage'], properties: {
      stage: { type: 'string', description: 'One open stage id.' }, limit: { type: 'integer', minimum: 1, maximum: 50 }, years: YEARS_ARG } } },
  { name: 'response_times', description: 'First reply to an enquiry (email to the admissions mailbox and phone): enquiries, answered, median minutes, not answered.',
    input_schema: { type: 'object', additionalProperties: false, properties: { years: YEARS_ARG } } },
  { name: 'owner_load', description: 'Per owner: open people and overdue next steps.',
    input_schema: { type: 'object', additionalProperties: false, properties: { years: YEARS_ARG } } },
  { name: 'sis_documents_missing', description: 'Only when asked about SIS documents: which are still missing, per stage (read from the SIS feed; the SIS handles them, not Intake).',
    input_schema: { type: 'object', additionalProperties: false, properties: { years: YEARS_ARG } } },
  { name: 'funnel', description: 'Arrivals, reached Submitted application and Admitted, per arrival month and per first channel.',
    input_schema: { type: 'object', additionalProperties: false, properties: { years: YEARS_ARG, channel: { type: 'string', description: 'One channel id, optional.' } } } },
  { name: 'person_story', description: 'One person: stage, days in Intake, events (kind, channel, direction, date) and open next steps. Needs a ref from stuck_by_stage.',
    input_schema: { type: 'object', additionalProperties: false, required: ['ref'], properties: { ref: { type: 'string' } } } },
];
const NAMES = new Set(TOOLS.map((t) => t.name));

/** Check a tool's arguments against its fixed schema. { args } or { error }. Nothing else runs before this passes. */
export function validateArgs(name, raw, { defaultYears = [] } = {}) {
  if (!NAMES.has(name)) return { error: 'unknown tool' };
  const a = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const allowed = Object.keys(TOOLS.find((t) => t.name === name).input_schema.properties);
  const extra = Object.keys(a).filter((k) => !allowed.includes(k));
  if (extra.length) return { error: `unknown argument ${extra[0]}` };
  const out = {};
  if (allowed.includes('years')) {
    if (a.years !== undefined && (!Array.isArray(a.years) || a.years.length > 10)) return { error: 'years must be a list of years' };
    const ys = yearsOf(a.years === undefined ? defaultYears : a.years);
    if (a.years !== undefined && ys.length !== a.years.length) return { error: 'years must be whole years' };
    out.years = ys;
  }
  if (name === 'stuck_by_stage') {
    if (!OPEN_STAGES().includes(a.stage)) return { error: 'stage must be one of ' + OPEN_STAGES().join(', ') };
    out.stage = a.stage;
    const lim = a.limit === undefined ? 10 : a.limit;
    if (!Number.isInteger(lim) || lim < 1 || lim > 50) return { error: 'limit must be 1 to 50' };
    out.limit = lim;
  }
  if (name === 'funnel' && a.channel !== undefined) {
    if (!CHANNELS().includes(a.channel)) return { error: 'channel must be one of ' + CHANNELS().join(', ') };
    out.channel = a.channel;
  }
  if (name === 'person_story') {
    if (typeof a.ref !== 'string' || !/^[a-z]{2}\d{1,4}$/.test(a.ref)) return { error: 'ref must be a ref from stuck_by_stage' };
    out.ref = a.ref;
  }
  return { args: out };
}

async function openPeople(db, years) {
  const s = scope(years);
  return db.prepare(`SELECT pe.id, pe.name, pe.status, pe.owner, pe.created_at, pe.last_contact_at FROM ${s.from}
    WHERE pe.status NOT IN ('Admitted', 'Not proceeding') AND ${s.where}`).all(...s.args);
}

const RUN = {
  async stage_waits(db, a, ctx) {
    const people = await openPeople(db, a.years);
    const rows = [];
    for (const stage of OPEN_STAGES()) {
      const ps = people.filter((p) => p.status === stage);
      const waits = ps.map((p) => ({ id: p.id, d: daysSince(p.last_contact_at || p.created_at, ctx.now) }));
      const known = waits.filter((w) => w.d !== null).map((w) => w.d).sort((x, y) => x - y);
      const over = waits.filter((w) => w.d !== null && w.d > TARGET_DAYS);
      rows.push({ stage, people: ps.length, peopleRef: ctx.refs.add('stage_waits', ps.length, ps.map((p) => p.id)),
        medianDays: quantile(known, 0.5), p90Days: quantile(known, 0.9), daysNotKnown: ps.length - known.length,
        overTarget: over.length, overTargetRef: ctx.refs.add('stage_waits', over.length, over.map((w) => w.id)) });
    }
    return { rows, targetDays: TARGET_DAYS };
  },

  async stuck_by_stage(db, a, ctx) {
    const people = (await openPeople(db, a.years)).filter((p) => p.status === a.stage)
      .map((p) => ({ ...p, d: daysSince(p.last_contact_at || p.created_at, ctx.now) }))
      .filter((p) => p.d !== null).sort((x, y) => y.d - x.d).slice(0, a.limit);
    const rows = [];
    for (const p of people) {
      const ev = await db.prepare(`SELECT kind, channel, direction, occurred_at FROM events WHERE person_id = ?
        ORDER BY occurred_at DESC LIMIT 1`).get(p.id);
      const next = await db.prepare(`SELECT label, due_at FROM tasks WHERE person_id = ? AND done_at IS NULL ORDER BY due_at LIMIT 1`).get(p.id);
      const ref = ctx.refs.add('stuck_by_stage', p.d, [p.id]);
      ctx.stories.set(ref, p.id);
      rows.push({ ref, daysSinceLastContact: p.d, ...nameOf(ctx, p),
        lastEvent: ev ? { kind: ev.kind, channel: CHANNELS().includes(ev.channel) ? ev.channel : null, direction: ev.direction, on: ymd(ev.occurred_at) } : null,
        nextStep: next ? { step: (CFG.nextActions || []).includes(next.label) ? next.label : 'a next step', due: ymd(next.due_at),
          overdue: Date.parse(next.due_at) < ctx.now.getTime() } : null });
    }
    return { stage: a.stage, rows };
  },

  async response_times(db, a, ctx) {
    const years = a.years.length ? a.years : [ctx.now.getUTCFullYear()];
    const r = await firstReply(db, periodOfYears(years), { now: ctx.now });
    if (!r) return { years, enquiries: 0, note: 'No enquiry with a known reply state in these years.' };
    return { years, enquiries: r.of, answered: r.reached, medianMinutes: r.median, notAnswered: r.noReply,
      enquiriesRef: ctx.refs.add('response_times', r.of, []), notAnsweredRef: ctx.refs.add('response_times', r.noReply, []) };
  },

  async owner_load(db, a, ctx) {
    const people = await openPeople(db, a.years);
    const owners = OWNERS();
    const by = new Map();
    const row = (o) => { const k = owners.has(o) ? o : (o ? 'Other' : 'No owner'); if (!by.has(k)) by.set(k, { open: [], overdue: [] }); return by.get(k); };
    for (const p of people) row(p.owner).open.push(p.id);
    const s = scope(a.years);
    const late = await db.prepare(`SELECT t.person_id, t.owner AS towner, pe.owner FROM tasks t JOIN ${s.from} ON pe.id = t.person_id
      WHERE t.done_at IS NULL AND t.due_at < ? AND pe.status NOT IN ('Admitted', 'Not proceeding') AND ${s.where}`).all(ctx.now.toISOString(), ...s.args);
    for (const t of late) row(t.towner || t.owner).overdue.push(t.person_id);
    return { rows: [...by.entries()].map(([owner, v]) => ({ owner, openPeople: v.open.length, openRef: ctx.refs.add('owner_load', v.open.length, v.open),
      overdueSteps: v.overdue.length, overdueRef: ctx.refs.add('owner_load', v.overdue.length, v.overdue) })) };
  },

  async sis_documents_missing(db, a, ctx) {
    const s = scope(a.years);
    const rows = await db.prepare(`SELECT pe.id, pe.status, sa.documents, sa.changed_at FROM ${s.from}
      JOIN sis_applicants sa ON sa.person_id = pe.id
      WHERE pe.status NOT IN ('Not proceeding') AND sa.documents IS NOT NULL AND ${s.where} ORDER BY sa.changed_at DESC`).all(...s.args);
    const seen = new Set();
    const tally = new Map();
    for (const r of rows) {
      if (seen.has(r.id)) continue;   // the newest SIS record of each person
      seen.add(r.id);
      let docs = []; try { docs = JSON.parse(r.documents) || []; } catch { docs = []; }
      for (const d of Array.isArray(docs) ? docs : []) {
        if (!MISSING_DOC.includes(d.state)) continue;
        const label = String(d.kind || d.label || 'document').slice(0, 60);
        const k = `${r.status}\u0000${label}`;
        if (!tally.has(k)) tally.set(k, { stage: r.status, document: label, ids: [] });
        tally.get(k).ids.push(r.id);
      }
    }
    const out = [...tally.values()].sort((x, y) => y.ids.length - x.ids.length).slice(0, 30)
      .map((t) => ({ stage: t.stage, document: t.document, missing: t.ids.length, ref: ctx.refs.add('sis_documents_missing', t.ids.length, t.ids) }));
    return { peopleWithSisDocuments: seen.size, rows: out };
  },

  async funnel(db, a, ctx) {
    const s = scope(a.years);
    const where = a.channel ? `${s.where} AND COALESCE(pe.first_channel, pe.source_channel) = ?` : s.where;
    const args = a.channel ? [...s.args, a.channel] : s.args;
    const ps = await db.prepare(`SELECT pe.id, pe.status, pe.created_at, pe.admitted_at, COALESCE(pe.first_channel, pe.source_channel) AS ch,
      (SELECT 1 FROM events e WHERE e.person_id = pe.id AND e.kind = 'status' AND e.new_value IN ('Application', 'Admitted') LIMIT 1) AS reached
      FROM ${s.from} WHERE pe.created_at IS NOT NULL AND ${where}`).all(...args);
    const group = (keyOf) => {
      const m = new Map();
      for (const p of ps) {
        const k = keyOf(p);
        if (!m.has(k)) m.set(k, { arrived: [], application: [], admitted: [] });
        const g = m.get(k);
        g.arrived.push(p.id);
        if (p.reached || ['Application', 'Admitted'].includes(p.status)) g.application.push(p.id);
        if (p.status === 'Admitted') g.admitted.push(p.id);
      }
      return [...m.entries()].sort((x, y) => String(x[0]).localeCompare(String(y[0]))).map(([k, g]) => ({ key: k,
        arrived: g.arrived.length, arrivedRef: ctx.refs.add('funnel', g.arrived.length, g.arrived),
        application: g.application.length, applicationRef: ctx.refs.add('funnel', g.application.length, g.application),
        admitted: g.admitted.length, admittedRef: ctx.refs.add('funnel', g.admitted.length, g.admitted) }));
    };
    return { years: a.years, channel: a.channel || null,
      byMonth: group((p) => String(p.created_at).slice(0, 7)).map(({ key, ...r }) => ({ month: key, ...r })),
      byChannel: group((p) => (CHANNELS().includes(p.ch) ? p.ch : 'other')).map(({ key, ...r }) => ({ channel: key, ...r })) };
  },

  async person_story(db, a, ctx) {
    const id = ctx.stories.get(a.ref);
    if (!id) return { error: 'No such person in this answer. Use a ref from stuck_by_stage.' };
    const p = await db.prepare(`SELECT pe.id, pe.name, pe.email, pe.phone, pe.notes, pe.owner, pe.status, pe.created_at, pe.last_contact_at
      FROM ${REAL_PEOPLE} pe WHERE pe.id = ?`).get(id);
    if (!p) return { error: 'No such person.' };
    const ev = await db.prepare(`SELECT kind, channel, direction, occurred_at, field, new_value, subject, body FROM events WHERE person_id = ?
      ORDER BY occurred_at DESC LIMIT 30`).all(id);
    const tasks = await db.prepare('SELECT label, due_at FROM tasks WHERE person_id = ? AND done_at IS NULL ORDER BY due_at').all(id);
    return { ref: a.ref, ...nameOf(ctx, p), ...(ctx.grant.contacts ? { email: p.email || null, phone: p.phone || null } : {}),
      ...(ctx.grant.notes ? { notes: p.notes || null } : {}), stage: p.status, daysInIntake: daysSince(p.created_at, ctx.now),
      daysSinceLastContact: daysSince(p.last_contact_at || p.created_at, ctx.now),
      events: ev.map((e) => ({ kind: e.kind, channel: CHANNELS().includes(e.channel) ? e.channel : null, direction: e.direction, on: ymd(e.occurred_at),
        ...(e.kind === 'status' && ALL_STAGES().includes(e.new_value) ? { toStage: e.new_value } : {}),
        ...(ctx.grant.notes && (e.subject || e.body) ? { subject: e.subject || null, text: String(e.body || '').slice(0, 2000) } : {}) })),
      openSteps: tasks.map((t) => ({ step: (CFG.nextActions || []).includes(t.label) ? t.label : 'a next step', due: ymd(t.due_at) })) };
  },
};

/** Run one tool. Arguments are checked first; a refusal is returned to the model as an error, nothing runs. */
export async function runTool(db, name, raw, ctx) {
  const v = validateArgs(name, raw, { defaultYears: ctx.years || [] });
  if (v.error) return { error: v.error, args: raw };
  const result = await RUN[name](db, v.args, ctx);
  if (!ctx.grant.contacts && looksPersonal(result)) return { error: 'The result held something personal; it was not sent.', args: v.args };
  return { result, args: v.args };
}

// ------------------------------------------------------------------ the answer and its proof --
export const ANSWER_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['text', 'figures', 'followups'],
  properties: {
    text: { type: 'string' },
    figures: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['value', 'ref', 'label'],
      properties: { value: { type: 'number' }, ref: { type: 'string' }, label: { type: 'string' } } } },
    followups: { type: 'array', items: { type: 'string' } },
  },
};

export const ASK_SYSTEM = `You are Ask Intake Agent, inside Intake, the admissions tool of Novikontas Academy, a maritime college.
Staff ask you about admissions: who waits, where people get stuck, response times, workload, the funnel.
The goal is a median of ${TARGET_DAYS} days from first contact to admission.

Rules:
- Answer ONLY from the results of your tools. Never invent, estimate or round a number: copy each number exactly as a tool gave it.
- Every count you show goes in figures with the ref the tool gave next to it (for example peopleRef, overTargetRef, ref). Its value
  must be the exact count of that row.
- If the tools cannot answer, say so in one sentence and suggest what to ask instead.
- You only read. You never change anything in Intake. If the user asks you to change something, say that a person does it on the
  screen, and offer to pass it on as a suggestion.
- Plain, short English, a few sentences. No jargon, no headings. Name stages as Intake names them.
- SIS documents belong to the SIS, not to Intake (his rule 22.12.2026). Use sis_documents_missing only when the user asks about them:
  give the status truthfully and plainly, say it is handled in the SIS, and never suggest it or treat it as Intake's work.
- A row without a name is a person this user may not see by name: give the count and the days, never guess a name.
- followups: up to 3 short next questions the user may want to ask.`;

function numbersIn(v, out = new Set()) {
  if (typeof v === 'number' && Number.isFinite(v)) out.add(v);
  else if (Array.isArray(v)) v.forEach((x) => numbersIn(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => numbersIn(x, out));
  return out;
}
// numbers written in a sentence: 12, 3.5, 1 200; a date (2026-12-22) or a year counts as its parts
const TEXT_NUM = /\d+(?:[.,]\d+)?/g;

/**
 * Is every number in the text one a tool returned (or one the user typed, or the target), and does every figure cite a
 * ref this answer's tools made, with that ref's exact value? { ok, unknownNumbers, badFigures }.
 */
export function checkAnswer(answer, { results = [], book = new Map(), question = '' } = {}) {
  const known = numbersIn(results.map((r) => [r.result, r.args]));
  known.add(TARGET_DAYS);
  for (const m of String(question).match(TEXT_NUM) || []) known.add(Number(m.replace(',', '.')));
  for (const [, r] of book) known.add(r.value);
  // the parts of a date a tool returned (2026-12-22) count too
  for (const s of JSON.stringify(results).match(/\d{4}-\d{2}(?:-\d{2})?/g) || []) for (const part of s.split('-')) known.add(Number(part));
  const unknownNumbers = (String(answer.text || '').match(TEXT_NUM) || []).map((m) => Number(m.replace(',', '.'))).filter((n) => !known.has(n));
  const badFigures = (answer.figures || []).filter((f) => { const r = book.get(f.ref); return !r || r.value !== f.value; });
  return { ok: !unknownNumbers.length && !badFigures.length, unknownNumbers, badFigures };
}

// ------------------------------------------------------------------ the log --
export async function logAsk(db, row) {
  await db.prepare(`INSERT INTO ask_log (at, user_email, role, question, tools_json, answer_text, ok, refused_reason, input_tokens,
    output_tokens, model) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(row.at, row.userEmail || null, row.role || null, String(row.question || '').slice(0, MAX_QUESTION),
    JSON.stringify(row.tools || []), row.answerText ?? null, row.ok ? 1 : 0, row.refusedReason || null, row.inputTokens ?? null, row.outputTokens ?? null, row.model || null);
}
/** The last 200 questions, newest first (admins only, the route checks). */
export async function askLog(db, limit = 200) {
  const rows = await db.prepare(`SELECT id, at, user_email, role, question, tools_json, answer_text, ok, refused_reason, input_tokens,
    output_tokens, model FROM ask_log ORDER BY id DESC LIMIT ?`).all(Math.min(200, Math.max(1, Number(limit) || 200)));
  return rows.map((r) => { let tools = []; try { tools = JSON.parse(r.tools_json || '[]'); } catch { tools = []; }
    return { id: r.id, at: r.at, user: r.user_email, role: r.role, question: r.question, tools, answer: r.answer_text, ok: Boolean(r.ok),
      refused: r.refused_reason, inputTokens: r.input_tokens, outputTokens: r.output_tokens, model: r.model }; });
}

// ------------------------------------------------------------------ one question --
/** The question and the history, checked. { question, history } or { error }. */
export function readQuestion(body) {
  const question = String((body && body.question) || '').trim();
  if (!question) return { error: 'Ask a question.' };
  if (question.length > MAX_QUESTION) return { error: `A question is at most ${MAX_QUESTION} characters.` };
  const raw = Array.isArray(body && body.history) ? body.history : [];
  const history = raw.slice(-MAX_HISTORY * 2).filter((h) => h && ['user', 'assistant'].includes(h.role) && typeof h.text === 'string')
    .map((h) => ({ role: h.role, text: h.text.slice(0, MAX_QUESTION) }));
  return { question, history };
}

/**
 * One question. { status, error } when it cannot run (503 not connected, 400 bad question); else { status: 200, answer }
 * where answer = { ok, text, figures:[{value,label,ids}], followups, tools:[names], refused }. Every question that reached
 * the API is logged.
 */
// The client comes from src/agent.js (the one module that reaches the Claude API); makeClient is for tests only.
// level and queue come from the server session only (levelOf / the user's role); missing = user with no queue.
export async function ask(db, body, { user = {}, level = 'user', queue = null, env = process.env, client = null, makeClient = undefined,
  now = new Date(), years = [], clock = () => Date.now() } = {}) {
  const st = agentState(env);
  const lv = LEVELS.includes(level) ? level : 'user';
  const grant = grantOf(lv);
  if (!st.connected) return { status: 503, error: NOT_CONNECTED };
  const q = readQuestion(body);
  if (q.error) return { status: 400, error: q.error };
  const log = { at: now.toISOString(), userEmail: user.email || null, role: lv, question: q.question, tools: [], model: DRAFT_MODEL() };
  if (!grant.personalQuestion && (looksPersonal(q.question) || looksPersonal(q.history))) {
    log.refusedReason = 'personal data in the question';
    await logAsk(db, log);
    return { status: 400, error: 'Ask without an email address or a phone number: personal data is not sent to the Agent.' };
  }
  const refs = refBook();
  const ctx = { refs, stories: new Map(), grant, queue: queue || null, now, years: yearsOf(years) };
  const results = [];
  const c = client || await clientFor(env, makeClient, { timeout: CALL_TIMEOUT_MS });
  const messages = [...q.history.map((h) => ({ role: h.role, content: h.text })), { role: 'user', content: q.question }];
  let resp = null;
  let input = 0, output = 0;
  const finish = async (answer, extra = {}) => {
    Object.assign(log, { inputTokens: input, outputTokens: output, ok: answer.ok, refusedReason: answer.ok ? null : (extra.reason || 'refused'),
      answerText: grant.keepAnswer && answer.ok ? answer.text : null, model: (resp && resp.model) || log.model });
    await logAsk(db, log);
    return { status: 200, answer };
  };
  const refuse = (reason, tools) => finish({ ok: false, text: REFUSED, figures: [], followups: [], tools, refused: reason }, { reason });
  const started = clock();
  for (let round = 0; round <= MAX_ROUNDS; round += 1) {
    // the app function may run 300 s: no new call after BUDGET_MS, and one call gives up at 60 s
    if (clock() - started > BUDGET_MS) return refuse('The question took too long.', log.tools.map((t) => t.name));
    try {
      resp = await c.beta.messages.create({
        model: DRAFT_MODEL(), max_tokens: MAX_TOKENS, betas: BETAS, fallbacks: 'default',
        thinking: { type: 'adaptive' },
        output_config: { effort: 'medium', format: { type: 'json_schema', schema: ANSWER_SCHEMA } },
        system: ASK_SYSTEM, tools: TOOLS, tool_choice: { type: 'auto' }, messages,
      });
    } catch (e) {
      return refuse('The Claude API call failed' + (e && e.status ? ` (${e.status})` : '') + '.', log.tools.map((t) => t.name));
    }
    input += (resp.usage && resp.usage.input_tokens) || 0;
    output += (resp.usage && resp.usage.output_tokens) || 0;
    if (resp.stop_reason === 'refusal') return refuse('The model declined this request.', log.tools.map((t) => t.name));
    if (resp.stop_reason === 'max_tokens') return refuse('The answer was cut off.', log.tools.map((t) => t.name));
    if (resp.stop_reason !== 'tool_use') break;
    if (round === MAX_ROUNDS) return refuse('Too many tool rounds.', log.tools.map((t) => t.name));
    const uses = (resp.content || []).filter((b) => b.type === 'tool_use');
    const out = [];
    for (const u of uses) {
      const r = await runTool(db, u.name, u.input, ctx);
      log.tools.push({ name: u.name, args: r.args ?? null, rows: r.result && Array.isArray(r.result.rows) ? r.result.rows.length : null, error: r.error || null });
      if (!r.error) results.push(r);
      out.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(r.error ? { error: r.error } : r.result), ...(r.error ? { is_error: true } : {}) });
    }
    messages.push({ role: 'assistant', content: resp.content });
    messages.push({ role: 'user', content: out });
  }
  const tools = [...new Set(log.tools.map((t) => t.name))];
  const text = (resp.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  let parsed;
  try { parsed = JSON.parse(text); } catch { return refuse('The answer was not the JSON asked for.', tools); }
  const check = checkAnswer(parsed, { results, book: refs.book, question: q.question });
  if (!check.ok) return refuse(check.unknownNumbers.length ? `numbers no tool gave: ${check.unknownNumbers.join(', ')}` : 'a figure did not match its ref', tools);
  const figures = (parsed.figures || []).map((f) => ({ value: f.value, label: String(f.label || '').slice(0, 80), ids: refs.book.get(f.ref).ids.slice(0, 200) }));
  return finish({ ok: true, text: String(parsed.text || ''), figures, followups: (parsed.followups || []).slice(0, 3).map((x) => String(x).slice(0, 200)), tools });
}

/** The names behind a figure, for the screen only (never sent to the API), cut to what the level may see. */
export async function namesOf(db, ids, { level = 'user', queue = null } = {}) {
  const list = [...new Set((ids || []).map(String))].slice(0, 200);
  if (!list.length) return [];
  const ctx = { grant: grantOf(LEVELS.includes(level) ? level : 'user'), queue };
  const rows = await db.prepare(`SELECT id, name, status, owner FROM people WHERE id IN (${list.map(() => '?').join(',')})`).all(...list);
  return rows.filter((r) => nameAllowed(ctx, r.owner)).map((r) => ({ id: r.id, name: r.name, stage: r.status }));
}

// ------------------------------------------------------------------ a suggestion --
export const SUGGESTION_MARK = 'From Ask Intake Agent: ';
export const MAX_SUGGESTION = 2000;
/** A suggestion the user hands over from the chat: one Feedback row (IDEA), marked. Nothing else changes. */
export function suggestionBody(text) {
  const t = String(text || '').trim();
  if (t.length < 4) return { error: 'Write the suggestion first.' };
  if (t.length > MAX_SUGGESTION) return { error: `A suggestion is at most ${MAX_SUGGESTION} characters.` };
  return { body: SUGGESTION_MARK + t };
}
