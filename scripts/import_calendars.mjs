// THE CALENDARS IMPORT (07.12.2026, src/tccal.js). The sheet "Planning of customers", exported read-only to two CSV files
// (tab "CALENDARS and GIFTS for Latvia/Lithuania clients" and tab "CALENDARS for FOREIGN clients"), into tc_calendar_deliveries.
//
// A DRY RUN BY DEFAULT: it reads, prints the counts per bucket, per owner, per kind and per target list, and a hash, and writes
// nothing. --apply --hash <that hash> writes it, in one transaction: the rows not there yet, and (his pick 07.12.2026 "Jā,
// Dmitrijam") the people of a calendar company that no list has, whose calendar owner has no list, onto Dmitrijs Semjonovs's
// list with Invite + printed invitation preset. It never creates a company or a contact.
//
// usage: node scripts/import_calendars.mjs --lv <lv_lt.csv> --foreign <foreign.csv> [--match <match2.json>] [--db <sqlite file>] [--rows] [--apply --hash <h>]
// --db names a local SQLite copy; without it the app's own setting decides (CRM_DB / the Postgres address).
import fs from 'node:fs';

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const has = (k) => process.argv.includes(k);
const lv = arg('--lv'), fo = arg('--foreign');
if (!lv || !fo) { console.error('usage: node scripts/import_calendars.mjs --lv <lv_lt.csv> --foreign <foreign.csv> [--match <match2.json>] [--db <sqlite file>] [--rows] [--apply --hash <h>]'); process.exit(2); }
if (arg('--db')) for (const k of ['INTAKE_DATABASE_URL', 'CRM_DB_DATABASE_URL_UNPOOLED', 'DATABASE_URL_UNPOOLED', 'DATABASE_URL']) delete process.env[k];
const { openDb } = await import('../src/db.js');
const cal = await import('../src/tccal.js');
const db = await openDb(arg('--db') || process.env.CRM_DB || ':memory:');
// --match: the reviewed company match of the 06.12.2026 dry run (match2.json); rows it does not name are matched by name here
const baseline = arg('--match') ? cal.baselineOf(JSON.parse(fs.readFileSync(arg('--match'), 'utf8'))) : {};
const P = await cal.plan(db, fs.readFileSync(lv, 'utf8'), fs.readFileSync(fo, 'utf8'), { baseline });

const show = (title, o) => { console.log(title); for (const [k, v] of Object.entries(o).sort((a, b) => b[1] - a[1])) console.log(`  ${String(v).padStart(4)}  ${k}`); };
console.log(`calendar rows: ${P.counts.rows} (new ${P.counts.new})`);
show('by tab (LV/LT by hand, F by post):', P.counts.byTab);
show('by bucket (the Grand Opening side):', P.counts.byBucket);
show('by owner:', P.counts.byOwner);
show('by kind:', P.counts.byKind);
show('rows on no Grand Opening list, by target (open_director = "Not on a GO list yet", DS = Dmitrijs, no_rule = no rule yet):', Object.fromEntries(Object.entries(P.counts.byTarget).filter(([k]) => k !== 'none')));
show('the same, by target and owner:', Object.fromEntries(Object.entries(P.counts.byTargetOwner).filter(([k]) => k !== 'on a list')));
const T = P.counts.toDs;
console.log(`onto Dmitrijs Semjonovs's list: ${T.rows} rows; ${T.notInIntake} not in Intake yet (wait for their company); ${T.companies} companies placed (${T.withPeople} with people), ${T.people} people, Invite + printed`);
console.log('owners in the sheet with no Intake user:', P.unmapped.join(', ') || 'none');
if (has('--rows')) for (const r of P.rows) console.log([r.key, r.name, r.companyId || '-', r.match || '', r.owner || '(' + (r.ownerSheet || 'post') + ')', r.kind, r.bucket, r.target || '', r.people ?? ''].join(' | '));
console.log('hash:', P.hash);
if (!has('--apply')) { console.log('DRY RUN: nothing written. To write it: --apply --hash ' + P.hash); await db.close?.(); process.exit(0); }
const out = await cal.apply(db, P, arg('--hash'));
console.log('WRITTEN:', JSON.stringify(out));
await db.close?.();
