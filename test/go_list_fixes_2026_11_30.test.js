// PATCH 207, HIS PICK 30.11.2026 "Yes, fix all three" (the TC lane's audit of My Grand Opening list before his reminder):
// (1) Waiver asks first and the one who put a person on the shared list can take him back; (2) an Invite with every person taken
// out reads Not invited and gets no card; (3) a person listed twice (the same email) gets one email and one printed invitation.
// Gmail is faked; nothing is sent; every person is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './security_helpers.js';

const { openDb } = await import('../src/db.js');
const notify = await import('../lib/notify.js');
const s2 = await import('../src/tcs2send.js');
const ml = await import('../src/tcmylist.js');
const pass = await import('../src/tcgopass.js');
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const ENV = { CRM_SESSION_SECRET: 'x'.repeat(40), GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' };
const ME = { email: 'admin.both@novikontas.org', name: 'Admin' };
const MARCIS = 'marcis.zabovs' + '@novikontas.org';
function fakeGmail() {
  const sent = [];
  const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const fetchImpl = async (url, opt = {}) => {
    if (String(url).includes('/token')) return reply({ access_token: 'acc', scope: 'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.settings.basic' });
    if (String(url).endsWith('/settings/sendAs')) return reply({ sendAs: [{ sendAsEmail: ME.email, isPrimary: true }, { sendAsEmail: MARCIS, verificationStatus: 'accepted' }, { sendAsEmail: 'js' + '@novikontas.org', verificationStatus: 'accepted' }] });
    if (String(url).endsWith('/messages/send')) { sent.push(Buffer.from(JSON.parse(opt.body).raw, 'base64url').toString('utf8')); return reply({ id: 'm' + sent.length }); }
    return reply({}, 404);
  };
  return { fetchImpl, sent };
}
const row = (db, ch, sender, name, email, company = 'Doubled Example') => db.prepare(`INSERT INTO tc_go_stage2 (ch_contact_id, sender, name, first_name, company, email, link_code, mail_kind, loaded_at)
  VALUES (?,?,?,?,?,?,?,?,?)`).run(ch, sender, name, name.split(' ')[0], company, email, 'code' + ch, 'invite', '2026-11-30T08:00:00Z');

test('1. Waiver asks first; the shared list gives the one who put him there a Take back', () => {
  assert.ok(APP.includes("onclick=\"T_ML.wv=${Number(p.id)};T_ML.po=null;tcMlDraw()\">Waiver</button>"), 'Waiver opens the question, nothing is sent yet');
  assert.ok(APP.includes('T_ML.wv === p.id ? tcWvAsk(p)'));
  assert.ok(APP.includes('<legend>Put ${name} on the shared list?</legend>'));
  assert.ok(APP.includes('onclick="tcWvPut(${Number(p.id)})">Put on shared list</button>'), 'only the second press puts him there');
  assert.ok(APP.includes("${x.mine ? 'Take back' : 'Take onto my list'}"));
  assert.ok(!APP.includes("${x.mine ? '' : `<div class=\"tcpo-btns\">"), 'no own waiver without a way back');
});

test('1. the server: the owner takes his own waiver back and the person is on his list again', async () => {
  const db = await openDb();
  const id = Number((await row(db, 'W1', 'Marcis', 'Wanda Example', 'wanda@example.com')).lastInsertRowid);
  assert.equal((await ml.myList(db, 'Marcis')).people, 1);
  await pass.waive(db, 'Marcis', id, 'Mārcis');
  assert.equal((await ml.myList(db, 'Marcis')).people, 0, 'on the shared list');
  assert.equal((await pass.take(db, 'Marcis', id, 'Mārcis')).to, 'Marcis');
  assert.equal((await ml.myList(db, 'Marcis')).people, 1, 'back');
});

test('2. an Invite with every person taken out: the card reads Not invited, no card for the print run', async () => {
  assert.ok(APP.includes("const inv = g.decision === 'invite' && left < g.people.length;"));
  assert.ok(APP.includes('<div class="tcml-t done ${inv ? \'inv\' : \'no\'}"'));
  const db = await openDb();
  const a = Number((await row(db, 'E1', 'Marcis', 'Emil Example', 'emil@example.com', 'Empty Example')).lastInsertRowid);
  const b = Number((await row(db, 'E2', 'Marcis', 'Ella Example', 'ella@example.com', 'Kept Example')).lastInsertRowid);
  const L = await ml.myList(db, 'Marcis');
  const key = (n) => L.groups.find((g) => g.name === n).key;
  await ml.saveState(db, 'Marcis', { picks: { [key('Empty Example')]: { decision: 'invite', way: 'digital,printed' }, [key('Kept Example')]: { decision: 'invite', way: 'digital,printed' } }, out: [a], moves: {} }, 'Mārcis');
  const L2 = await ml.myList(db, 'Marcis');
  assert.ok(L2.groups.find((g) => g.name === 'Empty Example').people.every((p) => p.out && p.decision === 'no'), 'nobody there is invited');
  assert.deepEqual((await ml.postcardRows(db, ['Marcis'])).map((r) => r.person), ['Ella Example']);
  assert.ok(!(await ml.digitalIds(db, 'Marcis')).has(a) && (await ml.digitalIds(db, 'Marcis')).has(b));
  const src = fs.readFileSync(path.join(ROOT, 'src', 'tcmylist.js'), 'utf8');
  assert.ok(src.includes("if (g.people.every((p) => p.out)) continue;   // patch 207"), 'no card is linked');
  assert.ok(src.includes('if (!people.length) continue;   // patch 207'), 'no row in the cards export');
});

test('3. a person listed twice (one list or two) is one printed invitation', async () => {
  const db = await openDb();
  await row(db, 'D1', 'Marcis', 'Dora Example', 'Dora@Example.com');
  await row(db, 'D2', 'Marcis', 'Dora Example', 'dora@example.com');
  await row(db, 'D3', 'JS', 'Dora Example', 'dora@example.com');
  await row(db, 'N1', 'Marcis', 'Nils Example', null);
  for (const code of ['Marcis', 'JS']) {
    const L = await ml.myList(db, code);
    await ml.saveState(db, code, { picks: Object.fromEntries(L.groups.map((g) => [g.key, { decision: 'invite', way: 'digital,printed' }])), out: [], moves: {} }, code);
  }
  const rows = await ml.postcardRows(db, ['Marcis', 'JS']);
  assert.deepEqual(rows.map((r) => r.person).sort(), ['Dora Example', 'Nils Example']);
  assert.equal(ml.printKey({ email: ' A@B.com ' }, 'X'), 'e:a@b.com');
  assert.equal(ml.printKey({ label: 'Nils Example' }, 'Doubled Example'), 'n:nils example|doubled example');
});

test('3. a person listed twice gets the email once; the second row is marked same_email and counted, never sent or picked again', async () => {
  const db = await openDb();
  await notify.saveToken(db, '1//refresh', ENV);
  await row(db, 'S1', 'Marcis', 'Sara Example', 'sara@example.com');
  await row(db, 'S2', 'Marcis', 'Sara Example', 'SARA@example.com ');
  await row(db, 'S3', 'Marcis', 'Tom Example', 'tom@example.com');
  await row(db, 'S4', 'JS', 'Sara Example', 'sara@example.com');
  for (const code of ['Marcis', 'JS']) await ml.saveState(db, code, { picks: Object.fromEntries((await ml.myList(db, code)).groups.map((g) => [g.key, { decision: 'invite', way: 'digital' }])), out: [], moves: {} }, code);
  const G = fakeGmail();
  const a = await s2.sendNext(db, 'Marcis', 'b-dup-0001', ME, { env: ENV, fetchImpl: G.fetchImpl });
  assert.deepEqual([a.ok, a.sent, a.same, a.left], [true, 2, 1, 0]);
  const b = await s2.sendNext(db, 'JS', 'b-dup-0002', ME, { env: ENV, fetchImpl: G.fetchImpl });
  assert.deepEqual([b.sent, b.same], [0, 1], 'on another list too');
  const to = G.sent.map((m) => m.match(/^To: (.+)$/m)[1].trim().toLowerCase());
  assert.deepEqual(to.sort(), ['sara@example.com', 'tom@example.com'], 'Sara once');
  assert.equal((await s2.sendNext(db, 'Marcis', 'b-dup-0003', ME, { env: ENV, fetchImpl: G.fetchImpl })).sent, 0, 'never picked again');
  const O = await s2.overview(db, { env: ENV, fetchImpl: G.fetchImpl });
  const m = O.senders.find((x) => x.code === 'Marcis'), j = O.senders.find((x) => x.code === 'JS');
  assert.deepEqual([m.n, m.sent, m.same, m.left], [3, 2, 1, 0]);
  assert.deepEqual([j.n, j.sent, j.same, j.left], [1, 0, 1, 0]);
  assert.equal(await s2.todaySent(db), 2, 'the duplicates do not count toward the day cap');
  assert.ok(APP.includes('all = y.sent + y.refused + (y.same || 0) >= y.n - y.noCode && y.n > 0;'));
});
