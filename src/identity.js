// Who is already in the database.
//
// This lived inside server.js and was therefore reachable from exactly one route,
// the manual Quick Add. Every automated path - intake qualification, the channel
// adapters - created people without ever asking the question, which is how two
// Emils Baltputnis records ended up sharing the phone +371 20423829.
//
// The rule itself is not new. config/prototype.json has said
// duplicateRule.blockOnMatch: true since 23.09.2026. It was simply never applied
// anywhere except one screen. One matcher, used by everything, is the fix.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sharedNumbersState, SHARED_MIN } from './sharednumbers.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));

export const normEmail = (v) => String(v || '').trim().toLowerCase();
export const normPhone = (v) => String(v || '').replace(/[^\d+]/g, '');
export const normName = (v) => String(v || '').trim().toLowerCase();

// OUR OWN ADDRESSES (19.10.2026: an Inbox card was our own reply from edu@, and Make a lead made a person
// "Novikontas Academy" <edu@novikontas.org>). Every address at a domain in config.emailFilter.internalDomains, every
// address in emailFilter.ownAddresses, and the mailbox Intake reads (config.gmail.mailbox). Nobody is ever matched by
// one of these, and none is ever written onto a person (src/intake.js).
export function isOwnAddress(email, cfg = CFG) {
  const e = normEmail(email);
  const at = e.lastIndexOf('@');
  if (at < 1) return false;
  const f = (cfg && cfg.emailFilter) || {};
  if ((f.internalDomains || []).map(normEmail).includes(e.slice(at + 1))) return true;
  const own = [...(f.ownAddresses || []), cfg && cfg.gmail && cfg.gmail.mailbox].filter(Boolean).map(normEmail);
  return own.includes(e);
}

// A phone is compared on its last 8 digits, because the same number is written
// +37120423829, 37120423829 and 20423829 by three different systems.
const PHONE_TAIL = 8;

// OUR OWN NUMBERS (21.12.2026: our two public lines had been read out of email signatures onto 42 and 30 people). A number
// in config phoneFilter.ownNumbers is never evidence of who somebody is: it is left out of matching, as if no phone was
// given, and it is never written onto a person (src/intake.js), the same rule as our own addresses.
export function isOwnPhone(phone, cfg = CFG) {
  const tail = String(phone || '').replace(/\D/g, '').slice(-PHONE_TAIL);
  if (tail.length < PHONE_TAIL) return false;
  const own = ((cfg && cfg.phoneFilter && cfg.phoneFilter.ownNumbers) || []).map((x) => String(x).replace(/\D/g, '').slice(-PHONE_TAIL));
  return own.includes(tail);
}

// EVERY contact a person has (Q77, 04.10 -> 07.10.2026): the email and phone on the profile, plus
// every email or phone that reached them since - one a colleague typed when making a caller into a
// lead, or the address of a message attached to them. Matching on the profile alone is how a person
// who first CALLED came back as a brand-new lead the day they wrote.
async function extraContacts(db) {
  const extra = new Map();
  const rows = await db.prepare(`SELECT person_id, field, value FROM field_values
    WHERE person_id IS NOT NULL AND field IN ('email', 'phone') AND value IS NOT NULL AND value <> ''`).all();
  for (const r of rows) {
    if (!extra.has(r.person_id)) extra.set(r.person_id, { emails: [], phones: [] });
    extra.get(r.person_id)[r.field === 'email' ? 'emails' : 'phones'].push(r.value);
  }
  return extra;
}

