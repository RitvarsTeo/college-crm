// DOCUMENT REMINDERS (Agent step 4, HIS PICKS 17.12.2026: D1 B staff press Send, D2 A every 3 days at most 3 per document,
// D4 from edu@; drawn in _pictures/doc_reminders_on_card_2026-12-17.png and due_reminder_ready_2026-12-17.jpg).
//
// Nothing is sent by itself. A reminder is READY for a person when their SIS document checklist (sis_applicants.documents,
// the newest linked application) still has a document missing or asked again, and for at least one such document:
//   - fewer than 3 reminders named it (the count is PER DOCUMENT), and
//   - the newer of its last reminder and the checklist's last move is 3 or more days ago (a fresh ask waits 3 days too).
// No reminder for a person who is not open (Admitted, Not proceeding), whose application is withdrawn, rejected or
// matriculated, who has no email, or who pressed Not now in the last 3 days. Medical is named "Medical certificate" only.
// Put in the reply box re-reads the SIS first (one light run), so a document that came in drops out; the reminder is
// recorded only when the edu@ Send goes through (documents, who, when). A link only from a SIS knowledge item that holds it.
import { CLOSED_STAGES } from './waiting.js';
import { linksOf } from './agent.js';

export const EVERY_DAYS = 3;
export const MAX_PER_DOC = 3;
const DAY = 86400000;
const OPEN_DOC = ['missing', 'requested_again'];
const STOP_SIS = ['withdrawn', 'rejected', 'matriculated'];
const MEDICAL = 'medical_certificate';
const labelOf = (d) => (d.kind === MEDICAL ? 'Medical certificate' : String(d.label || d.kind || 'Document'));
const ms = (s) => { const t = Date.parse(s || ''); return Number.isFinite(t) ? t : null; };

/** The newest linked application with a checklist: { status, changedAt, docs:[{kind,label,state}] } or null. */
function newestChecklist(rows) {
  const list = (rows || []).filter((r) => r && r.documents)
    .sort((a, b) => String(b.documents_changed_at || b.changed_at || '').localeCompare(String(a.documents_changed_at || a.changed_at || '')));
  for (const r of list) {
    let d; try { d = JSON.parse(r.documents); } catch { continue; }
    if (!Array.isArray(d)) continue;
    return { status: r.status, changedAt: r.documents_changed_at || r.changed_at || null,
      docs: d.filter((x) => x && x.state).map((x) => ({ kind: String(x.kind || ''), label: labelOf(x), state: String(x.state) })) };
  }
  return null;
}

/** One person's reminder state from what Intake holds. Pure: the rows in, the answer out. */
export function reminderState({ person, sisRows, sent, now = new Date() }) {
  if (!person || CLOSED_STAGES.includes(person.status) || !String(person.email || '').includes('@')) return null;
  const c = newestChecklist(sisRows);
  if (!c || STOP_SIS.includes(c.status)) return null;
  const open = c.docs.filter((d) => OPEN_DOC.includes(d.state));
  if (!open.length) return null;
  const t = now.getTime();
  const rows = (sent || []).filter((r) => r.action === 'sent');
  const snooze = (sent || []).filter((r) => r.action === 'snooze').map((r) => ms(r.until)).filter((x) => x !== null);
  const per = open.map((d) => {
    const mine = rows.filter((r) => { try { return JSON.parse(r.kinds || '[]').includes(d.kind); } catch { return false; } });
    const last = mine.map((r) => ms(r.at)).filter((x) => x !== null).sort((a, b) => b - a)[0] ?? null;
    const from = Math.max(last ?? 0, ms(c.changedAt) ?? 0);
    return { ...d, count: mine.length, last, due: mine.length < MAX_PER_DOC && t - from >= EVERY_DAYS * DAY };
  });
  const lastSent = rows.map((r) => ms(r.at)).filter((x) => x !== null).sort((a, b) => b - a)[0] ?? null;
  const lastSentAt = lastSent === null ? null : new Date(lastSent).toISOString();
  const ready = per.filter((d) => d.due);
  const snoozed = snooze.some((u) => u > t);
  if (ready.length && !snoozed) {
    return { state: 'ready', nth: Math.max(...ready.map((d) => d.count)) + 1, lastSentAt,
      docs: ready.map(({ kind, label, state }) => ({ kind, label, state })) };
  }
  if (per.every((d) => d.count >= MAX_PER_DOC)) {
    return { state: 'done', nth: MAX_PER_DOC, lastSentAt, docs: per.map(({ kind, label, state }) => ({ kind, label, state })) };
  }
  return null;   // waiting for the 3 days, or Not now
}

