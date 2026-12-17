// Vercel Cron target, every 10 minutes in the working day (Agent step 3, his pick D3 17.12.2026): reply drafts made by
// themselves for new real Academy enquiries (src/agentdrafts.js). Fails closed without both Agent gates. A draft only
// waits in the reply box on the person page; staff press Send.
//
// THIS ROUTE IS A PUBLIC URL, guarded by CRON_SECRET exactly like the other cron routes.

import { authoriseCron, sendJson } from '../../lib/pbx.js';
import { cronDb } from '../../src/crondb.js';
import { runAutoDrafts } from '../../src/agentdrafts.js';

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
    const db = await cronDb(process.env, 'cron:agent-drafts');
    const result = await runAutoDrafts(db);
    if (result.ran && result.found) console.log(`[agent-drafts] found ${result.found}, drafted ${result.drafted}, handovers ${result.handovers}, skipped ${result.skipped}`);
    sendJson(res, 200, result);
  } catch (err) {
    console.error('[agent-drafts] run failed');
    sendJson(res, 502, { ok: false, error: 'the run failed' });
  }
}