// ONLY THE PEOPLE A CONTACT CAN POINT AT (patch 187, 26.11.2026: the matcher read the whole people table and every
// email and phone in field_values on each question, about 10,400 times each in one billing week, the largest share of
// the database's outbound traffic). The database now returns only the CANDIDATES: a person whose email or phone, on
// the profile or among their other contacts, CONTAINS the asked address (lower case) or the asked phone's last 8
// characters in order. That is always a superset of the people the exact rule below matches (normalising only removes
// characters, and a LIKE "_" or a dropped backslash only widens it), so the exact rule then decides over a few rows
// and every answer stays the same. A name is matched over (id, name) only, and only when a name is asked.
const PEOPLE_COLS = 'id, name, email, phone, status, owner, source_channel, created_at';
const CHUNK = 150;
const likeEmail = (e) => `%${e.replace(/\\/g, '_')}%`;
const likePhone = (ph) => `%${[...ph.slice(-PHONE_TAIL)].join('%')}%`;
const chunks = (xs) => { const out = []; for (let i = 0; i < xs.length; i += CHUNK) out.push(xs.slice(i, i + CHUNK)); return out; };

async function candidates(db, contacts) {
  const emails = [...new Set(contacts.map((c) => (isOwnAddress(c.email) ? '' : normEmail(c.email))).filter(Boolean))].map(likeEmail);
  const phones = [...new Set(contacts.map((c) => (isOwnPhone(c.phone) ? '' : normPhone(c.phone))).filter((p) => p.length > 5))].map(likePhone);
  const names = new Set(contacts.map((c) => normName(c.name)).filter(Boolean));
  const ids = new Set();
  const people = new Map();
  for (const part of chunks(emails)) {
    const ors = part.map(() => 'LOWER(email) LIKE ?').join(' OR ');
    for (const r of await db.prepare(`SELECT ${PEOPLE_COLS} FROM people WHERE ${ors}`).all(...part)) people.set(r.id, r);
    for (const r of await db.prepare(`SELECT DISTINCT person_id FROM field_values WHERE person_id IS NOT NULL
      AND field = 'email' AND (${ors.replace(/email/g, 'value')})`).all(...part)) ids.add(r.person_id);
  }
  for (const part of chunks(phones)) {
    const ors = part.map(() => 'phone LIKE ?').join(' OR ');
    for (const r of await db.prepare(`SELECT ${PEOPLE_COLS} FROM people WHERE ${ors}`).all(...part)) people.set(r.id, r);
    for (const r of await db.prepare(`SELECT DISTINCT person_id FROM field_values WHERE person_id IS NOT NULL
      AND field = 'phone' AND (${ors.replace(/phone/g, 'value')})`).all(...part)) ids.add(r.person_id);
  }
  if (names.size) {
    for (const r of await db.prepare('SELECT id, name FROM people').all()) if (names.has(normName(r.name))) ids.add(r.id);
  }
  const missing = [...ids].filter((id) => !people.has(id));
  for (const part of chunks(missing)) {
    for (const r of await db.prepare(`SELECT ${PEOPLE_COLS} FROM people WHERE id IN (${part.map(() => '?').join(',')})`).all(...part)) people.set(r.id, r);
  }
  const extra = new Map();
  for (const part of chunks([...people.keys()])) {
    const rows = await db.prepare(`SELECT person_id, field, value FROM field_values WHERE person_id IN (${part.map(() => '?').join(',')})
      AND field IN ('email', 'phone') AND value IS NOT NULL AND value <> ''`).all(...part);
    for (const r of rows) {
      if (!extra.has(r.person_id)) extra.set(r.person_id, { emails: [], phones: [] });
      extra.get(r.person_id)[r.field === 'email' ? 'emails' : 'phones'].push(r.value);
    }
  }
  return { people: [...people.values()], extra };
}

