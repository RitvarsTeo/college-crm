// THE TRAINING CENTRE WHATSAPP, FORWARDED BY TELEGROUP (23.11.2026, patch 165; his words "Yes, build it now").
//
// TeleGroup forwards the WHOLE Meta webhook payload, as Meta sends it, for the Training Centre numbers (TC_PHONES below: +371 62444609
// and, since patch 219, +371 67399999) to
//
//   POST /api/inbound/whatsapp-tc?token=<WHATSAPP_FORWARD_SECRET>      from 193.110.8.106 only
//
// The same gate as their call events (src/phoneevent.js phoneEventGate): the token AND the address, a missing secret refuses
// everything, the token is never logged. Its own secret, never PHONE_EVENT_SECRET.
//
// A message is Training Centre business: it is kept in tc_whatsapp_in, NEVER in the Academy Inbox (the academy number 23111114
// stays on Meta's own route, /api/inbound/whatsapp). Each message once (Meta's message id). Only messages[] for the Training Centre
// phone id are read (the existing WhatsApp adapter, whatsappAll); delivery statuses, staff replies and other numbers are ignored
// with a 200, since TeleGroup does not send again.
import { adaptAll } from './adapters.js';
import { phoneEventGate } from './phoneevent.js';

import { mailCards, mailDone, mailWaitingCount, searchText } from './tcmail.js';
export const WHATSAPP_FORWARD_SECRET_ENV = 'WHATSAPP_FORWARD_SECRET';
// THE TRAINING CENTRE NUMBERS (patch 219, 02.12.2026, his word "lets move on with this" on Māris's test): every Meta phone number id
// TeleGroup forwards for the Training Centre, with the number it belongs to. Anything else is ignored, as before.
export const TC_PHONES = {
  '654184684448536': '62444609',   // +371 62444609, forwarded since 17.11.2026 (patch 165)
  '671117976085321': '67399999',   // +371 67399999, the Training Centre number on novikontas.org (Māris's test 01.12.2026)
};
export const TC_PHONE_ID = '654184684448536';   // the first number (older tests and rows)
/** The Training Centre number a phone number id belongs to ('62444609' / '67399999'), or ''. */
export const tcNumberOf = (phoneId) => TC_PHONES[String(phoneId || '')] || '';

/** The token AND TeleGroup's address, with this route's own secret. Fails closed. */
export function whatsappForwardGate(req, url, env = process.env) {
  const g = phoneEventGate(req, url, { ...env, PHONE_EVENT_SECRET: env[WHATSAPP_FORWARD_SECRET_ENV] || '' });
  return g.missing ? { ...g, error: 'WhatsApp forwarding is not configured here', missing: WHATSAPP_FORWARD_SECRET_ENV } : g;
}

/** The payload with only the Training Centre numbers' values (another number's are dropped, never read); with `only`, one of them. */
export function onlyTc(raw, only = '') {
  const entry = ((raw && raw.entry) || []).map((e) => ({ ...e, changes: (e.changes || []).filter((c) => {
    const id = c && c.value && c.value.metadata && String(c.value.metadata.phone_number_id || '');
    return only ? id === only : Object.hasOwn(TC_PHONES, id);
  }) })).filter((e) => e.changes.length);
  return { ...raw, entry };
}

