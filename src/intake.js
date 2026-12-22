// The intake queue: where every inbound item lands, and where a person decides.
//
// Four rules this file exists to keep:
//   1. Nothing becomes a lead on its own.
//   2. An untouched raw contact surfaces the next day at 09:00, deterministically.
//   3. The message body is deleted the moment somebody qualifies or archives it.
//   4. A hot lead on a channel its new owner cannot reach raises a HANDOVER GAP,
//      because Ieva has no access to Instagram and the structured record is the
//      whole handover.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractFrom, looksLikeJunk, signalsIn } from './extract.js';
import { logEvent, MANUAL, AUTOMATIC } from './history.js';
import { duplicateCheck, contactMatcher, onlyStrong, onePersonFor, isOwnAddress, isOwnPhone } from './identity.js';
import { localDate, localMidnight } from './bizday.js';
import { SIS_HOLDS_SQL, SIS_DRAFT_SQL, AGENT_HOLDS_SQL } from './lifecycle.js';
import { REAL_PEOPLE } from './realpeople.js';
import { rangesSql } from './yearscope.js';
import { markFor, markedWhy, contactKeys, MARKS, phoneThread, emailKey } from './phonefilter.js';
import { emailBodyFor, isEmailChannel, cleanEmailBody, emailShown, ownWrittenText } from './emailtext.js';
import { n3Names } from './n3dir.js';
import { afterOurReply, afterTheirAnswer, linkThreadMail, afterForwardToAgent } from './mailauto.js';   // Academy email automation (24.11.2026)
import { sharedForWrite } from './sharednumbers.js';

// the email automation never stops mail from being stored: a failure there is logged and the mail is kept
async function automation(what, fn) {
  try { return await fn(); } catch (err) { console.error(`email automation (${what}) failed:`, err && err.message); return null; }
}

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));

const nowIso = () => new Date().toISOString();
// 'p' + 32 hex characters from crypto.randomUUID (security review 07.10.2026, L1). It was five characters of
// Math.random: guessable, and a clash failed the INSERT. Hex stays inside the old [a-z0-9] alphabet and
// nothing reads the length, so every route, link and hash takes it as it took the old ids.
export const newPersonId = () => 'p' + crypto.randomUUID().replace(/-/g, '');

// ------------------------------------------------------------- the ageing --
// WORKING HOURS (Q50, decided 05.10.2026; config.ageing). A message still waiting after one WORKING hour is
// "answer now" (amber); still waiting at the end of the working day that hour ends in, it is "late" (red).
// Mon-Fri 09:00-17:00 Riga: Friday 16:30 -> answer now Monday 09:30, late Monday 17:00; Saturday -> Monday 10:00
// and 17:00. "Answered" = the Inbox has handled it (state no longer new), until a real first-reply time exists.
// Pure and worked out from received_at, so a test asserts it without a clock and old rows follow the new rule.
const hm = (v, dflt) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || dflt)); return m ? Number(m[1]) * 60 + Number(m[2]) : 0; };
export function answerDeadlines(receivedIso, cfg = CFG.ageing) {
  const tz = cfg?.timezone || 'Europe/Riga';
  const days = cfg?.workdays || [1, 2, 3, 4, 5];
  const start = hm(cfg?.start, '09:00'), end = hm(cfg?.end, '17:00');
  const within = cfg?.answerWithinMinutes ?? 60;
  const received = new Date(receivedIso);
  let ymd = localDate(received, tz);
  const [y0, m0, d0] = ymd.split('-').map(Number);
  let min = Math.floor((received.getTime() - Date.parse(localMidnight(y0, m0, d0, tz))) / 60000);
  const weekday = (d) => { const w = new Date(d + 'T12:00:00Z').getUTCDay(); return w === 0 ? 7 : w; };   // Monday 1 .. Sunday 7
  const nextDay = (d) => { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd + 1)).toISOString().slice(0, 10); };
  const working = (d) => days.includes(weekday(d));
  // the first working moment at or after arrival
  if (!working(ymd) || min >= end) { do ymd = nextDay(ymd); while (!working(ymd)); min = start; } else if (min < start) min = start;
  // then the working minutes, carried over the evening and the weekend
  const at = (d, m) => { const [y, mo, dd] = d.split('-').map(Number); return new Date(Date.parse(localMidnight(y, mo, dd, tz)) + m * 60000).toISOString(); };
  const after = (minutes) => {
    let d = ymd, m = min, left = minutes;
    while (left > end - m) { left -= end - m; do d = nextDay(d); while (!working(d)); m = start; }
    return at(d, m + left);
  };
  // LATE AFTER ONE WORKING DAY (the owner's pick 24.11.2026, Academy email automation 4: "unanswered > 1 working day red"):
  // late = one full working day (lateWithinMinutes, 8 working hours) after the first working moment of arrival. Without
  // the setting the old rule stands: late at the end of the working day the answer hour ends in.
  if (cfg && Number(cfg.lateWithinMinutes) > 0) return { answerBy: after(within), lateAt: after(Number(cfg.lateWithinMinutes)) };
  let left = within;
  while (left > end - min) { left -= end - min; do ymd = nextDay(ymd); while (!working(ymd)); min = start; }
  min += left;
  return { answerBy: at(ymd, min), lateAt: at(ymd, end) };
}
/** The deadlines of one Inbox card: an email card is late one working day after arrival (email automation 4,
 *  config ageing.emailLateWithinMinutes); every other channel keeps the end-of-the-working-day rule. */
export function deadlinesFor(channel, receivedIso, cfg = CFG.ageing) {
  return answerDeadlines(receivedIso, isEmailChannel(channel) && cfg && cfg.emailLateWithinMinutes
    ? { ...cfg, lateWithinMinutes: cfg.emailLateWithinMinutes } : cfg);
}
// The late moment, stored on the row on arrival (surface_at) as before; every reader works it out again from
// received_at (answerDeadlines), so rows stored under the 23.09 rule read the new one.
export async function surfaceAt(receivedIso, cfg = CFG.ageing) {
  return answerDeadlines(receivedIso, cfg).lateAt;
}

// ------------------------------------------------------------ the routing --
// Explicit, so it is testable, and so neither dangerous extreme can happen by
// accident: everything landing on Ieva, or everything landing on Tetiana.
export const ownerFor = (qualification) => CFG.routing[qualification] || CFG.routing.unclear;
export const notifiedFor = (qualification) => CFG.notifications[qualification]?.notify || [];

// THE OWNER OF A PERSON SOMEBODY MAKES FROM THE INBOX (Admissions, 20.10.2026: a lead Ieva made from an Inbox email got
// owner Marketing and she changed it by hand). Make a lead with no programme picked files the person as 'unclear', and
// ownerFor('unclear') is routing.unclear = Marketing (decided 23.09.2026, when Marketing triaged the unclear contacts).
// Since D-C2 (no "Not clear yet" pile: everybody kept gets a next step) and the config's own provisional.owners
// ("Admissions is the only owner of a person"), a person made by hand is Admissions work: routing.madeFromInbox. The one
// case the 23.09 rule still decides: somebody whose role IS Marketing makes it unclear, and it stays with Marketing.
// The maker's role is read from config.users by name; a signed-in name is the account's full name ("Ieva Gudaneca"), so
// the first word counts too ("Ieva"). Nobody known = not Marketing.
export function roleOfMaker(by) {
  const name = String(by || '').trim();
  if (!name) return null;
  const users = CFG.users || [];
  const u = users.find((x) => x.name === name) || users.find((x) => !/\s/.test(x.name) && x.name === name.split(/\s+/)[0]);
  return u ? u.role || null : null;
}
export function ownerForMade(qualification, by) {
  if (qualification === 'lead') return ownerFor('lead');
  if (roleOfMaker(by) === CFG.routing.unclear) return ownerFor(qualification);
  return CFG.routing.madeFromInbox || ownerFor('lead');
}

// Who can actually open this channel.
//
// Access is recorded PER PERSON, because no role-shaped model can say "everybody
// except Tetiana has WhatsApp". A ROLE reaches a channel when at least one person
// holding that role can, and that is derived here rather than written down twice.
const ACCESS = (CFG.channelAccess && CFG.channelAccess.byPerson) || {};

export function personCanReach(person, channel) {
  const list = ACCESS[person];
  return Array.isArray(list) ? list.includes(channel) : false;
}

export function whoCanReach(channel) {
  return Object.keys(ACCESS).filter((who) => ACCESS[who].includes(channel));
}

// Accepts a person or a role. A role is answered by its people.
export async function canReach(who, channel) {
  if (ACCESS[who]) return personCanReach(who, channel);
  const holders = (CFG.users || []).filter((u) => u.role === who).map((u) => u.name);
  return holders.some((name) => personCanReach(name, channel));
}

// Ieva owns Admissions and has no Instagram. If a hot lead arrives there and we
// hold no email or phone, handing it over hands over something she cannot act on.
export async function handoverGap({ role, channel, email, phone }) {
  const reachable = (CFG.handoverRule.reachableFields || []).some(
    (f) => (f === 'email' ? email : phone));
  if (reachable) return null;
  if (await canReach(role, channel)) return null;
  const bridges = whoCanReach(channel);
  return {
    role, channel, bridges,
    problem: `${role} has no access to ${channel} and there is no email or phone on the record.`,
    action: bridges.length
      ? `Ask ${bridges.join(' or ')} for an email or a phone, or have them relay the reply.`
      : CFG.handoverRule.gapAction,
  };
}

// ---------------------------------------------------- one line per arrival ----
// A row is one thing to look at; a line is one arrival on it. Kinds are the four the
// channels actually produce: a message somebody typed, a call, a submitted form, and
// an activity we recorded about them (an open day, an event). Plus our own reply in an
// email conversation (19.10.2026, ownReplyJoins): its time and id only, never a text.
export const LINE_KINDS = ['message', 'call', 'form', 'activity', 'reply'];

// Guessed from the channel when the caller does not say. A caller that knows better
// passes kind explicitly; nothing here ever overrules it.
const kindFor = (channel, kind) => {
  if (LINE_KINDS.includes(kind)) return kind;
  if (channel === 'phone') return 'call';
  if (channel === 'website_form' || channel === 'google_form' || channel === 'sis') return 'form';
  if (channel === 'open_day') return 'activity';
  return 'message';
};

// Appends a line and returns its seq. seq is read inside the same statement sequence
// as the insert, and (inbound_id, seq) is UNIQUE, so two arrivals racing for the same
// number lose one insert loudly instead of silently overwriting each other.
export async function addLine(db, inboundId, { channel, externalId, receivedAt, kind, body }) {
  const last = await db.prepare('SELECT MAX(seq) AS n FROM inbound_line WHERE inbound_id = ?').get(inboundId);
  const seq = Number((last && last.n) || 0) + 1;
  await db.prepare(`INSERT INTO inbound_line
    (inbound_id, seq, channel, external_id, received_at, kind, body)
    VALUES (?,?,?,?,?,?,?)`).run(
    inboundId, seq, channel, externalId || null, receivedAt, kindFor(channel, kind), body || null);
  return seq;
}

export const linesOf = (db, inboundId) =>
  db.prepare('SELECT * FROM inbound_line WHERE inbound_id = ? ORDER BY seq').all(inboundId);

// RETENTION, PER LINE (decided 01.10.2026). 13 months from the line's OWN received_at.
// The body is emptied, the line is kept: the row still shows that something arrived on
// that day, which is what makes a deletion auditable rather than invisible. An old line
// can never take a newer one with it, because every line is compared to its own clock.
export async function purgeLineBodies(db, cutoffIso) {
  const at = new Date().toISOString();
  const r = await db.prepare(`UPDATE inbound_line SET body = NULL, body_deleted_at = ?
    WHERE received_at < ? AND body IS NOT NULL`).run(at, cutoffIso);
  // and the row's own copy (set aside, filtered, and since Q76 a lead's message too), once the ROW and its NEWEST line
  // are both past the cutoff: before 07.10.2026 only the lines were emptied, so a kept row text outlived its 13 months.
  // The row's own age is required too: rows stored before lines existed (30.09-01.10) have NO lines, and "no line is
  // newer" alone would have emptied them at once (caught by MASTER CONTROL at the release check, 07.10.2026).
  await db.prepare(`UPDATE inbound SET body = NULL, body_deleted_at = ?
    WHERE state IN ('archived', 'filtered', 'qualified') AND body IS NOT NULL AND inbound.received_at < ?
      AND NOT EXISTS (SELECT 1 FROM inbound_line l WHERE l.inbound_id = inbound.id AND l.received_at >= ?)`).run(at, cutoffIso, cutoffIso);
  // and edu@'s sent mail (20.11.2026, the whole conversation): the same 13 months, on each message's own clock
  await db.prepare('UPDATE mail_sent SET body = NULL, body_deleted_at = ? WHERE sent_at < ? AND body IS NOT NULL').run(at, cutoffIso);
  return (r && (r.changes ?? r.rowCount)) || 0;
}

// ------------------------------------------------------------- arrival ----
// Nothing here decides anything. It stores, extracts and suggests.
// Q74: the one person an address points at. Every email the person has counts (Q77). Two strong matches: nobody - a
// person decides.
// EVERY CHANNEL (the owner, 14.10.2026: a known person lands on their profile automatically, on every channel): the
// same question for an email address, a phone number or both (src/identity.js onePersonFor: email exact, phone last
// 8 digits). The result is what receive() takes as attachTo.
//   - TWO OR MORE people match: null, so the message KEEPS its Inbox card - the machine cannot choose safely; a person
//     does, and Make a lead's duplicate check shows who they are.
//   - A FINISHED person (Admitted, Not proceeding) counts too (the owner, 14.10.2026, B): their message lands on their
//     profile with Answer the question for their owner like anybody's, and no Inbox card. Their stage is never
//     touched: nothing reopens a finished person by machine. (The name is kept from Q74, when it meant "not finished".)
export async function activePersonFor(db, contact) {
  const { email, phone } = typeof contact === 'string' || contact == null ? { email: contact } : contact;
  const one = await onePersonFor(db, { email, phone });
  return one ? one.id : null;
}

// The steps a person getting in touch puts on their owner's list: a message's Answer the question (landOnProfile) and
// a missed call's Call back (src/sync.js). They are listed even for a finished person (the owner, 14.10.2026, B), while
// any other leftover step of a finished person stays off the lists (src/server.js STEP_LISTED_SQL).
export const ANSWER_STEP = 'Answer the question';
export const CALL_BACK_STEP = 'Call back';
export const IN_TOUCH_STEPS = [ANSWER_STEP, CALL_BACK_STEP];

// OUR OWN EMAIL (19.10.2026, Ieva: an Inbox card of 14.10 was our own reply from edu@, "Re: MC 7.9 - 10 Able Seafarer
// ...", and Make a lead made a person "Novikontas Academy" <edu@novikontas.org>). An email FROM one of our own addresses
// (src/identity.js isOwnAddress) never opens a card, never lands on a profile and never joins a waiting card by its
// sender, whatever label it carries (the Admissions label is put on a whole conversation, our replies included):
//   - A REPLY IN A CONVERSATION ALREADY IN INTAKE (the same thread key as a card from somebody else) joins that card as
//     our reply: a line of kind 'reply' with the provider id and the time, never the text (the first-reply rule of
//     07.10.2026 keeps the time of our reply and nothing else). The card's text and the person's History are unchanged.
//     Sent after the enquiry, on a card waiting or already a lead that has no first reply yet: it IS the first reply,
//     written as the thread read writes it (recordReplyRead).
//   - Anything else is set aside automatically (Filtered automatically) with the reason OWN_EMAIL_WHY. Kept.
export const OWN_EMAIL_WHY = 'Our own email';
export const OWN_ADDRESS_ERROR = "This is our own address - pick the person's own email";
const REPLY_STATES = ['new', 'qualified'];
async function ownReplyJoins(db, item, at) {
  if (!item.threadKey) return null;
  const rows = await db.prepare(`SELECT id, state, received_at, person_id, first_reply_at, contact_email FROM inbound
    WHERE channel = ? AND thread_key = ? ORDER BY id DESC`).all(item.channel, item.threadKey);
  const theirs = rows.filter((r) => !isOwnAddress(r.contact_email));
  const home = theirs.find((r) => REPLY_STATES.includes(r.state)) || theirs[0];
  if (!home) return null;
  const seq = await addLine(db, home.id, { channel: item.channel, externalId: item.externalId, receivedAt: at,
    kind: 'reply', body: null });
  const first = !home.first_reply_at && REPLY_STATES.includes(home.state) && Date.parse(at) > Date.parse(home.received_at);
  if (first) await recordReplyRead(db, { id: home.id, sentAt: at, checkedAt: nowIso(), personId: home.person_id });
  // our reply processes the card and moves the stage (email automation 1, 2)
  await automation('our reply', () => afterOurReply(db, { inboundId: home.id, personId: home.person_id, sentAt: at }));
  return { joined: true, ownReply: true, id: Number(home.id), seq, firstReply: first };
}

// OUR OWN REPLY ON INSTAGRAM OR MESSENGER (his question 22.12.2026 "kapec novikontas replies ara?"): sent from the Meta
// app or inbox, Meta echoes it back. It is never a new card: it joins the person's card as OUR reply, WITH its text (or
// "Sent a photo"), is written on their History as "Novikontas replied on Instagram", and counts as our answer like an
// edu@ reply (afterOurReply: the question is answered, the stage follows our reply -> Contacted, waiting moves to them).
// No card for that person yet (we wrote first): nothing is made.
const META_LABEL = { instagram: 'Instagram', messenger: 'Messenger', facebook: 'Messenger' };
const META_CHAT = Object.keys(META_LABEL);
async function ownMetaReply(db, item, at) {
  if (!item.threadKey) return { ownReply: true, noCard: true };
  const rows = await db.prepare(`SELECT id, state, received_at, person_id, first_reply_at FROM inbound
    WHERE channel = ? AND thread_key = ? ORDER BY id DESC`).all(item.channel, item.threadKey);
  const home = rows.find((r) => REPLY_STATES.includes(r.state)) || rows[0];
  if (!home) return { ownReply: true, noCard: true };
  const label = META_LABEL[item.channel] || item.channel;
  const seq = await addLine(db, home.id, { channel: item.channel, externalId: item.externalId, receivedAt: at,
    kind: 'reply', body: item.body || null });
  const first = !home.first_reply_at && REPLY_STATES.includes(home.state) && Date.parse(at) > Date.parse(home.received_at);
  if (first) await recordReplyRead(db, { id: home.id, sentAt: at, checkedAt: nowIso(), personId: home.person_id });
  if (home.person_id) await logEvent(db, { personId: home.person_id, kind: 'channel', channel: item.channel, direction: 'out',
    at, origin: item.actor ? MANUAL : AUTOMATIC, actor: item.actor || 'Novikontas', subject: `Novikontas replied on ${label}`, body: item.body || '' });
  await automation('our reply', () => afterOurReply(db, { inboundId: home.id, personId: home.person_id, sentAt: at,
    how: `We replied on ${label}` }));
  return { joined: true, ownReply: true, id: Number(home.id), seq, firstReply: first };
}

