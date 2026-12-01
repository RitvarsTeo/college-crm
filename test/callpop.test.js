// THE CALL POP-UP (Q6, 04.10.2026), built as if the phone system notifies us on every call.
// Simulated TeleGroup events in: ringing, answered, ended, a retry, an unknown number and a known
// one. What lands in Intake, and what each colleague's screen is told.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { receive } from '../src/intake.js';
import { storeCall } from '../src/sync.js';
import { isOperator, plainName, whoIsCalling, callFeed } from '../src/callpop.js';
import { adaptPhoneEvent, receivePhoneEvent } from '../src/phoneevent.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const CONSOLE = fs.readFileSync(path.join(ROOT, 'src', 'console.html'), 'utf8');
const SECRET = 'test-phone-event-secret-not-real-0';
const Q = '1001*Q-ADMISSION';

async function seeded() {
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO people (id, name, phone, status, owner) VALUES ('p1', 'Anna Ozola', '29990001', 'Contacted', 'Ieva')`).run();
  await db.prepare(`INSERT INTO events (person_id, kind, occurred_at, origin, body) VALUES ('p1', 'note', '2026-10-01T09:00:00Z', 'manual', 'Wants Navigation, call after 16:00')`).run();
  await db.prepare(`INSERT INTO events (person_id, kind, occurred_at, origin, body) VALUES ('p1', 'status', '2026-10-02T09:00:00Z', 'automatic', 'machine line, not a comment')`).run();
  await db.prepare(`INSERT INTO tasks (person_id, label, due_at, created_at) VALUES ('p1', 'Send the programme brochure', '2026-10-06T08:00:00Z', '2026-10-01T09:00:00Z')`).run();
  await receive(db, { channel: 'phone', externalId: 'call-old', receivedAt: '2026-10-03T08:00:00Z', name: 'Juris', phone: '+371 2888 0002', body: 'Incoming call' });
  return db;
}
const ev = (call_id, event, caller, extra = {}) => ({ call_id, event, caller, queue: Q, at: '2026-10-04T08:00:00Z', ...extra });
const count = async (db, sql, ...a) => Number((await db.prepare(sql).get(...a)).n);

// ----------------------------------------------------------- the adapter --

test('the adapter: our names, and the names TeleGroup\'s call list already uses', () => {
  const a = adaptPhoneEvent({ call_id: 'c1', event: 'ringing', caller: '+37129990001', queue: Q, operator: null, at: '2026-10-04T08:00:00Z' });
  assert.equal(a.callId, 'c1');
  assert.equal(a.event, 'ringing');
  const b = adaptPhoneEvent({ uniqueid: 'u9', state: 'ANSWER', caller_num: '29990001', operator_name: 'Ieva K', created_at: '2026-10-04 08:00:00' });
  assert.equal(b.callId, 'u9');
  assert.equal(b.event, 'answered');
  assert.equal(b.operator, 'Ieva K');
  // the call list's stamp is UTC wall-clock (14.10.2026: a 09:59 Riga call came back as 06:59), read as UTC, like the pull
  assert.equal(b.at, '2026-10-04T08:00:00.000Z', 'UTC wall clock, read as UTC: 11:00 Riga');
  assert.equal(adaptPhoneEvent({ call_id: 'x', type: 'HANGUP', answered: 'true' }).event, 'ended');
  assert.throws(() => adaptPhoneEvent({ event: 'ringing' }), /no call_id/);
  assert.match(adaptPhoneEvent({ call_id: 'x', event: 'dancing' }).ignore, /unknown event/, '23.11.2026: an unknown event is ignored, never refused');
});

// --------------------------------------------------- ring, answer, end --

test('an unknown number: ring, answer, end - one new lead, made exactly as the daily pull makes it', async () => {
  const db = await seeded();
  for (const e of ['ringing', 'answered', 'ended']) {
    const r = await receivePhoneEvent(db, ev('u1', e, '+37126660003', e === 'ringing' ? {} : { operator: 'Ieva Kalnina' }), { mode: 'live' });
    assert.equal(r.stored, true, e);
  }
  assert.equal(await count(db, `SELECT COUNT(*) n FROM call_events WHERE call_id = 'u1'`), 3);
  const call = await db.prepare(`SELECT * FROM pbx_calls WHERE uniqueid = 'u1'`).get();
  assert.equal(Number(call.picked_up), 1);
  assert.equal(call.operator_name, 'Ieva Kalnina');
  assert.equal(call.called_at, '2026-10-04T08:00:00.000Z', 'from when it started ringing');
  const lead = await db.prepare(`SELECT * FROM inbound WHERE external_id = 'u1'`).get();
  assert.equal(lead.channel, 'phone');
  assert.equal(lead.state, 'new');
  assert.equal(lead.source, 'provider', 'live mode is a real provider row');
  assert.match(lead.body, /answered by Ieva Kalnina/);
});

test('a known number: the call is logged on the person, and no lead is made', async () => {
  const db = await seeded();
  await receivePhoneEvent(db, ev('u2', 'ringing', '+371 29990001'), { mode: 'test' });
  const r = await receivePhoneEvent(db, ev('u2', 'ended', '+371 29990001', { answered: 'false' }), { mode: 'test' });
  assert.equal(r.call.logged, 1);
  assert.equal(await count(db, `SELECT COUNT(*) n FROM inbound WHERE external_id = 'u2'`), 0);
  assert.equal(await count(db, `SELECT COUNT(*) n FROM events WHERE person_id = 'p1' AND kind = 'call'`), 1);
  assert.equal(Number((await db.prepare(`SELECT picked_up FROM pbx_calls WHERE uniqueid = 'u2'`).get()).picked_up), 0, 'missed');
});

test('a retry of the same event is stored once and does nothing twice', async () => {
  const db = await seeded();
  await receivePhoneEvent(db, ev('u3', 'ringing', '+37126660004'), { mode: 'test' });
  const again = await receivePhoneEvent(db, ev('u3', 'ringing', '+37126660004'), { mode: 'test' });
  assert.equal(again.duplicate, true);
  await receivePhoneEvent(db, ev('u3', 'ended', '+37126660004'), { mode: 'test' });
  const endAgain = await receivePhoneEvent(db, ev('u3', 'ended', '+37126660004'), { mode: 'test' });
  assert.equal(endAgain.duplicate, true);
  assert.equal(await count(db, `SELECT COUNT(*) n FROM call_events WHERE call_id = 'u3'`), 2);
  assert.equal(await count(db, `SELECT COUNT(*) n FROM inbound WHERE external_id = 'u3'`), 1);
});

test('the daily pull and the push never make two leads for one call, whichever comes first', async () => {
  const db = await seeded();
  const out = () => ({ seen: 0, logged: 0, inbox: 0, again: 0, filtered: 0, noNumber: 0 });
  // the push first, then the pull finds the same uniqueid
  await receivePhoneEvent(db, ev('u4', 'ended', '+37126660005'), { mode: 'live' });
  const o1 = out();
  await storeCall(db, { uniqueid: 'u4', created_at: '2026-10-04T08:00:00Z', queue: Q, caller_num: '+37126660005', picked_up: false, operator_name: null }, 'live', '2026-10-05T05:15:00Z', o1);
  assert.equal(o1.seen, 1);
  // the pull first (a lost push), then a late "ended" arrives
  const o2 = out();
  await storeCall(db, { uniqueid: 'u5', created_at: '2026-10-04T08:05:00Z', queue: Q, caller_num: '+37126660006', picked_up: false, operator_name: null }, 'live', '2026-10-05T05:15:00Z', o2);
  const late = await receivePhoneEvent(db, ev('u5', 'ended', '+37126660006'), { mode: 'live' });
  assert.equal(late.duplicate, true, 'the pull already wrote "ended"; the late push is a repeat');
  for (const id of ['u4', 'u5']) assert.equal(await count(db, `SELECT COUNT(*) n FROM inbound WHERE external_id = ?`, id), 1, id);
});

test('another company\'s queue on the same phone system is not ours', async () => {
  const db = await seeded();
  const r = await receivePhoneEvent(db, ev('u6', 'ringing', '+37126660007', { queue: 'OTHER*Q' }), { mode: 'test' });
  assert.equal(r.ignored, 'not a college queue');
  assert.equal(await count(db, 'SELECT COUNT(*) n FROM call_events'), 0);
});

// --------------------------------------------------------------- the feed --

test('operators are matched to Intake users, diacritics and case aside', () => {
  assert.equal(plainName('  Līga   ŠMITE '), 'liga smite');
  assert.ok(isOperator('Līga Šmite', 'Liga Smite'));
  assert.ok(isOperator('Ieva Kalnina', 'Ieva'));
  assert.ok(!isOperator('Ieva Kalnina', 'Ieva Ozola'));
  assert.ok(!isOperator(null, 'Ieva'));
});

test('who is calling: a person with the last COMMENT and next step; a waiting lead; a new caller by four digits', async () => {
  const db = await seeded();
  const p = await whoIsCalling(db, '+371 29990001');
  assert.equal(p.kind, 'person');
  assert.equal(p.lastNote, 'Wants Navigation, call after 16:00', 'a machine line is not a comment');
  assert.equal(p.nextStep, 'Send the programme brochure');
  assert.equal((await whoIsCalling(db, '0037128880002')).kind, 'lead');
  assert.deepEqual({ ...(await whoIsCalling(db, '+37126660003')) }, { kind: 'unknown', isNew: true, last4: '0003' });
});

test('the feed: nothing on opening, then only newer events; a ring for its line only, never an admin (Q94), an answer for whoever answered', async () => {
  const db = await seeded();
  const now = new Date('2026-10-04T08:00:30Z');
  const users = ['Ieva', 'Laura', 'Ritvars'];
  await receivePhoneEvent(db, ev('old', 'ringing', '+37126660009'), { mode: 'test', now });
  const open = await callFeed(db, { viewer: 'Ritvars', users, now });
  assert.equal(open.events.length, 0, 'opening or reloading pops nothing');
  await receivePhoneEvent(db, ev('u7', 'ringing', '+371 29990001'), { mode: 'test', now });
  await receivePhoneEvent(db, ev('u7', 'answered', '+371 29990001', { operator: 'Ieva Kalnina' }), { mode: 'test', now });
  const ieva = await callFeed(db, { after: open.last, viewer: 'Ieva', users, now });
  assert.deepEqual(ieva.events.map((e) => e.event), ['ringing', 'answered']);
  assert.equal(ieva.events[0].who.name, 'Anna Ozola', 'line 1 sees the ring');
  assert.equal(ieva.events[1].forYou, true);
  // Ritvars 14.10.2026: "not for admins. never for admins." / "Admins dont have phones connected!"
  const admin = await callFeed(db, { after: open.last, viewer: 'Ritvars', users, now });
  assert.equal(admin.events.length, 0, 'an admin never gets a call pop-up');
  const laura = await callFeed(db, { after: open.last, viewer: 'Laura', users, now });
  assert.equal(laura.events.length, 0, 'Q94: a button 1 call never pops for line 2 (Laura)');
  const again = await callFeed(db, { after: ieva.last, viewer: 'Ieva', users, now });
  assert.equal(again.events.length, 0, 'no repeats');
  assert.ok(!JSON.stringify(ieva).includes('29990001'), 'the number never leaves the server');
});

// ------------------------------------------------------------------- the route --

function start(env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], { env: { ...process.env,
      PORT: '0', CRM_DB: ':memory:', DATASET: 'empty', CRM_AUTH: '', CRM_PUBLIC: '', DATABASE_URL: '',
      CRM_DB_DATABASE_URL_UNPOOLED: '', PHONE_EVENT_SECRET: SECRET, CHANNEL_MODE_PHONE: 'test', PHONE_EVENT_LOCAL_IPS: '127.0.0.1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const look = (d) => { out += d; const m = out.match(/http:\/\/localhost:(\d+)/); if (m) resolve({ child, base: `http://127.0.0.1:${m[1]}` }); };
    child.stdout.on('data', look); child.stderr.on('data', look);
    child.on('exit', () => reject(new Error(out)));
  });
}
const push = (s, body, secret = SECRET) => fetch(s.base + '/api/inbound/phone-event', { method: 'POST',
  headers: { 'content-type': 'application/json', ...(secret ? { 'x-crm-secret': secret } : {}) }, body: JSON.stringify(body) });

