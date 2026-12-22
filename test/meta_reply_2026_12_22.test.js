// HIS PICK 22.12.2026 "Ja, buvet" + "B: Reply button": reply on Instagram and Messenger from the Inbox card. Fails closed
// without the Page token, sends nothing outside Meta's 24 hours, logs History, never shows the token.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { receive, listInbound } from '../src/intake.js';
import { sendMetaReply, replyWindow } from '../src/metareply.js';

const TOKEN = 'EAAtest-not-a-real-token-1234567890';
const NOW = new Date('2026-12-22T12:00:00Z');
async function card(db, at = '2026-12-22T10:00:00Z', attachTo = null) {
  return receive(db, { channel: 'instagram', externalId: 'in-' + at, threadKey: 'igsid-1', receivedAt: at, body: 'Can I apply?', attachTo });
}
const meta = (answer = { recipient_id: 'igsid-1', message_id: 'mid.sent.1' }, status = 200) => {
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push({ url, opts }); return { ok: status < 300, status, text: async () => JSON.stringify(answer) }; };
  return { calls, fetchImpl };
};

test('no Page token: nothing is sent (fails closed)', async () => {
  const db = await openDb(':memory:'); const c = await card(db); const m = meta();
  const r = await sendMetaReply(db, { inboundId: c.id, text: 'Hello', env: {}, fetchImpl: m.fetchImpl, now: NOW });
  assert.equal(r.status, 503); assert.equal(r.notConnected, true); assert.equal(m.calls.length, 0);
});

test('outside 24 hours after their last message: nothing is sent', async () => {
  const db = await openDb(':memory:'); const c = await card(db, '2026-12-21T11:00:00Z'); const m = meta();
  const r = await sendMetaReply(db, { inboundId: c.id, text: 'Hello', env: { META_PAGE_ACCESS_TOKEN: TOKEN }, fetchImpl: m.fetchImpl, now: NOW });
  assert.equal(r.status, 409); assert.equal(m.calls.length, 0);
  assert.equal((await replyWindow(db, c.id, NOW)).open, false);
});

