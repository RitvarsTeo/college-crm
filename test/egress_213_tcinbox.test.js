// PATCH 213 (01.12.2026, the owner's pick "Yes, fix them", Supabase egress). Invented people and addresses only.
// The Training Centre Inbox reads the contacts and the auto rows of the cards it shows only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { recordTcMail, mailCards, TC_MAILBOX } from '../src/tcmail.js';

/** The database, recording each statement and how many rows and bytes it returned. */
function counted(db) {
  const log = [];
  const size = (r) => Object.values(r || {}).reduce((a, v) => a + (v == null ? 0 : Buffer.isBuffer(v) || v instanceof Uint8Array ? v.length : String(v).length), 0);
  return { log, db: { ...db, prepare(sql) {
    const st = db.prepare(sql);
    const note = (rows) => { log.push({ sql: sql.replace(/\s+/g, ' '), rows: rows.length, bytes: rows.reduce((a, r) => a + size(r), 0) }); return rows; };
    return { get: async (...a) => { const r = await st.get(...a); note(r ? [r] : []); return r; }, all: async (...a) => note(await st.all(...a)), run: (...a) => st.run(...a) };
  } } };
}

// ------------------------------------------------------------------------------------------------ 213
const msg = (id, thread, from, at) => ({ id, threadId: thread, mine: 'in', from, fromName: null, to: [TC_MAILBOX], subject: 'Course dates', body: 'Hello ' + id, sentAt: at, attachments: [] });

test('213: the Inbox reads the contacts and auto rows of its cards only, and shows the same cards', async () => {
  const base = await openDb(':memory:');
  await base.prepare(`INSERT INTO tc_companies (id, name, name_key, status, created_at) VALUES (1, 'Example Ship Ltd', 'example ship ltd', 'active', '2026-11-01'), (2, 'Other Port Ltd', 'other port ltd', 'active', '2026-11-01')`).run();
  for (let i = 0; i < 400; i++) await base.prepare(`INSERT INTO tc_company_contacts (company_id, name, email, created_at) VALUES (2, ?, ?, '2026-11-01')`).run(`Contact ${i}`, `c${i}@example-port.com`);
  await base.prepare(`INSERT INTO tc_company_contacts (company_id, name, email, created_at) VALUES (1, 'Anna Example', 'anna@example-ship.com', '2026-11-01')`).run();
  for (let i = 0; i < 300; i++) await base.prepare(`INSERT INTO tc_mail_auto (thread_id, segment, rule, company_id, at) VALUES (?, 'b2b', 'contact', 2, '2026-11-20T00:00:00Z')`).run('old' + i);
  await recordTcMail(base, [msg('m1', 't1', 'anna@example-ship.com', '2026-11-30T08:00:00.000Z'), msg('m2', 't2', 'nobody@example.test', '2026-11-30T09:00:00.000Z')]);
  const { db, log } = counted(base);
  const M = await mailCards(db, { handled: false });
  assert.equal(M.cards.length, 2);
  const anna = M.cards.find((c) => c.email === 'anna@example-ship.com');
  assert.equal(anna.company, 'Example Ship Ltd', 'the contact is still found (case and spaces as before)');
  assert.equal(anna.person, 'Anna Example');
  const contacts = log.filter((l) => /FROM tc_company_contacts/.test(l.sql));
  assert.ok(contacts.reduce((a, l) => a + l.rows, 0) <= 1, `contact rows read: ${contacts.map((l) => l.rows)} of 401`);
  const autos = log.filter((l) => /FROM tc_mail_auto/.test(l.sql));
  assert.equal(autos.reduce((a, l) => a + l.rows, 0), 0, 'no auto row of another conversation');
});
