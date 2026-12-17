// EGRESS GUARDS (patch 215, 01.12.2026, his pick "B: A + byte budget"). The Supabase org ran over its 5 GB of outbound traffic in
// six days (24-26.11) and Talent Acquisition was restricted until 20.12. Like test/security_guards.test.js: not one finding, but
// the tripwire every LATER change must pass. A new read that can grow with a table fails this suite until it is named here with
// its reason, so the choice is made by a person, on purpose.
//
//   (A) STATIC, over src/ lib/ api/ (test/egress_scan.js): a SELECT of a whole table (no WHERE, no LIMIT, not only aggregates),
//       a LIMIT over 500, a read of a binary column, a cron more often than hourly, a timer in the page that could poll.
//   (B) BYTE BUDGET: a copy of the app runs on a database the size of production (01.12 row counts) and again at 10x; each main
//       route's database bytes (CRM_METER_ECHO, src/meter.js) must stay under its budget, and a route that should not grow with
//       the tables must not. This also catches a WHERE that keeps almost every row, which (A) cannot see.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { wholeTableReads, bigLimits, binaryReads, ROOT } from './egress_scan.js';
import { start } from './security_helpers.js';
import { seedFile } from './egress_seed.js';

const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const SMALL = 'a small table that grows with staff or settings, not with contacts (tens to hundreds of rows)';
const CACHED = 'tcreadcache fingerprint (16.12.2026): an md5 over the rows of a read that is itself named here, one short row back';
const INTERNAL = 'not a read of rows: a counter repair (setval) or the snapshot/restore tool';
const ADMIN = 'an admin action run by hand, not on a page load';
const GO = 'the Grand Opening lists (fixed size, ~2,300 guests) on admin and owner screens';

