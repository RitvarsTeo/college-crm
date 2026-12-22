// HIS RULE 22.12.2026, verbatim: "dokumentu iesutinasanas atgadinajumus no intake nesutam" - Intake neither prepares nor
// offers a document reminder. The Documents box (the SIS checklist, it sends nothing) stays.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');

test('no reminder on screen: no "Reminder ready" strip, no Put in the reply box for a reminder, no Due column, not in Needs you', () => {
  for (const s of ['Reminder ready', 'cRemindStrip', 'cRemindFill', 'cRemindSnooze', "id: 'remind'", "'remind'", 'Send the document reminder', 'reminderKinds', '/api/reminders', '/reminder/fill', '/reminder/snooze']) {
    assert.equal(APP.includes(s), false, `app.html still has ${s}`);
  }
  assert.match(APP, /const NOW = \['over', 'today', 'none'\];/, 'Needs you on Due counts Overdue, Due today and No next step only');
});

test('no reminder on the server: no route, no module, nothing recorded from an edu@ send', () => {
  for (const s of ["'/api/reminders'", 'reminder\\/(fill|snooze)', 'reminders.', "from './reminders.js'", 'reminderKinds', 'p.reminder =']) {
    assert.equal(SERVER.includes(s), false, `server.js still has ${s}`);
  }
  assert.equal(fs.existsSync(path.join(ROOT, 'src', 'reminders.js')), false);
  for (const f of fs.readdirSync(path.join(ROOT, 'api', 'cron'))) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'api', 'cron', f), 'utf8'), /doc_reminders|reminders\.js/, `${f} prepares document reminders`);
  }
});

test('the Documents box stays: the SIS checklist on the person page', () => {
  assert.match(APP, /function cSisDocs\(p\)/);
  assert.match(APP, /aria-label="Documents from the SIS"/);
});