test('inside the window: sent as the Page with the token in the header only; our reply on the card and History; the echo is a duplicate', async () => {
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO people (id, name, email, phone, status, owner, created_at) VALUES ('pp', 'Test Person', null, null, 'New', 'Admissions', '2026-12-20T08:00:00Z')`).run();
  const c = await card(db, '2026-12-22T10:00:00Z', 'pp'); const m = meta();
  const r = await sendMetaReply(db, { inboundId: c.id, text: '  Yes, applications open in March.  ', by: 'Ieva', env: { META_PAGE_ACCESS_TOKEN: TOKEN }, fetchImpl: m.fetchImpl, now: NOW });
  assert.equal(r.ok, true); assert.equal(JSON.stringify(r).includes(TOKEN), false, 'the token is never returned');
  assert.equal(m.calls.length, 1);
  assert.match(m.calls[0].url, /\/me\/messages$/); assert.equal(m.calls[0].url.includes(TOKEN), false, 'never in the address');
  assert.equal(m.calls[0].opts.headers.authorization, 'Bearer ' + TOKEN);
  assert.deepEqual(JSON.parse(m.calls[0].opts.body), { recipient: { id: 'igsid-1' }, messaging_type: 'RESPONSE', message: { text: 'Yes, applications open in March.' } });
  const line = await db.prepare("SELECT kind, body FROM inbound_line WHERE external_id = 'mid.sent.1'").get();
  assert.deepEqual({ ...line }, { kind: 'reply', body: 'Yes, applications open in March.' });
  const ev = await db.prepare("SELECT subject, actor, direction FROM events WHERE person_id = 'pp' AND subject LIKE 'Novikontas replied%'").get();
  assert.deepEqual({ ...ev }, { subject: 'Novikontas replied on Instagram', actor: 'Ieva', direction: 'out' });
  const echo = await receive(db, { channel: 'instagram', externalId: 'mid.sent.1', threadKey: 'igsid-1', receivedAt: NOW.toISOString(), body: 'Yes', ownReply: true });
  assert.equal(echo.duplicate, true, 'Meta\'s echo of our send is not a second reply');
});

test('Meta refuses: the reason is shown without the token', async () => {
  const db = await openDb(':memory:'); const c = await card(db);
  const m = meta({ error: { message: 'Invalid token ' + TOKEN } }, 400);
  const r = await sendMetaReply(db, { inboundId: c.id, text: 'Hi', env: { META_PAGE_ACCESS_TOKEN: TOKEN }, fetchImpl: m.fetchImpl, now: NOW });
  assert.equal(r.status, 502); assert.equal(r.error.includes(TOKEN), false); assert.match(r.error, /\[redacted\]/);
  assert.equal(Number((await db.prepare("SELECT count(*) n FROM inbound_line WHERE kind = 'reply'").get()).n), 0, 'nothing recorded as sent');
});

test('the Inbox card: the Reply button\'s window, never the token; answered by Novikontas once our reply is newest', async () => {
  const db = await openDb(':memory:'); const c = await card(db);
  const before = process.env.META_PAGE_ACCESS_TOKEN; process.env.META_PAGE_ACCESS_TOKEN = TOKEN;
  try {
    let row = (await listInbound(db, { now: NOW.toISOString() })).find((x) => x.id === c.id);
    assert.deepEqual({ ...row.metaReply, until: undefined }, { label: 'Instagram', since: '2026-12-22T10:00:00Z', until: undefined, open: true, connected: true });
    assert.equal(JSON.stringify(row).includes(TOKEN), false);
    assert.equal(row.answered, null);
    await receive(db, { channel: 'instagram', externalId: 'e1', threadKey: 'igsid-1', receivedAt: '2026-12-22T10:30:00Z', body: 'Yes', ownReply: true });
    row = (await listInbound(db, { now: NOW.toISOString() })).find((x) => x.id === c.id);
    assert.deepEqual(row.answered, { at: '2026-12-22T10:30:00Z', by: 'Novikontas' });
  } finally { if (before === undefined) delete process.env.META_PAGE_ACCESS_TOKEN; else process.env.META_PAGE_ACCESS_TOKEN = before; }
});

// WHO WROTE (22.12.2026): Meta's numeric id never shows; the name comes from Meta, read-only, with the same token.
import { lookupMetaProfile, nameMetaCard, backfillMetaNames, personMetaReply } from '../src/metareply.js';
import { qualify } from '../src/intake.js';
const profile = (body, status = 200) => { const calls = []; return { calls, fetchImpl: async (url, opts) => { calls.push({ url, opts }); return { ok: status < 300, status, text: async () => JSON.stringify(body) }; } }; };

test('who wrote: Instagram asks for name and username with the token in the header; the card reads "Name (@username)"', async () => {
  const db = await openDb(':memory:');
  const c = await receive(db, { channel: 'instagram', externalId: 'n1', threadKey: '17841400000001234', receivedAt: '2026-12-22T10:00:00Z', body: 'Hi', handle: '17841400000001234' });
  const m = profile({ name: 'Anna Ozola', username: 'anna.o', id: '17841400000001234' });
  const r = await nameMetaCard(db, c.id, { env: { META_PAGE_ACCESS_TOKEN: TOKEN }, fetchImpl: m.fetchImpl });
  assert.equal(r.named, true);
  assert.match(m.calls[0].url, /\/17841400000001234\?fields=name,username$/); assert.equal(m.calls[0].url.includes(TOKEN), false);
  assert.equal(m.calls[0].opts.method, 'GET'); assert.equal(m.calls[0].opts.headers.authorization, 'Bearer ' + TOKEN);
  const row = (await listInbound(db, { now: NOW.toISOString() })).find((x) => x.id === c.id);
  assert.equal(row.whoLabel, 'Anna Ozola (@anna.o)');
  // Messenger asks for first and last name
  const m2 = profile({ first_name: 'Janis', last_name: 'Kalnins' });
  assert.deepEqual(await lookupMetaProfile('messenger', '2468013579', { env: { META_PAGE_ACCESS_TOKEN: TOKEN }, fetchImpl: m2.fetchImpl }), { name: 'Janis Kalnins', username: null });
  assert.match(m2.calls[0].url, /fields=first_name,last_name$/);
});

test('who wrote: no token or Meta says no = nothing asked or changed, the card reads "Instagram user ...1234", and Make a lead never names the person by the number', async () => {
  const db = await openDb(':memory:');
  const c = await receive(db, { channel: 'instagram', externalId: 'n2', threadKey: '17841400000001234', receivedAt: '2026-12-22T10:00:00Z', body: 'Hi', handle: '17841400000001234' });
  const m = profile({});
  assert.deepEqual(await nameMetaCard(db, c.id, { env: {}, fetchImpl: m.fetchImpl }), { named: false }); assert.equal(m.calls.length, 0);
  const no = profile({ error: { message: 'nope' } }, 400);
  assert.deepEqual(await backfillMetaNames(db, { env: { META_PAGE_ACCESS_TOKEN: TOKEN }, fetchImpl: no.fetchImpl }), { cards: 1, named: 0 });
  const row = (await listInbound(db, { now: NOW.toISOString() })).find((x) => x.id === c.id);
  assert.equal(row.whoLabel, 'Instagram user …1234');
  const q = await qualify(db, c.id, { qualification: 'lead', createPerson: true, by: 'test', nextAction: 'follow_up' });
  const pid = (await db.prepare('SELECT person_id FROM inbound WHERE id = ?').get(c.id)).person_id;
  const person = await db.prepare('SELECT name FROM people WHERE id = ?').get(pid);
  assert.ok(person, JSON.stringify(q)); assert.equal(person.name, 'Instagram user …1234');
});

test('the person page: the reply box for a person whose card came from Instagram, with its 24-hour window', async () => {
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO people (id, name, email, phone, status, owner, created_at) VALUES ('pq', 'Test Person', null, null, 'New', 'Admissions', '2026-12-20T08:00:00Z')`).run();
  assert.equal(await personMetaReply(db, 'pq', { env: {}, now: NOW }), null);
  const c = await receive(db, { channel: 'instagram', externalId: 'pm1', threadKey: 'igsid-9', receivedAt: '2026-12-22T10:00:00Z', body: 'Hi', attachTo: 'pq' });
  const box = await personMetaReply(db, 'pq', { env: { META_PAGE_ACCESS_TOKEN: TOKEN }, now: NOW });
  assert.deepEqual(box, { inboundId: c.id, label: 'Instagram', since: '2026-12-22T10:00:00Z', until: '2026-12-23T10:00:00.000Z', open: true, connected: true });
  assert.equal(JSON.stringify(box).includes(TOKEN), false);
});

