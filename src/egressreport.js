// THE EARLY WARNING (patch 214, 01.12.2026, his pick "A: own meter", email at 2.5 GB and 4 GB of 5 GB).
//
// Once a day (api/cron/egress-report.js) the month so far is added up from egress_meter: what Intake's own database
// reads counted (src/meter.js) plus the rows the PC adds for the backups and Talent Acquisition (Projects/Backups/
// meter_sync.mjs). The billing month of the Supabase org runs from the 20th to the 20th. When the total first passes
// 2.5 GB, and again 4 GB, in a month, one email goes to the people named in config (egressAlarm.to, display names; their
// addresses come from the accounts, never from the repository). Each level is sent once a month (sync_state egress_alarm).
// The figure reads LOW: the Supabase dashboard is the bill; this is the smoke alarm.
import { localDate } from './bizday.js';

export const QUOTA = 5e9;
export const LEVELS = [2.5e9, 4e9];
const STATE = 'egress_alarm';

/** The first day (Riga date, YYYY-MM-DD) of the billing month that holds `now`: the 20th. */
export function cycleStart(now = new Date()) {
  const d = localDate(now);
  const [y, m, day] = d.split('-').map(Number);
  if (day >= 20) return `${y}-${String(m).padStart(2, '0')}-20`;
  const pm = m === 1 ? 12 : m - 1, py = m === 1 ? y - 1 : y;
  return `${py}-${String(pm).padStart(2, '0')}-20`;
}

/** The month so far: total bytes and the sources, largest first. */
export async function monthSoFar(db, now = new Date()) {
  const from = cycleStart(now);
  const rows = await db.prepare(`SELECT source, SUM(bytes) AS bytes, SUM(calls) AS calls, MAX(day) AS last FROM egress_meter
    WHERE day >= ? GROUP BY source ORDER BY SUM(bytes) DESC`).all(from);
  const sources = rows.map((r) => ({ source: r.source, bytes: Number(r.bytes) || 0, calls: Number(r.calls) || 0 }));
  return { from, total: sources.reduce((a, s) => a + s.bytes, 0), sources };
}

const gb = (b) => (b / 1e9).toFixed(2) + ' GB';
const mb = (b) => (b >= 1e9 ? gb(b) : Math.round(b / 1e6) + ' MB');

/** The email's words. Plain facts: the figure, the sources, what it is and is not. */
export function alarmText(m, level) {
  const pct = Math.round((m.total / QUOTA) * 100);
  const lines = [
    `The database traffic of the Supabase organisation passed ${gb(level)} this billing month (from ${m.from.split('-').reverse().join('.')}).`,
    '',
    `Counted so far: ${gb(m.total)} of the 5 GB the Free plan includes (${pct}%).`,
    '',
    'Largest sources:',
    ...m.sources.slice(0, 6).map((s) => `  ${s.source}: ${mb(s.bytes)}`),
    '',
    'This count comes from Intake itself, plus the backups and Talent Acquisition added from the PC. It reads lower than the',
    'Supabase dashboard, which is the bill: the dashboard also counts the SQL editor and any other reader.',
    'Dashboard: Organization > Usage > Egress.',
  ];
  return { subject: `Supabase traffic: ${gb(m.total)} of 5 GB this month (${pct}%)`, text: lines.join('\n') };
}

/** Sends the alarm for every level passed and not yet sent this month. send(mail) -> { ok }. Returns what it did. */
export async function egressAlarm(db, { now = new Date(), to = [], send } = {}) {
  const m = await monthSoFar(db, now);
  const row = await db.prepare('SELECT value FROM sync_state WHERE name = ?').get(STATE);
  let st = {}; try { st = JSON.parse((row && row.value) || '{}'); } catch { st = {}; }
  if (st.cycle !== m.from) st = { cycle: m.from, sent: [] };
  const due = LEVELS.filter((l) => m.total >= l && !st.sent.includes(l));
  const out = { total: m.total, from: m.from, sent: [], skipped: [] };
  if (!due.length) return out;
  const level = due[due.length - 1];             // two levels passed at once = one email, the higher one
  const addresses = [];
  for (const name of to) {
    const u = await db.prepare('SELECT email FROM crm_users WHERE active = 1 AND display_name = ?').get(String(name));
    if (u && u.email) addresses.push(u.email);
  }
  if (!addresses.length) { out.skipped.push('nobody to send to'); return out; }
  const r = await send({ to: addresses, ...alarmText(m, level) });
  if (r && r.ok) {
    st.sent.push(...due);
    await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES (?, ?, ?, ?)
      ON CONFLICT (name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at, detail = excluded.detail`)
      .run(STATE, JSON.stringify(st), now.toISOString(), JSON.stringify({ total: m.total }));
    out.sent.push(level);
  } else out.skipped.push((r && r.why) || 'not sent');
  return out;
}
