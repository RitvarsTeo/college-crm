// A TEST DATABASE THE SIZE OF PRODUCTION, AND 10x (patch 215, the byte budget). Invented rows only (example.test).
// Row counts = the production tables on 01.12.2026 (from that night's backup manifest); texts are shorter than real ones,
// which changes the size of a read but not whether it grows with the table, and that growth is what the budget catches.
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.js';

export const TODAY = { people: 924, events: 2939, field_values: 13705, inbound: 8461, inbound_line: 8600, tc_mail: 13323, tc_companies: 2014,
  tc_company_contacts: 3347, tc_company_courses: 5940, tc_activities: 9841, tasks: 279, sis_applicants: 644 };

const pad = (i, n = 7) => String(i).padStart(n, '0');
const day = (i) => new Date(Date.UTC(2026, 0, 1) + (i % 330) * 86400000 + (i % 86400) * 1000).toISOString();
const text = (i, n) => ('Test text ' + i + ' ').repeat(Math.ceil(n / 14)).slice(0, n);

/** Adds `scale` x today's rows to the database file (call again with more to grow it). `start` = rows already there per table. */
export async function seedFile(file, { scale = 1, start = {} } = {}) {
  const d = await openDb(file); await d.close();           // the schema, exactly as the app makes it
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA foreign_keys = OFF; PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF; BEGIN');
  const n = (t) => Math.round(TODAY[t] * scale);
  const from = (t) => start[t] || 0;
  const people = (i) => 'p' + pad(i);
  const nPeople = from('people') + n('people'), nCo = from('tc_companies') + n('tc_companies'), nIn = from('inbound') + n('inbound');
  const ins = (sql) => raw.prepare(sql);
  const P = ins(`INSERT INTO people (id, name, status, email, phone, owner, programme, source_channel, created_at) VALUES (?,?,?,?,?,?,?,?,?)`);
  for (let i = from('people'); i < nPeople; i++) P.run(people(i), 'Test Person ' + i, ['New', 'Contacted', 'Applied', 'Admitted'][i % 4], `p${i}@example.test`, '+3712' + pad(i), 'Ieva', 'NAV', 'web', day(i));
  const E = ins(`INSERT INTO events (person_id, kind, occurred_at, origin, body) VALUES (?,?,?,?,?)`);
  for (let i = from('events'); i < from('events') + n('events'); i++) E.run(people(i % nPeople), 'note', day(i), 'manual', text(i, 200));
  const F = ins(`INSERT INTO field_values (person_id, field, value, provenance, recorded_at) VALUES (?,?,?,?,?)`);
  for (let i = from('field_values'); i < from('field_values') + n('field_values'); i++) F.run(people(i % nPeople), ['email', 'phone', 'programme', 'city'][i % 4], 'v' + i + '@example.test', 'test', day(i));
  const I = ins(`INSERT INTO inbound (channel, received_at, surface_at, suggested, state, body, contact_name, contact_email, contact_phone, person_id) VALUES (?,?,?,?,?,?,?,?,?,?)`);
  for (let i = from('inbound'); i < nIn; i++) I.run(['gmail', 'phone', 'web', 'whatsapp'][i % 4], day(i), day(i), 'new', i % 50 === 0 ? 'new' : 'archived', text(i, 300), 'Test Lead ' + i, `l${i}@example.test`, '+3712' + pad(i + 5000000), i % 3 ? people(i % nPeople) : null);
  const L = ins(`INSERT INTO inbound_line (inbound_id, seq, channel, received_at, kind, body) VALUES (?,?,?,?,?,?)`);
  for (let i = from('inbound_line'); i < from('inbound_line') + n('inbound_line'); i++) L.run(1 + (i % nIn), i, 'gmail', day(i), 'message', text(i, 200));
  const M = ins(`INSERT INTO tc_mail (message_id, thread_id, direction, at, received_at, from_addr, subject, body) VALUES (?,?,?,?,?,?,?,?)`);
  for (let i = from('tc_mail'); i < from('tc_mail') + n('tc_mail'); i++) M.run('m' + i, 't' + Math.floor(i / 3), i % 3 === 2 ? 'out' : 'in', day(i), day(i), `c${i % 4000}@example-port.test`, 'Course dates ' + i, text(i, 300));
  const C = ins(`INSERT INTO tc_companies (id, name, name_key, status, created_at) VALUES (?,?,?,?,?)`);
  for (let i = from('tc_companies'); i < nCo; i++) C.run(i + 1, 'Test Company ' + i, 'test company ' + i, 'active', day(i));
  const K = ins(`INSERT INTO tc_company_contacts (company_id, name, email, created_at) VALUES (?,?,?,?)`);
  for (let i = from('tc_company_contacts'); i < from('tc_company_contacts') + n('tc_company_contacts'); i++) K.run(1 + (i % nCo), 'Test Contact ' + i, `c${i}@example-port.test`, day(i));
  const Y = ins(`INSERT INTO tc_company_courses (company_id, year, recorded_at, attendees) VALUES (?,?,?,?)`);
  for (let i = from('tc_company_courses'); i < from('tc_company_courses') + n('tc_company_courses'); i++) Y.run(1 + (i % nCo), 2020 + (i % 7), day(i), i % 30);
  const A = ins(`INSERT INTO tc_activities (company_id, kind, occurred_at, body) VALUES (?,?,?,?)`);
  for (let i = from('tc_activities'); i < from('tc_activities') + n('tc_activities'); i++) A.run(1 + (i % nCo), 'note', day(i), text(i, 200));
  const T = ins(`INSERT INTO tasks (person_id, label, due_at, created_at, done_at) VALUES (?,?,?,?,?)`);
  for (let i = from('tasks'); i < from('tasks') + n('tasks'); i++) T.run(people(i % nPeople), 'Call back ' + i, day(i), day(i), i % 2 ? day(i) : null);
  const S = ins(`INSERT INTO sis_applicants (reference, application_id, status, changed_at, synced_at, programme_code) VALUES (?,?,?,?,?,?)`);
  for (let i = from('sis_applicants'); i < from('sis_applicants') + n('sis_applicants'); i++) S.run('R' + i, 'A' + i, 'submitted', day(i), day(i), 'NAV');
  raw.exec('COMMIT');
  raw.close();
  return Object.fromEntries(Object.keys(TODAY).map((t) => [t, from(t) + n(t)]));
}
