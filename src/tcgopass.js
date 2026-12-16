// PASS ON (patch 152, 16.11.2026). The owner, word for word: "the function to transfer to nominate to somebody and they have to
// accept of nominate further to some different manager, you cant nominate a person who was already nominated before by anyone
// else for this contact. if no one wants the person, it goes to Dmitrijs!" And: "This weeks Thursday 17.00. Have them max two
// reminders. One before the min needed time to complete the task. and one 24h earlier".
//   - a list owner passes a person on his list to another list owner; the person stays on his list, "Passed to X, waiting"
//   - the other owner sees him under "Passed to you": Accept (onto his list; New where the company is already decided) or Pass on
//   - nobody who held or was passed this person before can be picked again; when nobody is left, the person goes to Dmitrijs
//     Semjonovs (CEO), final
//   - every step is a line on the person's company History. Pass on is IN THE APP ONLY: no email (the owner, 16.11.2026: "NĒ, es
//     tev neteicu automatiskas zinas par nodosanu! ... so appa tikai! Automatiskas zinas ir par saraksta izfiltresanu!")
//   - deadline reminders: at most two per owner, only with companies still to decide or people passed to him
import { TC, TcInputError, logTcActivity } from './tc.js';

export const FINAL = 'DS';   // "if no one wants the person, it goes to Dmitrijs!"
const S2 = () => ((((TC.grandOpening || {}).stage2 || {}).senders) || []);
const nameOf = (code) => (S2().find((s) => s.code === code) || {}).name || code;
const nowIso = () => new Date().toISOString();
const when = (iso) => {
  const o = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Riga', weekday: 'long', day: 'numeric', month: 'long' })
    .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${o.weekday} ${o.day} ${o.month}`;
};

async function rowOf(db, id) {
  const r = await db.prepare(`SELECT s.id, s.sender, s.name, s.position, s.company, s.email, s.ch_contact_id, MIN(k.id) AS contact_id, MIN(k.company_id) AS company_id
    FROM tc_go_stage2 s LEFT JOIN tc_company_contacts k ON k.ch_contact_id = s.ch_contact_id AND k.archived_at IS NULL
    WHERE s.id = ? AND s.gone = 0 GROUP BY s.id, s.sender, s.name, s.position, s.company, s.email, s.ch_contact_id`).get(Number(id));
  if (!r) throw new TcInputError('This person is not on a list.');
  return r;
}
// a person's company on Passed to me and Shared: the one he came with, else his Intake company (15.12.2026: 83 of the 88 who came in
// with an empty company field are an Intake company's contacts; only who has neither shows the Add company line)
const CO_NAME = `COALESCE(NULLIF(TRIM(s.company), ''), (SELECT MIN(c.name) FROM tc_company_contacts k JOIN tc_companies c ON c.id = k.company_id AND c.archived_at IS NULL
    WHERE k.ch_contact_id = s.ch_contact_id AND k.archived_at IS NULL), '') AS company`;
const passesOf = (db, id) => db.prepare('SELECT * FROM tc_go_passes WHERE stage2_id = ? ORDER BY id').all(Number(id));

/** The owners this person can still be passed to: never the holder, never anyone in the chain so far. */
export async function stillOpen(db, id) {
  const r = await rowOf(db, id);
  const seen = new Set([r.sender, ...(await passesOf(db, id)).flatMap((p) => [p.from_sender, p.to_sender])]);
  return S2().map((s) => s.code).filter((c) => !seen.has(c));
}

async function history(tx, r, body, actor, at) {
  if (r.company_id) await logTcActivity(tx, Number(r.company_id), { kind: 'edit', field: 'go_list', body, actor, at, contactId: r.contact_id ? Number(r.contact_id) : null });
}
// onto list `to`: the person moves; New where `to` already decided the company (patch 145); the old list's marks go
async function moveTo(tx, r, to, at, actor) {
  await tx.prepare('UPDATE tc_go_stage2 SET sender = ? WHERE id = ?').run(to, Number(r.id));
  for (const t of ['tc_go_people_new', 'tc_go_people_out', 'tc_go_assign']) await tx.prepare(`DELETE FROM ${t} WHERE stage2_id = ?`).run(Number(r.id));
  // a company already decided on that list: the person follows its decision (patch 152f, his pick "People follow company")
}

/**
 * `code` passes person `id` to `to`. `code` is the person's list owner (nothing pending), or the owner it was passed to (pending).
 * Returns { state: 'pending' | 'final', to }.
 */
export async function passOn(db, code, id, to, actor, at = nowIso()) {
  const r = await rowOf(db, id);
  const chain = await passesOf(db, id);
  const open = chain.find((p) => p.state === 'pending');
  const wv = await openWaiver(db, id);
  if (wv) return passShared(db, code, r, wv, chain, to, actor, at);
  if (open ? open.to_sender !== code : r.sender !== code) throw new TcInputError('Only the list this person is on, or passed to, can pass him on.');
  if (!open && r.sender === FINAL && chain.some((p) => p.state === 'final')) throw new TcInputError('Nobody else is left: this person stays with Dmitrijs Semjonovs.');
  const left = S2().map((s) => s.code).filter((c) => c !== r.sender && c !== code && !chain.some((p) => p.from_sender === c || p.to_sender === c));
  const target = String(to || '');
  if (target && !left.includes(target)) throw new TcInputError('This person was already with that list owner, or passed to him. Pick another.');
  const fin = !target;   // nobody left (or nobody picked when nobody is left): to Dmitrijs, final
  if (fin && left.length) throw new TcInputError('Pick who to pass this person to.');
  return db.transaction(async (tx) => {
    if (open) await tx.prepare(`UPDATE tc_go_passes SET state = 'passed', done_at = ?, done_by = ? WHERE id = ?`).run(at, actor, Number(open.id));
    if (fin) {
      await tx.prepare(`INSERT INTO tc_go_passes (stage2_id, from_sender, to_sender, state, at, by_name, done_at, done_by) VALUES (?,?,?,'final',?,?,?,?)`)
        .run(Number(r.id), code, FINAL, at, actor, at, actor);
      await moveTo(tx, r, FINAL, at, actor);
      await history(tx, r, `Grand Opening: ${nameOf(code)} passed ${r.name || r.email || 'this person'} on; nobody else is left, so to ${nameOf(FINAL)}`, actor, at);
      return { state: 'final', to: FINAL };
    }
    await tx.prepare(`INSERT INTO tc_go_passes (stage2_id, from_sender, to_sender, state, at, by_name) VALUES (?,?,?,'pending',?,?)`).run(Number(r.id), code, target, at, actor);
    await history(tx, r, `Grand Opening: ${nameOf(code)} passed ${r.name || r.email || 'this person'} to ${nameOf(target)}`, actor, at);
    return { state: 'pending', to: target };
  });
}

// PASS ON FROM THE SHARED LIST (the owner, 15.12.2026: "The waiver list should be seen to them, they can take the people in their
// lists or pass on to someone"): any list owner passes a person on the shared list to a colleague; he leaves the shared list and is
// in that colleague's Passed to you, who accepts or passes him on as usual. Never to one who held or was passed him before.
async function passShared(db, code, r, wv, chain, to, actor, at) {
  if (!S2().some((s) => s.code === code)) throw new TcInputError('There is no such list.');
  const target = String(to || '');
  const seen = new Set([r.sender, wv.from_sender, code, ...chain.flatMap((p) => [p.from_sender, p.to_sender])]);
  if (!target) throw new TcInputError('Pick who to pass this person to.');
  if (!S2().some((s) => s.code === target) || seen.has(target)) throw new TcInputError('This person was already with that list owner, or passed to him. Pick another.');
  return db.transaction(async (tx) => {
    const done = await tx.prepare(`UPDATE tc_go_waivers SET state = 'passed', taken_sender = ?, taken_at = ?, taken_by = ? WHERE id = ? AND state = 'open'`).run(target, at, actor, Number(wv.id));
    if (done && done.changes === 0) throw new TcInputError('A colleague has just taken this person.');
    await tx.prepare(`INSERT INTO tc_go_passes (stage2_id, from_sender, to_sender, state, at, by_name) VALUES (?,?,?,'pending',?,?)`).run(Number(r.id), code, target, at, actor);
    await history(tx, r, `Grand Opening: ${nameOf(code)} passed ${r.name || r.email || 'this person'} from the shared list to ${nameOf(target)}`, actor, at);
    return { state: 'pending', to: target };
  });
}

// ------------------------------------------------------------------- waiver --
// WAIVER (patch 160, 20.11.2026, Aleksejs's idea, the owner's pick "Abus", his words: "spiežam waiver un cilvēks parādās kopējā
// sarakstā un pārējie viņu redz un ja kolēģis atpazīst ..."): the person leaves this list and goes onto one shared list every list
// owner sees; a colleague who knows him takes him onto his own list. In the app only, no email.
const openWaiver = (db, id) => db.prepare(`SELECT * FROM tc_go_waivers WHERE stage2_id = ? AND state = 'open' ORDER BY id DESC`).get(Number(id));

/** `code` puts person `id` from his own list on the shared list; or one passed to him and not accepted yet (the owner, 15.12.2026: "when
 *  someone from pass on action, gets a person in their list, they have to be able to pass them onto waiver"): that pass closes. */
export async function waive(db, code, id, actor, at = nowIso()) {
  const r = await rowOf(db, id);
  const onShared = await openWaiver(db, id);
  // WAIVER ON A SHARED LIST CARD (his pick 16.12.2026: "Shared list = Take onto my list + Waiver; no more Pass on"): a director who
  // does not know a person on the shared list either. The person stays on the shared list for colleagues and leaves this director's
  // view: the same per-owner mark Don't invite kept there (hide), so the list, Show hidden and Undo read it as before. The one who
  // put him there has nothing to waive.
  if (onShared && onShared.from_sender !== code && S2().some((s) => s.code === code)) return hide(db, code, id, actor, at);
  if (onShared) throw new TcInputError('This person is already on the shared list.');
  const open = (await passesOf(db, id)).find((p) => p.state === 'pending');
  if (open ? open.to_sender !== code : r.sender !== code) throw new TcInputError(open && r.sender === code ? 'This person is passed on already.' : 'Only the list this person is on can put him on the shared list.');
  return db.transaction(async (tx) => {
    if (open) await tx.prepare(`UPDATE tc_go_passes SET state = 'waived', done_at = ?, done_by = ? WHERE id = ?`).run(at, actor, Number(open.id));
    await tx.prepare(`INSERT INTO tc_go_waivers (stage2_id, from_sender, state, at, by_name) VALUES (?,?,'open',?,?)`).run(Number(r.id), code, at, actor);
    await history(tx, r, `Grand Opening: ${nameOf(code)} put ${r.name || r.email || 'this person'} on the shared list (waiver)`, actor, at);
    return { state: 'open' };
  });
}

/** A colleague takes a person from the shared list onto his own list. */
export async function take(db, code, id, actor, at = nowIso()) {
  const r = await rowOf(db, id);
  const w = await openWaiver(db, id);
  if (!w) throw new TcInputError('This person is not on the shared list any more.');
  if (!S2().some((s) => s.code === code)) throw new TcInputError('There is no such list.');
  return db.transaction(async (tx) => {
    const done = await tx.prepare(`UPDATE tc_go_waivers SET state = 'taken', taken_sender = ?, taken_at = ?, taken_by = ? WHERE id = ? AND state = 'open'`).run(code, at, actor, Number(w.id));
    if (done && done.changes === 0) throw new TcInputError('A colleague has just taken this person.');
    await moveTo(tx, r, code, at, actor);
    await history(tx, r, `Grand Opening: ${nameOf(code)} took ${r.name || r.email || 'this person'} from the shared list (waiver by ${nameOf(w.from_sender)})`, actor, at);
    return { state: 'taken', to: code };
  });
}

/** DON'T INVITE (his pick 14.12.2026, "nononon make better dont invite"): list owner `code` hides a person on the shared list for
 *  himself only; colleagues still see and take him. Stored as the owner's own 'hide:<id>' row in tc_go_company_picks (no decision),
 *  which his list already reads, so it costs no extra query. Nothing is deleted. */
export async function hide(db, code, id, actor, at = nowIso()) {
  if (!S2().some((s) => s.code === code)) throw new TcInputError('There is no such list.');
  if (!(await openWaiver(db, id))) throw new TcInputError('This person is not on the shared list any more.');
  await db.prepare(`INSERT INTO tc_go_company_picks (sender, company_key, decision, way, set_at, set_by) VALUES (?,?,?,?,?,?)
    ON CONFLICT (sender, company_key) DO NOTHING`).run(code, 'hide:' + Number(id), null, null, at, actor);
  return { state: 'hidden' };
}

/**
 * UNDO (the owner, 15.12.2026: "the least steps"): Invite, Don't invite and Waiver act at once; the line that says so carries Undo.
 * Only the last step on this person, only by the list that took it, only while nobody acted on him since:
 *   accept  -> passed to `code` again (pending); the person back on the list he was on (`prev`, someone in his chain)
 *   take    -> back on the shared list; the person back on the list he was on (`prev`, the one who put him there or in his chain)
 *   waiver  -> off the shared list; back on `code`'s list, or back in `code`'s Passed to me when he was passed to him
 *   hide    -> on the shared list again for `code`
 */
export async function undo(db, code, id, how, prev, actor, at = nowIso()) {
  if (!S2().some((s) => s.code === code)) throw new TcInputError('There is no such list.');
  const r = await rowOf(db, id);
  const chain = await passesOf(db, id), last = chain[chain.length - 1];
  const waivers = await db.prepare('SELECT * FROM tc_go_waivers WHERE stage2_id = ? ORDER BY id').all(Number(id)), lastW = waivers[waivers.length - 1];
  const later = (a, b) => Boolean(a) && String(a) >= String(b || '');   // the same moment counts as later: never undo past a step
  const known = new Set([...chain.flatMap((p) => [p.from_sender, p.to_sender]), ...waivers.map((w) => w.from_sender)]);
  const back = String(prev || '');
  const nothing = () => { throw new TcInputError('This can not be undone any more: a colleague has acted on this person since.'); };
  if (how === 'hide') {
    // never deleted (security guard e): the hide row is kept, renamed, so no company key ever matches it
    await db.prepare('UPDATE tc_go_company_picks SET company_key = ? WHERE sender = ? AND company_key = ?').run(`shown:${Number(id)}:${at}`, code, 'hide:' + Number(id));
    return { state: 'shown' };
  }
  if (how === 'accept') {
    if (!last || last.state !== 'accepted' || last.to_sender !== code || r.sender !== code || (lastW && later(lastW.at, last.done_at))) nothing();
    if (!known.has(back) || back === code || !S2().some((s) => s.code === back)) throw new TcInputError('There is no such list.');
    return db.transaction(async (tx) => {
      await tx.prepare(`UPDATE tc_go_passes SET state = 'pending', done_at = NULL, done_by = NULL WHERE id = ?`).run(Number(last.id));
      await moveTo(tx, r, back, at, actor);
      await history(tx, r, `Grand Opening: ${nameOf(code)} undid accepting ${r.name || 'this person'}`, actor, at);
      return { state: 'pending', to: code };
    });
  }
  if (how === 'take') {
    if (!lastW || lastW.state !== 'taken' || lastW.taken_sender !== code || r.sender !== code || (last && later(last.at, lastW.taken_at))) nothing();
    if (!known.has(back) || !S2().some((s) => s.code === back)) throw new TcInputError('There is no such list.');
    return db.transaction(async (tx) => {
      await tx.prepare(`UPDATE tc_go_waivers SET state = 'open', taken_sender = NULL, taken_at = NULL, taken_by = NULL WHERE id = ?`).run(Number(lastW.id));
      await moveTo(tx, r, back, at, actor);
      await history(tx, r, `Grand Opening: ${nameOf(code)} put ${r.name || 'this person'} back on the shared list (undo)`, actor, at);
      return { state: 'open' };
    });
  }
  if (how === 'waiver') {
    if (!lastW || lastW.state !== 'open' || lastW.from_sender !== code) nothing();
    const waived = last && last.state === 'waived' && last.to_sender === code ? last : null;
    return db.transaction(async (tx) => {
      await tx.prepare(`UPDATE tc_go_waivers SET state = 'undone', taken_at = ?, taken_by = ? WHERE id = ? AND state = 'open'`).run(at, actor, Number(lastW.id));
      if (waived) await tx.prepare(`UPDATE tc_go_passes SET state = 'pending', done_at = NULL, done_by = NULL WHERE id = ?`).run(Number(waived.id));
      await history(tx, r, `Grand Opening: ${nameOf(code)} took ${r.name || 'this person'} off the shared list again (undo)`, actor, at);
      return { state: waived ? 'pending' : 'back' };
    });
  }
  throw new TcInputError('Nothing to undo.');
}

/** The shared list, newest first: [{ id, label, position, company, email, from, fromName, when }]; and the ids on it. */
export async function waiverState(db) {
  const rows = await db.prepare(`SELECT w.stage2_id, w.from_sender, w.at, s.name, s.position, ${CO_NAME}, s.email, s.sender FROM tc_go_waivers w
    JOIN tc_go_stage2 s ON s.id = w.stage2_id WHERE w.state = 'open' AND s.gone = 0 ORDER BY w.id DESC`).all();
  return { list: rows.map((x) => ({ id: Number(x.stage2_id), label: x.name || x.email || '', position: x.position || '', company: x.company || '',
    email: String(x.email || '').toLowerCase(), from: x.from_sender, fromName: nameOf(x.from_sender), holder: x.sender, at: x.at, when: when(x.at) })), ids: new Set(rows.map((x) => Number(x.stage2_id))) };
}

/** The owner it was passed to accepts: the person goes onto his list. */
export async function accept(db, code, id, actor, at = nowIso()) {
  const r = await rowOf(db, id);
  const open = (await passesOf(db, id)).find((p) => p.state === 'pending');
  if (!open || open.to_sender !== code) throw new TcInputError('This person is not passed to this list.');
  return db.transaction(async (tx) => {
    await tx.prepare(`UPDATE tc_go_passes SET state = 'accepted', done_at = ?, done_by = ? WHERE id = ?`).run(at, actor, Number(open.id));
    await moveTo(tx, r, code, at, actor);
    await history(tx, r, `Grand Opening: ${nameOf(code)} accepted ${r.name || r.email || 'this person'} onto the list (passed on by ${nameOf(open.from_sender)})`, actor, at);
    return { state: 'accepted', to: code };
  });
}

// THE REMINDER EMAILS (the only automatic ones) ARE IN LATVIAN and say they are automated (the owner, 16.11.2026: "Mention obligatory that its Intake automated
// message."), in the "tu" form he uses with the directors
export const AUTO = 'Šī ir automātiska Intake ziņa.';
const lvN = (n, one, many) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : many}`;
const LV_DAY = ['svētdien', 'pirmdien', 'otrdien', 'trešdien', 'ceturtdien', 'piektdien', 'sestdien'];
const LV_MONTH = ['janvārī', 'februārī', 'martā', 'aprīlī', 'maijā', 'jūnijā', 'jūlijā', 'augustā', 'septembrī', 'oktobrī', 'novembrī', 'decembrī'];
/** "ceturtdien, 19. novembrī, plkst. 17:00", Riga time */
export function lvWhen(d) {
  const o = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Riga', weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(o.weekday);
  return `${LV_DAY[wd]}, ${Number(o.day)}. ${LV_MONTH[Number(o.month) - 1]}, plkst. ${o.hour}:${o.minute}`;
}

/** For My Grand Opening list: { passedToYou: [...], waiting: { stage2Id: toName }, involved: { stage2Id: [codes] } }. */
export async function passState(db, code) {
  const all = await db.prepare(`SELECT p.*, s.name, s.position, ${CO_NAME}, s.email, s.sender FROM tc_go_passes p JOIN tc_go_stage2 s ON s.id = p.stage2_id
    WHERE s.gone = 0 ORDER BY p.id`).all();
  const byRow = new Map();
  for (const p of all) { if (!byRow.has(Number(p.stage2_id))) byRow.set(Number(p.stage2_id), []); byRow.get(Number(p.stage2_id)).push(p); }
  const passedToYou = [], waiting = {}, involved = {};
  for (const [id, ps] of byRow) {
    involved[id] = [...new Set(ps.flatMap((p) => [p.from_sender, p.to_sender]))];
    const open = ps.find((p) => p.state === 'pending');
    if (!open) continue;
    if (open.to_sender === code) passedToYou.push({ id, label: open.name || open.email || '', position: open.position || '', company: open.company || '', email: String(open.email || '').toLowerCase(),
      chain: ps.filter((p) => p.state !== 'accepted').map((p) => nameOf(p.from_sender)), at: open.at, when: when(open.at), holder: open.sender, involved: involved[id] });
    if (open.sender === code) waiting[id] = nameOf(open.to_sender);
  }
  return { passedToYou, waiting, involved };
}

// ---------------------------------------------------------------- reminders --
/** The deadline (config tc.json grandOpening.stage2.deadline), or null. */
export const deadline = () => { const d = (((TC.grandOpening || {}).stage2 || {}).deadline) || ''; return d && !Number.isNaN(Date.parse(d)) ? new Date(d) : null; };
/** When each reminder is due for an owner with `companies` still to decide: the morning before at 09:00, and the time his list still needs
 *  (one minute per company, at least 30 minutes) before the deadline. */
export function dueTimes(end, companies) {
  // the first one the morning before, 09:00 (his pick 16.11.2026, not 24 hours before = 17:00, the end of the working day):
  // a 17:00 deadline less 32 hours
  return { day_before: new Date(end.getTime() - 32 * 3600e3), last_call: new Date(end.getTime() - Math.max(30, Number(companies) || 0) * 60e3) };
}

/** One reminder email for list owner `s` ({ code, email }) with `o` = { companies, passed } open: the same text the cron sends. */
export function reminderMail(s, o, kind, end = deadline()) {
  // the list does not close at the deadline (his pick "Leave as they are"): his wording B, 16.11.2026 - a reminder and the date
  return { to: s.email, subject: 'Intake: atgādinājums par Grand Opening sarakstu',
    text: `Termiņš: ${lvWhen(end)}.\n\nVēl jāizlemj: ${lvN(o.companies, 'uzņēmums', 'uzņēmumi')}\n`
      + (o.passed ? `Nodoti tev: ${lvN(o.passed, 'cilvēks', 'cilvēki')}\n` : '') + `\nhttps://intake.novikontas.org/#/tc/mylist/${encodeURIComponent(s.code)}\n\n${AUTO}\n` };
}

// LAST CALL (HIS PLAN 14.12.2026, "Saglaba so planu! visam jabut gatavam prieks si"): one email to every director who still has
// something open on his list (companies to decide, people passed to him), his own counts and a link, in the reminders' words and
// form. The deadline has passed, so the cron sends nothing any more; this is run by hand: a dry run lists each email, and it is
// sent only on the owner's word ("sūti"), each director at most once (tc_go_reminders kind 'last_call_final').
// Never sent to these lists, in the dry run and the send alike (the owner's word, 14.12.2026: "Except Dmitrijs")
export const LAST_CALL_EXCEPT = { DS: 'his word' };
export function lastCallMail(s, o) {
  return { to: s.email, subject: 'Intake: pēdējais atgādinājums par Grand Opening sarakstu',
    text: 'Tavā Grand Opening sarakstā vēl palicis:\n\n'
      + (o.companies ? `Vēl jāizlemj: ${lvN(o.companies, 'uzņēmums', 'uzņēmumi')}\n` : '')
      + (o.passed ? `Nodoti tev: ${lvN(o.passed, 'cilvēks', 'cilvēki')}\n` : '')
      + 'Lūdzu izdari līdz piektdienai, 18. decembrim.\n'   // his pick 14.12.2026, "Fri 18.12"
      + `\nhttps://intake.novikontas.org/#/tc/mylist/${encodeURIComponent(s.code)}\n\n${AUTO}\n` };
}
// THE LAST ROUND LETTER (his pick 16.12.2026, "uztaisi, lai būtu šādi"): every director goes through his list once more, Invite or
// Waiver, no more Pass on. His text word for word; the open counts are never in it, only the link to his own list. The same
// machinery as the last call: a dry run until the explicit send, each director at most once, under its own reminder kind.
// The greeting is in the Latvian vocative (his pick 16.12.2026, "Labdien, Aleksej!"); a first name not in the map stays as it is.
const VOCATIVE = { 'Mārcis': 'Mārci', 'Dmitrijs': 'Dmitrij', 'Māris': 'Māri', 'Aleksejs': 'Aleksej', 'Jānis': 'Jāni' };
export const vocative = (name) => { const f = String(name || '').trim().split(/\s+/)[0]; return Object.hasOwn(VOCATIVE, f) ? VOCATIVE[f] : f; };
export function lastRoundMail(s) {
  const greeting = `Labdien, ${vocative(s.name || s.code)}!`;
  return { to: s.email, subject: 'Grand Opening: pēdējais saraksta apgājiens', greeting,
    text: `${greeting}\n\n`
      + `Lūdzu, vēlreiz izejiet savu Grand Opening sarakstu Intake: https://intake.novikontas.org/#/tc/mylist/${encodeURIComponent(s.code)}.\n\n`
      + 'Katram kontaktam ir divas iespējas: Invite, ja pazīstat, vai Waiver, ja neatpazīstat. Citiem vairs neko nenododam.\n\n'
      // the Friday auto-waiver (his pick 16.12.2026; src/tcmylist.js autoWaiver)
      + 'Ja līdz piektdienai, 18.12. plkst. 10:00 kontakts nav izlemts, tas automātiski nonāk Waiver.\n\n'
      + 'Pēc tam Aleksejs pēdējo reizi iziet visu sarakstu, un ielūgumi aiziet.\n\n'
      + `Paldies!\n\n${AUTO}\n` };
}
/** The letters the last-call route knows: `final` (14.12.2026) and `round` (16.12.2026). */
export const LETTERS = {
  final: { kind: 'last_call_final', title: 'Last call', mail: (s, o) => lastCallMail(s, o), except: LAST_CALL_EXCEPT },
  // his picks 16.12.2026: Aleksejs Bogdaņecs does the final pass, so no letter to him; Dmitrijs gets this one (the 14.12 exception is
  // for the last call only)
  // WHO GETS IT (his word 16.12.2026, "Give Dmitrijs last call also", as a rule): every director whose contacts the Friday auto-waiver
  // would move (its dry run total > 0), read through tcmylist.autoWaiverOpen, the same function as the auto-waiver itself
  round: { kind: 'last_round_2026_12_16', title: 'Last round', mail: (s) => lastRoundMail(s), except: { AB: 'he does the final pass' }, due: (o) => Number(o.waiver) > 0 },
};
export const letterOf = (name) => {
  const k = String(name || 'final'), l = Object.hasOwn(LETTERS, k) ? LETTERS[k] : null;
  if (!l) throw new TcInputError('There is no such letter.');
  return l;
};

/** `open(code)` = { companies, passed }, read from the lists at the time of the call (a company another director said No to is
 *  never open, see tcmylist.openCounts). Without `send` nothing leaves and nothing is written: the list of emails it would send.
 *  With `send` (the owner's word only), each director at most once per letter. */
export async function lastCall(db, open, send = null, now = new Date(), letter = 'final') {
  const L = letterOf(letter);
  const done = new Set((await db.prepare('SELECT sender FROM tc_go_reminders WHERE kind = ?').all(L.kind)).map((r) => r.sender));
  const mails = [], notSent = [];
  for (const s of S2()) {
    if (Object.hasOwn(L.except, s.code)) { notSent.push({ code: s.code, name: (s.name || s.code).split(' ')[0], why: L.except[s.code] }); continue; }
    const o = await open(s.code);
    if (L.due ? !L.due(o) : (!o.companies && !o.passed)) continue;
    mails.push({ code: s.code, name: s.name, companies: o.companies, passed: o.passed, sentBefore: done.has(s.code), ...(o.waiver !== undefined ? { waiver: Number(o.waiver) } : {}), ...L.mail(s, o) });
  }
  if (!send) return { dryRun: true, letter: String(letter), title: L.title, mails, notSent };
  let sent = 0;
  for (const m of mails.filter((x) => !x.sentBefore)) {
    try { await db.prepare('INSERT INTO tc_go_reminders (sender, kind, sent_at, companies, passed) VALUES (?,?,?,?,?)').run(m.code, L.kind, now.toISOString(), m.companies, m.passed); }
    catch (e) { continue; }
    const r = await send({ to: m.to, subject: m.subject, text: m.text });
    await db.prepare('UPDATE tc_go_reminders SET result = ? WHERE sender = ? AND kind = ?').run(r && r.ok ? 'sent' : 'failed: ' + ((r && r.why) || 'unknown'), m.code, L.kind);
    sent += 1;
  }
  return { dryRun: false, letter: String(letter), title: L.title, sent, mails, notSent };
}

/** The dry run as a page (GET /api/admin/tc/go/last-call?view=html[&letter=round]): each director's email word for word. `h` escapes HTML. */
export function lastCallPage(r, h) {
  const t = h(r.title || 'Last call');
  const card = (m) => `<section><h2>${h(m.name)}${m.sentBefore ? ' <small>(already sent)</small>' : ''}</h2><p class="k">To: ${h(m.to || '(no address)')} · ${Number(m.companies)} companies · ${Number(m.passed)} passed to him${m.waiver !== undefined ? ` · ${Number(m.waiver)} to Waiver on Friday` : ''}</p><p class="k">Subject: ${h(m.subject)}</p>${m.greeting ? `<p class="k">Greeting: ${h(m.greeting)}</p>` : ''}<pre>${h(m.text)}</pre></section>`;
  return `<!doctype html><meta charset="utf-8"><title>${t}, dry run</title><style>body{font:15px system-ui,sans-serif;max-width:760px;margin:24px auto;padding:0 16px;color:#0b1f33}h1{font-size:22px}section{border:1px solid #c2d3de;border-radius:10px;padding:12px 16px;margin:12px 0}h2{font-size:17px;margin:0 0 4px}.k{color:#4a5b6c;margin:2px 0}pre{white-space:pre-wrap;font:inherit;background:#f4f7fa;border-radius:8px;padding:10px 12px}</style><h1>${t}, dry run: ${r.mails.length} directors · nothing is sent</h1>${r.mails.map(card).join('') || '<p>Every list is done. No email is needed.</p>'}${(r.notSent || []).length ? `<p class="k">Not sent: ${r.notSent.map((x) => `${h(x.name)} (${h(x.why)})`).join(', ')}</p>` : ''}`;
}

/** Run by the reminder cron: sends what is due, each at most once. `open(code)` = { companies, passed } still open on that list. */
export async function sendReminders(db, open, send, now = new Date()) {
  const end = deadline();
  if (!end || now >= end) return { ok: true, sent: 0, why: end ? 'the deadline has passed' : 'no deadline set' };
  const done = new Set((await db.prepare('SELECT sender, kind FROM tc_go_reminders').all()).map((r) => r.sender + '|' + r.kind));
  let sent = 0;
  const out = [];
  for (const s of S2()) {
    const o = await open(s.code);
    if (!o.companies && !o.passed) continue;
    const due = dueTimes(end, o.companies);
    for (const kind of ['day_before', 'last_call']) {
      if (now < due[kind] || done.has(s.code + '|' + kind)) continue;
      // the day-before one is not sent once the last call is due: two emails, never both at once
      if (kind === 'day_before' && now >= due.last_call) continue;
      const mail = reminderMail(s, o, kind, end);
      // the row first: a second run while this one sends finds it and sends nothing
      try { await db.prepare('INSERT INTO tc_go_reminders (sender, kind, sent_at, companies, passed) VALUES (?,?,?,?,?)').run(s.code, kind, now.toISOString(), o.companies, o.passed); }
      catch (e) { continue; }
      const r = await send(mail);
      await db.prepare('UPDATE tc_go_reminders SET result = ? WHERE sender = ? AND kind = ?').run(r && r.ok ? 'sent' : 'failed: ' + ((r && r.why) || 'unknown'), s.code, kind);
      sent += 1; out.push({ code: s.code, kind, ok: Boolean(r && r.ok) });
    }
  }
  return { ok: true, sent, out };
}
