// PATCH 222, part 1 and 2 (HIS RULE 08.12.2026 "Intake needs to automate this process!", his pick 10.12.2026 "Yes, build 222").
//   - A forward is never "we replied": edu@ passing a conversation on ("Fwd:" / "Pārsūt:", or sent only to our own
//     addresses) stays in the conversation, but makes no lead, no first-reply time, no stage and no step.
//   - A forward to an agent in emailFilter.agents marks the person Sent to agent by itself (a waiting card becomes their lead
//     first), with no follow-up step. Invented people and mail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { recordSentMail, isForward, agentFor } from '../src/intake.js';
import { toSentShape } from '../lib/gmail.js';

const H = 3600000;
const NOW = Date.now();
const ago = (h) => new Date(NOW - h * H).toISOString();
const OWN = 'edu' + '@' + 'novikontas.org';
const COLLEAGUE = 'kolegis' + '@' + 'novikontas.org';
const AGENT = 'agent.paraugs' + '@' + 'example.com';
const STUDENT = 'ravi.paraugs' + '@' + 'example.com';
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url');
const sent = (id, thread, at, to, subject) => toSentShape({ id, threadId: thread, labelIds: ['SENT'],
  internalDate: String(Date.parse(at)), payload: { headers: [{ name: 'Date', value: new Date(at).toUTCString() },
    { name: 'From', value: `Novikontas Academy <${OWN}>` }, { name: 'To', value: to }, { name: 'Subject', value: subject }],
  parts: [{ mimeType: 'text/plain', body: { data: b64('Forwarding this student to you.') } }] } });

async function withCard() {
  const db = await openDb(':memory:');
  const at = ago(5);
  await db.prepare(`INSERT INTO inbound (channel, thread_key, external_id, received_at, surface_at, suggested, state, source, contact_email, contact_name, body)
    VALUES ('gmail','t1','x1',?,?,'lead','new','provider',?,'Ravi Paraugs','I want to study Navigation, what documents?')`).run(at, at, STUDENT);
  const id = Number((await db.prepare('SELECT MAX(id) n FROM inbound').get()).n);
  return { db, id };
}
const card = (db, id) => db.prepare('SELECT state, person_id, first_reply_at FROM inbound WHERE id = ?').get(id);

test('what counts as a forward: Fwd / Pārsūt in the subject, or sent only to our own addresses', () => {
  assert.equal(isForward({ subject: 'Fwd: Course Enquiry - WTT', to: [AGENT] }), true);
  assert.equal(isForward({ subject: 'Pārsūt: Navigācija', to: [STUDENT] }), true);
  assert.equal(isForward({ subject: 'FW: question', to: [] }), true);
  assert.equal(isForward({ subject: 'Re: Course Enquiry', to: [COLLEAGUE] }), true, 'only to a colleague');
  assert.equal(isForward({ subject: 'Re: Course Enquiry', to: [STUDENT] }), false);
  assert.equal(isForward({ subject: 'Re: Course Enquiry', to: [STUDENT, COLLEAGUE] }), false, 'a reply with a colleague in Cc is a reply');
  assert.equal(isForward({ subject: 'Freight forwarding: Re', to: [STUDENT] }), false);
});

test('the agents list: empty = nobody is an agent; an address in it is matched whatever its case', () => {
  assert.equal(agentFor([AGENT], []), null);
  assert.deepEqual(agentFor([AGENT.toUpperCase()], [{ address: AGENT, name: 'Agent A' }]), { address: AGENT, name: 'Agent A' });
  assert.equal(agentFor([COLLEAGUE], [{ address: AGENT, name: 'Agent A' }]), null);
});

test('a forward to a colleague: kept in the conversation, but no lead, no first reply, the card still waits', async () => {
  const { db, id } = await withCard();
  const r = await recordSentMail(db, sent('s1', 't1', ago(1), COLLEAGUE, 'Fwd: I want to study'));
  assert.equal(r.stored, true);
  assert.equal(r.forward, true);
  const c = await card(db, id);
  assert.equal(c.state, 'new', 'still waiting for a person');
  assert.equal(c.person_id, null, 'no lead');
  assert.equal(c.first_reply_at, null, 'not a reply');
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM mail_sent WHERE inbound_id = ?').get(id)).n, 1, 'in the conversation');
});

