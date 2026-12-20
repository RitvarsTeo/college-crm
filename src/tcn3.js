// TRAINING CENTRE COMPANIES <-> N3 COMPANIES (his rule 19.12.2026: "existing client we dont need them here. we talk about new
// clients and win-backs! win backs are those who havent sent any seafarer in the last 12 months.").
// N3 (schema n3, read only, synced by N3's own team) knows who sent a seafarer and when; Intake's tc_companies do not carry
// N3's company id. tc_company_n3_links is the stored link: one N3 company belongs to at most one Training Centre company,
// with how it was matched and by whom. Only an exact or a normalised name match links by itself, and only when exactly one
// Training Centre company has that name; every looser look-alike is listed for a person to check, never linked. A pair a
// person marked wrong (how = 'not') is never linked again by the matcher.
//
// THE ONE N3 READ: one grouped query, the last start date per N3 company (removed registrations left out), never rows.
import { createHash } from 'node:crypto';

const LEGAL = /\b(sia|as|a\/s|aps|asa|ltd|limited|gmbh|ou|oü|uab|bv|b\.v|nv|n\.v|inc|llc|co|corp|corporation|kg|ab|oy|oyj|plc|s\.a|sa|sp\. z o\.o|spzoo|srl|spa|pte|pvt|filiāle|filiale|branch|old)\b\.?/giu;

/** The key two names are compared on: no country tags (/LV/, LV/), no legal form, no accents, letters and digits only. */
export function nameKey(name) {
  return String(name ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\/[a-z]{2}\//g, ' ').replace(/^[a-z]{2}\/\s*/, ' ').replace(/\(.*?\)/g, ' ')
    .replace(LEGAL, ' ').replace(/[^a-z0-9]+/g, '');
}

const COMMON = new Set(['baltic', 'marine', 'maritime', 'shipping', 'ship', 'crew', 'crewing', 'sea', 'ocean', 'offshore', 'global',
  'international', 'masters', 'the', 'nordic', 'north', 'euro', 'latvian', 'riga', 'riga', 'lat', 'lv', 'old', 'uab', 'sia']);
/** N3 books many vessels as "Group - Vessel" (Stena - Stena Flavia, OSM - Halti): the group part, as a key; '' when generic. */
export function groupKey(name) {
  const s = String(name ?? '').replace(/^[A-Za-z]{2}\/\s*/, '');
  if (!/ - /.test(s)) return '';
  const head = s.split(' - ')[0];
  const first = head.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)[0] || '';
  return COMMON.has(first) ? '' : nameKey(head);
}

/**
 * The links a matcher may make by itself, and the look-alikes for review. tc = [{ id, name }], n3 = [{ id, name }],
 * known = the stored links [{ n3_company_id, tc_company_id, how }]. Pure: nothing is read or written here.
 */
