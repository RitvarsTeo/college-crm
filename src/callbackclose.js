// CALL BACK CLOSES FROM THE CALL LIST (his rule 21.12.2026: "this info has to be automated, not ask me each time").
// The office PC relay reads the phone system's full call list every 15 minutes (src/sync.js relayCalls). Every row in it
// that CONNECTED (state ANSWER), incoming or outgoing, any line, any length, is checked against the people Intake holds:
// the one person its number points at gets their open "Call back" steps closed, as of that call, when the step was made
// before the call started, or for the very call that was first stored as missed and turns out answered elsewhere (another
// leg of the same call id). One History line per closed step, Undo as for every automatic close (src/mailauto.js
// closeSteps). Nothing else is stored: no call row, no History line for the call itself, and never a number on a person.
// The 60-second rule for "We called them" History lines (src/phoneevent.js F5) is not used here: a connected call of any
// length means they were reached.
import { onePersonFor, isOwnPhone } from './identity.js';
import { closeSteps, CALL_BACK_LABEL } from './mailauto.js';
import { fromRigaStamp, PBX_ZONE } from '../lib/pbx.js';

const NUMBER_FIELDS = ['caller_num', 'recipient', 'destination_num'];
const two = (n) => String(n).padStart(2, '0');
function rigaShort(iso) {
  const d = new Date(new Date(iso).toLocaleString('en-US', { timeZone: 'Europe/Riga' }));
  return `${two(d.getDate())}.${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The person a connected call-list row is with: the one person its numbers point at, our own lines and extensions aside. */
async function personOf(db, call) {
  const ids = new Set();
  for (const f of NUMBER_FIELDS) {
    const v = String((call && call[f]) ?? '').trim();
    if (v.replace(/\D/g, '').length < 8 || isOwnPhone(v)) continue;
    const p = await onePersonFor(db, { phone: v });
    if (p) ids.add(p.id);
  }
  return ids.size === 1 ? [...ids][0] : null;
}

const tail = (v) => String(v ?? '').replace(/\D/g, '').slice(-8);

/** The last 8 digits of every number held by a person with an open Call back: only rows with one of these are looked up
 *  (a relay post carries up to two hours of calls; the few people waiting for a call back are the only ones asked). */
async function waitingTails(db) {
  const rows = await db.prepare(`SELECT p.phone AS v FROM people p WHERE p.id IN (SELECT person_id FROM tasks WHERE done_at IS NULL AND label = ?)
    UNION ALL SELECT f.value AS v FROM field_values f WHERE f.field = 'phone' AND f.person_id IN (SELECT person_id FROM tasks WHERE done_at IS NULL AND label = ?)`)
    .all(CALL_BACK_LABEL, CALL_BACK_LABEL);
  return new Set(rows.map((r) => tail(r.v)).filter((t) => t.length === 8 && !isOwnPhone(t)));
}

/** Close open Call back steps from the connected rows of one relay post. Returns how many steps closed. */
export async function closeCallBacksFromList(db, calls, { at = new Date().toISOString(), zone = PBX_ZONE } = {}) {
  let closed = 0;
  const list = (Array.isArray(calls) ? calls : []).filter((c) => c && c.state === 'ANSWER' && c.created_at);
  if (!list.length) return 0;
  const waiting = await waitingTails(db);
  if (!waiting.size) return 0;   // nobody waits for a call back: nothing to look up
  for (const call of list) {
    if (!NUMBER_FIELDS.some((f) => waiting.has(tail(call[f])))) continue;
    let startMs;
    try { startMs = fromRigaStamp(call.created_at, zone).getTime(); } catch { continue; }
    if (!Number.isFinite(startMs)) continue;
    const pid = await personOf(db, call);
    if (!pid) continue;
    // the same call first stored as missed (another leg was answered): its Call back closes too
    const missed = call.uniqueid ? await db.prepare('SELECT inserted_at FROM pbx_calls WHERE uniqueid = ? AND picked_up = 0').get(String(call.uniqueid)) : null;
    const sameCallMs = missed && Date.parse(missed.inserted_at);
    const before = new Date(Math.max(startMs, Number.isFinite(sameCallMs) ? sameCallMs + 60000 : 0)).toISOString();
    const talk = Number(call.duration_talk) || 0;
    const endIso = new Date(startMs + Math.max(0, Number(call.duration) || talk) * 1000).toISOString();
    closed += await closeSteps(db, pid, { labels: [CALL_BACK_LABEL], before, doneAt: endIso,
      how: `called back ${rigaShort(new Date(startMs).toISOString())} (phone system call list)`, at });
    closed += await spokenJustBefore(db, pid, call, { startMs, endIso, at });
  }
  return closed;
}

// SPOKEN MINUTES BEFORE (his answer 21.12.2026, "Yes (Recommended)"): a connected call with the person, then within 10
// minutes a missed call from them that made a Call back step (step 465: 2 minutes' talk, a missed call 3 minutes later).
// They were reached; the step closes. Only when EVERY missed call from them since this call is inside those 10 minutes, so
// a later missed call (a new question) keeps its own step open.
export const SPOKEN_BEFORE_MINUTES = 10;

// A post ends where the next begins, so the talk can be in one post and the missed call in the next. The connected rows of
// a post's last 10 minutes are kept (sync_state, the fields this file reads, nothing else) and read again with the next post.
export const CALLBACK_CARRY = 'callback_carry';
const CARRY_FIELDS = ['uniqueid', 'created_at', 'state', 'duration', 'duration_talk', ...NUMBER_FIELDS];
export async function closeCallBacksFromPost(db, calls, { toMs, at = new Date().toISOString(), zone = PBX_ZONE } = {}) {
  const prev = await db.prepare('SELECT detail FROM sync_state WHERE name = ?').get(CALLBACK_CARRY);
  let carried = [];
  try { carried = prev ? JSON.parse(prev.detail || '[]') : []; } catch { carried = []; }
  const list = Array.isArray(calls) ? calls : [];
  const seen = new Set(list.map((c) => c && c.uniqueid).filter(Boolean));
  const closed = await closeCallBacksFromList(db, [...carried.filter((c) => !seen.has(c.uniqueid)), ...list], { at, zone });
  const keep = list.filter((c) => c && c.state === 'ANSWER' && c.created_at).filter((c) => {
    try { return fromRigaStamp(c.created_at, zone).getTime() >= toMs - SPOKEN_BEFORE_MINUTES * 60000; } catch { return false; }
  }).map((c) => Object.fromEntries(CARRY_FIELDS.map((f) => [f, c[f] ?? null])));
  await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES (?, ?, ?, ?)
    ON CONFLICT (name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at, detail = excluded.detail`)
    .run(CALLBACK_CARRY, String(keep.length), at, JSON.stringify(keep));
  return closed;
}
async function spokenJustBefore(db, pid, call, { startMs, endIso, at }) {
  const startIso = new Date(startMs).toISOString();
  const tails = NUMBER_FIELDS.map((f) => tail(call[f])).filter((t) => t.length === 8 && !isOwnPhone(t));
  const missed = (await db.prepare(`SELECT called_at, caller_num, person_id FROM pbx_calls WHERE picked_up = 0 AND called_at > ?`).all(startIso))
    .filter((m) => m.person_id === pid || tails.includes(tail(m.caller_num)));
  if (!missed.length) return 0;
  const limit = startMs + SPOKEN_BEFORE_MINUTES * 60000;
  if (missed.some((m) => Date.parse(m.called_at) > limit)) return 0;
  return closeSteps(db, pid, { labels: [CALL_BACK_LABEL], after: startIso, before: new Date(8.64e15).toISOString(), doneAt: endIso,
    how: `spoken ${rigaShort(startIso)}, minutes before the missed call (phone system call list)`, at });
}
