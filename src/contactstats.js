// CALLS AND EMAILS, WHO ANSWERED (his pick 6A, 07.12.2026: "make them also for emails! and in both sides, TC and Academy").
// One table per side (academy | tc) and kind (calls | emails): one row per phone button (calls) or per mail category (emails),
// how many arrived, who it is meant for (config callButtons, calls only) and who answered, with counts, biggest first.
// The period is the data's own first and last day inside the chosen period. Read only; never a caller's number or a mail body.
//   Academy calls   pbx_calls by queue (phoneMenu[button].queue); marked numbers left out, as on the call figures
//   Academy emails  the edu@ Inbox email rows (inbound, channel gmail/email, not filtered); answered by = who sent our first
//                   reply in that conversation (mail_sent from_name; no name = "edu@")
//   TC calls        none reach Intake: the phone system's three queues are the Academy's
//   TC emails       training@ (tc_mail in), by the B2B / B2C sorting of the conversation (tc_mail_auto); answered by = our
//                   first reply in the thread (tc_mail out from_name; no name = "training@")
// A forwarded call counts for whoever picked it up (the owner 07.12.2026).
import { markFor } from './phonefilter.js';
import { NOT_COUNTED } from './callmetrics.js';
import { shownName } from './phoneext.js';
import { isOwnAddress } from './identity.js';
import { isSetAsideAgainWhy } from './intake.js';

const TZ = 'Europe/Riga';
const rigaDay = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: TZ });
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** The name shown for a person who answered: a known person (meant for a button, or an alias) by their first name; else the name as sent. */
export function canonName(name, cfg = {}) {
  const n = clean(name);
  if (!n) return 'No name';
  const first = n.split(' ')[0].toLowerCase();
  for (const [canon, aliases] of Object.entries(cfg.nameAliases || {})) {
    if (canon.startsWith('_')) continue;
    if (canon.toLowerCase() === first || (aliases || []).some((a) => String(a).toLowerCase() === first)) return canon;
  }
  for (const b of cfg.callButtons || []) for (const m of b.meantFor || []) if (String(m).toLowerCase() === first) return m;
  return n;
}

const tally = (names) => {
  const by = new Map();
  for (const x of names) by.set(x, (by.get(x) || 0) + 1);
  return [...by.entries()].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
};

function inPeriod(day, from, to) { return (!from || day >= from) && (!to || day <= to); }

async function callRows(db, cfg, from, to) {
  const menu = cfg.phoneMenu || {};
  const buttons = (cfg.callButtons || []).map((b) => ({ ...b, queue: (menu[String(b.button)] || {}).queue }));
  const rows = await db.prepare(`SELECT c.uniqueid, c.called_at, c.queue, c.caller_num, c.picked_up, c.operator_name, c.person_id, pe.name AS person_name,
      i.archive_note AS inbound_note
    FROM pbx_calls c LEFT JOIN people pe ON pe.id = c.person_id LEFT JOIN inbound i ON i.id = c.inbound_id ORDER BY c.called_at`).all();
  const marked = new Map(), names = new Map();
  const items = [];
  for (const r of rows) {
    const day = rigaDay(r.called_at);
    if (!inPeriod(day, from, to) || (cfg.callStatsFrom && day < cfg.callStatsFrom)) continue;   // real calls start 05.10.2026
    if (isSetAsideAgainWhy(r.inbound_note)) continue;   // not a student (his answer 15.12.2026): logged, never a student figure
    if (r.caller_num) {
      if (!marked.has(r.caller_num)) { const m = await markFor(db, { phone: r.caller_num }); marked.set(r.caller_num, Boolean(m && NOT_COUNTED.includes(m.mark))); }
      if (marked.get(r.caller_num)) continue;
    }
    const answered = Boolean(Number(r.picked_up));
    let by = null;
    if (answered) {
      const raw = r.operator_name || '';
      if (!names.has(raw)) names.set(raw, canonName(raw ? await shownName(db, raw) : '', cfg));
      by = names.get(raw);
    }
    items.push({ q: r.queue, day, at: r.called_at, answered, by, personId: r.person_id || null, name: r.person_name || '' });
  }
  return { items, rows: buttons.map((b) => {
    const mine = items.filter((x) => x.q === b.queue);
    return { key: String(b.button), label: `${b.button} ${b.label}`, meantFor: (b.meantFor || []).slice(), count: mine.length,
      answeredBy: tally(mine.filter((x) => x.answered).map((x) => x.by)),
      items: mine.map(({ q, day, ...x }) => x).reverse() };
  }) };
}