export function matchCompanies(tc, n3, known = []) {
  const taken = new Map(known.map((k) => [String(k.n3_company_id), k]));
  const wrong = new Set(known.filter((k) => k.how === 'not').map((k) => `${k.n3_company_id}|${k.tc_company_id}`));
  const exact = new Map(), byKey = new Map();
  for (const c of tc) {
    const e = String(c.name || '').trim().toLowerCase(), k = nameKey(c.name);
    if (e) exact.set(e, [...(exact.get(e) || []), c]);
    if (k.length >= 3) byKey.set(k, [...(byKey.get(k) || []), c]);
  }
  const keyed = tc.map((c) => [c, nameKey(c.name)]);
  const links = [], review = [];
  for (const n of n3) {
    const id = String(n.id);
    if (taken.has(id)) continue;
    const e = exact.get(String(n.name || '').trim().toLowerCase()) || [];
    const k = nameKey(n.name), byK = byKey.get(k) || [];
    // look-alikes: one key starts with the other (6+ letters); N3's "Group - Vessel" names by their group (4+ letters, the
    // group's first word not a common word); or the same name on several Training Centre companies
    const g = groupKey(n.name);
    const alike = keyed.filter(([, t]) => (t.length >= 6 && k.length >= 6 && t !== k && (k.startsWith(t) || t.startsWith(k)))
      || (g.length >= 4 && t.length >= 4 && (t === g || t.startsWith(g) || g.startsWith(t)))).map(([c]) => c);
    const [hit, how] = e.length === 1 ? [e[0], 'exact'] : byK.length === 1 && !e.length ? [byK[0], 'normalised'] : [null, null];
    if (hit && !wrong.has(`${id}|${hit.id}`)) {
      links.push({ n3Id: id, n3Name: n.name, tcId: Number(hit.id), tcName: hit.name, how });
      // Intake may hold the same client twice (Stena and Stena Line): the other look-alikes of a linked N3 company wait for a check
      const twins = alike.filter((c) => Number(c.id) !== Number(hit.id) && !wrong.has(`${id}|${c.id}`)).slice(0, 5);
      if (twins.length) review.push({ n3Id: id, n3Name: n.name, linked: true, candidates: twins.map((c) => ({ tcId: Number(c.id), tcName: c.name })) });
      continue;
    }
    const near = (e.length > 1 ? e : byK.length > 1 ? byK : alike).filter((c) => !wrong.has(`${id}|${c.id}`)).slice(0, 5);
    if (near.length) review.push({ n3Id: id, n3Name: n.name, candidates: near.map((c) => ({ tcId: Number(c.id), tcName: c.name })) });
  }
  return { links, review };
}

/** The last start date per N3 company: one grouped read of n3.registrations (removed ones left out). {} when N3 is not there. */
export async function n3LastSent(db) {
  try {
    const rows = await db.prepare(`SELECT company_id, CAST(MAX(start_date) AS TEXT) AS last FROM n3.registrations
      WHERE removed_at IS NULL AND company_id IS NOT NULL GROUP BY company_id`).all();
    return new Map(rows.map((r) => [String(r.company_id), String(r.last).slice(0, 10)]));
  } catch { return null; }   // no n3 schema here (a local copy, a test): the caller says so instead of guessing
}

/** Per Training Centre company: the last date any of its linked N3 companies has a seafarer starting. */
export async function lastSentByTcCompany(db, known) {
  const last = known || await n3LastSent(db);
  if (!last) return null;
  const links = await db.prepare("SELECT n3_company_id, tc_company_id FROM tc_company_n3_links WHERE how IN ('exact', 'normalised', 'hand', 'person')").all();
  const out = new Map();
  for (const l of links) {
    const d = last.get(String(l.n3_company_id));
    if (d && (!out.has(Number(l.tc_company_id)) || d > out.get(Number(l.tc_company_id)))) out.set(Number(l.tc_company_id), d);
  }
  return out;
}

// THE SEED (scripts/tc_n3_links.mjs, a preview with a hash first, then --apply <hash>). One grouped N3 read of names; the
// outreach session's hand check (scripts/tc_n3_hand_2026_12_19.json: Training Centre companies it found active in N3 by hand)
// turns a look-alike into a link only when exactly one of its candidates is such a company. A hand-checked active company also
// gets its first-word look-alikes as rows to check, so it is held out of both lists until a person decides.
async function n3Names(db) {
  return (await db.prepare(`SELECT company_id AS id, MAX(company_name) AS name FROM n3.registrations
    WHERE removed_at IS NULL AND company_id IS NOT NULL GROUP BY company_id`).all()).map((r) => ({ id: String(r.id), name: String(r.name || '') }));
}

