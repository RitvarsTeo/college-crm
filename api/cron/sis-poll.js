// Vercel Cron target, every 5 minutes (Agent step 2, his pick 17.12.2026; the SIS team's intake-agent.md: no webhooks,
// poll updatedSince every 5 minutes). The LIGHT SIS run: only what changed since the bookmark is stored and placed, the
// document checklist with it. The daily full run (api/cron/sis-sync.js) keeps the catch-ups. A minute with nothing new
// reads the bookmark and writes nothing.
//
// THIS ROUTE IS A PUBLIC URL, guarded by CRON_SECRET exactly like the other cron routes. The SIS token goes only in the
// Authorization header of the request to the SIS and is never printed.

import { authoriseCron, sendJson } from '../../lib/pbx.js';
import { redactSis } from '../../lib/sis.js';
import { cronDb } from '../../src/crondb.js';
import { syncSis } from '../../src/sync.js';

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
  try {
    const db = await cronDb(process.env, 'cron:sis-poll');
    const result = await syncSis(db, { light: true });
    if (result.ran && result.fetched) console.log(`[sis-poll] fetched ${result.fetched}, stored ${result.stored}, linked ${result.linked}`);
    sendJson(res, 200, result);
  } catch (err) {
    const message = redactSis(err && err.message ? err.message : 'poll failed', process.env.SIS_API_TOKEN);
    console.error(`[sis-poll] ${message}`);
    // a 429 from the SIS is not our failure: the next run simply tries again
    sendJson(res, err && err.status === 429 ? 200 : 502, { ok: false, error: message });
  }
}
