// META APP REVIEW AS STEP 4 ON A META CHANNEL'S PAGE (patch 209, HIS PICK 01.12.2026 "A: Step 4 per channel").
// Messenger, Instagram and WhatsApp each show where Meta's App Review stands, so nobody has to ask. An admin sets Meta's
// answer on the page ("Set Meta's answer"); every change is a new row in meta_review_log (who, when, what), and the
// newest row is the state. Before any row, Messenger and Instagram show "Submitted 2026-11-27" (HIS WORDS 01.12.2026: "please
// edit that submition date to 27.11. just for the intake app to display"; app 1078902988525876); WhatsApp gets its own review.

export const META_CHANNELS = ['messenger', 'instagram', 'whatsapp'];
export const STATES = ['not_submitted', 'submitted', 'changes', 'approved', 'not_approved'];
export const STATE_WORDS = {
  not_submitted: 'Not submitted yet', submitted: 'Submitted', changes: 'Meta asked for changes',
  approved: 'Approved', not_approved: 'Not approved',
};
const DEFAULTS = {
  messenger: { state: 'submitted', on: '2026-11-27' },
  instagram: { state: 'submitted', on: '2026-11-27' },
  whatsapp: { state: 'not_submitted', on: null },
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const isMetaChannel = (id) => META_CHANNELS.includes(String(id || ''));

// The state of one channel: the newest logged row, else the default. `set` says whether a person has set it here.
export async function current(db, channel) {
  if (!isMetaChannel(channel)) return null;
  const row = await db.prepare(`SELECT state, on_date, changed_at, changed_by FROM meta_review_log
    WHERE channel = ? ORDER BY changed_at DESC, id DESC LIMIT 1`).get(channel);
  const d = DEFAULTS[channel];
  return row
    ? { channel, state: row.state, on: row.on_date || null, by: row.changed_by || null, at: row.changed_at, set: true }
    : { channel, state: d.state, on: d.on, by: null, at: null, set: false };
}

// The last changes of one channel, newest first.
export async function history(db, channel, limit = 20) {
  if (!isMetaChannel(channel)) return [];
  const rows = await db.prepare(`SELECT state, on_date, changed_at, changed_by FROM meta_review_log
    WHERE channel = ? ORDER BY changed_at DESC, id DESC`).all(channel);
  return rows.slice(0, limit).map((r) => ({ state: r.state, on: r.on_date || null, at: r.changed_at, by: r.changed_by }));
}

// An admin sets Meta's answer. A date is required for every state except "not submitted yet" (it is the day of that
// fact, typed by the person, never the day the button was pressed). Returns { error } or the new state.
export async function setAnswer(db, { channel, state, on, by, now = new Date() }) {
  if (!isMetaChannel(channel)) return { error: 'Meta review is only on Messenger, Instagram and WhatsApp' };
  if (!STATES.includes(state)) return { error: 'state must be one of ' + STATES.join(', ') };
  if (!by) return { error: 'who set it is required' };
  const day = state === 'not_submitted' ? null : String(on || '').trim();
  if (day !== null && !DAY.test(day)) return { error: 'a date (YYYY-MM-DD) is required' };
  if (day !== null && Number.isNaN(Date.parse(day + 'T00:00:00Z'))) return { error: 'not a real date' };
  await db.prepare(`INSERT INTO meta_review_log (channel, state, on_date, changed_at, changed_by) VALUES (?,?,?,?,?)`)
    .run(channel, state, day, now.toISOString(), String(by));
  return current(db, channel);
}
