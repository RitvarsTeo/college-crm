// CLIENT WORK (17.12.2026). The owner's picks: "Inside Clients" (a tab next to Companies and Client book), layout A (two send-out
// cards on top with the step counts, the chosen card's companies listed below) and "only b2b cliens for tc outreach" (no
// private people here). Picture: _pictures/tc_client_work_2026-12-17/index.html.
//
// Two groups, read from what Intake already holds, never typed by hand:
//   winback = trained with us (attendees > 0), the last course 2 to 5 years ago (2026: 2021-2024), and a contact with an email
//   new     = never trained, already contacted (status contacted / to_contact / met / focus), and a contact with an email
// Each company's step comes from what happened, never from a click: a letter of this send-out out (tc_sendout_letters, written
// by the send when it is wired; nothing sends from this file), then a reply from that company's contact (tc_mail in), then a
// meeting logged on the company (tc_activities digital_meeting / physical_meeting) after the first letter.
//
// WHAT THIS FILE NEVER DOES: send. The letter is a preview only; the send is wired later and only on the owner's "sūti".

export const STEPS = [['send', 'To send'], ['l1', 'Letter 1 sent'], ['l2', 'Letter 2 sent'], ['replied', 'They replied'], ['meeting', 'Meeting']];

export const SEGMENTS = {
  winback: { label: 'Win-back', rule: (y) => `last course ${y - 5}-${y - 2}, a contact with email` },
  new: { label: 'New clients', rule: () => 'contacted, never trained, a contact with email' },
};
const CONTACTED = ['contacted', 'to_contact', 'met', 'focus'];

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

const yearOf = (today) => Number(String(today || new Date().toISOString()).slice(0, 4));
const cleanCountry = (c) => (String(c || '').trim().toLowerCase() === 'total' ? '' : String(c || '').trim());

/** Every company in either group, with its first named contact that has an email (else its first one with an email). One read. */
async function candidates(db, Y) {
  const rows = await db.prepare(`SELECT c.id, c.name, c.country, c.status, l.y AS last, l.n AS trained, k.id AS contact_id, k.name AS person,
      k.position, k.email
    FROM tc_companies c
    JOIN (SELECT company_id, COALESCE(MIN(CASE WHEN name IS NOT NULL AND TRIM(name) <> '' THEN id END), MIN(id)) AS cid FROM tc_company_contacts
          WHERE archived_at IS NULL AND hidden_at IS NULL AND email IS NOT NULL AND email <> '' GROUP BY company_id) f ON f.company_id = c.id
    JOIN tc_company_contacts k ON k.id = f.cid
    LEFT JOIN (SELECT company_id, MAX(year) AS y, SUM(attendees) AS n FROM tc_company_courses WHERE attendees > 0 GROUP BY company_id) l
      ON l.company_id = c.id
    WHERE c.archived_at IS NULL AND c.hidden_at IS NULL`).all();
  const out = { winback: [], new: [] };
  for (const r of rows) {
    const last = r.last == null ? null : Number(r.last);
    const row = { id: Number(r.id), name: r.name, country: cleanCountry(r.country), person: r.person || '', position: r.position || '',
      contactId: Number(r.contact_id), email: String(r.email || '').trim().toLowerCase(), last, trained: Number(r.trained || 0) };
    if (last != null && last >= Y - 5 && last <= Y - 2) out.winback.push(row);
    else if (last == null && CONTACTED.includes(String(r.status || ''))) out.new.push(row);
  }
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
  const Y = yearOf(today);
  const key = SEGMENTS[seg] ? seg : 'winback';
  const all = await candidates(db, Y);
  const cards = [];
  let rows = [];
  for (const [k, s] of Object.entries(SEGMENTS)) {
    const step = await stepsOf(db, k, all[k]);
    const counts = Object.fromEntries(STEPS.map(([id]) => [id, 0]));
    for (const r of all[k]) counts[step.get(r.id) || 'send']++;
    cards.push({ key: k, label: s.label, rule: s.rule(Y), total: all[k].length, steps: counts });
    if (k === key) rows = all[k].map((r) => ({ id: r.id, name: r.name, country: r.country, person: r.person, position: r.position,
      last: r.last, trained: r.trained, step: step.get(r.id) || 'send' }));
  }
  const n = Math.max(1, Math.min(500, Number(size) || 50));
  return { seg: key, steps: STEPS, cards, total: rows.length, rows: rows.slice(0, n) };
}

/** The letter this company would get, filled with what Intake knows. A preview: nothing is sent. */
export async function letterFor(db, { seg, id, today } = {}) {
  const key = SEGMENTS[seg] ? seg : null;
  if (!key) return { error: 'Which group?' };
  const all = await candidates(db, yearOf(today));
  const r = all[key].find((x) => x.id === Number(id));
  if (!r) return { error: 'This company is not in this group.' };
  const first = String(r.person || '').trim().split(/\s+/)[0] || '[first name]';
  const fill = (t) => t.replaceAll('{first}', first).replaceAll('{last}', String(r.last ?? '[last year]')).replaceAll('{company}', r.name);
  const L = LETTERS[key];
  return { seg: key, company: { id: r.id, name: r.name }, to: { name: r.person, position: r.position }, subject: L.subject,
    body: L.body.map(fill) };
}
