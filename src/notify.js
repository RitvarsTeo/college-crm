// NOTIFICATIONS TO ADMISSIONS (his pick 07.12.2026: email right away to Marina and Ieva, all four events, picture section 5
// option A: a SHORT email, one line and an "Open in Intake" button, never the message text).
//
//   message   a person wrote (edu@ or another channel) and nobody has answered after notify.waitMinutes
//   overdue   a step (task) passed its day and is not done
//   sisNew    a new submitted application in the SIS (src/sync.js storeSisRow)
//   withdrew  a person withdrew their SIS application (src/sync.js storeSisRow)
//
// Each event is written ONCE to notify_outbox (dedupe_key UNIQUE). A sender step drains the outbox with edu@'s own Gmail
// sign-in (07.12.2026: edu@ is asked for send separately). Until that sign-in carries gmail.send, rows stay 'queued' and the
// status says "edu@ is not connected for sending yet". config notify.on (default true) switches it all off. A row older
// than notify.maxAgeHours is not sent late ('stale'), so the first send never mails a pile of old news.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { oauthClient, tokenUrl, googleCodeOf, withCode, loadGmailRefreshToken } from '../lib/gmail.js';
import { GMAIL_API, RECIPIENTS as FEEDBACK_TO } from '../lib/notify.js';
import { appOrigin } from './apporigin.js';
import { localDate, localDateTime, todayStart } from './bizday.js';
import { REAL_PEOPLE } from './realpeople.js';
import { SIS_DRAFT_SQL } from './lifecycle.js';
import { IN_TOUCH_STEPS } from './intake.js';
import { phoneWatch, adminAddresses, lastSignOfLife } from './phonewatch.js';
import { sharedNumbersCheck } from './sharednumbers.js';
import { isWeekend, hoursOutsideWeekend } from './weekend.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FULL_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
const FILE_CFG = FULL_CFG.notify || {};
const CONFIG_ADMINS = FULL_CFG.admins || [];

export const EVENTS = ['message', 'overdue', 'sisNew', 'withdrew'];
export const FROM = 'edu@novikontas.org';
export const SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const DEFAULT_ORIGIN = 'https://intake.novikontas.org';
const MAX_TRIES = 3;
const PER_RUN = 20;

// Where a message arrived, in the subject's words. A channel not listed here (calls, SIS, events) is not "a person wrote".
const WROTE_ON = { gmail: 'on edu@', email: 'by email', whatsapp: 'on WhatsApp', website: 'on the website',
  facebook: 'on Facebook', instagram: 'on Instagram', messenger: 'on Messenger', linkedin: 'on LinkedIn', tiktok: 'on TikTok' };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isAddress = (x) => /^[^\s@<>,"]+@[^\s@<>,"]+\.[^\s@<>,"]+$/.test(String(x || '').trim());

/** The notify settings: config/prototype.json notify, or what a test hands in. */
export function settings(cfg = FILE_CFG) {
  const c = cfg || {};
  const ev = c.events || {};
  return {
    on: c.on !== false,
    to: [...new Set((c.to || []).map((t) => String((t && typeof t === 'object') ? t.email || '' : t).trim().toLowerCase()).filter(isAddress))],
    events: Object.fromEntries(EVENTS.map((e) => [e, ev[e] !== false])),
    waitMinutes: Number(c.waitMinutes) > 0 ? Number(c.waitMinutes) : 30,
    maxAgeHours: Number(c.maxAgeHours) > 0 ? Number(c.maxAgeHours) : 24,
  };
}

/** "14:10" today (Riga), "06.12 14:10" on another day. */
export function shortTime(at, now = new Date()) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  const t = localDateTime(d).slice(11, 16);
  if (localDate(d) === localDate(now)) return t;
  const [, m, day] = localDate(d).split('-');
  return `${day}.${m} ${t}`;
}
const shortDay = (at) => { const d = localDate(at); if (!d) return ''; const [, m, day] = d.split('-'); return `${day}.${m}`; };

