// CALL EVENTS PUSHED BY THE PHONE SYSTEM (Q6, 04.10.2026; TeleGroup's real format 23.11.2026).
//
// TeleGroup POSTs one JSON event per request to
//
//   POST /api/inbound/phone-event?token=<PHONE_EVENT_SECRET>      from 193.110.8.106 only
//
// (their spec "Telephony call events webhook" v1.0, 23.11.2026: no custom headers, no retries, answer 2xx in under 1 s,
// unknown types and fields ignored). Both the token AND the source address are required; a missing secret refuses
// everything (phoneEventGate below). The token is never written to a log.
//
// THEIR EVENTS, ONE CALL PER CALL ID (uniqueid):
//   join_queue      the caller entered a queue (carries `queue`)        -> ringing
//   dial_ringing    an agent's phone rings, once per agent and attempt  -> ringing (the first one counts)
//   dial_connected  an agent answered (destination_name = who)          -> answered
//   status_hangup   the call ended (extraParams.holdtime / talktime)    -> ended
//   missed          an incoming call ended unanswered (carries `queue`) -> ended, not answered
// `date` is UTC wall-clock (their spec says Riga; their first live events, 23.11.2026, came 2 h early read as Riga, and
// TeleGroup keeps UTC - patch 162), read as the pull reads their call list (lib/pbx.js PBX_ZONE). A filled caller_sip is an OUTGOING call by that agent: ignored, as the pull did.
// A call is OURS only through a college queue (lib/pbx.js QUEUES): only join_queue and missed name a queue, so the
// other events of a call are kept only once its college queue is known; any other division's call is never stored.
//
// EACH EVENT IS STORED ONCE: call id + event is unique, so a repeat (theirs or ours) is not a second row.
//
// THE CALL ITSELF is stored when it ENDS, by storeCall() - the very function the daily pull uses, keyed on the same
// call id. Whichever path sees the call first stores it; the other finds it in pbx_calls and skips it.
//
// The older generic shape (call_id / event: ringing|answered|ended, header x-crm-secret) still reads, for the
// console's simulated calls.

import { personFor } from './phoneext.js';
import { onePersonFor } from './identity.js';
import { logEvent, AUTOMATIC } from './history.js';
import { closeSteps } from './mailauto.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BadInbound } from './inbound.js';
import { storeCall } from './sync.js';
import { QUEUES, PBX_ZONE } from '../lib/pbx.js';
import { fromRigaStamp } from '../lib/riga.js';
import { knock } from './webpush.js';

export const PHONE_EVENT_SECRET_ENV = 'PHONE_EVENT_SECRET';
// DIRECT CALLS (17.12.2026, config phoneRouting): calls that ring a college extension with no college queue
import { divisionFor, storeDivisionCall, forgetDivisionCall } from './divisioncalls.js';
const ROUTING_CFG = JSON.parse(fs.readFileSync(path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'config', 'prototype.json'), 'utf8'));
const ROUTING = ROUTING_CFG.phoneRouting || {};
const MENU_QUEUE = Object.fromEntries(Object.entries(ROUTING_CFG.phoneMenu || {}).filter(([, m]) => m && m.queue).map(([b, m]) => [b, m.queue]));
export const EVENTS = ['ringing', 'answered', 'ended'];
// the one address TeleGroup sends from (their spec, section 2)
export const TELEGROUP_IPS = Object.freeze(['193.110.8.106']);
// TeleGroup's event types, in our three words
export const TELEGROUP_TYPES = Object.freeze({
  join_queue: 'ringing', dial_ringing: 'ringing', dial_connected: 'answered', status_hangup: 'ended', missed: 'ended',
});

