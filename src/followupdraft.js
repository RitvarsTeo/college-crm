// QUIET AFTER OUR REPLY (his pick F7, 17.12.2026). When the "Follow up" Intake set after our email falls due and the person
// has not written since that email, the card offers a short follow-up, ready to go into the edu@ reply box. A person reads it
// and presses Send; nothing is sent by itself. Sending it closes that Follow up (the next one is set the usual way, 7 days
// after this email, by afterOurReply).
import { FOLLOW_UP } from './mailauto.js';
import { localDate } from './bizday.js';

const CLOSED = ['Admitted', 'Not proceeding'];
const NOT_FORWARD = `NOT (COALESCE(subject, '') LIKE 'Fwd:%' OR COALESCE(subject, '') LIKE 'Fw:%')`;
const ddmmyyyy = (iso) => { const d = localDate(iso); return `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`; };
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';

/** The follow-up text for a person and the date of our email it follows. */
export function followUpText(person, sinceIso) {
  const first = firstName(person && person.name);
  return `Hello${first ? ' ' + first : ''},\n\nI am following up on my email of ${ddmmyyyy(sinceIso)}. Do you have any questions I can help with?\n\nNovikontas Academy Admissions`;
}

/** { taskId, since, text } when a follow-up is due for this person now, else null. */
export async function followUpDraft(db, person, { now = new Date() } = {}) {
  if (!person || !person.email || CLOSED.includes(person.status)) return null;
  const endOfToday = localDate(now.toISOString()) + 'T23:59:59.999Z';
  const t = await db.prepare(`SELECT id, due_at FROM tasks WHERE person_id = ? AND label = ? AND done_at IS NULL AND due_at IS NOT NULL
    ORDER BY due_at LIMIT 1`).get(person.id, FOLLOW_UP);
  if (!t || String(t.due_at) > endOfToday) return null;
  const ours = await db.prepare(`SELECT MAX(sent_at) AS t FROM mail_sent WHERE person_id = ? AND COALESCE(direction, 'out') = 'out' AND ${NOT_FORWARD}`).get(person.id);
  if (!ours || !ours.t) return null;
  const theirs = await db.prepare(`SELECT MAX(x.t) AS t FROM (SELECT received_at AS t FROM inbound WHERE person_id = ?
    UNION ALL SELECT l.received_at AS t FROM inbound_line l JOIN inbound i ON i.id = l.inbound_id WHERE i.person_id = ? AND l.kind <> 'reply'
    UNION ALL SELECT sent_at AS t FROM mail_sent WHERE person_id = ? AND direction = 'in') x`).get(person.id, person.id, person.id);
  if (theirs && theirs.t && Date.parse(theirs.t) > Date.parse(ours.t)) return null;   // they answered: not quiet
  return { taskId: Number(t.id), since: ours.t, text: followUpText(person, ours.t) };
}
