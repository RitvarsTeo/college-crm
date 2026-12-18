// TRAINING CENTRE (19.10.2026): the client companies, read and written.
//
// The owner's picks, 19.10.2026: ONE Intake with two halves; the Training Centre half holds every client company with
// its people, its courses per year, every communication, and the next communication with a date. "Active clients" =
// any company with any course ever (a course line with at least one delegate). Every Training Centre person sees ALL
// companies; the person in charge is a filter. Intake is the master for contacts.
//
// The design is _training-centre/BACKEND_PROPOSAL.md: tc_ tables in the same schema (src/db.js), nothing hard deleted
// (archived_at), statuses and areas checked here against config/tc.json, never by a database CHECK.
//
// Pure data functions: every one takes the database first, so the tests drive them with no server.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { localDate } from './bizday.js';
import { accountIndex, matchAccount, picChoices, picLabels, isMine, meKeys, foldName } from './tcpic.js';
import { rowsStampAll, sameDb } from './tcreadcache.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const TC = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'tc.json'), 'utf8'));

// NO CLIENT LEVELS (24.11.2026, his decision "Yes, remove"): the old level column stays in the database, unread. These ids are
// only what the Excel import may still find in its Status column; a company is written with defaults.noStatus and never shown one.
export const STATUS_IDS = ['not_contacted', 'to_contact', 'contacted', 'met', 'focus'];
export const AREA_IDS = TC.areas.map((a) => a.id);
export const KIND_IDS = TC.activityKinds.map((k) => k.id);
export const MEETING_IDS = ['physical_meeting', 'digital_meeting', 'exhibition'];

export class TcInputError extends Error {}
const bad = (msg) => { throw new TcInputError(msg); };

// ------------------------------------------------------------------ small rules --

/** Lower case, accents folded, & read as and, punctuation and spaces collapsed, a trailing legal form dropped. */
const LEGAL = ['sp z o o', 'sp zoo', 'b v', 'a s', 'o u', 'sia', 'as', 'ab', 'oy', 'oyj', 'bv', 'nv', 'gmbh', 'ltd', 'limited', 'llc',
  'inc', 'plc', 'sa', 'srl', 'spa', 'aps', 'asa', 'uab', 'ou', 'ag', 'kg', 'co', 'company'];
