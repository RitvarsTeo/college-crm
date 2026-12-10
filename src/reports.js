// Reports, for a KPI meeting.
//
// The rule throughout: every number is a COUNT of rows that exist, over a period
// somebody chose. Nothing is estimated, nothing is annualised, and where a figure
// cannot honestly be derived from what the CRM holds, the report says so in place
// of showing a number. A KPI meeting that argues about where a number came from
// is worse than no report.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REAL_PEOPLE, countPeople, arrivedByPlace, peopleGroups, mergedPeople } from './realpeople.js';
import { SIS_HOLDS_SQL, SIS_DRAFT_SQL, AGENT_HOLDS_SQL } from './lifecycle.js';
import { localDate, localDateTime, localMidnight, dayStartOf, dayAfterStartOf, todayStart, tomorrowStart } from './bizday.js';
import { yearsOf, yearRanges, rangesSql } from './yearscope.js';
import { handTyped } from './sisdates.js';
import { euWant, euMap, euOfRows, euIdsSql, euKey } from './eu.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));

// ------------------------------------------------------------- the period --
// The days are RIGA days (src/bizday.js): "1 January" begins at midnight in Riga,
// not at 02:00 Riga, so a lead that arrived at 00:30 on New Year's Day belongs to the
// new year. The label names the same Riga days the counts use.
export function periodOf(from, to) {
  const [y, m] = localDate().split('-').map(Number);
  const start = from ? dayStartOf(from) : localMidnight(y, m, 1);
  const end = to ? dayAfterStartOf(to) : localMidnight(y, m + 1, 1);
  const lastDay = localDate(new Date(Date.parse(end) - 1));
  const label = `${localDate(start)} to ${lastDay}`;
  return { from: start, to: end, label, span: label, ranges: [[start, end]] };
}
// A SET of whole calendar years (Q59, the owner 06.10.2026: "Any years combined!"): its ranges (neighbours joined), the
// current year up to today. `from` / `to` are the first and the last instant; `span` says them as days, for the time
// axis; `label` names every range, so 2024 + 2026 never reads as the three years between.
export function periodOfYears(years) {
  const ranges = yearRanges(years);
  const now = tomorrowStart();
  for (const r of ranges) if (r[1] > now) r[1] = now;
  const live = ranges.filter(([a, b]) => a < b);
  const day = (a, b) => `${localDate(a)} to ${localDate(new Date(Date.parse(b) - 1))}`;
  const from = live[0][0], to = live[live.length - 1][1];
  return { from, to, ranges: live, years: yearsOf(years), span: day(from, to), label: live.map(([a, b]) => day(a, b)).join(', ') };
}
// `col` inside the period's ranges, as SQL and its arguments.
const inP = (col, p) => rangesSql(col, p.ranges || [[p.from, p.to]]);

const count = async (db, sql, ...args) => (await db.prepare(sql).get(...args)).n;

// EU / NON-EU (his pick 07.12.2026, src/eu.js): the period may carry one side's people (report({ eu })); every query
// below reads PP(p) in place of every real person, so each figure, the trend and the download follow the switch.
const PP = (p) => (p && p.people) || REAL_PEOPLE;
// the fewest people a median or rate is shown over on one side of the EU switch (MASTER 07.12.2026): the small-sample line
// the app already has (benchmarks.minN, 20), else 10
export const MIN_GROUP = Number(CFG.benchmarks && CFG.benchmarks.minN) || 10;

// ---------------------------------------------------------- conversion, MATURED --
// THE ONE DEFINITION (the owner, 05.10.2026: "Conversion counts only MATURED people, everywhere"). Conversion =
// admitted / the people who arrived in the period at least N days (config conversion.maturedDays) before its end, or
// before today when the period has not ended yet. Somebody who arrived last week has not had time to be admitted, so
// counting them made the figure read low and impossible to compare with a benchmark. Home's card, Reports' tab and the
// export all read this; the screen draws the same people from `cutoff`, never its own rule.
export const MATURED_DAYS = Number(CFG.conversion && CFG.conversion.maturedDays) || 60;
export function maturedBasis(p, { now = new Date(), days = MATURED_DAYS } = {}) {
  const end = Math.min(Date.parse(p.to) - 1, now.getTime());
  const [y, m, d] = localDate(new Date(end)).split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m - 1, d - days)).toISOString().slice(0, 10);   // the last Riga day that is matured
  const toNow = Date.parse(p.to) > now.getTime();
  return { days, cutoff: dayAfterStartOf(lastDay), lastDay,
    who: toNow ? `who arrived ${days}+ days ago` : `who arrived ${days}+ days before ${localDate(new Date(end))}` };
}
export async function maturedConversion(db, p, opts = {}) {
  const basis = maturedBasis(p, opts);
  const until = basis.cutoff < p.to ? basis.cutoff : p.to;
  const [inR, rArgs] = inP('created_at', p);
  // PEOPLE (11.11.2026): a person is matured by their earliest record, admitted when any of their records is
  const ripe = mergedPeople(await db.prepare(`SELECT id, name, email, phone, created_at, admitted_at FROM ${PP(p)} people
    WHERE ${inR}`).all(...rArgs)).filter((pp) => pp.created_at < until);
  const of = ripe.length;
  // asOfEnd (Home's "Last year around this time", 05.11.2026): only admissions up to the period's last day, as it stood then
  const admitted = ripe.filter((pp) => pp.admitted_at && (!opts.asOfEnd || pp.admitted_at < p.to)).length;
  return { ...basis, admitted, of, pct: of ? Math.round((admitted / of) * 1000) / 10 : null };
}

