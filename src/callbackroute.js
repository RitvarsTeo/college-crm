// WHO GETS A CALL BACK (his rule 21.12.2026, "yes automatic"): a missed call's "Call back" step goes to whoever has the
// person's open business, in this order:
//   a) the owner of their open "Answer the question" step (their open email);
//   b) else the line of the extension that last called them (call list, table last_out_call) or last spoke with them
//      (call_events answered), through config phoneRouting.extensionButton and phoneMenu;
//   c) else the line they pressed (phoneMenu by queue);
//   d) else their own owner, else Admissions.
// The owner is always a ROLE, never a person. The reason goes on their History in one line, next to the step.
import { CONFIG } from './intake.js';

const ANSWER_STEP = 'Answer the question';
const tail = (v) => String(v ?? '').replace(/\D/g, '').slice(-8);
const like = (t) => `%${[...t].join('%')}%`;
const dm = (iso) => { const d = new Date(new Date(iso).toLocaleString('en-US', { timeZone: 'Europe/Riga' })); return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`; };
const menu = () => CONFIG.phoneMenu || {};
export function roleOfExtension(ext, cfg = CONFIG) {
  const btn = ((cfg.phoneRouting || {}).extensionButton || {})[String(ext || '').replace(/^\d+\*/, '')];
  return btn && (cfg.phoneMenu || {})[btn] ? cfg.phoneMenu[btn].role : null;
}
export function roleOfQueue(queue, cfg = CONFIG) {
  const hit = Object.values(cfg.phoneMenu || {}).find((m) => m && m.queue && (m.queue === queue || m.queue.replace(/^\d+\*/, '') === String(queue || '').replace(/^\d+\*/, '')));
  return hit ? hit.role : null;
}

/** { owner, reason } for a new Call back of this person, from a missed call to `queue` by `callerNum`. */
export async function callBackOwner(db, personId, { queue = null, callerNum = null } = {}) {
  const email = await db.prepare('SELECT owner FROM tasks WHERE person_id = ? AND label = ? AND done_at IS NULL AND owner IS NOT NULL ORDER BY id DESC LIMIT 1').get(personId, ANSWER_STEP);
  if (email && email.owner) return { owner: email.owner, reason: 'their open email (Answer the question)' };
  const t = tail(callerNum);
  if (t.length === 8) {
    const out = await db.prepare('SELECT extension, called_at FROM last_out_call WHERE number_tail = ?').get(t);
    const spoke = (await db.prepare(`SELECT extension, at, caller_num FROM call_events WHERE event = 'answered' AND extension IS NOT NULL AND caller_num LIKE ? ORDER BY at DESC LIMIT 5`).all(like(t)))
      .find((r) => tail(r.caller_num) === t);
    const best = [out && { ext: out.extension, at: out.called_at, how: 'called them' }, spoke && { ext: spoke.extension, at: spoke.at, how: 'spoke with them' }]
      .filter((x) => x && roleOfExtension(x.ext)).sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
    if (best) return { owner: roleOfExtension(best.ext), reason: `extension ${String(best.ext).replace(/^\d+\*/, '')} ${best.how} ${dm(best.at)}` };
  }
  const line = roleOfQueue(queue);
  if (line) return { owner: line, reason: `they rang the ${line} line` };
  const p = await db.prepare('SELECT owner FROM people WHERE id = ?').get(personId);
  return { owner: (p && p.owner) || 'Admissions', reason: 'their owner' };
}

/** From one relay post: the newest outgoing call to each number, kept for b). Only our extension and the number's tail. */
export async function rememberOutgoing(db, calls) {
  const newest = new Map();
  for (const c of Array.isArray(calls) ? calls : []) {
    if (!c || c.destination === 'incoming' || !c.created_at) continue;
    const ext = String(c.caller_sip || '').replace(/^\d+\*/, '');
    if (!/^\d{2,5}$/.test(ext)) continue;
    const t = tail(c.destination_num || c.recipient);
    if (t.length !== 8) continue;
    const at = new Date(String(c.created_at).replace(' ', 'T') + 'Z').toISOString();   // the list writes UTC (lib/pbx.js PBX_ZONE)
    if (!newest.has(t) || newest.get(t).at < at) newest.set(t, { ext, at });
  }
  for (const [t, v] of newest) {
    await db.prepare(`INSERT INTO last_out_call (number_tail, extension, called_at) VALUES (?, ?, ?)
      ON CONFLICT (number_tail) DO UPDATE SET extension = excluded.extension, called_at = excluded.called_at
      WHERE last_out_call.called_at < excluded.called_at`).run(t, v.ext, v.at);
  }
  return newest.size;
}
