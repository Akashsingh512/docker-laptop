'use strict';
/* Laptop control: deck buttons, touchpad + keyboard, slides remote, live status, send to laptop.
   Talks to laptop-helper/helper.py on the same Wi-Fi. */
(() => {
  const { $, $$, store, esc, uid } = MG;
  const PORT = 8770;
  const viaLaptop = location.port === String(PORT); // page opened from the laptop's own address (fallback mode)

  let cfg = store.get('laptop', null); // {host, sid, key, name, lid, nets, hosts}
  // before 2.35 a phone had a plain token; the laptop now wants the encrypted link, so pair once more
  const upgraded = !!(cfg && cfg.token && !cfg.sid);
  if (upgraded) { delete cfg.token; store.set('laptop', cfg); }
  const isPaired = () => !!(cfg && cfg.sid && cfg.key);
  const sess = () => ({ sid: cfg.sid, key: MG.secure.unhex(cfg.key) });
  MG.secure.offset = Number(store.get('laptopClock', 0)) || 0;
  const setClock = now => { if (now > 0) { MG.secure.offset = now - Date.now(); store.set('laptopClock', Math.round(MG.secure.offset)); } };
  let stats = null, connected = false, lastOk = 0, failCount = 0;
  let tab = store.get('laptopTab', 'deck');
  let fastTimer = null, editMode = false, editingId = null;
  let lowWarnAt = 0, fullWarned = false;
  let buttons = store.get('laptopButtons', [
    { id: 'b1', label: 'New tab', kind: 'combo', value: 'ctrl+t' },
    { id: 'b2', label: 'Close window', kind: 'sys', value: 'close_window' },
    { id: 'b3', label: 'YouTube', kind: 'url', value: 'https://www.youtube.com' }
  ]);
  const sens = () => Number(store.get('laptopSens', 1.6));

  // ---------- network ----------
  const normHost = h => String(h || '').trim().replace(/^https?:\/\//i, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '');
  const base = () => (viaLaptop ? '' : `http://${cfg.host}:${PORT}`);
  const fallbackUrl = host => `http://${host}:${PORT}/app/#laptop`;

  // Chrome's "local network access" rule wants requests to home-network devices labelled.
  // We try with the label first, and remember if this phone works better without it.
  let lnaMode = store.get('laptopLna', 'local'); // 'local' | 'none'

  async function api(path, opts = {}) {
    const sentTo = cfg && cfg.host;
    try { return await apiOnce(path, opts); } catch (e) {
      // the laptop was found at a new address while this request was on its way to the old one: send it again
      if (e.network && !opts.host && !viaLaptop && cfg && cfg.host && cfg.host !== sentTo) return apiOnce(path, opts);
      throw e;
    }
  }
  /* Every request from a paired phone is encrypted and signed (js/secure.js); the laptop's answer must
     come back signed for that same request, or it is thrown away. Only pairing itself goes plain. */
  async function apiOnce(path, opts0 = {}) {
    const { method = 'POST', body, raw, headers = {}, timeout = 6000, host, blob, progress, plain, retried } = opts0;
    const sealed = !plain && isPaired();
    if (!plain && !sealed) throw new Error('Not paired');
    const s = sealed ? sess() : null;
    const data0 = raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined;
    const modes = viaLaptop ? ['none'] : (lnaMode === 'none' ? ['none', 'local'] : ['local', 'none']);
    let res, lastErr, nonce;
    for (const mode of modes) {
      const opts = { method, headers: { ...headers }, cache: 'no-store' };
      let p = path;
      if (sealed) {             // sealed again for each try: a request is never sent twice with the same number
        const m = await MG.secure.seal(s, method, path, data0);
        p = m.path; nonce = m.nonce; Object.assign(opts.headers, m.headers);
        if (m.body !== undefined) opts.body = m.body;
      } else if (raw !== undefined) opts.body = raw;
      else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = data0; }
      const url = (host ? (viaLaptop ? '' : `http://${host}:${PORT}`) : base()) + p;
      if (mode === 'local') opts.targetAddressSpace = 'local';
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeout);
      opts.signal = ctrl.signal;
      try {
        res = await fetch(url, opts);
        clearTimeout(timer);
        if (mode !== lnaMode && !viaLaptop) { lnaMode = mode; store.set('laptopLna', mode); }
        break;
      } catch (e) {
        clearTimeout(timer);
        lastErr = e;
        if (e.name === 'AbortError') break; // a timeout means unreachable, not a label problem
      }
    }
    if (!res) {
      const err = new Error(lastErr && lastErr.name === 'AbortError' ? 'timeout' : 'unreachable');
      err.network = true;
      throw err;
    }
    let data = {};
    if (sealed && res.status === 401) {
      data = await res.json().catch(() => ({}));
      if (data.repair === false && data.now && !retried) {      // only the clocks differ: set ours by the laptop's and try once more
        setClock(data.now);
        return apiOnce(path, { ...opts0, retried: true });
      }
      if (data.repair !== false) forget(data.error || 'This phone was removed on the laptop. Scan the code on the laptop to connect again.');
      const err = new Error(data.error || 'Not paired'); err.status = 401; throw err;
    }
    if (sealed) {
      let opened;
      try { opened = await MG.secure.open(s, nonce, res, progress); } catch (e) {
        const err = new Error(res.headers.get('X-MG') ? "The laptop's answer was damaged on the way. Try again." : 'The answer did not come from your laptop.');
        err.status = res.status; throw err;
      }
      if (blob && res.ok) return new Blob([opened.bytes], { type: opened.ctype });
      if (/json/.test(opened.ctype)) { try { data = JSON.parse(MG.secure.text(opened.bytes)); } catch (e) { data = {}; } }
    } else data = await res.json().catch(() => ({}));
    if (!res.ok) { const err = new Error(data.error || `Error ${res.status}`); err.status = res.status; err.data = data; throw err; }
    return data;
  }

  function setConnected(ok) {
    if (ok) { connected = true; lastOk = Date.now(); failCount = 0; }
    else { failCount++; if (failCount >= 2) connected = false; if (failCount === 2 && !finding) findLaptop(false); }
    renderConn();
  }

  // ---------- finding the laptop again after a Wi-Fi change ----------
  // On another Wi-Fi the laptop has another address. It sends the phone every address it has had
  // (one per Wi-Fi); when it stops answering, the phone tries them all, then looks through the networks
  // it can reach, and moves to wherever the laptop answers. Only this laptop counts (its id must match).
  let finding = null, findAt = 0, findPct = -1;
  const COMMON_NETS = ['192.168.0', '192.168.1', '192.168.29', '192.168.31', '192.168.2', '192.168.10', '192.168.100', '192.168.68', '10.0.0', '10.0.1', '10.10.10',
    '192.168.43', '192.168.137', '172.20.10', '192.168.8', '192.168.3', '192.168.11', '192.168.50', '192.168.88', '192.168.178', '192.168.86', '192.168.4', '192.168.5', '10.1.1', '10.0.10', '172.16.0'];
  const isIp = x => /^\d{1,3}(\.\d{1,3}){3}$/.test(x || '');
  async function pingHost(h, timeout) {
    const ctrl = new AbortController(), t0 = Date.now();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const r = await fetch(`http://${h}:${PORT}/api/ping`, { signal: ctrl.signal, cache: 'no-store', ...(lnaMode === 'none' ? {} : { targetAddressSpace: 'local' }) });
      const d = await r.json();
      const mine = d && d.app === 'mini-gadget-helper' && (cfg.lid ? d.id === cfg.lid : (!cfg.name || d.name === cfg.name));
      if (mine && d.now) setClock(d.now + (Date.now() - t0) / 2);
      return { host: mine ? h : null, ms: Date.now() - t0 };
    } catch (e) {
      return { host: null, ms: Date.now() - t0, timeout: e.name === 'AbortError' };
    } finally { clearTimeout(timer); }
  }
  function firstHit(hosts, timeout, par, onStep) {
    return new Promise(resolve => {
      let found = null, i = 0, done = 0;
      const worker = async () => {
        while (!found && i < hosts.length) {
          const r = await pingHost(hosts[i++], timeout);
          done++;
          if (onStep && !found) onStep(done / hosts.length);
          if (r.host && !found) { found = r.host; resolve(found); }
        }
      };
      Promise.all(Array.from({ length: Math.min(par, hosts.length) }, worker)).then(() => resolve(found));
    });
  }
  // a network the phone can reach answers quickly (the router refuses the port); one it can't reach stays silent
  async function reachable(net) {
    const rs = await Promise.all([`${net}.1`, `${net}.254`].map(h => pingHost(h, 1200)));
    return rs.some(r => r.host || (!r.timeout && r.ms < 900));
  }
  function findLaptop(manual) {
    if (viaLaptop || !isPaired()) return Promise.resolve(null);
    if (finding) return finding;
    if (!manual && Date.now() - findAt < 30000) return Promise.resolve(null);
    findAt = Date.now();
    finding = (async () => {
      const known = [...new Set([cfg.host, ...(cfg.nets || []).map(n => n.ip), ...(cfg.hosts || [])])].filter(Boolean);
      let h = await firstHit(known, 3000, 12);
      if (!h) {
        const nets = [...new Set(known.filter(x => isIp(x) && !x.startsWith('169.254')).map(x => x.split('.').slice(0, 3).join('.')).concat(COMMON_NETS))];
        const ok = (await Promise.all(nets.map(async n => (await reachable(n)) ? n : null))).filter(Boolean);
        const tried = new Set(known), all = [];
        for (const n of ok) for (let k = 1; k < 255; k++) { const a = `${n}.${k}`; if (!tried.has(a)) all.push(a); }
        if (all.length) {
          findPct = 0; renderConn();
          h = await firstHit(all, 1500, 48, f => { const p = Math.round(f * 100); if (p !== findPct) { findPct = p; renderConn(); } });
        }
      }
      finding = null; findPct = -1;
      if (h) {
        const moved = h !== cfg.host;
        cfg.host = h; store.set('laptop', cfg);
        failCount = 0;
        if (moved) MG.toast('Found the laptop on this Wi-Fi', null, null, 2500);
        refreshStats(); refreshMedia();
        return h;
      }
      if (manual) MG.toast(cfg.net ? `The laptop isn't on this Wi-Fi. It was last on "${cfg.net}" — connect the phone to that Wi-Fi, or scan the QR code on the laptop.` : "Couldn't find the laptop on this Wi-Fi. Scan the QR code on the laptop.", null, null, 9000);
      renderConn();
      return null;
    })();
    return finding;
  }

  // ---------- actions ----------
  const BTN_TYPES = {
    key: v => ({ type: 'key', key: v }),
    sys: v => ({ type: 'sys', action: v }),
    app: v => ({ type: 'app', app: v }),
    combo: v => ({ type: 'combo', keys: v }),
    click: v => ({ type: 'click', button: v }),
    url: v => ({ type: 'url', url: v }),
    text: v => ({ type: 'type', text: v }),
    launch: v => ({ type: 'launch', id: v }),
    folder: () => ({ type: 'folder' }),
    camera: v => ({ type: 'camera', act: v }),
    window: v => ({ type: 'window', op: v }),
    meet: v => ({ type: 'meet', op: v })
  };

  // actions that legitimately take a while on the laptop (opening a song, launching an app…)
  const SLOW = { notesfolder: 10000, aitidy: 280000, aiopen: 25000, aicheck: 30000, aiaccount: 25000, play: 25000, key: 15000, launch: 15000, brightness: 12000, spotify: 10000, camera: 15000, meet: 18000, qs: 35000 };

  async function run(payload, el, quiet) {
    if (!isPaired()) return;
    if (el) { el.classList.remove('ok', 'bad'); void el.offsetWidth; }
    MG.vibrate(12);
    const slow = SLOW[payload.type];
    try {
      const r = await api('/api/do', { body: payload, timeout: slow || 5000 });
      setConnected(true);
      if (el) el.classList.add('ok');
      if (!quiet && r.msg && r.msg !== 'ok') MG.toast(payload.type === 'sys' && payload.action === 'lock' ? 'Laptop locked. Windows only unlocks with your PIN on the laptop — use Screen off / Wake screen if you want to come back from the phone.' : r.msg, null, null, payload.action === 'lock' ? 7000 : 3500);
      return r;
    } catch (e) {
      if (el) el.classList.add('bad');
      if (e.network && slow && e.message === 'timeout') MG.toast('The laptop is taking a while — it may still start in a moment.');
      else if (e.network) { setConnected(false); MG.toast("Can't reach the laptop — is it on and on the same Wi-Fi?"); }
      else MG.toast(e.message);
    }
  }

  function runSpec(spec, el, extra) {
    const i = spec.indexOf(':');
    const kind = spec.slice(0, i), val = spec.slice(i + 1);
    if (!BTN_TYPES[kind]) return;
    run({ ...BTN_TYPES[kind](val), ...(extra || {}) }, el).then(() => { if (kind === 'key' || kind === 'sys') setTimeout(refreshMedia, 700); });
  }

  // share the laptop setup page (for setting up another laptop without copying files)
  document.addEventListener('click', async e => {
    if (!e.target.closest('#lapShareSetup')) return;
    const url = 'https://akashsingh512.github.io/docker-laptop/setup';
    try {
      if (navigator.share) { await navigator.share({ title: 'Set up a laptop for Mini Gadget', text: 'Open this on the Windows laptop:', url }); return; }
      await navigator.clipboard.writeText(url); MG.toast('Setup link copied');
    } catch (er) { if (er && er.name !== 'AbortError') MG.toast(url, null, null, 8000); }
  });

  // ---------- pairing ----------
  /* Pairing (SPAKE2, js/secure.js): the code never leaves the phone. Both sides prove they know it; a
     wrong code makes the laptop show a new one and pause pairing for 30 seconds. */
  let pairWaitTimer = null;
  function pairWait(sec) {
    const btn = $('#lapConnect');
    clearInterval(pairWaitTimer);
    let left = Math.max(1, Math.round(sec));
    const tick = () => {
      if (left <= 0) { clearInterval(pairWaitTimer); btn.disabled = false; btn.textContent = 'Connect'; setupMsg('Now type (or scan) the new code shown on the laptop.'); return; }
      btn.disabled = true; btn.textContent = `Wait ${left} s`;
      setupMsg(`<b>That code was wrong.</b> The laptop made a new code. Wait ${left} s, then use the new one.`, true);
      left--;
    };
    tick();
    pairWaitTimer = setInterval(tick, 1000);
  }
  async function connect() {
    const host = viaLaptop ? location.hostname : normHost($('#lapHost').value);
    const code = MG.secure.normCode($('#lapPin').value);
    if (!host) { setupMsg('Enter the laptop address shown on the laptop', true); return; }
    if (code.length !== 10) { setupMsg('Enter the 10-character pairing code shown on the laptop (like ABCDE-FGH23)', true); return; }
    const btn = $('#lapConnect');
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = 'Connecting…';
    setupMsg('');
    try {
      await new Promise(r => setTimeout(r, 30));             // let "Connecting…" show before the maths
      const half = MG.secure.pairBegin(code);
      const s = await api('/api/pair/start', { host, plain: true, body: { T: half.T }, timeout: 15000 });
      setClock(s.now);
      const k = half.finish(s.S);
      const r = await api('/api/pair/finish', { host, plain: true, body: { id: s.id, proof: k.proof, device: 'Mini Gadget phone' }, timeout: 15000 });
      if (!MG.secure.same(MG.secure.unhex(r.proof || ''), k.laptop)) throw new Error("That laptop couldn't prove it has the code. Scan the code on your laptop again.");
      cfg = { ...(cfg && cfg.host === host ? cfg : {}), host, sid: r.id, key: MG.secure.hex(k.key), name: r.name, lid: r.lid };
      store.set('laptop', cfg);
      $('#lapPin').value = '';
      MG.toast(`Connected to ${r.name}`);
      MG.vibrate([20, 40, 20]);
      render();
      refreshStats();
      restoreIfFresh();
    } catch (e) {
      $('#lapPin').value = '';
      if (e.status === 429 && e.data && e.data.wait) { pairWait(e.data.wait); return; }
      if (e.status === 404 || e.status === 410) setupMsg('<b>The helper on the laptop is out of date.</b> Update it from the setup page (Laptop › Share setup), then try again.', true);
      else if (e.network) {
        setupMsg(`<b>Couldn't reach the laptop.</b><br>• Is the helper running? (the pairing page must open on the laptop)<br>• Same Wi-Fi on phone and laptop?<br>• Address typed correctly?` +
          (viaLaptop ? '' : `<br><br>If all of that is right, Chrome is blocking the app from talking to your home network. Use the laptop's own control page instead:<br><a class="btn wide" style="margin-top:10px;display:flex;align-items:center;justify-content:center;text-decoration:none" href="${esc(fallbackUrl(host))}" target="_blank" rel="noopener">Open control page</a>`), true);
      } else setupMsg(esc(e.message), true);
    }
    btn.disabled = false;
    btn.textContent = 'Connect';
  }
  // ---------- scan the QR code on the laptop's pairing page ----------
  // The code holds a link like http://192.168.0.5:8770/app/?pair=ABCDEFGH23 — address + pairing code.
  function parsePair(text) {
    text = String(text || '').trim();
    let host = '', pin = '';
    try {
      const u = new URL(text);
      pin = MG.secure.normCode(u.searchParams.get('pair'));
      host = normHost(u.searchParams.get('host') || u.hostname);
    } catch (e) {
      const h = text.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/), p = text.match(/\b([A-Z2-9]{5}-?[A-Z2-9]{5})\b/i);
      host = h ? h[1] : ''; pin = p ? MG.secure.normCode(p[1]) : '';
    }
    return host && pin.length === 10 ? { host, pin } : null;
  }
  let scanStream = null, scanTimer = null;
  async function openScanner() {
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      MG.toast("The scanner needs the https version of the app. Here, scan the laptop's code with the phone's camera app instead.", null, null, 6500);
      return;
    }
    let det = null;
    try { if ('BarcodeDetector' in window) det = new BarcodeDetector({ formats: ['qr_code'] }); } catch (e) { det = null; }
    if (!det) { MG.toast("This browser can't read QR codes. Scan the laptop's code with the phone's camera app, or type the code.", null, null, 6500); return; }
    const ov = document.createElement('div');
    ov.className = 'qr-scan';
    ov.innerHTML = `<video playsinline muted></video>
      <div class="qr-frame"><i></i><i></i><i></i><i></i><b class="qr-line"></b></div>
      <p class="qr-msg" id="qrMsg">Point at the QR code on the laptop's pairing page</p>
      <button class="btn qr-cancel" type="button">Cancel</button>`;
    document.body.append(ov);
    const video = ov.querySelector('video');
    const close = () => {
      clearTimeout(scanTimer);
      if (scanStream) { scanStream.getTracks().forEach(t => t.stop()); scanStream = null; }
      ov.classList.remove('on');
      setTimeout(() => ov.remove(), 250);
      window.removeEventListener('popstate', close);
    };
    ov.querySelector('.qr-cancel').onclick = close;
    window.addEventListener('popstate', close);
    try {
      scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false });
    } catch (e) {
      close();
      MG.toast('Camera is blocked. Allow the camera for this app in Chrome settings, or type the code.', null, null, 6000);
      return;
    }
    video.srcObject = scanStream;
    try { await video.play(); } catch (e) { /* starts on its own */ }
    requestAnimationFrame(() => ov.classList.add('on'));
    const tick = async () => {
      if (!ov.isConnected || !scanStream) return;
      try {
        const codes = video.readyState >= 2 ? await det.detect(video) : [];
        for (const c of codes) {
          const r = parsePair(c.rawValue);
          if (!r) { $('#qrMsg').textContent = "That's not a Mini Gadget code — scan the one on the laptop's pairing page"; continue; }
          MG.vibrate([20, 40, 20]);
          ov.classList.add('hit');
          $('#qrMsg').textContent = `Found ${r.host} — connecting…`;
          setTimeout(close, 450);
          $('#lapHost').value = r.host;
          $('#lapPin').value = r.pin;
          if (MG.current() !== 'laptop') MG.go('laptop');
          connect();
          return;
        }
      } catch (e) { /* keep looking */ }
      scanTimer = setTimeout(tick, 180);
    };
    tick();
  }

  // ---------- phone data copy on the laptop ----------
  // A browser keeps data per address, so when the laptop's Wi-Fi address changes the app at the
  // new address starts empty. We keep a copy of the phone's data on the laptop and restore it there.
  const NO_SYNC = new Set(['mg:laptop', 'mg:laptopLna', 'mg:laptopClock', 'mg:weather', 'mg:lyricsCache']);
  const DATA_KEYS = ['todos', 'notes', 'reminders', 'water', 'musicLinks', 'calcHist', 'focusLog', 'petName', 'petPats', 'petKind', 'petAcc', 'laptopButtons'];
  let syncReady = false, lastSyncHash = '';
  const snapshot = () => {
    const d = {};
    MG.store.keys().forEach(k => { if (!NO_SYNC.has(k)) d[k] = localStorage.getItem(k); });
    return d;
  };
  const hashOf = str => { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0; return `${str.length}:${h}`; };
  const isFresh = () => !DATA_KEYS.some(k => localStorage.getItem('mg:' + k) != null);
  async function pushData() {
    if (!syncReady || !isPaired() || document.visibilityState === 'hidden' && !navigator.sendBeacon) return;
    if (isFresh()) return; // never replace the laptop's copy with an empty app
    const data = snapshot();
    const h = hashOf(JSON.stringify(data));
    if (h === lastSyncHash) return;
    try {
      await api('/api/sync', { body: { at: Date.now(), data }, timeout: 8000 });
      lastSyncHash = h;
    } catch (e) { /* try again next time */ }
  }
  async function restoreIfFresh() {
    try {
      if (isFresh()) {
        const r = await api('/api/sync', { method: 'GET', timeout: 8000 });
        const keys = Object.keys(r.data || {}).filter(k => k.startsWith('mg:') && !NO_SYNC.has(k));
        if (keys.length && keys.some(k => DATA_KEYS.includes(k.slice(3)))) {
          keys.forEach(k => localStorage.setItem(k, r.data[k]));
          MG.toast('Your data was brought over from the laptop. Reloading…');
          setTimeout(() => location.reload(), 1200);
          return;
        }
      }
    } catch (e) { /* nothing to restore */ }
    syncReady = true;
    pushData();
  }

  function setupMsg(htmlText, bad) {
    const el = $('#lapSetupMsg');
    el.hidden = !htmlText;
    el.innerHTML = htmlText;
    el.classList.toggle('bad', !!bad);
  }
  function forget(msg) {
    cfg = cfg ? { host: cfg.host } : null;
    store.set('laptop', cfg);
    stats = null; connected = false;
    render();
    if (msg) MG.toast(msg, null, null, 6000);
  }

  // ---------- stats ----------
  const gb = b => (b / 1073741824).toFixed(b >= 10 * 1073741824 ? 0 : 1);
  const dur = s => {
    s = Number(s) || 0;
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
  };

  async function refreshStats() {
    if (!isPaired()) return;
    try {
      stats = await api('/api/stats', { method: 'GET', timeout: 5000 });
      setConnected(true);
      if (stats.id && (stats.id !== cfg.lid || String(stats.addrs) !== String(cfg.hosts) || stats.net !== cfg.net || netsKey(stats.nets) !== netsKey(cfg.nets))) {
        const before = cfg.nets ? new Set(cfg.nets.map(n => n.net)) : null;
        if (before && stats.id === cfg.lid && stats.net && !before.has(stats.net))
          MG.toast(`New Wi-Fi saved: "${stats.net}". The phone will find the laptop here by itself from now on.`, null, null, 6000);
        cfg.lid = stats.id; cfg.hosts = (stats.addrs || []).slice(0, 24); cfg.net = stats.net || '';
        if (Array.isArray(stats.nets)) cfg.nets = stats.nets.map(n => ({ net: n.net, ip: n.ip, seen: n.seen }));
        store.set('laptop', cfg);
      }
      checkBattery();
      MG.emit('lapstats', stats);
    } catch (e) {
      if (e.network) setConnected(false);
    }
    renderStats();
  }

  const netsKey = l => (l || []).map(n => `${n.net}|${n.ip}`).join('\n');
  const ago = t => { const s = Date.now() / 1000 - t; return s < 3600 ? 'just now' : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`; };

  function checkBattery() {
    const b = stats && stats.battery;
    if (!b || !b.present || b.percent == null) return;
    if (!b.plugged && b.percent <= 20 && Date.now() - lowWarnAt > 15 * 60e3) {
      lowWarnAt = Date.now();
      MG.toast(`Laptop battery low: ${b.percent}% — plug in the charger`, null, null, 9000);
      MG.vibrate([200, 100, 200]);
    }
    if (b.plugged && b.percent >= 100 && !fullWarned) { fullWarned = true; MG.toast('Laptop is fully charged'); }
    if (b.percent < 95) fullWarned = false;
  }

  function battText(b) {
    if (!b || !b.present) return 'No battery';
    return `${b.percent ?? '–'}%${b.plugged ? ' · charging' : ''}`;
  }

  function renderStats() {
    const tile = $('#lapTileLabel');
    if (tile) tile.textContent = isPaired() && stats && stats.battery && stats.battery.present ? `Laptop ${battText(stats.battery)}` : 'Laptop';
    $('#lapBadge').textContent = stats ? battText(stats.battery) : '';
    const el = $('#lapStatus');
    if (!el || !isPaired()) return;
    if (!stats) { el.innerHTML = '<p class="empty">Loading laptop status…</p>' + connCard(); return; }
    const s = stats, b = s.battery;
    const bIcon = MG.ic(!b.present ? 'zap' : b.plugged ? 'charging' : 'battery');
    const bState = !b.present ? 'Desktop PC (no battery)' : b.charging ? 'Charging' : b.plugged ? 'Plugged in' : (b.secsLeft ? `${dur(b.secsLeft)} left` : 'On battery');
    const meter = (pct, color) => `<div class="meter"><i style="width:${Math.max(2, Math.min(100, pct))}%;background:${color}"></i></div>`;
    const bColor = !b.present ? '#5a5a60' : b.percent <= 20 && !b.plugged ? 'var(--bad)' : b.percent <= 40 ? '#e8b86a' : 'var(--ac2)';
    el.innerHTML = `
      <div class="card st-batt">
        <div class="st-big">${bIcon} ${b.present ? (b.percent ?? '–') + '%' : ''}</div>
        <div class="mut">${esc(bState)}${b.saver ? ' · Battery saver on' : ''}</div>
        ${b.present ? meter(b.percent || 0, bColor) : ''}
      </div>
      <div class="st-grid">
        <div class="card"><small>CPU</small><b>${Math.round(s.cpu)}%</b>${meter(s.cpu, 'var(--ac2)')}</div>
        <div class="card"><small>Memory</small><b>${s.ram.percent}%</b>${meter(s.ram.percent, 'var(--ac2)')}<small>${gb(s.ram.used)} / ${gb(s.ram.total)} GB</small></div>
        <div class="card"><small>Disk ${esc(s.disk.drive)}</small><b>${gb(s.disk.free)} GB free</b>${meter(s.disk.percent, s.disk.percent > 90 ? 'var(--bad)' : 'var(--ac2)')}</div>
        <div class="card"><small>Switched on for</small><b>${dur(s.uptime)}</b><small>since last restart</small></div>
      </div>
      ${connCard()}`;
  }
  function connCard() {
    return `<div class="card"><h2>Connection</h2>
      <p class="mut small">${esc(cfg.name || 'Laptop')} · ${esc(viaLaptop ? location.hostname : cfg.host)}${stats ? ' · helper v' + esc(stats.version) : ''}</p>
      ${wifiList()}
      <div class="btns"><button class="btn" data-lap="change">Change address</button><button class="btn danger" data-lap="forget">Disconnect</button></div></div>`;
  }
  function wifiList() {
    const nets = (stats && stats.nets) || [];
    if (viaLaptop || !nets.length) return '';
    return `<div class="wf-head"><small>Wi-Fi networks saved (${nets.length})</small><small class="mut">The phone finds the laptop on any of these by itself</small></div>
      <div class="wf-list">${nets.map(n => `<div class="wf-row${n.now ? ' now' : ''}">${MG.ic('wifi')}
        <span class="wf-name"><b>${esc(n.net)}</b><small>${esc(n.ip)} · ${n.now ? 'connected now' : 'last used ' + ago(n.seen)}</small></span>
        ${n.now ? '<span class="wf-now">Now</span>' : `<button class="icon-btn wf-x" data-lap="wforget" data-net="${esc(n.net)}" aria-label="Forget ${esc(n.net)}">${MG.ic('x')}</button>`}</div>`).join('')}</div>`;
  }

  function renderConn() {
    const dot = $('#lapDot');
    dot.className = 'lap-dot ' + (connected ? 'on' : (isPaired() ? 'off' : ''));
    const off = $('#lapOffline');
    const showOff = isPaired() && !connected && failCount >= 2;
    off.hidden = !showOff;
    if (showOff) {
      off.innerHTML = `${findPct >= 0 ? `Looking for the laptop on this Wi-Fi… ${findPct}%` : finding ? 'Looking for the laptop…'
        : `Laptop not reachable. Check it's on, awake and on the same Wi-Fi${cfg.net ? ` (it was last on <b>${esc(cfg.net)}</b>)` : ''}.`}
        <button class="chip" data-lap="retry">Retry</button>${viaLaptop ? '' : '<button class="chip" data-lap="find">Find laptop</button>'}${viaLaptop ? '' : '<button class="chip" data-lap="scan">Scan QR</button>'}${viaLaptop ? '' : `<a class="chip" href="${esc(fallbackUrl(cfg.host))}" target="_blank" rel="noopener">Open control page</a>`}`;
    }
  }

  // ---------- laptop "now playing" ----------
  let now = null, nowAt = 0, thumbId = 0, thumbUrl = null, mediaTimer = null, mediaBusy = false;
  let front = null, frontKey = '', wins = [], winsKey = '';   // app in front + all open app windows on the laptop
  function setFront(f, list) {
    const wk = (list || []).map(w => `${w.id}|${w.exe}|${w.title}|${w.min ? 1 : 0}|${w.ai || ''}`).join('\n');
    if (wk !== winsKey) { winsKey = wk; wins = list || []; MG.emit('lapwindows', wins); }
    const k = f ? `${f.id}|${f.exe}|${f.title}` : '';
    front = f;                      // camera status etc. can change without the window changing
    if (k === frontKey) return;
    frontKey = k;
    MG.emit('lapfront', f);
  }
  // laptop events: finished downloads, notifications, a call in progress (dock.js shows them)
  let events = { downloads: [], notifs: [], call: null }, evKey = '';
  function setEvents(ev) {
    ev = ev && typeof ev === 'object' ? { downloads: ev.downloads || [], notifs: ev.notifs || [], call: ev.call || null } : { downloads: [], notifs: [], call: null };
    const k = JSON.stringify(ev);
    if (k === evKey) return;
    evKey = k; events = ev;
    MG.emit('lapevents', ev);
  }
  async function refreshMedia() {
    if (!isPaired() || mediaBusy) return;
    mediaBusy = true;
    try {
      const d = await api('/api/media', { method: 'GET', timeout: 5000 });
      setConnected(true);
      if (d.volume) setVol(d.volume);
      setFront(d.front || null, d.windows || []);
      setEvents(d.events);
      now = d.none || d.error ? null : d;
      if (now && !now.title) now.title = `Playing in ${now.appName || 'an app'}`;
      nowAt = Date.now();
      if (now && now.thumbId && now.thumbId !== thumbId) {
        thumbId = now.thumbId;
        try {
          const pic = await api('/api/media/thumb', { method: 'GET', blob: true, timeout: 8000 });
          if (thumbUrl) URL.revokeObjectURL(thumbUrl);
          thumbUrl = URL.createObjectURL(pic);
        } catch (e) { /* picture is optional */ }
      } else if (now && !now.thumbId && thumbUrl) { URL.revokeObjectURL(thumbUrl); thumbUrl = null; thumbId = 0; }
    } catch (e) {
      // one missed answer is normal on Wi-Fi: keep what is on screen until the laptop is really gone
      if (e.network) setConnected(false);
      if (!e.network) now = null;
      else if (!connected) { setFront(null, []); setEvents(null); now = null; }
    }
    mediaBusy = false;
    renderNow();
    if (MG.music && MG.music.refreshNP) MG.music.refreshNP();
  }
  const mmss = s => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${MG.pad(s % 60)}`; };
  function nowPos() {
    if (!now || !(now.dur > 0)) return 0;
    let p = now.pos || 0;
    if (now.status === 'Playing') p += ((now.now - (now.updated || now.now)) + (Date.now() - nowAt)) / 1000;
    return Math.min(p, now.dur);
  }
  function renderNow() {
    const box = $('#lapNow');
    if (!box) return;
    box.hidden = !now || !now.title;
    if (box.hidden) return;
    const playing = now.status === 'Playing';
    $('#lnApp').textContent = `${now.appName || 'Laptop'} · ${playing ? 'Playing' : 'Paused'}`;
    $('#lnTitle').textContent = now.title;
    // the hidden background player: say so, and let the user bring its window up or hide it again
    $('#lnBg').hidden = !now.bg;
    if (now.bg) {
      const btn = $('#lnBgBtn');
      btn.dataset.do = now.bgShown ? 'sys:player_hide' : 'sys:player_show';
      btn.textContent = now.bgShown ? 'Hide it' : 'Show it';
    }
    $('#lnArtist').textContent = now.artist || now.album || '';
    MG.setArt($('#lnArt'), (now && now.art) || thumbUrl, thumbUrl);
    const pk = playing ? 'pause' : 'play';
    if ($('#lnPlay').dataset.k !== pk) { $('#lnPlay').dataset.k = pk; $('#lnPlay').innerHTML = MG.ic(pk); }
    const hasTime = now.dur > 0;
    $('#lnBarWrap').hidden = $('#lnTimes').hidden = !hasTime;
    if (hasTime) {
      const p = nowPos();
      $('#lnBar').style.width = `${(p / now.dur) * 100}%`;
      $('#lnPos').textContent = mmss(p);
      $('#lnDur').textContent = mmss(now.dur);
    }
  }
  function startMediaPoll(ms) {
    clearInterval(mediaTimer);
    mediaTimer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      const v = MG.current();
      if (v === 'laptop' || v === 'home' || (MG.dock && MG.dock.on())) refreshMedia();
    }, ms);
  }
  // used by the home "now playing" bar
  MG.laptop = {
    nowPlaying: () => (now && now.title ? { title: now.title, artist: now.artist, app: now.appName, playing: now.status === 'Playing', art: now.art || thumbUrl, art2: thumbUrl, dur: now.dur || 0, pos: () => (now && now.dur > 0 ? nowPos() : null) } : null),
    paired: () => isPaired(),
    battery: () => (stats && stats.battery) || null,
    refreshStats: () => refreshStats(),
    search: (q, src) => api(`/api/search?q=${encodeURIComponent(q)}&src=${src}`, { method: 'GET', timeout: 15000 }),
    spotifyKeys: (id, secret) => api('/api/spotify-keys', { body: { id, secret }, timeout: 15000 }),
    spotifyStatus: () => api('/api/spotify-keys', { method: 'GET', timeout: 6000 }),
    open: spec => run(spec, null, true),
    key: k => run({ type: 'key', key: k }, null, true).then(r => {
      if (r && r.msg && r.msg !== 'ok') MG.toast(r.msg);
      // a new song takes a moment to show up on the laptop: look again a few times
      [700, 1800, 3500].forEach(ms => setTimeout(refreshMedia, ms));
    })
  };

  // ---------- search and play on the laptop ----------
  let lsSrc = store.get('lapSearchSrc', 'yt'), lsRes = [];
  const lsUrl = r => lsSrc === 'sp' ? `https://open.spotify.com/${r.kind}/${r.id}` : `https://www.youtube.com/watch?v=${r.id}`;
  function lsSetSrc(s) {
    lsSrc = s;
    store.set('lapSearchSrc', s);
    $$('#lsSeg button').forEach(b => b.classList.toggle('on', b.dataset.src === s));
    lsRes = []; lsRender(); $('#lsMsg').textContent = '';
    if ($('#lsQ').value.trim()) lsSearch();
  }
  async function lsSearch() {
    const q = $('#lsQ').value.trim(), msg = $('#lsMsg');
    if (!q) { $('#lsQ').focus(); return; }
    $('#lsQ').blur();
    msg.textContent = 'Searching…';
    try {
      const d = await api(`/api/search?q=${encodeURIComponent(q)}&src=${lsSrc}`, { method: 'GET', timeout: 15000 });
      if (d.needsSetup) {
        msg.innerHTML = 'Spotify search needs a free key once. <button class="chip" data-spkey>Set up Spotify key</button>';
        lsRes = []; lsRender(); return;
      }
      lsRes = d.items || [];
      msg.textContent = lsRes.length ? '' : 'Nothing found.';
      lsRender();
    } catch (e) { msg.textContent = e.network ? 'Laptop not reachable.' : e.message; }
  }
  function lsRender() {
    $('#lsList').innerHTML = lsRes.map((r, i) => `<li class="res" data-i="${i}">
      <button class="res-main" data-ls="lap"><span class="res-img${lsSrc === 'yt' ? ' wide' : ''}" style="background-image:url('${esc(r.img || '')}')"></span>
        <span class="res-t"><b>${esc(r.title)}</b><small>${esc(r.sub || '')}</small></span></button>
      <button class="phone" data-ls="phone" aria-label="Play on phone">${MG.ic('music')}</button></li>`).join('');
  }
  async function lsPick(e) {
    const b = e.target.closest('[data-ls]');
    if (!b) return;
    const r = lsRes[+b.closest('.res').dataset.i];
    if (!r) return;
    if (b.dataset.ls === 'phone') {
      if (MG.music) { MG.music.playOnline(lsUrl(r), { name: r.title.slice(0, 80), img: r.img }); MG.go('music'); }
      return;
    }
    if (lsSrc !== 'sp') MG.toast('Opening on the laptop…', null, null, 2500);
    const ok = await run(lsSrc === 'sp' ? { type: 'spotify', uri: `spotify:${r.kind}:${r.id}` } : { type: 'play', url: `https://music.youtube.com/watch?v=${r.id}`, title: r.title || '', artist: r.channel || '' }, b, true);
    if (ok) {
      MG.toast(lsSrc === 'sp' ? 'Opened in Spotify on the laptop' : (ok.msg && ok.msg !== 'ok' ? ok.msg : 'Playing on the laptop'));
      setTimeout(refreshMedia, 3000); setTimeout(refreshMedia, 6000);
    }
  }

  // ---------- custom buttons ----------
  const KIND_LABEL = { combo: 'Shortcut', url: 'Website', text: 'Type text', app: 'App', launch: 'App' };
  const KIND_HINT = {
    combo: 'Keys joined with +, e.g. ctrl+shift+t, alt+tab, win+e, f5',
    url: 'Full link, e.g. https://www.youtube.com',
    text: 'Text to type on the laptop (e.g. your email address)',
    launch: 'Pick any app installed on the laptop from the list.',
    app: 'App name allowed on the laptop: chrome, explorer, vscode, notepad, calculator, settings, taskmgr, downloads'
  };
  const KIND_ICON = { combo: 'keyboard', url: 'globe', text: 'note', app: 'grid' };
  const btnIcon = b => b.kind === 'launch' ? appAvatar(b.label, 'sm', b.value) : MG.ic(KIND_ICON[b.kind] || 'star');
  let pickedApp = null;   // { id, name } chosen in the form
  function renderButtons() {
    $('#lapCustom').innerHTML = buttons.map(b => `<button class="dk${editMode ? ' editing' : ''}" data-cb="${b.id}">${btnIcon(b)}<span>${esc(b.label)}</span></button>`).join('') +
      `<button class="dk add" id="lapAddBtn">${MG.ic('plus')}<span>Add button</span></button>`;
    $('#lapEdit').textContent = editMode ? 'Done' : 'Edit';
  }
  function openForm(b) {
    editingId = b ? b.id : null;
    $('#cbLabel').value = b ? b.label : '';
    $('#cbKind').value = b ? b.kind : 'combo';
    $('#cbValue').value = b && b.kind !== 'launch' ? b.value : '';
    pickedApp = b && b.kind === 'launch' ? { id: b.value, name: b.appName || b.label } : null;
    $('#cbDelete').hidden = !b;
    updateHint();
    $('#lapForm').hidden = false;
    $('#lapForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function updateHint() {
    const kind = $('#cbKind').value, launch = kind === 'launch';
    $('#cbHint').textContent = KIND_HINT[kind];
    $('#cbValue').hidden = launch;
    $('#cbPick').hidden = !launch;
    $('#cbPickName').textContent = pickedApp ? pickedApp.name : 'Choose app…';
    $('#cbPick').classList.toggle('chosen', !!pickedApp);
  }
  function pickApp() {
    openApps('pick', a => {
      pickedApp = { id: a.id, name: a.name };
      if (!$('#cbLabel').value.trim()) $('#cbLabel').value = a.name.slice(0, 24);
      updateHint();
    });
  }
  function saveForm() {
    const label = $('#cbLabel').value.trim().slice(0, 24);
    const kind = $('#cbKind').value;
    if (kind === 'launch') {
      if (!pickedApp) { MG.toast('Choose an app from the list'); pickApp(); return; }
      if (!label) { MG.toast('Give the button a name'); return; }
      const data = { label, kind, value: pickedApp.id, appName: pickedApp.name };
      if (editingId) Object.assign(buttons.find(b => b.id === editingId), data);
      else buttons.push({ id: uid(), ...data });
      store.set('laptopButtons', buttons);
      keepShortcutIcons();
      $('#lapForm').hidden = true;
      renderButtons();
      return;
    }
    const value = $('#cbValue').value.trim();
    if (!label) { MG.toast('Give the button a name'); return; }
    if (!value) { MG.toast('Fill in what the button should do'); return; }
    if (kind === 'url' && !/^https?:\/\/\S+$/i.test(value)) { MG.toast('Website must start with https://'); return; }
    if (kind === 'combo' && !/^[\w,.\-=/;'[\]\\`]+(\s*\+\s*[\w,.\-=/;'[\]\\`]+)*$/i.test(value)) { MG.toast('Shortcut should look like ctrl+shift+t'); return; }
    if (editingId) Object.assign(buttons.find(b => b.id === editingId), { label, kind, value });
    else buttons.push({ id: uid(), label, kind, value });
    store.set('laptopButtons', buttons);
    $('#lapForm').hidden = true;
    renderButtons();
  }

  // ---------- touchpad ----------
  const pts = new Map();
  let gesture = null, acc = { x: 0, y: 0, s: 0 }, inflight = false, padTimer = null, dragging = false;

  function padDown(e) {
    e.preventDefault();
    $('#lapPad').setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
    if (!gesture) gesture = { start: performance.now(), moved: 0, max: 0 };
    gesture.max = Math.max(gesture.max, pts.size);
  }
  function padMove(e) {
    const p = pts.get(e.pointerId);
    if (!p) return;
    e.preventDefault();
    const now = performance.now();
    const [dx, dy] = MG.toLocal(e.clientX - p.x, e.clientY - p.y), dt = Math.max(1, now - p.t);
    p.x = e.clientX; p.y = e.clientY; p.t = now;
    gesture.moved += Math.abs(dx) + Math.abs(dy);
    if (pts.size >= 2) {
      acc.s += (dy * 3) / pts.size; // two fingers: scroll (natural direction)
    } else {
      const speed = Math.hypot(dx, dy) / dt; // px per ms
      const k = sens() * (1 + Math.min(speed, 3) * 0.9);
      acc.x += dx * k;
      acc.y += dy * k;
    }
  }
  function padUp(e) {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size === 0 && gesture) {
      const g = gesture;
      gesture = null;
      if (performance.now() - g.start < 260 && g.moved < 12) run({ type: 'click', button: g.max >= 2 ? 'right' : 'left' }, null, true);
    }
  }
  function flush() {
    if (inflight) return;
    const dx = Math.trunc(acc.x), dy = Math.trunc(acc.y), s = Math.trunc(acc.s);
    let body = null;
    if (dx || dy) { acc.x -= dx; acc.y -= dy; body = { type: 'mouse', dx, dy }; }
    else if (s) { acc.s -= s; body = { type: 'scroll', dy: s }; }
    if (!body) return;
    inflight = true;
    api('/api/do', { body, timeout: 3000 }).then(() => setConnected(true)).catch(e => { if (e.network) setConnected(false); }).finally(() => { inflight = false; });
  }
  function startPad() { stopPad(); padTimer = setInterval(flush, 25); }
  function stopPad() {
    clearInterval(padTimer); padTimer = null;
    acc = { x: 0, y: 0, s: 0 };
    if (dragging) toggleDrag();
  }
  function toggleDrag() {
    dragging = !dragging;
    $('#lapDrag').classList.toggle('on', dragging);
    $('#lapDrag').textContent = dragging ? 'Holding' : 'Hold';
    run({ type: 'drag', down: dragging }, null, true);
  }

  // ---------- send ----------
  async function sendFiles(files) {
    const list = [...files];
    const box = $('#lapFiles');
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      box.innerHTML = `<p class="mut">Sending ${i + 1} of ${list.length}: ${esc(f.name)}…</p>`;
      try {
        // the file is encrypted on the phone first, its name goes in the encrypted query
        const r = await api(`/api/upload?name=${encodeURIComponent(f.name)}`, { raw: f, timeout: Math.max(30000, f.size / 50) });
        setConnected(true);
        box.innerHTML = `<p>Saved as <b>${esc(r.saved)}</b> in Downloads › From Phone</p>`;
      } catch (e) {
        box.innerHTML = `<p class="bad-t">${esc(f.name)}: ${esc(e.network ? 'laptop not reachable' : e.message)}</p>`;
        return;
      }
    }
    MG.toast(`Sent ${list.length} file${list.length > 1 ? 's' : ''} to the laptop`);
  }

  async function getClip() {
    try {
      const r = await api('/api/clipboard', { method: 'GET' });
      setConnected(true);
      const box = $('#lapClipBox');
      box.hidden = false;
      $('#lapClipText').textContent = r.text || '(laptop clipboard is empty or not text)';
    } catch (e) { MG.toast(e.network ? "Can't reach the laptop" : e.message); }
  }

  // ---------- render / tabs ----------
  function showTab(t) {
    tab = t;
    store.set('laptopTab', t);
    $$('[data-ltab]').forEach(b => b.classList.toggle('on', b.dataset.ltab === t));
    $$('[data-lpane]').forEach(p => { p.hidden = p.dataset.lpane !== t; });
    if (t === 'pad') startPad(); else stopPad();
    if (t === 'status') refreshStats();
  }

  function render() {
    const paired = isPaired();
    $('#lapSetup').hidden = paired;
    $('#lapMain').hidden = !paired;
    $('#lapTitle').textContent = paired ? (cfg.name || 'Laptop') : 'Laptop';
    if (!paired) {
      $('#lapHostRow').hidden = viaLaptop;
      if (cfg && cfg.host && !$('#lapHost').value) $('#lapHost').value = cfg.host;
    } else {
      renderButtons();
      showTab(tab);
    }
    renderConn();
    renderStats();
  }

  MG.views.laptop = {
    enter() {
      render();
      clearInterval(fastTimer);
      fastTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshStats(); }, 4000);
      refreshStats();
      refreshMedia();
      startMediaPoll(2500);
    },
    leave() { clearInterval(fastTimer); stopPad(); startMediaPoll(4000); }
  };

  // background check every minute (for the home tile + low battery alert)
  setInterval(() => { if (MG.current() !== 'laptop' && document.visibilityState === 'visible') refreshStats(); }, 60e3);


  // ---------- laptop volume / brightness dial ----------
  // One round dial for both: drag around it to set the laptop's exact volume or screen brightness.
  const DIALS = {
    vol: { title: 'Laptop volume', type: 'volume', mute: true, zero: 'Silent' },
    bri: { title: 'Laptop brightness', type: 'brightness', mute: false, zero: 'Darkest' }
  };
  let dialMode = 'vol';
  const st = { vol: null, bri: null };               // { level, muted }
  let volSending = false, volWant = null, volDrag = false, volLastStep = -1, volPoll = null;
  const DIAL = { cx: 150, cy: 150, r: 118, a0: 135, sweep: 270 };
  const dialPt = (deg, r = DIAL.r) => [DIAL.cx + r * Math.cos(deg * Math.PI / 180), DIAL.cy + r * Math.sin(deg * Math.PI / 180)];
  const DIAL_LEN = DIAL.r * DIAL.sweep * Math.PI / 180;
  function buildDial() {
    const [x0, y0] = dialPt(DIAL.a0), [x1, y1] = dialPt(DIAL.a0 + DIAL.sweep);
    const d = `M${x0.toFixed(2)} ${y0.toFixed(2)} A${DIAL.r} ${DIAL.r} 0 1 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
    $('#dialTrack').setAttribute('d', d);
    const fill = $('#dialFill');
    fill.setAttribute('d', d);
    fill.style.strokeDasharray = `${DIAL_LEN} ${DIAL_LEN}`;
    let ticks = '';
    for (let i = 0; i <= 27; i++) {
      const a = DIAL.a0 + (DIAL.sweep * i) / 27, big = i % 9 === 0;
      const [ax, ay] = dialPt(a, 136), [bx, by] = dialPt(a, big ? 147 : 143);
      ticks += `<line class="d-tick" data-f="${(i / 27).toFixed(3)}" x1="${ax.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${bx.toFixed(1)}" y2="${by.toFixed(1)}"/>`;
    }
    $('#dialTicks').innerHTML = ticks;
  }
  function paintDial(level, muted) {
    const v = Math.max(0, Math.min(100, level)) / 100;
    $('#dialFill').style.strokeDashoffset = String(DIAL_LEN * (1 - v));
    const [kx, ky] = dialPt(DIAL.a0 + DIAL.sweep * v);
    $('#dialKnob').setAttribute('transform', `translate(${kx.toFixed(1)} ${ky.toFixed(1)})`);
    $$('#dialTicks line').forEach(t => t.classList.toggle('lit', +t.dataset.f <= v + 0.001 && v > 0));
    const num = $('#volNum'), txt = String(Math.round(level));
    if (num.textContent !== txt) {
      num.textContent = txt;
      const dl = $('#volDial'); dl.classList.remove('bump'); void dl.offsetWidth; dl.classList.add('bump');
    }
    $('#volDial').classList.toggle('muted', !!muted);
    $('#volState').textContent = muted ? 'Muted' : volDrag ? 'Setting…' : level === 0 ? DIALS[dialMode].zero : 'Drag around the ring';
    $('#vsMute').classList.toggle('on', !!muted);
    $('#vsMute span').textContent = muted ? 'Unmute' : 'Mute';
  }
  // volume comes along with every media poll
  function setVol(v) {
    if (!v || typeof v.level !== 'number') return;
    if (dialMode === 'vol' && (volDrag || volSending)) return; // don't fight the finger
    st.vol = { level: v.level, muted: !!v.muted };
    renderVolBits();
  }
  function renderVolBits() {
    const vol = st.vol, bri = st.bri;
    const lvl = vol ? `${vol.level}%` : '';
    if ($('#lnVol')) $('#lnVol').textContent = vol ? (vol.muted ? 'Muted' : lvl) : '';
    if ($('#dkVol')) $('#dkVol').textContent = vol ? (vol.muted ? '· muted' : lvl) : '';
    if ($('#dkBri')) $('#dkBri').textContent = bri ? `${bri.level}%` : '';
    $$('[data-vol="mute"]').forEach(b => b.classList.toggle('muted', !!(vol && vol.muted)));
    const lm = $('#lnMute');
    if (lm) { const k = vol && vol.muted ? 'mute' : 'volup'; if (lm.dataset.k !== k) { lm.dataset.k = k; lm.innerHTML = MG.ic(k); } }
    const cur = st[dialMode];
    if (cur && !$('#volSheet').hidden) paintDial(cur.level, cur.muted);
  }
  async function sendDial(body, mode = dialMode) {
    try {
      const r = await api('/api/do', { body: { type: DIALS[mode].type, ...body }, timeout: 6000 });
      setConnected(true);
      return r.msg && typeof r.msg === 'object' ? r.msg : null;
    } catch (e) {
      if (e.network) { setConnected(false); MG.toast("Can't reach the laptop"); }
      else { MG.toast(e.message); if (mode === 'bri') closeVolume(); }
      return null;
    }
  }
  // at most one request in flight; always ends on the latest value
  async function wantLevel(level) {
    const mode = dialMode;
    level = Math.max(0, Math.min(100, Math.round(level)));
    const prev = st[mode];
    st[mode] = { level, muted: mode === 'vol' && level === 0 ? !!(prev && prev.muted) : false };
    renderVolBits();
    paintDial(level, st[mode].muted);
    volWant = level;
    if (volSending) return;
    volSending = true;
    while (volWant != null) {
      const v = volWant; volWant = null;
      const r = await sendDial({ level: v }, mode);
      if (r && volWant == null && !volDrag) st[mode] = { level: r.level, muted: !!r.muted };
    }
    volSending = false;
    renderVolBits();
  }
  async function toggleMute() {
    MG.vibrate(12);
    const vol = st.vol;
    const target = !(vol && vol.muted);
    if (vol) { vol.muted = target; renderVolBits(); }
    const r = await sendDial({ muted: target }, 'vol');
    if (r) { st.vol = { level: r.level, muted: r.muted }; renderVolBits(); }
  }
  function levelFromPoint(e) {
    const box = $('#volDial svg').getBoundingClientRect();
    const [lx, ly] = MG.toLocal(e.clientX - (box.left + box.width / 2), e.clientY - (box.top + box.height / 2));
    const [bw, bh] = MG.localSize(box);
    const x = (lx / bw) * 300, y = (ly / bh) * 300;
    let a = (Math.atan2(y, x) * 180) / Math.PI;           // -180..180, 0 = right, clockwise
    a = (a - DIAL.a0 + 720) % 360;                        // 0 at the dial's start
    if (a > DIAL.sweep) a = a > DIAL.sweep + (360 - DIAL.sweep) / 2 ? 0 : DIAL.sweep; // in the gap: nearest end
    return (a / DIAL.sweep) * 100;
  }
  function dialMove(e) {
    let lv = levelFromPoint(e);
    const cur = st[dialMode] ? st[dialMode].level : 0;
    if (Math.abs(lv - cur) > 50) lv = cur > 50 ? 100 : 0; // no jumping across the gap
    const step = Math.round(lv / 5);
    if (step !== volLastStep) { volLastStep = step; MG.vibrate(5); }
    wantLevel(lv);
  }
  function openDial(mode) {
    dialMode = mode;
    const sh = $('#volSheet'), cfgD = DIALS[mode];
    if (!$('#dialTrack').getAttribute('d')) buildDial();
    sh.classList.toggle('bright', mode === 'bri');
    $('#vsTitle').textContent = cfgD.title;
    sh.querySelector('.vs-panel').setAttribute('aria-label', cfgD.title);
    $('#vsMute').hidden = !cfgD.mute;
    $('#vsBriNote').hidden = mode !== 'bri';
    sh.hidden = false;
    const cur = st[mode];
    paintDial(cur ? cur.level : 0, cur && cur.muted);
    requestAnimationFrame(() => requestAnimationFrame(() => sh.classList.add('open')));
    sendDial({}, mode).then(r => { if (r && dialMode === mode) { st[mode] = r; renderVolBits(); } });
    clearInterval(volPoll);
    volPoll = setInterval(() => {
      if (volDrag || volSending || document.visibilityState !== 'visible') return;
      sendDial({}, mode).then(r => { if (r && !volDrag && !volSending && dialMode === mode) { st[mode] = r; renderVolBits(); } });
    }, 2500);
  }
  const openVolume = () => openDial('vol');
  function closeVolume() {
    const sh = $('#volSheet');
    clearInterval(volPoll);
    sh.classList.remove('open');
    setTimeout(() => { if (!sh.classList.contains('open')) sh.hidden = true; }, 330);
  }
  function initVolume() {
    document.addEventListener('click', e => {
      const b = e.target.closest('[data-vol]');
      if (!b) return;
      const k = b.dataset.vol;
      if (k === 'dial') openVolume();
      else if (k === 'bright') openDial('bri');
      else if (k === 'mute') toggleMute();
      else if (k === 'close') closeVolume();
      else if (k === 'plus' || k === 'minus') {
        MG.vibrate(10);
        const cur = st[dialMode] ? st[dialMode].level : 0;
        wantLevel(cur + (k === 'plus' ? 5 : -5));
      }
    });
    $('#volSheet').addEventListener('click', e => {
      if (e.target.id === 'volSheet') closeVolume();
      const p = e.target.closest('[data-vlevel]');
      if (p) { MG.vibrate(10); wantLevel(+p.dataset.vlevel); }
    });
    const dial = $('#volDial');
    dial.addEventListener('pointerdown', e => {
      volDrag = true; volLastStep = -1;
      dial.classList.add('drag');
      dial.setPointerCapture(e.pointerId);
      dialMove(e);
    });
    dial.addEventListener('pointermove', e => { if (volDrag) dialMove(e); });
    const end = () => {
      if (!volDrag) return;
      volDrag = false;
      dial.classList.remove('drag');
      const cur = st[dialMode];
      if (cur) paintDial(cur.level, cur.muted);
    };
    dial.addEventListener('pointerup', end);
    dial.addEventListener('pointercancel', end);
    window.addEventListener('popstate', () => { if (!$('#volSheet').hidden) closeVolume(); });
  }

  // ---------- laptop apps: full list of installed apps ----------
  // "All apps" opens any app on the laptop; the shortcut form uses the same list to pick one.
  let appList = null, appMode = 'launch', appPickCb = null;
  function appHue(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
  // real icons from the laptop (PNG data URLs); the ones used by shortcuts are kept on the phone
  let appIcons = Object.assign({}, store.get('appIconCache', {})), iconTry = 0, iconTimer = null;
  function appAvatar(name, cls = '', id = null) {
    const src = id && appIcons[id];
    if (src) return `<img class="app-ic${cls ? ' ' + cls : ''}" src="${esc(src)}" alt="" draggable="false">`;
    return `<span class="app-av${cls ? ' ' + cls : ''}" style="--h:${appHue(name)}">${esc((String(name).match(/[A-Za-z0-9]/) || ['?'])[0].toUpperCase())}</span>`;
  }
  function keepShortcutIcons() {
    const keep = {};
    buttons.forEach(b => { if (b.kind === 'launch' && appIcons[b.value]) keep[b.value] = appIcons[b.value]; });
    const old = store.get('appIconCache', {});
    if (Object.keys(keep).join() !== Object.keys(old).join()) store.set('appIconCache', keep);
  }
  async function loadIcons() {
    clearTimeout(iconTimer);
    try {
      const r = await api('/api/appicons', { method: 'GET', timeout: 30000 });
      const before = Object.keys(appIcons).length;
      Object.assign(appIcons, r.icons || {});
      if (Object.keys(appIcons).length !== before) {
        keepShortcutIcons();
        if (!$('#appSheet').hidden) renderApps();
        renderButtons();
        MG.emit('appicons');
      }
      // the laptop makes the icons the first time (a few seconds): ask again shortly
      if (!r.ready && iconTry++ < 12) iconTimer = setTimeout(loadIcons, 4000);
    } catch (e) { /* icons are optional; letters are shown instead */ }
  }
  async function loadApps(force) {
    if (appList && !force) return appList;
    const r = await api(force ? '/api/apps?refresh=1' : '/api/apps', { method: 'GET', timeout: 40000 });
    setConnected(true);
    appList = Array.isArray(r.apps) ? r.apps : [];
    iconTry = 0;
    loadIcons();
    return appList;
  }
  function renderApps() {
    const q = $('#appQ').value.trim().toLowerCase();
    const list = (appList || []).filter(a => !q || a.name.toLowerCase().includes(q));
    $('#appCount').textContent = appList ? `${list.length} of ${appList.length} apps` : '';
    $('#appList').innerHTML = list.slice(0, 300).map(a => `<li class="app-row">
      <button class="app-main" data-app="${esc(a.id)}">${appAvatar(a.name, '', a.id)}<span>${esc(a.name)}</span></button>
      ${appMode === 'launch' ? `<button class="app-pin" data-pin="${esc(a.id)}" aria-label="Add ${esc(a.name)} as a quick button">${MG.ic('plus')}</button>` : ''}
    </li>`).join('') || `<li class="empty">${appList ? 'No app matches' : 'Loading…'}</li>`;
  }
  async function openApps(mode, onPick) {
    appMode = mode; appPickCb = onPick || null;
    const sh = $('#appSheet');
    $('#appTitle').textContent = mode === 'pick' ? 'Choose an app' : 'Apps on the laptop';
    $('#appQ').value = '';
    sh.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => sh.classList.add('open')));
    renderApps();
    try {
      await loadApps();
      renderApps();
    } catch (e) {
      $('#appList').innerHTML = `<li class="empty">${esc(e.network ? "Can't reach the laptop" : e.message)}</li>`;
    }
  }
  function closeApps() {
    const sh = $('#appSheet');
    sh.classList.remove('open');
    setTimeout(() => { if (!sh.classList.contains('open')) sh.hidden = true; }, 330);
  }
  function initApps() {
    $('#appQ').addEventListener('input', renderApps);
    $('#appSheet').addEventListener('click', async e => {
      if (e.target.id === 'appSheet' || e.target.closest('[data-appclose]')) { closeApps(); return; }
      if (e.target.closest('[data-apprefresh]')) { appList = null; renderApps(); try { await loadApps(true); } catch (er) { MG.toast(er.message); } renderApps(); return; }
      const pin = e.target.closest('[data-pin]');
      if (pin) {
        const a = appList.find(x => x.id === pin.dataset.pin);
        if (!a) return;
        if (buttons.some(b => b.kind === 'launch' && b.value === a.id)) { MG.toast(`${a.name} is already in Quick buttons`); return; }
        buttons.push({ id: uid(), label: a.name.slice(0, 24), kind: 'launch', value: a.id, appName: a.name });
        store.set('laptopButtons', buttons);
        keepShortcutIcons();
        renderButtons();
        MG.vibrate(12);
        MG.toast(`Added ${a.name} to Quick buttons`);
        return;
      }
      const row = e.target.closest('[data-app]');
      if (!row) return;
      const a = appList.find(x => x.id === row.dataset.app);
      if (!a) return;
      if (appMode === 'pick') { closeApps(); if (appPickCb) appPickCb(a); return; }
      closeApps();
      run({ type: 'launch', id: a.id }, null);
    });
  }


  // ---------- slides: spring scroll sliders ----------
  // Drag a knob away from the middle: it keeps scrolling, faster the further you pull. Let go = stop.
  const scr = { acc: { x: 0, y: 0 }, speed: { x: 0, y: 0 }, timer: null, last: 0, busy: false, band: { x: 0, y: 0 } };
  const SCR_MAX = 2600; // wheel units per second at full pull (120 = one notch)
  function scrSend() {
    if (scr.busy) return;
    const dy = Math.trunc(scr.acc.y / 15) * 15, dx = Math.trunc(scr.acc.x / 15) * 15;
    if (!dy && !dx) return;
    scr.acc.y -= dy; scr.acc.x -= dx;
    scr.busy = true;
    api('/api/do', { body: { type: 'scroll', dy, dx }, timeout: 3000 })
      .then(() => setConnected(true))
      .catch(e => { if (e.network) setConnected(false); })
      .finally(() => { scr.busy = false; });
  }
  function scrTick() {
    const now = performance.now(), dt = Math.min(0.1, (now - scr.last) / 1000);
    scr.last = now;
    scr.acc.x += scr.speed.x * dt;
    scr.acc.y += scr.speed.y * dt;
    scrSend();
    if (!scr.speed.x && !scr.speed.y && Math.abs(scr.acc.x) < 15 && Math.abs(scr.acc.y) < 15) { clearInterval(scr.timer); scr.timer = null; scr.acc = { x: 0, y: 0 }; }
  }
  function scrRun() { if (!scr.timer) { scr.last = performance.now(); scr.timer = setInterval(scrTick, 40); } }
  function scrRead() {
    const r = $('#scrRead');
    if (!r) return;
    const parts = [];
    if (scr.speed.y) parts.push(`${scr.speed.y > 0 ? '↑ up' : '↓ down'} ${Math.round(Math.abs(scr.speed.y) / SCR_MAX * 100)}%`);
    if (scr.speed.x) parts.push(`${scr.speed.x > 0 ? '→ right' : '← left'} ${Math.round(Math.abs(scr.speed.x) / SCR_MAX * 100)}%`);
    r.textContent = parts.join('   ') || 'Ready';
    r.classList.toggle('on', parts.length > 0);
  }
  function initScrollSliders() {
    $$('.sl').forEach(sl => {
      const axis = sl.dataset.axis, track = sl.querySelector('.sl-track'), knob = sl.querySelector('.sl-knob'), fill = sl.querySelector('.sl-fill');
      let id = null;
      const move = e => {
        const b = track.getBoundingClientRect();
        const [bw, bh] = MG.localSize(b);
        const half = (axis === 'y' ? bh : bw) / 2 - 26;
        const [lx, ly] = MG.toLocal(e.clientX - (b.left + b.width / 2), e.clientY - (b.top + b.height / 2));
        const off = axis === 'y' ? ly : lx;
        const f = Math.max(-1, Math.min(1, off / half));        // -1 .. 1
        knob.style.transform = axis === 'y' ? `translateY(${f * half}px)` : `translateX(${f * half}px)`;
        const dead = Math.abs(f) < 0.08 ? 0 : (Math.abs(f) - 0.08) / 0.92; // small dead zone in the middle
        const sp = dead ? Math.sign(f) * (60 + dead * dead * SCR_MAX) : 0;
        // knob up = scroll up (+wheel); knob right = scroll right (+hwheel)
        scr.speed[axis] = axis === 'y' ? -sp : sp;
        const pct = Math.abs(f) * 50;
        if (axis === 'y') { fill.style.top = f < 0 ? `${50 - pct}%` : '50%'; fill.style.height = `${pct}%`; fill.style.setProperty('--fd', f < 0 ? '0deg' : '180deg'); }
        else { fill.style.left = f < 0 ? `${50 - pct}%` : '50%'; fill.style.width = `${pct}%`; fill.style.setProperty('--fd', f < 0 ? '270deg' : '90deg'); }
        const band = Math.round(dead * 4) * Math.sign(f);
        if (band !== scr.band[axis]) { scr.band[axis] = band; MG.vibrate(6); }
        scrRead();
        scrRun();
      };
      track.addEventListener('pointerdown', e => {
        e.preventDefault();
        id = e.pointerId;
        track.setPointerCapture(id);
        sl.classList.add('drag');
        MG.vibrate(10);
        move(e);
      });
      track.addEventListener('pointermove', e => { if (e.pointerId === id) move(e); });
      const end = e => {
        if (e.pointerId !== id) return;
        id = null;
        sl.classList.remove('drag');
        knob.style.transform = '';
        scr.speed[axis] = 0; scr.band[axis] = 0;
        if (Math.abs(scr.acc[axis]) < 15) scr.acc[axis] = 0;
        scrRead();
      };
      track.addEventListener('pointerup', end);
      track.addEventListener('pointercancel', end);
      // arrow buttons: one notch per tap, repeat while held
      sl.querySelectorAll('[data-step]').forEach(btn => {
        const dir = btn.dataset.step;
        const notch = () => {
          if (dir === 'up') scr.acc.y += 120; else if (dir === 'down') scr.acc.y -= 120;
          else if (dir === 'right') scr.acc.x += 120; else scr.acc.x -= 120;
          scrRun();
        };
        let rep = null, hold = null;
        const stop = () => { clearTimeout(hold); clearInterval(rep); btn.classList.remove('hold'); };
        btn.addEventListener('pointerdown', e => {
          e.preventDefault();
          MG.vibrate(8);
          notch();
          btn.classList.add('hold');
          hold = setTimeout(() => { rep = setInterval(notch, 110); }, 380);
        });
        ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => btn.addEventListener(ev, stop));
      });
    });
  }

  MG.on('start', () => {
    // for the dock (landscape) screen
    Object.assign(MG.laptop, {
      shortcuts: () => buttons.slice(),
      shortcutIcon: b => btnIcon(b),
      runShortcut: (sid, el) => { const b = buttons.find(x => x.id === sid); if (b) run(BTN_TYPES[b.kind === 'text' ? 'text' : b.kind](b.value), el); },
      openApps: () => openApps('launch'),
      pickApp: cb => openApps('pick', cb),
      appIcon: (name, id) => appAvatar(name, 'sm', id),
      net: () => (stats && stats.net) || '',
      get: (path, timeout = 5000) => api(path, { method: 'GET', timeout }),
      getBlob: (path, timeout = 30000) => api(path, { method: 'GET', timeout, blob: true }),
      post: (path, body, timeout = 8000) => api(path, { body, timeout }).then(r => { setConnected(true); return r; },
        e => { if (e.network) setConnected(false); throw e; }),
      // one laptop action that throws on failure (shortcuts and voice typing report errors themselves)
      act: payload => api('/api/do', { body: payload, timeout: SLOW[payload.type] || 8000 }).then(r => { setConnected(true); return r; },
        e => { if (e.network) setConnected(false); throw e; }),
      refreshMedia,
      connected: () => connected,
      // app-aware buttons and the photo viewer (appctx.js)
      front: () => front,
      events: () => events,
      windows: () => wins.slice(),
      spec: (sp, el, extra) => runSpec(sp, el, extra),
      send: (payload, el, quiet) => run(payload, el, quiet),
      json: path => api(path, { method: 'GET', timeout: 8000 }),
      // a picture or video from the laptop; onProgress(0..1) while a big one comes in
      blob: (path, timeout = 30000, onProgress) => api(path, { method: 'GET', timeout, blob: true, progress: onProgress })
    });
    if (isPaired() && buttons.some(b => b.kind === 'launch' && !appIcons[b.value])) setTimeout(loadIcons, 3000);
    initVolume();
    initApps();
    initScrollSliders();
    if (MG.arrange) MG.arrange.register($('#lapCustom'), 'shortcuts', keys => {
      const pos = new Map(keys.map((k, i) => [k, i]));
      buttons.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 1e9) - (pos.has(b.id) ? pos.get(b.id) : 1e9));
      store.set('laptopButtons', buttons);
    });
    if (viaLaptop) document.title = 'Laptop control · Mini Gadget';
    // scan-to-connect link from the laptop: .../app/?pair=ABCDEFGH23#laptop
    const qp = new URLSearchParams(location.search);
    const qPin = MG.secure.normCode(qp.get('pair'));
    const qHost = normHost(qp.get('host') || '');
    if (qp.has('pair') || qp.has('host')) history.replaceState(null, '', location.pathname + location.hash);
    if (upgraded && qPin.length !== 10) setTimeout(() => MG.toast('Laptop link upgraded to encrypted. Scan the code on the laptop once to connect again.', null, null, 9000), 1500);
    // a link with the address in it (…/?host=192.168.0.5&pair=ABCDEFGH23) connects any copy of the app
    if (qPin.length === 10 && (viaLaptop || qHost) && !(isPaired() && (viaLaptop || cfg.host === qHost))) {
      setTimeout(() => { if (qHost) $('#lapHost').value = qHost; $('#lapPin').value = qPin; connect(); }, 300);
    }
    $('#lapScan').onclick = openScanner;
    $('#lapScan').hidden = viaLaptop;
    if (isPaired()) { syncReady = true; setTimeout(pushData, 5000); }
    setInterval(pushData, 60e3);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') pushData(); });
    // the phone moved to another Wi-Fi (or came back online): check the laptop, and look for it if it's gone
    const netChanged = () => setTimeout(async () => {
      if (!isPaired() || viaLaptop || finding) return;
      const r = await pingHost(cfg.host, 2500);
      if (r.host) { refreshStats(); return; }
      findAt = 0; findLaptop(false);                       // one miss is enough here: the Wi-Fi just changed
    }, 2500);
    window.addEventListener('online', netChanged);
    if (navigator.connection && navigator.connection.addEventListener) navigator.connection.addEventListener('change', netChanged);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && isPaired() && !connected && failCount >= 2) findLaptop(false); });
    $('#lapConnect').onclick = connect;
    $('#lsForm').addEventListener('submit', e => { e.preventDefault(); lsSearch(); });
    $$('#lsSeg button').forEach(b => b.addEventListener('click', () => lsSetSrc(b.dataset.src)));
    $('#lsList').addEventListener('click', lsPick);
    lsSetSrc(lsSrc);
    $('#lapPin').addEventListener('keydown', e => { if (e.key === 'Enter') connect(); });

    $('#view-laptop').addEventListener('click', e => {
      const d = e.target.closest('[data-do]');
      if (d) { runSpec(d.dataset.do, d); return; }
      const t = e.target.closest('[data-ltab]');
      if (t) { showTab(t.dataset.ltab); return; }
      const cb = e.target.closest('[data-cb]');
      if (cb) {
        const b = buttons.find(x => x.id === cb.dataset.cb);
        if (!b) return;
        if (editMode) openForm(b);
        else run(BTN_TYPES[b.kind === 'text' ? 'text' : b.kind](b.value), cb);
        return;
      }
      if (e.target.closest('#lapAddBtn')) { openForm(null); return; }
      const l = e.target.closest('[data-lap]');
      if (!l) return;
      const a = l.dataset.lap;
      if (a === 'retry') { failCount = 0; refreshStats(); }
      if (a === 'find') { findLaptop(true); renderConn(); }
      if (a === 'wforget') {
        const net = l.dataset.net;
        MG.confirm(`Forget "${net}"?`, "The phone stops looking for the laptop's old address on this Wi-Fi. It is saved again the next time the laptop joins it.", 'Forget', true)
          .then(ok => ok && run({ type: 'wifi', op: 'forget', net }, l, true).then(r => { if (r) { MG.toast(`Forgot "${net}"`); refreshStats(); } }));
      }
      if (a === 'apps') openApps('launch');
      if (a === 'voice' && MG.voice) MG.voice.open();
      if (a === 'scan') openScanner();
      if (a === 'change') { const h = cfg.host; MG.prompt('Laptop address', h, '192.168.1.5').then(v => { if (v && normHost(v)) { cfg.host = normHost(v); store.set('laptop', cfg); failCount = 0; refreshStats(); } }); }
      if (a === 'forget') MG.confirm('Disconnect laptop?', 'You will need a new pairing code to connect again.', 'Disconnect', true).then(ok => ok && forget());
      if (a === 'sleep') MG.confirm('Put laptop to sleep?', '', 'Sleep', true).then(ok => ok && run({ type: 'sys', action: 'sleep' }, l));
      if (a === 'shutdown' || a === 'restart') {
        const word = a === 'shutdown' ? 'Shut down' : 'Restart';
        MG.confirm(`${word} the laptop?`, 'It happens in 30 seconds. Save your work on the laptop first. You can cancel from here until then.', word, true)
          .then(ok => ok && run({ type: 'sys', action: a }, l, true).then(r => {
            if (r) MG.toast(r.msg, 'Cancel', () => run({ type: 'sys', action: 'cancel_shutdown' }), 30000);
          }));
      }
    });

    $('#lapMenu').onclick = () => (isPaired() ? showTab('status') : null);
    $('#lapEdit').onclick = () => { editMode = !editMode; $('#lapForm').hidden = true; renderButtons(); if (editMode) MG.toast('Tap a button to change or delete it'); };
    $('#cbKind').onchange = updateHint;
    $('#cbPick').onclick = pickApp;
    $('#cbSave').onclick = saveForm;
    $('#cbCancel').onclick = () => { $('#lapForm').hidden = true; };
    $('#cbDelete').onclick = async () => {
      if (!(await MG.confirm('Delete this button?', '', 'Delete', true))) return;
      buttons = buttons.filter(b => b.id !== editingId);
      store.set('laptopButtons', buttons);
      $('#lapForm').hidden = true;
      renderButtons();
    };

    const pad = $('#lapPad');
    pad.addEventListener('pointerdown', padDown);
    pad.addEventListener('pointermove', padMove);
    pad.addEventListener('pointerup', padUp);
    pad.addEventListener('pointercancel', padUp);
    pad.addEventListener('contextmenu', e => e.preventDefault());
    $('#lapDrag').onclick = toggleDrag;
    $('#lapSens').value = sens();
    $('#lapSens').oninput = e => store.set('laptopSens', Number(e.target.value));
    const typeIt = () => {
      const v = $('#lapText').value;
      if (!v) return;
      run({ type: 'type', text: v }, $('#lapTypeBtn'), true).then(r => { if (r) $('#lapText').value = ''; });
    };
    $('#lapTypeBtn').onclick = typeIt;
    $('#lapText').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); typeIt(); } });

    const sendText = () => $('#lapSendText').value;
    $('#lapClipBtn').onclick = e => { if (!sendText()) return MG.toast('Write or paste something first'); run({ type: 'clip', text: sendText() }, e.currentTarget); };
    $('#lapTypeAll').onclick = e => { if (!sendText()) return MG.toast('Write or paste something first'); run({ type: 'type', text: sendText() }, e.currentTarget); };
    $('#lapOpenLink').onclick = e => {
      const m = sendText().match(/https?:\/\/\S+/i);
      if (!m) return MG.toast('No link found in the text');
      run({ type: 'url', url: m[0] }, e.currentTarget);
    };
    $('#lapGetClip').onclick = getClip;
    $('#lapCopyPhone').onclick = async () => {
      const t = $('#lapClipText').textContent;
      try { await navigator.clipboard.writeText(t); MG.toast('Copied on phone'); }
      catch (e) { $('#lapSendText').value = t; MG.toast('Placed in the text box above — long-press to copy'); }
    };
    $('#lapFileBtn').onclick = () => $('#lapFileIn').click();
    $('#lapFileIn').onchange = e => { const f = e.target.files; if (f && f.length) sendFiles(f); e.target.value = ''; };

    render();
    if (isPaired()) { refreshStats(); refreshMedia(); }
    startMediaPoll(4000);
    setInterval(() => { if (MG.current() === 'laptop' && now) renderNow(); }, 1000);
  });
})();
