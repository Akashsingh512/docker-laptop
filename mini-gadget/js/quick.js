'use strict';
/* Laptop quick settings: Wi-Fi, Bluetooth, Mobile hotspot, sound, mic, dark mode, stay awake.
   Shown in Laptop → Deck, and as a sheet from the dock's "Quick" button. */
(() => {
  const { $, esc } = MG;
  // invert: the tile is "on" when the laptop setting is off (Sound on = not muted)
  const TILES = [
    { id: 'wifi', label: 'Wi-Fi', icon: 'wifi' },
    { id: 'bluetooth', label: 'Bluetooth', icon: 'bluetooth' },
    { id: 'hotspot', label: 'Hotspot', icon: 'hotspot' },
    { id: 'mute', label: 'Sound', icon: 'volup', iconOff: 'mute', invert: true },
    { id: 'mic', label: 'Microphone', icon: 'mic', iconOff: 'mic-off', invert: true },
    { id: 'dark', label: 'Dark mode', icon: 'contrast' },
    { id: 'awake', label: 'Stay awake', icon: 'coffee' }
  ];
  let states = {}, busy = new Set(), loading = false, sheet = null;

  const isOn = (t, st) => (t.invert ? st.state === 'off' : st.state === 'on');
  function sub(t, st) {
    if (busy.has(t.id) || st.state === 'busy') return 'Switching…';
    if (!st.state) return '…';
    if (st.state === 'none') return 'Not available';
    if (t.id === 'hotspot' && st.state === 'on') return st.clients ? `${st.clients} connected` : (st.ssid || 'On');
    if (t.id === 'mute') return st.state === 'on' ? 'Muted' : 'On';
    if (t.id === 'mic') return st.state === 'on' ? 'Muted' : 'On';
    return isOn(t, st) ? 'On' : 'Off';
  }
  function tilesHtml() {
    return TILES.map(t => {
      const st = states[t.id] || {};
      const on = isOn(t, st), na = st.state === 'none';
      return `<button class="qs-t${on ? ' on' : ''}${na ? ' na' : ''}${busy.has(t.id) ? ' busy' : ''}" data-qs="${t.id}"${na ? ' disabled' : ''}>
        ${MG.ic(on || !t.iconOff ? t.icon : t.iconOff)}<span><b>${esc(t.label)}</b><small>${esc(sub(t, st))}</small></span></button>`;
    }).join('');
  }
  function paint() {
    const html = tilesHtml();
    const box = $('#lapQs');
    if (box && box.dataset.h !== html) { box.dataset.h = html; box.innerHTML = html; }
    const grid = sheet && sheet.querySelector('.qs');
    if (grid && grid.dataset.h !== html) { grid.dataset.h = html; grid.innerHTML = html; }
  }

  async function load() {
    if (loading || !MG.laptop || !MG.laptop.paired()) return;
    loading = true;
    try { states = await MG.laptop.json('/api/quick'); } catch (e) { /* the laptop may be away; keep the last view */ }
    loading = false;
    paint();
  }

  async function toggle(id, el) {
    const t = TILES.find(x => x.id === id);
    const st = states[id] || {};
    if (!t || busy.has(id) || st.state === 'none') return;
    const wantTileOn = !isOn(t, st);
    const laptopOn = t.invert ? !wantTileOn : wantTileOn;   // what the laptop setting becomes
    if (id === 'wifi' && !laptopOn && !(await MG.confirm('Turn off the laptop\'s Wi-Fi?',
      'This phone talks to the laptop over Wi-Fi, so it will lose the connection. You\'ll have to turn Wi-Fi back on at the laptop (unless it uses a network cable).', 'Turn off', true))) return;
    if (id === 'hotspot' && !laptopOn && st.clients && !(await MG.confirm('Turn off the hotspot?',
      `${st.clients} device${st.clients > 1 ? 's are' : ' is'} connected to it (this phone may be one) and will be disconnected.`, 'Turn off', true))) return;
    busy.add(id); paint();
    const r = await MG.laptop.send({ type: 'qs', name: id, on: laptopOn }, el, true);
    busy.delete(id);
    if (r && r.msg && r.msg.qs) {
      states = r.msg.qs;
      const now = states[id] || {};
      const done = t.invert ? now.state === (laptopOn ? 'on' : 'off') : now.state === (laptopOn ? 'on' : 'off');
      MG.toast(done ? `${t.label} ${wantTileOn ? 'on' : 'off'}` : `${t.label}: Windows didn't switch it`, null, null, 2000);
    }
    paint();
    if (id === 'hotspot') setTimeout(load, 4000);   // the hotspot takes a few seconds to settle
  }

  function openSheet() {
    if (!MG.laptop || !MG.laptop.paired()) { MG.toast('Connect the laptop first'); return; }
    if (!sheet) {
      sheet = document.createElement('div');
      sheet.className = 'qs-sheet';
      sheet.innerHTML = `<div class="qs-panel"><div class="qs-head"><b>Laptop quick settings</b>
        <button class="pv-x" data-qs-close aria-label="Close">${MG.ic('x')}</button></div><div class="qs"></div></div>`;
      sheet.addEventListener('click', e => {
        if (e.target === sheet || e.target.closest('[data-qs-close]')) { e.stopPropagation(); sheet.classList.remove('open'); }
      });
      document.body.append(sheet);
    }
    paint();
    requestAnimationFrame(() => sheet.classList.add('open'));
    load();
  }

  MG.quick = { load, open: openSheet };

  MG.on('start', () => {
    document.addEventListener('click', e => {
      const t = e.target.closest('[data-qs]');
      if (t) { e.stopPropagation(); MG.vibrate(10); toggle(t.dataset.qs, t); return; }
      if (e.target.closest('[data-qs-open]')) { e.stopPropagation(); MG.vibrate(10); openSheet(); }
    });
    paint();
    // keep the tiles fresh while they are on screen
    const visible = () => document.visibilityState === 'visible' &&
      ((MG.current() === 'laptop' && $('#lapQs') && $('#lapQs').offsetParent) || (sheet && sheet.classList.contains('open')));
    setInterval(() => { if (visible()) load(); }, 8000);
    const soon = ms => setTimeout(() => { if (MG.current() === 'laptop') load(); }, ms);
    window.addEventListener('hashchange', () => soon(300));
    document.addEventListener('click', e => { if (e.target.closest('[data-ltab="deck"]')) soon(200); });
    MG.on('lapfront', () => { if (!states.wifi) soon(0); });   // first answer from the laptop: fill the tiles
    soon(1500); soon(5000);
  });
})();
