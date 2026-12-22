// ACADEMY EMAIL AUTOMATION (24.11.2026). The owner: "Email part we need automated ... girls go from intake and make a
// double work"; "At first just read and learn the answers. But messages should be read incoming and outgoing, so intake
// knows the whole convo"; "Intake, at this level understands, what is done, that is done and can automatically mark it in
// intake with according level of engagement with the lead." His picks (24.11.2026, through MASTER CONTROL):
//   1. edu@ replying in Gmail processes the card itself: onto the known person, or a new lead; the card leaves Waiting.
//   2. The stage follows the conversation, forward only: edu@ replied -> Contacted; they wrote back -> Follow-up.
//      Application and Admitted come from the SIS only. A stage somebody set by hand after that email is never changed.
//      Admitted and Not proceeding are never touched. Every move: "set by Intake from the email of <date>", Undo.
//   3. The programme the email names fills the lead (the extracted 'interest', confirmed).
//   4. We replied and nobody has a next step: "Follow up" seven days after our reply.
//   6. A suggested reply on a waiting email card, from the answers edu@ gave to questions like it. Copied by staff;
//      Intake NEVER sends or drafts an email.
// Nothing here sends anything to anybody.
import { logEvent, MANUAL, AUTOMATIC } from './history.js';
import { qualify, activePersonFor, bringBack } from './intake.js';
import { emailBodyFor } from './emailtext.js';