export function nameKey(name) {
  let t = String(name ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/["'`„“”«»‘’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  for (let again = true; again;) {
    again = false;
    for (const l of LEGAL) {
      if (t.length > l.length + 1 && t.endsWith(' ' + l)) { t = t.slice(0, -(l.length + 1)).trim(); again = true; }
    }
  }
  return t;
}

const clip = (v, n = 2000) => { const s = String(v ?? '').trim(); return s ? s.slice(0, n) : null; };
export const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(String(v) + 'T00:00:00Z'));
export function addDays(ymd, n) {
  const d = new Date(String(ymd) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** Today and the last day of "this week" (today plus weekDays - 1), as Riga days. */
export function tcWindow(now = new Date()) {
  const today = localDate(now);
  return { today, weekEnd: addDays(today, Math.max(1, Number(TC.weekDays) || 7) - 1) };
}
// A GROUP'S TOTAL ROW (the owner, 20.10.2026): the Excel holds a few groups twice, once per subsidiary and once more as a
// company with country "TOTAL" whose delegates repeat the subsidiaries'. Such a row stays, unchanged and openable, and is
// found by its name in the search; it is left out of every figure that sums or counts, and out of the lists those figures
// open, so nothing is counted twice. Its next contact and its information to send are real work and stay in Needs you.
export const isTotalRow = (country) => String(country ?? '').trim().toUpperCase() === 'TOTAL';
const NOT_TOTAL_SQL = `upper(trim(coalesce(c.country, ''))) <> 'TOTAL'`;
const dueGroup = (due, w) => (!due ? 'none' : due < w.today ? 'over' : due <= w.weekEnd ? 'week' : 'later');
const nowIso = () => new Date().toISOString();

// ------------------------------------------------------------------ reading --

/** Every company that is not archived, with what every screen counts: areas, delegates, the open next step. */
/** Every live company as the screens count it (exported for src/tchome.js). */
export const companyFacts = (db) => companyRows(db);
// ONE COMPANY READ, REUSED (the owner's pick "TC pages lighter", 29.10.2026): every TC page read every company, course and
// task again, about 0.9 MB a page from the database. ALWAYS FRESH (16.12.2026, his pick, the same check as src/tcreadcache.js):
// the rows are reused only while they are PROVABLY the same as a fresh read. The check is an md5 over every row each of the
// reads below returns, worked out in the database in one round trip (one short row back); any change by anybody reads fresh
// at once, and there is no time window. Each caller gets its own copies.
// info_to_send is only ever shown as "something to send": the database says yes or no, not the whole text
// hidden_at: flagged, hidden until approved (src/tcadd.js)
const COMPANY_SQL = `SELECT id, name, name_key, country, city, pic_name, pic_email,
    CASE WHEN TRIM(COALESCE(info_to_send, '')) <> '' THEN 1 ELSE 0 END AS info_flag, last_contact_at, created_at
    FROM tc_companies WHERE archived_at IS NULL AND hidden_at IS NULL`;
const AREA_SQL = `SELECT a.company_id, a.area FROM tc_company_areas a
    JOIN tc_companies c ON c.id = a.company_id WHERE c.archived_at IS NULL`;
const COURSE_SQL = `SELECT k.company_id, k.year, k.attendees, k.course_codes FROM tc_company_courses k
    JOIN tc_companies c ON c.id = k.company_id WHERE c.archived_at IS NULL`;
const TASK_SQL = `SELECT t.id, t.company_id, t.due_at, t.label, t.owner FROM tc_tasks t
    JOIN tc_companies c ON c.id = t.company_id WHERE t.done_at IS NULL AND c.archived_at IS NULL`;
const USER_SQL = 'SELECT id, email FROM crm_users';
const FAMILY_SQL = `SELECT m.family_id, m.company_id, p.name AS parent FROM tc_family_members m JOIN tc_families f ON f.id = m.family_id
    JOIN tc_companies p ON p.id = f.parent_id WHERE m.ended_at IS NULL AND f.ended_at IS NULL`;
const ROWS_SQLS = [COMPANY_SQL, AREA_SQL, COURSE_SQL, TASK_SQL, USER_SQL, FAMILY_SQL];
let ROWS_CACHE = null;   // { db, stamp, rows }
async function companyRows(db) {
  const stamp = await rowsStampAll(db, ROWS_SQLS);
  const C = ROWS_CACHE;
  if (!(C && C.db === sameDb(db) && C.stamp === stamp)) {
    ROWS_CACHE = { db: sameDb(db), stamp, rows: await readCompanyRows(db) };
  }
  return ROWS_CACHE.rows.map((r) => ({ ...r, areas: [...r.areas], years: { ...r.years }, next: r.next ? { ...r.next } : null }));
}
async function readCompanyRows(db) {
  const companies = await db.prepare(COMPANY_SQL).all();
  const areaRows = await db.prepare(AREA_SQL).all();
  const courseRows = await db.prepare(COURSE_SQL).all();
  const taskRows = await db.prepare(TASK_SQL + ' ORDER BY t.due_at').all();
  const areas = new Map(); for (const r of areaRows) { if (!areas.has(r.company_id)) areas.set(r.company_id, []); areas.get(r.company_id).push(r.area); }
  const courses = new Map(); for (const r of courseRows) { if (!courses.has(r.company_id)) courses.set(r.company_id, []); courses.get(r.company_id).push(r); }
  const tasks = new Map(); for (const r of taskRows) if (!tasks.has(r.company_id)) tasks.set(r.company_id, r);
  // the person in charge's account (src/tcpic.js): a linked company filters and counts by the account, not the spelling
  const users = new Map((await db.prepare(USER_SQL).all()).map((u) => [String(u.email).toLowerCase(), String(u.id)]));
  // its family (src/tcfam.js, 28.10.2026): the parent's name and how many companies are in it
  const fam = new Map(), famSize = new Map();
  const famRows = await db.prepare(FAMILY_SQL).all();
  for (const r of famRows) famSize.set(Number(r.family_id), (famSize.get(Number(r.family_id)) || 0) + 1);
  for (const r of famRows) fam.set(Number(r.company_id), { name: r.parent, n: famSize.get(Number(r.family_id)) });
  return companies.map((c) => {
    const ks = courses.get(c.id) || [];
    const trained = ks.filter((k) => Number(k.attendees) > 0);
    const last = trained.sort((a, b) => b.year - a.year)[0] || null;
    const t = tasks.get(c.id) || null;
    return {
      id: Number(c.id), name: c.name, nameKey: c.name_key, country: c.country || '', city: c.city || '',
      pic: c.pic_name || '', picEmail: c.pic_email || '',
      picKey: c.pic_email && users.has(String(c.pic_email).toLowerCase()) ? 'u:' + users.get(String(c.pic_email).toLowerCase()) : c.pic_name || '',
      areas: (areas.get(c.id) || []).sort((a, b) => AREA_IDS.indexOf(a) - AREA_IDS.indexOf(b)),
      info: Number(c.info_flag) === 1, lastContactAt: c.last_contact_at || null,
      delegates: ks.reduce((n, k) => n + (Number(k.attendees) || 0), 0),
      years: Object.fromEntries(ks.map((k) => [Number(k.year), Number(k.attendees) || 0])),   // delegates per year (TC Home, 20.10)
      lastYear: last ? Number(last.year) : null, lastYearN: last ? Number(last.attendees) : null,
      // 02.11.2026 (the owner's pick B, the bars on the left): the course codes the company ever took (GWO, BST, IRATA ...)
      courses: [...new Set(ks.flatMap((k) => courseCodes(k.course_codes)))],
      client: trained.length > 0,
      next: t ? { id: Number(t.id), due: t.due_at, label: t.label, owner: t.owner || '' } : null,
      createdAt: c.created_at,
      groupTotal: isTotalRow(c.country),
      family: fam.get(Number(c.id)) || null,
    };
  });
}

// THE FILTERS, one function, so a count on Home and the list it opens are the same companies.
//   status, area, country ('-' = none recorded, '*' = any recorded), pic ('-' = nobody, 'me' = the signed-in person's,
//   'u:<id>' = an account, else a plain name), client (yes | no), info (yes), due (over | week | later | none), q.
//   `me` is meKeys(the signed-in person): "Mine" reads it, and without it "Mine" matches nothing.
//   TC Home (20.10.2026) adds three, each about one year (year = a four-digit year): year = trained in that year (delegates
//   above 0); cohort = back (also trained in an earlier year) | new (never before) among those; last = the company's latest
//   year with delegates against that year: recent (that year or later), mid (the two years before), old (earlier), none.
export function lastBucket(c, y) {
  const done = Object.entries(c.years || {}).filter(([, n]) => n > 0).map(([k]) => Number(k));
  if (!done.length) return 'none';
  const last = Math.max(...done);
  return last >= y ? 'recent' : last >= y - 2 ? 'mid' : 'old';
}
const yearOf = (v) => { const y = Number(v); return Number.isInteger(y) && y >= 1990 && y <= 2100 ? y : null; };
/** The codes in a course cell ("GWO BST, IRATA/FOET"): upper case, 2 to 12 letters or digits each. */
export function courseCodes(cell) {
  return String(cell || '').toUpperCase().split(/[\s,;/+]+/).map((x) => x.trim()).filter((x) => /^[A-Z0-9-]{2,12}$/.test(x) && /[A-Z]/.test(x));
}
/** The latest course against this calendar year: recent (this or last year), mid (2-3 years ago), old, none. */
export function sinceBucket(c, thisYear) {
  if (!c.lastYear) return 'none';
  return c.lastYear >= thisYear - 1 ? 'recent' : c.lastYear >= thisYear - 3 ? 'mid' : 'old';
}
export function matches(c, f, w, me = null) {
  const fy = yearOf(f.year);
  if (fy && !f.last && !((c.years || {})[fy] > 0)) return false;   // with last, the year is only what last is measured against
  if (fy && f.cohort) {
    const before = Object.entries(c.years || {}).some(([k, n]) => Number(k) < fy && n > 0);
    if (f.cohort === 'back' ? !before : f.cohort === 'new' ? before : false) return false;
  }
  if (fy && f.last && lastBucket(c, fy) !== f.last) return false;
  // STAGE 2 MOTHER COMPANIES (11.11.2026, the owner: every figure opens its own list): the server passes the ids of the
  // Real company count (src/tcgo.js motherCompanyList); without them the filter shows nothing rather than everything
  if (f.go2 && !(f.go2ids && f.go2ids.has(Number(c.id)))) return false;
  // THE COMPANIES LIST (patch 176, the owner's pick A 24.11.2026): the first letter (A-Z, '#' for anything else) and the
  // Grand Opening list it is on (a director's code; '-' = on nobody's list)
  if (f.letter && letterOf(c.name) !== f.letter) return false;
  if (f.go === '-' ? (c.goOwners || []).length : f.go && !(c.goOwners || []).includes(f.go)) return false;
  if (f.area && !c.areas.includes(f.area)) return false;
  if (f.course && !(c.courses || []).includes(String(f.course).toUpperCase())) return false;
  if (f.since && sinceBucket(c, Number(w.today.slice(0, 4))) !== f.since) return false;
  if (f.country === '-' ? c.country : f.country === '*' ? !c.country : f.country && c.country !== f.country) return false;
  if (f.pic === '-' ? c.pic : f.pic === 'me' ? !isMine(c, me) : f.pic && c.picKey !== f.pic && c.pic !== f.pic) return false;
  if (f.client === 'yes' && !c.client) return false;
  if (f.client === 'no' && c.client) return false;
  if (f.info === 'yes' && !c.info) return false;
  if (f.due && dueGroup(c.next && c.next.due, w) !== f.due) return false;
  if (f.q) {
    const q = String(f.q).toLowerCase();
    if (![c.name, c.city, c.country, c.family && c.family.name].some((v) => String(v || '').toLowerCase().includes(q))) return false;
  }
  return true;
}
export const FILTER_KEYS = ['area', 'country', 'pic', 'client', 'info', 'due', 'q', 'year', 'cohort', 'last', 'course', 'since', 'go2', 'letter', 'go'];
/** A company's letter on the A-Z bar: its first letter without accents (Ž -> Z, Ø -> O), '#' for a digit or a sign. */
export function letterOf(name) {
  const ch = String(name || '').replace(/^[\s"'“”„«»(]+/, '').charAt(0).toUpperCase().replace('Ø', 'O').normalize('NFD').charAt(0);
  return /[A-Z]/.test(ch) ? ch : '#';
}
/** company id -> the Grand Opening list owners its people are on (tc_go_stage2, one company may be on several lists). */
async function goOwnersByCompany(db) {
  const m = new Map();
  try {
    for (const r of await db.prepare(`SELECT DISTINCT k.company_id AS id, s.sender FROM tc_go_stage2 s
        JOIN tc_company_contacts k ON k.ch_contact_id = s.ch_contact_id AND k.archived_at IS NULL WHERE s.gone = 0`).all()) {
      const id = Number(r.id);
      if (!m.has(id)) m.set(id, []);
      if (!m.get(id).includes(r.sender)) m.get(id).push(r.sender);
    }
  } catch (e) { if (!/no such table|does not exist/i.test(String(e && e.message))) throw e; }
  return m;
}
export function readFilters(params) {
  const f = {};
  for (const k of FILTER_KEYS) { const v = params.get ? params.get(k) : params[k]; if (v) f[k] = String(v).slice(0, 200); }
  return f;
}

const tally = (rows, fn) => {
  const m = new Map();
  for (const r of rows) for (const k of [].concat(fn(r))) m.set(k, (m.get(k) || 0) + 1);
  return [...m.entries()];
};
const byLv = (a, b) => String(a).localeCompare(String(b), 'lv');

// `div` (Energy, his pick A 27.11.2026): one division's companies only, the list AND every count beside it (map, chips, letters)
export async function listCompanies(db, filters = {}, { page = 1, size = 100, sort = 'name', now = new Date(), me = null, only = false, div = '' } = {}) {
  const w = tcWindow(now);
  const all = (await companyRows(db)).filter((c) => !div || !AREA_IDS.includes(div) || c.areas.includes(div));
  const go = await goOwnersByCompany(db);
  for (const c of all) c.goOwners = go.get(Number(c.id)) || [];
  const mk = meKeys(me);
  // a group's TOTAL row is counted nowhere; the search alone finds it, so it can still be opened
  const counted = all.filter((c) => !c.groupTotal);
  // the Stage 2 mother companies (11.11.2026) are listed whole: a group's own row is a mother company there too
  const pool = filters.q || filters.go2 ? all : counted;
  const rows = pool.filter((c) => matches(c, filters, w, mk));
  const sorters = {
    name: (a, b) => byLv(a.name, b.name),
    next: (a, b) => String((a.next && a.next.due) || '9999').localeCompare(String((b.next && b.next.due) || '9999')) || byLv(a.name, b.name),
    last: (a, b) => (b.lastYear || 0) - (a.lastYear || 0) || b.delegates - a.delegates || byLv(a.name, b.name),
  };
  rows.sort(sorters[sort] || sorters.name);
  const labels = await picLabels(db);
  const picOf = new Map(all.map((c) => [c.picKey, c.picEmail ? labels.get(c.picEmail.toLowerCase()) || c.pic : c.pic]));
  const n = Math.max(1, Math.min(2000, Number(size) || 100));
  const pg = Math.max(1, Number(page) || 1);
  return {
    total: rows.length,
    page: pg, size: n,
    // page 2 is the first two pages: the list grows with Show more; `only` (round 2, 20.10.2026) sends just that page's rows,
    // so the fifteenth Show more carries 100 rows, not all 1,497 again
    rows: only ? rows.slice((pg - 1) * n, pg * n) : rows.slice(0, pg * n),
    only: Boolean(only),
    facets: {
      countries: tally(counted, (c) => c.country || '-').sort((a, b) => b[1] - a[1] || byLv(a[0], b[0])),
      // [value, count, label]: a linked person is one line whatever the spelling; "Mine" counts the signed-in person's
      pics: tally(counted, (c) => c.picKey || '-').map(([k, n]) => [k, n, k === '-' ? '' : picOf.get(k) || k]).sort((a, b) => byLv(a[2] || a[0], b[2] || b[0])),
      mine: mk ? counted.filter((c) => isMine(c, mk)).length : 0,
      all: counted.length,
      areas: AREA_IDS.map((a) => [a, counted.filter((c) => c.areas.includes(a)).length]),
      // the bars on the left (02.11.2026): the courses most companies took, and the latest course against this year
      courses: tally(counted.flatMap((c) => (c.courses || []).map((x) => ({ x }))), (o) => o.x).sort((a, b) => b[1] - a[1] || byLv(a[0], b[0])).slice(0, 24),
      since: ['recent', 'mid', 'old', 'none'].map((b) => [b, counted.filter((c) => sinceBucket(c, Number(w.today.slice(0, 4))) === b).length]),
      // patch 176: trained with us (clients) or not yet; the Grand Opening list owners; the letters of the list as filtered
      // (without the letter itself, so the bar keeps every letter that has a company)
      client: [['yes', counted.filter((c) => c.client).length], ['no', counted.filter((c) => !c.client).length]],
      go: tally(counted, (c) => (c.goOwners.length ? c.goOwners : ['-'])).sort((a, b) => b[1] - a[1])
        .map(([k, n]) => [k, n, k === '-' ? 'On no list' : ((((TC.grandOpening || {}).stage2 || {}).senders || []).find((s) => s.code === k) || {}).name || k]),
      letters: tally(pool.filter((c) => matches(c, { ...filters, letter: '' }, w, mk)), (c) => letterOf(c.name)).sort((a, b) => byLv(a[0], b[0])),
    },
  };
}

/**
 * DOWNLOAD THE LIST (the owner's Client Hub pick 6, layout B, 26.10.2026): exactly the filtered Companies list as the rows
 * of a workbook. people=false: one row per company; people=true: one row per active contact (a company with none keeps
 * one row with the contact columns empty). Returns { rows, companies, people }.
 */
export async function exportRows(db, filters = {}, { sort = 'name', me = null, people = false, now = new Date() } = {}) {
  const first = await listCompanies(db, filters, { page: 1, size: 2000, sort, me, now });
  const list = first.total > first.rows.length
    ? (await listCompanies(db, filters, { page: Math.ceil(first.total / 2000), size: 2000, sort, me, now })).rows : first.rows;
  const thisYear = Number(localDate(now).slice(0, 4));
  const years = []; for (let y = 2020; y <= thisYear; y++) years.push(y);
  const company = (c) => [c.name, c.country || '', c.city || '', (c.areas || []).join(', '), c.pic || '',
    ...years.map((y) => (c.years && c.years[y]) || 0), Number(c.delegates) || 0, (c.next && c.next.due) || '', c.info ? 'yes' : ''];
  const head = ['Company', 'Country', 'City', 'Areas', 'Person in charge', ...years.map(String), 'Delegates in all', 'Next contact', 'Information to send'];
  if (!people) return { rows: [head, ...list.map(company)], companies: list.length, people: 0 };
  const byCo = new Map();
  for (const k of await db.prepare(`SELECT company_id, name, position, email, phone, notes FROM tc_company_contacts WHERE archived_at IS NULL AND hidden_at IS NULL
    ORDER BY company_id, name`).all()) {
    const id = Number(k.company_id);
    if (!byCo.has(id)) byCo.set(id, []);
    byCo.get(id).push(k);
  }
  const rows = [[...head, 'Contact', 'Position', 'Email', 'Phone', 'Notes']];
  let n = 0;
  for (const c of list) {
    const ks = byCo.get(Number(c.id)) || [];
    if (!ks.length) rows.push([...company(c), '', '', '', '', '']);
    for (const k of ks) { rows.push([...company(c), k.name || '', k.position || '', k.email || '', k.phone || '', k.notes || '']); n += 1; }
  }
  return { rows, companies: list.length, people: n };
}

/** The exhibitions "Where we met" offers (Season's events of kind exhibition), soonest first, undated last. */
export async function metEvents(db) {
  const rows = await db.prepare(`SELECT id, name, starts_on FROM tc_events WHERE archived_at IS NULL AND kind = 'exhibition'`).all();
  return rows.map((e) => ({ id: Number(e.id), name: e.name, startsOn: e.starts_on || null }))
    .sort((a, b) => String(a.startsOn || '9999').localeCompare(String(b.startsOn || '9999')) || byLv(a.name, b.name));
}

/**
 * QUICK ADD (the owner's Client Hub pick 2, layout A, 26.10.2026): someone I just met. The company is picked, or made
 * new by name (an existing one of that name is used instead); the person is added to it (or found, when the email is
 * already one of its contacts); the meeting is one line in its history (Exhibition at <event>, else Physical meeting),
 * which also moves its last contact. Returns { companyId, contactId, newCompany, newContact }.
 */
export async function quickAdd(db, b, actor) {
  if (!actor) bad('Who is adding?');
  let companyId = b.companyId ? Number(b.companyId) : null, newCompany = false;
  if (companyId) await mustCompany(db, companyId);
  else {
    const name = clip(b.newCompany, 200);
    if (!name) bad('Pick the company, or type a new one.');
    // a company of that name already here, in any country, is the one: never a second copy of the same company
    const twins = await db.prepare('SELECT id FROM tc_companies WHERE name_key = ? AND archived_at IS NULL').all(nameKey(name) || name.toLowerCase());
    if (twins.length > 1) bad(`There are ${twins.length} companies called "${name}": pick one from the list.`);
    if (twins.length === 1) companyId = Number(twins[0].id);
    else try { companyId = (await addCompany(db, { name, country: b.country || null }, actor)).id; newCompany = true; } catch (e) {
      if (e instanceof TcInputError && e.id) companyId = Number(e.id); else throw e;
    }
  }
  const f = contactFields(b);
  if (!f.name && !f.email && !f.phone) bad('A contact needs a name, an email or a phone.');
  let contactId = null, newContact = true;
  if (f.email) {
    const k = await db.prepare('SELECT id FROM tc_company_contacts WHERE company_id = ? AND email = ? AND archived_at IS NULL').get(companyId, f.email);
    if (k) { contactId = Number(k.id); newContact = false; }
  }
  if (!contactId) contactId = (await addContact(db, companyId, { name: f.name, position: f.position, email: f.email, phone: f.phone }, actor)).id;
  let event = null;
  if (b.eventId) {
    event = await db.prepare(`SELECT id, name FROM tc_events WHERE id = ? AND archived_at IS NULL AND kind = 'exhibition'`).get(Number(b.eventId));
    if (!event) bad('That exhibition is not in the Season.');
  }
  const who = f.name || f.email || f.phone;
  const note = clip(b.note, 2000);
  // the owner 29.10.2026: Other opens a box to write where we met (a place that is not in the Season)
  const where = event ? event.name : clip(b.where, 200);
  // patch 166: "Make a lead" on a Training Centre Inbox card (his pick "TC client/contact"): the WhatsApp itself is the line
  if (b.via === 'whatsapp') await logActivity(db, companyId, { kind: 'contact', contactId, body: `WhatsApp from ${who}.${note ? ' ' + note : ''}` }, actor);
  // patch 167: the same from a training@ email card; the email itself is the line
  else if (b.via === 'email') await logActivity(db, companyId, { kind: 'contact', contactId, body: `Email from ${who}.${note ? ' ' + note : ''}` }, actor);
  else await logActivity(db, companyId, { kind: event ? 'exhibition' : 'physical_meeting', contactId,
    body: `Met ${who}${where ? ' at ' + where : ''}.${note ? ' ' + note : ''}` }, actor);
  return { companyId, contactId, newCompany, newContact };
}

/** How many active contacts the filtered companies have (the Download menu's second line). */
export async function peopleCount(db, ids) {
  if (!ids.length) return 0;
  const want = new Set(ids.map(Number));
  return (await db.prepare('SELECT company_id FROM tc_company_contacts WHERE archived_at IS NULL').all()).filter((k) => want.has(Number(k.company_id))).length;
}

/** Home and the start page's tile: what needs somebody, the four figures, the next contacts. */
export async function home(db, { now = new Date(), nextRows = 8 } = {}) {
  const w = tcWindow(now);
  const all = await companyRows(db);
  const open = all.filter((c) => c.next).sort((a, b) => a.next.due.localeCompare(b.next.due) || byLv(a.name, b.name));
  const courses = await db.prepare(`SELECT k.year, SUM(k.attendees) AS n FROM tc_company_courses k
    JOIN tc_companies c ON c.id = k.company_id WHERE c.archived_at IS NULL AND ${NOT_TOTAL_SQL} GROUP BY k.year ORDER BY k.year`).all();
  const counted = all.filter((c) => !c.groupTotal);   // the figures; Needs you and the next contacts keep every row
  const thisYear = Number(w.today.slice(0, 4));
  const byYear = courses.map((r) => ({ year: Number(r.year), n: Number(r.n) || 0 })).filter((r) => r.year <= thisYear);
  return {
    asOf: w.today,
    weekEnd: w.weekEnd,
    needs: {
      overdue: open.filter((c) => c.next.due < w.today).length,
      week: open.filter((c) => c.next.due >= w.today && c.next.due <= w.weekEnd).length,
      info: all.filter((c) => c.info).length,
    },
    cards: {
      companies: counted.length,
      activeClients: counted.filter((c) => c.client).length,
      prospects: counted.filter((c) => !c.client).length,
      countries: new Set(counted.map((c) => c.country).filter(Boolean)).size,
      delegates: { total: counted.reduce((n, c) => n + c.delegates, 0), byYear },
    },
    next: { total: open.length, rows: open.slice(0, nextRows).map(nextRow(w)) },
  };
}

const nextRow = (w) => (c) => ({ taskId: c.next.id, due: c.next.due, label: c.next.label, owner: c.next.owner,
  when: dueGroup(c.next.due, w), companyId: c.id, name: c.name, country: c.country, city: c.city, pic: c.pic,
  lastYear: c.lastYear, lastYearN: c.lastYearN });

/**
 * Next contacts: every open next communication, by date, in Overdue, This week, Later. owner: '' = everyone, 'me' = the
 * signed-in person's (`me`), 'u:<id>' an account, else a plain name (the company's person in charge or the task's owner).
 */
export async function nextList(db, { owner = '', now = new Date(), me = null } = {}) {
  const w = tcWindow(now);
  const mk = meKeys(me);
  const all = (await companyRows(db)).filter((c) => c.next && (!owner || (owner === 'me' ? isMine(c, mk)
    : c.picKey === owner || c.next.owner === owner || c.pic === owner)));
  all.sort((a, b) => a.next.due.localeCompare(b.next.due) || byLv(a.name, b.name));
  const rows = all.map(nextRow(w));
  return { asOf: w.today, weekEnd: w.weekEnd, owner,
    counts: { over: rows.filter((r) => r.when === 'over').length, week: rows.filter((r) => r.when === 'week').length,
      later: rows.filter((r) => r.when === 'later').length },
    rows };
}

/** The profile: everything the company page shows, in one answer. */
export async function getCompany(db, id) {
  const c = await db.prepare('SELECT * FROM tc_companies WHERE id = ?').get(Number(id));
  if (!c) return null;
  const areas = (await db.prepare('SELECT area FROM tc_company_areas WHERE company_id = ?').all(c.id)).map((r) => r.area)
    .sort((a, b) => AREA_IDS.indexOf(a) - AREA_IDS.indexOf(b));
  const contacts = await db.prepare(`SELECT id, name, position, email, phone, notes, source, created_at FROM tc_company_contacts
    WHERE company_id = ? AND archived_at IS NULL AND hidden_at IS NULL ORDER BY name, email, id`).all(c.id);
  const courses = await db.prepare(`SELECT year, attendees, course_codes, raw, as_of, source, recorded_at, recorded_by
    FROM tc_company_courses WHERE company_id = ? ORDER BY year DESC`).all(c.id);
  const log = await db.prepare(`SELECT id, contact_id, kind, occurred_at, topics, body, actor, origin, field, old_value, new_value
    FROM tc_activities WHERE company_id = ? ORDER BY occurred_at DESC, id DESC LIMIT 300`).all(c.id);
  const next = await db.prepare(`SELECT id, label, due_at, owner, created_at, created_by FROM tc_tasks
    WHERE company_id = ? AND done_at IS NULL ORDER BY due_at LIMIT 1`).get(c.id);
  let extra = null; try { extra = c.extra ? JSON.parse(c.extra) : null; } catch { extra = null; }
  const trained = courses.filter((k) => Number(k.attendees) > 0);
  return {
    id: Number(c.id), name: c.name, country: c.country || '', city: c.city || '', address: c.address || '', website: c.website || '',
    pic: c.pic_name || '', picEmail: c.pic_email || '',
    picAccount: await picAccountOf(db, c.pic_email),
    notes: c.notes || '', infoToSend: c.info_to_send || '', lastContactAt: c.last_contact_at || null,
    source: c.source || '', sourceRow: c.source_row ?? null, createdAt: c.created_at, archivedAt: c.archived_at || null,
    areas, client: trained.length > 0, delegates: courses.reduce((n, k) => n + (Number(k.attendees) || 0), 0),
    contacts: contacts.map((k) => ({ ...k, id: Number(k.id) })),
    courses: courses.map((k) => ({ year: Number(k.year), attendees: k.attendees == null ? null : Number(k.attendees), codes: k.course_codes || '',
      raw: k.raw || '', asOf: k.as_of || '', source: k.source || '', recordedAt: k.recorded_at, recordedBy: k.recorded_by || '' })),
    log: log.map((e) => ({ ...e, id: Number(e.id) })),
    next: next ? { id: Number(next.id), label: next.label, due: next.due_at, owner: next.owner || '' } : null,
    extra,
  };
}

/** The account a company's person in charge is linked to: { value: 'u:<id>', name }, or null. */
async function picAccountOf(db, email) {
  if (!email) return null;
  const u = await db.prepare('SELECT id, display_name, email FROM crm_users WHERE lower(email) = ?').get(String(email).toLowerCase());
  return u ? { value: 'u:' + u.id, name: u.display_name || u.email } : null;
}

/** Countries in use, and who can be in charge: the accounts that open Training Centre, then the plain names (src/tcpic.js). */
export async function meta(db) {
  const countries = (await db.prepare(`SELECT DISTINCT country FROM tc_companies c WHERE archived_at IS NULL AND country IS NOT NULL AND ${NOT_TOTAL_SQL}`).all())
    .map((r) => r.country).filter(Boolean).sort(byLv);
  return {
    areas: TC.areas, activityKinds: TC.activityKinds,
    contactKinds: TC.contactKinds, nextLabel: TC.nextLabel, weekDays: TC.weekDays, defaults: TC.defaults,
    countries, pics: await picChoices(db),
  };
}

// ------------------------------------------------------------------ writing --

async function logAct(db, companyId, e) {
  await db.prepare(`INSERT INTO tc_activities (company_id, contact_id, kind, occurred_at, topics, body, actor, origin, field, old_value, new_value)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(companyId, e.contactId ?? null, e.kind, e.at || nowIso(), e.topics ?? null, e.body ?? null,
    e.actor ?? null, e.origin || 'manual', e.field ?? null, e.old ?? null, e.new ?? null);
}
/** A log line on a company inside the caller's transaction (IMPORT PEOPLE FROM A FILE, src/tcpeople.js). */
export async function logTcActivity(db, companyId, e) { return logAct(db, companyId, e); }
async function mustCompany(db, id) {
  const c = await db.prepare('SELECT * FROM tc_companies WHERE id = ? AND archived_at IS NULL').get(Number(id));
  if (!c) bad('There is no such company, or it is archived.');
  return c;
}
const checkAreas = (list) => {
  const a = [...new Set([].concat(list || []).map(String))];
  const unknown = a.filter((x) => !AREA_IDS.includes(x));
  if (unknown.length) bad('Unknown area: ' + unknown.join(', '));
  return a;
};

/**
 * Who a picked person in charge is: 'u:<id>' an account that opens Training Centre (written with the name it goes by),
 * a plain name (linked when it clearly is one account, src/tcpic.js), or '' nobody.
 */
export async function resolvePic(db, v) {
  const raw = clip(v, 120);
  if (!raw) return { name: null, email: null };
  const index = await accountIndex(db);
  if (/^u:/.test(raw)) {
    const u = index.byId.get(raw.slice(2));
    if (!u || !u.tc) bad('Pick a person in charge from the list.');
    return { name: (await picLabels(db)).get(u.email) || u.name, email: u.email };
  }
  const u = matchAccount(index, raw);
  return { name: raw, email: u ? u.email : null };
}

export async function addCompany(db, b, actor) {
  const name = clip(b.name, 200);
  if (!name) bad('A company needs a name.');
  const key = nameKey(name) || name.toLowerCase();
  const country = clip(b.country, 80);
  const status = TC.defaults.noStatus;   // the old level column: always the default, never read (no client levels, 24.11.2026)
  const areas = checkAreas(b.areas);
  const pic = await resolvePic(db, b.pic);
  const twin = country
    ? await db.prepare('SELECT id FROM tc_companies WHERE name_key = ? AND country = ? AND archived_at IS NULL').get(key, country)
    : await db.prepare('SELECT id FROM tc_companies WHERE name_key = ? AND country IS NULL AND archived_at IS NULL').get(key);
  if (twin) { const e = new TcInputError('This company is already here.'); e.id = Number(twin.id); throw e; }
  const at = nowIso();
  return db.transaction(async (tx) => {
    const r = await tx.prepare(`INSERT INTO tc_companies (name, name_key, country, city, website, status, pic_name, pic_email, notes, source, created_at, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(name, key, country, clip(b.city, 80), clip(b.website, 200), status, pic.name, pic.email,
      clip(b.notes), 'manual', at, actor);
    const id = Number(r.lastInsertRowid);
    for (const a of areas) await tx.prepare('INSERT INTO tc_company_areas (company_id, area) VALUES (?,?)').run(id, a);
    await logAct(tx, id, { kind: 'create', body: 'Company added', actor, at });
    return { id };
  });
}

const EDITABLE = { name: 200, country: 80, city: 80, address: 300, website: 200, pic_name: 120, notes: 4000, info_to_send: 4000 };
const FIELD_OF = { name: 'name', country: 'country', city: 'city', address: 'address', website: 'website',
  notes: 'notes', infoToSend: 'info_to_send' };   // pic: resolvePic, in editCompany
export const FIELD_LABELS = { name: 'Name', country: 'Country', city: 'City', address: 'Address', website: 'Website', status: 'Status',
  status_detail: 'Meeting type', pic_name: 'Person in charge', notes: 'Notes', info_to_send: 'Information to send', areas: 'Areas' };

/** Change fields; every change is one line in the log with what it was and what it became. */
export async function editCompany(db, id, b, actor) {
  const c = await mustCompany(db, id);
  const at = nowIso();
  const pic = 'pic' in b ? await resolvePic(db, b.pic) : null;
  return db.transaction(async (tx) => {
    let changed = 0;
    if (pic && ((c.pic_name ?? null) !== pic.name || String(c.pic_email ?? '').toLowerCase() !== String(pic.email ?? '').toLowerCase())) {
      await tx.prepare('UPDATE tc_companies SET pic_name = ?, pic_email = ?, updated_at = ? WHERE id = ?').run(pic.name, pic.email, at, c.id);
      await logAct(tx, c.id, { kind: 'edit', field: 'pic_name', old: c.pic_name ?? null, new: pic.name, actor, at });
      changed += 1;
      // the planned next contact goes with the company to the new person in charge (the owner, 20.10.2026), one log line each
      const open = await tx.prepare('SELECT id, owner, label, due_at FROM tc_tasks WHERE company_id = ? AND done_at IS NULL').all(c.id);
      for (const t of open.filter((x) => (x.owner ?? null) !== pic.name)) {
        await tx.prepare('UPDATE tc_tasks SET owner = ? WHERE id = ?').run(pic.name, t.id);
        await logAct(tx, c.id, { kind: 'task', field: 'next_owner', old: t.owner ?? null, new: pic.name, actor, at,
          body: `${t.label} on ${t.due_at} moved to ${pic.name || 'nobody'}` });
      }
    }
    for (const [k, col] of Object.entries(FIELD_OF)) {
      if (!(k in b)) continue;
      let v = clip(b[k], EDITABLE[col]);
      if (col === 'name' && !v) bad('A company needs a name.');
      if ((c[col] ?? null) === v) continue;
      await tx.prepare(`UPDATE tc_companies SET ${col} = ?, updated_at = ? WHERE id = ?`).run(v, at, c.id);
      if (col === 'name') await tx.prepare('UPDATE tc_companies SET name_key = ? WHERE id = ?').run(nameKey(v) || v.toLowerCase(), c.id);
      await logAct(tx, c.id, { kind: 'edit', field: col, old: c[col] ?? null, new: v, actor, at, body: null });
      changed += 1;
    }
    if ('areas' in b) {
      const want = checkAreas(b.areas);
      const had = (await tx.prepare('SELECT area FROM tc_company_areas WHERE company_id = ?').all(c.id)).map((r) => r.area);
      const sorted = (l) => [...l].sort((x, y) => AREA_IDS.indexOf(x) - AREA_IDS.indexOf(y)).join(', ');
      if (sorted(had) !== sorted(want)) {
        for (const a of had.filter((x) => !want.includes(x))) await tx.prepare('DELETE FROM tc_company_areas WHERE company_id = ? AND area = ?').run(c.id, a);
        for (const a of want.filter((x) => !had.includes(x))) await tx.prepare('INSERT INTO tc_company_areas (company_id, area) VALUES (?,?)').run(c.id, a);
        await logAct(tx, c.id, { kind: 'edit', field: 'areas', old: sorted(had) || null, new: sorted(want) || null, actor, at });
        changed += 1;
      }
    }
    return { changed };
  });
}

/** Information to send, sent (TC Home round 3, 20.10.2026): the text is cleared and the log keeps what it was. */
export async function markInfoSent(db, id, actor) {
  const c = await mustCompany(db, id);
  if (!String(c.info_to_send || '').trim()) bad('Nothing is waiting to be sent.');
  const at = nowIso();
  return db.transaction(async (tx) => {
    await tx.prepare('UPDATE tc_companies SET info_to_send = NULL, updated_at = ? WHERE id = ?').run(at, c.id);
    await logAct(tx, c.id, { kind: 'edit', field: 'info_to_send', old: c.info_to_send, new: null, body: 'Information sent', actor, at });
    return { ok: true };
  });
}

export async function archiveCompany(db, id, actor) {
  const c = await mustCompany(db, id);
  const at = nowIso();
  return db.transaction(async (tx) => {
    await tx.prepare('UPDATE tc_companies SET archived_at = ?, archived_by = ? WHERE id = ?').run(at, actor, c.id);
    await tx.prepare(`UPDATE tc_tasks SET done_at = ?, outcome = 'company archived' WHERE company_id = ? AND done_at IS NULL`).run(at, c.id);
    await logAct(tx, c.id, { kind: 'edit', field: 'archived_at', old: null, new: at, body: 'Archived', actor, at });
    return { ok: true };
  });
}

// ------------------------------------------------------------------ contacts --

function contactFields(b) {
  const email = clip(b.email, 200);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) bad('That email address does not look right.');
  return { name: clip(b.name, 160), position: clip(b.position, 160), email: email ? email.toLowerCase() : null,
    phone: clip(b.phone, 60), notes: clip(b.notes, 2000) };
}
export async function addContact(db, companyId, b, actor, also = null) {
  const c = await mustCompany(db, companyId);
  const f = contactFields(b);
  if (!f.name && !f.email && !f.phone) bad('A contact needs a name, an email or a phone.');
  if (f.email && await db.prepare('SELECT id FROM tc_company_contacts WHERE company_id = ? AND email = ? AND archived_at IS NULL').get(c.id, f.email)) {
    bad('This email is already a contact of this company.');
  }
  const at = nowIso();
  return db.transaction(async (tx) => {
    const r = await tx.prepare(`INSERT INTO tc_company_contacts (company_id, name, position, email, phone, notes, source, created_at, created_by)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(c.id, f.name, f.position, f.email, f.phone, f.notes, 'manual', at, actor);
    await logAct(tx, c.id, { kind: 'edit', field: 'contact', old: null, new: f.name || f.email || f.phone, body: 'Contact added', actor, at,
      contactId: Number(r.lastInsertRowid) });
    // also: a step in the same transaction (the Grand Opening list box, src/tcmylist.js addContactToList, patch 145)
    const more = also ? await also(tx, { company: c, contactId: Number(r.lastInsertRowid), f, actor, at }) : null;
    return { id: Number(r.lastInsertRowid), ...(more || {}) };
  });
}
export async function editContact(db, contactId, b, actor) {
  const k = await db.prepare('SELECT * FROM tc_company_contacts WHERE id = ? AND archived_at IS NULL').get(Number(contactId));
  if (!k) bad('There is no such contact.');
  const f = contactFields({ ...k, ...b });
  if (!f.name && !f.email && !f.phone) bad('A contact needs a name, an email or a phone.');
  const at = nowIso();
  return db.transaction(async (tx) => {
    let changed = 0;
    for (const col of ['name', 'position', 'email', 'phone', 'notes']) {
      if (!(col in b) || (k[col] ?? null) === f[col]) continue;
      await tx.prepare(`UPDATE tc_company_contacts SET ${col} = ?, updated_at = ? WHERE id = ?`).run(f[col], at, k.id);
      await logAct(tx, k.company_id, { kind: 'edit', field: 'contact_' + col, old: k[col] ?? null, new: f[col], actor, at, contactId: Number(k.id) });
      changed += 1;
    }
    return { changed };
  });
}
/** One contact's new address inside the caller's transaction (FIX AN ADDRESS THAT BOUNCED, src/tcgo.js), logged as an edit. */
export async function setContactEmail(tx, k, email, actor, at) {
  const f = contactFields({ email });
  if (!f.email) bad('Type the new address.');
  if (f.email === String(k.email || '').toLowerCase()) bad('That is the address Intake already has.');
  if (await tx.prepare('SELECT id FROM tc_company_contacts WHERE company_id = ? AND email = ? AND id <> ? AND archived_at IS NULL').get(k.company_id, f.email, k.id)) {
    bad('Another contact of this company has this address.');
  }
  await tx.prepare('UPDATE tc_company_contacts SET email = ?, updated_at = ? WHERE id = ?').run(f.email, at, k.id);
  await logAct(tx, k.company_id, { kind: 'edit', field: 'contact_email', old: k.email ?? null, new: f.email, actor, at, contactId: Number(k.id) });
  return f.email;
}
/**
 * SEARCH PEOPLE (the owner's Client Hub pick 1, layout A, 26.10.2026): the Companies box also finds contacts by name
 * (accents folded: "Blawat" finds "Bławat"), email or phone digits. Active contacts of active companies only.
 */
export async function searchPeople(db, q, { limit = 50 } = {}) {
  const text = String(q ?? '').trim();
  if (text.length < 2) return { total: 0, rows: [] };
  // letters with no accent to fold away (ł, ø, đ, ß, æ, œ, þ) are spelled out first, so "Blawat" finds "Bławat"
  const fold = (v) => foldName(String(v ?? '').replace(/[łŁ]/g, 'l').replace(/[øØ]/g, 'o').replace(/[đĐ]/g, 'd').replace(/ß/g, 'ss')
    .replace(/[æÆ]/g, 'ae').replace(/[œŒ]/g, 'oe').replace(/[þÞ]/g, 'th'));
  const key = fold(text);
  const low = text.toLowerCase();
  const digits = text.replace(/\D+/g, '');
  const all = await db.prepare(`SELECT k.id, k.name, k.position, k.email, k.phone, c.id AS company_id, c.name AS company, c.pic_name
    FROM tc_company_contacts k JOIN tc_companies c ON c.id = k.company_id WHERE k.archived_at IS NULL AND c.archived_at IS NULL
    AND k.hidden_at IS NULL AND c.hidden_at IS NULL`).all();
  const hits = all.filter((k) => (key && fold(k.name).includes(key)) || String(k.email || '').toLowerCase().includes(low)
    || (digits.length >= 3 && String(k.phone || '').replace(/\D+/g, '').includes(digits)))
    .sort((a, b) => String(a.name || a.email).localeCompare(String(b.name || b.email), 'lv') || String(a.company).localeCompare(String(b.company), 'lv'));
  return { total: hits.length, rows: hits.slice(0, Math.max(1, Number(limit) || 50)).map((k) => ({ id: Number(k.id), name: k.name || '', position: k.position || '',
    email: k.email || '', phone: k.phone || '', companyId: Number(k.company_id), company: k.company, pic: k.pic_name || '' })) };
}

/**
 * THE PEOPLE LIST (HIS PICK 18.12.2026 "People list" for TC and Energy, like Academy): every active contact of an active
 * company, newest contact first; `div` = one division's companies only (Energy), `q` = name, email, phone or company.
 * Read only. A person's last contact and count come from their own history lines (changes not counted).
 */
export async function listPeople(db, { q = '', div = '', page = 1, size = 100 } = {}) {
  const cos = new Map((await companyRows(db)).filter((c) => !div || !AREA_IDS.includes(div) || c.areas.includes(div)).map((c) => [Number(c.id), c]));
  const all = await db.prepare(`SELECT id, name, position, email, phone, company_id FROM tc_company_contacts
    WHERE archived_at IS NULL AND hidden_at IS NULL`).all();
  const last = new Map((await db.prepare(`SELECT contact_id, MAX(occurred_at) AS at, COUNT(*) AS n FROM tc_activities
    WHERE contact_id IS NOT NULL AND field IS NULL GROUP BY contact_id`).all()).map((r) => [Number(r.contact_id), r]));
  const fold = (v) => foldName(String(v ?? '').replace(/[łŁ]/g, 'l').replace(/[øØ]/g, 'o').replace(/[đĐ]/g, 'd').replace(/ß/g, 'ss'));
  const text = String(q ?? '').trim(), key = fold(text), low = text.toLowerCase(), digits = text.replace(/\D+/g, '');
  const rows = all.filter((k) => cos.has(Number(k.company_id))).map((k) => {
    const c = cos.get(Number(k.company_id)), l = last.get(Number(k.id));
    return { id: Number(k.id), name: k.name || '', position: k.position || '', email: k.email || '', phone: k.phone || '',
      companyId: Number(k.company_id), company: c.name, client: !!c.client, pic: c.pic || '', lastAt: l ? l.at : null, n: l ? Number(l.n) : 0 };
  }).filter((k) => text.length < 2 || (key && (fold(k.name).includes(key) || fold(k.company).includes(key)))
    || k.email.toLowerCase().includes(low) || (digits.length >= 3 && k.phone.replace(/\D+/g, '').includes(digits)))
    .sort((a, b) => String(b.lastAt || '').localeCompare(String(a.lastAt || '')) || String(a.name || a.email).localeCompare(String(b.name || b.email), 'lv'));
  const sz = Math.min(1000, Math.max(1, Number(size) || 100)), pg = Math.max(1, Number(page) || 1);
  return { total: rows.length, withContact: rows.filter((k) => k.n).length, page: pg, size: sz, rows: rows.slice((pg - 1) * sz, pg * sz) };
}

// REPORTS (his pick 18.12.2026 "A figures on top"): the emails of one division in figures, read only. "From them" = the
// same rule as the history rows (a body starting "They wrote" / "Email from"); everything else is ours. Every list the
// page opens (a figure, a topic, a person in charge, a week) is built in the browser from `companies` and `people`.
export const TC_THEM_RE = /^(They wrote|Email from)/;
export async function emailReport(db, { div = '', period = 'all' } = {}) {
  const cos = new Map((await companyRows(db)).filter((c) => !div || !AREA_IDS.includes(div) || c.areas.includes(div)).map((c) => [Number(c.id), c]));
  const today = localDate(), month = today.slice(0, 7) + '-01';
  let from = '', to = '';
  if (period === 'month') from = month;
  else if (period === 'last') { const d = new Date(month + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 1); from = d.toISOString().slice(0, 10); to = month; }
  const all = await db.prepare(`SELECT company_id, contact_id, occurred_at, topics, body FROM tc_activities
    WHERE kind = 'email' AND field IS NULL ORDER BY company_id, occurred_at`).all();
  const at = (r) => { const v = r.occurred_at; return v instanceof Date ? v.toISOString() : String(v || ''); };
  const rows = all.filter((r) => cos.has(Number(r.company_id))).map((r) => ({ ...r, at: at(r), them: TC_THEM_RE.test(String(r.body || '')) }))
    .filter((r) => (!from || localDate(r.at) >= from) && (!to || localDate(r.at) < to));
  const byCo = new Map(), byK = new Map(), weeks = new Map(), topics = new Map(), pics = new Map(), gaps = [];
  let open = null, prev = null;
  for (const r of rows) {
    const id = Number(r.company_id), c = cos.get(id);
    if (!byCo.has(id)) byCo.set(id, { id, name: c.name, client: !!c.client, pic: c.pic || '', them: 0, us: 0, lastAt: '' });
    const o = byCo.get(id); o[r.them ? 'them' : 'us']++; if (r.at > o.lastAt) o.lastAt = r.at;
    if (r.contact_id != null) { const k = Number(r.contact_id); if (!byK.has(k)) byK.set(k, { id: k, companyId: id, them: 0, us: 0 }); byK.get(k)[r.them ? 'them' : 'us']++; }
    const d = new Date(localDate(r.at) + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    const w = d.toISOString().slice(0, 10); if (!weeks.has(w)) weeks.set(w, { w, them: 0, us: 0, ids: new Set() });
    const wk = weeks.get(w); wk[r.them ? 'them' : 'us']++; wk.ids.add(id);
    if (r.them) for (const t of String(r.topics || '').split(',').map((s) => s.trim()).filter(Boolean)) {
      if (!topics.has(t)) topics.set(t, { t, n: 0, ids: new Set() }); const x = topics.get(t); x.n++; x.ids.add(id);
    }
    // time to answer: their first unanswered email to our next email in the same company
    if (prev !== id) { open = null; prev = id; }
    if (r.them) { if (!open) open = r.at; } else if (open) { gaps.push((new Date(r.at) - new Date(open)) / 60000); open = null; }
  }
  for (const o of byCo.values()) for (const p of String(o.pic || '').split(';').map((s) => s.trim()).filter(Boolean)) {
    if (!pics.has(p)) pics.set(p, { p, them: 0, us: 0, ids: [] }); const x = pics.get(p); x.them += o.them; x.us += o.us; x.ids.push(o.id);
  }
  const kIds = [...byK.keys()];
  const names = kIds.length ? new Map((await db.prepare(`SELECT id, name, email, position FROM tc_company_contacts WHERE id IN (${kIds.map(() => '?').join(',')})`).all(...kIds)).map((k) => [Number(k.id), k])) : new Map();
  const people = [...byK.values()].filter((k) => names.has(k.id)).map((k) => {
    const n = names.get(k.id); return { ...k, name: n.name || n.email || '', position: n.position || '', company: cos.get(k.companyId).name };
  }).sort((a, b) => (b.them + b.us) - (a.them + a.us) || String(a.name).localeCompare(String(b.name), 'lv'));
  gaps.sort((a, b) => a - b);
  const first = rows.reduce((m, r) => (!m || r.at < m ? r.at : m), '');
  return {
    period: from || to ? period : 'all', from: from || (first ? localDate(first) : ''), to: to ? localDate(new Date(new Date(to + 'T00:00:00Z') - 86400000)) : today,
    them: rows.filter((r) => r.them).length, us: rows.filter((r) => !r.them).length,
    answerMin: gaps.length ? Math.round(gaps[gaps.length >> 1]) : null, answered: gaps.length,
    companies: [...byCo.values()].sort((a, b) => (b.them + b.us) - (a.them + a.us) || String(a.name).localeCompare(String(b.name), 'lv')),
    people,
    weeks: [...weeks.values()].sort((a, b) => a.w.localeCompare(b.w)).map((w) => ({ w: w.w, them: w.them, us: w.us, ids: [...w.ids] })),
    topics: [...topics.values()].sort((a, b) => b.n - a.n).slice(0, 10).map((x) => ({ t: x.t, n: x.n, ids: [...x.ids] })),
    pics: [...pics.values()].sort((a, b) => (b.them + b.us) - (a.them + a.us)),
  };
}

export async function archiveContact(db, contactId, actor) {
  const k = await db.prepare('SELECT * FROM tc_company_contacts WHERE id = ? AND archived_at IS NULL').get(Number(contactId));
  if (!k) bad('There is no such contact.');
  const at = nowIso();
  return db.transaction(async (tx) => {
    await tx.prepare('UPDATE tc_company_contacts SET archived_at = ?, archived_by = ? WHERE id = ?').run(at, actor, k.id);
    await logAct(tx, k.company_id, { kind: 'edit', field: 'contact', old: k.name || k.email || k.phone, new: null, body: 'Contact archived',
      actor, at, contactId: Number(k.id) });
    return { ok: true };
  });
}

// ------------------------------------------------------------------ courses --

/** One year's line: how many delegates, which courses. Typed by Training Centre staff (the provisional default). */
export async function setCourseYear(db, companyId, b, actor) {
  const c = await mustCompany(db, companyId);
  const year = Number(b.year);
  if (!Number.isInteger(year) || year < 1990 || year > 2100) bad('Give the year as four digits.');
  const n = b.attendees === '' || b.attendees == null ? null : Number(b.attendees);
  if (n !== null && (!Number.isInteger(n) || n < 0 || n > 100000)) bad('Delegates is a whole number, 0 or more.');
  const codes = clip(String(b.codes ?? '').toUpperCase().split(/[,;]+/).map((s) => s.trim()).filter(Boolean).join(', '), 1000);
  const at = nowIso();
  return db.transaction(async (tx) => {
    const had = await tx.prepare('SELECT * FROM tc_company_courses WHERE company_id = ? AND year = ?').get(c.id, year);
    const was = had ? `${had.attendees ?? '?'}${had.course_codes ? ' (' + had.course_codes + ')' : ''}` : null;
    const now = `${n ?? '?'}${codes ? ' (' + codes + ')' : ''}`;
    if (had && was === now) return { changed: 0 };
    if (had) {
      await tx.prepare(`UPDATE tc_company_courses SET attendees = ?, course_codes = ?, as_of = ?, source = 'manual', recorded_at = ?, recorded_by = ?
        WHERE id = ?`).run(n, codes, localDate(), at, actor, had.id);
    } else {
      await tx.prepare(`INSERT INTO tc_company_courses (company_id, year, attendees, course_codes, as_of, source, recorded_at, recorded_by)
        VALUES (?,?,?,?,?,?,?,?)`).run(c.id, year, n, codes, localDate(), 'manual', at, actor);
    }
    await logAct(tx, c.id, { kind: 'edit', field: 'courses_' + year, old: was, new: now, actor, at });
    return { changed: 1 };
  });
}

// ------------------------------------------------------------------ the log and the next communication --

/**
 * Log a communication (or a note). In the same transaction it can close the open next communication and open the
 * next one, the way Intake's next step works: { kind, body, topics, day, contactId, nextDue, nextLabel, closeNext }.
 */
export async function logActivity(db, companyId, b, actor) {
  const c = await mustCompany(db, companyId);
  const kind = String(b.kind || '');
  if (!KIND_IDS.includes(kind)) bad('Pick what kind of communication it was.');
  const body = clip(b.body, 4000);
  if (!body) bad('Write what was said or done.');
  if (b.day && !isDay(b.day)) bad('The day is not a date.');
  if (b.nextDue && !isDay(b.nextDue)) bad('The next communication needs a date.');
  const at = b.day ? `${b.day}T00:00:00.000Z` : nowIso();
  let contactId = null;
  if (b.contactId) {
    const k = await db.prepare('SELECT id FROM tc_company_contacts WHERE id = ? AND company_id = ?').get(Number(b.contactId), c.id);
    if (!k) bad('That contact is not one of this company\'s.');
    contactId = Number(k.id);
  }
  const stamp = nowIso();
  return db.transaction(async (tx) => {
    await logAct(tx, c.id, { kind, body, topics: clip(b.topics, 500), actor, at, contactId });
    if (TC.contactKinds.includes(kind) && (!c.last_contact_at || at > c.last_contact_at)) {
      await tx.prepare('UPDATE tc_companies SET last_contact_at = ?, updated_at = ? WHERE id = ?').run(at, stamp, c.id);
    }
    const open = await tx.prepare('SELECT * FROM tc_tasks WHERE company_id = ? AND done_at IS NULL').all(c.id);
    if (b.nextDue || b.closeNext) {
      for (const t of open) {
        await tx.prepare('UPDATE tc_tasks SET done_at = ?, outcome = ? WHERE id = ?').run(stamp, `done: ${kind}`, t.id);
      }
    }
    let taskId = null;
    if (b.nextDue) {
      const r = await tx.prepare(`INSERT INTO tc_tasks (company_id, contact_id, label, due_at, owner, created_at, created_by)
        VALUES (?,?,?,?,?,?,?)`).run(c.id, contactId, clip(b.nextLabel, 200) || TC.nextLabel, b.nextDue, c.pic_name || null, stamp, actor);
      taskId = Number(r.lastInsertRowid);
      await logAct(tx, c.id, { kind: 'task', field: 'next', old: open[0] ? open[0].due_at : null, new: b.nextDue, actor, at: stamp,
        body: `${clip(b.nextLabel, 200) || TC.nextLabel} on ${b.nextDue}` });
    }
    return { ok: true, taskId };
  });
}

/** Set or move the next communication: one open per company. */
export async function setNext(db, companyId, b, actor) {
  const c = await mustCompany(db, companyId);
  if (!isDay(b.due)) bad('The next communication needs a date.');
  const label = clip(b.label, 200) || TC.nextLabel;
  const owner = clip(b.owner, 120) || c.pic_name || null;
  const at = nowIso();
  return db.transaction(async (tx) => {
    const open = await tx.prepare('SELECT * FROM tc_tasks WHERE company_id = ? AND done_at IS NULL ORDER BY due_at').all(c.id);
    if (open.length) {
      const t = open[0];
      await tx.prepare('UPDATE tc_tasks SET due_at = ?, label = ?, owner = ? WHERE id = ?').run(b.due, label, owner, t.id);
      for (const extra of open.slice(1)) await tx.prepare(`UPDATE tc_tasks SET done_at = ?, outcome = 'replaced' WHERE id = ?`).run(at, extra.id);
      await logAct(tx, c.id, { kind: 'task', field: 'next', old: t.due_at, new: b.due, body: `${label} moved to ${b.due}`, actor, at });
      return { id: Number(t.id) };
    }
    const r = await tx.prepare(`INSERT INTO tc_tasks (company_id, label, due_at, owner, created_at, created_by) VALUES (?,?,?,?,?,?)`)
      .run(c.id, label, b.due, owner, at, actor);
    await logAct(tx, c.id, { kind: 'task', field: 'next', old: null, new: b.due, body: `${label} on ${b.due}`, actor, at });
    return { id: Number(r.lastInsertRowid) };
  });
}

/** Done, with how it went. Optionally the next one in the same step. */
export async function finishTask(db, taskId, b, actor) {
  const t = await db.prepare('SELECT * FROM tc_tasks WHERE id = ? AND done_at IS NULL').get(Number(taskId));
  if (!t) bad('That next communication is already done or does not exist.');
  await mustCompany(db, t.company_id);
  const outcome = clip(b.outcome, 2000);
  if (b.nextDue && !isDay(b.nextDue)) bad('The next communication needs a date.');
  const at = nowIso();
  return db.transaction(async (tx) => {
    await tx.prepare('UPDATE tc_tasks SET done_at = ?, outcome = ? WHERE id = ?').run(at, outcome || 'done', t.id);
    await logAct(tx, t.company_id, { kind: 'task', field: 'next', old: t.due_at, new: null, body: `${t.label} done${outcome ? ': ' + outcome : ''}`, actor, at });
    if (b.nextDue) {
      await tx.prepare(`INSERT INTO tc_tasks (company_id, label, due_at, owner, created_at, created_by) VALUES (?,?,?,?,?,?)`)
        .run(t.company_id, clip(b.nextLabel, 200) || TC.nextLabel, b.nextDue, t.owner, at, actor);
      await logAct(tx, t.company_id, { kind: 'task', field: 'next', old: null, new: b.nextDue, body: `${clip(b.nextLabel, 200) || TC.nextLabel} on ${b.nextDue}`, actor, at });
    }
    return { ok: true };
  });
}