/** Where "Open in Intake" goes: the person page, or the Inbox when nobody is linked yet. */
export function linkFor(personId, env = process.env) {
  const origin = appOrigin(env) || DEFAULT_ORIGIN;
  return origin + (personId ? '/#/person/' + encodeURIComponent(personId) : '/#/inbox');
}

/** The email (option A): subject, one line, one button. Nothing personal beyond the line. */
export function mailFor(event, { channel = 'gmail', at = '', personId = null, now = new Date(), env = process.env } = {}) {
  const when = shortTime(at, now);
  const words = {
    message: [`New message waits: a person wrote ${WROTE_ON[channel] || 'to Intake'}`, `A person wrote ${when} and nobody has answered yet.`],
    overdue: [`Task overdue: a step was due ${shortDay(at)}`, `A step was due ${shortDay(at)} and is not done yet.`],
    sisNew: ['New SIS application: a person applied', `A person submitted an application in the SIS at ${when}.`],
    withdrew: ['Person withdrew: an SIS application was withdrawn', `A person withdrew their SIS application at ${when}.`],
  }[event];
  if (!words) throw new Error('unknown notify event');
  const subject = 'Intake · ' + words[0];
  const href = linkFor(personId, env);
  // one font (Inter, the app's), plain and short, styled like the app's other emails; every value escaped
  const html = '<div style="font-family:Inter,Arial,sans-serif;font-size:15px;line-height:1.5;color:#0a2463;max-width:520px">'
    + '<p style="margin:0 0 18px">' + esc(words[1]) + '</p>'
    + '<a href="' + esc(href) + '" style="display:inline-block;background:#0a2463;color:#ffffff;text-decoration:none;'
    + 'padding:10px 18px;border-radius:6px;font-weight:600">Open in Intake</a></div>';
  const plain = words[1] + '\n\nOpen in Intake: ' + href;
  return { subject, html, plain };
}

/** One row in the outbox; a second time with the same key changes nothing. true when it was new. */
export async function queue(db, { key, event, personId = null, ref = null, at, now = new Date(), cfg, env = process.env, channel }) {
  const s = settings(cfg);
  if (!s.on || !s.events[event]) return false;
  const m = mailFor(event, { channel, at, personId, now, env });
  const r = await db.prepare(`INSERT INTO notify_outbox (dedupe_key, event, person_id, ref, to_list, subject, html, plain, created_at, status, tries)
    VALUES (?,?,?,?,?,?,?,?,?,'queued',0) ON CONFLICT (dedupe_key) DO NOTHING`)
    .run(key, event, personId, ref == null ? null : String(ref), s.to.join(', '), m.subject, m.html, m.plain, now.toISOString());
  return Number(r.changes) > 0;
}

// (1) A MESSAGE WAITS: an Inbox card still new, unanswered, older than the wait (a quick reply or a person taking it
// cancels it) and younger than maxAgeHours (so the first run never mails old cards).
export async function detectWaiting(db, { now = new Date(), cfg, env = process.env } = {}) {
  const s = settings(cfg);
  if (!s.on || !s.events.message) return 0;
  const before = new Date(now.getTime() - s.waitMinutes * 60000).toISOString();
  const after = new Date(now.getTime() - s.maxAgeHours * 3600000).toISOString();
  const chans = Object.keys(WROTE_ON);
  const rows = await db.prepare(`SELECT id, channel, received_at, person_id FROM inbound
    WHERE state = 'new' AND first_reply_at IS NULL AND COALESCE(source, '') = 'provider'
      AND channel IN (${chans.map(() => '?').join(',')}) AND received_at <= ? AND received_at >= ?`).all(...chans, before, after);
  let n = 0;
  for (const r of rows) {
    if (await queue(db, { key: 'message:' + r.id, event: 'message', personId: r.person_id, ref: r.id, at: r.received_at, channel: r.channel, now, cfg, env })) n++;
  }
  return n;
}

