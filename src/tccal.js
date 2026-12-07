// MY CALENDARS (07.12.2026). His picks: "In Intake" (06.12.2026: calendar deliveries and the Grand Opening invitations, one
// visit list per person inside Intake), then "it should be next to GO list ... WE shouldnt mix them together but, it should be
// easily comparable" and "ok, another list for calendars, but also this is in Grand Opening list, so we can print invitation for
// them" (07.12.2026, picture _pictures/visit_list_placement_2026-12-06/pick_next_to_go.html sections 2 and 3).
//
// One row per company that gets a calendar this season, from the sheet "Planning of customers" (tabs "CALENDARS and GIFTS for
// Latvia/Lithuania clients" = by hand, "CALENDARS for FOREIGN clients" = by post), kept in tc_calendar_deliveries. Each row: the
// Intake company it is (or none: "not in Intake yet", never created by itself), the calendar owner (an Intake user, or All =
// everyone's list), how many calendars and gifts, the address, a kind (business / state institution / college / partner or
// personal / unknown) and a Done tick with who and when. Every fact is changeable on the page; every change is a line in
// tc_calendar_log. Rows are never deleted. The Grand Opening side is read from the lists themselves (src/tcmylist.js).
import { TC, TcInputError } from './tc.js';
import { companiesOnLists, printedOn } from './tcmylist.js';

export const KINDS = ['business', 'state', 'college', 'partner', 'unknown'];
export const KIND_NAMES = { business: 'Business', state: 'State institution', college: 'College', partner: 'Partner or personal', unknown: 'Unknown' };
export const HOWS = ['hand', 'post'];
export const SEASON = '2026';
const S2 = () => ((((TC.grandOpening || {}).stage2 || {}).senders) || []);
const nowIso = () => new Date().toISOString();

// ------------------------------------------------------------------------------------------------------------ the sheet --

