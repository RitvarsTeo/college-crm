// THE TRAINING CENTRE EMAIL AUTOMATION (patch 172, 24.11.2026). His words "Make the same mechanism for TC email!": the Academy's
// email automation (patch 171, src/mailauto.js) for training@ in the Training Centre Inbox. His picks 24.11.2026 (through MASTER
// CONTROL, pictures TC_AUTO_1..5):
//   1. training@ replying in Gmail processes the card itself: onto the known company contact, else a new contact (or company); the
//      conversation moves to Handled with "B2B · added to <company> by Intake · Undo".
//   2. The rule, by who sent the email; the first row that fits decides, an address is matched whole:
//        1 already a contact of a company -> B2B onto them;
//        2 a private mailbox (gmail, inbox.lv, outlook, proton...) -> a PRIVATE PERSON: the card is handled when training@ answers and
//          nothing is created (his words 24.11.2026: "we have private clients in n3!!!", his pick "Stays in Inbox only", and
//          "for private clients for now the intake will be a communication hub": the card holds the whole conversation, findable);
//        3 a company address whose domain is a company's website or another contact's address, or one company named like the
//          domain -> B2B a new contact there;
//        4 a company address Intake does not know -> B2B: Intake creates the company, named after the domain (his pick "B");
//        5 never a client: Novikontas, no-reply and system senders, Google, LinkedIn, invoices, CVs, suppliers -> nothing.
//   3. The course the email names goes on the company's history line (topics).
//   4. A waiting email is late after one working day; a Follow up 7 days after our reply when nothing is planned.
//   (from when: every conversation training@ answered from 25.10.2026 on, his final answer "Back to 25.10")
//   5. They write back after our reply: a History line "They wrote back and asked about <topic>". No levels (removed 24.11.2026).
//   6. A suggested reply from training@'s answers to emails like it, to Copy. Intake NEVER sends, drafts or changes Gmail.
// Every row Intake writes is recorded in tc_mail_auto; Undo takes it back and puts the card back in the Inbox.
import { cachedAll } from './tcreadcache.js';
import { PRIVATE, SYSTEM_SENDER, cleanReply, words, dm } from './mailauto.js';
import { emailShown } from './emailtext.js';
import { deadlinesFor } from './intake.js';
import * as tc from './tc.js';
import crypto from 'node:crypto';
import { localDate } from './bizday.js';

export const BY = 'Intake';
export const FOLLOW_UP = 'Follow up';
export const SILENCE_DAYS = 7;
const PER_RUN = 40;                      // conversations processed in one run (the rest the next run)
const low = (s) => String(s || '').trim().toLowerCase();
const nowIso = () => new Date().toISOString();
const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const day = (iso) => new Date(iso).toISOString().slice(0, 10);
const plusDays = (iso, d) => new Date(Date.parse(iso) + d * 86400000).toISOString();
const domainOf = (addr) => low(addr).split('@')[1] || '';

// row 6: never a client
const OWN = /(^|\.)novikontas\.(org|lv|com)$/i;
const NEVER_DOMAINS = /(^|\.)(google\.com|youtube\.com|linkedin\.com|facebook\.com|facebookmail\.com|meta\.com|instagram\.com|microsoft\.com|office\.com|outlook\.office365\.com|apple\.com|amazon\.\w+|visma\.\w+|tilda\.\w+|mailchimp\.com|mcsv\.net|hubspot\.\w+|zoom\.us|teams\.microsoft\.com|canva\.com|dropbox\.com|docusign\.\w+|paypal\.\w+|stripe\.com|swedbank\.\w+|seb\.\w+|citadele\.\w+|luminor\.\w+|lattelecom\.\w+|tet\.lv|bite\.lv|lmt\.lv|vid\.gov\.lv|gov\.lv)$/i;
const NEVER_TEXT = [
  [/rēķin|invoice|sąskait|payment reminder|apmaksas atgādin|parād/i, 'an invoice'],
  [/attached cv|curriculum vitae|\bmy cv\b|vacanc|vakanc|job application|darba pieteikum|apply for the position/i, 'a CV or job application'],
  [/unsubscribe|newsletter|webinar|special offer for your|we are a supplier|our services include|partnership proposal/i, 'a supplier or newsletter'],
];
// more private mailboxes than the Academy list names (the dry run of 24.11.2026 found msn.com becoming a company)
const PRIVATE_MORE = /@(pm\.me|proton\.me|msn\.com|windowslive\.com|mail\.com|email\.com|ymail\.com|rocketmail\.com|zoho\.com|tutanota\.\w+|tuta\.io|inbox\.ru|rambler\.ru|abv\.bg|onet\.pl|libero\.it|orange\.fr|wanadoo\.fr|t-online\.de|freenet\.de|online\.de|hotmail\.\w+|outlook\.\w+|live\.\w+|yahoo\.\w+(\.\w+)?|icloud\.com|me\.com|mac\.com|ukr\.net|i\.ua|meta\.ua|bigmir\.net|inbox\.lt|one\.lt|takas\.lt|mail\.ee|hot\.ee|online\.no|start\.no|telia\.\w+)$/i;

