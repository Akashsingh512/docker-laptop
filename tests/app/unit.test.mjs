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

// ---------- the encrypted link (js/secure.js) ----------
import crypto from 'node:crypto';
const VEC = JSON.parse(fs.readFileSync(new URL('../secure_vectors.json', import.meta.url), 'utf8'));
function secure() {
  const MG = {};
  const ctx = { MG, window: {}, TextEncoder, TextDecoder, Blob, crypto: crypto.webcrypto, setTimeout, console };
  ctx.window = ctx;
  vm.runInNewContext(read('js/secure.js'), ctx);
  return MG.secure;
}
const hx = b => Buffer.from(b).toString('hex');
const ub = h => new Uint8Array(Buffer.from(h, 'hex'));
const bigData = n => { const d = new Uint8Array(n); for (let i = 0; i < n; i++) d[i] = i % 251; return d; };
const fakeRes = (status, headers, body) => ({ status, headers: { get: k => headers[k] ?? null }, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) });

test('SHAKE-256 matches Node\'s own', () => {
  const S = secure();
  for (const [n, out] of [[0, 32], [1, 1], [135, 64], [136, 136], [137, 137], [271, 300], [272, 1000], [5000, 17]]) {
    const data = crypto.randomBytes(n);
    const want = crypto.createHash('shake256', { outputLength: out }).update(data).digest('hex');
    assert.equal(hx(new S.Shake256().update(new Uint8Array(data)).digest(out)), want, `in ${n} out ${out}`);
  }
});

test('phone and laptop compute the same keys (vectors from the helper)', () => {
  const S = secure();
  for (const c of VEC.kdf) assert.equal(hx(S.kdf(c.n, ...c.parts.map(([t, p]) => (t === 's' ? p : ub(p))))), c.out);
  const p = VEC.pair;
  const half = S.pairBegin(p.code, ub(p.x));
  assert.equal(half.T, p.T);
  const k = half.finish(p.S);
  assert.equal(k.proof, p.phone_proof);
  assert.equal(hx(k.laptop), p.laptop_proof);
  assert.equal(hx(k.key), p.key);
  assert.throws(() => half.finish('1'), /Bad answer/);
  assert.notEqual(S.pairBegin('ABCDEFGH24', ub(p.x)).finish(p.S).proof, p.phone_proof, 'another code gives another proof');
});

test('requests are sealed exactly like the helper expects', async () => {
  const S = secure(), r = VEC.request;
  const sess = { sid: r.sid, key: ub(r.key) };
  const get = await S.seal(sess, 'GET', r.path, undefined, { nonce: ub(r.nonce), ts: r.ts });
  assert.equal(get.path, '/api/search');
  assert.equal(get.headers['X-MG'], r.x_mg);
  assert.equal(get.headers['X-MG-Q'], r.x_mg_q);
  assert.equal(get.body, undefined);
  const post = await S.seal(sess, 'POST', VEC.post.path, VEC.post.data, { nonce: ub(r.nonce), ts: r.ts });
  assert.equal(post.headers['X-MG'], VEC.post.x_mg);
  assert.equal(post.headers['X-MG-Q'], undefined);
  assert.equal(hx(post.body), VEC.post.body);
  const empty = await S.seal(sess, 'POST', VEC.post.path, undefined, { nonce: ub(r.nonce), ts: r.ts });
  assert.equal(hx(empty.body), VEC.post_empty.body, 'a POST always carries at least one frame');
});

test('answers from the helper open, and changed ones are refused', async () => {
  const S = secure(), r = VEC.request, a = VEC.answer;
  const sess = { sid: r.sid, key: ub(r.key) };
  const hdr = { 'X-MG': a.x_mg, 'X-MG-CT': a.ctype };
  const ok = await S.open(sess, ub(r.nonce), fakeRes(a.status, hdr, ub(a.body)));
  assert.equal(ok.ctype, 'application/json');
  assert.equal(S.text(ok.bytes), a.plain);
  const bad = ub(a.body); bad[10] ^= 1;
  await assert.rejects(S.open(sess, ub(r.nonce), fakeRes(a.status, hdr, bad)), /changed/);
  await assert.rejects(S.open(sess, ub(r.nonce), fakeRes(500, hdr, ub(a.body))), /not from your laptop/, 'status is signed');
  await assert.rejects(S.open(sess, ub(r.nonce), fakeRes(a.status, { ...hdr, 'X-MG-CT': 'text/html' }, ub(a.body))), /not from your laptop/, 'type is signed');
  await assert.rejects(S.open(sess, ub('00'.repeat(16)), fakeRes(a.status, hdr, ub(a.body))), /not from your laptop/, 'tied to its request');
  await assert.rejects(S.open(sess, ub(r.nonce), fakeRes(a.status, {}, ub(a.body))), /not from your laptop/, 'unsigned answers are refused');
});

test('a body bigger than one frame matches the helper and opens again', async () => {
  const S = secure(), r = VEC.request;
  const data = bigData(VEC.big.n);
  const m = await S.seal({ sid: r.sid, key: ub(r.key) }, 'POST', '/api/upload', data, { nonce: ub(r.nonce), ts: r.ts });
  const sealed = new Uint8Array(await m.body.arrayBuffer());
  assert.equal(sealed.length, VEC.big.sealed_len);
  assert.equal(crypto.createHash('sha256').update(sealed).digest('hex'), VEC.big.sha256);
  const fromBlob = await S.seal({ sid: r.sid, key: ub(r.key) }, 'POST', '/api/upload', new Blob([data]), { nonce: ub(r.nonce), ts: r.ts });
  assert.equal(crypto.createHash('sha256').update(new Uint8Array(await fromBlob.body.arrayBuffer())).digest('hex'), VEC.big.sha256, 'a file gives the same bytes');
  const back = await S._openFrames(ub(r.key), 'q', ub(r.nonce), sealed);
  assert.equal(back.length, 3);
  assert.equal(Buffer.concat(back.map(b => Buffer.from(b))).equals(Buffer.from(data)), true);
  const cut = sealed.subarray(0, S.FRAME + 36);          // the first frame alone must not pass as the whole message
  await assert.rejects(S._openFrames(ub(r.key), 'q', ub(r.nonce), cut), /changed/);
});