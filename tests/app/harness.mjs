// Test harness for the phone app: serves mini-gadget/ locally, starts a headless Chrome (or Brave)
// and drives it over the DevTools protocol. Calls to the laptop helper (port 8770) never leave the
// browser: they are answered here by a fake laptop, so the tests need no laptop and no network.
import { spawn } from 'node:child_process';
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

// what the fake laptop answers; tests change S to change the answers
export function fakeLaptop() {
  const t = new Date(Date.now() + 864e5);
  const day = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  const heard = 'So tomorrow I need to buy some apples and bread. Also remind me to water the plants in the evening and call the plumber at five.';
  return {
    playing: false, busy: false, posts: [],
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
  if (p === '/api/media') return { ...(S.playing ? { title: 'Test Song', artist: 'Test Artist', status: 'Playing', appName: 'Brave', dur: 240, pos: 70 } : { none: true }), volume: { level: 40, muted: false }, windows: S.windows, front: S.windows[2] || null, events: S.busy ? { downloads: [{ id: 'd1', name: 'Report.xlsx', t: Date.now() / 1000 }], notifs: [], call: null } : { downloads: [], notifs: [], call: null } };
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
  const CORS = [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Access-Control-Allow-Headers', value: '*' }, { name: 'Access-Control-Allow-Private-Network', value: 'true' }];
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push((m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text || '').split('\n').slice(0, 3).join(' <- '));
    if (m.method !== 'Fetch.requestPaused') return;
    const req = m.params.request, rid = m.params.requestId, url = new URL(req.url);
    if (req.method === 'OPTIONS') { send('Fetch.fulfillRequest', { requestId: rid, responseCode: 204, responseHeaders: CORS }); return; }
    if (/^\/api\/(winicon|winthumb|thumb|media\/thumb)/.test(url.pathname)) { send('Fetch.failRequest', { requestId: rid, errorReason: 'Failed' }); return; }
    const body = Buffer.from(JSON.stringify(answer(S, req, url))).toString('base64');
    send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, ...CORS], body });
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
      const [hh, mm] = clock.split(':').map(Number), t = new Date(); t.setHours(hh, mm, 0, 0);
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
    if (laptop) items.laptop = { host: '192.168.0.47', token: 'test-token', name: 'Test laptop' };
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
