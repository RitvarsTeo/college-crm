// SURVEYS (Agent phase 0, HIS PICK 15.12.2026 "both"; College CRM/Agent/AGENT_CONCEPT.md). After a person moves to
// Admitted: 3 questions (what was slow, how easy 1-5, how they found us). After Not proceeding: 1 question (why).
//
// QUEUED, NOT SENT. The invite is made by itself when the stage changes (src/history.js logEvent, a status event); it is
// sent only by src/surveysend.js, and only with SURVEYS_SEND=on AND edu@ connected for sending. Default: nothing goes out.
//
// THE PUBLIC ANSWER PAGE /s/<token> (no sign-in; OPEN_PAGES in test/security_guards.test.js). Its only proof is the token:
// 32 random bytes, made when the invite is sent, written into the email and kept here ONLY as its SHA-256. One use, 30 days
// from sending. A wrong, used or expired token gets one and the same page and writes nothing. The page shows no name, no
// address, nothing about the person: only the questions. Everything printed is escaped.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));

export const KINDS = { Admitted: 'admitted', 'Not proceeding': 'not_proceeding' };
export const TTL_DAYS = 30;
export const MAX_TEXT = 2000;
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;   // 32 bytes, base64url
export const OTHER = 'Other';
/** How they found us: the channel names Intake already uses (config channels), and Other. */
export const FOUND_CHOICES = () => [...new Set([...Object.values(CFG.channels || {}), OTHER])];

export const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
export const newToken = () => crypto.randomBytes(32).toString('base64url');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nowIso = () => new Date().toISOString();

/**
 * Queue one invite for this person and stage (Admitted or Not proceeding); any other stage does nothing. One invite per
 * person and kind, ever: a second move to the same stage adds nothing. Never throws (a status change must not fail on it).
 */
export async function queueSurvey(db, personId, status, at = nowIso()) {
  const kind = KINDS[status];
  if (!kind || !personId) return false;
  // one statement that cannot fail on a repeat (inside a Postgres transaction a failed statement would spoil the rest)
  try {
    const r = await db.prepare('INSERT INTO survey_invites (person_id, kind, created_at) VALUES (?,?,?) ON CONFLICT (person_id, kind) DO NOTHING')
      .run(String(personId), kind, at);
    return Number(r.changes) > 0;
  } catch { return false; }
}

/** The invite a token opens, or null: sent, not answered, not expired. Reads only; never writes. */
async function liveInvite(db, token, now) {
  if (!TOKEN_RE.test(String(token || ''))) return null;
  return db.prepare(`SELECT id, kind FROM survey_invites WHERE token_hash = ? AND sent_at IS NOT NULL AND answered_at IS NULL
    AND expires_at > ?`).get(hashToken(token), now) || null;
}

