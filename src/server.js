import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, pgUrl } from './db.js';
import { seed } from './seed.js';
import { hasRealData, loadReal } from './real.js';
import { PROVIDERS, runScenario, runOutbound, runFullDemo, listEvents, getEvent, consentFor, consentSummary, DEMO_SEQUENCE } from './simulator.js';
import { logEvent, applyEdit, readHistory, MANUAL, AUTOMATIC, EDITABLE_FIELDS, IMMUTABLE_FIELDS, FIELD_LABELS } from './history.js';
import { stampOpenDay, registerOpenDay, refilterOpen, newPersonId, setAsideOldCalls, releaseNotAdmissions } from './intake.js';
import { queueLeadAnswers } from './leadanswers.js';
import { wordsHit } from './searchwords.js';
import { connectConfig, finishConnect, WhatsAppConnectError } from '../lib/whatsapp.js';
import { subscribeLinkedInLeads, LeadFetchError } from '../lib/leads.js';
import * as gmailB from '../lib/gmail.js';
import * as notify from '../lib/notify.js';
import * as sheetB from '../lib/sheetpull.js';
import { pullSheet, sheetCounts } from './sheetsync.js';
import { receive, activePersonFor, IN_TOUCH_STEPS, listInbound, listHandled, callsTodayFromPeople, messagesFor, conversationFor, latestConversationPerson, recordWhatsAppEcho, qualify, archive, setMark, removeMark, setCallNote, setCalledBack, withCallNotes, bringBack, funnel, agedCount, handoffToSis, ownerFor, notifiedFor, handoverGap, canReach, surfaceAt, waitingFor, waitingByRole } from './intake.js';
import { replaceN3Directory, n3Status, n3Names } from './n3dir.js';
import { audience as newsletterAudience, mayOpenNewsletter } from './newsletter.js';
import * as phoneExt from './phoneext.js';
import { readScreenshot, readKind, readBody, readPath, saveFeedback, listFeedback, getScreenshot, setHandled, BadScreenshot, helpOpened, helpCounts } from './feedback.js';
import { findMatches as matchPeople, duplicateCheck, onePersonFor } from './identity.js';
import { lifecycleOf, sisProgress, sisProgressByPerson, SIS_HOLDS_SQL, SIS_DRAFT_SQL, SIS_DRAFT_REACH_SQL, AGENT_HOLDS_SQL } from './lifecycle.js';
import { firstLook } from './sisfirstlook.js';
import { knowledgeLook, knowledgeHeld, sisDocumentsOf, syncKnowledge } from './knowledge.js';
import { redactSis, fetchWebStats, WEB_RANGES } from '../lib/sis.js';
import { applicationFunnel } from './applications.js';
import { sisLiveCheck } from './sischeck.js';
import { pbxLive } from '../lib/pbx.js';
import { adapt, adaptAll, toIntake, hasAdapter, adapterIds, whatsappEchoes, metaEchoes } from './adapters.js';
import { sendMetaReply, nameMetaCard, personMetaReply } from './metareply.js';
import { fixtureFor } from './fixtures.js';
import { buildPayload, scenariosFor, allScenarios, CHANNEL_LABELS, META_GROUP } from './scenarios.js';
import { report as buildReport, reportRows, boldRowsOf, periodOf, liveConversion, EXPORT_SECTIONS, DEFAULT_SECTIONS } from './reports.js';
import { rowsToXlsx, XLSX_TYPE } from './xlsx.js';
import * as sheets from './sheets.js';
import * as snapshot from './snapshot.js';
import { buildDemo } from './demo.js';
import * as gate from './gate.js';
import { redirectTarget } from './apporigin.js';
import * as callpop from './callpop.js';
import { callMetrics } from './callmetrics.js';
import { contactStats } from './contactstats.js';
import { CONFIG as INTAKE_CONFIG } from './intake.js';
import { moveCheck } from './stagemove.js';
import { scopeRanges, rangesSql, yearsOf } from './yearscope.js';
import { euOfRows, euKey, euWant, euFilterSql, euOfPerson, setEuManual } from './eu.js';   // EU / non-EU, his pick 07.12.2026
import { receivePhoneEvent, PHONE_EVENT_SECRET_ENV, phoneEventGate } from './phoneevent.js';
import * as webpush from './webpush.js';
import { verifyRequest, acceptsWebhook, channelDef, channelIds, integrationIds, integrationDef, allChannelStatus, BadInbound,
         parseInboundBody, handshake, CHANNELS } from './inbound.js';
import * as auth from './auth.js';
import * as google from './google.js';
import { signInFirst, withReturnScript } from './signinfirst.js';
import { bootstrapIfAuthOn } from './bootstrap.js';
import * as channeladmin from './channeladmin.js';
import { todayStart, tomorrowStart, localDate, localMidnight } from './bizday.js';
import { receiveSisApplication, mergeSisDuplicate, syncSis, channelMode, SIS_STAGE, emailRuleOnWaitingLive, rereadTildaCards, sisContradiction, relayStart, relayCalls, relayTokenHandout } from './sync.js';
import { foldContractStage, foldSisOnlyApplication } from './stagefold.js';
import { redateSisAdmissions } from './sisdates.js';
import { programmeNamesRepair } from './programmes.js';
import { LIST_NOTE_COLS, LIST_NOTE_JOINS, pickListNote } from './listnote.js';
import { commentsFor, editComment } from './comments.js';
import { htmlEscape, inviteOrigin } from './systempages.js';
import { DATA_DELETION_PAGE } from './datadeletion.js';
import { reviewInbox, reviewThread } from './review.js';
import * as rvlink from './reviewlink.js';
import * as metareview from './metareview.js';
import * as areas from './areas.js';
import { clipOfPath, listClips, saveClip, BadClip, MAX_B64, MAX_VTT, clipInfo, clipVtt, clipBytes, pieceRange } from './helpvideos.js';
import * as tc from './tc.js';
import { divisionCallStats, markCalledBack } from './tccalls.js';
import { decidePair } from './tcn3.js';
import * as godemo from './godemo.js';
import * as tcgomail from './tcgomail.js';
import * as tctickets from './tctickets.js';
import * as tcimport from './tcimport.js';
import { REAL_PEOPLE } from './realpeople.js';
import { outboxStatus, holdFeedback } from './notify.js';
import { isWeekend } from './weekend.js';
import * as samepeople from './samepeople.js';
import * as tcweek from './tcweek.js';
import * as tcgoogle from './tcgoogle.js';
import * as staffMail from './staffmail.js';
import * as mailAuto from './mailauto.js';
import * as npReasons from './npreasons.js';
import { followUpDraft } from './followupdraft.js';
import { phoneWatch } from './phonewatch.js';
import { sharedNumbersState } from './sharednumbers.js';
import * as eduSend from './edusend.js';   // write from edu@ inside Intake (HIS PICK 07.12.2026)
import { waitingOnFor } from './waiting.js';   // Agent phase 0: waiting on whom (15.12.2026)
import * as surveys from './surveys.js';       // Agent phase 0: the two surveys and their public answer page (15.12.2026)
import * as agent from './agent.js';           // Agent phase 1: the weekly analyst and reply drafts, Claude API (15.12.2026)
import * as askAgent from './ask.js';          // Ask Intake Agent: questions over seven fixed read-only tools (22.12.2026)
import { TC_MAILBOX, makeInvite as tcMailInvite, checkInvite as tcMailCheck, useInvite as tcMailUse, mailThread as tcMailThread } from './tcmail.js';
import * as tcadd from './tcadd.js';
import * as tcs2send from './tcs2send.js';
import * as tcseason from './tcseason.js';
import * as tcclienthub from './tcclienthub.js';
import * as tcreview from './tcreview.js';
import * as tcgo from './tcgo.js';
import * as tcmylist from './tcmylist.js';
import * as tcclientwork from './tcclientwork.js';
import * as tccal from './tccal.js';
import * as tcdoor from './tcdoor.js';
import * as tccodes from './tccodes.js';
import * as tcgopass from './tcgopass.js';
import * as tcrsvp from './tcrsvp.js';
import * as tcmr from './tcmr.js';
import * as tcfam from './tcfam.js';
import * as tcMailAuto from './tcmailauto.js';
import { whatsappForwardGate, receiveTcWhatsApp, tcInbox, tcInboxDone, tcInboxWaitingCount } from './tcwhatsapp.js';
import * as tcpeople from './tcpeople.js';
import * as tcpic from './tcpic.js';
import * as tchome from './tchome.js';
import { meterFlush, withSource, sourceOf, requestBytes, requestCalls } from './meter.js';


const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// Installed as a desktop app it is "Novikontas Intake", with the Academy symbol, in its own
// window. The installed window titles itself manifest.name + the page title, so a name here
// that disagrees with the product reads back as "Novikontas Academy CRM - Novikontas Intake".
// One name (the owner, 01.10.2026: the product is Intake). start_url and scope are the whole site, so the Google sign-in round trip leaves
// and comes back into the same window (a full-page redirect, no popup).
// THE APP SHELL'S CONTENT SECURITY POLICY (his pick 22.12.2026, in the Ask Intake Agent release), written from a read of
// everything the shell loads: its own files, the Google Fonts stylesheet and font files, and Meta's SDK for the WhatsApp
// connect button (script, its frames and its calls to facebook.com). The page still uses inline scripts, styles and on*=
// handlers, so 'unsafe-inline' stays; what this adds is: no other script host, no plugin, no foreign base or form target,
// and nobody may frame the app.
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://connect.facebook.net",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https://*.facebook.com",
  "media-src 'self' blob:",
  "connect-src 'self' https://*.facebook.com",
  "frame-src 'self' https://*.facebook.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
// The cadet's pictures, by exact name (tools/cadet_export.py writes exactly these): 7 poses at 160 px (1x and 2x), the
// asleep tab at 96 px and the head-and-shoulders peek at 72 px. v2 (HIS PICK 22.12 "v11 + barda zem lupas": the new face,
// shorter sleeves): a new name, so the year-long immutable cache can never show the v1 shirt.
export const CADET_FILES = new Set([
  ...['idle', 'point', 'sleep', 'talk', 'think', 'walk', 'wave'].flatMap((p) => [`cadet-${p}-160.v2.webp`, `cadet-${p}-320.v2.webp`]),
  'cadet-nap-96.v2.webp', 'cadet-nap-192.v2.webp', 'cadet-peek-72.v2.webp', 'cadet-peek-144.v2.webp',
]);
export const APP_MANIFEST = {
  id: '/',
  name: 'Novikontas Intake',
  short_name: 'Intake',
  description: 'Every first contact with Novikontas Academy, in one place.',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#ffffff',       // the splash behind the icon: white, like the icon tile (dev kit part 2)
  theme_color: '#000000',           // the installed window's title bar: black in every app (28.09.2026)
  icons: [
    { src: '/assets/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/assets/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/assets/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
};
const PORT = Number(process.env.PORT || 8800);
// A Secure cookie is never sent over plain http, so testing the door on
// localhost needs it off. Every real host serves https, so this stays unset
// there and the cookie is Secure.
const DEV_INSECURE_COOKIE = String(process.env.CRM_INSECURE_COOKIE || '') === '1';
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prototype.json'), 'utf8'));
// The Help center's tour and questions (dev kit part 3): one file the CRM keeps and grows.
const HELP = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'help.json'), 'utf8'));
const FIXTURES = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'inbound_fixtures.json'), 'utf8'));

// The prototype now keeps its database in a file. It used to live in memory, and
// a restart silently emptied it while the open browser tab carried on showing
// rows that no longer existed - every link in that stale page then failed.
const DB_FILE = process.env.CRM_DB || path.join(ROOT, 'data', 'crm.db');
// Only SQLite needs the folder. Under Postgres the name is not a path, and on Vercel
// the disk is read-only, so creating it would stop the boot.
if (DB_FILE !== ':memory:' && !pgUrl()) fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
const db = await openDb(DB_FILE);

// ------------------------------------------------------------------ sign-in --
//
// CRM_AUTH=1 turns real sign-in on. It is off by default, which keeps the whole
// existing test suite - which sends x-acting-as - working unchanged, and keeps a
// local copy openable without seeding an account first.
//
// When it is ON, x-acting-as is IGNORED. Not preferred, not fallen back to:
// ignored. A header the browser sets is not an identity, and leaving it as a
// fallback would mean the login could simply be walked around.
const AUTH_ON = auth.authOn();
{
  const cfg = auth.requireConfigured();
  if (!cfg.ok) { console.error('REFUSING TO START. ' + cfg.why); process.exit(1); }
}

// Channel modes are stored so a switch survives a restart, and are loaded INTO
// process.env, which is where every existing reader already looks. No adapter and
// no inbound route had to change.
for (const row of await db.prepare('SELECT channel, mode FROM channel_mode').all()) {
  process.env['CHANNEL_MODE_' + String(row.channel).toUpperCase()] = row.mode;
}

/**
 * Who is making this request, proved. Returns null when sign-in is off, or when
 * the cookie is missing, forged, expired, or belongs to somebody who has since
 * been disabled or had their sessions invalidated.
 *
 * The ROLE is re-read from the database every request and never taken from the
 * cookie, so removing somebody's admin rights takes effect immediately instead of
 * when their cookie happens to expire. Lifted from the Talent Acquisition hub.
 */
// THE PHONE SWITCH, KEPT A MINUTE (patch 211, 01.12.2026, egress): the call pop-up asks every 3 seconds from every open
// screen; the switch changes a few times a year. A change made here clears it at once (see the Channels save below).
const PHONE_MODE = { at: 0, mode: null };
async function phoneModeKept(now = Date.now()) {
  if (PHONE_MODE.mode === null || now - PHONE_MODE.at > 60000) { PHONE_MODE.mode = await channelMode(db, 'phone'); PHONE_MODE.at = now; }
  return PHONE_MODE.mode;
}

async function currentUser(req) {
  if (!AUTH_ON) return null;
  // Once per request. actorOf, viewerOf, adminOf and the gate below all ask, and
  // each ask was a fresh SELECT against crm_users.
  if (req.__user !== undefined) return req.__user;
  req.__user = await resolveUser(req);
  return req.__user;
}

async function resolveUser(req) {
  const token = auth.readCookie(req.headers.cookie);
  const session = auth.readSession(token, process.env.CRM_SESSION_SECRET);
  if (!session) {
    // THE META REVIEWER LINK (27.11.2026, src/reviewlink.js): no staff session, but the signed reviewer cookie of a link that
    // is still on = the review area and nothing else (src/areas.js lets a review-only account reach /api/review/* and sign-out).
    const rv = rvlink.readCookie(req.headers.cookie, process.env.CRM_SESSION_SECRET);
    if (rv && await rvlink.linkOn(db, rv.linkId)) {
      return { id: null, email: null, name: 'Meta reviewer', role: 'user', areas: ['review'], reviewLink: rv.linkId };
    }
    return null;
  }
  const row = await db.prepare(`SELECT id, email, display_name, role, active, session_version
                          FROM crm_users WHERE email = ?`).get(session.email);
  if (!row || Number(row.active) !== 1) return null;
  if (Number(row.session_version) !== Number(session.sessionVersion)) return null;
  // The AREAS too (19.10.2026), read this request like the role: taking one away works on the next click.
  return { id: row.id, email: row.email, name: row.display_name || row.email, role: row.role,
    areas: await areas.areasOf(db, row.id) };
}

// ------------------------------------------------------------ Google sign-in --
//
// Adapted from the merged sign-in kit, whose Google files are byte-identical to
// the Talent Acquisition hub's and have been signing people in since September
// 2026. See src/google.js for the verifier and the allowlist.
//
// THE RULE: an account is never created by signing in. A verified
// novikontas.org address with no crm_users row is refused. Without that,
// everybody in the Workspace becomes an Academy CRM user, and the applicants
// Ieva holds are in this database.

const FLOW_COOKIE = 'crm_oauth';
const FLOW_MINUTES = 10;
// apply.novikontas.org web stats, per range, for 15 minutes (the SIS builds them once a night).
const WEB_STATS_CACHE = new Map();

function signFlow(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${mac}`;
}

function readFlow(token, secret) {
  if (typeof token !== 'string' || !token.includes('.') || !secret) return null;
  const [body, mac] = token.split('.');
  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!(Number(parsed.exp) > Date.now())) return null;
    return parsed;
  } catch { return null; }
}

const flowCookie = (value, minutes) =>
  `${FLOW_COOKIE}=${encodeURIComponent(value)}; Path=/api/auth/google; HttpOnly`
  + `; SameSite=Lax${DEV_INSECURE_COOKIE ? '' : '; Secure'}; Max-Age=${minutes * 60}`;

// The period and sections of a report export, checked. A malformed date used to
// reach the period code and fail there.
const reportParams = (url) => {
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
  const known = new Set(EXPORT_SECTIONS.map((x) => x.id));
  return { from: day(url.searchParams.get('from')), to: day(url.searchParams.get('to')),
    ...(yearsOf(url.searchParams.get('years')).length ? { years: yearsOf(url.searchParams.get('years')) } : {}),   // whole years (Q59)
    sections: (url.searchParams.get('sections') || '').split(',').filter((x) => known.has(x)),
    ...(euWant(url.searchParams.get('eu')) ? { eu: euWant(url.searchParams.get('eu')) } : {}) };   // the EU switch (07.12.2026): the download follows the screen
};

// The end of a Google Sheets export (see /api/report.gsheet). Same code exchange and
// the same ID-token checks as signing in, and then one more: Google must answer for
// the person signed in to the CRM, or no sheet is made.
// ------------------------------------------------------ Gmail option B --
// The link an admin hands to whoever holds edu@'s password lasts this long.
const GMAIL_INVITE_HOURS = 48;

const originOf = (req) => `${req.headers['x-forwarded-proto']
  || (DEV_INSECURE_COOKIE || !process.env.VERCEL ? 'http' : 'https')}://${req.headers.host}`;

async function gmailStatus() {
  const b = Boolean(await gmailB.loadGmailRefreshToken(db, process.env));
  const a = gmailB.credentials(process.env).ok;
  const last = await db.prepare("SELECT value, ran_at, detail FROM sync_state WHERE name = 'gmail'").get();
  let lastRun = null;
  if (last) { try { lastRun = { at: last.ran_at, ...JSON.parse(last.detail || '{}') }; } catch { lastRun = { at: last.ran_at }; } }
  return { mailbox: gmailB.MAILBOX, connected: b, how: b ? 'B' : a ? 'A' : null, lastRun };
}

// One plain page for whoever connected edu@. They may have no Intake account, so it never
// sends them into the app.
function gmailPage(res, status, ok, line, heading) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Intake - Gmail</title><style>body{font:16px/1.5 Raleway,system-ui,sans-serif;background:#f5f7fa;color:#14213d;margin:0;display:grid;place-items:center;min-height:100vh}
main{background:#fff;border-radius:12px;padding:32px;max-width:420px;margin:16px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
h1{font-size:20px;margin:0 0 8px;color:${heading ? '#14213d' : ok ? '#1b7f4b' : '#b3261e'}}p{margin:0}</style></head>
<body><main><h1>${heading || (ok ? 'Connected' : 'Not connected')}</h1><p>${line}</p></main></body></html>`;
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
    'set-cookie': flowCookie('', 0) });
  return res.end(html);
}

async function finishGmail(req, res, url, code) {
  const mailbox = gmailB.MAILBOX;
  if (url.searchParams.get('error') || !code) return gmailPage(res, 400, false, `Access was not given. Open the link again and press Allow.`);
  const got = await gmailB.exchangeCode({ env: process.env, code, redirectUri: process.env.GOOGLE_REDIRECT_URI });
  // Google's words and the account name are TEXT on this page (L8, 07.10.2026).
  if (!got.ok) return gmailPage(res, 400, false, `Google did not finish: ${htmlEscape(got.why)}. Open the link again.`);
  if (got.mailbox !== mailbox) {
    return gmailPage(res, 400, false, `You signed in as ${htmlEscape(got.mailbox || 'another account')}. Only ${mailbox} can be connected. Open the link again and choose ${mailbox}.`);
  }
  // the granted scope is kept beside the token: sending from edu@ needs gmail.send in it (HIS PICK 07.12.2026, src/edusend.js)
  await gmailB.saveGmailRefreshToken(db, got.refreshToken, process.env, { scope: got.scope });
  const canSend = String(got.scope || '').split(/\s+/).includes(gmailB.EDU_SEND_SCOPE);
  return gmailPage(res, 200, true, `${mailbox} is connected to Intake, ${canSend ? 'to read and to send' : 'read-only'}. You can close this page.`);
}

// The same school typed two ways is one value (config.educationAliases), as the 24.09 import did.
const eduAlias = (v) => ((CONFIG.educationAliases || {})[String(v).trim()] || String(v).trim());

// One plain admin page for the sheet pull. Counts only, nobody named. Every value is escaped.
// A Pull now that did not run says why once, on the next page load.
let SHEET_PULL_SAID = null;
function sheetPullPage(res, d) {
  const last = d.lastPull;
  const said = SHEET_PULL_SAID; SHEET_PULL_SAID = null;
  const n = (k) => (last && typeof last[k] === 'number' ? last[k] : 0);
  const result = last && typeof last.rows === 'number'
    ? `Last pull: ${n('rows')} rows &middot; ${n('created')} new &middot; ${n('linked')} linked &middot; ${n('fields')} fields &middot; ${n('notes')} notes &middot; ${n('steps')} steps${n('needsPerson') ? ` &middot; ${n('needsPerson')} need a person` : ''}` : '';
  const st = d.steps || {};
  const intake = Object.entries(st.intakeLabels || {}).map(([l, c]) => `${htmlEscape(l)} ${c}`).join(', ');
  const stepLine = st.withDate ? `Next action dates: ${st.withDate} &middot; ${st.open} with a Follow up${st.finished ? ` &middot; ${st.finished} finished in Intake` : ''}`
    + `${st.intake ? ` &middot; ${st.intake} with another step (${intake})` : ''}${st.done ? ` &middot; ${st.done} done in Intake` : ''}${st.none ? ` &middot; ${st.none} without a step` : ''}` : '';
  const pct = (w) => { const n = w.madeInIntake + w.sheetOnly; return n ? Math.round((w.madeInIntake / n) * 100) + '%' : '-'; };
  const rows = d.weeks.slice(0, 12).map((w) => `<tr><td>${htmlEscape(w.week)}<small> from ${htmlEscape(w.monday)}</small></td>`
    + `<td>${w.madeInIntake}</td><td>${w.sheetOnly}</td><td><b>${pct(w)}</b></td></tr>`).join('');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Intake - Admissions sheet</title><style>body{font:15px/1.5 Raleway,system-ui,sans-serif;background:#f5f7fa;color:#14213d;margin:0;padding:24px}
main{background:#fff;border-radius:12px;padding:24px;max-width:640px;margin:0 auto;box-shadow:0 1px 3px rgba(0,0,0,.08)}
h1{font-size:20px;margin:0 0 4px}table{border-collapse:collapse;width:100%;margin-top:14px}td,th{text-align:left;padding:6px 8px;border-bottom:1px solid #e7ebf0}
th{font-size:12px;color:#3a5877}small{color:#6b7c93;margin-left:6px}button,a.b{font:inherit;background:#0a2463;color:#fff;border:0;border-radius:8px;padding:8px 14px;cursor:pointer;text-decoration:none}
.k{color:#3a5877}</style></head><body><main><h1>Admissions sheet</h1>
<p class="k">${d.connected ? `Connected as ${htmlEscape(d.account || 'an admin account')}, read only` : 'Not connected. <a class="b" href="/api/admin/sheet-pull/connect">Connect with my Google account</a>'}
 &middot; ${d.on ? 'pull on' : 'pull switched off'} &middot; last pull ${last ? htmlEscape(String(last.at || '').slice(0, 16).replace('T', ' ')) + ' UTC' : 'never'}</p>
${said ? `<p style="color:#b3261e">${htmlEscape(said)}</p>` : ''}${result ? `<p class="k">${result}</p>` : ''}${stepLine ? `<p class="k">${stepLine}</p>` : ''}
${d.connected ? '<form method="post" action="/api/admin/sheet-pull/run" style="display:inline"><button>Pull now</button></form> <form method="post" action="/api/admin/sheet-pull/disconnect" style="display:inline"><button style="background:#fff;color:#0a2463;border:1px solid #c2d3de">Disconnect</button></form>' : ''}
<table><thead><tr><th>First contact week</th><th>Made in Intake</th><th>Sheet only</th><th>In Intake</th></tr></thead><tbody>${rows || '<tr><td colspan="4">No pull yet.</td></tr>'}</tbody></table>
</main></body></html>`;
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  return res.end(html);
}

// The admissions sheet's one-time Allow (Q89, 12.10.2026; Q89b 13.10.2026, "B: my own account"). Read only. The
// account may be edu@ (the sheet's owner), the admin who pressed Connect, or any active Intake admin. Before
// anything is kept, ONE read-only GET proves this account can open the sheet; if not, nothing is kept.
async function sheetAccountAllowed(account, flow) {
  if (!account) return false;
  if (account === sheetB.OWNER) return true;
  if (flow && flow.who && String(flow.who).toLowerCase() === account) return true;
  try {
    const u = await db.prepare('SELECT role, active FROM crm_users WHERE LOWER(email) = ?').get(account);
    return Boolean(u && Number(u.active) !== 0 && auth.canSeeChannels(u.role));
  } catch { return false; }
}
async function finishSheetPull(req, res, url, code, flow, fetchImpl = fetch) {
  if (url.searchParams.get('error') || !code) return gmailPage(res, 400, false, 'Access was not given. Open the link again and press Allow.');
  const got = await sheetB.exchangeCode({ env: process.env, code, redirectUri: process.env.GOOGLE_REDIRECT_URI, fetchImpl });
  if (!got.ok) return gmailPage(res, 400, false, `Google did not finish: ${htmlEscape(got.why)}. Open the link again.`);
  if (!(await sheetAccountAllowed(got.account, flow))) {
    return gmailPage(res, 400, false, `You signed in as ${htmlEscape(got.account || 'another account')}, which is not an Intake admin. Open the link again and choose your own admin account.`);
  }
  const can = await sheetB.tabTitles({ env: process.env, token: got.accessToken, spreadsheetId: (CONFIG.sheetPull || {}).spreadsheetId, fetchImpl });
  if (!can.ok) {
    return gmailPage(res, 400, false, `${htmlEscape(got.account)} cannot open the admissions sheet, so nothing was connected. Ask for the sheet to be shared with this account, then connect again.`);
  }
  await sheetB.saveSheetToken(db, got.refreshToken, process.env, got.account);
  return gmailPage(res, 200, true, `The admissions sheet is connected to Intake as ${htmlEscape(got.account)}, read only. You can close this page.`);
}

// The feedback email's one-time Allow (04.10.2026). Only the sending account is kept.
// My week + Gmail (29.10.2026): one person connects their own Google account, read only. The flow cookie carries the
// Intake email that started it; the Google account that came back must be that same address, and the person must still
// be signed in as it. Anything else connects nothing.
async function finishTcGoogle(req, res, url, code, flow) {
  const back = (why) => { res.writeHead(303, { location: `/?google=${encodeURIComponent(why)}#/tc/week`, 'cache-control': 'no-store', 'set-cookie': flowCookie('', 0) }); return res.end(); };
  if (url.searchParams.get('error') || !code) return back('declined');
  const me = await currentUser(req);
  if (!me || String(me.email || '').toLowerCase() !== String(flow.email || '').toLowerCase()) return back('signed_out');
  const got = await tcgoogle.exchangeCode({ env: process.env, code, redirectUri: process.env.GOOGLE_REDIRECT_URI });
  if (!got.ok) return back('refused');
  if (got.email !== String(flow.email).toLowerCase()) return back('other_account');
  await tcgoogle.saveLink(db, got.email, got.refreshToken, process.env);
  return back('connected');
}

// THE UPDATE POPUP'S ALLOW (20.11.2026; src/staffmail.js): the Google account that came back must be the same address as
// the Intake account that pressed Allow, and that person must still be signed in. Anything else connects nothing.
async function finishStaffMail(req, res, url, code, flow) {
  const back = (why) => { res.writeHead(303, { location: `/?mailbox=${encodeURIComponent(why)}`, 'cache-control': 'no-store', 'set-cookie': flowCookie('', 0) }); return res.end(); };
  if (url.searchParams.get('error') || !code) return back('declined');
  const me = await currentUser(req);
  if (!me || String(me.email || '').toLowerCase() !== String(flow.email || '').toLowerCase()) return back('signed_out');
  const got = await staffMail.exchangeCode({ env: process.env, code, redirectUri: process.env.GOOGLE_REDIRECT_URI });
  if (!got.ok) return back('refused');
  if (got.email !== String(flow.email).toLowerCase()) return back('other_account');
  await staffMail.saveLink(db, got.email, got.refreshToken, process.env);
  return back('connected');
}
// THE TRAINING CENTRE EMAIL (patch 167; src/tcmail.js): an admin pressed "Connect training@" and is still signed in; the Google
// account that came back must be training@ itself. Anything else connects nothing. Read only, the token kept encrypted.
async function finishTcMail(req, res, url, code, flow) {
  const back = (why) => { res.writeHead(303, { location: `/?mailbox=${encodeURIComponent(why)}#/tc/inbox`, 'cache-control': 'no-store', 'set-cookie': flowCookie('', 0) }); return res.end(); };
  if (url.searchParams.get('error') || !code) return back('declined');
  const me = await currentUser(req);
  if (!me || me.role !== 'admin' || String(me.email || '').toLowerCase() !== String(flow.email || '').toLowerCase()) return back('signed_out');
  const got = await staffMail.exchangeCode({ env: process.env, code, redirectUri: process.env.GOOGLE_REDIRECT_URI });
  if (!got.ok) return back('refused');
  if (got.email !== TC_MAILBOX) return back('other_account');
  await staffMail.saveLink(db, TC_MAILBOX, got.refreshToken, process.env);
  return back('training_connected');
}
// THE ONE-TIME LINK FOR training@ (patch 169): the person who opened an admin's link approved at Google. Kept only while the link
// is still good (not used, not expired) AND the account that came back is training@ itself; then the link is spent. No Intake account.
async function finishTcMailInvite(req, res, url, code, flow) {
  const done = (status, ok, text) => { res.setHeader('set-cookie', flowCookie('', 0)); return gmailPage(res, status, ok, text); };
  if (url.searchParams.get('error') || !code) return done(400, false, 'Access was not given. Open the link again and press Allow.');
  const still = await db.prepare('SELECT used_at, expires_at FROM tc_mail_invites WHERE token_hash = ?').get(String(flow.h || ''));
  if (!still || still.used_at || !(Date.parse(still.expires_at) > Date.now())) return done(403, false, 'This link has expired or is not valid. Ask for a new one.');
  const got = await staffMail.exchangeCode({ env: process.env, code, redirectUri: process.env.GOOGLE_REDIRECT_URI });
  if (!got.ok) return done(400, false, 'Google did not finish. Open the link again.');
  if (got.email !== TC_MAILBOX) return done(400, false, `You signed in as ${htmlEscape(got.email || 'another account')}. Open the link again and choose ${TC_MAILBOX}.`);
  if (!(await tcMailUse(db, flow.h, got.email))) return done(403, false, 'This link has expired or is not valid. Ask for a new one.');
  await staffMail.saveLink(db, TC_MAILBOX, got.refreshToken, process.env);
  return done(200, true, `${TC_MAILBOX} is connected to Intake, read only. You can close this page.`);
}
// An admin's view of the update popup: who answered what and when, and which mailboxes are connected. Never a token.
function staffMailPage(res, d) {
  const when = (s) => htmlEscape(String(s || '').slice(0, 16).replace('T', ' ')) + ' UTC';
  const label = { allow: 'Allow', later: 'Not now' };
  const rows = d.answers.map((a) => `<tr><td>${htmlEscape(a.user_email)}</td><td>${htmlEscape(label[a.answer] || a.answer)}</td><td>${when(a.answered_at)}</td>`
    + `<td>${d.links.some((l) => l.user_email === a.user_email) ? 'connected' : '-'}</td></tr>`).join('');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Intake - Own mailboxes</title><style>body{font:15px/1.5 Raleway,system-ui,sans-serif;background:#f5f7fa;color:#14213d;margin:0;padding:24px}
main{background:#fff;border-radius:12px;padding:24px;max-width:640px;margin:0 auto;box-shadow:0 1px 3px rgba(0,0,0,.08)}
h1{font-size:20px;margin:0 0 4px}table{border-collapse:collapse;width:100%;margin-top:14px}td,th{text-align:left;padding:6px 8px;border-bottom:1px solid #e7ebf0}
th{font-size:12px;color:#3a5877}</style></head><body><main><h1>Own mailboxes</h1>
<p>The update popup's answers. ${d.links.length} connected.</p>
<table><thead><tr><th>Account</th><th>Answer</th><th>When</th><th>Mailbox</th></tr></thead><tbody>${rows || '<tr><td colspan="4">No answers yet.</td></tr>'}</tbody></table>
</main></body></html>`;
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  return res.end(html);
}

async function finishNotify(req, res, url, code) {
  if (url.searchParams.get('error') || !code) return gmailPage(res, 400, false, 'Access was not given. Open the link again and press Allow.');
  const got = await notify.exchangeCode({ env: process.env, code, redirectUri: process.env.GOOGLE_REDIRECT_URI });
  if (!got.ok) return gmailPage(res, 400, false, `Google did not finish: ${htmlEscape(got.why)}. Open the link again.`);
  if (got.mailbox !== notify.SENDER) {
    return gmailPage(res, 400, false, `You signed in as ${htmlEscape(got.mailbox || 'another account')}. Open the link again and choose ${notify.SENDER}.`);
  }
  await notify.saveToken(db, got.refreshToken, process.env);
  return gmailPage(res, 200, true, `New feedback will be emailed to ${notify.SENDER}. You can close this page.`);
}

async function finishSheet(req, res, url, flow, code) {
  const back = (reason) => {
    res.writeHead(303, { location: `/?sheet=${encodeURIComponent(reason)}#/reports`, 'cache-control': 'no-store',
      'set-cookie': flowCookie('', 0) });
    return res.end();
  };
  if (url.searchParams.get('error') || !code) return back(sheets.SHEET_REASON.DECLINED);
  const me = await currentUser(req);
  if (!me || me.id !== flow.uid) return back(sheets.SHEET_REASON.WRONG_ACCOUNT);
  let tokens;
  try {
    const body = new URLSearchParams({ code, client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET, redirect_uri: process.env.GOOGLE_REDIRECT_URI,
      grant_type: 'authorization_code' });
    const r = await fetch(google.tokenUrl(), { method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
    // not read on failure: it can echo the request, which carries the client secret
    if (!r.ok) return back(sheets.SHEET_REASON.FAILED);
    tokens = await r.json();
  } catch { return back(sheets.SHEET_REASON.FAILED); }
  const verified = await google.verifyIdToken(tokens.id_token, { clientId: process.env.GOOGLE_CLIENT_ID,
    nonce: flow.nonce, hostedDomain: google.HOSTED_DOMAIN, jwks: await google.getGoogleJwks() });
  if (!verified.ok || auth.canonicalEmail(verified.email) !== auth.canonicalEmail(me.email)) {
    return back(sheets.SHEET_REASON.WRONG_ACCOUNT);
  }
  if (!tokens.access_token || !String(tokens.scope || 'drive.file').includes('drive.file')) {
    return back(sheets.SHEET_REASON.NO_PERMISSION);
  }
  const rows = await reportRows(db, flow.want || {});
  const periodRow = rows.find((r) => r[0] === 'Period');
  const xlsx = rowsToXlsx(rows, { bold: boldRowsOf(rows), sheetName: 'Report', title: 'Intake report' });
  const up = await sheets.uploadAsSheet({ accessToken: tokens.access_token, xlsx,
    name: `Intake report ${periodRow ? periodRow[1] : ''} (made ${localDate()})`.replace(/\s+/g, ' ').trim() });
  if (!up.ok) return back(up.reason);
  res.writeHead(303, { location: up.link, 'cache-control': 'no-store', 'set-cookie': flowCookie('', 0) });
  return res.end();
}

/** Never blocks a sign-in decision. A bounded code and an email, nothing else. */
async function logAttempt(email, method, outcome) {
  try {
    await db.prepare('INSERT INTO crm_login_attempt (at, email, method, outcome) VALUES (?,?,?,?)')
      .run(nowIso(), email || null, method, outcome);
  } catch { /* the audit write is not worth failing a sign-in over */ }
}

/**
 * The only API paths that work before somebody has signed in.
 *
 * Everything a provider calls stays open: a webhook proves itself with a
 * signature or a shared secret, and a cron route with CRON_SECRET, both of which
 * are stronger than a browser session and neither of which has one.
 */
function openBeforeSignIn(pathname) {
  if (pathname.startsWith('/api/auth/')) return true;        // you need it to sign in
  if (pathname.startsWith('/api/cron/')) return true;        // CRON_SECRET is its auth
  // A REAL CHANNEL only. Never a prefix match - see the comment at the door.
  const inbound = /^\/api\/inbound\/([a-z_]+)$/.exec(pathname);
  // A pull channel (Gmail, phone, in person) is never delivered to over HTTP: audit C1.
  if (inbound && channelDef(inbound[1]) && acceptsWebhook(inbound[1])) return true;
  if (pathname === '/api/intake/application') return true;   // its own secret header is its auth
  if (pathname === '/api/inbound/phone-event') return true;   // PHONE_EVENT_SECRET is its auth (Q6)
  if (pathname === '/api/inbound/pbx-relay') return true;     // PBX_RELAY_SECRET is its auth (the office PC relay, 17.12.2026)
  if (pathname === '/api/inbound/pbx-relay/token') return true;   // the same secret; one answer per 10 minutes (18.12.2026)
  if (pathname === '/api/inbound/whatsapp-tc') return true;   // WHATSAPP_FORWARD_SECRET + TeleGroup's address (patch 165)
  return false;
}

// AUDIT H3 + M3: a hosted copy with real sign-in is the live CRM. C2 guarantees a hosted copy
// either has sign-in or is the CRM_PUBLIC demo, so this is exactly "the real one".
const PRODUCTION_LOCK = Boolean(process.env.VERCEL) && AUTH_ON;
const DEMO_WRITES = new Set(['/api/dataset', '/api/reset', '/api/demo/scenario', '/api/console/mode',
  '/api/intake/demo', '/api/intake/receive', '/api/console/phone-event', '/api/console/send']);
function isDemoWrite(pathname) {
  return DEMO_WRITES.has(pathname)
    || pathname.startsWith('/api/sim/')
    || /^\/api\/inbound\/[a-z_]+\/simulate$/.test(pathname);
}

// AUDIT M1: did this browser request come from our own page? Sec-Fetch-Site is the browser's own
// answer; Origin compared with the host it was sent to is the fallback for older browsers.
function sameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (site) return site === 'same-origin';
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  try { return new URL(origin).host === host; } catch { return false; }
}

// Guessing at a password should cost something. Per email, in memory, and it is
// deliberately not per IP as well: everybody here shares one office address.
const LOGIN_TRIES = new Map();
const LOGIN_MAX = 8;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
function loginBlocked(email) {
  const rec = LOGIN_TRIES.get(email);
  if (!rec) return false;
  if (Date.now() > rec.until) { LOGIN_TRIES.delete(email); return false; }
  return rec.n >= LOGIN_MAX;
}
function loginFailed(email) {
  const rec = LOGIN_TRIES.get(email);
  if (!rec || Date.now() > rec.until) LOGIN_TRIES.set(email, { n: 1, until: Date.now() + LOGIN_WINDOW_MS });
  else rec.n += 1;
}

// REAL or DEMO, and it is never guessed. The mode is written next to the database
// and read back, so the Console can say which one is on screen without inferring
// it from what happens to be in the tables.
const MODE_FILE = DB_FILE === ':memory:' ? null : DB_FILE + '.mode';
let MODE = 'empty';
try { if (MODE_FILE && fs.existsSync(MODE_FILE)) MODE = fs.readFileSync(MODE_FILE, 'utf8').trim(); } catch {}
function setMode(m) {
  MODE = m;
  try { if (MODE_FILE) fs.writeFileSync(MODE_FILE, m); } catch {}
}
const modeState = async () => ({
  mode: MODE,
  isReal: MODE === 'real',
  isDemo: MODE === 'demo',
  people: (await db.prepare('SELECT COUNT(*) n FROM people').get()).n,
  snapshot: snapshot.info(),
});
let DATASET = { dataset: 'empty', people: 0, selection: 'an empty table' };


async function clearAll() {
  await db.exec(`DELETE FROM events; DELETE FROM tasks; DELETE FROM documents;
           DELETE FROM registrations; DELETE FROM open_days; DELETE FROM consents;
           DELETE FROM sim_events; DELETE FROM field_values; DELETE FROM inbound;
           DELETE FROM people;`);
}

// empty | real | synthetic. Pressed as often as the demo needs.
const DATASETS = ['empty', 'demo', 'synthetic', 'real'];

async function loadDataset(kind) {
  // VALIDATED BEFORE ANYTHING IS CLEARED.
  //
  // clearAll() used to be the first line, so a name this function did not
  // recognise emptied every table and only then fell through to "empty" and
  // answered ok. POST /api/dataset hands it whatever the caller typed, which
  // made a typo a silent way to wipe the database.
  const want = kind == null || kind === '' ? 'empty' : String(kind);
  if (!DATASETS.includes(want)) {
    throw new Error('unknown dataset "' + want + '". Use ' + DATASETS.join(', ') + '.');
  }
  await clearAll();
  kind = want;
  if (kind === 'real') {
    // Belt and braces: the boot check above catches the flag, this catches every
    // other route into the loader, including the Console.
    if (gate.isPublic()) throw new Error('this is a shared copy: demo data only');
    if (!hasRealData()) throw new Error('data/real_people.json is missing');
    DATASET = await loadReal(db, CONFIG.realData);
    setMode('real');
    // The clean snapshot is written HERE, straight after loading from the source
    // file, and never later. Once somebody has been testing in demo mode the live
    // tables are no longer evidence of what the real data looked like.
    await snapshot.write(db, { source: DATASET.source || 'data/real_people.json',
      selection: DATASET.selection || null });
  } else if (kind === 'synthetic') {
    DATASET = { dataset: 'synthetic', ...(await seed(db)), selection: 'invented records shaped by the real proportions' };
  } else if (kind === 'demo') {
    // THIS BRANCH WAS MISSING, and 'demo' is a first-class dataset everywhere
    // else: .env.example lists it, the Console offers it, and the boot path
    // builds it for a fresh shared copy. Here it fell through to the `else` and
    // produced an EMPTY database while answering ok - a silent wrong result.
    // It also made one channels test assert that a demo build is not mistaken
    // for a real connection while there was no demo build to mistake.
    const info = await buildDemo(db, CONFIG);
    setMode('demo');
    DATASET = { dataset: 'demo', people: info.total,
      selection: 'the built-in demo, created through the real inbound path' };
  } else if (kind === 'empty' || kind == null || kind === '') {
    DATASET = { dataset: 'empty', people: 0, selection: 'an empty table, until a channel writes something into it' };
  } else {
    // Unreachable: the name is checked against DATASETS above, before anything
    // is cleared. Kept so that adding a name to that list without adding a
    // branch for it fails loudly instead of quietly emptying the database.
    throw new Error('dataset "' + kind + '" is listed but has no branch.');
  }
  return DATASET;
}

// Boot, and the reason this is not simply await loadDataset(...).
//
// loadDataset clears every table first. That cost nothing while the database
// lived in memory, because a fresh process started empty anyway. Now that it is
// a FILE, running it at boot destroyed everything a tester had entered, on every
// restart - the exact fault the file was meant to fix. So: an existing database
// is left alone, and the configured starting dataset is only applied to a new
// and empty one. DATASET=... still forces a load, which is what the tests use.
const PUBLIC = gate.isPublic();
{
  // A copy on the internet with no door is worse than no copy at all, so this
  // refuses to start rather than starting open.
  const ready = gate.requireConfigured();
  if (!ready.ok) { console.error('REFUSING TO START: ' + ready.why); process.exit(1); }
}

{
  const forced = process.env.DATASET;
  // DEMO DATA ONLY on a shared copy. There is no real sign-in yet, so anybody
  // with the address is anybody they type. Refusing here is the control that
  // makes the address safe to hand out.
  if (PUBLIC && forced === 'real') {
    console.error('REFUSING TO START: DATASET=real with CRM_PUBLIC on. This copy has a shared '
      + 'password, not sign-in, so it may hold demo data only.');
    process.exit(1);
  }
  const kept = (await db.prepare('SELECT COUNT(*) n FROM people').get()).n;
  if (forced) {
    // A typo in DATASET used to empty the database and start anyway. Now it is a
    // refusal, and it names what the valid values are.
    try { await loadDataset(forced); }
    catch (err) { console.error('REFUSING TO START: ' + err.message); process.exit(1); }
  } else if (PUBLIC && !kept) {
    // First boot on a fresh host: give the testers something to look at.
    //
    // ONCE, not once per instance. On Vercel several instances can boot at the same
    // moment against one empty database, and each used to see it empty and build the
    // demo - the first deploy held it three times over. Under Postgres a transaction
    // lock makes the others wait, and they look again before building anything.
    const info = await db.transaction(async (tx) => {
      if (tx.kind === 'pg') await tx.query('SELECT pg_advisory_xact_lock(7240001)');
      const again = (await tx.prepare('SELECT COUNT(*) n FROM people').get()).n;
      return again ? { total: again, kept: true } : buildDemo(tx, CONFIG);
    });
    DATASET = info.kept
      ? { dataset: 'kept', people: info.total, selection: 'another instance built the demo first' }
      : { dataset: 'demo', people: info.total,
          selection: 'the built-in demo, created through the real inbound path' };
  } else if (kept) {
    DATASET = { dataset: 'kept', people: kept,
      selection: 'what was in the database when the server last stopped' };
  } else {
    await loadDataset(CONFIG.startWith || 'empty');
  }
}
// Q75 (07.10.2026): the Contract stage is gone; anybody still at it moves into Submitted application,
// once, with a line on their timeline (src/stagefold.js). Nobody left there = nothing happens.
{
  const into = (CONFIG.stages || []).find((s) => s.id === 'Application');
  const folded = await foldContractStage(db, { intoLabel: into ? into.label : 'Application' });
  if (folded.moved) console.log(`Contract stage removed: ${folded.moved} moved to Submitted application`);
  const label = (id) => ((CONFIG.stages || []).find((s) => s.id === id) || {}).label || id;
  const back = await foldSisOnlyApplication(db, { labelOf: label, first: (CONFIG.stageRoles || {}).first || 'New' });
  if (back.moved) console.log(`Only a submitted application counts: ${back.moved} moved back, each with a call step`);
}
// THE ACCOUNTS, AFTER THE DATA AND BEFORE THE DOOR OPENS.
//
// The order matters and it is: database exists -> demo data -> accounts ->
// listen. On Render the database is /tmp and is recreated on every restart, so
// this is the only thing standing between CRM_AUTH=1 and a login screen in
// front of an empty crm_users table.
//
// With sign-in off it does nothing, which is what keeps a laptop working with
// none of these variables set.
{
  const r = await bootstrapIfAuthOn(db, { accounts: CONFIG.accounts, env: process.env, authOn: AUTH_ON });
  if (!r.ok) { console.error(String.fromCharCode(10) + 'REFUSING TO START. ' + r.why); process.exit(1); }
  // Not a refusal: the copy may provision its accounts some other way. But a
  // login screen nobody can pass looks healthy from outside, so it is said out loud.
  if (r.warn) console.error(String.fromCharCode(10) + 'WARNING: ' + r.warn + String.fromCharCode(10));
  // Addresses and counts only. Never a password, never a hash, never a variable value.
  if (r.ran) {
    console.log(`accounts: ${r.created.length} created, ${r.kept.length} already there`
      + (r.created.length ? ` | new: ${r.created.join(', ')}` : ''));
  }
  // THE AREAS, ONCE (19.10.2026): every account that exists now keeps Academy, admins get Training Centre too. Only with
  // sign-in on, where accounts mean something; a later account gets its areas from an admin (src/areas.js).
  if (AUTH_ON) {
    const b = await areas.backfillAreas(db);
    if (b.ran) console.log(`areas: ${b.accounts} accounts, ${b.granted} areas given (Academy to all, Training Centre to admins)`);
  }
}
// THE PERSON IN CHARGE'S ACCOUNT (20.10.2026): a name that clearly is one account is linked, once (src/tcpic.js). A count
// only in this line; the names stay in each company's own log. A failure here never keeps the door shut.
try {
  const l = await tcpic.linkPicAccounts(db);
  if (l.linked) console.log(`training centre: ${l.linked} companies linked to their person in charge's account`);
} catch (e) { console.error('training centre: linking the person in charge failed: ' + e.message); }

console.log(`prototype started ${DATASET.dataset.toUpperCase()}: ${DATASET.people} people`
  + (hasRealData() ? ' | real data available on demand' : ' | no real data file'));

const json = (res, status, obj) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
const body = (req, maxBytes = 512 * 1024) => new Promise((resolve, reject) => {
  let b = '', n = 0;
  req.on('data', (c) => {
    n += c.length;
    if (n > maxBytes) { reject(new BadScreenshot('That message is too big to send.')); req.destroy(); return; }
    b += c;
  });
  req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { reject(new BadScreenshot('That message could not be read.')); } });
  req.on('error', reject);
});
const nowIso = () => new Date().toISOString();
// Signatures are computed over the EXACT bytes a provider sent, so the body has
// to be read as text before anything parses it.
const rawText = (req, maxBytes = 512 * 1024) => new Promise((resolve, reject) => {
  let b = '', n = 0;
  req.on('data', (c) => {
    n += c.length;
    if (n > maxBytes) { reject(new BadScreenshot('that payload is too big')); req.destroy(); return; }
    b += c;
  });
  req.on('end', () => resolve(b));
  req.on('error', reject);
});

// Every delivery attempt, accepted or not. Memory only, and deliberately small:
// this is a diagnostic tail, not an audit log, and it holds no payload and no
// secret.
const INBOUND_LOG = [];
function recordInbound(channel, externalId, outcome, how) {
  INBOUND_LOG.push({ at: nowIso(), channel, externalId, outcome, verified: how });
  if (INBOUND_LOG.length > 500) INBOUND_LOG.splice(0, INBOUND_LOG.length - 500);
}

// Today is a RIGA day (src/bizday.js). It was the UTC day, so for three hours every
// night a task due yesterday counted as due today and was not overdue.
const dayStart = () => todayStart();
const dayEnd = () => tomorrowStart();

// THE YEAR SCOPE (Q45, the owner 05.10.2026: "always be sure, that we are checking the right year"), a SET of whole
// years since Q59 (06.10.2026: "Whole calendar year from start to finish ... look at many years combined! Any years
// combined!"). ONE filter for every list and count the app reads: ?y=2024,2026 keeps the people who ARRIVED in those
// years (people.created_at, Riga years), and the Inbox's messages that arrived then (inbound.received_at); src/yearscope.js
// turns the set into ranges. EXCEPT the Admitted (the owner, 05.10.2026, popup: "Admitted 2026" is everyone admitted in
// 2026, arrived in 2025 or not): an Admitted person belongs to the year of the ADMISSION (admitted_at), or of the arrival
// when the admission carries no date. Not proceeding stays by arrival. The Median time to admission follows the Admitted.
// No y = every year, which is also what any caller that never heard of the scope gets. The old ?y=YYYY&m=M still
// means that month.
const scopeRange = (url) => scopeRanges(url.searchParams);
// The same filter as SQL on people (alias pe), with its arguments; '' and [] when every year.
const scopeSql = (ranges, alias = 'pe') => {
  if (!ranges) return ['', []];
  const [sql, args] = rangesSql(`${alias}.created_at`, ranges);
  return [` AND ${sql}`, args];
};
// The people list's own: by arrival, the Admitted by their admission (see above).
const scopePeopleSql = (ranges, alias = 'pe') => {
  if (!ranges) return ['', []];
  const [arr, a1] = rangesSql(`${alias}.created_at`, ranges);
  const [adm, a2] = rangesSql(`${alias}.admitted_at`, ranges);
  return [` AND ((${alias}.status <> 'Admitted' AND ${arr})
      OR (${alias}.status = 'Admitted' AND ${alias}.admitted_at IS NOT NULL AND ${adm})
      OR (${alias}.status = 'Admitted' AND ${alias}.admitted_at IS NULL AND ${arr}))`, [...a1, ...a2, ...a1]];
};
const newId = newPersonId;     // L1, 07.10.2026: one id maker, src/intake.js

// There is no login in the prototype. The caller says who it is, the server
// records that, and nothing is enforced - see /api/whoami for the honest wording.
//
// A ROLE is not a PERSON. `owner` on a record is a role (Admissions). `actor` on
// a history entry is a person (Ieva). Locked 23.09.2026.
const ADMINS = CONFIG.admins || [];
const USERS = CONFIG.users || [];
const USER_NAMES = USERS.map((u) => u.name);
const isAdmin = (who) => ADMINS.includes(String(who || ''));
// The office PC relay's gate (17.12.2026): PBX_RELAY_SECRET as "Bearer <secret>", constant time; missing = refused (503).
const PBX_RELAY_SECRET_ENV = 'PBX_RELAY_SECRET';
function authoriseRelay(headerValue, env = process.env) {
  const secret = env[PBX_RELAY_SECRET_ENV];
  if (!secret) return { ok: false, status: 503, error: 'the relay is not configured here' };
  const given = String(headerValue || '');
  if (!given.startsWith('Bearer ')) return { ok: false, status: 401, error: 'Unauthorized' };
  const a = crypto.createHash('sha256').update(given.slice(7)).digest();
  const b = crypto.createHash('sha256').update(secret).digest();
  return crypto.timingSafeEqual(a, b) ? { ok: true } : { ok: false, status: 401, error: 'Unauthorized' };
}
// A refused phone event (17.12.2026): one console line with the status and the reason, then the answer's body. Never the
// token, a number or a name.
function phoneRefused(status, error, extra = {}) {
  console.log(JSON.stringify({ phone_event_refused: status, why: String(error || '').slice(0, 120) }));
  return { error, ...extra };
}
// Reading the feedback inbox is NOT the same as being an admin, and is not
// derived from it. Marina is an admin and must not see it, so this is its own
// list. Without a login it can only check the name that was selected.
const FEEDBACK_READERS = CONFIG.feedbackReaders || [];
// Newsletters (27.11.2026): its own list, like the feedback readers; not derived from admins.
const NEWSLETTER_USERS = CONFIG.newsletterUsers || [];
// The whole history, without being an admin (04.10.2026: Admissions needs the full picture).
const HISTORY_READERS = CONFIG.historyReaders || [];
const readsAllHistory = (who) => isAdmin(who) || HISTORY_READERS.includes(String(who || ''));
const canReadFeedback = (who) => FEEDBACK_READERS.includes(String(who || ''));
const isKnownPerson = (who) => USER_NAMES.includes(String(who || '')) || isAdmin(who);
const roleOf = (who) => (USERS.find((u) => u.name === who) || {}).role || null;
// 'unknown user' rather than a quiet default: an entry nobody can be traced to
// should look wrong on the screen, not look like Ieva did it.
// When sign-in is on, a signed session is the ONLY answer. The header and the
// ?as= query string are not consulted at all, so a history entry saying "Ieva"
// means Ieva proved she was Ieva.
const actorOf = async (req, b) => {
  const me = await currentUser(req);
  if (me) return me.name;
  if (AUTH_ON) return 'unknown user';
  return String((b && b.by) || req.headers['x-acting-as'] || 'unknown user');
};
// "Mine" on the Training Centre lists: the signed-in account (its email and names, src/tcpic.js); on a laptop copy with
// sign-in off, the name picked in "Acting as".
// A COMPANY OR PERSON ADDED BY HAND goes under its adder (29.10.2026, src/tcadd.js). The New additions tab, its approvals and its
// email are gone (patch 178, his words 24.11.2026 "also remove the tab new additions, doesnt make sense").
async function tcAddedNotify(req, list) {
  const me = await currentUser(req);
  const who = me ? { email: me.email, name: me.name } : null;
  for (const x of list) await tcadd.added(db, x, who);
}
const tcMe = async (req, url) => {
  const me = await currentUser(req);
  if (me) return { email: me.email, name: me.name };
  if (AUTH_ON) return null;
  const who = String(url.searchParams.get('as') || req.headers['x-acting-as'] || '');
  return who ? { email: '', name: who } : null;
};
const viewerOf = async (req, url) => {
  const me = await currentUser(req);
  if (me) return me.name;
  if (AUTH_ON) return '';
  return String(url.searchParams.get('as') || req.headers['x-acting-as'] || '');
};

// The admin boundary for the Channels panel.
//
// With sign-in ON this is a real check: a role read from the database this
// request. With sign-in OFF it falls back to the old name list, which is the
// existing, weak, self-declared model - unchanged, and not made to look stronger
// than it is. The panel says which of the two is in force.
async function adminOf(req) {
  const me = await currentUser(req);
  if (me) return auth.canSeeChannels(me.role) ? me : null;
  if (AUTH_ON) return null;
  const who = String(req.headers['x-acting-as'] || '');
  return isAdmin(who) ? { id: null, email: null, name: who, role: 'admin' } : null;
}
const refuseNotAdmin = (res) => json(res, 403, {
  error: 'Channels is for admins only.',
  how: AUTH_ON ? 'Sign in with an admin account.' : 'Select an admin in "Acting as".' });

// Decision 2, locked 23.09.2026. Two different things live on a person's timeline:
//   - the person's own activity: calls, notes, messages, visits, status moves.
//     Everybody who may open the record sees this. Hiding it would make a
//     colleague call the same applicant twice.
//   - an internal correction: "Programme NAV -> ENG, by Laura". This is audit,
//     and a normal user sees only their own. Admins see all of them.
function visibleTimeline(rows, viewer) {
  if (readsAllHistory(viewer)) return rows;
  return rows.filter((e) => e.kind !== 'edit' || e.actor === viewer);
}
const ACTIVITY = [];

// FINISHED MEANS FINISHED (Admissions, 30.09.2026: IEVA-3, IEVA-4, IEVA-5).
//
// Admitted and Not proceeding are the two ends of the journey. A person who has reached one of
// them is done, and the CRM must stop asking for a next step. It was not doing that: /api/summary
// counted a finished person OUT of openPeople and noNextAction and IN to overdue and today, in
// the same response, so an Admitted person kept nagging Ieva in Next Steps.
//
// One name for the rule, used everywhere, because the bug was two copies of the same sentence
// drifting apart.
const FINISHED = ['Admitted', 'Not proceeding'];
const STILL_OPEN_SQL = `pe.status NOT IN ('${FINISHED.join("','")}')`;
const isFinished = (status) => FINISHED.includes(status);
// A STEP ON A LIST (alias t on tasks, pe on people): an open person's step, or a finished person's step that came from
// them getting in touch again - a message's Answer the question or a missed call's Call back (the owner, 14.10.2026, B:
// it shows on their owner's Due although they are finished). Any other leftover of a finished person stays off the lists.
const STEP_LISTED_SQL = `(${STILL_OPEN_SQL} OR t.label IN ('${IN_TOUCH_STEPS.join("','")}'))`;

/**
 * Close whatever is still open on a person who has just finished, and say so in their history.
 *
 * This is what Ieva asked for in IEVA-5: when the last admission step is done, the CRM marks the
 * outcome and nothing more. Without it the leftover task lives on for ever, because the only other
 * way a task closes is somebody pressing Done on that exact task.
 */
async function finishOpenTasks(personId, at, why) {
  const open = await db.prepare('SELECT id, label FROM tasks WHERE person_id = ? AND done_at IS NULL').all(personId);
  if (!open.length) return 0;
  await db.prepare("UPDATE tasks SET done_at = ?, outcome = 'Closed: the person is finished' WHERE person_id = ? AND done_at IS NULL")
    .run(at, personId);
  await logEvent(db, { personId, kind: 'task', channel: 'phone', direction: 'note', at,
    origin: AUTOMATIC, actor: null,
    subject: `${open.length === 1 ? 'Open step closed' : open.length + ' open steps closed'}: ${why}`,
    body: open.map((t) => t.label).join(', ') });
  return open.length;
}

// The status follows the events. A completed step moves the person to the stage
// that step belongs to, forwards only, and the move is recorded like any other
// event so nothing changes silently.
const STAGE_ORDER = () => CONFIG.stageOrder || ['New', 'Contacted', 'Follow-up', 'Application', 'Admitted'];
function stageOf(label) {
  for (const g of (CONFIG.nextActions || [])) {
    for (const i of g.items) if (i.label === label) return i.advancesTo || null;
  }
  return null;
}
async function advanceStatus(personId, actionLabel, now) {
  if (!CONFIG.statusFollowsEvents) return null;
  const target = stageOf(actionLabel);
  if (!target) return null;
  const person = await db.prepare('SELECT status FROM people WHERE id = ?').get(personId);
  if (!person) return null;
  const order = STAGE_ORDER();
  const from = order.indexOf(person.status);
  const to = order.indexOf(target);
  // never move backwards, and never touch a person somebody has closed
  if (person.status === 'Not proceeding' || to < 0 || (from >= 0 && to <= from)) return null;
  await db.prepare('UPDATE people SET status = ? WHERE id = ?').run(target, personId);
  // The same rule when the stage moves by itself: a step that finishes somebody closes the rest.
  if (isFinished(target)) await finishOpenTasks(personId, now, `the person is ${target}`);
  if (target === 'Admitted') {
    await db.prepare("UPDATE people SET admitted_at = COALESCE(admitted_at, ?) WHERE id = ?").run(now, personId);
  }
  if (target === 'Contract') {
    await db.prepare("UPDATE people SET contract_at = COALESCE(contract_at, ?) WHERE id = ?").run(now, personId);
  }
  await logEvent(db, { personId, kind: 'status', direction: 'note', at: now, origin: AUTOMATIC, actor: 'Intake',
    subject: `Status: ${person.status} -> ${target}`,
    body: `automatically, because this was done: ${actionLabel}`,
    field: 'status', oldValue: person.status, newValue: target });
  return { from: person.status, to: target };
}

// One matcher, used by the live check in the form AND by the save that refuses.
// Two different rules would mean the warning and the block could disagree.
// One matcher, in src/identity.js, used by every path that can create a person.
// It used to live here, which meant only the manual Add person screen ever asked
// the question.
const findMatches = async (contact) => await matchPeople(db, contact);

// A real, minimal PDF. Not a library, and not a text file with a .pdf name.
function simplePdf(title, lines) {
  const esc = (t) => String(t).replace(/([\\()])/g, '\\$1').replace(/[^\x20-\x7e]/g, '?');
  const page = [];
  page.push('BT /F1 14 Tf 50 790 Td (' + esc(title) + ') Tj ET');
  let y = 764;
  for (const l of lines.slice(0, 60)) {
    page.push('BT /F1 9 Tf 50 ' + y + ' Td (' + esc(l) + ') Tj ET');
    y -= 12;
  }
  const content = page.join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(pdf.length); pdf += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'; });
  const xref = pdf.length;
  pdf += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n'
    + offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  pdf += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF';
  return Buffer.from(pdf, 'binary');
}

function channelLabel(id) {
  return (CONFIG.channels && CONFIG.channels[id])
    || (CONFIG.channelAliases && CONFIG.channelAliases[id]) || id || 'unknown';
}

async function personRow(id, viewer) {
  const p = await db.prepare('SELECT * FROM people WHERE id = ?').get(id);
  if (!p) return null;
  const all = await db.prepare('SELECT * FROM events WHERE person_id = ? ORDER BY occurred_at DESC, id DESC').all(id);
  // Q76: what they wrote sits in their History, newest first among everything else that happened
  const shown = visibleTimeline(all, viewer);
  p.hiddenCorrections = all.length - shown.length;   // events only: the messages below are not events
  await withCallNotes(db, id, shown);   // a known person's call: its "What was it about?" line (14.10.2026)
  p.timeline = [...shown, ...(await messagesFor(db, id))]
    .sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at)));
  p.conversation = await conversationFor(db, id);   // the Email conversation box (the owner's pick B, 20.11.2026)
  // the reply box under it (HIS PICK 07.12.2026, option A): on only when edu@ is connected with gmail.send; no network
  try { p.eduSend = await eduSend.composeState(db, id); } catch { p.eduSend = { on: false, why: eduSend.OFF }; }
  // the Instagram / Messenger reply box on the person page too (HIS PICK B 22.12.2026, src/metareply.js): a yes/no on the token only
  try { p.metaReply = await personMetaReply(db, id); } catch { p.metaReply = null; }
  // F7 (his pick 17.12.2026): a due Follow up after our email, and they have been quiet: a ready follow-up for the reply box
  try { p.followUpDraft = p.eduSend.on ? await followUpDraft(db, p) : null; } catch { p.followUpDraft = null; }
  // Agent phase 0 (15.12.2026, src/waiting.js): who this person waits on now, from what Intake already holds
  try { p.waiting = await waitingOnFor(db, id); } catch { p.waiting = null; }
  try { p.surveys = await surveys.surveysFor(db, id); } catch { p.surveys = []; }   // their survey invites and answers
  // the Agent's two gates, from the environment only (no network): the Draft a reply button shows only with both on
  { const a = agent.agentState(); p.agent = { connected: a.connected, drafts: a.personal }; }
  // the Agent's open draft or handover (Agent step 3, 17.12.2026): shown only while drafts are on
  try { p.agentDraft = p.agent.drafts ? await agent.openDraft(db, id) : null; } catch { p.agentDraft = null; }
  // F3 (his pick 17.12.2026): another card with the same email or phone is named on this one; a person decides, nothing merges
  try {
    p.lookAlikes = (await matchPeople(db, { email: p.email, phone: p.phone }, { exclude: id }))
      .filter((m) => m.matchedOn.includes('email') || m.matchedOn.includes('phone'))
      .slice(0, 3).map((m) => ({ id: m.id, name: m.name, status: m.status, matchedOn: m.matchedOn.filter((x) => x !== 'name') }));
  } catch { p.lookAlikes = []; }
  p.viewer = viewer || null;
  p.viewerIsAdmin = isAdmin(viewer);
  p.knownInN3 = await n3Names(db, p.phone);   // "Known in N3: <name>" (06.11.2026); the number is never sent
  p.tasks = await db.prepare('SELECT * FROM tasks WHERE person_id = ? ORDER BY due_at ASC').all(id);
  p.documents = await db.prepare('SELECT * FROM documents WHERE person_id = ?').all(id);
  p.registrations = await db.prepare(`SELECT r.*, o.title, o.held_on FROM registrations r JOIN open_days o ON o.id = r.open_day_id WHERE r.person_id = ?`).all(id);
  p.consents = await consentFor(db, id);
  p.lifecycle = await lifecycleOf(db, id);   // dated facts from the SIS; never a stage
  try { p.sis = sisProgress(await db.prepare('SELECT status, changed_at FROM sis_applicants WHERE person_id = ?').all(id)); }
  catch { p.sis = null; }                    // a database without the SIS tables yet
  // THE SIS DOCUMENT CHECKLIST (Agent step 2, 17.12.2026): per linked application its documents, label + state only
  try { p.sisDocuments = sisDocumentsOf(await db.prepare('SELECT documents, documents_changed_at, changed_at FROM sis_applicants WHERE person_id = ? AND documents IS NOT NULL').all(id)); }
  catch { p.sisDocuments = null; }
  // a draft in the SIS (26.10.2026): the same rule as every list and count
  try { Object.assign(p, await db.prepare(`SELECT CASE WHEN ${SIS_DRAFT_SQL} THEN 1 ELSE 0 END AS sis_draft, ${SIS_DRAFT_REACH_SQL}
    FROM people pe WHERE pe.id = ?`).get(id)); }
  catch { p.sis_draft = 0; }
  // structured fields with where they came from. A suggestion is never a fact.
  p.fields = await db.prepare('SELECT * FROM field_values WHERE person_id = ? ORDER BY id').all(id);
  const known = new Set(p.fields.filter((f) => f.value).map((f) => f.field));
  p.missingInfo = (CONFIG.qualification.completionFields || []).filter((f) => !known.has(f));
  p.routedTo = p.owner || ownerFor(p.qualification || 'raw');   // the person's own owner first (20.10.2026)
  p.handoverGap = p.qualification === 'hot'
    ? await handoverGap({ role: p.routedTo, channel: p.first_channel || p.source_channel,
      email: p.email, phone: p.phone })
    : null;
  p.simEvents = await db.prepare('SELECT id, at, channel, scenario, direction, decision, status FROM sim_events WHERE person_id = ? ORDER BY id DESC').all(id);
  p.euSide = await euOfPerson(db, id);   // the card's chip: EU / Non-EU / Not known and from what (07.12.2026)
  return p;
}

// The newest check per channel, as one query rather than fourteen.
async function latestChecks() {
  const rows = await db.prepare(`SELECT c.channel, c.at, c.ok, c.kind, c.detail, c.by FROM channel_check c
     JOIN (SELECT channel, MAX(id) id FROM channel_check GROUP BY channel) m ON m.id = c.id`).all();
  return Object.fromEntries(rows.map((r) => [r.channel, r]));
}

// When a PROVIDER last verified the URL against us. This is the only evidence
// that makes a channel CONNECTED, so it is read from the table the inbound GET
// route writes - never from anything our own check does.
async function handshakeRows() {
  const rows = await db.prepare('SELECT channel, verified_at, how FROM channel_handshake').all();
  return Object.fromEntries(rows.map((r) => [r.channel, r]));
}

// What the two scheduled jobs last did. sync_state keeps one row per job: when it
// ran and a small JSON of what it found. Never a secret and never a URL, so it can
// go to the screen as it is. The phone job is stored under its old name 'pbx';
// the screen keys everything by channel id, so it is mapped here and not there.
async function syncRuns() {
  const out = {};
  for (const r of await db.prepare('SELECT name, ran_at, detail FROM sync_state').all()) {
    let detail = null;
    try { detail = JSON.parse(r.detail || 'null'); } catch { detail = null; }
    out[r.name === 'pbx' ? 'phone' : r.name] = { at: r.ran_at, detail };
  }
  return out;
}
// An integration has no adapter and no provider handshake, so it can never earn
// CONNECTED: the only thing its state can say is whether its settings are there.
// What it actually brought in is the run record, which is the honest evidence.
function integrationStatuses(env = process.env) {
  return integrationIds().map((id) => {
    const def = integrationDef(id);
    const settings = (def.secretEnv ? [def.secretEnv] : []).map((name) => ({ name, present: Boolean(env[name]) }));
    const missing = settings.filter((x) => !x.present).map((x) => x.name);
    const mode = String(env['CHANNEL_MODE_' + id.toUpperCase()] || 'off').toLowerCase();
    return {
      channel: id, label: def.label, mechanism: def.mechanism, direction: def.direction,
      state: missing.length ? 'NOT CONFIGURED' : 'CONFIGURED',
      live: mode === 'test' || mode === 'live', mode,
      endpoint: null, settings, missingSettings: missing, allSettingsPresent: missing.length === 0,
      providerHandshakeAt: null, lastEventAt: null, events: 0, canTest: false, isIntegration: true,
      // An integration is owned by somebody too. config/channels.json names Ritvars for
      // SIS and says what he has to do; the channel path has always passed these three
      // and this one did not, so the Channels screen filed SIS under "nobody named".
      ownerPerson: def.ownerPerson || null,
      ownerAction: def.ownerAction || null,
      externalBlocker: def.externalBlocker || null,
    };
  });
}
// A KNOWN PERSON LANDS ON THEIR PROFILE, ON EVERY CHANNEL (the owner, 14.10.2026: "Already handled" is gone as a
// reason). The one question (src/intake.js activePersonFor, over src/identity.js onePersonFor: email exact, phone last 8
// digits), asked for every message a channel delivers; the answer is receive()'s attachTo. One person, finished or not
// (B, 14.10.2026): their profile, no Inbox card. Two or more people: null, so the Inbox card stays. A marked address or
// number is set aside all the same (receive(): the mark wins).
// Not asked here: the phone and the SIS ask it themselves before the Inbox (src/sync.js), and Mailchimp is activity
// about somebody, never an enquiry (set aside, and noted on the person by the webhook below).
const ON_PROFILE = "on the person's profile, not the Inbox";
const MATCHED_ELSEWHERE = new Set(['phone', 'sis', 'mailchimp']);
const knownPersonOf = async (it) => (MATCHED_ELSEWHERE.has(it.channel) ? null
  : await activePersonFor(db, { email: it.email, phone: it.phone }));

// B3: a withdrawn LinkedIn lead. The lead's own URN is the thread key of the row it first made.
async function linkedInWithdrawn(ev) {
  const row = await db.prepare(`SELECT person_id FROM inbound WHERE channel = 'linkedin' AND thread_key = ?
    AND person_id IS NOT NULL ORDER BY id DESC`).get(ev.externalContactId);
  const subject = 'LinkedIn: they withdrew their lead form';
  let noted = false;
  if (row && row.person_id) {
    const seen = await db.prepare('SELECT id FROM events WHERE person_id = ? AND subject = ? AND occurred_at = ?').get(row.person_id, subject, ev.receivedAt);
    if (!seen) await logEvent(db, { personId: row.person_id, kind: 'channel', channel: 'linkedin', direction: 'in',
      at: ev.receivedAt, origin: AUTOMATIC, actor: 'LinkedIn', subject, body: '' });
    noted = true;
  }
  const was = await db.prepare("SELECT detail FROM sync_state WHERE name = 'linkedin_withdrawn'").get();
  let d = { noted: 0, skipped: 0 };
  try { d = { ...d, ...JSON.parse((was && was.detail) || '{}') }; } catch { /* a broken record starts again */ }
  d[noted ? 'noted' : 'skipped'] += 1;
  await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES ('linkedin_withdrawn', ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at, detail = excluded.detail`)
    .run(String(d.noted + d.skipped), nowIso(), JSON.stringify(d));
  return noted ? 'withdrawn: noted on the person' : 'withdrawn: nobody known, skipped';
}

// How many phone replies matched somebody Intake knows, and how many did not (coexistence, 07.10.2026).
async function countEcho(matched) {
  const was = await db.prepare("SELECT detail FROM sync_state WHERE name = 'whatsapp_echoes'").get();
  let d = { matched: 0, unmatched: 0 };
  try { d = { ...d, ...JSON.parse((was && was.detail) || '{}') }; } catch { /* a broken record starts again */ }
  d[matched ? 'matched' : 'unmatched'] += 1;
  await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES ('whatsapp_echoes', ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at, detail = excluded.detail`)
    .run(String(d.matched + d.unmatched), nowIso(), JSON.stringify(d));
}

async function channelCounts() {
  const out = {};
  // ONLY rows a real provider posted. The demo builder and the simulator write
  // through this same table deliberately, so counting everything here would make
  // every channel on the demo copy read as CONNECTED.
  // `filtered` (Q27, 05.10.2026): how many of them a rule set aside, for the Channels figures.
  for (const r of await db.prepare(`SELECT channel, COUNT(*) n, MAX(received_at) last,
                              SUM(CASE WHEN state = 'filtered' THEN 1 ELSE 0 END) f FROM inbound
                              WHERE source = 'provider' GROUP BY channel`).all()) {
    out[r.channel] = { events: Number(r.n), lastEventAt: r.last, lastSuccessAt: r.last, filtered: Number(r.f || 0) };
  }
  return out;
}

async function openTask(id) {
  return await db.prepare('SELECT * FROM tasks WHERE person_id = ? AND done_at IS NULL ORDER BY due_at ASC').get(id);
}

// THE BYTE METER (patch 214, 01.12.2026; src/meter.js): every request's reads are counted under its route group, and what is
// counted is written at most once a minute per running copy, before the request is answered (never after: a finished
// function on Vercel may be frozen).
// CRM_METER_ECHO=1 (patch 215, the byte budget test only; never on Vercel): each answer says what it read, in x-db-bytes.
const METER_ECHO = process.env.CRM_METER_ECHO === '1' && !process.env.VERCEL;
export const handle = async (req, res) => {
  await meterFlush(db);
  let at = '/'; try { at = new URL(req.url, 'http://localhost').pathname; } catch { at = '/'; }
  return withSource(sourceOf(at), () => {
    if (METER_ECHO) { const w = res.writeHead.bind(res); res.writeHead = (s, ...r) => { res.setHeader('x-db-bytes', String(Math.round(requestBytes()))); res.setHeader('x-db-calls', String(requestCalls())); return w(s, ...r); }; }
    return handleRequest(req, res);
  });
};

const handleRequest = async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  // ONE TRAILING SLASH ON AN API PATH IS THE SAME PATH (14.10.2026): /api/inbound/phone-event/ answered "not signed in"
  // because only the exact path is open before sign-in, and a provider that adds the slash was locked out. Read the
  // same way everywhere below, so the slash gets exactly the rules of the path without it: never more, never less.
  const p = /^\/api\/.+\/$/.test(url.pathname) ? url.pathname.slice(0, -1) : url.pathname;
  // HEAD ON THE STATIC PAGES (patch 198, 27.11.2026: Meta checks the data deletion URL with HEAD, and it answered 404).
  // Only the pages outside /api (the app shell, its files, /data-deletion, /healthz) answer HEAD like GET; Node sends the
  // headers and no body. Never an /api/ route: those keep their own methods and the sign-in door.
  const PAGE_READ = req.method === 'GET' || (req.method === 'HEAD' && !p.startsWith('/api/'));
  // Q84: a PAGE asked for on an older address goes to the app's own address; /api/* never moves
  // (src/apporigin.js). Before everything else, so sign-in always starts on the host it returns to.
  const moveTo = redirectTarget({ method: req.method,
    host: req.headers['x-forwarded-host'] || req.headers.host, url: req.url });
  if (moveTo) { res.writeHead(308, { location: moveTo, 'cache-control': 'no-store' }); return res.end(); }
  try {
    // ------------------------------------------------------------- the door --
    // On a shared copy every page is behind one password. This is not sign-in:
    // inside, identity is still a dropdown. See src/gate.js.
    if (PUBLIC) {
      if (req.method === 'POST' && p === '/access') {
        const raw = await rawText(req, 4096);
        const given = new URLSearchParams(raw).get('password') || '';
        if (!gate.passwordMatches(given, process.env.CRM_ACCESS_PASSWORD)) {
          // Deliberately slow, so guessing costs something.
          await new Promise((r) => setTimeout(r, 400));
          res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          return res.end(gate.LOGIN_PAGE('That password is not right.'));
        }
        const ticket = gate.mint(process.env.CRM_ACCESS_PASSWORD);
        res.writeHead(303, { location: '/', 'cache-control': 'no-store',
          'set-cookie': gate.cookieHeader(ticket, { secure: !DEV_INSECURE_COOKIE }) });
        return res.end();
      }

      if (!gate.allows(p)) {
        const ticket = gate.readCookie(req.headers.cookie);
        const check = gate.verifyTicket(ticket, process.env.CRM_ACCESS_PASSWORD);
        if (!check.ok) {
          // An API call gets JSON so the screen can react; a page gets the door.
          if (p.startsWith('/api/')) return json(res, 401, { error: 'not signed in', how: 'open / and enter the password' });
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          return res.end(gate.LOGIN_PAGE());
        }
      }
    }

    // ---------------------------------------------- the sign-in door, over the API --
    //
    // WITHOUT THIS THE LOGIN IS DECORATIVE. The screen refuses to draw the CRM
    // for somebody not signed in, but the screen is not the boundary: with
    // CRM_AUTH on and no session at all, GET /api/people answered 200 with the
    // rows in it, and /api/whoami reported the caller as "Ieva" because the route
    // fell back to the first name in the config when nobody was identified.
    //
    // Same shape as gate.allows() in src/gate.js, and deliberately so - including
    // the trap that file records: a PREFIX match on /api/inbound/ also opens
    // /api/inbound/events, which is the observability view and carries sender
    // names and message bodies. Only a path that names a REAL CHANNEL is open.
    if (AUTH_ON && p.startsWith('/api/') && !openBeforeSignIn(p) && !(await currentUser(req))) {
      // A browser TAB (a shared link, a download) goes to the screen that holds it,
      // which shows the sign-in card; code still gets the 401. src/signinfirst.js.
      const back = signInFirst(req, p);
      if (back) { res.writeHead(302, { location: back, 'cache-control': 'no-store' }); return res.end(); }
      return json(res, 401, { error: 'not signed in', how: 'Open / and sign in.' });
    }

    // ---------------------------------------------- the area gate --
    // 19.10.2026: Intake holds two halves, Academy and Training Centre, and a person may open only the halves their
    // account has (crm_user_areas, read this request). Checked on EVERY /api/ request, never only by the tiles on the
    // screen. src/areas.js says what each path needs; anything it does not name needs academy (fail closed).
    if (AUTH_ON && p.startsWith('/api/') && !openBeforeSignIn(p) && !areas.areaAllows(await currentUser(req), p)) {
      return json(res, 403, { error: 'This part of Intake is not open to your account.', area: areas.areaOfApi(p),
        how: 'Ask an admin to give you access on People and access.' });
    }

    // ---------------------------------------------- same origin only --
    // AUDIT M1 (07.10.2026). The session cookie is SameSite=Lax, which stops other SITES, but
    // every *.novikontas.org app is the same site as intake.novikontas.org. So a browser write
    // must come from this origin. Webhooks, crons and sign-in are exempt (they carry their own
    // proof), and a request with neither header is not a browser, so it holds no staff cookie.
    if (AUTH_ON && p.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)
        && !openBeforeSignIn(p) && !sameOrigin(req)) {
      return json(res, 403, { error: 'cross-origin request refused' });
    }

    // ---------------------------------------------- the production lock --
    // AUDIT H3 + M3 (07.10.2026). Demo-era routes that empty the database, swap the dataset,
    // or write simulated people, calls and messages are refused on a hosted copy with real
    // sign-in. An admin mis-click, or a script riding an admin's browser, could otherwise
    // wipe every applicant in one request. Laptops, tests and the CRM_PUBLIC demo keep them.
    if (PRODUCTION_LOCK && req.method === 'POST' && isDemoWrite(p)) {
      return json(res, 410, { error: 'switched off on the live copy',
        how: 'demo, simulation and reset routes only run on a laptop or the shared demo copy' });
    }

    if (PAGE_READ && p === '/healthz') {
      // Alive, and nothing else (security review 07.10.2026, L4): it is open before sign-in, and it used
      // to tell anybody how many people the CRM holds. The count is on /api/console/state, signed in.
      return json(res, 200, { ok: true });
    }

    // ------------------------------------------------------------- sign-in --
    //
    // Three routes and nothing else. No registration, no password reset by email,
    // no "remember me": an account is created by scripts/manage_users.mjs, by
    // somebody with access to the server.

    if (req.method === 'GET' && p === '/api/auth/me') {
      const me = await currentUser(req);
      const g = google.googleConfigured(process.env);
      return json(res, 200, {
        auth: AUTH_ON,
        // areas: which halves this account may open (19.10.2026). Sign-in off (a laptop): both, as everything is open.
        user: me ? { name: me.name, email: me.email, role: me.role, areas: me.areas || [] } : null,
        areas: me ? me.areas || [] : AUTH_ON ? [] : [...areas.AREAS],
        // Whether the BUTTON should exist at all. A button in front of a flow
        // that is not configured fails on Google's own error page, before any
        // code here runs, so nothing on our side could ever explain it.
        google: AUTH_ON && g.ok,
        googleMissing: g.ok ? [] : g.missing,      // NAMES only, never values
        googleDomain: google.HOSTED_DOMAIN,
        // The panel prints this rather than assuming. With sign-in off, "admin"
        // is a name in a dropdown and the screen has to say so.
        identityIsProved: AUTH_ON,
        honesty: !AUTH_ON
          ? 'Sign-in is OFF on this copy. Who you are is a setting, not a check. Set CRM_AUTH=1 and CRM_SESSION_SECRET to turn it on.'
          : me
          ? 'You are signed in. Who you are is proved by a signed session cookie, and the role is re-read from the database on every request.'
          : 'Sign-in is on. Nobody is signed in on this browser.',
      });
    }

    // GOOGLE SIGN-IN ONLY (Aigars, 28.09.2026). A password is no longer a way in: this
    // route refuses every request, right or wrong, and never sets a cookie. The accounts
    // in crm_users and their roles are unchanged; Google proves who somebody is and
    // crm_users still decides what they may do.
    // THE META REVIEWER LINK, OPENED (27.11.2026, src/reviewlink.js). The page posts the token from the link's #fragment
    // (never in an address we log). Right token of a link that is on: a signed cookie that opens only the review Inbox.
    // Wrong, expired or switched off: 401; too many failed tries: 429. Logged either way.
    if (req.method === 'POST' && p === '/api/auth/review-link') {
      if (!process.env.CRM_SESSION_SECRET) return json(res, 503, { error: 'sign-in is not set up on this copy' });
      const b = await body(req, 1024);
      const r = await rvlink.openWithToken(db, b.token);
      if (!r.ok) return json(res, r.status, { error: r.error });
      const maxAge = (Date.parse(r.expiresAt) - Date.now()) / 1000;
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
        'set-cookie': rvlink.cookieHeader(rvlink.signCookie(r.linkId, r.expiresAt, process.env.CRM_SESSION_SECRET), maxAge, { secure: !DEV_INSECURE_COOKIE }) });
      return res.end(JSON.stringify({ ok: true, expiresAt: r.expiresAt }));
    }

    if (req.method === 'POST' && p === '/api/auth/login') {
      return json(res, 410, { error: 'Password sign-in is switched off. Use Continue with Google.' });
    }

    // GET /api/auth/google/start - begin the authorization code flow.
    //
    // Mints a state and a nonce into a short-lived signed cookie. Both come back
    // in the callback and both are checked there: state proves the callback
    // belongs to a flow THIS browser started, nonce ties the ID token to it.
    if (req.method === 'GET' && p === '/api/auth/google/start') {
      if (!AUTH_ON) return json(res, 400, { error: 'Sign-in is not switched on for this copy.' });
      const cfg = google.googleConfigured(process.env);
      if (!cfg.ok) {
        // NAMES only. Never a value, and never a pretence that it works.
        return json(res, 503, { error: 'google_not_configured',
          message: 'Google sign-in is not configured on this copy.',
          missing: cfg.missing });
      }
      const state = crypto.randomBytes(24).toString('base64url');
      const nonce = crypto.randomBytes(24).toString('base64url');
      const flow = signFlow({ state, nonce, exp: Date.now() + FLOW_MINUTES * 60 * 1000 },
        process.env.CRM_SESSION_SECRET);

      const to = new URL(google.GOOGLE_AUTH_URL);
      to.searchParams.set('client_id', process.env.GOOGLE_CLIENT_ID);
      to.searchParams.set('redirect_uri', process.env.GOOGLE_REDIRECT_URI);
      to.searchParams.set('response_type', 'code');
      to.searchParams.set('scope', 'openid email profile');
      to.searchParams.set('state', state);
      to.searchParams.set('nonce', nonce);
      // A HINT only: it filters the account chooser to the Workspace. A user can
      // edit it out of the URL. The check that matters is hd on the VERIFIED
      // token, in the callback below.
      to.searchParams.set('hd', google.HOSTED_DOMAIN);
      to.searchParams.set('prompt', 'select_account');

      res.writeHead(302, { location: to.toString(), 'cache-control': 'no-store',
        'set-cookie': flowCookie(flow, FLOW_MINUTES) });
      return res.end();
    }

    // GET /api/auth/gmail/connect?invite=... - Gmail option B, opened by whoever holds edu@'s
    // password. The invite is signed by an admin's /api/admin/gmail/link and expires; it is the
    // only thing that opens this door, and the callback still keeps ONLY edu@.
    // GET /api/auth/tcmail/connect?t=... - the one-time link for training@ (patch 169). The token is the only proof: a random 32 bytes,
    // kept only as its SHA-256, 48 hours, one successful connect. A bad, used or expired token gets one sentence and nothing else.
    if (req.method === 'GET' && p === '/api/auth/tcmail/connect') {
      const inv = await tcMailCheck(db, url.searchParams.get('t'));
      if (!inv) return gmailPage(res, 403, false, 'This link has expired or is not valid. Ask for a new one.');
      if (!process.env.CRM_SESSION_SECRET || !process.env.GOOGLE_REDIRECT_URI) return gmailPage(res, 503, false, 'Gmail cannot be connected on this copy yet.');
      const state = crypto.randomBytes(24).toString('base64url');
      const flow = signFlow({ state, purpose: 'tcmail-invite', h: inv.hash, exp: Date.now() + FLOW_MINUTES * 60 * 1000 }, process.env.CRM_SESSION_SECRET);
      const to = staffMail.consentUrl({ env: process.env, state, redirectUri: process.env.GOOGLE_REDIRECT_URI, email: TC_MAILBOX });
      if (!to) return gmailPage(res, 503, false, 'Gmail cannot be connected on this copy yet.');
      res.writeHead(302, { location: to, 'cache-control': 'no-store', 'set-cookie': flowCookie(flow, FLOW_MINUTES) });
      return res.end();
    }
    if (req.method === 'GET' && p === '/api/auth/gmail/connect') {
      const invite = readFlow(url.searchParams.get('invite'), process.env.CRM_SESSION_SECRET);
      if (!invite || invite.purpose !== 'gmail-invite') {
        return gmailPage(res, 403, false, 'This link has expired or is not valid. Ask for a new one.');
      }
      const state = crypto.randomBytes(24).toString('base64url');
      const flow = signFlow({ state, purpose: 'gmail', exp: Date.now() + FLOW_MINUTES * 60 * 1000 },
        process.env.CRM_SESSION_SECRET);
      const to = gmailB.consentUrl({ env: process.env, state, redirectUri: process.env.GOOGLE_REDIRECT_URI });
      if (!to || !process.env.GOOGLE_REDIRECT_URI) return gmailPage(res, 503, false, 'Gmail cannot be connected on this copy yet.');
      res.writeHead(302, { location: to, 'cache-control': 'no-store', 'set-cookie': flowCookie(flow, FLOW_MINUTES) });
      return res.end();
    }

    // GET /api/auth/google/callback - finish it.
    //
    // Every refusal sends the SAME sentence to the same place. The reason is
    // recorded as a bounded code so an administrator can tell them apart; the
    // person refused learns only that they are not authorised.
    if (req.method === 'GET' && p === '/api/auth/google/callback') {
      const refuse = () => {
        res.writeHead(303, { location: '/?error=not_authorised', 'cache-control': 'no-store',
          'set-cookie': flowCookie('', 0) });
        return res.end();
      };
      // Gmail option B rides this same registered address. It is decided by the signed flow cookie
      // that /api/auth/gmail/connect set, before anything about staff sign-in, because the person
      // connecting edu@ needs no Intake account.
      {
        const gf = readFlow(auth.readCookie(req.headers.cookie, FLOW_COOKIE), process.env.CRM_SESSION_SECRET);
        const gs = url.searchParams.get('state');
        if (gf && gf.purpose === 'gmail' && gs && gs === gf.state) return finishGmail(req, res, url, url.searchParams.get('code'));
        if (gf && gf.purpose === 'notify' && gs && gs === gf.state) return finishNotify(req, res, url, url.searchParams.get('code'));
        if (gf && gf.purpose === 'tcgoogle' && gs && gs === gf.state) return finishTcGoogle(req, res, url, url.searchParams.get('code'), gf);
        if (gf && gf.purpose === 'staffmail' && gs && gs === gf.state) return finishStaffMail(req, res, url, url.searchParams.get('code'), gf);
        if (gf && gf.purpose === 'tcmail' && gs && gs === gf.state) return finishTcMail(req, res, url, url.searchParams.get('code'), gf);
        if (gf && gf.purpose === 'tcmail-invite' && gs && gs === gf.state) return finishTcMailInvite(req, res, url, url.searchParams.get('code'), gf);
        if (gf && gf.purpose === 'sheetpull' && gs && gs === gf.state) return finishSheetPull(req, res, url, url.searchParams.get('code'), gf);
      }
      if (!AUTH_ON) return json(res, 400, { error: 'Sign-in is not switched on for this copy.' });
      const cfg = google.googleConfigured(process.env);
      if (!cfg.ok) return json(res, 503, { error: 'google_not_configured', missing: cfg.missing });

      const flow = readFlow(auth.readCookie(req.headers.cookie, FLOW_COOKIE),
        process.env.CRM_SESSION_SECRET);
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      if (flow && flow.purpose === 'sheet' && state && state === flow.state) {
        return finishSheet(req, res, url, flow, code);
      }
      if (!flow || !state || state !== flow.state || !code) {
        await logAttempt(null, 'google', google.REASON.TOKEN);
        return refuse();
      }

      let tokens;
      try {
        const body = new URLSearchParams({
          code,
          client_id: process.env.GOOGLE_CLIENT_ID,
          client_secret: process.env.GOOGLE_CLIENT_SECRET,
          redirect_uri: process.env.GOOGLE_REDIRECT_URI,
          grant_type: 'authorization_code',
        });
        const r = await fetch(google.tokenUrl(), { method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
        // The body is deliberately NOT read on failure: it can echo the request,
        // and the request carries the client secret.
        if (!r.ok) throw new Error('token endpoint ' + r.status);
        tokens = await r.json();
      } catch {
        await logAttempt(null, 'google', google.REASON.TOKEN);
        return refuse();
      }

      const verified = await google.verifyIdToken(tokens.id_token, {
        clientId: process.env.GOOGLE_CLIENT_ID,
        nonce: flow.nonce,
        hostedDomain: google.HOSTED_DOMAIN,
        jwks: await google.getGoogleJwks(),
      });
      if (!verified.ok) {
        await logAttempt(null, 'google', google.VERIFIER_REASON[verified.reason] || google.REASON.TOKEN);
        return refuse();
      }

      // Normalised the same way every other path normalises it, so a case
      // variant resolves to the one existing account rather than missing it.
      const email = auth.canonicalEmail(verified.email);
      const row = await db.prepare(`SELECT id, email, display_name, role, active, session_version
                              FROM crm_users WHERE email = ?`).get(email);

      // THE ALLOWLIST. A verified company identity is not sufficient by itself.
      const decision = google.decideAccountAccess(row);
      if (!decision.ok) {
        await logAttempt(email, 'google', decision.reason);
        return refuse();
      }
      if (!auth.ROLES.includes(row.role)) {
        await logAttempt(email, 'google', google.REASON.INACTIVE);
        return refuse();
      }

      const token = auth.issueSession({
        id: row.id, email: row.email, name: row.display_name, role: row.role,
        sessionVersion: Number(row.session_version ?? 0),
        authMethod: 'google',          // read from crm_users, never from Google
        authAt: Date.now(),
      }, process.env.CRM_SESSION_SECRET);

      await db.prepare('UPDATE crm_users SET last_login_at = ? WHERE id = ?').run(nowIso(), row.id);
      await logAttempt(email, 'google', 'success_google');
      // A sign-in by any route clears the password throttle for that address.
      LOGIN_TRIES.delete(email);

      res.writeHead(303, { location: '/?auth=google', 'cache-control': 'no-store',
        'set-cookie': [auth.cookieHeader(token, { secure: !DEV_INSECURE_COOKIE }),
          flowCookie('', 0)] });
      return res.end();
    }

    if (req.method === 'POST' && p === '/api/auth/logout') {
      // Signing out ENDS the session, not only this browser's copy of it (security review 07.10.2026,
      // L7): a copied cookie kept working until it expired. session_version is the lever disabling an
      // account already pulls, so every session of this account ends - on the shared Admissions
      // account that includes the other person's.
      const me = await currentUser(req);
      if (me && me.id) await db.prepare('UPDATE crm_users SET session_version = session_version + 1 WHERE id = ?').run(me.id);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'set-cookie': [auth.clearCookie({ secure: !DEV_INSECURE_COOKIE }), rvlink.clearCookie({ secure: !DEV_INSECURE_COOKIE })] });
      return res.end(JSON.stringify({ ok: true }));
    }

    // THE META REVIEWER LINK, ADMIN SIDE (27.11.2026, src/reviewlink.js). Admins only. GET: is it on, until when, how often
    // used, the latest log (never the token). POST {action:'create', days} makes a new link (the old one goes off) and
    // returns the token ONCE; POST {action:'off'} switches it off.
    if (p === '/api/admin/review-link' && (req.method === 'GET' || req.method === 'POST')) {
      const me = await adminOf(req);
      if (!me) return refuseNotAdmin(res);
      if (req.method === 'GET') return json(res, 200, { ok: true, ...(await rvlink.status(db)) });
      const b = await body(req, 1024);
      const by = await actorOf(req, b);
      if (b.action === 'create') {
        const r = await rvlink.createLink(db, { by, days: b.days });
        return r.error ? json(res, 400, r) : json(res, 200, { ok: true, token: r.token, expiresAt: r.expiresAt, days: r.days });
      }
      if (b.action === 'off') { const r = await rvlink.switchOff(db, { by }); return r.error ? json(res, 400, r) : json(res, 200, r); }
      return json(res, 400, { error: 'action is create or off' });
    }

    // ------------------------------------------------ People and access (19.10.2026) --
    // Admins tick which halves of Intake each account opens: Academy, Training Centre. Every change is written to
    // crm_user_area_log with who and when. The role is checked here; the area gate lets it through for either half.
    if (p === '/api/admin/access' && (req.method === 'GET' || req.method === 'POST')) {
      const me = await adminOf(req);
      if (!me) return json(res, 403, { error: 'People and access is for admins only.' });
      if (req.method === 'GET') return json(res, 200, await areas.accessList(db));
      const b = await body(req, 4096);
      const user = await db.prepare('SELECT id FROM crm_users WHERE id = ?').get(String(b.userId || ''));
      if (!user) return json(res, 404, { error: 'There is no such account.' });
      if (!areas.AREAS.includes(b.area)) return json(res, 400, { error: 'Unknown area.' });
      const r = await areas.setArea(db, { userId: user.id, area: b.area, on: b.on === true, by: me.name || me.email || 'admin' });
      return json(res, 200, { ok: true, changed: r.changed, ...(await areas.accessList(db)) });
    }

    // ------------------------------------------------------------ Newsletters (27.11.2026) --
    // Only the people in config newsletterUsers, by the signed session's name. GET only: the audience on example rows
    // (src/newsletter.js) until the N3 data is connected. There is NO send route; the send is wired last.
    if (p === '/api/admin/newsletter/audience') {
      if (!mayOpenNewsletter(await viewerOf(req, url), NEWSLETTER_USERS)) return json(res, 403, { error: 'Newsletters is open only to its owner.' });
      if (req.method !== 'GET') return json(res, 405, { error: 'Read only.' });
      const pick = {};
      for (const k of ['who', 'course', 'last', 'expires', 'country', 'language']) {
        const v = url.searchParams.get(k);
        if (v !== null) pick[k] = v ? v.split(',').slice(0, 20) : [];
      }
      const all = url.searchParams.get('all') === '1';
      return json(res, 200, newsletterAudience(Object.keys(pick).length ? pick : undefined, { first: all ? 1000 : 5 }));
    }

    // ------------------------------------------- the N3 phone directory (06.11.2026) --
    // Admins only. GET says how many numbers, when and by whom; POST replaces the whole directory. There is no route
    // that reads a name or a number out (src/n3dir.js): the directory only answers "Known in N3" for one caller.
    if (p === '/api/admin/n3-directory' && (req.method === 'GET' || req.method === 'POST')) {
      const me = await adminOf(req);
      if (!me) return json(res, 403, { error: 'The N3 phone directory is for admins only.' });
      if (req.method === 'GET') return json(res, 200, await n3Status(db));
      const b = await body(req, 4 * 1024 * 1024);
      try {
        const r = await replaceN3Directory(db, b.rows, { by: me.name || me.email || 'admin' });
        return json(res, 200, { ok: true, ...r, status: await n3Status(db) });
      } catch (e) { return json(res, 400, { error: e.message }); }
    }

    // ------------------------------------------- name corrections (patch 220) --
    // Admins only. POST { phoneName, shown }: the name Intake shows for a name the phone system sends ('' = no correction).
    if (p === '/api/admin/phone-names' && req.method === 'POST') {
      const me = await adminOf(req);
      if (!me) return json(res, 403, { error: 'Name corrections are for admins only.' });
      const b = await body(req, 16 * 1024);
      try {
        const r = await phoneExt.setName(db, { phoneName: b.phoneName, shown: b.shown, by: me.name || me.email || 'admin' });
        return json(res, 200, { ok: true, changed: r.changed, names: await phoneExt.listNames(db) });
      } catch (e) { return json(res, 400, { error: e.message }); }
    }

    // ------------------------------------------- the Training Centre follow-up pass (HIS PICK 17.12.2026) --
    // Admins only. GET: the plan, read only (which open Intake follow-ups close, which become "Answer them", and the plan's hash).
    // POST { hash }: writes exactly that plan after copying the touched task rows into tc_task_backups (src/tcmailauto.js).
    if (p === '/api/admin/tc-followups' && (req.method === 'GET' || req.method === 'POST')) {
      const me = await adminOf(req);
      if (!me) return json(res, 403, { error: 'The follow-up pass is for admins only.' });
      if (req.method === 'GET') return json(res, 200, await tcMailAuto.reconcilePlan(db));
      const b = await body(req, 4 * 1024);
      try { return json(res, 200, { ok: true, ...(await tcMailAuto.reconcileApply(db, { hash: b.hash, by: me.name || me.email || 'admin' })) }); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }

    // ------------------------------------------- phone extensions -> people (patch 184) --
    // Admins only. GET: every extension TeleGroup has sent (line name, calls, who answers it, its history) and the colleagues'
    // names to pick from. POST { extension, person }: who answers it ('' = several people / not known: the line name shows).
    if (p === '/api/admin/phone-extensions' && (req.method === 'GET' || req.method === 'POST')) {
      const me = await adminOf(req);
      if (!me) return json(res, 403, { error: 'Phone extensions are for admins only.' });
      const names = async () => (await db.prepare("SELECT display_name FROM crm_users WHERE active = 1 AND display_name IS NOT NULL AND display_name <> '' ORDER BY display_name").all()).map((r) => r.display_name);
      if (req.method === 'GET') return json(res, 200, { extensions: await phoneExt.listExtensions(db), people: await names(), names: await phoneExt.listNames(db) });
      const b = await body(req, 16 * 1024);
      try {
        const r = await phoneExt.setExtension(db, { extension: b.extension, person: b.person, by: me.name || me.email || 'admin' });
        return json(res, 200, { ok: true, changed: r.changed, extensions: await phoneExt.listExtensions(db), people: await names() });
      } catch (e) { return json(res, 400, { error: e.message }); }
    }

    // ------------------------------------------------------- admin: channels --
    //
    // Admin only, every route, checked on the server. What is shown is the NAME
    // of each setting and whether it is present. A value is never read out, and
    // assertNoSecretValues re-checks the whole payload before it is sent.

    // THE FIRST LOOK AT A REAL SIS REPLY (29.09.2026): admins only, read-only, one GET to the SIS through
    // lib/sis.js. Answers the SHAPE (field names, fill counts, status counts) and never a person, a date
    // value or the token. It exists because production secrets never leave Vercel.
    // RITVARS' LIVE CALL TEST (30.09.2026): is a call in the TeleGroup list while it rings? Admins only,
    // read-only, one GET through lib/pbx.js for the last 2 minutes; never the token (lib/pbx.js pbxLive).
    if (req.method === 'GET' && p === '/api/admin/pbx/live') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      return json(res, 200, await pbxLive());
    }

    // THE CALL POP-UP (Q6, 04.10.2026). Every signed-in user, not only admins: whoever answers
    // the phone. The open app asks every few seconds for call events newer than the last it saw.
    // It reads OUR call_events, never TeleGroup, and never gets the caller's number (src/callpop.js).
    if (req.method === 'GET' && p === '/api/calls/events') {
      const viewer = await viewerOf(req, url);
      // patch 211 (01.12.2026, egress): every open screen asks every 3 s, so a quiet tick reads only what it must. The
      // colleagues' names are read only when there is an event to show (callFeed asks), and the phone switch is kept
      // for up to a minute per running copy (switching the phone channel off reaches every screen within a minute).
      const users = AUTH_ON
        ? async () => (await db.prepare('SELECT display_name FROM crm_users WHERE active = 1').all()).map((u) => u.display_name).filter(Boolean)
        : USER_NAMES;
      const after = url.searchParams.has('after') ? url.searchParams.get('after') : null;
      // Can a call arrive at all? The phone channel switched on, and a source: the push secret, or
      // the TeleGroup pull's token. Without one the app asks every 5 minutes, not every 3 seconds.
      const enabled = (await phoneModeKept()) !== 'off'
        && Boolean(process.env[PHONE_EVENT_SECRET_ENV] || process.env.PBX_API_TOKEN);
      return json(res, 200, { enabled, ...(await callpop.callFeed(db, { after, viewer, viewerUser: await currentUser(req), users })) });
    }

    // WEB PUSH (Q6, 04.10.2026): the browser subscribes once; the service worker asks /api/calls/latest
    // after each knock. Every signed-in colleague; the public key only, never the private one.
    if (req.method === 'GET' && p === '/api/push/key') {
      return json(res, 200, { publicKey: webpush.pushConfigured() ? process.env.VAPID_PUBLIC_KEY : null });
    }
    if (req.method === 'POST' && (p === '/api/push/subscribe' || p === '/api/push/unsubscribe')) {
      const b = await body(req);
      try {
        if (p.endsWith('/unsubscribe')) return json(res, 200, await webpush.unsubscribe(db, b.endpoint));
        return json(res, 200, await webpush.subscribe(db, { endpoint: b.endpoint, userName: await viewerOf(req, url) }));
      } catch (err) { return json(res, 400, { error: err.message }); }
    }
    if (req.method === 'GET' && p === '/api/calls/latest') {
      const viewer = await viewerOf(req, url);
      const users = AUTH_ON
        ? (await db.prepare('SELECT display_name FROM crm_users WHERE active = 1').all()).map((u) => u.display_name).filter(Boolean)
        : USER_NAMES;
      return json(res, 200, { note: await callpop.latestNote(db, { viewer, viewerUser: await currentUser(req), users }) });
    }
    // TELEPHONE CALLS (20.11.2026, src/callmetrics.js): the five figures, their per-day series and the calls behind them.
    // Signed in like every route here; read only; never a caller's number.
    // THE PHONE WATCH (his pick 17.12.2026, src/phonewatch.js): pushed events silent for 2 working hours, and the pull's
    // own down state. Signed in, read only, two small reads; never a number or an error with a token.
    if (req.method === 'GET' && p === '/api/calls/watch') {
      // SHARED NUMBERS (21.12.2026, src/sharednumbers.js): the daily self-check's result, for admins only (it shows numbers)
      const me = await currentUser(req);
      const admin = me ? me.role === 'admin' : isAdmin(await viewerOf(req, url));
      return json(res, 200, { ...(await phoneWatch(db)), ...(admin ? { shared: await sharedNumbersState(db) } : {}) });
    }
    if (req.method === 'GET' && p === '/api/calls/metrics') {
      return json(res, 200, await callMetrics(db, { menu: Object.values(INTAKE_CONFIG.phoneMenu || {}), statsFrom: INTAKE_CONFIG.callStatsFrom || null }));
    }
    // CALLS AND EMAILS, WHO ANSWERED (his pick 6A, 07.12.2026; src/contactstats.js): one definition, two doors. /api/calls/stats is
    // Academy (the area gate), /api/tc/contact-stats is Training Centre (the area gate: no TC area, no TC figures). Read only.
    if (req.method === 'GET' && (p === '/api/calls/stats' || p === '/api/tc/contact-stats')) {
      try {
        return json(res, 200, await contactStats(db, { side: p === '/api/calls/stats' ? 'academy' : 'tc', kind: url.searchParams.get('kind') || 'calls',
          from: url.searchParams.get('from'), to: url.searchParams.get('to'), cfg: INTAKE_CONFIG }));
      } catch (err) { return json(res, 400, { error: err.message }); }
    }

    // THE PHONE SYSTEM PUSHES CALL EVENTS HERE (Q6, 04.10.2026; TeleGroup's format 23.11.2026).
    // The secret in ?token= (or the older x-crm-secret header), compared in constant time, AND TeleGroup's one source
    // address; a missing secret refuses everything (phoneEventGate). The token is never logged: the 500 line below
    // writes the path only. The phone channel's mode decides whether it is accepted at all, as for every channel.
    // TeleGroup wants its answer in under 1 s and never re-sends: the event is stored, then answered, and the rest
    // (the browser knock, the call itself) runs on the platform's waitUntil. src/phoneevent.js is the adapter.
    if (req.method === 'POST' && p === '/api/inbound/phone-event') {
      const gate = phoneEventGate(req, url);
      if (!gate.ok) return json(res, gate.status, phoneRefused(gate.status, gate.error, gate.missing ? { missing: gate.missing } : {}));
      // every refusal is one console line with its status and reason (17.12.2026, phoneRefused); never the token, a number or a name
      const refused = (status, error) => phoneRefused(status, error);
      const mode = await channelMode(db, 'phone');
      if (mode === 'off') { refused(409, 'the phone channel is off'); return json(res, 409, { error: 'the phone channel is off' }); }
      let raw;
      try { raw = JSON.parse(await rawText(req, 16384) || '{}'); } catch { refused(400, 'the body is not JSON'); return json(res, 400, { error: 'the body is not JSON' }); }
      const ctx = globalThis[Symbol.for('@vercel/request-context')];
      const waitUntil = ctx && typeof ctx.get === 'function' && ctx.get() && ctx.get().waitUntil;
      const later = typeof waitUntil === 'function' ? (promise) => waitUntil(promise) : null;
      try { return json(res, 200, await receivePhoneEvent(db, raw, { mode, later })); } catch (err) {
        if (err instanceof BadInbound) { refused(400, err.message); return json(res, 400, { error: err.message }); }
        refused(500, 'the event could not be stored');
        throw err;
      }
    }
    // THE OFFICE PC RELAY (HIS PICK 17.12.2026, src/sync.js relayCalls): a scheduled task on a PC in Latvia reads the phone
    // system's call list (Vercel cannot reach it since 13.11) and posts the calls here. Its own secret as a bearer token,
    // compared in constant time; no secret configured = everything refused. GET says where to start; POST stores a piece.
    // Never logs a number, a name or the secret.
    // The token handout (HIS PICK 18.12.2026): the same gate, POST only, at most one answer per 10 minutes, never cached,
    // never logged; the log line and the sync_state row keep only the time.
    if (p === '/api/inbound/pbx-relay/token') {
      const gate = authoriseRelay(req.headers.authorization);
      if (!gate.ok) return json(res, gate.status, { error: gate.error });
      if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
      const t = await relayTokenHandout(db);
      if (!t.ok) return json(res, t.status, { error: t.error });
      console.log(JSON.stringify({ pbx_relay_token: 'handed out', at: t.at }));
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ token: t.token }));
    }
    if (p === '/api/inbound/pbx-relay') {
      const gate = authoriseRelay(req.headers.authorization);
      if (!gate.ok) return json(res, gate.status, { error: gate.error });
      if (req.method === 'GET') return json(res, 200, { ok: true, ...(await relayStart(db)) });
      if (req.method !== 'POST') return json(res, 405, { error: 'GET or POST' });
      let b;
      try { b = JSON.parse(await rawText(req, 4 * 1024 * 1024) || '{}'); } catch { return json(res, 400, { error: 'the body is not JSON' }); }
      const r = await relayCalls(db, { calls: b.calls, from: b.from, to: b.to });
      if (!r.ok) return json(res, r.status || 400, { error: r.error });
      console.log(JSON.stringify({ pbx_relay: true, from: r.from, to: r.to, fetched: r.fetched, kept: r.kept, logged: r.logged }));
      return json(res, 200, r);
    }
    // THE TRAINING CENTRE WHATSAPP, FORWARDED BY TELEGROUP (23.11.2026, patch 165, src/tcwhatsapp.js): ?token= with its OWN secret
    // (WHATSAPP_FORWARD_SECRET) AND TeleGroup's address, the gate first. Training Centre business: never the Academy Inbox.
    if (req.method === 'POST' && p === '/api/inbound/whatsapp-tc') {
      const gate = whatsappForwardGate(req, url);
      if (!gate.ok) return json(res, gate.status, { error: gate.error, ...(gate.missing ? { missing: gate.missing } : {}) });
      let raw;
      try { raw = JSON.parse(await rawText(req, 3 * 1024 * 1024) || '{}'); } catch { return json(res, 400, { error: 'the body is not JSON' }); }
      try { return json(res, 200, await receiveTcWhatsApp(db, raw)); } catch (err) {
        if (err instanceof BadInbound) return json(res, 400, { error: err.message });
        throw err;
      }
    }

    if (req.method === 'GET' && p === '/api/admin/sis/first-look') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      try { return json(res, 200, { ok: true, ...(await firstLook()) }); } catch (err) {
        return json(res, 200, { ok: false, status: err && err.status || null,
          error: redactSis(err && err.message ? err.message : 'the SIS call failed', process.env.SIS_API_TOKEN) });
      }
    }

    // PHONE EVENTS SET ASIDE TODAY (17.12.2026, src/phoneevent.js countIgnored): admins only, read only. Reasons, queues and
    // TeleGroup's event words with their counts; never a number, a name or the token.
    if (p === '/api/admin/phone-events/ignored') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
      const row = await db.prepare("SELECT value, ran_at, detail FROM sync_state WHERE name = 'phone_event_ignored'").get();
      let d = {};
      try { d = row ? JSON.parse(row.detail || '{}') : {}; } catch { d = {}; }
      const last = await db.prepare("SELECT MAX(received_at) AS t FROM call_events WHERE source = 'provider'").get();
      return json(res, 200, { day: row ? row.value : null, last: row ? row.ran_at : null, counts: d.counts || {}, lastStored: (last && last.t) || null });
    }
    // THE SIS KNOWLEDGE FEED, LOOKED AT (Agent step 1, 17.12.2026): one read-only GET to the SIS with the token, answered
    // as counts, topics, sources, languages and the version, plus what Intake holds now. Never a title, a text or the token.
    if (p === '/api/admin/sis/knowledge-look') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
      let held = null;
      try { held = await knowledgeHeld(db); } catch { held = null; }
      try { return json(res, 200, { ok: true, ...(await knowledgeLook()), held }); } catch (err) {
        return json(res, 200, { ok: false, status: err && err.status || null, held,
          error: redactSis(err && err.message ? err.message : 'the SIS call failed', process.env.SIS_API_TOKEN) });
      }
    }

    // THE SIS, ON DEMAND (01.10.2026). The same syncSis the 05:00 UTC cron runs, for an admin who
    // wants a run now (Vercel's plan allows only a daily schedule). Answers counts, never a person.
    // {"full": true} (his word 17.12.2026 "Release + fill"): ONE read of every applicant with no bookmark, so every stored row
    // gets its document checklist, then the first SIS knowledge sync. Idempotent: a second press stores nothing new. The
    // bookmark after it is the newest changedAt read, exactly as a normal run leaves it.
    if (req.method === 'POST' && p === '/api/admin/sis/sync') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      const b = await body(req).catch(() => ({}));
      if (b && b.full === true) {
        try {
          const run = await syncSis(db, { full: true });
          let knowledge;
          try { knowledge = await syncKnowledge(db); } catch (err) {
            knowledge = { ok: false, error: redactSis(err && err.message ? err.message : 'knowledge sync failed', process.env.SIS_API_TOKEN) };
          }
          return json(res, 200, { ...run, knowledge });
        } catch (err) {
          return json(res, 200, { ok: false, ran: true, channel: 'sis', status: err && err.status || null,
            error: redactSis(err && err.message ? err.message : 'the SIS run failed', process.env.SIS_API_TOKEN) });
        }
      }
      try { return json(res, 200, await syncSis(db)); } catch (err) {
        return json(res, 200, { ok: false, ran: true, channel: 'sis', status: err && err.status || null,
          error: redactSis(err && err.message ? err.message : 'the SIS run failed', process.env.SIS_API_TOKEN) });
      }
    }
    // THE ONE-OFF RE-DATE (Ritvars, 06.10.2026): the people the SIS pull made Admitted on the day it ran
    // get their real SIS admission date (src/sisdates.js). Admins only. GET is the DRY RUN and writes
    // nothing; POST writes only with {"apply": true}. Both answer counts by year, never a person.
    // ?day=YYYY-MM-DD (repeatable) or {"days": [...]} names the pull days; 2026-10-06 when not given.
    if (p === '/api/admin/sis/redate' && (req.method === 'GET' || req.method === 'POST')) {
      const me = await adminOf(req);
      if (!me) return refuseNotAdmin(res);
      const b = req.method === 'POST' ? await body(req) : {};
      const days = Array.isArray(b.days) ? b.days : url.searchParams.getAll('day');
      const r = await redateSisAdmissions(db, { apply: req.method === 'POST' && b.apply === true,
        by: me.name || me.email || 'admin', days: days.length ? days : undefined });
      return json(res, r.ok ? 200 : 400, r);
    }
    // The live check against the real SIS: pages, since, refusals, web stats (src/sischeck.js).
    if (req.method === 'GET' && p === '/api/admin/sis/check') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      try { return json(res, 200, await sisLiveCheck({ db })); } catch (err) {
        return json(res, 200, { ok: false, error: redactSis(err && err.message ? err.message : 'the check failed', process.env.SIS_API_TOKEN) });
      }
    }
    // apply.novikontas.org visits for the Reports screen (popup A, 01.10.2026). Counts only,
    // so any signed-in user may read them. Built nightly and ending with yesterday, so a copy is kept
    // for 15 minutes per range: well inside the SIS limit of 60 calls a minute.
    if (req.method === 'GET' && p === '/api/web-stats') {
      const range = url.searchParams.get('range') || '30d';
      if (!WEB_RANGES.includes(range)) return json(res, 400, { error: 'range must be one of ' + WEB_RANGES.join(', ') });
      const hit = WEB_STATS_CACHE.get(range);
      if (hit && Date.now() - hit.at < 15 * 60 * 1000) return json(res, 200, { ok: true, cached: true, ...hit.data });
      try {
        const data = await fetchWebStats({ range });
        WEB_STATS_CACHE.set(range, { at: Date.now(), data });
        return json(res, 200, { ok: true, ...data });
      } catch (err) {
        return json(res, 200, { ok: false, status: err && err.status || null,
          error: redactSis(err && err.message ? err.message : 'the SIS call failed', process.env.SIS_API_TOKEN) });
      }
    }

    // Applications in Reports (popup A, 01.10.2026): the SIS funnel by registration week, from the
    // rows already stored here. Counts only and SELECTs only: it never calls the SIS, never runs a
    // sync and never writes, so any signed-in user may read it, like the web stats beside it.
    if (req.method === 'GET' && p === '/api/applications') {
      return json(res, 200, await applicationFunnel(db));
    }

    if (p === '/api/admin/channels' || p.startsWith('/api/admin/channels/')) {
      const me = await adminOf(req);
      if (!me) return refuseNotAdmin(res);
      const parts = p.split('/').filter(Boolean);           // api admin channels [id] [action]
      const id = parts[3] || null;
      const action = parts[4] || null;

      if (req.method === 'GET' && !id) {
        const payload = {
          identityIsProved: AUTH_ON,
          honesty: AUTH_ON
            ? 'Admin is a role read from the database on every request.'
            : 'Sign-in is OFF on this copy, so "admin" here is a name selected in a dropdown, not a proved identity.',
          states: channeladmin.STATES,
          statesMean: {
            'NOT CONFIGURED': 'a setting it needs is missing',
            'CONFIGURED': 'the settings exist, and nothing has yet proved the path works',
            'CONNECTED': 'the provider itself has reached us',
            'ERROR': 'it was checked and the check failed',
          },
          onOffIsSeparate: 'Whether a channel is switched ON is a different question from whether it works. Everything is OFF until an admin turns it on.',
          channels: channeladmin.allStatuses({
            env: process.env, checks: await latestChecks(), handshakes: await handshakeRows(),
            countsByChannel: await channelCounts() }).concat(integrationStatuses()),
          runs: await syncRuns(),
          // notifications to Admissions (his pick 07.12.2026, src/notify.js): how many wait in the outbox and why. Read only.
          notify: await outboxStatus(db),
          // Q27 (05.10.2026): the pull times and the SIS chain for the Channels figures. Data only.
          schedule: CHANNELS.schedule || null,
          filtersAll: CHANNELS.filtersAll || [],
          sis: { stages: SIS_STAGE, ...((await channelCounts()).sis || { events: 0 }),
            record: (CHANNELS.integrations && CHANNELS.integrations.sis && CHANNELS.integrations.sis.record) || null },

          // WHICH ENVIRONMENT THIS IS (02.10.2026). The Channels screen was printing
          // "Not set up" for every channel on a local checkout, where no secret exists,
          // and that read as though PRODUCTION were unconfigured. A local environment
          // knows nothing about Vercel's and must never be shown as if it did. These are
          // four different states: local configuration, deployed code, production
          // configured, live verified. Only a provider row proves the last one.
          // the commit proven to be running, and what sits downstream and is NOT a channel
          production: CHANNELS._production || null,
          downstream: CHANNELS.downstream || null,
          environment: {
            name: process.env.VERCEL_ENV || (process.env.VERCEL ? 'vercel' : 'local'),
            isProduction: process.env.VERCEL_ENV === 'production',
            // said plainly, because the screen shows this sentence
            caveat: process.env.VERCEL_ENV === 'production'
              ? null
              : 'This is not production. No secret is set here, so every channel reads as not configured. It says nothing about the live site.',
          },
        };
        channeladmin.assertNoSecretValues(payload, process.env);
        return json(res, 200, payload);
      }

      if (id && !channelDef(id) && !integrationDef(id)) return json(res, 404, { error: 'no such channel: ' + id });

      if (req.method === 'GET' && id && !action) {
        // an integration answers from its own builder: it has no adapter to ask
        if (!channelDef(id)) {
          const one = integrationStatuses().find((x) => x.channel === id);
          channeladmin.assertNoSecretValues(one, process.env);
          return json(res, 200, one);
        }
        const def = channelDef(id);
        const payload = {
          ...channeladmin.statusOf(id, { env: process.env, lastCheck: (await latestChecks())[id] || null,
            handshakeAt: ((await handshakeRows())[id] || {}).verified_at || null,
            handshakeHow: ((await handshakeRows())[id] || {}).how || null,
            counts: (await channelCounts())[id] || {} }),
          connectSteps: def.connectSteps || [],
          howWeGoLive: def.howWeGoLive || null,
          howWeDisable: def.howWeDisable || null,
          checks: await db.prepare(`SELECT at, ok, kind, detail, by FROM channel_check
                              WHERE channel = ? ORDER BY id DESC LIMIT 10`).all(id),
          // patch 209 (HIS PICK 01.12.2026 "A: Step 4 per channel"): Meta's App Review, on Messenger, Instagram and WhatsApp only
          metaReview: metareview.isMetaChannel(id) ? await metareview.current(db, id) : null,
        };
        channeladmin.assertNoSecretValues(payload, process.env);
        return json(res, 200, payload);
      }

      // META APP REVIEW, STEP 4 (patch 209, HIS PICK 01.12.2026 "A: Step 4 per channel", src/metareview.js). GET = the state
      // and its log; POST = an admin sets Meta's answer { state, on: 'YYYY-MM-DD' }. Every change is a logged row.
      if (id && action === 'meta-review') {
        if (!metareview.isMetaChannel(id)) return json(res, 404, { error: 'Meta review is only on Messenger, Instagram and WhatsApp' });
        if (req.method === 'GET') return json(res, 200, { review: await metareview.current(db, id), log: await metareview.history(db, id) });
        if (req.method !== 'POST') return json(res, 405, { error: 'GET or POST' });
        if (!auth.canEnableChannel(me.role)) return refuseNotAdmin(res);
        const b = await body(req);
        const r = await metareview.setAnswer(db, { channel: id, state: String((b && b.state) || ''), on: b && b.on, by: me.name });
        if (r.error) return json(res, 400, { error: r.error });
        return json(res, 200, { ok: true, review: r });
      }

      // Run the check. Nothing goes out to a provider and nothing is stored in
      // the Inbox; see checkPlanFor in src/channeladmin.js for what each kind
      // of check does and, just as importantly, what it does not prove.
      if (req.method === 'POST' && id && action === 'check') {
        if (!auth.canTestChannels(me.role)) return refuseNotAdmin(res);
        const r = channeladmin.runCheck(id, { env: process.env });
        if (r.skipped) {
          return json(res, 200, { ok: null, skipped: true, why: r.detail });
        }
        await db.prepare('INSERT INTO channel_check (channel, at, ok, kind, detail, by) VALUES (?,?,?,?,?,?)')
          .run(id, nowIso(), r.ok ? 1 : 0, r.kind, String(r.detail || '').slice(0, 500), me.name);
        const payload = { ...r, channel: id, at: nowIso(), by: me.name };
        channeladmin.assertNoSecretValues(payload, process.env);
        return json(res, 200, payload);
      }

      // B1 (07.10.2026): LinkedIn Lead Sync is subscribed by an API call, per owner, never in LinkedIn's own screens.
      // Admins only. Q88 (12.10.2026, picked "A: Page forms"): the lead forms live on the Novikontas Academy PAGE, so the
      // organization owner (LINKEDIN_ORGANIZATION_ID, leadType COMPANY: "leads collected from a company page", Lead Sync
      // docs) is subscribed; the ad account (LINKEDIN_AD_ACCOUNT_ID, SPONSORED) only when that is set too. The answer is
      // kept in one line for the Channels screen; the token never leaves the server.
      if (req.method === 'POST' && id === 'linkedin' && action === 'subscribe') {
        if (!auth.canEnableChannel(me.role)) return refuseNotAdmin(res);
        const org = String(process.env.LINKEDIN_ORGANIZATION_ID || '').replace(/\D/g, '');
        const acct = String(process.env.LINKEDIN_AD_ACCOUNT_ID || '').replace(/\D/g, '');
        if (!org && !acct) return json(res, 409, { error: 'LINKEDIN_ORGANIZATION_ID is not set: the number of the Novikontas Academy page' });
        const owners = [];
        if (org) owners.push({ owner: { organization: 'urn:li:organization:' + org }, leadType: 'COMPANY' });
        if (acct) owners.push({ owner: { sponsoredAccount: 'urn:li:sponsoredAccount:' + acct }, leadType: 'SPONSORED' });
        const webhook = CHANNELS.channels.linkedin.publicWebhook;
        let results = null, line, ok;
        try {
          results = await subscribeLinkedInLeads({ webhook, owners });
          ok = true;
          line = (results.every((r) => r.already) ? 'Already subscribed' : 'Subscribed')
            + ' (' + [org && 'page', acct && 'ad account'].filter(Boolean).join(' and ') + ')';
        } catch (err) {
          ok = false;
          line = err instanceof LeadFetchError ? err.message : 'The subscription failed';
        }
        const at = nowIso();
        await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES ('linkedin_subscription', ?, ?, ?)
          ON CONFLICT(name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at, detail = excluded.detail`)
          .run(ok ? 'subscribed' : 'failed', at, JSON.stringify({ ok, line, by: me.name, results }));
        const payload = { ok, line, results, at };
        channeladmin.assertNoSecretValues(payload, process.env);
        return json(res, ok ? 200 : 502, payload);
      }

      // CONNECT WHATSAPP (coexistence, 07.10.2026). GET: the ids Meta's sign-up needs in the browser, and what is
      // missing. POST: Meta's one-time code -> lib/whatsapp.js finishes on the server. Admins only; one line kept.
      if (id === 'whatsapp' && action === 'connect' && (req.method === 'GET' || req.method === 'POST')) {
        if (!auth.canEnableChannel(me.role)) return refuseNotAdmin(res);
        if (req.method === 'GET') return json(res, 200, connectConfig(process.env));
        const b = await body(req);
        let ok, line, done = null;
        try {
          done = await finishConnect(db, { code: b.code, wabaId: b.wabaId, phoneNumberId: b.phoneNumberId || null,
            number: CHANNELS.channels.whatsapp.number || null });
          ok = true; line = 'Connected, syncs started';
        } catch (err) {
          ok = false;
          line = err instanceof WhatsAppConnectError ? err.message : 'The connection failed';
        }
        const at = nowIso();
        await db.prepare(`INSERT INTO sync_state (name, value, ran_at, detail) VALUES ('whatsapp_connect', ?, ?, ?)
          ON CONFLICT(name) DO UPDATE SET value = excluded.value, ran_at = excluded.ran_at, detail = excluded.detail`)
          .run(ok ? 'connected' : 'failed', at, JSON.stringify({ ok, line, by: me.name, ...(done || {}) }));
        const payload = { ok, line, at, ...(done || {}) };
        channeladmin.assertNoSecretValues(payload, process.env);
        return json(res, ok ? 200 : 502, payload);
      }

      // Switch a channel ON or OFF. Never automatic, and it refuses unless the
      // settings are there and a check has actually passed - so "enable" cannot
      // be the thing that discovers the channel is broken.
      if (req.method === 'POST' && id && action === 'mode') {
        if (!auth.canEnableChannel(me.role)) return refuseNotAdmin(res);
        const b = await body(req);
        const want = String((b && b.mode) || '').toLowerCase();
        if (!['off', 'test', 'live'].includes(want)) {
          return json(res, 400, { error: 'mode must be off, test or live' });
        }
        if (want !== 'off') {
          const st = channeladmin.statusOf(id, { env: process.env,
            lastCheck: (await latestChecks())[id] || null });
          if (!st.allSettingsPresent) {
            return json(res, 409, { error: `Cannot switch ${id} on: ${st.missingSettings.join(', ')} not set.` });
          }
          if (st.canTest && st.lastCheckOk !== true) {
            return json(res, 409, { error: 'Cannot switch it on until a check has passed. Run the check first.' });
          }
        }
        await db.prepare(`INSERT INTO channel_mode (channel, mode, changed_at, changed_by) VALUES (?,?,?,?)
                    ON CONFLICT(channel) DO UPDATE SET mode = excluded.mode,
                      changed_at = excluded.changed_at, changed_by = excluded.changed_by`)
          .run(id, want, nowIso(), me.name);
        process.env['CHANNEL_MODE_' + id.toUpperCase()] = want;
        if (id === 'phone') PHONE_MODE.mode = null;   // patch 211: this copy sees the new switch at once
        return json(res, 200, { ok: true, channel: id, mode: want, live: want === 'live', by: me.name });
      }

      return json(res, 404, { error: 'no such admin route' });
    }


    // Our control room, at its own address. It is deliberately NOT a route inside
    // the CRM: the CRM is the product and carries no way into this.
    if (req.method === 'GET' && (p === '/console' || p === '/console/')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(path.join(ROOT, 'src', 'console.html')));
    }

    // DATA DELETION (27.11.2026, his pick for Meta App Review): a public, STATIC page in English and Latvian on how to ask
    // for one's data to be deleted. No data read, no form (src/datadeletion.js; OPEN_PAGES in test/security_guards).
    if (PAGE_READ && p === '/data-deletion') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300',
        'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" });
      return res.end(DATA_DELETION_PAGE);
    }

    // SURVEYS (Agent phase 0, 15.12.2026, src/surveys.js): the public answer page. Its proof is the token alone: 32 random
    // bytes kept only as SHA-256, one use, 30 days; a wrong, used or expired one gets the same page and writes nothing; the
    // page shows no personal data (OPEN_PAGES in test/security_guards.test.js).
    if ((PAGE_READ || req.method === 'POST') && p.startsWith('/s/')) {
      const token = p.slice(3);
      const r = req.method === 'POST'
        ? await surveys.answerSurvey(db, token, new URLSearchParams(await rawText(req, 16 * 1024)))
        : await surveys.surveyPage(db, token);
      res.writeHead(r.status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow',
        'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" });
      return res.end(r.html);
    }

    if (PAGE_READ && (p === '/' || p === '/index.html')) {
      // never cached: the whole app is this one file, and a tester holding a cached
      // copy would keep reporting bugs that were fixed hours ago
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': APP_CSP });
      // withReturnScript: a hash link survives the Google sign-in. src/signinfirst.js.
      return res.end(withReturnScript(fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8')));
    }
    // The installable-app description: name, the Academy icons, the window. Open before
    // sign-in like the page itself, because the browser reads it on the sign-in screen.
    // The service worker (Q6): at the root so its scope is the whole app; it holds no data.
    if (PAGE_READ && p === '/sw.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(fs.readFileSync(path.join(ROOT, 'src', 'sw.js')));
    }
    if (PAGE_READ && p === '/manifest.webmanifest') {
      res.writeHead(200, { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'public, max-age=3600' });
      return res.end(JSON.stringify(APP_MANIFEST, null, 2));
    }
    // Browsers ask for /favicon.ico on their own (bookmarks, some tabs). Answer with the symbol.
    if (PAGE_READ && p === '/favicon.ico') {
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=3600' });
      return res.end(fs.readFileSync(path.join(ROOT, 'src', 'assets', 'icon-192.png')));
    }
    // The brand assets. Only the two authorised logo files, served by an exact
    // name match: no path is ever built out of what the request asked for.
    if (PAGE_READ && p.startsWith('/assets/')) {
      // Name -> content type, so the list stays an exact-match allow-list and a
      // new kind of asset cannot be served with the wrong type by accident.
      // na_pattern_tile.png arrived with the sign-in screen: its card mask
      // references it, and without it every page load logged a 404.
      const ALLOWED = {
        'NoAca_logo_darkhor.svg': 'image/svg+xml; charset=utf-8',
        'NoAca_logo_whitehor.svg': 'image/svg+xml; charset=utf-8',
        'NoAca_logo_blackhor.svg': 'image/svg+xml; charset=utf-8',
        'na_pattern_tile.png': 'image/png',
        // The Academy symbol for the browser tab and the installed app (28.09.2026:
        // "always Novikontas Academy logos have to be in web tabs and on desktop").
        // The brandbook symbol on a white tile: NA black, the A's leg Novikontas blue (29.09.2026, every app).
        'NoAca_logo_twotonehor.svg': 'image/svg+xml; charset=utf-8',   // the logo on light (dev kit part 2)
        // the Help center's tour and questions, copied from dev kit part 3 unchanged
        'help-tour.js': 'text/javascript; charset=utf-8',
        'help-center.js': 'text/javascript; charset=utf-8',
        'help-center.css': 'text/css; charset=utf-8',
        'favicon.svg': 'image/svg+xml; charset=utf-8',
        'icon-192.png': 'image/png',
        'icon-512.png': 'image/png',
        'icon-maskable-512.png': 'image/png',
        'apple-touch-icon.png': 'image/png',
        // TC Home's map (the owner's pick N3, 20.10.2026): Natural Earth 1:110m, public domain, the same file as the Client
        // Hub's hub/dashboard/assets/world.js (commit 5465221); a static outline, read only when TC Home draws its map
        'world.js': 'text/javascript; charset=utf-8',
        // the Grand Opening's Stage 2 (the owner, 26.10.2026): the picture of the live landing page (the letters are live since 10.11.2026)
        'go-stage2-landing.jpg': 'image/jpeg',
        // 29.10.2026 (the owner: "emails we need all. the OG email, then the 2 versions and the LP"): the Save the Date as
        // Mailchimp sent it
        'go-stage1-email.jpg': 'image/jpeg',
        // the building picture the Stage 2 email carries inline, for the live letter panels (10.11.2026)
        'go-building.jpg': 'image/jpeg',
      };
      const name = p.slice('/assets/'.length);
      // MOTION (Q65, the owner picked A 07.10.2026): src/assets/motion.js, motion.css and motion-<area>.js|css, served
      // without a whitelist line each. no-cache: a new deployment's page never runs with an older motion file.
      const mo = /^motion(-[a-z0-9]+)?\.(js|css)$/.exec(name);
      if (mo) {
        res.writeHead(200, { 'content-type': mo[2] === 'js' ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8', 'cache-control': 'no-cache' });
        return res.end(fs.readFileSync(path.join(ROOT, 'src', 'assets', name)));
      }
      // ASK INTAKE AGENT (22.12.2026): the cadet's pictures (tools/cadet_export.py) by exact name; the version is in
      // the name, so a browser may keep them for a year. Its script and style are read fresh, like motion.
      if (CADET_FILES.has(name)) {
        res.writeHead(200, { 'content-type': 'image/webp', 'cache-control': 'public, max-age=31536000, immutable' });
        return res.end(fs.readFileSync(path.join(ROOT, 'src', 'assets', name)));
      }
      if (name === 'ask-agent.js' || name === 'ask-agent.css') {
        res.writeHead(200, { 'content-type': name.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8', 'cache-control': 'no-cache' });
        return res.end(fs.readFileSync(path.join(ROOT, 'src', 'assets', name)));
      }
      const type = ALLOWED[name];
      if (!type) return json(res, 404, { error: 'not found' });
      res.writeHead(200, { 'content-type': type, 'cache-control': 'public, max-age=3600' });
      return res.end(fs.readFileSync(path.join(ROOT, 'src', 'assets', name)));
    }

    // Q78 (the owner, 08.10.2026: "All but without the count for now."): the Inbox Source list is every channel that is
    // not dropped or parked in config/channels.json, in its order, plus the SIS - whether or not a message has come in
    if (req.method === 'GET' && p === '/api/config') return json(res, 200, { ...CONFIG, dataset: DATASET,
      inboxSources: [...Object.entries(CHANNELS.channels).filter(([, c]) => !['dropped', 'parked'].includes(c.lifecycle)).map(([id]) => id), 'sis'], help: { flow: HELP.flow, howto: HELP.howto, tour: HELP.tour, faq: HELP.faq } });

    // --------------------------------------------------------- the database -
    if (req.method === 'POST' && p === '/api/dataset') {
      // Replaces or empties the WHOLE database. With sign-in on this copy holds real people,
      // so only an admin may, as with /api/console/mode. Any signed-in user could before
      // (found 28.09.2026: the shared Admissions account emptied a copy with one request).
      if (AUTH_ON && !(await adminOf(req))) return json(res, 403, { error: 'replacing the database is for admins only' });
      const b = await body(req);
      try {
        const info = await loadDataset(b.kind);
        ACTIVITY.length = 0;
        return json(res, 200, { ok: true, dataset: info, realAvailable: hasRealData() });
      } catch (err) { return json(res, 400, { error: err.message }); }
    }

    if (req.method === 'POST' && p === '/api/reset') {
      // Replaces or empties the WHOLE database. With sign-in on this copy holds real people,
      // so only an admin may, as with /api/console/mode. Any signed-in user could before
      // (found 28.09.2026: the shared Admissions account emptied a copy with one request).
      if (AUTH_ON && !(await adminOf(req))) return json(res, 403, { error: 'replacing the database is for admins only' });
      const info = await loadDataset('empty');
      ACTIVITY.length = 0;
      return json(res, 200, { ok: true, dataset: info });
    }


    // ------------------------------------------------- integration simulator -
    if (req.method === 'GET' && p === '/api/sim/providers') {
      // Promise.all, not just async: .map with an async callback returns an
      // array of PROMISES and nothing would throw - the screen would simply show
      // unresolved objects.
      const channels = await Promise.all(PROVIDERS.channels.map(async (c) => {
        const last = await db.prepare('SELECT at, scenario, decision, status FROM sim_events WHERE channel = ? ORDER BY id DESC LIMIT 1').get(c.id);
        const count = (await db.prepare('SELECT COUNT(*) n FROM sim_events WHERE channel = ?').get(c.id)).n;
        return { ...c, lastEvent: last || null, eventCount: count,
          statusLabel: c.status.live ? 'LIVE' : c.status.providerTested ? 'PROVIDER-TESTED' : 'CONNECTED - SIMULATED ACCOUNT' };
      }));
      return json(res, 200, { honesty: PROVIDERS.honesty, consentPurposes: PROVIDERS.consentPurposes, channels, demoSequence: DEMO_SEQUENCE });
    }

    if (req.method === 'POST' && /^\/api\/sim\/[^/]+\/run$/.test(p)) {
      const id = p.split('/')[3];
      const b = await body(req);
      return json(res, 200, await runScenario(db, id, b.scenario));
    }

    if (req.method === 'POST' && /^\/api\/sim\/[^/]+\/outbound$/.test(p)) {
      const id = p.split('/')[3];
      const b = await body(req);
      return json(res, 200, await runOutbound(db, id, b.personId, b.text));
    }

    if (req.method === 'POST' && p === '/api/sim/demo') {
      return json(res, 200, await runFullDemo(db));
    }

    if (req.method === 'GET' && p === '/api/sim/events') {
      return json(res, 200, await listEvents(db));
    }

    if (req.method === 'GET' && /^\/api\/sim\/events\/\d+$/.test(p)) {
      const ev = await getEvent(db, Number(p.split('/')[4]));
      return ev ? json(res, 200, ev) : json(res, 404, { error: 'not found' });
    }

    if (req.method === 'GET' && p === '/api/consent') {
      return json(res, 200, { summary: await consentSummary(db), purposes: PROVIDERS.consentPurposes,
        recent: await db.prepare(`SELECT c.*, pe.name FROM consents c JOIN people pe ON pe.id = c.person_id ORDER BY c.id DESC LIMIT 40`).all() });
    }

    if (req.method === 'GET' && p === '/api/metrics') {
      const bySource = await db.prepare(`SELECT source_channel channel, COUNT(*) n,
        SUM(CASE WHEN status='Admitted' THEN 1 ELSE 0 END) admitted,
        SUM(CASE WHEN source_campaign IS NOT NULL THEN 1 ELSE 0 END) withCampaign FROM people GROUP BY source_channel ORDER BY n DESC`).all();
      const simEvents = await db.prepare('SELECT channel, direction, COUNT(*) n FROM sim_events GROUP BY channel, direction').all();
      return json(res, 200, { bySource, simEvents,
        crmKnows: ['lead created', 'source and campaign', 'contact details', 'every message', 'follow-up and outcome', 'application', 'contract', 'admission'],
        platformKnows: ['ad impression and click', 'form or message interaction', 'delivery and engagement', 'platform-side conversion signal only if we send it back'],
        returnPath: {
          google: 'Offline conversion import and enhanced conversions for leads move to the Data Manager API: from 15 June 2026 those uploads are blocked in the Google Ads API. Sending an Intake admission back as a conversion means hashed user-provided data through Data Manager, and for EEA traffic it depends on consent mode signals (ad_user_data, ad_personalization).',
          meta: 'An Intake outcome reaches Meta only through the Conversions API with hashed identifiers, and it is a separate build from the lead webhook.',
          mailchimp: 'An Intake outcome reaches Mailchimp as a tag or merge field through the Marketing API.',
          note: 'No platform learns that somebody enrolled unless we tell it. Nothing here sends anything anywhere.'
        } });
    }

    // ------------------------------------------------------------- today ---
    // Decision 11: the work is grouped, the order is the user's, and NOTHING is
    // hidden by re-ordering. An empty group still appears, saying it is clear.
    // Each group reports done/total for the day so a cleared queue reads cleared.
    if (req.method === 'GET' && p === '/api/today') {
      const from = dayStart();
      const to = dayEnd();
      const withTask = (rows) => rows;
      // Today says whose day it is at the top, so it has to BE that person's day.
      // It used to show the whole team's work under a heading naming one person,
      // which is why the sidebar said 4 and this screen said 6. ?scope=all opts
      // back out. An admin holds no role, so an admin sees everything.
      const meRole = roleOf(await viewerOf(req, url));
      const everyone = url.searchParams.get('scope') === 'all' || !meRole;
      const mine = (rows, key = 'owner') => everyone ? rows : rows.filter((r) => r[key] === meRole);

      // NEW LEADS - arrived and nobody has spoken to them yet.
      const newLeadsAll = await db.prepare(`SELECT pe.* FROM ${REAL_PEOPLE} pe
        WHERE pe.created_at >= ? AND pe.status NOT IN ('Admitted','Not proceeding')`).all(from);
      const spokenTo = async (id) => (await db.prepare(`SELECT COUNT(*) n FROM events
        WHERE person_id = ? AND origin = 'manual' AND kind IN ('call','note','task','status')`).get(id)).n > 0;
      // RESOLVED FIRST, then filtered by index. `.filter` with an async predicate
      // keeps every row, because a Promise is always truthy - New leads would
      // have been silently empty.
      const hasBeenSpokenTo = await Promise.all(newLeadsAll.map((r) => spokenTo(r.id)));
      const newLeads = mine(newLeadsAll.filter((r, i) => !hasBeenSpokenTo[i]));
      const newLeadsDone = newLeadsAll.length - newLeads.length;

      // FOLLOW-UPS - a next step due today or already late, plus the ones closed today.
      const openFollow = await db.prepare(`SELECT t.*, pe.name, pe.programme, pe.status FROM tasks t
        JOIN ${REAL_PEOPLE} pe ON pe.id = t.person_id
        WHERE t.done_at IS NULL AND t.due_at < ? AND NOT ${SIS_DRAFT_SQL} ORDER BY t.due_at ASC`).all(to);
      const doneFollow = (await db.prepare(`SELECT COUNT(*) n FROM tasks WHERE done_at >= ? AND done_at < ?`).get(from, to)).n;
      const openFollowMine = mine(openFollow);

      // REPLIES - they wrote to us and nothing has gone back since.
      const replies = await db.prepare(`SELECT pe.id, pe.name, pe.programme, pe.status, pe.source_channel,
          e.subject, e.body, e.occurred_at, e.channel
        FROM events e JOIN ${REAL_PEOPLE} pe ON pe.id = e.person_id
        WHERE e.direction = 'in'
          AND e.occurred_at = (SELECT MAX(e2.occurred_at) FROM events e2 WHERE e2.person_id = pe.id)
          AND pe.status NOT IN ('Admitted','Not proceeding')
        ORDER BY e.occurred_at DESC`).all();
      const answeredToday = (await db.prepare(`SELECT COUNT(*) n FROM events
        WHERE occurred_at >= ? AND occurred_at < ? AND (direction = 'out' OR (origin = 'manual' AND kind IN ('call','note')))`)
        .get(from, to)).n;

      // OTHER ATTENTION - active, and no next step at all. This is the crack people fall through.
      const attention = await db.prepare(`SELECT pe.* FROM ${REAL_PEOPLE} pe
        WHERE pe.status NOT IN ('Admitted','Not proceeding')
          AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.person_id = pe.id AND t.done_at IS NULL)
        ORDER BY pe.created_at DESC`).all();
      const attentionMine = mine(attention);

      // WAITING ON US - one queue, however it started. Follow-ups and Replies were
      // two tabs answering the same question, "who needs me today?", and a person
      // who had both a due step AND an unanswered message appeared twice. Merged
      // 24.09.2026. Each row still says WHY it is here, because the two need a
      // different action: a planned step is marked done, a message is answered.
      const waiting = new Map();
      for (const t of openFollowMine) {
        waiting.set(t.person_id, { person_id: t.person_id, id: t.person_id, name: t.name,
          programme: t.programme, status: t.status, why: 'step',
          taskId: t.id, label: t.label, due_at: t.due_at });
      }
      for (const r of mine(replies)) {
        const already = waiting.get(r.id);
        const reply = { subject: r.subject, channel: r.channel, occurred_at: r.occurred_at,
          source_channel: r.source_channel };
        if (already) Object.assign(already, reply, { why: 'both' });
        else waiting.set(r.id, { person_id: r.id, id: r.id, name: r.name, programme: r.programme,
          status: r.status, why: 'reply', ...reply });
      }
      // the oldest thing waiting comes first, whichever kind it is
      const waitingRows = [...waiting.values()].sort((a, b) =>
        String(a.due_at || a.occurred_at || '').localeCompare(String(b.due_at || b.occurred_at || '')));

      const group = (id, label, open, done) => ({
        id, label,
        open: open.length, done, total: open.length + done,
        complete: open.length === 0 && done > 0,
        empty: open.length === 0 && done === 0,
        rows: open.slice(0, 25),
      });

      // The labels come from config/prototype.json -> todayGroups, not from
      // strings here. They were in BOTH places, so renaming a tab in the config
      // changed nothing on screen and the two could drift apart silently. One
      // source now; the config is it.
      const groupDef = (id) => CONFIG.todayGroups.find((g) => g.id === id) || {};
      const groupLabel = (id) => groupDef(id).label || id;

      return json(res, 200, {
        groups: [
          group('new_leads', groupLabel('new_leads'), newLeads, newLeadsDone),
          group('waiting', groupLabel('waiting'), waitingRows, doneFollow + answeredToday),
          group('attention', groupLabel('attention'), attentionMine, 0),
        ],
        marks: Object.fromEntries(CONFIG.todayGroups.filter((g) => g.mark).map((g) => [g.id, g.mark])),
        order: CONFIG.todayGroups.map((g) => g.id),
        descriptions: Object.fromEntries(CONFIG.todayGroups.map((g) => [g.id, g.what])),
        scope: everyone ? 'all' : 'mine',
        role: meRole,
      });
    }

    // Decision 12: the three the management asked for, and nothing invented.
    if (req.method === 'GET' && p === '/api/metrics/core') {
      const monthStart = new Date().toISOString().slice(0, 8) + '01T00:00:00.000Z';
      const newLeads = (await db.prepare('SELECT COUNT(*) n FROM people WHERE created_at >= ?').get(monthStart)).n;
      const admitted = (await db.prepare('SELECT COUNT(*) n FROM people WHERE admitted_at >= ?').get(monthStart)).n;
      // Conversion: the ONE definition (src/reports.js liveConversion, the owner's rule 15.12.2026), over this month's
      // arrivals, as it stands today.
      const conv = await liveConversion(db, periodOf());
      return json(res, 200, {
        month: monthStart.slice(0, 7),
        newLeadsThisMonth: newLeads,
        admissionsThisMonth: admitted,
        conversionPct: conv.pct,
        conversionOf: `${conv.admitted} of ${conv.of} people ${conv.who}`,
        caution: `Admissions this month and conversion count different populations: somebody admitted today may have arrived months ago. Conversion counts everyone who arrived in the period, as it stands today.`,
      });
    }

    // WHERE PEOPLE LEFT THE ACTIVE JOURNEY (Ritvars, 01.10.2026). Not proceeding is an
    // EXIT, not the stage after Contract, and it can happen from any active stage. The
    // Journey screen draws one mark per stage, so it needs the count per stage.
    //
    // The number is read from history, never guessed: every status change writes an
    // events row carrying old_value, so the stage somebody was in when they left is a
    // recorded fact. The LAST such event per person wins - somebody reopened and closed
    // again left from wherever they were the second time.
    if (req.method === 'GET' && p === '/api/journey/exits') {
      const closed = CONFIG.stageRoles && CONFIG.stageRoles.closed;
      const rows = await db.prepare(`SELECT e.person_id, e.old_value, e.id FROM events e
        WHERE e.field = 'status' AND e.new_value = ?
        ORDER BY e.person_id, e.id`).all(closed);
      const lastPerStage = new Map();          // person -> the stage of their newest exit
      for (const r of rows) lastPerStage.set(r.person_id, r.old_value);

      // Only people who are not proceeding NOW. Somebody closed in March and reopened in
      // May is working again, and counting their old exit would show a loss we recovered.
      const [inScope, scopeArgs] = scopeSql(scopeRange(url));
      const euIn = await euFilterSql(db, url.searchParams.get('eu'), 'pe.id');   // the EU switch (07.12.2026)
      const nowClosed = new Set((await db.prepare(`SELECT id FROM people pe WHERE status = ?${inScope}${euIn}`).all(closed, ...scopeArgs)).map((x) => x.id));
      const byStage = {};
      for (const [personId, stage] of lastPerStage) {
        if (!stage || !nowClosed.has(personId)) continue;
        byStage[stage] = (byStage[stage] || 0) + 1;
      }
      // Somebody not proceeding with NO status event behind them: imported, or closed
      // before the history existed. Reported, never silently folded into a stage.
      const counted = Object.values(byStage).reduce((a, b) => a + b, 0);
      return json(res, 200, { byStage, total: nowClosed.size, unrecorded: nowClosed.size - counted });
    }

    // The years the Year dropdown offers (Q45, Q59): every Riga year somebody arrived in, newest first.
    if (req.method === 'GET' && p === '/api/scope/years') {
      // and every year somebody was ADMITTED in, since the Admitted belong to the year of their admission (Q59)
      const years = new Set((await db.prepare(`SELECT created_at d FROM people WHERE created_at IS NOT NULL
        UNION ALL SELECT admitted_at d FROM people WHERE admitted_at IS NOT NULL`).all())
        .map((r) => Number(localDate(r.d).slice(0, 4))).filter(Boolean));
      return json(res, 200, { years: [...years].sort((a, b) => b - a) });
    }

    if (req.method === 'GET' && p === '/api/summary') {
      const q = async (sql, ...a) => await db.prepare(sql).get(...a);
      const since7 = new Date(Date.now() - 7 * 86400000).toISOString();
      const since30 = new Date(Date.now() - 30 * 86400000).toISOString();
      // the EU switch (07.12.2026) rides on the year scope: every count below reads both
      const [yScope, scopeArgs] = scopeSql(scopeRange(url));
      const inScope = yScope + await euFilterSql(db, url.searchParams.get('eu'), 'pe.id');
      // STILL_OPEN_SQL, not a bare task query: a finished person's leftover task used to appear
      // here as overdue while openPeople and noNextAction below already counted them out.
      // a draft in the SIS (26.10.2026) is never Overdue or Due today: its steps wait inside its own band
      const overdue = await db.prepare(`SELECT t.*, pe.name, pe.programme, pe.status FROM tasks t JOIN ${REAL_PEOPLE} pe ON pe.id = t.person_id
        WHERE t.done_at IS NULL AND ${STEP_LISTED_SQL}${inScope} AND NOT ${SIS_DRAFT_SQL} AND t.due_at < ? ORDER BY t.due_at ASC`).all(...scopeArgs, dayStart());
      const today = await db.prepare(`SELECT t.*, pe.name, pe.programme, pe.status FROM tasks t JOIN ${REAL_PEOPLE} pe ON pe.id = t.person_id
        WHERE t.done_at IS NULL AND ${STEP_LISTED_SQL}${inScope} AND NOT ${SIS_DRAFT_SQL} AND t.due_at >= ? AND t.due_at < ? ORDER BY t.due_at ASC`).all(...scopeArgs, dayStart(), dayEnd());
      return json(res, 200, {
        newLeads7: (await q(`SELECT COUNT(*) n FROM ${REAL_PEOPLE} people WHERE created_at >= ?`, since7)).n,
        newLeadsToday: (await q(`SELECT COUNT(*) n FROM ${REAL_PEOPLE} people WHERE created_at >= ?`, dayStart())).n,
        openPeople: (await q(`SELECT COUNT(*) n FROM ${REAL_PEOPLE} pe WHERE ${STILL_OPEN_SQL}${inScope}`, ...scopeArgs)).n,
        sisDraft: Number((await q(`SELECT COUNT(*) n FROM ${REAL_PEOPLE} pe WHERE ${STILL_OPEN_SQL}${inScope} AND ${SIS_DRAFT_SQL}`, ...scopeArgs)).n),
        noNextAction: (await q(`SELECT COUNT(*) n FROM ${REAL_PEOPLE} pe WHERE ${STILL_OPEN_SQL}${inScope} AND NOT ${SIS_HOLDS_SQL} AND NOT ${AGENT_HOLDS_SQL} AND NOT ${SIS_DRAFT_SQL}
          AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.person_id = pe.id AND t.done_at IS NULL)`, ...scopeArgs)).n,
        admitted30: (await q(`SELECT COUNT(*) n FROM ${REAL_PEOPLE} people WHERE admitted_at >= ?`, since30)).n,
        admittedTotal: (await q(`SELECT COUNT(*) n FROM ${REAL_PEOPLE} people WHERE status = ?`, 'Admitted')).n,
        overdue, today,
        recent: await db.prepare(`SELECT e.*, pe.name FROM events e JOIN ${REAL_PEOPLE} pe ON pe.id = e.person_id
          ORDER BY e.occurred_at DESC LIMIT 12`).all(),
        byStage: await db.prepare(`SELECT status, COUNT(*) n FROM ${REAL_PEOPLE} pe WHERE 1 = 1${inScope} GROUP BY status`).all(...scopeArgs),
      });
    }

    // ------------------------------------------------------------ people ---
    if (req.method === 'GET' && p === '/api/people') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      const f = (k) => url.searchParams.get(k) || '';
      const sort = url.searchParams.get('sort') || 'created_at';
      const dir = (url.searchParams.get('dir') || 'desc').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
      const allowed = ['name', 'programme', 'status', 'owner', 'source_channel', 'created_at', 'last_contact_at'];
      const orderBy = allowed.includes(sort) ? sort : 'created_at';
      let rows = await db.prepare(`SELECT pe.*, (SELECT label FROM tasks t WHERE t.person_id = pe.id AND t.done_at IS NULL ORDER BY due_at LIMIT 1) AS next_action,
        (SELECT due_at FROM tasks t WHERE t.person_id = pe.id AND t.done_at IS NULL ORDER BY due_at LIMIT 1) AS next_action_at,
        (SELECT MIN(occurred_at) FROM lifecycle_events le WHERE le.person_id = pe.id AND le.fact = 'form_started') AS form_started_at,
        (SELECT MIN(occurred_at) FROM lifecycle_events le WHERE le.person_id = pe.id AND le.fact = 'matriculated') AS matriculated_at,
        -- a draft in the SIS (26.10.2026, src/lifecycle.js SIS_DRAFT_SQL): its own band on Due, never overdue
        CASE WHEN ${SIS_DRAFT_SQL} THEN 1 ELSE 0 END AS sis_draft, ${SIS_DRAFT_REACH_SQL},
        -- the latest note (16.10.2026, src/listnote.js): the List's line, the Journey card's comment and Today's note, one
        -- rule; three joins on this same query, no request per row
        ${LIST_NOTE_COLS}
        FROM ${REAL_PEOPLE} pe ${LIST_NOTE_JOINS}
        WHERE 1 = 1${scopePeopleSql(scopeRange(url))[0]} ORDER BY pe.${orderBy} ${dir} NULLS LAST`).all(...scopePeopleSql(scopeRange(url))[1]);
      for (const r of rows) r.list_note = pickListNote(r);
      // EU / NON-EU (his pick 07.12.2026, src/eu.js): every row says which side and from what; ?eu=eu|non-eu keeps one
      // side; euNotKnown counts the year's people nobody can place yet (the switch shows it only when it is not 0)
      const euOfId = await euOfRows(db, rows);   // from the rows already read: no second read of people (egress)
      for (const r of rows) { const c = euOfId.get(r.id) || { eu: null, from: null, detail: null }; r.eu = c.eu; r.eu_from = c.from; r.eu_detail = c.detail; }
      const euNotKnown = rows.filter((r) => r.eu === null).length;
      const euSide = euWant(url.searchParams.get('eu'));
      if (euSide) rows = rows.filter((r) => euKey(r) === euSide);
      // Decision 10: findable by whatever the operator remembers, including the
      // channel's plain name, so "instagram" finds it without knowing the id.
      // 20.11.2026 (src/searchwords.js): every typed word, in any order, anywhere in those details; case and accents ignored
      if (q) {
        const fields = CONFIG.searchFields || ['name', 'email', 'phone'];
        rows = rows.filter((r) => wordsHit(q, [...fields.map((f) => r[f]), channelLabel(r.source_channel)]));
      }
      for (const key of ['status', 'programme', 'owner', 'source_channel', 'nationality']) {
        const v = f(key);
        if (v) rows = rows.filter((r) => String(r[key]) === v);
      }
      if (f('due') === 'overdue') rows = rows.filter((r) => r.next_action_at && r.next_action_at < dayStart());
      if (f('due') === 'none') rows = rows.filter((r) => !r.next_action_at && !['Admitted', 'Not proceeding'].includes(r.status));
      const sis = await sisProgressByPerson(db);   // where each linked person is in the SIS (read back, never a stage)
      for (const r of rows) r.sis = sis[r.id] || null;
      return json(res, 200, { count: rows.length, rows, euNotKnown });
    }

    if (req.method === 'GET' && p === '/api/people/fields') {
      return json(res, 200, {
        editable: EDITABLE_FIELDS, labels: FIELD_LABELS, immutable: IMMUTABLE_FIELDS,
        decided: CONFIG.editPolicy || null,
      });
    }

    if (req.method === 'GET' && p === '/api/people/check') {
      return json(res, 200, { matches: await findMatches({
        email: url.searchParams.get('email'),
        phone: url.searchParams.get('phone'),
        name: url.searchParams.get('name'),
      }) });
    }

    if (req.method === 'GET' && /^\/api\/people\/[^/]+$/.test(p)) {
      const person = await personRow(p.split('/')[3], await viewerOf(req, url));
      return person ? json(res, 200, person) : json(res, 404, { error: 'not found' });
    }

    if (req.method === 'POST' && p === '/api/people') {
      const b = await body(req);
      for (const field of CONFIG.requiredOnQuickAdd) if (!b[field]) return json(res, 400, { error: `${field} is required` });
      // Decision 9, locked 23.09.2026: never create a duplicate silently. The save
      // stops, the existing record is shown, and only an explicit statement that
      // this is somebody else gets past it.
      if (CONFIG.duplicateRule?.blockOnMatch && !b.confirmedNotDuplicate) {
        const hits = await findMatches({ email: b.email, phone: b.phone, name: b.name });
        if (hits.length) {
          return json(res, 409, {
            error: 'This person may already be in Intake.',
            matches: hits,
            whatToDo: 'Open the existing record, or confirm in as many words that this is a different person.',
          });
        }
      }
      const id = newId();
      const d = CONFIG.quickAddDefaults;
      const now = nowIso();
      await db.prepare(`INSERT INTO people (id,name,email,phone,programme,study_form,education,status,owner,source_channel,source_campaign,source_detail,created_at,last_contact_at,notes)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        id, b.name, b.email || null, b.phone || null, b.programme || null, b.study_form || null, b.education || null,
        b.status || d.status, b.owner || d.owner, b.source_channel || d.source_channel, b.source_campaign || null,
        b.source_detail || ('entered by ' + (b.by || d.owner)), now, now, b.notes || null);
      await logEvent(db, { personId: id, kind: 'create', channel: b.source_channel || d.source_channel, direction: 'note',
        at: now, origin: MANUAL, actor: await actorOf(req, b), subject: 'Added manually',
        body: b.notes || `entered on the ${channelLabel(b.source_channel || d.source_channel)} channel` });
      // F3 (his pick 17.12.2026): added past the duplicate warning = said in History, with whom it looked alike
      if (b.confirmedNotDuplicate) {
        const like = (await findMatches({ email: b.email, phone: b.phone })).filter((m) => m.id !== id && (m.matchedOn.includes('email') || m.matchedOn.includes('phone')));
        if (like.length) await logEvent(db, { personId: id, kind: 'note', direction: 'note', at: now, origin: MANUAL, actor: await actorOf(req, b),
          subject: 'Added as a different person', body: 'Same ' + [...new Set(like.flatMap((m) => m.matchedOn.filter((x) => x !== 'name')))].join(' and ')
            + ' as ' + like.slice(0, 3).map((m) => `${m.name} (${m.status})`).join(', ') });
      }
      const label = b.nextAction || d.nextAction;
      if (label) {
        const due = new Date(Date.now() + (Number(b.nextActionDays ?? d.nextActionDays) || 0) * 86400000).toISOString();
        await db.prepare('INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES (?,?,?,?,?)').run(id, label, due, b.owner || d.owner, now);
      }
      return json(res, 200, { id });
    }

    // Backlog 9: edit a person. The field policy lives in history.js, is applied
    // here, and a locked field is refused by name rather than quietly dropped.
    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/edit$/.test(p)) {
      const id = p.split('/')[3];
      const b = await body(req);
      const patch = { ...b };
      delete patch.by;
      const r = await applyEdit(db, id, patch, await actorOf(req, b), nowIso());
      if (r.error === 'not found') return json(res, 404, { error: 'not found' });
      if (r.error) return json(res, 400, r);
      return json(res, 200, { ok: true, changes: r.changes, person: await personRow(id, await actorOf(req, b)) });
    }

    // EU / NON-EU BY HAND (his pick 07.12.2026, "manual fix by hand"): {value: 'eu' | 'non-eu' | 'unknown' | null}; null goes
    // back to what the channels say. One History line, the signed-in user as actor. Behind sign-in like the rest.
    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/eu$/.test(p)) {
      let id = '';
      try { id = decodeURIComponent(p.split('/')[3]); } catch { return json(res, 400, { error: 'not a person' }); }
      const b = await body(req);
      const r = await setEuManual(db, id, b.value ?? null, await actorOf(req, b), nowIso());
      if (r.error === 'not found') return json(res, 404, r);
      if (r.error) return json(res, 400, r);
      return json(res, 200, { ok: true, changed: r.changed, person: await personRow(id, await actorOf(req, b)) });
    }

    // Q15: what a stage move would need, asked before the page shows any note box. Reads only.
    if (req.method === 'GET' && /^\/api\/people\/[^/]+\/move-check$/.test(p)) {
      const id = p.split('/')[3];
      const before = await db.prepare('SELECT status FROM people WHERE id = ?').get(id);
      if (!before) return json(res, 404, { error: 'not found' });
      const to = url.searchParams.get('to') || '';
      // ARE YOU SURE (his rule 15.12.2026): what the SIS has, when this move goes against it (src/sync.js sisContradiction)
      return json(res, 200, { ...(await moveCheck(db, CONFIG, id, before.status, to, nowIso())), sis: await sisContradiction(db, id, to) });
    }

    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/status$/.test(p)) {
      const id = p.split('/')[3];
      const b = await body(req);
      const before = await db.prepare('SELECT status FROM people WHERE id = ?').get(id);
      if (!before) return json(res, 404, { error: 'not found' });
      // Decision 8: a person is never closed without a reason, and "Other" is not
      // a reason on its own.
      // Q86 (Admissions, 12.10.2026, "b) cold"): Cold is dormant, not a refusal, so it may go without a reason
      if (b.status === 'Not proceeding' && !(b.closedTag === 'cold' && !b.reason)) {
        const allowed = CONFIG.closedReasons || [];
        // audit 10.12.2026: internal reasons (closedReasonsInternal) are accepted, never offered in the dropdown
        if (!b.reason || !(allowed.includes(b.reason) || (CONFIG.closedReasonsInternal || []).includes(b.reason))) {
          return json(res, 400, { error: 'A reason is required to stop working with somebody.', reasons: allowed });
        }
        if ((CONFIG.closedReasonNeedsNote || []).includes(b.reason) && !String(b.note || '').trim()) {
          return json(res, 400, { error: `"${b.reason}" needs an explanation.`, reasons: allowed, needsNote: true });
        }
      }
      // his rule 07.12.2026: "No response" is refused when Intake holds a reply from them after our last message
      if (b.status === 'Not proceeding' && b.reason === npReasons.NO_RESPONSE && await npReasons.repliedAfterUs(db, id)) {
        return json(res, 400, { error: npReasons.NO_RESPONSE_REFUSED, reasons: CONFIG.closedReasons || [] });
      }
      // Q15 (the owner 05.10.2026): a move back is not saved without a note, or a note or logged call
      // from the last few minutes. config.stageMoveNote.enforce (on since the owner picked the
      // dialog, 05.10.2026); turned off, the move saves exactly as it did before Q15.
      if ((CONFIG.stageMoveNote || {}).enforce === true) {
        const chk = await moveCheck(db, CONFIG, id, before.status, b.status, nowIso());
        if (chk.direction === 'back' && !String(b.note || '').trim() && !chk.covered) {
          return json(res, 400, { error: `A note is needed to move back to ${b.status}.`, needsMoveNote: true, ...chk });
        }
      }
      const now = nowIso();
      await db.prepare('UPDATE people SET status = ? WHERE id = ?').run(b.status, id);
      // Finished means finished: whatever was still planned for them is closed here, not left for
      // somebody to tidy by hand in Next Steps (Admissions, IEVA-3 and IEVA-5, 30.09.2026).
      if (isFinished(b.status)) await finishOpenTasks(id, now, `the person is ${b.status}`);
      if (b.status === 'Contract') await db.prepare('UPDATE people SET contract_at = ? WHERE id = ? AND contract_at IS NULL').run(now, id);
      // The date only. The matriculation number comes from the student system; one was invented here
      // ('3-5-IM/2026/' + two random digits) until the security review of 07.10.2026 (L2).
      if (b.status === 'Admitted') await db.prepare('UPDATE people SET admitted_at = ? WHERE id = ?').run(now, id);
      await logEvent(db, { personId: id, kind: 'status', direction: 'note', at: now, origin: MANUAL,
        actor: await actorOf(req, b),
        subject: `Status: ${before.status} -> ${b.status}` + (b.status === 'Not proceeding' && b.closedTag === 'cold'
          ? ` (Cold${b.reason ? ', ' + b.reason : ''})` : b.reason ? ` (${b.reason})` : ''),
        body: b.note || (b.reason ? '' : 'changed by hand'),
        field: 'status', oldValue: before.status, newValue: b.status });
      if (b.reason) await db.prepare('UPDATE people SET closed_reason = ?, closed_note = ? WHERE id = ?')
        .run(b.reason, b.note || null, id);
      // a reason picked by hand from the list counts as confirmed (his pick "Intake suggests, team ok", 07.12.2026)
      if (b.reason && b.status === 'Not proceeding') await npReasons.writeConfirmed(db, { personId: id, from: null,
        reason: b.reason, note: String(b.note || '').trim(), by: await actorOf(req, b), at: now });
      // COLD IS NOT REJECTED (Admissions, 30.09.2026). The tag is only meaningful on 'Not proceeding',
      // and moving somebody back to an active stage clears it: a person who is active again is
      // neither cold nor rejected, and leaving a stale tag on them would poison the statistics.
      if (b.status === 'Not proceeding') {
        const tag = CONFIG.closedTags.some((t) => t.id === b.closedTag) ? b.closedTag : null;
        await db.prepare('UPDATE people SET closed_tag = ? WHERE id = ?').run(tag, id);
      } else {
        await db.prepare('UPDATE people SET closed_tag = NULL WHERE id = ?').run(id);
      }
      return json(res, 200, await personRow(id, await actorOf(req, b)));
    }

    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/note$/.test(p)) {
      const id = p.split('/')[3];
      const b = await body(req);
      const now = nowIso();
      await logEvent(db, { personId: id, kind: b.kind || 'note', channel: b.kind === 'call' ? 'phone' : null,
        direction: 'note', at: now, origin: MANUAL, actor: await actorOf(req, b),
        subject: b.subject || 'Note', body: b.body || '' });
      await db.prepare('UPDATE people SET last_contact_at = ? WHERE id = ?').run(now, id);
      return json(res, 200, await personRow(id, await actorOf(req, b)));
    }

    // ACADEMY EMAIL AUTOMATION (24.11.2026, src/mailauto.js), behind sign-in like the rest:
    //   POST /api/people/<id>/undo-stage {event}  undoes one stage Intake set from an email
    //   POST /api/intake/<id>/undo-auto            the card Intake processed waits again
    // (the suggested reply was removed 27.11.2026, HIS DECISION "noņem draftus")
    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/undo-stage$/.test(p)) {
      let id = '';
      try { id = decodeURIComponent(p.split('/')[3]); } catch { return json(res, 400, { error: 'not a person' }); }
      const b = await body(req);
      const r = await mailAuto.undoStage(db, id, b.event, await actorOf(req, b));
      if (r.error) return json(res, 400, { error: r.error });
      return json(res, 200, await personRow(id, await actorOf(req, b)));
    }
    // 07.12.2026: undo one step Intake closed, or one email Intake joined to a person (src/mailauto.js undoIntake)
    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/undo-intake$/.test(p)) {
      let id = '';
      try { id = decodeURIComponent(p.split('/')[3]); } catch { return json(res, 400, { error: 'not a person' }); }
      const b = await body(req);
      const r = await mailAuto.undoIntake(db, id, b.event, await actorOf(req, b));
      if (r.error) return json(res, 400, { error: r.error });
      return json(res, 200, await personRow(id, await actorOf(req, b)));
    }
    // NOT PROCEEDING NEEDS A REAL REASON (his pick "Intake suggests, team ok", 07.12.2026, src/npreasons.js), behind sign-in:
    //   GET  /api/not-proceeding/to-confirm                  the people to confirm, with evidence and Intake's suggestion
    //   POST /api/people/<id>/confirm-reason {reason, note}  writes the reason only on this click
    if (req.method === 'GET' && p === '/api/not-proceeding/to-confirm') {
      return json(res, 200, { ...(await npReasons.toConfirm(db, CONFIG)), reasons: CONFIG.closedReasons || [] });
    }
    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/confirm-reason$/.test(p)) {
      let id = '';
      try { id = decodeURIComponent(p.split('/')[3]); } catch { return json(res, 400, { error: 'not a person' }); }
      const b = await body(req);
      const r = await npReasons.confirmReason(db, CONFIG, id, { reason: b.reason, note: b.note, by: await actorOf(req, b), at: nowIso() });
      if (r.error) return json(res, r.status || 400, { error: r.error });
      return json(res, 200, r);
    }
    // WRITE FROM EDU@ (HIS PICK 07.12.2026, section 3 option A, src/edusend.js): POST /api/people/<id>/email {text}, behind
    // sign-in and the Academy area like the rest. Off until edu@ is connected with gmail.send: 409, nothing recorded.
    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/email$/.test(p)) {
      let id = '';
      try { id = decodeURIComponent(p.split('/')[3]); } catch { return json(res, 400, { error: 'not a person' }); }
      const b = await body(req, 64 * 1024);
      const r = await eduSend.sendFromEdu(db, id, { text: typeof b.text === 'string' ? b.text : '', by: await actorOf(req, b), followUp: b.followUp === true });
      if (r.status !== 200) return json(res, r.status, { error: r.error });
      // the Agent's draft, if this send came from one: kept as sent, with who sent it and whether they changed it
      try { await agent.markDraftSent(db, id, { draftId: Number.isInteger(Number(b.draftId)) && b.draftId !== null ? Number(b.draftId) : null, by: await actorOf(req, b), text: b.text }); }
      catch { /* a database without the drafts table yet */ }
      return json(res, 200, { ok: true, reply: r.reply, closedAnswer: r.closedAnswer, person: await personRow(id, await actorOf(req, b)) });
    }
    // THE AGENT (phase 1, HIS PICK 15.12.2026, src/agent.js). Fails closed: without ANTHROPIC_API_KEY every route answers 409
    // "The Agent is not connected" and no client is built; drafts also need AGENT_PERSONAL_DATA=on. The analyst panel and
    // Run now are for admins; a draft only fills the edu@ reply box, a person sends it.
    if (req.method === 'GET' && p === '/api/agent') {
      const me = await currentUser(req);
      if (!(me ? me.role === 'admin' : isAdmin(await viewerOf(req, url)))) return json(res, 403, { error: 'Admins only.' });
      return json(res, 200, { state: agent.agentState(), latest: await agent.latestRun(db) });
    }
    if (req.method === 'POST' && p === '/api/agent/run') {
      const b = await body(req);
      const me = await currentUser(req);
      const who = await actorOf(req, b);
      if (!(me ? me.role === 'admin' : isAdmin(who))) return json(res, 403, { error: 'Admins only.' });
      const r = await agent.runAnalyst(db, { by: who });
      if (r.error) return json(res, r.status, { error: r.error });
      return json(res, r.status, { ok: r.status === 200, error: (r.run && r.run.error) || null, latest: await agent.latestRun(db) });
    }
    // ASK INTAKE AGENT (22.12.2026, src/ask.js). Behind the sign-in door and the area gate (Academy). Fails closed: no key =
    // 503 and no call. It reads through seven fixed tools and writes only its ask_log row; a suggestion becomes one Feedback
    // row. The log is for admins.
    if (req.method === 'POST' && p === '/api/ask') {
      const b = await body(req, 64 * 1024);
      const me = await currentUser(req);
      const who = await actorOf(req, b);
      // THE LEVEL (HIS PICK 22.12.2026) comes from the signed session's crm_users id only; nothing in the body or a header
      // can raise it. No session (sign-in off) = user. The queue is the user's role as config lists it.
      const level = askAgent.levelOf(me ? me.id : null);
      const queue = me ? roleOf(me.name) : null;
      const r = await askAgent.ask(db, b, { user: { email: me ? me.email : who }, level, queue,
        years: Array.isArray(b.years) ? b.years : [] });
      if (r.error) return json(res, r.status, { error: r.error });
      const figures = [];
      for (const f of r.answer.figures) {
        const people = await askAgent.namesOf(db, f.ids, { level, queue });
        figures.push({ value: f.value, label: f.label, people, notShown: Math.max(0, Math.min(200, f.ids.length) - people.length) });
      }
      return json(res, 200, { answer: { ...r.answer, figures } });
    }
    if (req.method === 'GET' && p === '/api/ask/state') {
      const s = agent.agentState();
      const me = await currentUser(req);
      return json(res, 200, { connected: s.connected, level: askAgent.levelOf(me ? me.id : null) });
    }
    if (req.method === 'POST' && p === '/api/ask/suggest') {
      const b = await body(req, 16 * 1024);
      const s = askAgent.suggestionBody(b.text);
      if (s.error) return json(res, 400, { error: s.error });
      const saved = await saveFeedback(db, { kind: 'IDEA', body: s.body, path: readPath('#/ask'), screenshot: null, by: await actorOf(req, b), at: nowIso() });
      return json(res, 200, { ok: true, id: saved.id });
    }
    if (req.method === 'GET' && p === '/api/ask/log') {
      const me = await currentUser(req);
      if (!(me ? me.role === 'admin' : isAdmin(await viewerOf(req, url)))) return json(res, 403, { error: 'Admins only.' });
      return json(res, 200, { log: await askAgent.askLog(db) });
    }
    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/draft$/.test(p)) {
      let id = '';
      try { id = decodeURIComponent(p.split('/')[3]); } catch { return json(res, 400, { error: 'not a person' }); }
      const b = await body(req);
      const r = await agent.draftReply(db, id, { by: await actorOf(req, b) });
      if (r.status !== 200) return json(res, r.status, { error: r.error });
      return json(res, 200, { draft: r.draft });
    }
    // DOCUMENT REMINDERS ARE NOT SENT FROM INTAKE (HIS RULE 22.12.2026, "dokumentu iesutinasanas atgadinajumus no intake
    // nesutam"). The Agent step 4 routes (/api/reminders, /api/people/:id/reminder/fill|snooze) were removed; the Documents
    // box on the person page stays, it shows the SIS checklist and sends nothing.
    // Clear on the draft strip: the open draft or handover is put away (kept, status cleared), never deleted
    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/draft\/clear$/.test(p)) {
      let id = '';
      try { id = decodeURIComponent(p.split('/')[3]); } catch { return json(res, 400, { error: 'not a person' }); }
      const b = await body(req);
      return json(res, 200, { ok: true, cleared: await agent.clearDraft(db, id, { by: await actorOf(req, b) }) });
    }
    if (req.method === 'POST' && /^\/api\/intake\/\d+\/undo-auto$/.test(p)) {
      const b = await body(req);
      const r = await mailAuto.undoCard(db, Number(p.split('/')[3]), await actorOf(req, b));
      if (r.error) return json(res, 400, { error: r.error });
      return json(res, 200, r);
    }

    // A PERSON'S COMMENTS (Admissions, 20.10.2026, src/comments.js): History notes and calls somebody wrote, the Notes
    // field and the calls' "What was it about?", newest first, whole text. GET lists them with what the caller may edit;
    // POST {ref, text} edits one: whoever wrote it, or an admin; the Notes field every user. Behind sign-in like the rest.
    if (/^\/api\/people\/[^/]+\/comments$/.test(p) && (req.method === 'GET' || req.method === 'POST')) {
      let id = '';
      try { id = decodeURIComponent(p.split('/')[3]); } catch { return json(res, 400, { error: 'not a person' }); }
      const me = await currentUser(req);
      const b = req.method === 'POST' ? await body(req) : {};
      const who = req.method === 'POST' ? await actorOf(req, b) : await viewerOf(req, url);
      const admin = me ? me.role === 'admin' : isAdmin(who);
      if (req.method === 'POST') {
        const r = await editComment(db, id, { ref: b.ref, text: b.text, by: who === 'unknown user' ? '' : who, admin });
        if (r.error) return json(res, r.status || 400, { error: r.error });
      }
      const rows = await commentsFor(db, id, { viewer: who, admin });
      if (!rows) return json(res, 404, { error: 'not found' });
      return json(res, 200, { rows, viewer: who || null, admin });
    }

    // ------------------------------------------------------------ intake ---
    // The marketing side. Nothing here is connected to a provider: items are
    // pushed in from a fixture file so the flow can be walked through on screen.
    if (req.method === 'GET' && p === '/api/intake') {
      const state = url.searchParams.get('state') || 'new';
      const ranges = scopeRange(url);   // the Inbox by the MESSAGE's arrival (Q45), a set of years (Q59)
      // A WAITING MESSAGE IS NEVER HIDDEN BY THE YEAR (the owner, 09.11.2026, B): one from December still waits in January,
      // whatever the Year picker says; the picker scopes what was handled, set aside or filtered
      const rows = await listInbound(db, { state, ranges: state === 'new' ? null : ranges });
      const [inRx, rxArgs] = ranges ? rangesSql('received_at', ranges) : ['1 = 1', []];
      const inState = async (st) => (await db.prepare(`SELECT COUNT(*) n FROM inbound WHERE state = ? AND ${st === 'new' ? '1 = 1' : inRx}`)
        .get(st, ...(st === 'new' ? [] : rxArgs))).n;
      return json(res, 200, {
        rows, state,
        counts: {
          new: await inState('new'),
          qualified: await inState('qualified'),
          archived: await inState('archived'),
          filtered: await inState('filtered'),
          aged: await agedCount(db),   // waiting ones, every year (B, 09.11.2026)
        },
        levels: CONFIG.qualification.levels,
        routing: CONFIG.routing,
        archiveReasons: CONFIG.intake.archiveReasons,   // one rule (14.10.2026): Set aside = one of these four
        marks: CONFIG.intake.marks,                     // the three that also mark the number or address
        ageing: CONFIG.ageing,
        // 16.10.2026: today's calls from people already in Intake (no card of their own); only on the waiting Inbox
        callsToday: state === 'new' ? await callsTodayFromPeople(db) : [],
      });
    }

    // Handled this week and last week (the owner's pick C, 09.11.2026): src/intake.js listHandled
    if (req.method === 'GET' && p === '/api/intake/handled') {
      return json(res, 200, await listHandled(db, { older: url.searchParams.get('older') === '1', ranges: scopeRange(url),
        limit: url.searchParams.get('limit') }));
    }

    if (req.method === 'POST' && p === '/api/intake/demo') {
      const now = Date.now();
      let added = 0;
      for (const f of FIXTURES.items) {
        const r = await receive(db, { ...f, source: 'demo', receivedAt: new Date(now - f.hoursAgo * 3600000).toISOString() });
        if (!r.duplicate) added++;
      }
      return json(res, 200, { ok: true, added, total: (await db.prepare('SELECT COUNT(*) n FROM inbound').get()).n });
    }

    // One button that builds the whole V1 story, deterministically, so a review
    // always sees the same screens. No provider is contacted.
    if (req.method === 'POST' && p === '/api/demo/scenario') {
      // Replaces or empties the WHOLE database. With sign-in on this copy holds real people,
      // so only an admin may, as with /api/console/mode. Any signed-in user could before
      // (found 28.09.2026: the shared Admissions account emptied a copy with one request).
      if (AUTH_ON && !(await adminOf(req))) return json(res, 403, { error: 'replacing the database is for admins only' });
      await loadDataset('empty');
      ACTIVITY.length = 0;
      await runFullDemo(db);                                   // the older channel walk-through
      const now = Date.now();
      for (const f of FIXTURES.items) {
        await receive(db, { ...f, source: 'demo', receivedAt: new Date(now - f.hoursAgo * 3600000).toISOString() });
      }
      const script = [
        { extId: 'ig_msg_0002', as: 'lead', by: 'Tetiana', confirm: ['interest', 'start', 'education', 'question'],
          next: 'Send the admission terms and the price',
          note: 'Wants Navigation, finished secondary school, asking about the price' },
        { extId: 'fb_msg_0003', as: 'lead', by: 'Tetiana', confirm: ['interest'],
          next: 'Send the programme description',
          note: 'Asked for programme information' },
        { extId: 'wa_msg_0008', as: 'lead', by: 'Tetiana', confirm: ['interest', 'education', 'question', 'phone'],
          next: 'Call and establish interest',
          note: 'Wind turbine programme, finished school, asking when they could start' },
        { extId: 'li_msg_0006', as: 'lead', by: 'Tetiana', confirm: ['interest'],
          next: 'Answer the question',
          note: 'Marine engineering, asked which documents are needed' },
        { extId: 'fb_msg_0009', as: 'unclear', by: 'Tetiana', confirm: [],
          next: 'Call and establish interest',
          note: 'Asked if the course is open but did not say which one' },
      ];
      const out = [];
      const refused = [];
      for (const step of script) {
        const row = await db.prepare('SELECT id FROM inbound WHERE external_id = ?').get(step.extId);
        if (!row) continue;
        // These are demo people who genuinely are different people, so the walk-through
        // says so rather than tripping the duplicate rule it is meant to demonstrate.
        const r = await qualify(db, row.id, { qualification: step.as, createPerson: true,
          by: step.by, note: step.note, confirmFields: step.confirm,
          nextAction: step.next, differentPerson: true });
        // The return value is READ. This loop used to push whatever came back and
        // report its length as a success count, so when the gates started refusing
        // every step the demo still announced 'qualified: 5' with nothing qualified.
        if (r && r.ok) out.push(r); else refused.push({ extId: step.extId, error: r && r.error });
      }
      if (refused.length) {
        return json(res, 500, { error: 'the demo walk-through could not complete', refused });
      }
      for (const [extId, reason] of [['ig_msg_0005', 'Not a prospective student']]) {
        const row = await db.prepare('SELECT id FROM inbound WHERE external_id = ?').get(extId);
        if (row) await archive(db, row.id, { reason, by: 'Tetiana' });
      }
      // one person carried the whole way, so the funnel has an end as well as a start
      const hot = await db.prepare("SELECT id FROM people WHERE qualification = 'lead' ORDER BY id LIMIT 1").get();
      if (hot) {
        for (const st of [CONFIG.stageRoles.application, CONFIG.stageRoles.admitted]) {
          const before = (await db.prepare('SELECT status FROM people WHERE id = ?').get(hot.id)).status;
          await db.prepare('UPDATE people SET status = ? WHERE id = ?').run(st, hot.id);
          await logEvent(db, { personId: hot.id, kind: 'status', direction: 'note', at: nowIso(),
            origin: MANUAL, actor: 'Ieva', subject: `Status: ${before} -> ${st}`,
            body: 'moved by Admissions', field: 'status', oldValue: before, newValue: st });
        }
        await db.prepare('UPDATE people SET admitted_at = ? WHERE id = ?').run(nowIso(), hot.id);
        await db.prepare('INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES (?,?,?,?,?)')
          .run(hot.id, 'Collect the medical certificate',
            new Date(Date.now() - 2 * 86400000).toISOString(), 'Admissions', nowIso());
      }
      const warm = await db.prepare("SELECT id FROM people WHERE qualification = 'unclear' ORDER BY id LIMIT 1").get();
      if (warm) await db.prepare('INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES (?,?,?,?,?)')
        .run(warm.id, 'Send the programme description', new Date(Date.now() + 86400000).toISOString(),
          'Marketing', nowIso());
      // so the badge still tells the truth after a reload
      DATASET = { dataset: 'demo', people: (await db.prepare('SELECT COUNT(*) n FROM people').get()).n,
        selection: 'the deterministic V1 walk-through: channels, intake, qualification, one admission' };
      return json(res, 200, { ok: true,
        people: DATASET.people,
        inbound: (await db.prepare('SELECT COUNT(*) n FROM inbound').get()).n,
        qualified: out.length });
    }

    // THE APPLICATION FAST PATH (30.09.2026, src/sync.js receiveSisApplication). A public URL: the
    // header x-crm-application-secret must equal SIS_APPLICATION_SECRET, set in Vercel by Ritvars.
    // No value configured refuses everything. The secret is never echoed, logged or stored.
    if (req.method === 'POST' && p === '/api/intake/application') {
      const want = Buffer.from(String(process.env.SIS_APPLICATION_SECRET || ''));
      const got = Buffer.from(String(req.headers['x-crm-application-secret'] || ''));
      if (!want.length || want.length !== got.length || !crypto.timingSafeEqual(want, got)) {
        return json(res, 401, { error: 'this application was not accepted' });
      }
      const r = await receiveSisApplication(db, await body(req));
      if (!r.ok) return json(res, r.status, { error: r.error });
      return json(res, 200, r);
    }

    // MAYBE THE SAME PERSON (Admissions, 21.10.2026, src/samepeople.js): the other open records that look like this person, and
    // "Not the same", which writes the pair down so the line never shows again for those two.
    if (req.method === 'GET' && /^\/api\/people\/[^/]+\/maybe-same$/.test(p)) {
      let id;
      try { id = decodeURIComponent(p.split('/')[3]); } catch { return json(res, 400, { error: 'not a person' }); }
      const r = await samepeople.maybeSame(db, id);
      return r ? json(res, 200, r) : json(res, 404, { error: 'not found' });
    }
    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/not-same$/.test(p)) {
      const b = await body(req);
      const r = await samepeople.notSame(db, p.split('/')[3], b.otherId, await actorOf(req, b));
      if (r.error) return json(res, r.error === 'not found' ? 404 : 400, { error: r.error });
      return json(res, 200, r);
    }
    // WITH THE SIS (Admissions, 21.10.2026, the owner's pick A): the third answer where a next step is chosen. No date: the step
    // being done is closed with how it went (as Done does), any other open step is closed, and the person is handed to the
    // SIS (sis_handoff_at, once), so they count as With the SIS - never overdue, never "no next step".
    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/with-sis$/.test(p)) {
      const id = p.split('/')[3];
      const b = await body(req);
      const person = await db.prepare('SELECT id, status, sis_handoff_at FROM people WHERE id = ?').get(id);
      if (!person) return json(res, 404, { error: 'not found' });
      const by = await actorOf(req, b);
      const now = nowIso();
      if (b.taskId != null) {
        const t = await db.prepare('SELECT * FROM tasks WHERE id = ? AND person_id = ? AND done_at IS NULL').get(Number(b.taskId), id);
        if (!t) return json(res, 400, { error: 'That step is already done, or it belongs to someone else.' });
        await db.prepare('UPDATE tasks SET done_at = ?, outcome = ? WHERE id = ?').run(now, b.outcome || 'Done', t.id);
        await logEvent(db, { personId: id, kind: 'task', channel: 'phone', direction: 'note', at: now, origin: MANUAL, actor: by || t.owner,
          subject: `${t.label}: ${b.outcome || 'done'}`, body: b.note || '' });
        await db.prepare('UPDATE people SET last_contact_at = ? WHERE id = ?').run(now, id);
        await advanceStatus(id, t.label, now);
      }
      for (const t of await db.prepare('SELECT id FROM tasks WHERE person_id = ? AND done_at IS NULL').all(id)) {
        await db.prepare('UPDATE tasks SET done_at = ?, outcome = ? WHERE id = ?').run(now, 'With the SIS', t.id);
      }
      if (!person.sis_handoff_at) {
        await db.prepare('UPDATE people SET sis_handoff_at = ? WHERE id = ?').run(now, id);
        await logEvent(db, { personId: id, kind: 'status', direction: 'note', at: now, origin: MANUAL, actor: by,
          subject: 'With the SIS' });
      }
      return json(res, 200, { ok: true, person: await personRow(id, by) });
    }
    // SENT TO AGENT (Admissions 08.12 + 10.12.2026, his pick 10.12 "Yes, build this"): a fourth answer next to With the SIS. No date: the
    // step being done closes with how it went, every other open step closes, the person is marked sent to an agent (agent_at, the
    // agent's name if typed) with a History line. They stay in Intake at their stage - not Not proceeding - and leave Due.
    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/to-agent$/.test(p)) {
      const id = p.split('/')[3];
      const b = await body(req);
      const person = await db.prepare('SELECT id, status, agent_at FROM people WHERE id = ?').get(id);
      if (!person) return json(res, 404, { error: 'not found' });
      // audit 10.12.2026: one mark per person (no second History line), and never on somebody finished or closed
      if (person.agent_at) return json(res, 409, { error: 'Already sent to an agent. Undo it first to change it.' });
      if (['Admitted', 'Not proceeding'].includes(person.status)) {
        return json(res, 400, { error: `${person.status}: Sent to agent does not apply.` });
      }
      const agent = String(b.agent || '').replace(/\s+/g, ' ').trim().slice(0, 80) || null;
      const by = await actorOf(req, b);
      const now = nowIso();
      if (b.taskId != null) {
        const t = await db.prepare('SELECT * FROM tasks WHERE id = ? AND person_id = ? AND done_at IS NULL').get(Number(b.taskId), id);
        if (!t) return json(res, 400, { error: 'That step is already done, or it belongs to someone else.' });
        await db.prepare('UPDATE tasks SET done_at = ?, outcome = ? WHERE id = ?').run(now, b.outcome || 'Done', t.id);
        await logEvent(db, { personId: id, kind: 'task', channel: 'phone', direction: 'note', at: now, origin: MANUAL, actor: by || t.owner,
          subject: `${t.label}: ${b.outcome || 'done'}`, body: b.note || '' });
        await db.prepare('UPDATE people SET last_contact_at = ? WHERE id = ?').run(now, id);
        await advanceStatus(id, t.label, now);
      }
      await mailAuto.markSentToAgent(db, id, { agent, by, at: now, origin: MANUAL });   // src/mailauto.js: the one place that marks it
      return json(res, 200, { ok: true, person: await personRow(id, by) });
    }
    // UNDO SENT TO AGENT (his pick 10.12.2026 "Yes, add undo"): the mark goes, with a History line. Closed steps stay closed (they
    // were done); with no open step the person is back on "No next step", so somebody plans one.
    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/not-agent$/.test(p)) {
      const id = p.split('/')[3];
      const b = await body(req);
      const person = await db.prepare('SELECT id, agent_at, agent_name FROM people WHERE id = ?').get(id);
      if (!person) return json(res, 404, { error: 'not found' });
      if (!person.agent_at) return json(res, 400, { error: 'This person is not marked as sent to an agent.' });
      const by = await actorOf(req, b);
      await db.prepare('UPDATE people SET agent_at = NULL, agent_name = NULL WHERE id = ?').run(id);
      await logEvent(db, { personId: id, kind: 'status', direction: 'note', at: nowIso(), origin: MANUAL, actor: by,
        subject: 'No longer with an agent', body: person.agent_name ? `Was: ${person.agent_name}` : '' });
      return json(res, 200, { ok: true, person: await personRow(id, by) });
    }

    // "Same person as..." on a person the SIS created (30.09.2026, src/sync.js mergeSisDuplicate).
    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/merge-into$/.test(p)) {
      const b = await body(req);
      const r = await mergeSisDuplicate(db, p.split('/')[3], b.targetId, { by: await actorOf(req, b) });
      if (!r.ok) return json(res, r.error === 'not found' ? 404 : 400, { error: r.error });
      return json(res, 200, r);
    }

    // ------------------------------------------------- Gmail option B (01.10.2026) --
    // "Sign in once as edu@ and approve read-only access" (Ritvars chose B, 01.10.2026).
    // An admin asks for a link (48 hours). Whoever holds edu@'s password opens it, signs in
    // as edu@ and approves gmail.readonly; that person needs no Intake account. Google comes
    // back to the sign-in address it already knows (GOOGLE_REDIRECT_URI), so nothing has to
    // be registered in Google Cloud. Only edu@novikontas.org is ever kept. The refresh token
    // is stored encrypted (lib/gmail.js); nothing secret goes in a URL, a reply or a log.
    if (req.method === 'GET' && p === '/api/admin/gmail/status') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      return json(res, 200, await gmailStatus());
    }
    // GET, so an admin can simply open it while signed in; a page shows the link to pass on.
    if (req.method === 'GET' && p === '/api/admin/gmail/link') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      if (!process.env.CRM_SESSION_SECRET) return json(res, 503, { error: 'CRM_SESSION_SECRET is not set' });
      const c = gmailB.oauthClient(process.env);
      if (!c.ok || !process.env.GOOGLE_REDIRECT_URI) {
        return json(res, 503, { error: c.ok ? 'GOOGLE_REDIRECT_URI is not set' : c.why });
      }
      const exp = Date.now() + GMAIL_INVITE_HOURS * 3600 * 1000;
      const invite = signFlow({ purpose: 'gmail-invite', exp }, process.env.CRM_SESSION_SECRET);
      // From PUBLIC_BASE_URL, never the Host header the caller sent (L8, 07.10.2026; src/systempages.js).
      const base = inviteOrigin(req);
      if (!base) return json(res, 503, { error: 'PUBLIC_BASE_URL is not set' });
      const link = `${base}/api/auth/gmail/connect?invite=${invite}`;
      if (url.searchParams.get('format') === 'json') {
        return json(res, 200, { mailbox: gmailB.MAILBOX, link, expires: new Date(exp).toISOString() });
      }
      const until = new Date(exp).toLocaleString('en-GB', { timeZone: 'Europe/Riga', dateStyle: 'medium', timeStyle: 'short' });
      return gmailPage(res, 200, true, `Link for ${gmailB.MAILBOX}, valid until ${until} (Riga):<br><br>`
        + `<input readonly style="width:100%;font:14px monospace;padding:8px" onclick="this.select()" value="${htmlEscape(link)}">`, 'Gmail link');
    }
    // THE ADMISSIONS SHEET PULL (Q89, 12.10.2026). Admins only, behind sign-in: no new open route.
    // GET /api/admin/sheet-pull         the page: connected or not, the last pull, the weekly count, Pull now
    // GET /api/admin/sheet-pull?format=json   the same as data
    // GET /api/admin/sheet-pull/connect  an admin approves read-only access once with their own account (Q89b)
    // POST /api/admin/sheet-pull/disconnect  deletes the stored sign-in
    // POST /api/admin/sheet-pull/run     Pull now. Reads the sheet, never writes to it.
    if (p === '/api/admin/sheet-pull' || p.startsWith('/api/admin/sheet-pull/')) {
      const sheetAdmin = await adminOf(req);
      if (!sheetAdmin) return refuseNotAdmin(res);
      if (req.method === 'GET' && p === '/api/admin/sheet-pull/connect') {
        if (!process.env.CRM_SESSION_SECRET || !process.env.GOOGLE_REDIRECT_URI) return gmailPage(res, 503, false, 'The sheet cannot be connected on this copy yet.');
        const state = crypto.randomBytes(24).toString('base64url');
        const who = sheetAdmin.email ? String(sheetAdmin.email).toLowerCase() : null;
        const flow = signFlow({ state, purpose: 'sheetpull', who, exp: Date.now() + FLOW_MINUTES * 60 * 1000 }, process.env.CRM_SESSION_SECRET);
        const to = sheetB.consentUrl({ env: process.env, state, redirectUri: process.env.GOOGLE_REDIRECT_URI, hint: who || sheetB.OWNER });
        if (!to) return gmailPage(res, 503, false, 'The Google client is not set on this copy.');
        res.writeHead(302, { location: to, 'cache-control': 'no-store', 'set-cookie': flowCookie(flow, FLOW_MINUTES) });
        return res.end();
      }
      if (req.method === 'POST' && p === '/api/admin/sheet-pull/disconnect') {
        await sheetB.forgetSheetToken(db);
        res.writeHead(303, { location: '/api/admin/sheet-pull', 'cache-control': 'no-store' });
        return res.end();
      }
      if (req.method === 'POST' && p === '/api/admin/sheet-pull/run') {
        let out;
        try { out = await pullSheet(db, { env: process.env, cfg: CONFIG, edu: eduAlias }); }
        catch (err) { out = { ok: false, ran: false, error: 'the pull failed: ' + String(err && err.message || err).slice(0, 200) }; }
        // the button on the page (a form) comes back to the page, which shows the result line; code still gets JSON
        if (!/application\/json/.test(String(req.headers.accept || '')) && /text\/html/.test(String(req.headers.accept || ''))) {
          if (!out.ok || !out.ran) SHEET_PULL_SAID = out.why || out.error || 'the pull did not run';
          res.writeHead(303, { location: '/api/admin/sheet-pull', 'cache-control': 'no-store' });
          return res.end();
        }
        return json(res, 200, out);
      }
      if (req.method === 'GET' && p === '/api/admin/sheet-pull') {
        const connected = Boolean(await sheetB.loadSheetToken(db, process.env));
        const who = connected ? await sheetB.loadSheetAccount(db) : null;
        const counts = await sheetCounts(db);
        const data = { owner: sheetB.OWNER, on: (CONFIG.sheetPull || {}).on !== false, connected, account: who && who.account, ...counts };
        if (url.searchParams.get('format') === 'json') return json(res, 200, data);
        return sheetPullPage(res, data);
      }
      return json(res, 404, { error: 'not found' });
    }
    // GET /api/admin/notify/connect - opened once, signed in as an admin, to let Intake email new
    // feedback from ritvars.vilcins@novikontas.org (04.10.2026). Google asks to Allow "send email".
    if (req.method === 'GET' && p === '/api/admin/notify/connect') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      if (!process.env.CRM_SESSION_SECRET || !process.env.GOOGLE_REDIRECT_URI) return gmailPage(res, 503, false, 'Email cannot be connected on this copy yet.');
      const state = crypto.randomBytes(24).toString('base64url');
      const flow = signFlow({ state, purpose: 'notify', exp: Date.now() + FLOW_MINUTES * 60 * 1000 }, process.env.CRM_SESSION_SECRET);
      const to = notify.consentUrl({ env: process.env, state, redirectUri: process.env.GOOGLE_REDIRECT_URI });
      if (!to) return gmailPage(res, 503, false, 'The Google client is not set on this copy.');
      res.writeHead(302, { location: to, 'cache-control': 'no-store', 'set-cookie': flowCookie(flow, FLOW_MINUTES) });
      return res.end();
    }
    // The email filter over what already waits in the Inbox (popup A, 01.10.2026). Admins only.
    // Q31: the widened filter over every channel's waiting rows. GET says what it WOULD move and moves
    // nothing; POST with {"apply": true} moves them. On production only on the owner's yes.
    if (p === '/api/admin/inbox/refilter' && (req.method === 'GET' || req.method === 'POST')) {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      const b = req.method === 'POST' ? await body(req) : {};
      return json(res, 200, { ok: true, ...(await refilterOpen(db, { apply: req.method === 'POST' && b.apply === true })) });
    }
    // Q92 (14.10.2026): the phone items that waited from before calls were live, set aside ONCE. Admins only. GET says how
    // many it would set aside (?before=YYYY-MM-DD) and moves nothing; POST {"before": "...", "apply": true} does it, logged.
    if (p === '/api/admin/inbox/old-calls' && (req.method === 'GET' || req.method === 'POST')) {
      const admin = await adminOf(req);
      if (!admin) return refuseNotAdmin(res);
      const b = req.method === 'POST' ? await body(req) : {};
      const r = await setAsideOldCalls(db, { before: req.method === 'POST' ? b.before : url.searchParams.get('before'),
        apply: req.method === 'POST' && b.apply === true, by: await actorOf(req, b) });
      if (r.error) return json(res, 400, r);
      return json(res, 200, { ok: true, ...r });
    }
    // Rethink (14.10.2026): the calls set aside only because their number was once marked "Not Admissions" come back.
    // Admins only; GET counts, POST {"apply": true} brings them back, logged.
    if (p === '/api/admin/inbox/release-not-admissions' && (req.method === 'GET' || req.method === 'POST')) {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      const b = req.method === 'POST' ? await body(req) : {};
      const r = await releaseNotAdmissions(db, { apply: req.method === 'POST' && b.apply === true, by: await actorOf(req, b) });
      if (r.error) return json(res, 400, r);
      return json(res, 200, { ok: true, ...r });
    }
    // The edu@ email rule over the email cards already waiting (one-off, the owner 16.10.2026). Admins only. GET is the
    // PREVIEW: counts and card numbers, no names, nothing changes. POST {"apply": true} sets aside what it listed, logged.
    if (p === '/api/admin/inbox/email-rule' && (req.method === 'GET' || req.method === 'POST')) {
      const admin = await adminOf(req);
      if (!admin) return refuseNotAdmin(res);
      const b = req.method === 'POST' ? await body(req) : {};
      const r = await emailRuleOnWaitingLive(db, { apply: req.method === 'POST' && b.apply === true, by: await actorOf(req, b) });
      if (r.error) return json(res, 400, r);
      return json(res, 200, { ok: true, ...r });
    }
    // LAST CALL (HIS PLAN 14.12.2026; src/tcgopass.js lastCall). Admins only. GET is the DRY RUN: every director with something open,
    // his counts and the email word for word (?view=html reads as a page); nothing is sent. POST {"send": true} sends, only on the
    // owner's word "sūti", each director at most once.
    // THE LAST ROUND LETTER (his pick 16.12.2026): the same route with letter "round" (GET ?letter=round, POST {"letter": "round"});
    // the recipients are read from the lists at the time of the call. Without a letter it is the 14.12 last call, as before.
    // THE FRIDAY AUTO-WAIVER, DRY RUN (his pick 16.12.2026; src/tcmylist.js autoWaiver, run by the go-reminders cron). Admins only, GET only:
    // how many contacts per director would go to Waiver at Fri 18.12 10:00, and what stays. Reads only, writes nothing.
    if (p === '/api/admin/tc/go/auto-waiver') {
      const admin = await adminOf(req);
      if (!admin) return refuseNotAdmin(res);
      if (req.method !== 'GET') return json(res, 405, { error: 'Read only: GET.' });
      return json(res, 200, await tcmylist.autoWaiverDryRun(db));
    }
    if (p === '/api/admin/tc/go/last-call' && (req.method === 'GET' || req.method === 'POST')) {
      const admin = await adminOf(req);
      if (!admin) return refuseNotAdmin(res);
      const b = req.method === 'POST' ? await body(req) : {};
      const letter = String((req.method === 'POST' ? b.letter : url.searchParams.get('letter')) || 'final');
      if (!Object.hasOwn(tcgopass.LETTERS, letter)) return json(res, 400, { error: 'There is no such letter.' });
      // the last round letter goes to everyone the Friday auto-waiver would move contacts for (the same function); the last call as before
      const open = letter === 'round' ? await tcmylist.autoWaiverOpen(db) : (code) => tcmylist.openCounts(db, code);
      const send = req.method === 'POST' && b.send === true ? (await import('../lib/notify.js')).sendMail : null;
      const r = await tcgopass.lastCall(db, open, send ? (mail) => send(db, mail) : null, new Date(), letter);
      if (req.method === 'GET' && url.searchParams.get('view') === 'html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(tcgopass.lastCallPage(r, htmlEscape));
      }
      return json(res, 200, { ok: true, ...r });
    }
    // THE TILDA CARDS ALREADY WAITING (patch 190, one-off; src/sync.js rereadTildaCards). Admins only. GET is the PREVIEW:
    // card numbers, nothing changes. POST {"apply": true} reads each again from edu@ and files the form as a proper card.
    if (p === '/api/admin/inbox/tilda-reread' && (req.method === 'GET' || req.method === 'POST')) {
      const admin = await adminOf(req);
      if (!admin) return refuseNotAdmin(res);
      const b = req.method === 'POST' ? await body(req) : {};
      const r = await rereadTildaCards(db, { apply: req.method === 'POST' && b.apply === true, by: await actorOf(req, b) });
      if (r.error) return json(res, 400, r);
      return json(res, 200, { ok: true, ...r });
    }
    // ONE NAME PER PROGRAMME (one-off, the owner 16.10.2026; src/programmes.js). Admins only. GET is the PREVIEW: old -> new
    // counts per table and person ids, no names, nothing changes. POST {"apply": true} rewrites them, each person's change
    // a machine edit in their History. A second apply finds nothing.
    if (p === '/api/admin/people/programme-names' && (req.method === 'GET' || req.method === 'POST')) {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      const b = req.method === 'POST' ? await body(req) : {};
      const r = await programmeNamesRepair(db, { apply: req.method === 'POST' && b.apply === true, by: await actorOf(req, b) });
      if (r.error) return json(res, 400, r);
      return json(res, 200, { ok: true, ...r });
    }
    // Retired 05.10.2026 (Q31): it moved rows without saying first what it would move.
    if (req.method === 'POST' && p === '/api/admin/gmail/refilter') {
      return json(res, 410, { error: 'retired: it moved rows without a preview',
        use: 'GET /api/admin/inbox/refilter to see what would move, then POST it with {"apply": true}' });
    }
    if (req.method === 'POST' && p === '/api/admin/gmail/disconnect') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      await gmailB.forgetGmailRefreshToken(db);
      return json(res, 200, { ok: true, ...(await gmailStatus()) });
    }

    if (req.method === 'POST' && p === '/api/intake/receive') {
      const b = await body(req);
      if (!b.channel) return json(res, 400, { error: 'channel is required' });
      return json(res, 200, await receive(db, { ...b, source: b.source || 'manual' }));
    }

    if (req.method === 'POST' && /^\/api\/intake\/\d+\/qualify$/.test(p)) {
      const id = Number(p.split('/')[3]);
      const b = await body(req);
      const r = await qualify(db, id, { ...b, by: await actorOf(req, b) });
      if (r.error) return json(res, 400, r);
      // Aigars's complaint was "I do two steps and nothing happens": the row
      // vanished and nothing said where the person went. The answer to that is
      // not another screen, it is telling the caller the outcome, so the Inbox
      // can say it. Additive only - intake.qualify() is untouched.
      if (r.personId) {
        const person = await db.prepare(`SELECT id, name, status, owner, programme FROM people WHERE id = ?`).get(r.personId);
        const task = await db.prepare(`SELECT label, due_at FROM tasks
          WHERE person_id = ? AND done_at IS NULL ORDER BY due_at LIMIT 1`).get(r.personId);
        r.landed = person ? { ...person, next: task ? task.label : null,
          dueAt: task ? task.due_at : null } : null;
      }
      return json(res, 200, r);
    }

    // "Set aside: a way back" (07.10.2026). Every user, the same rule as Set aside.
    // HIS PICK 22.12.2026 (B): Reply on Instagram / Messenger from the Inbox card (src/metareply.js). Signed in only (this
    // path is not in the open allow-list); no Page token = nothing sent; outside Meta's 24 hours = nothing sent.
    if (req.method === 'POST' && /^\/api\/intake\/\d+\/meta-reply$/.test(p)) {
      const b = await body(req);
      const r = await sendMetaReply(db, { inboundId: Number(p.split('/')[3]), text: b.text, by: await actorOf(req, b) });
      if (r.error) return json(res, r.status || 400, { error: r.error, notConnected: Boolean(r.notConnected), window: r.window || null });
      return json(res, 200, r);
    }

    if (req.method === 'POST' && /^\/api\/intake\/\d+\/bring-back$/.test(p)) {
      const id = Number(p.split('/')[3]);
      const b = await body(req);
      const r = await bringBack(db, id, { by: await actorOf(req, b) });
      if (r.error) return json(res, r.error === 'not found' ? 404 : 400, r);
      return json(res, 200, r);
    }

    // Set aside: {"reason": one of config intake.archiveReasons} (one rule on every card, 14.10.2026). No free text.
    if (req.method === 'POST' && /^\/api\/intake\/\d+\/archive$/.test(p)) {
      const id = Number(p.split('/')[3]);
      const b = await body(req);
      const r = await archive(db, id, { reason: b.reason, by: await actorOf(req, b) });
      if (r.error) return json(res, 400, r);
      const row = await db.prepare('SELECT contact_name, contact_handle, contact_phone FROM inbound WHERE id = ?').get(id);
      // a call card has only its number (Q92): the receipt names the number, not "it"
      r.landed = { archived: true, who: row ? (row.contact_name || row.contact_handle || row.contact_phone || 'it') : 'it',
        reason: r.reason || null };
      return json(res, 200, r);
    }

    // A mark on the card's number and address (14.10.2026): {"mark": "Supplier or vendor" | "Internal" | "Spam"}.
    // Remove mark: POST .../unmark. Every user, the same rule as Set aside; both logged in inbound_history.
    if (req.method === 'POST' && /^\/api\/intake\/\d+\/(mark|unmark)$/.test(p)) {
      const id = Number(p.split('/')[3]);
      const b = await body(req);
      const by = await actorOf(req, b);
      const r = p.endsWith('/unmark') ? await removeMark(db, id, { by }) : await setMark(db, id, { mark: b.mark, by });
      if (r.error) return json(res, r.error === 'not found' ? 404 : 400, r);
      return json(res, 200, r);
    }

    // "What was it about?" on an answered call (14.10.2026): {"note": "one line"}. Behind sign-in like every route here.
    if (req.method === 'POST' && /^\/api\/calls\/[^/]+\/note$/.test(p)) {
      let callId = '';
      try { callId = decodeURIComponent(p.split('/')[3]); } catch { return json(res, 400, { error: 'not a call' }); }
      const b = await body(req);
      const r = await setCallNote(db, callId, { note: b.note, by: await actorOf(req, b) });
      if (r.error) return json(res, r.error === 'not found' ? 404 : 400, r);
      return json(res, 200, r);
    }
    // CALLED BACK on a missed call (20.11.2026, his pick): one click records who and when. Behind sign-in like every route here.
    if (req.method === 'POST' && /^\/api\/calls\/[^/]+\/called-back$/.test(p)) {
      let callId = '';
      try { callId = decodeURIComponent(p.split('/')[3]); } catch { return json(res, 400, { error: 'not a call' }); }
      const b = await body(req);
      const r = await setCalledBack(db, callId, { by: await actorOf(req, b) });
      if (r.error) return json(res, r.error === 'not found' ? 404 : 400, r);
      return json(res, 200, r);
    }

    // Notifications, in the only shape that works without a login: what is
    // waiting for the person you are acting as. An admin is not notified - they
    // are shown who has what waiting, which is the question they actually ask.
    if (req.method === 'GET' && p === '/api/waiting') {
      const who = await viewerOf(req, url);
      const role = roleOf(who);
      if (isAdmin(who)) {
        return json(res, 200, { actor: who, isAdmin: true, byRole: await waitingByRole(db),
          note: 'An admin sees every queue. Nothing is addressed to them personally.' });
      }
      return json(res, 200, {
        actor: who, isAdmin: false, role,
        mine: role ? await waitingFor(db, role) : { role: null, intake: 0, leads: 0, overdue: 0, aged: 0, total: 0 },
        note: 'You are shown what is routed to your role. A contact nobody can read yet never reaches Admissions.',
      });
    }

    // ------------------------------------------------------------ exports ---
    // The same report, four ways out. Nothing here is a new number: every row
    // comes from the funnel the screen shows.
    if (req.method === 'GET' && /^\/api\/export\/funnel\.(csv|xlsx|pdf|gsheet)$/.test(p)) {
      const fmt = p.split('.').pop();
      const f = await funnel(db);
      const rows = [
        ['Section', 'Item', 'Count'],
        ...f.steps.map((x) => ['Funnel', x.step, x.count]),
        ...f.byStage.map((x) => ['Stage', x.stage, x.people]),
        ...f.byStage.map((x) => ['Stage without a next step', x.stage, x.stuck]),
        ...f.byChannel.map((x) => ['Channel contacts', channelLabel(x.channel), x.contacts]),
        ...f.byChannel.map((x) => ['Channel leads', channelLabel(x.channel), x.leads]),
        ...f.dropOut.map((x) => ['Why people left', x.reason, x.n]),
        ['Attention', 'Late: not answered in the working day', f.agedInbound],
        ['Attention', 'Overdue actions', f.overdueActions],
        ['Attention', 'Active with no next step', f.noNextAction],
        ['Filtered', 'Obvious sales pitches never shown', f.filtered],
      ];
      const stamp = localDate();
      const csv = rows.map((r) => r.map((c) => {
        const v = String(c ?? '');
        return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
      }).join(',')).join('\r\n');

      if (fmt === 'csv' || fmt === 'gsheet') {
        // Google Sheets imports a CSV directly, so the honest answer for
        // "Google Sheets" in a local prototype is the same file it would import.
        res.writeHead(200, {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="academy-crm-report-${stamp}.csv"`,
        });
        return res.end('\uFEFF' + csv);
      }
      if (fmt === 'xlsx') {
        // A real workbook: src/xlsx.js writes the zip the format needs.
        res.writeHead(200, { 'content-type': XLSX_TYPE,
          'content-disposition': `attachment; filename="academy-crm-report-${stamp}.xlsx"` });
        return res.end(rowsToXlsx(rows, { bold: [0], sheetName: 'Funnel', title: 'Intake funnel' }));
      }
      // PDF: a minimal single-page document written by hand, no library.
      const lines = rows.map((r) => `${r[0]} | ${r[1]} | ${r[2]}`);
      return res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="academy-crm-report-${stamp}.pdf"`,
      }), res.end(simplePdf(`Intake report ${stamp}`, lines));
    }

    if (req.method === 'GET' && p === '/api/funnel') {
      return json(res, 200, await funnel(db));
    }

    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/sis$/.test(p)) {
      const id = p.split('/')[3];
      const b = await body(req);
      const r = await handoffToSis(db, id, await actorOf(req, b));
      return r.error ? json(res, 400, r) : json(res, 200, r);
    }

    // ----------------------------------------------------------- history ---
    // Backlog 10, 11, 12: one log, both origins, admins only.
    // THE META REVIEWER'S INBOX (27.11.2026; src/review.js). The area gate lets only an account with 'review' here, and a
    // reviewer-only account nowhere else. Read-only: anything but GET is refused.
    if (p === '/api/review/inbox' || /^\/api\/review\/inbox\/\d+$/.test(p)) {
      if (req.method !== 'GET') return json(res, 405, { error: 'read-only' });
      const rvMe = await currentUser(req);
      if (rvMe && rvMe.reviewLink) await rvlink.logUse(db, rvMe.reviewLink, p);   // every use of the reviewer link, logged
      if (p === '/api/review/inbox') return json(res, 200, { ok: true, threads: await reviewInbox(db) });
      const t = await reviewThread(db, p.split('/')[4]);
      return t ? json(res, 200, { ok: true, thread: t }) : json(res, 404, { error: 'not found' });
    }

    if (req.method === 'GET' && p === '/api/whoami') {
      // NEVER fall back to the first name in the config. With sign-in on and
      // nobody signed in, this route reported the caller as "Ieva" - an identity
      // nobody had proved, on the one route whose whole job is to say who you are.
      const who = AUTH_ON ? ((await currentUser(req)) || {}).name || '' : (await viewerOf(req, url) || USER_NAMES[0] || '');
      return json(res, 200, {
        actor: who, role: roleOf(who), isAdmin: isAdmin(who), known: isKnownPerson(who),
        users: USERS, admins: ADMINS, roles: CONFIG.owners || [],
        authentication: false,
        roleIsNotAPerson: 'The owner of a record is a ROLE (Admissions). The actor on a history entry is a PERSON (Ieva). A real login has to identify the person.',
        honesty: CONFIG.historyHonesty || 'There is no login in this prototype. Who you are is a setting, not a check.',
      });
    }

    if (req.method === 'GET' && p === '/api/history') {
      // With sign-in on, the SESSION says who is asking, never ?as= or x-acting-as (security review
      // 07.10.2026, M2): any signed-in user could ask "as Ritvars" and be shown an admin's scope.
      const who = await viewerOf(req, url);
      if (!who) {
        return json(res, 400, { error: 'Nobody is selected in "Acting as".' });
      }
      // Decided 23.09.2026: an admin sees the whole log. Anybody else sees the
      // history of their own actions and nothing else. Signed in, admin is the role in crm_users.
      const me = await currentUser(req);
      const admin = me ? me.role === 'admin' : isAdmin(who);
      const all = admin || readsAllHistory(who);
      const scope = all ? '' : who;
      return json(res, 200, {
        actor: who, isAdmin: admin,
        scope: all ? 'everything' : 'own actions only',
        scopeNote: admin
          ? 'You are an admin, so the whole log is shown: every person, both origins.'
          : all ? 'Admissions sees the whole log: every person, both origins.'
          : 'You are not an admin, so this is the history of your own actions. Everything else in the log is admin-only.',
        roleWarning: all ? null
          : 'Identity is a setting, not a login: this shows everything recorded under the name "' + who + '". Nothing stops somebody else picking that name in the sidebar.',
        admins: ADMINS,
        honesty: CONFIG.historyHonesty || '',
        ...(await readHistory(db, {
          origin: url.searchParams.get('origin') || '',
          kind: url.searchParams.get('kind') || '',
          personId: url.searchParams.get('personId') || '',
          actor: scope,
          limit: Number(url.searchParams.get('limit') || 200),
        })),
      });
    }

    // ------------------------------------------------------------- tasks ---
    if (req.method === 'GET' && p === '/api/tasks') {
      const scope = url.searchParams.get('scope') || 'open';
      // STILL_OPEN_SQL here too (Ieva 30.09 10:23: "I changed the status, but he still shows under
      // Next Steps as overdue"). A step added AFTER the admission slips past the close-on-status
      // rule; a finished person's leftover is on their own page under "Still open", never in a list.
      const [yScope, scopeArgs] = scopeSql(scopeRange(url));
      const inScope = yScope + await euFilterSql(db, url.searchParams.get('eu'), 'pe.id');   // the EU switch (07.12.2026)
      // sis_draft (26.10.2026): the step of a draft in the SIS waits in its own band on Due, so Overdue and Today leave it out
      let sql = `SELECT t.*, pe.name, pe.programme, pe.status, pe.phone, pe.source_channel, CASE WHEN ${SIS_DRAFT_SQL} THEN 1 ELSE 0 END AS sis_draft
        FROM tasks t JOIN ${REAL_PEOPLE} pe ON pe.id = t.person_id WHERE t.done_at IS NULL AND ${STEP_LISTED_SQL}${inScope}`;
      const args = [...scopeArgs];
      if (scope === 'overdue') { sql += ` AND t.due_at < ? AND NOT ${SIS_DRAFT_SQL}`; args.push(dayStart()); }
      if (scope === 'today') { sql += ` AND t.due_at >= ? AND t.due_at < ? AND NOT ${SIS_DRAFT_SQL}`; args.push(dayStart(), dayEnd()); }
      if (scope === 'week') { sql += ' AND t.due_at < ?'; args.push(new Date(Date.now() + 7 * 86400000).toISOString()); }
      sql += ' ORDER BY t.due_at ASC';
      return json(res, 200, await db.prepare(sql).all(...args));
    }

    if (req.method === 'POST' && /^\/api\/tasks\/\d+\/complete$/.test(p)) {
      const id = Number(p.split('/')[3]);
      const b = await body(req);
      const t = await db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
      if (!t) return json(res, 404, { error: 'not found' });
      // A person is never left without a next step: closing one requires the next.
      const person = await db.prepare('SELECT status FROM people WHERE id = ?').get(t.person_id);
      const closed = ['Admitted', 'Not proceeding'].includes(person && person.status);
      if (CONFIG.nextActionRequired && !closed && !b.nextLabel) {
        return json(res, 400, { error: 'The next step is required: every open person must keep one.' });
      }
      const now = nowIso();
      await db.prepare('UPDATE tasks SET done_at = ?, outcome = ? WHERE id = ?').run(now, b.outcome || 'Done', id);
      await logEvent(db, { personId: t.person_id, kind: 'task', channel: 'phone', direction: 'note', at: now,
        origin: MANUAL, actor: await actorOf(req, b) || t.owner,
        subject: `${t.label}: ${b.outcome || 'done'}`, body: b.note || '' });
      await db.prepare('UPDATE people SET last_contact_at = ? WHERE id = ?').run(now, t.person_id);
      // the step that was just completed decides the stage
      const moved = await advanceStatus(t.person_id, t.label, now);
      // If that step finished them, no next step is planned even when one was sent. Otherwise the
      // last step of the journey would immediately open another one, which is exactly what Ieva
      // hit: "changing the last task in Still open leaves it open" (IEVA-4).
      const after = await db.prepare('SELECT status FROM people WHERE id = ?').get(t.person_id);
      if (b.nextLabel && !isFinished(after && after.status)) {
        const due = b.nextDate ? new Date(b.nextDate + 'T09:00:00.000Z').toISOString() : new Date(Date.now() + 3 * 86400000).toISOString();
        await db.prepare('INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES (?,?,?,?,?)').run(t.person_id, b.nextLabel, due, t.owner, now);
      }
      return json(res, 200, { ok: true, moved, person: await personRow(t.person_id, await actorOf(req, b)) });
    }

    if (req.method === 'POST' && /^\/api\/tasks\/\d+\/reschedule$/.test(p)) {
      const id = Number(p.split('/')[3]);
      const b = await body(req);
      const due = b.due ? new Date(b.due + 'T09:00:00.000Z').toISOString() : new Date(Date.now() + 86400000).toISOString();
      await db.prepare('UPDATE tasks SET due_at = ? WHERE id = ?').run(due, id);
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && /^\/api\/people\/[^/]+\/task$/.test(p)) {
      const id = p.split('/')[3];
      const b = await body(req);
      const due = b.due ? new Date(b.due + 'T09:00:00.000Z').toISOString() : new Date(Date.now() + 86400000).toISOString();
      await db.prepare('INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES (?,?,?,?,?)')
        .run(id, b.label || 'Get in touch', due, b.owner || 'Admissions', nowIso());
      return json(res, 200, await personRow(id, await actorOf(req, b)));
    }

    // ------------------------------------------------------------ intake ---
    if (req.method === 'GET' && p === '/api/intake') {
      const rows = await db.prepare(`SELECT e.*, pe.name, pe.status, pe.source_channel AS person_source FROM events e JOIN people pe ON pe.id = e.person_id
        WHERE e.kind = 'channel' ORDER BY e.occurred_at DESC LIMIT 60`).all();
      const byChannel = await db.prepare(`SELECT source_channel channel, COUNT(*) n,
        SUM(CASE WHEN status = 'Admitted' THEN 1 ELSE 0 END) admitted FROM people GROUP BY source_channel ORDER BY n DESC`).all();
      return json(res, 200, { rows, byChannel });
    }

    // ---------------------------------------------------------- open days --
    if (req.method === 'GET' && p === '/api/opendays') {
      const days = await db.prepare('SELECT * FROM open_days ORDER BY held_on DESC').all();
      for (const d of days) {
        d.registrations = await db.prepare(`SELECT r.*, pe.name, pe.status, pe.programme FROM registrations r JOIN people pe ON pe.id = r.person_id
          WHERE r.open_day_id = ? ORDER BY r.slot`).all(d.id);
        d.came = d.registrations.filter((r) => r.attended === 1).length;
        d.applied = d.registrations.filter((r) => ['Application', 'Admitted'].includes(r.status)).length;
      }
      return json(res, 200, days);
    }

    if (req.method === 'POST' && /^\/api\/registrations\/\d+\/attendance$/.test(p)) {
      const id = Number(p.split('/')[3]);
      const b = await body(req);
      await db.prepare('UPDATE registrations SET attended = ? WHERE id = ?').run(b.attended ? 1 : 0, id);
      const r = await db.prepare('SELECT * FROM registrations WHERE id = ?').get(id);
      const now = nowIso();
      await logEvent(db, { personId: r.person_id, kind: 'note', channel: 'event', direction: 'note', at: now,
        origin: MANUAL, actor: await actorOf(req, b),
        subject: b.attended ? 'Attended the visit' : 'Did not attend',
        body: 'marked by hand on the open day list' });
      if (b.attended) await db.prepare('INSERT INTO tasks (person_id,label,due_at,owner,created_at) VALUES (?,?,?,?,?)')
        .run(r.person_id, 'Follow up after the visit', new Date(Date.now() + 2 * 86400000).toISOString(), 'Admissions', now);
      return json(res, 200, { ok: true });
    }

    // ----------------------------------------------------------- reports ---
    if (req.method === 'GET' && p === '/api/reports') {
      const byStage = await db.prepare('SELECT status, COUNT(*) n FROM people GROUP BY status').all();
      const bySource = await db.prepare(`SELECT source_channel channel, COUNT(*) n,
        SUM(CASE WHEN status='Admitted' THEN 1 ELSE 0 END) admitted FROM people GROUP BY source_channel ORDER BY n DESC`).all();
      const byProgramme = await db.prepare('SELECT programme, COUNT(*) n FROM people GROUP BY programme ORDER BY n DESC').all();
      const durations = (await db.prepare(`SELECT education, programme, created_at, contract_at FROM people WHERE contract_at IS NOT NULL`).all())
        .map((r) => ({ ...r, days: Math.round((Date.parse(r.contract_at) - Date.parse(r.created_at)) / 86400000) }))
        // an unknown first-contact date has no duration, rather than a nonsense one
        .filter((r) => Number.isFinite(r.days));
      const med = (arr) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
      const groups = {};
      for (const d of durations) {
        const key = d.education === 'Other' ? 'International / other' : d.education;
        (groups[key] ||= []).push(d.days);
      }
      return json(res, 200, {
        byStage, bySource, byProgramme,
        total: (await db.prepare('SELECT COUNT(*) n FROM people').get()).n,
        openTasks: (await db.prepare('SELECT COUNT(*) n FROM tasks WHERE done_at IS NULL').get()).n,
        overdueTasks: (await db.prepare(`SELECT COUNT(*) n FROM tasks t JOIN ${REAL_PEOPLE} pe ON pe.id = t.person_id WHERE t.done_at IS NULL
          AND t.due_at < ? AND NOT ${SIS_DRAFT_SQL}`).get(dayStart())).n,
        timeToContract: Object.entries(groups).map(([k, v]) => ({ group: k, n: v.length, median: med(v) })).sort((a, b) => b.n - a.n),
      });
    }

    // ------------------------------------------------------ inbound channels -
    //
    // One endpoint shape for every channel that can send us something:
    //
    //   POST /api/inbound/<channel>
    //
    // verify -> adapt -> normalised event -> the same queue a simulated event
    // uses. There is no shortcut into CAR anywhere, so what is tested locally is
    // the path a real provider will take.
    //
    // NOTHING here is live. A channel only accepts a payload when its mode is
    // 'test' or 'live', and no mode is set in this repository.
    // The handshake. A provider asks whether we are really here BEFORE it ever
    // sends a message, and will not save the subscription until we answer
    // correctly. Meta wants its exact hub.challenge back as plain text;
    // Mailchimp just wants the GET to succeed. This route did not exist until
    // 24.09.2026, which made connecting Facebook impossible - it never got as
    // far as a message.
    // `events` is a route, not a channel, so the pattern alone is not enough:
    // it swallowed GET /api/inbound/events and the observability view went blank.
    if (req.method === 'GET' && /^\/api\/inbound\/[a-z_]+$/.test(p)
        && channelDef(p.split('/')[3])) {
      const channel = p.split('/')[3];
      const h = handshake(channel, url, process.env);
      if (h.ok) {
        if (h.record !== false) await db.prepare(`INSERT INTO channel_handshake (channel, verified_at, how, remote)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(channel) DO UPDATE SET verified_at = excluded.verified_at,
                      how = excluded.how, remote = excluded.remote`)
          .run(channel, new Date().toISOString(), h.how,
               String(req.headers['user-agent'] || '').slice(0, 200) || null);
        res.writeHead(h.status, { 'Content-Type': h.contentType || 'text/plain' });
        return res.end(h.body == null ? '' : String(h.body));
      }
      return json(res, h.status, { error: 'the handshake was not accepted', why: h.how,
        missingSecret: Boolean(h.missingSecret) });
    }

    if (req.method === 'POST' && /^\/api\/inbound\/[a-z_]+$/.test(p)) {
      const channel = p.split('/')[3];
      const def = channelDef(channel);
      if (!def || !hasAdapter(channel)) return json(res, 404, { error: 'no adapter for ' + channel });

      // The Channels screen's switch (channel_mode table) first, the Vercel setting second: the same
      // rule the pollers use. Reading only the environment meant a switch reached one instance only.
      const mode = await channelMode(db, channel);
      // The x-crm-simulated header counts ONLY on a copy without sign-in (local and the
      // tests) or for a signed-in admin. It used to count for anybody, and this route is
      // open before sign-in, so on the hosted copy anyone could skip the signature check
      // and the off switch and put a lead into New Leads (found 28.09.2026). Anybody else
      // takes the real path: off answers 409, on needs the provider's own signature.
      const simulated = req.headers['x-crm-simulated'] === '1' && !PRODUCTION_LOCK   // audit M3
        && (!AUTH_ON || Boolean(await adminOf(req)));
      // AUDIT C1: a pull channel has no signature to check, so a real (not simulated) POST to it
      // is refused outright. Its data only ever arrives through our own scheduled fetch.
      if (!simulated && !acceptsWebhook(channel)) {
        return json(res, 404, { error: 'the ' + channel + ' channel is not delivered over HTTP' });
      }
      if (mode === 'off' && !simulated) {
        return json(res, 409, { error: `the ${channel} channel is off`,
          how: 'set CHANNEL_MODE_' + channel.toUpperCase() + ' to test or live, or send a simulated event' });
      }

      const rawBody = await rawText(req, 3 * 1024 * 1024);
      // A simulated event is never signature-checked, and says so in the record.
      const check = simulated
        ? { ok: true, how: 'simulated locally, not signature checked' }
        : verifyRequest(channel, req, { secret: def.secretEnv ? process.env[def.secretEnv] : null, rawBody, url });
      if (!check.ok) {
        recordInbound(channel, null, 'refused', check.how);
        return json(res, 401, { error: 'this event was not accepted', why: check.how,
          missingSecret: Boolean(check.missingSecret) });
      }

      // Not every provider sends JSON. Mailchimp only ever sends form-encoded,
      // and Gmail arrives inside a Pub/Sub envelope.
      const read = parseInboundBody(channel, req.headers['content-type'], rawBody);
      if (!read.ok) {
        recordInbound(channel, null, 'error', read.how);
        return json(res, 400, { error: read.how });
      }
      const payload = read.payload;
      // The website form secret may come as a form field (Tilda's API key); it is never stored.
      if (channel === 'website') delete payload.crm_secret;
      // Tilda checks a new webhook with test=test and wants "ok" back; nothing is stored.
      const tilda = channel === 'website' && (payload.tranid != null || payload.test === 'test');
      if (tilda && payload.test === 'test' && payload.tranid == null) {
        recordInbound(channel, null, 'handshake', 'Tilda test request');
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end('ok');
      }

      // An agent lead is attributed to the partner whose token was VERIFIED. A payload that
      // names a different partner is refused rather than believed (28.09.2026).
      if (check.partner) {
        if (payload.partner_id != null && String(payload.partner_id) !== check.partner.id) {
          recordInbound(channel, null, 'refused', 'payload partner does not match the token');
          return json(res, 401, { error: 'this event was not accepted', why: 'the payload names a different partner than the token' });
        }
        payload.partner_id = check.partner.id;
      }

      try {
        // EVERY message in the delivery, not the first. Meta can put several entries in
        // one envelope, several changes in an entry, several messaging events in a
        // change, and WhatsApp several messages in one value; all of those used to be
        // read as [0] and the rest dropped, with a 200 going back to the provider.
        // Coexistence (07.10.2026): replies staff sent from the academy phone. Their time only; never an Inbox row.
        let echoes = 0;
        if (channel === 'whatsapp') {
          for (const e of whatsappEchoes(payload)) { await countEcho((await recordWhatsAppEcho(db, e)).matched); echoes++; }
        }
        // Messenger and Instagram (22.12.2026): our own replies come back as echoes; counted, never a card
        const metaDm = channel === 'facebook' || channel === 'instagram' || channel === 'messenger';
        if (metaDm) echoes += metaEchoes(payload);
        const evs = adaptAll(channel, payload);
        const done = [];
        for (const ev of evs) {
          if (ev.attribution && channel === 'agent') ev.attribution = { ...ev.attribution, verified: Boolean(check.partner) };
          // B3 (07.10.2026): LinkedIn says DELETED when somebody withdraws (an event they unregistered from). That is
          // never a new lead: a note on the person if we know them, otherwise skipped and counted.
          if (channel === 'linkedin' && String((ev.raw && ev.raw.leadAction) || '').toUpperCase() === 'DELETED') {
            done.push({ externalEventId: ev.externalEventId, inboundId: null, outcome: await linkedInWithdrawn(ev) });
            continue;
          }
          // Idempotency: await receive() returns {duplicate:true} when it has already
          // seen this channel + external id. A provider retry is normal.
          // Mailchimp is activity about somebody, never an enquiry (config mailchimp._note,
          // 24.09.2026: "a newsletter subscriber is not a lead"; routed so on 01.10.2026). It is
          // kept, set aside with that reason, and goes on the person's timeline when we know them.
          const mc = channel === 'mailchimp';
          const it = toIntake(ev);
          // a person's next Messenger or Instagram message joins their card still waiting, one card per person like
          // edu@ (22.12.2026: 33 cards were 3 people); a lead form stays a card of its own
          if (metaDm && ev.extracted?.intent !== 'lead_form') it.joinOpenThread = true;
          // our own reply from the Meta app or inbox (an echo): it goes on the person's card as our reply (src/intake.js)
          if (metaDm && ev.ownReply) { const r = await receive(db, { ...it, ownReply: true });
            recordInbound(channel, ev.externalEventId, r.duplicate ? 'duplicate' : 'our reply', check.how);
            done.push({ externalEventId: ev.externalEventId, inboundId: r.id ?? null,
              outcome: r.duplicate ? 'already had it' : r.noCard ? 'our reply, no card for this person' : 'our reply on their card' });
            continue; }
          const r = await receive(db, { ...it, source: simulated ? 'simulated' : 'provider',
            ...(mc ? { filterWhy: 'Mailchimp audience activity: a newsletter subscriber is not a lead' }
              : { attachTo: await knownPersonOf(it) }) });
          if (mc && !r.duplicate && ev.senderEmail) {
            const known = await onePersonFor(db, { email: ev.senderEmail });
            if (known) {
              await logEvent(db, { personId: known.id, kind: 'channel', channel: 'mailchimp', direction: 'in',
                at: ev.receivedAt, origin: AUTOMATIC, actor: 'Mailchimp', subject: `Mailchimp: ${ev.messageSubject || 'event'}`,
                body: ev.senderEmail });
            }
          }
          // C2 + C7: a Meta or LinkedIn lead carries ids only; its answers are fetched now, and by
          // the daily retry if that fails. The lead is already stored either way.
          // who wrote (22.12.2026): an Instagram or Messenger card without a name asks Meta for it, read-only (src/metareply.js)
          if (metaDm && !r.duplicate && r.id) { try { await nameMetaCard(db, r.id); } catch { /* the card reads "Instagram user ...1234" */ } }
          if (!r.duplicate && r.id) {
            try { await queueLeadAnswers(db, ev); } catch { /* the retry picks it up */ }
          }
          // C4: the same booking again may carry attendance; that is news, not a repeat.
          let attendance = false;
          if (channel === 'open_day' && r.id) {
            attendance = await stampOpenDay(db, r.id, { slot: ev.raw._slot, attended: ev.raw._attended });
            // a booking from a known person is linked at once, so it is on the Open Day list at once (as Add to them does)
            if (attendance || r.attached) await registerOpenDay(db, r.id);
          }
          recordInbound(channel, ev.externalEventId, r.duplicate ? 'duplicate' : r.filtered ? 'filtered' : r.attached ? 'to person' : 'queued', check.how);
          done.push({ externalEventId: ev.externalEventId, inboundId: r.id,
            outcome: r.duplicate && attendance ? 'attendance recorded'
              : r.duplicate ? 'already had it' : r.filtered ? 'filtered out before the queue'
                : r.attached ? ON_PROFILE : 'waiting to be looked at' });
        }
        // a delivery of replies, history or contact sync only: nothing for the Inbox, and Meta still gets its 200
        if (!done.length) return json(res, 200, { ok: true, channel, messages: 0, echoes, verified: check.how, read: read.as });
        const first = done[0];
        // Tilda reads only the word "ok" and retries otherwise (help.tilda.cc/formswebhook).
        if (tilda) { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
        return json(res, 200, { ok: true, channel, externalEventId: first.externalEventId,
          outcome: first.outcome, inboundId: first.id ?? first.inboundId,
          messages: done.length, all: done, echoes, verified: check.how, read: read.as });
      } catch (err) {
        recordInbound(channel, null, 'error', err.message);
        if (err instanceof BadInbound) return json(res, 400, { error: err.message, detail: err.detail });
        throw err;
      }
    }

    // A local test event. It goes through the SAME adapter, the same filter and
    // the same queue a real provider event will, so what is tested here is the
    // real path and not a shortcut into CAR.
    if (req.method === 'POST' && /^\/api\/inbound\/[a-z_]+\/simulate$/.test(p)) {
      const channel = p.split('/')[3];
      if (!hasAdapter(channel)) return json(res, 404, { error: 'no adapter for ' + channel });
      const b = await body(req);
      const raw = b.payload || fixtureFor(channel, { sameId: b.sameId === true });
      if (!raw) return json(res, 404, { error: 'no fixture for ' + channel });
      try {
        const ev = adapt(channel, raw);
        const it = toIntake(ev);
        const r = await receive(db, { ...it, source: 'simulated', attachTo: await knownPersonOf(it) });
        recordInbound(channel, ev.externalEventId,
          r.duplicate ? 'duplicate' : r.filtered ? 'filtered' : r.attached ? 'to person' : 'queued', 'simulated locally');
        return json(res, 200, { ok: true, channel, externalEventId: ev.externalEventId,
          outcome: r.duplicate ? 'already had it' : r.filtered ? 'filtered out before the queue'
            : r.attached ? ON_PROFILE : 'waiting to be looked at', personId: r.attached ? r.personId : null,
          inboundId: r.id, verified: 'simulated locally, not signature checked' });
      } catch (err) {
        recordInbound(channel, null, 'error', err.message);
        if (err instanceof BadInbound) return json(res, 400, { error: err.message, detail: err.detail });
        throw err;
      }
    }

    // The KPI report. One period, chosen by whoever is running the meeting.
    if (req.method === 'GET' && p === '/api/report') {
      return json(res, 200, await buildReport(db, {
        from: url.searchParams.get('from'), to: url.searchParams.get('to'), years: yearsOf(url.searchParams.get('years')),
        asOfEnd: url.searchParams.get('asof') === 'end', eu: euWant(url.searchParams.get('eu')) }));
    }

    if (req.method === 'GET' && p === '/api/report/sections') {
      return json(res, 200, { sections: EXPORT_SECTIONS, defaults: DEFAULT_SECTIONS });
    }

    if (req.method === 'GET' && p === '/api/report.csv') {
      const rows = await reportRows(db, reportParams(url));
      const csv = rows.map((r) => (r || []).map((c) =>
        `"${String(c === undefined || c === null ? '' : c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
      const stamp = localDate();
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="academy-crm-kpi-${stamp}.csv"` });
      return res.end('\ufeff' + csv);
    }

    // The same rows as the CSV, as a real Excel workbook.
    if (req.method === 'GET' && p === '/api/report.xlsx') {
      const rows = await reportRows(db, reportParams(url));
      const file = rowsToXlsx(rows, { bold: boldRowsOf(rows), sheetName: 'Report', title: 'Intake report' });
      res.writeHead(200, { 'content-type': XLSX_TYPE, 'cache-control': 'no-store',
        'content-disposition': `attachment; filename="academy-crm-kpi-${localDate()}.xlsx"` });
      return res.end(file);
    }

    // The same rows again, as a Google Sheet in the signed-in person's own Drive. This
    // starts a Google consent for drive.file (only files the CRM creates) and comes
    // back through the ONE registered callback, which knows this flow by its purpose.
    if (req.method === 'GET' && p === '/api/report.gsheet') {
      const me = await currentUser(req);
      if (!AUTH_ON || !me) return json(res, 400, { error: 'Google Sheets needs Google sign-in, which is not on for this copy.' });
      const cfg = google.googleConfigured(process.env);
      if (!cfg.ok) return json(res, 503, { error: 'google_not_configured', missing: cfg.missing });
      const state = crypto.randomBytes(24).toString('base64url');
      const nonce = crypto.randomBytes(24).toString('base64url');
      const flow = signFlow({ state, nonce, purpose: 'sheet', uid: me.id, want: reportParams(url),
        exp: Date.now() + FLOW_MINUTES * 60 * 1000 }, process.env.CRM_SESSION_SECRET);
      const to = new URL(google.GOOGLE_AUTH_URL);
      to.searchParams.set('client_id', process.env.GOOGLE_CLIENT_ID);
      to.searchParams.set('redirect_uri', process.env.GOOGLE_REDIRECT_URI);
      to.searchParams.set('response_type', 'code');
      to.searchParams.set('scope', sheets.SHEETS_SCOPE);
      to.searchParams.set('state', state);
      to.searchParams.set('nonce', nonce);
      to.searchParams.set('hd', google.HOSTED_DOMAIN);
      to.searchParams.set('login_hint', me.email);
      to.searchParams.set('include_granted_scopes', 'true');
      res.writeHead(302, { location: to.toString(), 'cache-control': 'no-store',
        'set-cookie': flowCookie(flow, FLOW_MINUTES) });
      return res.end();
    }

    // ------------------------------------------------- real and demo state -
    if (req.method === 'GET' && p === '/api/console/state') {
      return json(res, 200, { ...(await modeState()), dataset: DATASET, realAvailable: hasRealData() });
    }

    // Switching to demo, resetting demo, and restoring real data are all
    // destructive, so each one requires the caller to say what it is doing.
    // A typo in a fetch must not be able to wipe the real database.
    if (req.method === 'POST' && p === '/api/console/mode') {
      // With sign-in on this copy holds REAL people (decided 27.09.2026), and the file they
      // came from never leaves the PC - so a wipe here cannot be undone from the server.
      // Only an admin may replace the database.
      if (AUTH_ON && !(await adminOf(req)))
        return json(res, 403, { error: 'replacing the database is for admins only' });
      const b = await body(req);
      const want = String(b.mode || '');
      if (b.confirm !== 'yes') {
        return json(res, 428, { error: 'this replaces everything in the database',
          needsConfirm: true, mode: want, currently: await modeState() });
      }

      if (want === 'demo') {
        // never overwrite the real snapshot on the way in
        await clearAll();
        const info = await buildDemo(db, CONFIG);
        setMode('demo');
        DATASET = { dataset: 'demo', people: info.total,
          selection: 'a deliberately small demo environment, built through the real inbound path' };
        return json(res, 200, { ok: true, ...(await modeState()), built: info });
      }

      if (want === 'real') {
        if (!snapshot.exists()) {
          if (!hasRealData()) return json(res, 409, { error: 'there is no real data on this machine' });
          const info = await loadDataset('real');
          return json(res, 200, { ok: true, ...(await modeState()), loaded: info, from: 'source file' });
        }
        const r = await snapshot.restore(db);
        if (r.error) return json(res, 500, { error: r.error });
        setMode('real');
        DATASET = { dataset: 'real', people: r.counts.people,
          selection: 'restored from the clean snapshot taken when the real database was loaded' };
        return json(res, 200, { ok: true, ...(await modeState()), restored: r, from: 'snapshot' });
      }

      if (want === 'empty') {
        await clearAll();
        setMode('empty');
        DATASET = { dataset: 'empty', people: 0, selection: 'an empty database' };
        return json(res, 200, { ok: true, ...(await modeState()) });
      }

      return json(res, 400, { error: 'mode must be real, demo or empty' });
    }

    // ---------------------------------------------------------- the console -
    // Our control room. Everything here drives the REAL path: a payload is built
    // in the provider's shape, handed to the adapter, filtered, and lands in the
    // Inbox. Nothing writes to a table directly, because a demo that fakes the
    // end state proves nothing about the product.
    if (req.method === 'GET' && p === '/api/console/scenarios') {
      return json(res, 200, {
        channels: channelIds(),
        channelLabels: CHANNEL_LABELS,
        metaGroup: META_GROUP,
        scenarios: allScenarios(),
      });
    }

    // DEV CONTROL: one simulated call, event by event, through the same receivePhoneEvent the
    // webhook uses (Q6). A number we already have, or a new one; the same call id for its three
    // events, and the same event again is a retry.
    if (req.method === 'POST' && p === '/api/console/phone-event') {
      const b = await body(req);
      const event = String(b.event || 'ringing');
      let caller = '+3712' + String(Math.floor(1000000 + Math.random() * 8999999));
      if (b.person === 'existing') {
        const p0 = await db.prepare(`SELECT phone FROM people WHERE phone IS NOT NULL ORDER BY created_at DESC LIMIT 1`).get();
        if (!p0) return json(res, 409, { error: 'there is nobody with a phone number yet', how: 'load some demo data first' });
        caller = p0.phone;
      } else if (b.caller) caller = String(b.caller);
      const callId = String(b.callId || ('sim-' + Date.now().toString(36)));
      const payload = { call_id: callId, event, at: new Date().toISOString(), caller, queue: '1001*Q-ADMISSION',
        operator: event === 'ringing' ? null : (b.operator || null) };
      try {
        const r = await receivePhoneEvent(db, payload, { mode: 'test' });
        return json(res, 200, { ...r, callId, caller });
      } catch (err) {
        if (err instanceof BadInbound) return json(res, 400, { error: err.message });
        throw err;
      }
    }

    if (req.method === 'POST' && p === '/api/console/send') {
      const b = await body(req);
      const channel = String(b.channel || '');
      const scenario = String(b.scenario || 'study_enquiry');
      if (!hasAdapter(channel)) return json(res, 400, { error: 'unknown channel: ' + channel });

      // an existing-person scenario borrows a real person's details, so the
      // duplicate check fires for a genuine reason rather than a rigged one
      let existing = null;
      if (b.person === 'existing' || scenario === 'existing_person' || scenario === 'duplicate_attempt') {
        existing = await db.prepare(`SELECT name, email, phone FROM people
          WHERE (email IS NOT NULL OR phone IS NOT NULL) ORDER BY created_at DESC LIMIT 1`).get() || null;
        if (!existing) return json(res, 409, {
          error: 'there is nobody in the database yet, so there is nobody to match against',
          how: 'load some demo data first' });
      }

      const payload = buildPayload(channel, scenario, { sameId: b.sameId === true, existing,
        message: typeof b.message === 'string' && b.message.trim() ? b.message.trim() : null });
      try {
        const ev = adapt(channel, payload);
        const it = toIntake(ev);
        const r = await receive(db, { ...it, attachTo: await knownPersonOf(it) });
        recordInbound(channel, ev.externalEventId,
          r.duplicate ? 'duplicate' : r.filtered ? 'filtered' : r.attached ? 'to person' : 'queued', 'console');
        const outcome = r.duplicate ? 'The same event again - stored once'
          : r.filtered ? 'Filtered before the Inbox'
          : r.attached ? 'On their profile'
          : 'Waiting in the Inbox';
        const explain = r.duplicate
          ? 'A provider retry. It matched on the channel and the provider id, so nothing was written twice.'
          : r.filtered
          ? 'A commercial pitch. It is stored and findable, and it is kept out of the funnel, so nobody has to archive it by hand.'
          : r.attached
          ? 'It came from somebody already in Intake, so it went on their history with Answer the question for today, not into the Inbox, also when they are admitted or not proceeding.'
          : existing
          ? `It came in as ${existing.name}, who is already in the database. Qualifying it will offer that person rather than making a second one.`
          : 'Open the Inbox and decide what it is. Nothing becomes an applicant on its own.';
        return json(res, 200, { ok: true, channel: CHANNEL_LABELS[channel] || channel,
          externalEventId: ev.externalEventId, inboundId: r.id, outcome, explain,
          personId: r.attached ? r.personId : null, filtered: Boolean(r.filtered), duplicate: Boolean(r.duplicate) });
      } catch (err) {
        recordInbound(channel, null, 'error', err.message);
        if (err instanceof BadInbound) return json(res, 400, { error: err.message, detail: err.detail });
        throw err;
      }
    }

    // The connection register: what is ready, what is waiting, and on whom.
    if (req.method === 'GET' && p === '/api/connections') {
      const counts = {};
      for (const id of channelIds()) {
        const row = await db.prepare(`SELECT COUNT(*) n, MAX(received_at) last FROM inbound WHERE channel = ?`).get(id);
        const ok = await db.prepare(`SELECT MAX(received_at) last FROM inbound WHERE channel = ? AND state != 'filtered'`).get(id);
        const hs = await db.prepare('SELECT verified_at, how FROM channel_handshake WHERE channel = ?').get(id);
        counts[id] = { events: row.n, lastEventAt: row.last, lastSuccessAt: ok.last,
          handshakeAt: hs ? hs.verified_at : null, handshakeHow: hs ? hs.how : null };
      }
      return json(res, 200, {
        channels: allChannelStatus(process.env, counts),
        adapters: adapterIds(),
        note: 'No secret value is ever returned by this endpoint, only whether one is present.',
      });
    }

    // What happened to each thing that arrived. The diagnostic view that matters
    // once real channels start flowing.
    if (req.method === 'GET' && p === '/api/inbound/events') {
      const rows = await db.prepare(`SELECT i.id, i.channel, i.external_id, i.received_at, i.state,
          i.qualification, i.person_id, i.archive_reason, i.processed_by, i.processed_at,
          pe.name AS person_name
        FROM inbound i LEFT JOIN people pe ON pe.id = i.person_id
        ORDER BY i.received_at DESC LIMIT 200`).all();
      return json(res, 200, {
        rows: rows.map((r) => ({
          id: r.id, channel: r.channel, externalId: r.external_id, receivedAt: r.received_at,
          // the journey, in the words the screens use
          filtered: r.state === 'filtered',
          inCar: r.state === 'new',
          qualified: r.state === 'qualified',
          archived: r.state === 'archived',
          matchedPerson: r.person_id ? { id: r.person_id, name: r.person_name } : null,
          becameLead: r.qualification === 'lead',
          outcome: r.state === 'filtered' ? 'filtered before the queue'
            : r.state === 'new' ? 'waiting in CAR'
            : r.state === 'qualified' ? (r.qualification === 'lead' ? 'became a lead' : 'kept, still unclear')
            : 'marked not relevant',
          by: r.processed_by, at: r.processed_at,
        })),
        deliveries: INBOUND_LOG.slice(-200).reverse(),
      });
    }

    // ------------------------------------------------------- TRAINING CENTRE --
    // 19.10.2026 (the owner's pick A): the second half of Intake, every client company. Every route here needs the tc
    // area (the gate above) and writes nothing it cannot log: nothing is deleted, a company or contact is archived.
    // The data rules live in src/tc.js, the Excel import in src/tcimport.js.
    if (p === '/api/tc/meta' && req.method === 'GET') {
      return json(res, 200, { ...(await tc.meta(db)), help: HELP.tc || { howto: [], faq: [] } });
    }
    if (p === '/api/tc/home' && req.method === 'GET') return json(res, 200, await tc.home(db));
    // TC Home for a year and the Client book (round 3, 20.10.2026, src/tchome.js): read-only, the signed-in person for Mine
    if (p === '/api/tc/overview' && req.method === 'GET') {
      // Home's Next exhibition (owner's picks M1 + C, 20.10.2026) comes from Season's events (src/tcseason.js)
      const area = String(url.searchParams.get('area') || '');   // Energy (27.11.2026): one division's companies only
      return json(res, 200, { ...(await tchome.homeYear(db, { year: url.searchParams.get('year'), me: await tcMe(req, url),
        area: tc.AREA_IDS.includes(area) ? area : '' })),
        exhibition: await tcseason.nextExhibition(db) });
    }
    if (p === '/api/tc/book' && req.method === 'GET') {
      const area = String(url.searchParams.get('area') || '');
      return json(res, 200, await tchome.book(db, { year: url.searchParams.get('year'), area: tc.AREA_IDS.includes(area) ? area : '',
        mine: url.searchParams.get('mine') === '1', me: await tcMe(req, url),
        div: tc.AREA_IDS.includes(String(url.searchParams.get('div') || '')) ? String(url.searchParams.get('div')) : '' }));
    }
    if (p === '/api/tc/companies' && req.method === 'GET') {
      const filters = tc.readFilters(url.searchParams);
      // Stage 2 mother companies (11.11.2026): the same list as the Real company count, each with its Stage 2 people
      const go2 = filters.go2 ? new Map((await tcgo.motherCompanyList(db)).companies.filter((c) => c.companyId).map((c) => [c.companyId, c.people])) : null;
      if (go2) filters.go2ids = new Set(go2.keys());
      const list = await tc.listCompanies(db, filters,
        { page: url.searchParams.get('page'), size: url.searchParams.get('size'), sort: url.searchParams.get('sort') || 'name',
          me: await tcMe(req, url), only: url.searchParams.get('only') === '1', div: String(url.searchParams.get('div') || '') });
      if (go2) list.rows = list.rows.map((c) => ({ ...c, s2: go2.get(Number(c.id)) || 0 }));
      return json(res, 200, list);
    }
    // DOWNLOAD THE LIST (the owner's pick 6, layout B, 26.10.2026): exactly the filtered Companies list as Excel, companies
    // or companies with their people; every account that opens Training Centre (the gate above). Each download is logged.
    if (p === '/api/tc/companies.xlsx' && req.method === 'GET') {
      const people = url.searchParams.get('people') === '1';
      const me = await tcMe(req, url);
      const xf = tc.readFilters(url.searchParams);
      // the Stage 2 mother companies download as they show (11.11.2026)
      if (xf.go2) xf.go2ids = new Set((await tcgo.motherCompanyList(db)).companies.filter((c) => c.companyId).map((c) => c.companyId));
      const out = await tc.exportRows(db, xf, { sort: url.searchParams.get('sort') || 'name', me, people });
      console.log(`tc download: ${me ? me.email || me.name : 'unknown'} ${people ? 'companies+people' : 'companies'} ${out.companies} companies, ${out.people} people`);
      const name = `${people ? 'Companies and people' : 'Companies'} ${localDate()}.xlsx`;
      const file = rowsToXlsx(out.rows, { bold: [0], sheetName: people ? 'Companies and people' : 'Companies', title: name });
      res.writeHead(200, { 'content-type': XLSX_TYPE, 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${name}"` });
      return res.end(file);
    }
    if (p === '/api/tc/companies/people-count' && req.method === 'GET') {
      const all = await tc.listCompanies(db, tc.readFilters(url.searchParams), { page: 1, size: 2000, me: await tcMe(req, url) });
      return json(res, 200, { companies: all.total, people: await tc.peopleCount(db, all.rows.map((c) => c.id)) });
    }
    // QUICK ADD (the owner's pick 2, layout A, 26.10.2026): someone I just met, from TC Home
    if (p === '/api/tc/met/events' && req.method === 'GET') return json(res, 200, { events: await tc.metEvents(db) });
    if (p === '/api/tc/met' && req.method === 'POST') {
      try {
        const b = await body(req), by = await actorOf(req, {});
        const out = await tc.quickAdd(db, b, by);
        // patch 166: made from a Training Centre Inbox card, the card's number is handled with it
        if ((b.via === 'whatsapp' || b.via === 'email') && b.waKey) out.inbox = await tcInboxDone(db, b.waKey, by);
        const list = [];
        if (out.newCompany) list.push({ kind: 'company', companyId: out.companyId });
        else if (out.newContact) list.push({ kind: 'contact', companyId: out.companyId, contactId: out.contactId });
        await tcAddedNotify(req, list);
        return json(res, 200, out);
      }
      catch (e) { if (e instanceof tc.TcInputError) return json(res, 400, { error: e.message }); throw e; }
    }
    // SEARCH PEOPLE (the owner's pick 1, layout A, 26.10.2026): the Companies box also finds contacts
    if (p === '/api/tc/people' && req.method === 'GET') return json(res, 200, await tc.searchPeople(db, String(url.searchParams.get('q') || '').slice(0, 100)));
    // the People list (his pick 18.12.2026), read only; div = Energy's own companies
    if (p === '/api/tc/people/all' && req.method === 'GET') return json(res, 200, await tc.listPeople(db, { q: String(url.searchParams.get('q') || '').slice(0, 100),
      div: String(url.searchParams.get('div') || '').slice(0, 20), page: Number(url.searchParams.get('page')) || 1, size: Number(url.searchParams.get('size')) || 100 }));
    // Calls (his pick 18.12.2026 "Calls in TC menu": TC lines only, Energy its own), read only; behind the Training Centre gate
    if (p === '/api/tc/calls' && req.method === 'GET') return json(res, 200, await divisionCallStats(db, {
      division: url.searchParams.get('div') === 'ENERGY' ? 'energy' : 'tc', period: ['all', 'month', 'last'].includes(url.searchParams.get('period')) ? url.searchParams.get('period') : 'all' }));
    // Called back on a missed Training Centre call (his pick 18.12.2026 "yes, add a Called back button for TC"): who and when, once
    if (req.method === 'POST' && /^\/api\/tc\/calls\/[^/]+\/called-back$/.test(p)) {
      let callId = '';
      try { callId = decodeURIComponent(p.split('/')[4]); } catch { return json(res, 400, { error: 'not a call' }); }
      const b = await body(req);
      const r = await markCalledBack(db, callId, { by: await actorOf(req, b) });
      if (r.error) return json(res, r.error === 'not found' ? 404 : 400, r);
      return json(res, 200, r);
    }
    // Reports (his pick 18.12.2026 "A figures on top"), read only; div = Energy's own companies
    if (p === '/api/tc/report' && req.method === 'GET') return json(res, 200, await tc.emailReport(db, {
      div: String(url.searchParams.get('div') || '').slice(0, 20), period: ['all', 'month', 'last'].includes(url.searchParams.get('period')) ? url.searchParams.get('period') : 'all' }));
    if (p === '/api/tc/companies' && req.method === 'POST') {
      const b = await body(req, 64 * 1024);
      if (b.pic && !(await adminOf(req))) return json(res, 403, { error: 'An admin picks the person in charge.' });
      const out = await tc.addCompany(db, b, await actorOf(req, b));
      await tcAddedNotify(req, [{ kind: 'company', companyId: out.id }]);
      return json(res, 200, out);
    }
    // MAKE MINE (29.10.2026): the company's person in charge becomes the signed-in account
    {
      const mine = p.match(/^\/api\/tc\/companies\/(\d+)\/mine$/);
      if (mine && req.method === 'POST') {
        try { return json(res, 200, await tcadd.claim(db, Number(mine[1]), await tcMe(req, url))); }
        catch (e) { if (e instanceof tc.TcInputError) return json(res, 400, { error: e.message }); throw e; }
      }
    }
    if (p === '/api/tc/next' && req.method === 'GET') {
      const who = String(url.searchParams.get('owner') || '');
      return json(res, 200, await tc.nextList(db, { owner: who === 'all' ? '' : who, me: await tcMe(req, url) }));
    }
    {
      const m = /^\/api\/tc\/companies\/(\d+)$/.exec(p);
      if (m && req.method === 'GET') {
        const c = await tc.getCompany(db, Number(m[1]));
        // the Add contact form's "Grand Opening list" box: every list owner, pre-set to the one who has this company (patch 145)
        if (c) c.goList = await tcmylist.listBox(db, c.id);
        return c ? json(res, 200, c) : json(res, 404, { error: 'not found' });
      }
    }
    // MY WEEK and LOG A CONTACT (the owner's pick B, 20.10.2026; src/tcweek.js): Monday to Friday of planned contacts,
    // Mine or Team; a contact not done earlier is drawn in today's column, never as late.
    // MY WEEK + GMAIL (29.10.2026, src/tcgoogle.js): the signed-in person's own Google account only, read only
    if (p === '/api/tc/google' && req.method === 'GET') {
      const me = await currentUser(req);
      return json(res, 200, me ? await tcgoogle.status(db, me.email) : { connected: false });
    }
    if (p === '/api/tc/google/connect' && req.method === 'GET') {
      const me = await currentUser(req);
      if (!me || !me.email) return json(res, 401, { error: 'Sign in first.' });
      if (!process.env.CRM_SESSION_SECRET || !process.env.GOOGLE_REDIRECT_URI) return json(res, 503, { error: 'Google cannot be connected on this copy yet.' });
      const state = crypto.randomBytes(24).toString('base64url');
      const flow = signFlow({ state, purpose: 'tcgoogle', email: String(me.email).toLowerCase(), exp: Date.now() + FLOW_MINUTES * 60 * 1000 }, process.env.CRM_SESSION_SECRET);
      const to = tcgoogle.consentUrl({ env: process.env, state, redirectUri: process.env.GOOGLE_REDIRECT_URI, email: me.email });
      if (!to) return json(res, 503, { error: 'The Google client is not set on this copy.' });
      res.writeHead(302, { location: to, 'cache-control': 'no-store', 'set-cookie': flowCookie(flow, FLOW_MINUTES) });
      return res.end();
    }
    // THE UPDATE POPUP (20.11.2026, the owner's "As drawn"; src/staffmail.js): shown once to an Academy account at its
    // next sign-in. GET says whether to show it; POST records Not now; /allow records Allow and opens Google's own
    // consent for read-only Gmail (nothing is read before that); an admin sees every answer.
    if (p === '/api/me/update-popup' && req.method === 'GET') {
      const me = await currentUser(req);
      // patch 208 (his words 30.11.2026 "no traps for Maris"): a Grand Opening list owner never gets the Academy mailbox popup
      if (me && tcmylist.ownCode(me)) return json(res, 200, { show: false });
      return json(res, 200, me ? await staffMail.popupFor(db, me) : { show: false });
    }
    if (p === '/api/me/update-popup' && req.method === 'POST') {
      const me = await currentUser(req);
      if (!me || !me.email) return json(res, 401, { error: 'Sign in first.' });
      return json(res, 200, await staffMail.recordAnswer(db, me.email, 'later'));
    }
    // the Inbox's "Connect your mailbox" bar (email automation 7, 24.11.2026): shown until the own mailbox is connected
    if (p === '/api/me/mailbox' && req.method === 'GET') {
      const me = await currentUser(req);
      return json(res, 200, me ? await staffMail.connectBarFor(db, me) : { show: false, connected: false });
    }
    // the popup's "Show me" (patch 157): which student to open; it records nothing and answers nothing
    if (p === '/api/me/show-me' && req.method === 'GET') {
      const me = await currentUser(req);
      if (AUTH_ON && !me) return json(res, 401, { error: 'Sign in first.' });
      return json(res, 200, { person: await latestConversationPerson(db) });
    }
    if (p === '/api/me/mailbox/allow' && req.method === 'GET') {
      const me = await currentUser(req);
      if (!me || !me.email) return json(res, 401, { error: 'Sign in first.' });
      if (!process.env.CRM_SESSION_SECRET || !process.env.GOOGLE_REDIRECT_URI) return json(res, 503, { error: 'Google cannot be connected on this copy yet.' });
      await staffMail.recordAnswer(db, me.email, 'allow');
      const state = crypto.randomBytes(24).toString('base64url');
      const flow = signFlow({ state, purpose: 'staffmail', email: String(me.email).toLowerCase(), exp: Date.now() + FLOW_MINUTES * 60 * 1000 }, process.env.CRM_SESSION_SECRET);
      const to = staffMail.consentUrl({ env: process.env, state, redirectUri: process.env.GOOGLE_REDIRECT_URI, email: me.email });
      if (!to) return json(res, 503, { error: 'The Google client is not set on this copy.' });
      res.writeHead(302, { location: to, 'cache-control': 'no-store', 'set-cookie': flowCookie(flow, FLOW_MINUTES) });
      return res.end();
    }
    if (p === '/api/me/mailbox/disconnect' && req.method === 'POST') {
      const me = await currentUser(req);
      if (!me || !me.email) return json(res, 401, { error: 'Sign in first.' });
      return json(res, 200, await staffMail.disconnect(db, me.email));
    }
    if (p === '/api/admin/staff-mail' && req.method === 'GET') {
      if (!(await adminOf(req))) return json(res, 403, { error: 'For admins only.' });
      return staffMailPage(res, await staffMail.overview(db));
    }
    if (p === '/api/tc/google/disconnect' && req.method === 'POST') {
      const me = await currentUser(req);
      if (!me) return json(res, 401, { error: 'Sign in first.' });
      return json(res, 200, await tcgoogle.disconnect(db, me.email));
    }
    if (p === '/api/tc/week/google' && req.method === 'GET') {
      const me = await currentUser(req);
      const from = String(url.searchParams.get('from') || ''), to = String(url.searchParams.get('to') || '');
      if (!me || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return json(res, 200, { connected: false, items: [] });
      try { return json(res, 200, await tcgoogle.weekItems(db, me.email, from, to)); }
      catch (e) { return json(res, 200, { connected: true, items: [], error: 'Google did not answer; try again in a minute.' }); }
    }
    if (p === '/api/tc/week' && req.method === 'GET') {
      return json(res, 200, await tcweek.week(db, { from: url.searchParams.get('from'), scope: url.searchParams.get('scope') || 'mine',
        me: await tcMe(req, url) }));
    }
    {
      const drawer = /^\/api\/tc\/tasks\/(\d+)$/.exec(p);
      if (drawer && req.method === 'GET') {
        const d = await tcweek.drawer(db, Number(drawer[1]));
        return d ? json(res, 200, d) : json(res, 404, { error: 'not found' });
      }
      const log = /^\/api\/tc\/tasks\/(\d+)\/log$/.exec(p);
      const plan = /^\/api\/tc\/companies\/(\d+)\/plan$/.exec(p);
      if ((log || plan) && req.method === 'POST') {
        const b = await body(req, 16 * 1024);
        const by = await actorOf(req, b);
        return json(res, 200, log ? await tcweek.logContact(db, Number(log[1]), b, by) : await tcweek.plan(db, Number(plan[1]), b, by));
      }
    }
    // SEASON (the owner's pick C, 20.10.2026; src/tcseason.js): the year planner, the countries, an event's columns.
    if (p === '/api/tc/season' && req.method === 'GET') return json(res, 200, await tcseason.season(db, { start: url.searchParams.get('start') }));
    if (p === '/api/tc/season/plans' && req.method === 'GET') return json(res, 200, await tcseason.plansList(db, url.searchParams.get('year')));
    {
      const ev = /^\/api\/tc\/events\/(\d+)$/.exec(p);
      if (ev && req.method === 'GET') {
        const e = await tcseason.eventPage(db, Number(ev[1]));
        return e ? json(res, 200, e) : json(res, 404, { error: 'not found' });
      }
      const evw = /^\/api\/tc\/events\/(\d+)\/(edit|companies)$/.exec(p);
      const link = /^\/api\/tc\/event-companies\/(\d+)\/(stage|remove)$/.exec(p);
      if ((evw || link) && req.method === 'POST') {
        const b = await body(req, 16 * 1024);
        const by = await actorOf(req, b);
        if (evw && evw[2] === 'edit') {
          if (!(await adminOf(req))) return json(res, 403, { error: 'An admin changes the dates of an event.' });
          return json(res, 200, await tcseason.editEvent(db, Number(evw[1]), b, by));
        }
        if (evw) return json(res, 200, await tcseason.addToEvent(db, Number(evw[1]), b, by));
        return json(res, 200, link[2] === 'stage' ? await tcseason.setStage(db, Number(link[1]), String(b.stage || ''), by)
          : await tcseason.removeFromEvent(db, Number(link[1]), by));
      }
    }
    if (req.method === 'POST') {
      const edit = /^\/api\/tc\/companies\/(\d+)\/(edit|archive|contacts|courses|activities|next|info-sent)$/.exec(p);
      const contact = /^\/api\/tc\/contacts\/(\d+)\/(edit|archive)$/.exec(p);
      const task = /^\/api\/tc\/tasks\/(\d+)\/done$/.exec(p);
      if (edit || contact || task) {
        const b = await body(req, 64 * 1024);
        const by = await actorOf(req, b);
        // the person in charge is an admin's pick (the owner, 20.10.2026); everything else on a company is everybody's
        if (edit && edit[2] === 'edit' && 'pic' in b && !(await adminOf(req))) return json(res, 403, { error: 'An admin picks the person in charge.' });
        if (task) return json(res, 200, await tc.finishTask(db, Number(task[1]), b, by));
        if (contact) {
          const id = Number(contact[1]);
          return json(res, 200, contact[2] === 'edit' ? await tc.editContact(db, id, b, by) : await tc.archiveContact(db, id, by));
        }
        const id = Number(edit[1]);
        const run = { edit: tc.editCompany, archive: tc.archiveCompany, contacts: tc.addContact, courses: tc.setCourseYear,
          activities: tc.logActivity, next: tc.setNext, 'info-sent': tc.markInfoSent }[edit[2]];
        // Add contact with a Grand Opening list picked (patch 145): the list must be a real one; the person goes on it in the same transaction
        const goCode = edit[2] === 'contacts' ? tcmylist.checkListCode(b.goList) : '';
        const out = ['archive', 'info-sent'].includes(edit[2]) ? await run(db, id, by)
          : goCode ? await tc.addContact(db, id, b, by, (tx, x) => tcmylist.addContactToList(tx, { code: goCode, ...x }))
          : await run(db, id, b, by);
        if (edit[2] === 'contacts' && out && out.id) await tcAddedNotify(req, [{ kind: 'contact', companyId: id, contactId: out.id }]);
        // a person put on a list gets their personal code now (patch 146); a failure never undoes the contact
        if (out && out.list === 'added') await tccodes.ensureCodes(db).catch((e) => console.error('codes:', e.message));
        return json(res, 200, out);
      }
    }
    // THE EXCEL IMPORT, an admin one-off (src/tcimport.js). GET says what this batch has done so far; POST without
    // apply is the PREVIEW (counts only, writes nothing); apply: true with the preview's hash writes, once.
    if (p === '/api/admin/tc/import' && (req.method === 'GET' || req.method === 'POST')) {
      if (!(await adminOf(req))) return json(res, 403, { error: 'The import is for admins only.' });
      if (req.method === 'GET') {
        const rows = await db.prepare('SELECT outcome, COUNT(*) AS n FROM tc_import_rows WHERE batch = ? GROUP BY outcome').all(tc.TC.import.batch);
        return json(res, 200, { batch: tc.TC.import.batch, files: tc.TC.import.files, done: Object.fromEntries(rows.map((r) => [r.outcome, r.n])) });
      }
      const b = await body(req, tc.TC.import.maxBytes);
      const files = tcimport.readFiles(b);
      const opts = { pastNext: b.pastNext || 'overdue', hash: b.hash };
      if (b.apply !== true) return json(res, 200, { preview: true, ...(await tcimport.preview(db, files, opts)).counts });
      return json(res, 200, await tcimport.apply(db, files, opts, await actorOf(req, b)));
    }
    // THE SEASON SEED, the same shape (src/tcseason.js): the Excel's exhibition and calendar tabs become events, once.
    // GET and POST without apply are the preview (counts only, writes nothing); apply: true with the preview's hash writes.
    if (p === '/api/admin/tc/season-seed' && (req.method === 'GET' || req.method === 'POST')) {
      if (!(await adminOf(req))) return json(res, 403, { error: 'The seed is for admins only.' });
      const b = req.method === 'POST' ? await body(req, 16 * 1024) : {};
      if (b.apply !== true) return json(res, 200, await tcseason.seedPreview(db));
      return json(res, 200, await tcseason.seedApply(db, { hash: b.hash }, await actorOf(req, b)));
    }
    // THE CLIENT HUB IMPORT, the same shape (src/tcclienthub.js): Client Hub contacts come into Intake once.
    if (p === '/api/admin/tc/import-clienthub' && (req.method === 'GET' || req.method === 'POST')) {
      if (!(await adminOf(req))) return json(res, 403, { error: 'The import is for admins only.' });
      const ch = tc.TC.clienthubImport;
      if (req.method === 'GET') {
        const rows = await db.prepare('SELECT outcome, COUNT(*) AS n FROM tc_import_rows WHERE batch = ? GROUP BY outcome').all(ch.batch);
        return json(res, 200, { batch: ch.batch, files: ch.files, done: Object.fromEntries(rows.map((r) => [r.outcome, Number(r.n)])) });
      }
      const b = await body(req, ch.maxBytes);
      const files = tcimport.readFiles(b, { names: ch.files });
      if (b.apply !== true) return json(res, 200, { preview: true, ...(await tcclienthub.preview(db, files)).counts });
      return json(res, 200, await tcclienthub.apply(db, files, { hash: b.hash }, await actorOf(req, b)));
    }
    // THE CLIENT HUB REVIEW LIST (src/tcreview.js). The admin loads it once (preview, then apply with the hash); the
    // Training Centre team places its contacts or sets them aside (behind the tc area gate, like every /api/tc/ route).
    if (p === '/api/admin/tc/review-load' && (req.method === 'GET' || req.method === 'POST')) {
      if (!(await adminOf(req))) return json(res, 403, { error: 'Loading the review list is for admins only.' });
      if (req.method === 'GET') return json(res, 200, await tcreview.reviewCounts(db));
      const b = await body(req, tc.TC.clienthubReview.maxBytes * 2);
      const files = tcimport.readFiles(b, { names: tc.TC.clienthubReview.files });
      if (b.apply !== true) return json(res, 200, { preview: true, ...(await tcreview.previewLoad(db, files)).counts });
      return json(res, 200, await tcreview.applyLoad(db, files, { hash: b.hash }, await actorOf(req, b)));
    }
    // THE GRAND OPENING (src/tcgo.js, the owner's pick G1): the page, its people and its sends, behind the tc gate; the
    // import of Client Hub's extract is for admins (preview, then apply with the hash).
    if (p === '/api/admin/tc/go-import' && (req.method === 'GET' || req.method === 'POST')) {
      if (!(await adminOf(req))) return json(res, 403, { error: 'The Grand Opening import is for admins only.' });
      if (req.method === 'GET') return json(res, 200, { files: tc.TC.grandOpening.files, ...(await tcgo.goCount(db)),
        last: (await db.prepare('SELECT applied_at, applied_by, hash FROM tc_go_imports ORDER BY id DESC LIMIT 1').get()) || null });
      const b = await body(req, tc.TC.grandOpening.maxBytes * 3);
      const files = tcimport.readFiles(b, { names: tc.TC.grandOpening.files });
      if (b.apply !== true) return json(res, 200, { preview: true, ...(await tcgo.previewImport(db, files)).counts });
      return json(res, 200, await tcgo.applyImport(db, files, { hash: b.hash }, await actorOf(req, b)));
    }
    if (p === '/api/tc/go' && req.method === 'GET') {
      return json(res, 200, url.searchParams.get('count') === '1' ? await tcgo.goCount(db) : await tcgo.goPage(db));
    }
    if (p === '/api/tc/go/people' && req.method === 'GET') {
      return json(res, 200, await tcgo.goPeople(db, { group: String(url.searchParams.get('group') || 'notReached'), state: String(url.searchParams.get('state') || '') }));
    }
    if (p === '/api/tc/go/sends' && req.method === 'GET') return json(res, 200, await tcgo.goSends(db));
    // IMPORT PEOPLE FROM A FILE (the owner's pick A, 28.10.2026; src/tcpeople.js): the browser reads the file and sends the
    // matched rows; preview writes nothing, apply writes in one transaction
    if ((p === '/api/tc/import/people/preview' || p === '/api/tc/import/people/apply') && req.method === 'POST') {
      const b = await body(req, 4 * 1024 * 1024);
      if (p.endsWith('/preview')) return json(res, 200, await tcpeople.importPreview(db, b.rows));
      const by = await actorOf(req, b);
      const t0 = new Date(Date.now() - 1000).toISOString();
      const out = await tcpeople.importApply(db, b.rows, b.picks || {}, by);
      const newCos = (await db.prepare('SELECT id FROM tc_companies WHERE created_at >= ? AND created_by = ?').all(t0, by)).map((r) => ({ kind: 'company', companyId: Number(r.id) }));
      const newCoIds = new Set(newCos.map((x) => x.companyId));
      const newKs = (await db.prepare('SELECT id, company_id FROM tc_company_contacts WHERE created_at >= ? AND created_by = ?').all(t0, by))
        .filter((r) => !newCoIds.has(Number(r.company_id))).map((r) => ({ kind: 'contact', companyId: Number(r.company_id), contactId: Number(r.id) }));
      await tcAddedNotify(req, [...newCos, ...newKs]);
      console.log(`tc import people: ${by} added ${out.added} updated ${out.updated} new companies ${out.newCompanies}`);
      return json(res, 200, out);
    }
    // COMPANY FAMILIES (the owner's pick B, 28.10.2026; src/tcfam.js): the suggestions and the families, one company's
    // family (?company=), confirm, Not a family, Unlink
    if (p === '/api/tc/families' && req.method === 'GET') {
      const company = String(url.searchParams.get('company') || '');
      if (company) {
        if (!/^\d{1,9}$/.test(company)) return json(res, 400, { error: 'Which company?' });
        return json(res, 200, { family: await tcfam.familyOf(db, Number(company)) });
      }
      // the families only (06.11.2026, the owner: no "To look at" tab; families are decided by research)
      return json(res, 200, { families: await tcfam.familiesList(db) });
    }
    const famAct = p.match(/^\/api\/tc\/families(?:\/(dismiss|unlink))?$/);
    if (famAct && req.method === 'POST') {
      const b = await body(req);
      const by = await actorOf(req, b);
      if (famAct[1] === 'dismiss') return json(res, 200, await tcfam.dismissSuggestion(db, b.suggestion, by));
      if (famAct[1] === 'unlink') return json(res, 200, await tcfam.unlinkCompany(db, Number(b.companyId), by));
      return json(res, 200, await tcfam.confirmFamily(db, b, by));
    }
    // "SAME COMPANY?" is gone (patch 178, his words 24.11.2026 "all of the companies in the tab are the same, just check them yourself
    // and delete the tab!"): its groups were merged once (scripts/merge_same_ticked_2026_11_24.mjs); src/tcsame.js keeps the merge.
    // THE TRAINING CENTRE INBOX (patch 166, his "ok go"; src/tcwhatsapp.js): the WhatsApp messages to +371 6244 4609, one card per
    // number, Waiting or Handled (?handled=1); Done hands a number's waiting messages. Signed in, Training Centre area (above).
    if (p === '/api/tc/inbox' && req.method === 'GET') {
      return json(res, 200, await tcInbox(db, { handled: url.searchParams.get('handled') === '1', q: String(url.searchParams.get('q') || '').slice(0, 80) }));
    }
    // LESS DATABASE TRAFFIC (patch 205, his pick 30.11.2026 Supabase B): the menu's number is a count, never the whole list, and an
    // email card's whole conversation is read only when the card opens. Same area as the Inbox (above).
    if (p === '/api/tc/inbox/count' && req.method === 'GET') return json(res, 200, { n: await tcInboxWaitingCount(db) });
    if (p === '/api/tc/inbox/thread' && req.method === 'GET') {
      const t = await tcMailThread(db, String(url.searchParams.get('key') || '').slice(0, 200));
      return t ? json(res, 200, t) : json(res, 404, { error: 'No such conversation.' });
    }
    // THE TRAINING CENTRE EMAIL (patch 167, src/tcmail.js): is training@ connected (never a token), and an admin's one-time
    // "Connect training@": Google's own read-only consent; the callback keeps it only when the account is training@ itself.
    if (p === '/api/tc/mail' && req.method === 'GET') {
      const link = await db.prepare('SELECT connected_at FROM staff_mail_links WHERE user_email = ?').get(TC_MAILBOX);
      const st = await db.prepare("SELECT ran_at FROM sync_state WHERE name = 'tc_mail'").get();
      return json(res, 200, { mailbox: TC_MAILBOX, connected: Boolean(link), connectedAt: link ? link.connected_at : null, lastRun: st ? st.ran_at : null });
    }
    // "Make a link for training@" (patch 169): an admin only; the link is shown once to the admin, never stored as text
    if (p === '/api/tc/mail/link' && req.method === 'POST') {
      const me = await currentUser(req);
      if (!me || me.role !== 'admin') return refuseNotAdmin(res);
      const base = inviteOrigin(req);
      if (!base) return json(res, 503, { error: 'PUBLIC_BASE_URL is not set' });
      const inv = await tcMailInvite(db, me.name || me.email);
      return json(res, 200, { mailbox: TC_MAILBOX, link: `${base}/api/auth/tcmail/connect?t=${inv.token}`, expires: inv.expires });
    }
    if (p === '/api/tc/mail/connect' && req.method === 'GET') {
      const me = await currentUser(req);
      if (!me || me.role !== 'admin') return refuseNotAdmin(res);
      if (!process.env.CRM_SESSION_SECRET || !process.env.GOOGLE_REDIRECT_URI) return json(res, 503, { error: 'Google cannot be connected on this copy yet.' });
      const state = crypto.randomBytes(24).toString('base64url');
      const flow = signFlow({ state, purpose: 'tcmail', email: String(me.email).toLowerCase(), exp: Date.now() + FLOW_MINUTES * 60 * 1000 }, process.env.CRM_SESSION_SECRET);
      const to = staffMail.consentUrl({ env: process.env, state, redirectUri: process.env.GOOGLE_REDIRECT_URI, email: TC_MAILBOX });
      if (!to) return json(res, 503, { error: 'The Google client is not set on this copy.' });
      res.writeHead(302, { location: to, 'cache-control': 'no-store', 'set-cookie': flowCookie(flow, FLOW_MINUTES) });
      return res.end();
    }
    // NO PRIVATE CLIENTS IN INTAKE (24.11.2026, his words "we have private clients in n3!!!", his pick "Stays in Inbox only"): the
    // private person's conversation stays on its Inbox card; the tc_private_clients table stays in the database, unread.
    if (p === '/api/tc/inbox/done' && req.method === 'POST') {
      const b = await body(req);
      const r = await tcInboxDone(db, b.key, await actorOf(req, b));
      return json(res, r.ok ? 200 : 400, r);
    }
    // THE TRAINING CENTRE EMAIL AUTOMATION (patch 172, src/tcmailauto.js): Undo of a conversation Intake processed (the card
    // waits again), and a suggested reply for a waiting training@ card (to Copy; never sent). Training Centre area (above).
    if (p === '/api/tc/inbox/undo' && req.method === 'POST') {
      const b = await body(req);
      const r = await tcMailAuto.undoTc(db, b.key, await actorOf(req, b));
      return json(res, r.ok ? 200 : 400, r);
    }
    // HOW OUR CLIENTS CHANGED (26.10.2026, src/tcmr.js): the Client book chapter (?all=1 every client), one company's card
    if (p === '/api/tc/trends' && req.method === 'GET') {
      const company = String(url.searchParams.get('company') || '');
      if (company) {
        if (!/^\d{1,9}$/.test(company)) return json(res, 400, { error: 'Which company?' });
        return json(res, 200, await tcmr.companyMr(db, Number(company)));
      }
      // Energy (his pick 30.11.2026, "Energy only"): the review and the Excel figures both over that division's companies
      const area = tc.AREA_IDS.includes(String(url.searchParams.get('area') || '')) ? String(url.searchParams.get('area')) : '';
      const h = await tchome.homeYear(db, { me: await tcMe(req, url), area });
      const excelByYear = Object.fromEntries((h.byYear || []).map((r) => [r.year, r.excel ?? r.n]));   // the Excel's own figure, also for a review year
      return json(res, 200, await tcmr.trends(db, { all: url.searchParams.get('all') === '1', excelByYear, area }));
    }
    // FIX AN ADDRESS THAT BOUNCED (the owner's pick A, 26.10.2026; src/tcgo.js): the list, one fix, the waiting fixes as a file
    if (p === '/api/tc/go/bounced' && req.method === 'GET') return json(res, 200, await tcgo.bounceList(db, await tcMe(req, url)));
    if (p === '/api/tc/go/bounced' && req.method === 'POST') {
      const b = await body(req);
      if (!/^\d{1,9}$/.test(String(b.guestId ?? ''))) return json(res, 400, { error: 'Which person?' });
      return json(res, 200, await tcgo.bounceFix(db, Number(b.guestId), String(b.email ?? ''), await actorOf(req, b)));
    }
    if (p === '/api/tc/go/bounced.xlsx' && req.method === 'GET') {
      const list = await tcgo.bounceWaiting(db);
      const me = await tcMe(req, url);
      console.log(`tc download: ${me ? me.email || me.name : 'unknown'} fixed addresses ${list.length} people`);
      const rows = [['Company', 'Name', 'Address that bounced', 'New address', 'Client Hub id', 'Fixed by', 'Fixed on'],
        ...list.map((r) => [r.company, r.name, r.oldEmail, r.newEmail, r.chContactId, r.fixedBy, r.fixedAt ? r.fixedAt.slice(0, 10) : ''])];
      const name = `Grand Opening fixed addresses ${localDate()}.xlsx`;
      res.writeHead(200, { 'content-type': XLSX_TYPE, 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${name}"` });
      return res.end(rowsToXlsx(rows, { bold: [0], sheetName: 'Fixed', title: name }));
    }
    // DO NOT INVITE / HOLD (the owner's rule 28.10.2026: per event or campaign; src/tcgo.js): the list, ?company= one
    // company's marks, ?q= the search to add; add; undo / release / make final; the list as a file
    if (p === '/api/tc/go/marks' && req.method === 'GET') {
      const company = String(url.searchParams.get('company') || '');
      if (company) {
        if (!/^\d{1,9}$/.test(company)) return json(res, 400, { error: 'Which company?' });
        return json(res, 200, { rows: await tcgo.companyMarks(db, Number(company)) });
      }
      if (url.searchParams.has('q')) return json(res, 200, await tcgo.markSearch(db, String(url.searchParams.get('q') || '').slice(0, 100)));
      return json(res, 200, await tcgo.marksList(db));
    }
    if (p === '/api/tc/go/marks' && req.method === 'POST') {
      const b = await body(req);
      return json(res, 200, await tcgo.markAdd(db, b, await actorOf(req, b)));
    }
    const markAct = p.match(/^\/api\/tc\/go\/marks\/(\d{1,9})\/(end|final)$/);
    if (markAct && req.method === 'POST') {
      const b = await body(req);
      const by = await actorOf(req, b);
      return json(res, 200, markAct[2] === 'end' ? await tcgo.markEnd(db, Number(markAct[1]), by) : await tcgo.markFinal(db, Number(markAct[1]), by));
    }
    if (p === '/api/tc/go/marks.xlsx' && req.method === 'GET') {
      const M = await tcgo.marksList(db);
      const me = await tcMe(req, url);
      console.log(`tc download: ${me ? me.email || me.name : 'unknown'} do not invite ${M.rows.length} marks`);
      const rows = [['Company', 'Person', 'Email', 'For', 'Mark', 'Why', 'By', 'On'],
        ...M.rows.map((r) => [r.company, r.contactId ? r.person : `the whole company (${r.people})`, r.email, r.sendLabel, r.kind === 'hold' ? 'Hold' : 'Do not invite', r.whyLabel, r.by, r.at ? r.at.slice(0, 10) : ''])];
      const name = `Grand Opening do not invite ${localDate()}.xlsx`;
      res.writeHead(200, { 'content-type': XLSX_TYPE, 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${name}"` });
      return res.end(rowsToXlsx(rows, { bold: [0], sheetName: 'Do not invite', title: name }));
    }
    // THE STAGE 2 LISTS PER MANAGER (the owner's pick A, 26.10.2026): the tabs, one manager's list with its answers, its file
    // STAGE 2 SENDING (30.10.2026, src/tcs2send.js; the owner's pick): admins only. The cards and the log, Test to me, Send next.
    if (p === '/api/tc/go/stage2/sending' && req.method === 'GET') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      return json(res, 200, await tcs2send.overview(db));
    }
    if ((p === '/api/tc/go/stage2/test' || p === '/api/tc/go/stage2/send') && req.method === 'POST') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      const b = await body(req);
      const me = await currentUser(req);
      const out = p.endsWith('/test') ? await tcs2send.sendTest(db, String(b.sender || ''), me)
        : await tcs2send.sendNext(db, String(b.sender || ''), String(b.batch || ''), me);
      return json(res, out.ok ? 200 : 400, out.ok ? out : { error: out.why });
    }
    // AFTER THE ANSWER (05.11.2026, src/tcgomail.js): Reminder 1; admins only, sent only on Send
    if (p === '/api/tc/go/mails' && req.method === 'GET') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      return json(res, 200, await tcgomail.overview(db, await tcrsvp.answers()));
    }
    if (p === '/api/tc/go/mails/preview' && req.method === 'GET') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      const kind = String(url.searchParams.get('kind') || '');
      if (!tcgomail.KINDS.includes(kind)) return json(res, 400, { error: 'Which email?' });
      return json(res, 200, tcgomail.preview(kind));
    }
    if (p === '/api/tc/go/mails/send' && req.method === 'POST') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      const b = await body(req);
      const out = await tcgomail.sendNext(db, String(b.kind || ''), String(b.sender || ''), await tcrsvp.answers(), await currentUser(req));
      return json(res, out.ok ? 200 : 400, out.ok ? out : { error: out.why });
    }
    // THE GRAND OPENING DEMO (05.11.2026, src/godemo.js): the page and its files, for the configured accounts only
    if (req.method === 'GET' && (p === '/api/tc/go/demo' || p.startsWith(godemo.PREFIX))) {
      const me = await currentUser(req);
      if (!godemo.mayView(me)) {
        res.writeHead(403, { 'content-type': 'text/html; charset=utf-8' });
        return res.end('<!doctype html><meta charset="utf-8"><title>Grand Opening demo</title><p style="font:16px Inter,Arial,sans-serif;padding:40px">This demo opens for the accounts it was made for. <a href="/#/tc/go">Back to the Grand Opening</a></p>');
      }
      // no redirect (05.11.2026): Vercel takes the trailing slash off, so /demo -> /demo/ looped; the page carries a <base> instead
      let f = godemo.fileFor(p, me);
      if (!f) return json(res, 404, { error: 'not found' });
      if (f.body !== undefined && f.body.includes('{{MOTHER_COMPANIES}}')) { const facts = { ...(await tcgo.goDemoFacts(db)), landing: await tcrsvp.landingCounts() }; f = godemo.withCount(f, facts.mothers, facts); }
      res.writeHead(200, { 'content-type': f.type, 'cache-control': 'no-store', 'x-frame-options': 'SAMEORIGIN', 'x-content-type-options': 'nosniff' });
      return res.end(godemo.read(f));
    }
    // THE LIVE STAGE 2 LETTERS for the preview panels (10.11.2026, src/godemo.js letterPage): any Training Centre account
    const lt = p.match(/^\/api\/tc\/go\/letter\/(confirm|invite)$/);
    if (lt && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'SAMEORIGIN', 'x-content-type-options': 'nosniff' });
      return res.end(godemo.letterPage(lt[1], await currentUser(req)));
    }
    if (p === '/api/tc/go/demo-access' && req.method === 'GET') return json(res, 200, { ok: godemo.mayView(await currentUser(req)) });
    // THE GIFT PER COMPANY (04.11.2026): Physical or Digital on a company tile; any Training Centre account sets it
    if (p === '/api/tc/go/gift' && req.method === 'POST') {
      try { const b = await body(req); return json(res, 200, await tcgo.setGift(db, String(b.key || ''), String(b.kind || ''), await actorOf(req, b))); }
      catch (e) { if (e instanceof tc.TcInputError) return json(res, 400, { error: e.message }); throw e; }
    }
    // CLIENT WORK (his picks 17.12.2026 "Inside Clients", layout A, "only b2b"; src/tcclientwork.js): the two send-out groups with
    // their step counts, the chosen group's companies, and one company's letter as a preview. GET only: nothing is sent from here.
    if (p === '/api/tc/client-work' && req.method === 'GET') {
      return json(res, 200, await tcclientwork.clientWork(db, { seg: url.searchParams.get('seg') || 'winback', size: Number(url.searchParams.get('size') || 50) }));
    }
    // A person's answer on an N3 look-alike (his rule 19.12.2026; src/tcn3.js decidePair): "Same company" links it, "Not this" never again
    if (p === '/api/tc/n3-links/decide' && req.method === 'POST') {
      const b = await body(req);
      const r = await decidePair(db, { n3Id: b.n3Id, tcId: b.tcId, same: b.same === true, by: await actorOf(req, b) });
      if (r.error) return json(res, r.error === 'not found' ? 404 : 400, r);
      return json(res, 200, r);
    }
    if (p === '/api/tc/client-work/letter' && req.method === 'GET') {
      const L = await tcclientwork.letterFor(db, { seg: url.searchParams.get('seg'), id: Number(url.searchParams.get('id')) });
      return json(res, L.error ? 404 : 200, L);
    }
    // MY CLIENTS ON TC HOME (his word 17.12.2026, src/tcmylist.js myClients): the companies on the signed-in owner's own Grand
    // Opening list; an account with no list gets none (an admin too: Home shows each manager their own)
    if (p === '/api/tc/my-clients' && req.method === 'GET') {
      const me = await currentUser(req);
      return json(res, 200, await tcmylist.myClients(db, tcmylist.ownCode(me), Number(url.searchParams.get('size') || 6)));
    }
    // MY GRAND OPENING LIST (12.11.2026, src/tcmylist.js): the owner their own list only, an admin every list; nothing is sent
    if (p === '/api/tc/go/mylist' && req.method === 'GET') {
      const me = await currentUser(req), admin = Boolean(await adminOf(req));
      const code = String(url.searchParams.get('sender') || '');
      if (!code) { const lists = tcmylist.openable(me, admin); return json(res, 200, { lists, names: tcmylist.listNames(lists), mine: tcmylist.ownCode(me) }); }
      if (!tcmylist.mayOpen(me, admin, code)) return json(res, 403, { error: 'This list is not yours.' });
      // the calendar chip on the cards (07.12.2026, src/tccal.js): which companies on the list get a calendar, from whom, how
      try { return json(res, 200, { ...(await tcmylist.myList(db, code, String((me && me.email) || ''))), calendars: await tccal.goCalendars(db) }); }
      catch (e) { if (e instanceof tc.TcInputError) return json(res, 400, { error: e.message }); throw e; }
    }
    // MY CALENDARS (07.12.2026, src/tccal.js; his pick "another list for calendars ... next to GO list"): a person their own list
    // (their rows and All's), an admin every person's; a row is changed by an admin or on the list it is on. Nothing is sent.
    if (p === '/api/tc/calendars' && req.method === 'GET') {
      const me = await currentUser(req), admin = Boolean(await adminOf(req));
      const key = tccal.calKey(url.searchParams.get('owner'));
      if (key && !tccal.mayOpenCal(me, admin, key)) return json(res, 403, { error: 'This list is not yours.' });
      return json(res, 200, await tccal.calList(db, key, { me, admin }));
    }
    // THE PRINTED INVITATIONS WITH THE CALENDARS (his rule 07.12.2026 "Visi kuriem būs kalendārs būs arī fizisks uzaicinājums"):
    // the rows of the list shown whose calendar takes a printed invitation, as Excel; the same access as the list. Nothing is written.
    if (p === '/api/tc/calendars/printed.xlsx' && req.method === 'GET') {
      const me = await currentUser(req), admin = Boolean(await adminOf(req));
      const key = tccal.calKey(url.searchParams.get('owner'));
      if (key && !tccal.mayOpenCal(me, admin, key)) return json(res, 403, { error: 'This list is not yours.' });
      const L = await tccal.calList(db, key, { me, admin });
      if (!L.key) return json(res, 403, { error: 'There is no list for this account.' });
      // + the companies invited with a printed invitation on a Grand Opening list that have no calendar (07.12.2026: a company with
      // no people, as the new Lithuania + Estonia ones, prints from here too)
      const extra = await tccal.printedFromLists(db, L.key, new Set(L.rows.map((r) => r.companyId).filter(Boolean)));
      const name = `Printed invitations ${localDate()}.xlsx`;
      // a row for a person or an internal team prints with no company name (his pick 07.12.2026): the name is only the label;
      // about 10 % extra blank invitations, one line with the count (his pick 07.12.2026)
      const lines = [...L.rows.filter((r) => r.printed).map((r) => [tccal.noNameOnSticker(r) ? '' : r.name, r.address, r.country, r.how === 'post' ? 'By mail' : 'By hand', r.ownerName, r.calendars, r.gifts, r.go.text, 'Calendar', tccal.noNameOnSticker(r) ? r.name : '']),
        ...extra.map((r) => [r.name, r.address, r.country, r.how, '', 0, 0, r.go, 'Grand Opening list', ''])];
      const blank = Math.ceil(lines.length * 0.1);
      const file = rowsToXlsx([['Company', 'Address', 'Country', 'How', 'Calendar owner', 'Calendars', 'Gifts', 'Grand Opening', 'From', 'Label (internal)'],
        ...lines, ['', '', '', 'Blank, no company', '', blank, 0, '', 'Blank', `${blank} blank invitations`]],
        { bold: [0], sheetName: 'Printed invitations', title: name });
      res.writeHead(200, { 'content-type': XLSX_TYPE, 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${name}"` });
      return res.end(file);
    }
    if (p === '/api/tc/calendars/row' && req.method === 'POST') {
      const me = await currentUser(req), admin = Boolean(await adminOf(req));
      const b = await body(req);
      try { return json(res, 200, await tccal.editRow(db, Number(b.id), b, await actorOf(req, b), { me, admin })); }
      catch (e) { if (e instanceof tc.TcInputError) return json(res, e.status || 400, { error: e.message }); throw e; }
    }
    if (/^\/api\/tc\/go\/mylist\/(save|draft|discard)$/.test(p) && req.method === 'POST') {
      const me = await currentUser(req), admin = Boolean(await adminOf(req));
      const b = await body(req), code = String(b.sender || '');
      if (!tcmylist.mayOpen(me, admin, code)) return json(res, 403, { error: 'This list is not yours.' });
      const actor = await actorOf(req, b), what = p.split('/').pop(), editor = String((me && me.email) || actor || '');
      const base = b.base === undefined || b.base === null ? null : Number(b.base);
      try {
        if (what === 'save') return json(res, 200, await tcmylist.saveState(db, code, b.state, actor, base, editor, b.changes && typeof b.changes === 'object' ? b.changes : null));
        if (what === 'draft') return json(res, 200, await tcmylist.saveDraft(db, code, b.state, actor, base || 0, editor));
        return json(res, 200, await tcmylist.dropDraft(db, code, editor));
      } catch (e) {
        if (e instanceof tcmylist.MlConflict) return json(res, 409, { error: e.message, by: e.by, at: e.at, conflict: true });
        if (e instanceof tc.TcInputError) return json(res, 400, { error: e.message });
        throw e;
      }
    }
    // PASS ON (patch 152, 16.11.2026; src/tcgopass.js): the owner of the list the person is on (or passed to), or an admin
    // WAIVER (patch 160): /waiver puts a person from the list on the shared list, /take takes one from there onto the list
    if (['/api/tc/go/mylist/pass', '/api/tc/go/mylist/accept', '/api/tc/go/mylist/waiver', '/api/tc/go/mylist/take', '/api/tc/go/mylist/hide', '/api/tc/go/mylist/undo'].includes(p) && req.method === 'POST') {
      const me = await currentUser(req), admin = Boolean(await adminOf(req));
      const b = await body(req), code = String(b.sender || '');
      if (!tcmylist.mayOpen(me, admin, code)) return json(res, 403, { error: 'This list is not yours.' });
      try {
        const actor = await actorOf(req, b);
        if (p.endsWith('/accept')) return json(res, 200, await tcgopass.accept(db, code, Number(b.id), actor));
        if (p.endsWith('/waiver')) return json(res, 200, await tcgopass.waive(db, code, Number(b.id), actor));
        if (p.endsWith('/take')) return json(res, 200, await tcgopass.take(db, code, Number(b.id), actor));
        if (p.endsWith('/hide')) return json(res, 200, await tcgopass.hide(db, code, Number(b.id), actor));
        // UNDO (the owner, 15.12.2026, "the least steps"): Invite, Don't invite and Waiver act at once and can be taken back
        if (p.endsWith('/undo')) return json(res, 200, await tcgopass.undo(db, code, Number(b.id), String(b.how || ''), String(b.prev || ''), actor));
        // in the app only, no email (the owner, 16.11.2026: "so appa tikai!")
        return json(res, 200, await tcgopass.passOn(db, code, Number(b.id), String(b.to || ''), actor));
      } catch (e) { if (e instanceof tc.TcInputError) return json(res, 400, { error: e.message }); throw e; }
    }
    // ADD EMAIL on a list (patch 149, 16.11.2026): a Postcard only person gets an email; the owner on their own list, an admin any
    if (p === '/api/tc/go/mylist/email' && req.method === 'POST') {
      const me = await currentUser(req), admin = Boolean(await adminOf(req));
      const b = await body(req), code = String(b.sender || '');
      if (!tcmylist.mayOpen(me, admin, code)) return json(res, 403, { error: 'This list is not yours.' });
      try {
        const out = await tcmylist.addEmail(db, code, Number(b.id), b.email, await actorOf(req, b));
        await tccodes.ensureCodes(db).catch((e) => console.error('codes:', e.message));   // patch 146: an email = a personal code
        return json(res, 200, out);
      }
      catch (e) { if (e instanceof tc.TcInputError) return json(res, 400, { error: e.message }); throw e; }
    }
    // ADD COMPANY on a list (his pick 15.12.2026, "B"): a person who came in with no company gets one; the owner on their own list
    // (or the list he is passed to, or the shared list), an admin any
    if (p === '/api/tc/go/mylist/company' && req.method === 'POST') {
      const me = await currentUser(req), admin = Boolean(await adminOf(req));
      const b = await body(req), code = String(b.sender || '');
      if (!tcmylist.mayOpen(me, admin, code)) return json(res, 403, { error: 'This list is not yours.' });
      try { return json(res, 200, await tcmylist.addCompany(db, code, Number(b.id), b.company, await actorOf(req, b))); }
      catch (e) { if (e instanceof tc.TcInputError) return json(res, 400, { error: e.message }); throw e; }
    }
    // THE PEOPLE OFF EVERY LIST (patch 149, 16.11.2026; every figure has legs): each with the reason, for an admin
    if (p === '/api/tc/go/leftoff' && req.method === 'GET') {
      if (!(await adminOf(req))) return json(res, 403, { error: 'An admin opens this.' });
      return json(res, 200, { groups: await tcmylist.leftOff(db) });
    }
    // THE CARDS EXPORT (patch 147, 16.11.2026): one row per invited company with its card, place and QR link, for the print run;
    // an owner their own list, an admin every list; signed-in only (the area check above). Fails closed when the cards are not reachable.
    if (p === '/api/tc/go/cards.csv' && req.method === 'GET') {
      const me = await currentUser(req), admin = Boolean(await adminOf(req));
      const codes = tcmylist.openable(me, admin);
      if (!codes.length) return json(res, 403, { error: 'There is no list for this account.' });
      const rows = await tcmylist.cardRows(db, codes);
      if (!rows) return json(res, 503, { error: 'The cards are not reachable.' });
      // a cell that starts with = + - @ is written as text, so a spreadsheet never runs it
      const cell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
      const csv = [['Company', 'Place', 'Card code', 'QR link', 'Delivery', 'Dear', 'Invited people', 'Country', 'List owner'],
        ...rows.map((r) => [r.company, r.place, r.code, r.qr, r.way, r.dear, r.names, r.country, r.owner])].map((r) => r.map(cell).join(',')).join('\r\n');
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store',
        'content-disposition': `attachment; filename="Grand Opening cards ${localDate()}.csv"` });
      return res.end('\uFEFF' + csv);
    }
    // THE POSTCARD LIST (12.11.2026): the invited people whose company goes in person or by mail; an owner their own, an admin all
    if ((p === '/api/tc/go/postcards' || p === '/api/tc/go/postcards.xlsx') && req.method === 'GET') {
      const me = await currentUser(req), admin = Boolean(await adminOf(req));
      const codes = tcmylist.openable(me, admin);
      if (!codes.length) return json(res, 403, { error: 'There is no list for this account.' });
      const rows = await tcmylist.postcardRows(db, codes);
      if (p === '/api/tc/go/postcards') return json(res, 200, { rows });
      const WAY = { printed: 'Printed (how: later)', in_person: 'In person', post: 'By mail' };
      const name = `Postcard list ${localDate()}.xlsx`;
      const file = rowsToXlsx([['Person', 'Position', 'Company', 'Country', 'How', 'Address', 'List owner'],
        ...rows.map((r) => [r.person, r.position, r.company, r.country, WAY[r.way] || '', r.address, r.owner])], { bold: [0], sheetName: 'Postcard list', title: name });
      res.writeHead(200, { 'content-type': XLSX_TYPE, 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${name}"` });
      return res.end(file);
    }
    if (p === '/api/tc/go/stage2' && req.method === 'GET') {
      const code = String(url.searchParams.get('sender') || '');
      if (!code) return json(res, 200, await tcgo.stage2Senders(db, await tcMe(req, url)));
      try { const ans = await tcrsvp.answers(); return json(res, 200, { sender: code, rows: await tcgo.stage2List(db, code, ans), gifts: await tcgo.giftMap(db) }); }
      catch (e) { if (e instanceof tc.TcInputError) return json(res, 400, { error: e.message }); throw e; }
    }
    // THE DOOR BY CARD (16.11.2026, patch 148; src/tcdoor.js; LOCKED "Invitation QR only"): the invitation card's QR or code,
    // any Training Centre account. One piece per card; tick who is here; link a card no company has yet; find a guest by name.
    if (p === '/api/tc/go/door' && req.method === 'GET') return json(res, 200, { totals: await tcdoor.totals(db) });
    if (p === '/api/tc/go/door/find' && req.method === 'GET') {
      return json(res, 200, await tcdoor.find(db, String(url.searchParams.get('q') || ''), await tctickets.registrations()));
    }
    if ((p === '/api/tc/go/door' || p === '/api/tc/go/door/piece' || p === '/api/tc/go/door/tick' || p === '/api/tc/go/door/add' || p === '/api/tc/go/door/link') && req.method === 'POST') {
      const b = await body(req), what = p.split('/')[5] || 'scan', actor = await actorOf(req, b), regs = await tctickets.registrations();
      const code = String(b.code || b.t || '').slice(0, 300);
      try {
        if (what === 'scan') return json(res, 200, await tcdoor.scan(db, code, regs));
        if (what === 'piece') return json(res, 200, await tcdoor.handOver(db, code, regs, actor));
        if (what === 'tick') return json(res, 200, await tcdoor.tick(db, code, String(b.person || '').slice(0, 120), b.here !== false, regs, actor));
        if (what === 'add') return json(res, 200, await tcdoor.addPerson(db, code, String(b.name || ''), regs, actor));
        return json(res, 200, await tcdoor.link(db, code, Number(b.companyId), regs, actor));
      } catch (e) { if (e instanceof tc.TcInputError) return json(res, 400, { error: e.message }); throw e; }
    }
    // STAGE 3, THE TICKET (12.11.2026, src/tctickets.js): admins only, like Stage 2 sending; a ticket goes only on Send
    if (p === '/api/tc/go/tickets' && req.method === 'GET') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      return json(res, 200, await tctickets.overview(db, await tctickets.registrations()));
    }
    if (p === '/api/tc/go/tickets/preview' && req.method === 'GET') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      const s = ((((tc.TC.grandOpening || {}).stage2 || {}).senders) || []).find((x) => x.code === String(url.searchParams.get('sender') || ''));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(tctickets.previewHtml(s ? { name: s.name || s.label } : {}));
    }
    if (p === '/api/tc/go/tickets/send' && req.method === 'POST') {
      if (!(await adminOf(req))) return refuseNotAdmin(res);
      const b = await body(req);
      const out = await tctickets.sendNext(db, String(b.sender || ''), await tctickets.registrations(), await currentUser(req));
      return json(res, out.ok ? 200 : 400, out.ok ? out : { error: out.why });
    }
    // THE PHYSICAL LIST (05.11.2026; one row per mother company, no place, since 12.11.2026): people and address, as a file
    if (p === '/api/tc/go/physical.xlsx' && req.method === 'GET') {
      const list = await tcgo.physicalList(db, await tcrsvp.answers());
      const me = await tcMe(req, url);
      console.log(`tc download: ${me ? me.email || me.name : 'unknown'} physical ${list.length} companies`);
      const rows = [['Company', 'Answered Yes', 'List', 'People', 'Positions', 'Emails', 'Address', 'City', 'Country'],
        ...list.map((g) => [g.company, g.yes ? 'Yes' : '', g.lists, g.people.map((x) => x.name).join('; '), g.people.map((x) => x.position).join('; '),
          g.people.map((x) => x.email).filter(Boolean).join('; '), g.address, g.city, g.country])];
      const name = `Grand Opening Physical ${localDate()}.xlsx`;
      res.writeHead(200, { 'content-type': XLSX_TYPE, 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${name}"` });
      return res.end(rowsToXlsx(rows, { bold: [0], sheetName: 'Physical', title: name }));
    }
    if (p === '/api/tc/go/stage2.xlsx' && req.method === 'GET') {
      const code = String(url.searchParams.get('sender') || '');
      let list;
      try { list = await tcgo.stage2List(db, code, await tcrsvp.answers()); } catch (e) { if (e instanceof tc.TcInputError) return json(res, 400, { error: e.message }); throw e; }
      const me = await tcMe(req, url);
      console.log(`tc download: ${me ? me.email || me.name : 'unknown'} stage2 ${code} ${list.length} people`);
      const word = { yes: 'Yes', maybe: 'Maybe', no: 'No' };
      const rows = [['Name', 'Company', 'Position', 'Country', 'Email', 'Answer', 'People', 'Answered on'],
        ...list.filter((r) => !r.marked).map((r) => [r.name, r.company, r.position, r.country, r.email, r.answer ? word[r.answer] : '', r.answer && r.answer !== 'no' ? r.people : '', r.at ? r.at.slice(0, 10) : ''])];
      const name = `Grand Opening ${code} ${localDate()}.xlsx`;
      res.writeHead(200, { 'content-type': XLSX_TYPE, 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${name}"` });
      return res.end(rowsToXlsx(rows, { bold: [0], sheetName: code, title: name }));
    }
    // THE RSVP ANSWERS (26.10.2026, src/tcrsvp.js): read live from Client Hub, read-only; ?company=<id> for one company's page
    if (p === '/api/tc/go/rsvp' && req.method === 'GET') {
      const company = String(url.searchParams.get('company') || '');
      if (company) {
        if (!/^\d{1,9}$/.test(company)) return json(res, 400, { error: 'Which company?' });
        return json(res, 200, { rows: await tcrsvp.rsvpForCompany(db, Number(company)) });
      }
      return json(res, 200, await tcrsvp.rsvpPage(db, { me: await tcMe(req, url), scope: url.searchParams.get('scope') === 'mine' ? 'mine' : 'team' }));
    }
    if (p === '/api/tc/review' && req.method === 'GET') {
      return json(res, 200, url.searchParams.get('count') === '1' ? await tcreview.reviewCounts(db) : await tcreview.listReview(db));
    }
    if (p === '/api/tc/review/place' && req.method === 'POST') {
      const b = await body(req, 64 * 1024);
      return json(res, 200, await tcreview.place(db, b.items, await actorOf(req, b)));
    }
    if (p === '/api/tc/review/set-aside' && req.method === 'POST') {
      const b = await body(req, 64 * 1024);
      return json(res, 200, await tcreview.setAside(db, b.ids, b.reason, await actorOf(req, b)));
    }

    // ------------------------------------------------------------- feedback -
    // Anybody using the app can report a bug or an idea from the screen they are
    // on. Reading it back is admin-only. NOTE: there is no login yet, so 'admin'
    // here means the name in the actor picker. It is a workflow rule, not a
    // security boundary, and it becomes one only when authentication exists.
    if (req.method === 'POST' && p === '/api/feedback') {
      const b = await body(req, 3 * 1024 * 1024);
      const saved = await saveFeedback(db, {
        kind: readKind(b.kind),
        body: readBody(b.body),
        path: readPath(b.path),
        screenshot: readScreenshot(b.screenshot),
        by: await actorOf(req, b),
        at: nowIso(),
      });
      // Saved first; the email is after it and can never fail the feedback (04.10.2026).
      const item = { id: saved.id, kind: readKind(b.kind), body: readBody(b.body),
        path: readPath(b.path), by: await actorOf(req, b), at: nowIso(), screenshot: saved.screenshot, origin: originOf(req) };
      // NO NOTIFICATIONS ON WEEKENDS (21.12.2026, src/weekend.js): kept in the outbox, sent with the Monday run
      const mailed = isWeekend() ? { ok: false, held: await holdFeedback(db, item) } : await notify.sendFeedbackEmail(db, item);
      return json(res, 200, { ok: true, ...saved, emailed: mailed.ok });
    }

    // The Help center's questions (dev kit part 3): anybody signed in counts one open of a
    // question. The counts are background analytics for the builders: the Help center shows the
    // questions in the order of config/help.json and never reads them (the owner, 01.10.2026: Help is
    // not a popularity system). Behind the sign-in door above.
    if (req.method === 'POST' && p === '/api/help/opened') {
      const b = await body(req, 4096);
      await helpOpened(db, b.id, nowIso());
      return json(res, 200, { ok: true });
    }
    if (req.method === 'GET' && p === '/api/help/counts') return json(res, 200, { counts: await helpCounts(db) });

    // THE HELP CENTER CLIPS (24.11.2026, src/helpvideos.js). Behind the sign-in door and the area gate above: the
    // Admissions clip under /api/video/ (Academy), the Training Centre ones under /api/tc/video/ (Training Centre).
    // A name is matched exactly against the known clips; nothing is built from the request.
    if (req.method === 'GET' && clipOfPath(p)) {
      const { name, kind } = clipOfPath(p);
      // patch 212: never the whole clip from the database; the subtitles alone, or only the asked bytes, a piece at a time
      const keep = 'private, max-age=604800';   // the link changes with every upload (?v=), so the browser may keep it a week
      if (kind === 'vtt') {
        const v = await clipVtt(db, name);
        if (!v) return json(res, 404, { error: 'This clip is not there yet.' });
        res.writeHead(200, { 'content-type': 'text/vtt; charset=utf-8', 'cache-control': keep });
        return res.end(v.vtt);
      }
      const c = await clipInfo(db, name);
      if (!c) return json(res, 404, { error: 'This clip is not there yet.' });
      const r = pieceRange(req.headers.range, c.size);
      if (r === 'bad') { res.writeHead(416, { 'content-range': `bytes */${c.size}` }); return res.end(); }
      const [a, b] = r || [0, c.size - 1];
      const part = await clipBytes(db, name, a, b);
      res.writeHead(r ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': part.length,
        'cache-control': keep, ...(r ? { 'content-range': `bytes ${a}-${a + part.length - 1}/${c.size}` } : {}) });
      return res.end(part);
    }
    if (req.method === 'GET' && (p === '/api/video/list' || p === '/api/tc/video/list')) {
      const want = p.startsWith('/api/tc/') ? 'tc' : 'academy';
      return json(res, 200, { clips: (await listClips(db)).filter((c) => c.area === want) });
    }
    // an admin uploads or replaces a clip: { mp4: base64, vtt: text }; both halves' clips, the admin role checked here
    const upClip = /^\/api\/admin\/help-video\/([a-z-]+)$/.exec(p);
    if ((req.method === 'GET' && p === '/api/admin/help-videos') || (req.method === 'POST' && upClip)) {
      const me = await adminOf(req);
      if (!me) return json(res, 403, { error: 'Tutorial clips are for admins only.' });
      if (req.method === 'GET') return json(res, 200, { clips: await listClips(db) });
      const b = await body(req, MAX_B64 + MAX_VTT + 512);
      try { return json(res, 200, { ok: true, ...(await saveClip(db, upClip[1], b, me.name || me.email, nowIso())) }); }
      catch (e) { if (e instanceof BadClip) return json(res, 400, { error: e.message }); throw e; }
    }

    // The notification. Nothing in this app can send an email, so being told
    // happens inside the app: a count of what has not been handled yet.
    if (req.method === 'GET' && p === '/api/feedback/waiting') {
      const who = await viewerOf(req, url);
      if (!canReadFeedback(who)) return json(res, 200, { open: 0, mayRead: false });
      return json(res, 200, { mayRead: true,
        open: (await db.prepare('SELECT COUNT(*) n FROM feedback WHERE handled_at IS NULL').get()).n,
        readers: FEEDBACK_READERS });
    }

    if (req.method === 'GET' && p === '/api/admin/feedback') {
      if (!canReadFeedback(await viewerOf(req, url)))
        return json(res, 403, { error: `the feedback inbox is for ${FEEDBACK_READERS.join(' and ')} only` });
      return json(res, 200, { rows: await listFeedback(db) });
    }

    if (req.method === 'GET' && /^\/api\/admin\/feedback\/\d+\/screenshot$/.test(p)) {
      if (!canReadFeedback(await viewerOf(req, url)))
        return json(res, 403, { error: `the feedback inbox is for ${FEEDBACK_READERS.join(' and ')} only` });
      const shot = await getScreenshot(db, Number(p.split('/')[4]));
      if (!shot) return json(res, 404, { error: 'not found' });
      // The stored type is the sniffed one. nosniff stops a browser second-guessing it.
      res.writeHead(200, {
        'content-type': shot.mime_type,
        'x-content-type-options': 'nosniff',
        'content-disposition': 'inline',
        'cache-control': 'private, max-age=300',
      });
      return res.end(Buffer.from(shot.data));
    }

    if (req.method === 'PATCH' && /^\/api\/admin\/feedback\/\d+$/.test(p)) {
      if (!canReadFeedback(await viewerOf(req, url)))
        return json(res, 403, { error: `the feedback inbox is for ${FEEDBACK_READERS.join(' and ')} only` });
      const b = await body(req);
      const r = await setHandled(db, Number(p.split('/')[4]), Boolean(b.handled), await actorOf(req, b), nowIso());
      return r.error ? json(res, 404, r) : json(res, 200, r);
    }

    return json(res, 404, { error: 'not found' });
  } catch (err) {
    if (err instanceof BadScreenshot) return json(res, 400, { error: err.message });
    // Training Centre: a refusal in plain words, for the screen to show (19.10.2026)
    if (err instanceof tc.TcInputError) return json(res, 400, { error: err.message, ...(err.id ? { id: err.id } : {}) });
    if (err instanceof tcimport.ImportError) return json(res, 400, { error: err.message });
    if (err instanceof tcseason.SeedError) return json(res, 400, { error: err.message });
    // The detail goes to the server log, never to the caller (L4, 07.10.2026): it carried SQL, driver
    // wording and file paths to whoever made the request.
    console.error(`500 ${req.method} ${p}: ${err && err.stack ? err.stack : err}`);
    return json(res, 500, { error: 'Something went wrong on the server. It has been logged.' });
  }
};

// ON VERCEL THERE IS NO SERVER TO START. The platform owns the socket and calls
// handle() through api/index.js, once per request, on an instance that has already
// run everything above - database, demo data, accounts - exactly once.
if (!process.env.VERCEL) {
  const server = http.createServer(handle);

  // The port is read back from the socket rather than echoed from PORT, because
  // PORT=0 means "pick one" and echoing 0 tells nobody anything.
  server.on('error', (err) => {
    // A port already in use used to be swallowed, and a stale server then answered
    // for the new one - a whole suite passed against code that had never loaded.
    console.error('REFUSING TO START. ' + err.message);
    process.exit(1);
  });
  // AUDIT C2: this machine only, unless HOST says otherwise. It used to listen on every
  // interface, so anybody on the same office network could open a laptop copy.
  server.listen(PORT, process.env.HOST || '127.0.0.1',
    () => console.log(`Intake on http://localhost:${server.address().port}`));
}