/** RFC 4180 CSV: quoted fields, doubled quotes, line breaks inside quotes. Returns rows of cells. */
export function parseCsv(text) {
  const s = String(text || '').replace(/^﻿/, '');
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => String(x).trim() !== ''));
}
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const lines = (v) => String(v ?? '').split(/\r?\n/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
const int = (v) => { const n = Number(String(v ?? '').replace(/[^0-9-]/g, '')); return Number.isFinite(n) && String(v ?? '').trim() !== '' ? Math.max(0, Math.trunc(n)) : 0; };
// the rows that only label or total a part of the sheet (sheet rows LITHUANIA, "Ārzemju klienti" 122, NEPIEGĀDĀJĀS 104, NESŪTAM 105)
const LABEL = /^(lithuania|lietuva|ārzemju klienti|arzemju klienti|nepiegādājās|nesūtam)$/i;
const objOf = (head, r) => Object.fromEntries(head.map((h, i) => [clean(h), r[i] ?? '']));

/** The Latvia / Lithuania tab: by hand. Section label LITHUANIA switches the tab; total rows (no name) are skipped. */
export function parseLvLt(text) {
  const R = parseCsv(text); const head = R[0] || [];
  const out = []; let tab = 'LV';
  for (const r of R.slice(1)) {
    const o = objOf(head, r), name = clean(o.Company), srow = int(o.sheet_row);
    if (!name) continue;
    if (LABEL.test(name)) { if (/^(lithuania|lietuva)$/i.test(name)) tab = 'LT'; continue; }
    const notes = ['2026', '2025', '2024', '2023'].map((y) => (clean(o['COMMENTS ' + y]) ? `${y}: ${lines(o['COMMENTS ' + y])}` : '')).filter(Boolean).join('\n');
    out.push({ key: `${tab}:${srow}`, tab, srow, name, ownerSheet: clean(o.Owner), how: 'hand', calendars: int(o.Cal), gifts: int(o.Gift),
      address: lines(o.ADDRESS), country: '', phone: clean(o.PHONE), contact: lines(o['CONTACT PERSON']), done: /^true$/i.test(clean(o.DONE)), note: notes });
  }
  return out;
}

/** The foreign tab: by post, no owner. A row with no name but an address is a second office of the company above: its address
 *  (and calendars) join that company. A row with no name and no address is a total. */
export function parseForeign(text) {
  const R = parseCsv(text); const head = R[0] || [];
  const out = [];
  for (const r of R.slice(1)) {
    const o = objOf(head, r), name = clean(o['FOREIGN COMPANIES']), srow = int(o.sheet_row);
    const address = lines(o.ADDRESS), cal = int(o['Amount of calendars']);
    if (!name) {
      const prev = out[out.length - 1];
      if (address && prev) {
        prev.address = [prev.address, [address, clean(o.COUNTRY)].filter(Boolean).join(', ')].filter(Boolean).join('\n');
        prev.calendars += cal; prev.offices += 1;
        if (lines(o['PERSON IN CHARGE'])) prev.contact = [prev.contact, lines(o['PERSON IN CHARGE'])].filter(Boolean).join('\n');
      }
      continue;
    }
    if (LABEL.test(name)) continue;
    out.push({ key: `F:${srow}`, tab: 'F', srow, name, ownerSheet: '', how: 'post', calendars: cal, gifts: 0, address, country: clean(o.COUNTRY),
      phone: clean(o['Phone number']), contact: lines(o['PERSON IN CHARGE']), done: /^true$/i.test(clean(o.DONE)), note: lines(o['NJK RESPONSIBLE PERSONS']), offices: 1 });
  }
  return out;
}

// -------------------------------------------------------------------------------------------------------- the matching --

const LEGAL = new Set(['sia', 'as', 'a s', 'ab', 'uab', 'ou', 'oy', 'ltd', 'limited', 'llc', 'llp', 'inc', 'gmbh', 'bv', 'b v', 'nv', 'n v', 'sas', 'aps', 'co', 'kg', 'plc', 'pte', 'sp', 'z', 'o', 'oo', 'srl', 'spa', 'the', 'vsia']);
/** A company name for comparing: no accents, quotes, country tags (/LV/), punctuation or legal forms (SIA, Ltd, B.V. ...). */
export function normName(s) {
  const t = String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\/[a-z]{2}\//g, ' ').replace(/&/g, ' and ').replace(/["'`„“”«»‘’]/g, '')
    .replace(/\b([a-z])\.\s*([a-z])\.(?=\s|$)/g, '$1$2').replace(/[^a-z0-9]+/g, ' ').trim();
  return t.split(' ').filter((w) => w && !LEGAL.has(w)).join(' ');
}
// names that look alike but are not the same company (06.12.2026 dry run): Pro Team / Protea, Prime, SAGA
export const DOUBTFUL = new Set(['pro team', 'prime', 'saga']);
// LINKED BY HAND, checked by name AND the people in Intake (07.12.2026, the owner's picks through Intake MASTER): sheet row -> company id.
// null = not this company (a doubtful look-alike). Reederei Nord, BGI: 06.12.2026; the rest 07.12.2026 (see the import report).
export const BY_HAND = {
  'F:31': 660,     // Jan De Null -> Jan De Nul NV, on Mārcis Žabovs's list
  'LV:45': 971,    // OSM -> OSM Thome, on Mārcis Žabovs's list (Marcis Z. is the calendar owner)
  'F:34': 745,     // LOUIS DREYFUS ARMATEURS SAS: contacts Kevin Manguin, Benoit Camus on Mārcis Žabovs's list
  'F:4': 112,      // Atlas Services Group Energy B.V. (contact Francis Isken)
  'LV:64': 1778,   // Transas (Olegs Trjapkins) -> Vivid Point, where Oļegs Trjapkins is the contact, on Mārcis Žabovs's list
  'LV:17': 169,    // BGI -> BGI - Lat BGI
  'F:53': 1047,    // Reederei Nord -> Reederei Nord Shipmanagement Ltd.
  // the re-check of every row with no company or no list (07.12.2026): the sheet's person in charge is a contact of this company
  'F:11': 250,     // BW LNG: Wasim Yacoob is a contact of BW Maritime Pte. Ltd.
  'F:38': 859,     // Maritime Resource Management (MRM): Charlyn Capiral is a contact of MRM Holdings /MY/
  'F:77': 1463,    // Wilhelmsen (ex. Zeaborn): Gregory Stylianou is a contact of Wilhelmsen Ship Management
  'F:94': 1463,    // Wilhelmsen Ships Service: Marcin Drozdowski is a contact of Wilhelmsen Ship Management
  'F:101': 1838,   // Raimo Nikkilä: his own line names Mevea Ltd, and mevea.com is that company's address
  'LV:95': 864,    // MSC Shared Services Center: Olga Dzilna is a contact of MSC SHIPMANAGEMENT LIMITED
  // ... and by name, the same company under its Latvian or long name
  'LV:44': 960,    // SIA "Orca Crew Services Latvija" -> ORCA Crew Services B.V (the LT tab's row already links there)
  'LV:31': 647,    // IPS Baltics -> iPS (the LT tab's row "IPS" already links there)
  'LV:82': 1803,   // Vēja Asociācija -> Vēja Enerģijas Asociācija
  'LV:83': 891,    // NBS 1.reģionālais nodrošinājuma centrs -> NBS Nodrošinājuma pāvelniecības 1. Reģionalais nodrošinājuma centra
  // the second pass by people (07.12.2026, Intake MASTER): email domains and names of the people in Intake and on the lists
  'LV:38': 1864,   // Martide Manning Latvia -> Martide Training: its person is at martide.com, on Jānis's list
  'LV:41': 924,    // NSB Crewing Solutions Latvia -> NSB Niederelbe (nsb-group.com); 1617 NSB Reederei is the same group's second record
  'LV:98': 1797,   // RBS Claudio Rivera -> RTU Riga Business School: Claudio Rivera (rbs.lv) is its contact, on Māris Cīrulis's list
  'LV:50': 1661,   // Rix Shipping Company -> RIX Shipmanagement: the sheet's "Veronika Millere" is its contact (rixship.com, the site of 1071 too)
  'F:16': 327,     // Dredging International (DEME) -> DEME: same address (Scheldedijk 30, Zwijndrecht) and deme-group.com people
  'F:66': 1138,    // Teekay -> Seapeak: the sheet's Lamia Sari (seapeak.com) and the Glasgow address are Seapeak's, on Mārcis's list
};

/** The Intake company a sheet name is: one exact name (normalized), else one company whose name holds it or is held by it
 *  (the longest such name when several hold it is NOT guessed: more than one candidate = none). companies: [{ id, name }]. */
export function matchCompany(name, companies) {
  const n = normName(name);
  if (!n || DOUBTFUL.has(n)) return { id: null, how: null };
  const exact = companies.filter((c) => normName(c.name) === n);
  if (exact.length === 1) return { id: Number(exact[0].id), how: 'exact' };
  if (exact.length > 1) return { id: null, how: 'several' };
  if (n.length < 3) return { id: null, how: null };
  const has = (big, small) => small.length >= 3 && (' ' + big + ' ').includes(' ' + small + ' ');
  const near = companies.filter((c) => { const k = normName(c.name); return k && (has(k, n) || has(n, k)); });
  if (near.length === 1) return { id: Number(near[0].id), how: 'contains' };
  return { id: null, how: near.length ? 'several' : null };
}

// ----------------------------------------------------------------------------------------------------------- the owners --

const fold = (s) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z .]+/g, ' ').replace(/\s+/g, ' ').trim();
/** The Intake users a list owner can be: [{ email, name }] - the Grand Opening list name where the person has one (the name his
 *  colleagues see on the lists), else the Intake account's own name. */
