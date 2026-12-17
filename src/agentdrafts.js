// DRAFTS BY THEMSELVES (Agent step 3, his pick D3 17.12.2026): for every new real Academy enquiry the Agent makes a reply
// draft that waits in the edu@ reply box on the person page; staff read it and press Send. Run by api/cron/agent-drafts.js.
//
// A REAL ENQUIRY, and only that (cost and egress):
//   - a message or form line a person wrote (never a call, never the SIS feed) on a live Academy card (state new or
//     qualified: filtered and set-aside mail is archived and never drafted), linked to a person;
//   - newer than the bookmark and within agent.lookbackHours, so an old thread is never drafted when this starts;
//   - the person is open (not Admitted or Not proceeding), has an email to answer, and is waiting on us: their newest
//     message is newer than anything we sent (src/waiting.js, the same rule as the person page);
//   - not drafted before for that message (agent_drafts.dedupe_key = person + line), and not after two handovers in a row
//     with no reply from staff between (the Agent stops trying; the Draft a reply button still works).
// At most agent.perRun drafts a run. Fails closed: without both Agent gates nothing is read or called.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentState, draftReply } from './agent.js';
import { waitingOnFor, CLOSED_STAGES } from './waiting.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
const STATE = 'agent_drafts';
export const SETTINGS = () => ({ on: Boolean(CFG.agent && CFG.agent.autoDrafts), perRun: Number(CFG.agent && CFG.agent.perRun) || 5,
  lookbackHours: Number(CFG.agent && CFG.agent.lookbackHours) || 48 });

/** The people with a new real enquiry since `since`: [{ person_id, line_id, at }], newest line per person. */
export async function newEnquiries(db, since) {
  return db.prepare(`SELECT i.person_id AS person_id, MAX(il.id) AS line_id, MAX(il.received_at) AS at
    FROM inbound_line il JOIN inbound i ON i.id = il.inbound_id
    WHERE il.received_at > ? AND il.kind IN ('message', 'form') AND i.state IN ('new', 'qualified')
      AND i.channel <> 'sis' AND i.person_id IS NOT NULL
    GROUP BY i.person_id ORDER BY MAX(il.received_at) LIMIT 50`).all(since);
}

async function twoHandoversInARow(db, personId) {
  // a handover keeps no text; a staff Send marks its draft sent, which breaks the run
  const last = await db.prepare('SELECT status, text FROM agent_drafts WHERE person_id = ? ORDER BY id DESC LIMIT 2').all(personId);
  return last.length === 2 && last.every((r) => !r.text && r.status !== 'sent');
}

/** One run. { ran, drafted, handovers, skipped, next } */
export async function runAutoDrafts(db, { env = process.env, now = new Date(), makeClient, client } = {}) {
  const set = SETTINGS();
  const st = agentState(env);
  if (!set.on || !st.connected || !st.personal) return { ran: false, why: !set.on ? 'auto drafts are off' : 'the Agent is not connected for drafts' };
  const floor = new Date(now.getTime() - set.lookbackHours * 3600_000).toISOString();
  const state = await db.prepare('SELECT value FROM sync_state WHERE name = ?').get(STATE);
  const since = state && state.value && state.value > floor ? state.value : floor;
  const found = await newEnquiries(db, since);
  const out = { ran: true, since, found: found.length, drafted: 0, handovers: 0, skipped: 0, next: since };
  let done = 0;
  for (const e of found) {
    if (done >= set.perRun) break;   // the rest wait for the next run: the bookmark stops before them
    const key = `${e.person_id}:line:${e.line_id}`;
    const p = await db.prepare('SELECT id, status, email FROM people WHERE id = ?').get(e.person_id);
    const seen = await db.prepare('SELECT 1 AS x FROM agent_drafts WHERE dedupe_key = ?').get(key);
    const w = p && !CLOSED_STAGES.includes(p.status) && p.email && !seen ? await waitingOnFor(db, p.id) : null;
    if (!p || seen || !p.email || CLOSED_STAGES.includes(p.status) || !w || w.waitingOn !== 'us' || await twoHandoversInARow(db, p.id)) {
      out.skipped++; out.next = e.at; continue;
    }
    const r = await draftReply(db, p.id, { env, now, dedupeKey: key, makeClient, client });
    done++;
    if (r.status === 200 && r.draft.status === 'ready') out.drafted++;
    else if (r.status === 200) out.handovers++;
    else out.skipped++;
    out.next = e.at;
  }
  if (out.next !== since) {
    await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES (?,?,?,?)
      ON CONFLICT (name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at, detail = excluded.detail`)
      .run(STATE, out.next, now.toISOString(), JSON.stringify(out));
  }
  return out;
}
