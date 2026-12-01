// PATCH 212 (01.12.2026, the owner's pick "Yes, fix them", Supabase egress). Invented people and addresses only.
// A help clip is never read whole from the database for a request: the subtitles alone, or only the asked bytes, at most 1 MB a piece.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { saveClip, clipInfo, clipVtt, clipBytes, pieceRange, listClips, PIECE, byteRange } from '../src/helpvideos.js';
import { ROOT } from './security_helpers.js';

const SERVER = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
/** The database, recording each statement and how many rows and bytes it returned. */
function counted(db) {
  const log = [];
  const size = (r) => Object.values(r || {}).reduce((a, v) => a + (v == null ? 0 : Buffer.isBuffer(v) || v instanceof Uint8Array ? v.length : String(v).length), 0);
  return { log, db: { ...db, prepare(sql) {
    const st = db.prepare(sql);
    const note = (rows) => { log.push({ sql: sql.replace(/\s+/g, ' '), rows: rows.length, bytes: rows.reduce((a, r) => a + size(r), 0) }); return rows; };
    return { get: async (...a) => { const r = await st.get(...a); note(r ? [r] : []); return r; }, all: async (...a) => note(await st.all(...a)), run: (...a) => st.run(...a) };
  } } };
}

// ------------------------------------------------------------------------------------------------ 212
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.from(Array.from({ length: 2_400_000 }, (_, i) => i % 251))]);
const VTT = 'WEBVTT\n\n00:00:00.000 --> 00:00:04.400\nHome: the year in four figures.\n';

test('212: a range reads only its bytes, at most one piece; the subtitles never read the clip', async () => {
  const base = await openDb(':memory:');
  await saveClip(base, 'go-list', { mp4: MP4.toString('base64'), vtt: VTT }, 'Admin', '2026-12-01T09:00:00.000Z');
  const { db, log } = counted(base);
  const info = await clipInfo(db, 'go-list');
  assert.equal(info.size, MP4.length);
  assert.deepEqual(pieceRange('bytes=0-', info.size), [0, PIECE - 1], 'an open range is cut to one piece');
  assert.deepEqual(pieceRange('bytes=100-199', info.size), [100, 199]);
  assert.equal(pieceRange(undefined, info.size), null, 'no Range header: the whole clip, as before');
  assert.equal(pieceRange('bytes=9999999-', info.size), 'bad');
  const [a, b] = pieceRange('bytes=2000000-', info.size);
  const part = await clipBytes(db, 'go-list', a, b);
  assert.ok(part.equals(MP4.subarray(a, b + 1)), 'the same bytes as the file');
  assert.equal((await clipBytes(db, 'go-list', 0, info.size - 1)).length, MP4.length);
  const v = await clipVtt(db, 'go-list');
  assert.match(v.vtt, /four figures/);
  const reads = log.map((l) => l.bytes);   // info, the piece, the whole (no Range), the subtitles
  assert.ok(reads[1] <= PIECE, `the piece read ${reads[1]} bytes`);
  assert.ok(reads[3] < 1000, `the subtitles read ${reads[3]} bytes, not the clip`);
  assert.ok(!log.some((l) => /SELECT mp4\b/.test(l.sql)), 'no statement reads the whole clip column');
});

test('212: the link changes with each upload, so the browser may keep a piece a week; the route never reads the whole clip', async () => {
  const db = await openDb(':memory:');
  await saveClip(db, 'go-list', { mp4: MP4.toString('base64'), vtt: VTT }, 'Admin', '2026-12-01T09:00:00.000Z');
  const one = (await listClips(db)).find((c) => c.name === 'go-list');
  assert.match(one.mp4, /^\/api\/tc\/video\/go-list\.mp4\?v=\d+$/);
  await saveClip(db, 'go-list', { mp4: MP4.toString('base64'), vtt: VTT }, 'Admin', '2026-12-01T10:00:00.000Z');
  assert.notEqual((await listClips(db)).find((c) => c.name === 'go-list').mp4, one.mp4);
  const route = SERVER.slice(SERVER.indexOf("if (req.method === 'GET' && clipOfPath(p))"), SERVER.indexOf("if (req.method === 'GET' && clipOfPath(p))") + 2200);
  assert.doesNotMatch(route, /getClip\(/);
  assert.match(route, /clipBytes\(db, name, a, b\)/);
  assert.match(route, /'private, max-age=604800'/, 'kept by this browser only, never a shared cache');
  assert.deepEqual(byteRange('bytes=0-', 100), [0, 99], 'byteRange unchanged');
});

