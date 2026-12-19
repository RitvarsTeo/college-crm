// TRAINING CENTRE AND ENERGY CALLS (his pick 17.12.2026 "Calls in TC menu": TC lines only, Energy its own). The phone
// system carries the other divisions' calls too. They are kept in their OWN table, division_calls, never in call_events or
// pbx_calls, so no Academy reader (Inbox, pop-ups, tasks, phone watch, figures, Reports) can ever see one. Which queue and
// which extension belong to which division is config (phoneRouting.divisionQueues / divisionExtensions), never code. A queue
// in neither (e.g. Q-NOVIKONTAS_LT) is kept out. One row per call; the push and the pull (or the office PC relay) fill it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CFG = JSON.parse(fs.readFileSync(path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'config', 'prototype.json'), 'utf8'));
const ROUTING = CFG.phoneRouting || {};
export const DIVISIONS = Object.freeze(['tc', 'energy']);
const ok = (d) => (DIVISIONS.includes(d) ? d : null);

// The division of a call that is not the Academy's. A main-line queue (shared with the Academy) decides nothing by
// itself: the extension it rings does. Any other queue in divisionQueues decides alone.
export function divisionFor({ queue = null, extension = null } = {}) {
  const q = queue ? String(queue).trim() : '';
  const ext = extension ? String(extension).trim() : '';
  const main = (ROUTING.mainLineQueues || []).includes(q);
  if (q && !main) return ok((ROUTING.divisionQueues || {})[q]);
  if (ext && (ROUTING.divisionExtensions || {})[ext]) return ok(ROUTING.divisionExtensions[ext]);
  if (main) return ok((ROUTING.divisionQueues || {})[q]);   // a main-line call no college extension took
  return null;
}
// The pull's row of the call list: the same rule, on the queue it entered and the extension it rang.
export const divisionOfListed = (call) => divisionFor({ queue: call && call.queue, extension: call && call.destination_num });

// Upsert one call. The earliest start wins; answered once = answered; the longest talk; the answered extension wins.
// The division (his pick 19.12.2026, "by who answered"): an answered event or a call-list row (the pull is the full record)
// sets it again, so a call that rang a TC extension first and was answered on an Energy one is Energy.
export async function storeDivisionCall(db, c) {
  const division = ok(c.division);
  if (!division || !c.callId || !c.calledAt) return false;
  const answered = c.answered === true ? 1 : 0;
  await db.prepare(`INSERT INTO division_calls (call_id, division, queue, extension, line, caller_num, called_at, answered, talk_sec, ended_at, source, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT (call_id) DO UPDATE SET
      division = CASE WHEN excluded.answered = 1 OR excluded.source = 'pull' THEN excluded.division ELSE division_calls.division END,
      queue = COALESCE(division_calls.queue, excluded.queue),
      extension = CASE WHEN excluded.answered = 1 THEN COALESCE(excluded.extension, division_calls.extension) ELSE COALESCE(division_calls.extension, excluded.extension) END,
      line = CASE WHEN excluded.answered = 1 THEN COALESCE(excluded.line, division_calls.line) ELSE COALESCE(division_calls.line, excluded.line) END,
      caller_num = COALESCE(division_calls.caller_num, excluded.caller_num),
      called_at = CASE WHEN excluded.called_at < division_calls.called_at THEN excluded.called_at ELSE division_calls.called_at END,
      answered = CASE WHEN excluded.answered = 1 OR division_calls.answered = 1 THEN 1 ELSE 0 END,
      talk_sec = CASE WHEN excluded.talk_sec IS NOT NULL AND (division_calls.talk_sec IS NULL OR excluded.talk_sec > division_calls.talk_sec) THEN excluded.talk_sec ELSE division_calls.talk_sec END,
      ended_at = COALESCE(excluded.ended_at, division_calls.ended_at),
      source = CASE WHEN excluded.source = 'pull' OR division_calls.source = 'pull' THEN 'pull' ELSE division_calls.source END,
      updated_at = excluded.updated_at`)
    .run(String(c.callId), division, c.queue || null, c.extension || null, c.line || null, c.callerNum || null, c.calledAt,
      answered, Number.isFinite(c.talkSec) ? c.talkSec : null, c.endedAt || null, c.source === 'pull' ? 'pull' : 'push', c.at || new Date().toISOString());
  return true;
}
// A call the Academy took (it rang a college extension after all) is the Academy's alone.
export async function forgetDivisionCall(db, callId) {
  await db.prepare('DELETE FROM division_calls WHERE call_id = ?').run(String(callId));
}