// ---- the Inbox's own rules of 15.12.2026 (his pick, letter D) ----
export const CHAT_CHANNELS = ['messenger', 'instagram', 'whatsapp', 'facebook', 'tiktok'];
export const REACTION_WHY = 'A reaction, not an enquiry';
/** True when the text holds no letter and no digit in any script: a heart, a like, emoji only, or nothing. */
export const isReactionOnly = (text) => !/[\p{L}\p{N}]/u.test(String(text || ''));
export const SET_ASIDE_AGAIN_WHY = 'Set aside before as not a prospective student, nothing about studying now';
export const isSetAsideAgainWhy = (why) => String(why || '').startsWith(SET_ASIDE_AGAIN_WHY);
/** The study reading found a programme, study intent, education background or a question (patch 221's strong signals). */
export const hasStudySignal = (why) => /^found /.test(String(why || '')) && /programme |study intent|education background| question/.test(String(why));
/** The newest card of this sender a PERSON set aside as Not a prospective student (archived, never the machine), else null. */
async function setAsideAsNotStudent(db, item) {
  const keys = contactKeys({ phone: item.phone, email: item.email });
  if (!keys.length) return null;
  const email = item.email ? String(item.email).trim().toLowerCase() : null;
  const tail = item.phone ? String(item.phone).replace(/\D/g, '').slice(-8) : '';
  const ors = [...(email ? ['LOWER(TRIM(contact_email)) = ?'] : []), ...(tail.length === 8 ? ["contact_phone LIKE ?"] : [])];
  if (!ors.length) return null;
  const args = [...(email ? [email] : []), ...(tail.length === 8 ? [`%${[...tail].join('%')}%`] : [])];
  const rows = await db.prepare(`SELECT id, contact_phone, contact_email, processed_at FROM inbound WHERE state = 'archived'
    AND archive_reason = ? AND COALESCE(processed_by, '') <> 'machine' AND (${ors.join(' OR ')}) ORDER BY processed_at DESC`).all(HIDDEN_COPY_REASON, ...args);
  return rows.find((r) => contactKeys({ phone: r.contact_phone, email: r.contact_email }).some((k) => keys.includes(k))) || null;
}

