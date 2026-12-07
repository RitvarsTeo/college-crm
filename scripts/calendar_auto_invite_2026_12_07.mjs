// One-off, 07.12.2026: every calendar company (and Jānis's Lithuania + Estonia list) is invited to the Grand Opening, digital +
// printed (his rule "Bet visi kas ir kalendaru kompanijas, automatiski digital un physical invite iet!", "tur nav ko lemt", his
// picks "Paliek Nē" and "Dmitrijam"). src/tcautoinvite.js does the work.
// usage: node scripts/calendar_auto_invite_2026_12_07.mjs --eelt <estonia_lithuania_list_2026-12-07.json> [--people <luminor_people.json>] [--db <sqlite file>]
//        [--apply --hash <h> --backup <file.json>]
// Dry run by default: nothing written. --apply backs up only the rows it can touch (the touched lists' picks and saves, Dmitrijs's
// list rows, the contacts it links), reads the backup back, then writes in one transaction.
import fs from 'node:fs';

const argv = process.argv.slice(2);
const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const has = (k) => argv.includes(k);
const eeFile = arg('--eelt');
if (!eeFile) { console.error('usage: node scripts/calendar_auto_invite_2026_12_07.mjs --eelt <file.json> [--apply --hash <h> --backup <file.json>]'); process.exit(2); }
const raw = JSON.parse(fs.readFileSync(eeFile, 'utf8'));
const eeLt = Array.isArray(raw) ? raw : raw.rows || [];

const { openDb, pgUrl } = await import('../src/db.js');
const A = await import('../src/tcautoinvite.js');
const db = await openDb(arg('--db') || (pgUrl() ? 'production' : process.env.CRM_DB || ':memory:'));
// (3) his words "Izsvītro Maļinovski ..." + his pick "Jā, visi 3": Aleksejs Maļinovskis's list, his three Nos become Invite too
const P = await A.plan(db, eeLt, { alma: { code: 'Alma', setBy: 'Ritvars (07.12 auto: Alma list)',
  flip: ['Hailo Wind Systems', 'Ampelmann Services', 'Batumi State Maritime Academy'] },
  // Mārcis's answer, relayed by him: "ja ir kalendārs, tad liekam visiem invite digitāls + physical"
  // the only other Nos that change: Mārcis's answer (Radisson Blu), his "pārējiem arī liekam" (Māris's 4), his pick "AB" (Luminor)
  flipNos: [{ code: 'Marcis', names: ['Radisson Blu'], setBy: 'Ritvars (07.12 auto: Marcis calendar)' },
    { code: 'MC', names: ["Lloyd's Register", 'Lloyd’s Register', 'Marlow', 'Rīgas brīvostas pārvalde', 'SIA IRBIS'], setBy: 'Ritvars (07.12 auto: calendar company)' },
    { code: 'AB', names: ['Luminor Group'], setBy: 'Ritvars (07.12 auto: AB pick)' }],
  // his pick "AB": Eriks Pluta comes out at Luminor (tc_go_people_out, never deleted)
  peopleOut: [{ code: 'AB', name: 'Eriks Pluta' }],
  // MASTER 07.12.2026, his answer "Jā, tā": two people at Luminor Group on AB's list (Uģis Pocs, Santa Brisone); their confirmed
  // addresses come from --people <file.json> (kept beside the input lists, not in the repo); without the file they go on pending
  addPeople: arg('--people') ? JSON.parse(fs.readFileSync(arg('--people'), 'utf8'))
    : [{ code: 'AB', company: 'Luminor Group', name: 'Uģis Pocs' }, { code: 'AB', company: 'Luminor Group', name: 'Santa Brisone' }],
  // his picks: Giedrius Juodis's calendar row belongs to Lloyd's Register; internal / person rows print with no company name
  linkRows: [{ name: 'Giedrius Juodis', companyId: 741 },
    // his pick "Link to the closest" (calendar row id -> company id): same country / city first, then the closest name, then the
    // live one with the most contacts; never an archived one
    { rowId: 438, companyId: 420 },    // Entra & Solvang Latvia -> Entra Aģentūra (Rīga)
    { rowId: 449, companyId: 1872 },   // Lighthouse Riga Shipping -> Lighthouse Ship Management
    { rowId: 488, companyId: 1619 },   // Hestia Draugi & Jugend -> Hestia Jugend Hotel
    { rowId: 500, companyId: 238 },    // Apgādes pārvalde ... Nacionālie bruņotie spēki -> Bruņotie spēki
    { rowId: 502, companyId: 891 },    // NBS Nodrošinājuma pavēlniecība SPECOP SOMC -> NBS Nodrošinājuma pāvelniecības ...
    { rowId: 624, companyId: 891 },    // the same, second row
    { rowId: 520, companyId: 1103 },   // SAGA (Klaipėda) -> SAGA LT, same street
    { rowId: 523, companyId: 109 },    // Atlas Services LT -> Atlas Services Group Cyprus Ltd. (no Lithuanian one; tie, first)
    { rowId: 525, companyId: 489 },    // FOSS / GOSS -> FOSS&ESG Catering Ltd
    { rowId: 581, companyId: 1017 }],  // Prime (Kallithea) -> Prime Gas Management, same street
  // his pick "Both same": the two EE/LT look-alikes
  eeMap: { 'UAB iPS Baltics': 647, 'Polaris Maritime LT': 999 },
  noNameOnSticker: (await import('../src/tccal.js')).NO_NAME_ON_STICKER,
  // HIS PICK "Jā, izveidot": the other calendar rows with no company get theirs (look-alikes only proposed); "Maris Janis" = Māris
  // and Jānis, his earlier answer: both lists
  orgRows: { ownerAlias: { 'maris janis': ['MC', 'JS'] } } });
