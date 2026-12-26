// Test harness for the phone app: serves mini-gadget/ locally, starts a headless Chrome (or Brave)
// and drives it over the DevTools protocol. Calls to the laptop helper (port 8770) never leave the
// browser: they are answered here by a fake laptop, so the tests need no laptop and no network.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const APP_DIR = path.resolve(HERE, '..', '..', 'mini-gadget');
export const SHOTS = path.join(HERE, 'shots');
export const sleep = ms => new Promise(r => setTimeout(r, ms));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg' };

function findBrowser() {
  const c = [process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  const f = c.find(p => p && fs.existsSync(p));
  if (!f) throw new Error('No Chrome found. Set CHROME_PATH to chrome.exe (or Brave).');
  return f;
}

function serve() {
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/blank-for-tests') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><title>test</title>'); }
    if (p.endsWith('/')) p += 'index.html';
    const f = path.join(APP_DIR, p);
    if (!f.startsWith(APP_DIR)) { res.writeHead(403); return res.end(); }
    fs.readFile(f, (e, b) => {
      if (e) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(b);
    });
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv)));
}

// ---------- the encrypted link, done independently with Node's own SHAKE-256 (the helper's side) ----------
export const TEST_KEY = '6d672d746573742d6b65792d30303030303030303030303030303030303030f1';
export const TEST_SID = 'test0000sid00001';
export const TEST_CODE = 'TESTCQDE23';     // ten characters from the helper's alphabet
const be4 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
export function kdf(n, ...parts) {
  if (!n) return Buffer.alloc(0);
  const h = crypto.createHash('shake256', { outputLength: n });
  for (const p of parts) { const b = typeof p === 'string' ? Buffer.from(p, 'utf8') : Buffer.from(p); h.update(be4(b.length)); h.update(b); }
  return h.digest();
}
const xorB = (a, b) => Buffer.from(a.map((x, i) => x ^ b[i]));
function sealFrames(key, way, nonce, data) {       // small bodies: one frame
  const ct = xorB(data, kdf(data.length, 'mg-ks', key, way, nonce, be4(0)));
  return Buffer.concat([be4(ct.length), ct, kdf(32, 'mg-tag', key, way, nonce, be4(0), Buffer.from([1]), ct)]);
}
function openFrames(key, way, nonce, buf) {
  const out = [];
  for (let off = 0, i = 0; ; i++) {
    const n = buf.readUInt32BE(off), ct = buf.subarray(off + 4, off + 4 + n), tag = buf.subarray(off + 4 + n, off + 36 + n);
    off += n + 36;
    if (!kdf(32, 'mg-tag', key, way, nonce, be4(i), Buffer.from([off === buf.length ? 1 : 0]), ct).equals(tag)) throw new Error('frame tag');
    out.push(xorB(ct, kdf(n, 'mg-ks', key, way, nonce, be4(i))));
    if (off === buf.length) return Buffer.concat(out);
  }
}
const PY = fs.readFileSync(path.resolve(HERE, '..', '..', 'laptop-helper', 'parts', 'secure.py'), 'utf8');
const P = BigInt('0x' + PY.match(/DH_P = int\(([\s\S]*?), 16\)/)[1].replace(/[\s']/g, ''));
const modpow = (b, e, m) => { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = r * b % m; e >>= 1n; b = b * b % m; } return r; };
const big = b => BigInt('0x' + Buffer.from(b).toString('hex'));
const fixed = v => Buffer.from(v.toString(16).padStart(512, '0'), 'hex');
const [SM, SN] = ['mg-spake-M', 'mg-spake-N'].map(l => modpow(big(kdf(272, l)) % P, 2n, P));
function pairStart(L, tHex) {
  const T = BigInt('0x' + tHex), w = big(kdf(32, 'mg-w', L.code)), y = big(crypto.randomBytes(32)) | (1n << 255n);
  const S = modpow(2n, y, P) * modpow(SN, w, P) % P;
  const Z = modpow(T * modpow(modpow(SM, w, P), P - 2n, P) % P, y, P);
  L.pairing = { T, S, Z, code: L.code };
  return { id: 'pair1', S: S.toString(16), now: Date.now() };
}
function pairFinish(L, proof) {
  const p = L.pairing, K = kdf(64, 'mg-pair', fixed(p.Z), fixed(p.T), fixed(p.S), p.code);
  L.pairing = null;
  if (kdf(32, 'mg-phone', K).toString('hex') !== proof) { L.code = 'NEWCQDE234'; L.wrong++; return null; }
  const sid = 'paired' + String(++L.paired).padStart(10, '0');
  L.keys[sid] = kdf(32, 'mg-session', K);
  return { id: sid, proof: kdf(32, 'mg-laptop', K).toString('hex'), name: 'Test laptop', version: '9.9.9', lid: 'test1' };
}

// what the fake laptop answers; tests change S to change the answers
export function fakeLaptop() {
  const t = new Date(Date.now() + 864e5);
  const day = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  const heard = 'So tomorrow I need to buy some apples and bread. Also remind me to water the plants in the evening and call the plumber at five.';
  return {
    playing: false, busy: false, posts: [], plain: false, expire: false, pics: false, drop: 0, seen: 0, bad: 0,
    link: { code: TEST_CODE, keys: { [TEST_SID]: Buffer.from(TEST_KEY, 'hex') }, pairing: null, paired: 0, wrong: 0 },
    windows: [{ id: 11, exe: 'Dia.exe', title: 'Notes - Dia' }, { id: 22, exe: 'WhatsApp.exe', title: 'WhatsApp' }, { id: 33, exe: 'brave.exe', title: 'YouTube - Brave' }],
    ainote: {
      title: 'Tomorrow', heard: true, chat: 'temporary', audio: 'sent', account: 'My ChatGPT', transcript: heard, dictated: heard, clean: heard,
      summary: '- [ ] Buy apples and bread\n- [ ] Water the plants in the evening\n- [ ] Call the plumber at 5\n- [ ] Pay the electricity bill\n- Budget is 500 rupees',
      reminders: [{ at: day + ' 17:00', text: 'Call the plumber', quote: 'call the plumber at five' },
        { at: day + ' 18:00', text: 'Water the plants', quote: 'water the plants in the evening' },
        { at: day + ' 10:00', text: 'Meet Rahul', quote: 'meet Rahul at ten' }]
    }
  };
}

function answer(S, req, url) {
  const p = url.pathname, post = () => JSON.parse(Buffer.from(req.postData || '{}', 'utf8').toString() || '{}');
  if (p === '/api/ping') return { app: 'mini-gadget-helper', name: 'Test laptop', version: '9.9.9', id: 'test1' };
  if (p === '/api/stats') return { name: 'Test laptop', version: '9.9.9', cpu: 10, ram: { percent: 40, used: 4e9, total: 8e9 }, disk: { drive: 'C:', free: 1e11, percent: 50 }, uptime: 3600, battery: { present: true, percent: 50, plugged: false }, id: 'test1', addrs: [], net: 'Test Wi-Fi', nets: [] };
  if (p === '/api/media') return { ...(S.playing ? { title: 'Test Song', artist: 'Test Artist', status: 'Playing', appName: 'Brave', dur: 240, pos: 70 } : { none: true }), volume: { level: 40, muted: false }, windows: S.windows, front: S.windows[2] || null, events: S.busy ? { downloads: [{ id: 'd1', name: 'Report.xlsx', t: Date.now() / 1000 }], notifs: [], call: S.call || null } : { downloads: [], notifs: [], call: S.call || null } };
  if (p === '/api/apps') return { apps: [] };
  if (p === '/api/appicons') return { icons: {}, ready: true };
  if (p === '/api/aiaccounts') return { accounts: [{ id: 'main', name: 'My ChatGPT', who: 'test.user@example.com' }], current: 'main' };
  if (p === '/api/ainote') { S.posts.push({ type: 'ainote' }); return { ok: true, msg: S.ainote }; }
  if (p === '/api/notebackup' && req.method === 'POST') { S.posts.push({ type: 'backup', id: post().note?.id }); return { ok: true, saved: 'x', folder: 'C:\\Users\\Test\\Documents\\Mini Gadget Notes' }; }
  if (p === '/api/notebackup') return { folder: 'C:\\Users\\Test\\Documents\\Mini Gadget Notes', count: 0 };
  if (p === '/api/do') { const d = post(); S.posts.push(d); return { ok: true, msg: 'Done' }; }
  if (p === '/api/sync') return { data: {} };
  return {};
}

export async function launch() {
  const server = await serve();
  const APP = `http://127.0.0.1:${server.address().port}/`;
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'mg-test-'));
  const args = ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run', '--no-default-browser-check',
    '--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessRespectPreflightResults', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--mute-audio', '--autoplay-policy=no-user-gesture-required', ...(process.platform === 'linux' ? ['--no-sandbox'] : []), 'about:blank'];
  const proc = spawn(findBrowser(), args, { stdio: 'ignore' });
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    try { port = fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { await sleep(100); }
  }
  if (!port) throw new Error('The browser did not start');
  let list = [];
  for (let i = 0; i < 50 && !list.find(t => t.type === 'page'); i++) { try { list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); } catch { /* not yet */ } await sleep(100); }
  const ws = new WebSocket(list.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r));

  let id = 0;
  const pending = new Map(), errors = [];
  let S = fakeLaptop();
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const CORS = [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Access-Control-Allow-Headers', value: '*' }, { name: 'Access-Control-Expose-Headers', value: 'X-MG, X-MG-CT, Content-Length' }, { name: 'Access-Control-Allow-Private-Network', value: 'true' }];
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push((m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text || '').split('\n').slice(0, 3).join(' <- '));
    if (m.method !== 'Fetch.requestPaused') return;
    const req = m.params.request, rid = m.params.requestId, url = new URL(req.url);
    if (req.method === 'OPTIONS') { send('Fetch.fulfillRequest', { requestId: rid, responseCode: 204, responseHeaders: CORS }); return; }
    if (!(S.pics && /^\/api\/win(icon|thumb)$/.test(url.pathname)) && /^\/api\/(winicon|winthumb|thumb|media\/thumb)/.test(url.pathname)) { send('Fetch.failRequest', { requestId: rid, errorReason: 'Failed' }); return; }
    if (S.drop > 0 && url.pathname === '/api/media') { S.drop--; send('Fetch.failRequest', { requestId: rid, errorReason: 'Failed' }); return; }
    const reply = (code, obj, extra = []) => send('Fetch.fulfillRequest', { requestId: rid, responseCode: code, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, ...extra, ...CORS], body: Buffer.from(JSON.stringify(obj)).toString('base64') });
    const hdr = k => Object.entries(req.headers).find(([n]) => n.toLowerCase() === k.toLowerCase())?.[1];
    const raw = Buffer.concat((req.postDataEntries || []).map(e => Buffer.from(e.bytes || '', 'base64')));
    const L = S.link;
    if (url.pathname === '/api/ping') return reply(200, answer(S, req, url));
    if (url.pathname === '/api/pair/start') return reply(200, pairStart(L, JSON.parse(raw.toString()).T));
    if (url.pathname === '/api/pair/finish') {
      const r = pairFinish(L, JSON.parse(raw.toString()).proof);
      return r ? reply(200, r) : reply(429, { error: 'Wait 30 s, then try the new code on the laptop', wait: 30 });
    }
    // everything else must come signed by a paired phone
    const [sid, ts, nh, th] = String(hdr('X-MG') || '').split('.');
    const key = L.keys[sid], nonce = Buffer.from(nh || '', 'hex'), encq = Buffer.from(hdr('X-MG-Q') || '', 'hex');
    if (!key || !kdf(32, 'mg-req', key, sid, ts, nonce, req.method, url.pathname, encq).equals(Buffer.from(th || '', 'hex'))) { S.bad++; return reply(401, { error: 'Not paired', repair: true, expired: false }); }
    if (S.expire) { delete L.keys[sid]; return reply(401, { error: "The app was not used for 9 hours. Scan the laptop's code to connect again", repair: true, expired: true }); }
    S.seen++;
    const query = encq.length ? xorB(encq, kdf(encq.length, 'mg-q', key, nonce)).toString() : '';
    const plainReq = { method: req.method, postData: raw.length ? openFrames(key, 'q', nonce, raw).toString() : '' };
    const pic = url.pathname === '/api/winthumb' ? '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#dde"/><rect y="0" width="320" height="30" fill="#447"/></svg>'
      : url.pathname === '/api/winicon' ? '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30" fill="#e52"/></svg>' : null;
    const ctype = pic ? 'image/svg+xml' : 'application/json';
    const out = pic ? Buffer.from(pic) : Buffer.from(JSON.stringify(answer(S, plainReq, new URL(url.pathname + (query ? '?' + query : ''), url))));
    if (S.plain) return reply(200, JSON.parse(out));           // an answer nobody signed: the phone must refuse it
    const rn = crypto.randomBytes(16);
    const sealed = sealFrames(key, 'r', rn, out);
    send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, body: sealed.toString('base64'), responseHeaders: [
      { name: 'Content-Type', value: 'application/octet-stream' }, { name: 'X-MG-CT', value: ctype },
      { name: 'X-MG', value: rn.toString('hex') + '.' + kdf(32, 'mg-res', key, nonce, rn, '200', ctype).toString('hex') }, ...CORS] });
  });

  await send('Page.enable'); await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: 'http://*:8770/*' }] });
  await send('Network.enable'); await send('Network.setBypassServiceWorker', { bypass: true }); await send('Network.setCacheDisabled', { cacheDisabled: true });
  // speech recognition that "hears" what a test queues in window.__heard
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__heard = [];
    class FakeSR extends EventTarget {
      start() { const words = window.__heard.shift() || ''; let done = false;
        const end = () => { if (done) return; done = true; setTimeout(() => { this.onend && this.onend(); }, 30); };
        setTimeout(() => { if (words && !this._stopped) { const r = [{ transcript: words, confidence: 0.5 }]; r.isFinal = true; this.onresult && this.onresult({ resultIndex: 0, results: [r] }); }
          const wait = () => this._stopped || !this.continuous ? end() : setTimeout(wait, 150); wait(); }, 80); }
      stop() { this._stopped = true; } abort() { this._stopped = true; } }
    window.webkitSpeechRecognition = FakeSR; window.SpeechRecognition = FakeSR;` });

  async function ev(expr) {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error('In the page: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text).split('\n')[0] + '\n  while running: ' + expr.slice(0, 200));
    return r.result?.result?.value;
  }
  async function waitFor(expr, ms = 8000, what = expr) {
    const end = Date.now() + ms;
    for (;;) {
      const v = await ev(expr).catch(() => null);
      if (v) return v;
      if (Date.now() > end) throw new Error('Timed out waiting for: ' + what);
      await sleep(150);
    }
  }
  async function screen(w, h) {
    const land = w > h;
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: land ? 'landscapePrimary' : 'portraitPrimary', angle: land ? 90 : 0 } });
  }
  // a fresh app: empty storage, then the given settings and stored values
  let clockScript = null;
  // clock: 'HH:MM' to show that time of day in the page (the clock keeps ticking from there)
  async function open({ w = 360, h = 800, hash = '', settings = {}, store = {}, laptop = true, clock = null } = {}) {
    S = fakeLaptop(); errors.length = 0;
    if (clockScript) { await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: clockScript }); clockScript = null; }
    if (clock) {
      const [hh, mm, ss = 0] = clock.split(':').map(Number), t = new Date(); t.setHours(hh, mm, ss, 0);
      const r = await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const off = ${t.getTime()} - Date.now(), D = Date;
        class FakeDate extends D { constructor(...a) { super(...(a.length ? a : [D.now() + off])); } static now() { return D.now() + off; } }
        window.Date = FakeDate; })();` });
      clockScript = r.result.identifier;
    }
    await screen(w, h);
    await send('Page.navigate', { url: 'about:blank' }); await sleep(100);
    await send('Storage.clearDataForOrigin', { origin: APP.slice(0, -1), storageTypes: 'all' });
    await send('Page.navigate', { url: APP + 'blank-for-tests' }); await sleep(300);
    const items = { settings: { nightDim: false, dock: false, ...settings }, ...store };
    if (laptop) items.laptop = { host: '192.168.0.47', sid: TEST_SID, key: TEST_KEY, name: 'Test laptop', lid: 'test1' };
    await ev(`(${JSON.stringify(items)}) && Object.entries(${JSON.stringify(items)}).forEach(([k, v]) => localStorage.setItem('mg:' + k, JSON.stringify(v)))`);
    await send('Page.navigate', { url: APP + (hash ? '#' + hash : '') });
    await waitFor(`window.MG && MG.version && document.readyState === 'complete'`, 15000, 'the app to start');
    await sleep(800);
  }
  async function shot(name) {
    fs.mkdirSync(SHOTS, { recursive: true });
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64'));
  }
  async function close() {
    try { ws.close(); } catch { /* gone */ }
    proc.kill();
    server.close();
    await sleep(300);
    try { fs.rmSync(prof, { recursive: true, force: true }); } catch { /* the browser may still hold a file */ }
  }
  return { APP, send, ev, waitFor, open, screen, shot, close, errors, get S() { return S; } };
}
