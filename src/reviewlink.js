// THE META REVIEWER LINK (27.11.2026, his pick "One-time reviewer link", instead of a Google account for Meta's reviewers).
//
// An admin creates ONE link on People and access. It opens ONLY the review Inbox of patch 193 (area 'review': the
// Messenger, Instagram and WhatsApp threads, read-only), nothing else, exactly as a reviewer-only account would.
//   - the token is 32 random bytes; only its SHA-256 is stored; the link is shown to the admin once, never again;
//   - the token travels in the address's #fragment, which a browser never sends to a server, so no request log of ours
//     holds it; the page posts it once to /api/auth/review-link, which answers with a signed cookie and forgets it;
//   - it expires (30 days unless the admin picks fewer), an admin switches it off with one click, a new link replaces
//     the old one; every open and every use is logged;
//   - it fails closed: no token, a wrong one, an expired or switched-off link = 401; more than 20 failed opens in 15
//     minutes = 429 for everybody, the right token included, until the window passes.
import crypto from 'node:crypto';

export const COOKIE = 'crm_rv';
export const DEFAULT_DAYS = 30;
export const MAX_DAYS = 30;
const FAIL_LIMIT = 20;
const FAIL_WINDOW_MS = 15 * 60000;
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const nowIso = () => new Date().toISOString();

async function log(db, { linkId = null, action, ok, path = null, at = nowIso() }) {
  await db.prepare('INSERT INTO review_link_log (link_id, at, action, ok, path) VALUES (?,?,?,?,?)').run(linkId, at, action, ok ? 1 : 0, path);
}

const activeRow = (db, at) => db.prepare(`SELECT * FROM review_links WHERE off_at IS NULL AND expires_at > ? ORDER BY id DESC`).get(at);

/** Create the link (switching off any earlier one). Returns the token ONCE; it is never stored. */
export async function createLink(db, { by, days = DEFAULT_DAYS, now = new Date() } = {}) {
  if (!by) return { error: 'who is creating this?' };
  const d = Math.max(1, Math.min(MAX_DAYS, Math.floor(Number(days) || DEFAULT_DAYS)));
  const at = now.toISOString();
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + d * 86400000).toISOString();
  await db.prepare('UPDATE review_links SET off_at = ?, off_by = ? WHERE off_at IS NULL').run(at, by + ' (replaced)');
  await db.prepare('INSERT INTO review_links (token_hash, created_by, created_at, expires_at) VALUES (?,?,?,?)').run(sha(token), by, at, expiresAt);
  const row = await db.prepare('SELECT id FROM review_links WHERE token_hash = ?').get(sha(token));
  await log(db, { linkId: row.id, action: 'create', ok: true, at });
  return { ok: true, token, expiresAt, days: d };
}

/** Switch the link off, now. */
export async function switchOff(db, { by, now = new Date() } = {}) {
  if (!by) return { error: 'who is switching this off?' };
  const at = now.toISOString();
  const row = await activeRow(db, at);
  if (!row) return { ok: true, wasOn: false };
  await db.prepare('UPDATE review_links SET off_at = ?, off_by = ? WHERE id = ?').run(at, by, row.id);
  await log(db, { linkId: row.id, action: 'off', ok: true, at });
  return { ok: true, wasOn: true };
}

/** What People and access shows: the link's state and its latest log, never the token or its hash. */
export async function status(db, { now = new Date() } = {}) {
  const at = now.toISOString();
  const row = await activeRow(db, at);
  const last = await db.prepare('SELECT * FROM review_links ORDER BY id DESC').get();
  const lines = await db.prepare('SELECT at, action, ok, path FROM review_link_log ORDER BY id DESC LIMIT 20').all();
  const pick = (r) => (r ? { createdAt: r.created_at, createdBy: r.created_by, expiresAt: r.expires_at, offAt: r.off_at || null,
    offBy: r.off_by || null, uses: Number(r.uses || 0), lastUsedAt: r.last_used_at || null } : null);
  return { on: Boolean(row), link: pick(row || last), log: lines.map((l) => ({ at: l.at, action: l.action, ok: Number(l.ok) === 1, path: l.path })) };
}

/** The page posts the token from its #fragment. Rate-limited, logged; answers the link id and its expiry, or a refusal. */
export async function openWithToken(db, token, { now = new Date() } = {}) {
  const at = now.toISOString();
  const since = new Date(now.getTime() - FAIL_WINDOW_MS).toISOString();
  const fails = Number((await db.prepare(`SELECT COUNT(*) n FROM review_link_log WHERE action = 'open' AND ok = 0 AND at > ?`).get(since)).n || 0);
  if (fails >= FAIL_LIMIT) return { status: 429, error: 'Too many tries. Wait a few minutes.' };
  const t = String(token || '');
  const row = t.length >= 40 ? await db.prepare('SELECT * FROM review_links WHERE token_hash = ?').get(sha(t)) : null;
  const ok = Boolean(row && !row.off_at && row.expires_at > at);
  await log(db, { linkId: row ? row.id : null, action: 'open', ok, at });
  if (!ok) return { status: 401, error: 'This link does not open Intake.' };
  return { ok: true, linkId: Number(row.id), expiresAt: row.expires_at };
}

/** The cookie: link id + expiry, signed. Read back only with the same secret and before it expires. */
export function signCookie(linkId, expiresAt, secret) {
  const body = `${Number(linkId)}.${Date.parse(expiresAt)}`;
  return `${body}.${crypto.createHmac('sha256', String(secret)).update(body).digest('base64url')}`;
}
export function readCookie(header, secret, now = new Date()) {
  if (!secret) return null;
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(String(header || ''));
  if (!m) return null;
  const [id, exp, mac] = m[1].split('.');
  if (!id || !exp || !mac) return null;
  const want = crypto.createHmac('sha256', String(secret)).update(`${id}.${exp}`).digest('base64url');
  const a = Buffer.from(mac), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (Number(exp) <= now.getTime()) return null;
  return { linkId: Number(id), expiresMs: Number(exp) };
}
export const cookieHeader = (value, maxAgeSec, { secure = true } = {}) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAgeSec))}${secure ? '; Secure' : ''}`;
export const clearCookie = ({ secure = true } = {}) => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;

/** Is this link still on? Asked on every request, so switching it off works on the next click. */
export async function linkOn(db, linkId, now = new Date()) {
  const row = await db.prepare('SELECT off_at, expires_at FROM review_links WHERE id = ?').get(Number(linkId));
  return Boolean(row && !row.off_at && row.expires_at > now.toISOString());
}

/** Every use, logged. */
export async function logUse(db, linkId, path, now = new Date()) {
  const at = now.toISOString();
  await db.prepare('UPDATE review_links SET uses = uses + 1, last_used_at = ? WHERE id = ?').run(at, Number(linkId));
  await log(db, { linkId: Number(linkId), action: 'use', ok: true, path, at });
}