export async function people(db) {
  const users = await db.prepare('SELECT email, display_name FROM crm_users WHERE active = 1 ORDER BY email').all();
  return users.map((u) => {
    const s = S2().find((x) => String(x.email || '').toLowerCase() === String(u.email || '').toLowerCase());
    return { email: String(u.email).toLowerCase(), name: (s && s.name) || u.display_name || u.email };
  });
}
/** The sheet's owner word -> an Intake user, only when exactly one fits: "All" = everyone; "Jānis" = the one Intake user with that
 *  first name; "Aleksejs B." = that first name and a surname starting with B; two full words must both match. Else null. */
export function ownerOf(sheet, users) {
  const t = fold(sheet);
  if (!t) return null;
  if (t === 'all') return 'all';
  const w = t.split(' ');
  const fits = users.filter((u) => {
    const n = fold(u.name).split(' ');
    if (n[0] !== w[0]) return false;
    if (w.length === 1) return true;
    const init = /^([a-z])\.?$/.exec(w[1]);
    if (init) return (n[1] || '').startsWith(init[1]);
    return w.slice(1).every((x, i) => n[i + 1] === x);
  });
  return fits.length === 1 ? fits[0].email : null;
}

// ------------------------------------------------------------------------------------------------------------ the kinds --

// his question 07.12.2026 (through Intake MASTER): mark each row business / state institution / college / partner or personal /
// unknown, so the list can show them apart. The first reading, by name; he checks it and any row is changed on the page.
const KIND_BY_HAND = {
  'LV:65': 'state', 'LV:66': 'state', 'LV:67': 'state', 'LV:71': 'state', 'LV:72': 'state', 'LV:79': 'state', 'LV:81': 'state', 'LV:83': 'state',
  'LV:84': 'state', 'LV:85': 'state', 'LV:86': 'state', 'LV:87': 'state', 'F:97': 'state', 'F:98': 'state', 'LV:63': 'state',
  'LV:80': 'college', 'LV:90': 'college', 'LV:91': 'college', 'LV:92': 'college', 'LV:93': 'college', 'LV:94': 'college', 'F:6': 'college', 'LT:115': 'college',
  'LV:73': 'partner', 'LV:75': 'partner', 'LV:76': 'partner', 'LV:77': 'partner', 'LV:78': 'partner', 'LV:98': 'partner', 'LV:99': 'partner',
  'LT:113': 'partner', 'LT:118': 'partner', 'LT:119': 'partner', 'LT:120': 'partner', 'LT:121': 'partner', 'F:100': 'partner', 'F:101': 'partner', 'LV:88': 'partner',
  'LV:68': 'unknown', 'LV:70': 'unknown', 'LV:89': 'unknown', 'LV:101': 'unknown', 'LT:114': 'unknown', 'LT:117': 'unknown', 'LT:111': 'unknown',
};
export function kindOf(row) {
  if (KIND_BY_HAND[row.key]) return KIND_BY_HAND[row.key];
  const n = fold(row.name);
  if (/\b(koledz|college|akademij|academy|universit|skola)/.test(n)) return 'college';
  if (/\b(nbs|valsts|ministrij|administracij|robezsardz|parvalde|brivost|liaa)/.test(n)) return 'state';
  return 'business';
}

