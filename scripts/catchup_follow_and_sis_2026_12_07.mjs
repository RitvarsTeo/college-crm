// ONE-OFF CATCH-UP (07.12.2026) for two rules that work forward only once released:
//   (3) TASKS FOLLOW THE CORRESPONDENCE (his rule 07.12.2026): an open "Answer the question" that our email answered
//       later, an open "Answer the question" / "Call back" that an answered call with them answered later, the open
//       steps of a person already Admitted or Not proceeding (a step they gave us AFTER finishing stays until answered),
//       and our sent mail stored with no person whose conversation has one person now.
//   (4) SIS WINS (his decision 07.12.2026): the stage the SIS says (also out of Not proceeding when the SIS says admitted
//       or matriculated), the programme of the furthest SIS application, a withdrawal with nothing else active ->
//       Not proceeding "Withdrew application" (its open steps close too).
// The same rules as src/mailauto.js and src/sync.js, written as History lines the same way (actor Intake / SIS).
// DRY RUN by default: prints counts and row ids only (no names, emails or phones), changes nothing.
// --apply (ONLY on his word through MASTER): writes a backup of exactly the rows it will touch (tasks, mail_sent, people)
// with their sha256, then everything in ONE transaction; a row that changed meanwhile is left alone.
//
//   node scripts/catchup_follow_and_sis_2026_12_07.mjs            (dry run)
//   node scripts/catchup_follow_and_sis_2026_12_07.mjs --apply
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { SIS_STAGE, SIS_WINS_OVER_CLOSED, WITHDREW } from '../src/sync.js';
import { CONFIG } from '../src/intake.js';

