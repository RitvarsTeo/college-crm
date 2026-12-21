// The two pollers: PBX calls and the SIS applicant feed, into the CRM's own
// database. Both run every five minutes from Vercel Cron (api/cron/*), and both
// are written against the `db` interface only, so the same code runs on SQLite in
// the tests and on Postgres (Supabase) in production.
//
// The rules, both decided by Ritvars:
//   PHONE (config/channels.json -> phone.connectSteps): store the call, match the
//     caller to a person, an unknown caller goes to the Inbox.
//   SIS (28.09.2026): an applicant who matches ONE existing person by email or
//     phone moves that person's stage by itself; anybody else goes to the Inbox
//     for a person to confirm. A stage only ever moves forwards, and a person
//     somebody closed is never reopened by a machine.
//
// Neither poller runs while its channel is off, and off is the default.

import { receive, bringBack, activePersonFor, CALL_BACK_STEP, confirmedBySystem, CONFIG, newPersonId, ownerFor, emailFilterWhy, purgeLineBodies, recordReplyRead, emailRuleOnWaiting, recordSentMail, recordMailbox, setAsideByMachine } from './intake.js';
import * as staffMail from './staffmail.js';
import { closeCallBacksFromPost } from './callbackclose.js';
import { closeAnswered, closeOnFinish, catchUpAnswered, catchUpFollowUps, closeSteps, ANSWERED_LABEL, CALL_BACK_LABEL } from './mailauto.js';
import { TC_MAILBOX, FIRST_DAYS as TC_MAIL_DAYS, recordTcMail } from './tcmail.js';
import { processTcMail } from './tcmailauto.js';
import { onePersonFor, normEmail, normPhone, isOwnAddress } from './identity.js';
import { knock } from './webpush.js';
import { phoneThread } from './phonefilter.js';
import { shownName } from './phoneext.js';
import { logEvent, applyEdit, AUTOMATIC, MANUAL } from './history.js';
import { divisionOfListed, storeDivisionCall, forgetDivisionCall } from './divisioncalls.js';
import { fetchCalls, rowsFrom, WINDOW_MINUTES, toRigaStamp, ZONE } from '../lib/pbx.js';
import { fetchChanged, toSisRow } from '../lib/sis.js';
import { runPoll as gmailPoll, runReplies as gmailReplies, runSent as gmailSent, SENT_DAYS, loadGmailRefreshToken, listLabelledIds, getShaped } from '../lib/gmail.js';
import { adapt, toIntake } from './adapters.js';
import { recordSisLifecycle } from './lifecycle.js';
import { sisAdmissionDate, handTyped } from './sisdates.js';
import { localDate } from './bizday.js';
import { intakeProgramme, unknownProgramme } from './programmes.js';
import { sisEventOf, queueSis } from './notify.js';
import { callBackOwner, rememberOutgoing } from './callbackroute.js';

const nowIso = () => new Date().toISOString();

// ------------------------------------------------------------ channel mode --
// The switch an admin flips on the Channels screen is stored in channel_mode and
// copied into process.env when the web app boots. A cron function never boots the
// web app, so it reads the table itself, and the environment is the fallback.
export async function channelMode(db, channel, env = process.env) {
  const row = await db.prepare('SELECT mode FROM channel_mode WHERE channel = ?').get(channel);
  const mode = String((row && row.mode) || env['CHANNEL_MODE_' + channel.toUpperCase()] || 'off').toLowerCase();
  return ['off', 'test', 'live'].includes(mode) ? mode : 'off';
}

async function saveState(db, name, value, detail, at) {
  await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES (?,?,?,?)
    ON CONFLICT (name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at,
    detail = excluded.detail`).run(name, value, at, JSON.stringify(detail));
}

// The one person an email or a phone points at, or null. Two strong candidates is
// a question for a human, never a coin toss. The same question every channel asks (src/identity.js onePersonFor).
async function onePerson(db, contact) {
  const one = await onePersonFor(db, { email: contact.email, phone: contact.phone });
  return one ? one.id : null;
}

// ---------------------------------------------------------------- retention --
// Decided by Ritvars 29.09.2026: the raw phone and SIS records are kept 13 months
// (one admission year plus the same month a year ago), then deleted. What reached
// a person's timeline (events, lifecycle facts) stays with the person.
export const RETENTION_MONTHS = 13;

export function retentionCutoff(now = new Date()) {
  const d = new Date(now.getTime());
  d.setUTCMonth(d.getUTCMonth() - RETENTION_MONTHS);
  return d.toISOString();
}

async function purgeOld(db, table, column, now) {
  const r = await db.prepare(`DELETE FROM ${table} WHERE ${column} < ?`).run(retentionCutoff(now));
  return (r && (r.changes ?? r.rowCount)) || 0;
}

// ================================================================== PHONE ===

function menuFor(queue) {
  const menu = CONFIG.phoneMenu || {};
  for (const [button, m] of Object.entries(menu)) if (m && m.queue === queue) return { button, role: m.role };
  return null;
}

function callSentence(row) {
  const m = menuFor(row.queue);
  const line = m ? `button ${m.button} (${m.role})` : row.queue;
  return row.picked_up
    ? `Incoming call on ${line}, answered by ${row.operator_name || 'an operator'}`
    : `Missed call on ${line}`;
}

// The phone catches up. TeleGroup fails when asked for a wide window, so a run
// walks forward in 15-minute pieces from where the last run stopped (the
// bookmark in sync_state 'pbx_until'), up to now. A run once a day therefore
// brings in the whole day, and the Run button brings in everything since the
// last run. No bookmark yet, or an old one: the last CATCH_UP_HOURS only. A run
// stops at RUN_BUDGET_MS so it always finishes inside the function limit, saves
// how far it got, and the next run carries on from there. Each piece starts a
// little before the bookmark, because a call can be written late; a call
// already stored is skipped by its uniqueid.
export const CATCH_UP_HOURS = 24;
export const OVERLAP_MINUTES = 2;
export const RUN_BUDGET_MS = 40000;
const PBX_BOOKMARK = 'pbx_until';
// Q92 (14.10.2026): the pull runs every minute. TeleGroup publishes no rate limit we have seen; one request a minute
// (one 15-minute piece) is what a caught-up run makes. If it ever answers 429 the pull waits (its Retry-After, else
// BACKOFF_MINUTES) before asking again, and says so; the bookmark is untouched, so nothing is skipped.
export const BACKOFF_MINUTES = 5;
const PBX_BACKOFF = 'pbx_backoff';

// LATE-LISTED CALLS (14.10.2026, live finding): TeleGroup's list does NOT show a call when it happens. A call at 09:59
// Riga was not in the list for the next 9 minutes, and nothing yet says how late it appears - only that until now every
// call was listed within a day (the daily pull at 08:15 Riga found each of the day before's calls). A call listed late
// keeps its ORIGINAL time, so the bookmark has already moved past it. Every run therefore ALSO re-reads part of the
// last LATE_HOURS, SWEEP_PIECES pieces of WINDOW_MINUTES at a time, walking a cursor (sync_state pbx_sweep) from
// LATE_HOURS ago up to where this run's own window starts, then round again: the whole trailing 48 hours are re-read
// every ~32 minutes, a call already stored is skipped by its uniqueid as always. Each call stored records how late it
// was found (pbx_lag: the newest LAG_KEEP), which is how TeleGroup's real delay is learned.
export const LATE_HOURS = 48;

// AN OUTAGE (16.11.2026): from 13.11 08:00 Riga every pull failed ("fetch failed"), and the catch-up above would have
// reached back only CATCH_UP_HOURS (+ the LATE_HOURS sweep) once it worked again. Now a failed pull notes where the
// last good one ended (sync_state pbx_down_since). While that is set, the catch-up reaches back to it (at most
// OUTAGE_MAX_DAYS). The first pull that works again turns it into the outage window (pbx_outage "from|to"), if it
// lasted OUTAGE_MIN_MINUTES or more - a short blip is no outage. A call from inside that window is HISTORY ONLY (the
// owner's pick 16.11.2026): a known person gets it on their history but no Call back step; an unknown number is
// stored and set aside with OUTAGE_WHY, never an Inbox card. Everything outside the window is handled as always.
// 60 (17.12.2026, was 14): the pull has been down since 13.11; when it works again it re-reads from there
export const OUTAGE_MAX_DAYS = 60;
export const OUTAGE_MIN_MINUTES = 60;
export const OUTAGE_WHY = 'Phone call from the time the PBX could not be read, loaded later (history only)';
const PBX_DOWN = 'pbx_down_since';
const PBX_OUTAGE = 'pbx_outage';
export const RECENT_MINUTES = 60;
export const SWEEP_PIECES = 6;
export const LAG_KEEP = 200;
const PBX_SWEEP = 'pbx_sweep';
const PBX_LAG = 'pbx_lag';
const PBX_FIELDS = 'pbx_fields';

// ---------------------------------------------- one number, one thing to look at
// Ritvars, 01.10.2026: "Leads become those who have some interest. How can we know
// about a caller with no notes? So a new number called first time sits in to look
// at." A stranger who rings three times is ONE person to call back, not three.
// The call's own uniqueid is different every time, so the de-duplication above
// cannot see it; the NUMBER has to be the key. Last 8 digits, the same comparison
// identity.js makes, because one number is written three ways by three systems.
// phoneThread lives in src/phonefilter.js (14.10.2026), shared with the call pop-up

// A PUSH NEVER ENDS THE PULL'S OUTAGE (his pick 17.12.2026; replaces patch 162 of 23.11.2026). Patch 162 let the first
// pushed call event close pbx_down_since and write the outage window "ended by pushed call event", although the pull itself
// never worked again: the safety net looked mended while it was not, and every push wiped its down state again. Now the
// pull's down state is its own (src/phonewatch.js shows it), it ends only when a pull works, and that pull reaches back to
// where the last good one ended (OUTAGE_MAX_DAYS), so the calls the pushes missed come in (history only, as before).
// Kept as a named no-op so the phone event path reads the same.
export async function closePbxOutageByPush() {
  return null;
}

// Exported for the pushed call events (src/phoneevent.js): one function stores a call, whichever
// path saw it first, so the two can never make two leads for one call.
// `events: false` (patch 218, a call settled with no end event): no call events are written for it, so a real end event
// that arrives late is not taken for a repeat and still fills the length in; and no browser is knocked for a call long over.
export async function storeCall(db, r, mode, at, out, { historyOnly = false, events = true } = {}) {
  // the pieces overlap on purpose; a call already here was handled last time
  const had = await db.prepare('SELECT uniqueid, duration_sec, talk_sec FROM pbx_calls WHERE uniqueid = ?').get(r.uniqueid);
  if (had) { await fillLength(db, had, r); out.seen++; return; }
  if (historyOnly) out.history = (out.history || 0) + 1;
  // patch 220: the answerer as Intake spells them (Phone extensions > name corrections), on the call and its History line
  if (r.operator_name) r = { ...r, operator_name: await shownName(db, r.operator_name) };

  let personId = null;
  let inboundId = null;
  const sentence = callSentence(r);
  if (r.caller_num) personId = await onePerson(db, { phone: r.caller_num });
  if (personId) {
    await logEvent(db, { personId, kind: 'call', channel: 'phone', direction: 'in', at: r.created_at,
      origin: AUTOMATIC, actor: 'PBX', subject: sentence, body: r.caller_num });
    if (r.picked_up) {
      await db.prepare('UPDATE people SET last_contact_at = ? WHERE id = ? AND (last_contact_at IS NULL OR last_contact_at < ?)')
        .run(r.created_at, personId, r.created_at);
      // 07.12.2026 (his rule: tasks follow the correspondence): we spoke, so their question and call-back from before are done
      if (!historyOnly) await closeAnswered(db, personId, { answeredAt: r.created_at, how: 'We spoke on the phone', labels: [ANSWERED_LABEL, CALL_BACK_LABEL], at });
    } else if (!historyOnly) {
      // A KNOWN LEAD RANG AND NOBODY ANSWERED: that is work for today (Ritvars 02.10.2026, "they get
      // recorded for needs action which is today"). Due when they rang, because they have waited since
      // then. One Call back at a time per person. A FINISHED person (Admitted, Not proceeding) gets it too
      // since 14.10.2026 (the owner, B: one rule on every channel, the same as a message's Answer the
      // question); it is listed on their owner's Due although they are finished, and their stage is not touched.
      const p = await db.prepare('SELECT status, owner FROM people WHERE id = ?').get(personId);
      const open = await db.prepare('SELECT COUNT(*) n FROM tasks WHERE person_id = ? AND label = ? AND done_at IS NULL').get(personId, CALL_BACK_STEP);
      if (p && !Number(open.n)) {
        // HIS RULE 21.12.2026 (src/callbackroute.js): to whoever has their open business, a role, with the reason on History
        const to = await callBackOwner(db, personId, { queue: r.queue, callerNum: r.caller_num });
        await db.prepare('INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES (?,?,?,?,?)')
          .run(personId, CALL_BACK_STEP, r.created_at, to.owner, at);
        await logEvent(db, { personId, kind: 'note', direction: 'note', at, origin: AUTOMATIC, actor: 'Intake',
          subject: `Call back for ${to.owner}: ${to.reason}` });
        out.callBack++;
      }
    }
    out.logged++;
  } else if (r.caller_num) {
    // The filter before New Leads (Ritvars 01.10.2026, config.phoneFilter). Explicit and counted. Since 14.10.2026 (one
    // rule on every card) it is the MARK on the number, checked by receive() for every channel (src/phonefilter.js).
    const rule = CONFIG.phoneFilter || {};
    // receive() owns every write: it joins the open item for this number when there is one (the
    // same caller again while staff have not looked yet), otherwise it stores, filtered or not.
    //
    // threadKey is NORMALISED, not the raw number. The same number reaches us written
    // +37129111222, 371 29 111 222 and 29111222 by three different systems, and a raw key
    // makes those three rows for one person to ring back.
    //
    // joinBody is how this call reads as a LATER one. Without it the row grows the same
    // sentence twice with no time on it, and the Inbox cannot say when they last rang.
    //
    // THE CLOCK DOES NOT RESTART: receive() leaves received_at and surface_at alone, because
    // somebody who keeps ringing has been waiting LONGER, not less.
    const got = await receive(db, { channel: 'phone', externalId: r.uniqueid, receivedAt: r.created_at,
      phone: r.caller_num, body: sentence, source: mode === 'live' ? 'provider' : 'simulated',
      threadKey: phoneThread(r.caller_num), joinOpenThread: !historyOnly && Boolean(rule.oneOpenItemPerNumber),
      ...(historyOnly ? { filterWhy: OUTAGE_WHY } : {}),
      joinBody: `Rang again ${toRigaStamp(r.created_at).slice(0, 16)}, ${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}` });
    inboundId = got.id;
    if (got.joined) out.again++; else if (got.filtered) out.filtered++; else out.inbox++;
  } else {    // a withheld number: kept for the call counts, but nobody can ring it back
    out.noNumber++;
  }
  await db.prepare(`INSERT INTO pbx_calls (uniqueid, called_at, queue, caller_num, picked_up,
    operator_name, person_id, inbound_id, inserted_at, duration_sec, talk_sec) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    r.uniqueid, r.created_at, r.queue, r.caller_num, r.picked_up ? 1 : 0, r.operator_name,
    personId, inboundId, at, r.duration_sec ?? null, r.talk_sec ?? null);
  if (events) await callEventsFromPull(db, r, mode, at);
}

