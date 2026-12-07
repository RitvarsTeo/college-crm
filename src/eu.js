// EU OR NON-EU (the owner, 07.12.2026: "In statistics and reports and journeys we need to Distinguesh clearly EU from
// non-EU!!!!"; his source pick: "Read it from channels, use the telephone code and also have manual fix by hand if
// possible"). One rule for every screen, the reports and the download:
//   1. set by hand (people.eu_manual 'eu' | 'non-eu' | 'unknown')  - wins over everything
//   2. the nationality typed on the person
//   3. the citizenship a website form carried ("Citizenship: ..." on the person's Inbox messages)
//   4. the phone's calling code (+371 EU, +91 non-EU) - a hint, never a citizenship
//   5. nothing: Not known (counted under All only)

// The 27 EU countries: English name, ISO code, calling code, and the words people type for them.
export const EU_COUNTRIES = [
  ['Austria', 'AT', '43', ['austrian', 'österreich', 'austrija']],
  ['Belgium', 'BE', '32', ['belgian', 'belgique', 'belgië', 'beļģija']],
  ['Bulgaria', 'BG', '359', ['bulgarian', 'bulgārija']],
  ['Croatia', 'HR', '385', ['croatian', 'hrvatska', 'horvātija']],
  ['Cyprus', 'CY', '357', ['cypriot', 'kipra']],
  ['Czechia', 'CZ', '420', ['czech', 'czech republic', 'čehija']],
  ['Denmark', 'DK', '45', ['danish', 'dane', 'danmark', 'dānija']],
  ['Estonia', 'EE', '372', ['estonian', 'eesti', 'igaunija']],
  ['Finland', 'FI', '358', ['finnish', 'finn', 'suomi', 'somija']],
  ['France', 'FR', '33', ['french', 'francija']],
  ['Germany', 'DE', '49', ['german', 'deutschland', 'vācija']],
  ['Greece', 'GR', '30', ['greek', 'hellas', 'el', 'grieķija']],
  ['Hungary', 'HU', '36', ['hungarian', 'magyarország', 'ungārija']],
  ['Ireland', 'IE', '353', ['irish', 'īrija']],
  ['Italy', 'IT', '39', ['italian', 'italia', 'itālija']],
  ['Latvia', 'LV', '371', ['latvian', 'latvija', 'latvietis', 'latviete', 'lva']],
  ['Lithuania', 'LT', '370', ['lithuanian', 'lietuva', 'lietuvis', 'lietuvā', 'ltu']],
  ['Luxembourg', 'LU', '352', ['luxembourgish', 'luksemburga']],
  ['Malta', 'MT', '356', ['maltese']],
  ['Netherlands', 'NL', '31', ['dutch', 'the netherlands', 'holland', 'nīderlande']],
  ['Poland', 'PL', '48', ['polish', 'pole', 'polska', 'polija']],
  ['Portugal', 'PT', '351', ['portuguese', 'portugāle']],
  ['Romania', 'RO', '40', ['romanian', 'rumānija']],
  ['Slovakia', 'SK', '421', ['slovak', 'slovakian', 'slovākija']],
  ['Slovenia', 'SI', '386', ['slovenian', 'slovene', 'slovēnija']],
  ['Spain', 'ES', '34', ['spanish', 'españa', 'spānija']],
  ['Sweden', 'SE', '46', ['swedish', 'swede', 'sverige', 'zviedrija']],
].map(([name, iso, code, words]) => ({ name, iso, code, words }));

export const EU_CALLING_CODES = EU_COUNTRIES.map((c) => c.code);

const fold = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.,;]+$/, '');
const EU_WORDS = new Map();
for (const c of EU_COUNTRIES) for (const w of [c.name, c.iso, ...c.words]) EU_WORDS.set(fold(w), c.name);
// Words that say nothing: the same as an empty box.
const EMPTY_WORDS = new Set(['', '-', '?', 'n/a', 'na', 'none', 'unknown', 'not known', 'nav zināms', 'nezinu', 'other', 'cits']);

