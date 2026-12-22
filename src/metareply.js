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

// WHO WROTE (22.12.2026, he asked why Instagram cards show random numbers): Meta sends only the person's numeric id.
// With the same Page token Intake asks Meta, read-only, for their name: Instagram GET /<id>?fields=name,username,
// Messenger GET /<id>?fields=first_name,last_name. The name goes to contact_name, @username to contact_handle (which
// Make a lead falls back to), only while the card has no name yet. No token, or Meta says no: nothing changes and the
// card reads "Instagram user ...1234" (metaWhoLabel), never the bare long number.
export async function lookupMetaProfile(channel, id, { env = process.env, fetchImpl = fetch } = {}) {
  const token = env[META_SEND_TOKEN];
  if (!token || !id || !/^\d+$/.test(String(id))) return null;
  const fields = channel === 'instagram' ? 'name,username' : 'first_name,last_name';
  try {
    const res = await fetchImpl(`${graph(env)}/${encodeURIComponent(id)}?fields=${fields}`,
      { method: 'GET', headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const p = JSON.parse(await res.text());
    const name = String(p.name || [p.first_name, p.last_name].filter(Boolean).join(' ') || '').trim().slice(0, 120) || null;
    const username = String(p.username || '').trim().replace(/^@/, '').slice(0, 60) || null;
    return name || username ? { name, username } : null;
  } catch { return null; }
}

/** Names one Meta card that has no name yet. -> { named: true, name, username } or { named: false }. */
export async function nameMetaCard(db, inboundId, opts = {}) {
  const card = await db.prepare('SELECT id, channel, thread_key, contact_name FROM inbound WHERE id = ?').get(Number(inboundId));
  if (!card || card.contact_name || !META_REPLY_CHANNELS.includes(card.channel)) return { named: false };
  const p = await lookupMetaProfile(card.channel, card.thread_key, opts);
  if (!p) return { named: false };
  await db.prepare('UPDATE inbound SET contact_name = ?, contact_handle = COALESCE(?, contact_handle) WHERE id = ? AND contact_name IS NULL')
    .run(p.name || '@' + p.username, p.username ? '@' + p.username : null, card.id);
  return { named: true, ...p };
}

/** Once, after the token is in: every open Instagram/Messenger card without a name. -> { cards, named } */
export async function backfillMetaNames(db, opts = {}) {
  const rows = await db.prepare(`SELECT id FROM inbound WHERE channel IN ('instagram','messenger','facebook') AND state = 'new'
    AND contact_name IS NULL ORDER BY id`).all();
  let named = 0;
  for (const r of rows) if ((await nameMetaCard(db, r.id, opts)).named) named += 1;
  return { cards: rows.length, named };
}

/** What a card says while it has no name: "Instagram user ...1234", never the bare long number. */
export const metaWhoLabel = (channel, id) => `${META_REPLY_LABEL[channel] || 'Meta'} user${id ? ' …' + String(id).slice(-4) : ''}`;

/** The same box on the person page (MASTER 22.12.2026, HIS PICK B): the person's newest Instagram or Messenger card. */
export async function personMetaReply(db, personId, { env = process.env, now = new Date() } = {}) {
  const card = await db.prepare(`SELECT id, channel FROM inbound WHERE person_id = ? AND channel IN ('instagram','messenger','facebook')
    AND thread_key IS NOT NULL ORDER BY received_at DESC, id DESC`).get(personId);
  if (!card) return null;
  const w = await replyWindow(db, card.id, now);
  return { inboundId: Number(card.id), label: META_REPLY_LABEL[card.channel], since: w.since, until: w.until, open: w.open,
    connected: metaReplyConnected(env) };
}
