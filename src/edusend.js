// WRITE FROM EDU@ INSIDE INTAKE (HIS PICK 07.12.2026, section 3 option A: a reply box under the conversation on the
// person page). The owner: "Can we have also email messaging straight from intake?" Admissions write to people outside
// only from edu@novikontas.org, so Intake sends AS edu@, with edu@'s own sign-in (lib/gmail.js option B, the stored
// refresh token), never from a person's own mailbox.
//
// OFF UNTIL edu@ IS CONNECTED FOR SENDING (07.12.2026: the permission comes from the edu@ connect itself). The connect
// (lib/gmail.js consentUrl) asks for gmail.readonly + gmail.send; the granted scope is kept beside the token
// (storedGmailScope). A token without gmail.send (connected before 07.12.2026) keeps reading as before, and sending
// answers 409 "edu@ is not connected for sending yet": nothing is built, sent or recorded. Fails closed: no token, an
// unknown scope or a token set in the host's settings = no sending.
//
// After a send: the message is recorded the way edu@'s synced sent mail is (src/intake.js recordSentMail: mail_sent, the
// first reply time, then the email automation afterOurReply: card processed, stage Contacted, Follow up in 7 days), the
// person's open "Answer the question" is closed first, and History says "Email sent from edu@ by <name>".
import crypto from 'node:crypto';
import { logEvent, MANUAL } from './history.js';
import { recordSentMail, ANSWER_STEP } from './intake.js';
import { afterOurReply, FOLLOW_UP } from './mailauto.js';
import { MAILBOX, oauthClient, tokenUrl, googleCodeOf, withCode, loadGmailRefreshToken, storedGmailScope, apiFor, EDU_SEND_SCOPE } from '../lib/gmail.js';

export const SEND_SCOPE = EDU_SEND_SCOPE;
export const OFF = 'edu@ is not connected for sending yet';
export const FROM_NAME = 'Novikontas Academy';
export const NEW_SUBJECT = 'Novikontas Academy';
export const MAX_TEXT = 10000;
const EMAIL_RE = /^[^\s@<>,;"()\\]+@[^\s@<>,;"()\\]+\.[^\s@<>,;"()\\]+$/;
const nowIso = () => new Date().toISOString();
const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const wrap76 = (s) => s.replace(/.{1,76}/g, (x) => x + '\r\n').trimEnd();
const oneLine = (s, n = 300) => String(s || '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, n);
// a Message-ID as it is written in a header: <...>, nothing that could open a new header line
const msgId = (s) => (/^<[^\s<>\r\n]{3,250}>$/.test(String(s || '').trim()) ? String(s).trim() : null);

const hasSend = (scope) => String(scope || '').split(/\s+/).includes(SEND_SCOPE);
// edu@'s own mailbox as Gmail calls it: users/me with edu@'s token
const meApi = (env) => apiFor(env).replace(/\/users\/[^/]+$/, '/users/me');

/** The real edu@ sender: edu@'s stored sign-in (lib/gmail.js), refreshed per send; on only with gmail.send in it. */
export function eduSender(db, { env = process.env, fetchImpl = fetch } = {}) {
  const token = async () => {
    const refresh = await loadGmailRefreshToken(db, env);
    if (!refresh) return { why: OFF };
    const c = oauthClient(env);
    if (!c.ok) return { why: OFF };
    const tr = await fetchImpl(tokenUrl(env), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: c.id, client_secret: c.secret }).toString() });
    if (!tr.ok) return { why: withCode('Google refused the stored edu@ sign-in; connect edu@ again', await googleCodeOf(tr)) };
    const j = await tr.json();
    if (j.scope !== undefined && !hasSend(j.scope)) return { why: OFF, off: true };   // taken away in Google since
    return { token: j.access_token };
  };
  return {
    /** no network: a stored edu@ sign-in whose kept scope has gmail.send */
    async state() { return { on: hasSend(await storedGmailScope(db, env)) && Boolean(await loadGmailRefreshToken(db, env)) }; },
    /** Message-ID, References and Subject of one of edu@'s messages (metadata only, never the text) */
    async headersOf(gmailId, tok) {
      const r = await fetchImpl(`${meApi(env)}/messages/${encodeURIComponent(gmailId)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References&metadataHeaders=Subject`,
        { headers: { authorization: 'Bearer ' + tok } });
      if (!r.ok) return {};
      const h = Object.fromEntries((((await r.json()).payload || {}).headers || []).map((x) => [String(x.name).toLowerCase(), x.value]));
      return { messageId: h['message-id'] || null, references: h.references || null, subject: h.subject || null };
    },
    token,
    async send({ raw, threadId }, tok) {
      const r = await fetchImpl(`${meApi(env)}/messages/send`, { method: 'POST',
        headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }, body: JSON.stringify(threadId ? { raw, threadId } : { raw }) });
      if (!r.ok) return { ok: false, why: withCode('Gmail refused the send (' + r.status + ')', await googleCodeOf(r)) };
      const j = await r.json();
      return { ok: true, id: j.id, threadId: j.threadId || threadId || null };
    },
  };
}

