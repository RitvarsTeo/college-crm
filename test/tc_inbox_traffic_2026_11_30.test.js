// LESS DATABASE TRAFFIC ON THE TRAINING CENTRE INBOX (patch 205, HIS PICK 30.11.2026 Supabase "B: stay Free, cut traffic"). The list
// read the newest 1500 mails with their bodies, also on every Training Centre menu load for its number (about 4.3 MB a load). Now:
// the list reads no bodies, only the newest messages a closed card shows get a cut body, the whole conversation is read when a card
// opens, and the menu's number is a count. Invented people and addresses only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { recordTcMail, mailCards, mailThread, mailWaitingCount, mailDone, CARD_MSGS, PREVIEW, TC_MAILBOX } from '../src/tcmail.js';
import { tcInbox, tcInboxWaitingCount } from '../src/tcwhatsapp.js';
import { ROOT } from './security_helpers.js';

const msg = (id, thread, mine, from, at, subject, body) => ({ id, threadId: thread, mine, from, fromName: null, to: [TC_MAILBOX], subject, body, sentAt: at, attachments: [] });
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const SRC = fs.readFileSync(path.join(ROOT, 'src', 'tcmail.js'), 'utf8');

// a database that records every SQL it is asked, so the test sees what the list reads
const spy = (db) => { const seen = []; return { seen, db: { ...db, prepare: (sql) => { seen.push(sql); return db.prepare(sql); } } }; };

async function seed(db) {
  const long = 'Labdien. ' + 'Mums vajag kursus visai komandai. '.repeat(80);   // ~2,700 characters
  const items = [];
  // a conversation of 8 mails: theirs and training@'s, newest last
  for (let i = 0; i < 8; i++) items.push(msg('c' + i, 'tLong', i % 2 ? 'out' : 'in', i % 2 ? TC_MAILBOX : 'anna@example-ship.com',
    `2026-11-2${i < 5 ? 3 : 4}T0${i}:00:00.000Z`, 'GWO BST', i === 6 ? long : `Message number ${i}.`));
  items.push(msg('s1', 'tShort', 'in', 'ben@example-port.com', '2026-11-24T09:00:00.000Z', 'STCW', 'Dates please.'));
  await recordTcMail(db, items);
}

test('the list reads no mail body; only the newest messages a closed card shows get one, cut in the database', async () => {
  const base = await openDb();
  await seed(base);
  const { db, seen } = spy(base);
  const M = await mailCards(db, { handled: false });
  const list = seen.find((s) => /FROM tc_mail ORDER BY at DESC LIMIT 1500/.test(s));
  assert.ok(list && !/\bbody\b/.test(list), 'the newest-1500 read names no body column');
  const bodies = seen.filter((s) => /SUBSTR\(body, 1, \d+\) AS body FROM tc_mail WHERE id IN/.test(s));
  assert.equal(bodies.length, 1, 'one read for the bodies of what the cards show');
  assert.ok(!seen.some((s) => /SELECT[^]*\bbody\b[^]*FROM tc_mail/.test(s) && !/SUBSTR\(body/.test(s) && !/LIKE \?/.test(s)), 'no whole body anywhere');
  const c = M.cards.find((x) => x.key === 'm:tLong');
  assert.equal(c.messages.length, 8, 'every message is listed, so the card says "3 earlier · Show all"');
  assert.equal(c.messages.filter((m) => m.body).length, CARD_MSGS, 'only the newest five carry text');
  assert.ok(c.messages[1].body.length <= PREVIEW && c.messages[1].body.startsWith('Labdien.'), 'their long mail is cut, from its start');
  assert.equal(M.cards.find((x) => x.key === 'm:tShort').messages[0].body, 'Dates please.');
});

test('a card opened reads its whole conversation: every message, whole text, newest first', async () => {
  const db = await openDb();
  await seed(db);
  const T = await mailThread(db, 'm:tLong');
  assert.equal(T.messages.length, 8);
  assert.ok(T.messages[1].body.length > PREVIEW, 'the long mail whole');
  assert.equal(T.messages[7].body, 'Message number 0.');
  assert.deepEqual(T.messages.map((m) => m.dir), ['out', 'in', 'out', 'in', 'out', 'in', 'out', 'in']);
  assert.equal(await mailThread(db, 'nothing'), null);
  assert.equal(await mailThread(db, 'm:none'), null);
});

test('the menu number is a count, the same as the Waiting list, without reading it', async () => {
  const db = await openDb();
  await seed(db);
  await db.prepare(`INSERT INTO tc_whatsapp_in (message_id, phone_id, from_num, name, body, at, received_at) VALUES ('w1','p','37120000001','A','Hi','2026-11-24T10:00:00Z','2026-11-24T10:00:00Z'),
    ('w2','p','+371 2000 0001','A','Again','2026-11-24T10:05:00Z','2026-11-24T10:05:00Z'), ('w3','p','37120000002','B','Hello','2026-11-24T10:06:00Z','2026-11-24T10:06:00Z')`).run();
  const I = await tcInbox(db);
  assert.equal(await tcInboxWaitingCount(db), I.cards.length, 'the number the menu showed before (the Waiting cards)');
  assert.equal(I.cards.length, 4, '2 WhatsApp numbers + 2 conversations');
  assert.equal(await mailWaitingCount(db), 2);
  await mailDone(db, 'm:tShort', 'Laura');
  assert.equal(await mailWaitingCount(db), 1);
  assert.equal(await tcInboxWaitingCount(db), (await tcInbox(db)).cards.length);
});

test('the page: the menu asks the count; Show all and Make a lead read the whole conversation first; a reload closes opened email cards', () => {
  assert.ok(APP.includes("api('/api/tc/inbox/count').then((r) => tcInboxCount(r ? r.n : 0))"));
  assert.ok(!APP.includes("api('/api/tc/inbox').then("), 'the menu never loads the list');
  assert.ok(APP.includes("onclick=\"event.stopPropagation();tcInboxOpen(${k}, this)\">${Number(more)} earlier · Show all</button>"));
  assert.ok(APP.includes("const t = await api('/api/tc/inbox/thread?key=' + encodeURIComponent(c.key));"));
  assert.ok(/async function tcInboxLead\(key\) \{\n[^\n]+\n  try \{ await tcInboxWhole\(c\); \}/.test(APP));
  assert.ok(APP.includes("for (const k of [...T_INOPEN]) if (String(k).startsWith('m:')) T_INOPEN.delete(k);"));
  assert.ok(SRC.includes('export const CARD_MSGS = 5;') && SRC.includes('export const PREVIEW = 600;'));
});
