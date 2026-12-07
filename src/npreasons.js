// NOT PROCEEDING NEEDS A REAL REASON (his rule + pick "Intake suggests, team ok", 07.12.2026).
// Intake reads each Not proceeding person's correspondence and SUGGESTS a reason from config.closedReasons with a short
// note; Admissions confirms or changes it with one click. Nothing is written without that click. A confirm leaves a
// History line with field 'reason_confirmed'; a person who has one (after their latest move to Not proceeding) leaves
// the list, unless the reason is empty or is "No response" while they wrote to us after our last message.
import { logEvent, MANUAL } from './history.js';
import { REAL_PEOPLE } from './realpeople.js';
import { emailShown, isEmailChannel } from './emailtext.js';

export const CONFIRM_FIELD = 'reason_confirmed';
// the actor on the rows imported from the Admissions sheet (src/sheetsync.js OLD_IMPORT, src/real.js); kept here so this
// module does not pull in the sheet sync
export const SHEET_IMPORT = 'ADMISSIONS DATABASE';
export const NO_RESPONSE = 'No response';
export const WITHDREW = 'Withdrew application';
export const NO_RESPONSE_REFUSED = 'They wrote to us after our last message, so "No response" does not fit. Pick the reason they gave.';

const nowIso = () => new Date().toISOString();
const closedOf = (cfg) => ((cfg && cfg.stageRoles) || {}).closed || 'Not proceeding';

// dd.mm in Riga time
const DM = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Riga', day: '2-digit', month: '2-digit' });
export const dm = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : DM.format(d).replace('/', '.'); };

