// THE ACADEMY DAILY CHECK (safeguard B, 08.12.2026). READ ONLY against production (BEGIN READ ONLY, rolled back): lists every
// OPEN Academy Inbox card and every person made in the last 7 days that looks like no student (src/academycheck.js decides).
// Plain lines on stdout. Exit 0 always: a failure is one line "ACADEMY DAILY CHECK FAILED: ...", never a crash.
// Run: node scripts/academy_daily_check.mjs
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { academyCheck, checkLines } from '../src/academycheck.js';

const APPS = 'C:/Users/ritvarsv/Desktop/WF/Local Repo/Projects/College CRM/crm-applications/';
const CA = 'C:/Users/ritvarsv/Desktop/WF/Local Repo/Projects/College CRM/crm-tc-data2/config/supabase-root-2021-ca.crt';
const today = new Date().toISOString().slice(0, 10);
let c = null;
try {
  const require = createRequire(APPS + 'package.json');
  const { Client } = require('pg');
  const env = fs.readFileSync(APPS + '.env.local', 'utf8');
  const raw = ((env.match(/^INTAKE_SUPABASE_DATABASE_URL=(.*)$/m) || [])[1] || '').trim().replace(/^["']|["']$/g, '');
  if (!raw) throw new Error('INTAKE_SUPABASE_DATABASE_URL is not set');
  const u = new URL(raw); u.searchParams.delete('sslmode'); u.searchParams.delete('channel_binding');
  c = new Client({ connectionString: u.toString(), ssl: { ca: fs.readFileSync(CA, 'utf8') } });
  await c.connect();
  await c.query('BEGIN READ ONLY'); await c.query('SET LOCAL search_path TO crm');
  const q = async (s, p) => (await c.query(s, p)).rows;
  const since = new Date(Date.now() - 7 * 86400000).toISOString();
  const cards = await q(`SELECT id, contact_name, contact_email, received_at FROM inbound WHERE state = 'new' ORDER BY received_at`);
  const people = await q(`SELECT id, name, email, created_at FROM people WHERE created_at >= $1 ORDER BY created_at`, [since]);
  const tcContacts = (await q(`SELECT DISTINCT lower(email) e FROM tc_company_contacts WHERE email IS NOT NULL AND email <> ''`)).map((r) => r.e);
  const tcMail = await q(`SELECT from_addr, at FROM tc_mail WHERE direction = 'in' AND at >= $1`, [new Date(Date.now() - 60 * 86400000).toISOString()]);
  const academyEmails = (await q(`SELECT DISTINCT lower(email) e FROM people WHERE email IS NOT NULL AND email <> ''`)).map((r) => r.e);
  // audit 10.12.2026 (G): every card the MACHINE set aside in the last 24 hours, with its reason
  const asides = await q(`SELECT id, contact_name, contact_email, processed_at, archive_reason, archive_note FROM inbound
    WHERE state = 'filtered' AND processed_by = 'machine' AND processed_at >= $1 ORDER BY processed_at`, [new Date(Date.now() - 86400000).toISOString()]);
  await c.query('ROLLBACK');
  const result = { ...academyCheck({ cards, people, tcContacts, tcMail, academyEmails }), asides };
  for (const line of checkLines(result, today)) console.log(line);
} catch (err) {
  console.log(`ACADEMY DAILY CHECK FAILED ${today}: ${String((err && err.message) || err).slice(0, 300)}`);
} finally {
  try { if (c) await c.end(); } catch { /* closing is best effort */ }
  process.exitCode = 0;
}
