// THE PHONE WATCH (his pick 17.12.2026, after the F8 finding: TeleGroup's pushed call events stopped at 06:47 UTC and
// nobody could see it). Two things, each said on its own:
//   PUSHES  the call events TeleGroup sends us (src/phoneevent.js). No pushed event for SILENT_WORK_MINUTES of WORKING
//           time (Mon-Fri 08:00-17:00 Riga, public holidays aside) = a warning on Home and Calls, and one email to the
//           admins the same day (src/notify.js queueAdmin), once per silence.
//   PULL    the call list we read every minute, the safety net (src/sync.js syncPbx). Its own down state (sync_state
//           pbx_down_since: where the last good pull ended, the error) is shown as it is; a push never ends it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { localDate, localMidnight, WORK_FROM_MIN, WORK_TO_MIN } from './bizday.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));

export const SILENT_WORK_MINUTES = 120;
export const PBX_DOWN = 'pbx_down_since';
// Latvian public holidays (days off) 2026-2027, with the moved days off the law names. config phoneWatch.holidays
// (a list of YYYY-MM-DD) replaces the list when set.
export const LV_HOLIDAYS = [
  '2026-01-01', '2026-04-03', '2026-04-06', '2026-05-01', '2026-05-04', '2026-06-23', '2026-06-24', '2026-11-18',
  '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-31',
  '2027-01-01', '2027-03-26', '2027-03-29', '2027-05-01', '2027-05-04', '2027-06-23', '2027-06-24', '2027-11-18',
  '2027-12-24', '2027-12-25', '2027-12-26', '2027-12-31',
];
const holidays = () => new Set((CFG.phoneWatch && Array.isArray(CFG.phoneWatch.holidays)) ? CFG.phoneWatch.holidays : LV_HOLIDAYS);

/** A working day in Riga: Monday to Friday and not a public holiday. `ymd` = YYYY-MM-DD. */
export function isWorkDay(ymd, off = holidays()) {
  const [y, m, d] = ymd.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return wd >= 1 && wd <= 5 && !off.has(ymd);
}

/** Minutes of working time (Mon-Fri 08:00-17:00 Riga, holidays aside) between two instants. */
export function workMinutesBetween(fromIso, toIso, off = holidays()) {
  const a = Date.parse(fromIso), b = Date.parse(toIso);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return 0;
  let total = 0;
  let ymd = localDate(new Date(a));
  for (let i = 0; i < 400; i++) {
    const [y, m, d] = ymd.split('-').map(Number);
    const start = Date.parse(localMidnight(y, m, d));
    if (start > b) break;
    if (isWorkDay(ymd, off)) {
      const s = Math.max(a, start + WORK_FROM_MIN * 60000), e = Math.min(b, start + WORK_TO_MIN * 60000);
      if (e > s) total += (e - s) / 60000;
    }
    ymd = localDate(new Date(Date.parse(localMidnight(y, m, d + 1)) + 3600000));
  }
  return Math.floor(total);
}

/** The watch, read only: { push: { lastAt, workMinutes, silent }, pull: { down, since, error, lastTry } }. */
export const RELAY_FRESH_MINUTES = 30;
// THE LAST SIGN OF LIFE (21.12.2026: the alarm went out at 09:40 UTC while TeleGroup was pushing all along; only the
// Academy lines had no call for 2 working hours, and Training Centre / Energy pushes land in call_routes, not call_events).
// Calls ARE coming in when any of these is recent: an Academy pushed event, a pushed event of any line (call_routes), or a
// read of the call list by the office PC relay (pbx_relay). The alarm counts from the newest of the three.
export async function lastSignOfLife(db) {
  const one = async (sql) => { const r = await db.prepare(sql).get(); return r && r.t ? String(r.t) : null; };
  const pushAt = await one("SELECT MAX(received_at) AS t FROM call_events WHERE source = 'provider'");
  const routeAt = await one('SELECT MAX(at) AS t FROM call_routes');
  const relayAt = await one("SELECT ran_at AS t FROM sync_state WHERE name = 'pbx_relay'");
  const all = [pushAt, routeAt, relayAt].filter((x) => Number.isFinite(Date.parse(x)));
  const lastAt = all.length ? all.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a)) : null;
  return { lastAt, pushAt, routeAt, relayAt };
}
export async function phoneWatch(db, { now = new Date() } = {}) {
  const sign = await lastSignOfLife(db);
  const lastAt = sign.lastAt;
  const workMinutes = lastAt ? workMinutesBetween(lastAt, now.toISOString()) : 0;
  const down = await db.prepare('SELECT value, ran_at, detail FROM sync_state WHERE name = ?').get(PBX_DOWN);
  let error = null;
  try { error = down && down.detail ? (JSON.parse(down.detail).error || null) : null; } catch { error = null; }
  // the office PC relay (his pick 17.12.2026, src/sync.js relayCalls): a relay in the last 30 minutes means the call list
  // IS being read, whatever the Vercel pull says
  const relay = await db.prepare("SELECT ran_at FROM sync_state WHERE name = 'pbx_relay'").get();
  const relayAt = relay && relay.ran_at ? relay.ran_at : null;
  const relayFresh = Boolean(relayAt) && now.getTime() - Date.parse(relayAt) <= RELAY_FRESH_MINUTES * 60000;
  return {
    push: { lastAt, workMinutes, silent: Boolean(lastAt) && workMinutes >= SILENT_WORK_MINUTES,
      academyAt: sign.pushAt, routeAt: sign.routeAt },
    pull: { down: Boolean(down && down.value) && !relayFresh, since: down ? down.value : null, error, lastTry: down ? down.ran_at : null,
      relayAt, relayFresh },
  };
}

/** The admins' sign-in addresses: config accounts whose first name is in config admins. Never written anywhere else. */
export function adminAddresses(cfg = CFG) {
  const admins = new Set((cfg.admins || []).map((a) => String(a).trim().toLowerCase()));
  return [...new Set((cfg.accounts || []).filter((x) => x && x.email && admins.has(String(x.name || '').trim().split(/\s+/)[0].toLowerCase()))
    .map((x) => String(x.email).trim().toLowerCase()))];
}