test('History: our Instagram reply reads "Novikontas replied on Instagram", never "Wrote", and is never shown twice', async () => {
  const { messagesFor } = await import('../src/intake.js');
  const db = await openDb(':memory:');
  const c = await receive(db, { channel: 'instagram', externalId: 'h1', threadKey: 'igsid-7', receivedAt: '2026-12-22T10:00:00Z', body: 'Can I apply?', joinOpenThread: true });
  await receive(db, { channel: 'instagram', externalId: 'h2', threadKey: 'igsid-7', receivedAt: '2026-12-22T10:05:00Z', body: 'Yes, in March.', ownReply: true });
  await qualify(db, c.id, { qualification: 'lead', createPerson: true, by: 'test', nextAction: 'follow_up' });
  const pid = (await db.prepare('SELECT person_id FROM inbound WHERE id = ?').get(c.id)).person_id;
  // a reply sent after the person exists is logged in History as it is sent
  await receive(db, { channel: 'instagram', externalId: 'h3', threadKey: 'igsid-7', receivedAt: '2026-12-22T10:20:00Z', body: 'See you then.', ownReply: true });
  const ms = await messagesFor(db, pid);
  assert.deepEqual(ms.map((m) => [m.subject, m.direction, m.body]), [
    ['Novikontas replied on Instagram', 'out', 'Yes, in March.'], ['Wrote', 'in', 'Can I apply?']]);
  const ev = await db.prepare(`SELECT count(*) AS n FROM events WHERE person_id = ? AND subject = 'Novikontas replied on Instagram'`).get(pid);
  assert.equal(Number(ev.n), 1, 'the later reply is in History once, as its own event');
});

test('short Riga dates on the card and the box (HIS PICK B): "12:54" today, "tomorrow 13:34", "21.12 12:54" on another day', async () => {
  const fs = await import('node:fs'); const vm = await import('node:vm');
  const APP = fs.readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
  const grab = (start) => { const i = APP.indexOf(start); assert.ok(i >= 0, start); return APP.slice(i, APP.indexOf('\n', APP.indexOf(start.startsWith('function') ? '\n}' : ';\n', i) + 1)); };
  const src = APP.slice(APP.indexOf("const TZ = 'Europe/Riga';"), APP.indexOf('// Today in RIGA.')) + '\n' + grab('const cTodayIso = ') + '\n' + grab('const cDay = ')
    + '\n' + grab('const cDdMm = ') + '\n' + APP.slice(APP.indexOf('function cShortWhen(iso) {'), APP.indexOf('\n}', APP.indexOf('function cShortWhen(iso) {')) + 2) + '\nthis.f = cShortWhen;';
  const ctx = {}; vm.runInNewContext(src, ctx);
  const now = Date.now();
  assert.match(ctx.f(new Date(now).toISOString()), /^\d\d:\d\d$/);
  assert.match(ctx.f(new Date(now + 86400000).toISOString()), /^tomorrow \d\d:\d\d$/);
  assert.equal(ctx.f('2026-06-01T21:30:00Z'), '02.06 00:30', 'Riga summer time, the next day after midnight');
  assert.equal(ctx.f('2026-01-10T09:05:00Z'), '10.01 11:05', 'Riga winter time');
  assert.equal(ctx.f(null), '');
  assert.match(APP, /Novikontas replied \$\{esc\(cShortWhen\(r\.ourReplyAt\)\)\}/);
  assert.match(APP, /'closed since'\}<\/span><b>\$\{esc\(cShortWhen\(m\.until\)\)\}/);
});