// the courses the Training Centre teaches, as people write them (the topic of a company's History line)
const COURSES = [
  ['GWO BST', /gwo\W{0,3}(bst|basic safety)/i], ['GWO ART', /gwo\W{0,3}(art|advanced rescue)/i], ['GWO', /\bgwo\b/i],
  ['BOSIET', /bosiet/i], ['FOET', /\bfoet\b/i], ['HUET', /\bhuet\b/i], ['CA-EBS', /ca\W?ebs/i],
  ['OPITO ERRV', /errv/i], ['OPITO', /opito/i], ['STCW refresher', /stcw\W{0,20}(refresh|atjauno|update)|(refresh|atjauno)\w*\W{0,20}stcw/i],
  ['STCW Basic Safety', /stcw\W{0,20}basic|basic safety|pamatdroš/i], ['STCW', /\bstcw\b/i], ['Banksman', /banksman|slinger/i],
  ['First aid', /first aid|pirm(ā|a) palīdz/i], ['Fire fighting', /fire ?fight|ugunsdzēs/i], ['Crowd management', /crowd/i],
];
const ASKS = [['the price', /price|cost|cena|cik maksā|quote|quotation|piedāvāj|offer/i], ['the dates', /\bdates?\b|datum|when (is|does|will)|kad (notiek|sāk|būs)/i],
  ['free places', /places|vietas|seats/i], ['the documents', /certificate|sertifik|document|dokument/i]];
export function coursesIn(text) { const t = String(text || ''); const out = []; for (const [n, r] of COURSES) if (r.test(t) && !out.some((x) => x.startsWith(n) || n.startsWith(x))) out.push(n); return out; }
export function topicOf(text) {
  const c = coursesIn(text), a = ASKS.filter(([, r]) => r.test(String(text || ''))).map(([n]) => n);
  return [...c, ...a].slice(0, 3).join(', ') || null;
}