// (2) A TASK OVERDUE: the same rule as the app's Overdue (due before today, Riga), a step on a list (an open person, or
// an in-touch step of a finished one), never a draft in the SIS. Only steps that became overdue today, so the first run
// never mails the old ones. The key carries due_at: a step moved to a new day and missed again mails again.
export async function detectOverdue(db, { now = new Date(), cfg, env = process.env } = {}) {
  const s = settings(cfg);
  if (!s.on || !s.events.overdue) return 0;
  const today = todayStart(now);
  const yesterday = todayStart(new Date(new Date(today).getTime() - 12 * 3600000));
  const rows = await db.prepare(`SELECT t.id, t.person_id, t.due_at FROM tasks t JOIN ${REAL_PEOPLE} pe ON pe.id = t.person_id
    WHERE t.done_at IS NULL AND (pe.status NOT IN ('Admitted', 'Not proceeding') OR t.label IN (${IN_TOUCH_STEPS.map(() => '?').join(',')}))
      AND NOT ${SIS_DRAFT_SQL} AND t.due_at < ? AND t.due_at >= ?`).all(...IN_TOUCH_STEPS, today, yesterday);
  let n = 0;
  for (const r of rows) {
    if (await queue(db, { key: `overdue:${r.id}:${r.due_at}`, event: 'overdue', personId: r.person_id, ref: r.id, at: r.due_at, now, cfg, env })) n++;
  }
  return n;
}

/**
 * (3) and (4), called by src/sync.js storeSisRow with the copy it held before (old) and the new one (r): what the change
 * means for Admissions, or null. Queued after the record is placed, so the link can open the person.
 */
export function sisEventOf(old, r, { now = new Date(), cfg } = {}) {
  const s = settings(cfg);
  const recent = !r.changed_at || (now.getTime() - new Date(r.changed_at).getTime()) <= s.maxAgeHours * 3600000;
  if (!recent) return null;
  if (r.status === 'submitted' && (!old || ['registered', 'started'].includes(old.status)))
    return { event: 'sisNew', key: `sisNew:${r.reference}:${r.application_id}`, reference: r.reference, applicationId: r.application_id, at: r.submitted_at || r.changed_at };
  if (r.status === 'withdrawn' && (!old || old.status !== 'withdrawn'))
    return { event: 'withdrew', key: `withdrew:${r.reference}:${r.application_id}`, reference: r.reference, applicationId: r.application_id, at: r.changed_at };
  return null;
}

/** The SIS events of one run into the outbox, each with the person the record is linked to now. */
export async function queueSis(db, list, { now = new Date(), cfg, env = process.env } = {}) {
  let n = 0;
  for (const e of list || []) {
    const row = await db.prepare('SELECT person_id FROM sis_applicants WHERE reference = ? AND person_id IS NOT NULL LIMIT 1').get(e.reference);
    if (await queue(db, { key: e.key, event: e.event, personId: (row && row.person_id) || null, ref: e.reference, at: e.at, now, cfg, env })) n++;
  }
  return n;
}

// ------------------------------------------------------------------------------------------------ the sender --
// 07.12.2026: Intake sends with edu@'s OWN Gmail sign-in (lib/gmail.js, option B, the one that reads edu@), once that
// sign-in also carries gmail.send. Without send, rows stay 'queued' and the Channels status and the log say
// NOT_FOR_SENDING. Never silent. No credential is ever written to a file: the sign-in stays encrypted in sync_state.

export const NOT_FOR_SENDING = 'edu@ is not connected for sending yet';
const STATE = 'notify_outbox';                           // sync_state: the last run of the sender (when, what it said)

/** Does this token (a scope string, or Google's token reply / a stored detail with `scope`) allow sending? */
export function hasSendScope(token) {
  const scope = typeof token === 'string' ? token : String((token && token.scope) || '');
  return scope.split(/\s+/).includes(SEND_SCOPE);
}

/** What edu@'s stored sign-in says about its scope, with no network: true, false (none, or no send), or null (scope not recorded). */
async function storedScope(db) {
  const row = await db.prepare("SELECT value, detail FROM sync_state WHERE name = 'gmail_oauth'").get();
  if (!row || !row.value) return false;
  let d = {}; try { d = JSON.parse(row.detail || '{}'); } catch { d = {}; }
  return d.scope ? hasSendScope(d.scope) : null;
}