// What the person's own words say. First match wins; a reason that is not in config is never suggested.
const WORDS = [
  ['Financial reasons', /\b(afford|too expensive|expensive|no money|not enough money|can'?t pay|cannot pay|financial|finances|loan)\b|nav naudas|dārg|нет денег|дорог/i],
  ['Timing / postponed', /\b(postpone\w*|next year|next intake|next semester|not this year|maybe later|later this year|come back later|start(ing)? (a |my )?(new )?job|found a job|got a job|start work\w*|starts work\w*|start working)\b|nākamgad|atlik|pagaidām ne|следующ\w* год|позже|отлож/i],
  ['Chose another institution', /\b(another|other|different) (school|college|university|academy|institution)\b|\benrolled elsewhere\b|cit[āua] (skol|koledž|universitāt)|друг\w* (школ|колледж|университет|академи)/i],
  ['Changed study plans', /\b(changed my (mind|plans)|plans (have )?changed|change of plans|decided not to|no longer interested|not interested any ?more)\b|pārdomāj|plāni mainīj|передумал/i],
];

const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
// the sentence around the match, short
function around(text, m) {
  const t = String(text || '').replace(/\s+/g, ' ');
  const i = t.search(m);
  if (i < 0) return clip(t, 60);
  const start = Math.max(0, t.lastIndexOf('.', i) + 1, t.lastIndexOf('!', i) + 1, t.lastIndexOf('?', i) + 1);
  const ends = ['.', '!', '?'].map((c) => t.indexOf(c, i)).filter((x) => x >= 0);
  return clip(t.slice(start, ends.length ? Math.min(...ends) : t.length), 60);
}
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * One suggestion from what Intake holds about one person. Pure.
 * c = { lastIn: {at, text} | null, outEmails, outCalls, outOther, firstOut, lastOut, sisWithdrawnAt }
 * Returns { evidence, reason, note, contradiction } - reason null = the team picks.
 */
export function suggestReason(c, reasons) {
  const has = (r) => (reasons || []).includes(r);
  const outs = (c.outEmails || 0) + (c.outCalls || 0) + (c.outOther || 0);
  const contradiction = Boolean(c.lastIn && (!c.lastOut || String(c.lastIn.at) > String(c.lastOut)));
  const res = (evidence, reason = null, note = '') => ({ evidence, reason: reason && has(reason) ? reason : null, note: reason && has(reason) ? note : '', contradiction });
  if (c.sisWithdrawnAt) return res(`SIS ${dm(c.sisWithdrawnAt)}: application withdrawn`, WITHDREW, 'withdrawn in the SIS');
  if (c.lastIn) {
    const text = clip(c.lastIn.text, 400);
    const ev = text ? `Last message from them ${dm(c.lastIn.at)}: "${clip(text, 70)}"` : `They contacted us ${dm(c.lastIn.at)}`;
    for (const [reason, re] of WORDS) if (text && re.test(text)) return res(ev, reason, around(text, re));
    return res(ev);
  }
  if (outs) {
    const verb = c.outCalls && !c.outEmails && !c.outOther ? 'called' : c.outCalls ? 'wrote or called' : 'wrote';
    const parts = [c.outEmails && plural(c.outEmails, 'email'), c.outCalls && plural(c.outCalls, 'call'), c.outOther && plural(c.outOther, 'message')].filter(Boolean);
    return res(`We ${verb} ${outs === 1 ? 'once' : outs + ' times'} since ${dm(c.firstOut)}, no answer`, NO_RESPONSE, `${parts.join(', ')}, no answer`);
  }
  // the team's own note from the Admissions sheet: shown as a note, never "from them", and it suggests nothing
  if (c.note) return res(`Note ${dm(c.note.at)}: "${clip(c.note.text, 70)}"`);
  return res('No messages either way');
}

const max = (a, b) => (!a ? b : !b ? a : String(a) > String(b) ? a : b);
const min = (a, b) => (!a ? b : !b ? a : String(a) < String(b) ? a : b);

/** The correspondence of the people in scope, one summary per person id. scope = { sql, args } after "person_id". */
async function correspondence(db, scope) {
  const by = new Map();
  const of = (id) => { if (!by.has(id)) by.set(id, { lastIn: null, outEmails: 0, outCalls: 0, outOther: 0, firstOut: null, lastOut: null, sisWithdrawnAt: null, _mail: 0, _evMail: 0 }); return by.get(id); };
  const inbound = (id, at, text, channel) => {
    const c = of(id);
    if (!c.lastIn || String(at) > String(c.lastIn.at)) c.lastIn = { at, text: isEmailChannel(channel) ? (emailShown(text, { subjectFirstLine: true }) || text || '') : (text || '') };
  };
  const out = (id, at) => { const c = of(id); c.firstOut = min(c.firstOut, at); c.lastOut = max(c.lastOut, at); };
  // what they wrote: Inbox rows and their lines (our own replies stored as lines are not theirs)
  for (const r of await db.prepare(`SELECT i.person_id, i.channel, COALESCE(l.received_at, i.received_at) AS at, COALESCE(l.body, i.body) AS body
      FROM inbound i LEFT JOIN inbound_line l ON l.inbound_id = i.id
      WHERE i.person_id ${scope.sql} AND i.channel <> 'sis' AND COALESCE(l.kind, 'message') NOT IN ('reply', 'activity')`).all(...scope.args)) {
    inbound(r.person_id, r.at, r.body, r.channel);
  }
  for (const r of await db.prepare(`SELECT person_id, direction, sent_at AS at, body FROM mail_sent WHERE person_id ${scope.sql}`).all(...scope.args)) {
    if (r.direction === 'in') inbound(r.person_id, r.at, r.body, 'gmail');
    else { of(r.person_id)._mail += 1; out(r.person_id, r.at); }
  }
  for (const r of await db.prepare(`SELECT person_id, called_at AS at FROM pbx_calls WHERE person_id ${scope.sql}`).all(...scope.args)) inbound(r.person_id, r.at, '', 'phone');
  for (const r of await db.prepare(`SELECT person_id, kind, channel, direction, origin, actor, occurred_at AS at, body FROM events
      WHERE person_id ${scope.sql} AND (direction IN ('in', 'out') OR (kind = 'call' AND origin = 'manual'))`).all(...scope.args)) {
    const ch = String(r.channel || '');
    // A ROW FROM THE ADMISSIONS SHEET (MASTER 07.12.2026): its text is the team's own note on the first contact, never a
    // message from them, so it is kept as a note ("Note 08.01: ...") and never counts as a reply
    if (r.actor === SHEET_IMPORT) {
      const c = of(r.person_id), text = String(r.body || '').trim();
      if (text && (!c.note || String(r.at) > String(c.note.at))) c.note = { at: r.at, text };
      continue;
    }
    if (r.direction === 'in') {
      if (['call', 'channel', 'email'].includes(r.kind) && !['sis', 'mailchimp'].includes(ch)) inbound(r.person_id, r.at, r.body, ch);
    } else if (r.kind === 'call') { of(r.person_id).outCalls += 1; out(r.person_id, r.at); }
    else if (r.kind === 'email' || ['email', 'gmail'].includes(ch)) { of(r.person_id)._evMail += 1; out(r.person_id, r.at); }
    else if (r.direction === 'out') { of(r.person_id).outOther += 1; out(r.person_id, r.at); }
  }
  for (const r of await db.prepare(`SELECT person_id, changed_at FROM sis_applicants WHERE person_id ${scope.sql} AND status = 'withdrawn'`).all(...scope.args)) {
    const c = of(r.person_id); c.sisWithdrawnAt = max(c.sisWithdrawnAt, r.changed_at);
  }
  // one email can be in both mail_sent and the History; the larger count, never the sum
  for (const c of by.values()) c.outEmails = Math.max(c._mail, c._evMail);
  return by;
}

/** One person's correspondence summary (the status route's "No response" check). */
export async function correspondenceOf(db, personId) {
  return (await correspondence(db, { sql: '= ?', args: [personId] })).get(personId)
    || { lastIn: null, outEmails: 0, outCalls: 0, outOther: 0, firstOut: null, lastOut: null, sisWithdrawnAt: null };
}

/** True when Intake holds a message from them after our last message: "No response" is then refused. */
export async function repliedAfterUs(db, personId) {
  const c = await correspondenceOf(db, personId);
  return Boolean(c.lastIn && (!c.lastOut || String(c.lastIn.at) > String(c.lastOut)));
}

/** The list: Not proceeding people to confirm, with the evidence and the suggestion. */
export async function toConfirm(db, cfg) {
  const closed = closedOf(cfg);
  const people = await db.prepare(`SELECT pe.id, pe.name, pe.programme, pe.closed_reason, pe.closed_note, pe.closed_tag,
      (SELECT MAX(e.occurred_at) FROM events e WHERE e.person_id = pe.id AND e.field = 'status' AND e.new_value = ?) AS closed_at,
      (SELECT MAX(e.occurred_at) FROM events e WHERE e.person_id = pe.id AND e.field = ?) AS confirmed_at
    FROM ${REAL_PEOPLE} pe WHERE pe.status = ?`).all(closed, CONFIRM_FIELD, closed);
  const corr = await correspondence(db, { sql: `IN (SELECT id FROM people WHERE status = ?)`, args: [closed] });
  const empty = { lastIn: null, outEmails: 0, outCalls: 0, outOther: 0, firstOut: null, lastOut: null, sisWithdrawnAt: null };
  const rows = [];
  for (const p of people) {
    const s = suggestReason(corr.get(p.id) || empty, cfg.closedReasons || []);
    const confirmed = Boolean(p.confirmed_at && (!p.closed_at || String(p.confirmed_at) >= String(p.closed_at)));
    const contradicts = p.closed_reason === NO_RESPONSE && s.contradiction;
    if (p.closed_reason && confirmed && !contradicts) continue;
    rows.push({ id: p.id, name: p.name, programme: p.programme, reason: p.closed_reason || null, note: p.closed_note || null,
      evidence: s.evidence, suggested: s.reason, suggestedNote: s.note, contradiction: s.contradiction });
  }
  rows.sort((a, b) => (!a.suggested - !b.suggested) || String(a.name).localeCompare(String(b.name)));
  return { count: rows.length, rows };
}

/** Confirm (or change) one person's reason. A refusal comes back as { error, status }. */
export async function confirmReason(db, cfg, personId, { reason, note, by, at = nowIso() }) {
  const p = await db.prepare('SELECT id, status, closed_reason FROM people WHERE id = ?').get(personId);
  if (!p) return { error: 'not found', status: 404 };
  if (p.status !== closedOf(cfg)) return { error: 'This person is not in Not proceeding any more.', status: 409 };
  const allowed = cfg.closedReasons || [];
  if (!reason || !allowed.includes(reason)) return { error: 'Pick a reason from the list.', status: 400, reasons: allowed };
  const text = String(note || '').trim().slice(0, 300);
  if ((cfg.closedReasonNeedsNote || []).includes(reason) && !text) return { error: `"${reason}" needs an explanation.`, status: 400, needsNote: true };
  if (reason === NO_RESPONSE && await repliedAfterUs(db, personId)) return { error: NO_RESPONSE_REFUSED, status: 400 };
  await db.prepare('UPDATE people SET closed_reason = ?, closed_note = ? WHERE id = ?').run(reason, text || null, personId);
  await writeConfirmed(db, { personId, from: p.closed_reason, reason, note: text, by, at });
  return { ok: true, reason, note: text || null };
}

/** The History line that marks a reason confirmed by a person. */
export async function writeConfirmed(db, { personId, from, reason, note, by, at = nowIso() }) {
  await logEvent(db, { personId, kind: 'edit', direction: 'note', at, origin: MANUAL, actor: by,
    subject: `Reason confirmed: ${reason}${note ? ` (${clip(note, 80)})` : ''}`, body: note || '',
    field: CONFIRM_FIELD, oldValue: from || null, newValue: reason });
}