// ------------------------------------------------------------------------------------------------- the Grand Opening side --

/** A short name for a list owner on a chip: the first name, with the surname's first letter when two owners share it. */
export function shortName(name, all) {
  const [first, last] = String(name || '').split(' ');
  const twins = all.filter((n) => String(n || '').split(' ')[0] === first).length > 1;
  return twins && last ? `${first} ${last[0]}.` : first || '';
}
/** The one Grand Opening chip of a calendar row. */
export function goChip(row, lists) {
  if (!row.company_id) return { kind: 'none', text: 'GO: not in Intake yet' };
  const L = lists || [];
  if (!L.length) return { kind: 'off', text: 'GO: not on a list' };
  if (printedOn(L)) return { kind: 'printed', text: 'GO: printed invitation' };
  const names = S2().map((s) => s.name);
  const inv = L.filter((l) => l.decision === 'invite');
  if (inv.length) return { kind: 'digital', text: `GO: digital (${inv.map((l) => shortName(l.name, names)).join(', ')})` };
  // A NO IS A NO (HIS RULE 07.12.2026 "Tur kur ir nē, tur ir nē!", his pick "Yes, same rule"): a director's No is not "still to decide"
  const nos = L.filter((l) => l.decision === 'no');
  if (nos.length) return { kind: 'no', text: `GO: No (${nos.map((l) => shortName(l.name, names)).join(', ')})` };
  const open = L.filter((l) => !l.decision);
  if (open.length) return { kind: 'open', text: `GO: still to decide (${open.map((l) => shortName(l.name, names)).join(', ')})` };
  return { kind: 'no', text: 'GO: not invited' };
}

// HIS PICK 07.12.2026: these calendar rows (internal, persons) get a printed invitation with no company name on it; the row's own
// name stays only as an internal label in the Excel
export const NO_NAME_ON_STICKER = ['Meitenes Ofisaa LT', 'Meitenes Studentes', 'Mūsu Meitenes Ofisaa', 'Mediki Instruktores', 'Juridiska',
  'Visas koledžas', 'Andra Forvaters', 'Andris Taxi', 'Chropenko', 'Zeltiņš', 'Māra The Coach', 'Gunita Ogriņa'];
// the sheet spells some of them its own way ("Muusu Meitenes Ofisaa", "Meitenes Ofisaa LT (Vinas atbrauc uz vietas)"): compared
// without accents, a doubled letter once, from the start of the name
export const foldName = (n) => String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/(.)\1/g, '$1').replace(/\s+/g, ' ').trim();
const NO_NAME = NO_NAME_ON_STICKER.map(foldName);
export const noNameOnSticker = (row) => !row.companyId && NO_NAME.some((n) => foldName(row.name).startsWith(n));

/** THE PRINTED INVITATIONS FROM THE GRAND OPENING LISTS (07.12.2026, his picks "Izveidot Intake" and the calendar auto-invite):
 *  a company invited with a printed invitation (printed, in person or by mail) that has no calendar row, also one with no people on
 *  any list, so it prints from the same Excel. key 'everyone' = every list; a person's key = their own list; anything else none.
 *  Read only. */
export async function printedFromLists(db, key, skipIds = new Set()) {
  const S = S2(), names = S.map((s) => s.name);
  const codes = key === 'everyone' ? S.map((s) => s.code) : S.filter((s) => String(s.email || '').toLowerCase() === String(key || '').toLowerCase()).map((s) => s.code);
  if (!codes.length) return [];
  const rows = await db.prepare(`SELECT p.sender, p.company_key, p.way, c.id, c.name, c.country, c.address, c.city FROM tc_go_company_picks p
      JOIN tc_companies c ON 'id:' || c.id = p.company_key AND c.archived_at IS NULL
    WHERE p.decision = 'invite' AND p.sender IN (${codes.map(() => '?').join(',')}) ORDER BY c.name`).all(...codes);
  const by = new Map();
  for (const r of rows) {
    const parts = String(r.way || '').split(',');
    const how = parts.includes('in_person') ? 'In person' : parts.includes('post') ? 'By mail' : parts.includes('printed') ? 'Printed' : '';
    if (!how || skipIds.has(Number(r.id))) continue;
    const s = S.find((x) => x.code === r.sender) || { name: r.sender };
    if (!by.has(Number(r.id))) by.set(Number(r.id), { name: r.name, address: [r.address, r.city].filter(Boolean).join(', '), country: r.country || '', how, lists: [] });
    by.get(Number(r.id)).lists.push(shortName(s.name, names));
  }
  return [...by.values()].map((x) => ({ ...x, go: `GO: printed invitation (${x.lists.join(', ')})` }));
}