const hasStoredRow = async (db) => Boolean(await db.prepare("SELECT 1 AS y FROM sync_state WHERE name = 'gmail_oauth'").get());

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const wrap76 = (b) => b.replace(/.{1,76}/g, (x) => x + '\r\n').trimEnd();
/** The email as Gmail's send call wants it: plain text + HTML, From edu@. */
export function mimeOf({ to, subject, plain, html }) {
  const alt = 'alt' + crypto.randomBytes(8).toString('hex');
  return [`From: Intake <${FROM}>`, `To: ${String(to).replace(/[\r\n]+/g, ' ')}`, `Subject: =?UTF-8?B?${b64(String(subject).replace(/[\r\n]+/g, ' '))}?=`, 'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${alt}"`, '', `--${alt}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    wrap76(b64(plain)), `--${alt}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap76(b64(html)), `--${alt}--`].join('\r\n');
}

/** The real sender: edu@'s token, POST users/me/messages/send. { ok } or { ok:false, notConnected|retry, why }. Never throws. */
export function eduSender({ db, env = process.env, fetchImpl = fetch }) {
  return async (mail) => {
    try {
      if ((await storedScope(db)) === false && !env.GMAIL_OAUTH_REFRESH_TOKEN) return { ok: false, notConnected: true, why: NOT_FOR_SENDING };
      const refresh = await loadGmailRefreshToken(db, env);
      if (!refresh) return { ok: false, notConnected: true, why: NOT_FOR_SENDING };
      const c = oauthClient(env);
      if (!c.ok) return { ok: false, notConnected: true, why: NOT_FOR_SENDING };
      const tr = await fetchImpl(tokenUrl(env), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: c.id, client_secret: c.secret }).toString() });
      if (!tr.ok) return { ok: false, retry: true, why: withCode('Google refused the edu@ sign-in', await googleCodeOf(tr)) };
      const tok = await tr.json();
      if (!hasSendScope(tok)) return { ok: false, notConnected: true, why: NOT_FOR_SENDING };
      const raw = Buffer.from(mimeOf(mail), 'utf8').toString('base64url');
      const sr = await fetchImpl(GMAIL_API(env) + '/users/me/messages/send', { method: 'POST',
        headers: { authorization: 'Bearer ' + tok.access_token, 'content-type': 'application/json' }, body: JSON.stringify({ raw }) });
      return sr.ok ? { ok: true } : { ok: false, why: withCode('Gmail refused the send (' + sr.status + ')', await googleCodeOf(sr)) };
    } catch { return { ok: false, retry: true, why: 'no answer from Google' }; }
  };
}

/** Still worth sending? A reply or a done step since it was queued cancels it. */
export async function stillTrue(db, row) {
  if (row.event === 'message') {
    const i = await db.prepare('SELECT state, first_reply_at FROM inbound WHERE id = ?').get(Number(row.ref));
    return Boolean(i && i.state === 'new' && !i.first_reply_at);
  }
  if (row.event === 'overdue') {
    const t = await db.prepare('SELECT done_at FROM tasks WHERE id = ?').get(Number(row.ref));
    return Boolean(t && !t.done_at);
  }
  if (row.event === 'phoneSilent') {   // a sign of life came back before it went (any push, or a relay read): no email
    const n = await lastSignOfLife(db);
    return !(n.lastAt && Date.parse(n.lastAt) > Date.parse(String(row.ref)));
  }
  return true;
}

// (5) THE PHONE IS SILENT (his pick 17.12.2026, src/phonewatch.js): no pushed call event for 2 hours of working time = one
// email to the admins (not the Admissions list), once per silence (the key is the last event's time), the same day only
// (maxAgeHours makes a late one stale). notify.on false = none.
// the admins: config accounts, and the active sign-in users whose first name is an admin's (an admin with no config account
// still gets it). HIS RULE 17.12.2026: an alarm goes to Ritvars only, never Aigars or Marina (the bars stay for admins).
async function alarmTo(db) {
  const admins = new Set((CONFIG_ADMINS || []).map((a) => String(a).toLowerCase()));
  const users = (await db.prepare("SELECT email, display_name FROM crm_users WHERE active = 1").all())
    .filter((u) => u.email && admins.has(String(u.display_name || '').trim().split(/\s+/)[0].toLowerCase())).map((u) => String(u.email).toLowerCase());
  return [...new Set([...adminAddresses(), ...users])].filter((a) => /^ritvars\./.test(a)).join(', ');
}

