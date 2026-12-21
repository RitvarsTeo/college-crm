// SHARED NUMBERS (his rule 21.12.2026, "MAKE A SAFEGUARD"): a phone number held by 3 or more different people or Inbox
// cards is not anybody's own number (an office line, an agency, a switchboard). It is never used to say who somebody is
// (src/identity.js contactMatcher) and never written onto a person (src/intake.js), whether or not it is in config
// phoneFilter.ownNumbers. A number is compared on its last 8 digits, as everywhere else.
//
// A HOLDER is one person, or one card nobody is linked to yet. A card linked to a person counts as that person; an unlinked
// card counts as its sender (their email, else their own phone), so one student's three emails are one holder, not three.
// Once a day (notifyTick) every number is counted: the result is kept in sync_state for the Admin bar, and each newly
// shared number queues one email to the admins, "Shared number: whose is it?", with counts only.

export const SHARED_MIN = 3;
const TAIL = 8;
export const tailOf = (v) => String(v ?? '').replace(/\D/g, '').slice(-TAIL);
const likeTail = (t) => `%${[...t].join('%')}%`;
const holderKey = (r) => (r.person_id ? 'p:' + r.person_id
  : r.card_person ? 'p:' + r.card_person
    : r.card_email ? 'e:' + String(r.card_email).trim().toLowerCase()
      : tailOf(r.card_phone).length === TAIL ? 't:' + tailOf(r.card_phone)
        : 'c:' + r.inbound_id);

const FV_SQL = `SELECT f.person_id, f.inbound_id, f.value, i.person_id AS card_person, i.contact_email AS card_email, i.contact_phone AS card_phone
  FROM field_values f LEFT JOIN inbound i ON i.id = f.inbound_id WHERE f.field = 'phone'`;

/** Every holder of one number: 'p:<person>', 'e:<sender email>', 't:<sender phone>' or 'c:<card>' keys. */
export async function phoneHolders(db, phone) {
  const t = tailOf(phone);
  const keys = new Set();
  if (t.length < TAIL) return keys;
  for (const r of await db.prepare('SELECT id, phone FROM people WHERE phone LIKE ?').all(likeTail(t))) if (tailOf(r.phone) === t) keys.add('p:' + r.id);
  for (const r of await db.prepare(`${FV_SQL} AND f.value LIKE ?`).all(likeTail(t))) if (tailOf(r.value) === t) keys.add(holderKey(r));
  return keys;
}

/** Shared: held by SHARED_MIN or more holders. Never anybody's evidence. */
export async function isSharedPhone(db, phone) {
  return (await phoneHolders(db, phone)).size >= SHARED_MIN;
}

/** Before a number is written onto a person: would that make it (or is it already) shared? The person and the card the
 *  value came from are not counted against it. */
export async function sharedForWrite(db, phone, { personId = null, inboundId = null } = {}) {
  const keys = await phoneHolders(db, phone);
  keys.delete('p:' + personId);
  if (inboundId != null) {
    const card = await db.prepare('SELECT id AS inbound_id, person_id AS card_person, contact_email AS card_email, contact_phone AS card_phone FROM inbound WHERE id = ?').get(inboundId);
    if (card) keys.delete(holderKey(card));
  }
  return keys.size >= SHARED_MIN - 1;
}

/** Every shared number, counted: [{ tail, holders, people, cards }], most holders first. Read only. */
export async function sharedNumbers(db) {
  const by = new Map();
  const add = (t, key) => { if (t.length !== TAIL) return; if (!by.has(t)) by.set(t, new Set()); by.get(t).add(key); };
  for (const r of await db.prepare("SELECT id, phone FROM people WHERE phone IS NOT NULL AND phone <> ''").all()) add(tailOf(r.phone), 'p:' + r.id);
  for (const r of await db.prepare(FV_SQL).all()) add(tailOf(r.value), holderKey(r));
  return [...by.entries()].filter(([, k]) => k.size >= SHARED_MIN)
    .map(([tail, k]) => ({ tail, holders: k.size, people: [...k].filter((x) => x.startsWith('p:')).length, cards: [...k].filter((x) => !x.startsWith('p:')).length }))
    .sort((a, b) => b.holders - a.holders);
}

export const SHARED_STATE = 'shared_numbers';
const rigaDay = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Europe/Riga' });

/** The daily self-check: once per Riga day, count every shared number and keep the result for the Admin bar. Returns the
 *  list when it ran, null when it already ran today. */
export async function sharedNumbersCheck(db, { now = new Date(), force = false } = {}) {
  const prev = await db.prepare('SELECT ran_at FROM sync_state WHERE name = ?').get(SHARED_STATE);
  if (!force && prev && rigaDay(prev.ran_at) === rigaDay(now)) return null;
  const list = await sharedNumbers(db);
  const detail = { numbers: list.length, people: list.reduce((n, x) => n + x.people, 0), cards: list.reduce((n, x) => n + x.cards, 0), list };
  await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES (?, ?, ?, ?)
    ON CONFLICT (name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at, detail = excluded.detail`)
    .run(SHARED_STATE, String(list.length), now.toISOString(), JSON.stringify(detail));
  return list;
}

/** What the Admin bar reads: the last check, or null. */
export async function sharedNumbersState(db) {
  const r = await db.prepare('SELECT ran_at, detail FROM sync_state WHERE name = ?').get(SHARED_STATE);
  if (!r) return null;
  let d = {};
  try { d = JSON.parse(r.detail || '{}'); } catch { d = {}; }
  return { checkedAt: r.ran_at, numbers: Number(d.numbers) || 0, people: Number(d.people) || 0, cards: Number(d.cards) || 0, list: Array.isArray(d.list) ? d.list : [] };
}