// ------------------------------------------------------------------ the page --
const PAGE_HEAD = (title) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)} - Novikontas Academy</title>
<style>
  :root{--ink:#011111;--t2:#415c8f;--line:#dde3ea;--navy:#0a2463;--blue:#29a8df;--bg:#f5f7fa;--card:#fff}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 Inter,system-ui,-apple-system,"Segoe UI",sans-serif}
  main{max-width:640px;margin:0 auto;padding:32px 16px 48px}
  h1{font-size:24px;margin:0 0 16px;color:var(--navy)}
  form,section{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px 22px}
  label,legend{display:block;font-weight:600;margin:0 0 6px}
  fieldset{border:0;margin:0 0 18px;padding:0}
  textarea,select{width:100%;font:inherit;padding:8px;border:1px solid var(--line);border-radius:8px}
  .scale{display:flex;gap:14px;flex-wrap:wrap}
  .scale label{font-weight:400;display:inline}
  button{font:inherit;background:var(--navy);color:#fff;border:0;border-radius:8px;padding:10px 18px;cursor:pointer}
  .err{color:#b42318;margin:0 0 12px}
</style></head><body><main>`;
const PAGE_END = '</main></body></html>';

export const GONE_PAGE = `${PAGE_HEAD('Survey')}<h1>Novikontas Academy</h1><section><p>This link has expired or was already used.</p>
<p>Thank you all the same.</p></section>${PAGE_END}`;
export const THANKS_PAGE = `${PAGE_HEAD('Thank you')}<h1>Novikontas Academy</h1><section><p>Thank you. Your answer is saved.</p></section>${PAGE_END}`;

function formPage(kind, { error = '', values = {} } = {}) {
  const err = error ? `<p class="err">${esc(error)}</p>` : '';
  if (kind === 'not_proceeding') {
    return `${PAGE_HEAD('One question')}<h1>One question</h1><form method="post">${err}
<fieldset><label for="why">Why did your application not go ahead?</label>
<textarea id="why" name="why" rows="5" maxlength="${MAX_TEXT}" required>${esc(values.why || '')}</textarea></fieldset>
<button type="submit">Send</button></form>${PAGE_END}`;
  }
  const ease = Number(values.ease) || 0;
  return `${PAGE_HEAD('Three questions')}<h1>Three questions</h1><form method="post">${err}
<fieldset><label for="slow">What was slow?</label>
<textarea id="slow" name="slow" rows="4" maxlength="${MAX_TEXT}">${esc(values.slow || '')}</textarea></fieldset>
<fieldset><legend>How easy was it to apply? (1 = hard, 5 = easy)</legend><div class="scale">${[1, 2, 3, 4, 5].map((n) =>
    `<label><input type="radio" name="ease" value="${n}" required${ease === n ? ' checked' : ''}> ${n}</label>`).join('')}</div></fieldset>
<fieldset><label for="found">How did you find us?</label><select id="found" name="found"><option value="">Choose one</option>${FOUND_CHOICES().map((c) =>
    `<option value="${esc(c)}"${values.found === c ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></fieldset>
<button type="submit">Send</button></form>${PAGE_END}`;
}

/** GET /s/<token>: { status, html }. The questions for a live invite, else the one "expired or used" page. Writes nothing. */
export async function surveyPage(db, token, { now = nowIso() } = {}) {
  const inv = await liveInvite(db, token, now);
  if (!inv) return { status: 404, html: GONE_PAGE };
  return { status: 200, html: formPage(inv.kind) };
}

const clean = (v) => String(v ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();

/** The answers of one form, checked: { ok, answers, ease, found } or { error }. */
export function readAnswers(kind, form) {
  const get = (k) => (form && typeof form.get === 'function' ? form.get(k) : form && form[k]);
  if (kind === 'not_proceeding') {
    const why = clean(get('why'));
    if (!why) return { error: 'Write a few words first.' };
    if (why.length > MAX_TEXT) return { error: `At most ${MAX_TEXT} characters.` };
    return { ok: true, answers: { why }, ease: null, found: null };
  }
  const slow = clean(get('slow'));
  const ease = Number(get('ease'));
  const found = clean(get('found'));
  if (slow.length > MAX_TEXT) return { error: `At most ${MAX_TEXT} characters.` };
  if (!Number.isInteger(ease) || ease < 1 || ease > 5) return { error: 'Choose how easy it was, 1 to 5.' };
  if (found && !FOUND_CHOICES().includes(found)) return { error: 'Choose one of the ways in the list.' };
  return { ok: true, answers: { slow, ease, found: found || null }, ease, found: found || null };
}

/** POST /s/<token>: saves the answers once. { status, html }. A wrong, used or expired token writes nothing. */
export async function answerSurvey(db, token, form, { now = nowIso() } = {}) {
  const inv = await liveInvite(db, token, now);
  if (!inv) return { status: 404, html: GONE_PAGE };
  const a = readAnswers(inv.kind, form);
  if (a.error) {
    const values = {};
    for (const k of ['why', 'slow', 'ease', 'found']) values[k] = clean(form && typeof form.get === 'function' ? form.get(k) : '');
    return { status: 400, html: formPage(inv.kind, { error: a.error, values }) };
  }
  // one use: only the row still unanswered and unexpired is written, so two sends at once save one answer
  const r = await db.prepare(`UPDATE survey_invites SET answered_at = ?, answers = ?, ease = ?, found = ?
    WHERE id = ? AND answered_at IS NULL AND expires_at > ?`).run(now, JSON.stringify(a.answers), a.ease, a.found, inv.id, now);
  if (!(Number(r.changes) > 0)) return { status: 404, html: GONE_PAGE };
  return { status: 200, html: THANKS_PAGE };
}

// ------------------------------------------------------------------ reading --
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

/** The person page: each invite of this person, never its token hash. */
export async function surveysFor(db, personId) {
  const rows = await db.prepare(`SELECT kind, created_at, sent_at, expires_at, answered_at, answers FROM survey_invites
    WHERE person_id = ? ORDER BY id`).all(String(personId || ''));
  return rows.map((r) => ({ kind: r.kind, createdAt: r.created_at, sentAt: r.sent_at || null, expiresAt: r.expires_at || null,
    answeredAt: r.answered_at || null, answers: r.answered_at ? parse(r.answers) : null }));
}

/**
 * The Reports block: per kind how many are queued, sent and answered; the average ease; how they found us; the newest
 * written answers (20 of each, text only, no person). Small reads: counts, and LIMIT 20.
 */
export async function surveyReport(db) {
  const by = await db.prepare(`SELECT kind, COUNT(*) AS n, SUM(CASE WHEN sent_at IS NOT NULL THEN 1 ELSE 0 END) AS sent,
      SUM(CASE WHEN answered_at IS NOT NULL THEN 1 ELSE 0 END) AS answered FROM survey_invites GROUP BY kind`).all();
  const one = (k) => { const r = by.find((x) => x.kind === k) || {}; const n = Number(r.n) || 0, sent = Number(r.sent) || 0;
    return { queued: n - sent, sent, answered: Number(r.answered) || 0 }; };
  const e = await db.prepare(`SELECT AVG(ease) AS avg, COUNT(ease) AS n FROM survey_invites WHERE answered_at IS NOT NULL AND ease IS NOT NULL`).get();
  const found = (await db.prepare(`SELECT found AS value, COUNT(*) AS count FROM survey_invites WHERE answered_at IS NOT NULL AND found IS NOT NULL
    GROUP BY found ORDER BY count DESC`).all()).map((r) => ({ value: r.value, count: Number(r.count) || 0 }));
  const texts = async (kind, key) => (await db.prepare(`SELECT answered_at, answers FROM survey_invites WHERE kind = ? AND answered_at IS NOT NULL
    ORDER BY answered_at DESC LIMIT 20`).all(kind)).map((r) => ({ at: r.answered_at, text: String((parse(r.answers) || {})[key] || '') }))
    .filter((x) => x.text);
  // EVERY FIGURE OPENS ITS LIST (his rule, said again 16.12.2026): the people behind each count, for Reports' click only (the
  // Agent takes the counts by name and never these). Ids only.
  const ids = {};
  const add = (k, id) => { (ids[k] = ids[k] || []).push(String(id)); };
  for (const r of await db.prepare(`SELECT person_id, kind, CASE WHEN sent_at IS NULL THEN 0 ELSE 1 END AS s,
      CASE WHEN answered_at IS NULL THEN 0 ELSE 1 END AS a, CASE WHEN ease IS NULL THEN 0 ELSE 1 END AS e,
      CASE WHEN answered_at IS NULL THEN NULL ELSE found END AS f FROM survey_invites`).all()) {
    add(`${r.kind}:${Number(r.s) ? 'sent' : 'queued'}`, r.person_id);
    if (Number(r.a)) add(`${r.kind}:answered`, r.person_id);
    if (Number(r.a) && Number(r.e)) add(`${r.kind}:ease`, r.person_id);
    if (r.f != null) add(`${r.kind}:found:${r.f}`, r.person_id);
  }
  return {
    ids,
    admitted: { ...one('admitted'), easeAvg: e && Number(e.n) ? Math.round(Number(e.avg) * 10) / 10 : null, easeOf: Number(e && e.n) || 0, found },
    notProceeding: one('not_proceeding'),
    slow: await texts('admitted', 'slow'),
    reasons: await texts('not_proceeding', 'why'),
  };
}