async function academyEmailRows(db, cfg, from, to) {
  const ins = await db.prepare(`SELECT i.id, i.thread_key, i.received_at, i.contact_email, i.person_id, pe.name AS person_name FROM inbound i LEFT JOIN people pe ON pe.id = i.person_id
    WHERE i.channel IN ('gmail', 'email') AND i.state <> 'filtered' ORDER BY i.received_at`).all();
  const sent = await db.prepare(`SELECT thread_key, inbound_id, person_id, sent_at, from_name, mailbox FROM mail_sent
    WHERE direction = 'out' ORDER BY sent_at`).all();
  const items = [];
  for (const r of ins) {
    const day = rigaDay(r.received_at);
    if (!inPeriod(day, from, to) || isOwnAddress(r.contact_email)) continue;
    const t = Date.parse(r.received_at);
    // our first reply after it: in the same conversation, else to the same person (a colleague's own mailbox)
    const after = (s) => Date.parse(s.sent_at) >= t;
    const reply = sent.find((s) => after(s) && !s.mailbox && ((r.thread_key && s.thread_key === r.thread_key) || Number(s.inbound_id) === Number(r.id)))
      || (r.person_id ? sent.find((s) => after(s) && s.person_id === r.person_id) : null);
    items.push({ day, at: r.received_at, answered: Boolean(reply), by: reply ? (clean(reply.from_name) ? canonName(reply.from_name, cfg) : null) || (reply.mailbox ? String(reply.mailbox).split('@')[0] + '@' : 'edu@') : null,
      personId: r.person_id || null, name: r.person_name || '' });
  }
  return { items, rows: [{ key: 'edu', label: 'edu@', items }] };
}

async function tcEmailRows(db, cfg, from, to) {
  const mails = await db.prepare('SELECT thread_id, direction, from_name, at FROM tc_mail ORDER BY at').all();
  const seg = new Map((await db.prepare('SELECT thread_id, segment FROM tc_mail_auto WHERE undone_at IS NULL').all()).map((r) => [r.thread_id, r.segment]));
  const outs = mails.filter((m) => m.direction === 'out');
  const items = [];
  for (const m of mails) {
    if (m.direction !== 'in') continue;
    const day = rigaDay(m.at);
    if (!inPeriod(day, from, to)) continue;
    const reply = outs.find((o) => o.thread_id === m.thread_id && Date.parse(o.at) >= Date.parse(m.at));
    items.push({ day, at: m.at, seg: seg.get(m.thread_id) || 'other', answered: Boolean(reply),
      by: reply ? (clean(reply.from_name) ? canonName(reply.from_name, cfg) : 'training@') : null, personId: null, name: '' });
  }
  const cats = [['b2b', 'B2B'], ['b2c', 'B2C'], ['other', 'Other']];
  return { items, rows: cats.map(([key, label]) => ({ key, label, items: items.filter((x) => x.seg === key).map(({ seg, ...x }) => x) }))
    .filter((r) => r.key !== 'other' || r.items.length) };
}

/**
 * The table. side: academy | tc; kind: calls | emails; from/to: YYYY-MM-DD (Riga days), both optional.
 * { side, kind, from, to (the data's first and last day in the period, null when none), total, rows: [{ key, label, meantFor,
 *   count, answeredBy: [{ name, n }], items: [{ at, answered, by, personId, name }] }] }
 */
export async function contactStats(db, { side = 'academy', kind = 'calls', from = null, to = null, cfg = {} } = {}) {
  if (!['academy', 'tc'].includes(side)) throw new Error('Which side?');
  if (!['calls', 'emails'].includes(kind)) throw new Error('Calls or emails?');
  from = DAY.test(String(from || '')) ? from : null;
  to = DAY.test(String(to || '')) ? to : null;
  let got;
  if (kind === 'calls') got = side === 'academy' ? await callRows(db, cfg, from, to) : { items: [], rows: [] };
  else got = side === 'academy' ? await academyEmailRows(db, cfg, from, to) : await tcEmailRows(db, cfg, from, to);
  const days = got.items.map((x) => x.day).sort();
  const rows = got.rows.map((r) => {
    const items = r.items.map(({ day, ...x }) => x);
    return { key: r.key, label: r.label, meantFor: r.meantFor || [], count: r.count ?? items.length,
      answeredBy: r.answeredBy || tally(items.filter((x) => x.answered).map((x) => x.by)), items: kind === 'calls' ? items : items.slice().reverse() };
  });
  return { side, kind, from: days[0] || null, to: days[days.length - 1] || null, total: got.items.length, rows };
}
