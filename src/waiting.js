// WAITING ON WHOM (Agent phase 0, 15.12.2026; College CRM/Agent/AGENT_CONCEPT.md). For every open person (any stage but
// Admitted and Not proceeding): who has the next move. Derived only from what Intake already holds; nothing is stored.
//
//   us       their newest message or call is newer than anything we sent or said, or one of our open steps is overdue
//   sis      they are at Application and the SIS says submitted or admitted, not yet matriculated: the SIS decides next
//   student  we wrote or spoke last and wait for them (documents, an answer)
//   null     not known (nothing in either direction yet), or not open
//
// ONE RULE, TWO SHAPES. waitingOn() is the rule over one person's facts (the person page); waitingCountsSql() is the same
// rule as one aggregate statement (Reports), so the counts are one short row whatever the size of the tables (egress:
// /api/report is a flat route). test/agent_phase0_2026_12_15.test.js checks the two agree person by person.
import { SIS_STAGE } from './sync.js';
import { todayStart } from './bizday.js';

export const WAITING = ['us', 'student', 'sis'];
export const CLOSED_STAGES = ['Admitted', 'Not proceeding'];
export const WAITING_LABEL = { us: 'Waiting on us', student: 'Waiting on the student', sis: 'Waiting on the SIS' };

/** The rule. f = { status, theirs, ours, overdue, sis } (times as ISO text, flags as 0/1 or booleans). */
export function waitingOn(f) {
  if (!f || CLOSED_STAGES.includes(f.status)) return null;
  const theirs = f.theirs || null, ours = f.ours || null;
  if (theirs && (!ours || String(theirs) > String(ours))) return 'us';
  if (Number(f.overdue) || f.overdue === true) return 'us';
  if (Number(f.sis) || f.sis === true) return 'sis';
  if (ours) return 'student';
  return null;
}

// the SIS statuses that put a person at Application (submitted, admitted) and the one that makes them Admitted
const sisLists = () => {
  const app = Object.keys(SIS_STAGE).filter((k) => SIS_STAGE[k] === 'Application');
  const done = Object.keys(SIS_STAGE).filter((k) => SIS_STAGE[k] === 'Admitted');
  return { app, done };
};
const q = (xs) => xs.map((x) => `'${String(x).replace(/'/g, "''")}'`).join(',');

// A forward is never "we replied" (patch 222): an edu@ message whose subject starts Fwd: / Fw: / Pārsūt: is not ours.
const NOT_FORWARD = `NOT (COALESCE(ms.subject, '') LIKE 'Fwd:%' OR COALESCE(ms.subject, '') LIKE 'Fw:%' OR COALESCE(ms.subject, '') LIKE 'Pārsūt%')`;

/** The facts of one person `pe` as SQL columns: theirs, ours, overdue (one ? = the start of today), sis. */
export function factsSql() {
  const { app, done } = sisLists();
  // what they sent: a message, call or form line on one of their live cards; an email to a staff mailbox; a missed call
  const theirs = `(SELECT MAX(x.t) FROM (
      SELECT il.received_at AS t FROM inbound_line il JOIN inbound i ON i.id = il.inbound_id
        WHERE i.person_id = pe.id AND i.channel <> 'sis' AND i.state IN ('new', 'qualified') AND il.kind IN ('message', 'call', 'form')
      UNION ALL SELECT ms.sent_at AS t FROM mail_sent ms WHERE ms.person_id = pe.id AND ms.direction = 'in'
      UNION ALL SELECT c.called_at AS t FROM pbx_calls c WHERE c.person_id = pe.id AND c.picked_up = 0) x)`;
  // what we sent or said: an email from edu@ or a staff mailbox (not a forward), an answered call, a call somebody logged,
  // anything logged as going out, a first reply read on one of their cards
  const ours = `(SELECT MAX(y.t) FROM (
      SELECT ms.sent_at AS t FROM mail_sent ms WHERE ms.person_id = pe.id AND COALESCE(ms.direction, 'out') = 'out' AND ${NOT_FORWARD}
      UNION ALL SELECT c.called_at AS t FROM pbx_calls c WHERE c.person_id = pe.id AND c.picked_up = 1
      UNION ALL SELECT e.occurred_at AS t FROM events e WHERE e.person_id = pe.id AND (e.direction = 'out' OR (e.kind = 'call' AND e.origin = 'manual'))
      UNION ALL SELECT i.first_reply_at AS t FROM inbound i WHERE i.person_id = pe.id AND i.first_reply_at IS NOT NULL) y)`;
  const overdue = `(CASE WHEN EXISTS (SELECT 1 FROM tasks t WHERE t.person_id = pe.id AND t.done_at IS NULL AND t.due_at < ?) THEN 1 ELSE 0 END)`;
  const sis = `(CASE WHEN pe.status = 'Application'
      AND EXISTS (SELECT 1 FROM sis_applicants sa WHERE sa.person_id = pe.id AND sa.status IN (${q(app)}))
      AND NOT EXISTS (SELECT 1 FROM sis_applicants sa WHERE sa.person_id = pe.id AND sa.status IN (${q(done)})) THEN 1 ELSE 0 END)`;
  return `${theirs} AS theirs, ${ours} AS ours, ${overdue} AS overdue, ${sis} AS sis`;
}

/** The rule as SQL over the facts columns of a subquery `f`. */
const ruleSql = `CASE
    WHEN f.theirs IS NOT NULL AND (f.ours IS NULL OR f.theirs > f.ours) THEN 'us'
    WHEN f.overdue = 1 THEN 'us'
    WHEN f.sis = 1 THEN 'sis'
    WHEN f.ours IS NOT NULL THEN 'student'
    ELSE NULL END`;

/** One person: { waitingOn, facts } (null waitingOn when closed or not known). */
export async function waitingOnFor(db, personId, { today = todayStart() } = {}) {
  const f = await db.prepare(`SELECT pe.status, ${factsSql()} FROM people pe WHERE pe.id = ?`).get(today, String(personId || ''));
  if (!f) return null;
  return { waitingOn: waitingOn(f), theirs: f.theirs || null, ours: f.ours || null, overdue: Boolean(Number(f.overdue)), sis: Boolean(Number(f.sis)) };
}

/**
 * The counts over every open person of `peopleSql` (a table or a subquery: the EU switch passes its side). One row back.
 * Returns { us, student, sis, unknown, open }.
 */
export async function waitingCounts(db, { peopleSql = 'people', today = todayStart() } = {}) {
  const closed = q(CLOSED_STAGES);
  const r = await db.prepare(`SELECT COUNT(*) AS open,
      SUM(CASE WHEN g.w = 'us' THEN 1 ELSE 0 END) AS us,
      SUM(CASE WHEN g.w = 'student' THEN 1 ELSE 0 END) AS student,
      SUM(CASE WHEN g.w = 'sis' THEN 1 ELSE 0 END) AS sis
    FROM (SELECT ${ruleSql} AS w FROM (SELECT pe.status, ${factsSql()} FROM ${peopleSql} pe WHERE pe.status NOT IN (${closed})) f) g`).get(today);
  const n = (v) => Number(v) || 0;
  const open = n(r && r.open);
  const out = { us: n(r && r.us), student: n(r && r.student), sis: n(r && r.sis), open };
  out.unknown = open - out.us - out.student - out.sis;
  return out;
}
