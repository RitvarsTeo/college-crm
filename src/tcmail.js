// THE TRAINING CENTRE EMAIL (24.11.2026, patch 167; his pick "Yes, connect training@", the mailbox "the correct one is
// training@novikontas.org", the picture TC_EMAIL_1_cards "Yes, build it"). training@ is read the way edu@ is read: one
// read-only Google sign-in as that mailbox (gmail.readonly), the refresh token kept encrypted (src/staffmail.js), nothing
// sent, nothing changed in Gmail. Its mail is Training Centre business: kept in tc_mail, NEVER the Academy Inbox and never
// the Academy's mail tables. The whole conversation: what came in and what training@ answered (the edu@ pattern, 156/157).
//
// The Training Centre Inbox shows one card per conversation (Gmail thread) that has mail from outside. A conversation
// training@ already answered stays as a card with "Answered by training@" and is not counted as waiting (the edu@ pick B).
// Mail from our own domain and from robots (no-reply, mailer-daemon) is kept out of the cards: it is not a client writing.
import crypto from 'node:crypto';
import { emailShown } from './emailtext.js';
import { deadlinesFor } from './intake.js';
import { cleanReply } from './mailauto.js';

export const TC_MAILBOX = 'training@novikontas.org';
export const FIRST_DAYS = 30;            // the first run reaches back this far
const low = (s) => String(s || '').trim().toLowerCase();
const ROBOT = /^(no-?reply|do-?not-?reply|noreply|mailer-daemon|postmaster|bounce[^@]*)@/i;
/** Mail that is no client writing: our own domain, or a robot. */
export const notAClient = (addr) => { const a = low(addr); return !a || a.endsWith('@novikontas.org') || ROBOT.test(a); };

