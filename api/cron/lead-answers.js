// Vercel Cron target, once a day: fetch the answers of every Meta and LinkedIn lead that arrived
// with ids only and could not be filled at once (no token yet, the provider down). src/leadanswers.js.
//
// THIS ROUTE IS A PUBLIC URL, guarded by CRON_SECRET exactly like the other cron routes. The
// provider tokens go only in the Authorization header of the calls to Meta and LinkedIn.

import { authoriseCron, sendJson } from '../../lib/pbx.js';
import { cronDb } from '../../src/crondb.js';
import { retryLeadAnswers } from '../../src/leadanswers.js';
import { asideAnsweredWithInfo } from '../../src/intake.js';
import { sendDueSurveys, surveysSendOn } from '../../src/surveysend.js';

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
    const db = await cronDb(process.env, 'cron:lead-answers');
    const result = await retryLeadAnswers(db);
    console.log(`[lead-answers] tried ${result.tried}, filled ${result.filled}, still pending ${result.pending}`);
    // patch 222 (audit 10.12.2026, data traffic): answered with information, no write-back in seven days -> set aside by
    // Intake. Rides this existing once-a-day run: one SELECT a day, no new cron, no new scan loop (src/intake.js).
    try { result.answeredAside = (await asideAnsweredWithInfo(db)).setAside; }
    catch { result.answeredAside = 'failed'; }
    // Agent phase 0 (15.12.2026): the queued survey invites ride this once-a-day run too (no new cron). Off unless
    // SURVEYS_SEND=on, and then only with edu@ connected for sending (src/surveysend.js); off reads nothing.
    if (surveysSendOn(process.env)) {
      try { result.surveys = await sendDueSurveys(db); }
      catch { result.surveys = 'failed'; }
    }
    sendJson(res, 200, result);
  } catch {
    sendJson(res, 502, { ok: false, error: 'the retry failed' });
  }
}
