// Scheduled target: the Grand Opening deadline reminders (patch 152, 16.11.2026; src/tcgopass.js sendReminders). The owner: "This
// weeks Thursday 17.00. Have them max two reminders. One before the min needed time to complete the task. and one 24h earlier".
// Every 10 minutes 08:00-17:50 Riga time; each reminder goes at most once per list owner (tc_go_reminders), from Intake's
// connected sender (lib/notify.js sendMail), only to an owner with companies still to decide or people passed to him.
// THE FRIDAY AUTO-WAIVER (his pick 16.12.2026; src/tcmylist.js autoWaiver) rides on this cron: from Fri 18.12.2026 10:00 Riga time
// every contact still undecided on a director's list goes to Waiver, once; before that it reads nothing.
// THIS ROUTE IS A PUBLIC URL: it needs `Authorization: Bearer $CRON_SECRET`, and refuses everything when that is not set.
import { authoriseCron, sendJson } from '../../lib/pbx.js';
import { sendMail } from '../../lib/notify.js';
import { cronDb } from '../../src/crondb.js';
import { sendReminders } from '../../src/tcgopass.js';
import { autoWaiver, openCounts } from '../../src/tcmylist.js';
import { isWeekend } from '../../src/weekend.js';

// NO NOTIFICATIONS ON WEEKENDS (his words 21.12.2026, src/weekend.js): on Saturday and Sunday (Riga) the reminders are not run at
// all (a refused send would be marked done and never tried again); the first weekday run decides by its own rules
export async function remindersRun(db, { now = new Date(), send } = {}) {
  if (isWeekend(now)) return { ok: true, sent: 0, why: 'weekend: no notifications' };
  return sendReminders(db, (code) => openCounts(db, code), send);
}

export default async function handler(req, res) {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'POST') { sendJson(res, 405, { error: 'Method not allowed' }); return; }
  const auth = authoriseCron(req.headers && req.headers.authorization);
  if (!auth.ok) { sendJson(res, auth.status, { error: auth.error }); return; }
  try {
    const db = await cronDb(process.env, 'cron:go-reminders');
    const out = await remindersRun(db, { send: (mail) => sendMail(db, mail) });
    const waiver = await autoWaiver(db);
    sendJson(res, 200, { job: 'go-reminders', ...out, autoWaiver: waiver });
  } catch (err) {
    sendJson(res, 500, { ok: false, job: 'go-reminders', error: 'the reminders failed' });
  }
}
