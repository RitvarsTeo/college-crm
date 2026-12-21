// Scheduled target: the early warning on the database traffic (patch 214, 01.12.2026, his pick "A: own meter"; src/egressreport.js).
// Once a day: adds up the month so far and emails the people in config egressAlarm.to when it first passes 2.5 GB and 4 GB.
// THIS ROUTE IS A PUBLIC URL: it needs `Authorization: Bearer $CRON_SECRET`, and refuses everything when that is not set.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authoriseCron, sendJson } from '../../lib/pbx.js';
import { sendMail } from '../../lib/notify.js';
import { cronDb } from '../../src/crondb.js';
import { meterFlush } from '../../src/meter.js';
import { egressAlarm } from '../../src/egressreport.js';
import { isWeekend } from '../../src/weekend.js';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));

export default async function handler(req, res) {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'POST') { sendJson(res, 405, { error: 'Method not allowed' }); return; }
  const auth = authoriseCron(req.headers && req.headers.authorization);
  if (!auth.ok) { sendJson(res, auth.status, { error: auth.error }); return; }
  try {
    const db = await cronDb(process.env, 'cron:egress-report');
    await meterFlush(db, { force: true });
    const out = await egressAlarm(db, { to: (CFG.egressAlarm && CFG.egressAlarm.to) || [], send: (mail) => (isWeekend() ? { ok: false, why: 'weekend: held until Monday' } : sendMail(db, mail)) });
    console.log(`[egress] month from ${out.from}: ${(out.total / 1e9).toFixed(2)} GB; sent ${out.sent.join(',') || '-'}${out.skipped.length ? '; ' + out.skipped.join('; ') : ''}`);
    sendJson(res, 200, { job: 'egress-report', ...out });
  } catch {
    sendJson(res, 500, { ok: false, job: 'egress-report', error: 'the report failed' });
  }
}
