// Notifications to Admissions (his pick 07.12.2026, picture section 5 option A; src/notify.js).
//
// NOTHING HERE SENDS AN EMAIL OR TOUCHES THE NETWORK. Every send goes to a FAKE sender handed in; the one test of the
// real edu@ sender gets a fake fetch that fails the test if Gmail's send is ever called.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { detectWaiting, detectOverdue, sisEventOf, queueSis, drain, notifyTick, mailFor, outboxStatus, eduSender,
  hasSendScope, NOT_FOR_SENDING, settings } from '../src/notify.js';

const NOW = new Date('2026-12-07T12:10:00Z');                 // 14:10 in Riga
const CFG = { to: [{ name: 'Marina', email: 'marina.test@example.org' }, { name: 'Ieva', email: 'ieva.test@example.org' }],
  waitMinutes: 30, maxAgeHours: 24 };
const ENV = { APP_ORIGIN: 'https://intake.example.org' };
const ago = (min) => new Date(NOW.getTime() - min * 60000).toISOString();

async function person(db, id, over = {}) {
  await db.prepare(`INSERT INTO people (id, name, email, status, created_at) VALUES (?,?,?,?,?)`)
    .run(id, over.name || 'Anna Berzina', over.email || 'anna@example.org', over.status || 'Contacted', ago(9000));
}
async function inbound(db, { minutes = 45, state = 'new', reply = null, channel = 'gmail', personId = null, body = 'What documents do I need for Navigation?' } = {}) {
  const r = await db.prepare(`INSERT INTO inbound (channel, received_at, surface_at, contact_name, body, suggested, state, person_id, first_reply_at, source)
    VALUES (?,?,?,?,?,?,?,?,?, 'provider')`).run(channel, ago(minutes), ago(minutes), 'Anna Berzina', body, 'warm', state, personId, reply);
  return Number(r.lastInsertRowid);
}
const rows = (db) => db.prepare('SELECT * FROM notify_outbox ORDER BY id').all();
const fake = () => { const sent = []; return { sent, send: async (m) => { sent.push(m); return { ok: true }; } }; };

test('(1) a message waiting past the wait queues exactly one row; a second run adds none', async () => {
  const db = await openDb(':memory:');
  await inbound(db, { minutes: 45 });
  assert.equal(await detectWaiting(db, { now: NOW, cfg: CFG, env: ENV }), 1);
  assert.equal(await detectWaiting(db, { now: NOW, cfg: CFG, env: ENV }), 0);
  const r = await rows(db);
  assert.equal(r.length, 1);
  assert.equal(r[0].event, 'message');
  assert.equal(r[0].status, 'queued');
  assert.equal(r[0].subject, 'Intake · New message waits: a person wrote on edu@');
  assert.equal(r[0].to_list, 'marina.test@example.org, ieva.test@example.org');
});

test('(1) a quick reply cancels it: not queued inside the wait, not queued when answered, cancelled when answered after queueing', async () => {
  const db = await openDb(':memory:');
  await inbound(db, { minutes: 10 });                                   // still inside the 30-minute wait
  await inbound(db, { minutes: 45, reply: ago(40) });                   // answered quickly
  await inbound(db, { minutes: 45, state: 'qualified' });               // a person took it
  await inbound(db, { minutes: 45, channel: 'phone' });                 // a call is not "a person wrote"
  await inbound(db, { minutes: 60 * 30 });                              // older than maxAgeHours: never mailed late
  assert.equal(await detectWaiting(db, { now: NOW, cfg: CFG, env: ENV }), 0);

  const id = await inbound(db, { minutes: 45 });
  assert.equal(await detectWaiting(db, { now: NOW, cfg: CFG, env: ENV }), 1);
  await db.prepare('UPDATE inbound SET first_reply_at = ? WHERE id = ?').run(ago(1), id);
  const f = fake();
  const out = await drain(db, { now: NOW, cfg: CFG, env: ENV, send: f.send });
  assert.equal(out.cancelled, 1);
  assert.equal(f.sent.length, 0);
  assert.equal((await rows(db))[0].status, 'cancelled');
});

test('(2) a step that became overdue today queues one row; done, old or future steps do not', async () => {
  const db = await openDb(':memory:');
  await person(db, 'p1');
  const ins = (label, due, done = null) => db.prepare('INSERT INTO tasks (person_id,label,due_at,owner,done_at,created_at) VALUES (?,?,?,?,?,?)')
    .run('p1', label, due, 'Admissions', done, ago(5000));
  await ins('Call them', '2026-12-06');                                 // due yesterday: overdue today
  await ins('Send the form', '2026-12-06', ago(100));                   // done
  await ins('Old step', '2026-11-20');                                  // overdue long ago: not mailed now
  await ins('Later step', '2026-12-09');                                // not due yet
  assert.equal(await detectOverdue(db, { now: NOW, cfg: CFG, env: ENV }), 1);
  assert.equal(await detectOverdue(db, { now: NOW, cfg: CFG, env: ENV }), 0);
  const r = await rows(db);
  assert.equal(r.length, 1);
  assert.equal(r[0].event, 'overdue');
  assert.equal(r[0].person_id, 'p1');
  assert.equal(r[0].subject, 'Intake · Task overdue: a step was due 06.12');
  assert.match(r[0].html, /href="https:\/\/intake\.example\.org\/#\/person\/p1"/);
});

