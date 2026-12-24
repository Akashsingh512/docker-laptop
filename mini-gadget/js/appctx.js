'use strict';
/* App-aware buttons: when an app is in front on the laptop, the phone shows buttons made for it
   (Laptop → Deck, and the dock's quick access). Camera also sends the photos to the phone. */
(() => {
  const { $, esc } = MG;
  const BROWSER = /^(brave|chrome|msedge|firefox|opera|vivaldi|arc)\.exe$/i;
  const k = keys => 'combo:' + keys;

  // [label, icon, action]; action is a laptop spec (combo:…, camera:…, window:…, sys:…) or view:photos
  const PROFILES = [
    { id: 'camera', name: 'Camera', icon: 'camera', exe: /^windowscamera\.exe$/i, acts: [
      ['Take photo', 'camera', 'camera:shot', 'big'], ['Switch camera', 'flip', 'camera:switch'],
      ['Photo mode', 'image', 'camera:photo'], ['Video mode', 'play', 'camera:video'], ['Photos', 'grid', 'view:photos']] },
    { id: 'meet', name: 'Google Meet', icon: 'mic', exe: BROWSER, title: /(^|\W)Meet(\W|$)|Google Meet/, acts: [
      ['Mic on/off', 'mic', k('ctrl+d')], ['Camera on/off', 'camera', k('ctrl+e')], ['Raise hand', 'hand', k('ctrl+alt+h')],
      ['Captions', 'note', k('c')], ['Full screen', 'expand', k('f11')]] },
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
  const current = () => profileFor(MG.laptop && MG.laptop.front && MG.laptop.front());

  // ---------- running a button ----------
  async function run(act, el) {
    const spec = act[2];
    if (spec === 'view:photos') { openPhotos(); return; }
    if (spec === 'camera:shot') { takePhoto(el); return; }
    MG.laptop.spec(spec, el);
  }
  async function takePhoto(el) {
    MG.toast('Taking a photo…', null, null, 1500);
    const r = await MG.laptop.send({ type: 'camera', act: 'shot' }, el, true);
    const m = r && r.msg;
    if (!m) return;
    if (m.file) openPhotos(m.file.f);
    else MG.toast(m.text || 'Done');
  }

  // ---------- Laptop → Deck card ----------
  function paintCard() {
    const box = $('#lapCtx');
    if (!box) return;
    const p = current();
    box.hidden = !p;
    if (!p) return;
    const head = p.id === 'window' ? `${esc(p.label)} <small>is in front</small>` : `${esc(p.label)} <small>controls</small>`;
    const html = `<h3 class="sec ctx-h">${MG.ic(p.icon)}<span>${head}</span></h3>
      <div class="deck ctx-deck">${p.acts.map((a, i) => `<button class="dk${a[3] === 'big' ? ' dk-big' : ''}" data-ctx="${i}">${MG.ic(a[1])}<span>${esc(a[0])}</span></button>`).join('')}</div>`;
    if (box.dataset.k !== p.id + p.label) { box.dataset.k = p.id + p.label; box.innerHTML = html; }
  }

  // ---------- dock quick access ----------
  let dockOff = '';   // the user chose "Shortcuts" for this app
  function dockItems() {
    const p = current();
    if (!p || p.id === 'window' || dockOff === p.id) return null;
    const list = p.acts.slice(0, 8).map((a, i) => ({ key: 'ctx:' + i, icon: MG.ic(a[1]), label: a[0] }));
    list.push({ key: 'ctx-off', icon: MG.ic('star'), label: 'Shortcuts' });
    return { title: `${p.label} on laptop`, list };
  }
  function dockRun(v, el) {
    const p = current();
    if (!p) return;
    if (v === 'ctx-off') { dockOff = p.id; MG.emit('ctxchange'); return; }
    const a = p.acts[+v.slice(4)];
    if (a) run(a, el);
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
      else if (a === 'refresh') openPhotos();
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
  async function openPhotos(want) {
    if (!MG.laptop || !MG.laptop.paired()) { MG.toast('Connect the laptop first'); return; }
    if (!pv) buildViewer();
    pv.classList.add('open');
    msg('Loading photos from the laptop…');
    try {
      const d = await MG.laptop.json('/api/camera/list');
      items = d.items || [];
      if (!items.length) { msg(d.folders ? 'No photos yet. Take one with the Camera app.' : 'No Camera Roll folder on the laptop yet. Take a photo with the Camera app first.'); info(); return; }
      const i = want ? items.findIndex(x => x.f === want) : 0;
      show(i < 0 ? 0 : i);
    } catch (e) { msg(e.network ? "Can't reach the laptop" : e.message); }
  }
  function closePhotos() {
    if (pv) pv.classList.remove('open');
    const v = $('#pvVid'); if (v) { v.pause(); v.removeAttribute('src'); }
  }
  const msg = t => { $('#pvMsg').textContent = t || ''; $('#pvMsg').hidden = !t; if (t) { $('#pvImg').hidden = true; $('#pvVid').hidden = true; } };
  const size = b => b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;
  function info() {
    const it = items[idx];
    $('#pvName').textContent = it ? it.name : 'Photos';
    $('#pvInfo').textContent = it ? `${new Date(it.time).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} · ${size(it.size)} · ${idx + 1} of ${items.length}` : '';
    pv.querySelector('[data-pv="older"]').disabled = idx >= items.length - 1;
    pv.querySelector('[data-pv="newer"]').disabled = idx <= 0;
  }
  async function getBlob(it) {
    if (cache.has(it.f)) return cache.get(it.f);
    const b = await MG.laptop.blob('/api/camera/file?f=' + encodeURIComponent(it.f), it.video ? 120000 : 30000);
    cache.set(it.f, b);
    if (cache.size > 12) cache.delete(cache.keys().next().value);   // keep memory small
    return b;
  }
  async function show(i) {
    if (i < 0 || i >= items.length) return;
    idx = i; info();
    const it = items[i];
    if (it.video && it.size > 80 * 1048576) { msg(`Video · ${size(it.size)} — too big to preview. Tap Save to download it.`); return; }
    msg(it.video ? 'Loading video…' : 'Loading photo…');
    try {
      const b = await getBlob(it);
      if (idx !== i) return;
      if (shownUrl) URL.revokeObjectURL(shownUrl);
      shownUrl = URL.createObjectURL(b);
      msg('');
      const img = $('#pvImg'), vid = $('#pvVid');
      img.hidden = it.video; vid.hidden = !it.video;
      if (it.video) { vid.src = shownUrl; } else { vid.pause(); vid.removeAttribute('src'); img.src = shownUrl; }
    } catch (e) { if (idx === i) msg(e.name === 'AbortError' ? 'The laptop took too long to send it' : e.message || "Can't load it"); }
  }
  async function save() {
    const it = items[idx];
    if (!it) return;
    try {
      const b = await getBlob(it);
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

  MG.appctx = { current, dockItems, dockRun, openPhotos };

  MG.on('start', () => {
    const decks = $('.lap-decks');
    if (decks) {
      const box = document.createElement('div');
      box.id = 'lapCtx'; box.className = 'lap-ctx'; box.hidden = true;
      decks.prepend(box);
      box.addEventListener('click', e => {
        const b = e.target.closest('[data-ctx]');
        if (!b) return;
        e.stopPropagation();
        const p = current();
        const a = p && p.acts[+b.dataset.ctx];
        if (a) run(a, b);
      });
    }
    MG.on('lapfront', () => { dockOff = ''; paintCard(); MG.emit('ctxchange'); });
    paintCard();
  });
})();
