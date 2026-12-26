'use strict';
/* Mini Gadget core: storage, router, clock, settings, wake lock, full screen, backup. */
(() => {
  const MG = window.MG = { version: '2.35.0', views: {} };

  // ---------- helpers ----------
  const $ = MG.$ = (s, r = document) => r.querySelector(s);
  MG.$$ = (s, r = document) => [...r.querySelectorAll(s)];
  MG.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  MG.uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  MG.pad = n => String(n).padStart(2, '0');
  MG.clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  MG.dayKey = (d = new Date()) => `${d.getFullYear()}-${MG.pad(d.getMonth() + 1)}-${MG.pad(d.getDate())}`;
  MG.vibrate = p => { try { navigator.vibrate && navigator.vibrate(p); } catch (e) { /* ignore */ } };
  // When the phone's auto-rotate is off, dock mode turns the whole page itself (html.rot-cw / rot-ccw).
  // Finger movement then has to be turned the same way before it is used.
  MG.rotation = () => { const c = document.documentElement.classList; return c.contains('rot-cw') ? 90 : c.contains('rot-ccw') ? -90 : 0; };
  MG.toLocal = (dx, dy) => { const r = MG.rotation(); return r === 90 ? [dy, -dx] : r === -90 ? [-dy, dx] : [dx, dy]; };
  // size of an element as the page sees it (a turned element's screen box has width and height swapped)
  MG.localSize = b => (MG.rotation() ? [b.height, b.width] : [b.width, b.height]);

  // ---------- cover pictures ----------
  // Shows the whole picture inside its frame (never cropped or stretched), with a soft blurred copy
  // filling the space around it. If the picture can't load, tries the fallback, then a music note.
  const badArt = new Set();   // pictures that failed to load: don't keep retrying them
  MG.setArt = (el, url, fallback) => {
    if (!el) return;
    url = [url, fallback].find(u => u && !badArt.has(u)) || '';
    if (el.dataset.art === url) return;   // same picture: leave it alone
    el.dataset.art = url;
    if (!url) { el.classList.remove('has-art', 'art-wide'); el.innerHTML = MG.ic('music'); return; }
    const img = new Image();
    img.className = 'art-img'; img.alt = ''; img.decoding = 'async';
    img.onerror = () => { badArt.add(url); if (el.dataset.art === url) MG.setArt(el, fallback); };
    // wide pictures (YouTube) get a wide frame where the page allows it, so nothing is cut off or boxed in
    img.onload = () => { if (el.dataset.art === url) el.classList.toggle('art-wide', img.naturalWidth / Math.max(1, img.naturalHeight) > 1.3); };
    img.src = url;
    const bg = document.createElement('i');
    bg.className = 'art-bg';
    bg.style.backgroundImage = `url("${String(url).replace(/"/g, '%22')}")`;
    el.classList.add('has-art');
    el.replaceChildren(bg, img);
  };

  // ---------- scrolling on a turned page ----------
  // When the page is turned by CSS (phone held sideways, screen still portrait), the browser reads the
  // finger in screen directions, so lists don't scroll. Native panning is switched off there in CSS
  // and we scroll here instead, in the page's own directions, with a flick at the end.
  (() => {
    const SKIP = '.touchpad, .sl, .dial, .pet-stage, .dock, .arranging, .qr-scan, input[type=range], canvas';
    const canScroll = (el, axis) => {
      const s = getComputedStyle(el);
      if (!/(auto|scroll)/.test(axis === 'y' ? s.overflowY : s.overflowX)) return false;
      return axis === 'y' ? el.scrollHeight > el.clientHeight + 1 : el.scrollWidth > el.clientWidth + 1;
    };
    const scroller = (el, axis) => { for (; el && el !== document.body; el = el.parentElement) if (canScroll(el, axis)) return el; return null; };
    let p = null, fling = 0, swallowUntil = 0;
    const by = (el, axis, d) => { if (axis === 'y') el.scrollTop -= d; else el.scrollLeft -= d; };
    document.addEventListener('pointerdown', e => {
      cancelAnimationFrame(fling);
      if (!MG.rotation() || e.pointerType === 'mouse' || p || (e.target.closest(SKIP) && !e.target.closest('.dk-chips, .dk-wins, .dk-ai, .dk-nlist'))) return;
      p = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), target: e.target, el: null, v: 0 };
    }, true);
    document.addEventListener('pointermove', e => {
      if (!p || e.pointerId !== p.id) return;
      const [dx, dy] = MG.toLocal(e.clientX - p.x, e.clientY - p.y);
      if (!p.el) {
        if (Math.hypot(dx, dy) < 8) return;
        p.axis = Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x';
        p.el = scroller(p.target, p.axis);
        if (!p.el) { p = null; return; }
      }
      const d = p.axis === 'y' ? dy : dx, now = performance.now();
      by(p.el, p.axis, d);
      p.v = 0.7 * (d / Math.max(1, now - p.t)) + 0.3 * p.v;   // px per ms, smoothed
      p.x = e.clientX; p.y = e.clientY; p.t = now;
    }, true);
    const end = e => {
      if (!p || e.pointerId !== p.id) return;
      const { el, axis } = p;
      let v = performance.now() - p.t > 90 ? 0 : p.v * 16;    // finger rested before lifting: no flick
      p = null;
      if (!el) return;
      swallowUntil = performance.now() + 350;
      const step = () => { if (Math.abs(v) < 0.4) return; by(el, axis, v); v *= 0.95; fling = requestAnimationFrame(step); };
      step();
    };
    document.addEventListener('pointerup', end, true);
    document.addEventListener('pointercancel', end, true);
    // the finger that scrolled must not also press a button
    document.addEventListener('click', e => { if (performance.now() < swallowUntil) { e.stopPropagation(); e.preventDefault(); } }, true);
  })();

  // ---------- tiny event bus ----------
  const bus = {};
  MG.on = (e, f) => (bus[e] = bus[e] || []).push(f);
  MG.emit = (e, d) => (bus[e] || []).forEach(f => { try { f(d); } catch (err) { console.error(err); } });

  // ---------- storage (all keys start with "mg:") ----------
  const P = 'mg:';
  MG.store = {
    get(k, d) {
      try { const v = localStorage.getItem(P + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; }
    },
    set(k, v) {
      try { localStorage.setItem(P + k, JSON.stringify(v)); return true; }
      catch (e) { MG.toast('Phone storage is full — export a backup and delete old items'); return false; }
    },
    del(k) { localStorage.removeItem(P + k); },
    keys() { return Object.keys(localStorage).filter(k => k.startsWith(P)); }
  };

  // ---------- IndexedDB (big files: songs, voice notes) ----------
  let dbp = null;
  MG.db = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('mini-gadget', 2);
    r.onupgradeneeded = () => {
      const db = r.result;
      ['songs', 'recordings', 'vnaudio'].forEach(s => { if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' }); });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => { dbp = null; rej(r.error); };
  }));
  MG.idb = {
    async tx(name, mode, fn) {
      const db = await MG.db();
      return new Promise((res, rej) => {
        const t = db.transaction(name, mode);
        const req = fn(t.objectStore(name));
        t.oncomplete = () => res(req ? req.result : undefined);
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error || new Error('aborted'));
      });
    },
    put(name, v) { return this.tx(name, 'readwrite', s => s.put(v)); },
    get(name, id) { return this.tx(name, 'readonly', s => s.get(id)); },
    all(name) { return this.tx(name, 'readonly', s => s.getAll()); },
    del(name, id) { return this.tx(name, 'readwrite', s => s.delete(id)); }
  };

  // ---------- settings ----------
  const DEFAULTS = { h24: false, keepAwake: true, burnShift: true, nightDim: true, autoFull: true, saver: true, saverMin: 2, saverLyrics: true, theme: 'graphite', saverStyle: 'aurora', clockAnim: 'flip', dock: true, lapNotifs: true, vnTasks: true, petVisits: true, noteBackup: true };
  MG.settings = Object.assign({}, DEFAULTS, MG.store.get('settings', {}));
  MG.saveSettings = () => { MG.store.set('settings', MG.settings); MG.emit('settings'); };

  MG.fmtTime = d => {
    d = new Date(d);
    const h = d.getHours(), m = MG.pad(d.getMinutes());
    return MG.settings.h24 ? `${MG.pad(h)}:${m}` : `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`;
  };

  // ---------- chime (Web Audio, no files needed) ----------
  let actx = null;
  MG.chime = (times = 3, freq = 880) => {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      for (let i = 0; i < times; i++) {
        [0, 0.18].forEach((off, j) => {
          const t = actx.currentTime + i * 0.9 + off;
          const o = actx.createOscillator(), g = actx.createGain();
          o.type = 'sine';
          o.frequency.value = j ? freq * 1.25 : freq;
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(0.35, t + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
          o.connect(g).connect(actx.destination);
          o.start(t); o.stop(t + 0.55);
        });
      }
    } catch (e) { /* sound is optional */ }
  };
  // unlock audio on the first tap (browsers block sound until the user interacts)
  window.addEventListener('pointerdown', () => { try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); actx.resume(); } catch (e) { /* ignore */ } }, { once: true });

  // camera + microphone need https (or localhost)
  MG.secureHelp = what => `<div class="card"><h2>${what} needs a secure (https) page</h2>
    <p class="mut small">Chrome only allows the ${what.toLowerCase()} on https pages. Right now the app is open from <b>${MG.esc(location.origin)}</b>.</p>
    <ol class="steps small"><li>Use the Netlify (https) version of the app, <b>or</b></li>
    <li>In Chrome open <b>chrome://flags/#unsafely-treat-insecure-origin-as-secure</b>, add <b>${MG.esc(location.origin)}</b>, set it to Enabled and relaunch Chrome.</li></ol></div>`;

  // ---------- toast ----------
  let toastTimer;
  MG.toast = (msg, actionLabel, action, ms = 3500) => {
    const t = $('#toast');
    const hide = () => t.classList.remove('show');
    t.innerHTML = `<span>${MG.esc(msg)}</span>` + (actionLabel ? `<button type="button">${MG.esc(actionLabel)}</button>` : '');
    if (actionLabel) t.querySelector('button').onclick = () => { hide(); action && action(); };
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hide, ms);
  };

  // ---------- dialog (prompt / confirm) ----------
  MG.dialog = ({ title, text = '', value, placeholder = '', ok = 'Save', danger = false }) => new Promise(res => {
    const d = $('#dlg'), inp = $('#dlgInput'), okb = $('#dlgOk');
    const hasInput = value !== undefined;
    $('#dlgTitle').textContent = title;
    $('#dlgText').textContent = text;
    $('#dlgText').hidden = !text;
    inp.hidden = !hasInput;
    inp.value = hasInput ? value : '';
    inp.placeholder = placeholder;
    okb.textContent = ok;
    okb.classList.toggle('danger', danger);
    okb.classList.toggle('primary', !danger);
    d.returnValue = '';
    d.showModal();
    if (hasInput) setTimeout(() => { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }, 60);
    d.addEventListener('close', () => res(d.returnValue === 'ok' ? (hasInput ? inp.value : true) : null), { once: true });
  });
  MG.prompt = (title, value = '', placeholder = '') => MG.dialog({ title, value, placeholder });
  MG.confirm = (title, text, ok = 'OK', danger = false) => MG.dialog({ title, text, ok, danger });

  function initDialog() {
    const d = $('#dlg');
    $('#dlgOk').onclick = () => d.close('ok');
    $('#dlgCancel').onclick = () => d.close('cancel');
    $('#dlgInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); d.close('ok'); } });
    d.addEventListener('click', e => { if (e.target === d) d.close('cancel'); });
  }

  // ---------- router (#home, #pet, #weather …) ----------
  let current = null, cameFromHome = false;
  function show(name) {
    if (!document.getElementById('view-' + name)) name = 'home';
    if (current === name) return;
    const prev = current;
    if (prev && MG.views[prev] && MG.views[prev].leave) MG.views[prev].leave();
    MG.$$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
    current = name;
    if (name === 'home') cameFromHome = false;
    if (MG.views[name] && MG.views[name].enter) MG.views[name].enter();
  }
  MG.current = () => current;
  MG.go = name => {
    if (current === 'home' && name !== 'home') cameFromHome = true;
    location.hash = name;
  };
  MG.back = () => {
    if (cameFromHome) history.back();
    else location.replace('#home');
  };
  function initRouter() {
    window.addEventListener('hashchange', () => show(location.hash.slice(1) || 'home'));
    document.addEventListener('click', e => {
      const go = e.target.closest('[data-go]');
      if (go) { MG.go(go.dataset.go); return; }
      if (e.target.closest('[data-back]')) { MG.back(); return; }
    });
    show(location.hash.slice(1) || 'home');
  }

  // ---------- clock ----------
  let lastDay = MG.dayKey(), lastMin = -1;
  function tick() {
    const d = new Date(), h = d.getHours(), m = d.getMinutes();
    const clock = MG.settings.h24 ? `${MG.pad(h)}:${MG.pad(m)}` : `${h % 12 || 12}:${MG.pad(m)}`;
    const fx = MG.clockfx;
    if (fx) {
      fx.render($('#clock'), clock, { hour: m === 0 });
      fx.render($('#secs'), MG.pad(d.getSeconds()), { small: true, style: fx.style() === 'none' ? 'none' : 'roll' });
    } else {
      $('#clock').textContent = clock;
      $('#secs').textContent = MG.pad(d.getSeconds());
    }
    $('#ampm').textContent = MG.settings.h24 ? '' : (h < 12 ? 'AM' : 'PM');
    if (m !== lastMin) {
      lastMin = m;
      $('#date').textContent = d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      MG.emit('minute', d);
    }
    const k = MG.dayKey(d);
    if (k !== lastDay) { lastDay = k; MG.emit('day', d); }
    setTimeout(tick, 1000 - d.getMilliseconds() + 15);
  }

  // ---------- burn-in protection + night dim ----------
  const rnd = n => Math.round((Math.random() * 2 - 1) * n);
  function burnShift() {
    const clock = $('#burnClock'), tiles = $('#tiles');
    if (!MG.settings.burnShift) { clock.style.transform = tiles.style.transform = ''; return; }
    clock.style.transform = `translate(${rnd(16)}px, ${rnd(12)}px)`;
    tiles.style.transform = `translate(${rnd(4)}px, ${rnd(4)}px)`;
  }
  MG.isNight = (d = new Date()) => d.getHours() >= 22 || d.getHours() < 6;
  function nightDim() {
    document.body.classList.toggle('dim', MG.settings.nightDim && MG.isNight());
  }
  MG.on('minute', d => { if (d.getMinutes() % 2 === 0) burnShift(); nightDim(); });
  MG.on('settings', () => { burnShift(); nightDim(); tick.redraw(); });

  // ---------- keep screen on (Wake Lock API) ----------
  let lock = null, lockMsg = '';
  async function updateWakeLock() {
    if (!MG.settings.keepAwake) {
      if (lock) { try { await lock.release(); } catch (e) { /* ignore */ } lock = null; }
      lockMsg = 'Off — screen sleeps normally';
    } else if (!('wakeLock' in navigator)) {
      lockMsg = window.isSecureContext ? 'Not supported in this browser' : 'Needs HTTPS to work';
    } else if (!lock && document.visibilityState === 'visible') {
      try {
        lock = await navigator.wakeLock.request('screen');
        lock.addEventListener('release', () => { lock = null; renderAwake(); });
        lockMsg = 'On — screen will stay awake';
      } catch (e) {
        lockMsg = 'Tap anywhere to activate';
      }
    } else if (lock) {
      lockMsg = 'On — screen will stay awake';
    }
    renderAwake();
  }
  function renderAwake() {
    const on = MG.settings.keepAwake;
    $('#awakeIcon').innerHTML = MG.ic(on ? 'sun' : 'moon');
    $('#awakeLabel').textContent = on ? (lock ? 'Awake' : 'Awake…') : 'Sleep ok';
    $('#awakeTile').classList.toggle('off', !on);
    $('#awakeStatus').textContent = lockMsg;
  }

  // ---------- full screen ----------
  const inFullscreenApp = () => matchMedia('(display-mode: fullscreen)').matches;
  MG.isInstalled = () => inFullscreenApp() || matchMedia('(display-mode: standalone)').matches;
  MG.fullscreen = () => {
    const el = document.documentElement;
    if (document.fullscreenElement || !el.requestFullscreen) return;
    el.requestFullscreen({ navigationUI: 'hide' })
      .then(() => { if (MG.dock) MG.dock.applyLock(); else if (screen.orientation && screen.orientation.lock) screen.orientation.lock('portrait').catch(() => {}); })
      .catch(() => {});
  };

  // ---------- backup export / import ----------
  MG.backupHooks = []; // later features (e.g. voice notes in IndexedDB) add {name, export(), import(data)}
  async function exportData() {
    const data = {};
    MG.store.keys().forEach(k => { data[k] = localStorage.getItem(k); });
    const extra = {};
    for (const h of MG.backupHooks) { try { extra[h.name] = await h.export(); } catch (e) { console.warn(e); } }
    const file = { app: 'mini-gadget', format: 1, version: MG.version, exported: new Date().toISOString(), data, extra };
    const blob = new Blob([JSON.stringify(file)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `mini-gadget-backup-${MG.dayKey()}.json`;
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 3000);
    MG.store.set('lastBackup', Date.now());
    MG.toast('Backup saved to your Downloads folder');
    renderInfo();
  }
  async function importData(file) {
    let parsed;
    try { parsed = JSON.parse(await file.text()); } catch (e) { MG.toast('That file is not a valid backup'); return; }
    if (!parsed || parsed.app !== 'mini-gadget' || typeof parsed.data !== 'object') { MG.toast('That file is not a Mini Gadget backup'); return; }
    const when = parsed.exported ? new Date(parsed.exported).toLocaleString('en-IN') : 'unknown date';
    const ok = await MG.confirm('Restore backup?', `From ${when}. This replaces everything currently in the app.`, 'Restore', true);
    if (!ok) return;
    MG.store.keys().forEach(k => localStorage.removeItem(k));
    Object.entries(parsed.data).forEach(([k, v]) => { if (k.startsWith(P) && typeof v === 'string') localStorage.setItem(k, v); });
    for (const h of MG.backupHooks) {
      if (parsed.extra && parsed.extra[h.name] !== undefined) { try { await h.import(parsed.extra[h.name]); } catch (e) { console.warn(e); } }
    }
    MG.toast('Backup restored — reloading…');
    setTimeout(() => location.reload(), 900);
  }

  // ---------- themes ----------
  // [id, name, background, surface, accent, glow]
  MG.THEMES = [
    ['graphite', 'Graphite', '#0a0a0b', '#1b1b1e', '#ededef', '#34407a'],
    ['midnight', 'Midnight', '#070b16', '#151d33', '#8fb0ff', '#1f3f8f'],
    ['oled', 'OLED black', '#000000', '#141415', '#ffffff', '#26262c'],
    ['forest', 'Forest', '#07100c', '#13231b', '#7fd6a6', '#1d5a3c'],
    ['aqua', 'Aqua', '#061012', '#102428', '#5fd4d0', '#0f5a5a'],
    ['ember', 'Ember', '#110b08', '#241913', '#f2a65a', '#7a3a14'],
    ['rose', 'Rose', '#110a0f', '#241620', '#f29fc2', '#7a2453'],
    ['lavender', 'Lavender', '#0c0a14', '#1c182c', '#b9a4ff', '#4b2f9a'],
    ['ocean', 'Ocean', '#050c14', '#0f2033', '#4fb3ff', '#0b4a8a'],
    ['mocha', 'Mocha', '#100c0a', '#241c18', '#d9b38c', '#5a3a22'],
    ['neon', 'Neon', '#020403', '#0d1912', '#3dff8f', '#0b6a35'],
    ['slate', 'Slate', '#0b0d11', '#1a1f27', '#9fb4d6', '#2a3a5a'],
    ['paper', 'Paper', '#f3f1ec', '#ebe8e1', '#1c1b19', '#c9d3ff'],
    ['sand', 'Sand', '#f2ebe0', '#e9e0d2', '#c0602a', '#e8b98a']
  ];
  const LIGHT = ['paper', 'sand'];
  // the dock's own accent colour: [id, name, accent, deep accent]; 'app' follows the app theme
  MG.DOCK_THEMES = [
    ['violet', 'Violet', '#a78bfa', '#7c5cff'],
    ['app', 'Theme', '', ''],
    ['cyan', 'Cyan', '#67e8f9', '#0ea5c6'],
    ['mint', 'Mint', '#6ee7b7', '#10b981'],
    ['lime', 'Lime', '#bef264', '#65a30d'],
    ['sunset', 'Sunset', '#fdba74', '#f97316'],
    ['gold', 'Gold', '#fde68a', '#d99a06'],
    ['ruby', 'Ruby', '#fca5a5', '#e11d48'],
    ['pink', 'Pink', '#f9a8d4', '#db2777'],
    ['ice', 'Ice', '#e2e8f0', '#8796ad']
  ];
  MG.applyDock = id => {
    const root = document.documentElement;
    if (!id || id === 'violet') root.removeAttribute('data-dock'); else root.setAttribute('data-dock', id);
  };
  MG.applyTheme = (id, animate) => {
    const t = MG.THEMES.find(x => x[0] === id) || MG.THEMES[0];
    const root = document.documentElement;
    if (animate) { root.classList.add('theming'); setTimeout(() => root.classList.remove('theming'), 500); }
    if (t[0] === 'graphite') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', t[0]);
    root.toggleAttribute('data-light', LIGHT.includes(t[0]));
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = t[2];
    const cs = document.querySelector('meta[name="color-scheme"]');
    if (cs) cs.content = LIGHT.includes(t[0]) ? 'light' : 'dark';
  };
  function renderThemes() {
    const grid = $('#themeGrid');
    if (!grid) return;
    grid.innerHTML = MG.THEMES.map(([id, name, bg, sf, ac, gl]) =>
      `<button class="th${MG.settings.theme === id ? ' on' : ''}" data-theme-id="${id}" style="--tb:${bg};--ts:${sf};--ta:${ac};--tg:${gl};--tt:${LIGHT.includes(id) ? '#1c1b19' : '#e8e8ec'}" aria-label="${name} theme">` +
      `<i></i><span class="th-c"><u></u><u></u></span><span>${name}</span></button>`).join('');
    renderDockThemes();
  }
  function renderDockThemes() {
    const cur = MG.settings.dockTheme || 'violet';
    document.querySelectorAll('[data-dock-grid]').forEach(g => {
      g.innerHTML = MG.DOCK_THEMES.map(([id, name, a, b]) => `<button class="dth${cur === id ? ' on' : ''}" data-dock-id="${id}" type="button" aria-label="${name} dock"` +
        (a ? ` style="--da:${a};--db:${b}"` : ' style="--da:var(--ac2);--db:var(--ac2)"') + `><i></i><span>${name}</span></button>`).join('');
    });
  }
  MG.setDockTheme = id => {
    MG.settings.dockTheme = id;
    MG.saveSettings();
    MG.applyDock(id);
    MG.vibrate(10);
    renderDockThemes();
  };
  MG.renderDockThemes = renderDockThemes;
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-dock-id]');
    if (b) MG.setDockTheme(b.dataset.dockId);
  });
  MG.applyTheme(MG.settings.theme);
  MG.applyDock(MG.settings.dockTheme);

  // ---------- settings view ----------
  function renderInfo() {
    const last = MG.store.get('lastBackup');
    const mode = MG.isInstalled() ? 'Installed app' : 'Browser tab (install it for true full screen)';
    $('#appInfo').innerHTML = `Version ${MG.version} · ${MG.esc(mode)}<br>Last backup: ${last ? new Date(last).toLocaleString('en-IN') : 'never'}` +
      (MG.persisted === false ? '<br>Browser may clear data if storage runs low — keep backups.' : '');
  }
  MG.views.settings = {
    enter() {
      MG.$$('[data-set]').forEach(i => { i.checked = !!MG.settings[i.dataset.set]; });
      renderThemes();
      renderAwake();
      renderInfo();
    }
  };
  function initSettings() {
    MG.$$('[data-set]').forEach(i => i.addEventListener('change', () => {
      MG.settings[i.dataset.set] = i.checked;
      MG.saveSettings();
      if (i.dataset.set === 'keepAwake') updateWakeLock();
      if (i.dataset.set === 'h24') tick.redraw();
    }));
    $('#themeGrid').addEventListener('click', e => {
      const b = e.target.closest('[data-theme-id]');
      if (!b || MG.settings.theme === b.dataset.themeId) return;
      MG.settings.theme = b.dataset.themeId;
      MG.saveSettings();
      MG.applyTheme(MG.settings.theme, true);
      MG.vibrate(10);
      renderThemes();
    });
    $('#exportBtn').onclick = exportData;
    $('#importBtn').onclick = () => $('#importFile').click();
    $('#importFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importData(f); };
    $('#fullBtn').onclick = () => {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else MG.fullscreen();
    };
    $('#awakeTile').onclick = () => {
      MG.settings.keepAwake = !MG.settings.keepAwake;
      MG.saveSettings();
      updateWakeLock();
      MG.toast(MG.settings.keepAwake ? 'Screen will stay on' : 'Screen can sleep now');
    };
  }
  tick.redraw = () => { lastMin = -1; const c = $('#clock'); if (c) c.dataset.v = ''; const s = $('#secs'); if (s) s.dataset.v = ''; };

  // ---------- service worker (offline + updates) ----------
  // A phone on a stand keeps the app open for days, so it checks for a new version often
  // and shows a bar that stays (over the dock and the screensaver too) until it is tapped.
  function initSW() {
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
    const hadController = !!navigator.serviceWorker.controller;
    let bar = null, waiting = null, laterUntil = 0;
    const done = MG.store.get('updatedFrom', null);
    if (done) {
      MG.store.set('updatedFrom', null);
      if (done !== MG.version) setTimeout(() => MG.toast(`Updated to version ${MG.version}`), 1200);
    }
    const versionOf = w => new Promise(res => {
      try {
        const ch = new MessageChannel();
        ch.port1.onmessage = e => res(e.data);
        w.postMessage('version', [ch.port2]);
        setTimeout(() => res(''), 1500);
      } catch (e) { res(''); }
    });
    const showBar = async () => {
      if (!waiting || Date.now() < laterUntil) return;
      const v = await versionOf(waiting);
      if (!bar) {
        bar = document.createElement('div');
        bar.className = 'upd-bar';
        bar.setAttribute('role', 'status');
        bar.innerHTML = `${MG.ic('download')}<span class="upd-t"></span><button class="upd-go" type="button">Update</button><button class="upd-x" type="button" aria-label="Later">${MG.ic('x')}</button>`;
        bar.querySelector('.upd-go').onclick = e => { e.stopPropagation(); apply(); };
        bar.querySelector('.upd-x').onclick = e => { e.stopPropagation(); laterUntil = Date.now() + 30 * 60e3; bar.classList.remove('show'); };
        ['pointerdown', 'click'].forEach(t => bar.addEventListener(t, e => e.stopPropagation()));
        document.body.appendChild(bar);
      }
      bar.querySelector('.upd-t').textContent = v ? `New version ${v} is ready` : 'A new version is ready';
      requestAnimationFrame(() => bar.classList.add('show'));
      MG.vibrate(20);
    };
    const ask = w => { waiting = w; showBar(); };
    const apply = () => {
      if (!waiting) return location.reload();
      bar.querySelector('.upd-t').textContent = 'Updating…';
      bar.querySelector('.upd-go').disabled = true;
      MG.store.set('updatedFrom', MG.version);
      waiting.postMessage('skip');
      setTimeout(() => location.reload(), 4000);   // in case the switch-over event never comes
    };
    navigator.serviceWorker.register('sw.js').then(reg => {
      if (reg.waiting && hadController) ask(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        if (w) w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) ask(w); });
      });
      let lastCheck = Date.now();
      const check = () => { if (navigator.onLine === false) return; lastCheck = Date.now(); reg.update().catch(() => {}); };
      setInterval(() => { if (document.visibilityState === 'visible') check(); }, 15 * 60e3);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        if (Date.now() - lastCheck > 60e3) check();
        if (waiting) showBar();
      });
      window.addEventListener('online', check);
    }).catch(e => console.warn('SW failed', e));
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      reloading = true;
      location.reload();
    });
  }

  // ---------- start ----------
  function start() {
    initDialog();
    initSettings();
    tick();
    burnShift();
    nightDim();
    updateWakeLock();
    initSW();
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().then(p => { MG.persisted = p; }).catch(() => {});
    }
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { updateWakeLock(); tick.redraw(); } });
    // A tap is needed for full screen in a browser tab and sometimes for wake lock.
    document.addEventListener('click', () => {
      if (MG.settings.keepAwake && !lock) updateWakeLock();
      if (MG.settings.autoFull && !inFullscreenApp() && !document.fullscreenElement) MG.fullscreen();
    }, true);
    MG.emit('start');
    initRouter();
  }
  document.addEventListener('DOMContentLoaded', start);
})();
