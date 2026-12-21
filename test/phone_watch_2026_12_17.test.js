// THE PHONE WATCH (his pick 17.12.2026): no pushed call event for 2 hours of WORKING time (Mon-Fri 08-17 Riga, holidays
// aside) = a warning on Home and Calls and one email to the admins the same day; the pull's own down state is shown on
// its own and a push never ends it; when the pull works again it reads back to where it last worked (13.11 fits).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../src/db.js';
import { workMinutesBetween, isWorkDay, phoneWatch, SILENT_WORK_MINUTES, adminAddresses } from '../src/phonewatch.js';
import { queuePhoneSilent } from '../src/notify.js';
import { OUTAGE_MAX_DAYS } from '../src/sync.js';

const CFG = { on: true, to: ['someone@example.com'], events: {} };
const ev = (db, receivedAt, source = 'provider') => db.prepare(`INSERT INTO call_events (call_id, event, at, queue, source, received_at)
  VALUES (?,?,?,?,?,?)`).run('c' + receivedAt + source, 'ended', receivedAt, '1001*Q-ADMISSION', source, receivedAt);

test('working minutes: Mon-Fri 08:00-17:00 Riga only; weekends and public holidays count nothing', () => {
  // Thursday 17.12.2026 06:47 UTC = 08:47 Riga; 10:47 Riga = 2 h of work
  assert.equal(workMinutesBetween('2026-12-17T06:47:00Z', '2026-12-17T08:47:00Z'), 120);
  assert.equal(workMinutesBetween('2026-12-17T14:00:00Z', '2026-12-18T07:00:00Z'), 60 + 180 - 120, 'evening and night are not work: 16:00-17:00 + 08:00-09:00');
  assert.equal(workMinutesBetween('2026-12-19T08:00:00Z', '2026-12-20T15:00:00Z'), 0, 'a weekend');
  assert.equal(isWorkDay('2026-12-24'), false, 'Christmas Eve is a day off');
  assert.equal(isWorkDay('2026-11-18'), false);
  assert.equal(isWorkDay('2026-12-17'), true);
});

test('silent after 2 working hours, not before; a simulated event does not count as a push', async () => {
  const db = await openDb(':memory:');
  await ev(db, '2026-12-17T06:47:44Z');
  await ev(db, '2026-12-17T08:30:00Z', 'simulated');
  assert.equal((await phoneWatch(db, { now: new Date('2026-12-17T08:40:00Z') })).push.silent, false);
  const w = await phoneWatch(db, { now: new Date('2026-12-17T09:00:00Z') });
  assert.equal(w.push.silent, true);
  assert.ok(w.push.workMinutes >= SILENT_WORK_MINUTES);
});

