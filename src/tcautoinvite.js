// CALENDAR COMPANIES ARE INVITED (07.12.2026). His rule, relayed by "Kalendāri un uzaicinājumi": "Bet visi kas ir kalendaru
// kompanijas, automatiski digital un physical invite iet!" and "tur nav ko lemt": every company that gets a calendar is invited
// to the Grand Opening, digital + printed, with no director's decision needed. His pick "Paliek Nē": a company a director said No
// to (and nobody invited) stays No; an existing No is never changed. His pick "Dmitrijam": Jānis's "New For Additional with
// Lithuania and Estonia" list is invited the same way.
//
//   on a director's list, undecided    -> Invite digital,printed on that director's list (each list where it is undecided)
//   on a director's list, Invite       -> stays Invite, printed added to the way when it has no printed / in person / by mail
//   on no list                         -> onto Dmitrijs Semjonovs's list (people from Intake, as the calendar import places them)
//   No on a list and Invite on none    -> untouched (his "Paliek Nē")
//
// plan() works it out and writes nothing; apply() writes it in one transaction when given the plan's own hash.
import { TC, TcInputError, nameKey } from './tc.js';
import { companyKeysOnLists, wayHas, wayNorm } from './tcmylist.js';

export const TO_DS = 'DS';
// words too common to say two names are one company on their own
const GENERIC = new Set(['latvijas', 'latvia', 'latvija', 'riga', 'rigas', 'nbs', 'management', 'shipping', 'shipmanagement', 'crew', 'crewing', 'services', 'service',
  'group', 'marine', 'maritime', 'hotel', 'baltic', 'baltics', 'med', 'sar', 'agency', 'centre', 'center', 'national', 'nacionala'])
const S2 = () => ((((TC.grandOpening || {}).stage2 || {}).senders) || []);
const nowIso = () => new Date().toISOString();
const withPrinted = (way) => wayNorm('invite', [way || '', 'printed'].join(','));
const hasPhysical = (way) => wayHas(way, 'printed') || wayHas(way, 'in_person') || wayHas(way, 'post');

