// WRITE FROM EDU@ INSIDE INTAKE (HIS PICK 07.12.2026, section 3 option A: a reply box under the conversation; src/edusend.js).
// Off until edu@ is connected with gmail.send: 409 and nothing recorded. With a FAKE sender (no network, nothing is ever
// sent): the message is built right (headers, thread), recorded like synced edu@ mail, a History line, "Answer the question"
// closed, the stage and Follow up from the email automation. Invented people and mail.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import * as edu from '../src/edusend.js';
import { saveGmailRefreshToken, storedGmailScope, consentUrl, CONNECT_SCOPES } from '../lib/gmail.js';
import { start, post, adminCookie } from './security_helpers.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const OWN = 'edu' + '@' + 'novikontas.org';
const THEM = 'janis.example' + '@' + 'gmail.com';
const READ = 'https://www.googleapis.com/auth/gmail.readonly';
const SEND = 'https://www.googleapis.com/auth/gmail.send';
const ENV = { CRM_SESSION_SECRET: 'test-only-secret-not-real', GMAIL_OAUTH_REFRESH_TOKEN: '' };
const ago = (h) => new Date(Date.now() - h * 3600000).toISOString();

async function fixture({ email = THEM, card = true } = {}) {
  const db = await openDb(':memory:');
  await db.prepare("INSERT INTO people (id,name,email,status,owner,created_at) VALUES ('p1','Jānis Piemērs',?,'New','Admissions',?)").run(email, ago(100));
  if (card) {
    await db.prepare(`INSERT INTO inbound (channel, thread_key, external_id, received_at, surface_at, suggested, state, source, person_id, contact_email, contact_name, body)
      VALUES ('gmail','T1','g-in-1',?,?,'raw','qualified','provider','p1',?,'Jānis','Kādi dokumenti vajadzīgi?')`).run(ago(30), ago(30), email);
    await db.prepare(`INSERT INTO inbound_line (inbound_id, seq, channel, external_id, received_at, kind, body) VALUES (1,1,'gmail','g-in-1',?,'message','Kādi dokumenti vajadzīgi?')`).run(ago(30));
  }
  await db.prepare("INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES ('p1','Answer the question',?,'Admissions',?)").run(ago(1), ago(30));
  return db;
}
function fake({ on = true } = {}) {
  const sent = [];
  return { sent, state: async () => ({ on }), token: async () => ({ token: 'fake' }),
    headersOf: async (id) => (id === 'g-in-1' ? { messageId: '<abc123@mail.gmail.com>', references: '<first@mail.gmail.com>', subject: 'Navigācija' } : {}),
    send: async ({ raw, threadId }) => { sent.push({ raw: Buffer.from(raw, 'base64url').toString('utf8'), threadId }); return { ok: true, id: 'sent-' + sent.length, threadId: threadId || 'NEW1' }; } };
}
const head = (raw, name) => ((raw.split('\r\n\r\n')[0].split('\r\n').find((l) => l.toLowerCase().startsWith(name.toLowerCase() + ':')) || '').slice(name.length + 1).trim());
const subjOf = (raw) => Buffer.from(head(raw, 'Subject').replace(/^=\?UTF-8\?B\?|\?=$/g, ''), 'base64').toString('utf8');
const count = async (db, sql, ...a) => Number((await db.prepare(sql).get(...a)).n);

test('off by default: no edu@ sign-in, or one without gmail.send -> 409, nothing built, sent or recorded', async () => {
  const db = await fixture();
  let r = await edu.sendFromEdu(db, 'p1', { text: 'Labdien!', by: 'Ieva' }, { env: ENV });
  assert.equal(r.status, 409); assert.equal(r.error, 'edu@ is not connected for sending yet');
  assert.equal((await edu.composeState(db, 'p1', { env: ENV })).on, false);
  // connected before 07.12.2026: reading only; it keeps reading, sending stays off
  await saveGmailRefreshToken(db, 'refresh-not-real', ENV, { scope: READ });
  assert.equal((await edu.composeState(db, 'p1', { env: ENV })).on, false);
  r = await edu.sendFromEdu(db, 'p1', { text: 'Labdien!', by: 'Ieva' }, { env: ENV });
  assert.equal(r.status, 409);
  // a token set in the host's settings has no known scope: fails closed
  assert.equal(await storedGmailScope(db, { ...ENV, GMAIL_OAUTH_REFRESH_TOKEN: 'x' }), '');
  assert.equal(await count(db, 'SELECT COUNT(*) n FROM mail_sent'), 0);
  assert.equal(await count(db, "SELECT COUNT(*) n FROM events WHERE person_id = 'p1'"), 0);
  assert.equal(await count(db, "SELECT COUNT(*) n FROM tasks WHERE done_at IS NULL"), 1, 'Answer the question still open');
  // connected again with gmail.send: on, read from the kept scope with no network
  await saveGmailRefreshToken(db, 'refresh-not-real', ENV, { scope: `${READ} ${SEND}` });
  const st = await edu.composeState(db, 'p1', { env: ENV });
  assert.equal(st.on, true); assert.equal(st.to, THEM); assert.equal(st.reply, true);
});