// ---------------------------------------------------------------------------------------------------------- the list --

const DIRECTORS = () => new Set(S2().map((s) => String(s.email || '').toLowerCase()));
/** The calendar owner has a Grand Opening list of his own (his Intake account is a list owner's). */
export function isDirector(ownerEmail) {
  return DIRECTORS().has(String(ownerEmail || '').toLowerCase());
}
/** The lists a viewer may open: an admin every person's (and Everyone, and the rows by post with no owner), a user their own. */
export function openableCal(me, admin, keys) {
  if (admin) return ['everyone', ...keys];
  const mail = String((me && me.email) || '').toLowerCase();
  return mail ? [mail] : [];
}
/** A Grand Opening list code (the switch on that list) is its owner's Intake account here; anything else stays as it is. */
export function calKey(key) {
  const k = String(key || '').trim().toLowerCase();
  const s = S2().find((x) => String(x.code || '').toLowerCase() === k);
  return s ? String(s.email || '').toLowerCase() : k;
}
export const mayOpenCal =(me, admin, key) => (admin ? true : Boolean(me && me.email) && String(me.email).toLowerCase() === String(key || '').toLowerCase());

async function rowsAll(db) {
  return db.prepare(`SELECT d.*, c.name AS company_name FROM tc_calendar_deliveries d LEFT JOIN tc_companies c ON c.id = d.company_id
    WHERE d.archived_at IS NULL ORDER BY d.id`).all();
}
const keyOfRow = (r) => (r.owner_email ? String(r.owner_email) : r.owner_sheet ? 'sheet:' + r.owner_sheet : 'post');

/** One person's calendars (their own rows + the rows for All), with the Grand Opening side of each company. */
export async function calList(db, key, { me = null, admin = false } = {}) {
  const users = await people(db), nameOf = new Map(users.map((u) => [u.email, u.name]));
  const all = await rowsAll(db), go = await companiesOnLists(db);
  const label = (k) => (k === 'everyone' ? 'Everyone' : k === 'post' ? 'By mail' : k === 'all' ? 'All' : k.startsWith('sheet:') ? k.slice(6) : nameOf.get(k) || k);
  const keys = [...new Set(all.map(keyOfRow).filter((k) => k !== 'all'))]
    .sort((a, b) => (a === 'post') - (b === 'post') || a.startsWith('sheet:') - b.startsWith('sheet:') || label(a).localeCompare(label(b), 'lv'));
  const lists = openableCal(me, admin, keys);
  const pick = lists.includes(key) ? key : (me && lists.includes(String(me.email || '').toLowerCase()) ? String(me.email).toLowerCase() : lists[0]);
  if (!pick) return { key: null, lists: [], names: {}, rows: [] };
  const rows = all.filter((r) => pick === 'everyone' || keyOfRow(r) === pick || (r.owner_email === 'all' && !String(pick).startsWith('sheet:') && pick !== 'post'))
    .map((r) => {
      const L = go.get(Number(r.company_id)) || [];
      // HIS RULE 07.12.2026 ("Tak jau teicu!"): "Visi kuriem būs kalendārs būs arī fizisks uzaicinājums": every calendar takes a
      // printed invitation with it, except a company a director said No to and nobody invited ("Tur kur ir nē, tur ir nē!").
      // Display and export only: no list pick is written, the directors' own Invite / No stay as they are.
      const goNo = L.some((l) => l.decision === 'no') && !L.some((l) => l.decision === 'invite');
      const printed = !goNo;
      const onList = L.length > 0;
      return { id: Number(r.id), key: r.source_key, name: r.name, company: r.company_name || '', companyId: r.company_id ? Number(r.company_id) : null,
        owner: r.owner_email || '', ownerName: r.owner_email === 'all' ? 'All' : r.owner_email ? nameOf.get(r.owner_email) || r.owner_email : r.owner_sheet || '',
        ownerSheet: r.owner_sheet || '', how: r.how, calendars: Number(r.calendars) || 0, gifts: Number(r.gifts) || 0, address: r.address || '',
        country: r.country || '', contact: r.contact || '', note: r.note || '', kind: KINDS.includes(r.kind) ? r.kind : 'unknown',
        done: Boolean(r.done_at), doneAt: r.done_at || null, doneBy: r.done_by || '',
        go: goChip(r, L), printed, onList,
        // his rule 07.12.2026: a printed invitation for every company on a list that gets a calendar, and everyone visited by hand
        needsPrinted: false,
        // not on any list yet while the calendar owner is a director: his own decision (07.12.2026, "Not on a GO list yet")
        notOnList: !onList && isDirector(r.owner_email) };
    }).sort((a, b) => a.name.localeCompare(b.name, 'lv', { sensitivity: 'base' }));
  const n = (f) => rows.filter(f).length;
  const goCode = (S2().find((s) => String(s.email || '').toLowerCase() === pick) || {}).code || '';
  return { key: pick, name: label(pick), lists, goCode, names: Object.fromEntries(lists.map((k) => [k, label(k)])), rows,
    owners: [{ email: 'all', name: 'All' }, ...users], kinds: KIND_NAMES,
    figures: { all: rows.length, printed: n((r) => r.printed), only: n((r) => !r.printed), missing: n((r) => r.needsPrinted), notOnList: n((r) => r.notOnList), done: n((r) => r.done) } };
}