// One matcher for many contacts. Given the contacts it will be asked about (the Inbox passes its waiting rows), the
// database returns only their candidates (above); without them, everybody is read once (kept for callers that do not
// know their questions in advance).
export async function contactMatcher(db, contacts) {
  const { people, extra } = Array.isArray(contacts)
    ? await candidates(db, contacts)
    : { people: await db.prepare(`SELECT ${PEOPLE_COLS} FROM people`).all(), extra: await extraContacts(db) };
  // SHARED NUMBERS (21.12.2026, src/sharednumbers.js): a number 3 or more people hold, counted over the people read here
  // (every holder of an asked number is among them), or one the daily check found on 3 or more people or cards, is no
  // evidence either: left out like our own numbers
  const dailyShared = new Set(((await sharedNumbersState(db)) || { list: [] }).list.map((x) => x.tail));
  const allPhonesOf = (r) => [r.phone, ...((extra.get(r.id) || {}).phones || [])].map(normPhone).filter((x) => x.length > 5);
  const isShared = (ph) => {
    const t = ph.slice(-PHONE_TAIL);
    if (t.length < PHONE_TAIL) return false;
    if (dailyShared.has(t)) return true;
    return people.filter((r) => allPhonesOf(r).some((x) => x.endsWith(t))).length >= SHARED_MIN;
  };
  return ({ email, phone, name } = {}, { exclude } = {}) => {
    // our own address is never evidence of who somebody is (19.10.2026): it is left out, as if no email was given
    const e = isOwnAddress(email) ? '' : normEmail(email);
    let ph = isOwnPhone(phone) ? '' : normPhone(phone);
    if (ph && isShared(ph)) ph = '';
    const n = normName(name);
    if (!e && !ph && !n) return [];
    const emailsOf = (r) => [r.email, ...((extra.get(r.id) || {}).emails || [])].map(normEmail).filter(Boolean);
    const phonesOf = (r) => [r.phone, ...((extra.get(r.id) || {}).phones || [])].filter((x) => !isOwnPhone(x)).map(normPhone).filter((x) => x.length > 5);
    const hitEmail = (r) => Boolean(e) && emailsOf(r).includes(e);
    const hitPhone = (r) => ph.length > 5 && phonesOf(r).some((x) => x.endsWith(ph.slice(-PHONE_TAIL)));
    const hitName = (r) => Boolean(n) && normName(r.name) === n;
    return people
      .filter((r) => r.id !== exclude && (hitEmail(r) || hitPhone(r) || hitName(r)))
      .map((r) => ({
        ...r,
        matchedOn: [hitEmail(r) && 'email', hitPhone(r) && 'phone', hitName(r) && 'name'].filter(Boolean),
      }))
      .sort((a, b) => strength(b) - strength(a));
  };
}

// The one person a contact strongly points at (email or phone), or null. Two strong candidates is a
// question for a human, never a coin toss.
export function onlyStrong(matches) {
  const ids = [...new Set(matches.filter(isStrong).map((m) => m.id))];
  return ids.length === 1 ? matches.find((m) => m.id === ids[0]) : null;
}

// IS THIS A KNOWN PERSON? (the owner, 14.10.2026: a known person lands on their profile on every channel). The one
// question every receive path asks: the one person this email (exact, lower case) or phone (last 8 digits) points at,
// counting every contact they have (Q77), or null. A name alone never counts. Two or more people is null on purpose:
// the message then waits in the Inbox, where a person chooses. The row carries status and owner (src/intake.js
// activePersonFor for messages, src/sync.js for calls and the SIS).
export async function onePersonFor(db, { email, phone } = {}) {
  if (!email && !phone) return null;
  return onlyStrong((await contactMatcher(db, [{ email, phone }]))({ email, phone }));
}

export async function findMatches(db, { email, phone, name }, { exclude } = {}) {
  return (await contactMatcher(db, [{ email, phone, name }]))({ email, phone, name }, { exclude });
}

const strength = (m) =>
  (m.matchedOn.includes('email') ? 4 : 0) +
  (m.matchedOn.includes('phone') ? 2 : 0) +
  (m.matchedOn.includes('name') ? 1 : 0);

// A name on its own is a weak signal - two people really can be called the same
// thing. An email or a phone is strong enough to stop a save on its own.
export const isStrong = (m) => m.matchedOn.some((k) => k === 'email' || k === 'phone');

export async function duplicateCheck(db, contact, opts = {}) {
  if (!CFG.duplicateRule || CFG.duplicateRule.blockOnMatch !== true) return { blocked: false, matches: [] };
  const matches = await findMatches(db, contact, opts);
  return { blocked: matches.length > 0, matches, strong: matches.filter(isStrong) };
}