// ---------------------------------------------------------------- the gate --
// Where the request came from. On Vercel the platform sets x-real-ip (a caller cannot set it); anywhere else the
// socket's own address. A local run may name extra addresses in PHONE_EVENT_LOCAL_IPS (tests); on Vercel it is ignored.
export function sourceIp(req, env = process.env) {
  const h = (req && req.headers) || {};
  const raw = env.VERCEL
    ? String(h['x-real-ip'] || String(h['x-forwarded-for'] || '').split(',')[0] || '')
    : String((req && req.socket && req.socket.remoteAddress) || '');
  return raw.trim().replace(/^::ffff:/, '');
}
const same = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
};
/** Both the secret (?token=, or the older x-crm-secret header) AND a known source address. Fails closed. */
export function phoneEventGate(req, url, env = process.env) {
  const want = String(env[PHONE_EVENT_SECRET_ENV] || '');
  if (!want) return { ok: false, status: 503, error: 'phone events are not configured here', missing: PHONE_EVENT_SECRET_ENV };
  const got = (url && url.searchParams.get('token')) || String((req.headers || {})['x-crm-secret'] || '');
  if (!same(want, got)) return { ok: false, status: 401, error: 'shared secret did not match' };
  const allowed = [...TELEGROUP_IPS, ...(env.VERCEL ? [] : String(env.PHONE_EVENT_LOCAL_IPS || '').split(',').map((s) => s.trim()).filter(Boolean))];
  if (!allowed.includes(sourceIp(req, env))) return { ok: false, status: 403, error: 'not from the phone system' };
  return { ok: true };
}
/** A request line as it may be logged: never the token. */
export const redactToken = (s) => String(s || '').replace(/([?&]token=)[^&#\s]*/gi, '$1[redacted]');

// ------------------------------------------------------------ the adapter --
const EVENT_WORDS = {
  ringing: 'ringing', ring: 'ringing', ringing_start: 'ringing', incoming: 'ringing', new: 'ringing',
  answered: 'answered', answer: 'answered', connected: 'answered', pickup: 'answered',
  ended: 'ended', end: 'ended', hangup: 'ended', hang_up: 'ended', completed: 'ended', missed: 'ended', noanswer: 'ended',
};
const first = (raw, ...names) => {
  for (const n of names) if (raw[n] !== undefined && raw[n] !== null && raw[n] !== '') return raw[n];
  return null;
};
const str = (v) => (v === undefined || v === null || v === '' ? null : String(v));
const secs = (v) => { const n = Number(v); return v === undefined || v === null || v === '' || !Number.isFinite(n) || n < 0 ? null : Math.round(n); };
function when(v, zone = PBX_ZONE) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' || /^\d{9,13}$/.test(String(v))) {
    const n = Number(v);
    return new Date(n < 1e12 ? n * 1000 : n).toISOString();
  }
  // a wall-clock time without a zone: TeleGroup writes UTC, in the push and in the call list alike (PBX_ZONE)
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(String(v).trim())) return fromRigaStamp(String(v), zone).toISOString();
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}
export const isTeleGroup = (raw) => Boolean(raw && typeof raw === 'object' && typeof raw.type === 'string' && raw.uniqueid !== undefined && raw.date !== undefined);

