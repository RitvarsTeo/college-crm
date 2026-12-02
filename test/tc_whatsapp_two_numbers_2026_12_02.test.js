// THE TRAINING CENTRE'S SECOND WHATSAPP NUMBER (patch 219, 02.12.2026, his word "lets move on with this"): TeleGroup also forwards
// +371 67399999 (Meta phone id 671117976085321). The test of 01.12.2026 was answered "not the Training Centre number"; the same
// payload (its shape, ids and text; the sender's number replaced by an invented one) now makes a Training Centre Inbox card that
// says which of our numbers it came to. Any other phone id is still ignored; the gate is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { receiveTcWhatsApp, tcInbox, TC_PHONES, tcNumberOf, whatsappForwardGate } from '../src/tcwhatsapp.js';
import { ROOT } from './security_helpers.js';

const SENDER = '37120000077';   // invented
const delivery = (phoneId, display, id, text) => ({ object: 'whatsapp_business_account', entry: [{ id: '1237110144674757', changes: [{ field: 'messages', value: {
  messaging_product: 'whatsapp', metadata: { display_phone_number: display, phone_number_id: phoneId },
  contacts: [{ profile: { name: 'Test Sender' }, wa_id: SENDER }],
  messages: [{ from: SENDER, id, timestamp: '1796120940', type: 'text', text: { body: text } }] } }] }] });

test('both Training Centre numbers, each with its number, in one place', () => {
  assert.deepEqual(TC_PHONES, { '654184684448536': '62444609', '671117976085321': '67399999' });
  assert.equal(tcNumberOf('671117976085321'), '67399999');
  assert.equal(tcNumberOf('654184684448536'), '62444609');
  assert.equal(tcNumberOf('999'), '');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'tcwhatsapp.js'), 'utf8');
  assert.ok(src.includes("'671117976085321': '67399999',   // +371 67399999") && src.includes("'654184684448536': '62444609',   // +371 62444609"));
});

test("the 01.12 test payload to 67399999 makes a Training Centre Inbox card that says it came to 67399999", async () => {
  const db = await openDb(':memory:');
  const r = await receiveTcWhatsApp(db, delivery('671117976085321', '37167399999', 'wamid.TEST0112', 'Helllou, kā sokas ?'));
  assert.deepEqual(r, { ok: true, stored: 1, duplicates: 0 });
  const row = await db.prepare('SELECT phone_id, from_num, body FROM tc_whatsapp_in').get();
  assert.deepEqual([row.phone_id, row.from_num, row.body], ['671117976085321', SENDER, 'Helllou, kā sokas ?']);
  const box = await tcInbox(db);
  const card = box.cards.find((c) => c.kind === 'whatsapp');
  assert.equal(card.to, '67399999');
  assert.equal(card.messages[0].to, '67399999');
  // and the first number still works, and says so
  await receiveTcWhatsApp(db, delivery('654184684448536', '37162444609', 'wamid.TEST0113', 'Second number'));
  const rows = await db.prepare('SELECT message_id, phone_id FROM tc_whatsapp_in ORDER BY message_id').all();
  assert.deepEqual(rows.map((x) => [x.message_id, x.phone_id]), [['wamid.TEST0112', '671117976085321'], ['wamid.TEST0113', '654184684448536']]);
  await db.close();
});

test('an unknown phone id is still ignored, and nothing is kept', async () => {
  const db = await openDb(':memory:');
  const r = await receiveTcWhatsApp(db, delivery('111111111111111', '37123111114', 'wamid.OTHER', 'academy'));
  assert.match(r.ignored, /not the Training Centre number/);
  assert.equal(Number((await db.prepare('SELECT COUNT(*) AS n FROM tc_whatsapp_in').get()).n), 0);
  await db.close();
});

test('the card says which number on the page; the gate (token AND address, own secret) is unchanged', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
  assert.ok(app.includes("`WhatsApp${c.to ? ` to ${esc(c.to)}` : ''}`"));
  const env = { WHATSAPP_FORWARD_SECRET: 's3cret' };
  const req = (ip) => ({ headers: { 'x-forwarded-for': ip }, socket: { remoteAddress: ip } });
  assert.equal(whatsappForwardGate(req('193.110.8.106'), new URL('http://x/api/inbound/whatsapp-tc?token=wrong'), env).ok, false);
  assert.equal(whatsappForwardGate(req('10.0.0.1'), new URL('http://x/api/inbound/whatsapp-tc?token=s3cret'), env).ok, false);
  assert.equal(whatsappForwardGate(req('193.110.8.106'), new URL('http://x/api/inbound/whatsapp-tc?token=s3cret'), {}).ok, false, 'no secret = refused');
});