const BACKUPS = 'C:/Users/ritvarsv/Desktop/WF/Local Repo/Projects/Backups';
const require = createRequire(BACKUPS + '/x.js');
const pg = require('pg');
const { readEnv, sha, stamp } = await import('file:///C:/Users/ritvarsv/Desktop/WF/Local%20Repo/Projects/Backups/lib.mjs');
const env = readEnv('C:/Users/ritvarsv/Desktop/WF/Local Repo/Projects/College CRM/crm-applications/.env.local', ['INTAKE_SUPABASE_DATABASE_URL']);
const purl = new URL(env.INTAKE_SUPABASE_DATABASE_URL.trim()); purl.searchParams.delete('sslmode'); purl.searchParams.delete('channel_binding');
const APPLY = process.argv.includes('--apply');
const NOW = new Date().toISOString();
const T = (s) => (s ? Date.parse(s) : NaN);
const dm = (iso) => { const o = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Riga', day: '2-digit', month: '2-digit' }).formatToParts(new Date(iso)).map((x) => [x.type, x.value])); return `${o.day}.${o.month}`; };
const ANSWER = 'Answer the question', CALL_BACK = 'Call back', IN_TOUCH = [ANSWER, CALL_BACK], FINISHED = ['Admitted', 'Not proceeding'];
const ORDER = CONFIG.stageOrder || ['New', 'Contacted', 'Follow-up', 'Application', 'Admitted'];
const RANK = ['submitted', 'admitted', 'matriculated'];

const pc = new pg.Client({ connectionString: purl.toString(), ssl: { ca: fs.readFileSync('C:/Users/ritvarsv/Desktop/WF/Local Repo/Projects/College CRM/crm-tc-data2/config/supabase-root-2021-ca.crt', 'utf8'), rejectUnauthorized: true } });
await pc.connect();
const q = async (s, a = []) => (await pc.query(s, a)).rows;
try {
  await pc.query(APPLY ? 'BEGIN' : 'BEGIN READ ONLY');
  const people = new Map((await q('SELECT id, status, programme, first_channel, closed_reason, closed_tag, admitted_at FROM crm.people')).map((p) => [p.id, p]));
  const tasks = await q('SELECT id, person_id, label, due_at, created_at FROM crm.tasks WHERE done_at IS NULL');
  const inbound = await q("SELECT id, person_id, thread_key, channel FROM crm.inbound WHERE person_id IS NOT NULL OR thread_key IS NOT NULL");
  const mail = await q("SELECT id, person_id, inbound_id, thread_key, sent_at, subject, COALESCE(direction, 'out') AS dir FROM crm.mail_sent");
  const calls = await q('SELECT person_id, called_at FROM crm.pbx_calls WHERE picked_up = 1 AND person_id IS NOT NULL');
  const finishedAt = new Map((await q(`SELECT person_id, new_value, MAX(occurred_at) AS at FROM crm.events WHERE kind = 'status' AND new_value IN ('Admitted','Not proceeding') GROUP BY 1, 2`)).map((r) => [r.person_id + '|' + r.new_value, r.at]));
  const sis = await q('SELECT reference, application_id, programme_code, status, changed_at, person_id FROM crm.sis_applicants WHERE person_id IS NOT NULL');

  // ---------- (3c) our mail with no person, whose conversation has one person now
  const byInbound = new Map(inbound.map((r) => [Number(r.id), r]));
  const threadPeople = new Map();
  for (const r of inbound) if (r.thread_key && r.person_id) { const s = threadPeople.get(r.thread_key) || new Set(); s.add(r.person_id); threadPeople.set(r.thread_key, s); }
  const links = [];
  for (const m of mail) {
    if (m.person_id || m.dir !== 'out') continue;
    const viaCard = m.inbound_id && byInbound.get(Number(m.inbound_id)) && byInbound.get(Number(m.inbound_id)).person_id;
    const viaThread = m.thread_key && threadPeople.get(m.thread_key) && threadPeople.get(m.thread_key).size === 1 ? [...threadPeople.get(m.thread_key)][0] : null;
    const pid = viaCard || viaThread;
    if (pid && people.has(pid)) links.push({ mailId: m.id, personId: pid, sentAt: m.sent_at, subject: m.subject });
  }
  const linked = new Map(links.map((l) => [String(l.mailId), l.personId]));

  // ---------- (3a, 3b) answered steps
  const outFor = new Map();   // person -> our mail times (theirs by person, by one of their cards, by one of their threads)
  const theirThreads = new Map(), theirCards = new Map();
  for (const r of inbound) if (r.person_id) {
    (theirCards.get(r.person_id) || theirCards.set(r.person_id, new Set()).get(r.person_id)).add(Number(r.id));
    if (r.thread_key) (theirThreads.get(r.person_id) || theirThreads.set(r.person_id, new Set()).get(r.person_id)).add(r.thread_key);
  }
  for (const m of mail) {
    if (m.dir !== 'out') continue;
    const pids = new Set([m.person_id || linked.get(String(m.id))].filter(Boolean));
    for (const [pid, cards] of theirCards) if (m.inbound_id && cards.has(Number(m.inbound_id))) pids.add(pid);
    for (const [pid, ths] of theirThreads) if (m.thread_key && ths.has(m.thread_key)) pids.add(pid);
    for (const pid of pids) (outFor.get(pid) || outFor.set(pid, []).get(pid)).push(m.sent_at);
  }
  const callFor = new Map();
  for (const c of calls) (callFor.get(c.person_id) || callFor.set(c.person_id, []).get(c.person_id)).push(c.called_at);
  const firstAfter = (times, at) => (times || []).filter((t) => T(t) >= T(at)).sort((a, b) => T(a) - T(b))[0] || null;

  const closes = [];   // { taskId, personId, label, at, how, body }
  const closing = new Set();
  for (const t of tasks) {
    if (!IN_TOUCH.includes(t.label)) continue;
    const byCall = firstAfter(callFor.get(t.person_id), t.due_at);
    const byMail = t.label === ANSWER ? firstAfter(outFor.get(t.person_id), t.due_at) : null;
    const pick = [byMail && { at: byMail, how: 'We replied by email', kind: 'mail' }, byCall && { at: byCall, how: 'We spoke on the phone', kind: 'call' }]
      .filter(Boolean).sort((a, b) => T(a.at) - T(b.at))[0];
    if (!pick) continue;
    closes.push({ taskId: t.id, personId: t.person_id, label: t.label, at: pick.at, outcome: `Closed by Intake: ${pick.how}`, body: `${pick.how} ${dm(pick.at)} - set by Intake`, why: pick.kind });
    closing.add(String(t.id));
  }

  // ---------- (4) SIS wins: computed before (3d) because a withdrawal finishes the person too
  const sisBy = new Map();
  for (const r of sis) (sisBy.get(r.person_id) || sisBy.set(r.person_id, []).get(r.person_id)).push(r);
  const stageMoves = [], progMoves = [], withdrawals = [];
  for (const [pid, rows] of sisBy) {
    const p = people.get(pid);
    if (!p) continue;
    let target = null;
    for (const r of rows) {
      if (r.status === 'registered' && p.first_channel === 'sis') continue;
      const t = SIS_STAGE[r.status];
      if (t && (target === null || ORDER.indexOf(t) > ORDER.indexOf(target))) target = t;
    }
    const over = rows.some((r) => SIS_WINS_OVER_CLOSED.includes(r.status));
    if (target) {
      const from = ORDER.indexOf(p.status), to = ORDER.indexOf(target);
      const reopen = p.status === 'Not proceeding' && over;
      if (to >= 0 && (reopen || (p.status !== 'Not proceeding' && !(from >= 0 && to <= from)))) stageMoves.push({ personId: pid, from: p.status, to: target, reopen });
    }
    const apps = rows.filter((r) => RANK.includes(r.status) && r.programme_code)
      .sort((a, b) => RANK.indexOf(b.status) - RANK.indexOf(a.status) || String(b.changed_at || '').localeCompare(String(a.changed_at || '')));
    if (apps.length && apps[0].programme_code !== p.programme) progMoves.push({ personId: pid, from: p.programme, to: apps[0].programme_code, status: apps[0].status });
    const withApp = rows.filter((r) => r.application_id);
    if (withApp.length && withApp.some((r) => r.status === 'withdrawn') && !withApp.some((r) => RANK.includes(r.status)) && !FINISHED.includes(p.status))
      withdrawals.push({ personId: pid, from: p.status });
  }
  const willBe = new Map(people.entries());
  const after = (pid) => { const m = stageMoves.find((x) => x.personId === pid); const w = withdrawals.find((x) => x.personId === pid);
    return w ? 'Not proceeding' : m ? m.to : (people.get(pid) || {}).status; };

  // ---------- (3d) open steps of finished people (now, or after (4)); a step they gave us after finishing stays
  const finishCloses = [];
  for (const t of tasks) {
    if (closing.has(String(t.id))) continue;
    const st = after(t.person_id);
    if (!FINISHED.includes(st)) continue;
    const p = people.get(t.person_id);
    const changesNow = st !== p.status;
    const at = changesNow ? NOW : (finishedAt.get(t.person_id + '|' + st) || (st === 'Admitted' ? p.admitted_at : null));
    if (IN_TOUCH.includes(t.label) && (!at || T(t.due_at) > T(at))) continue;   // they got in touch after finishing: still to answer
    finishCloses.push({ taskId: t.id, personId: t.person_id, label: t.label, status: st, outcome: `Closed by Intake: the person is ${st}`,
      body: `The person is ${st}${changesNow ? ' (SIS)' : ''} - set by Intake` });
  }

  const count = (xs, f) => xs.reduce((m, x) => ((m[f(x)] = (m[f(x)] || 0) + 1), m), {});
  console.log('\n(3) TASKS FOLLOW THE CORRESPONDENCE');
  console.log('  open tasks now:', tasks.length);
  console.log('  answered later, close:', closes.length, count(closes, (c) => `${c.label} / ${c.why}`));
  console.log('  finished people\'s steps, close:', finishCloses.length, count(finishCloses, (c) => `${c.status} / ${c.label}`));
  console.log('  our mail joins its person:', links.length);
  console.log('  open tasks after:', tasks.length - closes.length - finishCloses.length);
  console.log('\n(4) SIS WINS');
  console.log('  stage moves:', stageMoves.length, count(stageMoves, (m) => `${m.from} -> ${m.to}${m.reopen ? ' (out of Not proceeding)' : ''}`));
  console.log('  programme set from the SIS:', progMoves.length, count(progMoves, (m) => `${m.from || '(empty)'} -> ${m.to}`));
  console.log('  withdrawn -> Not proceeding "Withdrew application":', withdrawals.length, count(withdrawals, (w) => w.from));
  console.log('\n  person ids, (4):', JSON.stringify({ stage: stageMoves.map((m) => m.personId), programme: progMoves.map((m) => m.personId), withdrawn: withdrawals.map((w) => w.personId) }));

  if (!APPLY) { await pc.query('ROLLBACK'); console.log('\nDRY RUN: nothing written.'); }
  else {
    // BACKUP: exactly the rows this run touches, before anything is written
    const taskIds = [...closes, ...finishCloses].map((c) => String(c.taskId));
    const pids = [...new Set([...stageMoves, ...progMoves, ...withdrawals].map((x) => x.personId))];
    const backup = {
      at: NOW, what: 'catchup_follow_and_sis_2026_12_07',
      tasks: taskIds.length ? await q('SELECT * FROM crm.tasks WHERE id::text = ANY($1)', [taskIds]) : [],
      mail_sent: links.length ? await q('SELECT id, person_id FROM crm.mail_sent WHERE id::text = ANY($1)', [links.map((l) => String(l.mailId))]) : [],
      people: pids.length ? await q('SELECT id, status, programme, closed_reason, closed_tag FROM crm.people WHERE id = ANY($1)', [pids]) : [],
    };
    const file = path.join(BACKUPS, `catchup_follow_and_sis_${stamp()}.json`);
    const buf = Buffer.from(JSON.stringify(backup));
    fs.writeFileSync(file, buf);
    if (sha(fs.readFileSync(file)) !== sha(buf)) throw new Error('backup did not verify');
    console.log('backup', file, sha(buf));
    const ev = (o) => pc.query(`INSERT INTO crm.events (person_id, kind, direction, occurred_at, subject, body, actor, origin, field, old_value, new_value)
      VALUES ($1,$2,'note',$3,$4,$5,$6,'automatic',$7,$8,$9) RETURNING id`, [o.personId, o.kind, NOW, o.subject, o.body, o.actor, o.field || null, o.old ?? null, o.new ?? null]);
    let n = 0;
    for (const l of links) {
      const r = await pc.query('UPDATE crm.mail_sent SET person_id = $1 WHERE id = $2 AND person_id IS NULL', [l.personId, l.mailId]);
      if (r.rowCount) { n++; await ev({ personId: l.personId, kind: 'note', subject: 'Our email joined this person', body: `The email of ${dm(l.sentAt)}${l.subject ? ' "' + String(l.subject).slice(0, 80) + '"' : ''} is in their conversation - set by Intake`, actor: 'Intake', field: 'mail_linked', old: String(l.mailId), new: l.personId }); }
    }
    for (const m of stageMoves) {
      const r = await pc.query('UPDATE crm.people SET status = $1' + (m.reopen ? ', closed_tag = NULL' : '') + ' WHERE id = $2 AND status = $3', [m.to, m.personId, m.from]);
      if (r.rowCount) { n++; await ev({ personId: m.personId, kind: 'status', subject: `Status: ${m.from} -> ${m.to}`, body: 'from the SIS (catch-up 07.12.2026)' + (m.reopen ? '; the SIS wins over Not proceeding' : ''), actor: 'SIS', field: 'status', old: m.from, new: m.to }); }
    }
    for (const m of progMoves) {
      const r = await pc.query('UPDATE crm.people SET programme = $1 WHERE id = $2 AND programme IS NOT DISTINCT FROM $3', [m.to, m.personId, m.from]);
      if (r.rowCount) { n++; await ev({ personId: m.personId, kind: 'edit', subject: `Programme: ${m.from || '(empty)'} -> ${m.to}`, body: `the programme of their ${m.status} SIS application`, actor: 'SIS', field: 'programme', old: m.from, new: m.to }); }
    }
    for (const w of withdrawals) {
      const r = await pc.query("UPDATE crm.people SET status = 'Not proceeding', closed_reason = $1, closed_tag = NULL WHERE id = $2 AND status = $3", [WITHDREW, w.personId, w.from]);
      if (r.rowCount) { n++; await ev({ personId: w.personId, kind: 'status', subject: `Status: ${w.from} -> Not proceeding (${WITHDREW})`, body: 'from the SIS (catch-up 07.12.2026)', actor: 'SIS', field: 'status', old: w.from, new: 'Not proceeding' }); }
    }
    for (const c of [...closes, ...finishCloses]) {
      const r = await pc.query('UPDATE crm.tasks SET done_at = $1, outcome = $2 WHERE id = $3 AND done_at IS NULL', [c.at || NOW, c.outcome, c.taskId]);
      if (r.rowCount) { n++; await ev({ personId: c.personId, kind: 'task', subject: `Done: ${c.label}`, body: c.body, actor: 'Intake', field: 'task_closed', old: String(c.taskId), new: 'done' }); }
    }
    await pc.query('COMMIT');
    console.log(`APPLIED: ${n} rows changed, each with its History line.`);
  }
} catch (e) { await pc.query('ROLLBACK').catch(() => {}); console.error('FAILED, nothing written:', e.message); process.exitCode = 1; }
finally { await pc.end(); }