/** eeLt: the rows of estonia_lithuania_list_2026-12-07.json ({ sheet_row, name, country, intake_company_id }). */
export async function plan(db, eeLt = [], opts = {}) {
  const live = new Map((await db.prepare('SELECT id, name, archived_at FROM tc_companies').all()).map((c) => [Number(c.id), c]));
  const calRows = await db.prepare('SELECT id, name, company_id, owner_email, owner_sheet, how, address, country FROM tc_calendar_deliveries WHERE archived_at IS NULL ORDER BY id').all();
  const sources = new Map(); // companyId -> Set('calendar' | 'eelt')
  const add = (id, src) => { if (!sources.has(id)) sources.set(id, new Set()); sources.get(id).add(src); };
  const calNoCompany = [], links = [];
  // HIS PICK 07.12.2026: a calendar row named for a person at a company is linked to that company (Giedrius Juodis -> Lloyd's Register)
  // HIS PICK 07.12.2026 "Link to the closest": a look-alike row is linked by its row id ({ rowId, companyId }); a linked company on no
  // list goes onto the calendar owner's own list when the owner is a director (else Dmitrijs's, as any calendar company)
  const linkOwner = new Map();   // companyId -> director code
  const senderByMail = new Map(S2().map((s) => [String(s.email || '').toLowerCase(), s.code]));
  for (const r of calRows) {
    const l = (opts.linkRows || []).find((x) => !r.company_id && (x.rowId ? Number(x.rowId) === Number(r.id) : String(r.name || '').trim().toLowerCase().startsWith(String(x.name).toLowerCase())));
    if (l && live.get(Number(l.companyId)) && !live.get(Number(l.companyId)).archived_at) {
      links.push({ rowId: Number(r.id), name: r.name, companyId: Number(l.companyId), company: live.get(Number(l.companyId)).name }); r.company_id = Number(l.companyId);
      const code = senderByMail.get(String(r.owner_email || '').toLowerCase());
      if (code && code !== TO_DS) linkOwner.set(Number(l.companyId), code);
    }
  }
  for (const r of calRows) {
    const id = Number(r.company_id) || 0;
    if (!id) { calNoCompany.push({ rowId: Number(r.id), name: r.name, owner: r.owner_sheet || (r.owner_email === 'all' ? 'All' : r.owner_email ? 'owner' : ''), ownerMail: String(r.owner_email || '').toLowerCase(), how: r.how, address: r.address || null, country: r.country || null }); continue; }
    if (live.get(id) && !live.get(id).archived_at) add(id, 'calendar');
  }
  const ee = { rows: eeLt.length, matched: 0, archived: [], notInIntake: [], newRows: [], companies: new Set() };
  for (const r of eeLt) {
    // HIS PICK 07.12.2026 "Both same": opts.eeMap names the Intake company of a row by its name
    const id = Number(r.intake_company_id) || Number((opts.eeMap || {})[String(r.name || '').trim()]) || 0;
    if (!id || !live.get(id)) { ee.notInIntake.push(String(r.name || '').trim()); ee.newRows.push({ row: r.sheet_row, name: String(r.name || '').trim(), country: r.country || null }); continue; }
    ee.matched++;
    if (live.get(id).archived_at) { ee.archived.push({ id, name: live.get(id).name }); continue; }
    ee.companies.add(id); add(id, 'eelt');
  }

  const lists = await companyKeysOnLists(db);
  const picks = [];   // { code, key, companyId, old: { decision, way }, next: { decision, way }, kind }
  const stayNo = [], toDs = [];
  // HIS PICK 07.12.2026 "Jā, visi 3": the Nos on Aleksejs Maļinovskis's list named in opts.alma.flip become Invite on his list
  // (digital, + printed with a calendar). These are the only No picks that may change; every other No stays ("Paliek Nē").
  const norm = (n) => String(n || '').trim().toLowerCase();
  const flipNames = ((opts.alma && opts.alma.flip) || []).map(norm);
  const flipIds = new Set([...live.values()].filter((c) => !c.archived_at && flipNames.some((f) => norm(c.name).startsWith(f))).map((c) => Number(c.id)));
  const calIdSet = new Set(calRows.map((r) => Number(r.company_id)).filter(Boolean));
  // THE ONLY NOs THAT CHANGE (his words 07.12.2026: Mārcis "ja ir kalendārs, tad liekam visiem invite digitāls + physical", "pārējiem
  // arī liekam", "AB"): opts.flipNos = [{ code, names, setBy }], each a No on that list for a company whose name starts so. Every
  // other No stays as it is.
  const { foldName } = await import('./tccal.js');
  const flipOn = new Map();   // 'code|id' -> setBy
  for (const f of opts.flipNos || []) for (const c of live.values()) {
    if (!c.archived_at && (f.names || []).some((n) => foldName(c.name).startsWith(foldName(n)))) flipOn.set(f.code + '|' + Number(c.id), f.setBy || null);
  }
  const isFlip = (l, id) => l.decision === 'no' && ((Boolean(opts.alma) && l.code === opts.alma.code && flipIds.has(id)) || flipOn.has(l.code + '|' + id));
  const flipBy = (l, id) => (opts.alma && l.code === opts.alma.code && flipIds.has(id) ? opts.alma.setBy : flipOn.get(l.code + '|' + id)) || null;
  const flipWay = (id) => (calIdSet.has(id) ? 'digital,printed' : 'digital');
  for (const [id, src] of sources) {
    const L = lists.get(id) || [];
    const no = L.some((l) => l.decision === 'no' && !isFlip(l, id)), inv = L.some((l) => l.decision === 'invite' || isFlip(l, id));
    if (no && !inv) { stayNo.push({ id, name: live.get(id).name, src: [...src] }); continue; }
    if (!L.length && linkOwner.has(id)) {
      const code = linkOwner.get(id);
      picks.push({ code, key: 'id:' + id, companyId: id, old: { decision: null, way: null }, next: { decision: 'invite', way: 'digital,printed' }, kind: 'invited', src: [...src] });
      continue;
    }
    if (!L.length) { toDs.push({ id, name: live.get(id).name, src: [...src] }); continue; }
    for (const l of L) {
      if (isFlip(l, id)) {
        picks.push({ code: l.code, key: l.key, companyId: id, name: live.get(id).name, old: { decision: 'no', way: l.rawWay }, next: { decision: 'invite', way: flipWay(id) }, kind: 'no_flipped', setBy: flipBy(l, id), src: [...src] });
        continue;
      }
      if (l.decision === 'no') continue;
      if (l.decision === 'invite') {
        if (hasPhysical(l.way)) picks.push({ code: l.code, key: l.key, companyId: id, kind: 'right', src: [...src] });
        else picks.push({ code: l.code, key: l.key, companyId: id, old: { decision: 'invite', way: l.rawWay }, next: { decision: 'invite', way: withPrinted(l.way) }, kind: 'printed_added', src: [...src] });
      } else {
        picks.push({ code: l.code, key: l.key, companyId: id, old: { decision: l.decision, way: l.rawWay }, next: { decision: 'invite', way: 'digital,printed' }, kind: 'invited', src: [...src] });
      }
    }
  }

  // the people who go onto Dmitrijs's list: the company's Intake contacts not on any list yet (one email once), as the calendar import
  const onAny = new Set((await db.prepare('SELECT ch_contact_id FROM tc_go_stage2').all()).map((x) => x.ch_contact_id).filter(Boolean));
  const mails = new Set((await db.prepare("SELECT LOWER(email) AS e FROM tc_go_stage2 WHERE gone = 0 AND email IS NOT NULL AND email <> ''").all()).map((x) => x.e));
  const place = [];
  for (const c of toDs.sort((a, b) => a.id - b.id)) {
    const ks = await db.prepare(`SELECT k.id, k.name, k.position, k.email, k.ch_contact_id, c.name AS co, c.country FROM tc_company_contacts k JOIN tc_companies c ON c.id = k.company_id
      WHERE k.company_id = ? AND k.archived_at IS NULL AND k.hidden_at IS NULL ORDER BY k.id`).all(c.id);
    let n = 0;
    for (const k of ks) {
      const e = String(k.email || '').trim().toLowerCase();
      if ((k.ch_contact_id && onAny.has(k.ch_contact_id)) || (e && mails.has(e)) || (!e && !String(k.name || '').trim())) continue;
      if (e) mails.add(e);
      place.push({ companyId: c.id, company: k.co, country: k.country && !/^total$/i.test(String(k.country).trim()) ? k.country : null, contactId: Number(k.id),
        ch: k.ch_contact_id || null, name: k.name || null, position: k.position || null, email: e || null });
      n++;
    }
    c.people = n;
  }

  // HIS PICK 07.12.2026 "Izveidot Intake": an EE/LT row with no Intake company becomes a new company on Dmitrijs's list, Invite
  // digital + printed. Never a twin: a name that matches a company already there (live or archived) is named, not made.
  const byKey = new Map();
  for (const c of live.values()) { const k = nameKey(c.name || ''); if (k && !byKey.has(k)) byKey.set(k, c); }
  const create = [], twins = [];
  for (const r of ee.newRows) {
    const k = nameKey(r.name);
    if (!k) continue;
    const t = byKey.get(k);
    if (t) twins.push(`${r.name} = ${t.id} ${t.name}${t.archived_at ? ' (archived)' : ''}`);
    else if (!create.some((c) => c.key === k)) create.push({ ...r, key: k });
  }
  // HIS PICK 07.12.2026 "Jā, izveidot": every other calendar row with no company (not the 12 that print with no name, not a linked
  // row) gets its company. A name that looks like a company already there (same name key, live or archived, or a loose match) is
  // only PROPOSED, for his check, and left out of the apply. The rest become new companies (name, address, country from the row),
  // the row is linked, and the company gets Invite digital,printed on the calendar owner's list: a director's own list; an owner
  // with no list, "All" or no owner -> Dmitrijs's list; opts.orgRows.ownerAlias names an owner that means two lists ("Maris Janis").
  const orgProposals = [], orgCreate = [];
  if (opts.orgRows) {
    const fN = (await import('./tccal.js')).foldName;
    const noNameF = (opts.noNameOnSticker || []).map(fN);
    const { normName } = await import('./tccal.js');
    const all = [...live.values()];
    const senderOf = new Map(S2().map((s) => [String(s.email || '').toLowerCase(), s.code]));
    const alias = opts.orgRows.ownerAlias || {};
    for (const r of calNoCompany) {
      if (noNameF.some((n) => fN(r.name).startsWith(n))) continue;
      const k = nameKey(r.name);
      if (!k) continue;
      // loose: one holds the other (not a bare common word), the same first word (not a common one), or the same first two words
      const n = normName(r.name), w = n.split(' '), first = w[0] || '';
      const plain = (x) => !x.includes(' ') && (x.length < 5 || GENERIC.has(x));
      const has = (big, small) => small.length >= 3 && !plain(small) && (' ' + big + ' ').includes(' ' + small + ' ');
      const cand = all.filter((c) => {
        const m = normName(c.name), mw = m.split(' ');
        return nameKey(c.name) === k || (m && n && (m === n || has(m, n) || has(n, m) || (first.length >= 4 && !GENERIC.has(first) && mw[0] === first)
          || (w.length > 1 && mw.length > 1 && mw[0] === w[0] && mw[1] === w[1])));
      });
      const aliasCodes = alias[fN(r.owner)];
      const codes = aliasCodes ? [...aliasCodes] : senderOf.has(r.ownerMail) ? [senderOf.get(r.ownerMail)] : [TO_DS];
      if (cand.length) { orgProposals.push({ rowId: r.rowId, name: r.name, owner: r.owner || (r.how === 'post' ? 'no owner (by mail)' : 'no owner'), codes, candidates: cand.slice(0, 4).map((c) => ({ id: Number(c.id), name: c.name, archived: Boolean(c.archived_at) })) }); continue; }
      const same = orgCreate.find((c) => c.key === k) || create.find((c) => c.key === k);
      if (same) { same.rowIds = [...(same.rowIds || []), r.rowId]; same.codes = [...new Set([...(same.codes || []), ...codes])]; continue; }
      orgCreate.push({ key: k, name: String(r.name).trim(), address: r.address, country: r.country, rowIds: [r.rowId], owner: r.owner || (r.how === 'post' ? 'no owner (by mail)' : 'no owner'), codes });
    }
  }
  const codes = S2().map((s) => s.code);
  const per = Object.fromEntries(codes.map((c) => [c, { invited: 0, printed_added: 0, right: 0 }]));
  for (const c of codes) per[c].no_flipped = 0;
  for (const p of picks) if (per[p.code][p.kind] !== undefined) per[p.code][p.kind]++;
  const eeOn = {};
  for (const id of ee.companies) for (const l of lists.get(id) || []) eeOn[l.code] = (eeOn[l.code] || new Set()).add(id);
  const counts = {
    companies: sources.size, calendarCompanies: [...sources.values()].filter((s) => s.has('calendar')).length,
    perDirector: per,
    ds: { companies: toDs.length, withPeople: toDs.filter((c) => c.people).length, noPeople: toDs.filter((c) => !c.people).map((c) => c.name), people: place.length },
    stayNo: stayNo.map((c) => c.name),
    eeLt: { rows: ee.rows, matched: ee.matched, companies: ee.companies.size, archived: ee.archived.map((c) => `${c.id} ${c.name}`), notInIntake: ee.notInIntake,
      onLists: Object.fromEntries(Object.entries(eeOn).map(([k, v]) => [k, v.size])),
      toDs: toDs.filter((c) => c.src.includes('eelt')).length, stayNo: stayNo.filter((c) => c.src.includes('eelt')).map((c) => c.name) },
    create: { companies: create.map((c) => `${c.name} (${c.country || 'no country'})`), twins },
    links: links.map((l) => `${l.name} -> ${l.companyId} ${l.company}`),
    calendarRowsNoCompany: { rows: calNoCompany.length, byOwner: calNoCompany.reduce((o, r) => { const k = r.owner || (r.how === 'post' ? 'no owner (by mail)' : 'no owner'); o[k] = (o[k] || 0) + 1; return o; }, {}) },
  };
  // (3) HIS WORDS 07.12.2026 "Izsvītro Maļinovski, atdod viņa kontaktus visiem pārējiem ar automātisku digital invite vai ja ir
  // kalendārs tad physical invite un let's be done with it.": every company still to decide on Aleksejs Maļinovskis's list is
  // invited on his list, digital, + printed when it has a calendar. His three Nos are held apart ("awaiting his word").
  let alma = null;
  if (opts.alma) {
    const { myList } = await import('./tcmylist.js');
    const code = opts.alma.code;
    const calIds = new Set(calRows.map((r) => Number(r.company_id)).filter(Boolean));
    const calNames = new Set(calRows.map((r) => String(r.name || '').trim().toLowerCase()));
    const L = await myList(db, code);
    const taken = new Set(picks.map((p) => p.code + '|' + p.key));
    alma = { code, undecided: 0, digital: 0, printed: 0, people: 0, already: 0, flipped: [] };
    for (const g of L.groups) {
      const gid = g.key.startsWith('id:') ? Number(g.key.slice(3)) : 0;
      if (g.decision === 'no' && (flipIds.has(gid) || flipNames.some((f) => norm(g.name).startsWith(f)))) {
        if (!taken.has(code + '|' + g.key)) {
          picks.push({ code, key: g.key, companyId: gid || null, name: g.name, old: { decision: 'no', way: null }, next: { decision: 'invite', way: flipWay(gid) }, kind: 'no_flipped', setBy: opts.alma.setBy, src: ['alma'] });
          taken.add(code + '|' + g.key);
        }
        const w = picks.find((p) => p.code === code && p.key === g.key);
        alma.flipped.push(`${g.name}: ${w ? w.next.way : '?'}`);
        continue;
      }
      if (g.decision) continue;
      alma.undecided++;
      if (taken.has(code + '|' + g.key)) { alma.already++; continue; }   // a calendar company: step (1) invites it already
      const cid = g.key.startsWith('id:') ? Number(g.key.slice(3)) : 0;
      const hasCal = (cid && calIds.has(cid)) || calNames.has(String(g.name).trim().toLowerCase());
      const way = hasCal ? 'digital,printed' : 'digital';
      picks.push({ code, key: g.key, companyId: cid || null, name: g.name, old: { decision: null, way: null }, next: { decision: 'invite', way }, kind: 'alma', setBy: opts.alma.setBy, src: ['alma'] });
      alma[hasCal ? 'printed' : 'digital']++; alma.people += g.people.length;
    }
    counts.alma = alma;
  }
  const writes = picks.filter((p) => p.kind !== 'right');
  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256').update(JSON.stringify({ w: writes.map((p) => [p.code, p.key, p.old, p.next]), ds: toDs.map((c) => c.id), place: place.map((k) => k.contactId), create: create.map((c) => c.key), links: links.map((l) => [l.rowId, l.companyId]), out: opts.peopleOut || [], add: opts.addPeople || [], org: orgCreate.map((c) => [c.key, c.rowIds, c.codes]) })).digest('hex').slice(0, 12);
  // THE PRINTED SET after the apply, one count per company: calendar companies + Lithuania/Estonia + every director's printed pick
  // today + the new companies; then the calendar rows with no company (each its own invitation); and how many are printed today
  const physToday = new Set();
  for (const [id, L] of lists) if (L.some((l) => l.decision === 'invite' && hasPhysical(l.way)) && live.get(id) && !live.get(id).archived_at) physToday.add(id);
  for (const p of await db.prepare("SELECT company_key, way FROM tc_go_company_picks WHERE decision = 'invite' AND company_key LIKE 'id:%'").all()) {
    const id = Number(String(p.company_key).slice(3));
    if (hasPhysical(p.way) && live.get(id) && !live.get(id).archived_at) physToday.add(id);
  }
  const after = new Set([...sources.keys()].filter((id) => !stayNo.some((c) => c.id === id) && !toDs.some((c) => c.id === id && false)));
  for (const id of physToday) after.add(id);
  const noName = (opts.noNameOnSticker || []).map(foldName);
  const isNoName = (r) => noName.some((n) => foldName(r.name).startsWith(n));
  const rowsNoName = calNoCompany.filter(isNoName);
  const rowsOther = calNoCompany.filter((r) => !isNoName(r));
  counts.flippedNos = picks.filter((p) => p.kind === 'no_flipped').map((p) => `${p.code}: ${p.name || (live.get(p.companyId) || {}).name || p.key}`);
  const orgRowIds = new Set(orgCreate.flatMap((c) => c.rowIds));
  const stillNoCompany = calNoCompany.filter((r) => !orgRowIds.has(r.rowId));
  const companiesTotal = after.size + create.length + orgCreate.length;
  const total = companiesTotal + stillNoCompany.length;
  counts.calendarOrgs = {
    proposedForHisCheck: orgProposals.map((p) => `${p.name} [${p.owner} -> ${p.codes.join('+')}] ~ ${p.candidates.map((c) => `${c.id} ${c.name}${c.archived ? ' (archived)' : ''}`).join(' | ')}`),
    create: orgCreate.map((c) => `${c.name} (${c.country || 'no country'}) [${c.owner} -> ${c.codes.join('+')}]${c.rowIds.length > 1 ? ` ${c.rowIds.length} rows` : ''}`),
    createCount: orgCreate.length,
    perList: orgCreate.reduce((o, c) => { for (const x of c.codes) o[x] = (o[x] || 0) + 1; return o; }, {}),
  };
  counts.printedSet = { companies: after.size, newCompanies: create.length, newCalendarCompanies: orgCreate.length, companiesTotal, alreadyPrintedToday: [...after].filter((id) => physToday.has(id)).length,
    calendarRowsNoCompany: stillNoCompany.length, noNameOnSticker: rowsNoName.map((r) => r.name), otherOrganisations: rowsOther.filter((r) => !orgRowIds.has(r.rowId)).map((r) => r.name),
    total, blank: Math.ceil(total * 0.1), withBlank: total + Math.ceil(total * 0.1), stillNo: stayNo.map((c) => c.name) };
  // HIS PICK 07.12.2026 "AB" (Luminor): a person named on a list comes out of the invitation through the list's own "out" mark
  // (tc_go_people_out), never deleted
  const peopleOut = [];
  for (const o of opts.peopleOut || []) {
    const rows = await db.prepare('SELECT id, name, company FROM tc_go_stage2 WHERE sender = ? AND gone = 0').all(o.code);
    const hit = rows.filter((r) => foldName(r.name).startsWith(foldName(o.name)));
    if (hit.length === 1) peopleOut.push({ stage2Id: Number(hit[0].id), code: o.code, name: hit[0].name, company: hit[0].company || '' });
    else counts.peopleOutMissing = [...(counts.peopleOutMissing || []), `${o.code} ${o.name}: ${hit.length} found`];
  }
  counts.peopleOut = peopleOut.map((p) => `${p.code}: ${p.name} (${p.company})`);
  // MASTER 07.12.2026 (Luminor, his answer "Jā, tā"): new people on a list: opts.addPeople = [{ code, company, name, email }]. The
  // address only as given (lower case), never guessed; with none it stays NULL ("pending") and the digital invite waits
  const addPeople = [];
  for (const a of opts.addPeople || []) {
    const cos = [...live.values()].filter((c) => !c.archived_at && foldName(c.name).startsWith(foldName(a.company)));
    if (cos.length !== 1) { counts.addPeopleMissing = [...(counts.addPeopleMissing || []), `${a.code} ${a.name}: ${cos.length} companies "${a.company}"`]; continue; }
    const on = (await db.prepare('SELECT name FROM tc_go_stage2 WHERE sender = ? AND gone = 0').all(a.code)).some((r) => foldName(r.name) === foldName(a.name));
    if (on) { counts.addPeopleMissing = [...(counts.addPeopleMissing || []), `${a.code} ${a.name}: already on the list`]; continue; }
    const mail = a.email ? String(a.email).trim().toLowerCase() : null;
    if (mail && await db.prepare('SELECT id FROM tc_go_stage2 WHERE gone = 0 AND LOWER(email) = ?').get(mail)) { counts.addPeopleMissing = [...(counts.addPeopleMissing || []), `${a.code} ${a.name}: the address is on a list already`]; continue; }
    const k = (await db.prepare('SELECT id, name FROM tc_company_contacts WHERE company_id = ? AND archived_at IS NULL').all(Number(cos[0].id))).find((r) => foldName(r.name) === foldName(a.name));
    addPeople.push({ code: a.code, name: a.name, companyId: Number(cos[0].id), company: cos[0].name, contactId: k ? Number(k.id) : null, email: mail });
  }
  counts.addPeople = addPeople.map((p) => `${p.code}: ${p.name} (${p.company}, e-mail ${p.email ? 'given' : 'pending'}${p.contactId ? ', contact exists' : ', new contact'})`);
  return { picks, writes, toDs, place, stayNo, create, orgCreate, orgProposals, links, peopleOut, addPeople, almaIds: [...flipIds], counts, hash };
}

