// NAME CORRECTIONS (patch 220, his correction + pick 03.12.2026 "Fix in Intake"): her name is "Tetiana Maksimoviča"; TeleGroup sends
// "Tetjana Maksimoviča". An admin sets the name Intake shows for a name the phone system sends, with history; a new call stores and
// shows the corrected name, on the call and on the person's History line. Invented callers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { shownName, setName, listNames } from '../src/phoneext.js';
import { storeCall } from '../src/sync.js';
import { ROOT } from './security_helpers.js';

test('a correction is set, kept with history, cleared again; no correction = the name as sent', async () => {
  const db = await openDb(':memory:');
  assert.equal(await shownName(db, 'Tetjana Maksimoviča'), 'Tetjana Maksimoviča');
  assert.deepEqual(await setName(db, { phoneName: '  Tetjana   Maksimoviča ', shown: 'Tetiana Maksimoviča', by: 'Ritvars', at: '2026-12-03T10:00:00Z' }), { changed: true });
  assert.equal(await shownName(db, 'Tetjana Maksimoviča'), 'Tetiana Maksimoviča');
  assert.deepEqual(await setName(db, { phoneName: 'Tetjana Maksimoviča', shown: 'Tetiana Maksimoviča', by: 'Ritvars' }), { changed: false }, 'the same again is no change');
  assert.equal(await shownName(db, 'Laura Šķirmante'), 'Laura Šķirmante', 'other names untouched');
  assert.equal(await shownName(db, null), null);
  await setName(db, { phoneName: 'Tetjana Maksimoviča', shown: '', by: 'Admin', at: '2026-12-03T11:00:00Z' });
  assert.equal(await shownName(db, 'Tetjana Maksimoviča'), 'Tetjana Maksimoviča', 'cleared = as sent');
  const [n] = await listNames(db);
  assert.deepEqual(n.history.map((h) => [h.from, h.to, h.by]), [[ 'Tetiana Maksimoviča', null, 'Admin'], [null, 'Tetiana Maksimoviča', 'Ritvars']]);
  await assert.rejects(setName(db, { phoneName: '', shown: 'x', by: 'a' }), /Which name/);
  await db.close();
});

test('a new call answered by "Tetjana Maksimoviča" is stored and logged as "Tetiana Maksimoviča"', async () => {
  const db = await openDb(':memory:');
  await setName(db, { phoneName: 'Tetjana Maksimoviča', shown: 'Tetiana Maksimoviča', by: 'Ritvars' });
  await db.prepare("INSERT INTO people (id, name, phone, status, created_at) VALUES ('px1', 'Invented Caller', '+37120000099', 'New', '2026-12-01T00:00:00Z')").run();
  const out = { seen: 0, logged: 0, inbox: 0, again: 0, filtered: 0, noNumber: 0, callBack: 0 };
  await storeCall(db, { uniqueid: 'c.tm1', created_at: '2026-12-03T09:00:00Z', queue: '1001*Q-OTHER', caller_num: '+37120000099', picked_up: true,
    operator_name: 'Tetjana Maksimoviča', duration_sec: 60, talk_sec: 40 }, 'test', '2026-12-03T09:02:00Z', out, { events: false });
  const c = await db.prepare("SELECT operator_name FROM pbx_calls WHERE uniqueid = 'c.tm1'").get();
  assert.equal(c.operator_name, 'Tetiana Maksimoviča');
  const e = await db.prepare("SELECT subject FROM events WHERE person_id = 'px1' AND kind = 'call'").get();
  assert.match(e.subject, /answered by Tetiana Maksimoviča$/);
  await db.close();
});

test('admin only, on the Phone extensions page; the pop-up feed shows the corrected name', () => {
  const server = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
  const i = server.indexOf("p === '/api/admin/phone-names'");
  assert.ok(i > 0 && server.slice(i, i + 400).includes("if (!me) return json(res, 403, { error: 'Name corrections are for admins only.' });"));
  const app = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
  assert.ok(app.includes('<h2>Names from the phone system</h2>') && app.includes("post('/api/admin/phone-names', { phoneName, shown })"));
  const pop = fs.readFileSync(path.join(ROOT, 'src', 'callpop.js'), 'utf8');
  assert.ok(pop.includes('(r.operator ? await shownName(db, r.operator) : null)'));
});
