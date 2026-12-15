// Vercel Cron target, once a week (Monday morning): the Agent's analyst (Agent phase 1, 15.12.2026; src/agent.js).
//
// THIS ROUTE IS A PUBLIC URL, guarded by CRON_SECRET exactly like the other cron routes. OFF BY DEFAULT: without
// ANTHROPIC_API_KEY it answers at once, opens no database and builds no client. With it, only anonymised aggregates go
// to the Claude API (the analyst never reads names, addresses, numbers or message text).

import { authoriseCron, sendJson } from '../../lib/pbx.js';
import { cronDb } from '../../src/crondb.js';
import { runAnalyst, agentState, NOT_CONNECTED } from '../../src/agent.js';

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
  if (!agentState(process.env).connected) {
    sendJson(res, 200, { off: true, why: NOT_CONNECTED });
    return;
  }
  try {
    const db = await cronDb(process.env, 'cron:agent-weekly');
    const r = await runAnalyst(db);
    console.log(`[agent-weekly] ${r.status}${r.run && r.run.error ? ': ' + r.run.error : ''}`);
    sendJson(res, r.status === 200 ? 200 : 502, { ok: r.status === 200, error: r.error || (r.run && r.run.error) || null });
  } catch {
    sendJson(res, 502, { ok: false, error: 'the analyst run failed' });
  }
}