export async function receive(db, item) {
  const at = item.receivedAt || nowIso();

  // an exact repeat of a message we already hold is arithmetic, not judgement.
  // BOTH tables: a second arrival on an existing row writes its external_id onto its
  // LINE, never onto `inbound`, so checking only `inbound` misses a repeat delivery of
  // everything after the first arrival.
  if (item.externalId) {
    const seen = await db.prepare('SELECT id FROM inbound WHERE channel = ? AND external_id = ?')
      .get(item.channel, item.externalId);
    if (seen) return { duplicate: true, id: seen.id };
    const line = await db.prepare('SELECT inbound_id FROM inbound_line WHERE channel = ? AND external_id = ?')
      .get(item.channel, item.externalId);
    if (line) return { duplicate: true, id: Number(line.inbound_id) };
  }

  if (item.ownReply) return ownMetaReply(db, item, at);

  // OUR OWN EMAIL (19.10.2026, below): never a card of its own, whatever label it carries
  let own = false;
  if (isEmailChannel(item.channel) && isOwnAddress(item.email)) {
    const joined = await ownReplyJoins(db, item, at);
    if (joined) return joined;
    own = true;
    item = { ...item, noFilter: false, filterWhy: OWN_EMAIL_WHY, attachTo: null, studyRule: false,
      joinOpenThread: false, joinOpenSender: false };
  }

  // ONE THREAD, NOT ONE ROW PER ARRIVAL (Ritvars, 01.10.2026). A caller opts in with
  // joinOpenThread, and a second arrival on the same thread JOINS the row that is still
  // waiting instead of opening another. It lives HERE, not in a poller, because receive()
  // is the single entry point every channel goes through: a rule kept in one channel's
  // poller is a rule the next channel will not have.
  //
  // Only a row NOBODY HAS DEALT WITH YET absorbs it. Once it is qualified or set aside the
  // queue is empty for that thread again, so a later arrival is genuinely new.
  //
  // A row stored BEFORE thread keys existed has none, so it is matched by its number
  // instead; without that, every such row would be orphaned the day this shipped.
  //
  // THE CLOCK DOES NOT RESTART. received_at and surface_at are left alone on purpose:
  // somebody who keeps getting in touch has been waiting LONGER, and refreshing the
  // arrival time would push them down the queue and clear "late".
  if (item.joinOpenThread && item.threadKey) {
    const open = await db.prepare(`SELECT id, body FROM inbound WHERE channel = ? AND state = 'new'
      AND (thread_key = ? OR (thread_key IS NULL AND contact_phone = ?)) ORDER BY id DESC`)
      .get(item.channel, item.threadKey, item.phone || '');
    if (open) {
      // joinBody is how this arrival reads as a LATER one ("Rang again 11:31, ...").
      // Only the caller knows its own channel's wording, and only receive() knows that
      // it joined, so the caller hands in both and receive() picks.
      const line = item.joinBody || item.body || '';
      const body = [open.body || '', line].filter(Boolean).join('\n');
      await db.prepare('UPDATE inbound SET body = ? WHERE id = ?').run(body, open.id);
      // THE LINE CARRIES ITS OWN CLOCK. `at` is this arrival's time, not the row's, so
      // retention can delete this line 13 months after IT arrived without touching an
      // older or newer one. That is the whole reason the table exists.
      const seq = await addLine(db, open.id, { channel: item.channel, externalId: item.externalId,
        receivedAt: at, kind: item.kind, body: line });
      return { joined: true, id: open.id, seq };
    }
  }

  // Q74 RULE 2 (07.10.2026, Aigars: "email kkadu automatizaciju, sobrid visi emaili ienak inboxa"): the SAME
  // SENDER writing again while their first message still waits joins that card, so the Inbox holds one card per
  // person. The same join as a thread (a line with its own clock); only a row nobody has dealt with absorbs it.
  if (item.joinOpenSender && item.email) {
    const open = await db.prepare(`SELECT id, body FROM inbound WHERE channel = ? AND state = 'new'
      AND lower(contact_email) = ? ORDER BY id DESC`).get(item.channel, String(item.email).trim().toLowerCase());
    if (open) {
      const line = item.body || '';
      const joined = [open.body || '', line].filter(Boolean).join('\n');
      await db.prepare('UPDATE inbound SET body = ? WHERE id = ?').run(joined, open.id);
      const seq = await addLine(db, open.id, { channel: item.channel, externalId: item.externalId,
        receivedAt: at, kind: item.kind, body: line });
      return { joined: true, id: open.id, seq };
    }
  }

  const provided = {};
  if (item.email) provided.email = item.email;
  if (item.phone) provided.phone = item.phone;
  const read = extractFrom({ channel: item.channel, text: item.body, provided,
    phoneText: isEmailChannel(item.channel) ? ownWrittenText(item.body || '') : null,
    answeredProgramme: item.answers && item.answers.form_programme });

  // Obvious junk is stored, so nothing disappears, but it never reaches the
  // queue and never costs anybody a second. Decided at the visual review.
  // A channel may also filter by a rule of its own (the phone, 01.10.2026: a number staff
  // already archived as spam). Stored the same way, with that rule as the reason.
  // A channel's own rule first (the phone, Mailchimp), then the shared one (Q31).
  // Q91 (13.10.2026): noFilter (edu@ mail a person gave the Admissions label) skips every filter, junk included:
  // "they are manually accepted by human. Rest goes through a filter."
  if (item.noFilter || own) read.junk = false;   // our own email is set aside with its own reason, below
  let filterWhy = item.noFilter ? null : (item.filterWhy || noiseWhy({ email: item.email, name: item.name, body: item.body }) || null);
  // A MARKED number or address (14.10.2026, one rule on every card): Supplier or vendor, Internal or Spam never reaches
  // the Inbox, on any channel. Set aside automatically, kept, with the mark as its reason.
  // THE MARK WINS over a known person (14.10.2026, known person on every channel): a marked address or number is set
  // aside even when it matches somebody in Intake (attachTo), so it never lands on a profile either. The phone pull
  // (src/sync.js storeCall) still looks for the person first, as it did before.
  if (!filterWhy && !item.noFilter) {
    const m = await markFor(db, { phone: item.phone, email: item.email });
    if (m) filterWhy = markedWhy(m);
  }
  // THE EDU@ EMAIL RULE (16.10.2026; emailStudyWhy above). The caller opts in with studyRule (the Gmail pull, never for
  // labelled mail). Asked only when nothing above set the message aside and it is from nobody in Intake (a known
  // person's email still lands on their profile, below). A REPLY IN A CONVERSATION WE ALREADY HOLD is never judged on its
  // own words, so a thread never breaks: one still waiting in the Inbox takes it as a line (the same join as a thread
  // or the same sender, above); one that is already a lead puts it on that person's History; otherwise the rule reads it.
  let attachTo = item.attachTo || null;
  if (item.studyRule && !item.noFilter && !read.junk && !filterWhy && !attachTo) {
    // patch 222: they wrote back in a conversation Intake set aside as answered with information -> that card comes back
    // to the Inbox and takes this message as a line (the join just below). Read in the SAME query as the thread's home card,
    // so it adds no database call (audit 10.12.2026, free tiers).
    const home = item.threadKey ? await db.prepare(`SELECT id, body, state, person_id FROM inbound WHERE channel = ?
      AND thread_key = ? AND (state IN ('new', 'qualified') OR (state = 'filtered' AND archive_reason = ?)) ORDER BY id DESC`)
      .get(item.channel, item.threadKey, ANSWERED_INFO_REASON) : null;
    if (home && home.state === 'filtered') {
      const back = await bringBack(db, Number(home.id), { by: 'Intake', at });
      if (back && !back.error) {
        home.state = 'new';
        home.body = ((await db.prepare('SELECT body FROM inbound WHERE id = ?').get(home.id)) || {}).body || home.body;
      }
    }
    if (home && home.state === 'new') {
      const line = item.body || '';
      await db.prepare('UPDATE inbound SET body = ? WHERE id = ?').run([home.body || '', line].filter(Boolean).join('\n'), home.id);
      const seq = await addLine(db, home.id, { channel: item.channel, externalId: item.externalId,
        receivedAt: at, kind: item.kind, body: line });
      return { joined: true, id: Number(home.id), seq };
    }
    if (home && home.person_id) attachTo = home.person_id;
    // 20.10.2026: an agency or authority, then a newsletter or mass mail, then the study reading (emailRuleWhy below)
    // HIS PICK 10.12.2026 "Study check first (Recommended)": a hidden copy (edu@ in BCC) whose sender's own text shows study
    // signals (patch 221's check, no extra call) stays in the Inbox - a student writing to several schools at once; only a
    // hidden copy WITHOUT study signals is set aside as Not a prospective student. The other filters still have their say.
    else filterWhy = (hiddenCopyWhy(item.recipients) && !studySignalsFromOutside(item.email, item.body, undefined, { hiddenCopy: true }) ? hiddenCopyWhy(item.recipients) : null)
      || otherDivisionWhy(item.toOnly) || agencyWhy(item.email) || massMailWhy({ headers: item.listHeaders, text: item.body })
      // patch 221 (his pick 04.12.2026 "Fix it now"): an outside person whose mail shows study signals is never set aside by
      // the study reading alone; it goes to the Inbox. Agencies, mass mail, marks and the filters above keep their say.
      || studyWhyFor(item.email, item.body)
      // a CV or job application with no study signal (his pick 15.12.2026, D; config emailFilter.jobApplication)
      || jobApplicationWhy(item.email, item.body);
  }
  // A REACTION IS NOT AN ENQUIRY (his pick 15.12.2026, D): a message on a chat channel with no letter or digit in it (a
  // heart, a thumbs-up, an emoji only) is set aside by the machine; Bring back works. Email and calls never meet it.
  if (!filterWhy && !read.junk && !item.noFilter && CHAT_CHANNELS.includes(item.channel) && String(item.body || '').trim()
    && isReactionOnly(item.body) && !item.email && !item.phone && !(item.answers && Object.keys(item.answers).length)) filterWhy = REACTION_WHY;
  // SET ASIDE BEFORE, NOTHING ABOUT STUDYING NOW (his pick 15.12.2026, D): somebody a person set aside as Not a prospective
  // student writes again; with no study signal in the new text it is set aside again, the same reason, by the machine.
  // A study signal (a programme, study intent, education background, a question) brings them to the Inbox as before.
  // A CALL (his answer 15.12.2026: "the call should be logged, but its just a stat that it was not a student"): a call carries
  // no text to read, so it goes aside the same way, is stored and logged, and is left out of every student call figure
  // (src/callmetrics.js, src/contactstats.js). A person in Intake (attachTo) and a hand-accepted mail (noFilter) never meet it.
  if (!filterWhy && !read.junk && !item.noFilter && !attachTo) {
    const prior = await setAsideAsNotStudent(db, item);
    if (prior && (item.channel === 'phone' || !hasStudySignal(read.why))) filterWhy = `${SET_ASIDE_AGAIN_WHY} (${String(prior.processed_at || '').slice(0, 10)})`;
  }
  const state = read.junk || filterWhy ? 'filtered' : 'new';
  // `source` records HOW this arrived. It defaults to null rather than to
  // 'provider': a row may only claim a real provider sent it when the caller
  // knows that for a fact, because the admin Channels panel treats that word as
  // proof a channel is connected.
  // A clash on inbound_channel_external means another delivery of this same event won
  // the race between the check above and this insert. That is a repeat, not an error,
  // and the caller is told exactly what it would have been told a moment earlier.
  let info;
  try {
    info = await db.prepare(`INSERT INTO inbound
    (channel, thread_key, external_id, received_at, surface_at, contact_name, contact_handle,
     contact_email, contact_phone, body, suggested, suggestion_why, state, source, attribution, consent)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    item.channel, item.threadKey || null, item.externalId || null, at, await surfaceAt(at),
    item.name || null, item.handle || null, item.email || null, item.phone || null,
    item.body || null, read.suggested, read.why, state, item.source || null,
    item.attribution ? JSON.stringify(item.attribution) : null,
    item.consent ? JSON.stringify(item.consent) : null);
  } catch (err) {
    const clash = /UNIQUE|duplicate key|unique constraint/i.test(String(err && err.message));
    if (!clash || !item.externalId) throw err;
    const seen = await db.prepare('SELECT id FROM inbound WHERE channel = ? AND external_id = ?')
      .get(item.channel, item.externalId);
    if (seen) return { duplicate: true, id: seen.id };
    throw err;
  }
  const id = Number(info.lastInsertRowid);
  // The first arrival is line 1. Written BEFORE the junk branch below, on purpose.
  await addLine(db, id, { channel: item.channel, externalId: item.externalId,
    receivedAt: at, kind: item.kind, body: item.body });

  if (read.junk) {
    // FILTERING DOES NOT DESTROY THE RECORD (decided 01.10.2026). The row's body is
    // emptied, as it always was, so nothing filtered shows a message on a screen. The
    // LINE keeps its body until retention takes it, so a filtered item is recoverable
    // and auditable - which is what makes a Filtered view a working view rather than a
    // list of things nobody can check.
    await db.prepare(`UPDATE inbound SET archive_reason = 'Filtered automatically',
      archive_note = ?, processed_by = 'machine', processed_at = ?, body = NULL,
      body_deleted_at = ? WHERE id = ?`).run(read.why, at, at, id);
  } else if (filterWhy) {
    // A channel's own filter KEEPS the body (Ritvars 01.10.2026, decision 1d: "filtering never
    // means immediate body deletion"; a filtered body is kept 13 months from its newest line).
    // A hidden copy (08.12.2026) is set aside as what it is, Not a prospective student; Bring back works as for any filter.
    await db.prepare(`UPDATE inbound SET archive_reason = ?,
      archive_note = ?, processed_by = 'machine', processed_at = ? WHERE id = ?`)
      .run(isHiddenCopyWhy(filterWhy) || isOtherDivisionWhy(filterWhy) || isSetAsideAgainWhy(filterWhy) || filterWhy === REACTION_WHY || filterWhy === JOB_APPLICATION_WHY
        ? HIDDEN_COPY_REASON : 'Filtered automatically', filterWhy, at, id);
  }

  const stamp = db.prepare(`INSERT INTO field_values
    (person_id, inbound_id, field, value, provenance, recorded_at, recorded_by)
    VALUES (NULL,?,?,?,?,?,'machine')`);
  for (const f of read.fields) await stamp.run(id, f.field, f.value, f.provenance, at);
  // a form's own answers (the website, Q3): what the person picked, kept as they said it
  for (const [field, value] of Object.entries(item.answers || {})) await stamp.run(id, field, value, 'provider', at);

  // Q74 RULE 1: from somebody already in Intake (and still being worked with) it goes on THEIR history, not into the
  // Inbox (landOnProfile below). Since 14.10.2026 on every channel: the caller asks activePersonFor and passes the
  // answer as attachTo. A filter or a mark (above) wins: such a message is set aside, never put on a profile.
  if (attachTo && !read.junk && !filterWhy) {
    const pid = await landOnProfile(db, id, attachTo, { at });
    if (pid) {
      // they wrote back after a reply of ours -> Follow-up (email automation 2)
      if (isEmailChannel(item.channel)) await automation('their answer', () => afterTheirAnswer(db, { personId: pid, at, body: item.body }));
      return { id, attached: true, personId: pid, suggested: read.suggested, why: read.why,
        missing: read.missing, fields: read.fields, filtered: false };
    }
  }

  return { id, suggested: read.suggested, why: read.why, missing: read.missing,
    fields: read.fields, filtered: Boolean(read.junk || filterWhy) };
}

// A KNOWN PERSON'S MESSAGE LANDS ON THEIR PROFILE (Q74 rule 1, 07.10.2026; every channel since 14.10.2026, the owner:
// "Already handled" is gone as a reason, so a known person lands on their profile automatically). It goes on THEIR
// history with an "Answer the question" step, not into the Inbox - the same as a known lead's missed call (02.10.2026):
// one open step on the person, owned by the person's owner, due when they wrote, so it is on that owner's Today. Kept
// as a row (state qualified, by the machine), so it is counted, its first reply is read, and nothing is lost.
// What a form brought reaches the person the way Add to them does: the values read off it stay with the person (a
// provider's answer fills an empty field only, a guess stays a guess) and a ticked consent box joins their consent
// record. Only a row still waiting (state new) moves. Returns the person's id, or null when nothing moved.
// A FINISHED person (Admitted, Not proceeding) the same (the owner, 14.10.2026, B): the message on their History and the
// step for their owner, listed on Due and Home even though they are finished; their stage is never changed.
// Callers: receive() (attachTo) and a lead form whose answers arrive after it (src/leadanswers.js).
export async function landOnProfile(db, id, personId, { at = nowIso() } = {}) {
  const item = await db.prepare('SELECT * FROM inbound WHERE id = ?').get(id);
  const p = personId ? await db.prepare('SELECT id, owner, status FROM people WHERE id = ?').get(personId) : null;
  if (!item || !p || item.state !== 'new') return null;
  const wrote = item.received_at || at;
  await db.prepare(`UPDATE inbound SET state = 'qualified', person_id = ?, processed_by = 'machine', processed_at = ?
    WHERE id = ?`).run(p.id, at, id);
  await db.prepare('UPDATE field_values SET person_id = ? WHERE inbound_id = ? AND person_id IS NULL').run(p.id, id);
  const given = await db.prepare(`SELECT field, value FROM field_values WHERE inbound_id = ? AND provenance = 'provider'
    ORDER BY id`).all(id);
  for (const f of given) await applyToPerson(db, p.id, f.field, f.value);
  await recordFormConsent(db, p.id, { channel: item.channel, consent: item.consent, inboundId: id, at: wrote,
    note: 'recorded when the message reached their profile' });
  // no event: the message itself is the History entry (messagesFor, Q76), so its text keeps the 13-month clock
  await db.prepare('UPDATE people SET last_contact_at = ? WHERE id = ? AND (last_contact_at IS NULL OR last_contact_at < ?)')
    .run(wrote, p.id, wrote);
  const open = await db.prepare('SELECT COUNT(*) n FROM tasks WHERE person_id = ? AND label = ? AND done_at IS NULL').get(p.id, ANSWER_STEP);
  if (!Number(open.n)) {
    await db.prepare('INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES (?,?,?,?,?)')
      .run(p.id, ANSWER_STEP, wrote, p.owner || 'Admissions', at);
  }
  return p.id;
}

// ------------------------------------------------------------ what is here --
// 'notrelevant' is one screen over two stored states. A sales pitch the machine
// dropped and a message a person marked as not relevant are the same thing to
// whoever is looking; they stay apart in the database because the funnel counts
// real contacts and a sales pitch was never one.
const STATE_SETS = { notrelevant: ['archived', 'filtered'] };

// `ranges` is the year scope (Q45), a set of years since Q59 (src/yearscope.js): [from, to) pairs on the message's own
// arrival, received_at. `range`, one pair, is still read for a caller of the Q45 shape.
export async function listInbound(db, { state = 'new', now = nowIso(), range = null, ranges = range ? [range] : null } = {}) {
  const wanted = STATE_SETS[state] || (state ? [state] : []);
  const conds = [];
  if (wanted.length) conds.push(`i.state IN (${wanted.map(() => '?').join(',')})`);
  const [inRx, rxArgs] = ranges ? rangesSql('i.received_at', ranges) : ['', []];
  if (ranges) conds.push(inRx);
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const rows = await db.prepare(`SELECT i.*, pe.name AS person_name FROM inbound i
    LEFT JOIN people pe ON pe.id = i.person_id
    ${where} ORDER BY i.received_at DESC`).all(...wanted, ...rxArgs);
  // 15.12.2026 (egress): every admitted person's and SIS applicant's email and phone (~68 KB) is read only when a row here can use
  // it; a set-aside or filtered row never does (senderKind), and an empty Inbox has no rows at all
  const known = rows.some((r) => r.state !== 'filtered' && r.state !== 'archived') ? await currentStudentIndex(db) : undefined;
  // Q77: a waiting message from somebody already in Intake JOINS them. Every email and phone the
  // person has counts, so a caller whose email was added when they became a lead is found again the
  // day they write. Only one strong match counts; two is a question for a person.
  const asking = rows.filter((r) => r.state === 'new' && !r.person_id).map((r) => ({ email: r.contact_email, phone: r.contact_phone }));
  const match = asking.length ? await contactMatcher(db, asking) : null;   // patch 187: only these rows' candidates
  const before = rows.some((r) => r.state === 'new') ? await setAsideIndex(db, rows.filter((r) => r.state === 'new')) : null;
  for (const r of rows) {
    // ONE RULE (14.10.2026): a card can be marked when it has a number or an address; a set-aside card says its mark;
    // a waiting card from somebody set aside before says when and by whom ("comes back")
    r.markable = contactKeys({ phone: r.contact_phone, email: r.contact_email }).length > 0;
    // 19.10.2026: the card's address is ours, so Make a lead asks for the person's own email and name
    r.ownAddress = isOwnAddress(r.contact_email);
    if (r.state !== 'new') {
      const m = r.markable ? await markFor(db, { phone: r.contact_phone, email: r.contact_email }) : null;
      r.mark = m ? m.mark : null;
    } else if (before) {
      r.setAsideBefore = before(r);
    }
    if (match && r.state === 'new' && !r.person_id) {
      const one = onlyStrong(match({ email: r.contact_email, phone: r.contact_phone }));
      r.joins = one ? { id: one.id, name: one.name } : null;
    }
    r.fields = await db.prepare('SELECT * FROM field_values WHERE inbound_id = ? ORDER BY id').all(r.id);
    r.missing = missingFor(r.fields);
    const due = deadlinesFor(r.channel, r.received_at);
    r.answer_by = due.answerBy; r.late_at = due.lateAt;
    // Q92 (14.10.2026): a phone card says each call plainly: when, which line, answered (by whom) or missed
    if (r.channel === 'phone') r.calls = await callsFor(db, r.id);
    // 06.11.2026: a caller Intake does not hold, whose number is in the N3 phone directory: "Known in N3: <name>"
    if (r.channel === 'phone' && !r.person_id) r.knownInN3 = await n3Names(db, r.contact_phone);
    // an email card shows what the person newly wrote (16.10.2026), each joined email cleaned on its own; body stays
    // the stored text for "Show original" (src/emailtext.js)
    if (isEmailChannel(r.channel) && r.body) {
      const lines = await db.prepare('SELECT body FROM inbound_line WHERE inbound_id = ? ORDER BY seq').all(r.id);
      r.bodyClean = emailBodyFor(r.channel, r.body, lines.map((l) => l.body));
    }
    // ANSWERED IN GMAIL (20.11.2026, the whole email conversation): an email card whose conversation edu@ has replied in
    // says "Answered by <who> · <when>", is never late, and leaves the waiting count; Make a lead / Set aside stay to do
    r.answered = isEmailChannel(r.channel) && r.state === 'new' && r.first_reply_at ? { at: r.first_reply_at, by: await answeredBy(db, r.id) } : null;
    // ANSWERED ON THE PHONE (his pick 15.12.2026, D: "Late" only when nobody answered): a call somebody picked up, or a call
    // back, is an answer, read like an email answered in Gmail - never late, not waiting; Make a lead / Set aside stay
    if (!r.answered && r.channel === 'phone' && r.state === 'new' && r.calls) {
      const a = r.calls.find((c) => c.answered), b = r.calls.find((c) => c.calledBackAt);
      if (a) r.answered = { at: a.at, by: a.operator || a.answeredOn || 'phone' };
      else if (b) r.answered = { at: b.calledBackAt, by: b.calledBackBy || 'phone' };
    }
    // INSTAGRAM AND MESSENGER (22.12.2026): our reply is on the card (src/intake.js ownMetaReply); when it is newer than
    // their last message the card is answered like an email answered in Gmail. metaReply is the Reply button's 24-hour
    // window (HIS PICK B, src/metareply.js) and whether the Page token is there - a yes/no, never the token.
    if (META_CHAT.includes(r.channel)) {
      const ls = await db.prepare('SELECT kind, received_at FROM inbound_line WHERE inbound_id = ?').all(r.id);
      const ours = ls.filter((l) => l.kind === 'reply').map((l) => l.received_at).sort().pop() || null;
      const theirs = ls.filter((l) => l.kind !== 'reply').map((l) => l.received_at).sort().pop() || r.received_at;
      r.ourReplyAt = ours;
      if (!r.answered && r.state === 'new' && ours && ours > theirs) r.answered = { at: ours, by: 'Novikontas' };
      const until = new Date(Date.parse(theirs) + 24 * 3600000).toISOString();
      // the card's title (22.12.2026): "Name (@username)" once Meta has told us (src/metareply.js nameMetaCard), else
      // "Instagram user ...1234" - never the bare long number Meta sends
      const handle = /^@/.test(r.contact_handle || '') ? r.contact_handle : null;
      r.whoLabel = r.contact_name ? (handle && handle !== '@' + r.contact_name.replace(/^@/, '') && r.contact_name !== handle ? `${r.contact_name} (${handle})` : r.contact_name)
        : `${META_LABEL[r.channel]} user${r.thread_key ? ' …' + String(r.thread_key).slice(-4) : ''}`;
      r.metaReply = { label: META_LABEL[r.channel], since: theirs, until, open: Date.parse(until) > Date.parse(now),
        connected: Boolean(process.env.META_PAGE_ACCESS_TOKEN) };
    }
    r.aged = r.state === 'new' && !r.answered && due.lateAt <= now;                    // late: red (Q50)
    r.answerNow = r.state === 'new' && !r.answered && !r.aged && due.answerBy <= now;  // answer now: amber
    Object.assign(r, senderKind(r, known));
  }
  return rows;
}

// The calls an Inbox item holds (the first and every "rang again"), newest first, from pbx_calls: the PBX's own fields.
// line = the phone menu's role for the queue ("Admissions"), else the queue as the PBX names it.
// talkSec / durationSec (14.10.2026): the talk time and the whole call in seconds, null when not known.
export async function callsFor(db, inboundId) {
  const menu = Object.values(CFG.phoneMenu || {});
  const rows = await db.prepare(`SELECT uniqueid, called_at, queue, picked_up, operator_name, duration_sec, talk_sec, note, note_by, called_back_at, called_back_by,
      (SELECT e.extension FROM call_events e WHERE e.call_id = pbx_calls.uniqueid AND e.event = 'answered') AS answered_ext
    FROM pbx_calls WHERE inbound_id = ? ORDER BY called_at DESC`).all(inboundId);
  return rows.map((c) => ({ ...callView(c, menu), note: c.note || null, noteBy: c.note_by || null }));
}
// one call as every screen reads it: when, the line (the menu's role), answered by whom or missed, the lengths
function callView(c, menu) {
  const sec = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
  return { id: c.uniqueid, at: c.called_at, line: ((menu.find((m) => m && m.queue === c.queue) || {}).role) || c.queue,
    answered: Boolean(Number(c.picked_up)), operator: c.operator_name || null,
    // Admissions 10.12.2026 (his pick "Show the line"): no person named = the extension it was answered on, from the call's own
    // answered event (call_events, the unique (call_id, event) index), read in the same query
    answeredOn: c.answered_ext || null,
    talkSec: sec(c.talk_sec), durationSec: sec(c.duration_sec),
    calledBackAt: c.called_back_at || null, calledBackBy: c.called_back_by || null };
}

// CALLS TODAY FROM PEOPLE IN INTAKE (Admissions, 16.10.2026: a call from a number that already belongs to a person goes
// straight to their profile, so no Inbox card shows it; Laura's 08:54 call looked lost). Today's calls (a Riga day)
// that were logged on a person, newest first: the call line the phone card shows, plus the person's id and name for the
// link. Never the number, never the note: only what the Inbox strip shows.
// HANDLED, THIS WEEK AND LAST WEEK (the owner's pick C, 09.11.2026, on the admissions lead's "how do I see the previous
// week? when the week changes, the leads disappear"). The Inbox cards somebody dealt with since last Monday (Riga), newest first: made a
// lead, set aside (with its reason), or added to a person's record automatically when it arrived. What a filter took out
// as noise (state filtered) is not here. Each row says what, who and when; nothing here is counted anywhere else.
export async function listHandled(db, { now = new Date(), older = false, ranges = null, limit = 300 } = {}) {
  const [y, m, d] = localDate(now).split('-').map(Number);
  const dow = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;   // 0 = Monday
  const thisWeek = localMidnight(y, m, d - dow), lastWeek = localMidnight(y, m, d - dow - 7);
  // a phone card's body names its line (the Line filter reads it, as on the waiting cards)
  const COLS = `i.id, i.channel, i.contact_name, i.contact_handle, i.contact_phone, i.state, i.archive_reason,
      i.processed_by, i.processed_at, i.received_at, i.person_id, pe.name AS person_name,
      CASE WHEN i.channel = 'phone' THEN i.body END AS body`;
  const view = (week) => (r) => ({ ...r, week: week || (r.processed_at >= thisWeek ? 'this' : 'last'), automatic: r.processed_by === 'machine' });
  const rows = (await db.prepare(`SELECT ${COLS} FROM inbound i LEFT JOIN people pe ON pe.id = i.person_id
    WHERE i.state IN ('qualified', 'archived') AND i.processed_at >= ? ORDER BY i.processed_at DESC, i.id DESC`).all(lastWeek)).map(view());
  if (!older) return { thisWeek, lastWeek, rows };
  // OLDER (the owner, 09.11.2026: "Filters with this week, last week, older"): handled before last week, within the Year
  // picker's years (on the day it was handled), newest first, `limit` at a time; olderTotal is how many there are
  const [inRx, rxArgs] = ranges ? rangesSql('i.processed_at', ranges) : ['1 = 1', []];
  const where = `i.state IN ('qualified', 'archived') AND i.processed_at < ? AND ${inRx}`;
  const n = Math.max(1, Math.min(2000, Number(limit) || 300));
  const old = (await db.prepare(`SELECT ${COLS} FROM inbound i LEFT JOIN people pe ON pe.id = i.person_id WHERE ${where}
    ORDER BY i.processed_at DESC, i.id DESC LIMIT ${n}`).all(lastWeek, ...rxArgs)).map(view('older'));
  const total = await db.prepare(`SELECT COUNT(*) AS n FROM inbound i WHERE ${where}`).get(lastWeek, ...rxArgs);
  return { thisWeek, lastWeek, rows: [...rows, ...old], olderTotal: Number(total.n) };
}

export async function callsTodayFromPeople(db, { now = new Date() } = {}) {
  const menu = Object.values(CFG.phoneMenu || {});
  const day = localDate(now);
  const [y, m, d] = day.split('-').map(Number);
  const rows = await db.prepare(`SELECT c.uniqueid, c.called_at, c.queue, c.picked_up, c.operator_name, c.duration_sec, c.talk_sec,
      c.called_back_at, c.called_back_by, pe.id AS person_id, pe.name,
      (SELECT e.extension FROM call_events e WHERE e.call_id = c.uniqueid AND e.event = 'answered') AS answered_ext
    FROM pbx_calls c JOIN people pe ON pe.id = c.person_id
    WHERE c.person_id IS NOT NULL AND c.called_at >= ? AND c.called_at < ? ORDER BY c.called_at DESC, c.uniqueid`)
    .all(localMidnight(y, m, d), localMidnight(y, m, d + 1));
  return rows.map((c) => ({ ...callView(c, menu), personId: c.person_id, name: c.name || '' }));
}

// SET ASIDE BEFORE (14.10.2026, "comes back"): somebody set aside earlier who gets in touch again, on any channel, is
// in the Inbox like anyone new, and the card says "Set aside before: dd.mm, who, reason". Matched on the same keys as a mark
// (the number's last 8 digits, the address); only what a PERSON set aside counts (state archived), never a filter.
// Returns a lookup for one waiting row: the newest set-aside of an EARLIER card of the same number or address.
// ONLY THE SET-ASIDE CARDS THE WAITING ONES CAN POINT AT (patch 216, 01.12.2026, Supabase egress, his pick "fix the top reads"):
// this read every set-aside card in Intake on every Inbox load (~570 KB, growing with the inbound table). The database now
// returns the set-aside cards whose address is one of the waiting cards' or whose number holds a waiting number's 8 digits in
// order (the patch 187 LIKE): always a superset of what the keys below match, so every "Set aside before" stays the same.
async function setAsideIndex(db, waiting = []) {
  const emails = [...new Set(waiting.map((r) => emailKey(r.contact_email)).filter(Boolean).map((k) => k.slice('email:'.length)))];
  const phones = [...new Set(waiting.map((r) => phoneThread(r.contact_phone)).filter(Boolean).map((k) => `%${[...k.slice('phone:'.length)].join('%')}%`))];
  if (!emails.length && !phones.length) return () => null;
  const ors = [...(emails.length ? [`LOWER(TRIM(contact_email)) IN (${emails.map(() => '?').join(',')})`] : []), ...phones.map(() => 'contact_phone LIKE ?')];
  const aside = await db.prepare(`SELECT id, contact_phone, contact_email, processed_at, processed_by, archive_reason FROM inbound
    WHERE state = 'archived' AND (${ors.join(' OR ')}) ORDER BY processed_at DESC, id DESC`).all(...emails, ...phones);
  const byKey = new Map();
  for (const a of aside) {
    for (const k of contactKeys({ phone: a.contact_phone, email: a.contact_email })) {
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(a);
    }
  }
  return (r) => {
    let best = null;
    for (const k of contactKeys({ phone: r.contact_phone, email: r.contact_email })) {
      const hit = (byKey.get(k) || []).find((a) => Number(a.id) < Number(r.id));
      if (hit && (!best || String(hit.processed_at) > String(best.processed_at))) best = hit;
    }
    return best ? { at: best.processed_at, by: best.processed_by || null, reason: best.archive_reason || null } : null;
  };
}

// ------------------------------------------------- old calls, set aside once (Q92) --
// Ritvars, 14.10.2026: calls reached the Inbox a day late until the pull ran every minute, so the phone items that
// waited from before then are set aside ONCE, by an admin, with one reason. Kept, nothing deleted; each one logged in
// inbound_history and returned by Bring back like any set-aside. apply:false (the default) only says what it would do.
export const OLD_CALL_REASON = 'Old call, before calls were live';
export async function setAsideOldCalls(db, { before, apply = false, by, at = nowIso() } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(before || ''))) return { error: 'before must be a day, YYYY-MM-DD' };
  if (apply && !by) return { error: 'who is setting these aside?' };
  const cutoff = localMidnight(...before.split('-').map(Number));     // midnight in Riga, the start of that day
  const rows = await db.prepare(`SELECT id FROM inbound WHERE channel = 'phone' AND state = 'new' AND received_at < ?
    ORDER BY id`).all(cutoff);
  if (apply) {
    for (const { id } of rows) {
      await db.prepare(`UPDATE inbound SET state = 'archived', archive_reason = ?, archive_note = NULL, processed_by = ?,
        processed_at = ? WHERE id = ? AND state = 'new'`).run(OLD_CALL_REASON, by, at, id);
      await db.prepare(`INSERT INTO inbound_history (inbound_id, action, at, actor, reason, note)
        VALUES (?, 'set_aside', ?, ?, ?, ?)`).run(id, at, by, OLD_CALL_REASON, 'one-off admin action, Q92');
    }
    await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES ('old_calls_set_aside', ?, ?, ?)
      ON CONFLICT (name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at, detail = excluded.detail`)
      .run(String(rows.length), at, JSON.stringify({ before, cutoff, by, ids: rows.map((r) => r.id) }));
  }
  return { applied: Boolean(apply), before, cutoff, count: rows.length, reason: OLD_CALL_REASON };
}

