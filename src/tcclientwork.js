// CLIENT WORK (17.12.2026). The owner's picks: "Inside Clients" (a tab next to Companies and Client book), layout A (two send-out
// cards on top with the step counts, the chosen card's companies listed below) and "only b2b cliens for tc outreach" (no
// private people here). Picture: _pictures/tc_client_work_2026-12-17/index.html.
//
// Two groups, read from what Intake already holds, never typed by hand:
// HIS RULE 19.12.2026: "existing client we dont need them here. we talk about new clients and win-backs! win backs are those who
// havent sent any seafarer in the last 12 months." Whether and when a company sent a seafarer comes from N3 (src/tcn3.js: the
// stored tc_company_n3_links and one grouped read of n3.registrations); the 12 months roll (today minus 12 months).
//   existing = a linked N3 company has a seafarer starting since the cut-off (future bookings too): in neither list, counted
//   held     = a look-alike N3 company that sent someone since the cut-off waits for a person's check: in neither list, listed
//   winback  = trained with us (N3, or tc_company_courses attendees > 0), nothing since the cut-off, a contact with an email
//   new      = never trained (so no seafarer in the 12 months either), a contact with an email, and IN THE OUTREACH, whatever
//              the status: the outreach research contacts or a company picked after the criteria check (src/tcoutreach.js; his
//              words 21.12 "the outreach project is separate", 22.12 "check against our client outreach criteria", pick "16 + the 3")
// Each company's step comes from what happened, never from a click: a letter of this send-out out (tc_sendout_letters, written
// by the send when it is wired; nothing sends from this file), then a reply from that company's contact (tc_mail in), then a
// meeting logged on the company (tc_activities digital_meeting / physical_meeting) after the first letter.
//
// WHAT THIS FILE NEVER DOES: send. The letter is a preview only; the send is wired later and only on the owner's "sūti".

import { lastSentByTcCompany, n3LastSent } from './tcn3.js';
import { outreachIds } from './tcoutreach.js';

export const STEPS = [['send', 'To send'], ['l1', 'Letter 1 sent'], ['l2', 'Letter 2 sent'], ['replied', 'They replied'], ['meeting', 'Meeting']];

export const SEGMENTS = {
  winback: { label: 'Win-back', rule: (cut) => `trained with us, no seafarer since ${dmy(cut)}, a contact with email` },
  new: { label: 'New clients', rule: () => 'in the outreach, never trained with us, a contact with email' },
};
const dmy = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
/** Today minus 12 months, as YYYY-MM-DD (29.02 rolls to 01.03). */
export function cutOff(today) {
  const d = new Date(String(today || new Date().toISOString()).slice(0, 10) + 'T00:00:00Z');
  d.setUTCFullYear(d.getUTCFullYear() - 1);
  return d.toISOString().slice(0, 10);
}

// The letters: the owner's soft door-openers (TC Outreach 2026-12-16 letters_draft.md, agreed 11.12.2026). {..} that Intake
// cannot fill stays visible in brackets, so nobody can miss it.
export const LETTERS = {
  new: { subject: 'A short hello from Riga', body: [
    'Hello {first},',
    'I am Ritvars from Novikontas Training Centre in Riga. 2025 was a big year for us: 20,010 seafarers and technicians trained, 47% more in GWO wind safety than the year before, and gas operators now send whole groups to our LNG cargo simulators.',
    'I saw [their news, one line]. I would like to understand how you plan crew training for it.',
    'Would you have 20 minutes for a video call in January? No presentation, I mainly want to hear what matters to you.',
    'Best regards,\nRitvars Vilciņš\nNovikontas Training Centre'] },
  winback: { subject: 'It has been a while', body: [
    'Hello {first},',
    'Your crews trained with us in Riga until {last}. A lot has changed here since then: in 2025 we trained 20,010 seafarers and technicians, and we added [one change that fits their fleet].',
    'I would like to hear how crew training works for {company} today and what you need from a training centre now.',
    'Would 20 minutes on a video call in January suit you?',
    'Best regards,\nRitvars Vilciņš\nNovikontas Training Centre'] },
};

const cleanCountry = (c) => (String(c || '').trim().toLowerCase() === 'total' ? '' : String(c || '').trim());