test('(3) and (4) the SIS: a new submitted application and a withdrawal each queue once', async () => {
  const db = await openDb(':memory:');
  await person(db, 'p2');
  await db.prepare(`INSERT INTO sis_applicants (reference, application_id, status, changed_at, synced_at, person_id) VALUES ('R1','A1','started',?,?, 'p2')`).run(ago(600), ago(600));
  const sub = { reference: 'R1', application_id: 'A1', status: 'submitted', changed_at: ago(5), submitted_at: ago(5) };
  const e1 = sisEventOf({ status: 'started' }, sub, { now: NOW, cfg: CFG });
  assert.equal(e1.event, 'sisNew');
  assert.equal(sisEventOf({ status: 'submitted' }, { ...sub, changed_at: ago(2) }, { now: NOW, cfg: CFG }), null);   // no change of status
  const wd = { ...sub, status: 'withdrawn', changed_at: ago(1) };
  const e2 = sisEventOf({ status: 'submitted' }, wd, { now: NOW, cfg: CFG });
  assert.equal(e2.event, 'withdrew');
  assert.equal(sisEventOf({ status: 'withdrawn' }, wd, { now: NOW, cfg: CFG }), null);
  assert.equal(await queueSis(db, [e1, e2, e1, e2], { now: NOW, cfg: CFG, env: ENV }), 2);
  assert.equal(await queueSis(db, [e1, e2], { now: NOW, cfg: CFG, env: ENV }), 0);
  const r = await rows(db);
  assert.deepEqual(r.map((x) => x.event), ['sisNew', 'withdrew']);
  assert.equal(r[0].subject, 'Intake · New SIS application: a person applied');
  assert.equal(r[1].subject, 'Intake · Person withdrew: an SIS application was withdrawn');
  assert.ok(r.every((x) => x.person_id === 'p2'));
});

test('(3) through the real SIS webhook path (receiveSisApplication -> storeSisRow) one row is queued, a repeat adds none', async () => {
  const { receiveSisApplication } = await import('../src/sync.js');
  const db = await openDb(':memory:');
  const env = { CHANNEL_MODE_SIS: 'live' };
  const now = new Date();
  const rec = { reference: 'R9', applicationId: 'A9', givenName: 'Test', familyName: 'Person', email: 'r9@example.org',
    programmeCode: 'NAV', status: 'submitted', registeredAt: new Date(now - 864e5).toISOString(),
    submittedAt: new Date(now - 60000).toISOString(), changedAt: new Date(now - 60000).toISOString() };
  const r1 = await receiveSisApplication(db, rec, { now, env });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  await receiveSisApplication(db, rec, { now, env });
  const r = (await rows(db)).filter((x) => x.event === 'sisNew');
  assert.equal(r.length, 1);
});

