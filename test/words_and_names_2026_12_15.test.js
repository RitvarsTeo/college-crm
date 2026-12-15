// C+E, HIS PICK 15.12.2026: one name per channel; "No reason given"; the EU switch waits for a known nationality;
// TikTok waits on Tetiana; Messenger and Instagram read "Live · testing" until the Meta App Review is approved.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const HTML = fs.readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
const CH = JSON.parse(fs.readFileSync(new URL('../config/channels.json', import.meta.url), 'utf8')).channels;
const CONFIG = JSON.parse(fs.readFileSync(new URL('../config/prototype.json', import.meta.url), 'utf8'));
const fn = (head) => { const i = HTML.indexOf(head); assert.ok(i >= 0, head); let d = 0, j = HTML.indexOf('{', i);
  for (; j < HTML.length; j++) { if (HTML[j] === '{') d++; else if (HTML[j] === '}' && --d === 0) break; } return HTML.slice(i, j + 1); };

test('one name per channel: an alias counts and filters as its channel', () => {
  const ctx = { CFG: { channels: CONFIG.channels || { email: 'Email' }, channelAliases: CONFIG.channelAliases } };
  vm.runInNewContext(fn('function cChanKey(') + '; this.k = cChanKey;', ctx);
  const emailKey = ctx.k('gmail');
  assert.notEqual(emailKey, 'gmail', 'gmail is an alias');
  assert.equal(ctx.k(emailKey), emailKey);
  assert.equal(ctx.k(null), null);
  assert.equal(ctx.k('phone'), 'phone');
});

test('Not proceeding with no reason reads "No reason given", never an invented reason', () => {
  assert.ok(!HTML.includes('reason not recorded'));
  assert.equal((HTML.match(/<span class="c-gap">No reason given<\/span>/g) || []).length, 2);
});

test('the EU switch is hidden while nobody of the chosen years is placed, and shows when the link picks a side', () => {
  const ctx = { cEuPage: () => true, C_EU: '', C_EU_NONE: true, C_EU_UNKNOWN: 9 };
  vm.runInNewContext(fn('function cEuHtml(') + '; this.h = cEuHtml;', ctx);
  assert.equal(ctx.h(), '');
  ctx.C_EU_NONE = false; assert.match(ctx.h(), /aria-label="EU or non-EU"/);
  ctx.C_EU_NONE = true; ctx.C_EU = 'eu'; assert.match(ctx.h(), /aria-label="EU or non-EU"/);
});

test('TikTok waits on Tetiana; Messenger and Instagram carry an App Review that is not approved yet', () => {
  assert.equal(CH.tiktok.record.nextAction.owner, 'Tetiana');
  for (const c of ['messenger', 'instagram']) assert.equal(CH[c].record.appReview.state, 'pending', c);
  assert.match(fn('function chState('), /ar\.state !== 'approved' \? \{ word: 'Live · testing'/);
});