export const BY = 'Intake';
export const LADDER = ['New', 'Contacted', 'Follow-up'];
export const FOLLOW_UP = 'Follow up';
export const SILENCE_DAYS = 7;
const EMAIL = ['gmail', 'email'];
const nowIso = () => new Date().toISOString();
/** "24.11" in Riga time */
export function dm(iso) {
  const o = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Riga', day: '2-digit', month: '2-digit' })
    .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${o.day}.${o.month}`;
}
export const FROM_EMAIL = (iso) => `set by Intake from the email of ${dm(iso)}`;

// what they asked about, in plain words, for the History line ("He wrote back and asked about the price")
const TOPICS = [
  ['documents', /dokument|document|pase|passport|izziņ|certificate of education|diplom/i],
  ['the start date', /kad sāk|sākas|start date|when (does|do|will) .*start|janvār|septembr|september|january/i],
  ['the price', /cik maksā|maksa|price|cost|tuition|fee|pa daļām|instal/i],
  ['the dormitory', /kopmītn|dormitor|hostel|accommodation|dzīvesviet/i],
  ['English', /angļu|english|ielts|toefl/i],
  ['applying', /pieteik|apply|application|uzņem|admission|enrol/i],
];
export function topicOf(text) {
  const t = TOPICS.find(([, r]) => r.test(String(text || '')));
  return t ? t[0] : null;
}

const openTasks = async (db, pid) => Number((await db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE person_id = ? AND done_at IS NULL').get(pid)).n);
const plusDays = (iso, d) => new Date(Date.parse(iso) + d * 86400000).toISOString();

/** Pick 2: forward only along New -> Contacted -> Follow-up, never over a stage set by hand after the email. */
export async function stageFromMail(db, personId, to, { emailAt, why = '', at = nowIso() } = {}) {
  const p = await db.prepare('SELECT status FROM people WHERE id = ?').get(personId);
  if (!p) return { moved: false, why: 'no such person' };
  const from = p.status, i = LADDER.indexOf(from), j = LADDER.indexOf(to);
  if (i < 0 || j <= i) return { moved: false, why: 'forward only' };
  const hand = await db.prepare(`SELECT occurred_at FROM events WHERE person_id = ? AND kind = 'status' AND origin = 'manual'
    AND COALESCE(actor, '') <> ? ORDER BY occurred_at DESC LIMIT 1`).get(personId, BY);
  if (hand && Date.parse(hand.occurred_at) > Date.parse(emailAt)) return { moved: false, why: 'set by hand after the email' };
  await db.prepare('UPDATE people SET status = ? WHERE id = ?').run(to, personId);
  await logEvent(db, { personId, kind: 'status', direction: 'note', at, origin: AUTOMATIC, actor: BY,
    subject: `Status: ${from} -> ${to}`, body: [FROM_EMAIL(emailAt) + '.', why].filter(Boolean).join(' '),
    field: 'status', oldValue: from, newValue: to });
  return { moved: true, from, to };
}

/** Pick 4: a person we replied to with no next step gets "Follow up" seven days after the reply. */
export async function followUpAfterReply(db, personId, sentAt, at = nowIso()) {
  if (await openTasks(db, personId)) return { added: false };
  const p = await db.prepare('SELECT owner, status FROM people WHERE id = ?').get(personId);
  if (!p || !LADDER.includes(p.status)) return { added: false };
  const due = plusDays(sentAt, SILENCE_DAYS);
  await db.prepare('INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES (?,?,?,?,?)').run(personId, FOLLOW_UP, due, p.owner || 'Admissions', at);
  await logEvent(db, { personId, kind: 'task', direction: 'note', at, origin: AUTOMATIC, actor: BY,
    subject: `Next step: ${FOLLOW_UP}`, body: `We replied ${dm(sentAt)}; due ${dm(due)} if there is no answer - set by Intake` });
  return { added: true, due };
}

/** Pick 1: a waiting email card edu@ answered becomes a lead by itself: onto the known person, else a new one. */
export async function processCard(db, card, sentAt, at = nowIso(), { note = null } = {}) {
  const known = card.person_id || await activePersonFor(db, { email: card.contact_email });
  const interest = (await db.prepare(`SELECT value FROM field_values WHERE inbound_id = ? AND field = 'interest' ORDER BY id DESC`).get(card.id) || {}).value;
  const base = { qualification: 'lead', by: BY, note: `${FROM_EMAIL(sentAt)}: ${note || 'edu@ replied'}`,
    confirmFields: interest ? ['interest'] : [] };   // pick 3: the programme the email names
  const withStep = async (pid) => (pid && await openTasks(db, pid) ? {} : { nextAction: FOLLOW_UP, nextActionDue: plusDays(sentAt, SILENCE_DAYS) });
  let r = await qualify(db, card.id, known ? { ...base, personId: known, ...(await withStep(known)) } : { ...base, createPerson: true, ...(await withStep(null)) });
  // somebody like them is already in Intake: only ONE strong match is taken; otherwise the card waits for a person
  if (r && r.duplicate) {
    if (!r.strong || (r.matches || []).length !== 1) return { processed: false, why: 'somebody like them is already in Intake; a person decides' };
    const one = r.matches[0].id;
    r = await qualify(db, card.id, { ...base, personId: one, ...(await withStep(one)) });
  }
  if (!r || r.error) return { processed: false, why: r ? r.error : 'not processed' };
  const row = await db.prepare('SELECT person_id FROM inbound WHERE id = ?').get(card.id);
  return { processed: true, personId: row ? row.person_id : null, created: !known };
}

// ---------------------------------------------------- 5. willing to study --
// The owner's pick 24.11.2026: "Yes, add 5, but with a filter, is it someone willing to study?", then "Yes, include 5"
// on the list below (College CRM/_pictures/email_rescue_criteria_2026-11-24.html; tested on every such email since
// 01.10.2026). An email the Inbox SET ASIDE AUTOMATICALLY that edu@ then answered comes back only when ALL are true:
// a private mailbox (not no-reply/system), and the person asks about studying at the Academy. A set-aside made by a
// person stays as they chose (it is never 'filtered'). Never: an invoice, a CV or job application, a refund or
// withdrawal request, a school visit or meeting, a current student matter, or only a short course (Training Centre).
// exported for the Training Centre's email (patch 172, src/tcmailauto.js): the same lists, one place
export const PRIVATE = /@(gmail\.com|googlemail\.com|inbox\.lv|one\.lv|apollo\.lv|outlook\.(com|lv)|hotmail\.\w+|live\.\w+|yahoo\.\w+|icloud\.com|me\.com|mail\.ru|bk\.ru|list\.ru|yandex\.\w+|ukr\.net|i\.ua|gmx\.\w+|web\.de|proton(mail)?\.\w+|aol\.com|tvnet\.lv|wp\.pl|o2\.pl|interia\.pl|seznam\.cz)$/i;
export const SYSTEM_SENDER = /(no-?reply|do-?not-?reply|mailer-daemon|postmaster|notification|newsletter)/i;
const NEVER = [
  [/rēķin|parād|invoice|sąskait|payment reminder/i, 'an invoice'],
  [/attached cv|curriculum vitae|position\s*[—(-]|vacanc|vakanc|motorman/i, 'a CV or job application'],
  [/request (for|to)( a)? refund|refund of( my)? fees|refund due to|withdraw from|cancel(l)?ing my studies|atmaksāt/i, 'a refund or withdrawal'],
  [/ekskursij|excursion|sanāksm|kopsapulc|association/i, 'a visit or meeting'],
  [/\bsis\b|participant list|lecture|lekcij|sick leave|confirmation of arrival|canvas|password/i, 'a current student matter'],
];
const PROSPECT = /programm|admission|uzņem|eligib|prospective|pre-application|enquiry about|inquiry about|studēt|vēlos mācīties|interested (in|to) (study|this)|place here/i;
const STUDY_Q = /stud(y|ies)|mācīt|mācīb|pieteik|apply|enrol|navig|marine engineer|dokument|tuition|cik maksā|kopmītn|dormitor|english (test|level)/i;
const SHORT_COURSE = /\bstcw\b|\bgwo\b|\bopito\b|certificat|sertifik|exam|eksām|log ?book|banksman|initial training/i;
/** { back, why } - is this an email from somebody willing to study? */
export function willingToStudy({ email, text }) {
  const e = String(email || '').trim(), q = String(text || '');
  if (!PRIVATE.test(e)) return { back: false, why: 'not a private mailbox' };
  if (SYSTEM_SENDER.test(e)) return { back: false, why: 'a system sender' };
  for (const [r, w] of NEVER) if (r.test(q)) return { back: false, why: w };
  if (PROSPECT.test(q)) return { back: true, why: 'a study question' };
  if (SHORT_COURSE.test(q)) return { back: false, why: 'a short course (Training Centre)' };
  if (STUDY_Q.test(q)) return { back: true, why: 'a study question' };
  return { back: false, why: 'no study question' };
}
async function textOf(db, card) {
  if (String(card.body || '').trim()) return card.body;
  const lines = await db.prepare(`SELECT body FROM inbound_line WHERE inbound_id = ? AND body IS NOT NULL AND kind <> 'reply' ORDER BY seq`).all(card.id);
  return lines.map((l) => l.body).join('\n');
}

/** Called when one of OUR replies is read (the sent folder, or the reply joining its thread). */
export async function afterOurReply(db, { inboundId = null, personId = null, sentAt, at = nowIso(), how = 'We replied by email' } = {}) {
  if (!sentAt) return { done: false };
  let pid = personId || null, processed = null;
  if (inboundId) {
    let card = await db.prepare('SELECT id, state, channel, person_id, contact_email, received_at, body, processed_by, suggested FROM inbound WHERE id = ?').get(Number(inboundId));
    let rescued = false;
    // 5: set aside automatically, answered by edu@, and somebody willing to study -> back, then processed like any card
    if (card && card.state === 'filtered' && card.processed_by === 'machine' && EMAIL.includes(card.channel)
      && Date.parse(sentAt) > Date.parse(card.received_at) && willingToStudy({ email: card.contact_email, text: await textOf(db, card) }).back) {
      const back = await bringBack(db, card.id, { by: BY, at });
      if (back && !back.error) { card = { ...card, state: 'new' }; rescued = true; }
    }
    // THE SORTING DECIDES (Ritvars 08.12.2026, after five company emails edu@ answered became Academy leads although the
    // sorting had read them as unclear): our reply makes a lead by itself only from a card the sorting read as a lead, one
    // from somebody already in Intake, or one brought back above as somebody willing to study. Anything else waits in the
    // Inbox for a person, our reply or not.
    const sortedLead = card && (card.suggested === 'lead' || rescued || card.person_id
      || Boolean(await activePersonFor(db, { email: card.contact_email })));
    if (card && card.state === 'new' && sortedLead && EMAIL.includes(card.channel) && Date.parse(sentAt) > Date.parse(card.received_at)) {
      processed = await processCard(db, card, sentAt, at);
      if (processed.personId) pid = processed.personId;
    } else if (card && card.person_id) pid = pid || card.person_id;
  }
  if (!pid) return { done: false, processed };
  // 07.12.2026: our mail from before the card had a person joins them; the question we answered is done
  if (inboundId) await linkThreadMail(db, pid, { inboundId, at });
  const closed = await closeAnswered(db, pid, { answeredAt: sentAt, how, at });
  // F2 (his pick 17.12.2026): they wrote, we replied = a two-way exchange; a Follow up made before their message is done
  const theirs = await lastTheyWroteBefore(db, pid, sentAt);
  if (theirs) await closeSteps(db, pid, { labels: [FOLLOW_UP], before: theirs, doneAt: sentAt, how: 'We wrote back and forth by email', at });
  const stage = await stageFromMail(db, pid, 'Contacted', { emailAt: sentAt, why: 'We replied.', at });
  const step = await followUpAfterReply(db, pid, sentAt, at);
  return { done: true, personId: pid, processed, stage, step, closed };
}

// ------------------------------------------------------- sent to agent --
// SENT TO AGENT (his picks 10.12.2026 "Yes, build this" and "Yes, build 222"). One place marks a person sent to an agent:
// the Done answer (src/server.js /to-agent) and the forward to the agent (afterForwardToAgent). Every open step closes as
// "Sent to agent", agent_at + agent_name are set, one History line. The person keeps their stage (never Not proceeding).
export async function markSentToAgent(db, personId, { agent = null, by = BY, at = nowIso(), origin = MANUAL, why = '' } = {}) {
  if (!personId) return { marked: false };
  for (const t of await db.prepare('SELECT id FROM tasks WHERE person_id = ? AND done_at IS NULL').all(personId)) {
    await db.prepare('UPDATE tasks SET done_at = ?, outcome = ? WHERE id = ? AND done_at IS NULL').run(at, 'Sent to agent', t.id);
  }
  await db.prepare('UPDATE people SET agent_at = ?, agent_name = ? WHERE id = ?').run(at, agent || null, personId);
  await logEvent(db, { personId, kind: 'status', direction: 'note', at, origin, actor: by,
    subject: 'Sent to agent', body: [agent ? `Agent: ${agent}` : '', why].filter(Boolean).join(' · ') });
  return { marked: true };
}

/** 222 (HIS RULE 08.12.2026): edu@ forwarded the conversation to the agent -> the person is Sent to agent by itself. A card
 *  still waiting becomes their lead first (the forward is a person's decision that this is a student); no follow-up step. */
export async function afterForwardToAgent(db, { inboundId = null, personId = null, sentAt, agent, at = nowIso() } = {}) {
  if (!sentAt || !agent) return { done: false };
  let pid = personId || null;
  if (inboundId) {
    const card = await db.prepare('SELECT id, state, channel, person_id, contact_email, received_at FROM inbound WHERE id = ?').get(Number(inboundId));
    if (card && card.person_id) pid = pid || card.person_id;
    else if (card && card.state === 'new' && EMAIL.includes(card.channel) && Date.parse(sentAt) > Date.parse(card.received_at)) {
      const r = await processCard(db, card, sentAt, at, { note: `forwarded to the agent (${agent.name || 'agent'})` });
      if (r.personId) pid = r.personId;
    }
  }
  if (!pid) return { done: false };
  const p = await db.prepare('SELECT agent_at FROM people WHERE id = ?').get(pid);
  if (p && p.agent_at) return { done: false, personId: pid, why: 'already sent to an agent' };
  await markSentToAgent(db, pid, { agent: agent.name || null, by: BY, at, origin: AUTOMATIC, why: `forwarded ${dm(sentAt)} - set by Intake` });
  return { done: true, personId: pid };
}

/** Called when a known person's email lands on their profile: after a reply of ours, they wrote back -> Follow-up. */
export async function afterTheirAnswer(db, { personId, at, body = '' } = {}) {
  if (!personId || !at) return { moved: false };
  const ids = (await db.prepare(`SELECT id FROM inbound WHERE person_id = ? AND channel IN ('gmail', 'email')`).all(personId)).map((r) => Number(r.id));
  const ours = await db.prepare(`SELECT MAX(sent_at) AS t FROM mail_sent WHERE COALESCE(direction, 'out') = 'out' AND sent_at < ?
    AND (person_id = ?${ids.length ? ` OR inbound_id IN (${ids.map(() => '?').join(',')})` : ''})`).get(at, personId, ...ids);
  if (!ours || !ours.t) return { moved: false, why: 'we have not replied' };
  // F2 (his pick 17.12.2026): we wrote, they wrote back = the follow-up happened; a Follow up made before our email is done
  await closeSteps(db, personId, { labels: [FOLLOW_UP], before: ours.t, doneAt: at, how: 'They answered our email', at: nowIso() });
  const topic = topicOf(body);
  return stageFromMail(db, personId, 'Follow-up', { emailAt: at, why: topic ? `They wrote back and asked about ${topic}.` : 'They wrote back.', at: nowIso() });
}

// --------------------------------------- tasks follow the correspondence --
// HIS RULE 07.12.2026: "the tasks and levels should match the intake from the correspondance ... make sure that the stages
// are automatically completed for the people in intake". Nobody ticks an answered question by hand:
//   - our reply (edu@'s sent mail, a colleague's own mailbox) closes the open "Answer the question" they wrote before it;
//   - an answered call with them closes "Answer the question" and "Call back" from before the call;
//   - a person who becomes Admitted or Not proceeding has their open steps closed (closeOnFinish);
//   - our sent mail in a conversation that later became somebody's lead is linked to that person (linkThreadMail).
// Each is one History line by Intake, with Undo (undoIntake). Only steps from BEFORE the reply close: a person who wrote
// again after it keeps their new step.
export const TASK_CLOSED = 'task_closed';
export const MAIL_LINKED = 'mail_linked';
export const ANSWERED_LABEL = 'Answer the question';   // = intake.js ANSWER_STEP (kept here: intake.js imports this file)
export const CALL_BACK_LABEL = 'Call back';            // = intake.js CALL_BACK_STEP
const CLOSED_OUTCOME = (how) => `Closed by Intake: ${how}`;

/** Close the open steps of the given labels that were due at or before `answeredAt`. Returns how many closed. */
export async function closeAnswered(db, personId, { answeredAt, how, labels = [ANSWERED_LABEL], at = nowIso() } = {}) {
  if (!personId || !answeredAt || !labels.length) return 0;
  const open = await db.prepare(`SELECT id, label, due_at, created_at FROM tasks WHERE person_id = ? AND done_at IS NULL
    AND label IN (${labels.map(() => '?').join(',')}) ORDER BY id`).all(personId, ...labels);
  // THEY WROTE AGAIN AFTER OUR ANSWER: their newest message, on any channel, decides; their new question stays open
  if (open.length && Date.parse(await lastTheyWrote(db, personId) || '') > Date.parse(answeredAt)) return 0;
  let n = 0;
  for (const t of open) {
    // ASKED = the earlier of made and due (15.12.2026, his pick "Fix auto-close"): "Move the date" pushes due_at into the
    // future, and reading due_at alone as "when they asked" left 10 answered questions open for weeks
    if (askedAt(t) && Date.parse(askedAt(t)) > Date.parse(answeredAt)) continue;
    await db.prepare('UPDATE tasks SET done_at = ?, outcome = ? WHERE id = ? AND done_at IS NULL').run(answeredAt, CLOSED_OUTCOME(how), t.id);
    await logEvent(db, { personId, kind: 'task', direction: 'note', at, origin: AUTOMATIC, actor: BY,
      subject: `Done: ${t.label}`, body: `${how} ${dm(answeredAt)} - set by Intake`,
      field: TASK_CLOSED, oldValue: String(t.id), newValue: 'done' });
    n++;
  }
  return n;
}

/** When the step's question was asked: the earlier of when the step was made and when it was due. */
export const askedAt = (t) => [t.created_at, t.due_at].filter(Boolean).sort((x, y) => Date.parse(x) - Date.parse(y))[0] || null;
/** Their newest message to us (their Inbox cards and the lines that joined them; our replies are not theirs), or null. */
async function lastTheyWrote(db, personId) {
  const r = await db.prepare(`SELECT MAX(t) AS t FROM (SELECT received_at AS t FROM inbound WHERE person_id = ?
    UNION ALL SELECT l.received_at AS t FROM inbound_line l JOIN inbound i ON i.id = l.inbound_id WHERE i.person_id = ? AND l.kind <> 'reply'
    UNION ALL SELECT sent_at AS t FROM mail_sent WHERE person_id = ? AND direction = 'in') x`).get(personId, personId, personId);
  return r && r.t ? r.t : null;
}

/** Their newest message to us before `t`, or null (the same sources as lastTheyWrote). */
async function lastTheyWroteBefore(db, personId, t) {
  const r = await db.prepare(`SELECT MAX(x.t) AS t FROM (SELECT received_at AS t FROM inbound WHERE person_id = ? AND channel IN ('gmail', 'email')
    UNION ALL SELECT l.received_at AS t FROM inbound_line l JOIN inbound i ON i.id = l.inbound_id WHERE i.person_id = ? AND l.kind <> 'reply'
    UNION ALL SELECT sent_at AS t FROM mail_sent WHERE person_id = ? AND direction = 'in') x WHERE x.t < ?`).get(personId, personId, personId, t);
  return r && r.t ? r.t : null;
}

/** F2 CATCH-UP (his pick 17.12.2026, the overdue audit: 80 open Follow ups had a two-way email thread after them): once a
 *  day, an open Follow up with both our email and theirs AFTER it was made is done as of the later of the two, one History
 *  line by Intake with Undo. Forwards are not ours to the person. Returns how many closed. */
export async function catchUpFollowUps(db, { at = nowIso() } = {}) {
  const open = await db.prepare('SELECT id, person_id, created_at FROM tasks WHERE done_at IS NULL AND label = ? AND created_at IS NOT NULL ORDER BY id').all(FOLLOW_UP);
  let n = 0;
  for (const t of open) {
    const ours = await db.prepare(`SELECT MAX(sent_at) AS t FROM mail_sent WHERE person_id = ? AND COALESCE(direction, 'out') = 'out' AND sent_at > ?
      AND NOT (COALESCE(subject, '') LIKE 'Fwd:%' OR COALESCE(subject, '') LIKE 'Fw:%')`).get(t.person_id, t.created_at);
    if (!ours || !ours.t) continue;
    const theirs = await lastTheyWrote(db, t.person_id);
    if (!theirs || Date.parse(theirs) <= Date.parse(t.created_at)) continue;
    const doneAt = Date.parse(theirs) > Date.parse(ours.t) ? theirs : ours.t;
    n += await closeSteps(db, t.person_id, { labels: [FOLLOW_UP], before: new Date(Date.parse(t.created_at) + 1).toISOString(), doneAt, how: 'We wrote back and forth by email', at });
  }
  return n;
}

/** CATCH-UP (15.12.2026, his pick "Fix auto-close"): an open "Answer the question" with a real edu@ reply after it was asked
 *  is closed as of that reply, one History line by Intake (Undo works), unless they wrote again after the reply. Hand-made
 *  steps the same, only with a real reply. Cheap: the open steps of one label, one read each. Returns how many closed. */
export async function catchUpAnswered(db, { at = nowIso() } = {}) {
  const open = await db.prepare('SELECT id, person_id, due_at, created_at FROM tasks WHERE done_at IS NULL AND label = ? ORDER BY id').all(ANSWERED_LABEL);
  let n = 0;
  for (const t of open) {
    const since = askedAt(t);
    if (!since) continue;
    const ids = (await db.prepare('SELECT id FROM inbound WHERE person_id = ?').all(t.person_id)).map((r) => Number(r.id));
    const reply = await db.prepare(`SELECT MAX(sent_at) AS t FROM mail_sent WHERE COALESCE(direction, 'out') = 'out' AND mailbox IS NULL
      AND sent_at > ? AND (person_id = ?${ids.length ? ` OR inbound_id IN (${ids.map(() => '?').join(',')})` : ''})`).get(since, t.person_id, ...ids);
    if (!reply || !reply.t) continue;
    n += await closeAnswered(db, t.person_id, { answeredAt: reply.t, how: 'We replied by email', at });
  }
  return n;
}

/** A person who became Admitted or Not proceeding: every step still open is closed, one History line each. */
export async function closeOnFinish(db, personId, status, { by = BY, at = nowIso() } = {}) {
  if (!['Admitted', 'Not proceeding'].includes(status)) return 0;
  const open = await db.prepare('SELECT id, label FROM tasks WHERE person_id = ? AND done_at IS NULL ORDER BY id').all(personId);
  for (const t of open) {
    await db.prepare('UPDATE tasks SET done_at = ?, outcome = ? WHERE id = ? AND done_at IS NULL').run(at, CLOSED_OUTCOME(`the person is ${status}`), t.id);
    await logEvent(db, { personId, kind: 'task', direction: 'note', at, origin: AUTOMATIC, actor: BY,
      subject: `Done: ${t.label}`, body: `The person is ${status}${by && by !== BY ? ' (' + by + ')' : ''} - set by Intake`,
      field: TASK_CLOSED, oldValue: String(t.id), newValue: 'done' });
  }
  return open.length;
}

/** CLOSE STEPS FROM A REAL EVENT (his picks F1/F2/F5, 17.12.2026: "tasks close and stages move automatically from the
 *  correspondence, never by hand"). The open steps of `labels` made before `before` close as of `doneAt`, one History line
 *  by Intake each with Undo (the TASK_CLOSED line undoIntake reverses). Returns how many closed. */
export async function closeSteps(db, personId, { labels, before, after = null, doneAt = before, how, at = nowIso() } = {}) {
  if (!personId || !before || !labels || !labels.length) return 0;
  const open = await db.prepare(`SELECT id, label, created_at FROM tasks WHERE person_id = ? AND done_at IS NULL
    AND label IN (${labels.map(() => '?').join(',')}) ORDER BY id`).all(personId, ...labels);
  let n = 0;
  for (const t of open) {
    if (!t.created_at || Date.parse(t.created_at) >= Date.parse(before)) continue;   // a step made after the event stays
    if (after && Date.parse(t.created_at) <= Date.parse(after)) continue;            // and, when asked, one made before a time
    await db.prepare('UPDATE tasks SET done_at = ?, outcome = ? WHERE id = ? AND done_at IS NULL').run(doneAt, CLOSED_OUTCOME(how), t.id);
    await logEvent(db, { personId, kind: 'task', direction: 'note', at, origin: AUTOMATIC, actor: BY,
      subject: `Done: ${t.label}`, body: `${how} ${dm(doneAt)} - set by Intake`,
      field: TASK_CLOSED, oldValue: String(t.id), newValue: 'done' });
    n++;
  }
  return n;
}

/** Our sent mail stored before its conversation had a person (the card was still waiting) gets that person now. */
export async function linkThreadMail(db, personId, { inboundId = null, threadKey = null, at = nowIso() } = {}) {
  if (!personId || (!inboundId && !threadKey)) return 0;
  const conds = [], args = [];
  if (inboundId) { conds.push('inbound_id = ?'); args.push(Number(inboundId)); }
  if (threadKey) { conds.push('thread_key = ?'); args.push(String(threadKey)); }
  const rows = await db.prepare(`SELECT id, sent_at, subject FROM mail_sent WHERE person_id IS NULL AND (${conds.join(' OR ')}) ORDER BY sent_at`).all(...args);
  for (const m of rows) {
    await db.prepare('UPDATE mail_sent SET person_id = ? WHERE id = ? AND person_id IS NULL').run(personId, m.id);
    await logEvent(db, { personId, kind: 'note', direction: 'note', at, origin: AUTOMATIC, actor: BY,
      subject: 'Our email joined this person', body: `The email of ${dm(m.sent_at)}${m.subject ? ' "' + String(m.subject).slice(0, 80) + '"' : ''} is in their conversation - set by Intake`,
      field: MAIL_LINKED, oldValue: String(m.id), newValue: personId });
  }
  return rows.length;
}

/** Undo one task close or mail link Intake made (a History line by Intake). */
export async function undoIntake(db, personId, eventId, by, at = nowIso()) {
  if (!by) return { error: 'who is undoing this?' };
  const e = await db.prepare(`SELECT id, field, old_value, subject FROM events WHERE id = ? AND person_id = ? AND origin = 'automatic'
    AND actor = ? AND field IN (?, ?)`).get(Number(eventId), personId, BY, TASK_CLOSED, MAIL_LINKED);
  if (!e) return { error: 'not something Intake did' };
  if (e.field === TASK_CLOSED) {
    const t = await db.prepare('SELECT id, label, done_at, outcome FROM tasks WHERE id = ? AND person_id = ?').get(Number(e.old_value), personId);
    if (!t || !t.done_at || !String(t.outcome || '').startsWith('Closed by Intake')) return { error: 'the step has changed since; change it by hand' };
    await db.prepare('UPDATE tasks SET done_at = NULL, outcome = NULL WHERE id = ?').run(t.id);
    await logEvent(db, { personId, kind: 'task', direction: 'note', at, origin: MANUAL, actor: by,
      subject: `Open again: ${t.label}`, body: 'Undo of the step Intake closed' });
    return { ok: true };
  }
  const m = await db.prepare('SELECT id FROM mail_sent WHERE id = ? AND person_id = ?').get(Number(e.old_value), personId);
  if (!m) return { error: 'the email has changed since' };
  await db.prepare('UPDATE mail_sent SET person_id = NULL WHERE id = ?').run(m.id);
  await logEvent(db, { personId, kind: 'note', direction: 'note', at, origin: MANUAL, actor: by,
    subject: 'Our email taken off this person', body: 'Undo of the email Intake joined' });
  return { ok: true };
}

// ------------------------------------------------------------------- Undo --
/** Undo one stage move Intake made: back to where it was, while the person is still where Intake put them. */
export async function undoStage(db, personId, eventId, by, at = nowIso()) {
  if (!by) return { error: 'who is undoing this?' };
  const e = await db.prepare(`SELECT id, old_value, new_value FROM events WHERE id = ? AND person_id = ? AND kind = 'status'
    AND origin = 'automatic' AND actor = ?`).get(Number(eventId), personId, BY);
  if (!e) return { error: 'not a stage Intake set' };
  const p = await db.prepare('SELECT status FROM people WHERE id = ?').get(personId);
  if (!p || p.status !== e.new_value) return { error: 'the stage has changed since; change it by hand' };
  await db.prepare('UPDATE people SET status = ? WHERE id = ?').run(e.old_value, personId);
  await logEvent(db, { personId, kind: 'status', direction: 'note', at, origin: MANUAL, actor: by,
    subject: `Status: ${e.new_value} -> ${e.old_value}`, body: 'Undo of the stage Intake set from the email',
    field: 'status', oldValue: e.new_value, newValue: e.old_value });
  return { ok: true, status: e.old_value };
}

/** Undo a card Intake processed: the card waits again. A person Intake made from it, that nobody has worked on since,
 *  is taken away again; a person who was already there keeps everything else. */
export async function undoCard(db, inboundId, by, at = nowIso()) {
  if (!by) return { error: 'who is undoing this?' };
  const card = await db.prepare(`SELECT id, state, person_id, processed_by FROM inbound WHERE id = ?`).get(Number(inboundId));
  if (!card || card.state !== 'qualified' || card.processed_by !== BY) return { error: 'not a card Intake processed' };
  const pid = card.person_id;
  const made = pid ? await db.prepare(`SELECT 1 AS x FROM events WHERE person_id = ? AND kind = 'create' AND actor = ?`).get(pid, BY) : null;
  const others = pid ? await db.prepare(`SELECT COUNT(*) AS n FROM events WHERE person_id = ? AND origin = 'manual' AND COALESCE(actor, '') <> ?`).get(pid, BY) : { n: 0 };
  const otherCards = pid ? await db.prepare(`SELECT COUNT(*) AS n FROM inbound WHERE person_id = ? AND id <> ?`).get(pid, card.id) : { n: 0 };
  if (made && (Number(others.n) || Number(otherCards.n))) return { error: 'somebody has worked on this person since; set them aside by hand' };
  return db.transaction(async (tx) => {
    await tx.prepare(`UPDATE inbound SET state = 'new', qualification = NULL, person_id = NULL, processed_by = NULL, processed_at = NULL WHERE id = ?`).run(card.id);
    if (made) {
      // what this step wrote goes (the same way the SIS merge removes a record, src/sync.js); anything else that points
      // at the person is unlinked, never deleted
      for (const t of ['events', 'tasks', 'field_values', 'consents', 'lifecycle_events']) await tx.prepare(`DELETE FROM ${t} WHERE person_id = ?`).run(pid);
      for (const t of ['mail_sent', 'documents', 'registrations', 'sim_events', 'pbx_calls', 'sis_applicants']) {
        await tx.prepare(`UPDATE ${t} SET person_id = NULL WHERE person_id = ?`).run(pid);
      }
      await tx.prepare('DELETE FROM people WHERE id = ?').run(pid);
    } else if (pid) {
      await logEvent(tx, { personId: pid, kind: 'note', direction: 'note', at, origin: MANUAL, actor: by,
        subject: 'Undo: the email card is back in the Inbox', body: '' });
    }
    return { ok: true, removedPerson: Boolean(made) };
  });
}

// ------------------------------------------------------- words and replies --
const STOP = new Set('un vai ir es ka par uz no ar kā kas lai to tas man jūs jums labdien sveiki paldies the and is are to of for in on a an i you we my your me be it this that with can could would please hello hi dear good day thank thanks regards'.split(' '));
export const words = (t) => new Set(String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)).map((w) => w.slice(0, 7)));
export function cleanReply(text) {
  let t = String(text || '').replace(/\r\n/g, '\n');
  // the quoted earlier mail
  t = t.split(/\n(On .{5,120} wrote:|.{0,40}\d{4}.{0,40}rakstīja:|-{2,} ?Forwarded|From: )/)[0];
  t = t.split('\n').filter((l) => !/^\s*>/.test(l)).join('\n');
  // the signature
  t = t.split(/\n\s*(Ar cieņu|Sincerely|Best regards|Kind regards|Regards|С уважением|--\s*$)/i)[0];
  const lines = t.split('\n');
  // the greeting that names the other person
  while (lines.length && (/^\s*$/.test(lines[0]) || /^\s*(labdien|labrīt|sveik|dear|hello|hi|good (morning|day|afternoon|evening)|здравствуйте|добрый)\b/i.test(lines[0]))) lines.shift();
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
// The Academy's suggested reply (pairs, suggestedReply) was REMOVED (27.11.2026, HIS DECISION "noņem draftus" on Ieva's
// feedback: the box was long to scroll past and its answer did not fit the email). words() and cleanReply() stay: the
// Training Centre mail uses them (src/tcmail.js, src/tcmailauto.js).