test('a real reply after the forward still counts as the reply', async () => {
  const { db, id } = await withCard();
  await recordSentMail(db, sent('s1', 't1', ago(2), COLLEAGUE, 'Fwd: I want to study'));
  await recordSentMail(db, sent('s2', 't1', ago(1), STUDENT, 'Re: I want to study'));
  const c = await card(db, id);
  assert.ok(c.first_reply_at);
  assert.ok(c.person_id, 'our reply makes the lead, as before');
});

test('a forward to the agent: the waiting card becomes their lead, Sent to agent by Intake, no open step', async () => {
  const { db, id } = await withCard();
  const cfg = [{ address: AGENT, name: 'Agent A' }];
  const intake = await import('../src/intake.js');
  const r = await recordSentMailWithAgents(db, sent('s1', 't1', ago(1), AGENT, 'Fwd: Course Enquiry - WTT'), cfg, intake);
  assert.equal(r.forward, true);
  assert.equal(r.agent, 'Agent A');
  const c = await card(db, id);
  assert.ok(c.person_id, 'the card became their lead');
  assert.equal(c.first_reply_at, null, 'a forward is still not our reply');
  const p = await db.prepare('SELECT status, agent_at, agent_name FROM people WHERE id = ?').get(c.person_id);
  assert.ok(p.agent_at);
  assert.equal(p.agent_name, 'Agent A');
  assert.notEqual(p.status, 'Not proceeding');
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM tasks WHERE person_id = ? AND done_at IS NULL').get(c.person_id)).n, 0, 'no follow-up for us');
  const line = await db.prepare("SELECT actor, origin, body FROM events WHERE person_id = ? AND subject = 'Sent to agent'").get(c.person_id);
  assert.equal(line.actor, 'Intake');
  assert.equal(line.origin, 'automatic');
  assert.match(line.body, /Agent: Agent A · forwarded \d\d\.\d\d - set by Intake/);
  // the same forward read again changes nothing
  assert.equal((await recordSentMailWithAgents(db, sent('s1', 't1', ago(1), AGENT, 'Fwd: Course Enquiry - WTT'), cfg, intake)).repeat, true);
});

// The config is read once at import; the agents list is put into it for this test only and taken out again.
async function recordSentMailWithAgents(db, m, agents, intake) {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const cfgPath = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'config', 'prototype.json');
  const live = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  assert.deepEqual(live.emailFilter.agents, [], 'the shipped list is empty until Admissions gives the addresses');
  const ef = intake.CONFIG.emailFilter;
  const was = ef.agents;
  ef.agents = agents;
  try { return await intake.recordSentMail(db, m); } finally { ef.agents = was; }
}

// AUDIT 10.12.2026 (fix A): our "Fwd:" sent straight to the card's own contact is an answer to them, not a forward; the
// subject prefixes are exact words, so a Russian "Пересдача:" (exam retake) is not a forward.
test('audit A: a "Fwd:" to the card\'s own contact is a reply; "Пересдача:" is not a forward', async () => {
  assert.equal(isForward({ subject: 'Fwd: price list', to: [STUDENT], contact: STUDENT }), false);
  assert.equal(isForward({ subject: 'Fwd: price list', to: [COLLEAGUE], contact: STUDENT }), true);
  assert.equal(isForward({ subject: 'Пересдача: 12.12', to: [AGENT] }), false);
  assert.equal(isForward({ subject: 'Пересл: вопрос', to: [AGENT] }), true);
  assert.equal(isForward({ subject: 'Fwdx: note', to: [AGENT] }), false);
  const { db, id } = await withCard();
  await recordSentMail(db, sent('s1', 't1', ago(1), STUDENT, 'Fwd: Documents you asked for'));
  const c = await card(db, id);
  assert.ok(c.first_reply_at, 'counts as our reply');
  assert.ok(c.person_id, 'our reply makes the lead, as before');
});
