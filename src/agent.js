// THE AGENT, PHASE 1 (HIS PICK 15.12.2026 "Analītiķis + melnraksti"; College CRM/Agent/AGENT_CONCEPT.md): a weekly analyst
// and reply drafts, on the Claude API (the official SDK, @anthropic-ai/sdk).
//
// FAILS CLOSED, TWO GATES, BOTH OFF BY DEFAULT:
//   ANTHROPIC_API_KEY      not set = "not connected": no client is built, no call is made, every Agent route answers 409.
//   AGENT_PERSONAL_DATA=on nothing personal (names, addresses, phone numbers, message text, notes) goes to the API without
//                          it. Without it only the analyst runs, and the analyst ALWAYS reads anonymised aggregates only
//                          (counts, medians, stage timings, waiting-on-whom counts, channel and programme counts, survey
//                          scores; written survey answers are never sent). Drafts need it: else 409.
// A draft never sends itself: it goes into the edu@ reply box on the person page (src/edusend.js) and a person reads,
// edits and presses Send. The client is injectable (makeClient / client) so the tests never touch the network.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { report } from './reports.js';
import { waitingCounts } from './waiting.js';
import { localDate } from './bizday.js';
import { messagesFor, conversationFor } from './intake.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));

export const MODEL = 'claude-opus-5-5';
export const BETAS = ['server-side-fallback-2026-07-01'];
export const MAX_TOKENS = 16000;
export const KEY_ENV = 'ANTHROPIC_API_KEY';
export const GATE_ENV = 'AGENT_PERSONAL_DATA';
export const NOT_CONNECTED = 'The Agent is not connected';
export const NO_PERSONAL = 'Waiting for approval to send personal data';
export const PERIOD_DAYS = 90;
export const TARGET_DAYS = 14;
// The app function and the weekly cron may run 300 s (vercel.json, the Pro plan's default; its ceiling is 800 s). One call
// gives up at 270 s, with no automatic retry (a retry after a timeout would run past the function's end), and a failed
// run is kept with its error.
export const TIMEOUT_MS = 270_000;
export const FUNCTION_SECONDS = 300;

/** { connected, personal }: from the environment only, no network. */
export function agentState(env = process.env) {
  const connected = Boolean(String(env[KEY_ENV] || '').trim());
  return { connected, personal: connected && String(env[GATE_ENV] || '').trim().toLowerCase() === 'on' };
}

// the SDK is loaded only when a client is really built (with a key): a copy without the Agent never loads it, and the
// app starts as fast as before
const defaultMake = async (apiKey, { timeout = TIMEOUT_MS } = {}) => {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  return new Anthropic({ apiKey, timeout, maxRetries: 0 });
};

/** The client (or a promise of it), or null when not connected (then nothing is loaded or constructed). */
export function clientFor(env = process.env, makeClient = defaultMake, opts = {}) {
  if (!agentState(env).connected) return null;
  return makeClient(String(env[KEY_ENV]).trim(), opts);
}

