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
