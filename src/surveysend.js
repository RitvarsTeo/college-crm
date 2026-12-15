// SENDING THE SURVEYS (Agent phase 0, 15.12.2026; src/surveys.js). OFF BY DEFAULT AND FAILS CLOSED: an invite goes out only
// when ALL of these hold, else nothing is built, sent or written:
//   SURVEYS_SEND=on            the switch (any other value, or none, is off)
//   APP_ORIGIN                 the app's own address, for the link (src/apporigin.js)
//   edu@ connected for sending the same stored edu@ sign-in with gmail.send as the reply box (src/edusend.js)
// Run by the daily cron api/cron/surveys.js. Each invite gets its token here: 32 random bytes in the email, only the
// SHA-256 in the database. Sent from edu@ as a new message (not into a thread); History says "Survey sent from edu@".
// An invite is sent only while the person is still at that stage and within 14 days of the move: an old move, or one
// that was undone, never mails anybody.
import { eduSender, buildMessage, OFF as EDU_OFF } from './edusend.js';
import { appOrigin } from './apporigin.js';
import { logEvent, AUTOMATIC } from './history.js';
import { hashToken, newToken, TTL_DAYS } from './surveys.js';

export const SEND_ENV = 'SURVEYS_SEND';
export const FRESH_DAYS = 14;
export const surveysSendOn = (env = process.env) => String(env[SEND_ENV] || '').trim().toLowerCase() === 'on';
const STAGE_OF = { admitted: 'Admitted', not_proceeding: 'Not proceeding' };
const EMAIL_RE = /^[^\s@<>,;"()\\]+@[^\s@<>,;"()\\]+\.[^\s@<>,;"()\\]+$/;

export function surveyMail(kind, link) {
  if (kind === 'not_proceeding') {
    return { subject: 'Novikontas Academy: one question',
      text: `Hello,\n\nThank you for your interest in Novikontas Academy. Could you tell us in a few words why your application did not go ahead? It helps us do better.\n\n${link}\n\nThe link works once, for ${TTL_DAYS} days.\n\nNovikontas Academy Admissions` };
  }
  return { subject: 'Novikontas Academy: three short questions',
    text: `Hello,\n\nCongratulations on your admission to Novikontas Academy. Could you answer three short questions about how applying went? It takes about two minutes and helps us make it easier for the next students.\n\n${link}\n\nThe link works once, for ${TTL_DAYS} days.\n\nNovikontas Academy Admissions` };
}

/** Sends the queued invites. { off, why } when switched off; else { sent, skipped, failed }. `sender` is injected by tests. */
export async function sendDueSurveys(db, { env = process.env, sender = null, now = new Date(), limit = 20 } = {}) {
  if (!surveysSendOn(env)) return { off: true, why: `${SEND_ENV} is not on`, sent: 0 };
  const origin = appOrigin(env);
  if (!origin) return { off: true, why: 'APP_ORIGIN is not set', sent: 0 };
  const s = sender || eduSender(db, { env });
  if (!(await s.state()).on) return { off: true, why: EDU_OFF, sent: 0 };
  const since = new Date(now.getTime() - FRESH_DAYS * 86400000).toISOString();
  const rows = await db.prepare(`SELECT si.id, si.person_id, si.kind, pe.email, pe.status FROM survey_invites si JOIN people pe ON pe.id = si.person_id
    WHERE si.sent_at IS NULL AND si.created_at >= ? ORDER BY si.id LIMIT ?`).all(since, Math.max(1, Math.min(100, Number(limit) || 20)));
  if (!rows.length) return { sent: 0, skipped: 0, failed: 0 };
  const tok = await s.token();
  if (tok.why) return { off: true, why: tok.why, sent: 0 };
  let sent = 0, skipped = 0, failed = 0;
  for (const r of rows) {
    const to = String(r.email || '').trim().toLowerCase();
    if (r.status !== STAGE_OF[r.kind] || !to || !EMAIL_RE.test(to) || /@novikontas\./i.test(to)) { skipped += 1; continue; }
    const token = newToken();
    const at = now.toISOString();
    const expires = new Date(now.getTime() + TTL_DAYS * 86400000).toISOString();
    // the hash first, on the row still unsent; taken back if the send fails, so a link never exists without its row
    const w = await db.prepare('UPDATE survey_invites SET token_hash = ?, sent_at = ?, expires_at = ? WHERE id = ? AND sent_at IS NULL')
      .run(hashToken(token), at, expires, r.id);
    if (!(Number(w.changes) > 0)) { skipped += 1; continue; }
    const { subject, text } = surveyMail(r.kind, `${origin}/s/${token}`);
    const raw = Buffer.from(buildMessage({ to, subject, text, date: now }), 'utf8').toString('base64url');
    let res;
    try { res = await s.send({ raw, threadId: null }, tok.token); } catch { res = { ok: false }; }
    if (!res || !res.ok) {
      await db.prepare('UPDATE survey_invites SET token_hash = NULL, sent_at = NULL, expires_at = NULL WHERE id = ?').run(r.id);
      failed += 1; continue;
    }
    await logEvent(db, { personId: r.person_id, kind: 'email', channel: 'gmail', direction: 'out', at, origin: AUTOMATIC, actor: 'Intake',
      subject: 'Survey sent from edu@' });
    sent += 1;
  }
  return { sent, skipped, failed };
}
