/* Screensaver: a calm full-screen clock after a few idle minutes.
   Shows what's playing (with cover art) and drifts slowly to avoid burn-in. Tap to wake. */
(() => {
  const { $ } = MG;
  let last = Date.now(), el = null, drift = null, refresh = null, lastClock = '', handAngles = null;
  const STYLES = ['aurora', 'orbit', 'pulse', 'minimal'];
  const style = () => (STYLES.includes(MG.settings.saverStyle) ? MG.settings.saverStyle : 'aurora');

  function orbitSvg() {
    let t = '';
    for (let i = 0; i < 60; i++) {
      const a = (i * 6 * Math.PI) / 180, big = i % 5 === 0, r1 = big ? 118 : 126, r2 = 134;
      t += `<line class="o-tick${big ? ' h' : ''}" x1="${(150 + r1 * Math.sin(a)).toFixed(1)}" y1="${(150 - r1 * Math.cos(a)).toFixed(1)}" x2="${(150 + r2 * Math.sin(a)).toFixed(1)}" y2="${(150 - r2 * Math.cos(a)).toFixed(1)}"/>`;
    }
    return `<svg viewBox="0 0 300 300" aria-hidden="true">
      <circle class="o-ring" cx="150" cy="150" r="146"/>
      <g class="o-sat"><circle cx="150" cy="4" r="3.6"/></g>
      <g class="o-sat two"><circle cx="150" cy="296" r="2.6"/></g>
      ${t}
      <line class="o-hand hr" id="oHr" x1="150" y1="150" x2="150" y2="84"/>
      <line class="o-hand mn" id="oMn" x1="150" y1="150" x2="150" y2="44"/>
      <line class="o-sec" id="oSec" x1="150" y1="172" x2="150" y2="26"/>
      <circle class="o-dot" cx="150" cy="150" r="4.5"/>
    </svg>`;
  }

  const activity = () => { last = Date.now(); };
  ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(ev => window.addEventListener(ev, activity, { capture: true, passive: true }));

  function build() {
    el = document.createElement('div');
    el.className = `saver st-${style()}`;
    lastClock = ''; handAngles = null;
    el.innerHTML = `
      ${style() === 'minimal' ? '' : '<div class="sv-bg"><b></b><b></b><b></b></div>'}
      <div class="sv-in" id="svIn">
        ${style() === 'orbit' ? `<div class="sv-orbit">${orbitSvg()}</div>` : ''}
        <div class="sv-clock"><span id="svTime"></span><small id="svAmpm"></small></div>
        <div class="sv-date" id="svDate"></div>
        <div class="sv-wx" id="svWx"></div>
        <div class="sv-np" id="svNp" hidden>
          <div class="sv-art" id="svArt"></div>
          <div class="sv-t"><b><span class="sv-eq"><i></i><i></i><i></i><i></i></span><span id="svTitle"></span></b><span id="svSub"></span></div>
        </div>
        <div class="sv-ly" id="svLy" hidden><p class="l0"></p><p class="l1"></p><p class="l2"></p></div>
      </div>`;
    // tap anywhere wakes; the tap never reaches the page underneath
    el.addEventListener('click', e => { e.stopPropagation(); e.preventDefault(); hide(); });
    document.body.append(el);
  }

  function paint() {
    if (!el) return;
    const d = new Date(), h = d.getHours(), m = MG.pad(d.getMinutes());
    paintClock(MG.settings.h24 ? `${MG.pad(h)}:${m}` : `${h % 12 || 12}:${m}`);
    paintHands(d);
    $('#svAmpm').textContent = MG.settings.h24 ? '' : (h < 12 ? 'AM' : 'PM');
    $('#svDate').textContent = d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
    const wx = $('#miniWeather');
    $('#svWx').innerHTML = wx ? wx.innerHTML : '';
    const np = MG.music && MG.music.nowPlaying && MG.music.nowPlaying();
    $('#svNp').hidden = !np;
    if (np) {
      $('#svTitle').textContent = np.title || '';
      $('#svSub').textContent = np.sub || '';
      const art = $('#svArt');
      art.style.backgroundImage = np.art ? `url("${String(np.art).replace(/"/g, '%22')}")` : '';
      art.innerHTML = np.art ? '' : MG.ic('music');
      art.classList.toggle('playing', !!np.playing);
      $('#svNp').classList.toggle('playing', !!np.playing);
    }
  }

  // digits that change roll in; the colon breathes
  function paintClock(str) {
    if (str === lastClock) return;
    const prev = lastClock;
    lastClock = str;
    $('#svTime').innerHTML = [...str].map((ch, i) => ch === ':'
      ? '<span class="colon">:</span>'
      : `<span class="dg${prev && prev.length === str.length && prev[i] !== ch ? ' roll' : ''}">${ch}</span>`).join('');
  }

  // Orbit: hour and minute hands; the second hand sweeps on its own (CSS), started in sync
  function paintHands(d) {
    if (style() !== 'orbit' || !$('#oHr')) return;
    const s = d.getSeconds() + d.getMilliseconds() / 1000, m = d.getMinutes() + s / 60, h = (d.getHours() % 12) + m / 60;
    let hr = h * 30, mn = m * 6;
    if (handAngles) { // never spin backwards at the top of the hour
      while (mn < handAngles[1] - 180) mn += 360;
      while (hr < handAngles[0] - 180) hr += 360;
    } else {
      const sec = $('#oSec');
      sec.style.animationDelay = `-${s.toFixed(2)}s`;
    }
    handAngles = [hr, mn];
    $('#oHr').style.transform = `rotate(${hr}deg)`;
    $('#oMn').style.transform = `rotate(${mn}deg)`;
  }

  // ---------- lyrics ----------
  let lyKey = '', ly = null, lyTimer = null, lastIdx = -2;
  async function loadLyrics(np) {
    const key = np ? `${np.title}|${np.artist}` : '';
    if (key === lyKey) return;
    lyKey = key; ly = null; lastIdx = -2;
    showLines(null);
    if (!np || !MG.settings.saverLyrics || !MG.lyrics) return;
    const res = await MG.lyrics.get(np.title, np.artist, np.dur);
    if (lyKey !== key) return; // track changed meanwhile
    ly = res && (res.synced.length || res.plain.length) ? res : null;
  }
  function showLines(lines) {
    if (!el) return;
    const box = $('#svLy');
    box.hidden = !lines;
    el.classList.toggle('has-ly', !!lines);
    if (!lines) return;
    box.children[0].textContent = lines[0] || '';
    box.children[1].textContent = lines[1] || '';
    box.children[2].textContent = lines[2] || '';
  }
  function tickLyrics() {
    if (!el) return;
    const np = MG.music && MG.music.nowPlaying && MG.music.nowPlaying();
    loadLyrics(np);
    if (!np || !ly) { showLines(null); return; }
    const pos = np.pos ? np.pos() : null;
    let idx, arr;
    if (ly.synced.length && pos != null) {
      arr = ly.synced.map(x => x[1]);
      idx = -1;
      for (let i = 0; i < ly.synced.length; i++) { if (ly.synced[i][0] <= pos + 0.3) idx = i; else break; }
    } else if (ly.plain.length && pos != null && np.dur > 0) {
      arr = ly.plain; // no timing: follow the song roughly
      idx = Math.min(arr.length - 1, Math.floor((pos / np.dur) * arr.length));
    } else if (ly.plain.length) {
      arr = ly.plain; idx = Math.floor(Date.now() / 6000) % arr.length; // unknown position: slow scroll
    } else { showLines(null); return; }
    if (idx === lastIdx) return;
    lastIdx = idx;
    const line = i => (i >= 0 && i < arr.length ? arr[i] || '♪' : '');
    showLines([line(idx - 1), idx < 0 ? '♪' : line(idx), line(idx + 1)]);
    const cur = $('#svLy').children[1];
    [...$('#svLy').children].forEach(p => { p.classList.remove('in'); });
    cur.classList.remove('in'); void cur.offsetWidth; cur.classList.add('in');
  }

  function move() {
    if (!el) return;
    const x = Math.round((Math.random() - 0.5) * 48), y = Math.round((Math.random() - 0.5) * 120);
    $('#svIn').style.transform = `translate(${x}px, ${y}px)`;
  }

  function show() {
    if (el) return;
    build();
    paint();
    move();
    requestAnimationFrame(() => el && el.classList.add('on'));
    refresh = setInterval(paint, 2000);
    lyKey = ''; lastIdx = -2;
    clearInterval(lyTimer);
    lyTimer = setInterval(tickLyrics, 250);
    tickLyrics();
    drift = setInterval(move, 60e3);
    MG.emit('saver', true);
  }

  function hide() {
    if (!el) return;
    clearInterval(refresh); clearInterval(drift); clearInterval(lyTimer);
    const old = el;
    el = null;
    old.classList.remove('on');
    setTimeout(() => old.remove(), 300);
    last = Date.now();
    MG.emit('saver', false);
  }

  function busy() {
    const a = document.activeElement;
    if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return true; // typing
    if (document.querySelector('dialog[open]')) return true;
    if (MG.current() === 'camera') return true;
    if (MG.dock && MG.dock.on()) return true;   // the dock is its own clock
    if (document.querySelector('#recBtn.on') || !$('#remAlert').hidden) return true;
    return document.visibilityState !== 'visible';
  }

  setInterval(() => {
    if (el || !MG.settings.saver || busy()) return;
    if (Date.now() - last >= (Number(MG.settings.saverMin) || 2) * 60e3) show();
  }, 5000);

  MG.saver = { show, hide };

  MG.on('start', () => {
    // manual start; delay so the same tap doesn't immediately close it
    const start = e => { e.stopPropagation(); setTimeout(show, 150); };
    $('#saverBtn') && $('#saverBtn').addEventListener('click', start);
    $('#saverNow') && $('#saverNow').addEventListener('click', start);
    const seg = $('#saverStyle');
    if (seg) {
      const mark = () => [...seg.children].forEach(b => b.classList.toggle('on', b.dataset.v === style()));
      mark();
      seg.addEventListener('click', e => {
        const b = e.target.closest('[data-v]');
        if (!b) return;
        MG.settings.saverStyle = b.dataset.v;
        MG.saveSettings();
        mark();
        MG.toast(`Screensaver style: ${b.textContent}`, 'Preview', () => setTimeout(show, 150));
      });
    }
    const sel = $('#saverMin');
    if (sel) {
      sel.value = String(MG.settings.saverMin || 2);
      sel.addEventListener('change', () => { MG.settings.saverMin = Number(sel.value); MG.saveSettings(); });
    }
  });
})();
