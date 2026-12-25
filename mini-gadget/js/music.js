'use strict';
/* Feature 9: Music — local songs (saved in the app) + YouTube Music / Spotify links played inside the app. */
(() => {
  const { $, $$, store, esc, uid } = MG;

  // ---------- icons ----------
  const P = {
    play: 'M8 5v14l11-7z',
    pause: 'M6 5h4v14H6zM14 5h4v14h-4z',
    next: 'M6 6v12l8.5-6zM16 6h2v12h-2z',
    prev: 'M18 6v12L9.5 12zM6 6h2v12H6z',
    shuffle: 'M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z',
    repeat: 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z',
    stop: 'M6 6h12v12H6z',
    repeat1: 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4zm-4-2V9h-1l-2 1v1h1.5v4H13z'
  };
  const icon = n => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${P[n]}"/></svg>`;
  const eq = on => `<span class="eq${on ? ' on' : ''}"><i></i><i></i><i></i></span>`;

  // ---------- state ----------
  const audio = new Audio();
  audio.preload = 'metadata';
  const st = Object.assign({ shuffle: false, repeat: 'all', save: true, lastId: null, lastPos: 0 }, store.get('music', {}));
  const saveSt = () => store.set('music', st);
  let songs = [];            // {id, title, artist, size, added, blob, art, temp}
  let links = store.get('musicLinks', []);
  let cur = null, order = [], curUrl = null, artUrl = null;
  let seeking = false, lastPosSave = 0, errorRun = 0, filter = '';
  let sleepMin = 0, sleepAt = 0, sleepTimer = null;

  const fmt = s => { if (!isFinite(s) || s < 0) s = 0; s = Math.floor(s); return `${Math.floor(s / 60)}:${MG.pad(s % 60)}`; };
  const find = id => songs.find(s => s.id === id);

  // ---------- reading song title / artist / cover from the file (ID3v2) ----------
  const syncsafe = (b, i) => ((b[i] & 127) << 21) | ((b[i + 1] & 127) << 14) | ((b[i + 2] & 127) << 7) | (b[i + 3] & 127);
  function dec(enc, bytes) {
    const label = enc === 0 ? 'latin1' : enc === 1 ? 'utf-16' : enc === 2 ? 'utf-16be' : 'utf-8';
    return new TextDecoder(label).decode(bytes).replace(/\0+$/, '').replace(/\0/g, ' / ').trim();
  }
  function apic(b) {
    const enc = b[0];
    let i = 1;
    const mEnd = b.indexOf(0, i);
    if (mEnd < 0) return null;
    let mime = new TextDecoder('latin1').decode(b.subarray(i, mEnd)).toLowerCase();
    i = mEnd + 2; // skip null + picture type
    if (enc === 1 || enc === 2) { while (i + 1 < b.length && !(b[i] === 0 && b[i + 1] === 0)) i += 2; i += 2; }
    else { while (i < b.length && b[i] !== 0) i++; i++; }
    const data = b.slice(i);
    if (data.length < 200) return null;
    if (!mime.includes('/')) mime = mime === 'png' ? 'image/png' : 'image/jpeg';
    return new Blob([data], { type: mime });
  }
  async function readTags(file) {
    const out = {};
    try {
      const h = new Uint8Array(await file.slice(0, 10).arrayBuffer());
      if (h[0] !== 0x49 || h[1] !== 0x44 || h[2] !== 0x33) return out; // "ID3"
      const ver = h[3];
      if (ver < 3) return out;
      const size = syncsafe(h, 6);
      const buf = new Uint8Array(await file.slice(10, 10 + Math.min(size, 6e6)).arrayBuffer());
      const dv = new DataView(buf.buffer);
      let p = 0;
      if (h[5] & 0x40) p = ver === 4 ? syncsafe(buf, 0) : dv.getUint32(0) + 4;
      while (p + 10 <= buf.length) {
        const id = String.fromCharCode(buf[p], buf[p + 1], buf[p + 2], buf[p + 3]);
        if (!/^[A-Z0-9]{4}$/.test(id)) break;
        const fs = ver === 4 ? syncsafe(buf, p + 4) : dv.getUint32(p + 4);
        const s = p + 10, e = s + fs;
        if (fs <= 0 || e > buf.length) break;
        if (id === 'TIT2') out.title = dec(buf[s], buf.subarray(s + 1, e));
        else if (id === 'TPE1') out.artist = dec(buf[s], buf.subarray(s + 1, e));
        else if (id === 'APIC' && !out.art) out.art = apic(buf.subarray(s, e));
        p = e;
      }
    } catch (e) { /* no tags — use file name */ }
    return out;
  }
  function fromName(n) {
    const s = n.replace(/\.[^.]+$/, '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
    const m = s.match(/^(.+?)\s+-\s+(.+)$/);
    return m ? { artist: m[1], title: m[2] } : { title: s, artist: '' };
  }

  // ---------- library ----------
  async function loadLibrary() {
    try {
      const all = await MG.idb.all('songs');
      songs = all.sort((a, b) => a.added - b.added).concat(songs.filter(s => s.temp));
    } catch (e) { console.warn('Song library unavailable', e); }
    rebuildOrder();
    renderList();
    if (st.lastId && !cur) { const s = find(st.lastId); if (s) load(s, false, st.lastPos); }
  }

  async function addFiles(fileList) {
    const files = [...fileList].filter(f => f.type.startsWith('audio/') || /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|webm|amr)$/i.test(f.name));
    if (!files.length) { MG.toast('No audio files selected'); return; }
    let storageFull = false;
    const firstNew = songs.length;
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      if (files.length > 1) MG.toast(`Adding ${i + 1} of ${files.length}…`, null, null, 20000);
      const tags = await readTags(f);
      const n = fromName(f.name);
      const rec = {
        id: uid(), title: (tags.title || n.title || 'Untitled').slice(0, 120), artist: (tags.artist || n.artist || '').slice(0, 80),
        size: f.size, added: Date.now() + i, blob: f, art: tags.art || null, temp: !st.save
      };
      if (st.save && !storageFull) {
        try { const { temp, ...keep } = rec; await MG.idb.put('songs', keep); }
        catch (e) { storageFull = true; rec.temp = true; }
      }
      songs.push(rec);
    }
    rebuildOrder();
    renderList();
    if (storageFull) MG.toast('Phone storage is full — some songs will play now but won\'t be kept', null, null, 6000);
    else MG.toast(`Added ${files.length} song${files.length > 1 ? 's' : ''}${st.save ? '' : ' (this session only)'}`);
    if (!cur || audio.paused) load(songs[firstNew], true);
  }

  async function removeSong(s) {
    const ok = await MG.confirm('Remove song?', `"${s.title}" will be removed from Mini Gadget. The original file on your phone is not touched.`, 'Remove', true);
    if (!ok) return;
    if (cur && cur.id === s.id) {
      audio.pause(); audio.removeAttribute('src'); audio.load();
      cur = null; st.lastId = null; saveSt();
      renderPlayer();
    }
    songs = songs.filter(x => x.id !== s.id);
    if (!s.temp) { try { await MG.idb.del('songs', s.id); } catch (e) { /* ignore */ } }
    rebuildOrder();
    renderList();
  }

  // ---------- playback ----------
  function rebuildOrder() {
    const ids = songs.map(s => s.id);
    if (st.shuffle) {
      for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
      if (cur) { const k = ids.indexOf(cur.id); if (k > 0) { ids.splice(k, 1); ids.unshift(cur.id); } }
    }
    order = ids;
  }

  function load(s, play = true, pos = 0) {
    if (!s) return;
    cur = s;
    st.lastId = s.id; st.lastPos = pos; saveSt();
    if (curUrl) URL.revokeObjectURL(curUrl);
    if (artUrl) URL.revokeObjectURL(artUrl);
    curUrl = URL.createObjectURL(s.blob);
    artUrl = s.art ? URL.createObjectURL(s.art) : null;
    audio.src = curUrl;
    if (pos > 0) audio.addEventListener('loadedmetadata', () => { try { audio.currentTime = pos; } catch (e) { /* ignore */ } }, { once: true });
    setMediaMeta();
    renderPlayer();
    renderList();
    if (play) playNow();
  }

  function playNow() {
    if (!cur) { if (songs.length) load(find(order[0]) || songs[0], true); else MG.toast('Tap + to add songs first'); return; }
    closeEmbed();
    audio.play().catch(err => { if (err.name === 'NotAllowedError') MG.toast('Tap ▶ to start playing'); });
  }
  const toggle = () => { userPlayAt = Date.now(); return audio.paused ? playNow() : audio.pause(); };

  function next(auto = false) {
    if (!cur || !order.length) return;
    if (auto && st.repeat === 'one') { audio.currentTime = 0; playNow(); return; }
    let i = order.indexOf(cur.id) + 1;
    if (i >= order.length) {
      if (auto && st.repeat === 'off') { audio.pause(); audio.currentTime = 0; renderPlayer(); return; }
      if (st.shuffle) { rebuildOrder(); i = order.length > 1 ? 1 : 0; } else i = 0;
    }
    load(find(order[i]), true);
  }
  function prev() {
    if (!cur) return;
    if (audio.currentTime > 3) { audio.currentTime = 0; return; }
    let i = order.indexOf(cur.id) - 1;
    if (i < 0) i = order.length - 1;
    load(find(order[i]), true);
  }

  // ---------- sleep timer ----------
  function cycleSleep() {
    const steps = [0, 15, 30, 60];
    sleepMin = steps[(steps.indexOf(sleepMin) + 1) % steps.length];
    clearTimeout(sleepTimer);
    sleepAt = sleepMin ? Date.now() + sleepMin * 60e3 : 0;
    if (sleepMin) sleepTimer = setTimeout(fadeAndStop, sleepMin * 60e3);
    renderSleep();
    MG.toast(sleepMin ? `Music will stop in ${sleepMin} minutes` : 'Sleep timer off');
  }
  function fadeAndStop() {
    const v0 = audio.volume;
    let k = 0;
    const iv = setInterval(() => {
      k++;
      audio.volume = Math.max(0, v0 * (1 - k / 20));
      if (k >= 20) { clearInterval(iv); audio.pause(); audio.volume = v0; sleepMin = 0; sleepAt = 0; renderSleep(); }
    }, 250);
  }
  function renderSleep() {
    const left = sleepAt ? Math.max(1, Math.ceil((sleepAt - Date.now()) / 60e3)) : 0;
    $('#musSleep').textContent = left ? `Sleep timer · ${left} min` : 'Sleep timer';
    $('#musSleep').classList.toggle('on', !!left);
  }

  // ---------- lock screen / notification controls ----------
  function setMediaMeta() {
    if (!('mediaSession' in navigator) || !cur) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: cur.title, artist: cur.artist || 'Mini Gadget', album: 'Mini Gadget',
      artwork: artUrl ? [{ src: artUrl, sizes: '512x512', type: cur.art.type }] : [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }]
    });
  }
  function setPos() {
    if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
    if (!isFinite(audio.duration) || audio.duration <= 0) return;
    try { navigator.mediaSession.setPositionState({ duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: 1 }); } catch (e) { /* ignore */ }
  }
  // While the microphone is in use (voice notes, voice typing) Android takes the audio away and gives it
  // back afterwards, and may then send a "play". Music only comes back if it was playing before.
  let mic = null;   // { was, online, until }
  const micBlocks = () => !!mic && !mic.was && Date.now() < mic.until;
  let userPlayAt = 0;
  function micStart() {
    if (mic && mic.until === Infinity) return;      // already holding (voice typing inside another mic use)
    const recent = mic && Date.now() < mic.until && mic.was;     // a second recording right after one that paused the music
    mic = { was: recent || !audio.paused || !!(online && online.playing), online: recent ? mic.online : !!(online && online.playing), until: Infinity };
  }
  function micEnd() {
    if (!mic) return;
    const m = mic;
    m.until = Date.now() + 5000;
    if (m.was) {
      setTimeout(() => {       // it was playing: carry on, if Android didn't already
        if (mic !== m) return;
        if (m.online) { if (online && online.yt && !online.playing) ytCmd('playVideo'); }
        else if (audio.paused && cur) audio.play().catch(() => {});
      }, 700);
    }
  }
  function initMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const h = (a, f) => { try { ms.setActionHandler(a, f); } catch (e) { /* unsupported action */ } };
    h('play', () => { if (!micBlocks()) playNow(); });
    h('pause', () => audio.pause());
    h('previoustrack', prev);
    h('nexttrack', () => next(false));
    h('seekto', e => { audio.currentTime = e.seekTime; setPos(); });
    h('seekbackward', () => { audio.currentTime = Math.max(0, audio.currentTime - 10); setPos(); });
    h('seekforward', () => { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 10); setPos(); });
  }

  // ---------- rendering ----------
  function renderPlayer() {
    const playing = !audio.paused;
    $('#musTitle').textContent = cur ? cur.title : 'No song playing';
    $('#musArtist').textContent = cur ? (cur.artist || 'Unknown artist') : (songs.length ? 'Tap a song below' : 'Tap + to add songs from your phone');
    const art = $('#musArt');
    art.innerHTML = artUrl ? `<img src="${artUrl}" alt="">` : MG.ic('music');
    art.classList.toggle('spin', playing && !artUrl);
    $('#musPlay').innerHTML = icon(playing ? 'pause' : 'play');
    $('#musPlay').setAttribute('aria-label', playing ? 'Pause' : 'Play');
    $('#musShuffle').classList.toggle('on', st.shuffle);
    $('#musRepeat').innerHTML = icon(st.repeat === 'one' ? 'repeat1' : 'repeat');
    $('#musRepeat').classList.toggle('on', st.repeat !== 'off');
    renderTime();
    renderNP();
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = cur ? (playing ? 'playing' : 'paused') : 'none';
    $$('#musList .eq').forEach(e => e.classList.toggle('on', playing));
  }
  function renderTime() {
    const d = audio.duration, t = audio.currentTime;
    if (!seeking) $('#musSeek').value = isFinite(d) && d > 0 ? Math.round((t / d) * 1000) : 0;
    $('#musCur').textContent = fmt(seeking ? ($('#musSeek').value / 1000) * d : t);
    $('#musDur').textContent = fmt(d);
  }
  function renderList() {
    const q = filter.toLowerCase();
    const list = songs.filter(s => !q || `${s.title} ${s.artist}`.toLowerCase().includes(q));
    const playing = !audio.paused;
    $('#musFilter').hidden = songs.length < 8;
    $('#musEmpty').hidden = songs.length > 0;
    $('#musList').innerHTML = list.map((s, i) => {
      const isCur = cur && cur.id === s.id;
      return `<li class="song${isCur ? ' cur' : ''}" data-id="${s.id}">
        <button class="song-main" data-act="play"><span class="song-ic">${isCur ? eq(playing) : i + 1}</span>
          <span class="song-t"><b>${esc(s.title)}</b><small>${esc(s.artist || 'Unknown artist')}${s.temp ? ' · not saved' : ''}</small></span></button>
        <button class="del" data-act="del" aria-label="Remove song">${MG.ic('trash')}</button></li>`;
    }).join('');
    const saved = songs.filter(s => !s.temp);
    const mb = saved.reduce((a, s) => a + (s.size || 0), 0) / 1048576;
    $('#musStore').textContent = saved.length ? `${saved.length} song${saved.length > 1 ? 's' : ''} saved · ${mb.toFixed(mb < 10 ? 1 : 0)} MB` : 'Songs stay after restarting the app (uses phone storage)';
  }

  // ---------- YouTube Music / Spotify: played INSIDE the app ----------
  const APPS = {
    ytmusic: { name: 'YouTube Music', pkg: 'com.google.android.apps.youtube.music' },
    youtube: { name: 'YouTube', pkg: 'com.google.android.youtube' },
    spotify: { name: 'Spotify', pkg: 'com.spotify.music' }
  };
  const YT = 'https://www.youtube.com';
  const isAndroid = /Android/i.test(navigator.userAgent);

  // Only used when you ask for it (e.g. a song that YouTube blocks outside its own app).
  function openApp(url, svc) {
    const a = APPS[svc];
    if (isAndroid && a) {
      const u = new URL(url);
      location.href = `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;package=${a.pkg};S.browser_fallback_url=${encodeURIComponent(url)};end`;
    } else window.open(url, '_blank', 'noopener');
  }

  const ID = /^[A-Za-z0-9_-]+$/;
  function parseLink(raw) {
    const s = String(raw || '').trim();
    const sp = s.match(/spotify:(track|album|playlist|artist|episode|show):([A-Za-z0-9]+)/);
    if (sp) return { service: 'spotify', url: `https://open.spotify.com/${sp[1]}/${sp[2]}`, embed: `https://open.spotify.com/embed/${sp[1]}/${sp[2]}`, kind: sp[1] };
    const m = s.match(/https?:\/\/[^\s"'<>]+/);
    if (!m) return null;
    let u;
    try { u = new URL(m[0]); } catch (e) { return null; }
    const host = u.hostname.replace(/^(www|m)\./, '');
    if (host === 'open.spotify.com') {
      const p = u.pathname.match(/\/(?:intl-[a-z-]+\/)?(track|album|playlist|artist|episode|show)\/([A-Za-z0-9]+)/);
      return { service: 'spotify', url: u.href, embed: p ? `https://open.spotify.com/embed/${p[1]}/${p[2]}` : null, kind: p ? p[1] : 'link' };
    }
    if (host === 'spotify.link' || host === 'spoti.fi') return { service: 'spotify', url: u.href, embed: null, kind: 'link' };
    if (host === 'music.youtube.com' || host === 'youtube.com' || host === 'youtu.be') {
      const service = host === 'music.youtube.com' ? 'ytmusic' : 'youtube';
      let v = host === 'youtu.be' ? u.pathname.slice(1) : u.searchParams.get('v');
      const sh = u.pathname.match(/^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]+)/);
      if (!v && sh) v = sh[1];
      const list = u.searchParams.get('list');
      let embed = null;
      if (v && ID.test(v)) embed = `${YT}/embed/${v}${list && ID.test(list) ? `?list=${list}` : ''}`;
      else if (list && ID.test(list)) embed = `${YT}/embed/videoseries?list=${list}`;
      return { service, url: u.href, embed, kind: v ? 'song' : (list ? 'playlist' : 'link') };
    }
    return { service: 'web', url: u.href, embed: null, kind: 'link' };
  }
  const SVC_NAME = { spotify: 'Spotify', ytmusic: 'YouTube Music', youtube: 'YouTube', web: 'Web link' };
  const defName = p => `${SVC_NAME[p.service]}${p.kind && p.kind !== 'link' ? ' ' + p.kind : ''}`;
  const saveLinks = () => store.set('musicLinks', links);
  const savedFor = p => links.find(l => l.embed && l.embed === p.embed);

  // what is playing online right now
  let online = null; // { link, yt: bool, frame, playing, title, blocked }
  let ytPing = null;

  // songs to step through with next / previous (search results or saved links)
  let queue = null; // { items: [{ url, name, img }], i }
  let autoSkips = 0; // stop skipping blocked songs after 5 in a row
  const isPlaylist = () => online && (online.link.kind === 'playlist' || /list=/.test(online.link.embed || ''));
  function setQueue(items, i) { queue = items.length > 1 ? { items, i } : null; }
  function onlineSkip(dir) {
    if (!online) return;
    if (queue) {
      queue.i = (queue.i + dir + queue.items.length) % queue.items.length;
      const it = queue.items[queue.i];
      playOnline(it.url, { name: it.name, img: it.img, keepQueue: true, scroll: false });
      renderResults();
      return;
    }
    if (isPlaylist() && online.yt) { ytCmd(dir > 0 ? 'nextVideo' : 'previousVideo'); return; }
    MG.toast('No next song here. Play from search results or a playlist to skip.');
  }
  function renderSkip() {
    const can = !!online && (!!queue || (online.yt && isPlaylist()));
    $('#embedPrev').hidden = $('#embedNext').hidden = !can;
  }

  function playOnline(raw, opts = {}) {
    if (!opts.keepQueue) queue = null;
    const p = typeof raw === 'string' ? parseLink(raw) : raw;
    if (!p) { MG.toast("That doesn't look like a YouTube Music or Spotify link"); return false; }
    if (!p.embed) {
      MG.toast(p.service === 'spotify'
        ? 'Short Spotify links can\'t play here. In Spotify use Share → Mini Gadget, or Share → Copy link.'
        : 'Only YouTube Music, YouTube and Spotify links can play here', null, null, 6000);
      return false;
    }
    if (!navigator.onLine) { MG.toast('Needs internet to play online songs'); return false; }
    audio.pause();
    closeEmbed();
    const link = savedFor(p) || { ...p, name: opts.name || defName(p), autoName: !opts.name };
    if (opts.img && !link.img) link.img = opts.img;
    if (!link.img) fetchArt(link);
    const yt = p.service !== 'spotify';
    const f = document.createElement('iframe');
    f.src = yt
      ? `${p.embed}${p.embed.includes('?') ? '&' : '?'}autoplay=1&rel=0&playsinline=1&enablejsapi=1&origin=${encodeURIComponent(location.origin)}`
      : `${p.embed}?theme=0`;
    f.allow = 'autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture';
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    f.className = yt ? 'yt' : (p.kind === 'track' || p.kind === 'episode' ? 'sp-small' : 'sp-big');
    online = { link, yt, frame: f, playing: true, title: '', blocked: false, img: link.img || ytThumb(p.embed) };
    if (yt) {
      f.addEventListener('load', () => {
        let n = 0;
        clearInterval(ytPing);
        ytPing = setInterval(() => {
          if (!online || online.frame !== f || ++n > 20) { clearInterval(ytPing); return; }
          try { f.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), YT); } catch (e) { /* ignore */ }
        }, 250);
      });
    }
    $('#embedFrame').append(f);
    $('#embedNote').textContent = yt
      ? 'Playing inside Mini Gadget. Keep the app open on screen — YouTube stops if you switch apps.'
      : 'Spotify plays 30-second previews unless you are logged in to Spotify in Chrome (see the tip below).';
    $('#embedBox').hidden = false;
    renderOnline();
    showTab('apps');
    if (opts.scroll !== false) $('#embedBox').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return true;
  }

  function ytCmd(func, args = []) {
    if (!online || !online.yt) return;
    try { online.frame.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args, id: 1, channel: 'widget' }), YT); } catch (e) { /* ignore */ }
  }

  function onYTMessage(e) {
    if (!online || !online.yt || e.source !== online.frame.contentWindow) return;
    let d;
    try { d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch (err) { return; }
    if (!d || !d.event) return;
    if (d.event === 'onReady' || d.event === 'initialDelivery') clearInterval(ytPing);
    if (d.event === 'onError' && !online.blocked) {
      online.blocked = true;
      const l = online.link;
      MG.toast(Number(d.info) === 100 ? 'This song was removed from YouTube' : 'The owner of this song blocks playing outside YouTube',
        Number(d.info) === 100 ? null : 'Open app', () => openApp(l.url, l.service), 8000);
      if (queue && ++autoSkips <= 5) setTimeout(() => onlineSkip(1), 2500);
      else if (online.link.kind === 'playlist' || /list=/.test(online.link.embed)) setTimeout(() => ytCmd('nextVideo'), 1500);
    }
    const info = d.info;
    if (d.event === 'onStateChange' && typeof info === 'number') setYTState(info);
    if (d.event === 'infoDelivery' && info && typeof info === 'object') {
      if (typeof info.playerState === 'number') setYTState(info.playerState);
      if (typeof info.currentTime === 'number') { online.pos = info.currentTime; online.posAt = Date.now(); }
      if (info.duration > 0) online.dur = info.duration;
      const vid = info.videoData && info.videoData.video_id;
      if (vid && ID.test(vid)) { const im = `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`; if (im !== online.img) { online.img = im; renderNP(); } }
      const t = info.videoData && info.videoData.title;
      if (t && t !== online.title) {
        online.title = t;
        const l = online.link;
        if (l.autoName && l.kind === 'song') { l.name = t.slice(0, 80); if (links.includes(l)) saveLinks(); renderLinks(); }
        renderOnline();
      }
    }
  }
  function setYTState(s) {
    if (!online) return;
    if (s === 0 && queue && !isPlaylist()) { setTimeout(() => onlineSkip(1), 800); } // song ended → next
    if (s === 1) autoSkips = 0;
    const playing = s === 1 || s === 3;
    if (playing !== online.playing) { online.playing = playing; renderOnline(); }
  }

  function closeEmbed() {
    clearInterval(ytPing);
    online = null;
    $('#embedFrame').innerHTML = '';
    $('#embedBox').hidden = true;
    renderOnline();
  }

  function renderOnline() {
    renderSkip();
    const on = !!online;
    if (on) {
      const l = online.link;
      const title = online.title && l.kind !== 'song' ? `${l.name} · ${online.title}` : (online.title || l.name);
      $('#embedName').textContent = title;
      $('#embedSvc').textContent = SVC_NAME[l.service];
      $('#embedSvc').className = 'lk-badge-txt ' + l.service;
      $('#embedSave').hidden = links.includes(l);
    }
    $$('#linkList .link').forEach(li => li.classList.toggle('cur', on && online.link.id === li.dataset.id));
    renderNP();
  }

  async function saveCurrent() {
    if (!online) return;
    const l = online.link;
    const name = await MG.prompt('Save to my links', (online.title || l.name).slice(0, 80));
    if (name === null) return;
    l.name = name.trim() || l.name;
    l.autoName = false;
    l.id = l.id || uid();
    if (!links.includes(l)) links.unshift(l);
    saveLinks();
    renderLinks();
    renderOnline();
    MG.toast('Saved');
  }

  function renderLinks() {
    $('#linkList').innerHTML = links.length ? links.map(l => `
      <li class="link${online && online.link.id === l.id ? ' cur' : ''}" data-id="${l.id}">
        <button class="lk-main" data-act="play"><span class="lk-badge ${l.service}">${l.service === 'spotify' ? '●' : '▶'}</span>
          <span class="lk-t"><b>${esc(l.name)}</b><small>${esc(SVC_NAME[l.service] || '')}${l.kind && l.kind !== 'link' ? ' · ' + esc(l.kind) : ''}${l.embed ? '' : ' · can\'t play here'}</small></span></button>
        <button class="del" data-act="del" aria-label="Delete">${MG.ic('trash')}</button>
      </li>`).join('') : '<li class="mut small" style="padding:6px 2px">Nothing saved yet. Play a link and tap Save.</li>';
  }

  // home "now playing" bar: local song or online song
  let npMode = 'local';
  function renderNP() {
    const np = $('#homeNP');
    const lap = MG.laptop && MG.laptop.nowPlaying();
    const phonePlaying = online ? online.playing : (cur && !audio.paused);
    if (lap && !phonePlaying && (lap.playing || (!online && !cur))) {
      npMode = 'laptop';
      np.hidden = false;
      $('#npTitle').textContent = `${lap.title}${lap.artist ? ' · ' + lap.artist : ''}`;
      setNPArt(lap.art);
      $('#npEq').innerHTML = eq(lap.playing);
      $('#npPlay').hidden = $('#npNext').hidden = false;
      setNPPlay(lap.playing ? 'pause' : 'play');
      $('#npStop').hidden = true;
      return;
    }
    npMode = online ? 'online' : 'local';
    if (online) {
      np.hidden = false;
      $('#npTitle').textContent = `${online.title || online.link.name} · ${SVC_NAME[online.link.service]}`;
      setNPArt(online.img || online.link.img);
      $('#npEq').innerHTML = eq(online.playing);
      $('#npPlay').hidden = !online.yt;
      setNPPlay(online.playing ? 'pause' : 'play');
      $('#npNext').hidden = !online.yt;
      $('#npStop').hidden = false;
      return;
    }
    $('#npPlay').hidden = $('#npNext').hidden = false;
    $('#npStop').hidden = true;
    np.hidden = !cur;
    if (cur) {
      const playing = !audio.paused;
      $('#npTitle').textContent = cur.title + (cur.artist ? ' · ' + cur.artist : '');
      setNPArt(artUrl);
      setNPPlay(playing ? 'pause' : 'play');
      $('#npEq').innerHTML = eq(playing);
    }
  }

  // only swap the icon when it changes, so a tap never hits an icon that was just replaced
  function setNPPlay(name) {
    const b = $('#npPlay');
    if (b.dataset.k !== name) { b.dataset.k = name; b.innerHTML = icon(name); }
  }
  function setNPArt(url) {
    const el = $('#npArt');
    el.hidden = !url;
    el.style.backgroundImage = url ? `url("${String(url).replace(/"/g, '%22')}")` : '';
  }
  function ytThumb(embed) {
    const m = String(embed || '').match(/\/embed\/([A-Za-z0-9_-]{6,})/);
    return m && m[1] !== 'videoseries' ? `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg` : null;
  }
  // Spotify cover via its public oEmbed (no key). Optional: silently skipped if it fails.
  async function fetchArt(l) {
    if (l.service !== 'spotify' || !l.url || !navigator.onLine) return;
    try {
      const r = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(l.url)}`);
      const d = await r.json();
      if (d.thumbnail_url) {
        l.img = d.thumbnail_url;
        if (l.autoName && d.title) { l.name = d.title.slice(0, 80); l.autoName = false; }
        if (links.includes(l)) saveLinks();
        if (online && online.link === l) online.img = l.img;
        renderLinks(); renderNP();
      }
    } catch (e) { /* cover is optional */ }
  }
  // what is playing anywhere (phone or laptop), for the screensaver
  // pos() is the current position in seconds (null if unknown, e.g. Spotify embed)
  function nowPlaying() {
    if (online) {
      const o = online;
      return {
        title: o.title || o.link.name, artist: '', sub: SVC_NAME[o.link.service], art: o.img || o.link.img, playing: o.playing,
        dur: o.dur || 0, pos: () => (o.posAt ? o.pos + (o.playing ? (Date.now() - o.posAt) / 1000 : 0) : null)
      };
    }
    if (cur && !audio.paused) return { title: cur.title, artist: cur.artist || '', sub: cur.artist || 'On this phone', art: artUrl, playing: true, dur: audio.duration || 0, pos: () => audio.currentTime };
    const lap = MG.laptop && MG.laptop.nowPlaying();
    if (lap && lap.playing) return { title: lap.title, artist: lap.artist || '', sub: [lap.artist, 'on laptop'].filter(Boolean).join(' · '), art: lap.art, art2: lap.art2, playing: true, dur: lap.dur || 0, pos: lap.pos };
    return null;
  }

  // ---------- search (runs through the laptop helper: YouTube needs no key, Spotify a free key) ----------
  let src = store.get('searchSrc', 'yt'), results = [];
  function setSrc(s) {
    src = s;
    store.set('searchSrc', s);
    $$('#srcSeg button').forEach(b => b.classList.toggle('on', b.dataset.src === s));
    $('#spSetup').hidden = true;
    $('#spKeyChip').hidden = s !== 'sp';
    results = []; renderResults(); $('#searchMsg').textContent = '';
    if ($('#searchQ').value.trim()) doSearch();
  }
  async function doSearch() {
    const q = $('#searchQ').value.trim();
    const msg = $('#searchMsg');
    $('#spSetup').hidden = true;
    if (!q) { $('#searchQ').focus(); return; }
    if (!MG.laptop || !MG.laptop.paired()) {
      msg.innerHTML = 'Search runs through your laptop. Pair it first in <b>Laptop</b>, then search here.';
      return;
    }
    $('#searchQ').blur();
    msg.textContent = 'Searching…';
    try {
      const d = await MG.laptop.search(q, src);
      if (d.needsSetup) { msg.textContent = ''; $('#spSetup').hidden = false; results = []; renderResults(); return; }
      results = d.items || [];
      msg.textContent = results.length ? '' : 'Nothing found.';
      renderResults();
    } catch (e) {
      msg.textContent = e.network ? 'Laptop not reachable. Is it on and on the same Wi-Fi?' : e.message;
    }
  }
  const resUrl = r => src === 'sp' ? `https://open.spotify.com/${r.kind}/${r.id}` : `https://www.youtube.com/watch?v=${r.id}`;
  function renderResults() {
    const curEmbed = online && online.link.embed;
    $('#searchList').innerHTML = results.map((r, i) => {
      const p = parseLink(resUrl(r));
      return `<li class="res${curEmbed && p && p.embed === curEmbed ? ' cur' : ''}" data-i="${i}">
        <button class="res-main" data-act="play"><span class="res-img${src === 'yt' ? ' wide' : ''}" style="background-image:url('${esc(r.img || '')}')"></span>
          <span class="res-t"><b>${esc(r.title)}</b><small>${esc(r.sub || '')}</small></span></button>
        <button class="lap" data-act="lap" aria-label="Play on laptop">${MG.ic('laptop')}</button></li>`;
    }).join('');
  }
  function onResult(e) {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const r = results[+b.closest('.res').dataset.i];
    if (!r) return;
    if (b.dataset.act === 'play') {
      setQueue(results.map(x => ({ url: resUrl(x), name: x.title.slice(0, 80), img: x.img })), results.indexOf(r));
      playOnline(resUrl(r), { name: r.title.slice(0, 80), img: r.img, keepQueue: true });
      renderResults();
    } else {
      MG.laptop.open(src === 'sp' ? { type: 'spotify', uri: `spotify:${r.kind}:${r.id}` } : { type: 'url', url: resUrl(r) })
        .then(r => r && MG.toast(src === 'sp' ? 'Opened in Spotify on the laptop' : 'Playing in Brave on the laptop'));
    }
  }
  // ---------- Spotify key (Settings card) ----------
  let spSet = false;
  async function refreshSpotifyStatus() {
    const st = $('#spStatus');
    if (!MG.laptop || !MG.laptop.paired()) {
      st.innerHTML = 'Pair your laptop first (Laptop tile), then add the key here.';
      $('#spSave').disabled = true; $('#spRemove').hidden = true; return;
    }
    $('#spSave').disabled = false;
    try {
      spSet = !!(await MG.laptop.spotifyStatus()).set;
      st.innerHTML = spSet ? '<span style="color:var(--ok)">Key saved</span> — Spotify search is ready. Paste a new key below to replace it.' : 'Not set up yet. Follow the steps below.';
      $('#spRemove').hidden = !spSet;
      $('#spSave').textContent = spSet ? 'Replace key' : 'Save on laptop';
    } catch (e) {
      st.textContent = e.network ? 'Laptop not reachable — turn it on and connect to the same Wi-Fi.' : e.message;
    }
  }
  async function saveSpotifyKeys() {
    const id = $('#spId').value.trim(), secret = $('#spSecret').value.trim();
    if (!id || !secret) { MG.toast('Paste both the Client ID and the Client secret'); return; }
    if (!/^[A-Za-z0-9]{20,64}$/.test(id) || !/^[A-Za-z0-9]{20,64}$/.test(secret)) { MG.toast('That doesn\'t look like a Spotify key — copy it again'); return; }
    $('#spSave').disabled = true;
    $('#spStatus').textContent = 'Checking the key with Spotify…';
    try {
      await MG.laptop.spotifyKeys(id, secret);
      $('#spId').value = $('#spSecret').value = '';
      MG.toast('Spotify search is ready');
      await refreshSpotifyStatus();
    } catch (e) {
      MG.toast(e.network ? 'Laptop not reachable' : e.message);
      refreshSpotifyStatus();
    }
    $('#spSave').disabled = false;
  }
  async function removeSpotifyKeys() {
    if (!(await MG.confirm('Remove the Spotify key?', 'Spotify search will stop working until you add a key again.', 'Remove', true))) return;
    try { await MG.laptop.spotifyKeys('', ''); MG.toast('Spotify key removed'); } catch (e) { MG.toast(e.network ? 'Laptop not reachable' : e.message); }
    refreshSpotifyStatus();
  }
  function openSpotifySetup() {
    MG.go('settings');
    setTimeout(() => { $('#spCard').scrollIntoView({ behavior: 'smooth', block: 'start' }); $('#spId').focus({ preventScroll: true }); }, 250);
  }

  function showTab(t) {
    $$('[data-mtab]').forEach(b => b.classList.toggle('on', b.dataset.mtab === t));
    $('#musSongs').hidden = t !== 'songs';
    $('#musApps').hidden = t !== 'apps';
    store.set('musicTab', t);
  }

  // "Share → Mini Gadget" from YouTube Music / Spotify: saves the link and plays it here.
  function handleShare() {
    const q = new URLSearchParams(location.search);
    if (!q.has('url') && !q.has('text')) return;
    const raw = [q.get('url'), q.get('text')].filter(Boolean).join(' ');
    const title = (q.get('title') || '').replace(/https?:\/\/\S+/g, '').trim();
    history.replaceState(null, '', location.pathname + '#music');
    const p = parseLink(raw);
    if (!p) { MG.toast("Shared item isn't a music link"); return; }
    let l = savedFor(p) || (p.embed ? null : links.find(x => x.url === p.url));
    if (!l) {
      l = { id: uid(), ...p, name: (title || defName(p)).slice(0, 80), autoName: !title };
      links.unshift(l);
      saveLinks();
    }
    renderLinks();
    showTab('apps');
    setTimeout(() => { if (playOnline(l, { name: l.name })) MG.toast('Saved and playing ▶'); }, 200);
  }

  // what the dock shows: the same choice as the home bar, paused songs included
  function dockState() {
    const lap = MG.laptop && MG.laptop.nowPlaying();
    const phonePlaying = online ? online.playing : (cur && !audio.paused);
    if (lap && !phonePlaying && (lap.playing || (!online && !cur))) {
      return { mode: 'laptop', title: lap.title, sub: [lap.artist, lap.app || 'Laptop'].filter(Boolean).join(' · '), art: lap.art, art2: lap.art2, playing: lap.playing, dur: lap.dur || 0, pos: lap.pos, canSkip: true };
    }
    if (online) {
      const o = online;
      return { mode: 'online', title: o.title || o.link.name, sub: SVC_NAME[o.link.service], art: o.img || o.link.img || ytThumb(o.link.embed), playing: o.playing,
        dur: o.dur || 0, pos: () => (o.posAt ? o.pos + (o.playing ? (Date.now() - o.posAt) / 1000 : 0) : null), canSkip: !!o.yt };
    }
    if (cur) return { mode: 'local', title: cur.title, sub: cur.artist || 'On this phone', art: artUrl, playing: !audio.paused, dur: audio.duration || 0, pos: () => audio.currentTime, canSkip: true };
    return null;
  }
  function control(a) {
    const s = dockState();
    const mode = s ? s.mode : (MG.laptop && MG.laptop.paired() ? 'laptop' : 'local');
    if (mode === 'laptop') return MG.laptop.key(a === 'play' ? 'playpause' : a);
    if (mode === 'online') {
      if (a === 'play') return online.yt ? ytCmd(online.playing ? 'pauseVideo' : 'playVideo') : null;
      return onlineSkip(a === 'next' ? 1 : -1);
    }
    if (a === 'play') return toggle();
    return a === 'next' ? next(false) : prev();
  }

  // ---------- view + wiring ----------
  MG.music = { audio, parseLink, playOnline, nowPlaying, dockState, control, micStart, micEnd, refreshNP: () => { renderNP(); MG.emit('np'); } };
  MG.views.music = {
    enter() { renderList(); renderPlayer(); renderLinks(); renderSleep(); }
  };

  MG.on('minute', () => { if (sleepAt) renderSleep(); });

  MG.on('start', () => {
    $('#musPrev').innerHTML = icon('prev');
    $('#musNext').innerHTML = icon('next');
    $('#musShuffle').innerHTML = icon('shuffle');
    $('#npNext').innerHTML = icon('next');
    $('#npStop').innerHTML = icon('stop');
    $('#musSave').checked = st.save;

    $('#musAdd').onclick = () => $('#musFile').click();
    $('#musAdd2').onclick = () => $('#musFile').click();
    $('#musFile').onchange = e => { const f = e.target.files; if (f && f.length) addFiles(f); e.target.value = ''; };
    $('#musPlay').onclick = toggle;
    $('#npPlay').onclick = () => (npMode === 'laptop' ? MG.laptop.key('playpause') : online ? ytCmd(online.playing ? 'pauseVideo' : 'playVideo') : toggle());
    $('#musNext').onclick = () => next(false);
    $('#npNext').onclick = () => (npMode === 'laptop' ? MG.laptop.key('next') : online ? onlineSkip(1) : next(false));
    $('#embedNext').onclick = () => onlineSkip(1);
    $('#embedPrev').onclick = () => onlineSkip(-1);
    $('#musPrev').onclick = prev;
    $('#musShuffle').onclick = () => { st.shuffle = !st.shuffle; saveSt(); rebuildOrder(); renderPlayer(); MG.toast(st.shuffle ? 'Shuffle on' : 'Shuffle off'); };
    $('#musRepeat').onclick = () => {
      st.repeat = { all: 'one', one: 'off', off: 'all' }[st.repeat] || 'all';
      saveSt(); renderPlayer();
      MG.toast({ all: 'Repeat all songs', one: 'Repeat this song', off: 'Repeat off' }[st.repeat]);
    };
    $('#musSleep').onclick = cycleSleep;
    $('#musSave').onchange = e => { st.save = e.target.checked; saveSt(); };
    $('#musFilter').oninput = e => { filter = e.target.value; renderList(); };

    const seek = $('#musSeek');
    seek.addEventListener('input', () => { seeking = true; renderTime(); });
    seek.addEventListener('change', () => {
      if (isFinite(audio.duration)) audio.currentTime = (seek.value / 1000) * audio.duration;
      seeking = false; setPos();
    });

    $('#musList').addEventListener('click', e => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const s = find(b.closest('.song').dataset.id);
      if (!s) return;
      if (b.dataset.act === 'del') removeSong(s);
      else if (cur && cur.id === s.id) toggle();
      else load(s, true);
    });

    $$('[data-mtab]').forEach(b => b.addEventListener('click', () => showTab(b.dataset.mtab)));
    const playInput = async () => {
      const inp = $('#linkUrl');
      let v = inp.value.trim();
      if (!v && navigator.clipboard && navigator.clipboard.readText) { try { v = (await navigator.clipboard.readText()).trim(); } catch (e) { /* no permission */ } }
      if (!v) { MG.toast('Paste a YouTube Music or Spotify link first'); inp.focus(); return; }
      if (playOnline(v)) { inp.value = ''; inp.blur(); }
    };
    $('#linkPlay').onclick = playInput;
    $('#searchForm').addEventListener('submit', e => { e.preventDefault(); doSearch(); });
    $$('#srcSeg button').forEach(b => b.addEventListener('click', () => setSrc(b.dataset.src)));
    $('#searchList').addEventListener('click', onResult);
    $('#spSave').onclick = saveSpotifyKeys;
    $('#spRemove').onclick = removeSpotifyKeys;
    document.addEventListener('click', e => { if (e.target.closest('[data-spkey]')) openSpotifySetup(); });
    const setEnter = MG.views.settings && MG.views.settings.enter;
    if (MG.views.settings) MG.views.settings.enter = function () { if (setEnter) setEnter.apply(this, arguments); refreshSpotifyStatus(); };
    setSrc(src);
    $('#linkUrl').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); playInput(); } });
    $('#linkList').addEventListener('click', e => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const l = links.find(x => x.id === b.closest('.link').dataset.id);
      if (!l) return;
      if (b.dataset.act === 'play') {
        if (online && online.link === l && online.yt) { ytCmd(online.playing ? 'pauseVideo' : 'playVideo'); return; }
        if (!l.embed) { MG.toast("This link can't play inside the app", 'Open app', () => openApp(l.url, l.service), 6000); return; }
        const playable = links.filter(x => x.embed);
        setQueue(playable.map(x => ({ url: x.url, name: x.name, img: x.img })), playable.indexOf(l));
        playOnline(l, { name: l.name, keepQueue: true });
      } else if (b.dataset.act === 'del') {
        const i = links.indexOf(l);
        links.splice(i, 1);
        saveLinks();
        renderLinks();
        renderOnline();
        MG.toast('Deleted', 'Undo', () => { links.splice(i, 0, l); saveLinks(); renderLinks(); renderOnline(); }, 5000);
      }
    });
    $('#embedSave').onclick = saveCurrent;
    window.addEventListener('message', onYTMessage);
    $('#npStop').onclick = closeEmbed;
    $('#npInfo').onclick = () => MG.go(npMode === 'laptop' ? 'laptop' : 'music');
    $('#embedClose').onclick = closeEmbed;

    // your own taps on music controls always count, even right after recording
    document.addEventListener('pointerdown', e => { if (e.target.closest && e.target.closest('#view-music, #npPlay, #npNext, #dkMusic, .np-bar, [data-dk]')) userPlayAt = Date.now(); }, true);
    audio.addEventListener('play', () => {
      // started by the system after the microphone, not by you: stop it again
      if (micBlocks() && Date.now() - userPlayAt > 1500) { audio.pause(); return; }
      errorRun = 0; renderPlayer();
    });
    audio.addEventListener('pause', () => { st.lastPos = audio.currentTime; saveSt(); renderPlayer(); });
    audio.addEventListener('loadedmetadata', () => { renderTime(); setPos(); });
    audio.addEventListener('timeupdate', () => {
      renderTime();
      if (Date.now() - lastPosSave > 5000) { lastPosSave = Date.now(); st.lastPos = audio.currentTime; saveSt(); }
    });
    audio.addEventListener('ended', () => next(true));
    audio.addEventListener('error', () => {
      if (!cur || !audio.getAttribute('src')) return;
      MG.toast(`Can't play "${cur.title}" — format not supported`);
      errorRun++;
      if (errorRun < songs.length) setTimeout(() => next(false), 1200);
    });

    initMediaSession();
    showTab(store.get('musicTab', 'songs'));
    renderPlayer();
    renderLinks();
    renderSleep();
    loadLibrary();
    handleShare();
  });
})();
