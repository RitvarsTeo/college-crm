// NO NOTIFICATIONS ON WEEKENDS (his words 21.12.2026: "dont send notifications on weekends", "please disable notifications sent
// on weekend days"). Saturday and Sunday by Riga time, nothing Intake sends to staff by itself goes out: the staff emails of
// the outbox (src/notify.js drain), the database traffic alarm (api/cron/egress-report.js), the feedback email (held in the
// outbox) and the call pop-up pushes (src/webpush.js knock; a pop-up for a call is useless on Monday, so it is not kept).
// What is held waits in the outbox and goes with the first run on Monday, once per key, and only if it is still true then.
// Emails that staff send themselves, and anything to students or clients, are not touched here.

const dayOf = (at) => new Date(at).toLocaleDateString('en-US', { timeZone: 'Europe/Riga', weekday: 'short' });

/** Saturday or Sunday in Riga. */
export function isWeekend(at = new Date()) {
  const d = dayOf(at);
  return d === 'Sat' || d === 'Sun';
}

/** Hours from `fromIso` to `now`, weekend hours left out: how old a held notification is when Monday comes. */
export function hoursOutsideWeekend(fromIso, now = new Date()) {
  const a = Date.parse(fromIso), b = new Date(now).getTime();
  if (!Number.isFinite(a) || !(b > a)) return 0;
  const STEP = 5 * 60000;
  let ms = 0;
  for (let t = a; t < b && t < a + 21 * 86400000; t += STEP) if (!isWeekend(t)) ms += Math.min(STEP, b - t);
  return ms / 3600000;
}