// A typed nationality or a form's citizenship, read: { eu, detail } or null when it says nothing.
export function euOfText(v) {
  const t = fold(v);
  if (EMPTY_WORDS.has(t)) return null;
  if (/\bnon[\s-]?eu\b|\bne[\s-]?es\b|third[\s-]country|outside (the )?eu/.test(t)) return { eu: false, detail: String(v).trim() };
  if (/^(eu|es|eu citizen|eu\/eea|eea)\b|european union/.test(t)) return { eu: true, detail: String(v).trim() };
  if (EU_WORDS.has(t)) return { eu: true, detail: EU_WORDS.get(t) };
  // two words (a demonym and a country, "Latvian citizen"): any EU word in it
  for (const part of t.split(/[\s,/;]+/)) if (EU_WORDS.has(part) && part.length > 2) return { eu: true, detail: EU_WORDS.get(part) };
  if (!/[a-zà-žа-я]/i.test(t)) return null;      // digits or marks only: says nothing
  return { eu: false, detail: String(v).trim() };
}

// The ITU zones: +1 and +7 are one digit, these are two, every other code is three.
const TWO_DIGIT = new Set(['20', '27', '30', '31', '32', '33', '34', '36', '39', '40', '41', '43', '44', '45', '46', '47', '48', '49',
  '51', '52', '53', '54', '55', '56', '57', '58', '60', '61', '62', '63', '64', '65', '66', '81', '82', '84', '86',
  '90', '91', '92', '93', '94', '95', '98']);
const callingCode = (digits) => (/^[17]/.test(digits) ? digits.slice(0, 1) : TWO_DIGIT.has(digits.slice(0, 2)) ? digits.slice(0, 2) : digits.slice(0, 3));