// ---------------------------------------------------------- steps, MATURED --
// BENCHMARKS on Reports > Conversion (the owner picked variant A, 06.10.2026). A benchmark is a stage rate, so ours
// is one too, over the SAME matured people as Conversion: of the people who arrived in the period at least N days
// ago, how many ever REACHED the next stage. Reached = where they are now is that stage or later, they were ever moved
// to it (History: a status event with that new value), or they are admitted. Somebody who reached Application and
// later stopped still reached it: that is what a funnel step counts. Stage order = config.stageOrder.
// Each step carries the ids, so the screen opens exactly the people the dot counts.
const ORDER = CFG.stageOrder || (CFG.stages || []).map((s) => s.id);
const fromStage = (id) => ORDER.slice(Math.max(0, ORDER.indexOf(id)));
export const STEPS = [
  { id: 'leadToApplication', from: null, to: 'Application' },
  { id: 'applicationToAdmitted', from: 'Application', to: 'Admitted' },
];
export async function maturedSteps(db, p, opts) {
  const basis = maturedBasis(p, opts);
  const until = basis.cutoff < p.to ? basis.cutoff : p.to;
  const [inR, rArgs] = inP('created_at', p);
  // PEOPLE (11.11.2026): a person is matured by their earliest record and reached a stage when any of their records did;
  // the ids are each person's earliest record, as everywhere in Reports
  const all = await db.prepare(`SELECT id, name, email, phone, created_at, status, admitted_at FROM ${PP(p)} people WHERE ${inR}`).all(...rArgs);
  const groups = peopleGroups(all).map((g) => [...g].sort((a, b) => String(a.created_at || '\uffff').localeCompare(String(b.created_at || '\uffff')) || String(a.id).localeCompare(String(b.id))))
    .filter((g) => g[0].created_at < until).sort((a, b) => String(a[0].id).localeCompare(String(b[0].id)));
  const ever = new Map();
  if (groups.length) {
    const rows = await db.prepare(`SELECT DISTINCT person_id, new_value FROM events WHERE kind = 'status' AND new_value IS NOT NULL
      AND person_id IN (SELECT id FROM ${PP(p)} people WHERE ${inR})`).all(...rArgs);
    for (const r of rows) { if (!ever.has(r.person_id)) ever.set(r.person_id, new Set()); ever.get(r.person_id).add(r.new_value); }
  }
  const one = (pp, stage) => {
    if (stage === 'Admitted' && pp.admitted_at) return true;
    const later = fromStage(stage);
    return later.includes(pp.status) || !!pp.admitted_at || [...(ever.get(pp.id) || [])].some((s) => later.includes(s));
  };
  const reached = (g, stage) => g.some((pp) => one(pp, stage));
  const ripe = groups;
  const steps = {};
  for (const s of STEPS) {
    const base = s.from ? ripe.filter((pp) => reached(pp, s.from)) : ripe;
    const won = base.filter((pp) => reached(pp, s.to));
    steps[s.id] = { from: s.from || 'Lead', to: s.to, of: base.length, reached: won.length,
      pct: base.length ? Math.round((won.length / base.length) * 1000) / 10 : null,
      ofIds: base.map((g) => g[0].id), reachedIds: won.map((g) => g[0].id) };
  }
  return { ...basis, steps };
}