test('the webhook: the secret is required, a retry is a repeat, and any colleague can read the feed', async (t) => {
  const s = await start();
  t.after(() => s.child.kill());
  assert.equal((await push(s, ev('w1', 'ringing', '+37126660010'), null)).status, 401);
  assert.equal((await push(s, ev('w1', 'ringing', '+37126660010'), 'wrong-secret-of-the-same-len-0000')).status, 401);
  const first = await push(s, ev('w1', 'ringing', '+37126660010'));
  assert.equal(first.status, 200);
  assert.equal((await first.json()).stored, true);
  assert.equal((await (await push(s, ev('w1', 'ringing', '+37126660010'))).json()).duplicate, true);
  const noEvent = await push(s, { call_id: 'w2' });
  assert.equal(noEvent.status, 200, '23.11.2026 (TeleGroup never re-sends): an event we cannot read is ignored with a 2xx, not guessed');
  assert.match((await noEvent.json()).ignored, /unknown event/);
  const feed = await fetch(s.base + '/api/calls/events', { headers: { 'x-acting-as': 'Laura' } });
  assert.equal(feed.status, 200, 'not an admin route');
  assert.deepEqual((await feed.json()).events, []);
});

test('the webhook: refused while the phone channel is off, and unconfigured without its secret', async (t) => {
  const off = await start({ CHANNEL_MODE_PHONE: 'off' });
  t.after(() => off.child.kill());
  assert.equal((await push(off, ev('w3', 'ringing', '+37126660011'))).status, 409);
  const none = await start({ PHONE_EVENT_SECRET: '' });
  t.after(() => none.child.kill());
  assert.equal((await push(none, ev('w4', 'ringing', '+37126660012'))).status, 503);
});