// ------------------------------------- release the numbers once remembered as Not Admissions (rethink) --
// Ritvars, 14.10.2026: "Not Admissions" no longer remembers a number. Calls that the pull set aside BECAUSE their number
// had been set aside as "Not Admissions" come back to the Inbox, once, through Bring back (logged in inbound_history,
// actor = the admin). The card a person marked stays set aside: that was their decision about that call. apply:false
// (the default) only counts.
export const RELEASED_NOTE = 'this number was archived before as "Not Admissions"';
export async function releaseNotAdmissions(db, { apply = false, by, at = nowIso() } = {}) {
  if (apply && !by) return { error: 'who is releasing these?' };
  const rows = await db.prepare(`SELECT id FROM inbound WHERE channel = 'phone' AND state = 'filtered' AND archive_note = ?
    ORDER BY id`).all(RELEASED_NOTE);
  let back = 0;
  if (apply) {
    for (const { id } of rows) { const r = await bringBack(db, id, { by, at }); if (r && r.ok && !r.already) back++; }
    await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES ('not_admissions_released', ?, ?, ?)
      ON CONFLICT (name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at, detail = excluded.detail`)
      .run(String(back), at, JSON.stringify({ by, ids: rows.map((r) => r.id) }));
  }
  return { applied: Boolean(apply), count: rows.length, broughtBack: back };
}

// ---------------------------------------------------------- sender kind (Q31) --
// For the Inbox groups (Q30): current_student / possible_student / other, worked out on the server
// from config.senderKind. A grouping, never a fact about the person, so every row carries its why.
const normE = (v) => String(v || '').trim().toLowerCase();
const normP = (v) => String(v || '').replace(/[^\d+]/g, '');
async function currentStudentIndex(db, cfg = CFG.senderKind || {}) {
  const emails = new Set(); const phones = new Set(); const ids = new Set();
  const stages = cfg.currentStages || [];
  if (stages.length) {
    const ppl = await db.prepare(`SELECT id, email, phone FROM people WHERE status IN (${stages.map(() => '?').join(',')})`).all(...stages);
    for (const p of ppl) { ids.add(p.id); if (p.email) emails.add(normE(p.email)); if (normP(p.phone)) phones.add(normP(p.phone)); }
  }
  const sis = cfg.currentSisStatuses || [];
  if (sis.length) {
    const got = await db.prepare(`SELECT email, phone FROM sis_applicants WHERE status IN (${sis.map(() => '?').join(',')})`).all(...sis);
    for (const a of got) { if (a.email) emails.add(normE(a.email)); if (normP(a.phone)) phones.add(normP(a.phone)); }
  }
  return { emails, phones, ids };
}
export function senderKind(r, known = { emails: new Set(), phones: new Set(), ids: new Set() }, cfg = CFG.senderKind || {}) {
  if (r.state === 'filtered' || r.state === 'archived') {
    return { senderKind: 'other', senderKindWhy: r.archive_note || r.archive_reason || 'set aside' };
  }
  if ((r.person_id && known.ids.has(r.person_id)) || (r.contact_email && known.emails.has(normE(r.contact_email)))
      || (normP(r.contact_phone) && known.phones.has(normP(r.contact_phone)))) {
    return { senderKind: 'current_student', senderKindWhy: 'matches somebody already admitted' };
  }
  const text = String(r.body || '').toLowerCase();
  const word = (cfg.studentWords || []).find((w) => text.includes(String(w).toLowerCase()));
  if (word) return { senderKind: 'current_student', senderKindWhy: `writes "${word}"` };
  return { senderKind: 'possible_student', senderKindWhy: 'passed the filter' };
}

export function missingFor(fields) {
  const present = new Set(fields.filter((f) => f.value).map((f) => f.field));
  return (CFG.qualification.completionFields || []).filter((f) => !present.has(f));
}

// FIRST REPLY (07.10.2026): one thread read for an email enquiry. intake.js owns every write to inbound. sentAt = the
// Date of the first message edu@ sent after the enquiry, or null when there is none yet; the read is stamped either
// way. A reply on a row that is already a person goes into their History as an automatic outgoing email: the time
// only, no subject, no body, no recipients.
export async function recordReplyRead(db, { id, sentAt = null, checkedAt, personId = null }) {
  if (sentAt) {
    await db.prepare('UPDATE inbound SET first_reply_at = ?, reply_checked_at = ? WHERE id = ? AND first_reply_at IS NULL').run(sentAt, checkedAt, id);
    if (personId) await logEvent(db, { personId, kind: 'email', channel: 'email', direction: 'out', at: sentAt,
      origin: AUTOMATIC, actor: 'edu@', subject: 'Email reply sent' });
  } else {
    await db.prepare('UPDATE inbound SET reply_checked_at = ? WHERE id = ?').run(checkedAt, id);
  }
}

// A WHATSAPP REPLY FROM THE PHONE (coexistence, 07.10.2026): staff answered on the academy phone, Meta sent an
// smb_message_echoes copy. Its TIME becomes the first reply of that person's newest WhatsApp Inbox row asked before it,
// and a sent WhatsApp on their History when they are already a person; never its text, never an Inbox row.
const digitsOf = (v) => String(v || '').replace(/\D/g, '');
const samePhone = (a, b) => Boolean(a && b) && (a === b || (a.length >= 8 && b.endsWith(a)) || (b.length >= 8 && a.endsWith(b)));
export async function recordWhatsAppEcho(db, { to, at }) {
  const d = digitsOf(to);
  if (!d || !at) return { matched: false };
  // patch 197 (database traffic, as patch 187 did for the matcher): the database returns only rows whose number CONTAINS
  // the last 8 digits of this one in order (a superset of what samePhone accepts: two numbers that match share their last
  // 8 digits, or are equal), and samePhone decides over those few. Before, every WhatsApp row and every person's phone
  // were read for each reply sent from the phone.
  const like = `%${[...d.slice(-8)].join('%')}%`;
  const rows = await db.prepare(`SELECT id, person_id, contact_phone FROM inbound WHERE channel = 'whatsapp' AND received_at <= ?
    AND contact_phone LIKE ? ORDER BY received_at DESC`).all(at, like);
  const row = rows.find((r) => samePhone(digitsOf(r.contact_phone), d)) || null;
  if (row) await db.prepare('UPDATE inbound SET first_reply_at = ?, reply_checked_at = ? WHERE id = ? AND first_reply_at IS NULL').run(at, at, row.id);
  let personId = row && row.person_id;
  if (!personId) {
    const ppl = await db.prepare('SELECT id, phone FROM people WHERE phone IS NOT NULL AND phone LIKE ?').all(like);
    personId = (ppl.find((p) => samePhone(digitsOf(p.phone), d)) || {}).id || null;
  }
  if (personId) {
    const subject = 'WhatsApp reply sent';
    const seen = await db.prepare('SELECT id FROM events WHERE person_id = ? AND subject = ? AND occurred_at = ?').get(personId, subject, at);
    if (!seen) await logEvent(db, { personId, kind: 'channel', channel: 'whatsapp', direction: 'out', at,
      origin: AUTOMATIC, actor: 'Academy WhatsApp', subject });
  }
  return { matched: Boolean(row || personId), inboundId: row ? row.id : null, personId: personId || null };
}

// the late ones (Q50), within the year scope (Q45) when one is asked for: by the message's own arrival
// (`ranges`: a set of [from, to) pairs, Q59; one pair of the Q45 shape is read too)
export async function agedCount(db, now = nowIso(), ranges = null) {
  const set = ranges && typeof ranges[0] === 'string' ? [ranges] : ranges;
  const [inRx, rxArgs] = set ? rangesSql('received_at', set) : ['1 = 1', []];
  // an email card already answered in Gmail is never late (20.11.2026)
  const rows = await db.prepare(`SELECT channel, received_at FROM inbound WHERE state = 'new' AND ${inRx}
    AND NOT (channel IN ('gmail', 'email') AND first_reply_at IS NOT NULL)`).all(...rxArgs);
  return rows.filter((r) => deadlinesFor(r.channel, r.received_at).lateAt <= now).length;
}

// What each person has waiting for them right now. This is the whole of the
// notification model: a count per role, and the same rows they would open anyway.
export async function waitingFor(db, role, now = nowIso()) {
  const mine = [];
  if (role === CFG.routing.unclear) {
    for (const r of await listInbound(db, { state: 'new', now })) mine.push({ kind: 'intake', ...r });
  }
  const leads = await db.prepare(`SELECT pe.* FROM ${REAL_PEOPLE} pe WHERE pe.qualification = 'lead' AND pe.owner = ?
    AND pe.status NOT IN (${(CFG.terminalStages || []).map(() => '?').join(',') || "''"})`)
    .all(role, ...(CFG.terminalStages || []));
  for (const p of leads) mine.push({ kind: 'lead', ...p });
  const overdue = await db.prepare(`SELECT t.*, pe.name FROM tasks t JOIN ${REAL_PEOPLE} pe ON pe.id = t.person_id
    WHERE t.done_at IS NULL AND t.due_at < ? AND t.owner = ? AND NOT ${SIS_DRAFT_SQL}`).all(now, role);
  return {
    role,
    // an email card already answered in Gmail is not waiting (20.11.2026)
    intake: mine.filter((m) => m.kind === 'intake' && !m.answered).length,
    aged: mine.filter((m) => m.kind === 'intake' && m.aged).length,
    leads: leads.length,
    overdue: overdue.length,
    total: mine.filter((m) => !m.answered).length + overdue.length,
  };
}

// What an admin sees: the same thing for everybody, side by side. Aigars is not
// notified himself - he is shown who has what waiting.
export async function waitingByRole(db, now = nowIso()) {
  // Resolved first, filtered second. Filtering an array of promises keeps every
  // element - a Promise is always truthy - and r.total would be undefined.
  const rows = await Promise.all((CFG.owners || []).map((role) => waitingFor(db, role, now)));
  return rows.filter((r) => r.total > 0 || ['Marketing', 'Admissions'].includes(r.role));
}

// ------------------------------------------------------ the human decision --
// This is the only way an inbound item becomes a lead, and the only place the
// body is deleted.

// How many days an action is given comes from config.nextActions, so changing the
// pace of the process is a config edit and not a code change.
export function defaultDueFor(label, from = nowIso()) {
  const groups = CFG.nextActions || [];
  for (const g of groups) {
    for (const it of (g.items || [])) {
      if (it.label === label || it.id === label) {
        return new Date(Date.parse(from) + (it.days || 1) * 86400000).toISOString();
      }
    }
  }
  return new Date(Date.parse(from) + 86400000).toISOString();
}

// Where a new person came from, in words. An agent lead names its partner, from the
// token the partner signed in with, or says it was simulated when it was.
function sourceDetailOf(item) {
  let a = null;
  try { a = item.attribution ? JSON.parse(item.attribution) : null; } catch { a = null; }
  if (a && a.agent) {
    return `from ${item.channel} intake, partner ${a.agent}${a.agent_name ? ' (' + a.agent_name + ')' : ''}`
      + (a.verified ? '' : ', not verified');
  }
  return 'from ' + item.channel + ' intake';
}

export async function qualify(db, id, { qualification, personId, createPerson, by, note, name: typedName,
  confirmFields = [], stated = {}, nextAction, nextActionDue, differentPerson = false, cold = null }) {
  const item = await db.prepare('SELECT * FROM inbound WHERE id = ?').get(id);
  if (!item) return { error: 'not found' };
  if (item.state !== 'new') return { error: 'this item has already been dealt with' };
  const levels = CFG.qualification.levels.map((l) => l.id);
  if (!levels.includes(qualification)) return { error: 'unknown qualification: ' + qualification };
  if (!by) return { error: 'who is qualifying this?' };
  // Somebody who names the programme HAS said what they want. Letting that be
  // filed as 'nobody can tell yet' is how a person lands in Done and stops.
  if (String(stated.interest || '').trim() && qualification !== 'lead') {
    return { error: 'an interest was stated, so this is a lead' };
  }

  // Q77: the email or phone a colleague typed when making the lead. Checked, never guessed at.
  for (const k of ['email', 'phone']) stated[k] = String(stated[k] ?? '').trim() || undefined;
  if (stated.email && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(stated.email)) return { error: 'that email does not look right' };
  if (stated.phone && String(stated.phone).replace(/\D/g, '').length < 7) return { error: 'that phone number looks too short' };
  // OUR OWN ADDRESS IS NEVER A PERSON'S (19.10.2026): a card whose email is ours (src/identity.js isOwnAddress) makes no
  // lead and is added to nobody until the person's own email is typed on the card, and an own address typed is refused.
  // Its name is ours too ("Novikontas Academy"), so it never names the person either.
  const ownContact = isOwnAddress(item.contact_email);
  if ((stated.email && isOwnAddress(stated.email)) || (ownContact && !stated.email)) {
    return { error: OWN_ADDRESS_ERROR, ownAddress: true };
  }
  const contactEmail = ownContact ? null : item.contact_email;
  const contactName = ownContact ? null : item.contact_name;
  // THE NAME ON THE CARD (Admissions, 16.10.2026: a lead made from a call was "Unknown contact", because the card had no
  // name field). Optional; it names a NEW person only, never renames somebody we already have. Empty = as before.
  const named = String(typedName ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);

  // The request has to make sense before the business gates are worth applying,
  // otherwise a malformed call is reported as a missing next step.
  if (!personId && !createPerson) return { error: 'link this to a person, or create one' };

  // Gate 1: a next step. config.nextActionRequired has been true since 23.09.2026
  // and this path never honoured it, so three demo leads reached the pipeline with
  // nobody scheduled to do anything. An active person always carries a next action,
  // an owner and a due date.
  // The rule is that a person ENDS UP with a next step, not that every message
  // adds one. A later message about somebody who already has an open task must
  // not stack a second one, or a chatty applicant collects a pile of duplicates.
  // Q86 (Admissions, 12.10.2026): Cold is the other answer to "what next" - the person is kept, closed as dormant
  if (CFG.nextActionRequired && !cold && !String(nextAction || '').trim()) {
    const alreadyHasOne = personId
      ? (await db.prepare('SELECT COUNT(*) n FROM tasks WHERE person_id = ? AND done_at IS NULL').get(personId)).n > 0
      : false;
    if (!alreadyHasOne) {
      return { error: 'a next step is required: every person we keep working with has one',
        nextActions: CFG.nextActions };
    }
  }

  // Gate 2: duplicates. config.duplicateRule.blockOnMatch has also been true since
  // 23.09.2026, and was applied only on the manual Add person screen. Qualifying
  // from a channel therefore created twins in silence.
  if (!personId && createPerson && !differentPerson) {
    const dup = await duplicateCheck(db, {
      email: contactEmail || stated.email, phone: item.contact_phone || stated.phone, name: named || contactName });
    if (dup.blocked) {
      return { error: 'this looks like somebody we already have', duplicate: true,
        matches: dup.matches, strong: dup.strong.length > 0 };
    }
  }

  const at = nowIso();
  let pid = personId || null;
  const owner = ownerForMade(qualification, by);   // 20.10.2026: made by hand = Admissions, unless a Marketing user made it unclear

  if (!pid && createPerson) {
    pid = newPersonId();
    // a bare Meta id (a long number) never names a person (22.12.2026): "Instagram user ...1234" instead
    const handle = META_CHAT.includes(item.channel) && /^\d{6,}$/.test(String(item.contact_handle || ''))
      ? `${META_LABEL[item.channel]} user …${String(item.contact_handle).slice(-4)}` : item.contact_handle;
    const name = named || contactName || handle || 'Unknown contact';
    await db.prepare(`INSERT INTO people
      (id,name,email,phone,status,owner,source_channel,source_detail,created_at,last_contact_at,
       qualification,first_channel)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      pid, name, contactEmail, item.contact_phone,
      CFG.stageRoles.first, owner, item.channel,
      sourceDetailOf(item), item.received_at, item.received_at,
      qualification, item.channel);
    await logEvent(db, { personId: pid, kind: 'create', channel: item.channel, direction: 'note',
      at, origin: MANUAL, actor: by, subject: 'Created from intake',
      body: `${qualification} - ${item.suggestion_why}` });
  } else if (pid) {
    const before = await db.prepare('SELECT qualification, owner FROM people WHERE id = ?').get(pid);
    if (!before) return { error: 'person not found' };
    await db.prepare('UPDATE people SET qualification = ?, owner = ?, last_contact_at = ? WHERE id = ?')
      .run(qualification, owner, at, pid);
    if (before.qualification !== qualification) {
      await logEvent(db, { personId: pid, kind: 'qualification', direction: 'note', at, origin: MANUAL,
        actor: by, subject: `Qualification: ${before.qualification || 'raw'} -> ${qualification}`,
        body: note || '', field: 'qualification', oldValue: before.qualification, newValue: qualification });
    }
  } else {
    return { error: 'link this to a person, or create one' };
  }

  // the extracted values move onto the person. Confirmed ones become facts;
  // the rest stay suggestions and stay out of every count.
  const confirm = new Set(confirmFields);
  const fields = await db.prepare('SELECT * FROM field_values WHERE inbound_id = ?').all(id);
  for (const f of fields) {
    if (f.field === 'email' && isOwnAddress(f.value)) continue;   // our own address never reaches a person (19.10.2026)
    if (f.field === 'phone' && isOwnPhone(f.value)) continue;     // nor our own number (21.12.2026)
    if (f.field === 'phone' && await sharedForWrite(db, f.value, { personId: pid, inboundId: id })) continue;   // nor a shared one
    const provenance = f.provenance === 'extracted' && confirm.has(f.field) ? 'confirmed' : f.provenance;
    await db.prepare(`INSERT INTO field_values
      (person_id, inbound_id, field, value, provenance, recorded_at, recorded_by, confirmed_at, confirmed_by)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(pid, id, f.field, f.value, provenance, at, by,
      provenance === 'confirmed' ? at : null, provenance === 'confirmed' ? by : null);
    if (provenance === 'confirmed' || provenance === 'provider') await applyToPerson(db, pid, f.field, f.value);
  }

  // What a person read off the conversation and typed in themselves. The machine
  // finds nothing in 'hello', so without this an operator could know exactly what
  // was wanted and still have nowhere to put it.
  for (const [field, raw] of Object.entries(stated || {})) {
    const value = String(raw ?? '').trim();
    if (!value) continue;
    await db.prepare(`INSERT INTO field_values
      (person_id, inbound_id, field, value, provenance, recorded_at, recorded_by, confirmed_at, confirmed_by)
      VALUES (?,?,?,?,'operator',?,?,?,?)`).run(pid, id, field, value, at, by, at, by);
    // A person saying it outranks a machine guessing it, so this one overwrites,
    // and the change is written into the history like any other edit.
    // An email or phone is the exception (Q77): it fills an EMPTY one and never replaces the one the
    // person has; kept on the person as a field, it still finds them (src/identity.js).
    await applyToPerson(db, pid, field, value, { by, at, force: !['email', 'phone'].includes(field) });
  }

  // Consent the person GAVE on the form becomes part of their consent record, whether they
  // are new or already known: consent is a record of acts, so it is added, never replaced.
  // Only a ticked box is recorded here. An unticked box is not a withdrawal - it may only
  // mean the form did not ask - so it stays on the lead row as the form sent it and is not
  // turned into a "withdrawn" on the person. A real withdrawal (a Mailchimp unsubscribe)
  // belongs to the consent route, not to New Leads (backlog, channel audit 28.09.2026).
  await recordFormConsent(db, pid, { channel: item.channel, consent: item.consent, inboundId: id, at: item.received_at,
    note: `recorded when ${by} added the lead` });

  // Q76 (07.10.2026, Aigars: "chain of communication with the lead jabut pieejamai profila"): making a lead KEEPS the
  // text, on the row and its lines, and the person's History shows it (messagesFor). The 13-month retention empties
  // it on time (purgeLineBodies). Reverses the 23.09 rule that deleted it the moment somebody made the lead.
  await db.prepare(`UPDATE inbound SET state = 'qualified', qualification = ?, person_id = ?,
    processed_by = ?, processed_at = ? WHERE id = ?`)
    .run(qualification, pid, by, at, id);

  await logEvent(db, { personId: pid, kind: 'note', channel: item.channel, direction: 'in', at,
    origin: MANUAL, actor: by, subject: `Qualified from ${item.channel} as ${qualification}`,
    body: note || item.suggestion_why });
  // 07.12.2026 (full correspondence on the card): our replies in this conversation, stored while it waited, join them
  if (isEmailChannel(item.channel)) await automation('mail link', () => linkThreadMail(db, pid, { inboundId: id, threadKey: item.thread_key, at }));

  // HISTORY WITH PEOPLE (the owner, 14.10.2026: "we need some history with people in our app"): every earlier set-aside
  // of this number or address goes onto the person's History with its date, who and reason - once, however often the
  // person is added to.
  const keys = contactKeys({ phone: item.contact_phone, email: item.contact_email });
  if (keys.length) {
    const earlier = (await db.prepare(`SELECT id, channel, contact_phone, contact_email, archive_reason, processed_by, processed_at
      FROM inbound WHERE state = 'archived' AND id <> ? ORDER BY processed_at`).all(id))
      .filter((r) => contactKeys({ phone: r.contact_phone, email: r.contact_email }).some((k) => keys.includes(k)));
    for (const r of earlier) {
      const subject = 'Set aside' + (r.archive_reason ? ': ' + r.archive_reason : '');
      const had = await db.prepare(`SELECT 1 AS x FROM events WHERE person_id = ? AND subject = ? AND occurred_at = ?`)
        .get(pid, subject, r.processed_at || at);
      if (had) continue;
      await logEvent(db, { personId: pid, kind: 'note', channel: r.channel, direction: 'note', at: r.processed_at || at,
        origin: MANUAL, actor: r.processed_by || null, subject, body: '' });
    }
  }

  // CALL NOTES TRAVEL (14.10.2026): "What was it about?", typed on a phone card's answered calls, goes onto the person's
  // History with the lead, at the time of the call, under the name of whoever typed it.
  if (item.channel === 'phone') {
    const said = await db.prepare(`SELECT called_at, note, note_by FROM pbx_calls WHERE inbound_id = ?
      AND note IS NOT NULL AND note <> '' ORDER BY called_at`).all(id);
    for (const c of said) {
      await logEvent(db, { personId: pid, kind: 'note', channel: 'phone', direction: 'note', at: c.called_at,
        origin: MANUAL, actor: c.note_by || by, subject: CALL_NOTE_SUBJECT, body: c.note });
    }
  }

  // The next step, with an owner and a due date, so nobody can come to rest here.
  if (String(nextAction || '').trim()) {
    // Q72: the day staff set, when it is a real date; otherwise the step's own default
    const set = Date.parse(nextActionDue || '');
    const due = Number.isFinite(set) ? new Date(set).toISOString() : defaultDueFor(nextAction, at);
    await db.prepare('INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES (?,?,?,?,?)')
      .run(pid, String(nextAction).trim(), due, owner, at);
    await logEvent(db, { personId: pid, kind: 'task', direction: 'note', at, origin: MANUAL, actor: by,
      subject: `Next step: ${nextAction}`, body: `due ${localDate(due)}, ${owner}` });
  }

  // Q86: Cold - closed as Not proceeding, tagged cold, a reason only if one of the list was given; what was planned closes
  if (cold) {
    const closed = CFG.stageRoles.closed || 'Not proceeding';
    const reason = (CFG.closedReasons || []).includes(cold.reason) && !(CFG.closedReasonNeedsNote || []).includes(cold.reason) ? cold.reason : null;
    const was = (await db.prepare('SELECT status FROM people WHERE id = ?').get(pid)).status;
    await db.prepare('UPDATE people SET status = ?, closed_tag = ?, closed_reason = ? WHERE id = ?').run(closed, 'cold', reason, pid);
    await db.prepare("UPDATE tasks SET done_at = ?, outcome = ? WHERE person_id = ? AND done_at IS NULL").run(at, `closed: the person is ${closed}`, pid);
    await logEvent(db, { personId: pid, kind: 'status', direction: 'note', at, origin: MANUAL, actor: by,
      subject: `Status: ${was} -> ${closed} (Cold${reason ? ', ' + reason : ''})`, body: '',
      field: 'status', oldValue: was, newValue: closed });
  }

  if (item.channel === 'open_day') await registerOpenDay(db, id, { at });

  const person = await db.prepare('SELECT * FROM people WHERE id = ?').get(pid);
  const gap = qualification === 'lead'
    ? await handoverGap({ role: owner, channel: item.channel,
      email: person.email, phone: person.phone })
    : null;

  return {
    ok: true, personId: pid, qualification, owner,
    notify: notifiedFor(qualification), bodyDeleted: true,
    missing: missingFor(fields), handoverGap: gap,
  };
}

// A consent box ticked on a form, onto the person's consent record (added, never replaced). One writer for both ways a
// message reaches a person: Make a lead / Add to them (qualify) and a known person's message landing on their profile
// (receive). `consent` is the row's JSON or the object a channel sent.
async function recordFormConsent(db, pid, { channel, consent, inboundId, at, note }) {
  let given = consent;
  if (typeof given === 'string') { try { given = JSON.parse(given); } catch { given = null; } }
  for (const [purpose, value] of Object.entries(given || {})) {
    if (value !== true || !['admissions', 'marketing', 'analytics', 'advertising'].includes(purpose)) continue;
    await db.prepare('INSERT INTO consents (person_id,purpose,state,basis,source,recorded_at,note) VALUES (?,?,?,?,?,?,?)')
      .run(pid, purpose, 'given', `ticked on the ${channel} form`, `inbound #${inboundId}`, at, note);
  }
}

// Only a fact may overwrite the person record. A suggestion never does.
async function applyToPerson(db, personId, field, value, opts = {}) {
  const map = { interest: 'programme', education: 'education', email: 'email', phone: 'phone' };
  const column = map[field];
  if (!column) return;
  if (column === 'email' && isOwnAddress(value)) return;   // our own address is never a person's (19.10.2026)
  if (column === 'phone' && isOwnPhone(value)) return;     // nor our own number (21.12.2026)
  if (column === 'phone' && await sharedForWrite(db, value, { personId })) return;   // nor a number 3 or more hold (src/sharednumbers.js)
  const cur = await db.prepare(`SELECT ${column} v FROM people WHERE id = ?`).get(personId);
  if (!cur) return;
  const empty = cur.v === null || cur.v === '';
  // never overwrite something already there: first touch wins, as everywhere else.
  // The one exception is a value a PERSON stated, which outranks a machine guess.
  if (!empty && !opts.force) return;
  if (!empty && cur.v === value) return;
  await db.prepare(`UPDATE people SET ${column} = ? WHERE id = ?`).run(value, personId);
  if (!empty && opts.by) {
    await logEvent(db, { personId, kind: 'edit', direction: 'note', at: opts.at || nowIso(),
      origin: MANUAL, actor: opts.by, subject: `${column} set while qualifying`,
      field: column, oldValue: cur.v, newValue: value });
  }
}

// A New Leads item another system already settled (the SIS creating an application-first person):
// done, a lead, linked to the person, nobody pressed anything. Every write to inbound lives in this
// file, so the pollers never touch the table themselves.
// Since 07.10.2026 nothing a person decides empties a message: set aside keeps it ("Keep the text") and so does
// Make a lead (Q76, the History shows it). Only the SIS confirming an item still empties it here (confirmedBySystem:
// system text, not a conversation). Everything else waits for the 13-month retention (purgeLineBodies).
// WHAT THE PERSON WROTE (Q76): every message of theirs, one History entry each, newest first, read from the message
// rows themselves - never copied into events, which are kept for ever - so the 13-month retention empties it on time.
// A row with lines gives one entry per line (each arrival, with its own time); a row stored before lines existed
// gives its own text once.
export async function messagesFor(db, personId) {
  const rows = await db.prepare(`SELECT id, channel, received_at, body FROM inbound WHERE person_id = ?`).all(personId);
  const out = [];
  for (const r of rows) {
    const lines = await db.prepare(`SELECT id, received_at, body, kind FROM inbound_line WHERE inbound_id = ? ORDER BY seq`).all(r.id);
    // OUR OWN INSTAGRAM / MESSENGER REPLY (22.12.2026) is never "Wrote": it reads "Novikontas replied on Instagram", going
    // out - once, so a reply already logged in History when it was sent (src/intake.js ownMetaReply) is not shown twice
    if (META_CHAT.includes(r.channel)) {
      for (const l of lines.filter((x) => x.kind === 'reply' && String(x.body || '').trim())) {
        const subject = `Novikontas replied on ${META_LABEL[r.channel]}`;
        const logged = await db.prepare(`SELECT 1 AS y FROM events WHERE person_id = ? AND subject = ? AND occurred_at = ?`).get(personId, subject, l.received_at);
        if (!logged) out.push({ id: 'line-' + l.id, kind: 'channel', channel: r.channel, direction: 'out', origin: 'automatic',
          occurred_at: l.received_at, subject, body: l.body, inbound_id: Number(r.id), actor: 'Novikontas' });
      }
    }
    const theirs = META_CHAT.includes(r.channel) ? lines.filter((x) => x.kind !== 'reply') : lines;
    const parts = theirs.length ? theirs.map((l) => ({ key: 'line-' + l.id, at: l.received_at, body: l.body }))
      : [{ key: 'msg-' + r.id, at: r.received_at, body: r.body }];
    for (const x of parts) {
      if (!String(x.body || '').trim()) continue;
      out.push({ id: x.key, kind: 'message', channel: r.channel, direction: 'in', origin: 'inbound',   // what a person wrote, not 'automatic'
        occurred_at: x.at, subject: 'Wrote', body: x.body, inbound_id: Number(r.id),
        ...(isEmailChannel(r.channel) ? { bodyClean: emailBodyFor(r.channel, x.body) } : {}) });   // 16.10.2026, src/emailtext.js
    }
  }
  return out.sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at)));
}