test('the edu@ connect asks for reading and sending', () => {
  assert.deepEqual(CONNECT_SCOPES, [READ, SEND]);
  const u = new URL(consentUrl({ env: { GMAIL_OAUTH_CLIENT_ID: 'c', GMAIL_OAUTH_CLIENT_SECRET: 's' }, state: 'st', redirectUri: 'https://x/cb' }));
  assert.equal(u.searchParams.get('scope'), `${READ} ${SEND}`);
  assert.equal(u.searchParams.get('login_hint'), OWN);
});

test('a reply in their thread: Re: subject, In-Reply-To, References, threadId; recorded, History, Answer closed, Contacted, Follow up', async () => {
  const db = await fixture();
  const s = fake();
  const r = await edu.sendFromEdu(db, 'p1', { text: 'Labdien!\nVajadzīga pase.', by: 'Ieva' }, { env: ENV, sender: s });
  assert.equal(r.status, 200, r.error); assert.equal(r.reply, true); assert.equal(r.closedAnswer, 1);
  assert.equal(s.sent.length, 1);
  const { raw, threadId } = s.sent[0];
  assert.equal(threadId, 'T1');
  assert.equal(head(raw, 'From'), `Novikontas Academy <${OWN}>`);
  assert.equal(head(raw, 'To'), THEM);
  assert.equal(subjOf(raw), 'Re: Navigācija');
  assert.equal(head(raw, 'In-Reply-To'), '<abc123@mail.gmail.com>');
  assert.equal(head(raw, 'References'), '<first@mail.gmail.com> <abc123@mail.gmail.com>');
  assert.match(head(raw, 'Content-Type'), /text\/plain; charset=UTF-8/);
  assert.equal(Buffer.from(raw.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8'), 'Labdien!\r\nVajadzīga pase.');
  const m = await db.prepare('SELECT * FROM mail_sent').all();
  assert.equal(m.length, 1);
  assert.deepEqual([m[0].external_id, m[0].thread_key, m[0].person_id, m[0].from_name, m[0].to_email, m[0].direction, m[0].mailbox, Number(m[0].inbound_id)],
    ['sent-1', 'T1', 'p1', 'Ieva', THEM, 'out', null, 1]);
  assert.equal(m[0].body, 'Labdien!\nVajadzīga pase.');
  const ev = await db.prepare("SELECT subject, actor, origin FROM events WHERE person_id = 'p1' AND subject LIKE 'Email sent%'").all();
  assert.deepEqual(ev.map((e) => ({ ...e })), [{ subject: 'Email sent from edu@ by Ieva', actor: 'Ieva', origin: 'manual' }]);
  const t = await db.prepare("SELECT label, done_at, outcome FROM tasks WHERE person_id = 'p1' ORDER BY id").all();
  assert.equal(t[0].label, 'Answer the question'); assert.ok(t[0].done_at, 'Answer the question closed'); assert.equal(t[0].outcome, 'Answered from edu@');
  assert.deepEqual(t.filter((x) => !x.done_at).map((x) => x.label), ['Follow up'], 'the automation: Follow up after our reply');
  assert.equal((await db.prepare("SELECT status FROM people WHERE id = 'p1'").get()).status, 'Contacted');
  assert.ok((await db.prepare('SELECT first_reply_at FROM inbound WHERE id = 1').get()).first_reply_at, 'the first reply time, like a synced reply');
});

test('no email of theirs yet: a new message, no thread, no In-Reply-To', async () => {
  const db = await fixture({ card: false });
  const s = fake();
  const r = await edu.sendFromEdu(db, 'p1', { text: 'Labdien!', by: 'Ieva' }, { env: ENV, sender: s });
  assert.equal(r.status, 200, r.error); assert.equal(r.reply, false);
  assert.equal(s.sent[0].threadId, null);
  assert.equal(subjOf(s.sent[0].raw), 'Novikontas Academy');
  assert.equal(head(s.sent[0].raw, 'In-Reply-To'), '');
  const m = await db.prepare('SELECT person_id, thread_key FROM mail_sent').get();
  assert.equal(m.person_id, 'p1'); assert.equal(m.thread_key, 'NEW1');
});

test('refused: no email, our own address, an empty or too long text, nobody signed in; nothing sent', async () => {
  const s = fake();
  assert.equal((await edu.sendFromEdu(await fixture({ email: '', card: false }), 'p1', { text: 'Hi', by: 'Ieva' }, { env: ENV, sender: s })).status, 400);
  assert.equal((await edu.sendFromEdu(await fixture({ email: 'x' + '@' + 'novikontas.org', card: false }), 'p1', { text: 'Hi', by: 'Ieva' }, { env: ENV, sender: s })).status, 400);
  const db = await fixture();
  assert.equal((await edu.sendFromEdu(db, 'p1', { text: '   \n ', by: 'Ieva' }, { env: ENV, sender: s })).error, 'Write the message first.');
  assert.equal((await edu.sendFromEdu(db, 'p1', { text: 'x'.repeat(edu.MAX_TEXT + 1), by: 'Ieva' }, { env: ENV, sender: s })).status, 400);
  assert.equal((await edu.sendFromEdu(db, 'p1', { text: 'Hi', by: 'unknown user' }, { env: ENV, sender: s })).status, 401);
  assert.equal((await edu.sendFromEdu(db, 'nobody', { text: 'Hi', by: 'Ieva' }, { env: ENV, sender: s })).status, 404);
  assert.equal(s.sent.length, 0);
  assert.equal(await count(db, 'SELECT COUNT(*) n FROM mail_sent'), 0);
  // a header can never be injected through the stored address
  const bad = await fixture({ email: THEM + '\r\nBcc: someone' + '@' + 'example.com', card: false });
  assert.equal((await edu.sendFromEdu(bad, 'p1', { text: 'Hi', by: 'Ieva' }, { env: ENV, sender: s })).status, 400);
  assert.equal(s.sent.length, 0);
});

test('the route: refused without sign-in; signed in on this copy (no edu@ sending) -> 409 with the plain line', async (t) => {
  const s = await start();
  t.after(() => s.child.kill());
  assert.equal((await post(s, '/api/people/x1/email', { body: { text: 'Hi' } })).status, 401);
  const list = await fetch(s.base + '/api/people', { headers: { cookie: adminCookie() } }).then((r) => r.json());
  const rows = Array.isArray(list) ? list : (list.people || list.rows || []);
  const one = rows.find((x) => x.email);
  assert.ok(one, 'a demo person with an email');
  const r = await post(s, `/api/people/${encodeURIComponent(one.id)}/email`, { cookie: adminCookie(), body: { text: 'Hi' } });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).error, 'edu@ is not connected for sending yet');
  const p = await fetch(`${s.base}/api/people/${encodeURIComponent(one.id)}`, { headers: { cookie: adminCookie() } }).then((x) => x.json());
  assert.equal(p.eduSend.on, false);
});

test('the screen: option A under the conversation, plain words, escaped, no em dash', () => {
  const box = APP.slice(APP.indexOf('// WRITE FROM EDU@ (HIS PICK 07.12.2026'), APP.indexOf('async function viewPersonC'));
  for (const w of ['From', 'To', 'Write a reply...', 'Send from edu@', 'edu@ is not connected for sending yet']) assert.ok(box.includes(w), w);
  assert.ok(!/—/.test(box), 'no em dash');
  assert.ok(!/CRM/.test(box));
  assert.match(box, /esc\(p\.email\)/);
  assert.match(APP, /\$\{cReplyBox\(p\)\}/);
});