/** Keep one run's messages (src/staffmail.js readMailbox shape + mine 'in' | 'out'). Each message once (Gmail's id). */
export async function recordTcMail(db, items, at = new Date().toISOString()) {
  const out = { read: 0, stored: 0, skipped: 0 };
  for (const m of items || []) {
    out.read++;
    const dir = m.mine === 'out' ? 'out' : 'in';
    if (dir === 'in' && notAClient(m.from)) { out.skipped++; continue; }
    if (!m.id || !m.threadId || !m.sentAt) { out.skipped++; continue; }
    const had = await db.prepare('SELECT id FROM tc_mail WHERE message_id = ?').get(String(m.id));
    if (had) continue;
    await db.prepare(`INSERT INTO tc_mail (message_id, thread_id, direction, from_addr, from_name, to_addrs, subject, body, attachments, at, received_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(String(m.id), String(m.threadId), dir, low(m.from) || null, m.fromName || null,
      (m.to || []).map(low).join(', ').slice(0, 2000) || null, String(m.subject || '').slice(0, 500) || null, String(m.body || '').slice(0, 20000) || null,
      (m.attachments || []).length ? JSON.stringify((m.attachments || []).map((x) => ({ name: x.name || x.filename || '', size: x.size || 0 })).slice(0, 20)) : null,
      m.sentAt, at);
    out.stored++;
  }
  return out;
}

/** The email cards of the Training Centre Inbox: { cards, waiting }. Waiting = a conversation with unread mail from outside. */
// THE WHOLE CONVERSATION ON THE CARD (patch 172; his words 24.11.2026 "for private clients for now the intake will be a communication
// hub"): every card carries its conversation, theirs and training@'s replies (newest first; the page shows the oldest on top), and
// any card, waiting or handled, is found by a name, an address or a word (q).
export const searchText = (q) => String(q || '').trim().toLowerCase().slice(0, 80);
// LESS DATABASE TRAFFIC (patch 205, HIS PICK 30.11.2026 Supabase "B: stay Free, cut traffic"): the list reads the mails WITHOUT their
// bodies (it was the newest 1500 with bodies, about 4.3 MB a load). A closed card shows its newest CARD_MSGS messages, three lines
// each, so only those get a body, cut to PREVIEW characters in the database; the whole conversation is read when a card is opened
// (mailThread). The menu's number is a COUNT (waitingCount), never the list.
export const CARD_MSGS = 5;
/** Lists for an SQL "IN (...)", 300 at a time (patch 213). */
const inChunks = (xs) => { const out = []; for (let i = 0; i < xs.length; i += 300) out.push(xs.slice(i, i + 300)); return out; };
export const PREVIEW = 600;
const META = 'id, thread_id, direction, from_addr, from_name, subject, at, seen_at, seen_by';
const shown = (r) => (r.direction === 'out' ? cleanReply(emailShown(r.body || '')) || emailShown(r.body || '') : emailShown(r.body || ''));
export async function mailCards(db, { handled = false, now = new Date(), q = '' } = {}) {
  const want = searchText(q);
  const rows = want
    ? await db.prepare(`SELECT ${META} FROM tc_mail WHERE thread_id IN (
        SELECT thread_id FROM tc_mail WHERE LOWER(COALESCE(from_addr, '') || ' ' || COALESCE(from_name, '') || ' ' || COALESCE(subject, '') || ' ' || COALESCE(body, '')) LIKE ?)
        ORDER BY at DESC LIMIT 3000`).all('%' + want + '%')
    : await db.prepare(`SELECT ${META} FROM tc_mail ORDER BY at DESC LIMIT 1500`).all();
  const threads = new Map();
  for (const r of rows) { if (!threads.has(r.thread_id)) threads.set(r.thread_id, []); threads.get(r.thread_id).push(r); }
  // patch 213 (01.12.2026, egress): the contacts and the auto rows are read for the cards shown only, not every active contact
  // and every tc_mail_auto row on each load. First which conversations become cards (the same rules as below), then the reads.
  const shownThreads = [], shownEmails = new Set();
  for (const [thread, list] of threads) {
    const ins = list.filter((r) => r.direction === 'in');
    if (!ins.length) continue;
    const open = ins.filter((r) => !r.seen_at);
    if (handled ? open.length : !open.length) continue;
    shownThreads.push(thread);
    if (ins[0].from_addr) shownEmails.add(low(ins[0].from_addr));
  }
  const contacts = [];
  for (const part of inChunks([...shownEmails])) {
    contacts.push(...await db.prepare(`SELECT k.name, k.email, c.id AS company_id, c.name AS company FROM tc_company_contacts k
      JOIN tc_companies c ON c.id = k.company_id WHERE k.archived_at IS NULL AND c.archived_at IS NULL AND k.email IS NOT NULL
      AND LOWER(TRIM(k.email)) IN (${part.map(() => '?').join(',')})`).all(...part));
  }
  // patch 172: what Intake did with a conversation training@ answered (src/tcmailauto.js), for the Handled card and its Undo
  const autos = new Map();
  for (const part of inChunks(shownThreads)) {
    for (const a of await db.prepare(`SELECT a.thread_id, a.segment, a.company_id, a.undone_at, c.name AS company FROM tc_mail_auto a
      LEFT JOIN tc_companies c ON c.id = a.company_id WHERE a.thread_id IN (${part.map(() => '?').join(',')})`).all(...part)) autos.set(a.thread_id, a);
  }
  const cards = []; let waiting = 0;
  for (const [thread, list] of threads) {
    const ins = list.filter((r) => r.direction === 'in');
    if (!ins.length) continue;
    const open = ins.filter((r) => !r.seen_at);
    const lastIn = ins[0], lastOut = list.find((r) => r.direction === 'out');
    const answered = lastOut && String(lastOut.at) > String(lastIn.at) ? { at: lastOut.at, by: null } : null;   // the card says training@ (his picture)
    if (open.length && !answered) waiting++;
    if (handled ? open.length : !open.length) continue;
    const email = lastIn.from_addr || '';
    const k = contacts.find((c) => low(c.email) === email);
    const au = autos.get(thread);
    // pick 4 (patch 172): late one working day after it came, while nobody has answered it (the Academy's email rule)
    const late = !handled && !answered && Date.parse(deadlinesFor('gmail', lastIn.at).lateAt) <= now.getTime();
    cards.push({ key: 'm:' + thread, kind: 'email', email, name: lastIn.from_name || '', subject: lastIn.subject || '', at: lastIn.at,
      seenAt: lastIn.seen_at || null, seenBy: lastIn.seen_by || null, answered, late,
      ...(au && !au.undone_at && lastIn.seen_by === 'Intake' ? { auto: { segment: au.segment, companyId: au.company_id ? Number(au.company_id) : null, company: au.company || '' } } : {}),
      // training@'s replies without the greeting and the signature (src/mailauto.js cleanReply), so the conversation reads as one.
      // only the newest CARD_MSGS carry a body (cut); the page reads the whole conversation when the card opens (mailThread)
      messages: list.map((r) => ({ id: Number(r.id), dir: r.direction, subject: r.subject || '', body: '', at: r.at })),
      ...(k ? { person: k.name || '', companyId: Number(k.company_id), company: k.company } : {}) });
  }
  // the bodies of what a closed card shows: its newest CARD_MSGS messages, the first PREVIEW characters each
  const want5 = cards.flatMap((c) => c.messages.slice(0, CARD_MSGS).map((m) => m.id));
  const bodies = new Map();
  for (let i = 0; i < want5.length; i += 400) {
    const ids = want5.slice(i, i + 400);
    for (const r of await db.prepare(`SELECT id, direction, SUBSTR(body, 1, ${PREVIEW}) AS body FROM tc_mail WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids)) bodies.set(Number(r.id), shown(r));
  }
  for (const c of cards) for (const m of c.messages.slice(0, CARD_MSGS)) m.body = bodies.get(m.id) || '';
  return { cards, waiting };
}