test('the email is short (option A): one line, the Open in Intake link, no message text, no name, everything escaped, no em dash', async () => {
  const db = await openDb(':memory:');
  await person(db, 'p3', { name: 'Anna Secret' });
  await inbound(db, { minutes: 45, personId: 'p3', body: 'SECRET message text <script>' });
  await detectWaiting(db, { now: NOW, cfg: CFG, env: ENV });
  const [r] = await rows(db);
  assert.match(r.html, /A person wrote 13:25 and nobody has answered yet\./);
  assert.match(r.html, />Open in Intake<\/a>/);
  assert.match(r.html, /href="https:\/\/intake\.example\.org\/#\/person\/p3"/);
  for (const t of [r.html, r.subject, r.plain]) {
    assert.doesNotMatch(t, /SECRET|Anna|<script|CRM|—/);
  }
  assert.equal(r.html.match(/<a /g).length, 1);
  const m = mailFor('message', { channel: 'whatsapp', at: ago(45), personId: 'x"><b>', now: NOW, env: ENV });
  assert.doesNotMatch(m.html, /"><b>/);
  assert.match(m.subject, /on WhatsApp$/);
});

test('notify.on false: nothing queued, nothing sent', async () => {
  const db = await openDb(':memory:');
  await inbound(db, { minutes: 45 });
  const off = { ...CFG, on: false };
  assert.equal(settings(off).on, false);
  assert.equal(await detectWaiting(db, { now: NOW, cfg: off, env: ENV }), 0);
  const f = fake();
  const out = await drain(db, { now: NOW, cfg: off, env: ENV, send: f.send });
  assert.equal(f.sent.length, 0);
  assert.equal(out.on, false);
});

test('edu@ without the send scope: rows stay queued, nothing goes to Gmail, the status line says so', async () => {
  const db = await openDb(':memory:');
  await inbound(db, { minutes: 45 });
  await detectWaiting(db, { now: NOW, cfg: CFG, env: ENV });
  // a stored edu@ sign-in whose recorded scope is read-only
  await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES ('gmail_oauth', 'g1.x.y.z', ?, ?)`)
    .run(ago(1), JSON.stringify({ mailbox: 'edu@novikontas.org', scope: 'https://www.googleapis.com/auth/gmail.readonly' }));
  const calls = [];
  const fetchImpl = async (url) => { calls.push(String(url)); throw new Error('no network in tests'); };
  const out = await drain(db, { now: NOW, cfg: CFG, env: { ...ENV, CRM_SESSION_SECRET: 'test-secret-not-real' }, fetchImpl });
  assert.equal(out.notConnected, true);
  assert.equal(out.why, NOT_FOR_SENDING);
  assert.equal(calls.length, 0);
  assert.equal((await rows(db))[0].status, 'queued');
  const st = await outboxStatus(db, { cfg: CFG });
  assert.equal(st.queued, 1);
  assert.equal(st.line, 'edu@ is not connected for sending yet');

  // no edu@ sign-in at all: the same
  const db2 = await openDb(':memory:');
  const r2 = await eduSender({ db: db2, env: ENV, fetchImpl })({ to: 'a@example.org', subject: 's', html: 'h', plain: 'p' });
  assert.equal(r2.notConnected, true);
  assert.equal(calls.length, 0);
  assert.equal((await outboxStatus(db2, { cfg: CFG })).line, NOT_FOR_SENDING);
});

test('hasSendScope reads the scope string or the token reply', () => {
  assert.equal(hasSendScope('https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send'), true);
  assert.equal(hasSendScope({ scope: 'https://www.googleapis.com/auth/gmail.readonly' }), false);
  assert.equal(hasSendScope(null), false);
});

test('with the fake sender, queued rows go sent, once; a stale row is never sent late; nobody to send to waits', async () => {
  const db = await openDb(':memory:');
  await inbound(db, { minutes: 45 });
  await inbound(db, { minutes: 50 });
  const f = fake();
  const out = await notifyTick(db, { now: NOW, cfg: CFG, env: ENV, send: f.send });
  assert.equal(out.found.message, 2);
  assert.equal(out.sent, 2);
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[0].to, 'marina.test@example.org, ieva.test@example.org');
  assert.ok((await rows(db)).every((r) => r.status === 'sent' && r.sent_at));
  const again = await notifyTick(db, { now: NOW, cfg: CFG, env: ENV, send: f.send });
  assert.equal(again.sent, 0);
  assert.equal(f.sent.length, 2);
  assert.equal((await outboxStatus(db, { cfg: CFG })).line, '');

  // queued on Thursday and never sent: stale, not sent now (21.12.2026: the weekend is left out of the age, so NOW, a Monday,
  // minus two days would be Saturday and still fresh; Thursday is two working days old)
  await db.prepare(`INSERT INTO notify_outbox (dedupe_key, event, ref, to_list, subject, html, created_at, status) VALUES ('old', 'sisNew', 'R', '', 's', 'h', ?, 'queued')`).run(ago(96 * 60));
  const late = await drain(db, { now: NOW, cfg: CFG, env: ENV, send: f.send });
  assert.equal(late.stale, 1);
  assert.equal(f.sent.length, 2);

  // the placeholders (Marina and Ieva's addresses empty): the row waits, nothing is sent
  const db3 = await openDb(':memory:');
  await inbound(db3, { minutes: 45 });
  const empty = { ...CFG, to: [{ name: 'Marina', email: '' }, { name: 'Ieva', email: '' }] };
  const o3 = await notifyTick(db3, { now: NOW, cfg: empty, env: ENV, send: f.send });
  assert.equal(o3.sent, 0);
  assert.equal((await rows(db3))[0].status, 'queued');
  assert.equal(f.sent.length, 2);
});

// MASTER 07.12.2026: Marina = her poma@ address, Ieva = her Intake sign-in account (read from crm_users, not guessed)
test('the shipped config: on, all four events, Marina and Ieva with their Intake addresses', async () => {
  const fs = await import('node:fs');
  const cfg = JSON.parse(fs.readFileSync(new URL('../config/prototype.json', import.meta.url), 'utf8')).notify;
  assert.equal(cfg.on, true);
  assert.deepEqual(cfg.to.map((t) => t.name), ['Marina', 'Ieva']);
  assert.ok(cfg.to.every((t) => /^[a-z.]+@novikontas\.org$/.test(t.email)));
  assert.equal(settings(cfg).to.length, 2);
});