// THE TRAINING CENTRE INBOX (patch 166, his words "whatsapp has to be somewhere where is inbox, similar to academy side", "ok go"):
// one card per number, as the Academy Inbox joins one caller's messages; a number Intake knows (a Training Centre contact's phone,
// last 8 digits as everywhere) shows the person and the company. Waiting = not yet Done; Handled = Done, newest first.
const last8 = (n) => String(n || '').replace(/\D/g, '').slice(-8);
export async function tcInbox(db, { handled = false, q = '' } = {}) {
  // patch 172: found by a name, a number or a word (q); a number is matched on its digits ("+371 2000" finds 37120000...)
  const want = searchText(q), digits = want.replace(/\D/g, '');
  const rows = (await db.prepare(`SELECT id, phone_id, from_num, name, body, media, at, seen_at, seen_by FROM tc_whatsapp_in
    WHERE ${handled ? 'seen_at IS NOT NULL' : 'seen_at IS NULL'} ORDER BY at DESC LIMIT ${want ? 3000 : 600}`).all())
    .filter((r) => !want || `${r.name || ''} ${r.body || ''}`.toLowerCase().includes(want) || (digits.length >= 4 && String(r.from_num || '').replace(/\D/g, '').includes(digits)));
  const keys = [...new Set(rows.map((r) => last8(r.from_num)).filter((k) => k.length === 8))];
  const known = new Map();
  if (keys.length) {
    for (const c of await db.prepare(`SELECT k.name, k.phone, c.id AS company_id, c.name AS company FROM tc_company_contacts k
        JOIN tc_companies c ON c.id = k.company_id WHERE k.archived_at IS NULL AND c.archived_at IS NULL AND k.phone IS NOT NULL`).all()) {
      const k = last8(c.phone);
      if (keys.includes(k) && !known.has(k)) known.set(k, { person: c.name || '', companyId: Number(c.company_id), company: c.company });
    }
  }
  const cards = new Map();
  for (const r of rows) {
    const k = last8(r.from_num) || String(r.from_num || r.id);
    // patch 219: `to` = which of our numbers the newest message came to (62444609 / 67399999); each message keeps its own
    if (!cards.has(k)) cards.set(k, { key: k, number: r.from_num || '', name: r.name || '', at: r.at, to: tcNumberOf(r.phone_id), seenAt: r.seen_at || null, seenBy: r.seen_by || null, messages: [], ...(known.get(k) || {}) });
    cards.get(k).messages.push({ id: Number(r.id), body: r.body || '', media: r.media || null, at: r.at, to: tcNumberOf(r.phone_id) });
  }
  const waWaiting = handled ? Number((await db.prepare('SELECT COUNT(DISTINCT from_num) AS n FROM tc_whatsapp_in WHERE seen_at IS NULL').get()).n) : cards.size;
  // patch 167: training@'s conversations beside the WhatsApp cards, newest first (src/tcmail.js)
  const mail = await mailCards(db, { handled, q });
  const all = [...[...cards.values()].map((c) => ({ kind: 'whatsapp', ...c })), ...mail.cards].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return { cards: all, waiting: waWaiting + mail.waiting };
}
/** The menu's number (patch 205, less database traffic): the cards the Waiting list would show, counted without reading the list.
 *  WhatsApp: one per number among the newest 600 waiting messages (only the numbers are read); email: src/tcmail.js mailWaitingCount. */
export async function tcInboxWaitingCount(db) {
  const nums = await db.prepare('SELECT id, from_num FROM tc_whatsapp_in WHERE seen_at IS NULL ORDER BY at DESC LIMIT 600').all();
  const wa = new Set(nums.map((r) => last8(r.from_num) || String(r.from_num || r.id))).size;
  return wa + await mailWaitingCount(db);
}
/** Done: every waiting message of this number (last 8 digits) is handled, by whom and when. */
export async function tcInboxDone(db, key, actor, at = new Date().toISOString()) {
  if (String(key || '').startsWith('m:')) return mailDone(db, key, actor, at);   // a training@ conversation (patch 167)
  const k = String(key || '').replace(/\D/g, '').slice(-8);
  if (k.length !== 8) return { ok: false, error: 'Which number?' };
  const ids = (await db.prepare('SELECT id, from_num FROM tc_whatsapp_in WHERE seen_at IS NULL').all()).filter((r) => last8(r.from_num) === k).map((r) => Number(r.id));
  for (const id of ids) await db.prepare('UPDATE tc_whatsapp_in SET seen_at = ?, seen_by = ? WHERE id = ? AND seen_at IS NULL').run(at, actor || null, id);
  return { ok: true, done: ids.length };
}

/** One forwarded delivery: { ok, stored, duplicates, ignored }. Never throws on a delivery without messages. */
export async function receiveTcWhatsApp(db, raw, { now = new Date() } = {}) {
  if (!raw || typeof raw !== 'object' || raw.object !== 'whatsapp_business_account') return { ok: true, ignored: 'not a WhatsApp delivery' };
  const tc = onlyTc(raw);
  const values = tc.entry.flatMap((e) => e.changes.map((c) => c.value || {}));
  if (!values.some((v) => (v.messages || []).length)) return { ok: true, ignored: values.length ? 'no message (a status or a reply)' : 'not the Training Centre number' };
  let stored = 0, duplicates = 0;
  // each Training Centre number on its own, so every message keeps the number it came to (patch 219)
  for (const phoneId of Object.keys(TC_PHONES)) {
    const one = onlyTc(raw, phoneId);
    if (!one.entry.some((e) => e.changes.some((c) => ((c.value || {}).messages || []).length))) continue;
    for (const ev of adaptAll('whatsapp', one)) {
      const media = ev.raw && ev.raw._media ? String(ev.raw._media.type || '') : null;
      try {
        await db.prepare(`INSERT INTO tc_whatsapp_in (message_id, phone_id, from_num, name, body, media, at, received_at) VALUES (?,?,?,?,?,?,?,?)`)
          .run(String(ev.externalEventId), phoneId, ev.senderPhone || null, ev.senderName || null, ev.messageBody || null, media, ev.receivedAt, now.toISOString());
        stored++;
      } catch (err) {
        if (!/UNIQUE|duplicate key|unique constraint/i.test(String(err && err.message))) throw err;
        duplicates++;
      }
    }
  }
  return { ok: true, stored, duplicates };
}