/** Row 6: is this no client at all? { never: reason } or null. */
export function neverAClient(addr, text = '') {
  const a = low(addr), d = domainOf(a);
  if (!a || !d) return { never: 'no address' };
  if (OWN.test(d)) return { never: 'Novikontas' };
  if (SYSTEM_SENDER.test(a.split('@')[0])) return { never: 'a system sender' };
  if (NEVER_DOMAINS.test(d)) return { never: 'a system or supplier' };
  for (const [r, w] of NEVER_TEXT) if (r.test(String(text || ''))) return { never: w };
  return null;
}
const hostOf = (w) => low(w).replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').split(/[/?#:]/)[0];
const sameSite = (host, dom) => Boolean(host && dom) && (host === dom || dom.endsWith('.' + host) || host.endsWith('.' + dom));
/** A company named after its domain: nordexample-shipping.com -> "Nordexample Shipping". */
// patch 179 (24.11.2026, we.utt.edu.tt became "Edu"): a generic second level (edu, ac, gov, co, com ...) is skipped, and a short name
// (up to 4 letters) is an abbreviation, written in capitals ("UTT")
const GENERIC_SECOND = /^(co|com|org|net|edu|ac|gov|ltd|plc|sch|mil|nhs|gob|or|ne|go)$/;
export function nameFromDomain(dom) {
  const parts = low(dom).split('.');
  const base = parts.length > 2 && GENERIC_SECOND.test(parts[parts.length - 2]) ? parts[parts.length - 3] : parts[parts.length - 2] || parts[0];
  if (base.length <= 4 && !/[-_]/.test(base)) return base.toUpperCase();
  return base.split(/[-_]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}
/** Does the company name key begin with these letters as whole words, spaces ignored? ("duna marine shipping", "dunamarine") */
export function startsAsWords(key, letters) {
  let n = 0;
  for (let i = 0; i < key.length; i++) {
    if (key[i] === ' ') continue;
    if (key[i] !== letters[n]) return false;
    n++;
    if (n === letters.length) return i + 1 === key.length || key[i + 1] === ' ';
  }
  return false;
}

/** THE RULE: who sent it decides. { segment: 'b2b' | 'b2c', rule, companyId?, contactId?, domain } or { never } / { ask }. b2c = a private person. */
export async function classify(db, addr, text = '') {
  const a = low(addr), dom = domainOf(a);
  const k = await db.prepare(`SELECT k.id, k.company_id FROM tc_company_contacts k JOIN tc_companies c ON c.id = k.company_id
    WHERE k.archived_at IS NULL AND c.archived_at IS NULL AND LOWER(k.email) = ? ORDER BY k.id LIMIT 1`).get(a);
  if (k) return { segment: 'b2b', rule: 'contact', companyId: Number(k.company_id), contactId: Number(k.id), domain: dom };
  const never = neverAClient(a, text);
  if (never) return never;
  if (PRIVATE.test(a) || PRIVATE_MORE.test(a)) return { segment: 'b2c', rule: 'mailbox', domain: dom };
  // row 4: the domain is one company's website, or another contact's address there (never a shared mailbox domain: row 3 is before)
  const sites = (await cachedAll(db, 'companies', `SELECT id, website FROM tc_companies WHERE archived_at IS NULL AND website IS NOT NULL AND website <> ''`))
    .filter((c) => sameSite(hostOf(c.website), dom)).map((c) => Number(c.id));
  const byMail = (await db.prepare(`SELECT DISTINCT k.company_id FROM tc_company_contacts k JOIN tc_companies c ON c.id = k.company_id
    WHERE k.archived_at IS NULL AND c.archived_at IS NULL AND LOWER(k.email) LIKE ?`).all('%@' + dom)).map((r) => Number(r.company_id));
  const ids = [...new Set([...sites, ...byMail])];
  if (ids.length === 1) return { segment: 'b2b', rule: 'domain', companyId: ids[0], domain: dom };
  if (ids.length > 1) return { ask: 'more than one company has this domain; a person decides' };
  // row 4, by name (the dry run of 24.11.2026: chemgas.nl and "Chemgas Shipping B.V." with no website): one company whose name
  // starts with the domain's name is that company; two or more are a person's choice; a short name (under 4 letters) never matches
  // patch 179: spaces ignored ("Duna Marine" is dunamarine.com, the dry run's miss of 24.11.2026)
  const base = tc.nameKey(nameFromDomain(dom)).replace(/ /g, '');
  if (base && base.length >= 4) {
    const named = (await db.prepare(`SELECT id, name_key FROM tc_companies WHERE archived_at IS NULL AND REPLACE(name_key, ' ', '') LIKE ?`).all(base + '%'))
      .filter((r) => startsAsWords(String(r.name_key || ''), base)).map((r) => Number(r.id));
    if (named.length === 1) return { segment: 'b2b', rule: 'domain', companyId: named[0], domain: dom };
    if (named.length > 1) return { ask: 'more than one company has this name; a person decides' };
  }
  return { segment: 'b2b', rule: 'new_company', domain: dom };
}

// ------------------------------------------------------------------------------------------------ the run --
async function threadMail(db, thread) {
  return db.prepare('SELECT id, direction, from_addr, from_name, subject, body, at, seen_at, seen_by FROM tc_mail WHERE thread_id = ? ORDER BY at, id').all(thread);
}
const shown = (m) => clip(emailShown(m.body || ''), 600);
const lineFor = (m, name, earlierOut) => m.direction === 'out'
  ? `training@ replied: ${clip(cleanReply(emailShown(m.body || '')), 600)}`
  : earlierOut ? `They wrote back${topicOf(emailShown(m.body || '')) ? ' and asked about ' + topicOf(emailShown(m.body || '')) : ''}: ${shown(m)}`   // what they newly wrote, not the old subject
    : `Email from ${name}${m.subject ? ': ' + clip(m.subject, 200) + '.' : ':'} ${shown(m)}`;

async function writeCompanyLines(db, auto, msgs, name, wrote, at = nowIso()) {
  let out = msgs.some((m) => m.direction === 'out' && auto.logged_to && String(m.at) <= String(auto.logged_to));
  for (const m of msgs) {
    if (auto.logged_to && String(m.at) <= String(auto.logged_to)) { if (m.direction === 'out') out = true; continue; }
    const r = await db.prepare(`INSERT INTO tc_activities (company_id, contact_id, kind, occurred_at, topics, body, actor, origin) VALUES (?,?,?,?,?,?,?,?)`)
      .run(auto.company_id, auto.contact_id || null, 'email', m.at, topicOf([m.subject, m.body].join(' ')), lineFor(m, name, out), BY, 'automatic');
    wrote.activities.push(Number(r.lastInsertRowid));
    if (m.direction === 'out') out = true;
    await followUpMeets(db, auto.company_id, m, at);   // HIS PICKS 17.12.2026: the mail decides the open follow-up
  }
  const last = msgs[msgs.length - 1];
  if (last) await db.prepare('UPDATE tc_companies SET last_contact_at = ? WHERE id = ? AND (last_contact_at IS NULL OR last_contact_at < ?)').run(last.at, auto.company_id, last.at);
}
// A FOLLOW-UP IS REAL (HIS RULE + PICKS 17.12.2026: "overdue in Intake must be real overdue"; 77 of 141 open follow-ups had a
// later mail with the company, none closed). A follow-up Intake made is decided by the next mail with that company, on any thread:
//   - training@ writes to them after it was made -> it closes by itself, with a History line naming that mail;
//   - they write to us after it was made and nobody answered yet -> it becomes "Answer them", due one working day after their mail
//     (the Inbox's own lateness rule), a real job, not a stale follow-up.
// Only Intake's own follow-ups: a contact a person planned (My week) is theirs to log.
export const ANSWER_THEM = 'Answer them';
const OURS = [FOLLOW_UP, ANSWER_THEM];
const subjectOf = (m) => (m.subject ? ` "${clip(m.subject, 120)}"` : '');
export async function followUpMeets(db, companyId, m, at = nowIso()) {
  if (!companyId || !m || !m.at) return null;
  const t = await db.prepare(`SELECT id, label, created_at FROM tc_tasks WHERE company_id = ? AND done_at IS NULL AND created_by = ?
    AND label IN (?, ?) ORDER BY id DESC LIMIT 1`).get(companyId, BY, ...OURS);
  if (!t || String(m.at) <= String(t.created_at)) return null;
  if (m.direction === 'out') {
    const note = `${t.label} closed by itself: training@ wrote to them on ${dm(m.at)}${subjectOf(m)}`;
    await db.prepare('UPDATE tc_tasks SET done_at = ?, outcome = ? WHERE id = ? AND done_at IS NULL').run(at, note, t.id);
    await db.prepare(`INSERT INTO tc_activities (company_id, kind, occurred_at, body, actor, origin) VALUES (?,?,?,?,?,?)`)
      .run(companyId, 'note', at, note, BY, 'automatic');
    return { closed: Number(t.id) };
  }
  if (t.label === FOLLOW_UP) {
    const due = day(lateAt(m.at));
    await db.prepare('UPDATE tc_tasks SET label = ?, due_at = ? WHERE id = ? AND done_at IS NULL').run(ANSWER_THEM, due, t.id);
    await db.prepare(`INSERT INTO tc_activities (company_id, kind, occurred_at, body, actor, origin) VALUES (?,?,?,?,?,?)`)
      .run(companyId, 'note', at, `Follow up became "Answer them": they wrote on ${dm(m.at)}${subjectOf(m)} and nobody has answered yet`, BY, 'automatic');
    return { answer: Number(t.id) };
  }
  return null;
}

// THE ONE-OFF PASS (HIS PICK 17.12.2026: "One-off pass closing the 77 B, with the same History line, after a backup of only the
// touched rows"). An admin sees the plan first (GET, read only, with its hash); POST with that hash writes it: the touched task rows are
// copied into tc_task_backups first, then each open Intake follow-up that a later mail or a logged contact shows done is closed with a
// History line, and each where only they wrote since becomes "Answer them" due today. Nothing else changes.
const CONTACT_KINDS = ['call', 'email', 'physical_meeting', 'digital_meeting', 'contact'];
export async function reconcilePlan(db) {
  const open = await db.prepare(`SELECT t.id, t.company_id, t.label, t.due_at, t.created_at, c.name AS company FROM tc_tasks t
    JOIN tc_companies c ON c.id = t.company_id WHERE t.done_at IS NULL AND t.created_by = ? AND t.label IN (?, ?) AND c.archived_at IS NULL
    ORDER BY t.id`).all(BY, ...OURS);
  const close = [], answer = [];
  let stays = 0;
  for (const t of open) {
    const mail = await db.prepare(`SELECT m.direction, m.at, m.subject FROM tc_mail m JOIN tc_mail_auto a ON a.thread_id = m.thread_id
      WHERE a.company_id = ? AND a.undone_at IS NULL AND m.at > ? ORDER BY m.at LIMIT 200`).all(t.company_id, t.created_at);
    const out = mail.find((m) => m.direction === 'out');
    const logged = await db.prepare(`SELECT kind, occurred_at, actor FROM tc_activities WHERE company_id = ? AND origin = 'manual'
      AND kind IN (${CONTACT_KINDS.map(() => '?').join(',')}) AND occurred_at > ? ORDER BY occurred_at LIMIT 1`).get(t.company_id, ...CONTACT_KINDS, t.created_at);
    const base = { id: Number(t.id), companyId: Number(t.company_id), company: t.company, label: t.label, due: t.due_at, created: String(t.created_at).slice(0, 10) };
    if (out || logged) {
      const byMail = out && (!logged || String(out.at) <= String(logged.occurred_at));
      const note = byMail ? `${t.label} closed by itself: training@ wrote to them on ${dm(out.at)}${subjectOf(out)}`
        : `${t.label} closed by itself: ${logged.actor || 'a colleague'} logged a ${String(logged.kind).replace('_', ' ')} on ${dm(logged.occurred_at)}`;
      close.push({ ...base, note });
    } else if (mail.some((m) => m.direction === 'in') && t.label === FOLLOW_UP) {
      const lastIn = mail.filter((m) => m.direction === 'in').pop();
      answer.push({ ...base, note: `Follow up became "Answer them": they wrote on ${dm(lastIn.at)}${subjectOf(lastIn)} and nobody has answered yet` });
    } else stays++;
  }
  const hash = crypto.createHash('sha256').update(JSON.stringify({ close: close.map((r) => [r.id, r.note]), answer: answer.map((r) => [r.id, r.note]) })).digest('hex').slice(0, 12);
  return { open: open.length, close, answer, stays, hash };
}
export async function reconcileApply(db, { hash, by, at = nowIso(), today = localDate(new Date(at)) } = {}) {
  if (!by) throw new tc.TcInputError('Who is running this?');
  const plan = await reconcilePlan(db);
  if (!hash || hash !== plan.hash) throw new tc.TcInputError(`The plan changed since it was shown (now ${plan.hash}); nothing was written.`);
  const ids = [...plan.close, ...plan.answer].map((r) => r.id);
  if (!ids.length) return { closed: 0, answer: 0, backup: null, hash };
  return db.transaction(async (tx) => {
    const rows = await tx.prepare(`SELECT * FROM tc_tasks WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    const b = await tx.prepare('INSERT INTO tc_task_backups (at, by_name, why, rows) VALUES (?,?,?,?)')
      .run(at, by, `before the follow-up pass ${hash}: ${plan.close.length} closed, ${plan.answer.length} to Answer them`, JSON.stringify(rows));
    let closed = 0, answered = 0;
    for (const r of plan.close) {
      closed += Number((await tx.prepare('UPDATE tc_tasks SET done_at = ?, outcome = ? WHERE id = ? AND done_at IS NULL').run(at, r.note, r.id)).changes || 0);
      await tx.prepare('INSERT INTO tc_activities (company_id, kind, occurred_at, body, actor, origin) VALUES (?,?,?,?,?,?)').run(r.companyId, 'note', at, r.note, BY, 'automatic');
    }
    for (const r of plan.answer) {
      answered += Number((await tx.prepare('UPDATE tc_tasks SET label = ?, due_at = ? WHERE id = ? AND done_at IS NULL').run(ANSWER_THEM, today, r.id)).changes || 0);
      await tx.prepare('INSERT INTO tc_activities (company_id, kind, occurred_at, body, actor, origin) VALUES (?,?,?,?,?,?)').run(r.companyId, 'note', at, r.note, BY, 'automatic');
    }
    if (closed !== plan.close.length || answered !== plan.answer.length) throw new Error(`changed ${closed}/${plan.close.length} and ${answered}/${plan.answer.length}; rolled back`);
    return { closed, answer: answered, backup: Number(b.lastInsertRowid), hash };
  });
}

/** pick 4: nothing planned -> "Follow up" 7 days after our last reply (a company task) */
async function followUp(db, auto, lastOut, wrote, at) {
  if (!lastOut) return;
  const due = day(plusDays(lastOut.at, SILENCE_DAYS));
  if (auto.segment !== 'b2b') return;   // a private person: nothing to plan in Intake (N3 holds private clients)
  // HIS PICK 17.12.2026: never a follow-up that is already past due on the day it is made (the read-back of old mail made 77 such)
  if (due < day(at)) return;
  const open = await db.prepare('SELECT id FROM tc_tasks WHERE company_id = ? AND done_at IS NULL').get(auto.company_id);
  if (open) return;
  const c = await db.prepare('SELECT pic_name FROM tc_companies WHERE id = ?').get(auto.company_id);
  const r = await db.prepare('INSERT INTO tc_tasks (company_id, contact_id, label, due_at, owner, created_at, created_by, kind) VALUES (?,?,?,?,?,?,?,?)')
    .run(auto.company_id, auto.contact_id || null, FOLLOW_UP, due, (c && c.pic_name) || null, at, BY, 'email');
  wrote.tasks.push(Number(r.lastInsertRowid));
}
const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

/** One conversation training@ answered: who it is (the rule), the client, the whole conversation into their history. */
async function processThread(db, thread, msgs, at) {
  const ins = msgs.filter((m) => m.direction === 'in');
  const first = ins[0], lastIn = ins[ins.length - 1];
  const text = ins.map((m) => [m.subject, m.body].join(' ')).join('\n');
  const cls = await classify(db, lastIn.from_addr, text);
  if (!cls.segment) return { processed: false, why: cls.never || cls.ask };
  const name = lastIn.from_name || first.from_name || lastIn.from_addr;
  const made = {}, wrote = { activities: [], history: [], tasks: [] };
  const auto = { thread_id: thread, segment: cls.segment, rule: cls.rule, company_id: cls.companyId || null, contact_id: cls.contactId || null, private_id: null, logged_to: null };
  if (cls.segment === 'b2b') {
    if (cls.rule === 'new_company') {
      try { auto.company_id = (await tc.addCompany(db, { name: nameFromDomain(cls.domain), website: cls.domain }, BY)).id; made.company = true; }
      catch (e) { if (e && e.id) auto.company_id = Number(e.id); else throw e; }
    }
    if (!auto.contact_id) {
      const had = await db.prepare('SELECT id FROM tc_company_contacts WHERE company_id = ? AND LOWER(email) = ? AND archived_at IS NULL').get(auto.company_id, low(lastIn.from_addr));
      if (had) auto.contact_id = Number(had.id);
      else { auto.contact_id = (await tc.addContact(db, auto.company_id, { name: lastIn.from_name || '', email: low(lastIn.from_addr) }, BY)).id; made.contact = true; }
    }
    await writeCompanyLines(db, auto, msgs, name, wrote, at);
  }
  // a private person (b2c): nothing is created; the card is handled and keeps the whole conversation (src/tcmail.js mailCards)
  await followUp(db, auto, [...msgs].reverse().find((m) => m.direction === 'out'), wrote, at);
  auto.logged_to = msgs[msgs.length - 1].at;
  await db.prepare(`UPDATE tc_mail SET seen_at = ?, seen_by = ? WHERE thread_id = ? AND direction = 'in' AND seen_at IS NULL`).run(at, BY, thread);
  await db.prepare(`INSERT INTO tc_mail_auto (thread_id, segment, rule, company_id, contact_id, private_id, made, wrote, logged_to, at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(thread, auto.segment, auto.rule, auto.company_id, auto.contact_id, auto.private_id, JSON.stringify(made), JSON.stringify(wrote), auto.logged_to, at);
  return { processed: true, ...auto, made };
}

/** A conversation Intake already processed: what came after, into the same history; answered again -> handled again. */
async function carryOn(db, auto, msgs, at) {
  const fresh = msgs.filter((m) => String(m.at) > String(auto.logged_to || ''));
  if (!fresh.length) return false;
  const wrote = parse(auto.wrote, { activities: [], history: [], tasks: [] });
  const lastIn = [...msgs].reverse().find((m) => m.direction === 'in');
  const name = (lastIn && (lastIn.from_name || lastIn.from_addr)) || '';
  const before = { activities: wrote.activities.length, history: wrote.history.length };
  if (auto.segment === 'b2b') await writeCompanyLines(db, auto, msgs, name, wrote, at);
  const lastOut = [...msgs].reverse().find((m) => m.direction === 'out');
  if (lastOut && lastIn && String(lastOut.at) > String(lastIn.at)) {
    await followUp(db, auto, lastOut, wrote, at);
    await db.prepare(`UPDATE tc_mail SET seen_at = ?, seen_by = ? WHERE thread_id = ? AND direction = 'in' AND seen_at IS NULL`).run(at, BY, auto.thread_id);
  }
  await db.prepare('UPDATE tc_mail_auto SET wrote = ?, logged_to = ? WHERE thread_id = ?').run(JSON.stringify(wrote), msgs[msgs.length - 1].at, auto.thread_id);
  return wrote.activities.length > before.activities || (auto.segment !== 'b2b' && fresh.length > 0);
}

/** After each training@ read (src/sync.js syncTcMail): process what training@ answered; carry on what Intake already holds. */
// BACK TO 25.10 (his FINAL answer 24.11.2026 "Back to 25.10", replacing "From release on"): every conversation training@ answered from
// 25.10.2026 on is processed, the read-back included; each with Undo, nothing deleted. What training@ answered before 25.10 is
// never processed. The start is kept in sync_state 'tc_mail_auto_from' (written once, by the first run).
export const START = 'tc_mail_auto_from';
export const FROM_DAY = '2026-10-25T00:00:00.000Z';
export async function startOf(db, at = nowIso()) {
  const row = await db.prepare('SELECT value FROM sync_state WHERE name = ?').get(START);
  if (row && row.value) return row.value;
  await db.prepare('INSERT INTO sync_state (name, value, ran_at, detail) VALUES (?,?,?,?)').run(START, FROM_DAY, at, JSON.stringify({ why: 'his answer "Back to 25.10"' }));
  return FROM_DAY;
}
export async function processTcMail(db, { at = nowIso(), limit = PER_RUN } = {}) {
  const res = { processed: 0, b2b: 0, b2c: 0, madeCompany: 0, left: 0, carried: 0, before: 0, skipped: 0 };
  const from = await startOf(db, at);
  // patch 188 (26.11.2026, the database's monthly transfer): only what a run can act on is read. Each open conversation comes with its
  // newest reply; a whole conversation (bodies) is read only when something in it is newer than what Intake already handled.
  // 15.12.2026 (the Supabase alert at 2.61 of 5 GB): the run still read every open conversation, every skip and every automation
  // (~173 KB, 66 runs a day: nearly all of cron:gmail-poll). The same rules now decide in the database (WHICH below), and only the
  // conversations a run can act on come back, with one row of counts for what it passes over.
  const OPEN = `(SELECT m.thread_id, MAX(m.at) AS last_in,
      (SELECT MAX(o.at) FROM tc_mail o WHERE o.thread_id = m.thread_id AND o.direction = 'out') AS last_out
    FROM tc_mail m WHERE m.direction = 'in' AND m.seen_at IS NULL GROUP BY m.thread_id)`;
  // newest = the later of their last message and ours; 'act' = a conversation the loop below works on, 'before' = answered before
  // the start, 'skip' = left to a person with nothing new, null = nothing to do (Undo, not answered yet, nothing new since Intake wrote it)
  const NEWEST = `CASE WHEN t.last_out IS NOT NULL AND t.last_out > t.last_in THEN t.last_out ELSE t.last_in END`;
  const WHICH = `CASE
      WHEN a.thread_id IS NOT NULL THEN (CASE WHEN a.undone_at IS NULL AND ${NEWEST} > COALESCE(a.logged_to, '') THEN 'act' END)
      WHEN t.last_out IS NULL OR NOT (t.last_out > t.last_in) THEN NULL
      WHEN t.last_out < ? THEN 'before'
      WHEN s.thread_id IS NOT NULL AND ${NEWEST} <= s.last_at THEN 'skip'
      ELSE 'act' END`;
  const FROM_OPEN = `FROM ${OPEN} t LEFT JOIN tc_mail_auto a ON a.thread_id = t.thread_id LEFT JOIN tc_mail_skip s ON s.thread_id = t.thread_id`;
  const n = await db.prepare(`SELECT SUM(CASE WHEN w = 'before' THEN 1 ELSE 0 END) AS n_before, SUM(CASE WHEN w = 'skip' THEN 1 ELSE 0 END) AS n_skip
    FROM (SELECT ${WHICH} AS w ${FROM_OPEN}) x`).get(String(from));
  res.before += Number((n && n.n_before) || 0); res.skipped += Number((n && n.n_skip) || 0);
  const open = await db.prepare(`SELECT * FROM (SELECT t.thread_id, ${WHICH} AS w, s.thread_id AS skip_id ${FROM_OPEN}) x WHERE w = 'act'
    ORDER BY thread_id`).all(String(from));
  const autos = new Map(open.length ? (await db.prepare(`SELECT a.* FROM tc_mail_auto a WHERE a.thread_id IN (${open.map(() => '?').join(',')})`)
    .all(...open.map((o) => o.thread_id))).map((a) => [a.thread_id, a]) : []);
  const skips = new Set(open.filter((o) => o.skip_id).map((o) => o.thread_id));
  for (const o of open) {
    const a = autos.get(o.thread_id);
    if (res.processed + res.carried >= limit) { res.left++; continue; }
    const msgs = await threadMail(db, o.thread_id);
    if (a) { if (await carryOn(db, a, msgs, at)) res.carried++; continue; }
    const r = await processThread(db, o.thread_id, msgs, at);   // like the Academy (src/mailauto.js processCard): the steps commit one by one
    if (r.processed) { res.processed++; res[r.segment]++; if (r.made && r.made.company) res.madeCompany++; }
    else {
      res.skipped++;
      const last = String(msgs[msgs.length - 1].at);
      if (skips.has(o.thread_id)) await db.prepare('UPDATE tc_mail_skip SET why = ?, last_at = ?, at = ? WHERE thread_id = ?').run(r.why || null, last, at, o.thread_id);
      else await db.prepare('INSERT INTO tc_mail_skip (thread_id, why, last_at, at) VALUES (?,?,?,?)').run(o.thread_id, r.why || null, last, at);
    }
  }
  // a processed conversation where only training@ wrote since (no new mail from outside): its reply into the history too
  const quiet = await db.prepare(`SELECT a.* FROM tc_mail_auto a WHERE a.undone_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM tc_mail m WHERE m.thread_id = a.thread_id AND m.direction = 'in' AND m.seen_at IS NULL)
    AND EXISTS (SELECT 1 FROM tc_mail o WHERE o.thread_id = a.thread_id AND o.direction = 'out' AND o.at > COALESCE(a.logged_to, ''))`).all();
  for (const a of quiet) { if (await carryOn(db, a, await threadMail(db, a.thread_id), at)) res.carried++; }
  return res;
}

// --------------------------------------------------------------------------------------------------- Undo --
/** Undo: the card is back in the Inbox; what Intake wrote is taken away; what Intake made is archived (nothing is deleted
 *  that a person touched: a company or contact somebody worked on since stays, with a note). */
export async function undoTc(db, key, by, at = nowIso()) {
  if (!by) return { error: 'Who is undoing this?' };
  const thread = String(key || '').startsWith('m:') ? String(key).slice(2) : '';
  const a = thread ? await db.prepare('SELECT * FROM tc_mail_auto WHERE thread_id = ?').get(thread) : null;
  if (!a || a.undone_at) return { error: 'This is not a conversation Intake processed.' };
  const made = parse(a.made, {}), wrote = parse(a.wrote, { activities: [], history: [], tasks: [] });
  return db.transaction(async (tx) => {
    // nothing in the Training Centre is deleted (security_guards (e)): what Intake made is archived when nobody worked on it since,
    // Intake's lines stay as the record of the emails, its Follow up is closed with the outcome "Undo", and a line says who undid it
    const ids = (l) => (l || []).map(Number).filter(Boolean);
    const any = async (sql, ...p) => Number((await tx.prepare(sql).get(...p)).n) > 0;
    let kept = false;
    if (a.segment === 'b2b') {
      // a company Intake made: archived when no person did anything on it; a contact Intake made: when no person did anything with them
      const companyTouched = await any(`SELECT COUNT(*) AS n FROM tc_activities WHERE company_id = ? AND COALESCE(actor, '') <> ?`, a.company_id, BY)
        || await any(`SELECT COUNT(*) AS n FROM tc_tasks WHERE company_id = ? AND COALESCE(created_by, '') <> ?`, a.company_id, BY);
      const contactTouched = await any(`SELECT COUNT(*) AS n FROM tc_activities WHERE contact_id = ? AND COALESCE(actor, '') <> ?`, a.contact_id || 0, BY);
      if (made.company && !companyTouched) {
        await tx.prepare('UPDATE tc_company_contacts SET archived_at = ? WHERE company_id = ? AND archived_at IS NULL').run(at, a.company_id);
        await tx.prepare('UPDATE tc_companies SET archived_at = ?, archived_by = ? WHERE id = ? AND archived_at IS NULL').run(at, by, a.company_id);
      } else if (made.contact && !contactTouched) {
        await tx.prepare('UPDATE tc_company_contacts SET archived_at = ? WHERE id = ? AND archived_at IS NULL').run(at, a.contact_id);
        if (made.company) kept = true;
      } else if (made.company || made.contact) kept = true;
    }
    for (const id of ids(wrote.tasks)) await tx.prepare(`UPDATE tc_tasks SET done_at = ?, outcome = 'Undo' WHERE id = ? AND done_at IS NULL AND created_by = ?`).run(at, id, BY);
    const note = `Undo by ${by}: the email conversation is back in the Inbox`;
    if (a.segment === 'b2b') await tx.prepare(`INSERT INTO tc_activities (company_id, contact_id, kind, occurred_at, body, actor, origin) VALUES (?,?,?,?,?,?,?)`).run(a.company_id, a.contact_id || null, 'note', at, note, by, 'manual');
    await tx.prepare(`UPDATE tc_mail SET seen_at = NULL, seen_by = NULL WHERE thread_id = ? AND direction = 'in' AND seen_by = ?`).run(thread, BY);
    await tx.prepare('UPDATE tc_mail_auto SET undone_at = ?, undone_by = ? WHERE thread_id = ?').run(at, by, thread);
    return { ok: true, kept };
  });
}

// The Training Centre's suggested reply (pairs, tcSuggestedReply) was REMOVED (patch 200, 27.11.2026, HIS DECISION "Yes, remove
// in TC too", after "noņem draftus" for the Academy).

/** Late (pick 4): an email from outside not answered one working day after it came (the Academy's email rule). */
export const lateAt = (iso) => deadlinesFor('gmail', iso).lateAt;