export function adaptPhoneEvent(raw, { now = new Date() } = {}) {
  if (!raw || typeof raw !== 'object') throw new BadInbound('phone-event: the body is not an object');
  if (isTeleGroup(raw)) {
    const type = String(raw.type).trim().toLowerCase();
    const event = TELEGROUP_TYPES[type];
    if (!event) return { ignore: `unknown event type "${type}"` };
    if (!str(raw.uniqueid)) throw new BadInbound('phone-event: no uniqueid, so this event cannot be grouped');
    const x = raw.extraParams && typeof raw.extraParams === 'object' ? raw.extraParams : {};
    if (str(raw.caller_sip)) {
      // F5 (his pick 17.12.2026): an OUTGOING call is read only at its end, for the step it answers (outgoingCall below):
      // caller_* is our agent, destination_num the number we dialled, extraParams.talktime how long we spoke
      if (type !== 'status_hangup') return { ignore: 'an outgoing call' };
      return { outgoing: true, callId: String(raw.uniqueid), at: when(raw.date) || now.toISOString(),
        number: str(raw.destination_num), operator: str(raw.caller_name), talkSec: secs(x.talktime) };
    }
    return {
      tg: true, type, callId: String(raw.uniqueid), event,
      at: when(raw.date) || now.toISOString(),
      queue: str(raw.queue),
      callerNum: str(raw.caller_num),
      operator: str(raw.destination_name),
      extension: str(raw.destination_num),
      answered: type === 'missed' ? false : null,
      holdSec: secs(x.holdtime), talkSec: secs(x.talktime),
    };
  }
  const callId = first(raw, 'call_id', 'callId', 'uniqueid', 'unique_id', 'linkedid');
  if (!callId) throw new BadInbound('phone-event: no call_id, so this event cannot be deduplicated');
  const word = String(first(raw, 'event', 'type', 'state', 'status') || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const event = EVENT_WORDS[word];
  if (!event) return { ignore: `unknown event "${word || '(none)'}"` };
  const answeredFlag = first(raw, 'answered', 'picked_up');
  return {
    callId: String(callId),
    event,
    at: when(first(raw, 'at', 'time', 'timestamp', 'created_at')) || now.toISOString(),
    queue: str(first(raw, 'queue')),
    callerNum: str(first(raw, 'caller', 'caller_num', 'from', 'number')),
    operator: str(first(raw, 'operator', 'operator_name', 'agent')),
    extension: str(first(raw, 'extension', 'ext')),
    // on "ended", whether it was ever picked up, when the phone system says so itself
    answered: answeredFlag === null ? null : ['1', 'true', 'yes', 'answer'].includes(String(answeredFlag).toLowerCase()),
    holdSec: null, talkSec: null,
  };
}

// ---------------------------------------------------------- one event in --
// `later` (the route passes the platform's waitUntil) takes the work after the store - the browser knock and, on
// "ended", the call itself - so the phone system has its answer at once. Without it the work is awaited here.
export async function receivePhoneEvent(db, raw, { mode = 'test', now = new Date(), later = null } = {}) {
  const r = await receiveOne(db, raw, { mode, now, later });
  if (r && (r.ignored || r.duplicate)) {
    const why = r.ignored ? String(r.ignored).replace(/"[^"]*"/g, '""') : 'duplicate';
    const line = { phone_event_ignored: why, type: str(raw && raw.type) && String(raw.type).slice(0, 40), queue: str(raw && raw.queue) && String(raw.queue).slice(0, 60),
      outgoing: Boolean(raw && str(raw.caller_sip)), keys: raw && typeof raw === 'object' ? Object.keys(raw).slice(0, 30).map((k) => String(k).slice(0, 40)) : [] };
    // whether the operator it rings has ever answered a college-queue call (yes/no; never the name) - is a new queue ours?
    line.collegeAgent = await collegeAgent(db, raw).catch(() => null);
    // the internal extension it rings (destination_sip, e.g. 1001*202), only in that shape, never an outside number; and
    // on a hangup, whether talk / hold / duration figures are there (yes/no) - to see where college calls go since 17.12
    // a short tag of the call id (a hash, not the id) so one call's events can be read together in the log
    const uid = str(raw && (raw.uniqueid ?? raw.call_id));
    line.call = uid ? crypto.createHash('sha256').update(uid).digest('hex').slice(0, 8) : null;
    const sip = str(raw && raw.destination_sip);
    line.destination_sip = sip && /^\d{1,6}\*\d{1,8}$/.test(sip) ? sip : (sip ? '(other shape)' : null);
    if (raw && String(raw.type || '').toLowerCase() === 'status_hangup') {
      const x = raw.extraParams && typeof raw.extraParams === 'object' ? raw.extraParams : {};
      line.has = { talktime: x.talktime != null && x.talktime !== '', holdtime: x.holdtime != null && x.holdtime !== '', duration: x.duration != null && x.duration !== '' };
    }
    console.log(JSON.stringify(line));
    const count = () => countIgnored(db, { why, queue: line.queue, type: line.type, college: line.collegeAgent, at: now.toISOString() }).catch(() => {});
    if (typeof later === 'function') later(count()); else await count();
  }
  return r;
}

// WHY A PUSH WAS SET ASIDE (17.12.2026, after the pushes were answered 200 yet nothing was stored since 06:47 UTC): one
// console line per set-aside or repeated event (the reason, TeleGroup's event word, the queue, outgoing or not, the NAMES of
// the fields - never a number, a name or the token), and a count per day in sync_state phone_event_ignored
// ({ day, counts: { "reason | queue | type": n } }), which admins see on Calls. A new day starts the counts again.
export const IGNORED_STATE = 'phone_event_ignored';
async function rememberRoute(db, callId, queue, at) {
  await db.prepare(`INSERT INTO call_routes (call_id, queue, at) VALUES (?, ?, ?) ON CONFLICT (call_id) DO NOTHING`).run(callId, queue, at);
}
// The college button for a queue-less event: the extension it rings must be one of the college lines (config
// phoneRouting.extensionButton), and the call must not have come through a queue other than a main line.
export async function directQueue(db, ev) {
  const ext = ev.extension ? String(ev.extension).trim() : '';
  const button = ext ? (ROUTING.extensionButton || {})[ext] : null;
  const queue = button ? MENU_QUEUE[button] : null;
  if (!queue) return { why: 'no college queue for this call' };
  const route = await db.prepare('SELECT queue FROM call_routes WHERE call_id = ?').get(ev.callId);
  if (route && !(ROUTING.mainLineQueues || []).includes(route.queue)) return { why: "another division's call on a college extension" };
  return { queue };
}
async function academyEvent(db, callId) {
  return db.prepare('SELECT 1 AS y FROM call_events WHERE call_id = ? LIMIT 1').get(callId);
}
function divisionRow(ev, division, queue, now) {
  return { callId: ev.callId, division, queue: queue || null, extension: ev.extension, line: ev.operator, callerNum: ev.callerNum,
    calledAt: ev.at, answered: ev.event === 'answered', talkSec: ev.event === 'ended' ? ev.talkSec : null,
    endedAt: ev.event === 'ended' ? ev.at : null, source: 'push', at: now.toISOString() };
}
async function collegeAgent(db, raw) {
  const name = raw && typeof raw === 'object' ? str(raw.destination_name) : null;
  if (!name) return null;
  const hit = await db.prepare(`SELECT 1 AS y FROM pbx_calls WHERE operator_name = ? AND queue IN (${QUEUES.map(() => '?').join(',')}) LIMIT 1`).get(name, ...QUEUES);
  return Boolean(hit);
}
export async function countIgnored(db, { why, queue, type, college = null, at }) {
  const day = at.slice(0, 10);
  const row = await db.prepare('SELECT value, detail FROM sync_state WHERE name = ?').get(IGNORED_STATE);
  let d = {};
  try { d = row && row.value === day ? JSON.parse(row.detail || '{}') : {}; } catch { d = {}; }
  const counts = d.counts || {};
  const key = [why, queue || '(no queue)', type || '(no type)'].join(' | ') + (college === true ? ' | college operator' : college === false ? ' | other operator' : '');
  counts[key] = (counts[key] || 0) + 1;
  await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES (?, ?, ?, ?)
    ON CONFLICT (name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at, detail = excluded.detail`)
    .run(IGNORED_STATE, day, at, JSON.stringify({ day, counts, last: at }));
}

async function receiveOne(db, raw, { mode, now, later }) {
  const ev = adaptPhoneEvent(raw, { now });
  if (ev.ignore) return { ok: true, ignored: ev.ignore };
  if (ev.outgoing) return outgoingCall(db, ev, { at: now.toISOString() });
  // only the three college queues are ours
  if (ev.queue && !QUEUES.includes(ev.queue)) {
    // remember which queue this call came through (src/db.js call_routes), so its later events can tell a main-line call
    // from another division's
    if (ev.tg) await rememberRoute(db, ev.callId, ev.queue, now.toISOString()).catch(() => {});
    // another division's call (his pick 17.12.2026): kept apart in division_calls. A main-line queue may still turn out to be
    // ours (it rings a college extension next), so from it only a call missed with no college event is kept here.
    if (ev.tg) {
      const main = (ROUTING.mainLineQueues || []).includes(ev.queue);
      const division = divisionFor({ queue: ev.queue });
      if (division && (!main || (ev.answered === false && !(await academyEvent(db, ev.callId))))) {
        await storeDivisionCall(db, divisionRow(ev, division, ev.queue, now));
        return { ok: true, division, stored: true, event: ev.event };
      }
    }
    return { ok: true, ignored: 'not a college queue', event: ev.event };
  }
  if (ev.tg && !ev.queue) {
    // TeleGroup names the queue only on join_queue and missed: an event without one belongs to us when this call already
    // entered a college queue, or (17.12.2026) when it rings a college extension and did not come through another
    // division's queue - then it is on the button of that extension's line (config phoneRouting)
    const known = await db.prepare(`SELECT queue FROM call_events WHERE call_id = ? AND queue IN (${QUEUES.map(() => '?').join(',')}) ORDER BY id LIMIT 1`)
      .get(ev.callId, ...QUEUES);
    if (known) ev.queue = known.queue;
    else {
      const direct = await directQueue(db, ev);
      if (!direct.queue) {
        // not the Academy's: another division's when its queue or the extension it rings says so (config phoneRouting)
        const route = await db.prepare('SELECT queue FROM call_routes WHERE call_id = ?').get(ev.callId);
        const division = divisionFor({ queue: route && route.queue, extension: ev.extension });
        if (division) {
          await storeDivisionCall(db, divisionRow(ev, division, route && route.queue, now));
          return { ok: true, division, stored: true, event: ev.event };
        }
        return { ok: true, ignored: direct.why, event: ev.event };
      }
      ev.queue = direct.queue;
    }
  }
  const at = now.toISOString();
  const source = mode === 'live' ? 'provider' : 'simulated';
  try {
    await db.prepare(`INSERT INTO call_events (call_id, event, at, queue, caller_num, operator, extension, source, received_at, hold_sec, talk_sec)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(ev.callId, ev.event, ev.at, ev.queue, ev.callerNum, ev.operator, ev.extension, source, at, ev.holdSec, ev.talkSec);
  } catch (err) {
    if (!/UNIQUE|duplicate key|unique constraint/i.test(String(err && err.message))) throw err;
    return { ok: true, duplicate: true, event: ev.event, callId: ev.callId };
  }
  // a call the Academy took is the Academy's alone, even if an earlier event of it was kept as another division's
  if (ev.tg) await forgetDivisionCall(db, ev.callId).catch(() => {});
  const work = async () => {
    // a push never ends the pull's own outage (his pick 17.12.2026, src/sync.js closePbxOutageByPush)
    const outage = null;
    // knock on the browsers that should hear about it (src/webpush.js); never fails the store
    const pushed = await knock(db, { event: ev.event, operator: ev.operator, queue: ev.queue, callerNum: ev.callerNum });
    const call = ev.event === 'ended' ? await settleCall(db, ev, mode, at) : null;
    return { pushed, call, ...(outage ? { outage } : {}) };
  };
  if (typeof later === 'function') {
    later(work().catch((err) => console.error(`phone-event ${ev.event}: ${err && err.message ? err.message : err}`)));
    return { ok: true, stored: true, event: ev.event, callId: ev.callId, later: true };
  }
  const done = await work();
  return { ok: true, stored: true, event: ev.event, callId: ev.callId, ...done };
}

// ------------------------------------------------------- F5: we called them --
// HIS PICK F5 (17.12.2026, the overdue audit: outgoing calls were never stored, so a step answered by our call stayed
// open). An outgoing call that ended after 60 s or more of talk, to the number of ONE known person, is a History line
// ("We called them"), and their open call steps made before the call close as of its end, each with Undo. Shorter calls
// (no answer, voicemail) change nothing. Stored once per call id. Nothing about the call goes to call_events, so the
// browser pop-ups and the incoming-call figures stay incoming only.
export const OUT_MIN_TALK_SEC = 60;
export const OUT_CALL_STEPS = ['Call back', 'Call and establish interest', 'Answer the question', 'First call',
  'Call: did they finish the application form?', 'Call: did they start the application form?'];
export const CALL_OUT = 'call_out';
export async function outgoingCall(db, ev, { at = new Date().toISOString() } = {}) {
  if (!(ev.talkSec >= OUT_MIN_TALK_SEC)) return { ok: true, ignored: `an outgoing call under ${OUT_MIN_TALK_SEC} s` };
  if (!ev.number) return { ok: true, ignored: 'an outgoing call with no number' };
  const one = await onePersonFor(db, { phone: ev.number });
  if (!one) return { ok: true, ignored: 'an outgoing call to nobody known (or to more than one person)' };
  const seen = await db.prepare('SELECT id FROM events WHERE person_id = ? AND field = ? AND new_value = ?').get(one.id, CALL_OUT, ev.callId);
  if (seen) return { ok: true, duplicate: true, callId: ev.callId };
  const min = Math.max(1, Math.round(ev.talkSec / 60));
  const startedAt = new Date(Date.parse(ev.at) - ev.talkSec * 1000).toISOString();
  await logEvent(db, { personId: one.id, kind: 'call', channel: 'phone', direction: 'out', at: ev.at, origin: AUTOMATIC,
    actor: ev.operator || 'PBX', subject: `Call: we called them, spoke ${min} min`, body: null,
    field: CALL_OUT, oldValue: null, newValue: ev.callId });
  await db.prepare('UPDATE people SET last_contact_at = ? WHERE id = ? AND (last_contact_at IS NULL OR last_contact_at < ?)').run(ev.at, one.id, ev.at);
  const closed = await closeSteps(db, one.id, { labels: OUT_CALL_STEPS, before: startedAt, doneAt: ev.at,
    how: `We called them and spoke ${min} min`, at });
  return { ok: true, outgoing: true, personId: one.id, closed };
}

// The call, as the daily pull would have stored it: when it started ringing, whether anybody picked up and who, how
// long the caller waited (duration - talk, as the pull's duration/duration_talk) and talked. A call the pull already
// stored is skipped by storeCall itself.
async function settleCall(db, ev, mode, at, { historyOnly = false } = {}) {
  const all = await db.prepare('SELECT event, at, queue, caller_num, operator, extension, hold_sec, talk_sec FROM call_events WHERE call_id = ? ORDER BY id').all(ev.callId);
  const ring = all.find((x) => x.event === 'ringing');
  const ans = all.find((x) => x.event === 'answered');
  const queue = ev.queue || (all.find((x) => QUEUES.includes(x.queue)) || {}).queue || (ev.tg ? null : QUEUES[0]);
  if (!queue) return { ignored: 'no college queue for this call' };
  const pickedUp = ev.answered === null ? Boolean(ans) : ev.answered;
  const start = (ring && ring.at) || ev.at;
  let duration = null, talk = ev.talkSec;
  if (ev.holdSec != null || ev.talkSec != null) duration = (ev.holdSec || 0) + (ev.talkSec || 0);
  else if (ev.tg) duration = Math.max(0, Math.round((Date.parse(ev.at) - Date.parse(start)) / 1000));
  if (talk == null && ev.tg && !pickedUp) talk = 0;
  // patch 218: no end event ever came, so the call's length is not known (never the wait until it was answered)
  if (ev.noEnd) { duration = null; talk = null; }
  // patch 184: an answered call on an extension with a person (Phone extensions) is that person's, not the line's
  const person = pickedUp ? await personFor(db, (ans && ans.extension) || ev.extension) : null;
  const row = {
    uniqueid: ev.callId,
    created_at: start,
    queue,
    caller_num: ev.callerNum || (ring && ring.caller_num) || (ans && ans.caller_num) || null,
    picked_up: pickedUp,
    // TeleGroup's hangup names the last agent rung even when nobody answered: only an answered call has an operator
    operator_name: person || (ans && ans.operator) || (!ev.tg || pickedUp ? ev.operator : null) || null,
    duration_sec: duration, talk_sec: talk,
  };
  const out = { seen: 0, logged: 0, inbox: 0, again: 0, filtered: 0, noNumber: 0 };
  await storeCall(db, row, mode, at, out, { historyOnly, events: !ev.noEnd });
  return { ...out, pickedUp: row.picked_up };
}

// AN ANSWERED CALL WITH NO END (patch 218, HIS PICK 01.12.2026 "Yes, build it"). TeleGroup sometimes never sends the
// status_hangup of an answered call (25.11 1795594198.1649922, 30.11 1796029180.1660419 and 1796036740.1661245), and a
// call is stored only when it ends, so such a call never reached Intake. The phone's every-minute job (api/cron/pbx-calls)
// now settles an answered call that has had no end for NO_END_MIN minutes: answered, by whom, length not known. A call
// older than NO_END_HISTORY_H hours when it is found (the three above, once) is history only (storeCall's historyOnly,
// his rule of 16.11 for late calls): onto a known person's History, never a new Inbox card. A late end event still fills
// the length in (storeCall -> fillLength). One small read: at most NO_END_BATCH rows from the last NO_END_DAYS days.
export const NO_END_MIN = 120;
export const NO_END_HISTORY_H = 24;
export const NO_END_DAYS = 14;
export const NO_END_BATCH = 50;
export async function settleCallsWithoutEnd(db, { mode = 'live', now = new Date() } = {}) {
  const until = new Date(now.getTime() - NO_END_MIN * 60000).toISOString();
  const from = new Date(now.getTime() - NO_END_DAYS * 86400000).toISOString();
  const rows = await db.prepare(`SELECT a.call_id, a.at FROM call_events a
    WHERE a.event = 'answered' AND a.at <= ? AND a.at >= ?
      AND NOT EXISTS (SELECT 1 FROM call_events e WHERE e.call_id = a.call_id AND e.event = 'ended')
      AND NOT EXISTS (SELECT 1 FROM pbx_calls p WHERE p.uniqueid = a.call_id)
    ORDER BY a.at LIMIT ${NO_END_BATCH}`).all(until, from);
  const at = now.toISOString();
  const out = { settled: 0, history: 0 };
  for (const r of rows) {
    const historyOnly = now.getTime() - Date.parse(r.at) > NO_END_HISTORY_H * 3600000;
    const ev = { callId: String(r.call_id), event: 'ended', at: r.at, tg: true, noEnd: true, answered: true,
      queue: null, callerNum: null, operator: null, extension: null, holdSec: null, talkSec: null };
    const got = await settleCall(db, ev, mode, at, { historyOnly });
    if (got && !got.ignored) { out.settled++; if (historyOnly) out.history++; }
  }
  return out;
}
