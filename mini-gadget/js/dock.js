/* Dock mode: turn the phone sideways and it becomes a desk dock —
   a big clock on the left, quick-access apps in the middle, music controls on the right.
   Uses the screen rotation; if the phone's auto-rotate is off it also reads the tilt sensor
   (where the browser allows it) and turns the dock itself. Rotate back to portrait to leave. */
(() => {
  const { $, esc } = MG;
  let el = null, timer = null, shiftTimer = null, dismissed = false, tilt = 0, lastClock = '', lastNpKey = '';
  const PHONE_TOOLS = [
    ['focus', 'timer', 'Focus'], ['todo', 'todo', 'To-do'], ['notes', 'note', 'Notes'], ['water', 'droplet', 'Water'],
    ['reminders', 'bell', 'Reminders'], ['weather', 'cloud-sun', 'Weather'], ['calc', 'calc', 'Calculator'], ['music', 'music', 'Music'],
    ['settings', 'settings', 'Settings']
  ];
  const enabled = () => MG.settings.dock !== false;
  const typing = () => { const a = document.activeElement; return !!(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)); };

  function screenLandscape() {
    const t = screen.orientation && screen.orientation.type;
    if (t) return t.startsWith('landscape');
    return matchMedia('(orientation: landscape)').matches;
  }
  function wanted() {
    if (!enabled() || dismissed) return false;
    if (screenLandscape()) return !typing();   // a keyboard can make the page "wide": ignore while typing
    return tilt !== 0;
  }

  // ---------- build ----------
  function build() {
    el = document.createElement('div');
    el.className = 'dock';
    el.innerHTML = `
      <div class="dk-bg"><b></b><b></b></div>
      <div class="dk-in" id="dkIn">
        <section class="dk-clock">
          <div class="dk-time" id="dkTime"></div>
          <div class="dk-sec"><i id="dkSecBar"></i></div>
          <div class="dk-date" id="dkDate"></div>
          <div class="dk-meta"><span id="dkWx"></span><span id="dkBat"></span></div>
        </section>
        <section class="dk-quick">
          <h3 id="dkQTitle">Quick access</h3>
          <div class="dk-grid" id="dkGrid"></div>
        </section>
        <section class="dk-music" id="dkMusic">
          <div class="dk-art" id="dkArt"></div>
          <div class="dk-np">
            <b id="dkTitle"></b>
            <small id="dkSub"></small>
          </div>
          <div class="dk-bar" id="dkBarWrap"><i id="dkBar"></i></div>
          <div class="dk-ctl">
            <button class="dk-b" data-dk="prev" aria-label="Previous">${MG.ic('prev')}</button>
            <button class="dk-b dk-play" data-dk="play" aria-label="Play or pause" id="dkPlay">${MG.ic('play')}</button>
            <button class="dk-b" data-dk="next" aria-label="Next">${MG.ic('next')}</button>
          </div>
          <button class="dk-vol" data-vol="dial" id="dkVolBtn">${MG.ic('volup')}<span id="dkVolTxt">Volume</span></button>
        </section>
      </div>
      <button class="dk-x" data-dk="close" aria-label="Leave dock mode">${MG.ic('x')}</button>`;
    el.addEventListener('click', onClick);
    document.body.append(el);
  }

  function onClick(e) {
    const b = e.target.closest('[data-dk]');
    if (b) {
      e.stopPropagation();
      const a = b.dataset.dk;
      MG.vibrate(10);
      if (a === 'close') { dismissed = true; hide(); MG.toast('Dock mode closed. Turn the phone upright and sideways again to bring it back.'); return; }
      if (a === 'prev' || a === 'next' || a === 'play') {
        b.classList.remove('hit'); void b.offsetWidth; b.classList.add('hit');
        if (MG.music && MG.music.control) MG.music.control(a);
        setTimeout(paintMusic, 300); setTimeout(paintMusic, 1200);
      }
      return;
    }
    const q = e.target.closest('[data-q]');
    if (!q) return;
    e.stopPropagation();
    MG.vibrate(10);
    q.classList.remove('hit'); void q.offsetWidth; q.classList.add('hit');
    const v = q.dataset.q;
    if (v === 'apps') { if (MG.laptop.openApps) MG.laptop.openApps(); return; }
    if (v.startsWith('lap:')) { MG.laptop.runShortcut(v.slice(4), null); return; }
    if (v.startsWith('go:')) { dismissed = true; hide(); MG.go(v.slice(3)); }
  }

  // ---------- paint ----------
  function paintClock() {
    const d = new Date(), h = d.getHours(), m = MG.pad(d.getMinutes());
    const str = MG.settings.h24 ? `${MG.pad(h)}:${m}` : `${h % 12 || 12}:${m}`;
    if (str !== lastClock) {
      const prev = lastClock;
      lastClock = str;
      $('#dkTime').innerHTML = [...str].map((ch, i) => ch === ':'
        ? '<span class="colon">:</span>'
        : `<span class="dg${prev && prev.length === str.length && prev[i] !== ch ? ' roll' : ''}">${ch}</span>`).join('') +
        (MG.settings.h24 ? '' : `<small>${h < 12 ? 'AM' : 'PM'}</small>`);
      $('#dkDate').textContent = d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
    }
    $('#dkSecBar').style.transform = `scaleX(${(d.getSeconds() + 1) / 60})`;
    const wx = $('#miniWeather');
    const wxText = wx ? wx.textContent.trim() : '';
    if ($('#dkWx').textContent !== wxText) $('#dkWx').textContent = wxText;
  }

  function quickItems() {
    const lap = MG.laptop && MG.laptop.paired && MG.laptop.paired();
    if (lap && MG.laptop.shortcuts) {
      const list = MG.laptop.shortcuts().slice(0, 8).map(b => ({ key: 'lap:' + b.id, icon: MG.laptop.shortcutIcon(b), label: b.label }));
      list.push({ key: 'apps', icon: MG.ic('grid'), label: 'All apps' });
      return { title: 'Laptop quick access', list };
    }
    return { title: 'Quick access', list: PHONE_TOOLS.map(([v, ic, label]) => ({ key: 'go:' + v, icon: MG.ic(ic), label })) };
  }
  let lastQuick = '';
  function paintQuick() {
    const { title, list } = quickItems();
    const html = list.map((it, i) => `<button class="dk-q" data-q="${esc(it.key)}" style="--i:${i}"><span class="dk-qi">${it.icon}</span><span class="dk-ql">${esc(it.label)}</span></button>`).join('');
    if (html === lastQuick) return;
    lastQuick = html;
    $('#dkQTitle').textContent = title;
    $('#dkGrid').innerHTML = html;
  }

  function paintMusic() {
    if (!el) return;
    const s = MG.music && MG.music.dockState ? MG.music.dockState() : null;
    const box = $('#dkMusic');
    box.classList.toggle('idle', !s);
    box.classList.toggle('playing', !!(s && s.playing));
    const key = s ? `${s.title}|${s.art || ''}` : '';
    if (key !== lastNpKey) {
      lastNpKey = key;
      $('#dkTitle').innerHTML = s ? `<span class="dk-eq"><i></i><i></i><i></i></span>${esc(s.title)}` : 'Nothing playing';
      $('#dkSub').textContent = s ? (s.sub || '') : (MG.laptop && MG.laptop.paired() ? 'Play something on the laptop or phone' : 'Play a song from Music');
      const art = $('#dkArt');
      art.style.backgroundImage = s && s.art ? `url("${String(s.art).replace(/"/g, '%22')}")` : '';
      art.innerHTML = s && s.art ? '' : MG.ic('music');
      el.style.setProperty('--dk-art', s && s.art ? `url("${String(s.art).replace(/"/g, '%22')}")` : 'none');
      art.classList.remove('swap'); void art.offsetWidth; art.classList.add('swap');
    }
    const pk = s && s.playing ? 'pause' : 'play';
    const pb = $('#dkPlay');
    if (pb.dataset.k !== pk) { pb.dataset.k = pk; pb.innerHTML = MG.ic(pk); }
    $$('[data-dk="prev"],[data-dk="next"]').forEach(b => { b.disabled = !!(s && !s.canSkip); });
    const p = s && s.pos ? s.pos() : null;
    const has = s && s.dur > 0 && p != null;
    $('#dkBarWrap').classList.toggle('off', !has);
    if (has) $('#dkBar').style.transform = `scaleX(${Math.min(1, p / s.dur)})`;
    const lapMode = s ? s.mode === 'laptop' : !!(MG.laptop && MG.laptop.paired());
    $('#dkVolBtn').hidden = !lapMode || tilt !== 0;   // the volume sheet can't turn with a sensor-rotated dock
    const lv = $('#lnVol') ? $('#lnVol').textContent : '';
    $('#dkVolTxt').textContent = lv ? `Volume ${lv}` : 'Volume';
  }
  const $$ = s => [...el.querySelectorAll(s)];

  function paintBattery() {
    if (!navigator.getBattery) return;
    navigator.getBattery().then(b => {
      if (!el) return;
      const pct = Math.round(b.level * 100);
      $('#dkBat').innerHTML = `${MG.ic(b.charging ? 'charging' : 'battery')}${pct}%`;
    }).catch(() => {});
  }

  function shift() {   // slow pixel shift against burn-in
    if (!el || !MG.settings.burnShift) return;
    const r = n => Math.round((Math.random() * 2 - 1) * n);
    $('#dkIn').style.translate = `${r(8)}px ${r(6)}px`;
  }

  function place() {
    if (!el) return;
    el.classList.toggle('rot-cw', tilt > 0 && !screenLandscape());
    el.classList.toggle('rot-ccw', tilt < 0 && !screenLandscape());
  }

  // ---------- show / hide ----------
  function show() {
    if (el) { place(); return; }
    if (MG.saver) MG.saver.hide();
    build();
    lastClock = ''; lastNpKey = null; lastQuick = '';
    place();
    paintClock(); paintQuick(); paintMusic(); paintBattery();
    requestAnimationFrame(() => requestAnimationFrame(() => el && el.classList.add('on')));
    timer = setInterval(() => { paintClock(); paintMusic(); }, 1000);
    shiftTimer = setInterval(() => { shift(); paintBattery(); paintQuick(); }, 120e3);
    document.body.classList.add('docked');
    if (MG.laptop && MG.laptop.refreshMedia) MG.laptop.refreshMedia();
    MG.emit('dock', true);
  }
  function hide() {
    if (!el) return;
    clearInterval(timer); clearInterval(shiftTimer);
    const old = el;
    el = null;
    old.classList.remove('on');
    setTimeout(() => old.remove(), 380);
    document.body.classList.remove('docked');
    MG.emit('dock', false);
  }
  function update() {
    if (!screenLandscape() && tilt === 0) dismissed = false;   // upright again: next turn brings it back
    if (wanted()) show(); else hide();
  }

  // ---------- tilt sensor (only used when the screen itself did not rotate) ----------
  let tiltCand = 0, tiltSince = 0;
  function onMotion(e) {
    const g = e.accelerationIncludingGravity;
    if (!g || g.x == null) return;
    if (screenLandscape()) { if (tilt) { tilt = 0; update(); } return; }
    const ax = Math.abs(g.x), ay = Math.abs(g.y), az = Math.abs(g.z || 0);
    const angle = Math.atan2(ax, ay) * 180 / Math.PI;       // 0 = upright, 90 = on its side
    let cand = tilt;
    if (az > 7.5) cand = 0;                                  // lying flat on the desk
    else if (angle > 58) cand = g.x > 0 ? 1 : -1;
    else if (angle < 32) cand = 0;
    if (cand !== tiltCand) { tiltCand = cand; tiltSince = Date.now(); return; }
    if (cand !== tilt && Date.now() - tiltSince > 700) { tilt = cand; update(); }
  }

  // keep the browser's rotation in step with the setting (works in the installed full-screen app)
  function applyLock() {
    if (!screen.orientation || !screen.orientation.lock) return;
    const fs = document.fullscreenElement || matchMedia('(display-mode: fullscreen)').matches;
    if (!fs) return;
    screen.orientation.lock(enabled() ? 'any' : 'portrait').catch(() => {});
  }

  MG.dock = { on: () => !!el, show: () => { dismissed = false; show(); }, hide, applyLock };

  MG.on('start', () => {
    if (screen.orientation) screen.orientation.addEventListener('change', () => setTimeout(update, 60));
    matchMedia('(orientation: landscape)').addEventListener('change', () => setTimeout(update, 60));
    window.addEventListener('resize', () => { clearTimeout(update.t); update.t = setTimeout(update, 150); });
    document.addEventListener('focusout', () => setTimeout(update, 300));
    if (window.DeviceMotionEvent && window.isSecureContext) window.addEventListener('devicemotion', onMotion);
    document.addEventListener('fullscreenchange', applyLock);
    MG.on('settings', () => { applyLock(); update(); });
    MG.on('appicons', () => { if (el) paintQuick(); });
    applyLock();
    const btn = $('#dockNow');
    if (btn) btn.addEventListener('click', e => { e.stopPropagation(); MG.toast('Turn the phone sideways to open Dock mode. Make sure Auto-rotate is on in the phone\'s quick settings.', null, null, 6000); });
    setTimeout(update, 400);
  });
})();