/** One conversation whole (patch 205): read when its card opens ("Show all") or makes a lead. Newest first, the card's shape. */
export async function mailThread(db, key) {
  const thread = String(key || '').startsWith('m:') ? String(key).slice(2) : '';
  if (!thread) return null;
  const rows = await db.prepare('SELECT id, direction, subject, body, at FROM tc_mail WHERE thread_id = ? ORDER BY at DESC LIMIT 200').all(thread);
  if (!rows.length) return null;
  return { key: 'm:' + thread, messages: rows.map((r) => ({ id: Number(r.id), dir: r.direction, subject: r.subject || '', body: shown(r), at: r.at })) };
}

/** The menu's number without reading the list (patch 205): the conversations among the newest 1500 mails with an unread mail
 *  from outside, as the Waiting list counts its email cards. */
export async function mailWaitingCount(db) {
  const r = await db.prepare(`SELECT COUNT(DISTINCT thread_id) AS n FROM (SELECT thread_id, direction, seen_at FROM tc_mail ORDER BY at DESC LIMIT 1500) w
    WHERE direction = 'in' AND seen_at IS NULL`).get();
  return Number((r && r.n) || 0);
}

/** Done: every unread message from outside in this conversation is handled, by whom and when. */
export async function mailDone(db, key, actor, at = new Date().toISOString()) {
  const thread = String(key || '').startsWith('m:') ? String(key).slice(2) : '';
  if (!thread) return { ok: false, error: 'Which conversation?' };
  const r = await db.prepare("UPDATE tc_mail SET seen_at = ?, seen_by = ? WHERE thread_id = ? AND direction = 'in' AND seen_at IS NULL").run(at, actor || null, thread);
  return { ok: true, done: Number(r.changes || 0) };
}

// THE ONE-TIME LINK FOR training@ (24.11.2026, patch 169; his words "Can you just make a link for her to open and click one click and
// done?", "Yes, build it"). An admin makes a link; whoever opens it (no Intake account needed) goes straight to Google's own read-only
// consent for training@. The link is a random token, kept only as its SHA-256, good for 48 hours and for ONE successful connect; the
// callback keeps the sign-in only when the account that comes back is training@ itself. Anything else connects nothing.
export const INVITE_HOURS = 48;
const hashOf = (t) => crypto.createHash('sha256').update(String(t || '')).digest('hex');
const TOKEN = /^[A-Za-z0-9_-]{40,60}$/;
export async function makeInvite(db, actor, now = new Date()) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(now.getTime() + INVITE_HOURS * 3600 * 1000).toISOString();
  await db.prepare('INSERT INTO tc_mail_invites (token_hash, created_by, created_at, expires_at) VALUES (?,?,?,?)').run(hashOf(token), actor || null, now.toISOString(), expires);
  return { token, expires };
}
/** The invite behind a token when it is still good (not used, not expired): { hash } or null. Fails closed. */
export async function checkInvite(db, token, now = new Date()) {
  if (!TOKEN.test(String(token || ''))) return null;
  const h = hashOf(token);
  const r = await db.prepare('SELECT token_hash, expires_at, used_at FROM tc_mail_invites WHERE token_hash = ?').get(h);
  if (!r || r.used_at || !(Date.parse(r.expires_at) > now.getTime())) return null;
  return { hash: h };
}
/** Spend it, once: true only for the one call that marks it used while it is still good. */
export async function useInvite(db, hash, account, now = new Date()) {
  const r = await db.prepare('UPDATE tc_mail_invites SET used_at = ?, used_account = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?')
    .run(now.toISOString(), account || null, String(hash || ''), now.toISOString());
  return Number(r.changes || 0) === 1;
}
export const _inviteTest = { hashOf };