// ------------------------------------------------------------------------------------------------- (A) the allow-lists
// key = file|tables|first columns (test/egress_scan.js). n = how many such reads are allowed.
const WHOLE = {
  'src/agent.js|sis_knowledge|id, topic, title_en, title_lv, text_en, ': [1, 'the knowledge for a draft prompt, read once per SIS version and kept in memory; a few hundred rows'],
  'src/knowledge.js|sis_knowledge|id, version': [1, 'the daily knowledge sync, ids and versions only, read only when the top version moved; a few hundred rows'],
  'src/applications.js|sis_applicants|reference, application_id, programme_cod': [1, 'the SIS application funnel (admin report, by hand); ~650 rows'],
  'src/areas.js|crm_user_areas|user_id, area': [1, SMALL],
  'src/areas.js|crm_users|id, email, display_name, role, active, l': [1, SMALL],
  'src/areas.js|crm_users|id, role': [1, SMALL],
  'src/contactstats.js|pbx_calls,people,inbound|c.uniqueid, c.called_at, c.queue, c.call': [1, 'KNOWN: the Calls page who-answered table (pick 6A, 07.12.2026), on opening it; ~250 calls since 05.10. To fix: count in SQL'],
  'src/contactstats.js|tc_mail|thread_id, direction, from_name, at': [1, 'KNOWN: the same table, Training Centre emails (pick 6A, 07.12.2026), four short columns. To fix: count in SQL'],
  'src/db.js|${this.insertTable}|setval(pg_get_serial_sequence(), GREATES': [1, INTERNAL],
  'src/feedback.js|help_faq_opens|faq_id, opens': [1, SMALL + ' (one row per Help question)'],
  'src/helpvideos.js|help_videos|name, size_bytes, updated_by, updated_at': [1, 'the list of clips, no clip bytes (patch 212); a handful of rows'],
  'src/history.js|events,people|ev.*, pe.name AS person_name': [1, 'KNOWN, grows with events: the History screen reads all and keeps 200 in code (~1 MB today). To fix: LIMIT in SQL'],
  'src/history.js|sim_events,people|se.*, pe.name AS person_name': [1, 'KNOWN: the same History screen, simulator events (small in production)'],
  'src/identity.js|people|${PEOPLE_COLS}': [1, 'KNOWN: the matcher fallback when a caller does not say whom it asks about (patch 187 made the Inbox ask); no page load uses it'],
  'src/identity.js|people|id, name': [1, 'names only, for a name match when a name is asked (patch 187)'],
  'src/listnote.js||': [1, 'a SQL fragment (column list), not a statement'],
  'src/npreasons.js||': [1, 'a SQL fragment (IN subquery on Not proceeding people, 07.12.2026), not a statement'],
  'src/waiting.js||': [1, 'a SQL fragment (waiting on whom, 15.12.2026: a per-person correlated subquery, used with WHERE pe.id = ? or inside one COUNT row), not a statement'],
  'src/phoneext.js|pbx_extension_history|extension, old_person, new_person, by_na': [1, SMALL],
  'src/phoneext.js|pbx_extensions|extension, person_name, set_by, set_at': [1, SMALL],
  'src/phoneext.js|pbx_names|phone_name, shown_name, set_by, set_at': [1, SMALL + ' (name corrections, patch 220; admin page only)'],
  'src/phoneext.js|pbx_name_history|phone_name, old_name, new_name, by_name,': [1, SMALL + ' (their history, admin page only)'],
  // 07.12.2026: the same read; the people table is PP(p) since the EU switch (src/reports.js), REAL_PEOPLE when on All
  'src/reports.js|${PP()}|id, name, email, phone, created_at, stat': [1, 'the Reports export (by hand, admin)'],
  'src/eu.js|people|id, phone, nationality, eu_manual': [1, 'the EU switch (his pick 07.12.2026): ONLY while it is on EU or Non-EU; four short columns, ~40 KB at 940 people, kept 15 s'],
  'src/reviewlink.js|review_links|*': [1, SMALL + ' (reviewer links)'],
  'src/server.js|channel_check,channel_check|c.channel, c.at, c.ok, c.kind, c.detail,': [1, SMALL + ' (latest check per channel)'],
  'src/server.js|channel_handshake|channel, verified_at, how': [1, SMALL],
  'src/server.js|channel_mode|channel, mode': [1, SMALL + ' (the channel switches, read at boot)'],
  'src/server.js|open_days|*': [1, SMALL],
  'src/server.js|sync_state|name, ran_at, detail': [1, SMALL + ' (one row per job)'],
  'src/sheetsync.js|people|id, name': [1, 'KNOWN: the hourly sheet pull matches names (~30 KB a run). To fix: ask only the sheet rows\' names'],
  'src/sheetsync.js|sheet_rows|person_id, created_person, first_day': [1, 'the admissions sheet rows (~280)'],
  'src/sheetsync.js|sheet_rows|person_id, task_id, applied': [1, 'the admissions sheet rows (~280)'],
  'src/sischeck.js|sis_applicants|reference, application_id': [1, 'the SIS check (admin, by hand); two short columns'],
  'src/snapshot.js|${t}|*': [1, INTERNAL],
  'src/staffmail.js|staff_mail_answers|user_email, answer, answered_at': [1, SMALL],
  'src/staffmail.js|staff_mail_links|user_email, connected_at': [1, SMALL],
  'src/sync.js|staff_mail_links|user_email': [1, SMALL],
  'src/tc.js|crm_users|id, email': [1, SMALL],
  // every figure opens its list (16.12.2026): Reports' survey numbers open their people; one row per survey (Admitted and Not
  // proceeding only), an id, the kind and three 0/1 flags
  'src/surveys.js|survey_invites|person_id, kind, CASE WHEN sent_at IS NU': [1, 'the people behind the Reports survey numbers; one short row per survey sent or queued'],
  'src/tccards.js|intake_go.card_link_code|card_code AS code, card_place AS place': [1, GO],
  'src/tccards.js|intake_go.card_link|card_code AS code, card_place AS place': [1, GO],
  'src/tccards.js|intake_go.card_merge|kept_code, kept_place, freed_code, freed': [1, GO],
  'src/tcfam.js|tc_companies|id, name': [1, ADMIN + ': company families'],
  'src/tcfam.js|tc_company_courses|company_id, attendees': [1, 'KNOWN, grows with course rows: company families facts (~1.2 MB on /api/tc/families). To fix'],
  'src/tcfam.js|tc_family_dismissed|suggestion': [1, SMALL],
  'src/tcgo.js|tc_go_deliveries,tc_go_guests,tc_go_sends|g.ch_contact_id, s.send_key, d.*': [1, GO],
  'src/tcgo.js|tc_go_guests|*': [1, GO],
  'src/tcgo.js|tc_go_guests|id, ch_contact_id': [1, GO],
  'src/tcgo.js|tc_go_imports,tc_go_guests,tc_go_guests,tc_go_deliveries|(SELECT MAX()': [1, GO + ' (counts in subqueries)'],
  'src/tcgo.js|tc_go_sends|*': [1, GO],
  'src/tcgo.js|tc_go_sends|id, send_key': [1, GO],
  'src/tcgo.js|tc_go_sends|id, send_key, label, first_sent_at, read': [1, GO],
  'src/tcgo.js|tc_review_contacts|id, ch_contact_id, name, email, position': [1, GO],
  'src/tcgomail.js|tc_go_mails|stage2_id, kind': [1, GO],
  'src/tcgopass.js|tc_go_reminders|sender, kind': [1, GO + ' (two reminders per owner)'],
  'src/tcmr.js|tc_mr_names|review_name, company_id': [1, ADMIN + ': the MR import'],
  'src/tcmr.js|tc_mr_names|review_name, company_id, matched_by': [1, ADMIN + ': the MR import'],
  'src/tcmr.js|tc_mr|review_name, year, trainees, rating': [1, ADMIN + ': the MR import'],
  'src/tcmylist.js|${t}|setval(pg_get_serial_sequence(), (SELECT': [1, INTERNAL],
  'src/tcmylist.js|tc_go_company_picks|sender, company_key, decision': [1, GO],
  'src/tcmylist.js|tc_go_drafts|sender, state': [1, GO],
  // the Calendars list (07.12.2026): the Grand Opening picks once per list view (a few hundred rows); the import's own reads, a script run by hand
  'src/tcmylist.js|tc_go_company_picks|sender, company_key, decision, way': [2, GO],
  'src/tcautoinvite.js|tc_companies|id, name, archived_at': [1, 'the calendar auto-invite (scripts/calendar_auto_invite_2026_12_07.mjs, by hand): which companies are live; ~2 000 rows'],
  'src/tcautoinvite.js|tc_go_stage2|ch_contact_id': [1, 'the calendar auto-invite (by hand): who is on a Grand Opening list already, so nobody is put on twice'],
  'src/tccal.js|tc_calendar_deliveries|source_key': [1, 'the calendar import (scripts/import_calendars.mjs, by hand): which sheet rows are in already; ~210 rows'],
  'src/tccal.js|tc_go_stage2|ch_contact_id': [1, 'the calendar import (by hand): who is on a Grand Opening list already, so nobody is put on twice'],
  'src/tcreadcache.js||COUNT() AS n, md5(COALESCE(string_agg(),': [1, CACHED],
  // the same fingerprint over the six reads behind TC Home and the Clients list (src/tc.js companyRows, 16.12.2026), one short row
  "src/tcreadcache.js||CAST(COUNT() AS text) || ':' || md5(COAL": [1, CACHED],
  'src/tcrsvp.js|intake_read.landing_counts|*': [1, GO],
  'src/tcrsvp.js|intake_read.rsvp_answers|contact_id, person_name, company, answer': [1, GO],
  'src/tcrsvp.js|tc_review_contacts|ch_contact_id, ch_company': [1, GO],
  'src/tcsame.js|tc_same_dismissed|pair_key': [1, SMALL],
  'src/tctickets.js|intake_read.registered_people|reg_key, source, contact_id, first_name,': [2, GO],
  'src/tctickets.js|tc_go_tickets|reg_key': [1, GO],
  'src/tctickets.js|tc_go_tickets|reg_key, result': [1, GO],
  'src/webpush.js|push_subscriptions|endpoint, user_name': [1, SMALL + ' (one per staff browser)'],
};
const LIMITS = {
  'src/tcmail.js|1500|': [1, 'the TC Inbox count: COUNT over the newest 1500 mails, one number back (patch 205)'],
  'src/tcmail.js|1500|tc_mail': [1, 'the TC Inbox list: the newest 1500 mails WITHOUT bodies (patch 205), bounded, ~0.7 MB a load'],
  'src/tcmail.js|3000|tc_mail,tc_mail': [1, 'the TC Inbox search: up to 3000 matching mails without bodies'],
  'src/tcwhatsapp.js|600|tc_whatsapp_in': [1, 'the TC Inbox WhatsApp cards, newest 600'],
};
const BINARY = {
  'src/feedback.js|data': [1, 'one feedback screenshot, opened by an admin'],
  'src/helpvideos.js|mp4': [1, 'saveClip stores the clip; the serving route reads pieces with substr (patch 212)'],
};
// Crons more often than once an hour: each run is a function and its reads (vercel.json).
const FREQUENT_CRONS = {
  '/api/cron/pbx-calls': 'every minute 08-17 Riga: the phone calls since the bookmark (sync_state)',
  '/api/cron/gmail-poll': 'every 10 minutes 08-17: mail since the bookmark',
  '/api/cron/tc-mail-catchup': 'every 10 minutes out of hours, only while training@ catches up',
  '/api/cron/go-reminders': 'every 10 minutes 08-17: the two GO reminders, sent once each',
  '/api/cron/agent-drafts': 'every 10 minutes 05-15 UTC = 07-17 Riga in winter (Agent step 3, his pick D3 17.12.2026): new real enquiries since the bookmark, a few rows; the knowledge is read once per SIS version',
  '/api/cron/sis-poll': 'every 5 minutes (Agent step 2, his pick 17.12.2026): the light SIS run; reads one bookmark row, writes only changed applicants, nothing on an empty minute',
};
// Timers in the page that repeat: file|callee -> why. A repeating API call under 30 s is a poll that multiplies by open screens.
const TIMERS = {
  'src/app.html|setInterval|creep': 'the Signing you in bar animation, no request',
  'src/app.html|setInterval|tcMlAutosave': 'My Grand Opening list autosave every 90 s, a write only while the list is open',
  'src/app.html|setTimeout|cpTick': 'THE ONE POLL UNDER 30 s: the call pop-up every 3 s, 08-17, visible tabs only; a quiet tick reads one number (patch 211)',
  'src/app.html|setTimeout|sweep': 'scroll handling, no request',
};

