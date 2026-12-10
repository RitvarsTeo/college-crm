// SENT TO AGENT (Admissions 08.12 + 10.12.2026; his pick 10.12 "Yes, build this",
// picture _pictures/2026-12-10_agent/A_done_dialog_sent_to_agent.png). A fourth answer on Done next to With the SIS: no date, the
// open steps close, the person is marked sent to an agent (the agent's name if typed) with a History line, stays in Intake at
// their stage (not Not proceeding) and leaves Overdue, Due today and "no next step". Journey > List: an Agent chip and filter.
// Synthetic people only.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startWithAreas } from './security_helpers.js';

for (const k of ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'CRM_DB_DATABASE_URL_UNPOOLED']) process.env[k] = '';
const { openDb } = await import('../src/db.js');
const { AGENT_HOLDS_SQL } = await import('../src/lifecycle.js');

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');

test('the database: agent_at and agent_name exist, and AGENT_HOLDS_SQL picks exactly the people sent to an agent', async () => {
  const db = await openDb();
  await db.prepare(`INSERT INTO people (id, name, status, created_at, agent_at, agent_name) VALUES ('a1','Ravi Paraugs','Follow-up','2026-12-01T09:00:00Z','2026-12-08T10:00:00Z','Vinu')`).run();
  await db.prepare(`INSERT INTO people (id, name, status, created_at) VALUES ('a2','Anna Paraugs','Follow-up','2026-12-01T09:00:00Z')`).run();
  const rows = await db.prepare(`SELECT id FROM people pe WHERE ${AGENT_HOLDS_SQL}`).all();
  assert.deepEqual(rows.map((r) => r.id), ['a1']);
});