export async function planLinks(db, hand = { active: [] }) {
  const tc = await db.prepare('SELECT id, name FROM tc_companies WHERE archived_at IS NULL AND hidden_at IS NULL').all();
  const known = await db.prepare("SELECT n3_company_id, tc_company_id, how FROM tc_company_n3_links WHERE how <> 'review'").all();
  const n3 = await n3Names(db);
  const { links, review } = matchCompanies(tc, n3, known);
  const handIds = new Set((hand.active || []).map((a) => Number(a.tcId)));
  const rows = links.map((l) => ({ n3Id: l.n3Id, n3Name: l.n3Name, tcId: l.tcId, how: l.how }));
  const linkedN3 = new Set(rows.map((r) => r.n3Id));
  for (const r of review) {
    // a look-alike: the hand check picks one when exactly one candidate is a company it found active (a twin of a linked N3
    // company: every hand-checked one); every other candidate waits for a person
    const h = r.candidates.filter((c) => handIds.has(c.tcId));
    const pick = r.linked ? h : h.length === 1 ? h : [];
    for (const c of pick) rows.push({ n3Id: r.n3Id, n3Name: r.n3Name, tcId: c.tcId, how: 'hand' });
    if (pick.length) linkedN3.add(r.n3Id);
    const picked = new Set(pick.map((c) => c.tcId));
    for (const c of r.candidates) if (!picked.has(c.tcId)) rows.push({ n3Id: r.n3Id, n3Name: r.n3Name, tcId: c.tcId, how: 'review' });
  }
  const words = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !COMMON.has(w));
  for (const a of hand.active || []) {
    const w = words((tc.find((c) => Number(c.id) === Number(a.tcId)) || a).name)[0];
    if (!w) continue;
    // also when linked: a hand-checked active company may have a second N3 company the names do not show (Montec SM / MONTEC SHIP)
    for (const n of n3) if (words(n.name).includes(w) && !rows.some((r) => r.n3Id === n.id && r.tcId === Number(a.tcId)) && !known.some((k) => String(k.n3_company_id) === n.id && Number(k.tc_company_id) === Number(a.tcId)))
      rows.push({ n3Id: n.id, n3Name: n.name, tcId: Number(a.tcId), how: 'review' });
  }
  rows.sort((x, y) => x.n3Id.localeCompare(y.n3Id) || x.tcId - y.tcId);
  const hash = createHash('sha256').update(JSON.stringify(rows.map((r) => [r.n3Id, r.tcId, r.how]))).digest('hex').slice(0, 12);
  const count = (h) => rows.filter((r) => r.how === h).length;
  return { rows, hash, counts: { exact: count('exact'), normalised: count('normalised'), hand: count('hand'), review: count('review') } };
}

/** Write a previewed plan: new rows only (a stored row, a person's decision above all, is never changed). */
export async function applyLinks(db, plan, { by, at = new Date().toISOString() } = {}) {
  let added = 0;
  await db.transaction(async (t) => {
    for (const r of plan.rows) {
      const had = await t.prepare('SELECT 1 AS x FROM tc_company_n3_links WHERE n3_company_id = ? AND tc_company_id = ?').get(r.n3Id, r.tcId);
      if (had) continue;
      await t.prepare('INSERT INTO tc_company_n3_links (n3_company_id, tc_company_id, n3_name, how, by_name, at) VALUES (?,?,?,?,?,?)')
        .run(r.n3Id, r.tcId, String(r.n3Name).slice(0, 300), r.how, String(by || 'seed').slice(0, 120), at);
      added++;
    }
  });
  return { added };
}

/** A person's answer on one look-alike: "Same company" links it (and drops the N3 company's other look-alikes), "Not this" never again. */
export async function decidePair(db, { n3Id, tcId, same, by, at = new Date().toISOString() } = {}) {
  const n = String(n3Id || '').slice(0, 64), t = Number(tcId);
  if (!n || !Number.isInteger(t)) return { error: 'Which pair?' };
  const row = await db.prepare("SELECT how FROM tc_company_n3_links WHERE n3_company_id = ? AND tc_company_id = ?").get(n, t);
  if (!row) return { error: 'not found' };
  if (row.how !== 'review') return { error: 'This pair was already decided.' };
  const who = String(by || '').slice(0, 120) || 'Training Centre';
  await db.transaction(async (x) => {
    await x.prepare('UPDATE tc_company_n3_links SET how = ?, by_name = ?, at = ? WHERE n3_company_id = ? AND tc_company_id = ?')
      .run(same ? 'person' : 'not', who, at, n, t);
    if (same) await x.prepare("UPDATE tc_company_n3_links SET how = 'not', by_name = ?, at = ? WHERE n3_company_id = ? AND tc_company_id <> ? AND how = 'review'")
      .run(who, at, n, t);
  });
  return { ok: true, how: same ? 'person' : 'not' };
}