const count = (list) => list.reduce((m, r) => m.set(r.key, (m.get(r.key) || 0) + 1), new Map());
const check = (found, allowed, what) => {
  const extra = [];
  for (const [k, n] of found) if (!allowed[k] || n > allowed[k][0]) extra.push(`${k} (${n})`);
  assert.deepEqual(extra, [], `${what} not on the list. Narrow it (WHERE / LIMIT), or add it to test/egress_guards.test.js with the reason:\n  ${extra.join('\n  ')}`);
};

test('(A) no new whole-table read: each one is named with its reason (aggregates and GROUP BY counts excepted)', () => {
  check(count(wholeTableReads().filter((r) => !r.group)), WHOLE, 'Whole-table reads');
  for (const [, [, why]] of Object.entries(WHOLE)) assert.ok(why && why.length > 10);
});

test('(A) no new LIMIT over 500, and no new read of a binary column', () => {
  check(count(bigLimits()), LIMITS, 'LIMITs over 500');
  check(count(binaryReads().reads), BINARY, 'Reads of a whole binary column');
});

test('(A) no new cron more often than hourly', () => {
  const crons = JSON.parse(read('vercel.json')).crons;
  const often = crons.filter((c) => { const min = c.schedule.split(' ')[0]; return !/^\d+$/.test(min); }).map((c) => c.path).sort();
  assert.deepEqual(often, Object.keys(FREQUENT_CRONS).sort(), 'a cron that runs more than once an hour multiplies its reads by 24 or more a day');
});