test('the screen: Sent to agent is the fourth answer with an optional agent field; Journey > List has the Agent chip and filter', () => {
  assert.match(APP, /value="agent" onchange="cNextPickSet\(\$\{p\}\)"><b>Sent to agent<\/b>/);
  assert.match(APP, /id="\$\{esc\(pfx\)\}-agent" type="text" placeholder="Agent, if you know/);
  assert.match(APP, /const cGoAgent = \(personId, done\) => post\(`\/api\/people\/\$\{personId\}\/to-agent`/);
  assert.match(APP, /pick\.kind === 'agent' && C_DONE_PERSON\) await cGoAgent\(C_DONE_PERSON, \{ taskId: Number\(id\)/, 'Done sends the step being done');
  assert.match(APP, /const C_PF_DUE = \[[^\n]*\['agent', 'Agent'\]\];/, 'the Agent filter in Journey > List');
  assert.match(APP, /else if \(f\.due === 'agent'\) \{ if \(!cAgentHolds\(p\)\) return false; \}/);
  assert.match(APP, /\$\{cAgentChip\(p\)\} · /, 'the Agent chip on the row');
  assert.match(APP, /const cHeld = \(p\) => cSisHolds\(p\) \|\| cAgentHolds\(p\);/);
  // the agent's name is escaped wherever it is shown
  assert.match(APP, /const cAgentHeld = \(p\) => 'Sent to agent' \+ \(p\.agent_name \? ' · ' \+ esc\(p\.agent_name\) : ''\);/);
});

let srv = null;
after(() => { if (srv) srv.child.kill(); });
test('a running copy: Sent to agent closes the steps, keeps the stage, writes History, and the person leaves Overdue and "no next step"', async () => {
  srv = await startWithAreas();
  const call = async (p, who, b) => {
    const r = await fetch(srv.base + p, { method: b ? 'POST' : 'GET', headers: { origin: srv.base, 'content-type': 'application/json', cookie: srv.cookie(who) },
      ...(b ? { body: JSON.stringify(b) } : {}) });
    return [r.status, await r.json().catch(() => ({}))];
  };
  const [, made] = await call('/api/people', 'academy', { name: 'Rahim Paraugs Agentam', email: 'rahim.paraugs@example.com' });
  const id = made.id;
  await call(`/api/people/${id}/task`, 'academy', { label: 'Follow up', due: '2026-10-01' });
  const [, two] = await call(`/api/people/${id}/task`, 'academy', { label: 'Call: did they finish the application form?', due: '2026-12-31' });
  const task = two.tasks.find((t) => !t.done_at && t.label === 'Follow up');
  const before = (await call('/api/summary', 'academy'))[1];
  const stageBefore = two.status;
  assert.equal((await call(`/api/people/${id}/to-agent`, 'academy', { taskId: 999999 }))[0], 400, 'a step that is not theirs');
  assert.equal((await call('/api/people/nobody-here/to-agent', 'academy', {}))[0], 404);
  const [st, r] = await call(`/api/people/${id}/to-agent`, 'academy', { taskId: task.id, outcome: 'Answered', note: 'Indian student, forwarded.', agent: '  Vinu  ' });
  assert.equal(st, 200);
  assert.ok(r.person.agent_at);
  assert.equal(r.person.agent_name, 'Vinu');
  assert.equal(r.person.status, stageBefore, 'stays at the stage');
  assert.notEqual(r.person.status, 'Not proceeding');
  assert.ok(r.person.tasks.every((t) => t.done_at), 'no open step left');
  assert.equal(r.person.tasks.find((t) => t.id === task.id).outcome, 'Answered', 'the step being done keeps how it went');
  assert.equal(r.person.tasks.find((t) => t.id !== task.id).outcome, 'Sent to agent', 'every other open step closes as Sent to agent');
  const line = r.person.timeline.find((e) => e.subject === 'Sent to agent');
  assert.ok(line, 'a History line');
  assert.equal(line.body, 'Agent: Vinu');
  const after1 = (await call('/api/summary', 'academy'))[1];
  assert.ok(before.overdue.some((t) => t.person_id === id), 'overdue before');
  assert.ok(!after1.overdue.some((t) => t.person_id === id), 'not overdue after');
  assert.ok(!after1.today.some((t) => t.person_id === id), 'not due today');
  assert.equal(after1.noNextAction, before.noNextAction, 'and not counted as "no next step"');
  // no agent typed: still fine, no name
  const [, other] = await call('/api/people', 'academy', { name: 'Sita Paraugs', email: 'sita.paraugs@example.com' });
  const [st2, r2] = await call(`/api/people/${other.id}/to-agent`, 'academy', {});
  assert.equal(st2, 200);
  assert.ok(r2.person.agent_at);
  assert.equal(r2.person.agent_name, null);
  // audit 10.12.2026 (fix F): a second mark is refused - one History line only
  const [st3] = await call(`/api/people/${other.id}/to-agent`, 'academy', { agent: 'Someone else' });
  assert.equal(st3, 409, 'already marked');
  const [, again] = await call(`/api/people/${other.id}`, 'academy');
  assert.equal((again.timeline || []).filter((e) => e.subject === 'Sent to agent').length, 1, 'one History line');
  // ... and never on somebody Not proceeding (or Admitted)
  const [, np] = await call('/api/people', 'academy', { name: 'Closed Paraugs', email: 'closed.paraugs@example.com' });
  await call(`/api/people/${np.id}/status`, 'academy', { status: 'Not proceeding', reason: 'Not eligible' });
  assert.equal((await call(`/api/people/${np.id}/to-agent`, 'academy', {}))[0], 400, 'Not proceeding: refused');
  // the other half never reaches it
  assert.equal((await call(`/api/people/${id}/to-agent`, 'tc', {}))[0], 403);
  assert.equal((await call(`/api/people/${id}/not-agent`, 'tc', {}))[0], 403);
  // UNDO (his pick 10.12.2026 "Yes, add undo"): the mark goes with a History line; no open step = back on "No next step"
  const [su, u] = await call(`/api/people/${id}/not-agent`, 'academy', {});
  assert.equal(su, 200);
  assert.equal(u.person.agent_at, null);
  assert.equal(u.person.agent_name, null);
  const undoLine = u.person.timeline.find((e) => e.subject === 'No longer with an agent');
  assert.ok(undoLine, 'a History line');
  assert.equal(undoLine.body, 'Was: Vinu');
  const after2 = (await call('/api/summary', 'academy'))[1];
  assert.equal(after2.noNextAction, after1.noNextAction + 1, 'back on "No next step", so somebody plans one');
  assert.equal((await call(`/api/people/${id}/not-agent`, 'academy', {}))[0], 400, 'not marked any more');
});

test('the screen: Undo sits on the person page, as the held line\'s action and under a planned step', () => {
  assert.match(APP, /const cAgentUndoBtn = \(p\) => `<button class="btn sm ghost" onclick="cAgentUndo\(/);
  assert.match(APP, /post\(`\/api\/people\/\$\{id\}\/not-agent`, \{\}\)/);
  assert.match(APP, /Plan a next step<\/button>\$\{cAgentHolds\(p\) && !cSisHolds\(p\) \? cAgentUndoBtn\(p\) : ''\}/);
  assert.match(APP, /\$\{cAgentHolds\(p\) && open && \(t \|\| cSisHolds\(p\)\) \? `<div class="c-next c-agent-line">/);
});