// ------------------------------------------------------------------- the app --

function client({ onScreen = true, permission = 'granted' } = {}) {
  const box = { dataset: { call: '' }, innerHTML: '' };
  const notes = [];
  function Notification(title, opts) { notes.push({ title, ...opts }); this.close = () => {}; }
  Notification.permission = permission;
  Notification.requestPermission = () => {};
  const ctx = { esc: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    fmtDate: (d) => String(d).slice(0, 10), location: { hash: '#/' }, Notification, notes,
    window: { focus() {} },
    document: { visibilityState: onScreen ? 'visible' : 'hidden', hasFocus: () => onScreen,
      querySelector: () => box, querySelectorAll: () => [], createElement: () => box,
      body: { appendChild() {} }, addEventListener() {} } };
  const a = APP.indexOf('// ===================================================== THE CALL POP-UP (Q6) ==');
  const b = APP.indexOf('(async () => {\n  // WHO ARE YOU');
  vm.runInNewContext(APP.slice(a, b) + `
    this.handle = cpHandle; this.card = cpCardHtml; this.where = cpWhere; this.show = cpShow; this.text = cpNoteText;`, ctx);
  return { ctx, box, notes };
}
const ANNA = { kind: 'person', isNew: false, id: 'p1', name: 'Anna Ozola', status: 'Contacted',
  lastNote: 'Wants Navigation', nextStep: 'Send the brochure', nextStepAt: '2026-10-06T08:00:00Z' };