// ------------------------------------------------------------------ the analyst's input --
const EMAIL_RE = /[^\s@"'<>]+@[^\s@"'<>]+\.[a-z]{2,}/i;
const PHONE_RE = /\+\d{6,}|\b\d{8,}\b/;
/** True when a payload holds something that looks like an email address or a phone number. The last check before a send. */
export const looksPersonal = (payload) => {
  const s = JSON.stringify(payload);
  return EMAIL_RE.test(s) || PHONE_RE.test(s);
};

// Values that come from typed fields are let through only when they are one of the app's own fixed names; anything else
// is counted as Other, so no free text can ride along inside a breakdown.
const channelNames = () => new Set([...Object.keys(CFG.channels || {}), ...Object.values(CFG.channels || {})]);
const fixed = (rows, allowed, key) => {
  const m = new Map();
  for (const r of rows || []) {
    const v = r.value === '(not recorded)' ? 'Not recorded' : allowed.has(String(r.value)) ? String(r.value) : 'Other';
    m.set(v, (m.get(v) || 0) + (Number(r.count) || 0));
  }
  return [...m.entries()].map(([v, n]) => ({ [key]: v, count: n }));
};
const stepOf = (s) => (s ? { of: Number(s.of) || 0, reached: Number(s.reached) || 0, pct: s.pct ?? null } : null);

/** The anonymised aggregates the analyst reads: the last PERIOD_DAYS days of Reports, counts and timings only. */
export async function analystInput(db, { now = new Date() } = {}) {
  const to = localDate(now);
  const from = localDate(new Date(now.getTime() - (PERIOD_DAYS - 1) * 86400000));
  const r = await report(db, { from, to });
  // waiting on whom: EVERY open person now, not only those who arrived in the period (Reports scopes its block to the chosen
  // years since 16.12.2026; the analyst keeps the whole picture). The four counts only; the ids never leave Intake.
  const wn = await waitingCounts(db);
  const s = r.summary || {};
  const fr = r.steps && r.steps.firstReply;
  const sv = r.surveys || {};
  return {
    period: { from, to, days: PERIOD_DAYS },
    targetMedianDaysToAdmission: TARGET_DAYS,
    people: { arrived: s.newLeads ?? null, reachedApplication: s.applications ?? null, admitted: s.admitted ?? null,
      openNow: s.activeApplicants ?? null, overdueSteps: s.overdue ?? null, openWithNoNextStep: s.noNextAction ?? null },
    medianDaysToAdmission: s.medianDaysToAdmission ?? null,
    medianDaysToAdmissionOf: s.medianOf ?? null,
    conversion: { pct: s.conversionPct ?? null, admitted: s.conversionA ?? null, of: s.conversionB ?? null, maturedDays: s.conversionDays ?? null },
    firstReply: fr ? { medianMinutes: fr.median ?? null, enquiries: fr.of ?? null, answered: fr.reached ?? null, noReply: fr.noReply ?? null } : null,
    steps: { leadToApplication: stepOf(r.steps && r.steps.leadToApplication), applicationToAdmitted: stepOf(r.steps && r.steps.applicationToAdmitted) },
    stages: ((r.funnel && r.funnel.stages) || []).map((x) => ({ stage: x.id, reached: x.reached, medianDaysInStage: x.waitDays, medianOf: x.waitOf })),
    waitingNow: { onUs: wn.us, onStudent: wn.student, onSis: wn.sis, notKnown: wn.unknown, open: wn.open },
    channels: fixed(r.breakdowns && r.breakdowns.source, channelNames(), 'channel'),
    programmes: fixed(r.breakdowns && r.breakdowns.programme, new Set(CFG.programmes || []), 'programme'),
    notProceedingReasons: fixed(r.lostReasons, new Set([...(CFG.closedReasons || []), ...(CFG.closedReasonsInternal || [])]), 'reason'),
    // survey SCORES only: the written answers never leave Intake
    surveys: {
      admitted: { sent: sv.admitted ? sv.admitted.sent : 0, answered: sv.admitted ? sv.admitted.answered : 0,
        easeAverage1to5: sv.admitted ? sv.admitted.easeAvg : null, easeOf: sv.admitted ? sv.admitted.easeOf : 0,
        foundUs: fixed((sv.admitted && sv.admitted.found) || [], new Set([...Object.values(CFG.channels || {}), 'Other']), 'way') },
      notProceeding: { sent: sv.notProceeding ? sv.notProceeding.sent : 0, answered: sv.notProceeding ? sv.notProceeding.answered : 0 },
    },
  };
}

// ------------------------------------------------------------------ the analyst --
export const ANALYST_SYSTEM = `You are the admissions analyst for Novikontas Academy, a maritime college. You read one JSON object of
anonymised figures from the admissions tool, Intake, for the period it names. The goal is a median of ${TARGET_DAYS} days from first
contact to admission.

Rules:
- Use ONLY the numbers in the JSON. Never invent, estimate or extrapolate a figure. If a figure is missing or null, say so
  instead of guessing.
- Every item you write carries the exact number from the JSON it is based on, and the JSON field it came from.
- Small samples (fewer than 10 people) are weak evidence: say so in the item.
- Plain, short English. No jargon.

Write:
1. waitLongest: where people wait longest (stages, first reply, waiting on whom), most days first.
2. dropOff: where people drop off (stage to stage, reasons for not proceeding).
3. fixes: exactly 3 proposed fixes, most useful first, each based on one number from the JSON.`;

const ITEM = (textKey) => ({ type: 'object', additionalProperties: false, required: [textKey, 'number', 'basedOn'],
  properties: { [textKey]: { type: 'string' }, number: { type: 'number' }, basedOn: { type: 'string' } } });
export const ANALYST_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['waitLongest', 'dropOff', 'fixes'],
  properties: {
    waitLongest: { type: 'array', items: ITEM('where') },
    dropOff: { type: 'array', items: ITEM('where') },
    fixes: { type: 'array', items: ITEM('fix') },
  },
};