/** For the Grand Opening list cards: 'id:<company>' -> [{ owner, how, calendars }] for every company that gets a calendar. */
export async function goCalendars(db) {
  const users = await people(db), nameOf = new Map(users.map((u) => [u.email, u.name]));
  const out = {};
  for (const r of await db.prepare('SELECT company_id, owner_email, owner_sheet, how, calendars FROM tc_calendar_deliveries WHERE archived_at IS NULL AND company_id IS NOT NULL').all()) {
    const k = 'id:' + Number(r.company_id);
    (out[k] ||= []).push({ owner: r.owner_email === 'all' ? 'All' : r.owner_email ? nameOf.get(r.owner_email) || '' : r.owner_sheet || '', how: r.how, calendars: Number(r.calendars) || 0 });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------------------ the edits --

const FIELDS = { calendars: 'Calendars', gifts: 'Gifts', owner_email: 'Owner', address: 'Address', kind: 'Kind', how: 'How', company_id: 'Intake company', done: 'Done' };
/** May this viewer change this row: an admin any, a user a row on their own list (theirs or All's). */
export const mayEdit = (me, admin, row) => Boolean(admin) || (Boolean(me && me.email) && [String(me.email).toLowerCase(), 'all'].includes(String(row.owner_email || '')));

/** One row changed from the page: { calendars, gifts, owner, address, kind, how, company, done }; only what is given and differs
 *  is written, each change a line in the log. company = an Intake company name exactly as Intake has it, '' = not in Intake. */
export async function editRow(db, id, b, actor, { me = null, admin = false } = {}) {
  const row = await db.prepare('SELECT * FROM tc_calendar_deliveries WHERE id = ? AND archived_at IS NULL').get(Number(id));
  if (!row) throw new TcInputError('There is no such calendar row.');
  if (!mayEdit(me, admin, row)) throw Object.assign(new TcInputError('This row is not on your list.'), { status: 403 });
  const set = {};
  const num = (v, what) => { const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 999) throw new TcInputError(`${what}: a whole number from 0 to 999.`); return n; };
  if (b.calendars !== undefined) set.calendars = num(b.calendars, 'Calendars');
  if (b.gifts !== undefined) set.gifts = num(b.gifts, 'Gifts');
  if (b.address !== undefined) { const a = lines(b.address); if (a.length > 600) throw new TcInputError('The address is too long.'); set.address = a || null; }
  if (b.kind !== undefined) { if (!KINDS.includes(String(b.kind))) throw new TcInputError('Pick a kind from the list.'); set.kind = String(b.kind); }
  if (b.how !== undefined) { if (!HOWS.includes(String(b.how))) throw new TcInputError('By hand or by mail?'); set.how = String(b.how); }
  if (b.owner !== undefined) {
    const o = String(b.owner || '').trim().toLowerCase();
    if (o && o !== 'all' && !(await people(db)).some((u) => u.email === o)) throw new TcInputError('Pick the owner from the list.');
    set.owner_email = o || null;
  }
  if (b.company !== undefined) {
    const n = String(b.company || '').trim();
    if (!n) set.company_id = null;
    else {
      const hit = await db.prepare('SELECT id FROM tc_companies WHERE archived_at IS NULL AND LOWER(name) = LOWER(?)').all(n);
      if (hit.length !== 1) throw new TcInputError(hit.length ? 'Two Intake companies have this name: open the company and use its exact name.' : 'No Intake company has exactly this name.');
      set.company_id = Number(hit[0].id);
    }
  }
  const at = nowIso(), log = [];
  if (b.done !== undefined) {
    const want = Boolean(b.done);
    if (want !== Boolean(row.done_at)) { set.done_at = want ? at : null; set.done_by = want ? actor : null; log.push(['done', row.done_at ? 'yes' : 'no', want ? 'yes' : 'no']); }
  }
  for (const k of Object.keys(set)) if (k in FIELDS && k !== 'done' && String(set[k] ?? '') !== String(row[k] ?? '')) log.push([k, row[k] ?? null, set[k] ?? null]);
  if (!log.length) return { ok: true, unchanged: true };
  const cols = Object.keys(set);
  await db.transaction(async (tx) => {
    await tx.prepare(`UPDATE tc_calendar_deliveries SET ${cols.map((c) => c + ' = ?').join(', ')}, updated_at = ?, updated_by = ? WHERE id = ?`).run(...cols.map((c) => set[c]), at, actor, Number(id));
    for (const [field, old, nu] of log) await tx.prepare('INSERT INTO tc_calendar_log (delivery_id, field, old, new, at, by_name) VALUES (?,?,?,?,?,?)').run(Number(id), field, old === null ? null : String(old), nu === null ? null : String(nu), at, actor);
  });
  return { ok: true };
}

// ----------------------------------------------------------------------------------------------------------- the import --

// HIS PICK 07.12.2026 "Jā, Dmitrijam": a calendar company that no Grand Opening list has, whose calendar owner is one of the four he
// named (no list of their own), goes onto Dmitrijs Semjonovs's list, Invite + printed invitation preset (set by the import, his
// decision). Only a company in Intake with people can go on a list: a row not in Intake yet waits for its company. A calendar owner
// with a list (a director) stays off every list: his own decision ("Not on a GO list yet"). Everything else: no rule yet.
export const TO_DS = 'DS';
export const DS_OWNERS = new Set(['ilze', 'marina', 'rivars', 'aleksandrs l.']);

/** The import, worked out and written nowhere: every row with its company, owner and kind, the counts, the people who would go
 *  onto Dmitrijs's list, and a hash of all of it (the apply must name the same hash). */
/** baseline: the reviewed match of the 06.12.2026 dry run ({ 'LV:4': 16, 'F:11': null, ... }, from match2.json); a row it names
 *  keeps that company unless BY_HAND says otherwise or the name is a doubtful look-alike; a row it does not name is matched here. */
export function baselineOf(match2) {
  const out = {};
  for (const r of Array.isArray(match2) ? match2 : []) out[`${r.tab}:${Number(r.srow)}`] = r.cid ? Number(r.cid) : null;
  return out;
}
export async function plan(db, lvText, foreignText, { baseline = {} } = {}) {
  const rows = [...parseLvLt(lvText), ...parseForeign(foreignText)];
  const companies = await db.prepare('SELECT id, name FROM tc_companies WHERE archived_at IS NULL').all();
  const ids = new Set(companies.map((c) => Number(c.id)));
  const users = await people(db), go = await companiesOnLists(db);
  const have = new Set((await db.prepare('SELECT source_key FROM tc_calendar_deliveries').all()).map((r) => r.source_key));
  const out = [];
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  for (const r of rows) {
    const id = (v) => (v && ids.has(Number(v)) ? Number(v) : null);
    const m = own(BY_HAND, r.key) ? { id: id(BY_HAND[r.key]), how: BY_HAND[r.key] ? 'by hand' : null }
      : DOUBTFUL.has(normName(r.name)) ? { id: null, how: 'doubtful' }
      : own(baseline, r.key) ? { id: id(baseline[r.key]), how: baseline[r.key] ? 'reviewed' : null }
      : matchCompany(r.name, companies);
    const owner = ownerOf(r.ownerSheet, users);
    const L = m.id ? go.get(m.id) || [] : [];
    const bucket = !m.id ? 'not_in_intake' : !L.length ? 'not_on_list' : printedOn(L) ? 'printed' : L.some((l) => l.decision === 'invite') ? 'digital' : L.some((l) => !l.decision) ? 'undecided' : 'go_no';
    // on no Grand Opening list (in Intake or not yet): a director's own decision, Dmitrijs's list for the owners he named, else no rule yet
    const off = bucket === 'not_on_list' || bucket === 'not_in_intake';
    const target = !off ? null : isDirector(owner) ? 'open_director' : DS_OWNERS.has(fold(r.ownerSheet)) ? TO_DS : 'no_rule';
    out.push({ ...r, companyId: m.id, match: m.how, owner, kind: kindOf(r), bucket, target, exists: have.has(r.key) });
  }
  // the people who would go onto Dmitrijs's list: the company's Intake contacts not on any list yet (one email once)
  const place = [];
  const onAny = new Set((await db.prepare('SELECT ch_contact_id FROM tc_go_stage2').all()).map((x) => x.ch_contact_id));
  const mails = new Set((await db.prepare("SELECT LOWER(email) AS e FROM tc_go_stage2 WHERE gone = 0 AND email IS NOT NULL AND email <> ''").all()).map((x) => x.e));
  const toDs = [...new Map(out.filter((r) => r.target === TO_DS && r.companyId).map((r) => [r.companyId, r])).values()];
  for (const r of toDs) {
    const ks = await db.prepare(`SELECT k.id, k.name, k.position, k.email, k.ch_contact_id, c.name AS co, c.country FROM tc_company_contacts k JOIN tc_companies c ON c.id = k.company_id
      WHERE k.company_id = ? AND k.archived_at IS NULL AND k.hidden_at IS NULL ORDER BY k.id`).all(r.companyId);
    let n = 0;
    for (const k of ks) {
      const e = String(k.email || '').trim().toLowerCase();
      if ((k.ch_contact_id && onAny.has(k.ch_contact_id)) || (e && mails.has(e)) || (!e && !String(k.name || '').trim())) continue;
      if (e) mails.add(e);
      place.push({ companyId: r.companyId, company: k.co, country: k.country && !/^total$/i.test(String(k.country).trim()) ? k.country : null, contactId: Number(k.id), ch: k.ch_contact_id || null,
        name: k.name || null, position: k.position || null, email: e || null, calendarRow: r.key });
      n++;
    }
    r.people = n;
  }
  const tally = (f) => out.reduce((o, r) => { const k = f(r); o[k] = (o[k] || 0) + 1; return o; }, {});
  const counts = { rows: out.length, new: out.filter((r) => !r.exists).length, byTab: tally((r) => r.tab), byBucket: tally((r) => r.bucket), byTarget: tally((r) => r.target || 'none'),
    byKind: tally((r) => r.kind), byOwner: tally((r) => r.owner === 'all' ? 'All' : r.owner || (r.ownerSheet ? 'unmapped: ' + r.ownerSheet : r.how === 'post' ? 'no owner (by post)' : 'no owner (by hand)')),
    byTargetOwner: tally((r) => (r.target ? `${r.target} | ${r.owner === 'all' ? 'All' : r.ownerSheet || (r.how === 'post' ? 'foreign, no owner' : 'no owner')}${r.companyId ? '' : ' | not in Intake'}` : 'on a list')),
    toDs: { rows: out.filter((r) => r.target === TO_DS).length, notInIntake: out.filter((r) => r.target === TO_DS && !r.companyId).length,
      companies: toDs.length, withPeople: toDs.filter((r) => r.people).length, people: place.length } };
  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256').update(JSON.stringify({ rows: out.map((r) => [r.key, r.name, r.companyId, r.owner, r.ownerSheet, r.how, r.calendars, r.gifts, r.address, r.kind, r.done, r.target]), place })).digest('hex').slice(0, 12);
  return { rows: out, place, counts, hash, unmapped: [...new Set(out.filter((r) => r.ownerSheet && !r.owner).map((r) => r.ownerSheet))] };
}

/** The import written, in one transaction: the rows not there yet, and the people onto Dmitrijs's list with the company preset
 *  to Invite + printed. Refuses unless `hash` is the plan's own. Never creates a company or a contact. */
export async function apply(db, P, hash, actor = 'calendar import') {
  if (!hash || hash !== P.hash) throw new TcInputError('Run the dry run first and give its hash.');
  const at = nowIso();
  const { logTcActivity } = await import('./tc.js');
  const ds = S2().find((s) => s.code === TO_DS) || { name: TO_DS };
  return db.transaction(async (tx) => {
    let rows = 0, people = 0;
    for (const r of P.rows) {
      if (r.exists) continue;
      await tx.prepare(`INSERT INTO tc_calendar_deliveries (source_key, season, name, company_id, owner_email, owner_sheet, how, calendars, gifts, address, country, phone, contact, note, kind,
        done_at, done_by, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(r.key, SEASON, r.name, r.companyId, r.owner, r.ownerSheet || null, r.how, r.calendars, r.gifts,
        r.address || null, r.country || null, r.phone || null, r.contact || null, r.note || null, r.kind, r.done ? at : null, r.done ? 'Planning of customers' : null, at, actor);
      rows++;
    }
    const cos = new Set();
    for (const k of P.place) {
      const ch = k.ch || 'intake:' + k.contactId;
      if (!k.ch) await tx.prepare('UPDATE tc_company_contacts SET ch_contact_id = ? WHERE id = ? AND ch_contact_id IS NULL').run(ch, k.contactId);
      await tx.prepare(`INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, company, position, country, email, gone, loaded_at, loaded_by) VALUES (?,?,?,?,?,?,?,0,?,?)`)
        .run(ch, TO_DS, k.name, k.company, k.position, k.country, k.email, at, actor);
      await logTcActivity(tx, k.companyId, { kind: 'edit', field: 'go_list', old: null, new: ds.name, body: `Added to the Grand Opening list of ${ds.name} (gets a calendar)`, actor, at, contactId: k.contactId });
      cos.add(k.companyId); people++;
    }
    for (const id of cos) {
      await tx.prepare(`INSERT INTO tc_go_company_picks (sender, company_key, decision, way, set_at, set_by) VALUES (?,?,?,?,?,?)
        ON CONFLICT (sender, company_key) DO UPDATE SET decision = excluded.decision, way = excluded.way, set_at = excluded.set_at, set_by = excluded.set_by`)
        .run(TO_DS, 'id:' + id, 'invite', 'digital,printed', at, actor);
    }
    if (cos.size) await tx.prepare('INSERT INTO tc_go_saves (sender, at, by_name) VALUES (?,?,?)').run(TO_DS, at, actor);
    return { rows, people, companies: cos.size };
  });
}