console.log(JSON.stringify(P.counts, null, 1));
console.log(`writes: ${P.writes.length} picks, ${P.place.length} people onto Dmitrijs's list (${new Set(P.place.map((k) => k.companyId)).size} companies), ` +
  `${P.toDs.length} Dmitrijs picks, ${P.create.length} new companies, ${(P.addPeople || []).length} people added (e-mail pending), ${(P.peopleOut || []).length} marked out`);
console.log('hash: ' + P.hash);
if (!has('--apply')) { console.log('DRY RUN: nothing written. To write it: --apply --hash ' + P.hash + ' --backup <file.json>'); await db.close?.(); process.exit(0); }

const bk = arg('--backup');
if (!bk) { console.error('--apply needs --backup <file.json>'); process.exit(2); }
const senders = [...new Set([...P.writes.map((p) => p.code), ...(P.addPeople || []).map((p) => p.code), ...(P.peopleOut || []).map((p) => p.code), A.TO_DS])];
const q = (n) => Array(n).fill('?').join(',');
const contactIds = [...P.place.map((k) => k.contactId), ...(P.addPeople || []).filter((p) => p.contactId).map((p) => p.contactId)];
const backup = {
  at: new Date().toISOString(), hash: P.hash,
  picks: await db.prepare(`SELECT * FROM tc_go_company_picks WHERE sender IN (${q(senders.length)})`).all(...senders),
  calendar_rows: (P.links || []).length ? await db.prepare(`SELECT * FROM tc_calendar_deliveries WHERE id IN (${q(P.links.length)})`).all(...P.links.map((l) => l.rowId)) : [],
  saves: await db.prepare(`SELECT * FROM tc_go_saves WHERE sender IN (${q(senders.length)})`).all(...senders),
  ds_stage2: await db.prepare('SELECT * FROM tc_go_stage2 WHERE sender = ?').all(A.TO_DS),
  // the lists that get a person added or marked out, and those people's own out marks
  list_stage2: await db.prepare(`SELECT * FROM tc_go_stage2 WHERE sender IN (${q(senders.length)})`).all(...senders),
  people_out: (P.peopleOut || []).length ? await db.prepare(`SELECT * FROM tc_go_people_out WHERE stage2_id IN (${q(P.peopleOut.length)})`).all(...P.peopleOut.map((o) => o.stage2Id)) : [],
  contacts: contactIds.length ? await db.prepare(`SELECT * FROM tc_company_contacts WHERE id IN (${q(contactIds.length)})`).all(...contactIds) : [],
};
fs.writeFileSync(bk, JSON.stringify(backup));
const back = JSON.parse(fs.readFileSync(bk, 'utf8'));
for (const k of ['picks', 'calendar_rows', 'saves', 'ds_stage2', 'list_stage2', 'people_out', 'contacts']) if (back[k].length !== backup[k].length) { console.error('backup read-back failed: ' + k); process.exit(1); }
console.log('backup ' + bk + ': ' + Object.entries(back).filter(([, v]) => Array.isArray(v)).map(([k, v]) => `${k} ${v.length}`).join(', '));
const out = await A.apply(db, P, arg('--hash'));
console.log('WRITTEN ' + JSON.stringify(out));
await db.close?.();
