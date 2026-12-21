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
 *  (a relay post re-reads a day of calls every 15 minutes; the few people waiting for a call back are the only ones asked). */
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
  }
  return closed;
}