// ---------------------------------------------------------- the pipeline --
// PIPELINE + 14-DAY TARGET (the owner's pick A "funnel rows", 07.12.2026: "the full pipeline so we can see where people
// fall off or wait"). Over the people who ARRIVED in the period (no matured cutoff: this is where everyone got to), one
// row per stage in config.stageOrder: how many REACHED it, ever (the maturedSteps rule: where they are now is that stage
// or later, they were ever moved to it, or they are admitted; the first stage is everybody), and the median days they
// stayed in it. A stay runs from the day they entered the stage (the first stage: their arrival; any other: the first
// status event to it) to their next status event, or to today while they are still in it. A stay with no known start
// (a stage set by an import, no event) is left out of the median, never read as 0. Not proceeding people count in the
// stages they passed through. A person = their records merged (peopleGroups); the ids are each person's earliest record.
export async function pipeline(db, p, { now = new Date() } = {}) {
  const [inR, rArgs] = inP('created_at', p);
  const all = await db.prepare(`SELECT id, name, email, phone, created_at, status, admitted_at FROM ${PP(p)} people WHERE ${inR}`).all(...rArgs);
  const byEarliest = (a, b) => String(a.created_at || '￿').localeCompare(String(b.created_at || '￿')) || String(a.id).localeCompare(String(b.id));
  const groups = peopleGroups(all).map((g) => [...g].sort(byEarliest)).sort((a, b) => String(a[0].id).localeCompare(String(b[0].id)));
  const moves = new Map();   // person_id -> their status events, oldest first
  if (all.length) {
    const rows = await db.prepare(`SELECT person_id, new_value, occurred_at FROM events WHERE kind = 'status' AND new_value IS NOT NULL
      AND person_id IN (SELECT id FROM ${PP(p)} people WHERE ${inR}) ORDER BY occurred_at, id`).all(...rArgs);
    for (const r of rows) { if (!moves.has(r.person_id)) moves.set(r.person_id, []); moves.get(r.person_id).push(r); }
  }
  const first = ORDER[0];
  const one = (pp, stage) => {
    if (stage === first) return true;
    if (stage === 'Admitted' && pp.admitted_at) return true;
    const later = fromStage(stage);
    return later.includes(pp.status) || !!pp.admitted_at || (moves.get(pp.id) || []).some((m) => later.includes(m.new_value));
  };
  // the days one record stayed in a stage, or null when its start (or its end) is not known
  const stay = (pp, stage) => {
    const ev = moves.get(pp.id) || [];
    const i = stage === first ? -1 : ev.findIndex((m) => m.new_value === stage);
    const from = stage === first ? pp.created_at : (i >= 0 ? ev[i].occurred_at : null);
    if (!from) return null;
    const next = ev.slice(i + 1).find((m) => m.new_value !== stage && m.occurred_at >= from);
    const to = next ? next.occurred_at : (pp.status === stage ? now.toISOString() : null);
    if (!to) return null;
    const d = Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
    return Number.isFinite(d) && d >= 0 ? d : null;
  };
  const stages = ORDER.map((id) => {
    const won = groups.filter((g) => g.some((pp) => one(pp, id)));
    // Admitted is the end of the line: nobody waits in it
    const waits = id === 'Admitted' ? [] : won.map((g) => { for (const pp of g) { const d = stay(pp, id); if (d != null) return { id: g[0].id, d }; } return null; })
      .filter(Boolean).sort((a, b) => a.d - b.d);
    return { id, reached: won.length, reachedIds: won.map((g) => g[0].id),
      // one side of the EU switch: a median wait over fewer than MIN_GROUP people is left out (MASTER 07.12.2026)
      waitDays: waits.length && !(p.euIn && waits.length < MIN_GROUP) ? waits[Math.floor(waits.length / 2)].d : null, waitOf: waits.length, waitIds: waits.map((w) => w.id) };
  });
  return { of: groups.length, stages };
}

// ---------------------------------------------------------- first reply --
// FIRST-REPLY TIME (the owner, 07.10.2026; benchmark: UPCEA 2025, median 3 h 18 min). Over the REAL enquiries of the
// period (Inbox rows a provider sent: email to edu@ and calls; not filtered, not set aside) that arrived at least
// REPLY_MATURED_HOURS ago: the time from the enquiry's own arrival to its first reply. A call's reply is its first
// ANSWERED call (pbx_calls, 0 min when the call itself was answered); an email's is the first message edu@ sent in its
// thread (inbound.first_reply_at, src/sync.js syncReplies). An email enquiry whose thread has not been read yet is
// left OUT, never counted as "no reply". Nothing known = null, and nothing is drawn (missing values are never shown).
export const REPLY_MATURED_HOURS = 24;
export async function firstReply(db, p, { now = new Date() } = {}) {
  const [inR, rArgs] = inP('i.received_at', p);
  const cutoff = new Date(now.getTime() - REPLY_MATURED_HOURS * 3600000).toISOString();
  const rows = await db.prepare(`SELECT i.id, i.channel, i.received_at, i.first_reply_at, i.reply_checked_at,
      (SELECT MIN(c.called_at) FROM pbx_calls c WHERE c.inbound_id = i.id AND c.picked_up = 1) AS answered_at
    FROM inbound i WHERE i.source = 'provider' AND i.channel IN ('gmail', 'phone') AND i.state IN ('new', 'qualified')
      AND ${inR} AND i.received_at < ?${p.euIn ? ` AND i.person_id IN ${p.euIn}` : ''} ORDER BY i.id`).all(...rArgs, cutoff);
  const known = rows.filter((r) => r.channel === 'phone' || r.first_reply_at || r.reply_checked_at);
  if (!known.length) return null;
  const replyAt = (r) => (r.channel === 'phone' ? r.answered_at : r.first_reply_at);
  const done = known.filter(replyAt);
  const mins = done.map((r) => Math.max(0, Math.round((Date.parse(replyAt(r)) - Date.parse(r.received_at)) / 60000))).sort((a, b) => a - b);
  const median = mins.length ? (mins.length % 2 ? mins[(mins.length - 1) / 2] : Math.round((mins[mins.length / 2 - 1] + mins[mins.length / 2]) / 2)) : null;
  return { kind: 'inbox', from: 'Enquiry', to: 'First reply', of: known.length, reached: done.length, median,
    noReply: known.length - done.length, unread: rows.length - known.length,
    ofIds: known.map((r) => r.id), reachedIds: done.map((r) => r.id) };
}