// THE WHOLE EMAIL CONVERSATION (20.11.2026, the owner's pick B). One message edu@ sent (lib/gmail.js toSentShape) is kept
// only when it belongs to somebody Intake holds: the conversation of one of their email cards (the thread key), else
// exactly one person whose own address it went to. Anything else (a supplier, a colleague, a newsletter) is never
// stored. A repeat (the same Gmail id) adds nothing. The first reply in a waiting or qualified card's conversation also
// becomes its first reply time (the same rule as the reply read, recordReplyRead).
// A FORWARD IS NEVER "WE REPLIED" (patch 222, HIS RULE 08.12.2026). edu@ passing the conversation on - "Fwd:" / "Pārsūt:"
// in the subject, or sent only to our own addresses (a colleague, the agent) - stays in the conversation, but it is not a
// reply: no first-reply time, no lead, no stage, no step. A forward to an agent in emailFilter.agents marks the person Sent
// to agent by itself (src/mailauto.js afterForwardToAgent). The agents' addresses come from Admissions.
// Audit 10.12.2026: a message that reaches the card's own contact is ALWAYS a reply, whatever its subject ("Fwd:" sent
// straight back to the student is an answer). The subject prefixes are exact words, so "Пересдача:" is not a forward.
const FORWARD_SUBJECT = /^\s*(fwd|fw|wg|tr|pārsūtīts|pārsūt|pars|пересл|перес)\s*:/i;
export function isForward({ subject, to, contact = null }) {
  const list = (to || []).filter(Boolean).map((a) => String(a).trim().toLowerCase());
  const c = contact ? String(contact).trim().toLowerCase() : null;
  if (c && list.includes(c)) return false;
  if (FORWARD_SUBJECT.test(String(subject || ''))) return true;
  return list.length > 0 && list.every((a) => isOwnAddress(a));
}
export function agentFor(addresses, cfg = CFG.emailFilter && CFG.emailFilter.agents) {
  const list = (Array.isArray(cfg) ? cfg : []).filter((a) => a && a.address);
  const to = (addresses || []).map((a) => String(a).trim().toLowerCase());
  return list.find((a) => to.includes(String(a.address).trim().toLowerCase())) || null;
}
export async function recordSentMail(db, m, { at = nowIso() } = {}) {
  if (!m || !m.id || !m.sentAt) return { stored: false, why: 'unusable' };
  const have = await db.prepare('SELECT id FROM mail_sent WHERE external_id = ?').get(String(m.id));
  if (have) return { stored: false, repeat: true };
  const to = (m.to || []).filter((a) => !isOwnAddress(a));
  let row = null;
  if (m.threadId) {
    const rows = await db.prepare(`SELECT id, state, received_at, person_id, first_reply_at, contact_email FROM inbound
      WHERE channel IN ('gmail', 'email') AND thread_key = ? ORDER BY id DESC`).all(String(m.threadId));
    const theirs = rows.filter((r) => !isOwnAddress(r.contact_email));
    row = theirs.find((r) => REPLY_STATES.includes(r.state)) || theirs[0] || null;
  }
  let personId = row && row.person_id ? row.person_id : null;
  let toEmail = row && row.contact_email && to.includes(String(row.contact_email).toLowerCase()) ? String(row.contact_email).toLowerCase() : null;
  if (!personId) {
    const hits = [];
    for (const a of to) {
      const p = await db.prepare(`SELECT id FROM ${REAL_PEOPLE} pe WHERE LOWER(pe.email) = ?`).all(a);
      for (const x of p) if (!hits.some((h) => h.id === x.id)) hits.push({ id: x.id, email: a });
    }
    if (hits.length === 1) { personId = hits[0].id; toEmail = toEmail || hits[0].email; }
  }
  if (!row && !personId) return { stored: false, why: 'not somebody Intake holds' };
  await db.prepare(`INSERT INTO mail_sent (external_id, thread_key, sent_at, from_name, to_email, subject, body, attachments, person_id, inbound_id, stored_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(String(m.id), m.threadId || null, m.sentAt, m.fromName || null, toEmail || to[0] || null,
    m.subject ? String(m.subject).slice(0, 500) : null, m.body || null, JSON.stringify(m.attachments || []), personId, row ? Number(row.id) : null, at);
  if (isForward({ subject: m.subject, to: m.to, contact: toEmail })) {
    const agent = agentFor(m.to);
    const fw = agent ? await automation('forward to the agent', () => afterForwardToAgent(db, { inboundId: row ? Number(row.id) : null, personId, sentAt: m.sentAt, agent })) : null;
    return { stored: true, forward: true, agent: agent ? agent.name || 'agent' : null,
      personId: (fw && fw.personId) || personId, inboundId: row ? Number(row.id) : null };
  }
  if (row && !row.first_reply_at && REPLY_STATES.includes(row.state) && Date.parse(m.sentAt) > Date.parse(row.received_at)) {
    await recordReplyRead(db, { id: row.id, sentAt: m.sentAt, checkedAt: at, personId: row.person_id });
  }
  // our reply processes the card and moves the stage (email automation 1, 2, 4)
  const auto = await automation('sent mail', () => afterOurReply(db, { inboundId: row ? Number(row.id) : null, personId, sentAt: m.sentAt }));
  return { stored: true, personId: (auto && auto.personId) || personId, inboundId: row ? Number(row.id) : null };
}

// A PERSON'S OWN MAILBOX (20.11.2026, the update popup's Allow; src/staffmail.js). One message from it is kept only when it
// is with exactly one student Intake holds: sent to them (out) or from them (in), by their own address. Anything else
// (colleagues, suppliers, private mail) is never stored. `name` is the mailbox owner's name, shown on what they sent.
export async function recordMailbox(db, m, { mailbox, name = null, at = nowIso() } = {}) {
  if (!m || !m.id || !m.sentAt || !mailbox) return { stored: false, why: 'unusable' };
  const key = String(mailbox).toLowerCase() + ':' + String(m.id);   // Gmail ids are per mailbox
  if (await db.prepare('SELECT id FROM mail_sent WHERE external_id = ?').get(key)) return { stored: false, repeat: true };
  const dir = m.mine === 'in' ? 'in' : 'out';
  const addrs = (dir === 'out' ? (m.to || []) : [m.from]).filter((a) => a && !isOwnAddress(a)).map((a) => String(a).toLowerCase());
  const hits = [];
  for (const a of addrs) {
    for (const x of await db.prepare(`SELECT id FROM ${REAL_PEOPLE} pe WHERE LOWER(pe.email) = ?`).all(a)) {
      if (!hits.some((h) => h.id === x.id)) hits.push({ id: x.id, email: a });
    }
  }
  if (hits.length !== 1) return { stored: false, why: hits.length ? 'more than one person' : 'not somebody Intake holds' };
  await db.prepare(`INSERT INTO mail_sent (external_id, thread_key, sent_at, from_name, to_email, subject, body, attachments, person_id, inbound_id, stored_at, mailbox, direction)
    VALUES (?,?,?,?,?,?,?,?,?,NULL,?,?,?)`).run(key, m.threadId ? String(mailbox).toLowerCase() + ':' + m.threadId : null, m.sentAt,
    dir === 'out' ? (name || m.fromName || null) : null, hits[0].email, m.subject ? String(m.subject).slice(0, 500) : null, m.body || null,
    JSON.stringify(m.attachments || []), hits[0].id, at, String(mailbox).toLowerCase(), dir);
  // a colleague's own mailbox counts like edu@ (email automation 2): their reply -> Contacted, the student's answer -> Follow-up
  if (dir === 'out') await automation('own mailbox reply', () => afterOurReply(db, { personId: hits[0].id, sentAt: m.sentAt }));
  else await automation('own mailbox answer', () => afterTheirAnswer(db, { personId: hits[0].id, at: m.sentAt, body: m.body }));
  return { stored: true, personId: hits[0].id, direction: dir };
}

// One person's email conversation, both sides, newest first (the Email conversation box, pick B): what they wrote on
// their email cards (the same rows as messagesFor) and what edu@ sent to them (mail_sent, by person or by one of their
// cards). Each message: { id, dir: 'in' | 'out', at, who, subject, thread, body, bodyClean }. A text emptied by the
// retention is left out.
export async function conversationFor(db, personId) {
  const p = await db.prepare('SELECT id, name FROM people WHERE id = ?').get(personId);
  if (!p) return [];
  const rows = await db.prepare(`SELECT id, channel, received_at, body, thread_key, contact_name FROM inbound
    WHERE person_id = ? AND channel IN ('gmail', 'email')`).all(personId);
  const out = [];
  for (const r of rows) {
    const lines = await db.prepare("SELECT id, received_at, body FROM inbound_line WHERE inbound_id = ? AND kind <> 'reply' ORDER BY seq").all(r.id);
    const parts = lines.length ? lines.map((l) => ({ key: 'in-line-' + l.id, at: l.received_at, body: l.body }))
      : [{ key: 'in-msg-' + r.id, at: r.received_at, body: r.body }];
    for (const x of parts) {
      if (!String(x.body || '').trim()) continue;
      out.push({ id: x.key, dir: 'in', at: x.at, who: r.contact_name || p.name, subject: null, thread: r.thread_key || null,
        body: x.body, bodyClean: emailBodyFor(r.channel, x.body) });
    }
  }
  const ids = rows.map((r) => Number(r.id));
  const sent = await db.prepare(`SELECT id, sent_at, from_name, subject, thread_key, body, direction, mailbox FROM mail_sent
    WHERE (person_id = ?${ids.length ? ` OR inbound_id IN (${ids.map(() => '?').join(',')})` : ''}) AND body IS NOT NULL`).all(personId, ...ids);
  for (const s of sent) {
    // a person's own mailbox (the update popup's Allow): theirs from it are 'in', ours 'out', named by the mailbox's owner
    const dir = s.direction === 'in' ? 'in' : 'out';
    out.push({ id: 'mail-' + s.id, dir, at: s.sent_at, who: dir === 'in' ? p.name : (s.from_name || (s.mailbox || 'edu@')),
      subject: s.subject || null, thread: s.thread_key || null, body: s.body, bodyClean: emailBodyFor('gmail', s.body) });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

// The update popup's "Show me" (patch 157): the student whose email conversation moved last (an email from them on one of
// their cards, or one we sent them), a real person only; null when nobody has one yet.
export async function latestConversationPerson(db) {
  const a = await db.prepare(`SELECT ms.person_id AS id, ms.sent_at AS at FROM mail_sent ms JOIN ${REAL_PEOPLE} pe ON pe.id = ms.person_id
    WHERE ms.body IS NOT NULL ORDER BY ms.sent_at DESC LIMIT 1`).get();
  const b = await db.prepare(`SELECT i.person_id AS id, i.received_at AS at FROM inbound i JOIN ${REAL_PEOPLE} pe ON pe.id = i.person_id
    WHERE i.channel IN ('gmail', 'email') AND i.body IS NOT NULL ORDER BY i.received_at DESC LIMIT 1`).get();
  const best = [a, b].filter(Boolean).sort((x, y) => String(y.at).localeCompare(String(x.at)))[0];
  return best ? { id: best.id } : null;
}

// Who answered an email card: the From name on the first sent message of its conversation, else edu@ (pick b, 20.11.2026)
async function answeredBy(db, inboundId) {
  const s = await db.prepare('SELECT from_name FROM mail_sent WHERE inbound_id = ? ORDER BY sent_at LIMIT 1').get(inboundId);
  return (s && s.from_name) || 'edu@';
}

export async function dropLineBodies(db, inboundId, at) {
  await db.prepare(`UPDATE inbound_line SET body = NULL, body_deleted_at = ?
    WHERE inbound_id = ? AND body IS NOT NULL`).run(at, inboundId);
}

export async function confirmedBySystem(db, id, { personId, by, at = nowIso() }) {
  await db.prepare(`UPDATE inbound SET state = 'qualified', qualification = 'lead', person_id = ?,
    processed_by = ?, processed_at = ?, archive_reason = NULL, archive_note = NULL, body = NULL,
    body_deleted_at = ? WHERE id = ?`).run(personId, by, at, at, id);
  await dropLineBodies(db, id, at);
}

// SET ASIDE, ONE OF FOUR REASONS (the owner, 14.10.2026: seven reasons were too many, and "we need some history with
// people in our app"): Not a prospective student, Supplier or vendor, Internal, Spam (config intake.archiveReasons), the
// same on every card of every channel. Picking the reason is the one action: no free text, no Other. Supplier or vendor,
// Internal and Spam also MARK the card's number and address (markContact below). Every set-aside keeps its date, who and
// reason, on the row and in inbound_history. Rows set aside before keep the reason they were given. `note` is for the
// code's own callers (a mark says why it set a card aside); nobody types one.
const REASONS = () => CFG.intake.archiveReasons || [];
export async function archive(db, id, { reason, note, by, at = nowIso() } = {}) {
  const item = await db.prepare('SELECT * FROM inbound WHERE id = ?').get(id);
  if (!item) return { error: 'not found' };
  if (item.state !== 'new') return { error: 'this item has already been dealt with' };
  if (!by) return { error: 'who is setting this aside?' };
  if (!reason || !REASONS().includes(reason)) return { error: 'pick why: ' + REASONS().join(', '), reasons: REASONS() };
  await setAsideRow(db, id, { reason, note, by, at });
  const marked = MARKS.includes(reason) ? await markContact(db, item, { mark: reason, by, at }) : null;
  // archived is not deleted: the row, the contact and the reason stay searchable
  return { ok: true, id, reason, bodyDeleted: false, ...(marked ? { marked: marked.marked, setAside: marked.setAside } : {}) };
}

// The text STAYS (the owner, 07.10.2026, asked "Set aside: keep the message text?": "Keep the text"): set aside by a person
// is kept like a filtered message, until the 13-month retention takes it, so Bring back returns it whole.
async function setAsideRow(db, id, { reason, note, by, at }) {
  await db.prepare(`UPDATE inbound SET state = 'archived', archive_reason = ?, archive_note = ?,
    processed_by = ?, processed_at = ? WHERE id = ? AND state = 'new'`)
    .run(reason, note || null, by, at, id);
  await db.prepare(`INSERT INTO inbound_history (inbound_id, action, at, actor, reason, note)
    VALUES (?, 'set_aside', ?, ?, ?, ?)`).run(id, at, by, reason, note || null);
}

// ------------------------------------------------------------------ marks --
// A MARK (14.10.2026): Supplier or vendor, Internal or Spam on the card's phone number and email address, kept until
// somebody changes it. From then on that number or address never pops up and never reaches the Inbox (receive() sets
// it aside, src/callpop.js never pops it), and every card of it still waiting leaves the Inbox now, set aside with the
// mark as its reason, logged. Set by Set aside with one of those three, or by the Mark control where a set-aside card is
// listed and on a card that came back. Every user may, the same as Set aside.
export async function setMark(db, id, { mark, by, at = nowIso() } = {}) {
  const item = await db.prepare('SELECT * FROM inbound WHERE id = ?').get(id);
  if (!item) return { error: 'not found' };
  if (!by) return { error: 'who is marking this?' };
  if (!MARKS.includes(mark)) return { error: 'a mark is one of: ' + MARKS.join(', '), marks: MARKS };
  const r = await markContact(db, item, { mark, by, at });
  if (r.error) return r;
  return { ok: true, id, mark, ...r };
}

async function markContact(db, item, { mark, by, at }) {
  const keys = contactKeys({ phone: item.contact_phone, email: item.contact_email });
  if (!keys.length) return { error: 'there is no phone number or email address to mark' };
  for (const k of keys) await putMark(db, k, { mark, by, at, inboundId: item.id });
  await db.prepare(`INSERT INTO inbound_history (inbound_id, action, at, actor, reason, note)
    VALUES (?, 'marked', ?, ?, ?, ?)`).run(item.id, at, by, mark, keys.map((k) => k.split(':')[0]).join(', '));
  // a marked number or address never waits in the Inbox: its waiting cards are set aside with the mark, each logged
  const waiting = (await db.prepare(`SELECT id, contact_phone, contact_email FROM inbound WHERE state = 'new'`).all())
    .filter((r) => contactKeys({ phone: r.contact_phone, email: r.contact_email }).some((k) => keys.includes(k)));
  const setAside = [];
  for (const w of waiting) {
    await setAsideRow(db, w.id, { reason: mark, note: `marked "${mark}"`, by, at });
    setAside.push(Number(w.id));
  }
  return { marked: keys.map((k) => k.split(':')[0]), setAside };
}

// Remove mark: the number or address is ordinary again. Its set-aside cards stay where they are (Bring back is for
// those); the next contact reaches the Inbox. Also ends a number's old-style mark (set aside as Spam before 14.10).
export async function removeMark(db, id, { by, at = nowIso() } = {}) {
  const item = await db.prepare('SELECT * FROM inbound WHERE id = ?').get(id);
  if (!item) return { error: 'not found' };
  if (!by) return { error: 'who is removing this mark?' };
  const was = await markFor(db, { phone: item.contact_phone, email: item.contact_email });
  if (!was) return { ok: true, id, already: true };
  const keys = contactKeys({ phone: item.contact_phone, email: item.contact_email });
  for (const k of keys) await putMark(db, k, { mark: null, by, at, inboundId: id });
  await db.prepare(`INSERT INTO inbound_history (inbound_id, action, at, actor, reason, note)
    VALUES (?, 'unmarked', ?, ?, ?, ?)`).run(id, at, by, was.mark, keys.map((k) => k.split(':')[0]).join(', '));
  return { ok: true, id, removed: was.mark };
}

async function putMark(db, key, { mark, by, at, inboundId }) {
  await db.prepare(`INSERT INTO contact_marks (contact_key, mark, set_by, set_at, inbound_id) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (contact_key) DO UPDATE SET mark = excluded.mark, set_by = excluded.set_by, set_at = excluded.set_at,
    inbound_id = excluded.inbound_id`).run(key, mark, by, at, inboundId);
}

// ------------------------------------------------------------ call notes --
// "WHAT WAS IT ABOUT?" (14.10.2026): one line, typed after an answered call by whoever answered, saved on that call
// (pbx_calls). It shows under the call line on the phone card, goes onto the person's History with Make a lead, and on
// a known person's call it is added on their History's call entry. Plain text, one line, CALL_NOTE_MAX characters;
// every screen escapes it. An empty line clears it.
export const CALL_NOTE_MAX = 200;
// A known person's call is logged on their History by storeCall at the call's own time; that entry carries the call
// ({ id, answered, note }) so the same line can be read and added there.
export async function withCallNotes(db, personId, events) {
  const calls = await db.prepare('SELECT uniqueid, called_at, picked_up, note, note_by, called_back_at, called_back_by FROM pbx_calls WHERE person_id = ?').all(personId);
  if (!calls.length) return events;
  for (const e of events) {
    if (e.kind !== 'call' || e.origin !== 'automatic') continue;
    const c = calls.find((x) => x.called_at === e.occurred_at);
    if (c) e.call = { id: c.uniqueid, answered: Boolean(Number(c.picked_up)), note: c.note || null, noteBy: c.note_by || null,
      calledBackAt: c.called_back_at || null, calledBackBy: c.called_back_by || null };
  }
  return events;
}
export const CALL_NOTE_SUBJECT = 'What the call was about';
// CALLED BACK (20.11.2026, his pick "Add 'Called back' button"): a missed call, one click on its Inbox card or on the person's
// call line, records who called back and when. It is what ends "overdue" on the phone metrics, besides handling the card.
// Once only: a second click keeps the first (the first call-back is the one that counts). Never on an answered call.
export async function setCalledBack(db, callId, { by, at = nowIso() } = {}) {
  const call = await db.prepare('SELECT uniqueid, picked_up, called_back_at, called_back_by FROM pbx_calls WHERE uniqueid = ?').get(String(callId || ''));
  if (!call) return { error: 'not found' };
  if (!by) return { error: 'who called back?' };
  if (Number(call.picked_up)) return { error: 'this call was answered' };
  if (call.called_back_at) return { ok: true, id: call.uniqueid, calledBackAt: call.called_back_at, calledBackBy: call.called_back_by, already: true };
  await db.prepare('UPDATE pbx_calls SET called_back_at = ?, called_back_by = ? WHERE uniqueid = ? AND called_back_at IS NULL').run(at, by, call.uniqueid);
  return { ok: true, id: call.uniqueid, calledBackAt: at, calledBackBy: by };
}
export async function setCallNote(db, callId, { note, by, at = nowIso() } = {}) {
  const call = await db.prepare('SELECT uniqueid, picked_up FROM pbx_calls WHERE uniqueid = ?').get(String(callId || ''));
  if (!call) return { error: 'not found' };
  if (!by) return { error: 'who is writing this?' };
  if (!Number(call.picked_up)) return { error: 'only an answered call has something to say' };
  const text = String(note ?? '').replace(/\s+/g, ' ').trim();
  if (text.length > CALL_NOTE_MAX) return { error: `one line, at most ${CALL_NOTE_MAX} characters` };
  await db.prepare('UPDATE pbx_calls SET note = ?, note_by = ?, note_at = ? WHERE uniqueid = ?')
    .run(text || null, text ? by : null, text ? at : null, call.uniqueid);
  return { ok: true, id: call.uniqueid, note: text || null };
}

// ------------------------------------------------------------ bring back --
// "Set aside: a way back" (the owner, 07.10.2026, on the finish line). A message a person set aside, or a rule
// filtered (a filter mistake is the likeliest case), returns to the Inbox as new, in its arrival-day column: the
// arrival time is never touched. Every user may, the same as Set aside. Logged in inbound_history with who, when and
// what the set-aside had said. Nothing is deleted. Since 07.10.2026 Set aside keeps the text, so it comes back whole;
// only messages set aside BEFORE that lost their text, and those return with name and channel (textKept:false).
// Nothing is recovered or invented.
// Asking again for a message already back is harmless: it says so and writes nothing.
export async function bringBack(db, id, { by, at = nowIso() } = {}) {
  const item = await db.prepare('SELECT * FROM inbound WHERE id = ?').get(id);
  if (!item) return { error: 'not found' };
  if (!by) return { error: 'who is bringing this back?' };
  if (item.state === 'new') return { ok: true, id, already: true };
  if (item.state !== 'archived' && item.state !== 'filtered') return { error: 'only a message set aside can come back' };
  let body = item.body;
  if (!body) {
    const lines = await db.prepare(`SELECT body FROM inbound_line WHERE inbound_id = ? AND body IS NOT NULL
      ORDER BY seq`).all(id);
    body = lines.map((l) => l.body).join('\n') || null;
  }
  await db.transaction(async (tx) => {
    await tx.prepare(`INSERT INTO inbound_history (inbound_id, action, at, actor, from_state, reason, note, earlier_actor, earlier_at)
      VALUES (?, 'brought_back', ?, ?, ?, ?, ?, ?, ?)`).run(id, at, by, item.state, item.archive_reason, item.archive_note,
      item.processed_by, item.processed_at);
    await tx.prepare(`UPDATE inbound SET state = 'new', archive_reason = NULL, archive_note = NULL, processed_by = NULL,
      processed_at = NULL, body = ?, body_deleted_at = ? WHERE id = ? AND state = ?`)
      .run(body, body ? null : item.body_deleted_at, id, item.state);
  });
  // A card set aside as Supplier or vendor, Internal or Spam marked its number and address (14.10.2026): bringing THAT
  // card back undoes the mark it made too (a wrong pick), logged. A mark set from another card stays.
  let unmarked = null;
  if (MARKS.includes(item.archive_reason)) {
    const keys = contactKeys({ phone: item.contact_phone, email: item.contact_email });
    const made = [];
    for (const k of keys) {
      const m = await db.prepare('SELECT mark FROM contact_marks WHERE contact_key = ? AND inbound_id = ? AND mark = ?').get(k, id, item.archive_reason);
      if (m) { await putMark(db, k, { mark: null, by, at, inboundId: id }); made.push(k.split(':')[0]); }
    }
    if (made.length) {
      unmarked = item.archive_reason;
      await db.prepare(`INSERT INTO inbound_history (inbound_id, action, at, actor, reason, note)
        VALUES (?, 'unmarked', ?, ?, ?, ?)`).run(id, at, by, unmarked, made.join(', '));
    }
  }
  return { ok: true, id, from: item.state, textKept: Boolean(body), ...(unmarked ? { unmarked } : {}) };
}

export async function inboundHistory(db, id) {
  return db.prepare('SELECT * FROM inbound_history WHERE inbound_id = ? ORDER BY id').all(id);
}

// ------------------------------------------------------------- the funnel --
// Counted from what actually happened. Nothing is modelled or estimated.
export async function funnel(db, now = nowIso()) {
  const n = async (sql, ...a) => (await db.prepare(sql).get(...a)).n;
  // A CONTACT is somebody from outside (the owner's rule 05.11.2026: no staff or test record in any figure). An item set
  // aside as Internal, Spam or Supplier or vendor (MARKS, the same three that mark a number or an address) is not one;
  // "Not a prospective student" is a real person who wrote or called, and stays a contact.
  const CONTACT = `state != 'filtered' AND NOT (state = 'archived' AND COALESCE(archive_reason, '') IN (${MARKS.map(() => '?').join(',')}))`;
  const stages = CFG.stages.map((s) => s.id);
  const terminal = CFG.terminalStages || [];

  // Promise.all, not just async: a .map with an async callback returns an array
  // of PROMISES. Nothing would throw - the funnel would simply have carried
  // unresolved objects into the report.
  const byStage = await Promise.all(stages.map(async (id) => ({
    stage: id,
    people: await n(`SELECT COUNT(*) n FROM ${REAL_PEOPLE} people WHERE status = ?`, id),
    stuck: await n(`SELECT COUNT(*) n FROM ${REAL_PEOPLE} pe WHERE pe.status = ?
      AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.person_id = pe.id AND t.done_at IS NULL)
      AND pe.status NOT IN (${terminal.map(() => '?').join(',') || "''"})`, id, ...terminal),
  })));

  const steps = [
    { step: 'Contacted us', count: await n(`SELECT COUNT(*) n FROM inbound WHERE ${CONTACT}`, ...MARKS),
      go: '#/car' },
    { step: 'Waiting to be looked at', count: await n("SELECT COUNT(*) n FROM inbound WHERE state = 'new'"),
      go: '#/car' },
    { step: 'Became a lead', count: await n(`SELECT COUNT(*) n FROM ${REAL_PEOPLE} people WHERE qualification = 'lead'`),
      go: '#/people?q=&qual=lead' },
    { step: 'Application', count: await n(`SELECT COUNT(*) n FROM ${REAL_PEOPLE} people WHERE status = ?`, CFG.stageRoles.application),
      go: '#/people' },
    { step: 'Admitted', count: await n(`SELECT COUNT(*) n FROM ${REAL_PEOPLE} people WHERE status = ?`, CFG.stageRoles.admitted),
      go: '#/people' },
    { step: 'Handed to SIS', count: await n(`SELECT COUNT(*) n FROM ${REAL_PEOPLE} people WHERE sis_handoff_at IS NOT NULL`),
      go: '#/people' },
  ];

  const byChannel = await db.prepare(`SELECT channel,
      SUM(CASE WHEN ${CONTACT} THEN 1 ELSE 0 END) contacts,
      SUM(CASE WHEN qualification = 'lead' THEN 1 ELSE 0 END) leads,
      SUM(CASE WHEN state = 'new' THEN 1 ELSE 0 END) waiting
    FROM inbound GROUP BY channel
    HAVING SUM(CASE WHEN ${CONTACT} THEN 1 ELSE 0 END) > 0 ORDER BY contacts DESC`).all(...MARKS, ...MARKS);

  const dropOut = await db.prepare(`SELECT closed_reason reason, COUNT(*) n FROM ${REAL_PEOPLE} people
    WHERE status = ? AND closed_reason IS NOT NULL GROUP BY closed_reason ORDER BY n DESC`)
    .all(CFG.stageRoles.closed);
  const filtered = await n("SELECT COUNT(*) n FROM inbound WHERE state = 'filtered'");

  const active = byStage.filter((s) => !terminal.includes(s.stage));
  const biggest = active.slice().sort((a, b) => b.people - a.people)[0] || null;
  const mostStuck = active.slice().sort((a, b) => b.stuck - a.stuck)[0] || null;

  return {
    steps, byStage, byChannel, dropOut, filtered,
    biggestAccumulation: biggest && biggest.people ? biggest : null,
    mostStuck: mostStuck && mostStuck.stuck ? mostStuck : null,
    agedInbound: await agedCount(db, now),
    overdueActions: await n(`SELECT COUNT(*) n FROM tasks t JOIN ${REAL_PEOPLE} pe ON pe.id = t.person_id WHERE t.done_at IS NULL AND t.due_at < ?
      AND NOT ${SIS_DRAFT_SQL}`, now),   // a draft in the SIS is never overdue (26.10.2026)
    noNextAction: await n(`SELECT COUNT(*) n FROM ${REAL_PEOPLE} pe
      WHERE pe.status NOT IN (${terminal.map(() => '?').join(',') || "''"}) AND NOT ${SIS_HOLDS_SQL} AND NOT ${AGENT_HOLDS_SQL} AND NOT ${SIS_DRAFT_SQL}
      AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.person_id = pe.id AND t.done_at IS NULL)`, ...terminal),
    honesty: 'Every number here is a count of rows that exist. Nothing is modelled, estimated or projected.',
  };
}

// ------------------------------------------------------------ open day ----
// C4 (Session C HANDOVER, fixed 30.09.2026). The booking tool sends a booking and, later, for the
// SAME booking_ref, whether the person came. That second message used to be dropped as a repeat.
// Now: a booking linked to a person is a registration on the Open Day list (the table the hand tick
// uses), and attendance from the tool updates it exactly as the hand tick does. Attendance that
// arrives before anybody linked the booking is kept on the New Leads item and applied at the link.
const CAME = new Set(['true', '1', 'yes', 'came', 'attended', 'jā', 'ja']);
const NOT_CAME = new Set(['false', '0', 'no', 'no_show', 'did_not_come', 'nē', 'ne']);
export function attendanceOf(v) {
  if (v === true) return 1;
  if (v === false) return 0;
  const t = String(v ?? '').trim().toLowerCase();
  if (CAME.has(t)) return 1;
  if (NOT_CAME.has(t)) return 0;
  return null;                                   // unreadable: ignored, never guessed
}

const lastField = async (db, inboundId, field) => {
  const r = await db.prepare(`SELECT value FROM field_values WHERE inbound_id = ? AND field = ?
    ORDER BY id DESC LIMIT 1`).get(inboundId, field);
  return r ? r.value : null;
};

/** What one Open Day delivery says, stored on its New Leads item. Returns true when attendance is
 *  new or changed. The slot is kept too, for the registration. */
export async function stampOpenDay(db, inboundId, { slot, attended, at = nowIso() }) {
  if (slot && !(await lastField(db, inboundId, 'open_day_slot'))) {
    await db.prepare(`INSERT INTO field_values (person_id, inbound_id, field, value, provenance, recorded_at, recorded_by)
      VALUES (NULL, ?, 'open_day_slot', ?, 'provider', ?, 'machine')`).run(inboundId, String(slot), at);
  }
  const a = attendanceOf(attended);
  if (a === null) return false;
  if ((await lastField(db, inboundId, 'attended')) === String(a)) return false;
  await db.prepare(`INSERT INTO field_values (person_id, inbound_id, field, value, provenance, recorded_at, recorded_by)
    VALUES (NULL, ?, 'attended', ?, 'provider', ?, 'machine')`).run(inboundId, String(a), at);
  return true;
}

/** Puts a linked Open Day booking on the Open Day list and applies the attendance the tool sent. */
export async function registerOpenDay(db, inboundId, { at = nowIso() } = {}) {
  const item = await db.prepare('SELECT * FROM inbound WHERE id = ?').get(inboundId);
  if (!item || item.channel !== 'open_day' || !item.person_id || !item.thread_key) return null;
  const dayId = item.thread_key;                 // the tool's event_id
  // The day itself: the tool's id is its name until somebody names it. The date is not known
  // from a booking, so it is left empty rather than guessed.
  await db.prepare(`INSERT INTO open_days (id, title, held_on, place) VALUES (?, ?, '', NULL)
    ON CONFLICT (id) DO NOTHING`).run(dayId, dayId);
  let reg = await db.prepare('SELECT * FROM registrations WHERE open_day_id = ? AND person_id = ?')
    .get(dayId, item.person_id);
  if (!reg) {
    await db.prepare('INSERT INTO registrations (open_day_id, person_id, slot, attended) VALUES (?,?,?,NULL)')
      .run(dayId, item.person_id, await lastField(db, inboundId, 'open_day_slot'));
    reg = await db.prepare('SELECT * FROM registrations WHERE open_day_id = ? AND person_id = ?').get(dayId, item.person_id);
  }
  const sent = await lastField(db, inboundId, 'attended');
  if (sent === null || String(reg.attended) === sent) return reg;
  const came = sent === '1';
  await db.prepare('UPDATE registrations SET attended = ? WHERE id = ?').run(came ? 1 : 0, reg.id);
  await logEvent(db, { personId: item.person_id, kind: 'note', channel: 'event', direction: 'note', at,
    origin: AUTOMATIC, actor: 'Open Day', subject: came ? 'Attended the visit' : 'Did not attend',
    body: 'sent by the Open Day booking tool' });
  const open = await db.prepare(`SELECT COUNT(*) n FROM tasks WHERE person_id = ? AND label = 'Follow up after the visit'`)
    .get(item.person_id);
  if (came && !Number(open.n)) {
    await db.prepare('INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES (?,?,?,?,?)')
      .run(item.person_id, 'Follow up after the visit', new Date(Date.parse(at) + 2 * 86400000).toISOString(), 'Admissions', at);
  }
  return reg;
}

// ------------------------------------------------------------ SIS handoff --
export async function handoffToSis(db, personId, by) {
  const p = await db.prepare('SELECT * FROM people WHERE id = ?').get(personId);
  if (!p) return { error: 'not found' };
  if (p.status !== CFG.stageRoles.admitted) {
    return { error: `only an ${CFG.stageRoles.admitted} person is handed to the SIS` };
  }
  if (p.sis_handoff_at) return { error: 'already handed over', at: p.sis_handoff_at };
  const at = nowIso();
  await db.prepare('UPDATE people SET sis_handoff_at = ? WHERE id = ?').run(at, personId);
  await logEvent(db, { personId, kind: 'status', direction: 'note', at, origin: MANUAL, actor: by,
    subject: 'Handed over to the SIS',
    body: 'The Intake admissions journey ends here. The record stays for reporting.',
    field: 'sis_handoff_at', oldValue: null, newValue: at });
  return { ok: true, at };
}

export const CONFIG = CFG;

// ------------------------------------------------------------ the email filter --
// The edu@ filter (config.emailFilter, decided 01.10.2026 after the first real read). Returns the
// reason a message is set aside, or null for the Inbox. Kept, with the reason, never deleted.
export function emailFilterWhy(address, cfg = CFG.emailFilter) {
  if (!cfg || !address) return null;
  const [local, domain] = String(address).toLowerCase().split('@');
  if (!domain) return null;
  if ((cfg.internalDomains || []).includes(domain)) return `sent from our own address (@${domain})`;
  if (cfg.automaticSender && new RegExp(cfg.automaticSender, 'i').test(local)) return `an automatic sender (${local}@${domain})`;
  return null;
}

// THE EDU@ EMAIL RULE (the owner, 16.10.2026, after Ieva: "visi epasti nesaistīti ar admissions gan tur ir"). An email
// reaches the Inbox only when it has the Admissions label (Q91, decided in src/sync.js), comes from somebody already in
// Intake (their History), is a reply in a conversation already in the Inbox or already a lead (receive() below), or
// READS AS SOMEBODY WANTING TO STUDY - this function. Everything else is set aside like the other automatic filters:
// kept, with the reason, can be brought back.
// The reading is the app's own (src/extract.js signalsIn: a programme, study intent, education), plus the owner's
// never-hide words (config.emailFilter.studyRule.studyWords, English, Latvian, Russian): a message that mentions a
// programme, a course, studies, an application, admission, enrolment, a dormitory, tuition or documents for studying
// is never hidden. One exception, decided with it: a company or supplier email (a purchase order, an invoice, a course
// booking for a company's crew) is not Admissions, unless it also says admission, enrolment, studies, a dormitory or
// tuition. Returns { stay, why }: why is the reason for a set-aside, or what the reading found for one that stays.
const wordStart = (w) => new RegExp('(?:^|[^\\p{L}\\p{N}])' + String(w).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'u');
const firstWordIn = (text, words) => (words || []).find((w) => wordStart(w).test(text)) || null;
export function emailStudyRead(text, cfg = CFG.emailFilter && CFG.emailFilter.studyRule) {
  if (!cfg) return { stay: true, why: 'no email rule set' };
  let t = String(text || '').toLowerCase().replace(/ё/g, 'е');
  for (const p of cfg.ignorePhrases || []) t = t.split(String(p).toLowerCase()).join(' ');
  const sig = signalsIn(t);
  const word = firstWordIn(t, cfg.studyWords);
  const reads = Boolean(sig.programme || sig.study_intent || sig.education || word);
  const company = firstWordIn(t, cfg.companyWords);
  if (reads && (!company || firstWordIn(t, cfg.admissionWords))) {
    const found = sig.programmeValue ? `programme ${sig.programmeValue}` : word ? `"${word}"` : sig.education ? 'education background' : 'study intent';
    return { stay: true, why: `reads as wanting to study (${found})` };
  }
  if (company) return { stay: false, why: `${cfg.companyWhy} ("${company}")` };
  return { stay: false, why: cfg.notStudyingWhy };
}
// NEWSLETTER OR MASS MAIL (Admissions, 20.10.2026: a ShipSpeak newsletter, "PLEASE PASS THIS MESSAGE TO YOUR ENGLISH
// DEPARTMENT Dear Maritime Colleagues, ... an educational platform", reached the Inbox: it says "study", so the study
// reading kept it, and it had no unsubscribe line for the Q74 newsletter rule). Part of the edu@ email rule, so it is
// asked only where that rule is (never on Admissions-labelled mail, never on mail from somebody in Intake, never on a
// reply in a conversation we hold), and BEFORE the study reading: a mass mailing is set aside whatever it mentions.
// Two signs (config.emailFilter.massMail): the message's own list headers (lib/gmail.js listHeadersOf:
// List-Unsubscribe, List-Id, Precedence bulk/list/junk) - except a copy through one of our own groups, whose List-Id
// names our domain - or a phrase only a mass mailing uses (pass this message, unsubscribe, newsletter, a greeting to
// colleagues) in the sender's own new text, never in the quoted thread under it. Returns the reason, or null.
export function massMailWhy({ headers = null, text = '' } = {}, cfg = CFG.emailFilter && CFG.emailFilter.massMail, own = (CFG.emailFilter || {}).internalDomains) {
  if (!cfg) return null;
  const why = (found) => `${cfg.why} (${found})`;
  if (headers && cfg.headers !== false) {
    const listId = String(headers.id || '').toLowerCase();
    const ours = listId && (own || []).some((d) => listId.includes(String(d).toLowerCase()));
    if (!ours) {
      if (headers.unsubscribe) return why('List-Unsubscribe header');
      if (listId) return why('List-Id header');
      if (['bulk', 'list', 'junk'].includes(String(headers.precedence || ''))) return why(`Precedence: ${headers.precedence}`);
    }
  }
  // the sender's OWN new text (src/emailtext.js): a partner school's reply quoting "Dear colleagues" from further down
  // the thread, or a signature's "our newsletter", is not a mass mailing (checked read-only on production 20.10.2026)
  const t = cleanEmailBody(text, { subjectFirstLine: true }).toLowerCase().replace(/ё/g, 'е');
  const phrase = firstWordIn(t, cfg.phrases);
  if (phrase) return why(`"${phrase}"`);
  const greet = cfg.greeting ? new RegExp(cfg.greeting, 'imu').exec(t) : null;
  if (greet) return why(`"${greet[0].trim()}"`);
  return null;
}

// THE SENDER'S OWN NEW TEXT (the owner, 20.10.2026): the study reading reads what the sender newly wrote, the subject
// included (src/emailtext.js, the text the Inbox card shows), never the quoted thread under it or our own quoted
// signature. A PMLP forward kept itself in the Inbox through the word "course" in our signature's own link
// (novikontas.org/course-cancel), quoted under it (cards 1162 and 1395, read-only 20.10.2026).
export const emailNewText = (text) => emailShown(text, { subjectFirstLine: true });

// null when the email may reach the Inbox, else the reason it is set aside
export function emailStudyWhy(text, cfg) {
  const r = emailStudyRead(emailNewText(text), cfg);
  return r.stay ? null : r.why;
}

// AGENCY / AUTHORITY (the owner, 20.10.2026, after Ieva's PMLP cards): mail from a state agency or authority's domain
// (config.emailFilter.agencyDomains, pmlp.gov.lv first: invitations and residence permits for foreign students, written
// from many addresses, the officers' own included) is process mail, not a lead, whatever study words it carries. The
// domain or any of its subdomains. Part of the edu@ email rule, so the Admissions label and a known person still win.
// HIDDEN COPY = ASIDE (Ritvars 08.12.2026, "academy should have only prospective student talks in intake"; MASTER brief
// after inbound 8544 Белгидросила: a course offer To one outside address, edu@ and training@ only as hidden copies). An
// edu@ email where edu@ is in neither To nor Cc reached us as a hidden copy (Bcc) or through somebody else's list: it is
// set aside by the machine as Not a prospective student, never a lead, never late; Bring back works. Asked only inside
// the edu@ email rule, so a person already in Intake, a reply in a conversation we hold and labelled mail never meet it.
// `recipients` unknown (null: an older shape, a simulation) = no ruling.
export const HIDDEN_COPY_REASON = 'Not a prospective student';
export function hiddenCopyWhy(recipients, cfg = CFG.emailFilter && CFG.emailFilter.hiddenCopy) {
  if (!Array.isArray(recipients) || !cfg) return null;
  const ours = (cfg.addressedTo || []).map((a) => String(a).toLowerCase().trim()).filter(Boolean);
  if (!ours.length) return null;
  const to = recipients.map((a) => String(a).toLowerCase().trim());
  return ours.some((a) => to.includes(a)) ? null : cfg.why;
}
export const isHiddenCopyWhy = (why, cfg = CFG.emailFilter && CFG.emailFilter.hiddenCopy) => Boolean(cfg && why && why === cfg.why);
// ANOTHER DIVISION'S MAIL (patch 222, HIS RULE 08.12.2026 "training@ mail never Academy", his pick 10.12.2026): mail written
// To an address of another division (training@) with edu@ only in Cc is that division's, set aside here as "Not a
// prospective student" (Bring back stays, and edu@ answering a willing student still brings it back). edu@ (or info@) in
// To = ours, as before. No To line known (null) = no ruling.
export function otherDivisionWhy(toOnly, cfg = CFG.emailFilter && CFG.emailFilter.otherDivision, ours = CFG.emailFilter && CFG.emailFilter.hiddenCopy) {
  if (!Array.isArray(toOnly) || !cfg) return null;
  const to = toOnly.map((a) => String(a).toLowerCase().trim());
  const mine = ((ours && ours.addressedTo) || []).map((a) => String(a).toLowerCase().trim());
  if (mine.some((a) => to.includes(a))) return null;
  const theirs = (cfg.addresses || []).map((a) => String(a).toLowerCase().trim()).filter(Boolean);
  return theirs.some((a) => to.includes(a)) ? cfg.why : null;
}
export const isOtherDivisionWhy = (why, cfg = CFG.emailFilter && CFG.emailFilter.otherDivision) => Boolean(cfg && why && why === cfg.why);

export function agencyWhy(address, cfg = CFG.emailFilter) {
  const domain = String(address || '').toLowerCase().trim().split('@')[1] || '';
  if (!domain || !cfg) return null;
  const hit = (cfg.agencyDomains || []).map((d) => String(d).toLowerCase().trim()).find((d) => d && (domain === d || domain.endsWith('.' + d)));
  return hit ? `${cfg.agencyWhy || 'Agency / authority'} (${hit})` : null;
}

// THE EDU@ EMAIL RULE IN ONE PLACE (16.10.2026, widened 20.10.2026), asked only for unlabelled mail from nobody in Intake
// that is not a reply in a conversation we hold (receive() above): an agency or authority, a newsletter or mass mail,
// then the study reading over the sender's own new text. Returns the reason it is set aside, or null for the Inbox.
export function emailRuleWhy({ email = null, headers = null, text = '' } = {}) {
  return agencyWhy(email) || massMailWhy({ headers, text }) || emailStudyWhy(text);
}

// AN OUTSIDE PERSON WITH STUDY SIGNALS (patch 221, his pick 04.12.2026 "Fix it now"; 965 such edu@ mails were set aside
// 01.10-30.11, e.g. documents sent, an English test result). True when the sender is not one of our own domains, not Google
// (google.com, docs.google.com) and not an automatic sender, and the suggester finds study signals in the sender's OWN new
// text (never in our quoted reply below it): a programme, study intent, education background or a question (documents,
// tuition...). A start date or season word alone ("Autumn offer") is not enough. Then the study reading does not set the
// mail aside. Forward only: rows already set aside stay as they are.
const NOT_A_PERSON_DOMAINS = ['google.com', 'docs.google.com'];
const STRONG_STUDY_SIGNAL = /programme |study intent|education background| question/;
// a hidden copy (his pick 10.12.2026 "Study check first") needs more than a question: a sales offer that mentions prices
// reads as "a tuition question", so it needs a programme, study intent or education background
const HIDDEN_COPY_STUDY_SIGNAL = /programme |study intent|education background/;
export function studySignalsFromOutside(email, body, cfg = CFG.emailFilter, { hiddenCopy = false } = {}) {
  const address = String(email || '').toLowerCase().trim(), domain = address.split('@')[1] || '';
  if (!domain) return false;
  const why = extractFrom({ channel: 'gmail', text: emailNewText(String(body || '')) }).why;
  if (!/^found /.test(why) || !(hiddenCopy ? HIDDEN_COPY_STUDY_SIGNAL : STRONG_STUDY_SIGNAL).test(why)) return false;
  if (isOwnAddress(address)) return false;
  const own = ((cfg && cfg.internalDomains) || []).map((d) => String(d).toLowerCase());
  if ([...own, ...NOT_A_PERSON_DOMAINS].some((d) => domain === d || domain.endsWith('.' + d))) return false;
  if (emailFilterWhy(address, cfg)) return false;   // an automatic sender (no-reply, mailer-daemon...) is no person
  return true;
}
export const JOB_APPLICATION_WHY = 'A job application (CV), nothing about studying';
export function jobApplicationWhy(email, body, cfg = CFG.emailFilter) {
  const rx = cfg && cfg.jobApplication ? new RegExp(cfg.jobApplication, 'iu') : null;
  if (!rx || !rx.test(emailNewText(String(body || '')))) return null;
  return studySignalsFromOutside(email, body, cfg) ? null : JOB_APPLICATION_WHY;
}
/** The study reading's verdict, except that a plain "Not about studying" never sets aside an outside person whose own text
 *  shows study signals (patch 221). Its other verdicts (a company or supplier email...) stand as before. */
export function studyWhyFor(email, body) {
  const why = emailStudyWhy(body);
  return why === 'Not about studying' && studySignalsFromOutside(email, body) ? null : why;
}

// Q31 (05.10.2026): the same rule on every channel, plus what the TEXT says it is (a Google Chat
// "messaged you while you were away", a Google Forms "has new responses"). The owner, on the
// production Inbox: "collaguese should not be there!", and of noreply / Google Chat / Google Forms:
// "Yes, filter them". Set aside with the reason, kept, never deleted.
export function noiseWhy({ email, name, body } = {}, cfg = CFG.emailFilter) {
  const byAddress = emailFilterWhy(email, cfg);
  if (byAddress) return byAddress;
  const text = [name, String(body || '').slice(0, 600)].filter(Boolean).join('\n');
  for (const p of (cfg && cfg.textPatterns) || []) {
    if (p && p.match && new RegExp(p.match, 'i').test(text)) return p.why || 'matches a filter rule';
  }
  // Q74 RULE 3: a newsletter. Its unsubscribe link sits at the END, so the whole message is read for it.
  if (cfg && cfg.newsletter && new RegExp(cfg.newsletter, 'i').test(String(body || ''))) return 'a newsletter (has an unsubscribe link)';
  return null;
}

// The same rule over email items still waiting in the Inbox (the 40 of the first read). Only an item
// nobody has dealt with; the body stays (decision 1d). Returns how many were set aside.
// Q31: over EVERY channel's waiting rows (the phone has its own rule), and it says what it would move
// before it moves anything: apply:false, the default, writes nothing. On production only on the owner's yes.
export async function refilterOpen(db, { apply = false, at = nowIso() } = {}) {
  // a message a person brought back stays back: the rule already had its say on it
  const open = await db.prepare(`SELECT id, channel, contact_email, contact_name, body FROM inbound i
    WHERE state = 'new' AND channel <> 'phone'
      AND NOT EXISTS (SELECT 1 FROM inbound_history h WHERE h.inbound_id = i.id AND h.action = 'brought_back')
    ORDER BY id`).all();
  const byReason = {};
  let n = 0;
  for (const r of open) {
    const why = noiseWhy({ email: r.contact_email, name: r.contact_name, body: r.body });
    if (!why) continue;
    const key = why.replace(/\s*\([^)]*\)$/, '');
    byReason[key] = (byReason[key] || 0) + 1;
    n++;
    if (apply) {
      await db.prepare(`UPDATE inbound SET state = 'filtered', archive_reason = 'Filtered automatically',
        archive_note = ?, processed_by = 'machine', processed_at = ? WHERE id = ? AND state = 'new'`).run(why, at, r.id);
    }
  }
  return { applied: Boolean(apply), checked: open.length, wouldMove: n, moved: apply ? n : 0, left: open.length - n, byReason };
}

export async function refilterOpenEmail(db, { at = nowIso() } = {}) {
  const open = await db.prepare("SELECT id, contact_email FROM inbound WHERE channel = 'gmail' AND state = 'new'").all();
  let moved = 0;
  for (const r of open) {
    const why = emailFilterWhy(r.contact_email);
    if (!why) continue;
    await db.prepare(`UPDATE inbound SET state = 'filtered', archive_reason = 'Filtered automatically',
      archive_note = ?, processed_by = 'machine', processed_at = ? WHERE id = ? AND state = 'new'`).run(why, at, r.id);
    moved++;
  }
  return { checked: open.length, setAside: moved, left: open.length - moved };
}

// THE EDU@ EMAIL RULE OVER THE EMAIL CARDS ALREADY WAITING (a one-off, the owner 16.10.2026). Admins only (the route in
// src/server.js). apply:false, the default, is the PREVIEW: counts and card numbers (no names, no addresses), nothing
// changes. apply:true sets aside what the preview listed, the way the automatic filter does (Filtered automatically,
// the reason as the note), each one logged in inbound_history with the admin as actor; nothing is deleted and Bring
// back works. A card STAYS when: a person brought it back before (they already decided), it carries the Admissions
// label (`labelled`: the Gmail message ids that have it, read from edu@ by the route; null = not read, and then apply
// refuses, because a labelled card must never be set aside on a guess), it is from somebody in Intake, it has no text
// to read, or its text reads as somebody wanting to study (emailStudyRead).
// A WAITING CARD SET ASIDE BY A ONE-OFF (patch 190: a Tilda notification read again as its form, src/sync.js
// rereadTildaCards). Only a card still waiting; logged in inbound_history with who applied it. Bring back works.
export async function setAsideByMachine(db, id, { note, by, at = nowIso() }) {
  const done = await db.prepare(`UPDATE inbound SET state = 'filtered', archive_reason = 'Filtered automatically',
    archive_note = ?, processed_by = 'machine', processed_at = ? WHERE id = ? AND state = 'new'`).run(note, at, id);
  if (!((done && (done.changes ?? done.rowCount)) > 0)) return false;
  await db.prepare(`INSERT INTO inbound_history (inbound_id, action, at, actor, reason, note)
    VALUES (?, 'set_aside', ?, ?, 'Filtered automatically', ?)`).run(id, at, by, note);
  return true;
}

// ANSWERED WITH INFORMATION (patch 222, HIS RULE 08.12.2026, his pick 10.12.2026 "Yes, build 222"): a waiting email card
// edu@ answered, from nobody in Intake, where they have not written back in seven days, is set aside by itself as
// "Answered with information" - not a lead, not a reject. If they write again in that conversation the card comes back to
// the Inbox with their new message (receive() below the edu@ rule), and Bring back works as on any set-aside card.
export const ANSWERED_INFO_REASON = 'Answered with information';
export const ANSWERED_INFO_DAYS = 7;
export async function asideAnsweredWithInfo(db, { now = new Date(), days = ANSWERED_INFO_DAYS, apply = true } = {}) {
  const at = now.toISOString();
  const before = new Date(now.getTime() - days * 86400000).toISOString();
  const rows = await db.prepare(`SELECT i.id, i.first_reply_at FROM inbound i
    WHERE i.channel IN ('gmail', 'email') AND i.state = 'new' AND i.person_id IS NULL
      AND i.first_reply_at IS NOT NULL AND i.first_reply_at <= ? AND (i.suggested IS NULL OR i.suggested <> 'lead')
      AND NOT EXISTS (SELECT 1 FROM inbound_line l WHERE l.inbound_id = i.id AND l.kind <> 'reply' AND l.received_at > i.first_reply_at)
    ORDER BY i.id`).all(before);
  if (!apply) return { would: rows.map((r) => Number(r.id)) };
  let n = 0;
  for (const r of rows) {
    const note = `We answered ${localDate(r.first_reply_at).slice(8, 10)}.${localDate(r.first_reply_at).slice(5, 7)}; no answer from them in ${days} days`;
    const done = await db.prepare(`UPDATE inbound SET state = 'filtered', archive_reason = ?, archive_note = ?, processed_by = 'machine',
      processed_at = ? WHERE id = ? AND state = 'new' AND person_id IS NULL`).run(ANSWERED_INFO_REASON, note, at, r.id);
    if (!((done && (done.changes ?? done.rowCount)) > 0)) continue;
    await db.prepare(`INSERT INTO inbound_history (inbound_id, action, at, actor, reason, note)
      VALUES (?, 'set_aside', ?, 'Intake', ?, ?)`).run(r.id, at, ANSWERED_INFO_REASON, note);
    n++;
  }
  return { setAside: n };
}

export const EMAIL_RULE_NOTE = 'one-off: the email rule over the waiting email cards (16.10.2026)';
export async function emailRuleOnWaiting(db, { apply = false, by, at = nowIso(), labelled = null } = {}) {
  if (apply && !by) return { error: 'who is applying this?' };
  if (apply && !(labelled instanceof Set)) return { error: 'the Admissions label could not be read, so nothing was changed' };
  const rows = await db.prepare(`SELECT i.id, i.external_id, i.received_at, i.contact_email, i.contact_phone, i.body,
      EXISTS (SELECT 1 FROM inbound_history h WHERE h.inbound_id = i.id AND h.action = 'brought_back') AS back
    FROM inbound i WHERE i.channel = 'gmail' AND i.state = 'new' ORDER BY i.id`).all();
  const cards = [];
  for (const r of rows) {
    const card = { id: Number(r.id), received: r.received_at };
    if (Number(r.back) || r.back === true) card.why = 'brought back by a person';
    else if (labelled instanceof Set && await carriesLabel(db, r, labelled)) card.why = 'has the Admissions label';
    else if (await activePersonFor(db, { email: r.contact_email, phone: r.contact_phone })) card.why = 'from somebody in Intake';
    else if (!r.body) card.why = 'no text to read';
    else {
      const read = emailStudyRead(emailNewText(r.body));   // the sender's own new text (20.10.2026)
      card.why = read.why;
      if (!read.stay) card.setAside = true;
    }
    cards.push(card);
  }
  const out = cards.filter((c) => c.setAside);
  const byReason = {};
  for (const c of cards) {
    const key = c.why.replace(/\s*\([^)]*\)$/, '');
    byReason[key] = (byReason[key] || 0) + 1;
  }
  if (apply) {
    for (const c of out) {
      const done = await db.prepare(`UPDATE inbound SET state = 'filtered', archive_reason = 'Filtered automatically',
        archive_note = ?, processed_by = 'machine', processed_at = ? WHERE id = ? AND state = 'new'`).run(c.why, at, c.id);
      if (!((done && (done.changes ?? done.rowCount)) > 0)) { c.moved = false; continue; }
      await db.prepare(`INSERT INTO inbound_history (inbound_id, action, at, actor, reason, note)
        VALUES (?, 'set_aside', ?, ?, 'Filtered automatically', ?)`).run(c.id, at, by, `${c.why} - ${EMAIL_RULE_NOTE}`);
    }
    await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES ('email_rule_on_waiting', ?, ?, ?)
      ON CONFLICT (name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at, detail = excluded.detail`)
      .run(String(out.filter((c) => c.moved !== false).length), at, JSON.stringify({ by, ids: out.map((c) => c.id) }));
  }
  const moved = out.filter((c) => c.moved !== false).length;
  return { applied: Boolean(apply), labelsRead: labelled instanceof Set, checked: cards.length,
    setAside: apply ? moved : out.length, stay: cards.length - out.length, byReason,
    cards: cards.map(({ id, received, why, setAside }) => ({ id, received, outcome: setAside ? 'set aside' : 'stays', why })) };
}
// a card carries the label when its own message, or any message joined to it, has it
async function carriesLabel(db, row, labelled) {
  if (row.external_id && labelled.has(String(row.external_id))) return true;
  const lines = await db.prepare("SELECT external_id FROM inbound_line WHERE inbound_id = ? AND external_id IS NOT NULL").all(row.id);
  return lines.some((l) => labelled.has(String(l.external_id)));
}
