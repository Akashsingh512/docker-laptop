/* Quick notes (autosave) + voice notes (MediaRecorder, kept in IndexedDB). */
(() => {
  const { $, $$, store, esc, uid } = MG;
  let notes = store.get('notes', []); // {id, text, updated}
  let openId = null, saveTimer = null, tab = 'text';
  const saveNotes = () => { store.set('notes', notes); MG.emit('noteschange'); };

  function ago(t) {
    const d = new Date(t), now = new Date();
    if (MG.dayKey(d) === MG.dayKey(now)) return MG.fmtTime(d);
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  }

  // ---------- text notes ----------
  // search: every word must be in the note (its text, summary, transcript or what you said)
  let query = '';
  const fold = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const words = () => fold(query).split(/\s+/).filter(Boolean);
  function mark(text, ws) {
    let h = esc(text);
    if (!ws.length) return h;
    const re = new RegExp('(' + ws.map(w => esc(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
    return h.replace(re, '<mark>$1</mark>');
  }
  function snippet(body, ws) {     // the bit of the note around the first match
    const flat = body.replace(/\s+/g, ' ').trim();
    const i = Math.max(...ws.map(w => fold(flat).indexOf(w)).filter(x => x >= 0).concat([-1]).slice(0, 1));
    if (i < 0) return flat.slice(0, 90);
    const sp = flat.lastIndexOf(' ', Math.max(0, i - 24));
    const from = i < 30 || sp < 0 ? 0 : sp + 1;          // start at a word, a little before the match
    return (from ? '…' : '') + flat.slice(from, from + 100);
  }
  function renderList() {
    const ws = words();
    const sorted = [...notes].sort((a, b) => b.updated - a.updated)
      .filter(n => !ws.length || ws.every(w => fold(n.text + ' ' + (n.raw || '')).includes(w)));
    $('#noteList').innerHTML = sorted.map(n => {
      const lines = n.text.trim().split('\n').filter(Boolean);
      const st = n.voice ? VSTATE[n.ai] : '';
      const rest = lines.slice(1).join(' ') + (n.raw && n.raw !== n.text ? ' ' + n.raw : '');
      const hitBody = ws.length && !ws.every(w => fold(lines[0] || '').includes(w));
      const sub = hitBody ? mark(snippet(rest, ws), ws) : st ? `<em>${esc(st)}</em>` : lines[1] ? esc(lines.slice(1).join(' ').slice(0, 90)) : '';
      return `<li class="note${n.voice ? ' vnote' : ''}${n.ai === 'pending' ? ' busy' : ''}" data-id="${n.id}"><button class="note-main"><b>${n.voice ? `<span class="vn-ic">${MG.ic('mic')}</span>` : ''}${mark((lines[0] || 'Empty note').slice(0, 80), ws)}</b>
        <small><span>${esc(ago(n.updated))}</span>${sub ? ' · ' + sub : ''}</small></button></li>`;
    }).join('');
    $('#noteEmpty').hidden = notes.length > 0;
    const none = $('#noteNone');
    if (none) { none.hidden = !(ws.length && !sorted.length && notes.length); none.textContent = `No notes with "${query.trim()}"`; }
    const sb = $('#noteSearchBox');
    if (sb) sb.hidden = notes.length < 2 && !query;
  }
  const VSTATE = { pending: 'ChatGPT is writing it up…', later: 'ChatGPT will write it up when the laptop is near', failed: "ChatGPT couldn't write it up" };
  const CHAT = { temporary: 'temporary chat, not kept by ChatGPT', deleted: 'chat deleted from ChatGPT', 'signed out': 'signed-out chat, saved to no account', 'not saved': 'chat not saved' };
  // the bar above a voice note: how it was made, and Tidy / Original
  function paintVBar(n) {
    const bar = $('#noteVBar');
    if (!bar) return;
    bar.hidden = !(n && n.voice);
    if (bar.hidden) return;
    const why = n.ai === 'done' ? `Written up by ChatGPT${n.aiAcct ? ' (' + n.aiAcct + ')' : ''}${n.aiHeard ? ' from the recording' : ''}${n.aiChat && CHAT[n.aiChat] ? ' · ' + CHAT[n.aiChat] : ''}`
      : n.ai === 'pending' ? (n.audio ? 'Sending the recording to ChatGPT on the laptop…' : 'ChatGPT is writing it up on the laptop…')
      : n.ai === 'later' ? 'ChatGPT will write it up when the laptop is near'
      : n.ai === 'failed' ? `ChatGPT couldn't write it up${n.aiErr ? ': ' + n.aiErr : ''}`
      : 'Saved as you said it';
    const added = MG.voicenote && n.made ? MG.voicenote.madeText(n.made) : '';
    const on = MG.voicenote && MG.voicenote.playing && MG.voicenote.playing() === n.id;
    bar.innerHTML = `<span class="vn-ic">${MG.ic('mic')}</span><small>${esc(why)}${added ? ` · <b>added ${esc(added)}</b>` : ''}</small>` +
      (n.audio ? `<button class="chip" data-vb="play" type="button">${MG.ic(on ? 'pause' : 'play')}<span>${n.secs ? Math.floor(n.secs / 60) + ':' + MG.pad(n.secs % 60) : 'Play'}</span></button>` : '') +
      (n.ai === 'pending' ? '' : `<button class="chip" data-vb="tidy" type="button">${MG.ic('sparkle')}<span>${n.ai === 'done' ? 'Again' : 'Write up with ChatGPT'}</span></button>`) +
      (n.raw && n.raw !== n.text ? `<button class="chip" data-vb="raw" type="button"><span>Original</span></button>` : '') +
      (added ? `<button class="chip" data-vb="untask" type="button">${MG.ic('x')}<span>Remove to-dos</span></button>` : '') +
      (n.check && MG.noteCheck ? (k => `<button class="chip nc-chip${k ? ' warn' : ''}" data-vb="check" type="button">${MG.ic(k ? 'alert' : 'check')}<span>${k ? k + ' to check' : 'Checked'}</span></button>`)(MG.noteCheck.flagged(n.check)) : '');
  }
  function openNote(id) {
    let n = notes.find(x => x.id === id);
    if (!n) { n = { id: uid(), text: '', updated: Date.now(), created: Date.now() }; notes.push(n); }
    openId = n.id;
    $('#notesHome').hidden = true;
    $('#noteEdit').hidden = false;
    $('#noteDel').hidden = false;
    $('#notesTitle').textContent = 'Note';
    $('#noteSaved').textContent = n.text ? 'Saved' : '';
    $('#noteArea').value = n.text;
    paintVBar(n);
    setTimeout(() => { const a = $('#noteArea'); a.focus(); a.setSelectionRange(a.value.length, a.value.length); }, 50);
  }
  function flush() {
    clearTimeout(saveTimer);
    const n = notes.find(x => x.id === openId);
    if (!n) return;
    const v = $('#noteArea').value;
    if (v !== n.text) { n.text = v; n.updated = Date.now(); saveNotes(); }
    $('#noteSaved').textContent = 'Saved';
  }
  function closeNote() {
    flush();
    const n = notes.find(x => x.id === openId);
    if (n && !n.text.trim()) { notes = notes.filter(x => x !== n); saveNotes(); } // drop empty notes
    openId = null;
    $('#noteEdit').hidden = true;
    $('#notesHome').hidden = false;
    $('#noteDel').hidden = true;
    $('#noteSaved').textContent = '';
    $('#notesTitle').textContent = 'Notes';
    $('#noteArea').blur();
    renderList();
  }

  // ---------- for voice notes (voicenote.js) ----------
  MG.notes = {
    add(n) { notes.push(n); saveNotes(); renderList(); return n; },
    get: id => notes.find(x => x.id === id),
    all: () => notes,
    update(id, patch, opts = {}) {
      const n = notes.find(x => x.id === id);
      if (!n) return null;
      Object.assign(n, patch);
      saveNotes();
      if (openId === id) {
        if (opts.text) $('#noteArea').value = n.text;
        paintVBar(n);
      }
      renderList();
      return n;
    },
    mark(id, patch) {      // bookkeeping (backed up, …): no repaint, no new "updated" time
      const n = notes.find(x => x.id === id);
      if (n) { Object.assign(n, patch); store.set('notes', notes); }
    },
    isOpen: id => openId === id,
    open: id => openNote(id)
  };
  async function deleteNote() {
    const n = notes.find(x => x.id === openId);
    if (!n) return;
    openId = null;
    notes = notes.filter(x => x !== n);
    saveNotes();
    $('#noteEdit').hidden = true; $('#notesHome').hidden = false; $('#noteDel').hidden = true;
    $('#noteSaved').textContent = ''; $('#notesTitle').textContent = 'Notes';
    renderList();
    MG.toast('Note deleted', 'Undo', () => { notes.push(n); saveNotes(); renderList(); });
  }

  // ---------- voice notes ----------
  let rec = null, chunks = [], recStart = 0, recTimer = null, stream = null, analyser = null, levelRaf = 0;
  let recs = [];
  const audio = new Audio();
  let playingId = null;
  const fmtDur = s => `${Math.floor(s / 60)}:${MG.pad(Math.floor(s % 60))}`;

  async function loadRecs() {
    try { recs = (await MG.idb.all('recordings')).sort((a, b) => b.created - a.created); } catch (e) { recs = []; }
    renderRecs();
  }
  function renderRecs() {
    if (!window.isSecureContext || !navigator.mediaDevices) {
      $('#recBox').innerHTML = MG.secureHelp('Microphone').replace(/^<div class="card">|<\/div>$/g, '');
    }
    $('#recList').innerHTML = recs.map(r => `<li class="note rec" data-id="${r.id}">
        <button class="rec-play" data-act="play" aria-label="Play">${MG.ic(playingId === r.id && !audio.paused ? 'pause' : 'play')}</button>
        <button class="note-main" data-act="rename"><b>${esc(r.name)}</b><small>${esc(ago(r.created))} · ${fmtDur(r.dur || 0)}</small></button>
        <button class="del" data-act="dl" aria-label="Download">${MG.ic('download')}</button>
        <button class="del" data-act="del" aria-label="Delete">${MG.ic('trash')}</button></li>`).join('');
    $('#recEmpty').hidden = recs.length > 0;
  }
  async function startRec() {
    if (MG.music && MG.music.micStart) MG.music.micStart();
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      MG.toast(e.name === 'NotAllowedError' ? 'Microphone permission was blocked. Allow it in Chrome site settings.' : 'Could not start the microphone');
      if (MG.music && MG.music.micEnd) MG.music.micEnd();
      return;
    }
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
    rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    chunks = [];
    rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = saveRec;
    rec.start(1000);
    recStart = Date.now();
    $('#recBtn').classList.add('on');
    $('#recBtn').innerHTML = MG.ic('stop');
    recTimer = setInterval(() => { $('#recTime').textContent = `Recording · ${fmtDur((Date.now() - recStart) / 1000)}`; }, 250);
    // live level meter
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Uint8Array(analyser.frequencyBinCount);
      const step = () => {
        if (!analyser) { ctx.close(); return; }
        analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
        $('#recLevel').style.width = `${Math.min(100, peak * 1.6)}%`;
        levelRaf = requestAnimationFrame(step);
      };
      step();
    } catch (e) { /* meter is optional */ }
    MG.vibrate(20);
  }
  function stopRec() {
    if (!rec) return;
    if (MG.music && MG.music.micEnd) MG.music.micEnd();
    rec.stop();
    stream.getTracks().forEach(t => t.stop());
    clearInterval(recTimer);
    cancelAnimationFrame(levelRaf);
    analyser = null;
    $('#recLevel').style.width = '0';
    $('#recBtn').classList.remove('on');
    $('#recBtn').innerHTML = MG.ic('mic');
    $('#recTime').textContent = 'Tap to record';
  }
  async function saveRec() {
    const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
    const dur = (Date.now() - recStart) / 1000;
    rec = null;
    if (dur < 0.8 || !blob.size) { MG.toast('Too short — hold on a bit longer'); return; }
    const d = new Date();
    const r = { id: uid(), blob, dur, created: d.getTime(), name: `Voice note ${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}, ${MG.fmtTime(d)}` };
    try { await MG.idb.put('recordings', r); } catch (e) { MG.toast('Could not save the recording (storage full?)'); return; }
    recs.unshift(r);
    renderRecs();
    MG.toast('Voice note saved');
  }
  async function onRecList(e) {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const r = recs.find(x => x.id === b.closest('.rec').dataset.id);
    if (!r) return;
    const act = b.dataset.act;
    if (act === 'play') {
      if (playingId === r.id && !audio.paused) { audio.pause(); renderRecs(); return; }
      if (MG.music && MG.music.audio) MG.music.audio.pause();
      if (audio.src) URL.revokeObjectURL(audio.src);
      audio.src = URL.createObjectURL(r.blob);
      playingId = r.id;
      audio.play().catch(() => MG.toast('Could not play this recording'));
    } else if (act === 'rename') {
      const v = await MG.prompt('Rename voice note', r.name);
      if (v && v.trim()) { r.name = v.trim().slice(0, 80); await MG.idb.put('recordings', r); renderRecs(); }
    } else if (act === 'dl') {
      const ext = (r.blob.type.split('/')[1] || 'webm').split(';')[0];
      const a = document.createElement('a');
      a.href = URL.createObjectURL(r.blob);
      a.download = `${r.name.replace(/[^\w\- ,]/g, '')}.${ext}`;
      document.body.append(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 3000);
    } else if (act === 'del') {
      if (!(await MG.confirm('Delete this voice note?', r.name, 'Delete', true))) return;
      if (playingId === r.id) { audio.pause(); playingId = null; }
      await MG.idb.del('recordings', r.id);
      recs = recs.filter(x => x !== r);
      renderRecs();
    }
  }
  audio.onplay = audio.onpause = audio.onended = () => renderRecs();

  // voice notes go into the backup file too (as base64)
  MG.backupHooks.push({
    name: 'recordings',
    async export() {
      const all = await MG.idb.all('recordings');
      return Promise.all(all.map(r => new Promise(res => {
        const fr = new FileReader();
        fr.onload = () => res({ ...r, blob: undefined, data: fr.result });
        fr.readAsDataURL(r.blob);
      })));
    },
    async import(list) {
      if (!Array.isArray(list)) return;
      for (const r of list) {
        if (!r || !r.data) continue;
        const blob = await (await fetch(r.data)).blob();
        await MG.idb.put('recordings', { id: r.id, name: r.name, dur: r.dur, created: r.created, blob });
      }
    }
  });

  function showTab(t) {
    tab = t;
    $$('#notesSeg button').forEach(b => b.classList.toggle('on', b.dataset.ntab === t));
    $('#notesText').hidden = t !== 'text';
    $('#notesVoice').hidden = t !== 'voice';
    if (t === 'voice') loadRecs();
  }

  MG.views.notes = {
    enter() { renderList(); if (tab === 'voice') loadRecs(); },
    leave() { if (openId) closeNote(); stopRec(); if (MG.voicenote && MG.voicenote.playing()) MG.voicenote.play(MG.voicenote.playing()); }
  };

  MG.on('start', () => {
    $('#noteNew').onclick = () => openNote(null);
    $('#noteList').addEventListener('click', e => { const li = e.target.closest('.note'); if (li) openNote(li.dataset.id); });
    $('#noteArea').addEventListener('input', () => {
      $('#noteSaved').textContent = 'Saving…';
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flush, 400);
    });
    $('#notesBack').onclick = () => (openId ? closeNote() : MG.back());
    $('#noteDel').onclick = deleteNote;
    $('#noteVBar').addEventListener('click', e => {
      const b = e.target.closest('[data-vb]');
      const n = notes.find(x => x.id === openId);
      if (!b || !n) return;
      if (b.dataset.vb !== 'play') flush();
      if (b.dataset.vb === 'tidy' && MG.voicenote) MG.voicenote.tidy(n.id, true);
      if (b.dataset.vb === 'raw') MG.voicenote && MG.voicenote.original(n.id);
      if (b.dataset.vb === 'play' && MG.voicenote) MG.voicenote.play(n.id);
      if (b.dataset.vb === 'untask' && MG.voicenote) MG.voicenote.undoTasks(n.id);
      if (b.dataset.vb === 'check' && MG.noteCheck) MG.noteCheck.open(n.id);
    });
    MG.on('vnplay', () => { const n = notes.find(x => x.id === openId); if (n) paintVBar(n); });
    $('#noteSearch').addEventListener('input', e => { query = e.target.value; renderList(); });
    $('#noteSearchX').onclick = () => { query = ''; $('#noteSearch').value = ''; renderList(); $('#noteSearch').focus(); };
    $('#notesSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.ntab); });
    $('#recBtn').onclick = () => (rec ? stopRec() : startRec());
    $('#recList').addEventListener('click', onRecList);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  });
})();