const sentRows = (db, personId) => db.prepare('SELECT action, kinds, at, snooze_until AS until FROM doc_reminders WHERE person_id = ? ORDER BY id').all(personId);

/** The person page: their reminder state, or null. */
export async function reminderFor(db, person, { now = new Date() } = {}) {
  const sisRows = await db.prepare('SELECT status, documents, documents_changed_at, changed_at FROM sis_applicants WHERE person_id = ? AND documents IS NOT NULL').all(person.id);
  if (!sisRows.length) return null;
  return reminderState({ person, sisRows, sent: await sentRows(db, person.id), now });
}

/** Due's "Reminder ready" column: every linked person with a checklist, a few dozen rows (the SIS feed is small). */
export async function readyReminders(db, { now = new Date() } = {}) {
  const sis = await db.prepare(`SELECT s.person_id, s.status, s.documents, s.documents_changed_at, s.changed_at, p.name, p.email, p.status AS stage
    FROM sis_applicants s JOIN people p ON p.id = s.person_id WHERE s.documents IS NOT NULL AND s.person_id IS NOT NULL`).all();
  if (!sis.length) return [];
  const ids = [...new Set(sis.map((r) => r.person_id))];
  const sent = await db.prepare(`SELECT person_id, action, kinds, at, snooze_until AS until FROM doc_reminders WHERE person_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`).all(...ids);
  const out = [];
  for (const id of ids) {
    const mine = sis.filter((r) => r.person_id === id);
    const person = { id, name: mine[0].name, email: mine[0].email, status: mine[0].stage };
    const r = reminderState({ person, sisRows: mine, sent: sent.filter((x) => x.person_id === id), now });
    if (r && r.state === 'ready') out.push({ personId: id, name: person.name, nth: r.nth, lastSentAt: r.lastSentAt, docs: r.docs });
  }
  return out.sort((a, b) => b.nth - a.nth || String(a.name).localeCompare(String(b.name)));
}

/** The upload link, only if one SIS knowledge item about documents holds it (the same rule as the Agent's links). */
async function uploadLink(db) {
  const rows = await db.prepare("SELECT id, text_en FROM sis_knowledge WHERE lower(coalesce(title_en, '') || ' ' || coalesce(text_en, '')) LIKE '%upload%'").all().catch(() => []);
  for (const r of rows) {
    const l = linksOf(r.text_en).find((x) => /^https?:\/\//.test(x) && !x.includes('@'));
    if (l) return { url: l, cites: [r.id] };
  }
  return { url: null, cites: [] };
}

const list = (labels) => (labels.length < 2 ? labels.join('') : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`);

/** Put in the reply box: the text for the documents still open now. Nothing is recorded here. */
export async function reminderText(db, person, docs) {
  const first = String(person.name || '').trim().split(/\s+/)[0];
  const named = docs.map((d) => (d.state === 'requested_again' ? `your ${d.label} (please upload a new one)` : `your ${d.label}`));
  const link = await uploadLink(db);
  const where = link.url ? `You can upload them in your application under Documents: ${link.url}` : 'You can upload them in your application under Documents.';
  return { text: `Hello${first ? ` ${first}` : ''},\n\nA reminder about your application: we still need ${list(named)}.\n\n${where}\n\nNovikontas Academy Admissions`, cites: link.cites };
}

/** Kept at Send: which documents, who, when. Only kinds that are still open count. */
export async function recordSent(db, personId, kinds, { by = null, at = new Date().toISOString() } = {}) {
  const k = [...new Set((Array.isArray(kinds) ? kinds : []).map(String).filter(Boolean))].slice(0, 20);
  if (!k.length) return false;
  await db.prepare("INSERT INTO doc_reminders (person_id, action, kinds, at, done_by) VALUES (?, 'sent', ?, ?, ?)").run(personId, JSON.stringify(k), at, by);
  return true;
}

/** Not now: no reminder for this person for 3 days. */
export async function snooze(db, personId, { by = null, now = new Date() } = {}) {
  const until = new Date(now.getTime() + EVERY_DAYS * DAY).toISOString();
  await db.prepare("INSERT INTO doc_reminders (person_id, action, kinds, at, done_by, snooze_until) VALUES (?, 'snooze', '[]', ?, ?, ?)").run(personId, now.toISOString(), by, until);
  return until;
}
