#!/usr/bin/env node
// HIS PICKS 22.12.2026 on the outreach pool research (_tc/outreach_pool_2026-12-22/index.html): "16 + the 3" join outreach
// New clients, and "Yes, link them" links 7 companies to the N3 companies they train under. The decision is
// scripts/tc_outreach_2026_12_22.json; src/tcoutreach.js writes only new rows.
//
//   node scripts/tc_outreach_2026_12_22.mjs                                  the PREVIEW: writes nothing, prints the rows and a hash
//   node scripts/tc_outreach_2026_12_22.mjs --apply <hash> --by "<name>"     writes exactly the previewed rows
//
// Against Postgres it runs only with CRM_PG_SCHEMA set (src/db.js refuses otherwise), after a VERIFIED backup.
import fs from 'node:fs';
import { openDb, pgUrl } from '../src/db.js';
import { planOutreach, applyOutreach } from '../src/tcoutreach.js';

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const APPLY = arg('--apply'), BY = arg('--by');
if (APPLY && !BY) { console.error('--by "<the person who decided>" is required with --apply'); process.exit(1); }
const FILE = JSON.parse(fs.readFileSync(new URL('./tc_outreach_2026_12_22.json', import.meta.url), 'utf8'));

const db = await openDb(pgUrl() ? 'production' : (process.env.CRM_DB || ':memory:'));
if (db.kind === 'pg') {
  const s = await db.prepare('SELECT current_schema() AS s').get();
  if (s.s !== process.env.CRM_PG_SCHEMA) { console.error(`the session is in schema ${s.s}, not ${process.env.CRM_PG_SCHEMA}`); process.exit(1); }
}
const plan = await planOutreach(db, FILE);
if (!APPLY) {
  console.log(JSON.stringify({ preview: true, hash: plan.hash, picks: plan.picks.length, links: plan.links.length, problems: plan.problems, plan }, null, 1));
} else if (APPLY !== plan.hash) {
  console.error('The rows are not the ones previewed. Run the preview again.'); process.exit(1);
} else {
  console.log(JSON.stringify({ applied: true, ...(await applyOutreach(db, plan, { by: BY, why: 'outreach criteria check 22.12.2026' })), by: BY }, null, 1));
}
await db.close?.();