test('the owner\'s pick, Intake ON screen: whoever answered gets the page; a ring is the corner card', () => {
  const { ctx, box } = client({ onScreen: true });
  assert.equal(ctx.handle({ callId: 'c1', event: 'ringing', who: ANNA }), 'card');
  assert.equal(ctx.location.hash, '#/', 'a ring does not move anybody\'s screen');
  assert.equal(box.dataset.call, 'c1');
  assert.equal(ctx.handle({ callId: 'c1', event: 'ringing', who: ANNA }), 'already', 'no repeats');
  assert.equal(ctx.handle({ callId: 'c1', event: 'answered', forYou: true, who: ANNA }), 'page');
  assert.equal(ctx.location.hash, '#/person/p1');
  assert.equal(box.dataset.call, '', 'the page replaces the card');
});

test('Intake NOT on screen (background, minimised, behind another window): a desktop notification', () => {
  const { ctx, notes } = client({ onScreen: false });
  assert.equal(ctx.handle({ callId: 'c2', event: 'ringing', who: ANNA }), 'notified');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].title, 'Anna Ozola');
  assert.match(notes[0].body, /Existing · Contacted/);
  assert.match(notes[0].body, /Last note: Wants Navigation/);
  assert.match(notes[0].body, /Next step: Send the brochure/);
  assert.equal(notes[0].tag, 'call-c2', 'one notification per call');
  ctx.handle({ callId: 'c2', event: 'answered', forYou: true, who: ANNA });
  assert.equal(notes.length, 1, 'answering the same call does not notify twice');
  assert.equal(ctx.location.hash, '#/', 'the page waits for the click');
  const pull = client({ onScreen: false });
  pull.ctx.handle({ callId: 'c3', event: 'answered', forYou: true, who: ANNA });
  assert.equal(pull.notes.length, 1, 'a call the pull found (answered, no ring) notifies too');
});