// ---------------------------------------------------------- submitted in the period --
// MONTH CARDS (the owner's pick 7A, 07.12.2026): with one month chosen on Reports, Conversion (which needs 60+ days) reads
// "Submitted applications" and the Applications card gets its count. SUBMITTED = the SIS's own submittedAt on an
// application, the one dated step the SIS sends (src/lifecycle.js). A person the SIS does not date (moved to Submitted
// application by hand) counts by the day they were moved there (a status event to Application). A record staff typed
// into the SIS in one go (src/sisdates.js handTyped) is an existing student, never a submission; a reference a person set
// aside is not an applicant (src/applications.js). Counts people once (mergedPeople); ids are each person's earliest record.
export async function submittedInPeriod(db, p) {
  const R = (p.ranges || [[p.from, p.to]]).map(([a, b]) => [Date.parse(a), Date.parse(b)]);
  const inR = (v) => { const t = v ? Date.parse(v) : NaN; return R.some(([a, b]) => t >= a && t < b); };
  let sis = []; let aside = [];
  try {
    sis = await db.prepare(`SELECT reference, application_id, person_id, registered_at, submitted_at, changed_at, admitted_on
      FROM sis_applicants WHERE submitted_at IS NOT NULL AND submitted_at <> ''`).all();
    aside = await db.prepare(`SELECT DISTINCT sa.reference FROM sis_applicants sa JOIN inbound i ON i.id = sa.inbound_id
      WHERE i.state = 'archived' AND NOT EXISTS (SELECT 1 FROM sis_applicants s2 WHERE s2.reference = sa.reference AND s2.person_id IS NOT NULL)`).all();
  } catch { /* a database without the SIS tables yet: nothing held */ }
  const off = new Set(aside.map((a) => a.reference));
  const real = sis.filter((r) => !off.has(r.reference) && !handTyped(r) && !Number.isNaN(Date.parse(r.submitted_at)));
  const apps = real.filter((r) => r.application_id && inR(r.submitted_at));
  const sisDated = new Set(real.filter((r) => r.person_id).map((r) => r.person_id));
  const moved = (await db.prepare(`SELECT DISTINCT person_id, occurred_at FROM events WHERE kind = 'status' AND new_value = 'Application'`).all())
    .filter((e) => !sisDated.has(e.person_id) && inR(e.occurred_at)).map((e) => e.person_id);
  const subIds = new Set([...real.filter((r) => r.person_id && inR(r.submitted_at)).map((r) => r.person_id), ...moved]);
  const appIds = new Set(apps.filter((r) => r.person_id).map((r) => r.person_id));
  // only the people behind these dates are read (egress: no whole-table read), merged among themselves
  const ids = [...new Set([...subIds, ...appIds])];
  const everyone = ids.length ? mergedPeople(await db.prepare(`SELECT id, name, email, phone, created_at, programme FROM ${PP(p)} people
    WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids)) : [];
  const pick = (ids) => everyone.filter((pp) => pp.records.some((id) => ids.has(id))).map((pp) => ({ id: pp.id, programme: pp.programme }));
  return { people: pick(subIds), applications: apps.length, appPeople: pick(appIds).map((pp) => pp.id) };
}

// A breakdown is always a count per value, plus an explicit "not recorded" row,
// because a blank in a report reads as zero when it really means unknown.
// over PEOPLE (11.11.2026): each merged person once, under their value (mergedPeople), so the rows add up to the total
// ONE ROW PER CHANNEL NAME (MASTER 07.12.2026): a value that is another name for a channel (config channelAliases: gmail ->
// Email, klatiene -> In person) is that channel's key here; the same rule as Reports' chan() in src/app.html. Display only.
export function channelRow(v) {
  const a = v == null ? null : (CFG.channelAliases || {})[String(v).trim()];
  return (a && Object.keys(CFG.channels || {}).find((c) => CFG.channels[c] === a)) || v;
}
function breakdownOf(people, column) {
  const m = new Map();
  for (const pp of people) { const k = pp[column] == null || String(pp[column]).trim() === '' ? '(not recorded)' : String(pp[column]).trim(); m.set(k, (m.get(k) || 0) + 1); }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([value, count]) => ({ value, count }));
}

export async function report(db, { from, to, years, asOfEnd = false, eu = null } = {}) {
  // a set of whole years (Q59), or a run of days (a month chosen on Reports, an export, an older caller)
  const p = yearsOf(years).length ? periodOfYears(years) : periodOf(from, to);
  // EU / non-EU (his pick 07.12.2026): one side's people only. Not enumerable, so the period sent to the page stays as it was.
  const euSide = euWant(eu);
  if (euSide) {
    const ids = euIdsSql(await euMap(db), euSide);   // only while the switch is on a side (egress, src/eu.js)
    Object.defineProperty(p, 'people', { value: '(' + `SELECT * FROM ${REAL_PEOPLE} rp WHERE rp.id IN ${ids}` + ')', enumerable: false });
    Object.defineProperty(p, 'euIn', { value: ids, enumerable: false });
  }
  const [ARR, A] = inP('created_at', p);     // arrived in the period
  const [ADM] = inP('admitted_at', p);        // admitted in it (the same arguments, A)

  // ARRIVED = HOME'S LEADS = THE JOURNEY'S ARRIVED, in PEOPLE (the owner's pick A, 11.11.2026): the records of one
  // person count once, and the same people split by where they are now feed Home's "Where everyone is now"
  const arrivedRows = await db.prepare(`SELECT id, name, email, phone, status, nationality, eu_manual FROM ${PP(p)} people WHERE ${ARR}`).all(...A);
  const arrived = arrivedByPlace(arrivedRows, { admitted: CFG.stageRoles.admitted, closed: CFG.stageRoles.closed });
  // the arrivals by side (07.12.2026): All = EU + Non-EU + Not known, from the rows already read
  const euOfId = await euOfRows(db, arrivedRows);
  const sideOf = (side) => countPeople(arrivedRows.filter((r) => euKey(euOfId.get(r.id) || {}) === side));
  const euSplit = { eu: sideOf('eu'), nonEu: sideOf('non-eu'), notKnown: sideOf('unknown') };
  // the same people, merged, with their values: every Leads breakdown, the maritime count and the coverage read these
  const arrivedP = mergedPeople(await db.prepare(`SELECT id, name, email, phone, created_at, programme, source_channel, education, nationality, study_form
    FROM ${PP(p)} people WHERE ${ARR}`).all(...A));
  const admittedP = mergedPeople(await db.prepare(`SELECT id, name, email, phone, created_at, admitted_at, programme FROM ${PP(p)} people
    WHERE ${ADM} AND status = 'Admitted'`).all(...A));
  const newLeads = arrived.open.length + arrived.admitted.length + arrived.closed.length;
  const applications = await count(db, `SELECT COUNT(*) n FROM ${PP(p)} people
    WHERE ${ARR} AND status IN ('Application','Admitted')`, ...A);
  // one person, one count (his pick (c), 05.11.2026): records of the same person count once
  // the Admitted card's people (13.11.2026): at the Admitted stage, each once, admitted in the period (src/app.html cAdmittedOnce)
  const admitted = countPeople(await db.prepare(`SELECT name, email, phone FROM ${PP(p)} people WHERE ${ADM} AND status = 'Admitted'`).all(...A));

  const activeApplicants = await count(db, `SELECT COUNT(*) n FROM ${PP(p)} people
    WHERE status NOT IN ('Admitted','Not proceeding')`);
  // Overdue means its day has passed - the same line as every screen draws.
  // a draft in the SIS (26.10.2026) waits for them, so its steps are not overdue here either
  const overdue = await count(db, `SELECT COUNT(*) n FROM tasks t JOIN ${PP(p)} pe ON pe.id = t.person_id
    WHERE t.done_at IS NULL AND t.due_at < ? AND NOT ${SIS_DRAFT_SQL}`, todayStart());
  const noNextAction = await count(db, `SELECT COUNT(*) n FROM ${PP(p)} pe
    WHERE pe.status NOT IN ('Admitted','Not proceeding') AND NOT ${SIS_HOLDS_SQL} AND NOT ${AGENT_HOLDS_SQL} AND NOT ${SIS_DRAFT_SQL}
      AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.person_id = pe.id AND t.done_at IS NULL)`);

  // Conversion follows the MATURED people who arrived in the period (maturedConversion above), so the two numbers
  // describe one population. Admitted-this-month counts a different one and says so.
  const conv = await maturedConversion(db, p, { asOfEnd });
  const conversion = conv.pct;
  const stepRates = (await maturedSteps(db, p)).steps;   // the two stage rates the benchmarks compare with
  const reply = await firstReply(db, p);                    // and the first-reply time, when anything is known
  if (reply) stepRates.firstReply = reply;

  // How long admission actually took, as a median of real durations. Only people with a KNOWN first contact (the owner,
  // 05.11.2026): a person the SIS created carries one date, so their first contact IS their admission and would read 0.
  const durations = (await db.prepare(`SELECT created_at, admitted_at FROM ${PP(p)} people
    WHERE admitted_at IS NOT NULL AND ${ADM} AND COALESCE(first_channel, '') <> 'sis'`).all(...A))
    .map((r) => Math.round((Date.parse(r.admitted_at) - Date.parse(r.created_at)) / 86400000))
    .filter((d) => Number.isFinite(d) && d >= 0)
    .sort((a, b) => a - b);
  let median = durations.length ? durations[Math.floor(durations.length / 2)] : null;
  // A SMALL GROUP SHOWS NO MEDIAN OR RATE (MASTER 07.12.2026, his rule "no figure that makes us look bad": no early or tiny
  // counts). On one side of the EU switch only: a median over fewer than MIN_GROUP people, or a conversion over fewer than
  // MIN_GROUP matured people or with nobody admitted yet, is left out (null) and the screen shows nothing, never a 0%.
  // MIN_GROUP is the small-sample line the app already uses (benchmarks.minN).
  let convHidden = false, medianHidden = false;
  if (euSide) {
    if (durations.length < MIN_GROUP) { median = null; medianHidden = durations.length > 0; }
    if (conv.of < MIN_GROUP || !conv.admitted) convHidden = conv.of > 0;
  }

  // Twelve months of arrivals and admissions, for the trend.
  const months = [];
  // Riga months, ending with the month the period's last day falls in.
  const [ey, em] = localDate(new Date(Date.parse(p.to) - 1)).split('-').map(Number);
  // a person arrived in the month of their EARLIEST record (11.11.2026): their records in two months count once
  const w0 = localMidnight(ey, em - 11, 1), w1 = localMidnight(ey, em + 1, 1);
  // each person merged (src/realpeople.js mergedPeople): their earliest record's date and programme (13.11.2026: the
  // months by programme behind Home's Programme picker add up to the months of everybody)
  const leadP = mergedPeople(await db.prepare(`SELECT id, name, email, phone, created_at, programme FROM ${PP(p)} people
    WHERE created_at >= ? AND created_at < ?`).all(w0, w1));
  const firsts = leadP.map((pp) => pp.created_at);
  // ADMITTED BY MONTH = THE ADMITTED CARD'S PEOPLE (13.11.2026, "every figure has legs"): at the Admitted stage, each person
  // once, in the month of their first admission; nobody with another stage, so the months add up to the card's dated people
  const admP = mergedPeople(await db.prepare(`SELECT id, name, email, phone, created_at, admitted_at, programme FROM ${PP(p)} people
    WHERE status = 'Admitted' AND admitted_at >= ? AND admitted_at < ?`).all(w0, w1));
  const admFirsts = admP.map((pp) => pp.admitted_at);
  const progOf = (pp) => (pp.programme == null || String(pp.programme).trim() === '' ? '(not recorded)' : String(pp.programme).trim());
  const byProgramme = {};
  for (let i = 11; i >= 0; i -= 1) {
    const m0 = localMidnight(ey, em - i, 1);
    const m1 = localMidnight(ey, em - i + 1, 1);
    months.push({
      month: localDate(m0).slice(0, 7),
      newLeads: firsts.filter((d) => d >= m0 && d < m1).length,
      admitted: admFirsts.filter((d) => d >= m0 && d < m1).length,
    });
    const month = localDate(m0).slice(0, 7);
    for (const prog of new Set([...leadP, ...admP].map(progOf))) {
      (byProgramme[prog] = byProgramme[prog] || []).push({ month,
        newLeads: leadP.filter((pp) => progOf(pp) === prog && pp.created_at >= m0 && pp.created_at < m1).length,
        admitted: admP.filter((pp) => progOf(pp) === prog && pp.admitted_at >= m0 && pp.admitted_at < m1).length });
    }
  }

  // Programme numbers the existing KPI sheet already reports on.
  // Promise.all, not just async: .map with an async callback returns an array of
  // PROMISES, and nothing here would have thrown - the report would simply have
  // carried unresolved objects.
  const programmes = await Promise.all((CFG.programmes || []).map(async (code) => ({
    programme: code,
    newLeads: arrivedP.filter((pp) => pp.programme === code).length,
    admitted: admittedP.filter((pp) => pp.programme === code).length,
  })));

  // Maritime school graduates. This is a real count, not a gap: the education field
  // has been filled in by hand for years. What is thin is the COVERAGE, and that is
  // reported next to the number instead of the number being withheld.
  const maritimeList = CFG.maritimeEducations || [];
  const maritime = arrivedP.filter((pp) => maritimeList.includes(pp.education)).length;
  const withEducation = arrivedP.filter((pp) => pp.education != null && String(pp.education).trim() !== '').length;
  const withNationality = arrivedP.filter((pp) => pp.nationality != null && String(pp.nationality).trim() !== '').length;

  const lost = (await db.prepare(`SELECT COALESCE(NULLIF(TRIM(closed_reason), ''), '(no reason recorded)') k,
      COUNT(*) n FROM ${PP(p)} people
    WHERE status = 'Not proceeding' GROUP BY k ORDER BY n DESC`).all())
    .map((r) => ({ value: r.k, count: r.n }));

  return {
    period: p,
    eu: euSide,
    euSplit,
    summary: {
      newLeads, arrived, applications, admitted, activeApplicants, overdue, noNextAction,
      conversionPct: convHidden ? null : conversion,
      conversionHidden: convHidden,   // a small group on one side of the EU switch (MIN_GROUP): the screen shows nothing
      medianHidden,
      minGroup: MIN_GROUP,
      maritimeGraduates: maritime,
      conversionOf: convHidden ? `fewer than ${MIN_GROUP} people to show a rate`
        : conversion === null ? `no one ${conv.who} in this period`
        : `${conv.admitted} of ${conv.of} people ${conv.who}`,
      // the working, for the screen: a calculated number sits next to its sum, and the basis in words
      conversionA: convHidden ? null : conv.admitted,
      conversionB: convHidden ? null : conv.of,
      conversionWho: conv.who,
      conversionDays: conv.days,
      conversionCutoff: conv.cutoff,
      medianDaysToAdmission: median,
      medianOf: durations.length,   // the people with a known first contact the median is over
      admitDays: medianHidden ? [] : durations,   // each of them, in days (sorted): Home draws them as a strip (05.11.2026)
    },
    steps: stepRates,
    funnel: await pipeline(db, p),   // Reports > Median time to admission, the funnel rows (07.12.2026); never the word on screen (test/modes)
    submitted: await submittedInPeriod(db, p),   // the month cards (7A, 07.12.2026)
    trend: months,
    trendByProgramme: byProgramme,   // the same twelve months per programme (Home's Programme picker, 13.11.2026)
    programmes,
    breakdowns: {
      programme: breakdownOf(arrivedP, 'programme'),
      studyForm: breakdownOf(arrivedP, 'study_form'),
      education: breakdownOf(arrivedP, 'education'),
      // one row per channel name (MASTER 07.12.2026): an alias (gmail -> Email) counts in its channel's row, as on Reports
      source: breakdownOf(arrivedP.map((pp) => ({ ...pp, source_channel: channelRow(pp.source_channel) })), 'source_channel'),
      nationality: breakdownOf(arrivedP, 'nationality'),
      // where everyone is now, in PEOPLE (11.11.2026): each person once, in the place of mergedPeople
      stage: breakdownOf(mergedPeople(await db.prepare(`SELECT id, name, email, phone, created_at, status FROM ${PP(p)} people`).all()), 'status'),
    },
    lostReasons: lost,

    // Said out loud rather than shown as an empty column. A KPI meeting must know
    // which numbers the CRM can stand behind and which it cannot yet.
    // How much of the period has each hand-typed field filled in. A number is only
    // as good as its coverage, and hiding the coverage is how a report misleads.
    coverage: {
      education: { filled: withEducation, of: newLeads },
      nationality: { filled: withNationality, of: newLeads },
    },
    notMeasured: await notMeasured(db, p),
    honesty: [
      'Every figure is a count of rows in this database over the chosen period. Nothing is estimated.',
      `Conversion follows the people who ARRIVED in the period at least ${conv.days} days before its end (or before today): a newer lead has not had time to be admitted. Somebody admitted this month may have arrived last year, so "admitted" and "conversion" deliberately count different populations.`,
      'A breakdown always shows a "(not recorded)" row. A gap in the data is not a zero.',
    ],
  };
}

// Things the existing KPI reporting asks for that this CRM cannot yet derive.
// Structured so they can be filled the moment the source or the definition exists.
async function notMeasured(db, p) {
  const out = [];
  const [ARR, A] = inP('created_at', p);
  const has = async (col) => (await db.prepare(
    `SELECT COUNT(*) n FROM pragma_table_info('people') WHERE name = ?`).get(col)).n > 0;

  // The distinction that matters. Most of what a report "cannot say" is not a
  // limit of the software at all - it is a field nobody has filled in yet. Those
  // two things need completely different work, so they are never listed together.
  const cover = async (col) => {
    const filled = (await db.prepare(`SELECT COUNT(*) n FROM ${PP(p)} people
      WHERE ${ARR} AND ${col} IS NOT NULL AND TRIM(${col}) != ''`).get(...A)).n;
    const total = (await db.prepare(`SELECT COUNT(*) n FROM ${PP(p)} people WHERE ${ARR}`).get(...A)).n;
    return { filled, total };
  };

  if (await has('nationality')) {
    const c = await cover('nationality');
    if (c.filled < c.total) {
      out.push({ metric: 'Nationality', kind: 'needs typing in',
        why: `There is a Nationality box on every person and it is filled in for ${c.filled} of ${c.total} in this period. It is asked and typed, never derived.`,
        toFix: 'Fill it in as people are spoken to. The historical export carried no nationality at all, so the older records will stay empty.',
        partial: c.filled > 0 });
    }
  } else {
    out.push({ metric: 'Nationality', kind: 'not built',
      why: 'There is no nationality field on the person record.',
      toFix: 'Add one. It is typed in by hand, like education.' });
  }

  const ed = await cover('education');
  if (ed.filled < ed.total) {
    out.push({ metric: 'Maritime school graduates', kind: 'needs typing in',
      why: `Counted from the education field, which is filled in for ${ed.filled} of ${ed.total} in this period. The number below is real; it is the coverage that is thin.`,
      toFix: 'Make education required when somebody is qualified, and the figure completes itself.',
      partial: true });
  }

  // This one really is undecided, and no amount of typing fixes it.
  out.push({ metric: 'HE applications', kind: 'needs a decision',
    why: 'Nothing anywhere records whether an application is higher education, because nobody has said what separates one.',
    toFix: 'Define what counts as an HE application. Once it is a rule, it becomes a field or a filter and the number follows.' });

  out.push({ metric: 'Admission duration', kind: 'by definition',
    why: 'First contact to admitted. It can only exist for somebody who has both dates, so it covers admitted people only.',
    toFix: 'Nothing to fix. It is not a gap.', partial: true });

  return out;
}

// What a person can choose to put in the file. The report on screen is fixed; the
// export is not, because somebody preparing for a KPI meeting wants the two or
// three things that meeting is about, not everything the CRM knows.
export const EXPORT_SECTIONS = [
  { id: 'summary', label: 'Summary' },
  { id: 'trend', label: 'Monthly trend' },
  { id: 'programmes', label: 'Programme breakdown' },
  { id: 'studyForm', label: 'Study form' },
  { id: 'source', label: 'Source / channel' },
  { id: 'stage', label: 'Stage' },
  { id: 'education', label: 'Education' },
  { id: 'lost', label: 'Lost reasons' },
  { id: 'people', label: 'People list' },
];

export const DEFAULT_SECTIONS = ['summary', 'trend', 'programmes'];

// One flat table, for a CSV or a spreadsheet. `want` is the list of sections
// somebody ticked; leaving it out gives the sensible default rather than
// everything, because an export nobody can read is not a report.
// Which rows to set in bold: every section title, and the column names right under it.
export function boldRowsOf(rows) {
  const out = [];
  rows.forEach((r, i) => {
    if (!r || !r.head) return;
    out.push(i);
    if (i > 0 && rows[i + 1] && rows[i + 1].length > 1) out.push(i + 1);
  });
  return out;
}

export async function reportRows(db, opts = {}) {
  const want = new Set(
    Array.isArray(opts.sections) && opts.sections.length ? opts.sections : DEFAULT_SECTIONS);
  const r = await report(db, opts);
  const rows = [];
  const blank = () => rows.push([]);
  // A section title is marked, so a spreadsheet can set it (and the column names under
  // it) in bold. A CSV has no bold and simply ignores the mark.
  const head = (t) => { const r = [t]; r.head = true; rows.push(r); };

  head('Intake report');
  rows.push(['Period', r.period.label]);
  if (r.eu) rows.push(['People', r.eu === 'eu' ? 'EU only' : 'Non-EU only']);   // the EU switch (07.12.2026)
  rows.push(['Prepared', localDateTime() + ' Riga time']);
  blank();

  if (want.has('summary')) {
    head('The headline figures');
    rows.push(['Metric', 'Value', 'Note']);
    rows.push(['New leads', r.summary.newLeads, 'arrived in the period']);
    rows.push(['Applications', r.summary.applications, 'reached Submitted application or beyond']);
    rows.push(['Admitted', r.summary.admitted, 'admitted in the period, whenever they arrived']);
    rows.push(['Conversion %', r.summary.conversionPct ?? 'n/a', r.summary.conversionOf]);
    rows.push(['Active applicants', r.summary.activeApplicants, 'not admitted and not closed']);
    rows.push(['Overdue follow-ups', r.summary.overdue, 'open next steps past their due date']);
    rows.push(['People with no next step', r.summary.noNextAction, 'should be zero']);
    rows.push(['Median days to admission', r.summary.medianDaysToAdmission ?? 'n/a', 'first contact to admitted']);
    rows.push(['Maritime school graduates', r.summary.maritimeGraduates,
      `education recorded for ${r.coverage.education.filled} of ${r.coverage.education.of}`]);
    blank();
  }

  if (want.has('trend')) {
    head('Twelve-month trend');
    rows.push(['Month', 'New leads', 'Admitted']);
    for (const m of r.trend) rows.push([m.month, m.newLeads, m.admitted]);
    blank();
  }

  if (want.has('programmes')) {
    head('By programme');
    rows.push(['Programme', 'New leads', 'Admitted']);
    for (const x of r.programmes) rows.push([x.programme, x.newLeads, x.admitted]);
    blank();
  }

  for (const [id, title] of [['source', 'Where they came from'], ['studyForm', 'Study form'],
    ['education', 'Education'], ['nationality', 'Nationality'], ['stage', 'Stage right now']]) {
    if (!want.has(id)) continue;
    head(title);
    rows.push([title, 'Count']);
    for (const b of r.breakdowns[id]) rows.push([b.value, b.count]);
    blank();
  }

  if (want.has('lost')) {
    head('Why people did not proceed');
    rows.push(['Reason', 'Count']);
    for (const b of r.lostReasons) rows.push([b.value, b.count]);
    blank();
  }

  if (want.has('people')) {
    head('The people behind the numbers');
    rows.push(['Name', 'Programme', 'Study form', 'Education', 'Nationality', 'Source',
      'Stage', 'Owner', 'First contact', 'Admitted', 'Next step', 'Due']);
    const people = await db.prepare(`SELECT pe.*,
        (SELECT t.label FROM tasks t WHERE t.person_id = pe.id AND t.done_at IS NULL
          ORDER BY t.due_at LIMIT 1) next_label,
        (SELECT t.due_at FROM tasks t WHERE t.person_id = pe.id AND t.done_at IS NULL
          ORDER BY t.due_at LIMIT 1) next_due
      FROM ${PP(r.period)} pe WHERE pe.created_at >= ? AND pe.created_at < ?
      ORDER BY pe.created_at DESC`).all(r.period.from, r.period.to);
    for (const x of people) {
      rows.push([x.name, x.programme, x.study_form, x.education, x.nationality,
        x.source_channel, x.status, x.owner,
        x.created_at ? localDate(x.created_at) : '', x.admitted_at ? localDate(x.admitted_at) : '',
        x.next_label, x.next_due ? localDate(x.next_due) : '']);
    }
    blank();
  }

  if (want.has('gaps')) {
    head('What is still thin');
    rows.push(['Metric', 'Kind', 'Where it stands', 'What would fix it']);
    for (const n of r.notMeasured) rows.push([n.metric, n.kind, n.why, n.toFix]);
    blank();
  }

  rows.push(['Every figure above is a count of rows in Intake over the chosen period. Nothing is estimated.']);
  return rows;
}