// THE LENGTH, FILLED IN LATER (14.10.2026). Calls stored before the length was read have none; the pull, the last-hour
// re-read and the 48-hour sweep see them again, so a length the stored call lacks is written then - only where it is
// still NULL, never over a value. Nothing else about a call already stored changes. A row without a length (the
// pushed call events have none) writes nothing.
async function fillLength(db, had, r) {
  const dur = had.duration_sec == null ? (r.duration_sec ?? null) : null;
  const talk = had.talk_sec == null ? (r.talk_sec ?? null) : null;
  if (dur === null && talk === null) return;
  await db.prepare(`UPDATE pbx_calls SET duration_sec = COALESCE(duration_sec, ?), talk_sec = COALESCE(talk_sec, ?)
    WHERE uniqueid = ?`).run(dur, talk, r.uniqueid);
}

// A call the PULL found becomes call events too (Q6, 04.10.2026), so the pop-up works without
// TeleGroup's push: "answered" for whoever picked up, then "ended". The same call id + event as a
// push, so whichever came first is the one stored; the other is a repeat.
async function callEventsFromPull(db, r, mode, at) {
  const source = mode === 'live' ? 'provider' : 'simulated';
  const rows = [];
  if (r.picked_up) rows.push(['answered', r.operator_name || null]);
  rows.push(['ended', r.operator_name || null]);
  for (const [event, operator] of rows) {
    try {
      await db.prepare(`INSERT INTO call_events (call_id, event, at, queue, caller_num, operator, extension, source, received_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(r.uniqueid, event, r.created_at, r.queue, r.caller_num, operator, null, source, at);
      await knock(db, { event, operator, queue: r.queue, callerNum: r.caller_num });   // a new event only: a repeat never knocks twice
    } catch (err) {
      if (!/UNIQUE|duplicate key|unique constraint/i.test(String(err && err.message))) throw err;
    }
  }
}

// A CALL WITH NO COLLEGE QUEUE IN THE CALL LIST (17.12.2026, config phoneRouting, as src/phoneevent.js directQueue): no
// queue, or a main-line queue, and its extension is a college line = that line's button. Another division's queue never.
// Another division's calls from the call list (his pick 17.12.2026): into division_calls only. Counts per division back.
async function storeOthers(db, others, at) {
  const n = {};
  for (const r of others || []) {
    const ok = await storeDivisionCall(db, { callId: r.uniqueid, division: r.division, queue: r.queue, extension: r.extension, line: r.line,
      callerNum: r.caller_num, calledAt: r.created_at, answered: r.picked_up,
      talkSec: r.talk_sec, endedAt: Number.isFinite(r.duration_sec) ? new Date(Date.parse(r.created_at) + r.duration_sec * 1000).toISOString() : null,
      source: 'pull', at });
    if (ok) n[r.division] = (n[r.division] || 0) + 1;
  }
  return n;
}

export function pbxRouteQueue(call) {
  const r = CONFIG.phoneRouting || {};
  if (call.queue && !(r.mainLineQueues || []).includes(call.queue)) return null;
  const button = (r.extensionButton || {})[String(call.destination_num ?? '').trim()];
  const m = button && (CONFIG.phoneMenu || {})[button];
  return (m && m.queue) || null;
}

// THE OFFICE PC RELAY (HIS PICK 17.12.2026): the phone system's call list cannot be reached from Vercel since 13.11
// (connection timeout), but it can from a PC in Latvia. A scheduled task there reads the list in 15-minute pieces and
// posts the calls to /api/inbound/pbx-relay (src/server.js, its own secret). They are stored exactly as the pull stores
// them; the bookmark moves on, the pull's outage ends, and Calls says when the PC last read it.
export const PBX_RELAY = 'pbx_relay';
export const RELAY_MAX_CALLS = 5000;
const RELAY_FRESH_MINUTES = 30;
export async function relayStart(db, { now = new Date(), backfillFrom = (CONFIG.phoneRouting || {}).divisionBackfillFrom, backfillRun = (CONFIG.phoneRouting || {}).divisionBackfillRun } = {}) {
  const nowMs = now.getTime();
  const get = async (n) => { const r = await db.prepare('SELECT value FROM sync_state WHERE name = ?').get(n); const t = r && Date.parse(r.value); return Number.isFinite(t) ? t : NaN; };
  const mark = await get(PBX_BOOKMARK), down = await get(PBX_DOWN);
  const base = Math.min(...[mark, down].filter(Number.isFinite), nowMs - CATCH_UP_HOURS * 3600000);
  let from = Math.max(nowMs - OUTAGE_MAX_DAYS * 86400000, base - OVERLAP_MINUTES * 60000);
  // the one-off back-fill of the other divisions' calls starts the list from its cursor until it is done
  const bf = await claimBackfill(db, { now, from: backfillFrom, until: Number.isFinite(mark) ? Math.min(mark, nowMs) : nowMs, name: backfillName(backfillRun) });
  if (bf && !bf.done) from = Math.max(nowMs - OUTAGE_MAX_DAYS * 86400000, Math.min(from, bf.cursor));
  return { from: new Date(from).toISOString(), to: now.toISOString(), windowMinutes: WINDOW_MINUTES,
    ...(bf ? { backfill: { from: new Date(bf.from).toISOString(), until: new Date(bf.until).toISOString(), reached: new Date(bf.cursor).toISOString(), done: bf.done } } : {}) };
}

// THE ONE-OFF BACK-FILL (his yes 18.12.2026: the Training Centre and Energy calls from 25.10). config
// phoneRouting.divisionBackfillFrom names the start. The first relay start after it is set claims it ONCE in sync_state
// pbx_backfill (one insert that does nothing if the row is there): from that day up to where the pull's bookmark stood
// (everything before it is already stored for the Academy). While it runs, the relay starts from its cursor, and a posted
// call created before that bookmark is stored ONLY for the other divisions (division_calls): an Academy call there is
// skipped, never a task, never pbx_calls, never the bookmark or the outage. When the cursor reaches the end it is done for good.
export const PBX_BACKFILL = 'pbx_backfill';
// A new run (18.12.2026: the first one missed the call list's own queue names) is config phoneRouting.divisionBackfillRun:
// run N claims its own row pbx_backfill_N, once. Run 1 is the plain name. Nothing is reset by hand.
export function backfillName(run = (CONFIG.phoneRouting || {}).divisionBackfillRun) {
  const n = Number(run);
  return Number.isInteger(n) && n > 1 ? `${PBX_BACKFILL}_${n}` : PBX_BACKFILL;
}
async function readBackfill(db, name = backfillName()) {
  const r = await db.prepare('SELECT value, detail FROM sync_state WHERE name = ?').get(name);
  if (!r) return null;
  let d = {};
  try { d = JSON.parse(r.detail || '{}'); } catch { d = {}; }
  const from = Date.parse(d.from), until = Date.parse(d.until), cursor = Date.parse(r.value);
  if (![from, until, cursor].every(Number.isFinite)) return null;
  return { from, until, cursor, done: Boolean(d.done) || cursor >= until, calls: d.calls || {} };
}
async function claimBackfill(db, { now, from, until, name = backfillName() }) {
  const fromMs = Date.parse(from);
  if (Number.isFinite(fromMs) && fromMs < until) {
    const at = now.toISOString();
    await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES (?,?,?,?) ON CONFLICT (name) DO NOTHING`)
      .run(name, new Date(fromMs).toISOString(), at, JSON.stringify({ from: new Date(fromMs).toISOString(), until: new Date(until).toISOString(), done: false, calls: {}, claimedAt: at }));
  }
  return readBackfill(db, name);
}
export async function relayCalls(db, { calls, from, to, now = new Date(), env = process.env, backfillRun = (CONFIG.phoneRouting || {}).divisionBackfillRun } = {}) {
  const at = now.toISOString();
  const mode = await channelMode(db, 'phone', env);
  if (mode === 'off') return { ok: false, status: 409, error: 'the phone channel is off' };
  if (!Array.isArray(calls)) return { ok: false, status: 400, error: 'calls must be a list' };
  if (calls.length > RELAY_MAX_CALLS) return { ok: false, status: 413, error: `at most ${RELAY_MAX_CALLS} calls at a time` };
  const fromMs = Date.parse(from), toMs = Date.parse(to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs < fromMs || toMs > now.getTime() + 5 * 60000) {
    return { ok: false, status: 400, error: 'from and to must be times, from before to, to not in the future' };
  }
  // the pull's outage ends with the FIRST relay ever. After that the relay owns the bookmark, so a down mark is only the
  // Vercel pull failing behind it: removed, never an outage window (18.12.2026: comparing times raced with a pull that
  // ran during the catch-up and drew a false window).
  const prev = await db.prepare('SELECT ran_at FROM sync_state WHERE name = ?').get(PBX_RELAY);
  const downRow = await db.prepare('SELECT value, ran_at FROM sync_state WHERE name = ?').get(PBX_DOWN);
  const downMs = downRow ? Date.parse(downRow.value) : NaN;
  if (Number.isFinite(downMs)) {
    if (!prev && now.getTime() - downMs >= OUTAGE_MIN_MINUTES * 60000) {
      await saveState(db, PBX_OUTAGE, `${new Date(downMs).toISOString()}|${at}`, { minutes: Math.round((now.getTime() - downMs) / 60000), endedAt: at, endedBy: 'office PC relay' }, at);
    }
    await db.prepare('DELETE FROM sync_state WHERE name = ?').run(PBX_DOWN);
  }
  const outRow = await db.prepare('SELECT value FROM sync_state WHERE name = ?').get(PBX_OUTAGE);
  let outage = null;
  if (outRow && outRow.value) { const [f, t] = String(outRow.value).split('|').map((x) => Date.parse(x)); if (Number.isFinite(f) && Number.isFinite(t)) outage = { from: f, to: t }; }
  const { rows, skipped, destinations, others } = rowsFrom(calls, undefined, { routeQueue: pbxRouteQueue, divisionOf: divisionOfListed });
  const division = await storeOthers(db, others, at);
  const out = { logged: 0, inbox: 0, again: 0, filtered: 0, seen: 0, noNumber: 0, callBack: 0 };
  const bfName = backfillName(backfillRun);
  const bf = await readBackfill(db, bfName);
  const backfilling = Boolean(bf) && !bf.done && fromMs < bf.until;
  let backfillSkipped = 0;
  // who called them last (src/callbackroute.js), before any missed call of this post makes a Call back
  if (mode === 'live') out.outgoingKept = await rememberOutgoing(db, calls);
  for (const r of rows) {
    const t = Date.parse(r.created_at);
    if (backfilling && t < bf.until) { backfillSkipped++; continue; }   // the back-fill is for the other divisions only
    await forgetDivisionCall(db, r.uniqueid);
    await storeCall(db, r, mode, at, out, { historyOnly: Boolean(outage) && t >= outage.from && t < outage.to });
  }
  // his rule 21.12.2026: a connected call of any line, in or out, any length, closes that person's open Call back steps
  if (mode === 'live') out.callBackClosed = await closeCallBacksFromPost(db, calls, { toMs, at });
  if (backfilling) {
    const cursor = Math.max(bf.cursor, Math.min(toMs, bf.until));
    const calls2 = { ...bf.calls };
    for (const [k, v] of Object.entries(division)) calls2[k] = (calls2[k] || 0) + v;
    await db.prepare('UPDATE sync_state SET value = ?, ran_at = ?, detail = ? WHERE name = ?').run(new Date(cursor).toISOString(), at,
      JSON.stringify({ from: new Date(bf.from).toISOString(), until: new Date(bf.until).toISOString(), done: cursor >= bf.until, calls: calls2, ...(cursor >= bf.until ? { doneAt: at } : {}) }), bfName);
  }
  const mark = await db.prepare('SELECT value FROM sync_state WHERE name = ?').get(PBX_BOOKMARK);
  const markMs = mark ? Date.parse(mark.value) : NaN;
  // the bookmark moves forward only, and never on a post that lies wholly inside the back-fill
  if (!(markMs >= toMs) && !(backfilling && toMs <= bf.until)) await saveState(db, PBX_BOOKMARK, new Date(toMs).toISOString(), { by: 'office PC relay' }, at);
  const detail = { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(), fetched: calls.length, kept: rows.length - backfillSkipped, skipped, destinations, division,
    ...(backfilling ? { backfill: { academySkipped: backfillSkipped } } : {}), ...out };
  await saveState(db, PBX_RELAY, at, detail, at);
  return { ok: true, ...detail, next: new Date(Math.max(toMs, Number.isFinite(markMs) ? markMs : 0)).toISOString() };
}
// THE TOKEN HANDOUT (HIS PICK 18.12.2026 "A, Intake hands it"): the call list token lives only in Intake's settings, so the
// office PC asks for it at the start of each run and keeps it in memory for that run only. At most one answer per 10
// minutes, claimed with one conditional write, so two callers never both get it; the row keeps the time, never the value.
export const PBX_RELAY_TOKEN = 'pbx_relay_token';
export const RELAY_TOKEN_EVERY_MINUTES = 10;
export async function relayTokenHandout(db, { now = new Date(), env = process.env } = {}) {
  const token = env.PBX_API_TOKEN;
  if (!token) return { ok: false, status: 503, error: 'the call list token is not configured here' };
  const at = now.toISOString();
  const cutoff = new Date(now.getTime() - RELAY_TOKEN_EVERY_MINUTES * 60000).toISOString();
  const r = await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES (?,?,?,?)
    ON CONFLICT (name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at, detail = excluded.detail
    WHERE sync_state.ran_at <= ?`).run(PBX_RELAY_TOKEN, at, at, JSON.stringify({ handedTo: 'office PC relay' }), cutoff);
  if (!r || !r.changes) return { ok: false, status: 429, error: `one token answer per ${RELAY_TOKEN_EVERY_MINUTES} minutes` };
  return { ok: true, token, at };
}

export async function relayState(db, { now = new Date() } = {}) {
  const r = await db.prepare('SELECT ran_at, detail FROM sync_state WHERE name = ?').get(PBX_RELAY);
  if (!r) return null;
  const at = Date.parse(r.ran_at);
  return { at: r.ran_at, fresh: Number.isFinite(at) && now.getTime() - at <= RELAY_FRESH_MINUTES * 60000 };
}

export async function syncPbx(db, { now = new Date(), minutes = WINDOW_MINUTES,
  env = process.env, fetchImpl = fetch, budgetMs = RUN_BUDGET_MS, clock = () => Date.now() } = {}) {
  const at = now.toISOString();
  const mode = await channelMode(db, 'phone', env);
  if (mode === 'off') return { ok: true, ran: false, channel: 'phone', why: 'the phone channel is off' };

  const nowMs = now.getTime();
  const wait = await db.prepare('SELECT value FROM sync_state WHERE name = ?').get(PBX_BACKOFF);
  if (wait && Date.parse(wait.value) > nowMs) {
    return { ok: true, ran: false, channel: 'phone', mode, backingOff: true, until: wait.value,
      why: 'TeleGroup asked us to slow down; the next pull is after ' + toRigaStamp(new Date(Date.parse(wait.value))).slice(11, 16) };
  }
  const mark = await db.prepare('SELECT value FROM sync_state WHERE name = ?').get(PBX_BOOKMARK);
  const markMs = mark && mark.value ? Date.parse(mark.value) : NaN;
  // an outage still open: reach back to where the last good pull ended, not just CATCH_UP_HOURS
  const downRow = await db.prepare('SELECT value FROM sync_state WHERE name = ?').get(PBX_DOWN);
  const downMs = downRow && downRow.value ? Date.parse(downRow.value) : NaN;
  const earliest = Number.isFinite(downMs)
    ? Math.max(nowMs - OUTAGE_MAX_DAYS * 86400000, Math.min(downMs, nowMs - CATCH_UP_HOURS * 3600000))
    : nowMs - CATCH_UP_HOURS * 3600000;
  // the last outage window: calls from inside it are history only
  const outRow = await db.prepare('SELECT value FROM sync_state WHERE name = ?').get(PBX_OUTAGE);
  let outage = null;
  if (outRow && outRow.value) {
    const [f, t] = String(outRow.value).split('|').map((x) => Date.parse(x));
    if (Number.isFinite(f) && Number.isFinite(t)) outage = { from: f, to: t };
  }
  const inOutage = (r) => Boolean(outage) && Date.parse(r.created_at) >= outage.from && Date.parse(r.created_at) < outage.to;
  let from = Number.isFinite(markMs) ? Math.max(earliest, markMs - OVERLAP_MINUTES * 60000) : earliest;
  const firstFrom = from;

  const startedAt = clock();
  const out = { logged: 0, inbox: 0, again: 0, filtered: 0, seen: 0, noNumber: 0, callBack: 0 };
  const skipped = { notIncoming: 0, otherQueue: 0, unusable: 0, duplicateInBatch: 0 };
  const destinations = {};   // counts per destination the list returned (lib/pbx.js rowsFrom), saved with the run
  const fields = new Set();  // the NAMES of the fields TeleGroup sends (14.10.2026: the call length is wanted, its name is unknown); never a value
  let fetched = 0, kept = 0, pieces = 0, safeUrl = null, reached = from, backedOff = null;

  const lags = [];           // how late each NEW call was found, in minutes after it happened
  // One piece [a, b): fetched, filtered, stored. false = TeleGroup said 429, stop asking this run.
  const readPiece = async (a, b, by) => {
    let got;
    try { got = await fetchCalls({ now: new Date(b), minutes: (b - a) / 60000, env, fetchImpl }); }
    catch (err) {
      if (err && err.status === 429) {
        const until = new Date(nowMs + (err.retryAfterSec ? err.retryAfterSec * 1000 : BACKOFF_MINUTES * 60000)).toISOString();
        await saveState(db, PBX_BACKOFF, until, { status: 429 }, at);
        backedOff = until;
        return false;
      }
      throw err;
    }
    safeUrl = got.safeUrl;
    await recovered();   // the PBX answered: an outage ends here, before any call of this piece is stored
    const { rows, skipped: sk, destinations: ds, others } = rowsFrom(got.calls, undefined, { routeQueue: pbxRouteQueue, divisionOf: divisionOfListed });
    await storeOthers(db, others, at);
    for (const k of Object.keys(skipped)) skipped[k] += sk[k] || 0;
    for (const [d, n] of Object.entries(ds || {})) destinations[d] = (destinations[d] || 0) + n;
    for (const c of got.calls) if (c && typeof c === 'object') for (const k of Object.keys(c)) fields.add(String(k).slice(0, 40));
    fetched += got.calls.length;
    kept += rows.length;
    for (const r of rows) {
      const seenBefore = out.seen;
      await forgetDivisionCall(db, r.uniqueid);   // the Academy's call is the Academy's alone
      await storeCall(db, r, mode, at, out, { historyOnly: inOutage(r) });
      if (out.seen === seenBefore) {
        lags.push({ calledAt: r.created_at, foundAt: at, lagMin: Math.max(0, Math.round((nowMs - Date.parse(r.created_at)) / 60000)), by });
        if (by === 'sweep') out.late = (out.late || 0) + 1;
      }
    }
    return true;
  };

  // The first piece decides whether the PBX can be read at all. A failure (not a 429) notes where the last good pull
  // ended, once, and fails the run as before. A success after an outage turns it into the outage window.
  let firstPieceOk = false;
  const tryPiece = async (a, b, by) => {
    try { return await readPiece(a, b, by); } catch (err) {
      if (!firstPieceOk && !Number.isFinite(downMs)) {
        const lastGood = Number.isFinite(markMs) ? new Date(markMs).toISOString() : new Date(a).toISOString();
        await saveState(db, PBX_DOWN, lastGood, { firstFailureAt: at, error: String((err && err.message) || '').slice(0, 200) }, at);
      }
      throw err;
    }
  };
  const recovered = async () => {
    if (firstPieceOk) return;
    firstPieceOk = true;
    if (!Number.isFinite(downMs)) return;
    if (nowMs - downMs >= OUTAGE_MIN_MINUTES * 60000) {
      outage = { from: downMs, to: nowMs };
      await saveState(db, PBX_OUTAGE, `${new Date(downMs).toISOString()}|${new Date(nowMs).toISOString()}`,
        { minutes: Math.round((nowMs - downMs) / 60000), endedAt: at }, at);
      out.outage = { from: toRigaStamp(new Date(downMs)), to: toRigaStamp(new Date(nowMs)) };
    }
    await db.prepare('DELETE FROM sync_state WHERE name = ?').run(PBX_DOWN);
  };

  while (from < nowMs) {
    if (pieces > 0 && clock() - startedAt > budgetMs) break;
    const to = Math.min(from + minutes * 60000, nowMs);
    if (!(await tryPiece(from, to, 'window'))) break;
    pieces++;
    reached = to;
    // saved after every piece, so a run that dies half way loses nothing
    await saveState(db, PBX_BOOKMARK, new Date(reached).toISOString(),
      { pieces, fetched, kept, skipped, destinations, ...out }, at);
    from = to;
  }

  // THE LAST HOUR, AGAIN, IN ONE REQUEST (14.10.2026, live finding): TeleGroup lists a call only when it ENDS but stamps
  // it with the moment it STARTED, so an answered call longer than the overlap is already behind the bookmark when it
  // appears. Two calls at 11:33 and 11:45 waited for the sweep until 11:53; a 2-minute call at 11:25 was in at 11:27.
  // Every run re-reads the RECENT_MINUTES behind its own window, so a call is in within a minute of hanging up.
  if (!backedOff) {
    const a = Math.max(nowMs - RECENT_MINUTES * 60000, earliest);
    if (firstFrom > a) await readPiece(a, firstFrom, 'recent');   // a 429 sets backedOff inside
  }

  // THE SWEEP: part of the trailing LATE_HOURS, behind this run's own window, for calls TeleGroup listed late
  let swept = 0;
  if (!backedOff) {
    const floor = nowMs - LATE_HOURS * 3600000;
    const cur = await db.prepare('SELECT value FROM sync_state WHERE name = ?').get(PBX_SWEEP);
    let a = cur && Number.isFinite(Date.parse(cur.value)) ? Math.max(floor, Date.parse(cur.value)) : floor;
    for (let i = 0; i < SWEEP_PIECES; i++) {
      if (clock() - startedAt > budgetMs) break;
      if (a >= firstFrom) a = floor;                       // round again
      const b = Math.min(a + minutes * 60000, firstFrom);
      if (b <= a) break;
      if (!(await readPiece(a, b, 'sweep'))) break;
      swept++;
      a = b;
    }
    await saveState(db, PBX_SWEEP, new Date(a).toISOString(), { swept, lateHours: LATE_HOURS }, at);
  }
  if (fields.size) await saveState(db, PBX_FIELDS, [...fields].sort().join(','), { names: fields.size }, at);
  if (lags.length) {
    const was = await db.prepare('SELECT detail FROM sync_state WHERE name = ?').get(PBX_LAG);
    let list = [];
    try { list = (JSON.parse((was && was.detail) || '{}').calls) || []; } catch { list = []; }
    list = [...list, ...lags].slice(-LAG_KEEP);
    await saveState(db, PBX_LAG, String(Math.max(...lags.map((l) => l.lagMin))), { calls: list }, at);
  }

  const caughtUp = reached >= nowMs;
  const result = { ok: true, ran: true, channel: 'phone', mode,
    window: { from: toRigaStamp(new Date(firstFrom)), to: toRigaStamp(new Date(reached)), zone: ZONE,
      minutes: Math.round((reached - firstFrom) / 60000) },
    pieces, swept, caughtUp, fetched, kept, skipped, destinations, ...out, safeUrl,
    ...(lags.length ? { lagMinutes: { found: lags.length, min: Math.min(...lags.map((l) => l.lagMin)), max: Math.max(...lags.map((l) => l.lagMin)) } } : {}),
    ...(backedOff ? { backingOff: true, until: backedOff, why: 'TeleGroup answered 429; waiting before the next pull' } : {}) };
  result.purged = await purgeOld(db, 'pbx_calls', 'called_at', now);
  // 13 months PER LINE, each from its own received_at, so an old call never takes a
  // newer one with it. The line stays and says when its body went: a deletion nobody
  // can see is not auditable.
  result.purgedLines = await purgeLineBodies(db, retentionCutoff(now));
  result.purgedEvents = await purgeOld(db, 'call_events', 'at', now);   // the same 13 months
  result.purgedTcWhatsApp = await purgeOld(db, 'tc_whatsapp_in', 'at', now);   // the Training Centre WhatsApp (patch 165), the same
  return result;
}

// ==================================================================== SIS ===

// Where an SIS status puts a person on the CRM journey. rejected and withdrawn are
// not here on purpose: closing a person needs a reason from a human, so the SIS
// status is written on the timeline and the stage is left alone.
// ONLY A REAL SUBMISSION MOVES THE STAGE (Ritvars, 07.10.2026, Q75 follow-up): the stage reads
// "Submitted application" now, so an account (registered) or a form begun (started) leaves the person
// where they are. "Application form started" is still recorded as a lifecycle fact. Supersedes the
// 29-30.09 rule that started (and a known lead's registered) moved them to the application stage.
// ADMITTED = MATRICULATED (13.11.2026, the admissions team: "admitted appears only at the very last step, matriculation";
// the owner's pick A): the SIS "admitted" (accepted, not yet paid or matriculated) keeps the person in Application, and their
// page shows the SIS word "Admitted (not matriculated)". Only "matriculated" makes a person Admitted.
export const SIS_STAGE = {
  submitted: 'Application',
  admitted: 'Application',
  matriculated: 'Admitted',
};
// the two statuses only a human may turn into a closing: they go on the timeline instead
export const SIS_CLOSING = ['rejected', 'withdrawn'];

// "WE HAVE TO KNOW WHEN THIS HAPPEN" (Ritvars 07.10.2026, popup "Yes, both"): somebody the SIS says only
// registered or started gets a step to call and check whether they finished the form. One open at a
// time, none for a finished person, and none once any of their applications is submitted or further.
export const FORM_CHECK = 'Call: did they finish the application form?';
// Somebody the SIS says only made an account has not begun a form (Ieva 21.10.2026, Brunonas): the owner's pick
// is to ask whether they STARTED it. A person whose form is begun keeps "finish"; the open step follows the SIS.
export const FORM_START = 'Call: did they start the application form?';
const FORM_CHECK_FOR = ['registered', 'started'];
// a record the SIS holds as only an account or a begun form: a draft (11.11.2026, placeSisReference)
export const SIS_DRAFT_ONLY = ['registered', 'started'];
export async function planFormCheck(db, personId, at) {
  const p = await db.prepare('SELECT status, owner, sis_handoff_at FROM people WHERE id = ?').get(personId);
  if (!p) return false;
  // SUBMITTED, SO THE CALL IS ANSWERED (11.11.2026): once any of their applications is submitted or further, an open
  // "did they start / finish the form?" step is done by itself, and History says the SIS answered it
  const all = await db.prepare('SELECT status FROM sis_applicants WHERE person_id = ?').all(personId);
  if (all.some((r) => SIS_STAGE[r.status])) {
    const open = await db.prepare('SELECT id, label FROM tasks WHERE person_id = ? AND label IN (?, ?) AND done_at IS NULL').all(personId, FORM_CHECK, FORM_START);
    for (const t of open) {
      await db.prepare('UPDATE tasks SET done_at = ?, outcome = ? WHERE id = ?').run(at, 'The SIS says the form is submitted', t.id);
      await logEvent(db, { personId, kind: 'task', direction: 'note', at, origin: AUTOMATIC, actor: 'SIS',
        subject: `Done: ${t.label}`, body: 'The SIS says the form is submitted.' });
    }
  }
  if ((CONFIG.terminalStages || []).includes(p.status)) return false;
  // Admissions answered "With the SIS" (21.10.2026): the SIS has them, so no call step comes back after that
  if (p.sis_handoff_at) return false;
  const rows = await db.prepare('SELECT status FROM sis_applicants WHERE person_id = ?').all(personId);
  if (!rows.length || rows.some((r) => SIS_STAGE[r.status]) || !rows.some((r) => FORM_CHECK_FOR.includes(r.status))) return false;
  const label = rows.some((r) => r.status === 'started') ? FORM_CHECK : FORM_START;
  const open = await db.prepare('SELECT id, label FROM tasks WHERE person_id = ? AND label IN (?, ?) AND done_at IS NULL ORDER BY id').all(personId, FORM_CHECK, FORM_START);
  if (open.length) {
    // one open at a time; its words follow what the SIS says now (an account only, or a form begun)
    if (open[0].label !== label) await db.prepare('UPDATE tasks SET label = ? WHERE id = ?').run(label, open[0].id);
    return false;
  }
  await db.prepare('INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES (?,?,?,?,?)')
    .run(personId, label, at, p.owner || 'Admissions', at);
  return true;
}

const STAGE_ORDER = () => CONFIG.stageOrder || ['New', 'Contacted', 'Follow-up', 'Application', 'Admitted'];

// admittedAt is the SIS's own admission date (src/sisdates.js), never the time of the run (Ritvars,
// 06.10.2026). When the SIS does not date it, the stage still moves and admitted_at stays empty: Home
// shows that person as "no admission date" rather than in the year the pull happened to run.
// SIS WINS (his decision 07.12.2026, "have to match!", popup "SIS wins"): when the SIS says admitted or matriculated,
// Intake follows even out of Not proceeding (`overClosed`), with the History line saying so. This replaces the 11.11.2026
// rule that the pull never moves Not proceeding. Otherwise forward only, as before.
async function advanceTo(db, personId, target, at, why, admittedAt = null, { overClosed = false, submitted = false } = {}) {
  const person = await db.prepare('SELECT status, closed_reason, owner FROM people WHERE id = ?').get(personId);
  if (!person || !target) return null;
  const order = STAGE_ORDER();
  const from = order.indexOf(person.status);
  const to = order.indexOf(target);
  // THE DRAFT COME-BACK (his pick 10.12.2026 "Build the come-back first"): a person closed with exactly DRAFT_ONLY_REASON
  // reopens by itself once their SIS record is submitted or further. Any other closing keeps the 07.12 rule.
  const draftBack = person.status === 'Not proceeding' && submitted && person.closed_reason === DRAFT_ONLY_REASON;
  const reopen = person.status === 'Not proceeding' && (overClosed || draftBack);
  if (to < 0 || (person.status === 'Not proceeding' && !reopen) || (!reopen && from >= 0 && to <= from)) return null;
  await db.prepare('UPDATE people SET status = ? WHERE id = ?').run(target, personId);
  if (reopen) {
    await db.prepare('UPDATE people SET closed_tag = NULL WHERE id = ?').run(personId);
    why += '; the SIS wins over Not proceeding';
  }
  if (draftBack) {
    await db.prepare('UPDATE people SET closed_reason = NULL, closed_note = NULL WHERE id = ?').run(personId);
    why += '; they submitted after being set aside as only a draft';
  }
  if (target === 'Admitted' && admittedAt) {
    await db.prepare('UPDATE people SET admitted_at = COALESCE(admitted_at, ?) WHERE id = ?').run(admittedAt, personId);
  }
  const dated = target === 'Admitted' ? (admittedAt ? `; admission date from the SIS: ${localDate(admittedAt)}`
    : '; the SIS gives no admission date') : '';
  await logEvent(db, { personId, kind: 'status', direction: 'note', at, origin: AUTOMATIC, actor: 'SIS',
    subject: `Status: ${person.status} -> ${target}`, body: why + dated,
    field: 'status', oldValue: person.status, newValue: target });
  // 07.12.2026: finished means finished, also when the SIS finishes them (the hand path does this in server.js)
  await closeOnFinish(db, personId, target, { by: 'SIS', at });
  if (draftBack) await openFollowUp(db, personId, person.owner, at);
  return { from: person.status, to: target, draftBack };
}

// Set aside as only a draft (his pick 10.12.2026): the closed_reason the come-back looks for, exactly.
export const DRAFT_ONLY_REASON = 'Only a draft in the SIS';
// The usual step Admissions sets on a person they work on: one open Follow up, due the day it opens, never a second one.
async function openFollowUp(db, personId, owner, at) {
  const open = await db.prepare("SELECT id FROM tasks WHERE person_id = ? AND done_at IS NULL AND label = 'Follow up'").get(personId);
  if (open) return false;
  const due = localDate(at) + 'T09:00:00.000Z';
  await db.prepare('INSERT INTO tasks (person_id, label, due_at, owner, created_at) VALUES (?,?,?,?,?)')
    .run(personId, 'Follow up', due, owner || 'Admissions', at);
  await logEvent(db, { personId, kind: 'task', direction: 'note', at, origin: AUTOMATIC, actor: 'SIS',
    subject: 'Next step: Follow up', body: `due ${localDate(at)}, ${owner || 'Admissions'} - they submitted in the SIS` });
  return true;
}

// SIS WINS, the other two halves (his decision 07.12.2026):
//   - the PROGRAMME: once the SIS holds an application (submitted or further), its programme is the person's. The
//     furthest application decides; between two equal ones, the one changed last. History says so.
//   - WITHDRAWN: a person whose every SIS application is withdrawn (none submitted, admitted or matriculated) is Not
//     proceeding with the reason "Withdrew application", and their open steps close. A person already finished stays.
// Rejected is still only a line on the timeline: closing on a rejection keeps needing a person (not part of his pick).
export const SIS_WINS_OVER_CLOSED = ['admitted', 'matriculated'];
export const WITHDREW = 'Withdrew application';
const SIS_RANK = ['submitted', 'admitted', 'matriculated'];
async function sisProgramme(db, personId, rows, at) {
  const apps = rows.filter((r) => SIS_RANK.includes(r.status) && r.programme_code && !unknownProgramme(r.programme_code))
    .sort((a, b) => SIS_RANK.indexOf(b.status) - SIS_RANK.indexOf(a.status) || String(b.changed_at || '').localeCompare(String(a.changed_at || '')));
  if (!apps.length) return false;
  const want = apps[0].programme_code;
  const p = await db.prepare('SELECT programme FROM people WHERE id = ?').get(personId);
  if (!p || p.programme === want) return false;
  await db.prepare('UPDATE people SET programme = ? WHERE id = ?').run(want, personId);
  await logEvent(db, { personId, kind: 'edit', direction: 'note', at, origin: AUTOMATIC, actor: 'SIS',
    subject: `Programme: ${p.programme || '(empty)'} -> ${want}`, body: `the programme of their ${apps[0].status} SIS application`,
    field: 'programme', oldValue: p.programme || null, newValue: want });
  return true;
}
async function sisWithdrawn(db, personId, rows, at) {
  const apps = rows.filter((r) => r.application_id);
  if (!apps.length || !apps.some((r) => r.status === 'withdrawn') || apps.some((r) => SIS_RANK.includes(r.status))) return false;
  const p = await db.prepare('SELECT status FROM people WHERE id = ?').get(personId);
  if (!p || (CONFIG.terminalStages || ['Admitted', 'Not proceeding']).includes(p.status)) return false;
  const closed = (CONFIG.stageRoles || {}).closed || 'Not proceeding';
  await db.prepare('UPDATE people SET status = ?, closed_reason = ?, closed_tag = NULL WHERE id = ?').run(closed, WITHDREW, personId);
  await logEvent(db, { personId, kind: 'status', direction: 'note', at, origin: AUTOMATIC, actor: 'SIS',
    subject: `Status: ${p.status} -> ${closed} (${WITHDREW})`, body: 'from the SIS: ' + apps.map(sisSentence).join('; '),
    field: 'status', oldValue: p.status, newValue: closed });
  await closeOnFinish(db, personId, closed, { by: 'SIS', at });
  return true;
}

// IEVA WINS (his pick 10.12.2026): an OLD matriculation = one the SIS dates (its own admission date, else the submit date;
// never a hand-typed record's date, src/sisdates.js) in a calendar year (Riga) TWO OR MORE years before the year of `at`
// (audit 10.12.2026: "the year before" made every 2026 matriculation old on 01.01.2027; two back = clearly old, so a
// student from this or last year's intake always follows the SIS).
export function oldMatriculation(r, at) {
  if (!r || r.status !== 'matriculated') return false;
  const d = sisAdmissionDate([r]);
  return Boolean(d) && Number(localDate(d).slice(0, 4)) <= Number(localDate(at).slice(0, 4)) - 2;
}
// A STAGE SET BY HAND (audit 10.12.2026): only events that CHANGED the stage count (field 'status', old != new), so With
// the SIS, Sent to agent, Undo and other status notes never decide it. Intake's own forward moves after it (a Done step,
// our reply: actor Intake) follow somebody's work and are skipped; the latest remaining stage change decides - a member of
// staff = by hand, the SIS or the machine = not.
const MACHINE_ACTORS = ['SIS', 'machine', 'system'];
export async function stageSetByHand(db, personId) {
  const e = await db.prepare(`SELECT actor, origin FROM events WHERE person_id = ? AND field = 'status'
    AND new_value IS NOT NULL AND (old_value IS NULL OR old_value <> new_value) AND COALESCE(actor, '') <> 'Intake'
    ORDER BY occurred_at DESC, id DESC`).get(personId);
  return Boolean(e && e.origin === MANUAL && e.actor && !MACHINE_ACTORS.includes(e.actor));
}

const fullName = (r) => [r.given_name, r.family_name].filter(Boolean).join(' ') || null;

function sisSentence(r) {
  if (!r.application_id) return 'SIS: registered, no application yet';
  return `SIS: ${r.programme_code ? intakeProgramme(r.programme_code) + ' ' : ''}application ${r.status}`;
}

// Links every row of one SIS person to a CRM person and plays their statuses onto
// the journey. `announce` says whether the link itself is new.
async function applyToPerson(db, reference, personId, at, stats) {
  const rows = await db.prepare('SELECT * FROM sis_applicants WHERE reference = ? ORDER BY application_id').all(reference);
  const newLink = rows.some((r) => !r.person_id);
  await db.prepare('UPDATE sis_applicants SET person_id = ? WHERE reference = ?').run(personId, reference);
  if (newLink) {
    await logEvent(db, { personId, kind: 'channel', channel: 'sis', direction: 'in', at, origin: AUTOMATIC,
      actor: 'SIS', subject: 'Linked to the SIS applicant record', body: rows.map(sisSentence).join('; ') });
    stats.linked++;
  }
  // the furthest stage any of their applications reaches. A person the SIS itself created stays at
  // New while the SIS only says registered (Ritvars, 30.09.2026); a known lead keeps the 29.09 path.
  const order = STAGE_ORDER();
  const who = await db.prepare('SELECT first_channel FROM people WHERE id = ?').get(personId);
  // IEVA WINS (his pick 10.12.2026, Andrey Kinal): a matriculation the SIS dates before this intake year never moves a stage
  // staff set by hand (a former student coming back). It still links, dates and shows on the timeline.
  const byHand = await stageSetByHand(db, personId);
  const counts = (r) => !(byHand && oldMatriculation(r, at));
  let target = null;
  for (const r of rows) {
    if (r.status === 'registered' && who && who.first_channel === 'sis') continue;
    if (!counts(r)) continue;
    const t = SIS_STAGE[r.status];
    if (t && (target === null || order.indexOf(t) > order.indexOf(target))) target = t;
  }
  const admittedAt = target === 'Admitted' ? sisAdmissionDate(rows.filter(counts)) : null;
  const overClosed = rows.some((r) => counts(r) && SIS_WINS_OVER_CLOSED.includes(r.status));
  const submitted = rows.some((r) => counts(r) && SIS_RANK.includes(r.status));
  const moved = await advanceTo(db, personId, target, at, 'from the SIS: ' + rows.map(sisSentence).join('; '), admittedAt, { overClosed, submitted });
  if (moved) stats.moved++;
  if (await sisProgramme(db, personId, rows, at)) stats.programme = (stats.programme || 0) + 1;
  if (await sisWithdrawn(db, personId, rows, at)) stats.withdrawn = (stats.withdrawn || 0) + 1;
  if (moved && target === 'Admitted' && !admittedAt) stats.undated = (stats.undated || 0) + 1;
  // The lifecycle facts ("Application form started", "Matriculated") each row states, dated and
  // written once (src/lifecycle.js holds the PROVISIONAL mapping; docs/LIFECYCLE.md). Facts, not stages.
  for (const r of rows) stats.facts += await recordSisLifecycle(db, personId, r, { now: new Date(at) });
  if (await planFormCheck(db, personId, at)) stats.formCheck = (stats.formCheck || 0) + 1;
  const pre = await closePreApplication(db, personId, rows.filter(counts), at);
  if (pre) stats.preClosed = (stats.preClosed || 0) + pre;
}

// THEY APPLIED, SO THE CHASE IS DONE (his pick F1, 17.12.2026, the overdue audit: a person the SIS says submitted kept
// "Call and establish interest" and two "Follow up" open for weeks). Once any application is submitted or further, the
// open pre-application steps made BEFORE the submission close as of it, one History line by Intake each, with Undo. A step
// made after the submission (a Follow up staff set on purpose, the draft come-back's) stays.
export const PRE_APPLICATION_STEPS = ['Follow up', 'Call and establish interest', 'First call', 'Send the SIS application link', 'Remind them to apply in SIS'];
export async function closePreApplication(db, personId, rows, at) {
  const sub = rows.filter((r) => SIS_RANK.includes(r.status)).map((r) => r.submitted_at || r.changed_at).filter(Boolean).sort()[0];
  if (!sub) return 0;
  return closeSteps(db, personId, { labels: PRE_APPLICATION_STEPS, before: sub, how: 'The SIS says they applied', at });
}

// APPLICATION-FIRST (CRM TEST CASE, SAID + decided by Ritvars 30.09.2026, docs/BACKLOG.md).
// Somebody whose first appearance anywhere is apply.novikontas.org is not a lead waiting in New
// Leads: the SIS already knows they applied. So when nobody in people AND nothing waiting in New
// Leads shares their email or the last 8 digits of their phone, the SIS creates the person:
//   submitted or later -> the submitted-application stage (07.10.2026: a form only started stays at the first stage, its "Application form started" fact dated as the SIS dates it)
//   registered or started -> the first stage; registered has no fact until the SIS says started
// New Leads gets a DONE item, confirmed by the SIS, so the funnel counts them from the top.
// Somebody who called or wrote and is still waiting to be confirmed is NOT application-first: that
// item is a human's to confirm, and a second record for one person is exactly what this avoids.
const PHONE_TAIL = 8;

async function waitingFor(db, { email, phone }) {
  const e = normEmail(email);
  const ph = normPhone(phone);
  if (!e && ph.length <= 5) return false;
  const items = await db.prepare("SELECT contact_email, contact_phone FROM inbound WHERE state = 'new'").all();
  return items.some((i) => (e && normEmail(i.contact_email) === e)
    || (ph.length > 5 && normPhone(i.contact_phone).endsWith(ph.slice(-PHONE_TAIL))));
}

async function createFromSis(db, reference, rows, at, mode, stats) {
  const order = STAGE_ORDER();
  let stage = CONFIG.stageRoles.first;
  let lead = rows[0];
  for (const r of rows) {
    const t = r.status === 'registered' ? null : SIS_STAGE[r.status];
    if (t && order.indexOf(t) > order.indexOf(stage)) { stage = t; lead = r; }
  }
  const latest = rows[0];
  // NO DATE, NO PERSON (Ritvars, 06.10.2026: "have to be sure, which one to not make a recycle bin").
  // An admitted or matriculated record the SIS does not date stays in sis_applicants, counted as
  // undated in the run's detail; nothing else is written, so a later record with a date still can.
  const admittedAt = stage === CONFIG.stageRoles.admitted ? sisAdmissionDate(rows) : null;
  // A record staff typed into the SIS by hand (13.11.2026, sisdates.js handTyped) is a real student with no admission date:
  // the person is made, undated, so the admissions team sees them under "without a date" and adds the real one
  if (stage === CONFIG.stageRoles.admitted && !admittedAt && !rows.some(handTyped)) { stats.undated = (stats.undated || 0) + 1; return null; }
  // The door is claimed first: the unique (channel, external_id) index makes a second run, or the
  // webhook racing the daily pull, a repeat rather than a second person.
  const item = await receive(db, { channel: 'sis', externalId: 'sis:' + reference, receivedAt: at,
    name: fullName(latest), email: latest.email, phone: latest.phone,
    body: rows.map(sisSentence).join('; '), source: mode === 'live' ? 'provider' : 'simulated' });
  if (item.duplicate) return null;

  // Arrival is the SIS's own date, never the run's: the earliest the SIS shows them, and never after
  // their admission (a student the SIS loaded in 2026 but admitted in 2015 arrived by 2015).
  const firstSeen = [...rows.map((r) => r.registered_at || r.changed_at), admittedAt]
    .filter((v) => v && !Number.isNaN(Date.parse(v))).map((v) => new Date(v).toISOString()).sort()[0] || at;
  const id = newPersonId();
  await db.prepare(`INSERT INTO people (id, name, email, phone, programme, status, owner, source_channel,
    created_at, last_contact_at, admitted_at, qualification, first_channel) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, fullName(latest) || 'Unknown contact', latest.email, latest.phone, intakeProgramme(lead.programme_code), stage,
    ownerFor('lead'), 'sis', firstSeen, latest.changed_at, admittedAt,
    'lead', 'sis');
  await logEvent(db, { personId: id, kind: 'create', channel: 'sis', direction: 'in', at, origin: AUTOMATIC,
    actor: 'SIS', subject: 'Created from the SIS', body: rows.map(sisSentence).join('; ') });
  await confirmedBySystem(db, item.id, { personId: id, by: 'SIS', at });
  await db.prepare('UPDATE sis_applicants SET person_id = ?, inbound_id = ? WHERE reference = ?').run(id, item.id, reference);
  // What the SIS said about them is known, the provider's word, so the person page never lists the
  // email, phone or programme it was sent as "still to find out" (APPLICATIONS lane, 01.10.2026).
  const told = [['email', latest.email], ['phone', latest.phone], ['interest', intakeProgramme(lead.programme_code)]];
  for (const [field, value] of told) {
    if (!value) continue;
    await db.prepare(`INSERT INTO field_values (person_id, inbound_id, field, value, provenance, recorded_at,
      recorded_by) VALUES (?,?,?,?,'provider',?,'SIS')`).run(id, item.id, field, value, at);
  }
  for (const r of rows) stats.facts += await recordSisLifecycle(db, id, r, { now: new Date(at) });
  stats.created++;
  // a person the SIS makes whose every application is already withdrawn is Not proceeding at once (15.12.2026)
  if (await sisWithdrawn(db, id, rows, at)) stats.withdrawn = (stats.withdrawn || 0) + 1;
  if (await planFormCheck(db, id, at)) stats.formCheck = (stats.formCheck || 0) + 1;
  return id;
}

// One SIS person: link them to the person they already are, create them when they are
// application-first, or raise them in New Leads for a human. The daily pull calls this for every
// reference it touched or still has open.
// The same email AND the same phone point to one person, and only to them: the id, else null.
async function sureMatch(db, r) {
  if (!r || !r.email || !r.phone) return null;
  const byEmail = await onePersonFor(db, { email: r.email });
  const byPhone = await onePersonFor(db, { phone: r.phone });
  return byEmail && byPhone && byEmail.id === byPhone.id ? byEmail.id : null;
}

export async function placeSisReference(db, reference, { at, mode, stats }) {
  const rows = await db.prepare('SELECT * FROM sis_applicants WHERE reference = ? ORDER BY changed_at DESC')
    .all(reference);
  if (!rows.length) return;
  const linked = rows.find((r) => r.person_id);
  let personId = linked ? linked.person_id : null;
  const inboundId = rows.map((r) => r.inbound_id).find(Boolean) || null;
  if (!personId && inboundId) {
    // a person confirmed the Inbox item: that decision is the link
    const item = await db.prepare('SELECT state, person_id FROM inbound WHERE id = ?').get(inboundId);
    if (item && item.state === 'qualified' && item.person_id) personId = item.person_id;
    // archived: a human said no to a NEW person. A SURE match (15.12.2026, MASTER's B: the same email AND the same phone,
    // one person) is still them, so it links; anything less stays as the human left it
    if (item && item.state !== 'new' && !personId) {
      const sure = await sureMatch(db, rows[0]);
      if (!sure) return;
      personId = sure;
    }
  }
  const latest = rows[0];
  if (!personId) personId = await onePerson(db, { email: latest.email, phone: latest.phone });
  if (personId) { await applyToPerson(db, reference, personId, at, stats); return; }
  if (inboundId) return;                                     // already waiting for a human
  // ONLY A DRAFT, NOBODY WE KNOW (the owner 11.11.2026, "Stay, counted"; Admissions: drafts are in the SIS and get in the
  // way until they really become a lead): an SIS record that is only 'registered' or 'started' makes no person, no Inbox
  // item and no call step. It waits in sis_applicants; every run tries it again (syncSis), so it becomes a person when
  // the SIS says submitted or later, and it links to them when they reach us another way first. Nobody already in
  // Intake is touched: a known person is updated above, as before.
  if (rows.every((r) => SIS_DRAFT_ONLY.includes(r.status))) { stats.draftsWaiting = (stats.draftsWaiting || 0) + 1; return; }
  if (!(await waitingFor(db, latest))) {
    await createFromSis(db, reference, rows, at, mode, stats);
    return;
  }
  const item = await receive(db, { channel: 'sis', externalId: 'sis:' + reference, receivedAt: at,
    name: fullName(latest), email: latest.email, phone: latest.phone,
    body: rows.map(sisSentence).join('; '), source: mode === 'live' ? 'provider' : 'simulated' });
  await db.prepare('UPDATE sis_applicants SET inbound_id = ? WHERE reference = ?').run(item.id, reference);
  if (!item.duplicate) stats.inbox++;
}

// UNDO A DUPLICATE THE SIS MADE (decided by Ritvars 30.09.2026: the merge button). The SIS creates a
// person only when nobody shares their email or phone, so a twin appears only when somebody we
// already had used another email and phone. "Same person as..." folds the SIS-created record into
// the real one: every row that points at it moves there, her own values stay (an empty one is
// filled), the SIS stage moves her on, forwards only, and the extra record goes. One transaction.
const PERSON_TABLES = ['events', 'tasks', 'documents', 'registrations', 'sim_events', 'inbound', 'field_values',
  'consents', 'pbx_calls', 'sis_applicants'];

export async function mergeSisDuplicate(db, sourceId, targetId, { by, now = new Date() } = {}) {
  if (!by) return { ok: false, error: 'who is merging this?' };
  if (!sourceId || !targetId || sourceId === targetId) return { ok: false, error: 'pick another person' };
  const source = await db.prepare('SELECT * FROM people WHERE id = ?').get(sourceId);
  const target = await db.prepare('SELECT * FROM people WHERE id = ?').get(targetId);
  if (!source || !target) return { ok: false, error: 'not found' };
  // patch 192 (his pick 27.11.2026 "Yes, patch 192"): any person, not only one the SIS created. The case: a website form
  // made into a lead as "noreply@tilda.ws" while the same enquirer was already a lead under their own name. The kept
  // person's own name, email, phone and programme stay; only their EMPTY ones are filled from the duplicate.
  const at = now.toISOString();
  return db.transaction(async (tx) => {
    for (const t of PERSON_TABLES) await tx.prepare(`UPDATE ${t} SET person_id = ? WHERE person_id = ?`).run(targetId, sourceId);
    for (const f of await tx.prepare('SELECT * FROM lifecycle_events WHERE person_id = ?').all(sourceId)) {
      await tx.prepare(`INSERT INTO lifecycle_events (person_id, fact, source, source_ref, occurred_at, recorded_at)
        VALUES (?,?,?,?,?,?) ON CONFLICT (person_id, fact, source, source_ref) DO NOTHING`)
        .run(targetId, f.fact, f.source, f.source_ref, f.occurred_at, f.recorded_at);
    }
    await tx.prepare('DELETE FROM lifecycle_events WHERE person_id = ?').run(sourceId);
    await tx.prepare(`UPDATE people SET email = COALESCE(email, ?), phone = COALESCE(phone, ?),
      programme = COALESCE(programme, ?) WHERE id = ?`).run(source.email, source.phone, source.programme, targetId);
    await tx.prepare('DELETE FROM people WHERE id = ?').run(sourceId);
    await logEvent(tx, { personId: targetId, kind: 'note', direction: 'note', at, origin: MANUAL, actor: by,
      subject: `Merged: ${source.name}${source.first_channel === 'sis' ? ' (created by the SIS)' : ''} is this person`,
      body: [source.email, source.phone].filter(Boolean).join(', ') });
    const stats = { linked: 0, moved: 0, facts: 0 };
    const refs = await tx.prepare('SELECT DISTINCT reference FROM sis_applicants WHERE person_id = ?').all(targetId);
    for (const { reference } of refs) await applyToPerson(tx, reference, targetId, at, stats);
    return { ok: true, personId: targetId, moved: stats.moved };
  });
}

// GMAIL -> NEW LEADS (30.09.2026). runPoll fetched and shaped the messages and handed
// them back to nobody, so the mailbox was read and the queue never saw a thing. Each
// message goes through the gmail adapter and receive(), the same door every channel
// uses, which is what gives it the dedupe, the ageing rule and the junk filter.
//
// THE SAME WEBSITE FORM TWICE (patch 190): Tilda posts a submission to the website webhook AND emails it to edu@. The
// email is a copy when the webhook card has Tilda's Request ID (posted as tranid, kept as external id "tilda-<id>"), or
// the same email or phone (last 8 digits) arrived on the website channel within 15 minutes either side.
export const TILDA_COPY_WHY = 'Copy of a website form';
export async function websiteCopyOf(db, { requestId, email, phone, at }) {
  if (requestId && await db.prepare(`SELECT id FROM inbound WHERE channel = 'website' AND external_id = ?`).get('tilda-' + requestId)) return true;
  const t = Date.parse(at);
  if (Number.isNaN(t)) return false;
  const from = new Date(t - 15 * 60000).toISOString(), to = new Date(t + 15 * 60000).toISOString();
  const rows = await db.prepare(`SELECT contact_email, contact_phone FROM inbound WHERE channel = 'website'
    AND received_at >= ? AND received_at <= ?`).all(from, to);
  const e = normEmail(email), ph = normPhone(phone).slice(-8);
  return rows.some((r) => (e && normEmail(r.contact_email) === e) || (ph.length === 8 && normPhone(r.contact_phone).endsWith(ph)));
}

// THE TILDA CARDS ALREADY WAITING (patch 190, one-off, admins only). GET = PREVIEW: the card numbers, nothing changes.
// POST {"apply": true}: each waiting card from Tilda's address is read again from edu@; when its HTML gives the form's
// fields, the form becomes a new card (or a copy set aside, or a line on a known person's History, as any new one), and
// the old notification card is set aside with a note naming the new card. Nothing is deleted; Bring back works.
export const TILDA_REREAD_NOTE = 'Read again as a website form (patch 190)';
export async function rereadTildaCards(db, { apply = false, by, now = new Date(), env = process.env, fetchImpl = fetch } = {}) {
  if (apply && !by) return { error: 'who is applying this?' };
  const rows = await db.prepare(`SELECT id, external_id, received_at FROM inbound WHERE channel = 'gmail' AND state = 'new'
    AND LOWER(COALESCE(contact_email, '')) LIKE '%@tilda.%' ORDER BY id`).all();
  const cards = rows.map((r) => ({ id: Number(r.id), received: r.received_at }));
  // patch 191 (his pick 27.11.2026 "Intake pulls it"): a Tilda card a person already made into a lead before 190 left a
  // person CALLED and addressed "noreply@tilda.ws". Their email is read again too, and the form's name, email and phone
  // go onto that person (each change a History line by Intake), only where the person still holds Tilda's address or
  // nothing. When the form's email or phone already belongs to SOMEBODY ELSE, nothing changes: two people are a person's
  // call (Merge on the person page).
  const leadRows = await db.prepare(`SELECT i.id, i.external_id, i.received_at, i.person_id FROM inbound i
    JOIN people p ON p.id = i.person_id WHERE i.channel = 'gmail' AND LOWER(COALESCE(i.contact_email, '')) LIKE '%@tilda.%'
    AND (LOWER(COALESCE(p.email, '')) LIKE '%@tilda.%' OR LOWER(COALESCE(p.name, '')) LIKE '%@tilda.%') ORDER BY i.id`).all();
  const leads = leadRows.map((r) => ({ card: Number(r.id), person: r.person_id, received: r.received_at }));
  if (!apply) return { applied: false, waiting: cards.length, cards, leads };
  const at = now.toISOString();
  const refreshToken = await loadGmailRefreshToken(db, env);
  for (const l of leads) {
    const row = leadRows.find((r) => Number(r.id) === l.card);
    const got = await getShaped({ env, now, fetchImpl, refreshToken, id: row.external_id });
    if (!got.ok || !got.shaped) { l.outcome = 'not read'; l.why = got.why || 'no message'; continue; }
    if (!got.shaped.tilda || !got.shaped.tilda.fields.length) { l.outcome = 'stays'; l.why = 'no form fields in the email'; continue; }
    const it = toIntake(adapt('gmail', got.shaped));
    const other = await onePersonFor(db, { email: it.email, phone: it.phone });
    if (other && other.id !== l.person) { l.outcome = 'stays'; l.why = 'the form\'s email or phone is already person ' + other.id; continue; }
    const p = await db.prepare('SELECT name, email, phone FROM people WHERE id = ?').get(l.person);
    const tildaish = (v) => !v || /@tilda\./i.test(String(v));
    const patch = {};
    if (it.name && tildaish(p.name)) patch.name = it.name;
    if (it.email && tildaish(p.email)) patch.email = it.email;
    if (it.phone && !p.phone) patch.phone = it.phone;
    const done = await applyEdit(db, l.person, patch, 'Intake', at);
    if (done.error) { l.outcome = 'stays'; l.why = done.error; continue; }
    await logEvent(db, { personId: l.person, kind: 'note', direction: 'note', at, actor: 'Intake', origin: AUTOMATIC,
      subject: 'Website form read again (patch 191)', body: it.body || null });
    l.outcome = 'person fixed'; l.changed = done.changes.map((c) => c.field);
  }
  for (const c of cards) {
    const row = rows.find((r) => Number(r.id) === c.id);
    const got = await getShaped({ env, now, fetchImpl, refreshToken, id: row.external_id });
    if (!got.ok || !got.shaped) { c.outcome = 'not read'; c.why = got.why || 'no message'; continue; }
    const shaped = got.shaped;
    if (!shaped.tilda || !shaped.tilda.fields.length) { c.outcome = 'stays'; c.why = 'no form fields in the email'; continue; }
    const it = toIntake(adapt('gmail', { ...shaped, id: shaped.id + ':form' }));
    const copy = await websiteCopyOf(db, { requestId: shaped.tilda.requestId, email: it.email, phone: it.phone, at: it.receivedAt });
    const r = await receive(db, { ...it, source: 'provider', ...(copy ? { filterWhy: TILDA_COPY_WHY, studyRule: false } : { noFilter: true }),
      attachTo: await activePersonFor(db, { email: it.email, phone: it.phone }), joinOpenSender: true });
    await setAsideByMachine(db, c.id, { note: `${TILDA_REREAD_NOTE}: card ${r.id || '-'}`, by, at });
    c.outcome = copy ? 'copy of a website form' : r.attached ? 'on a known person' : 'new card';
    c.newCard = r.id || null;
  }
  return { applied: true, waiting: cards.length, cards, leads };
}

// A second run over the same window adds nothing: Gmail's own message id is the
// external id, receive() knows it already, and the unique index holds underneath.
export async function syncGmail(db, { now = new Date(), env = process.env, fetchImpl = fetch,
  minutes = undefined, max = 25 } = {}) {
  const at = now.toISOString();
  const mode = await channelMode(db, 'gmail', env);
  if (mode === 'off') return { ok: true, ran: false, channel: 'gmail', why: 'the email channel is off' };

  // The bookmark is the time of the last GOOD run; the next run asks from there, with ten minutes
  // of overlap (a repeat is free: receive() knows the message id). The first run asks for 26 hours.
  const state = await db.prepare("SELECT value FROM sync_state WHERE name = 'gmail'").get();
  const last = state && state.value && !Number.isNaN(Date.parse(state.value)) ? state.value : null;
  const since = minutes ? null
    : new Date((last ? Date.parse(last) - 10 * 60000 : now.getTime() - 26 * 3600000)).toISOString();
  const refreshToken = await loadGmailRefreshToken(db, env);     // option B, when connected
  // Q91: a labelled message we already hold is not fetched again; the pull only needs to know it is held.
  const held = async (ids) => {
    const have = new Set();
    for (const id of ids) if (await heldGmail(db, id)) have.add(id);
    return have;
  };
  const got = await gmailPoll({ env, now, fetchImpl, max, since, refreshToken, held, ...(minutes ? { minutes } : {}) });
  // A run where some messages could not be fetched (got.failed) still files the ones that came, and
  // then keeps the old bookmark and reports not ok, so the rest are asked for again (M7, 07.10.2026).
  const partial = !got.ok && got.failed > 0 && Array.isArray(got.items);
  if (!got.ok && !partial) {
    await saveState(db, 'gmail', last, { ok: false, why: got.why }, at);
    return { ok: false, ran: got.ran, channel: 'gmail', mode, why: got.why, waitingOn: got.waitingOn || null };
  }

  const out = { fetched: got.messages, inbox: 0, repeat: 0, filtered: 0, unusable: 0 };
  for (const shaped of got.items || []) {
    let ev;
    try { ev = adapt('gmail', shaped); } catch { out.unusable++; continue; }
    const it = toIntake(ev);
    // Q74 (07.10.2026): a known person's email goes on their history (rule 1); the same sender again
    // joins their waiting card (rule 2); a newsletter is set aside like other automatic mail (rule 3).
    // Q91 (13.10.2026): the Admissions label means a person accepted it: no filter at all, rules 1 and 2 as before.
    // The edu@ email rule (16.10.2026): unlabelled mail reaches the Inbox only when it reads as somebody wanting to
    // study (studyRule, decided in receive(): a known person and a reply in a conversation we hold still get through).
    const labelled = Boolean(shaped.admissions);
    // patch 190: a Tilda form email read into its fields is a form submission, not mail: no email rule. When the website
    // webhook already brought the same submission, it is set aside as a copy (findable among the set-aside cards).
    const tilda = Boolean(shaped.tilda && shaped.tilda.fields && shaped.tilda.fields.length);
    const copy = tilda && !labelled && await websiteCopyOf(db, { requestId: shaped.tilda.requestId, email: it.email, phone: it.phone, at: it.receivedAt });
    const rules = copy ? { filterWhy: TILDA_COPY_WHY, studyRule: false }
      : labelled || tilda ? { noFilter: true }
      : { filterWhy: emailFilterWhy(it.email), studyRule: true, listHeaders: shaped.listHeaders || null,
        recipients: Array.isArray(shaped.recipients) ? shaped.recipients : null,     // 08.12.2026 hidden copy = aside
        toOnly: Array.isArray(shaped.toOnly) ? shaped.toOnly : null };               // 10.12.2026 patch 222: To another division
    const r = await receive(db, { ...it, source: mode === 'live' ? 'provider' : 'simulated', ...rules,
      attachTo: await activePersonFor(db, it.email), joinOpenSender: true });
    if (labelled) out.labelled = (out.labelled || 0) + 1;
    if (r.duplicate && labelled && await labelBringsBack(db, r.id, at)) out.broughtBack = (out.broughtBack || 0) + 1;
    if (r.duplicate) out.repeat++;
    else if (r.ownReply) out.ownReply = (out.ownReply || 0) + 1;   // our own reply joined its conversation (19.10.2026)
    else if (r.filtered) out.filtered++;
    else if (r.attached) out.toPerson = (out.toPerson || 0) + 1;
    else if (r.joined) out.joined = (out.joined || 0) + 1;
    else out.inbox++;
  }

  // Q91: labelled, already held, not fetched again: a rule had filtered it, a person has since accepted it.
  for (const id of got.labelledHeld || []) {
    const row = await heldGmail(db, id);
    if (row && await labelBringsBack(db, row, at)) out.broughtBack = (out.broughtBack || 0) + 1;
  }
  out.labels = got.labels || null;

  // more:true means Gmail had another page. Say so rather than report a clean run.
  // A run that had to stop with pages left keeps the old bookmark, so the rest is asked again.
  // the same run reads the enquiries' threads for the first reply (first-reply time, 07.10.2026)
  // a failure here never costs the poll its result: the threads are simply read again next run
  let replies;
  try { replies = await syncReplies(db, { now, env, fetchImpl, refreshToken }); } catch (err) { replies = { ok: false, why: 'the reply read failed' }; }
  // the same run reads what edu@ SENT (the whole conversation, 20.11.2026); only the real mailbox, never a test copy
  let sent;
  try { sent = mode === 'live' ? await syncSent(db, { now, env, fetchImpl, refreshToken }) : { ok: true, ran: false }; } catch (err) { sent = { ok: false, why: 'the sent read failed' }; }
  // and the mailboxes people allowed in the update popup (src/staffmail.js), the same way
  try { if (mode === 'live') sent.own = await syncStaffMail(db, { now, env, fetchImpl }); } catch (err) { sent.own = { ok: false, why: 'the own mailbox read failed' }; }
  // and training@, into the Training Centre's own table (patch 167); a failure here never costs edu@ its run
  try { if (mode === 'live') sent.training = await syncTcMail(db, { now, env, fetchImpl }); } catch (err) { sent.training = { ok: false, why: 'the training@ read failed' }; }
  await saveState(db, 'gmail', got.more || partial ? last : at, { ...out, query: got.query, more: Boolean(got.more), replies, sent,
    ...(partial ? { ok: false, failed: got.failed, why: got.why } : {}) }, at);
  return { ok: !partial, ran: true, channel: 'gmail', mode, ...out, more: Boolean(got.more), query: got.query, replies, sent,
    ...(partial ? { failed: got.failed, why: got.why } : {}) };
}

// THE WHOLE EMAIL CONVERSATION (20.11.2026, the owner's pick B: "the people see all the messages in intake"). edu@'s SENT
// mail since its own bookmark (sync_state 'gmail_sent'; the first run reaches back SENT_DAYS), with ten minutes of overlap
// (a repeat is free: the Gmail id is unique). Each message is kept only when it belongs to somebody Intake holds
// (src/intake.js recordSentMail). A run Gmail did not finish keeps the old bookmark, so nothing is skipped.
// THE MAILBOXES PEOPLE ALLOWED (20.11.2026, the update popup; src/staffmail.js). Each connected mailbox from its own
// bookmark (sync_state 'staff_mail:<address>'; the first run reaches back FIRST_DAYS), at most PER_RUN messages a run,
// oldest first; only mail with a student Intake holds is kept (src/intake.js recordMailbox). Counts only, nobody named.
export async function syncStaffMail(db, { now = new Date(), env = process.env, fetchImpl = fetch } = {}) {
  const at = now.toISOString();
  // training@ is the Training Centre's (patch 167): read by syncTcMail into tc_mail, never into the Academy's mail
  const links = (await db.prepare('SELECT user_email FROM staff_mail_links').all()).filter((l) => String(l.user_email).toLowerCase() !== TC_MAILBOX);
  const res = { mailboxes: links.length, read: 0, stored: 0, gone: 0, refused: 0 };
  for (const { user_email: email } of links) {
    const name = await bookmarkName(email);
    const state = await db.prepare('SELECT value FROM sync_state WHERE name = ?').get(name);
    const last = state && state.value && !Number.isNaN(Date.parse(state.value)) ? state.value : null;
    const since = new Date(last ? Date.parse(last) - 10 * 60000 : now.getTime() - staffMail.FIRST_DAYS * 86400000).toISOString();
    const got = await staffMail.readMailbox(db, email, { env, fetchImpl, since, now });
    if (got.gone) { res.gone++; continue; }
    const user = await db.prepare('SELECT display_name FROM crm_users WHERE LOWER(email) = ?').get(email);
    for (const m of got.items || []) {
      res.read++;
      const r = await recordMailbox(db, m, { mailbox: email, name: (user && user.display_name) || null, at });
      if (r.stored) res.stored++;
    }
    if (!got.ok) res.refused++;
    const mark = !got.ok ? last : got.more ? (got.upTo || last) : at;
    await saveState(db, name, mark, { read: (got.items || []).length, more: Boolean(got.more), ok: got.ok }, at);
  }
  return res;
}
const bookmarkName = async (email) => 'staff_mail:' + String(email).toLowerCase();

// THE TRAINING CENTRE EMAIL (24.11.2026, patch 167; src/tcmail.js). training@ from its own bookmark (sync_state 'tc_mail'; the
// first run reaches back FIRST_DAYS), at most PER_RUN messages a run, oldest first, with ten minutes of overlap (a repeat is free:
// the Gmail id is unique). Nothing happens until someone has signed in once as training@. The same 13 months as everything else.
// Patch 181 (his word 24.11.2026 "Yes, speed it up"): training@ reads up to TC_CATCHUP messages a run, TC_PARALLEL at a time,
// for at most TC_READ_MS, so the first fill catches up in days instead of weeks; the run still ends well inside the
// scheduled job's 60 seconds, and a run stopped by the clock keeps its bookmark at the last message read.
export const TC_CATCHUP = 400, TC_PARALLEL = 5, TC_READ_MS = 20000;
// Patch 182 (his words 24.11.2026 "reading start now, why tomorrow??"): while training@ is still catching up (its last run said
// more), api/cron/tc-mail-catchup reads it out of hours too; once a run reaches today (more: false) it stops by itself.
export async function tcMailCatchingUp(db) {
  const st = await db.prepare("SELECT detail FROM sync_state WHERE name = 'tc_mail'").get();
  if (!st || !st.detail) return false;
  try { return JSON.parse(st.detail).more === true; } catch { return false; }
}
export async function syncTcMail(db, { now = new Date(), env = process.env, fetchImpl = fetch, clock = Date.now } = {}) {
  const at = now.toISOString();
  const link = await db.prepare('SELECT user_email FROM staff_mail_links WHERE user_email = ?').get(TC_MAILBOX);
  if (!link) return { ok: true, ran: false, why: 'training@ is not connected' };
  const state = await db.prepare("SELECT value FROM sync_state WHERE name = 'tc_mail'").get();
  const last = state && state.value && !Number.isNaN(Date.parse(state.value)) ? state.value : null;
  const since = new Date(last ? Date.parse(last) - 10 * 60000 : now.getTime() - TC_MAIL_DAYS * 86400000).toISOString();
  const got = await staffMail.readMailbox(db, TC_MAILBOX, { env, fetchImpl, since, now,
    limit: TC_CATCHUP, parallel: TC_PARALLEL, deadline: clock() + TC_READ_MS, clock });
  if (got.gone) { await saveState(db, 'tc_mail', last, { ok: false, gone: true }, at); return { ok: false, ran: true, gone: true }; }
  const res = await recordTcMail(db, got.items, at);
  // patch 172 (src/tcmailauto.js): what training@ answered is processed; a failure here never costs the read its bookmark
  try { res.auto = await processTcMail(db, { at }); } catch (err) { res.auto = { ok: false, why: 'the automation failed' }; }
  // patch 183: a run that stops at a refused message still keeps what it read before it (oldest first, so nothing after the
  // bookmark is skipped); only a run that read nothing keeps the old bookmark
  const mark = !got.ok ? (got.upTo || last) : got.more ? (got.upTo || last) : at;
  await saveState(db, 'tc_mail', mark, { ...res, more: Boolean(got.more), ok: got.ok, ...(got.refused ? { refused: got.refused } : {}) }, at);
  res.purged = await purgeOld(db, 'tc_mail', 'at', now);
  return { ok: got.ok, ran: true, ...res, more: Boolean(got.more) };
}

export async function syncSent(db, { now = new Date(), env = process.env, fetchImpl = fetch, refreshToken = undefined } = {}) {
  const at = now.toISOString();
  const state = await db.prepare("SELECT value FROM sync_state WHERE name = 'gmail_sent'").get();
  const last = state && state.value && !Number.isNaN(Date.parse(state.value)) ? state.value : null;
  const since = new Date(last ? Date.parse(last) - 10 * 60000 : now.getTime() - SENT_DAYS * 86400000).toISOString();
  const token = refreshToken === undefined ? await loadGmailRefreshToken(db, env) : refreshToken;
  const got = await gmailSent({ env, now, fetchImpl, refreshToken: token, since });
  const res = { ok: got.ok, read: (got.items || []).length, stored: 0, repeat: 0, skipped: 0, ...(got.why ? { why: got.why } : {}), ...(got.more ? { more: true } : {}) };
  for (const m of got.items || []) {
    const r = await recordSentMail(db, m, { at });
    if (r.stored) res.stored++; else if (r.repeat) res.repeat++; else res.skipped++;
  }
  // done: the bookmark is now; more left: up to the last message read (oldest first), so the next run carries on from there;
  // a refusal: unchanged, so the refused message is asked again
  const mark = !got.ok ? last : got.more ? (got.upTo || last) : at;
  if (got.ran !== false) await saveState(db, 'gmail_sent', mark, res, at);
  return res;
}

// THE EMAIL RULE OVER THE WAITING EMAIL CARDS (one-off, 16.10.2026; src/intake.js emailRuleOnWaiting), with the
// Admissions label read from edu@ first, over every day back to the oldest waiting card. When the label cannot be read
// the preview still answers (labelsRead:false, and why) and apply changes nothing.
export async function emailRuleOnWaitingLive(db, { apply = false, by, now = new Date(), env = process.env, fetchImpl = fetch } = {}) {
  const oldest = await db.prepare("SELECT MIN(received_at) AS at FROM inbound WHERE channel = 'gmail' AND state = 'new'").get();
  let labelled = null; let labelsWhy = null;
  if (oldest && oldest.at) {
    const got = await listLabelledIds({ env, now, fetchImpl, refreshToken: await loadGmailRefreshToken(db, env),
      since: new Date(Date.parse(oldest.at) - 86400000) });
    if (got.ok) labelled = got.ids; else labelsWhy = got.why;
  } else labelled = new Set();
  const r = await emailRuleOnWaiting(db, { apply, by, labelled, at: now.toISOString() });
  return labelsWhy ? { ...r, labelsWhy } : r;
}

// Q91: the Inbox row (or the card a line joined) that holds this Gmail message id, or null.
async function heldGmail(db, externalId) {
  const row = await db.prepare("SELECT id FROM inbound WHERE channel = 'gmail' AND external_id = ?").get(externalId);
  if (row) return Number(row.id);
  const line = await db.prepare("SELECT inbound_id FROM inbound_line WHERE channel = 'gmail' AND external_id = ?").get(externalId);
  return line ? Number(line.inbound_id) : null;
}

// Q91: filtered first, labelled later -> back in the Inbox, the same row (never a second one), logged as brought back
// by the label. Only what a RULE set aside: a message a person set aside stays where the person put it.
// Never our own email (19.10.2026): the label is put on a whole conversation, our replies included, and an email from
// our own address stays set aside as Our own email (src/intake.js receive); a person can still Bring it back by hand.
async function labelBringsBack(db, id, at) {
  const row = await db.prepare('SELECT state, contact_email FROM inbound WHERE id = ?').get(id);
  if (!row || row.state !== 'filtered' || isOwnAddress(row.contact_email)) return false;
  const r = await bringBack(db, id, { by: 'Admissions label', at });
  return Boolean(r && r.ok && !r.already);
}

// FIRST-REPLY TIME (the owner, 07.10.2026; replies go out from edu@). For the email enquiries of the last REPLY_DAYS
// that have no first reply yet, read each thread and keep ONLY the time of the first message edu@ sent after the
// enquiry (lib/gmail.js runReplies: the Date header, nothing else). The enquiries are the Inbox's REAL ones (source
// provider, so a test-mode copy never asks Gmail for a thread): not
// filtered, not set aside. A reply found goes on the Inbox row (first_reply_at) and, when the row is already a person,
// into their History as an automatic outgoing email with no subject and no body. Every thread read is stamped
// (reply_checked_at), so "no reply yet" is a fact about a read thread, never a guess about an unread one.
export const REPLY_DAYS = 30;
export const REPLY_MAX = 40;
export async function syncReplies(db, { now = new Date(), env = process.env, fetchImpl = fetch, refreshToken = undefined, max = REPLY_MAX } = {}) {
  const at = now.toISOString();
  const since = new Date(now.getTime() - REPLY_DAYS * 86400000).toISOString();
  // least recently read first, so a long list is walked through over several runs
  const rows = await db.prepare(`SELECT id, thread_key, received_at, person_id FROM inbound
    WHERE channel = 'gmail' AND source = 'provider' AND thread_key IS NOT NULL AND first_reply_at IS NULL AND state IN ('new', 'qualified')
      AND received_at >= ? ORDER BY reply_checked_at IS NOT NULL, reply_checked_at, received_at DESC LIMIT ?`).all(since, max);
  if (!rows.length) return { ok: true, read: 0, replied: 0, refused: 0 };
  const token = refreshToken === undefined ? await loadGmailRefreshToken(db, env) : refreshToken;
  const got = await gmailReplies({ env, now, fetchImpl, refreshToken: token,
    threads: rows.map((r) => ({ threadId: r.thread_key, after: r.received_at })) });
  if (!got.ok) return { ok: false, read: 0, replied: 0, refused: rows.length, why: got.why };
  let read = 0, replied = 0, refused = 0;
  for (const r of rows) {
    // Gmail did not answer: not stamped, read again next run, and COUNTED here so a thread that keeps refusing shows
    if (!Object.prototype.hasOwnProperty.call(got.found, r.thread_key)) { refused++; continue; }
    read++;
    const sent = got.found[r.thread_key];
    if (sent) replied++;
    await recordReplyRead(db, { id: r.id, sentAt: sent, checkedAt: at, personId: r.person_id });   // intake.js owns the write
  }
  return { ok: true, read, replied, refused };
}

// One SIS record into sis_applicants. False when an older or equal copy arrives after the one we
// hold: that changes nothing. The pull and the application webhook both come through here.
async function storeSisRow(db, raw, at, stats) {
  // ONE NAME PER PROGRAMME (16.10.2026): the SIS code becomes the Intake name here, the one door both the pull and the
  // webhook come through, so the person, their 'interest', the History line and Reports all carry the Intake name. A
  // code the map does not know is kept as it came and counted in the run's detail.
  const r = { ...raw, programme_code: intakeProgramme(raw.programme_code) };
  if (unknownProgramme(r.programme_code)) {
    stats.unknownProgrammes = stats.unknownProgrammes || {};
    stats.unknownProgrammes[r.programme_code] = (stats.unknownProgrammes[r.programme_code] || 0) + 1;
  }
  const old = await db.prepare('SELECT * FROM sis_applicants WHERE reference = ? AND application_id = ?')
    .get(r.reference, r.application_id);
  // a document move (an upload, a review, an ask) carries its own date (documentsChangedAt, 17.12.2026): a row whose
  // documents moved is stored even when its changedAt did not, and a row that never had its checklist gets it once
  const docsMoved = r.documents != null && (old ? (!old.documents || String(r.documents_changed_at || '') > String(old.documents_changed_at || '')) : true);
  if (old && old.changed_at >= r.changed_at && !docsMoved) return false;
  await db.prepare(`INSERT INTO sis_applicants (reference, application_id, given_name, family_name, email,
    phone, programme_code, status, registered_at, submitted_at, changed_at, admitted_on, documents, documents_changed_at, synced_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT (reference, application_id) DO UPDATE SET given_name = excluded.given_name,
    family_name = excluded.family_name, email = excluded.email, phone = excluded.phone,
    programme_code = excluded.programme_code, status = excluded.status,
    registered_at = excluded.registered_at, submitted_at = excluded.submitted_at,
    changed_at = excluded.changed_at, admitted_on = excluded.admitted_on, documents = excluded.documents,
    documents_changed_at = excluded.documents_changed_at, synced_at = excluded.synced_at`).run(
    r.reference, r.application_id, r.given_name, r.family_name, r.email, r.phone, r.programme_code,
    r.status, r.registered_at, r.submitted_at, r.changed_at, r.admitted_on || null, r.documents ?? null, r.documents_changed_at ?? null, at);
  stats.stored++;
  // notifications to Admissions (his pick 07.12.2026): a new submitted application, a withdrawal. Kept on the run and
  // queued after the record is placed, so the email can open the person (src/notify.js)
  const ev = sisEventOf(old, r, { now: new Date(at) });
  if (ev) Object.defineProperty(stats, 'notify', { value: [...(stats.notify || []), ev], enumerable: false, configurable: true, writable: true });
  // a closing status on a person we already know goes on their timeline
  if (old && old.person_id && old.status !== r.status && SIS_CLOSING.includes(r.status)) {
    await logEvent(db, { personId: old.person_id, kind: 'status', direction: 'note', at, origin: AUTOMATIC,
      actor: 'SIS', subject: sisSentence(r), body: r.status === 'withdrawn' ? 'Intake follows the SIS.' : 'The Intake stage is unchanged.' });
    stats.noted++;
  }
  return true;
}

// THE FAST PATH (POST /api/intake/application, 30.09.2026). apply.novikontas.org or the SIS sends one
// applicant record, in the SIS feed's own fields, the moment it changes. It goes through exactly
// what the daily pull does for that record; the pull stays the safety net and keeps its own
// bookmark. The same record twice, from either side, is a repeat.
export async function receiveSisApplication(db, raw, { now = new Date(), env = process.env } = {}) {
  const mode = await channelMode(db, 'sis', env);
  if (mode === 'off') return { ok: false, status: 409, error: 'the SIS channel is off' };
  let r;
  try { r = toSisRow(raw); } catch (err) { return { ok: false, status: 400, error: err.message }; }
  const at = now.toISOString();
  const stats = { stored: 0, linked: 0, moved: 0, inbox: 0, created: 0, noted: 0, facts: 0, undated: 0 };
  if (!(await storeSisRow(db, r, at, stats))) return { ok: true, outcome: 'repeat', mode };
  await placeSisReference(db, r.reference, { at, mode, stats });
  try { await queueSis(db, stats.notify, { now }); } catch (err) { console.error('[notify] SIS event not queued'); }
  const outcome = stats.created ? 'created'
    : stats.undated && !stats.linked && !stats.moved ? 'undated'
    : stats.linked || stats.moved || stats.facts || stats.noted ? 'linked'
      : stats.inbox ? 'waiting' : stats.draftsWaiting ? 'draft' : 'repeat';   // draft: kept, no person yet (11.11.2026)
  return { ok: true, outcome, mode };
}

// NUMBERS CORRECT FOR THAT YEAR (his answer 15.12.2026): every run, two catch-ups that need no new SIS row.
//   - ARRIVAL NEVER AFTER ADMISSION: a person admitted before their Intake record was made (an older student loaded
//     later) arrived by their admission, so created_at moves back to admitted_at, with a History line. A lead then counts
//     in the year they really came, on every screen.
//   - WITHDRAWN: a linked person still at an open stage whose every SIS application is withdrawn closes as above.
// ARE YOU SURE (his rule 15.12.2026: "when something contradicts intake vs sis, you ask are you sure and explain that sis
// has ..."): a hand move to `to` that goes against what the SIS says returns the SIS's words, else null. The person may
// still go ahead (his "you can always manually adjust in Intake"). Against the SIS = the SIS says matriculated and `to` is
// not Admitted; an application still running and `to` is before it or a closing; every application withdrawn and `to` open.
// An OLD matriculation (IEVA WINS, his pick 10.12.2026: a former student coming back) is no contradiction.
export async function sisContradiction(db, personId, to, at = new Date().toISOString()) {
  const rows = await db.prepare('SELECT * FROM sis_applicants WHERE person_id = ? AND application_id IS NOT NULL').all(personId);
  const apps = rows.filter((r) => r.application_id && !oldMatriculation(r, at));
  if (!apps.length || !to) return null;
  const order = STAGE_ORDER();
  const roles = CONFIG.stageRoles || {};
  const closed = roles.closed || 'Not proceeding', admitted = roles.admitted || 'Admitted';
  const says = apps.map((r) => sisSentence(r).replace(/^SIS: /, '')).join('; ');
  let wants = null;
  if (apps.some((r) => r.status === 'matriculated')) wants = admitted;
  else if (apps.some((r) => SIS_RANK.includes(r.status))) wants = SIS_STAGE.submitted;
  else if (apps.every((r) => r.status === 'withdrawn')) wants = closed;
  if (!wants || wants === to) return null;
  const against = wants === admitted ? to !== admitted
    : wants === closed ? to !== closed && to !== admitted
      : to === closed || (order.indexOf(to) >= 0 && order.indexOf(to) < order.indexOf(wants));
  return against ? { says, sisStage: wants } : null;
}

export async function sisCatchUp(db, at, stats = {}) {
  // only people still at Admitted: a former student who came back at an open stage is a new lead of the year they wrote
  const early = await db.prepare(`SELECT id, created_at, admitted_at FROM people WHERE status = ?
    AND admitted_at IS NOT NULL AND created_at IS NOT NULL AND admitted_at < created_at`).all((CONFIG.stageRoles || {}).admitted || 'Admitted');
  for (const p of early) {
    await db.prepare('UPDATE people SET created_at = ? WHERE id = ?').run(p.admitted_at, p.id);
    await logEvent(db, { personId: p.id, kind: 'edit', direction: 'note', at, origin: AUTOMATIC, actor: 'SIS',
      subject: `First contact: ${localDate(p.created_at)} -> ${localDate(p.admitted_at)}`,
      body: 'admitted before the record was made, so they arrived by their admission date',
      field: 'created_at', oldValue: p.created_at, newValue: p.admitted_at });
  }
  if (early.length) stats.arrival = early.length;
  const closed = CONFIG.terminalStages || ['Admitted', 'Not proceeding'];
  // HAND-ENTERED = HUMAN APPROVED (his rule 11.12.2026): the catch-up never closes a person staff added by hand
  const open = await db.prepare(`SELECT DISTINCT s.person_id FROM sis_applicants s JOIN people p ON p.id = s.person_id
    WHERE s.status = 'withdrawn' AND p.status NOT IN (${closed.map(() => '?').join(',')})
    AND NOT EXISTS (SELECT 1 FROM events e WHERE e.person_id = p.id AND e.kind = 'create' AND e.origin = ?)`).all(...closed, MANUAL);
  for (const { person_id: pid } of open) {
    const rows = await db.prepare('SELECT * FROM sis_applicants WHERE person_id = ?').all(pid);
    if (await sisWithdrawn(db, pid, rows, at)) stats.withdrawn = (stats.withdrawn || 0) + 1;
  }
  // SIS WINS, ALSO FOR A ROW THAT DID NOT CHANGE (his pick F4, 17.12.2026): the 5-minute poll moves the stage of every
  // row that changed (placeSisReference). A person whose stage is behind an UNCHANGED SIS row (a stage set by hand, a run
  // that failed) is placed again once a day; advanceTo keeps every guard (forward only, old matriculation, set by hand).
  const early2 = STAGE_ORDER().slice(0, STAGE_ORDER().indexOf(SIS_STAGE.submitted));
  const behind = await db.prepare(`SELECT DISTINCT s.reference, s.person_id FROM sis_applicants s JOIN people p ON p.id = s.person_id
    WHERE (s.status = 'matriculated' AND p.status <> ?)
       OR (s.status IN ('submitted', 'admitted') AND p.status IN (${early2.map(() => '?').join(',')}))
       OR (s.status = 'admitted' AND p.status = ?)`).all(SIS_STAGE.matriculated, ...early2, (CONFIG.stageRoles || {}).closed || 'Not proceeding');
  for (const b of behind) {
    const st = { linked: 0, moved: 0, facts: 0 };
    await applyToPerson(db, b.reference, b.person_id, at, st);
    if (st.moved) stats.sisWins = (stats.sisWins || 0) + st.moved;
  }
  // F1 for steps already open (17.12.2026): an applied person's pre-application steps from before, once a day
  const pre = await db.prepare(`SELECT DISTINCT t.person_id FROM tasks t JOIN sis_applicants s ON s.person_id = t.person_id
    WHERE t.done_at IS NULL AND s.status IN ('submitted', 'admitted', 'matriculated') AND t.label IN (${PRE_APPLICATION_STEPS.map(() => '?').join(',')})`).all(...PRE_APPLICATION_STEPS);
  for (const { person_id: pid } of pre) {
    const rows = (await db.prepare('SELECT * FROM sis_applicants WHERE person_id = ?').all(pid)).filter((r) => !oldMatriculation(r, at));
    const n = await closePreApplication(db, pid, rows, at);
    if (n) stats.preClosed = (stats.preClosed || 0) + n;
  }
}

// THE 5-MINUTE POLL (17.12.2026, Agent step 2; the SIS team's intake-agent.md: no webhooks, poll updatedSince every 5
// minutes). light: true = only what changed since the bookmark is stored and placed; the catch-ups that read every
// unlinked SIS person, the closed-stage and answered-question checks and the purge stay in the daily full run (05:00 UTC),
// so 288 runs a day cost one bookmark read and the changed rows, nothing more (the Supabase egress quota).
// full: true = the one-time fill (17.12.2026): every applicant read with no bookmark, so every stored row gets its document
// checklist; the bookmark never moves back (the newer of the old one and the newest read).
export async function syncSis(db, { now = new Date(), env = process.env, fetchImpl = fetch, light = false, full = false } = {}) {
  const at = now.toISOString();
  const mode = await channelMode(db, 'sis', env);
  if (mode === 'off') return { ok: true, ran: false, channel: 'sis', why: 'the SIS channel is off' };

  const state = await db.prepare("SELECT value FROM sync_state WHERE name = 'sis'").get();
  const bookmark = state && state.value ? state.value : null;
  const since = full ? null : bookmark;
  const got = await fetchChanged({ since, env, fetchImpl });
  // undated: SIS records held with no usable admission date, so no person was made (06.10.2026)
  const stats = { fetched: got.applicants.length, stored: 0, unusable: 0, linked: 0, moved: 0, inbox: 0,
    created: 0, noted: 0, facts: 0, undated: 0, pages: got.pages };
  let newest = since;
  const touched = new Set();

  for (const a of got.applicants) {
    let r;
    try { r = toSisRow(a); } catch { stats.unusable++; continue; }
    if (!newest || r.changed_at > newest) newest = r.changed_at;
    if (await storeSisRow(db, r, at, stats)) touched.add(r.reference);
  }

  // Every SIS person still unlinked is tried again, not only the ones that changed:
  // the Inbox item raised for them may have been confirmed since the last run.
  const open = light ? [] : await db.prepare(`SELECT reference, MAX(inbound_id) inbound_id FROM sis_applicants
    WHERE person_id IS NULL GROUP BY reference`).all();
  const refs = new Set([...touched, ...open.map((o) => o.reference)]);

  for (const reference of refs) await placeSisReference(db, reference, { at, mode, stats });
  if (!light) {
    await sisCatchUp(db, at, stats);
    // an answered question left open (15.12.2026, his pick "Fix auto-close"): closed once a day, as of our edu@ reply
    stats.answeredClosed = await catchUpAnswered(db, { at });
    // a Follow up with a two-way email exchange after it (F2, 17.12.2026)
    stats.followUpsClosed = await catchUpFollowUps(db, { at });
  }
  try { await queueSis(db, stats.notify, { now }); } catch (err) { console.error('[notify] SIS events not queued'); }

  // Only a complete run moves the bookmark; an incomplete one asks again next time. A light run that found nothing
  // writes nothing (the bookmark is unchanged).
  const value = full ? (got.complete && newest && (!bookmark || newest > bookmark) ? newest : bookmark) : got.complete ? newest : since;
  if (!light || got.applicants.length) await saveState(db, 'sis', value, stats, at);
  const purged = light ? 0 : await purgeOld(db, 'sis_applicants', 'changed_at', now);
  return { ok: true, ran: true, channel: 'sis', mode, light, since, next: value, complete: got.complete, ...stats, purged };
}
