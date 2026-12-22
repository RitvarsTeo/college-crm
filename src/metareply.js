// REPLY ON INSTAGRAM AND MESSENGER FROM INTAKE (HIS PICK 22.12.2026 "Ja, buvet", the box "B: Reply button").
// A person presses Reply on Instagram on the Inbox card, writes, and Intake sends it as the Page:
//   POST graph.facebook.com/<version>/me/messages  { recipient: { id: <their id> }, messaging_type: 'RESPONSE', message: { text } }
// with the Page access token (process.env.META_PAGE_ACCESS_TOKEN: the NAME only in the source; sent only in the
// Authorization header, never in a URL, never returned, logged or thrown).
// - Meta lets a business answer for 24 hours after the person's last message; outside it nothing is sent.
// - No token = nothing is sent (fails closed) and the card says Instagram replies are not connected.
// - Sent: the reply goes through receive() as OUR reply (src/intake.js ownMetaReply): a line on the card with its text, a
//   History line "Novikontas replied on Instagram", and it counts as our answer. Meta's echo of the same message carries the
//   same message id and is then a duplicate.
import { receive } from './intake.js';

export const META_SEND_TOKEN = 'META_PAGE_ACCESS_TOKEN';
export const WINDOW_HOURS = 24;
export const MAX_TEXT = 1000;   // Instagram's limit for one text message
export const META_REPLY_CHANNELS = ['instagram', 'messenger', 'facebook'];
export const META_REPLY_LABEL = { instagram: 'Instagram', messenger: 'Messenger', facebook: 'Messenger' };
const GRAPH = 'https://graph.facebook.com/v25.0';
const graph = (env) => env.META_GRAPH_BASE || GRAPH;

export const metaReplyConnected = (env = process.env) => Boolean(env[META_SEND_TOKEN]);

/** The 24-hour window of one card: from their last message (never our reply). */
export async function replyWindow(db, inboundId, now = new Date()) {
  const card = await db.prepare('SELECT id, received_at FROM inbound WHERE id = ?').get(Number(inboundId));
  if (!card) return null;
  const last = await db.prepare(`SELECT MAX(received_at) AS t FROM inbound_line WHERE inbound_id = ? AND kind <> 'reply'`).get(card.id);
  const since = (last && last.t) || card.received_at;
  const until = new Date(Date.parse(since) + WINDOW_HOURS * 3600000).toISOString();
  return { since, until, open: Date.parse(until) > now.getTime() };
}

const clean = (text, token) => {
  let out = String(text ?? '');
  if (token) out = out.split(token).join('[redacted]');
  return out.replace(/(Bearer\s+)\S+/gi, '$1[redacted]').replace(/access_token=[^&\s"]+/gi, 'access_token=[redacted]');
};

/** Sends one reply. -> { ok, mid, id } or { error, status }. Never throws, never returns the token. */
export async function sendMetaReply(db, { inboundId, text, by = null, env = process.env, fetchImpl = fetch, now = new Date() }) {
  const card = await db.prepare('SELECT id, channel, thread_key, state FROM inbound WHERE id = ?').get(Number(inboundId));
  if (!card) return { error: 'not found', status: 404 };
  if (!META_REPLY_CHANNELS.includes(card.channel)) return { error: 'only an Instagram or Messenger card can be answered here', status: 400 };
  if (!card.thread_key) return { error: 'this card does not say who to answer', status: 400 };
  const words = String(text ?? '').trim();
  if (!words) return { error: 'write a reply first', status: 400 };
  if (words.length > MAX_TEXT) return { error: `a reply is at most ${MAX_TEXT} characters`, status: 400 };
  const token = env[META_SEND_TOKEN];
  if (!token) return { error: `${META_REPLY_LABEL[card.channel]} replies are not connected yet`, status: 503, notConnected: true };
  const w = await replyWindow(db, card.id, now);
  if (!w.open) return { error: `${META_REPLY_LABEL[card.channel]} lets us answer for 24 hours after their last message; closed since ${w.until}`, status: 409, window: w };
  let res;
  try {
    res = await fetchImpl(graph(env) + '/me/messages', { method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ recipient: { id: card.thread_key }, messaging_type: 'RESPONSE', message: { text: words } }) });
  } catch (err) { return { error: 'Meta did not answer: ' + clean(err && err.message, token), status: 502 }; }
  let out = null, raw = '';
  try { raw = await res.text(); out = JSON.parse(raw); } catch { /* not JSON */ }
  if (!res.ok || !out || !out.message_id) {
    const said = clean((out && out.error && out.error.message) || raw, token).replace(/\s+/g, ' ').trim().slice(0, 200);
    return { error: `Meta refused the reply (${res.status})${said ? ': ' + said : ''}`, status: 502 };
  }
  const r = await receive(db, { channel: card.channel, externalId: String(out.message_id), threadKey: card.thread_key,
    receivedAt: now.toISOString(), body: words, ownReply: true, actor: by || null });
  return { ok: true, mid: String(out.message_id), id: card.id, recorded: !r.noCard };
}
