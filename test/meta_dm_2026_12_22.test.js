// 22.12.2026, production: the Instagram Inbox held 33 cards for 3 people. 15 were our own replies (echoes), every message
// was a card of its own (the thread key was our own account), and a message with no text (a photo) said nothing.
// His question the same day, "kapec novikontas replies ara?": our reply is never a card, it is OUR REPLY on their card and
// History, and counts as our answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { adaptAll, metaEchoes } from '../src/adapters.js';
import { openDb } from '../src/db.js';
import { receive } from '../src/intake.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const US = '17841400000000000';
const dm = (from, mid, message, to = US) => ({ sender: { id: from }, recipient: { id: to }, timestamp: 1766340000000, message: { mid, ...message } });
const box = (...messaging) => ({ object: 'instagram', entry: [{ id: US, time: 1766340000000, messaging }] });

test('adapter: our echo is our reply to the person, a read is nothing, a photo says so, the person is the thread', () => {
  const evs = adaptAll('instagram', box(
    dm('p1', 'm1', { text: 'Hello' }),
    dm(US, 'm2', { text: 'Hi, how can we help?', is_echo: true }, 'p1'),
    { sender: { id: 'p1' }, recipient: { id: US }, timestamp: 1766340000000, read: { mid: 'm2' } },
    dm('p1', 'm3', { attachments: [{ type: 'image', payload: { url: 'https://x' } }] })));
  assert.deepEqual(evs.map((e) => e.externalEventId), ['m1', 'm2', 'm3']);
  assert.deepEqual(evs.map((e) => Boolean(e.ownReply)), [false, true, false]);
  assert.equal(evs[2].messageBody, 'Sent a photo');
  assert.equal(evs[0].externalContactId, 'p1', 'the thread is the person, not our account');
  assert.equal(evs[1].externalContactId, 'p1', 'our echo belongs to the person it went to');
  assert.equal(metaEchoes(box(dm(US, 'e', { text: 'x', is_echo: true }, 'p1'))), 1);
  assert.deepEqual(adaptAll('instagram', box({ sender: { id: 'p1' }, recipient: { id: US }, timestamp: 1, read: { mid: 'm2' } })), [], 'a read only: nothing, and no error');
});

function startServer(env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], {
      env: { ...process.env, PORT: '0', CRM_DB: ':memory:', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.stdout.on('data', (d) => { const m = String(d).match(/http:\/\/localhost:(\d+)/); if (m) resolve({ child, port: Number(m[1]) }); });
    child.on('exit', (code) => reject(new Error(`server exited (${code}): ${err}`)));
    setTimeout(() => reject(new Error('server did not start: ' + err)), 8000);
  });
}

test('a signed delivery: one card per person, our echoes counted and never a card, a read-only delivery is a 200', async (t) => {
  const { child, port } = await startServer({ CHANNEL_MODE_INSTAGRAM: 'test', META_APP_SECRET: 's3cret' });
  t.after(() => child.kill());
  const post = async (raw) => {
    const body = JSON.stringify(raw);
    const sig = 'sha256=' + crypto.createHmac('sha256', 's3cret').update(body).digest('hex');
    const r = await fetch(`http://127.0.0.1:${port}/api/inbound/instagram`, { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig }, body });
    return { status: r.status, ...(await r.json()) };
  };
  const a = await post(box(dm('p1', 'a1', { text: 'I would like to apply for navigation' }), dm('p1', 'a2', { text: 'what documents do I need?' })));
  assert.equal(a.status, 200);
  assert.equal(a.all[0].inboundId, a.all[1].inboundId, 'two messages, one card');
  const b = await post(box(dm(US, 'e1', { text: 'Thank you, we will answer', is_echo: true }, 'p1'), dm('p1', 'a3', { attachments: [{ type: 'file' }] })));
  assert.equal(b.echoes, 1);
  assert.equal(b.all[0].outcome, 'our reply on their card', 'our echo is not a card');
  assert.equal(b.all[0].inboundId, a.all[0].inboundId, 'our reply sits on their card');
  assert.equal(b.all[1].inboundId, a.all[0].inboundId, 'the next message joins the same card');
  const c = await post(box(dm('p2', 'c1', { text: 'Hello' })));
  assert.notEqual(c.inboundId, a.all[0].inboundId, 'another person: another card');
  const d = await post(box({ sender: { id: 'p1' }, recipient: { id: US }, timestamp: 1, read: { mid: 'e1' } }));
  assert.equal(d.status, 200, 'a read is answered 200, so Meta never retries it');
  assert.equal(d.messages, 0);
});

test('our echo on a person\'s card: History "Novikontas replied on Instagram" with the text, their question answered, stage Contacted', async () => {
  const db = await openDb(':memory:');
  await db.prepare(`INSERT INTO people (id, name, email, phone, status, owner, created_at) VALUES ('pp', 'Test Person', null, null, 'New', 'Admissions', '2026-12-20T08:00:00Z')`).run();
  const card = await receive(db, { channel: 'instagram', externalId: 'in1', threadKey: 'p1', receivedAt: '2026-12-21T10:00:00Z', body: 'Can I apply?', attachTo: 'pp' });
  const before = await db.prepare("SELECT count(*) n FROM inbound").get();
  assert.ok(Number((await db.prepare("SELECT count(*) n FROM tasks WHERE person_id = 'pp' AND label = 'Answer the question' AND done_at IS NULL").get()).n) >= 1, 'their message asked a question');
  const r = await receive(db, { channel: 'instagram', externalId: 'echo1', threadKey: 'p1', receivedAt: '2026-12-21T10:05:00Z', body: 'Yes, here is how', ownReply: true });
  assert.equal(r.ownReply, true);
  assert.equal(r.id, Number(card.id));
  assert.equal((await db.prepare("SELECT count(*) n FROM inbound").get()).n, before.n, 'no new card');
  const line = await db.prepare("SELECT kind, body FROM inbound_line WHERE external_id = 'echo1'").get();
  assert.deepEqual({ ...line }, { kind: 'reply', body: 'Yes, here is how' });
  const ev = await db.prepare("SELECT subject, body, direction FROM events WHERE person_id = 'pp' AND subject LIKE 'Novikontas replied%'").get();
  assert.deepEqual({ ...ev }, { subject: 'Novikontas replied on Instagram', body: 'Yes, here is how', direction: 'out' });
  const open = await db.prepare("SELECT count(*) n FROM tasks WHERE person_id = 'pp' AND label = 'Answer the question' AND done_at IS NULL").get();
  assert.equal(Number(open.n), 0, 'their question counts as answered');
  assert.equal((await db.prepare("SELECT status FROM people WHERE id = 'pp'").get()).status, 'Contacted');
  const again = await receive(db, { channel: 'instagram', externalId: 'echo1', threadKey: 'p1', receivedAt: '2026-12-21T10:05:00Z', body: 'Yes, here is how', ownReply: true });
  assert.equal(again.duplicate, true, 'a repeat delivery is not a second reply');
});