test("the pull's own down state: shown with its day and error, apart from the pushes", async () => {
  const db = await openDb(':memory:');
  await ev(db, '2026-12-17T08:50:00Z');
  await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES ('pbx_down_since', '2026-11-13T07:46:41.573Z', '2026-12-17T09:00:00Z', ?)`)
    .run(JSON.stringify({ error: 'PBX request failed: fetch failed (UND_ERR_CONNECT_TIMEOUT)' }));
  const w = await phoneWatch(db, { now: new Date('2026-12-17T09:00:00Z') });
  assert.equal(w.push.silent, false, 'pushes fine');
  assert.deepEqual({ ...w.pull }, { down: true, since: '2026-11-13T07:46:41.573Z', error: 'PBX request failed: fetch failed (UND_ERR_CONNECT_TIMEOUT)', lastTry: '2026-12-17T09:00:00Z', relayAt: null, relayFresh: false });
});

test('one email to the admins per silence; cancelled if the pushes come back before it is sent', async () => {
  const db = await openDb(':memory:');
  if (!adminAddresses().length) return;   // no admin address in this config: nothing to send to
  await ev(db, '2026-12-17T06:47:44Z');
  const now = new Date('2026-12-17T09:00:00Z');
  assert.equal(await queuePhoneSilent(db, { now, cfg: CFG }), true);
  assert.equal(await queuePhoneSilent(db, { now, cfg: CFG }), false, 'once per silence');
  const row = await db.prepare("SELECT event, to_list, subject FROM notify_outbox WHERE event = 'phoneSilent'").get();
  assert.equal(row.subject, 'Intake · No calls coming in from the phone system');
  assert.ok(row.to_list && !row.to_list.includes('someone@example.com'), 'the admins, not the Admissions list');
  assert.equal(await queuePhoneSilent(db, { now, cfg: { ...CFG, on: false } }), false, 'notifications off');
});

test('the pull reaches back far enough to re-read from 13.11; the pages show the watch', () => {
  assert.ok(OUTAGE_MAX_DAYS >= 45);
  const APP = fs.readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
  const SERVER = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(SERVER, /p === '\/api\/calls\/watch'/);
  assert.match(APP, /cPhoneWatchMount\('home'\)/);
  assert.match(APP, /cPhoneWatchMount\('calls'\)/);
});

// HIS RULE 17.12.2026: the alarm email goes to Ritvars only; the other admins see the bar on Home and Calls
test('the phone-silent email goes to Ritvars only, never another admin', async () => {
  const db = await openDb(':memory:');
  for (const [id, email, name] of [['u1', 'ritvars.test@example.com', 'Ritvars Test'], ['u2', 'aigars.test@example.com', 'Aigars Test'], ['u3', 'marina.test@example.com', 'Marina Test']]) {
    await db.prepare('INSERT INTO crm_users (id, email, display_name, role, active, created_at) VALUES (?,?,?,?,1,?)').run(id, email, name, 'admin', '2026-12-01T00:00:00Z');
  }
  await ev(db, '2026-12-17T06:47:44Z');
  assert.equal(await queuePhoneSilent(db, { now: new Date('2026-12-17T09:00:00Z'), cfg: CFG }), true);
  const row = await db.prepare("SELECT to_list FROM notify_outbox WHERE event = 'phoneSilent'").get();
  const to = row.to_list.split(/,\s*/);
  assert.ok(to.length >= 1 && to.every((a) => /^ritvars\./.test(a)), 'only Ritvars');
  assert.ok(!/aigars|marina/i.test(row.to_list));
});

// 21.12.2026: the alarm went out at 09:40 UTC while TeleGroup pushed Training Centre / Energy calls all along (call_routes)
// and the office PC read the call list; only the Academy lines were quiet. Any sign of life counts.
test('no alarm while any push (any line) or a relay read is within the window; alarm only when all three are quiet', async () => {
  const now = new Date('2026-12-21T09:40:58Z');
  const db = await openDb(':memory:');
  await ev(db, '2026-12-21T07:36:00Z');                 // the last Academy event: 2 h 04 of working time before
  assert.equal((await phoneWatch(db, { now })).push.silent, true, 'Academy only, nothing else: silent');
  await db.prepare("INSERT INTO call_routes (call_id, queue, at) VALUES ('r1', 'NOVIKONTAS', '2026-12-21T09:24:02Z')").run();
  const w = await phoneWatch(db, { now });
  assert.equal(w.push.silent, false, 'a Training Centre push 16 min ago: calls are coming in');
  assert.equal(w.push.lastAt, '2026-12-21T09:24:02Z');
  assert.equal(w.push.academyAt, '2026-12-21T07:36:00Z');
  assert.equal(await queuePhoneSilent(db, { now, cfg: CFG }), false, 'no email');

  const db2 = await openDb(':memory:');
  await ev(db2, '2026-12-21T07:36:00Z');
  await db2.prepare("INSERT INTO sync_state (name, value, ran_at) VALUES ('pbx_relay', '2026-12-21T09:30:00Z', '2026-12-21T09:30:00Z')").run();
  assert.equal((await phoneWatch(db2, { now })).push.silent, false, 'the office PC read the call list 11 min ago');
});

test('an email queued during a silence is cancelled when a push of any line arrives before it goes', async () => {
  const now = new Date('2026-12-21T09:40:58Z');
  const db = await openDb(':memory:');
  if (!adminAddresses().length) return;   // no admin address in this config: nothing to send to
  await ev(db, '2026-12-21T07:36:00Z');
  assert.equal(await queuePhoneSilent(db, { now, cfg: CFG }), true);
  await db.prepare("INSERT INTO call_routes (call_id, queue, at) VALUES ('r2', 'NOVIKONTAS ENERGY LV', '2026-12-21T09:41:30Z')").run();
  const { stillTrue } = await import('../src/notify.js');
  const row = await db.prepare("SELECT * FROM notify_outbox WHERE event = 'phoneSilent'").get();
  assert.equal(await stillTrue(db, row), false, 'a push of any line came back: the email is not sent');
});
