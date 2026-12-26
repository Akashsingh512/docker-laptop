/* Dock mode: turn the phone sideways and it becomes a desk dock —
   a big clock on the left, quick-access apps in the middle, music controls on the right.
   Uses the screen rotation; if the phone's auto-rotate is off it also reads the tilt sensor
   (where the browser allows it) and turns the whole page itself. Swipe right to use the main app
   sideways; the Dock button (or a minute and a half without touching) brings the dock back.
   Rotate back to portrait to leave. */
(() => {
  const { $, esc } = MG;
  let el = null, timer = null, shiftTimer = null, batTimer = null, dismissed = false, tilt = 0, lastClock = '', lastNpKey = '', lastTouch = Date.now();
  const PHONE_TOOLS = [
    ['todo', 'todo', 'To-do'], ['notes', 'note', 'Notes'], ['reminders', 'bell', 'Reminders'],
    ['pet', 'pet', 'Pet'], ['calc', 'calc', 'Calculator'], ['settings', 'settings', 'Settings']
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
          <div class="dk-top"><div class="dk-stat"><span id="dkBat"></span><i class="dk-sep"></i><span id="dkLapBat"></span></div>
            <button class="dk-x" data-dk="close" aria-label="Open the main app">${MG.ic('x')}</button></div>
          <div class="dk-clockrow">
            <div class="dk-time" id="dkTime"></div>
            <div class="dk-side"><span id="dkWx"></span><b id="dkAmPm"></b></div>
          </div>
          <div class="dk-sec"><i id="dkSecBar"></i><b id="dkSecHead"></b></div>
          <div class="dk-date" id="dkDate"></div>
          <div class="dk-ai" id="dkAi" hidden></div>
          <div class="dk-wins" id="dkWins" hidden></div>
        </section>
        <section class="dk-music" id="dkMusic">
          <button class="dk-dots" id="dkDots" type="button" aria-label="Switch between the song and Quick create"><i></i><i></i></button>
          <div class="dk-create" id="dkCreate"></div>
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
          <div class="dk-pills" id="dkPills">
            <button class="dk-vol" data-vol="dial" id="dkVolBtn" aria-label="Laptop volume">${MG.ic('volup')}<span id="dkVolTxt">Volume</span></button>
            <button class="dk-vol dk-bri" data-vol="bright" id="dkBriBtn" aria-label="Laptop brightness">${MG.ic('sun')}<span id="dkBriTxt">Light</span></button>
            <button class="dk-vol dk-qs" data-qs-open aria-label="Laptop quick settings">${MG.ic('toggles')}<span>Quick</span></button>
          </div>
        </section>
        <section class="dk-quick">
          <div class="dk-chips" id="dkChips" hidden></div>
          <h3 id="dkQTitle">Quick access</h3>
          <div class="dk-grid" id="dkGrid"></div>
        </section>
      </div>
      <div class="dk-hint" id="dkHint">Swipe right for the main app ${MG.ic('chev-right')}</div>
      <button class="dk-ncard" id="dkNCard" type="button" data-ev="ncard" hidden></button>
      <div class="dk-nsheet" id="dkNSheet" hidden></div>`;
    el.addEventListener('click', onClick);
    initSwipe(el);
    initPager(el.querySelector('.dk-quick'));
    document.body.append(el);
    initCardSwipe($('#dkMusic'));
    // long-press the clock: pick the dock's colour
    {
      const row = $('#dkTime').parentElement;
      let lp = null;
      const stop = () => { clearTimeout(lp && lp.t); lp = null; };
      row.addEventListener('pointerdown', e => { lp = { x: e.clientX, y: e.clientY, t: setTimeout(() => { lp = null; MG.vibrate(15); dockColours(); }, 550) }; });
      row.addEventListener('pointermove', e => { if (lp && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 10) stop(); });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(t => row.addEventListener(t, stop));
      row.addEventListener('contextmenu', e => e.preventDefault());
    }
    if (MG.create) { $('#dkCreate').innerHTML = MG.create.panel(); MG.create.paint(); }
  }

  // ---------- laptop window switcher: a strip of live previews under the clock ----------
  // Tap a window to bring it up (minimized ones are restored); tap the one in front to minimize it.
  const thumbs = new Map();   // window id -> <img> of its latest preview, already decoded
  const winEls = new Map();   // window id -> its button; changed in place, never rebuilt, so nothing blinks
  let lastFront = 0, thumbBusy = false, thumbAt = 0;
  function winButton(id) {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.win = id;
    b.innerHTML = '<span class="dk-wv"></span><span class="dk-wl"></span>';
    winEls.set(id, b);
    return b;
  }
  function winIcon(w) {
    const t = document.createElement('span');
    t.innerHTML = w.img ? `<img src="${w.img}" alt="">` : MG.ic(w.icon);
    return t.firstElementChild;
  }
  function paintWins() {
    if (!el) return;
    const box = $('#dkWins');
    const list = MG.laptop && MG.laptop.paired() && MG.appctx ? MG.appctx.winList() : [];
    const callWin = ev.call && ev.call.win;
    const live = new Set(list.map(w => w.id));
    for (const [id, b] of winEls) if (!live.has(id)) { b.remove(); winEls.delete(id); }
    list.forEach((w, i) => {
      const b = winEls.get(w.id) || winButton(w.id);
      if (box.children[i] !== b) box.insertBefore(b, box.children[i] || null);
      const cls = `dk-win${w.min ? ' min' : ''}${w.front ? ' front' : ''}${w.ai ? ' ai-' + w.ai : ''}${w.id === callWin ? ' oncall' : ''}`;
      if (b._cls !== cls) { b._cls = cls; b.className = cls; }
      const [view, label] = b.children;
      if (label.textContent !== w.label) label.textContent = w.label;
      const ik = w.img || w.icon, th = thumbs.get(w.id) || null;
      if (b._ik !== ik || b._th !== th) {
        if (b._ik !== ik) { b._ik = ik; b._ico = winIcon(w); }
        b._th = th;
        if (w.img) b._ico.className = th ? 'dk-wbadge' : 'dk-wapp';
        view.replaceChildren(...(th ? (w.img ? [th, b._ico] : [th]) : [b._ico]));
      }
    });
    box.hidden = !list.length;
    box.classList.toggle('many', list.length > 3);
    const fw = list.find(w => w.front);
    if (fw && fw.id !== lastFront) {      // another window came to the front: bring its preview into view
      lastFront = fw.id;
      const t = winEls.get(fw.id);
      box.scrollLeft = t.offsetLeft - box.firstElementChild.offsetLeft - (box.clientWidth - t.offsetWidth) / 2;
    }
    paintLights(list);
  }

  // ---------- lights under the date: on call (red), AI needs you (amber), AI done (green),
  // finished downloads and laptop notifications ----------
  let ev = { downloads: [], notifs: [], call: null }, evSeen = null, callView = false, callWas = false, leaveArm = 0, cardTimer = null;
  const dlGone = new Set();
  const notifsOn = () => MG.settings.lapNotifs !== false;
  const CALL_NAME = { meet: 'Meet', zoom: 'Zoom', teams: 'Teams', other: 'a call' };
  const CALL_KEYS = {   // the meeting app's own shortcuts (sent to the call window)
    meet: { cam: 'ctrl+e', hand: 'meet', leave: 'meet' },   // 'meet': the laptop presses Meet's own button
    zoom: { cam: 'alt+v', hand: 'alt+y', leave: 'alt+q' },
    teams: { cam: 'ctrl+shift+o', hand: 'ctrl+shift+k', leave: 'ctrl+shift+h' }
  };
  function dockColours() {
    let sh = document.getElementById('dkDSheet');
    if (!sh) {
      sh = document.createElement('div');
      sh.id = 'dkDSheet';
      sh.className = 'vol-sheet dk-dsheet';
      sh.innerHTML = `<div class="vs-panel" role="dialog" aria-label="Dock colour"><div class="vs-head"><b>Dock colour</b><button class="icon-btn" data-dsx aria-label="Close">${MG.ic('x')}</button></div><div class="dthemes" data-dock-grid></div></div>`;
      document.body.append(sh);
      sh.addEventListener('click', e => {
        if (e.target === sh || e.target.closest('[data-dsx]')) { sh.classList.remove('open'); setTimeout(() => { if (!sh.classList.contains('open')) sh.hidden = true; }, 300); }
      });
    }
    MG.renderDockThemes();
    sh.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => sh.classList.add('open')));
  }
  const nRead = () => MG.store.get('lapNotifRead', 0);
  // a scrolling row fades only on the side that has more to scroll (so nothing looks cut off)
  function fade(sc) {
    if (!sc) return;
    if (!sc.dataset.fade) { sc.dataset.fade = 1; sc.addEventListener('scroll', () => fade(sc), { passive: true }); }
    requestAnimationFrame(() => {
      const max = sc.scrollWidth - sc.clientWidth;
      sc.classList.toggle('fl', max > 2 && sc.scrollLeft > 2);
      sc.classList.toggle('fr', max > 2 && sc.scrollLeft < max - 2);
    });
  }
  function paintLights(list) {
    if (!el) return;
    list = list || (MG.laptop && MG.laptop.paired() && MG.appctx ? MG.appctx.winList() : []);
    const parts = [];
    const ns = notifsOn() ? ev.notifs : [];
    if (ns.length) {   // first, so it never scrolls out of sight
      const unread = ns.filter(n => n.id > nRead()).length;
      parts.push(`<button class="dk-lt bell${unread ? ' new' : ''}" data-ev="bell" type="button" aria-label="Laptop notifications">${MG.ic('bell')}${unread ? `<b>${unread}</b>` : ''}</button>`);
    }
    if (ev.call) parts.push(`<button class="dk-lt call" data-ev="call" type="button"><i></i>On call · ${esc(CALL_NAME[ev.call.kind] || 'a call')}</button>`);
    for (const w of list.filter(x => x.ai === 'wait')) parts.push(`<button class="dk-lt wait" data-win="${w.id}" type="button"><i></i>${esc(w.label)} needs you</button>`);
    for (const w of list.filter(x => x.ai === 'done')) parts.push(`<button class="dk-lt dk-aidone" data-win="${w.id}" type="button"><i></i>${esc(w.label)} done</button>`);
    for (const d of ev.downloads.filter(x => !dlGone.has(x.id)).slice(-2).reverse()) {
      parts.push(`<span class="dk-lt dl"><button data-ev="dl:open:${d.id}" type="button">${MG.ic('check')}<span>${esc(d.name)}</span></button><button class="dk-ltx" data-ev="dl:x:${d.id}" type="button" aria-label="Dismiss">${MG.ic('x')}</button></span>`);
    }
    const ai = $('#dkAi'), ah = parts.join('');
    ai.hidden = !parts.length;
    if (ai.dataset.k !== ah) { ai.dataset.k = ah; ai.innerHTML = ah; fade(ai); }
  }
  // the app window for a notification (WhatsApp, Teams, ...) if it is open on the laptop
  function notifWin(n) {
    const ws = MG.laptop && MG.laptop.windows ? MG.laptop.windows() : [];
    const key = String(n.key || '').toLowerCase();
    return key ? ws.find(w => String(w.exe || '').toLowerCase().includes(key)) : null;
  }
  function notifIcon(n) {
    const w = notifWin(n);
    const it = w && MG.appctx && MG.appctx.winList().find(x => x.id === w.id);
    return it && it.img ? `<img src="${it.img}" alt="">` : `<span class="dk-nl">${esc((n.app || '?').slice(0, 1))}</span>`;
  }
  const ago = t => { const m = Math.round((Date.now() - t) / 60e3); return m < 1 ? 'now' : m < 60 ? `${m} min` : `${Math.round(m / 60)} h`; };
  function openNotif(n) {
    const w = n && notifWin(n);
    if (w) MG.appctx.switchTo(w.id);
    else if (n) MG.toast(`${n.app} isn't open in a window on the laptop`, null, null, 2500);
  }
  function showCard(n) {
    if (!el) return;
    const c = $('#dkNCard');
    c.dataset.id = n.id;
    c.innerHTML = `${notifIcon(n)}<span class="dk-nt"><small>${esc(n.app)}${n.site ? ' · ' + esc(n.site) : ''}</small><b>${esc(n.title)}</b>${n.body ? `<span>${esc(n.body)}</span>` : ''}</span>`;
    c.hidden = false;
    c.classList.remove('in'); void c.offsetWidth; c.classList.add('in');
    clearTimeout(cardTimer);
    cardTimer = setTimeout(() => { c.classList.remove('in'); setTimeout(() => { if (!c.classList.contains('in')) c.hidden = true; }, 350); }, 7000);
  }
  function openSheet() {
    const sh = $('#dkNSheet');
    const ns = [...ev.notifs].reverse();
    sh.innerHTML = `<div class="dk-nbox"><div class="dk-nhead"><b>Laptop notifications</b><button class="dk-ltx" data-ev="nclose" type="button" aria-label="Close">${MG.ic('x')}</button></div>
      <div class="dk-nlist">${ns.length ? ns.map(n => `<button class="dk-nitem" data-nt="${n.id}" type="button">${notifIcon(n)}<span class="dk-nt"><small>${esc(n.app)} · ${ago(n.t)}</small><b>${esc(n.title)}</b>${n.body ? `<span>${esc(n.body)}</span>` : ''}</span></button>`).join('') : '<p class="mut">Nothing in the last hour</p>'}</div></div>`;
    sh.hidden = false;
    if (ns.length) MG.store.set('lapNotifRead', Math.max(nRead(), ...ns.map(n => n.id)));
    paintLights();
  }
  function dlAct(op, id, btn) {
    if (op === 'x') { dlGone.add(id); paintLights(); MG.laptop.send({ type: 'download', op: 'dismiss', id }, null, true); return; }
    MG.laptop.send({ type: 'download', op: 'open', id }, btn, true).then(r => {
      if (!r) return;
      MG.toast(r.msg && r.msg !== 'ok' ? r.msg : 'Opened on the laptop', null, null, 2500);
      dlGone.add(id); paintLights();
    });
  }
  function callAct(a, btn) {
    const c = ev.call;
    if (!c) return;
    const again = () => [700, 1800].forEach(ms => setTimeout(() => MG.laptop.refreshMedia && MG.laptop.refreshMedia(), ms));
    if (a === 'mic') {   // the laptop's microphone itself: works for any meeting app, no window comes up
      const mute = !c.micMuted;
      c.micMuted = mute; paintQuick();
      MG.laptop.send({ type: 'qs', name: 'mic', on: mute }, btn, true).then(r => {
        if (!r) { c.micMuted = !mute; paintQuick(); return; }
        MG.toast(mute ? 'Laptop mic muted' : 'Laptop mic is on', null, null, 1500);
        again();
      });
      return;
    }
    if (a === 'show') { if (c.win) MG.laptop.spec('window:focus', btn, { target: c.win }); return; }
    const k = (CALL_KEYS[c.kind] || {})[a];
    if (!k) return;
    if (a === 'leave' && Date.now() - leaveArm > 3500) {   // leaving takes a second tap
      leaveArm = Date.now(); paintQuick(); setTimeout(paintQuick, 3600); return;
    }
    if (a === 'leave') leaveArm = 0;
    const go = k === 'meet' ? { type: 'meet', op: a } : { type: 'combo', keys: k };
    MG.laptop.send({ ...go, ...(c.win ? { target: c.win } : {}) }, btn, true).then(r => {
      if (r && k === 'meet' && r.msg) MG.toast(r.msg, null, null, 1800);
      if (r && a === 'leave' && c.kind === 'zoom') MG.toast('Zoom asks you to confirm on the laptop', null, null, 3000);
      again();
    });
    if (a === 'leave') paintQuick();
  }
  function callPage() {
    const c = ev.call, keys = CALL_KEYS[c.kind];
    const list = [{ key: 'call:mic', icon: MG.ic(c.micMuted ? 'mic-off' : 'mic'), label: c.micMuted ? 'Unmute' : 'Mute mic', cls: c.micMuted ? 'rec' : '' }];
    if (keys) {
      list.push({ key: 'call:cam', icon: MG.ic(c.cam ? 'video-off' : 'video'), label: c.cam ? 'Camera off' : 'Camera on' });
      list.push({ key: 'call:hand', icon: MG.ic('hand'), label: 'Raise hand' });
    }
    if (c.win) list.push({ key: 'call:show', icon: MG.ic('monitor'), label: 'Show call' });
    if (keys) list.push({ key: 'call:leave', icon: MG.ic('call-end'), label: Date.now() - leaveArm < 3500 ? 'Tap again' : 'Leave call', cls: 'rec leave' });
    return { title: `On call · ${CALL_NAME[c.kind] || 'a call'}`, list };
  }

  MG.on('lapevents', e => {
    const first = !evSeen;
    if (first) evSeen = { dl: new Set(), nt: new Set() };
    ev = e;
    if (!first) {
      for (const d of e.downloads) {
        if (evSeen.dl.has(d.id)) continue;
        if (!el) MG.toast(`Downloaded ${d.name}`, 'Open', () => dlAct('open', d.id), 7000);
      }
      const fresh = e.notifs.filter(n => !evSeen.nt.has(n.id));
      if (fresh.length && notifsOn()) showCard(fresh[fresh.length - 1]);
    }
    e.downloads.forEach(d => evSeen.dl.add(d.id));
    e.notifs.forEach(n => evSeen.nt.add(n.id));
    if (e.call && !callWas) callView = true;     // a call started: its buttons come up on the dock
    if (!e.call) { callView = false; leaveArm = 0; }
    callWas = !!e.call;
    if (el) { paintLights(); paintQuick(); paintWins(); }
  });
  async function loadThumbs(force) {
    if (!el || thumbBusy || document.visibilityState !== 'visible' || !MG.laptop || !MG.laptop.paired()) return;
    if (!force && Date.now() - thumbAt < 5000) return;
    thumbBusy = true; thumbAt = Date.now();
    const list = MG.appctx.winList();
    for (const w of list) {   // one at a time: light on the laptop and the Wi-Fi
      if (!el) break;
      if (w.min && thumbs.has(w.id)) continue;   // a minimized window's picture can't change
      try {
        const b = await MG.laptop.blob(`/api/winthumb?id=${w.id}`, 6000);
        const im = new Image(), old = thumbs.get(w.id);
        im.className = 'dk-wth'; im.alt = ''; im.src = URL.createObjectURL(b);
        try { await im.decode(); } catch (e) { URL.revokeObjectURL(im.src); continue; }   // swapped in only once it can be drawn
        thumbs.set(w.id, im);
        paintWins();
        if (old) URL.revokeObjectURL(old.src);
      } catch (e) { /* no preview: the app icon stays */ }
    }
    const live = new Set(list.map(w => w.id));
    if (list.length) for (const [id, im] of thumbs) if (!live.has(id)) { URL.revokeObjectURL(im.src); thumbs.delete(id); }
    thumbBusy = false;
  }

  function onClick(e) {
    const sh = $('#dkNSheet');
    if (!sh.hidden && !e.target.closest('.dk-nbox')) { e.stopPropagation(); sh.hidden = true; return; }
    const evb = e.target.closest('[data-ev]');
    if (evb) {
      e.stopPropagation();
      MG.vibrate(8);
      const [k, op, id] = evb.dataset.ev.split(':');
      if (k === 'dl') dlAct(op, +id, evb);
      else if (k === 'call') { callView = true; paintQuick(); }
      else if (k === 'bell') openSheet();
      else if (k === 'nclose') sh.hidden = true;
      else if (k === 'ncard') { evb.classList.remove('in'); evb.hidden = true; openNotif(ev.notifs.find(n => n.id === +evb.dataset.id)); }
      return;
    }
    const nt = e.target.closest('[data-nt]');
    if (nt) { e.stopPropagation(); MG.vibrate(8); sh.hidden = true; openNotif(ev.notifs.find(n => n.id === +nt.dataset.nt)); return; }
    const wb = e.target.closest('[data-win]');
    if (wb) {
      e.stopPropagation();
      MG.vibrate(10);
      wb.classList.remove('hit'); void wb.offsetWidth; wb.classList.add('hit');
      MG.appctx.switchTo(wb.dataset.win, wb);
      setTimeout(() => loadThumbs(true), 1200);
      return;
    }
    const b = e.target.closest('[data-dk]');
    if (b) {
      e.stopPropagation();
      const a = b.dataset.dk;
      MG.vibrate(10);
      if (a === 'close') { toApp(); return; }
      if (a === 'prev' || a === 'next' || a === 'play') {
        b.classList.remove('hit'); void b.offsetWidth; b.classList.add('hit');
        if (MG.music && MG.music.control) MG.music.control(a);
        setTimeout(paintMusic, 300); setTimeout(paintMusic, 1200);
      }
      return;
    }
    const pg = e.target.closest('[data-page]');
    if (pg) {
      e.stopPropagation(); MG.vibrate(8);
      if (pg.dataset.page === 'call') { callView = true; paintQuick(); return; }
      if (callView) { callView = false; paintQuick(); }
      MG.appctx.dockRun('page:' + pg.dataset.page); return;
    }
    const q = e.target.closest('[data-q]');
    if (!q) return;
    e.stopPropagation();
    MG.vibrate(10);
    q.classList.remove('hit'); void q.offsetWidth; q.classList.add('hit');
    const v = q.dataset.q;
    if (v.startsWith('call:')) { callAct(v.slice(5), q); return; }
    if (v === 'apps') { if (MG.laptop.openApps) MG.laptop.openApps(); return; }
    if (v.startsWith('ctx') || v.startsWith('win:')) { MG.appctx.dockRun(v, q); return; }
    if (v.startsWith('lap:')) { MG.laptop.runShortcut(v.slice(4), null); return; }
    if (v.startsWith('flow:')) { MG.flows.run(v.slice(5)); return; }
    if (v === 'voice') { MG.voice.open(); return; }
    if (v.startsWith('go:')) { toApp(); MG.go(v.slice(3)); }
  }

  // ---------- paint ----------
  // the time and the weather beside it must fit their card: wide fonts (another phone, a bigger
  // Display size) shrink the time a little instead of pushing the weather out
  function fitClock() {
    const row = el && el.querySelector('.dk-clockrow');
    if (!row || !row.clientWidth) return;
    let f = 1;
    row.style.setProperty('--dk-fit', '1');
    while (row.scrollWidth > row.clientWidth + 1 && f > 0.7) {
      f -= 0.04;
      row.style.setProperty('--dk-fit', f.toFixed(2));
    }
  }
  function paintClock() {
    const d = new Date(), h = d.getHours(), m = MG.pad(d.getMinutes());
    let changed = false;
    const str = MG.settings.h24 ? `${MG.pad(h)}:${m}` : `${h % 12 || 12}:${m}`;
    if (str !== lastClock) {
      const prev = lastClock;
      lastClock = str;
      $('#dkTime').classList.toggle('long', str.length > 4);   // 10:00–12:59 and the 24-hour clock need a smaller size to fit
      if (MG.clockfx) MG.clockfx.render($('#dkTime'), str, { hour: d.getMinutes() === 0 && !!prev });
      else $('#dkTime').innerHTML = [...str].map(ch => ch === ':' ? '<span class="colon">:</span>' : `<span class="dg">${ch}</span>`).join('');
      $('#dkAmPm').textContent = MG.settings.h24 ? '' : (h < 12 ? 'AM' : 'PM');
      $('#dkDate').textContent = d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
      changed = true;
    }
    const f = (d.getSeconds() + 1) / 60, head = $('#dkSecHead');
    $('#dkSecBar').style.transform = `scaleX(${f})`;
    if (head) {
      const w = head.parentElement.clientWidth;
      head.style.transition = f < 0.05 ? 'none' : '';   // jump back at the new minute instead of sliding
      head.style.transform = `translateX(${Math.round(Math.min(w - 5, Math.max(5, w * f)))}px)`;
    }
    const w = MG.weather && MG.weather.now ? MG.weather.now() : null;
    const wxHtml = w ? `${MG.ic(w.icon)}<b>${w.temp}°</b>` : '';
    if ($('#dkWx').dataset.k !== wxHtml) {
      $('#dkWx').dataset.k = wxHtml; $('#dkWx').innerHTML = wxHtml;
      $('#dkWx').title = w ? `${w.text}${w.rain != null ? ` · ${w.rain}% rain` : ''}` : '';
      changed = true;
    }
    if (changed) fitClock();
  }

  function quickItems() {
    const lap = MG.laptop && MG.laptop.paired && MG.laptop.paired();
    // pages: Shortcuts + one per app open on the laptop (appctx.js); a call adds its own page in front
    const view = lap && MG.appctx && MG.appctx.dockView();
    if (lap && ev.call && callView) return { ...callPage(), chips: view ? view.chips : [] };
    if (view && !view.shortcuts) return view;
    if (lap && MG.laptop.shortcuts) {
      const flows = MG.flows ? MG.flows.dockList().map(f => ({ key: 'flow:' + f.id, icon: MG.flows.icon(f), label: f.name })) : [];
      const voice = MG.voice ? [{ key: 'voice', icon: MG.ic('mic'), label: 'Voice type' }] : [];
      const list = [...flows, ...voice, ...MG.laptop.shortcuts().map(b => ({ key: 'lap:' + b.id, icon: MG.laptop.shortcutIcon(b), label: b.label }))].slice(0, 8);
      list.push({ key: 'apps', icon: MG.ic('grid'), label: 'All apps' });
      return { title: 'Laptop shortcuts', list, chips: view ? view.chips : null };
    }
    return { title: 'Quick access', list: PHONE_TOOLS.map(([v, ic, label]) => ({ key: 'go:' + v, icon: MG.ic(ic), label })) };
  }
  let lastQuick = '';
  let lastChips = '', slideDir = 0;
  function paintQuick() {
    const { title, list, chips } = quickItems();
    const onCall = !!(ev.call && MG.laptop && MG.laptop.paired());
    const paged = !!(chips && chips.length > 1) || onCall;
    // icon-only chips (the page title below names the app); real app icons once the laptop sends them
    const callChip = onCall ? `<button class="dk-chip call${callView ? ' on' : ''}" data-page="call" aria-label="Call controls" title="Call controls">${MG.ic('call-end')}</button>` : '';
    const ch = !paged ? '' : callChip + (chips || []).map(c => `<button class="dk-chip${c.on && !callView ? ' on' : ''}${c.front ? ' front' : ''}${c.ai === 'done' ? ' ai-done' : c.ai === 'wait' ? ' ai-wait' : ''}" data-page="${esc(String(c.id))}" aria-label="${esc(c.label)}" title="${esc(c.label)}">${c.img ? `<img src="${c.img}" alt="">` : MG.ic(c.icon)}</button>`).join('');
    if (ch !== lastChips) {
      lastChips = ch;
      const box = $('#dkChips');
      box.hidden = !paged; box.innerHTML = ch;
      // centre the picked chip by scrolling the chip row only (scrollIntoView would slide the whole dock sideways)
      const on = box.querySelector('.on');
      if (on) box.scrollTo({ left: Math.max(0, on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2), behavior: lastQuick ? 'smooth' : 'auto' });
      fade(box);
    }
    if (el.scrollLeft || el.scrollTop) { el.scrollLeft = 0; el.scrollTop = 0; }   // the dock itself never scrolls
    el.querySelector('.dk-quick').classList.toggle('paged', paged);
    const html = list.map((it, i) => `<button class="dk-q${it.cls ? ' ' + it.cls : ''}" data-q="${esc(it.key)}" style="--i:${i}"><span class="dk-qi">${it.icon}</span><span class="dk-ql">${esc(it.label).replace(/ (\S{1,2})$/, '\u00a0$1')}</span></button>`).join('');
    if (html === lastQuick) return;
    const first = !lastQuick, pageChange = !first && $('#dkQTitle').textContent !== title;
    lastQuick = html;
    $('#dkQTitle').textContent = title;
    const grid = $('#dkGrid');
    grid.innerHTML = html;
    // the pop-in plays only when the dock opens; later updates (a page change, a timer) just swap
    if (!first) grid.querySelectorAll('.dk-q').forEach(b => { b.style.opacity = 1; b.style.scale = 1; b.style.animation = 'none'; });
    if (pageChange) {   // slide the new page in from the side it came from
      grid.classList.remove('slide-l', 'slide-r'); void grid.offsetWidth;
      grid.classList.add(slideDir < 0 ? 'slide-r' : 'slide-l');
    }
    slideDir = 0;
  }
  // swipe left / right on the quick-access tiles to move between pages
  function initPager(sec) {
    let st = null;
    sec.addEventListener('pointerdown', e => { if (!e.target.closest('.dk-chips')) st = { id: e.pointerId, x: e.clientX, y: e.clientY }; });
    const end = e => {
      if (!st || e.pointerId !== st.id) return;
      const [dx, dy] = MG.toLocal(e.clientX - st.x, e.clientY - st.y);
      st = null;
      if (Math.abs(dx) < 45 || Math.abs(dx) < Math.abs(dy) * 1.4 || !MG.appctx) return;
      slideDir = dx < 0 ? 1 : -1;
      if (callView) { callView = false; paintQuick(); MG.vibrate(8); swallowClick(); return; }
      if (MG.appctx.step(slideDir)) { MG.vibrate(8); swallowClick(); }
    };
    sec.addEventListener('pointerup', end);
    sec.addEventListener('pointercancel', () => { st = null; });
  }

  // while a song plays, swipe left on its card for Quick create (swipe right, or wait, to go back)
  let qcView = false, qcTimer = 0;
  function setQc(on) {
    clearTimeout(qcTimer);
    if (on) qcTimer = setTimeout(() => setQc(false), 45e3);
    if (on === qcView) return;
    qcView = on;
    const box = $('#dkMusic');
    box.classList.remove('sw-l', 'sw-r'); void box.offsetWidth;
    box.classList.add(on ? 'sw-l' : 'sw-r');
    if (on && MG.create) MG.create.paint();
    paintMusic();
  }
  function initCardSwipe(box) {
    let st = null;
    box.addEventListener('pointerdown', e => {
      if (qcView) setQc(true);   // still using it: keep it a while longer
      st = box.classList.contains('idle') ? null : { id: e.pointerId, x: e.clientX, y: e.clientY };
    });
    box.addEventListener('pointerup', e => {
      if (!st || e.pointerId !== st.id) return;
      const [dx, dy] = MG.toLocal(e.clientX - st.x, e.clientY - st.y);
      st = null;
      if (Math.abs(dx) < 45 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
      if (dx < 0 && !qcView) { setQc(true); MG.vibrate(8); swallowClick(); }
      else if (dx > 0 && qcView) { setQc(false); MG.vibrate(8); swallowClick(); }
    });
    box.addEventListener('pointercancel', () => { st = null; });
    $('#dkDots').addEventListener('click', e => { e.stopPropagation(); setQc(!qcView); });
  }

  function paintMusic() {
    if (!el) return;
    const s = MG.music && MG.music.dockState ? MG.music.dockState() : null;
    const box = $('#dkMusic');
    if (!s && qcView) { qcView = false; clearTimeout(qcTimer); }
    box.classList.toggle('idle', !s);
    box.classList.toggle('qcv', !s || qcView);
    box.classList.toggle('alt', !!s && qcView);
    box.classList.toggle('playing', !!(s && s.playing));
    const key = s ? `${s.title}|${s.art || ''}` : '';
    if (key !== lastNpKey) {
      lastNpKey = key;
      $('#dkTitle').innerHTML = s ? `<span class="dk-eq"><i></i><i></i><i></i></span>${esc(s.title)}` : 'Nothing playing';
      $('#dkSub').textContent = s ? (s.sub || '') : (MG.laptop && MG.laptop.paired() ? 'Play something on the laptop or phone' : 'Play a song from Music');
      const art = $('#dkArt');
      MG.setArt(art, s && s.art, s && s.art2);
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
    const paired = !!(MG.laptop && MG.laptop.paired());
    $('#dkPills').hidden = !paired;
    const lv = $('#lnVol') ? $('#lnVol').textContent : '';
    $('#dkVolTxt').textContent = lv || 'Volume';
    const bv = document.getElementById('dkBri') ? document.getElementById('dkBri').textContent : '';
    $('#dkBriTxt').textContent = bv || 'Light';
  }
  const $$ = s => [...el.querySelectorAll(s)];

  // phone battery: Chrome's live battery object, updated on its change events (not just on a timer)
  let bat = null;
  // phone and laptop battery: the device's own icon, the percentage, a bolt while charging
  function batHtml(level, charging, who) {
    const pct = Math.max(0, Math.min(100, Math.round(level)));
    return `${MG.ic(who === 'Phone' ? 'phone' : 'laptop')}${pct}%${charging ? MG.ic('zap', 'dk-chg') : ''}`;
  }
  function paintBattery() {
    if (!el) return;
    if (bat) {
      const h = batHtml(bat.level * 100, bat.charging, 'Phone');
      if ($('#dkBat').innerHTML !== h) $('#dkBat').innerHTML = h;
    }
    const lb = MG.laptop && MG.laptop.paired() && MG.laptop.battery ? MG.laptop.battery() : null;
    const lh = lb && lb.present && lb.percent != null ? batHtml(lb.percent, lb.plugged, 'Laptop') : '';
    if ($('#dkLapBat').innerHTML !== lh) $('#dkLapBat').innerHTML = lh;
  }
  if (navigator.getBattery) {
    navigator.getBattery().then(b => {
      bat = b;
      ['levelchange', 'chargingchange'].forEach(ev => b.addEventListener(ev, paintBattery));
      paintBattery();
    }).catch(() => {});
  }
  MG.on('lapstats', paintBattery);
  MG.on('flows', () => { if (el) paintQuick(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') paintBattery(); });

  function shift() {   // slow pixel shift against burn-in
    if (!el || !MG.settings.burnShift) return;
    const r = n => Math.round((Math.random() * 2 - 1) * n);
    $('#dkIn').style.translate = `${r(8)}px ${r(6)}px`;
  }

  // the whole page turns when the phone is on its side but the screen did not rotate
  function place() {
    const root = document.documentElement;
    const rot = enabled() && tilt !== 0 && !screenLandscape() ? tilt : 0;
    root.classList.toggle('rot-cw', rot > 0);
    root.classList.toggle('rot-ccw', rot < 0);
    root.classList.toggle('land', screenLandscape() || rot !== 0);
    const fab = document.getElementById('dockFab');
    if (fab) fab.hidden = !(enabled() && dismissed && !el && root.classList.contains('land'));
  }

  // ---------- swipe right: slide the dock away and use the main app sideways ----------
  function toApp() {
    if (!el) return;
    dismissed = true;
    lastTouch = Date.now();
    el.classList.add('away');
    hide();
    place();
  }
  function initSwipe(box) {
    let st = null;
    box.addEventListener('pointerdown', e => {
      if (e.target.closest('.vol-sheet, .app-sheet, .dk-quick, .dk-wins, .dk-ai, .dk-nsheet, .dk-ncard, .dk-music.alt')) return;   // the tiles swipe between pages, the window strip scrolls
      st = { id: e.pointerId, x: e.clientX, y: e.clientY, on: false };
    });
    box.addEventListener('pointermove', e => {
      if (!st || e.pointerId !== st.id) return;
      const [dx, dy] = MG.toLocal(e.clientX - st.x, e.clientY - st.y);
      if (!st.on && dx > 24 && Math.abs(dx) > Math.abs(dy) * 1.6) { st.on = true; box.classList.add('dragging'); try { box.setPointerCapture(e.pointerId); } catch (er) { /* ignore */ } }
      if (st.on) { st.dx = Math.max(0, dx); box.style.setProperty('--sw', `${st.dx}px`); }
    });
    const end = e => {
      if (!st || (e && e.pointerId !== st.id)) return;
      const go = st.on && st.dx > Math.min(140, box.clientWidth * 0.22);
      if (st.on) {
        box.classList.remove('dragging');
        box.style.setProperty('--sw', '0px');
        swallowClick();
      }
      st = null;
      if (go) { MG.vibrate(12); toApp(); }
    };
    box.addEventListener('pointerup', end);
    box.addEventListener('pointercancel', end);
  }
  function swallowClick() {   // the finger that swiped must not also tap a button
    const stop = ev => { ev.stopPropagation(); ev.preventDefault(); };
    window.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 350);
  }

  // ---------- show / hide ----------
  function show() {
    if (el) { place(); return; }
    if (MG.saver) MG.saver.hide();
    build();
    lastClock = ''; lastNpKey = null; lastQuick = ''; lastChips = ''; lastFront = 0; winEls.clear();
    place();
    paintClock(); paintQuick(); paintMusic(); paintBattery(); paintWins(); setTimeout(() => loadThumbs(true), 600);
    requestAnimationFrame(() => requestAnimationFrame(() => el && el.classList.add('on')));
    timer = setInterval(() => { paintClock(); paintMusic(); loadThumbs(); }, 1000);
    batTimer = setInterval(paintBattery, 30e3);
    shiftTimer = setInterval(() => { shift(); paintQuick(); }, 120e3);
    document.body.classList.add('docked');
    if (MG.laptop && MG.laptop.refreshMedia) MG.laptop.refreshMedia();
    if (MG.laptop && MG.laptop.refreshStats) MG.laptop.refreshStats();
    // the hint shows the first few times only
    const seen = MG.store.get('dockHint', 0);
    if (seen < 4) { MG.store.set('dockHint', seen + 1); setTimeout(() => el && el.classList.add('hint'), 1400); setTimeout(() => el && el.classList.remove('hint'), 6500); }
    place();
    MG.emit('dock', true);
  }
  function hide() {
    if (!el) return;
    clearInterval(timer); clearInterval(shiftTimer); clearInterval(batTimer);
    const old = el;
    el = null;
    old.classList.remove('on');
    setTimeout(() => old.remove(), 380);
    document.body.classList.remove('docked');
    place();
    MG.emit('dock', false);
  }
  function update() {
    if (!screenLandscape() && tilt === 0) dismissed = false;   // upright again: next turn brings it back
    place();
    if (wanted()) show(); else hide();
  }
  function backToDock() { dismissed = false; update(); }

  // ---------- tilt sensor (only used when the screen itself did not rotate) ----------
  // Which way to turn the page comes from the sensor's x reading. Phones differ in its sign, so it is
  // learned from Android's own rotation: whenever the screen really is landscape, the reading is compared
  // with the side Android chose. If Android rotates by itself, it is given time to do it first, so the
  // page is not turned by hand for a moment and then turned again.
  let tiltCand = 0, tiltSince = 0, calib = { inv: MG.store.get('tiltInv', false), n: 0, votes: 0 };
  let autoRotAt = MG.store.get('autoRotAt', 0);
  function learn(g) {
    const t = screen.orientation && screen.orientation.type;
    if (!t || Math.abs(g.x) < 7) return;
    if (Date.now() - autoRotAt > 3600e3) { autoRotAt = Date.now(); MG.store.set('autoRotAt', autoRotAt); }
    const inv = (g.x > 0) !== (t === 'landscape-primary');   // landscape-primary: top of the phone to the left, x > 0
    calib.votes += inv ? 1 : -1;
    if (++calib.n >= 12) {
      const v = calib.votes > 0;
      if (Math.abs(calib.votes) >= 10 && v !== calib.inv) { calib.inv = v; MG.store.set('tiltInv', v); }
      calib.n = 0; calib.votes = 0;
    }
  }
  function onMotion(e) {
    const g = e.accelerationIncludingGravity;
    if (!g || g.x == null) return;
    if (screenLandscape()) { learn(g); tiltCand = 0; if (tilt) { tilt = 0; update(); } return; }
    const ax = Math.abs(g.x), ay = Math.abs(g.y), az = Math.abs(g.z || 0);
    const side = Math.hypot(ax, ay);                         // how much of gravity lies in the screen's plane
    const angle = Math.atan2(ax, ay) * 180 / Math.PI;        // 0 = upright, 90 = on its side
    let cand = tilt;
    if (az > 9 || side < 2.5) cand = 0;                      // lying flat on the desk
    else if (az > 7.5 && side < 4) cand = tilt;              // a steep stand: too close to call, keep what we have
    else if (angle > 58) cand = (g.x > 0 ? 1 : -1) * (calib.inv ? -1 : 1);
    else if (angle < 32) cand = 0;
    if (cand !== tiltCand) { tiltCand = cand; tiltSince = Date.now(); return; }
    // Android rotated the screen itself in the last two weeks: wait for it before turning the page by hand
    const wait = cand !== 0 && tilt === 0 && Date.now() - autoRotAt < 14 * 864e5 ? 2200 : 700;
    if (cand !== tilt && Date.now() - tiltSince > wait) { tilt = cand; update(); }
  }

  // keep the browser's rotation in step with the setting (works in the installed full-screen app)
  function applyLock() {
    if (!screen.orientation || !screen.orientation.lock) return;
    const fs = document.fullscreenElement || matchMedia('(display-mode: fullscreen)').matches;
    if (!fs) return;
    screen.orientation.lock(enabled() ? 'any' : 'portrait').catch(() => {});
  }

  MG.dock = { on: () => !!el, show: backToDock, hide, applyLock };

  MG.on('start', () => {
    if (screen.orientation) screen.orientation.addEventListener('change', () => setTimeout(update, 60));
    matchMedia('(orientation: landscape)').addEventListener('change', () => setTimeout(update, 60));
    window.addEventListener('resize', () => { clearTimeout(update.t); update.t = setTimeout(() => { update(); fitClock(); }, 150); });
    document.addEventListener('focusout', () => setTimeout(update, 300));
    if (window.DeviceMotionEvent && window.isSecureContext) window.addEventListener('devicemotion', onMotion);
    document.addEventListener('fullscreenchange', applyLock);
    MG.on('settings', () => { applyLock(); update(); });
    MG.on('appicons', () => { if (el) paintQuick(); });
    MG.on('ctxchange', () => { if (el) { paintQuick(); paintWins(); } });
    MG.on('lapwindows', () => { if (el) { paintQuick(); paintWins(); } });
    MG.on('lapfront', () => { if (el) paintWins(); });
    applyLock();
    // "Dock" button over the main app when it is used sideways
    const fab = document.createElement('button');
    fab.id = 'dockFab'; fab.className = 'dock-fab'; fab.hidden = true; fab.type = 'button';
    fab.innerHTML = `${MG.ic('clock')}<span>Dock</span>`;
    fab.addEventListener('click', e => { e.stopPropagation(); MG.vibrate(10); backToDock(); });
    document.body.append(fab);
    window.addEventListener('pointerdown', () => { lastTouch = Date.now(); }, { capture: true, passive: true });
    setInterval(() => {   // left sideways and untouched for a while: back to the dock
      if (dismissed && !el && enabled() && document.documentElement.classList.contains('land') && !typing()
        && !document.querySelector('dialog[open]') && document.getElementById('volSheet').hidden && document.getElementById('appSheet').hidden
        && MG.current() !== 'camera' && Date.now() - lastTouch > 90e3) backToDock();
    }, 5000);
    const btn = $('#dockNow');
    if (btn) btn.addEventListener('click', e => { e.stopPropagation(); MG.toast('Turn the phone sideways to open Dock mode. Make sure Auto-rotate is on in the phone\'s quick settings.', null, null, 6000); });
    setTimeout(update, 400);
  });
})();