/** Written in one transaction. A pick that changed since the dry run is left as it is now and named (a director's own later choice
 *  wins). Nothing is deleted. Returns what was written. */
const opts_alma = (P, p) => (P.almaIds || []).includes(Number(p.companyId)) && p.setBy && /Alma/.test(p.setBy);
export async function apply(db, P, hash, actor = 'calendar auto-invite (his rule 07.12.2026)') {
  if (!hash || hash !== P.hash) throw new TcInputError('Run the dry run first and give its hash.');
  const at = nowIso();
  const { logTcActivity } = await import('./tc.js');
  const nameOf = (code) => (S2().find((s) => s.code === code) || {}).name || code;
  return db.transaction(async (tx) => {
    const out = { picks: 0, skipped: [], people: 0, dsCompanies: 0, senders: new Set() };
    for (const p of P.writes) {
      const now = await tx.prepare('SELECT decision, way FROM tc_go_company_picks WHERE sender = ? AND company_key = ?').get(p.code, p.key);
      const was = { decision: (now && now.decision) || null, way: (now && now.way) || null };
      if ((was.decision || null) !== (p.old.decision || null) || (was.way || null) !== (p.old.way || null)) { out.skipped.push(`${p.code} ${p.key}`); continue; }
      await tx.prepare(`INSERT INTO tc_go_company_picks (sender, company_key, decision, way, set_at, set_by) VALUES (?,?,?,?,?,?)
        ON CONFLICT (sender, company_key) DO UPDATE SET decision = excluded.decision, way = excluded.way, set_at = excluded.set_at, set_by = excluded.set_by`)
        .run(p.code, p.key, p.next.decision, p.next.way, at, p.setBy || actor);
      if (p.companyId) await logTcActivity(tx, p.companyId, { kind: 'edit', field: 'go_invite', old: was.decision ? `${was.decision}${was.way ? ' · ' + was.way : ''}` : null,
        new: `invite · ${p.next.way}`, body: `Grand Opening on the list of ${nameOf(p.code)}: Invite, ${p.next.way.replace(',', ' + ')}${p.kind === 'alma' || (p.kind === 'no_flipped' && opts_alma(P, p)) ? ' (his word 07.12.2026, the list of Aleksejs Maļinovskis)' : p.kind === 'no_flipped' ? ' (his word 07.12.2026)' : ' (a calendar company)'}`, actor: p.setBy || actor, at });
      out.picks++; out.senders.add(p.code);
    }
    const cos = new Set();
    for (const k of P.place) {
      const ch = k.ch || 'intake:' + k.contactId;
      if (!k.ch) await tx.prepare('UPDATE tc_company_contacts SET ch_contact_id = ? WHERE id = ? AND ch_contact_id IS NULL').run(ch, k.contactId);
      await tx.prepare('INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, company, position, country, email, gone, loaded_at, loaded_by) VALUES (?,?,?,?,?,?,?,0,?,?)')
        .run(ch, TO_DS, k.name, k.company, k.position, k.country, k.email, at, actor);
      cos.add(k.companyId); out.people++;
    }
    for (const a of P.addPeople || []) {
      const co = await tx.prepare('SELECT country FROM tc_companies WHERE id = ?').get(a.companyId);
      let kid = a.contactId;
      if (!kid) kid = Number((await tx.prepare('INSERT INTO tc_company_contacts (company_id, name, email, source, created_at, created_by) VALUES (?,?,?,?,?,?)')
        .run(a.companyId, a.name, a.email || null, 'go_list', at, actor)).lastInsertRowid);
      else if (a.email) await tx.prepare("UPDATE tc_company_contacts SET email = ? WHERE id = ? AND (email IS NULL OR email = '')").run(a.email, kid);
      const ch = 'intake:' + kid;
      await tx.prepare('UPDATE tc_company_contacts SET ch_contact_id = ? WHERE id = ? AND ch_contact_id IS NULL').run(ch, kid);
      await tx.prepare('INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, company, position, country, email, gone, loaded_at, loaded_by) VALUES (?,?,?,?,?,?,?,0,?,?)')
        .run(ch, a.code, a.name, a.company, null, co && co.country || null, a.email || null, at, actor);
      await logTcActivity(tx, a.companyId, { kind: 'edit', field: 'go_list', old: null, new: nameOf(a.code),
        body: `Added to the Grand Opening list of ${nameOf(a.code)}${a.email ? '' : ' (e-mail pending)'}`, actor, at, contactId: kid });
      out.people++; out.senders.add(a.code);
    }
    for (const o of P.peopleOut || []) {
      await tx.prepare(`INSERT INTO tc_go_people_out (stage2_id, out_flag, set_at, set_by) VALUES (?,?,?,?)
        ON CONFLICT (stage2_id) DO UPDATE SET out_flag = excluded.out_flag, set_at = excluded.set_at, set_by = excluded.set_by`).run(o.stage2Id, 1, at, actor);
      out.senders.add(o.code);
    }
    for (const l of P.links || []) {
      const r = await tx.prepare('UPDATE tc_calendar_deliveries SET company_id = ? WHERE id = ? AND company_id IS NULL').run(l.companyId, l.rowId);
      if (r && r.changes) await logTcActivity(tx, l.companyId, { kind: 'edit', field: 'calendar', old: null, new: l.name, body: `Calendar row "${l.name}" linked to this company`, actor, at });
      else out.skipped.push(`link ${l.name}: the row has a company now`);
    }
    // every company for Dmitrijs gets his pick, also one with no people (it prints from the printed-invitations Excel)
    for (const c of P.toDs) cos.add(c.id);
    for (const c of P.create || []) {
      const twin = await tx.prepare('SELECT id FROM tc_companies WHERE name_key = ? ORDER BY id').get(c.key);
      if (twin) { out.skipped.push(`create ${c.name}: ${twin.id} is there now`); continue; }
      const ins = await tx.prepare(`INSERT INTO tc_companies (name, name_key, country, status, source, created_at, created_by) VALUES (?,?,?,?,?,?,?)`)
        .run(c.name, c.key, c.country || null, TC.defaults.noStatus, 'calendar-eelt-2026-12-07', at, actor);
      const id = Number(ins.lastInsertRowid);
      await tx.prepare('INSERT INTO tc_company_areas (company_id, area) VALUES (?,?)').run(id, 'TC');
      await logTcActivity(tx, id, { kind: 'create', body: `Company added (Jānis's Lithuania + Estonia list, sheet row ${c.row}; his pick "Izveidot Intake")`, actor, at });
      cos.add(id); out.created = (out.created || 0) + 1;
    }
    for (const c of P.orgCreate || []) {
      const twin = await tx.prepare('SELECT id FROM tc_companies WHERE name_key = ? ORDER BY id').get(c.key);
      if (twin) { out.skipped.push(`create ${c.name}: ${twin.id} is there now`); continue; }
      const ins = await tx.prepare(`INSERT INTO tc_companies (name, name_key, country, address, status, source, created_at, created_by) VALUES (?,?,?,?,?,?,?,?)`)
        .run(c.name, c.key, c.country || null, c.address || null, TC.defaults.noStatus, 'calendar-2027-ab-sheet', at, actor);
      const id = Number(ins.lastInsertRowid);
      await tx.prepare('INSERT INTO tc_company_areas (company_id, area) VALUES (?,?)').run(id, 'TC');
      await logTcActivity(tx, id, { kind: 'create', body: `Company added from the 2027 calendar list (his pick "Jā, izveidot")`, actor, at });
      out.created = (out.created || 0) + 1;
      for (const rowId of c.rowIds) {
        const r = await tx.prepare('UPDATE tc_calendar_deliveries SET company_id = ? WHERE id = ? AND company_id IS NULL').run(id, rowId);
        if (r && r.changes) await logTcActivity(tx, id, { kind: 'edit', field: 'calendar', old: null, new: c.name, body: `Calendar row "${c.name}" linked to this company`, actor, at });
        else out.skipped.push(`link ${c.name} row ${rowId}: the row has a company now`);
      }
      for (const code of c.codes) {
        if (code === TO_DS) { cos.add(id); continue; }
        await tx.prepare(`INSERT INTO tc_go_company_picks (sender, company_key, decision, way, set_at, set_by) VALUES (?,?,?,?,?,?)
          ON CONFLICT (sender, company_key) DO NOTHING`).run(code, 'id:' + id, 'invite', 'digital,printed', at, actor);
        await logTcActivity(tx, id, { kind: 'edit', field: 'go_list', old: null, new: nameOf(code), body: `Added to the Grand Opening list of ${nameOf(code)}: Invite, digital + printed (a calendar company)`, actor, at });
        out.senders.add(code);
      }
    }
    for (const id of cos) {
      const had = await tx.prepare('SELECT decision FROM tc_go_company_picks WHERE sender = ? AND company_key = ?').get(TO_DS, 'id:' + id);
      if (had && had.decision) { out.skipped.push(`${TO_DS} id:${id} (already ${had.decision})`); continue; }
      await tx.prepare(`INSERT INTO tc_go_company_picks (sender, company_key, decision, way, set_at, set_by) VALUES (?,?,?,?,?,?)
        ON CONFLICT (sender, company_key) DO UPDATE SET decision = excluded.decision, way = excluded.way, set_at = excluded.set_at, set_by = excluded.set_by`)
        .run(TO_DS, 'id:' + id, 'invite', 'digital,printed', at, actor);
      await logTcActivity(tx, id, { kind: 'edit', field: 'go_list', old: null, new: nameOf(TO_DS), body: `Added to the Grand Opening list of ${nameOf(TO_DS)}: Invite, digital + printed (a calendar company)`, actor, at });
      out.dsCompanies++; out.senders.add(TO_DS);
    }
    for (const code of out.senders) await tx.prepare('INSERT INTO tc_go_saves (sender, at, by_name) VALUES (?,?,?)').run(code, at, actor);
    return { picks: out.picks, skipped: out.skipped, people: out.people, dsCompanies: out.dsCompanies, created: out.created || 0, senders: [...out.senders] };
  });
}
