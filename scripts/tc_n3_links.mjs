#!/usr/bin/env node
// THE TRAINING CENTRE <-> N3 COMPANY LINKS (his rule 19.12.2026: Client work = new clients and win-backs, win-back = no
// seafarer in the last 12 months). Seeds tc_company_n3_links from exact / normalised name matches, the outreach hand check
// (scripts/tc_n3_hand_2026_12_19.json) and look-alikes for a person to check (src/tcn3.js planLinks). Reads N3 read-only with
// one grouped query; writes only new rows of tc_company_n3_links, never a row that is already there.
//
//   node scripts/tc_n3_links.mjs                                   the PREVIEW: writes nothing, prints the counts and a hash
//   node scripts/tc_n3_links.mjs --apply <hash> --by "<name>"      writes exactly the previewed rows
//
// Against Postgres it runs only with CRM_PG_SCHEMA set (src/db.js refuses otherwise), after a VERIFIED backup.
import fs from 'node:fs';
import { openDb, pgUrl } from '../src/db.js';
import { planLinks, applyLinks } from '../src/tcn3.js';

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const APPLY = arg('--apply'), BY = arg('--by');
if (APPLY && !BY) { console.error('--by "<the person who decided>" is required with --apply'); process.exit(1); }
const HAND = JSON.parse(fs.readFileSync(new URL('./tc_n3_hand_2026_12_19.json', import.meta.url), 'utf8'));

const db = await openDb(pgUrl() ? 'production' : (process.env.CRM_DB || ':memory:'));
if (db.kind === 'pg') {
  const s = await db.prepare('SELECT current_schema() AS s').get();
  if (s.s !== process.env.CRM_PG_SCHEMA) { console.error(`the session is in schema ${s.s}, not ${process.env.CRM_PG_SCHEMA}`); process.exit(1); }
}
const plan = await planLinks(db, HAND);
if (!APPLY) {
  console.log(JSON.stringify({ preview: true, hash: plan.hash, rows: plan.rows.length, counts: plan.counts }, null, 1));
} else if (APPLY !== plan.hash) {
  console.error('The links are not the ones previewed. Run the preview again.'); process.exit(1);
} else {
  console.log(JSON.stringify({ applied: true, ...(await applyLinks(db, plan, { by: BY })), counts: plan.counts, by: BY }, null, 1));
}
await db.close?.();