test('a colleague\'s answer closes the card; an end changes nothing; no permission, no notification', () => {
  const { ctx, box } = client({ onScreen: true });
  ctx.handle({ callId: 'c4', event: 'ringing', who: ANNA });
  assert.equal(ctx.handle({ callId: 'c4', event: 'ended' }), 'ignored');
  assert.equal(ctx.handle({ callId: 'c4', event: 'answered', taken: true }), 'closed');
  assert.equal(box.dataset.call, '');
  const off = client({ onScreen: false, permission: 'default' });
  off.ctx.handle({ callId: 'c5', event: 'ringing', who: ANNA });
  assert.equal(off.notes.length, 0);
});

test('the card: name, new or existing, last note, next step, Open; no underlines; never the number', () => {
  const { ctx } = client();
  const html = ctx.card({ callId: 'c1', who: ANNA });
  for (const want of ['Anna Ozola', 'Existing · Contacted', 'Last note', 'Wants Navigation', 'Next step', 'Send the brochure', 'href="#/person/p1"', '>Open<']) {
    assert.ok(html.includes(want), want);
  }
  const fresh = ctx.card({ callId: 'c3', who: { kind: 'unknown', isNew: true, last4: '0003' } });
  assert.match(fresh, /New caller ···0003/);
  assert.doesNotMatch(fresh, /Last note|Next step|>Open</, 'nothing to show, nothing shown');
  assert.match(APP, /#callpop a,#callpop a:hover\{text-decoration:none\}/, 'no underlines');
  assert.doesNotMatch(APP, /cpVariant|callpopVariant|cp-strip/, 'the A/B is decided and gone');
});

test('the app asks every 3 s only while calls can arrive; otherwise every 5 minutes', () => {
  assert.match(APP, /CP_TIMER = setTimeout\(cpTick, cpDelay\(\)\)/);
  assert.match(APP, /const normal = CP_ENABLED \? CP_EVERY_MS : CP_IDLE_MS;/, 'a good answer: 3 s or 5 minutes, as before');
  assert.match(APP, /const CP_IDLE_MS = 5 \* 60 \* 1000;/);
  assert.match(APP, /apiFetch\('\/api\/calls\/events' \+ q, \{ headers: \{ 'x-acting-as': ACTOR \} \}\)/, 'not api(): no busy bar');
  const shell = APP.slice(APP.indexOf('async function startShell()'), APP.indexOf('async function startShell()') + 3000);
  assert.match(shell, /callPopStart\(\);/);
  const src = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
  // patch 211: the same switch, kept a minute per running copy (phoneModeKept reads channelMode(db, 'phone'))
  assert.match(src, /PHONE_MODE\.mode = await channelMode\(db, 'phone'\)/);
  assert.match(src, /const enabled = \(await phoneModeKept\(\)\) !== 'off'\s*&& Boolean\(process\.env\[PHONE_EVENT_SECRET_ENV\] \|\| process\.env\.PBX_API_TOKEN\)/);
});

test('a call the PULL finds becomes call events too, so the pop-up works without the push', async () => {
  const db = await seeded();
  const o = { seen: 0, logged: 0, inbox: 0, again: 0, filtered: 0, noNumber: 0 };
  await storeCall(db, { uniqueid: 'p9', created_at: '2026-10-04T08:00:00Z', queue: Q, caller_num: '+37129990001',
    picked_up: true, operator_name: 'Ieva Kalnina' }, 'live', '2026-10-04T08:01:00Z', o);
  const rows = await db.prepare(`SELECT event, operator, source FROM call_events WHERE call_id = 'p9' ORDER BY id`).all();
  assert.deepEqual(rows.map((r) => r.event), ['answered', 'ended']);
  assert.equal(rows[0].operator, 'Ieva Kalnina');
  assert.equal(rows[0].source, 'provider');
  const feed = await callFeed(db, { after: 0, viewer: 'Ieva', users: ['Ieva'], now: new Date('2026-10-04T08:02:00Z') });
  assert.equal(feed.events.find((e) => e.event === 'answered').forYou, true, 'Ieva\'s page opens a minute later');
});

test('DEV CONTROL simulates a pushed call: ring, answer, end, and a retry', () => {
  for (const want of ["callEvent('ringing')", "callEvent('answered')", "callEvent('ended')", "callEvent('again')", "/api/console/phone-event"]) {
    assert.ok(CONSOLE.includes(want), want);
  }
});
