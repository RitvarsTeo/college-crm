// Reading edu@novikontas.org, without an administrator being present.
//
// config/channels.json has declared `/api/cron/gmail-poll` as this channel's
// path since the register was written. The route did not exist - found on
// 24.09.2026 by checking every declared path against the filesystem. A promised
// endpoint that was never built is worse than an absent one, because the
// register reads as ready.
//
// This is everything that does NOT need the Workspace administrator. When they
// finally grant domain-wide delegation, the only change is that
// GMAIL_SERVICE_ACCOUNT_JSON stops being empty. Nothing here is rewritten.
//
// The two mechanisms, and why both exist:
//   push  - Gmail tells Pub/Sub the mailbox changed, Pub/Sub posts to us. Fast,
//           but it only says "something changed", never what. We still fetch.
//   poll  - we ask every few minutes. Slower, and it is the fallback, because a
//           watch EXPIRES after seven days and its expiry is silent. A channel
//           that goes quiet must not look like a channel with no email.
//
// NOTHING HERE PRINTS A SECRET. The service account key is read as a whole and
// never logged, and no function returns it.

import crypto from 'node:crypto';
import { isTildaSender, tildaFieldsOf } from '../src/tildamail.js';

export const MAILBOX = 'edu@novikontas.org';
export const SCOPES = ['https://www.googleapis.com/auth/gmail.readonly'];
export const EDU_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
// WRITE FROM EDU@ (HIS PICK 07.12.2026): option B's connect asks for reading and sending. SCOPES (option A, the service
// account) stays read only. A token connected before this keeps reading; it sends only after edu@ connects again.
export const CONNECT_SCOPES = [...SCOPES, EDU_SEND_SCOPE];
export const KEY_ENV = 'GMAIL_SERVICE_ACCOUNT_JSON';
export const WATCH_DAYS = 7;
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const API = 'https://gmail.googleapis.com/gmail/v1/users/' + encodeURIComponent(MAILBOX);

// How far back a poll looks. Longer than the interval on purpose: a late run
// must never leave a gap, and the message id absorbs the repeats.
export const WINDOW_MINUTES = 15;

// ------------------------------------------------------------ credentials --
//
// Read, checked, and never returned. `ready()` answers whether we can talk to
// Google at all, and says which piece is missing when we cannot.

export function credentials(env = process.env) {
  const rawKey = env[KEY_ENV];
  if (!rawKey) {
    return { ok: false, why: KEY_ENV + ' is not set',
      waitingOn: 'the Google Workspace administrator', missingSecret: true };
  }
  let key;
  try { key = JSON.parse(rawKey); }
  catch { return { ok: false, why: KEY_ENV + ' is not readable JSON' }; }

  for (const field of ['client_email', 'private_key']) {
    if (!key[field]) return { ok: false, why: KEY_ENV + ' has no ' + field };
  }
  // The key itself never leaves this function.
  return { ok: true, clientEmail: key.client_email, _key: key };
}

export function ready(env = process.env) {
  const c = credentials(env);
  return { ok: c.ok, why: c.why || null, waitingOn: c.waitingOn || null,
    mailbox: MAILBOX, scopes: SCOPES,
    // Read-only, deliberately. The CRM never needs to send as this mailbox, and
    // asking for less is the difference between a quick approval and a long one.
    permission: 'read only' };
}

// ------------------------------------------------------------------ auth --
//
// A service account signs its own assertion and swaps it for an access token.
// `sub` is what makes it read a USER's mailbox rather than its own, and that is
// precisely the part an administrator has to allow.

