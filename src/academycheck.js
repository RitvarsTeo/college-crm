// THE ACADEMY DAILY CHECK (safeguard B, Ritvars 08.12.2026 via Intake MASTER; rule: Academy Intake = only prospective-student
// conversations). READ ONLY: it lists, it never changes anything. Every OPEN Academy Inbox card and every person made in the last
// 7 days that looks like no student:
//   - a company or school address (a domain that is not a free mail provider and not ours),
//   - an address that is a Training Centre company contact (tc_company_contacts),
//   - the same mail also reached training@ (tc_mail) from somebody who is not an Academy person.
// The script (scripts/academy_daily_check.mjs) reads the rows; this file only decides, so it is tested without a database.

const FREE = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|proton|protonmail|pm|gmx|web|mail|email|inbox|yandex|ya|rambler|bk|list|ukr|i|meta|wp|o2|interia|onet|seznam|centrum|abv|rediffmail|qq|163|126|naver|zoho|tutanota|one|apollo|tvnet|e-pasts|delfi|hot|libero|virgilio|laposte|orange|free|sfr|t-online|freenet|btinternet|sky|comcast|att|verizon)\.[a-z.]+$/;
const low = (s) => String(s || '').trim().toLowerCase();
export const domainOf = (e) => low(e).split('@')[1] || '';
export const isFreeMail = (e) => FREE.test(domainOf(e));
const OURS = ['novikontas.org', 'novikontas.lv'];
const ours = (e) => OURS.includes(domainOf(e));
const TEN_MIN = 10 * 60 * 1000;

/**
 * cards: open Inbox cards { id, contact_name, contact_email, received_at }
 * people: made in the last 7 days { id, name, email, created_at }
 * tcContacts: Training Centre contact addresses (lower case)
 * tcMail: training@ mail from outside { from_addr, at }
 * academyEmails: addresses of every Academy person (lower case)
 * Returns { flagged: [{ kind, id, name, email, at, why: [...] }], checked: { cards, people } }.
 */
export function academyCheck({ cards = [], people = [], tcContacts = [], tcMail = [], academyEmails = [] } = {}) {
  const contacts = new Set(tcContacts.map(low));
  const academy = new Set(academyEmails.map(low));
  const tcBy = new Map();
  for (const m of tcMail) { const a = low(m.from_addr); if (!tcBy.has(a)) tcBy.set(a, []); tcBy.get(a).push(Date.parse(m.at)); }
  const reasons = (email, at, { isPerson }) => {
    const e = low(email);
    if (!e || ours(e)) return [];
    const why = [];
    if (!isFreeMail(e)) why.push(`a company or school address (${domainOf(e)})`);
    if (contacts.has(e)) why.push('a Training Centre company contact');
    const times = tcBy.get(e) || [];
    if (isPerson ? times.length : (!academy.has(e) && times.some((t) => Math.abs(t - Date.parse(at)) <= TEN_MIN))) {
      why.push(isPerson ? 'also writes to training@' : 'the same mail also reached training@');
    }
    return why;
  };
  const flagged = [];
  for (const c of cards) {
    const why = reasons(c.contact_email, c.received_at, { isPerson: false });
    if (why.length) flagged.push({ kind: 'CARD', id: c.id, name: c.contact_name || '', email: low(c.contact_email), at: c.received_at, why });
  }
  for (const p of people) {
    const why = reasons(p.email, p.created_at, { isPerson: true });
    if (why.length) flagged.push({ kind: 'PERSON', id: p.id, name: p.name || '', email: low(p.email), at: p.created_at, why });
  }
  return { flagged, checked: { cards: cards.length, people: people.length } };
}

/** Plain lines for MASTER to read: one header, one line per flag. */
export function checkLines(result, today) {
  const day = (s) => { const d = new Date(s); return Number.isNaN(+d) ? '' : `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
  // audit 10.12.2026 (G): what Intake set aside by itself in the last 24 hours, with its reason, so a student set aside by
  // mistake is seen the next morning (Bring back on the card). Only when the caller passes them.
  const asides = Array.isArray(result.asides) ? result.asides : null;
  const head = `ACADEMY DAILY CHECK ${today}: ${result.checked.cards} open cards, ${result.checked.people} people made in 7 days, ${result.flagged.length} look like no student${
    asides ? `, ${asides.length} set aside by Intake in 24 h` : ''}`;
  return [head, ...result.flagged.map((f) => `${f.kind} ${f.id} ${day(f.at)} ${f.name} <${f.email}>: ${f.why.join('; ')}`),
    ...(asides || []).map((a) => `ASIDE ${a.id} ${day(a.processed_at)} ${a.contact_name || ''} <${String(a.contact_email || '').toLowerCase()}>: ${
      [a.archive_reason, a.archive_note].filter(Boolean).join(' - ')}`)];
}
