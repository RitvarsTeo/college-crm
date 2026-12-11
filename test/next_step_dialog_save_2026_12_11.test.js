// NEXT STEP DIALOG SAVE (Admissions, 11.12.2026: "Save" did nothing in Journey > List > Choose next step, With the SIS).
// Cause: an override in the C block replaced doNewTask with a 28.09 version that read #tLabel / #tDate, fields the
// dialog lost on 12.10 (Q86). It threw before any request, for every person and every choice. The dialog's own
// doNewTask must be the one that runs: here the page script runs in a vm with UI = 'c' and Save is pressed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');

test('nothing in the page reassigns doNewTask', () => {
  assert.doesNotMatch(html, /\bdoNewTask\s*=(?!=)/);
});

test('With the SIS, Follow up and Cold from the Next step dialog each reach the server', async () => {
  const start = html.indexOf('function cNextPickRead(');
  const end = html.indexOf('\n}', html.indexOf('async function doNewTask(')) + 2;
  const src = html.slice(start, html.indexOf('\n}', start) + 2) + '\n'
    + html.slice(html.indexOf('const cGoSis ='), html.indexOf('\n', html.indexOf('const cGoAgent =')) + 1)
    + html.slice(html.indexOf('async function doNewTask('), end);
  const run = async (picked, fields = {}) => {
    const calls = [];
    const el = (value) => ({ value, innerHTML: '' });
    const ctx = {
      calls, C_FOLLOW: 'Follow up', location: { hash: '#/journey?v=list' },
      document: { querySelector: (sel) => sel.includes(':checked') ? { value: picked } : (sel.slice(1) in fields ? el(fields[sel.slice(1)]) : null) },
      $: () => el(''), esc: (s) => String(s),
      post: async (url, body) => { calls.push([url, body]); return { ok: true }; },
      cGoCold: async (id, reason) => calls.push(['cold', id, reason]),
      closeModal: () => calls.push(['closed']), route: () => {}, viewPerson: () => {},
    };
    vm.createContext(ctx);
    vm.runInContext(src + '\nthis.doNewTask = doNewTask;', ctx);
    await ctx.doNewTask('p1');
    return JSON.parse(JSON.stringify(calls));   // out of the vm's realm
  };
  assert.deepEqual((await run('sis'))[0], ['/api/people/p1/with-sis', {}]);
  assert.deepEqual((await run('follow', { 't-date': '2026-12-15' }))[0], ['/api/people/p1/task', { label: 'Follow up', due: '2026-12-15' }]);
  assert.deepEqual((await run('cold', { 't-reason': 'No response' }))[0], ['cold', 'p1', 'No response']);
  assert.deepEqual((await run('sis')).at(-1), ['closed']);
});
