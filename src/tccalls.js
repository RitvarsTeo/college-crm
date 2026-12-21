// THE TRAINING CENTRE AND ENERGY CALLS PAGE (his pick 18.12.2026 "Calls in TC menu": TC lines only, Energy its own; and
// "yes, add a Called back button for TC"; 21.12.2026 "Yes, Energy too"). Read side of division_calls (filled by the phone pipeline, src/divisioncalls.js)
// plus the Called back marks in their own table, division_call_marks (call_id, called_back_at, called_back_by). A mark
// whose call is gone (the Academy took it later and the row was forgotten) simply does not show: every read starts from
// division_calls. The Training Centre and Energy both mark their own missed calls (his pick 21.12). Never an Academy table.
import { localDate } from './bizday.js';
import { personFor } from './phoneext.js';

const TZ = 'Europe/Riga';
const hourOf = (iso) => Number(new Date(iso).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).slice(0, 2));
export const FORWARDED_RE = /^\+?\d{7,}$/;
export const MARKS_FOR = Object.freeze(['tc', 'energy']);   // which divisions have the Called back button (his picks 18.12 TC, 21.12 Energy too)

function median(a) {
  const s = a.filter((v) => Number.isFinite(v)).sort((x, y) => x - y);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function period(p, today) {
  const month = today.slice(0, 7) + '-01';
  if (p === 'month') return { from: month, to: '' };
  if (p === 'last') { const d = new Date(month + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 1); return { from: d.toISOString().slice(0, 10), to: month }; }
  return { from: '', to: '' };
}

/** The page: figures, per day, busiest hour, who answered, and the missed calls with their Called back mark. Read only. */
export async function divisionCallStats(db, { division = 'tc', period: p = 'all', now = new Date() } = {}) {
  if (!['tc', 'energy'].includes(division)) throw new Error('Which division?');
  const today = localDate(now), { from, to } = period(p, today);
  const rows = (await db.prepare(`SELECT c.call_id, c.extension, c.line, c.caller_num, c.called_at, c.answered, c.talk_sec, c.ended_at,
      m.called_back_at, m.called_back_by
    FROM division_calls c LEFT JOIN division_call_marks m ON m.call_id = c.call_id
    WHERE c.division = ? ORDER BY c.called_at`).all(division))
    .map((r) => ({ ...r, at: String(r.called_at), day: localDate(String(r.called_at)) }))
    .filter((r) => (!from || r.day >= from) && (!to || r.day < to));
  const answered = rows.filter((r) => Number(r.answered) === 1);
  // time to answer = ring time: the call's length minus the talk, for an answered call whose end is known
  const ringOf = (r) => { if (Number(r.answered) !== 1 || !r.ended_at || !Number.isFinite(Number(r.talk_sec))) return NaN;
    const s = (new Date(r.ended_at) - new Date(r.at)) / 1000 - Number(r.talk_sec); return s >= 0 ? s : NaN; };
    const rings = answered.map(ringOf).filter((s) => Number.isFinite(s));
  const days = new Map(), hours = Array(24).fill(0), who = new Map(), names = new Map();
  for (const r of rows) {
    if (!days.has(r.day)) days.set(r.day, { d: r.day, total: 0, answered: 0, rings: [] });
    const d = days.get(r.day); d.total++; if (Number(r.answered) === 1) d.answered++;
    const ring = ringOf(r); if (Number.isFinite(ring)) d.rings.push(ring);
    hours[hourOf(r.at)]++;
  }
  for (const r of answered) {
    const ext = String(r.extension || '').trim();
    // his pick 19.12.2026: an outside number (7+ digits) the call was forwarded to shows as one plain label, never the number
    if (ext && !names.has(ext)) names.set(ext, FORWARDED_RE.test(ext) ? 'Forwarded' : ((await personFor(db, ext)) || r.line || `Extension ${ext}`));
    const name = ext ? names.get(ext) : (r.line || 'Not known');
    who.set(name, (who.get(name) || 0) + 1);
  }
  const marks = MARKS_FOR.includes(division);
  const missed = rows.filter((r) => Number(r.answered) !== 1).reverse().map((r) => ({
    id: String(r.call_id), at: r.at, callerNum: r.caller_num || '', line: r.line || '',
    ...(marks ? { calledBackAt: r.called_back_at || null, calledBackBy: r.called_back_by || null } : {}) }));
  const first = rows.length ? rows[0].day : '';
  return {
    division, period: from || to ? p : 'all', marks,
    from: from || first, to: to ? localDate(new Date(new Date(to + 'T00:00:00Z') - 86400000)) : today,
    total: rows.length, answered: answered.length, answerSec: rings.length ? Math.round(median(rings)) : null,
    missedOpen: marks ? missed.filter((m) => !m.calledBackAt).length : null,
    days: [...days.values()].map(({ rings: rg, ...d }) => ({ ...d, ringSec: rg.length ? Math.round(median(rg)) : null })), hours, byWho: [...who.entries()].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n),
    missed,
  };
}

/** The Called back button on a missed Training Centre or Energy call: who and when, once. Any other call is refused. */
export async function markCalledBack(db, callId, { by, at = new Date().toISOString() } = {}) {
  const id = String(callId || '').slice(0, 200);
  if (!id) return { error: 'not a call' };
  const c = await db.prepare('SELECT division, answered FROM division_calls WHERE call_id = ?').get(id);
  if (!c) return { error: 'not found' };
  if (!MARKS_FOR.includes(c.division)) return { error: 'not a Training Centre or Energy call' };
  if (Number(c.answered) === 1) return { error: 'this call was answered' };
  const had = await db.prepare('SELECT called_back_at, called_back_by FROM division_call_marks WHERE call_id = ?').get(id);
  if (had) return { ok: true, calledBackAt: had.called_back_at, calledBackBy: had.called_back_by, already: true };
  const who = String(by || '').slice(0, 120) || (c.division === 'energy' ? 'Energy' : 'Training Centre');
  try {
    await db.prepare('INSERT INTO division_call_marks (call_id, called_back_at, called_back_by) VALUES (?,?,?)').run(id, at, who);
  } catch {   // two clicks at once: the first one stands
    const r = await db.prepare('SELECT called_back_at, called_back_by FROM division_call_marks WHERE call_id = ?').get(id);
    if (r) return { ok: true, calledBackAt: r.called_back_at, calledBackBy: r.called_back_by, already: true };
    throw new Error('The mark was not saved.');
  }
  return { ok: true, calledBackAt: at, calledBackBy: who };
}