// (6) SHARED NUMBERS (his rule 21.12.2026, src/sharednumbers.js): the daily self-check sends at most ONE email a day, a digest
// with counts only ("13 shared numbers, 16 people, 48 cards"), and only when the set GREW since the last digest (21.12.2026,
// his words "why did i receive so many notifications": release 280 sent one email per number). The numbers already mailed are
// remembered in sync_state; the per-number emails of 280 count as mailed, so nothing is sent again.
export const SHARED_MAILED = 'shared_numbers_mailed';
export async function queueSharedNumbers(db, { now = new Date(), cfg, env = process.env } = {}) {
  const list = await sharedNumbersCheck(db, { now });
  if (!list || !list.length || !settings(cfg).on) return 0;
  const st = await db.prepare('SELECT detail FROM sync_state WHERE name = ?').get(SHARED_MAILED);
  let mailed;
  try { mailed = new Set(st ? JSON.parse(st.detail || '[]') : []); } catch { mailed = new Set(); }
  if (!st) for (const r of await db.prepare("SELECT dedupe_key FROM notify_outbox WHERE event = 'sharedNumber'").all()) mailed.add(String(r.dedupe_key).replace(/^sharedNumber:/, ''));
  const grew = list.some((x) => !mailed.has(x.tail));
  const remember = () => db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES (?, ?, ?, ?)
    ON CONFLICT (name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at, detail = excluded.detail`)
    .run(SHARED_MAILED, String(mailed.size), now.toISOString(), JSON.stringify([...mailed]));
  if (!grew) { if (!st) await remember(); return 0; }
  const to = await alarmTo(db);
  if (!to) return 0;
  const people = list.reduce((n, x) => n + x.people, 0), cards = list.reduce((n, x) => n + x.cards, 0);
  const href = (appOrigin(env) || DEFAULT_ORIGIN) + '/#/';
  const line = `${list.length} shared ${list.length === 1 ? 'number' : 'numbers'}, ${people} ${people === 1 ? 'person' : 'people'}, ${cards} Inbox ${cards === 1 ? 'card' : 'cards'}. Intake does not use them to tell who somebody is. Whose are they? See the Admin bar on Home.`;
  const html = '<div style="font-family:Inter,Arial,sans-serif;font-size:15px;line-height:1.5;color:#0a2463;max-width:520px">'
    + '<p style="margin:0 0 18px">' + esc(line) + '</p>'
    + '<a href="' + esc(href) + '" style="display:inline-block;background:#0a2463;color:#ffffff;text-decoration:none;'
    + 'padding:10px 18px;border-radius:6px;font-weight:600">Open Intake</a></div>';
  const r = await db.prepare(`INSERT INTO notify_outbox (dedupe_key, event, person_id, ref, to_list, subject, html, plain, created_at, status, tries)
    VALUES (?,?,?,?,?,?,?,?,?,'queued',0) ON CONFLICT (dedupe_key) DO NOTHING`)
    .run('sharedNumbers:' + localDate(now), 'sharedNumbers', null, null, to, 'Intake · Shared numbers: whose are they?', html, line + '\n\nOpen Intake: ' + href, now.toISOString());
  for (const x of list) mailed.add(x.tail);
  await remember();
  return Number(r.changes) > 0 ? 1 : 0;
}

export async function queuePhoneSilent(db, { now = new Date(), cfg, env = process.env } = {}) {
  const s = settings(cfg);
  if (!s.on) return false;
  const w = await phoneWatch(db, { now });
  if (!w.push.silent) return false;
  const to = await alarmTo(db);
  if (!to) return false;
  const since = shortTime(w.push.lastAt, now);
  const line = `Intake has had no call event from the phone system since ${since} (${Math.floor(w.push.workMinutes / 60)} h of working time). Calls since then are not in Intake. The phone system's own call list is ${w.pull.down ? 'not readable either' : 'readable'}.`;
  const href = (appOrigin(env) || DEFAULT_ORIGIN) + '/#/calls';
  const html = '<div style="font-family:Inter,Arial,sans-serif;font-size:15px;line-height:1.5;color:#0a2463;max-width:520px">'
    + '<p style="margin:0 0 18px">' + esc(line) + '</p>'
    + '<a href="' + esc(href) + '" style="display:inline-block;background:#0a2463;color:#ffffff;text-decoration:none;'
    + 'padding:10px 18px;border-radius:6px;font-weight:600">Open Calls in Intake</a></div>';
  const r = await db.prepare(`INSERT INTO notify_outbox (dedupe_key, event, person_id, ref, to_list, subject, html, plain, created_at, status, tries)
    VALUES (?,?,?,?,?,?,?,?,?,'queued',0) ON CONFLICT (dedupe_key) DO NOTHING`)
    .run('phoneSilent:' + w.push.lastAt, 'phoneSilent', null, w.push.lastAt, to, 'Intake · No calls coming in from the phone system',
      html, line + '\n\nOpen Calls in Intake: ' + href, now.toISOString());
  return Number(r.changes) > 0;
}

export const FLOOD_PER_DAY = 3;
const dayStartIso = (now) => { const [y, m, d] = localDate(now).split('-').map(Number); return new Date(Date.parse(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}T12:00:00Z`) - 36 * 3600000).toISOString(); };
async function sentToday(db, event, to, now) {
  const rows = await db.prepare(`SELECT sent_at FROM notify_outbox WHERE status = 'sent' AND event = ? AND to_list = ? AND sent_at >= ?`).all(event, to, dayStartIso(now));
  return rows.filter((r) => localDate(new Date(r.sent_at)) === localDate(now)).length;
}
// THE DIGEST: every row over the limit, one email per event and recipient, at most one a day; still-true rows only. A row over
// the limit after today's digest waits for tomorrow's.
async function sendDigests(db, { now, sender }) {
  const over = await db.prepare(`SELECT * FROM notify_outbox WHERE status = 'over' ORDER BY id`).all();
  const groups = new Map();
  for (const row of over) { const k = row.event + '|' + row.to_list; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(row); }
  let n = 0;
  for (const [, rows] of groups) {
    const { event, to_list: to } = rows[0];
    const key = `digest:${event}:${to}:${localDate(now)}`;
    if (await db.prepare('SELECT id FROM notify_outbox WHERE dedupe_key = ?').get(key)) continue;   // today's digest went already
    const live = [];
    for (const row of rows) {
      if (await stillTrue(db, row)) live.push(row);
      else await db.prepare("UPDATE notify_outbox SET status = 'cancelled', detail = 'answered or done before the digest' WHERE id = ? AND status = 'over'").run(row.id);
    }
    if (!live.length) continue;
    const subject = `Intake · ${live.length} more: ${String(live[0].subject || '').replace(/^Intake · /, '')}`;
    const plain = live.map((r) => '- ' + String(r.subject || '').replace(/^Intake · /, '')).join('\n');
    const html = '<div style="font-family:Inter,Arial,sans-serif;font-size:15px;line-height:1.5;color:#0a2463;max-width:520px"><ul style="margin:0;padding-left:18px">'
      + live.map((r) => '<li>' + esc(String(r.subject || '').replace(/^Intake · /, '')) + '</li>').join('') + '</ul></div>';
    const ins = await db.prepare(`INSERT INTO notify_outbox (dedupe_key, event, person_id, ref, to_list, subject, html, plain, created_at, status, tries)
      VALUES (?,?,?,?,?,?,?,?,?,'sending',0) ON CONFLICT (dedupe_key) DO NOTHING`).run(key, 'digest', null, event, to, subject, html, plain, now.toISOString());
    if (!Number(ins.changes)) continue;
    let r;
    try { r = await sender({ to, subject, html, plain }); } catch { r = { ok: false }; }
    if (r && r.ok) {
      await db.prepare("UPDATE notify_outbox SET status = 'sent', sent_at = ? WHERE dedupe_key = ?").run(now.toISOString(), key);
      for (const row of live) await db.prepare("UPDATE notify_outbox SET status = 'digested', sent_at = ? WHERE id = ? AND status = 'over'").run(now.toISOString(), row.id);
      n++;
    } else await db.prepare('DELETE FROM notify_outbox WHERE dedupe_key = ?').run(key);   // not sent: the next run tries again
  }
  return n;
}

async function saveRun(db, now, out) {
  await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES (?, ?, ?, ?)
    ON CONFLICT (name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at, detail = excluded.detail`)
    .run(STATE, out.notConnected ? 'not_connected' : 'ok', now.toISOString(), JSON.stringify(out));
}

/**
 * Drains the outbox. `send(mail)` -> { ok, why, notConnected, retry } is injectable; the default is edu@ through Gmail.
 * notify.on false = nothing sent. edu@ without send = rows stay 'queued' and the run says NOT_FOR_SENDING (log + status).
 * Each row is claimed ('sending') before it goes, so two runs never send it twice.
 */
export async function drain(db, { now = new Date(), env = process.env, cfg, send, fetchImpl = fetch } = {}) {
  const s = settings(cfg);
  const out = { on: s.on, sent: 0, cancelled: 0, stale: 0, failed: 0, waiting: 0, notConnected: false, why: '' };
  if (!s.on) { out.why = 'notifications are off in config'; return out; }
  // NO NOTIFICATIONS ON WEEKENDS (his words 21.12.2026, src/weekend.js): nothing is claimed or sent; the rows wait for Monday
  if (isWeekend(now)) { out.held = true; out.why = 'weekend: held until Monday'; return out; }
  const sender = send || eduSender({ db, env, fetchImpl });
  const oldest = new Date(now.getTime() - s.maxAgeHours * 3600000).toISOString();
  const rows = await db.prepare(`SELECT * FROM notify_outbox WHERE status = 'queued' ORDER BY id LIMIT ?`).all(PER_RUN);
  for (const row of rows) {
    const claim = await db.prepare(`UPDATE notify_outbox SET status = 'sending' WHERE id = ? AND status = 'queued'`).run(row.id);
    if (!Number(claim.changes)) continue;
    const set = (status, detail = null, sentAt = null, tries = row.tries) => db.prepare(
      'UPDATE notify_outbox SET status = ?, detail = ?, sent_at = ?, tries = ? WHERE id = ?').run(status, detail, sentAt, tries, row.id);
    // its age leaves the weekend out, so what was held on Saturday is still fresh on Monday morning
    if (row.created_at < oldest && hoursOutsideWeekend(row.created_at, now) > s.maxAgeHours) { await set('stale', 'older than ' + s.maxAgeHours + ' hours'); out.stale++; continue; }
    if (!(await stillTrue(db, row))) { await set('cancelled', 'answered or done before it was sent'); out.cancelled++; continue; }
    const to = String(row.to_list || '').split(/\s*,\s*/).filter(isAddress).length ? row.to_list : s.to.join(', ');
    if (!to) { await set('queued', 'nobody to send to'); out.waiting++; out.why = 'nobody to send to'; continue; }
    if (to !== row.to_list) await db.prepare('UPDATE notify_outbox SET to_list = ? WHERE id = ?').run(to, row.id);
    // THE FLOOD GUARD (21.12.2026): at most FLOOD_PER_DAY emails of one event to one recipient a Riga day; the rest go into
    // one digest (below), never one by one
    if (await sentToday(db, row.event, to, now) >= FLOOD_PER_DAY) { await set('over', 'over ' + FLOOD_PER_DAY + ' today: goes in one digest'); out.over = (out.over || 0) + 1; continue; }
    let r;
    try { r = await sender({ to, subject: row.subject, html: row.html, plain: row.plain || '' }); } catch { r = { ok: false, retry: true, why: 'no answer' }; }
    if (r && r.ok) { await set('sent', null, now.toISOString()); out.sent++; continue; }
    if (r && r.notConnected) {                    // edu@ may not send: everything waits, not counted as a try
      await set('queued', r.why || NOT_FOR_SENDING); out.notConnected = true; out.why = r.why || NOT_FOR_SENDING; out.waiting++; break;
    }
    const tries = Number(row.tries || 0) + 1;     // refused or no answer: tried again, at most MAX_TRIES times
    if (tries >= MAX_TRIES) { await set('failed', (r && r.why) || 'not sent', null, tries); out.failed++; }
    else { await set('queued', (r && r.why) || 'not sent', null, tries); out.waiting++; }
    out.why = (r && r.why) || 'not sent';
  }
  if (!out.notConnected) out.digests = await sendDigests(db, { now, sender });
  if (out.notConnected || out.sent) await saveRun(db, now, out);   // what the status line reads: proven sent, or refused
  if (out.notConnected) console.log('[notify] ' + NOT_FOR_SENDING + '; ' + rows.length + ' waiting');
  else if (out.why) console.log('[notify] ' + out.why);
  return out;
}

/** The feedback email on a weekend (21.12.2026): kept in the outbox, sent from edu@ with the Monday run. */
export async function holdFeedback(db, item, { now = new Date() } = {}) {
  const text = [`New feedback #${item.id} from ${item.by || 'somebody'} (${item.kind || 'feedback'}), ${item.at || now.toISOString()}`, '',
    String(item.body || ''), '', `Screen: ${item.path || 'not recorded'}`, item.origin ? `Open it: ${item.origin}/#/feedback` : ''].join('\n');
  const r = await db.prepare(`INSERT INTO notify_outbox (dedupe_key, event, person_id, ref, to_list, subject, html, plain, created_at, status, tries)
    VALUES (?,?,?,?,?,?,?,?,?,'queued',0) ON CONFLICT (dedupe_key) DO NOTHING`)
    .run('feedback:' + item.id, 'feedback', null, String(item.id), FEEDBACK_TO.join(', '), `Intake feedback from ${item.by || 'somebody'}`,
      '<div style="font-family:Inter,Arial,sans-serif;font-size:15px;line-height:1.5;color:#0a2463;max-width:520px;white-space:pre-wrap">' + esc(text) + '</div>',
      text, now.toISOString());
  return Number(r.changes) > 0;
}

/** One scheduled run (api/cron/gmail-poll.js, after the mail and replies are read): find (1) and (2), then send. */
export async function notifyTick(db, opts = {}) {
  const found = { message: await detectWaiting(db, opts), overdue: await detectOverdue(db, opts) };
  try { found.phoneSilent = await queuePhoneSilent(db, opts); } catch { found.phoneSilent = false; console.error('[notify] phone watch failed'); }
  try { found.sharedNumbers = await queueSharedNumbers(db, opts); } catch { found.sharedNumbers = 0; console.error('[notify] shared numbers check failed'); }
  return { found, ...(await drain(db, opts)) };
}

/** For the Channels status: how many wait in the outbox and, in plain words, why they wait. Read only, no network. */
export async function outboxStatus(db, { cfg } = {}) {
  const s = settings(cfg);
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM notify_outbox WHERE status = 'queued'`).get();
  const run = await db.prepare('SELECT value FROM sync_state WHERE name = ?').get(STATE);
  // the stored scope says yes: yes. Otherwise the newest run decides (a real send proved it, or Gmail said no); no run: no.
  const scoped = await storedScope(db);
  const saidNo = scoped === false && (await hasStoredRow(db));          // a stored sign-in without send
  const canSend = scoped === true || (!saidNo && Boolean(run && run.value === 'ok'));
  return { on: s.on, queued: Number((r && r.n) || 0), recipients: s.to.length,
    line: !s.on ? 'Notifications are off' : !canSend ? NOT_FOR_SENDING : !s.to.length ? 'Nobody to send to yet' : '' };
}