test('(A) no new repeating timer in the page; the only poll under 30 s is the call pop-up at 3 s', () => {
  const found = new Map();
  for (const f of ['src/app.html', 'src/console.html']) {
    const src = read(...f.split('/'));
    for (const m of src.matchAll(/setInterval\(\s*([A-Za-z_$][\w$]*)/g)) found.set(`${f}|setInterval|${m[1]}`, 1);
    for (const m of src.matchAll(/setTimeout\(\s*([A-Za-z_$]*(?:[Tt]ick|[Pp]oll|[Rr]efresh|[Ll]oop|[Ss]weep)[\w$]*)\s*,/g)) found.set(`${f}|setTimeout|${m[1]}`, 1);
    assert.doesNotMatch(src, /setInterval\(\s*(?:async\s*)?\(/, `${f}: an anonymous setInterval; give it a name and a line here`);
  }
  const extra = [...found.keys()].filter((k) => !TIMERS[k]);
  assert.deepEqual(extra, [], 'a new repeating timer; if it calls the API, every open screen multiplies it');
  assert.match(read('src', 'app.html'), /const CP_EVERY_MS = 3000;/, 'the call pop-up stays at 3 s (or this line changes on purpose)');
});

// ------------------------------------------------------------------------------------------------- (B) the byte budget
// Measured 01.12.2026 on the seeded copy (bytes the database sends, estimated as src/meter.js does). flat = must not grow with
// the tables (10x rows: at most 20% more + 2 KB). KNOWN = grows today; its budget is today's size + 30%, so it can not quietly
// get worse, and the line says what to fix.
const ROUTES = {
  '/api/calls/events?after=99999999': { budget: 2_000, flat: true, why: 'the 3-second poll, a quiet tick (patch 211)' },
  '/api/summary': { budget: 4_000, flat: true, why: 'Home figures' },
  '/api/today': { budget: 4_000, flat: true, why: 'Today' },
  '/api/report': { budget: 8_000, flat: true, why: 'Reports' },
  '/api/tc/companies': { budget: 580_000, flat: false, why: 'KNOWN: Clients reads every company when a company row changed (md5 check, no time window), ~440 KB today. To fix' },
  '/api/tc/inbox': { budget: 900_000, flat: true, why: 'TC Inbox: newest 1500 mails without bodies (patch 205/213), bounded' },
  '/api/tc/inbox/count': { budget: 2_000, flat: true, why: 'the TC menu number (patch 205)' },
  '/api/tc/overview': { budget: 4_000, flat: true, why: 'TC overview' },
  '/api/tc/next': { budget: 4_000, flat: true, why: 'TC next steps' },
  '/api/tc/video/list': { budget: 2_000, flat: true, why: 'the clips list, no clip bytes (patch 212)' },
  '/api/intake': { budget: 200_000, flat: false, why: 'the Admissions Inbox: ~150 KB at today\'s size since patch 216 (was ~720 KB). It grows with the WAITING cards it shows (the seed keeps 2% of all messages waiting), not with the set-aside ones' },
  '/api/waiting': { budget: 200_000, flat: false, why: 'the Waiting list: the same as the Inbox since patch 216 (was ~710 KB)' },
  '/api/history': { budget: 1_260_000, flat: false, why: 'KNOWN: History reads all events and keeps 200 in code. To fix: LIMIT in SQL' },
  '/api/tc/home': { budget: 580_000, flat: false, why: 'KNOWN: TC Home reads every company and every course row. To fix' },
  '/api/tc/week': { budget: 390_000, flat: false, why: 'KNOWN: My week reads every company. To fix' },
  '/api/tc/families': { budget: 390_000, flat: false, why: 'KNOWN: company families read every course row. To fix' },
  '/api/tc/review': { budget: 125_000, flat: false, why: 'KNOWN: Client Hub review reads every contact to place. To fix' },
};

async function measure(file) {
  const s = await start({ CRM_DB: file, DATASET: '', CRM_AUTH: '', CRM_METER_ECHO: '1' });
  try {
    const out = {};
    for (const r of Object.keys(ROUTES)) {
      const res = await fetch(s.base + r, { headers: { 'x-acting-as': 'Ritvars' } });
      await res.arrayBuffer();
      out[r] = { status: res.status, bytes: Number(res.headers.get('x-db-bytes')) };
    }
    return out;
  } finally {
    // wait for the copy to stop: on Windows the database file stays locked until it has
    const gone = new Promise((ok) => s.child.once('exit', ok));
    s.child.kill(); await gone;
  }
}

test('(B) each main route stays under its byte budget at today\'s size, and a flat route does not grow at 10x', { timeout: 600_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'egress-budget-'));
  try {
    const file = path.join(dir, 'crm.db');
    const today = await seedFile(file, { scale: 1 });
    const one = await measure(file);
    await seedFile(file, { scale: 9, start: today });
    const ten = await measure(file);
    const over = [], grew = [];
    for (const [r, b] of Object.entries(ROUTES)) {
      assert.equal(one[r].status, 200, `${r} answered ${one[r].status}`);
      assert.ok(Number.isFinite(one[r].bytes), `${r}: no x-db-bytes (CRM_METER_ECHO)`);
      if (one[r].bytes > b.budget) over.push(`${r}: ${one[r].bytes} bytes > budget ${b.budget} (${b.why})`);
      if (b.flat && ten[r].bytes > one[r].bytes * 1.2 + 2000) grew.push(`${r}: ${one[r].bytes} -> ${ten[r].bytes} bytes at 10x rows (${b.why})`);
    }
    assert.deepEqual({ over, grew }, { over: [], grew: [] }, 'over budget at today\'s size, or grows with the tables');
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }
});

test('(B) the byte echo is a test switch only: never on Vercel', () => {
  assert.match(read('src', 'server.js'), /const METER_ECHO = process\.env\.CRM_METER_ECHO === '1' && !process\.env\.VERCEL;/);
});
