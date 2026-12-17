// THE SIS KNOWLEDGE FEED IN INTAKE (Agent step 1, his pick 17.12.2026; the SIS team's intake-agent.md and the build brief).
//
// What the SIS assistant answers an applicant from - the applicant help articles and the college facts, English and
// Latvian - copied into sis_knowledge so the Agent's drafts answer from the same words and the two never disagree. Fees and
// contacts are read live from the college's settings in the SIS, so the copy is re-read every day: an item whose version
// moved is replaced, an id that disappeared is deleted (withdrawn). Nothing here is typed in Intake.
//
// EGRESS (the Supabase free plan bills every byte read): a day whose top version is unchanged costs one bookmark read and
// nothing else. Only a moved version reads the ids and versions (never the texts) to work out what to replace.
//
// knowledgeLook() is the admin's read-only look at the live feed (GET /api/admin/sis/knowledge-look): counts, topics,
// sources, languages and the version. Never a title, a text or the token.
import { fetchKnowledge } from '../lib/sis.js';

const STATE = 'sis_knowledge';

async function saveState(db, value, detail, at) {
  await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES (?,?,?,?)
    ON CONFLICT (name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at,
    detail = excluded.detail`).run(STATE, value, at, JSON.stringify(detail));
}

/** One daily sync. { ok, changed, replaced, added, deleted, items, version } */
export async function syncKnowledge(db, { env = process.env, fetchImpl = fetch, now = new Date() } = {}) {
  const at = now.toISOString();
  const feed = await fetchKnowledge({ env, fetchImpl });
  const state = await db.prepare('SELECT value FROM sync_state WHERE name = ?').get(STATE);
  // the same top version and at least one item: nothing moved, nothing to read or write
  if (feed.version && state && state.value === feed.version) {
    return { ok: true, changed: false, version: feed.version, items: feed.items.length, added: 0, replaced: 0, deleted: 0 };
  }
  // an empty list is never taken as "everything was withdrawn": the copy stays, and the run says so
  if (!feed.items.length) return { ok: false, changed: false, error: 'the SIS sent no knowledge items; the copy is kept', version: feed.version };
  const have = new Map((await db.prepare('SELECT id, version FROM sis_knowledge').all()).map((r) => [r.id, r.version]));
  const seen = new Set();
  const stats = { added: 0, replaced: 0, deleted: 0 };
  for (const it of feed.items) {
    if (seen.has(it.id)) continue;
    seen.add(it.id);
    const was = have.get(it.id);
    if (was === it.version) continue;
    await db.prepare(`INSERT INTO sis_knowledge (id, source, topic, title_en, title_lv, text_en, text_lv, version, synced_at)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT (id) DO UPDATE SET source = excluded.source, topic = excluded.topic,
      title_en = excluded.title_en, title_lv = excluded.title_lv, text_en = excluded.text_en, text_lv = excluded.text_lv,
      version = excluded.version, synced_at = excluded.synced_at`).run(
      it.id, it.source, it.topic, it.title_en, it.title_lv, it.text_en, it.text_lv, it.version, at);
    stats[was === undefined ? 'added' : 'replaced']++;
  }
  for (const id of have.keys()) {
    if (seen.has(id)) continue;
    await db.prepare('DELETE FROM sis_knowledge WHERE id = ?').run(id);
    stats.deleted++;
  }
  const out = { ok: true, changed: true, version: feed.version, items: seen.size, skipped: feed.skipped, ...stats };
  await saveState(db, feed.version || '', out, at);
  return out;
}

const countBy = (items, key) => {
  const o = {};
  for (const it of items) { const k = it[key] || '(none)'; o[k] = (o[k] || 0) + 1; }
  return Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
};

/** The admin's look at the live feed: shape only, no title, no text. */
export async function knowledgeLook({ env = process.env, fetchImpl = fetch } = {}) {
  const feed = await fetchKnowledge({ env, fetchImpl });
  return {
    audience: feed.audience, version: feed.version, generatedAt: feed.generatedAt,
    items: feed.items.length, skipped: feed.skipped,
    topics: countBy(feed.items, 'topic'), sources: countBy(feed.items, 'source'),
    languages: { en: feed.items.filter((i) => i.text_en).length, lv: feed.items.filter((i) => i.text_lv).length },
  };
}

/** What Intake holds now: counts and the version, for the admin page. */
export async function knowledgeHeld(db) {
  const n = await db.prepare('SELECT COUNT(*) AS n FROM sis_knowledge').get();
  const st = await db.prepare('SELECT value, ran_at FROM sync_state WHERE name = ?').get(STATE);
  return { items: Number(n && n.n) || 0, version: st ? st.value : null, syncedAt: st ? st.ran_at : null };
}

/** The person card's documents: the newest application's checklist (rows with documents), or null. Label + state only. */
export function sisDocumentsOf(rows) {
  const list = (rows || []).filter((r) => r && r.documents)
    .sort((a, b) => String(b.documents_changed_at || b.changed_at || '').localeCompare(String(a.documents_changed_at || a.changed_at || '')));
  for (const r of list) {
    let docs;
    try { docs = JSON.parse(r.documents); } catch { continue; }
    if (!Array.isArray(docs)) continue;
    return { changedAt: r.documents_changed_at || null,
      items: docs.filter((d) => d && d.label && d.state).map((d) => ({ kind: String(d.kind || ''), label: String(d.label), state: String(d.state) })) };
  }
  return null;
}
