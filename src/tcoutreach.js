// THE OUTREACH NEW CLIENTS (his words 21.12.2026: "the outreach project is separate. but if any of the companies qualify for
// outreach then ok"; 22.12.2026: "you need to check against our client outreach criteria not just blindly add companies").
// A never-trained company is an outreach New client when the outreach brought it in: a contact or the company itself came from
// the outreach research (source outreach_research_2026_12), or a person picked it after the criteria check (tc_outreach_picks;
// his pick 22.12 "16 + the 3", research page _tc/outreach_pool_2026-12-22/index.html). Every other company stays out.
// The same decision linked 7 companies that train with us under another N3 name ("Yes, link them"): how = 'person'.
// Writes only new rows (preview hash first, scripts/tc_outreach_2026_12_22.mjs); never a send.
import { createHash } from 'node:crypto';

export const OUTREACH_SOURCE = 'outreach_research_2026_12';

/** The company ids in the outreach: the outreach research source, or picked. */
export async function outreachIds(db) {
  const rows = await db.prepare(`SELECT id FROM tc_companies WHERE source = ?
      UNION SELECT company_id AS id FROM tc_company_contacts WHERE source = ?
      UNION SELECT company_id AS id FROM tc_outreach_picks`).all(OUTREACH_SOURCE, OUTREACH_SOURCE);
  return new Set(rows.map((r) => Number(r.id)));
}

/** What the decision file would write: new picks, new links (or a look-alike row a person has now decided). Read only. */
export async function planOutreach(db, file) {
  const problems = [], picks = [], links = [];
  const name = async (id) => (await db.prepare('SELECT name FROM tc_companies WHERE id = ? AND archived_at IS NULL').get(Number(id)))?.name ?? null;
  for (const p of file.picks || []) {
    const n = await name(p.tcId);
    if (n == null) { problems.push(`company ${p.tcId} (${p.name}) is not in Intake`); continue; }
    if (n !== p.name) problems.push(`company ${p.tcId} is "${n}", the file says "${p.name}"`);
    if (await db.prepare('SELECT 1 AS y FROM tc_outreach_picks WHERE company_id = ?').get(Number(p.tcId))) continue;
    picks.push({ tcId: Number(p.tcId), name: n });
  }
  for (const l of file.links || []) {
    const n = await name(l.tcId);
    if (n == null) { problems.push(`company ${l.tcId} (${l.name}) is not in Intake`); continue; }
    if (n !== l.name) problems.push(`company ${l.tcId} is "${n}", the file says "${l.name}"`);
    for (const n3 of l.n3 || []) {
      const had = await db.prepare('SELECT how FROM tc_company_n3_links WHERE n3_company_id = ? AND tc_company_id = ?').get(String(n3), Number(l.tcId));
      if (had && had.how !== 'review') continue;
      links.push({ n3: String(n3), tcId: Number(l.tcId), from: had ? 'review' : 'new' });
    }
  }
  const hash = createHash('sha256').update(JSON.stringify({ picks, links })).digest('hex').slice(0, 12);
  return { hash, picks, links, problems };
}

/** Writes exactly the planned rows, all or nothing. */
export async function applyOutreach(db, plan, { by, why, at = new Date().toISOString() }) {
  if (plan.problems.length) throw new Error('The file does not match Intake: ' + plan.problems.join('; '));
  await db.transaction(async (tx) => {
    for (const p of plan.picks) {
      await tx.prepare('INSERT INTO tc_outreach_picks (company_id, why, by_name, at) VALUES (?,?,?,?)').run(p.tcId, why || '', by, at);
    }
    for (const l of plan.links) {
      if (l.from === 'review') await tx.prepare("UPDATE tc_company_n3_links SET how = 'person', by_name = ?, at = ? WHERE n3_company_id = ? AND tc_company_id = ? AND how = 'review'").run(by, at, l.n3, l.tcId);
      else await tx.prepare("INSERT INTO tc_company_n3_links (n3_company_id, tc_company_id, n3_name, how, by_name, at) VALUES (?,?,NULL,'person',?,?)").run(l.n3, l.tcId, by, at);
    }
  });
  return { picks: plan.picks.length, links: plan.links.length };
}