/** Every company in either group, with its first named contact that has an email (else its first one with an email). One read. */
async function candidates(db, cut) {
  const n3Last = await n3LastSent(db);   // the one grouped N3 read
  if (!n3Last) return null;
  const sent = await lastSentByTcCompany(db, n3Last);   // N3 cannot be read here: no lists rather than a guess
  const rows = await db.prepare(`SELECT c.id, c.name, c.country, c.status, l.y AS last, l.n AS trained, k.id AS contact_id, k.name AS person,
      k.position, k.email
    FROM tc_companies c
    JOIN (SELECT company_id, COALESCE(MIN(CASE WHEN name IS NOT NULL AND TRIM(name) <> '' THEN id END), MIN(id)) AS cid FROM tc_company_contacts
          WHERE archived_at IS NULL AND hidden_at IS NULL AND email IS NOT NULL AND email <> '' GROUP BY company_id) f ON f.company_id = c.id
    JOIN tc_company_contacts k ON k.id = f.cid
    LEFT JOIN (SELECT company_id, MAX(year) AS y, SUM(attendees) AS n FROM tc_company_courses WHERE attendees > 0 GROUP BY company_id) l
      ON l.company_id = c.id
    WHERE c.archived_at IS NULL AND c.hidden_at IS NULL`).all();
  // look-alikes waiting for a person: held when that N3 company sent someone since the cut-off
  const looks = await db.prepare("SELECT n3_company_id, tc_company_id, n3_name FROM tc_company_n3_links WHERE how = 'review'").all();
  const held = new Map();
  for (const l of looks) {
    const d = n3Last.get(String(l.n3_company_id)) || '';
    if (d < cut) continue;
    const id = Number(l.tc_company_id);
    if (!held.has(id)) held.set(id, []);
    held.get(id).push({ n3Id: String(l.n3_company_id), n3Name: l.n3_name || '', last: d });
  }
  const outreach = await outreachIds(db);
  const out = { winback: [], new: [], existing: 0, held: [], unmatched: 0 };
  for (const r of rows) {
    const id = Number(r.id), n3 = sent.get(id) || null;
    if (n3 && n3 >= cut) { out.existing++; continue; }
    if (held.has(id)) { out.held.push({ id, name: r.name, looks: held.get(id) }); continue; }
    const courseYear = r.last == null ? null : Number(r.last);
    const last = n3 ? Math.max(Number(n3.slice(0, 4)), courseYear || 0) : courseYear;
    const row = { id, name: r.name, country: cleanCountry(r.country), person: r.person || '', position: r.position || '',
      contactId: Number(r.contact_id), email: String(r.email || '').trim().toLowerCase(), last, lastSent: n3, trained: Number(r.trained || 0) };
    if (last != null) out.winback.push(row);
    else if (outreach.has(id)) out.new.push(row);   // the outreach only, any status (his words 21.12 / 22.12)
    else continue;
    if (!n3) out.unmatched++;
  }
  out.held.sort((a, b) => a.name.localeCompare(b.name));
  out.winback.sort((a, b) => b.trained - a.trained || a.name.localeCompare(b.name));
  out.new.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/** The step of each company that has a letter of this group out; everyone else is still To send. */
async function stepsOf(db, seg, list) {
  const sent = await db.prepare('SELECT company_id, letter, at FROM tc_sendout_letters WHERE segment = ?').all(seg);
  const first = new Map(), most = new Map();
  for (const s of sent) {
    const id = Number(s.company_id);
    if (!first.has(id) || String(s.at) < first.get(id)) first.set(id, String(s.at));
    most.set(id, Math.max(most.get(id) || 0, Number(s.letter) || 1));
  }
  const step = new Map();
  if (!first.size) return step;
  const inList = list.filter((r) => first.has(r.id));
  const emails = [...new Set(inList.map((r) => r.email).filter(Boolean))];
  const replied = new Map();
  if (emails.length) {
    const mail = await db.prepare(`SELECT LOWER(from_addr) AS a, MAX(at) AS at FROM tc_mail WHERE direction = 'in' AND LOWER(from_addr) IN
      (${emails.map(() => '?').join(',')}) GROUP BY LOWER(from_addr)`).all(...emails);
    for (const m of mail) replied.set(m.a, String(m.at));
  }
  const ids = inList.map((r) => r.id);
  const meet = new Map();
  if (ids.length) {
    const acts = await db.prepare(`SELECT company_id, MAX(occurred_at) AS at FROM tc_activities WHERE kind IN ('digital_meeting', 'physical_meeting')
      AND company_id IN (${ids.map(() => '?').join(',')}) GROUP BY company_id`).all(...ids);
    for (const a of acts) meet.set(Number(a.company_id), String(a.at));
  }
  for (const r of inList) {
    const from = first.get(r.id);
    step.set(r.id, (meet.get(r.id) || '') > from ? 'meeting' : (replied.get(r.email) || '') > from ? 'replied' : most.get(r.id) >= 2 ? 'l2' : 'l1');
  }
  return step;
}

/** Both cards with their step counts, and the chosen card's companies (with their step). */
export async function clientWork(db, { seg = 'winback', size = 50, today } = {}) {
  const cut = cutOff(today);
  const key = SEGMENTS[seg] ? seg : 'winback';
  const all = await candidates(db, cut);
  if (!all) return { seg: key, steps: STEPS, cards: [], total: 0, rows: [], cut, n3: false };
  const cards = [];
  let rows = [];
  for (const [k, s] of Object.entries(SEGMENTS)) {
    const step = await stepsOf(db, k, all[k]);
    const counts = Object.fromEntries(STEPS.map(([id]) => [id, 0]));
    for (const r of all[k]) counts[step.get(r.id) || 'send']++;
    cards.push({ key: k, label: s.label, rule: s.rule(cut), total: all[k].length, steps: counts });
    if (k === key) rows = all[k].map((r) => ({ id: r.id, name: r.name, country: r.country, person: r.person, position: r.position,
      last: r.last, trained: r.trained, step: step.get(r.id) || 'send' }));
  }
  const n = Math.max(1, Math.min(500, Number(size) || 50));
  return { seg: key, steps: STEPS, cards, total: rows.length, rows: rows.slice(0, n), cut, n3: true,
    existing: all.existing, unmatched: all.unmatched, held: all.held };
}

/** The letter this company would get, filled with what Intake knows. A preview: nothing is sent. */
export async function letterFor(db, { seg, id, today } = {}) {
  const key = SEGMENTS[seg] ? seg : null;
  if (!key) return { error: 'Which group?' };
  const all = await candidates(db, cutOff(today));
  if (!all) return { error: 'N3 cannot be read just now.' };
  const r = all[key].find((x) => x.id === Number(id));
  if (!r) return { error: 'This company is not in this group.' };
  const first = String(r.person || '').trim().split(/\s+/)[0] || '[first name]';
  const fill = (t) => t.replaceAll('{first}', first).replaceAll('{last}', String(r.last ?? '[last year]')).replaceAll('{company}', r.name);
  const L = LETTERS[key];
  return { seg: key, company: { id: r.id, name: r.name }, to: { name: r.person, position: r.position }, subject: L.subject,
    body: L.body.map(fill) };
}
