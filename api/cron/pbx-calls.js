// Vercel Cron target (once a day on Hobby, every 5 minutes on Pro): every PBX call
// since the last run, fetched in 15-minute pieces (src/sync.js). A call already
// stored is skipped by its uniqueid. What happens to each call is in
// src/sync.js: a known caller is logged on the person, an unknown one goes to the
// Inbox.
//
// THIS ROUTE IS A PUBLIC URL. Vercel sends `Authorization: Bearer $CRON_SECRET`
// on a scheduled invocation; anything without it is refused. If CRON_SECRET is
// not configured the route refuses everything rather than running open.
//
// NOTHING HERE PRINTS A SECRET. The only URL this file is allowed to log is the
// redacted one the poller hands back.

import { authoriseCron, redact, sendJson } from '../../lib/pbx.js';
import { cronDb } from '../../src/crondb.js';
import { inWorkHours } from '../../src/bizday.js';
import { syncPbx } from '../../src/sync.js';
import { settleCallsWithoutEnd } from '../../src/phoneevent.js';

export default async function handler(req, res) {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const auth = authoriseCron(req.headers?.authorization);
  if (!auth.ok) {
    sendJson(res, auth.status, { error: auth.error });
    return;
  }

  // Only 08:00-17:00 Latvian time (the owner, 29.10.2026), before the database is opened: outside it the
  // database sleeps, and the first run of the morning catches up from the bookmark.
  if (!inWorkHours()) {
    sendJson(res, 200, { ok: true, ran: false, channel: 'phone', why: 'outside 08:00-17:00 Latvian time' });
    return;
  }

  try {
    const db = await cronDb(process.env, 'cron:pbx-calls');
    // patch 218: an answered call whose end never came is settled after 2 hours (src/phoneevent.js). First, and on its
    // own, so the pull below failing (TeleGroup refuses it since 13.11) never stops it.
    const noEnd = await settleCallsWithoutEnd(db).catch((err) => ({ error: redact(err && err.message ? err.message : 'failed') }));
    if (noEnd.settled || noEnd.error) console.log(`[pbx] answered calls with no end: ${noEnd.error ? 'failed: ' + noEnd.error : noEnd.settled + ' settled (' + noEnd.history + ' history only)'}`);
    const result = await syncPbx(db);
    if (result.ran) {
      // Riga times, because that is the clock the window was built on
      console.log(`[pbx] ${result.window.from} -> ${result.window.to} ${result.window.zone}: `
        + `fetched ${result.fetched}, kept ${result.kept}, logged ${result.logged}, inbox ${result.inbox}, `
        + `already had ${result.seen}, pieces ${result.pieces}${result.caughtUp ? '' : ', NOT caught up yet'}`);
    }
    sendJson(res, 200, result);
  } catch (err) {
    const message = redact(err && err.message ? err.message : 'poll failed');
    console.error(`[pbx] ${message}`);
    sendJson(res, 502, { ok: false, error: message });
  }
}
