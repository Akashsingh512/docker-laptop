'use strict';
/* App-aware buttons: when an app is in front on the laptop, the phone shows buttons made for it
   (Laptop → Deck, and the dock's quick access). Camera also sends the photos to the phone. */
(() => {
  const { $, esc } = MG;
  const BROWSER = /^(brave|chrome|msedge|firefox|opera|vivaldi|arc|dia|comet|zen|thorium)\.exe$/i;
  const k = keys => 'combo:' + keys;

  // [label, icon, action]; action is a laptop spec (combo:…, camera:…, window:…, sys:…) or view:photos
  const PROFILES = [
    { id: 'camera', name: 'Camera', icon: 'camera', exe: /^windowscamera\.exe$/i, acts: [
      ['Take photo', 'camera', 'camera:shot', 'big'], ['Switch camera', 'flip', 'camera:switch'],
      ['Photo mode', 'image', 'camera:photo'], ['Video mode', 'play', 'camera:video'], ['Photos', 'grid', 'view:photos']] },
    { id: 'meet', name: 'Google Meet', icon: 'mic', exe: BROWSER, title: /(^|\W)Meet(\W|$)|Google Meet/, acts: [
      ['Mic on/off', 'mic', k('ctrl+d')], ['Camera on/off', 'camera', k('ctrl+e')], ['Raise hand', 'hand', 'meet:hand'],
      ['Captions', 'note', k('c')], ['Full screen', 'expand', k('f11')], ['Leave call', 'call-end', 'meet:leave', 'end']] },
    { id: 'youtube', name: 'YouTube', icon: 'youtube', exe: BROWSER, title: /YouTube(?! Music)/, acts: [
      ['Play / Pause', 'playpause', k('k')], ['Back 10 s', 'left', k('j')], ['Forward 10 s', 'right', k('l')],
      ['Full screen', 'expand', k('f')], ['Next video', 'next', k('shift+n')], ['Captions', 'note', k('c')],
      ['Mute', 'mute', k('m')], ['Theatre', 'monitor', k('t')]] },
    { id: 'video', name: 'Video', icon: 'play', exe: BROWSER, title: /Netflix|Prime Video|Hotstar|JioCinema|SonyLIV|Zee5/i, acts: [
      ['Play / Pause', 'playpause', k('space')], ['Back', 'left', k('left')], ['Forward', 'right', k('right')],
      ['Full screen', 'expand', k('f')], ['Mute', 'mute', k('m')]] },
    { id: 'browser', name: 'Browser', icon: 'globe', exe: BROWSER, acts: [
      ['New tab', 'plus', k('ctrl+t')], ['Close tab', 'x', k('ctrl+w')], ['Reopen tab', 'refresh', k('ctrl+shift+t')],
      ['Next tab', 'chev-right', k('ctrl+tab')], ['Back', 'left', k('alt+left')], ['Forward', 'right', k('alt+right')],
      ['Reload', 'refresh', k('f5')], ['Full screen', 'expand', k('f11')], ['Zoom in', 'plus', k('ctrl+plus')], ['Zoom out', 'minus', k('ctrl+minus')]] },
    { id: 'vlc', name: 'VLC', icon: 'play', exe: /^vlc\.exe$/i, acts: [
      ['Play / Pause', 'playpause', k('space')], ['Back 10 s', 'left', k('alt+left')], ['Forward 10 s', 'right', k('alt+right')],
      ['Full screen', 'expand', k('f')], ['Next', 'next', k('n')], ['Previous', 'prev', k('p')],
      ['Volume up', 'volup', k('ctrl+up')], ['Volume down', 'voldown', k('ctrl+down')], ['Mute', 'mute', k('m')]] },
    { id: 'mplayer', name: 'Media Player', icon: 'music', exe: /^(Microsoft\.Media\.Player|Music\.UI|Video\.UI)\.exe$/i, acts: [
      ['Play / Pause', 'playpause', k('ctrl+p')], ['Next', 'next', k('ctrl+f')], ['Previous', 'prev', k('ctrl+b')],
      ['Full screen', 'expand', k('f11')], ['Mute', 'mute', k('f7')]] },
    { id: 'spotify', name: 'Spotify', icon: 'spotify', exe: /^spotify\.exe$/i, acts: [
      ['Play / Pause', 'playpause', k('space')], ['Next', 'next', k('ctrl+right')], ['Previous', 'prev', k('ctrl+left')],
      ['Like song', 'star', k('alt+shift+b')], ['Shuffle', 'switch', k('ctrl+s')], ['Repeat', 'repeat', k('ctrl+r')],
      ['Volume up', 'volup', k('ctrl+up')], ['Volume down', 'voldown', k('ctrl+down')]] },
    { id: 'powerpoint', name: 'PowerPoint', icon: 'slides', exe: /^powerpnt\.exe$/i, acts: [
      ['Start show', 'play', k('f5')], ['From this slide', 'slides', k('shift+f5')], ['Next', 'right', k('right')],
      ['Previous', 'left', k('left')], ['Black screen', 'square', k('b')], ['End show', 'stop', k('esc')], ['Save', 'download', k('ctrl+s')]] },
    { id: 'word', name: 'Word', icon: 'note', exe: /^winword\.exe$/i, acts: [
      ['Save', 'download', k('ctrl+s')], ['Undo', 'back', k('ctrl+z')], ['Redo', 'refresh', k('ctrl+y')], ['Bold', 'edit', k('ctrl+b')],
      ['Italic', 'edit', k('ctrl+i')], ['Find', 'search', k('ctrl+f')], ['Print', 'external', k('ctrl+p')]] },
    { id: 'excel', name: 'Excel', icon: 'grid', exe: /^excel\.exe$/i, acts: [
      ['Save', 'download', k('ctrl+s')], ['Undo', 'back', k('ctrl+z')], ['Redo', 'refresh', k('ctrl+y')], ['Find', 'search', k('ctrl+f')],
      ['AutoSum', 'plus', k('alt+=')], ['Next sheet', 'chev-right', k('ctrl+pagedown')], ['Previous sheet', 'back', k('ctrl+pageup')], ['New sheet', 'plus', k('shift+f11')]] },
    { id: 'vscode', name: 'VS Code', icon: 'code', exe: /^code\.exe$/i, acts: [
      ['Save', 'download', k('ctrl+s')], ['Commands', 'keyboard', k('ctrl+shift+p')], ['Open file', 'search', k('ctrl+p')],
      ['Terminal', 'code', k('ctrl+`')], ['Sidebar', 'grid', k('ctrl+b')], ['Search files', 'search', k('ctrl+shift+f')],
      ['Comment', 'note', k('ctrl+/')], ['Run / Debug', 'play', k('f5')], ['Format', 'edit', k('shift+alt+f')]] },
    { id: 'notepad', name: 'Notepad', icon: 'note', exe: /^notepad\.exe$/i, acts: [
      ['Save', 'download', k('ctrl+s')], ['New tab', 'plus', k('ctrl+t')], ['Undo', 'back', k('ctrl+z')], ['Find', 'search', k('ctrl+f')],
      ['Select all', 'check', k('ctrl+a')], ['Copy', 'clipboard', k('ctrl+c')], ['Paste', 'clipboard', k('ctrl+v')], ['Zoom in', 'plus', k('ctrl+plus')]] },
    { id: 'explorer', name: 'File Explorer', icon: 'folder', exe: /^explorer\.exe$/i, acts: [
      ['Back', 'left', k('alt+left')], ['Up a folder', 'chev-up', k('alt+up')], ['New folder', 'plus', k('ctrl+shift+n')],
      ['Rename', 'edit', k('f2')], ['Copy', 'clipboard', k('ctrl+c')], ['Paste', 'clipboard', k('ctrl+v')],
      ['Select all', 'check', k('ctrl+a')], ['Refresh', 'refresh', k('f5')], ['Delete', 'trash', k('delete')]] },
    { id: 'photos', name: 'Photos', icon: 'image', exe: /^(Photos|Microsoft\.Photos|PhotosApp)\.exe$/i, acts: [
      ['Previous', 'left', k('left')], ['Next', 'right', k('right')], ['Zoom in', 'plus', k('ctrl+plus')], ['Zoom out', 'minus', k('ctrl+minus')],
      ['Rotate', 'refresh', k('ctrl+r')], ['Slideshow', 'play', k('f5')], ['Full screen', 'expand', k('f11')], ['Delete', 'trash', k('delete')]] },
    { id: 'zoom', name: 'Zoom', icon: 'camera', exe: /^zoom\.exe$/i, acts: [
      ['Mic on/off', 'mic', k('alt+a')], ['Video on/off', 'camera', k('alt+v')], ['Share screen', 'monitor', k('alt+s')],
      ['Raise hand', 'hand', k('alt+y')], ['Chat', 'send', k('alt+h')], ['Full screen', 'expand', k('alt+f')], ['Leave', 'x', k('alt+q')]] },
    { id: 'teams', name: 'Teams', icon: 'camera', exe: /^(ms-teams|teams)\.exe$/i, acts: [
      ['Mic on/off', 'mic', k('ctrl+shift+m')], ['Camera on/off', 'camera', k('ctrl+shift+o')], ['Raise hand', 'hand', k('ctrl+shift+k')],
      ['Share screen', 'monitor', k('ctrl+shift+e')], ['Leave call', 'x', k('ctrl+shift+h')]] },
    { id: 'whatsapp', name: 'WhatsApp', icon: 'send', exe: /^whatsapp(\.root)?\.exe$/i, acts: [
      ['Search', 'search', k('ctrl+f')], ['New chat', 'plus', k('ctrl+n')], ['Next chat', 'chev-down', k('ctrl+tab')],
      ['Previous chat', 'chev-up', k('ctrl+shift+tab')]] }
  ];
  const GENERIC = { id: 'window', name: '', icon: 'monitor', acts: [
    ['Minimise', 'minus', 'window:min'], ['Maximise', 'expand', 'window:max'], ['Snap left', 'left', 'window:left'],
    ['Snap right', 'right', 'window:right'], ['Switch app', 'switch', 'sys:switch'], ['Close', 'x', 'window:close']] };

  const appName = f => {
    const t = (f.title || '').split(/ [-—–|] /).pop().trim();
    return t && t.length <= 28 ? t : f.exe.replace(/\.exe$/i, '');
  };
  function profileFor(f) {
    if (!f || !f.exe) return null;
    if (/^explorer\.exe$/i.test(f.exe) && !f.title) return null;   // desktop / taskbar bits
    const p = PROFILES.find(x => x.exe.test(f.exe) && (!x.title || x.title.test(f.title || '')));
    return p ? { ...p, label: p.name } : { ...GENERIC, label: appName(f) };
  }
  let recLocal = 0, lastShot = null;   // recording started from the phone (until the laptop confirms); last capture
  const mmss = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const frontWin = () => (MG.laptop && MG.laptop.front && MG.laptop.front()) || null;
  const openWins = () => (MG.laptop && MG.laptop.windows ? MG.laptop.windows() : []);

  // the buttons for one window (camera buttons change while recording)
  function controlsFor(w) {
    const p = profileFor(w);
    if (!p) return null;
    const f = frontWin();
    const isFront = !!(f && (f.id === w.id || (!w.id && f.exe === w.exe)));
    let acts = p.acts.slice();
    let rec = 0;
    if (p.id === 'camera') {
      rec = (isFront && f.cam && f.cam.rec) || (recLocal && Date.now() - recLocal < 8000 ? Math.round((Date.now() - recLocal) / 1000) : 0);
      if (rec) acts[0] = [`Stop recording · ${mmss(rec)}`, 'stop', 'camera:stop', 'rec'];
      if (lastShot) acts.splice(1, 0, [lastShot.video ? 'Last video' : 'Last photo', lastShot.video ? 'play' : 'image', 'view:last', 'thumb']);
    }
    return { ...p, acts, rec, win: w, isFront };
  }
  // what the Laptop → Deck card shows: the app picked in the row, else the one in front
  function current() {
    const f = frontWin();
    const w = selWin() || f;
    return w ? controlsFor(w) : null;
  }

  // ---------- pages: Shortcuts + one per open app (dock), app row (deck card) ----------
  let sel = null, userAt = 0;   // sel: window id the user (or the laptop) picked; null = Shortcuts / front
  const selWin = () => (sel ? openWins().find(w => w.id === sel) || null : null);
  function pageIds() { return ['shortcuts', ...openWins().filter(w => profileFor(w)).map(w => w.id)]; }
  function follow() {
    // the laptop switched apps: show that app, unless the user picked a page in the last 20 s
    if (Date.now() - userAt < 20000) { if (sel && !selWin()) sel = null; return; }
    const f = frontWin();
    const p = f && profileFor(f);
    sel = p && p.id !== 'window' && f.id ? f.id : null;
  }
  function pick(id) { sel = id === 'shortcuts' ? null : id; userAt = Date.now(); refresh(); }
  function step(dir) {
    const ids = pageIds();
    const at = Math.max(0, ids.indexOf(sel || 'shortcuts'));
    const next = ids[Math.min(ids.length - 1, Math.max(0, at + dir))];
    if (next !== (sel || 'shortcuts')) { pick(next); return true; }
    return false;
  }
  const shortName = w => { const p = profileFor(w); return p && p.id !== 'window' ? p.name : appName(w); };
  // real app icons from the laptop, one per app (shared by its windows); null while loading or if it has none
  const appIcons = new Map();
  function iconOf(w) {
    const k = String(w.exe || '').toLowerCase();
    if (!k || !MG.laptop || !MG.laptop.paired()) return null;
    if (appIcons.has(k)) return appIcons.get(k);
    appIcons.set(k, null);
    MG.laptop.blob(`/api/winicon?id=${w.id}`, 8000)
      .then(b => { appIcons.set(k, URL.createObjectURL(b)); MG.emit('ctxchange'); })
      .catch(() => setTimeout(() => appIcons.delete(k), 60e3));   // try again in a minute
    return null;
  }
  function chips(withShortcuts) {
    const f = frontWin();
    const all = openWins();
    const list = all.filter(w => profileFor(w)).map(w => {
      const p = profileFor(w);
      return { id: w.id, label: winLabel(w, all), icon: p.icon, img: iconOf(w), ai: w.ai || '', on: sel === w.id, front: !!(f && f.id === w.id) };
    });
    if (withShortcuts) list.unshift({ id: 'shortcuts', label: 'Shortcuts', icon: 'star', on: !sel, front: false });
    return list;
  }
  const chipHtml = c => `<button class="ctx-chip${c.on ? ' on' : ''}${c.front ? ' front' : ''}" data-page="${c.id}">${MG.ic(c.icon)}<span>${esc(c.label)}</span></button>`;

  // ---------- running a button ----------
  // target: the window the button is for, when it is not the one in front (the laptop brings it up first)
  let endArm = 0;                       // leaving a call takes a second tap
  const endLabel = a => (Date.now() - endArm < 3500 ? 'Tap again' : a[0]);
  async function run(act, el, target) {
    const spec = act[2];
    if (act[3] === 'end') {
      if (Date.now() - endArm > 3500) { endArm = Date.now(); refresh(); setTimeout(refresh, 3600); return; }
      endArm = 0; refresh();
    }
    if (spec === 'view:photos') { openPhotos(); return; }
    if (spec === 'view:last') { if (lastShot) openPhotos(lastShot.f); return; }
    if (spec === 'camera:shot' || spec === 'camera:stop') { shutter(spec.slice(7), el, target); return; }
    MG.laptop.spec(spec, el, target && !spec.startsWith('sys:') ? { target } : null);
    if (target || spec === 'window:focus') setTimeout(() => MG.laptop.refreshMedia && MG.laptop.refreshMedia(), 700);
  }
  const targetOf = c => (c && !c.isFront && c.win && c.win.id ? c.win.id : undefined);
  // shutter / stop: the result stays on this screen — a toast with "View" and a "Last photo" button,
  // never a full-screen jump
  let shutterBusy = false;
  async function shutter(act, el, target) {
    if (shutterBusy) return;
    shutterBusy = true;
    MG.toast(act === 'stop' ? 'Stopping the recording…' : 'Pressing the shutter…', null, null, 1500);
    const r = await MG.laptop.send({ type: 'camera', act, ...(target ? { target } : {}) }, el, true);
    shutterBusy = false;
    const m = r && r.msg;
    if (act === 'stop' || (m && m.file)) recLocal = 0;
    if (!m) { refresh(); return; }
    if (m.recording) { recLocal = Date.now(); MG.toast('Recording video… tap Stop recording to finish', null, null, 3000); }
    else if (m.file) {
      setLast(m.file);
      MG.toast(m.file.video ? 'Video saved' : 'Photo saved', 'View', () => openPhotos(m.file.f), 5000);
    } else MG.toast(m.text || 'Done');
    refresh();
    if (MG.laptop.refreshMedia) setTimeout(MG.laptop.refreshMedia, 600);
  }
  async function setLast(file) {
    lastShot = { ...file, thumb: null };
    if (!file.video && file.size < 15 * 1048576) {
      try { lastShot.thumb = URL.createObjectURL(await getBlob(file)); } catch (e) { /* the button still works without a picture */ }
    }
    refresh();
  }
  function refresh() { paintCard(); MG.emit('ctxchange'); }

  // ---------- Laptop → Deck card ----------
  function cardActs(c) {
    if (!c) return [];
    return c.isFront ? c.acts : [['Bring up', 'switch', 'window:focus'], ...c.acts];
  }
  function paintCard() {
    const box = $('#lapCtx');
    if (!box) return;
    const c = current();
    box.hidden = !c;
    if (!c) return;
    const row = chips(false);
    const head = c.isFront ? `${esc(c.label)} <small>${c.id === 'window' ? 'is in front' : 'controls'}</small>` : `${esc(c.label)} <small>behind — buttons bring it up</small>`;
    const html = `<h3 class="sec ctx-h">${MG.ic(c.icon)}<span>${head}</span></h3>
      ${row.length > 1 ? `<div class="ctx-chips">${row.map(chipHtml).join('')}</div>` : ''}
      <div class="deck ctx-deck">${cardActs(c).map((a, i) => {
        const thumb = a[3] === 'thumb' && lastShot && lastShot.thumb;
        return `<button class="dk${a[3] === 'big' ? ' dk-big' : ''}${a[3] === 'rec' ? ' dk-rec' : ''}${a[3] === 'end' ? ' dk-end' : ''}${thumb ? ' dk-thumb' : ''}" data-ctx="${i}">${thumb ? `<img src="${thumb}" alt="">` : MG.ic(a[1])}<span>${esc(a[3] === 'end' ? endLabel(a) : a[0])}</span></button>`;
      }).join('')}</div>`;
    if (box.dataset.k !== html) { box.dataset.k = html; box.innerHTML = html; }
  }

  // ---------- dock quick access: swipeable pages ----------
  // returns { chips, title, list } for an app page, or { chips, shortcuts: true } for the Shortcuts page
  // window switcher (dock strip under the clock): labels, and switching on tap
  const winLabel = (w, all) => {
    const n = shortName(w);
    if (all.filter(x => shortName(x) === n).length < 2) return n;
    const t = String(w.title || '').split(/ [-–—|] /)[0].trim();
    return t ? t.slice(0, 24) : n;
  };
  function winList() {
    const ws = openWins(), f = frontWin();
    return ws.map(w => { const p = profileFor(w) || GENERIC; return { id: w.id, label: winLabel(w, ws), icon: p.icon, img: iconOf(w), min: !!w.min, ai: w.ai || '', front: !!(f && f.id === w.id) && !w.min }; });
  }
  function switchTo(id, el) {
    const w = openWins().find(x => x.id === +id);
    if (!w) return;
    const f = frontWin();
    const isFront = f && f.id === w.id && !w.min;
    MG.laptop.spec(isFront ? 'window:min' : 'window:focus', el, { target: w.id });
    w.min = !!isFront;   // show the change straight away; the laptop's list confirms it a moment later
    MG.emit('lapwindows', openWins());
    [500, 1500].forEach(ms => setTimeout(() => MG.laptop.refreshMedia && MG.laptop.refreshMedia(), ms));
  }

  function dockView() {
    const row = chips(true);
    const w = selWin();
    const c = w && controlsFor(w);
    if (!c) return { chips: row, shortcuts: true };
    const acts = cardActs(c).slice(0, 9);
    return {
      chips: row,
      title: c.isFront ? `${c.label} · in front` : `${c.label} · tap to bring up`,
      list: acts.map((a, i) => ({ key: 'ctx:' + i, icon: MG.ic(a[1]), label: a[3] === 'rec' ? `Stop · ${mmss(c.rec)}` : a[3] === 'end' ? endLabel(a) : a[0], cls: a[3] === 'rec' ? 'rec' : a[3] === 'end' ? 'rec leave' : a[3] === 'big' ? 'big' : '' }))
    };
  }
  function dockRun(v, el) {
    if (v.startsWith('page:')) { const id = v.slice(5); pick(id === 'shortcuts' ? id : +id); return; }
    const w = selWin();
    const c = w && controlsFor(w);
    if (!c) return;
    const a = cardActs(c)[+v.slice(4)];
    if (a) run(a, el, targetOf(c));
  }

  // ---------- photo viewer (Camera Roll on the laptop) ----------
  let pv = null, items = [], idx = 0, cache = new Map(), shownUrl = null;
  function buildViewer() {
    pv = document.createElement('div');
    pv.className = 'pv';
    pv.innerHTML = `
      <div class="pv-top"><button class="pv-x" data-pv="close" aria-label="Close">${MG.ic('x')}</button>
        <div class="pv-name"><b id="pvName">Photos</b><small id="pvInfo"></small></div>
        <button class="chip" data-pv="refresh">${MG.ic('refresh')}</button></div>
      <div class="pv-stage" id="pvStage">
        <img id="pvImg" alt=""><video id="pvVid" controls playsinline hidden></video>
        <button class="pv-sound" data-pv="sound" type="button" hidden>${MG.ic('mute')}<span>Tap for sound</span></button>
        <div class="pv-msg" id="pvMsg"></div>
      </div>
      <div class="pv-bar">
        <button class="pv-nav" data-pv="older" aria-label="Older">${MG.ic('left')}</button>
        <button class="btn primary" data-pv="save">${MG.ic('download')}<span>Save</span></button>
        <button class="btn" data-pv="share">${MG.ic('share')}<span>Share</span></button>
        <button class="pv-nav" data-pv="newer" aria-label="Newer">${MG.ic('right')}</button>
      </div>`;
    pv.addEventListener('click', e => {
      const b = e.target.closest('[data-pv]');
      if (!b) return;
      e.stopPropagation();
      const a = b.dataset.pv;
      if (a === 'close') closePhotos();
      else if (a === 'older') show(idx + 1);
      else if (a === 'newer') show(idx - 1);
      else if (a === 'save') save();
      else if (a === 'share') share();
      else if (a === 'refresh') openPhotos(items[idx] && items[idx].f);
      else if (a === 'play') { unlock(); playVideo(); }
      else if (a === 'sound') { const v = $('#pvVid'); v.muted = false; b.hidden = true; v.play().catch(() => {}); }
    });
    // swipe left / right between photos (works on the turned page too)
    let sx = null;
    const stage = pv.querySelector('#pvStage');
    stage.addEventListener('pointerdown', e => { sx = [e.clientX, e.clientY]; });
    stage.addEventListener('pointerup', e => {
      if (!sx) return;
      const [dx, dy] = MG.toLocal(e.clientX - sx[0], e.clientY - sx[1]);
      sx = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) show(idx + (dx < 0 ? 1 : -1));
    });
    document.body.append(pv);
  }
  let pvHistory = false;
  async function openPhotos(want) {
    if (!MG.laptop || !MG.laptop.paired()) { MG.toast('Connect the laptop first'); return; }
    if (!pv) buildViewer();
    if (!pv.classList.contains('open')) {
      pv.classList.add('open');
      // the phone's Back button (or back gesture) closes the viewer instead of leaving the page
      history.pushState({ mgViewer: 1 }, '', location.href);
      pvHistory = true;
    }
    msg('Loading photos from the laptop…');
    try {
      const d = await MG.laptop.json('/api/camera/list');
      items = d.items || [];
      if (!items.length) { msg(d.folders ? 'No photos yet. Take one with the Camera app.' : 'No Camera Roll folder on the laptop yet. Take a photo with the Camera app first.'); info(); return; }
      const i = want ? items.findIndex(x => x.f === want) : 0;
      show(i < 0 ? 0 : i);
    } catch (e) { msg(e.network ? "Can't reach the laptop" : e.message); }
  }
  function closePhotos(fromBack) {
    if (!pv || !pv.classList.contains('open')) return;
    pv.classList.remove('open');
    const v = $('#pvVid'); if (v) { v.pause(); v.removeAttribute('src'); }
    if (pvHistory) { pvHistory = false; if (!fromBack) history.back(); }
  }
  window.addEventListener('popstate', () => closePhotos(true));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closePhotos(); });
  const msg = t => { $('#pvMsg').textContent = t || ''; $('#pvMsg').hidden = !t; if (t) { $('#pvImg').hidden = true; $('#pvVid').hidden = true; } };
  const size = b => b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;
  function info() {
    const it = items[idx];
    $('#pvName').textContent = it ? it.name : 'Photos';
    $('#pvInfo').textContent = it ? `${new Date(it.time).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} · ${size(it.size)} · ${idx + 1} of ${items.length}` : '';
    pv.querySelector('[data-pv="older"]').disabled = idx >= items.length - 1;
    pv.querySelector('[data-pv="newer"]').disabled = idx <= 0;
  }
  async function getBlob(it, onProgress) {
    if (cache.has(it.f)) return cache.get(it.f);
    const b = await MG.laptop.blob('/api/camera/file?f=' + encodeURIComponent(it.f), it.video ? 600000 : 30000, onProgress);
    if (it.video) [...cache.keys()].forEach(k => { if (items.some(x => x.f === k && x.video)) cache.delete(k); });   // only one video in memory
    cache.set(it.f, b);
    if (cache.size > 12) cache.delete(cache.keys().next().value);   // keep memory small
    return b;
  }
  const VIDEO_MAX = 300 * 1048576;
  async function show(i) {
    if (i < 0 || i >= items.length) return;
    idx = i; info();
    pv.querySelector('.pv-sound').hidden = true;
    const it = items[i];
    if (it.video && !cache.has(it.f)) {
      // videos can be big: only fetch when asked, and show how far along it is
      msg('');
      $('#pvImg').hidden = true; $('#pvVid').hidden = true;
      const m = $('#pvMsg');
      m.hidden = false;
      m.innerHTML = it.size > VIDEO_MAX
        ? `${MG.ic('play')}<p>Video · ${size(it.size)}<br>Too big to play on the phone. Open it on the laptop.</p>`
        : `<button class="pv-play" data-pv="play">${MG.ic('play')}</button><p>Video · ${size(it.size)}<br>Tap to play</p>`;
      return;
    }
    msg(it.video ? 'Loading video…' : 'Loading photo…');
    try {
      const b = await getBlob(it, it.video ? f => { if (idx === i) $('#pvMsg').textContent = `Loading video… ${Math.round(f * 100)}%`; } : null);
      if (idx !== i) return;
      if (shownUrl) URL.revokeObjectURL(shownUrl);
      shownUrl = URL.createObjectURL(b);
      msg('');
      const img = $('#pvImg'), vid = $('#pvVid');
      img.hidden = it.video; vid.hidden = !it.video;
      if (it.video) { vid.src = shownUrl; } else { vid.pause(); vid.removeAttribute('src'); img.src = shownUrl; }
    } catch (e) { if (idx === i) msg(e.name === 'AbortError' ? 'The laptop took too long to send it' : e.message || "Can't load it"); }
  }
  // The video has to come over from the laptop first, and by then the browser no longer counts the tap
  // on Play as "the user asked for sound". Starting the player inside the tap unlocks it for later;
  // if the browser still says no, it plays muted with a "Tap for sound" button.
  function unlock() {
    const v = $('#pvVid');
    if (!v || v.dataset.unlocked) return;
    v.dataset.unlocked = '1';
    if (v.hidden) { v.pause(); v.removeAttribute('src'); }   // never start an old video out of sight
    try { v.load(); const p = v.play(); if (p) p.catch(() => {}); } catch (e) { /* nothing to play yet */ }
  }
  async function startVideo() {
    const v = $('#pvVid'), snd = pv.querySelector('.pv-sound');
    snd.hidden = true;
    v.muted = false;
    try { await v.play(); } catch (e) {
      if (e.name !== 'NotAllowedError') return;
      v.muted = true;
      try { await v.play(); snd.hidden = false; } catch (e2) { /* the player's own play button still works */ }
    }
  }
  async function playVideo() {
    const it = items[idx];
    if (!it || !it.video) return;
    const i = idx;
    msg('Loading video… 0%');
    try {
      await getBlob(it, f => { if (idx === i) $('#pvMsg').textContent = `Loading video… ${Math.round(f * 100)}%`; });
      if (idx !== i) return;
      await show(i);
      const v = $('#pvVid');
      if (idx === i && v && !v.hidden) startVideo();
    } catch (e) { if (idx === i) msg(e.name === 'AbortError' ? 'The laptop took too long to send it' : e.message || "Can't load it"); }
  }
  async function save() {
    const it = items[idx];
    if (!it) return;
    try {
      let shown = -1;
      const b = await getBlob(it, it.video && !cache.has(it.f) ? f => {
        const pc = Math.round(f * 100);
        if (pc !== shown) { shown = pc; MG.toast(`Downloading video… ${pc}%`, null, null, 5000); }
      } : null);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(b); a.download = it.name;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      MG.toast('Saved to the phone (Downloads)');
    } catch (e) { MG.toast(e.message || "Can't save it"); }
  }
  async function share() {
    const it = items[idx];
    if (!it) return;
    try {
      const b = await getBlob(it);
      const file = new File([b], it.name, { type: b.type || (it.video ? 'video/mp4' : 'image/jpeg') });
      if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: it.name });
      else { MG.toast('Sharing isn\'t available here — saving instead'); save(); }
    } catch (e) { if (e.name !== 'AbortError') MG.toast(e.message || "Can't share it"); }
  }

  // an AI on the laptop finished: buzz and say so (the dock shows a green light until you look at it)
  const aiSeen = new Map();
  MG.on('lapwindows', ws => {
    for (const w of ws || []) {
      const was = aiSeen.get(w.id);
      if (w.ai === 'done' && was !== 'done' && was !== undefined) {
        MG.vibrate([70, 50, 70]);
        MG.toast(`${winLabel(w, ws)} is done`, 'Open', () => switchTo(w.id), 6000);
      }
      // waiting for your answer or permission: amber light and a quiet message, no buzz
      if (w.ai === 'wait' && was !== 'wait' && was !== undefined) MG.toast(`${winLabel(w, ws)} needs you`, 'Open', () => switchTo(w.id), 8000);
      aiSeen.set(w.id, w.ai || '');
    }
  });
  MG.appctx = { current, dockView, dockRun, step, openPhotos, winList, switchTo };

  MG.on('start', () => {
    const decks = $('.lap-decks');
    if (decks) {
      const box = document.createElement('div');
      box.id = 'lapCtx'; box.className = 'lap-ctx'; box.hidden = true;
      decks.prepend(box);
      box.addEventListener('click', e => {
        const ch = e.target.closest('[data-page]');
        if (ch) { e.stopPropagation(); MG.vibrate(8); pick(+ch.dataset.page); return; }
        const b = e.target.closest('[data-ctx]');
        if (!b) return;
        e.stopPropagation();
        const c = current();
        const a = c && cardActs(c)[+b.dataset.ctx];
        if (a) run(a, b, targetOf(c));
      });
    }
    MG.on('lapfront', () => { follow(); refresh(); });
    MG.on('lapwindows', () => { if (sel && !selWin()) sel = null; refresh(); });
    // while Camera is in front, keep its buttons current (recording timer, laptop-side stop)
    setInterval(() => {
      const f = MG.laptop && MG.laptop.front && MG.laptop.front();
      if (f && /^windowscamera\.exe$/i.test(f.exe) && document.visibilityState === 'visible') refresh();
    }, 1000);
    paintCard();
  });
})();