// every number in the input, so each number the model gives can be checked against it
function numbersIn(v, out = new Set()) {
  if (typeof v === 'number' && Number.isFinite(v)) out.add(v);
  else if (Array.isArray(v)) v.forEach((x) => numbersIn(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => numbersIn(x, out));
  return out;
}
/** Is the result the shape asked for, and is every number in it one of the input's? */
export function checkResult(result, input) {
  const known = numbersIn(input);
  const items = [...(result.waitLongest || []), ...(result.dropOff || []), ...(result.fixes || [])];
  const unknown = items.map((x) => x.number).filter((n) => !known.has(n));
  const three = Array.isArray(result.fixes) && result.fixes.length === 3;
  return { threeFixes: three, unknownNumbers: unknown, ok: unknown.length === 0 && three };
}

const textOf = (resp) => (resp.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
/** stop_reason first, content after: { text } or { error }. */
function readResponse(resp) {
  if (!resp) return { error: 'The Agent did not answer.' };
  if (resp.stop_reason === 'refusal') return { error: 'The model declined this request.', refusal: true };
  if (resp.stop_reason === 'max_tokens') return { error: 'The answer was cut off (too long).' };
  const text = textOf(resp);
  if (!text) return { error: 'The answer was empty.' };
  return { text };
}

async function storeRun(db, run) {
  await db.prepare(`INSERT INTO agent_runs (kind, ran_at, ran_by, model, input_summary, result, stop_reason, input_tokens, output_tokens, error)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run('analyst', run.ranAt, run.ranBy || null, run.model || null, JSON.stringify(run.input),
    run.result ? JSON.stringify(run.result) : null, run.stopReason || null, run.inputTokens ?? null, run.outputTokens ?? null, run.error || null);
}

/**
 * One analyst run. { status, error } when it cannot run (409 not connected); else { status: 200 | 502, run }. Every run that
 * reached the API is kept (agent_runs), the failed ones with their error.
 */
export async function runAnalyst(db, { env = process.env, client = null, makeClient = defaultMake, by = null, now = new Date(), timeout = TIMEOUT_MS } = {}) {
  if (!agentState(env).connected) return { status: 409, error: NOT_CONNECTED };
  const input = await analystInput(db, { now });
  if (looksPersonal(input)) return { status: 500, error: 'The figures held something personal; nothing was sent.' };
  const c = client || await clientFor(env, makeClient, { timeout });
  const run = { ranAt: now.toISOString(), ranBy: by, model: MODEL, input };
  let resp;
  try {
    resp = await c.beta.messages.create({
      model: MODEL, max_tokens: MAX_TOKENS, betas: BETAS, fallbacks: 'default',
      thinking: { type: 'adaptive' },
      output_config: { effort: 'high', format: { type: 'json_schema', schema: ANALYST_SCHEMA } },
      system: ANALYST_SYSTEM,
      messages: [{ role: 'user', content: `Intake figures (JSON):\n${JSON.stringify(input, null, 2)}` }],
    });
  } catch (e) {
    run.error = 'The Claude API call failed' + (e && e.status ? ` (${e.status})` : '') + '.';
    await storeRun(db, run);
    return { status: 502, run };
  }
  run.model = resp.model || MODEL;
  run.stopReason = resp.stop_reason || null;
  run.inputTokens = resp.usage ? resp.usage.input_tokens : null;
  run.outputTokens = resp.usage ? resp.usage.output_tokens : null;
  const read = readResponse(resp);
  if (read.error) { run.error = read.error; await storeRun(db, run); return { status: 502, run }; }
  let result;
  try { result = JSON.parse(read.text); } catch { run.error = 'The answer was not the JSON asked for.'; await storeRun(db, run); return { status: 502, run }; }
  result.check = checkResult(result, input);
  run.result = result;
  await storeRun(db, run);
  return { status: 200, run };
}

/** The newest analyst run, for the Agent panel on Reports. */
export async function latestRun(db) {
  const r = await db.prepare(`SELECT id, ran_at, ran_by, model, result, stop_reason, input_tokens, output_tokens, error FROM agent_runs
    WHERE kind = 'analyst' ORDER BY id DESC LIMIT 1`).get();
  if (!r) return null;
  let result = null; try { result = r.result ? JSON.parse(r.result) : null; } catch { result = null; }
  return { id: r.id, ranAt: r.ran_at, ranBy: r.ran_by, model: r.model, stopReason: r.stop_reason, inputTokens: r.input_tokens,
    outputTokens: r.output_tokens, error: r.error, result };
}

// ------------------------------------------------------------------ reply drafts --
export const DRAFT_SYSTEM = `You draft email replies for the Admissions team of Novikontas Academy, a maritime college in Riga.
A person in Admissions reads your draft, edits it and sends it from edu@novikontas.org.

Rules:
- Reply in the language the person wrote their latest message in.
- Short and plain: a few sentences. Answer what they asked.
- Use only facts from the conversation and the programme list given. Never promise a place, a price or a date that is not
  in them. If you do not know something, say Admissions will check and come back.
- Write as the Admissions team. Sign off as "Novikontas Academy Admissions".
- Output only the email text: no subject line, no notes to the staff member.`;
const MAX_ITEMS = 20, MAX_CHARS = 3000;
const cut = (s) => { const t = String(s || '').trim(); return t.length > MAX_CHARS ? t.slice(0, MAX_CHARS) + ' [...]' : t; };

/** The person's conversation, oldest first, the newest MAX_ITEMS: every channel they wrote on and every email we sent. */
export async function conversationOf(db, personId) {
  const mails = await conversationFor(db, personId);
  const other = (await messagesFor(db, personId)).filter((m) => !['gmail', 'email'].includes(m.channel));
  const items = [
    ...mails.map((m) => ({ at: m.at, from: m.dir === 'out' ? 'Admissions' : 'Them', channel: 'email', text: cut(m.bodyClean || m.body) })),
    ...other.map((m) => ({ at: m.occurred_at, from: 'Them', channel: m.channel, text: cut(m.bodyClean || m.body) })),
  ].filter((x) => x.text).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return items.slice(-MAX_ITEMS);
}

/** A reply draft for one person. 409 unless both gates are on. { status: 200, draft } puts text in the reply box, nothing more. */
export async function draftReply(db, personId, { env = process.env, client = null, makeClient = defaultMake, timeout = TIMEOUT_MS } = {}) {
  const st = agentState(env);
  if (!st.connected) return { status: 409, error: NOT_CONNECTED };
  if (!st.personal) return { status: 409, error: NO_PERSONAL };
  const p = await db.prepare('SELECT id, name, programme, status FROM people WHERE id = ?').get(String(personId || ''));
  if (!p) return { status: 404, error: 'not found' };
  const convo = await conversationOf(db, p.id);
  if (!convo.some((x) => x.from === 'Them')) return { status: 400, error: 'There is nothing from them to answer yet.' };
  const facts = { name: p.name, programmeAskedAbout: p.programme || null, stage: p.status, programmes: CFG.programmes || [] };
  const c = client || await clientFor(env, makeClient, { timeout });
  let resp;
  try {
    resp = await c.beta.messages.create({
      model: MODEL, max_tokens: MAX_TOKENS, betas: BETAS, fallbacks: 'default',
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
      system: DRAFT_SYSTEM,
      messages: [{ role: 'user', content: `Facts (JSON):\n${JSON.stringify(facts)}\n\nConversation, oldest first (JSON):\n${JSON.stringify(convo, null, 1)}\n\nDraft the reply to their latest message.` }],
    });
  } catch (e) {
    return { status: 502, error: 'The Claude API call failed' + (e && e.status ? ` (${e.status})` : '') + '.' };
  }
  const read = readResponse(resp);
  if (read.error) return { status: 502, error: read.error };
  return { status: 200, draft: read.text, model: resp.model || MODEL };
}