// The phone's calling code: { eu, detail: '+371' } or null. The first number only, when a box holds two.
export function euOfPhone(v) {
  const first = String(v ?? '').split(/[,;/]|\s{2,}/)[0];
  let s = first.replace(/[\s().\-]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (s.startsWith('+')) {
    const digits = s.slice(1).replace(/\D/g, '');
    if (digits.length < 6) return null;
    const code = callingCode(digits);
    return { eu: EU_CALLING_CODES.includes(code), detail: '+' + code };
  }
  // A Latvian number written without its code: 8 digits starting with 2 (mobile) or 6 (landline).
  if (/^[26]\d{7}$/.test(s)) return { eu: true, detail: '+371' };
  return null;
}

export const EU_MANUAL_VALUES = ['eu', 'non-eu', 'unknown'];

// THE ONE RULE (his pick 07.12.2026). person: { eu_manual, nationality, phone, country } where country is what a
// channel carried (the website form's Citizenship). -> { eu: true | false | null, from, detail }
export function euOf(person) {
  const p = person || {};
  const hand = fold(p.eu_manual);
  if (hand === 'eu') return { eu: true, from: 'hand', detail: null };
  if (hand === 'non-eu') return { eu: false, from: 'hand', detail: null };
  if (hand === 'unknown') return { eu: null, from: 'hand', detail: null };
  const nat = euOfText(p.nationality);
  if (nat) return { eu: nat.eu, from: 'nationality', detail: nat.detail };
  const ctry = euOfText(p.country);
  if (ctry) return { eu: ctry.eu, from: 'country', detail: ctry.detail };
  const ph = euOfPhone(p.phone);
  if (ph) return { eu: ph.eu, from: 'phone', detail: ph.detail };
  return { eu: null, from: null, detail: null };
}

// 'eu' | 'non-eu' | null, from a query value (?eu=eu). Anything else is All.
export const euWant = (v) => (v === 'eu' || v === 'non-eu' ? v : null);
export const euKey = (c) => (c.eu === true ? 'eu' : c.eu === false ? 'non-eu' : 'unknown');

// The citizenship a website form carried, per person: the newest "Citizenship: ..." line on their Inbox messages.
// ids: only these people (the rows a route already holds), so the read never grows past them; null = everybody.
// Ids as a SQL list of quoted literals (no arguments, so it drops into any query without moving the other placeholders).
// Plain concatenation on purpose: test/egress_scan.js reads string literals, and a template inside a template hides SQL.
const quoted = (id) => "'" + String(id).replace(/'/g, "''") + "'";
const sqlList = (ids) => '(' + (ids.length ? ids.map(quoted).join(',') : "''") + ')';
export async function formCountries(db, ids = null) {
  const out = new Map();
  if (Array.isArray(ids) && !ids.length) return out;
  const only = Array.isArray(ids) ? ' AND person_id IN ' + sqlList(ids) : '';
  let rows = [];
  try {
    rows = await db.prepare(`SELECT person_id, body FROM inbound WHERE person_id IS NOT NULL AND body LIKE '%Citizenship:%'${only}
      ORDER BY received_at DESC`).all();
  } catch { return out; }
  for (const r of rows) {
    if (out.has(r.person_id)) continue;
    const m = String(r.body || '').match(/^\s*Citizenship:\s*(.+)$/im);
    if (m) out.set(r.person_id, m[1].trim());
  }
  return out;
}

// Rows already read (with phone, nationality, eu_manual), each with its answer: no second read of people.
export async function euOfRows(db, rows) {
  const forms = await formCountries(db, rows.map((r) => r.id));
  return new Map(rows.map((r) => [r.id, euOf({ ...r, country: forms.get(r.id) })]));
}

// Every person's answer: Map id -> { eu, from, detail }. EGRESS (patch 215): a whole read of four short columns, so it is
// asked only while the switch is on EU or Non-EU, and kept 15 s per database (Home asks three routes at once); a change
// by hand clears it.
const EU_CACHE = new WeakMap();
const EU_CACHE_MS = 15000;
export async function euMap(db) {
  const hit = EU_CACHE.get(db);
  if (hit && Date.now() - hit.at < EU_CACHE_MS) return hit.map;
  const forms = await formCountries(db);
  const rows = await db.prepare('SELECT id, phone, nationality, eu_manual FROM people').all();
  const map = new Map();
  for (const r of rows) map.set(r.id, euOf({ ...r, country: forms.get(r.id) }));
  EU_CACHE.set(db, { at: Date.now(), map });
  return map;
}
export const euForget = (db) => EU_CACHE.delete(db);

// One person's answer (the person card's chip).
export async function euOfPerson(db, personId) {
  const r = await db.prepare('SELECT id, phone, nationality, eu_manual FROM people WHERE id = ?').get(personId);
  if (!r) return null;
  return euOf({ ...r, country: (await formCountries(db, [personId])).get(personId) });
}

// The ids on one side, as a SQL list (sqlList above). Empty side: a list nobody matches.
export function euIdsSql(map, want) {
  return sqlList([...map.entries()].filter(([, c]) => euKey(c) === want).map(([id]) => id));
}

// ` AND <col> IN (...)` for a query, or '' for All.
export async function euFilterSql(db, want, col) {
  if (!euWant(want)) return '';
  return ` AND ${col} IN ${euIdsSql(await euMap(db), want)}`;
}

// Change by hand (the person card's "Change"): writes the field and one History line, the signed-in user as actor.
export async function setEuManual(db, personId, value, actor, at) {
  const v = value === null || value === '' || value === 'auto' ? null : String(value);
  if (v !== null && !EU_MANUAL_VALUES.includes(v)) return { error: 'EU, Non-EU or Not known' };
  const p = await db.prepare('SELECT eu_manual FROM people WHERE id = ?').get(personId);
  if (!p) return { error: 'not found' };
  const before = p.eu_manual || null;
  if (before === v) return { changed: false };
  await db.prepare('UPDATE people SET eu_manual = ? WHERE id = ?').run(v, personId);
  euForget(db);
  const word = (x) => ({ eu: 'EU', 'non-eu': 'Non-EU', unknown: 'Not known' })[x] || 'automatic';
  await db.prepare(`INSERT INTO events (person_id,kind,channel,direction,occurred_at,subject,body,actor,origin,field,old_value,new_value)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(personId, 'edit', null, 'note', at, 'EU set by hand',
    `${word(before)} -> ${word(v)}`, actor || null, 'manual', 'eu_manual', before, v);
  return { changed: true };
}