const b64url = (buf) => Buffer.from(buf).toString('base64')
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function buildAssertion(key, { now = new Date(), subject = MAILBOX } = {}) {
  const iat = Math.floor(now.getTime() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const claim = {
    iss: key.client_email,
    sub: subject,                       // the mailbox we are reading, not our own
    scope: SCOPES.join(' '),
    aud: TOKEN_URL,
    iat,
    exp: iat + 3600,
  };
  const body = b64url(JSON.stringify(header)) + '.' + b64url(JSON.stringify(claim));
  const signature = crypto.createSign('RSA-SHA256').update(body).sign(key.private_key);
  return body + '.' + b64url(signature);
}

// ------------------------------------------------ option B (30.09.2026, C5) --
//
// "Sign in once as edu@ and approve read-only access": an OAuth client (GMAIL_OAUTH_CLIENT_ID /
// _SECRET, falling back to the sign-in client GOOGLE_CLIENT_ID / _SECRET) and a refresh token for
// the one mailbox. A stored edu@ sign-in WINS over option A (01.10.2026): Ritvars chose B, and
// GMAIL_SERVICE_ACCOUNT_JSON is already set in Vercel, so the old order meant B could never run.
// With no stored sign-in, option A is tried as before.
//
// THE REFRESH TOKEN is a credential. It is kept in sync_state 'gmail_oauth' ENCRYPTED (AES-256-GCM,
// key derived from CRM_SESSION_SECRET), never in plain text, never returned or logged. Setting
// GMAIL_OAUTH_REFRESH_TOKEN in Vercel instead also works and wins.
export const CONSENT_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const tokenUrl = (env = process.env) => env.GMAIL_TOKEN_URL || TOKEN_URL;
const apiRoot = (env = process.env) => env.GMAIL_API_ROOT || 'https://gmail.googleapis.com/gmail/v1';
export const apiFor = (env = process.env) => apiRoot(env) + '/users/' + encodeURIComponent(MAILBOX);

// GOOGLE'S OWN ERROR CODE from a refusal (security review 07.10.2026, M7), so "refused" says whether the
// sign-in was revoked (invalid_grant) or Google was down. The `error` field ONLY: error_description and
// the message can name a person, and are never read. Letters, digits and _ only, bounded.
export function googleCode(text) {
  let j = null;
  try { j = typeof text === 'string' ? JSON.parse(text) : text; } catch { return ''; }
  const e = j && j.error;
  const code = typeof e === 'string' ? e : e && typeof e === 'object' ? (e.status || e.code) : '';
  return String(code ?? '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 60);
}
export async function googleCodeOf(res) {
  try { return googleCode(await res.text()); } catch { return ''; }
}
export const withCode = (why, code) => (code ? `${why} (${code})` : why);

export function oauthClient(env = process.env) {
  const id = env.GMAIL_OAUTH_CLIENT_ID || env.GOOGLE_CLIENT_ID;
  const secret = env.GMAIL_OAUTH_CLIENT_SECRET || env.GOOGLE_CLIENT_SECRET;
  return id && secret ? { ok: true, id, secret }
    : { ok: false, why: 'GMAIL_OAUTH_CLIENT_ID and GMAIL_OAUTH_CLIENT_SECRET are not set' };
}

const keyOf = (env) => crypto.createHash('sha256').update('gmail-oauth-v1:' + String(env.CRM_SESSION_SECRET || '')).digest();

export async function saveGmailRefreshToken(db, token, env = process.env, { scope = '' } = {}) {
  if (!env.CRM_SESSION_SECRET) throw new Error('CRM_SESSION_SECRET is needed to keep the token encrypted');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyOf(env), iv);
  const ct = Buffer.concat([c.update(String(token), 'utf8'), c.final()]);
  const value = ['g1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
  await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES ('gmail_oauth', ?, ?, ?)
    ON CONFLICT (name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at, detail = excluded.detail`)
    .run(value, new Date().toISOString(), JSON.stringify({ mailbox: MAILBOX, scope: String(scope || '') }));
}

/** What the stored edu@ sign-in was granted (the token reply's scope, kept beside it, 07.12.2026); '' when unknown.
 *  No network. A token set in GMAIL_OAUTH_REFRESH_TOKEN, or kept before 07.12.2026, is unknown = no sending. */
export async function storedGmailScope(db, env = process.env) {
  if (env.GMAIL_OAUTH_REFRESH_TOKEN || !db) return '';
  const row = await db.prepare("SELECT detail FROM sync_state WHERE name = 'gmail_oauth'").get();
  try { return String((JSON.parse((row && row.detail) || '{}') || {}).scope || ''); } catch { return ''; }
}

export async function loadGmailRefreshToken(db, env = process.env) {
  if (env.GMAIL_OAUTH_REFRESH_TOKEN) return env.GMAIL_OAUTH_REFRESH_TOKEN;
  if (!db || !env.CRM_SESSION_SECRET) return null;
  const row = await db.prepare("SELECT value FROM sync_state WHERE name = 'gmail_oauth'").get();
  if (!row || !row.value) return null;
  const [tag, iv, auth, ct] = String(row.value).split('.');
  if (tag !== 'g1') return null;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', keyOf(env), Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(auth, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
  } catch { return null; }                       // another key, or tampered: unreadable, never guessed
}

export async function forgetGmailRefreshToken(db) {
  await db.prepare("DELETE FROM sync_state WHERE name = 'gmail_oauth'").run();
}

export function consentUrl({ env = process.env, state, redirectUri }) {
  const c = oauthClient(env);
  if (!c.ok) return null;
  const u = new URL(CONSENT_URL);
  u.searchParams.set('client_id', c.id);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  // WRITE FROM EDU@ (HIS PICK 07.12.2026, src/edusend.js): connecting edu@ asks for reading AND sending
  u.searchParams.set('scope', CONNECT_SCOPES.join(' '));
  u.searchParams.set('access_type', 'offline');
  u.searchParams.set('prompt', 'consent');
  u.searchParams.set('login_hint', MAILBOX);
  u.searchParams.set('state', state);
  return u.toString();
}

/** The code from the consent screen for tokens, and WHICH mailbox signed in. The caller keeps the
 *  refresh token only when that mailbox is MAILBOX. */
export async function exchangeCode({ env = process.env, code, redirectUri, fetchImpl = fetch }) {
  const c = oauthClient(env);
  if (!c.ok) return { ok: false, why: c.why };
  const res = await fetchImpl(tokenUrl(env), { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: String(code || ''),
      client_id: c.id, client_secret: c.secret, redirect_uri: redirectUri }).toString() });
  if (!res.ok) return { ok: false, why: withCode('Google refused the code', await googleCodeOf(res)) };
  let t;
  try { t = await res.json(); } catch { return { ok: false, why: 'the token reply was not JSON' }; }
  if (!t.refresh_token) return { ok: false, why: 'Google gave no refresh token; connect again' };
  const who = await fetchImpl(apiRoot(env) + '/users/me/profile', { headers: { authorization: 'Bearer ' + t.access_token } });
  if (!who.ok) return { ok: false, why: 'the mailbox could not be read' };
  const profile = await who.json();
  return { ok: true, refreshToken: t.refresh_token, mailbox: String(profile.emailAddress || '').toLowerCase(), scope: String(t.scope || '') };
}

export async function accessToken({ env = process.env, now = new Date(), fetchImpl = fetch, refreshToken = null } = {}) {
  if (refreshToken) {
    const client = oauthClient(env);
    if (!client.ok) return { ok: false, why: client.why };
    const res = await fetchImpl(tokenUrl(env), { method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken,
        client_id: client.id, client_secret: client.secret }).toString() });
    if (!res.ok) return { ok: false, status: res.status, why: withCode('Google refused the stored sign-in; connect edu@ again', await googleCodeOf(res)),
      waitingOn: 'an admin, to connect edu@ again' };
    let t;
    try { t = await res.json(); } catch { return { ok: false, why: 'the token reply was not JSON' }; }
    return { ok: true, token: t.access_token, expiresIn: t.expires_in, how: 'B' };
  }
  const c = credentials(env);
  if (!c.ok) return { ok: false, ...c };

  let assertion;
  try { assertion = buildAssertion(c._key, { now }); }
  catch (e) { return { ok: false, why: 'the private key could not sign: ' + e.message }; }

  const res = await fetchImpl(tokenUrl(env), { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString() });

  const text = await res.text();
  if (!res.ok) {
    // Google says exactly what is wrong here, and the most common answer is
    // that delegation was never granted. Say that plainly instead of "401".
    const hint = /unauthorized_client/.test(text)
      ? 'the administrator has not allowed this service account to read the mailbox'
      : 'Google refused the token request';
    return { ok: false, status: res.status, why: withCode(hint, googleCode(text)), waitingOn: /unauthorized_client/.test(text)
      ? 'the Google Workspace administrator' : null };
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch { return { ok: false, why: 'the token reply was not JSON' }; }
  return { ok: true, token: parsed.access_token, expiresIn: parsed.expires_in };
}

// ------------------------------------------------------------- the window --

export function pollQuery({ now = new Date(), minutes = WINDOW_MINUTES, since = null } = {}) {
  // Gmail's search takes whole seconds since the epoch. `since` (the scheduled run's bookmark)
  // wins over a fixed window: a daily run that asked for 15 minutes missed the rest of the day.
  const from = since && !Number.isNaN(Date.parse(since)) ? Date.parse(since) : now.getTime() - minutes * 60_000;
  const after = Math.floor(from / 1000);
  return `in:inbox after:${after}`;
}

// --------------------------------------------------------------- messages --
//
// What comes back from Gmail is Gmail-shaped: headers as a list, the body
// base64url inside a parts tree. The adapter wants the flat shape, and this is
// the only place that knows about the difference.

export function headerOf(message, name) {
  const list = (message && message.payload && message.payload.headers) || [];
  const found = list.find((h) => String(h.name).toLowerCase() === String(name).toLowerCase());
  return found ? found.value : null;
}

export function plainTextOf(message) {
  const seen = [];
  const walk = (part) => {
    if (!part) return;
    if (part.mimeType === 'text/plain' && part.body && part.body.data) {
      seen.push(Buffer.from(part.body.data, 'base64url').toString('utf8'));
    }
    for (const child of part.parts || []) walk(child);
  };
  walk(message && message.payload);
  // A message with only an HTML part is common. Taking the tags out badly is
  // worse than saying there was no plain text, because the qualifier reads this.
  return seen.length ? seen.join('\n').trim() : null;
}

// THE HTML PART, for Tilda's form emails only (patch 190, src/tildamail.js): they have no plain text at all.
export function htmlOf(message) {
  let found = null;
  const walk = (part) => {
    if (!part || found) return;
    if (part.mimeType === 'text/html' && part.body && part.body.data) { found = Buffer.from(part.body.data, 'base64url').toString('utf8'); return; }
    for (const child of part.parts || []) walk(child);
  };
  walk(message && message.payload);
  return found;
}

// A MASS MAILING SAYS SO IN ITS HEADERS (20.10.2026, after a ShipSpeak newsletter reached the Inbox): List-Unsubscribe
// (RFC 2369), List-Id (RFC 2919) and Precedence (bulk / list / junk). Only what they are, never acted on here: the
// email rule decides (src/intake.js massMailWhy), because a copy sent through one of OUR OWN Google Groups carries
// the same headers and must not count.
export function listHeadersOf(message) {
  const unsubscribe = Boolean(headerOf(message, 'List-Unsubscribe'));
  const id = headerOf(message, 'List-Id');
  const precedence = headerOf(message, 'Precedence');
  if (!unsubscribe && !id && !precedence) return null;
  return { unsubscribe, id: id ? String(id).slice(0, 200) : null, precedence: precedence ? String(precedence).trim().toLowerCase().slice(0, 20) : null };
}

export function toAdapterShape(message) {
  if (!message || !message.id) return null;
  return {
    id: message.id,
    threadId: message.threadId || null,
    date: headerOf(message, 'Date'),
    sender: headerOf(message, 'From'),
    subject: headerOf(message, 'Subject'),
    plaintextBody: plainTextOf(message),
    // patch 190: a Tilda form email's fields, read from its HTML (only for mail from Tilda; never stored as such)
    tilda: isTildaSender(headerOf(message, 'From')) ? tildaFieldsOf(htmlOf(message)) : null,
    attachments: ((message.payload && message.payload.parts) || [])
      .filter((p) => p.filename)
      .map((p) => ({ filename: p.filename, size: (p.body && p.body.size) || 0 })),
    _labels: message.labelIds || [],
    listHeaders: listHeadersOf(message),
    // 08.12.2026 (hidden copy = aside): who the message was openly addressed to, To + Cc, lower case. Never stored;
    // the edu@ rule (src/intake.js hiddenCopyWhy) only asks whether edu@ is among them. No To and no Cc header at all =
    // unknown (null, no ruling); "undisclosed-recipients:;" is a header with no address = [] (a hidden copy).
    recipients: headerOf(message, 'To') == null && headerOf(message, 'Cc') == null ? null
      : [...addressesOf(headerOf(message, 'To')), ...addressesOf(headerOf(message, 'Cc'))].map((a) => String(a).toLowerCase()),
    // patch 222 (his pick 10.12.2026): the To line alone, so mail To training@ with edu@ only in Cc stays with the
    // Training Centre (src/intake.js otherDivisionWhy). Never stored. No To header = null, no ruling.
    toOnly: headerOf(message, 'To') == null ? null : addressesOf(headerOf(message, 'To')).map((a) => String(a).toLowerCase()),
  };
}

// ------------------------------------------------------ the Admissions label --
//
// Q91 (13.10.2026, Ritvars: edu@ mail with the Admissions label is "manually accepted by human. Rest goes through a
// filter."). The label's exact name is not known ("its either admission or admissions"), so it is LOOKED UP, never
// guessed: every user label whose name, or the last part of a nested name ("Leads/Admissions"), is "admission" or
// "admissions", any case. None found is said on the Channels screen, and only the Inbox is read, as before.
export const ADMISSIONS_NAMES = ['admission', 'admissions'];
// How far back the labelled list looks. Longer than any bookmark gap on purpose: a label put on days after the
// message arrived (filtered first, accepted later) is still seen, and a run that could not read the labels is
// caught up by the next one. The message id keeps every repeat a repeat.
export const LABEL_DAYS = 14;

export function admissionsLabels(labels) {
  const is = (n) => ADMISSIONS_NAMES.includes(String(n || '').trim().toLowerCase());
  return (labels || []).filter((l) => l && l.id && (is(l.name) || is(String(l.name || '').split('/').pop())))
    .map((l) => ({ id: String(l.id), name: String(l.name) }));
}

export async function readLabels({ API, headers, fetchImpl }) {
  try {
    const r = await fetchImpl(`${API}/labels`, { headers });
    if (!r || !r.ok) return { ok: false, found: [], why: withCode('Gmail refused the label list', r ? await googleCodeOf(r) : '') };
    const found = admissionsLabels((await r.json()).labels);
    return { ok: true, found, ...(found.length ? {} : { why: 'no label named admission or admissions in edu@' }) };
  } catch { return { ok: false, found: [], why: 'the label list could not be read' }; }
}

// Every message id that carries the Admissions label, archived or not, since `since` (a Date; null = all). For the
// one-off email rule over the waiting cards (src/sync.js emailRuleOnWaitingLive): a labelled card is never set aside.
// Not ok when the sign-in, the label list or any page is refused, so the caller never treats "unread" as "unlabelled".
export async function listLabelledIds({ env = process.env, now = new Date(), fetchImpl = fetch, refreshToken = null,
  since = null, max = 100, maxPages = MAX_PAGES } = {}) {
  const auth = await accessToken({ env, now, fetchImpl, refreshToken });
  if (!auth.ok) return { ok: false, why: auth.why };
  const API = apiFor(env);
  const headers = { authorization: 'Bearer ' + auth.token };
  const labels = await readLabels({ API, headers, fetchImpl });
  if (!labels.ok) return { ok: false, why: labels.why };
  const ids = new Set();
  const q = since ? `after:${Math.floor(since.getTime() / 1000)}` : '';
  for (const l of labels.found) {
    let pageToken = null; let pages = 0;
    do {
      const r = await fetchImpl(`${API}/messages?maxResults=${max}&labelIds=${encodeURIComponent(l.id)}`
        + (q ? `&q=${encodeURIComponent(q)}` : '') + (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''), { headers });
      if (!r || !r.ok) return { ok: false, why: withCode('Gmail refused the labelled list', r ? await googleCodeOf(r) : '') };
      const page = await r.json();
      for (const m of page.messages || []) ids.add(String(m.id));
      pageToken = page.nextPageToken || null;
      pages++;
    } while (pageToken && pages < maxPages);
    if (pageToken) return { ok: false, why: 'the labelled list is longer than one read can take' };
  }
  return { ok: true, ids, names: labels.found.map((l) => l.name) };
}

// ------------------------------------------------------------- the expiry --
//
// A watch lasts seven days and dies quietly. Silence then looks exactly like a
// mailbox nobody wrote to, which is how a channel stops working without anybody
// noticing. The expiry is computed, not assumed, and a caller can ask.

export function watchState({ expiration, now = new Date() } = {}) {
  if (!expiration) return { watching: false, why: 'no watch has been registered' };
  const at = new Date(Number(expiration));
  const daysLeft = (at.getTime() - now.getTime()) / 86_400_000;
  return {
    watching: daysLeft > 0,
    expiresAt: at.toISOString(),
    daysLeft: Math.round(daysLeft * 10) / 10,
    // renewed well before it dies, because renewing late means lost messages
    renewNow: daysLeft < 2,
    why: daysLeft > 0 ? null : 'the watch expired, and Gmail stopped telling us anything',
  };
}

// ----------------------------------------------------------------- the run --
//
// Returns what it did rather than throwing, so a cron route can report the real
// reason. It refuses before making a request when there are no credentials: a
// call that was never made must never be reported as "nothing to do".

export const MAX_PAGES = 20;

export async function runPoll({ env = process.env, now = new Date(),
  minutes = WINDOW_MINUTES, fetchImpl = fetch, max = 25, since = null, maxPages = MAX_PAGES, refreshToken = null,
  held = null, labelDays = LABEL_DAYS } = {}) {
  const auth = await accessToken({ env, now, fetchImpl, refreshToken });
  const API = apiFor(env);
  if (!auth.ok) {
    return { ok: false, ran: false, messages: 0, why: auth.why, waitingOn: auth.waitingOn || null };
  }
  const headers = { authorization: 'Bearer ' + auth.token };
  const q = pollQuery({ now, minutes, since });
  // Every page, up to maxPages; nextPageToken used to be reported and left unread.
  const listAll = async (query, labelId = null) => {
    const ids = [];
    let pageToken = null;
    let pages = 0;
    do {
      const listRes = await fetchImpl(`${API}/messages?maxResults=${max}&q=${encodeURIComponent(query)}`
        + (labelId ? `&labelIds=${encodeURIComponent(labelId)}` : '')
        + (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''), { headers });
      if (!listRes.ok) return { ok: false, why: withCode('Gmail refused the list request', await googleCodeOf(listRes)), status: listRes.status };
      const page = await listRes.json();
      ids.push(...(page.messages || []).map((m) => m.id));
      pageToken = page.nextPageToken || null;
      pages++;
    } while (pageToken && pages < maxPages);
    return { ok: true, ids, nextPageToken: pageToken };
  };
  const inbox = await listAll(q);
  if (!inbox.ok) return { ok: false, ran: true, messages: 0, why: inbox.why, status: inbox.status };
  const ids = inbox.ids;
  const list = { nextPageToken: inbox.nextPageToken };

  // Q91: the Admissions label, archived mail included (no in:inbox), over LABEL_DAYS. A labelled id we already hold
  // is not fetched again: the caller only needs its id (to bring it back if a rule had filtered it).
  const labels = await readLabels({ API, headers, fetchImpl });
  const labelIds = new Set(labels.found.map((l) => l.id));
  const labelled = new Set();
  let labelledHeld = [];
  if (labelIds.size) {
    const lq = `after:${Math.floor((now.getTime() - labelDays * 86_400_000) / 1000)}`;
    for (const id of labelIds) {
      const got = await listAll(lq, id);
      if (!got.ok) { labels.ok = false; labels.why = got.why; continue; }
      for (const m of got.ids) labelled.add(m);
    }
    const extra = [...labelled].filter((m) => !ids.includes(m));
    const have = held ? await held(extra) : new Set();
    labelledHeld = extra.filter((m) => have.has(m));
    ids.push(...extra.filter((m) => !have.has(m)));
  }

  const out = [];
  // A message Gmail would not hand over is NOT skipped quietly (security review 07.10.2026, M7): the run is
  // not ok, so the caller keeps its bookmark and the next run asks for it again. What did arrive is kept.
  let failed = 0; let code = '';
  for (const id of ids) {
    const r = await fetchImpl(`${API}/messages/${encodeURIComponent(id)}?format=full`, { headers });
    if (!r.ok) { failed++; code = code || await googleCodeOf(r); continue; }
    const shaped = toAdapterShape(await r.json());
    if (!shaped) continue;
    // labelled = carries the Admissions label now (the message's own labels), or came from the labelled list
    if (labelled.has(shaped.id) || (shaped._labels || []).some((l) => labelIds.has(String(l)))) shaped.admissions = true;
    out.push(shaped);
  }
  // A page token we ignore is a message we silently lost, so say it is there.
  return { ok: failed === 0, ran: true, messages: out.length, items: out, query: q, failed,
    labels: { ok: labels.ok, names: labels.found.map((l) => l.name), ...(labels.why ? { why: labels.why } : {}) },
    labelledHeld,
    ...(failed ? { why: withCode(`Gmail refused ${failed} of ${ids.length} message(s); they are asked for again next run`, code) } : {}),
    more: Boolean(list.nextPageToken), nextPageToken: list.nextPageToken || null };
}

// ONE MESSAGE BY ITS ID, shaped (patch 190: a Tilda card already waiting is read again, src/sync.js rereadTildaCards).
export async function getShaped({ env = process.env, now = new Date(), fetchImpl = fetch, refreshToken = null, id }) {
  const auth = await accessToken({ env, now, fetchImpl, refreshToken });
  if (!auth.ok) return { ok: false, why: auth.why };
  const r = await fetchImpl(`${apiFor(env)}/messages/${encodeURIComponent(id)}?format=full`, { headers: { authorization: 'Bearer ' + auth.token } });
  if (!r.ok) return { ok: false, why: withCode('Gmail refused the message', await googleCodeOf(r)) };
  return { ok: true, shaped: toAdapterShape(await r.json()) };
}

// ------------------------------------------------------------ the replies --
//
// FIRST-REPLY TIME (07.10.2026, the owner: replies go out from edu@). For each enquiry's thread, the time of the
// first message edu@ SENT after the enquiry. format=metadata with the Date header only: the body, the subject and the
// recipients are never asked for, so they are never seen. The time is the message's own Date header (the accurate
// dates rule), Gmail's internalDate only when a message has no Date.
const timeOf = (m) => {
  const d = Date.parse(headerOf(m, 'Date') || '');
  if (!Number.isNaN(d)) return d;
  const i = Number(m && m.internalDate);
  return Number.isFinite(i) && i > 0 ? i : NaN;
};
export function firstSentAfter(thread, after) {
  const from = Date.parse(after);
  const sent = ((thread && thread.messages) || [])
    .filter((m) => (m.labelIds || []).includes('SENT'))
    .map(timeOf)
    .filter((t) => !Number.isNaN(t) && t > from)
    .sort((a, b) => a - b);
  return sent.length ? new Date(sent[0]).toISOString() : null;
}

// ------------------------------------------------------------ the sent mail --
//
// THE WHOLE EMAIL CONVERSATION (20.11.2026, the owner's pick B). edu@'s SENT mail since `since`, every message in full,
// with the same read-only access as the Inbox. Nothing is kept here: the caller keeps only what went to somebody Intake
// already holds (src/intake.js recordSentMail). Not ok when a page or a message is refused, so the caller keeps its
// bookmark and asks again.
export const SENT_DAYS = 30;   // the first run reaches back this far
export function sentQuery(since) { return `in:sent after:${Math.floor(Date.parse(since) / 1000)}`; }
// every address in a header ("Ann <ann@x.lv>, bob@y.lv"), lower case
export function addressesOf(header) {
  return [...String(header || '').matchAll(/[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)].map((m) => m[0].toLowerCase());
}
// the name on a From header ("Ieva Example <edu@novikontas.org>" -> "Ieva Example"); null when there is none
export function displayNameOf(header) {
  const m = String(header || '').match(/^\s*"?([^"<]*?)"?\s*<[^>]+>\s*$/);
  const n = m ? m[1].trim() : '';
  return n && !n.includes('@') ? n : null;
}
// the shared mailbox's own name ("Novikontas Academy", "Admissions") is no staff name: the card then says edu@ (pick b)
const MAILBOX_NAME = /novikontas|academy|admission|^edu$/i;
export function toSentShape(message) {
  const s = toAdapterShape(message);
  if (!s) return null;
  const name = displayNameOf(s.sender);
  return { id: s.id, threadId: s.threadId, date: s.date, sentAt: (() => { const t = timeOf(message); return Number.isNaN(t) ? null : new Date(t).toISOString(); })(),
    fromName: name && !MAILBOX_NAME.test(name) ? name : null, from: addressesOf(s.sender)[0] || null, to: [...addressesOf(headerOf(message, 'To')), ...addressesOf(headerOf(message, 'Cc'))],
    subject: s.subject, body: s.plaintextBody, attachments: s.attachments };
}
// At most `limit` messages are fetched in one run, OLDEST first (the list comes newest first), so the first run's 30 days
// never outgrow a cron run's time; `more` says some are left and `upTo` is the last one fetched, for the caller's bookmark.
export const SENT_PER_RUN = 60;
export async function runSent({ env = process.env, now = new Date(), fetchImpl = fetch, refreshToken = null, since, max = 50, maxPages = MAX_PAGES, limit = SENT_PER_RUN } = {}) {
  const auth = await accessToken({ env, now, fetchImpl, refreshToken });
  if (!auth.ok) return { ok: false, ran: false, items: [], why: auth.why, waitingOn: auth.waitingOn || null };
  const headers = { authorization: 'Bearer ' + auth.token };
  const API = apiFor(env);
  const q = sentQuery(since);
  const ids = []; let pageToken = null; let pages = 0;
  do {
    const r = await fetchImpl(`${API}/messages?maxResults=${max}&q=${encodeURIComponent(q)}` + (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''), { headers });
    if (!r.ok) return { ok: false, ran: true, items: [], why: withCode('Gmail refused the sent list', await googleCodeOf(r)) };
    const page = await r.json();
    ids.push(...(page.messages || []).map((m) => m.id));
    pageToken = page.nextPageToken || null; pages++;
  } while (pageToken && pages < maxPages);
  const todo = ids.reverse().slice(0, limit);   // oldest first
  const items = []; let failed = 0; let upTo = null;
  for (const id of todo) {
    const r = await fetchImpl(`${API}/messages/${encodeURIComponent(id)}?format=full`, { headers });
    if (!r.ok) { failed++; break; }   // stop at the first refusal: the bookmark never passes a message not read
    const m = await r.json();
    const t = timeOf(m);
    if (!Number.isNaN(t)) upTo = new Date(t).toISOString();
    if (!(m.labelIds || []).includes('SENT')) continue;   // only what edu@ itself sent
    const s = toSentShape(m);
    if (s && s.sentAt) items.push(s);
  }
  const more = Boolean(pageToken) || ids.length > todo.length;
  return { ok: failed === 0, ran: true, items, query: q, failed, more, upTo };
}

// threads: [{ threadId, after }]. Returns { ok, found: { threadId: iso | null } } for every thread Gmail answered;
// a thread Gmail refused is left out, so it is read again next time rather than recorded as "no reply".
export async function runReplies({ env = process.env, now = new Date(), fetchImpl = fetch, refreshToken = null, threads = [] } = {}) {
  if (!threads.length) return { ok: true, ran: false, found: {} };
  const auth = await accessToken({ env, now, fetchImpl, refreshToken });
  if (!auth.ok) return { ok: false, ran: false, found: {}, why: auth.why, waitingOn: auth.waitingOn || null };
  const headers = { authorization: 'Bearer ' + auth.token };
  const API = apiFor(env);
  const found = {};
  for (const { threadId, after } of threads) {
    const r = await fetchImpl(`${API}/threads/${encodeURIComponent(threadId)}?format=metadata&metadataHeaders=Date`, { headers });
    if (!r.ok) continue;
    found[threadId] = firstSentAfter(await r.json(), after);
  }
  return { ok: true, ran: true, found };
}