/** The whole message, RFC 2822, plain text, as Gmail's send call wants it. */
export function buildMessage({ to, subject, text, inReplyTo = null, references = null, date = new Date() }) {
  const re = msgId(inReplyTo);
  const refs = [...String(references || '').split(/\s+/).map(msgId).filter(Boolean), ...(re ? [re] : [])];
  const head = [`From: ${FROM_NAME} <${MAILBOX}>`, `To: ${to}`, `Subject: =?UTF-8?B?${b64(oneLine(subject, 250))}?=`,
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`, `Message-ID: <${crypto.randomBytes(12).toString('hex')}.intake@novikontas.org>`,
    ...(re ? [`In-Reply-To: ${re}`, `References: ${[...new Set(refs)].slice(-20).join(' ')}`] : []),
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64'];
  return [...head, '', wrap76(b64(String(text).replace(/\r?\n/g, '\r\n')))].join('\r\n');
}

/** What the reply box shows, no network: { on, to, reply } (reply = their last email's thread is used). */
export async function composeState(db, personId, { env = process.env, sender = null } = {}) {
  const p = await db.prepare('SELECT email FROM people WHERE id = ?').get(personId);
  const on = Boolean((await (sender || eduSender(db, { env })).state()).on);
  // off = no further query (the person page is opened often; egress, patch 211)
  return { on, why: on ? '' : OFF, from: MAILBOX, to: p && p.email ? String(p.email) : '', reply: on ? Boolean(await theirLast(db, personId)) : false };
}

// their newest Gmail message on one of their cards: the thread we reply into
async function theirLast(db, personId) {
  return db.prepare(`SELECT l.external_id, i.thread_key, i.id AS inbound_id FROM inbound_line l JOIN inbound i ON i.id = l.inbound_id
    WHERE i.person_id = ? AND i.channel = 'gmail' AND l.kind <> 'reply' AND l.external_id IS NOT NULL AND i.thread_key IS NOT NULL
    ORDER BY l.received_at DESC, l.id DESC LIMIT 1`).get(personId);
}

/** Close the person's open "Answer the question": edu@ answered it (HIS PICK 07.12.2026). Returns how many closed. */
export async function closeAnswerStep(db, personId, at) {
  const r = await db.prepare(`UPDATE tasks SET done_at = ?, outcome = ? WHERE person_id = ? AND label = ? AND done_at IS NULL`)
    .run(at, 'Answered from edu@', personId, ANSWER_STEP);
  return Number(r.changes) || 0;
}

/**
 * Send one email from edu@ to the person. Returns { status, error } or { status: 200, ok, ... }.
 * `sender` is injected by the tests (a fake, no network); the route passes none and gets eduSender.
 */
export async function sendFromEdu(db, personId, { text, by, followUp = false } = {}, { env = process.env, sender = null, at = nowIso() } = {}) {
  const p = await db.prepare('SELECT id, name, email FROM people WHERE id = ?').get(String(personId || ''));
  if (!p) return { status: 404, error: 'not found' };
  // connected for sending first: off = nothing built, sent or recorded
  const s = sender || eduSender(db, { env });
  if (!(await s.state()).on) return { status: 409, error: OFF };
  if (!by || by === 'unknown user') return { status: 401, error: 'Sign in first.' };
  const to = String(p.email || '').trim().toLowerCase();
  if (!to || !EMAIL_RE.test(to) || to.length > 254) return { status: 400, error: 'This person has no email address.' };
  if (/@novikontas\./i.test(to)) return { status: 400, error: 'This is our own address.' };
  const body = String(text ?? '').replace(/\r\n/g, '\n');
  if (!body.trim()) return { status: 400, error: 'Write the message first.' };
  if (body.length > MAX_TEXT) return { status: 400, error: `The message is too long (${MAX_TEXT} characters at most).` };

  const tok = await s.token();
  if (tok.why) return { status: tok.off ? 409 : 502, error: tok.why };
  // their last email: reply in its thread with "Re: <its subject>"; else a new message
  const last = await theirLast(db, p.id);
  let subject = NEW_SUBJECT, inReplyTo = null, references = null, threadId = null;
  if (last) {
    const h = await s.headersOf(last.external_id, tok.token).catch(() => ({})) || {};
    let subj = oneLine(h.subject, 250);
    if (!subj) {
      const ours = await db.prepare('SELECT subject FROM mail_sent WHERE thread_key = ? AND subject IS NOT NULL ORDER BY sent_at DESC LIMIT 1').get(last.thread_key);
      subj = oneLine(ours && ours.subject, 250);
    }
    subject = subj ? (/^re:/i.test(subj) ? subj : 'Re: ' + subj) : 'Re: ' + NEW_SUBJECT;
    inReplyTo = msgId(h.messageId); references = h.references || null; threadId = String(last.thread_key);
  }
  const raw = Buffer.from(buildMessage({ to, subject, text: body, inReplyTo, references, date: new Date(at) }), 'utf8').toString('base64url');
  let sent;
  try { sent = await s.send({ raw, threadId }, tok.token); } catch { sent = { ok: false, why: 'Gmail did not answer. Nothing was sent.' }; }
  if (!sent || !sent.ok || !sent.id) return { status: 502, error: (sent && sent.why) || 'Gmail refused the send.' };

  // recorded like synced edu@ mail; the Answer step first, so the automation's "Follow up" can follow
  const closed = await closeAnswerStep(db, p.id, at);
  // F7 (his pick 17.12.2026): the follow-up went out, so the due Follow up is done; afterOurReply sets the next one
  if (followUp) {
    const open = await db.prepare(`SELECT id FROM tasks WHERE person_id = ? AND label = ? AND done_at IS NULL`).all(p.id, FOLLOW_UP);
    for (const t of open) {
      await db.prepare('UPDATE tasks SET done_at = ?, outcome = ? WHERE id = ? AND done_at IS NULL').run(at, 'Follow-up sent from edu@', t.id);
      await logEvent(db, { personId: p.id, kind: 'task', direction: 'note', at, origin: MANUAL, actor: by,
        subject: `Done: ${FOLLOW_UP}`, body: 'Follow-up email sent from edu@' });
    }
  }
  const m = { id: String(sent.id), threadId: sent.threadId || threadId, sentAt: at, fromName: by, to: [to], subject, body, attachments: [] };
  const rec = await recordSentMail(db, m, { at });
  if (!rec.stored && !rec.repeat) {
    // somebody Intake holds but not matched by address alone (a test person, a shared address): on this person
    await db.prepare(`INSERT INTO mail_sent (external_id, thread_key, sent_at, from_name, to_email, subject, body, attachments, person_id, inbound_id, stored_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(m.id, m.threadId || null, at, by, to, subject, body, '[]', p.id, last ? Number(last.inbound_id) : null, at);
    try { await afterOurReply(db, { inboundId: last ? Number(last.inbound_id) : null, personId: p.id, sentAt: at }); }
    catch (e) { console.error('email automation (edu@ send) failed:', e && e.message); }
  }
  await logEvent(db, { personId: p.id, kind: 'email', channel: 'gmail', direction: 'note', at, origin: MANUAL, actor: by,
    subject: `Email sent from edu@ by ${by}` });
  await db.prepare('UPDATE people SET last_contact_at = ? WHERE id = ?').run(at, p.id);
  return { status: 200, ok: true, id: m.id, threadId: m.threadId || null, subject, reply: Boolean(last), closedAnswer: closed };
}
