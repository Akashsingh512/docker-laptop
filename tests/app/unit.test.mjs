// Checks that need no browser: the accuracy checker for voice notes, versions, and the offline file list.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { APP_DIR } from './harness.mjs';

const read = f => fs.readFileSync(path.join(APP_DIR, f), 'utf8');

function noteCheck() {
  const MG = { fmtTime: d => d.toTimeString().slice(0, 5), ic: () => '', on() {}, emit() {}, store: { get: (k, d) => d, set() {} } };
  const ctx = { MG, window: {}, document: { addEventListener() {}, querySelector: () => null }, console };
  ctx.window = ctx;
  vm.runInNewContext(read('js/notecheck.js'), ctx);
  return MG.noteCheck;
}
const tomorrow = h => { const t = new Date(Date.now() + 864e5); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ${String(h).padStart(2, '0')}:00`; };
const check = (heard, reminders, summary = '') => JSON.parse(JSON.stringify(noteCheck().verify({ summary, reminders }, heard)));
const rem = (heard, h, quote, text = 'Do it') => check(heard, [{ at: tomorrow(h), text, quote }]).rems[0];

test('reminder time must match what was said', () => {
  assert.equal(rem('tomorrow call the plumber at five', 17, 'call the plumber at five').ok, true);
  assert.equal(rem('tomorrow call the plumber at five', 18, 'call the plumber at five').ok, false);
  assert.equal(rem('kal shaam ko mummy ko call karna hai', 18, 'kal shaam ko mummy ko call karna hai').ok, true);
  assert.equal(rem('kal shaam ko mummy ko call karna hai', 9, 'kal shaam ko mummy ko call karna hai').ok, false, 'evening, not 9 AM');
  assert.equal(rem('tomorrow morning gym', 7, 'tomorrow morning gym').ok, true);
  assert.equal(rem('tomorrow morning gym', 19, 'tomorrow morning gym').ok, false);
  assert.equal(rem('tomorrow buy milk', 9, 'tomorrow buy milk').ok, true, 'no time said: 9 AM is fine');
});

test('a quote that was never said is flagged', () => {
  const r = rem('tomorrow buy milk and bread', 10, 'meet Rahul at ten', 'Meet Rahul');
  assert.equal(r.ok, false);
  assert.match(r.why, /didn't say/);
});

test('to-dos and numbers must come from your words', () => {
  const c = check('so tomorrow I need to buy apples and bread', [], '- [ ] Buy apples and bread\n- [ ] Pay the electricity bill\n- Budget is 500 rupees');
  assert.deepEqual(c.todos.map(t => t.ok), [true, false]);
  assert.equal(c.points.filter(p => !p.ok).length, 1);
  assert.equal(noteCheck().flagged(c), 2);
});

test('a real ChatGPT write-up passes cleanly', () => {
  const heard = 'So tomorrow I need to buy some apples and bread. Also remind me to water the plants in the evening and call the plumber at five.';
  const c = check(heard, [{ at: tomorrow(9), text: 'Buy apples and bread', quote: 'tomorrow I need to buy some apples and bread.' },
    { at: tomorrow(17), text: 'Call the plumber', quote: 'call the plumber at five.' }, { at: tomorrow(18), text: 'Water the plants', quote: 'water the plants in the evening' }],
  '- [ ] Buy apples and bread tomorrow.\n- [ ] Water the plants in the evening.\n- [ ] Call the plumber at five.');
  assert.equal(noteCheck().flagged(c), 0);
});

test('app version and offline cache version match', () => {
  const v = read('js/app.js').match(/version: '([\d.]+)'|MG\.version = '([\d.]+)'/);
  const cache = read('sw.js').match(/CACHE = 'mg-v([\d.]+)'/);
  assert.ok(v && cache, 'found both versions');
  assert.equal(v[1] || v[2], cache[1], 'bump MG.version in js/app.js and CACHE in sw.js together');
});

test('every script and style the app loads is cached for offline use and exists', () => {
  const sw = read('sw.js');
  const assets = [...sw.matchAll(/'((?:\.\/)?(?:js|css|icons)\/[^']+)'/g)].map(m => m[1].replace(/^\.\//, ''));
  for (const a of assets) assert.ok(fs.existsSync(path.join(APP_DIR, a)), `${a} is in sw.js but missing`);
  const html = read('index.html');
  const used = [...html.matchAll(/(?:src|href)="((?:js|css)\/[^"?]+)/g)].map(m => m[1]);
  assert.ok(used.length > 10);
  for (const u of used) assert.ok(assets.includes(u), `${u} is loaded by index.html but not in sw.js (it would not work offline)`);
});

test('every script parses', () => {
  for (const f of fs.readdirSync(path.join(APP_DIR, 'js'))) {
    if (!f.endsWith('.js')) continue;
    assert.doesNotThrow(() => new vm.Script(read('js/' + f), { filename: f }), f);
  }
  assert.doesNotThrow(() => new vm.Script(read('sw.js'), { filename: 'sw.js' }));
});
