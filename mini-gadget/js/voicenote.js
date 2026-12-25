'use strict';
/* Voice notes that become written notes.
   The phone records what you say and also writes it down live (its own speech recognition, the same one
   voice typing uses). Clear, short notes are saved as said. The others go to ChatGPT on the laptop:
   the recording (as a WAV file) and the phone's rough transcript, in a Temporary Chat of your ChatGPT
   account. ChatGPT sends back a title, a summary and a transcript, and the chat is deleted afterwards
   if it was kept. You can add more ChatGPT accounts; each has its own Brave profile on the laptop. */
(() => {
  const { $, store, esc, uid } = MG;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const LANGS = { 'en-IN': 'English', 'hi-IN': 'हिंदी' };
  const AIMODE = { auto: 'ChatGPT: when needed', always: 'ChatGPT: always', never: 'ChatGPT: never' };
  let lang = store.get('vnLang', 'en-IN');
  let aiMode = store.get('vnAi', 'auto');

  let el = null, rec = null, active = false, paused = false, startedAt = 0, timer = null, srDead = false;
  let fin = '', interim = '', sess = '', sessStats = null, stats = null, quiet = 0;
  let mr = null, stream = null, chunks = [], actx = null, lvRaf = 0, peak = 0, recMs = 0, recFrom = 0;

  // ---------- the recording ----------
  async function startAudio() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) return false;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) { stream = null; return false; }
    chunks = []; peak = 0; recMs = 0; recFrom = Date.now();
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find(m => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) || '';
    try {
      mr = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 48000 } : {});
      mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
      mr.start(1000);
    } catch (e) { stopTracks(); return false; }
    try {     // the orb follows your voice, and a silent recording is noticed
      actx = new (window.AudioContext || window.webkitAudioContext)();
      const an = actx.createAnalyser();
      an.fftSize = 512;
      actx.createMediaStreamSource(stream).connect(an);
      const buf = new Uint8Array(an.fftSize);
      const tick = () => {
        an.getByteTimeDomainData(buf);
        let m = 0;
        for (let i = 0; i < buf.length; i++) m = Math.max(m, Math.abs(buf[i] - 128));
        const l = m / 128;
        if (!paused) peak = Math.max(peak, l);
        if (el) el.style.setProperty('--lv', paused ? 0 : Math.min(1, l * 2.2).toFixed(3));
        lvRaf = requestAnimationFrame(tick);
      };
      tick();
    } catch (e) { /* no level meter */ }
    return true;
  }
  function stopTracks() {
    cancelAnimationFrame(lvRaf);
    try { stream && stream.getTracks().forEach(t => t.stop()); } catch (e) { /* stopped */ }
    try { actx && actx.close(); } catch (e) { /* closed */ }
    stream = null; actx = null;
  }
  function stopAudio() {
    return new Promise(res => {
      if (!mr) { stopTracks(); res(null); return; }
      const r = mr;
      mr = null;
      if (!paused) recMs += Date.now() - recFrom;
      const done = () => { stopTracks(); res(chunks.length ? new Blob(chunks, { type: r.mimeType || 'audio/webm' }) : null); };
      if (r.state === 'inactive') { done(); return; }
      r.onstop = done;
      try { r.stop(); } catch (e) { done(); }
      setTimeout(done, 2500);
    });
  }
  function dropAudio() {
    if (mr) { try { mr.onstop = null; mr.stop(); } catch (e) { /* stopped */ } }
    mr = null; chunks = [];
    stopTracks();
  }
  // a WAV file (16 kHz mono) is the safest thing to hand ChatGPT
  async function toWav(blob, secs) {
    const data = await blob.arrayBuffer();
    const rate = secs > 900 ? 8000 : 16000;   // very long notes: keep the file under the laptop's limit
    const ctx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, rate, rate);
    const dec = await ctx.decodeAudioData(data);
    const n = dec.length, ch = dec.numberOfChannels;
    const mix = new Float32Array(n);
    for (let c = 0; c < ch; c++) { const d = dec.getChannelData(c); for (let i = 0; i < n; i++) mix[i] += d[i] / ch; }
    const out = new DataView(new ArrayBuffer(44 + n * 2));
    const w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); out.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
    out.setUint32(24, dec.sampleRate, true); out.setUint32(28, dec.sampleRate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
    w(36, 'data'); out.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) { const v = Math.max(-1, Math.min(1, mix[i])); out.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true); }
    return new Blob([out.buffer], { type: 'audio/wav' });
  }
  const b64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });

  // ---------- live words (speech recognition) ----------
  const pick = r => (MG.voice && MG.voice.best ? MG.voice.best(r) : r[0].transcript);
  function listen() {
    if (!SR || srDead) return;
    try {
      rec = new SR();
      rec.lang = lang;
      rec.interimResults = true;
      rec.continuous = true;
      rec.maxAlternatives = 3;
      const ph = MG.voice && MG.voice.phrases && MG.voice.phrases();
      if (ph && 'phrases' in rec) { try { rec.phrases = ph; } catch (e) { /* not here */ } }
      sess = ''; sessStats = { conf: 0, confW: 0, low: 0, words: 0 };
      rec.onresult = e => {
        // some phones repeat everything said so far in every result: keep the longest version only
        const parts = [];
        let mid = '';
        const st = { conf: 0, confW: 0, low: 0, words: 0 };
        for (let i = 0; i < e.results.length; i++) {
          const r = e.results[i], t = pick(r).trim();
          if (!t) continue;
          if (!r.isFinal) { mid += (mid ? ' ' : '') + t; continue; }
          const so = parts.join(' ');
          if (parts.length && norm(t).startsWith(norm(so))) parts.splice(0, parts.length, t);
          else if (!(parts.length && norm(so).endsWith(norm(t)))) parts.push(t);
          const w = t.split(/\s+/).length, c = r[0].confidence || 0;
          st.words += w;
          if (c > 0) { st.conf += c * w; st.confW += w; if (c < 0.6) st.low += w; }
        }
        sess = parts.join(' ');
        sessStats = st;
        if (mid && sess && norm(mid).startsWith(norm(sess))) mid = mid.slice(sess.length).trim();
        interim = mid;
        quiet = 0;
        el && el.classList.add('talk');
        clearTimeout(listen.t); listen.t = setTimeout(() => el && el.classList.remove('talk'), 500);
        paint();
      };
      rec.onerror = e => {
        if (e.error === 'no-speech') { if (++quiet >= 4 && !mr) { pause(true); paint('Paused: nothing heard. Tap the mic to go on.'); } return; }
        if (e.error === 'aborted' || e.error === 'phrases-not-supported') return;
        if (mr) { srDead = true; paint(); return; }      // the recording goes on; ChatGPT writes it down
        active = false;
        paint(e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'Allow the microphone for this app (Chrome › Site settings › Microphone)'
          : e.error === 'network' ? 'Voice notes need internet on the phone' : `The microphone stopped (${e.error})`);
      };
      rec.onend = () => {
        rec = null;
        keep();
        if (active && !paused && !srDead) setTimeout(() => { if (active && !paused) listen(); }, 80);
        paint();
      };
      rec.start();
    } catch (err) {
      if (mr) { srDead = true; paint(); return; }
      active = false;
      paint("Couldn't start the microphone");
    }
  }
  // fold what this listening session heard into the note
  function keep() {
    const add = [sess, interim].filter(Boolean).join(' ').trim();
    if (add) fin = fin ? fin + ' ' + add : add;
    if (sessStats && stats) {
      stats.conf += sessStats.conf; stats.confW += sessStats.confW; stats.low += sessStats.low; stats.words += sessStats.words;
      if (!sessStats.words && interim) stats.words += interim.split(/\s+/).length;
    }
    sess = ''; interim = ''; sessStats = null;
  }
  function pause(p) {
    paused = p;
    if (mr) {
      try {
        if (p && mr.state === 'recording') { mr.pause(); recMs += Date.now() - recFrom; }
        if (!p && mr.state === 'paused') { mr.resume(); recFrom = Date.now(); }
      } catch (e) { /* not supported */ }
    }
    if (p) { try { rec && rec.stop(); } catch (e) { /* stopped */ } }
    else if (active && !rec) listen();
    paint();
  }

  // ---------- the sheet ----------
  function sheet() {
    if (el) return el;
    el = document.createElement('div');
    el.className = 'vn-sheet';
    el.id = 'vnSheet';
    el.hidden = true;
    el.innerHTML = `<div class="vn-panel" role="dialog" aria-label="Voice note">
      <div class="vn-head"><b>Voice note</b><span class="vn-rec" id="vnRec" hidden><i></i>REC</span><button class="icon-btn" data-vn="cancel" aria-label="Discard">${MG.ic('x')}</button></div>
      <div class="vn-orb"><i></i><i></i><i></i><button class="vn-mic" data-vn="pause" aria-label="Pause or go on">${MG.ic('mic')}</button></div>
      <div class="vn-time" id="vnTime">0:00</div>
      <div class="vn-text" id="vnText"></div>
      <div class="vn-opts"><button class="chip" data-vn="lang" type="button"></button><button class="chip" data-vn="ai" type="button"></button><button class="chip" data-vn="acct" type="button"></button></div>
      <div class="vn-btns"><button class="btn" data-vn="cancel" type="button">Discard</button><button class="btn primary" data-vn="done" type="button">${MG.ic('check')}<span>Save note</span></button></div>
      <p class="mut small vn-foot">Clear notes are saved as you say them. Unclear or long ones go to ChatGPT on the laptop with the recording, for a summary and a transcript; the chat is deleted afterwards.</p>
    </div>`;
    document.body.append(el);
    el.addEventListener('click', onClick);
    return el;
  }
  const fmt = s => `${Math.floor(s / 60)}:${MG.pad(Math.floor(s % 60))}`;
  const acctName = () => { const a = store.get('vnAccts', null); const c = a && a.accounts.find(x => x.id === (store.get('vnAcct', '') || a.current)); return c ? c.name : 'ChatGPT account'; };
  function paint(msg) {
    if (!el) return;
    el.classList.toggle('on', active && !paused);
    el.classList.toggle('paused', paused);
    $('#vnRec').hidden = !mr;
    const said = [fin, sess].filter(Boolean).join(' ');
    $('#vnText').innerHTML = msg ? `<em class="vn-msg">${esc(msg)}</em>` :
      said || interim ? `${esc(said)}${interim ? ` <span class="mid">${esc(interim)}</span>` : ''}` :
      `<em>${paused ? 'Paused. Tap the mic to go on.' : srDead ? 'Recording… ChatGPT will write it down on the laptop.' : lang === 'hi-IN' ? 'बोलिए… आपकी बात यहाँ लिखी जाएगी' : 'Start speaking… your words appear here'}</em>`;
    const tx = $('#vnText'); tx.scrollTop = tx.scrollHeight;
    el.querySelector('[data-vn="lang"]').innerHTML = `${MG.ic('globe')}<span>${LANGS[lang]}</span>`;
    el.querySelector('[data-vn="ai"]').innerHTML = `${MG.ic('sparkle')}<span>${AIMODE[aiMode]}</span>`;
    el.querySelector('[data-vn="acct"]').innerHTML = `${MG.ic('user')}<span>${esc(acctName())}</span>`;
    el.querySelector('.vn-mic').innerHTML = MG.ic(paused ? 'play' : 'mic');
  }

  async function open() {
    if (!SR && !window.MediaRecorder) { MG.toast("This browser can't record. Use Chrome on the phone."); return; }
    sheet();
    fin = ''; interim = ''; sess = ''; stats = { conf: 0, confW: 0, low: 0, words: 0 }; quiet = 0; srDead = !SR;
    active = true; paused = false; startedAt = Date.now();
    el.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('open')));
    clearInterval(timer);
    timer = setInterval(() => { if (!paused) $('#vnTime').textContent = fmt((Date.now() - startedAt) / 1000); else startedAt += 250; }, 250);
    $('#vnTime').textContent = '0:00';
    paint();
    MG.vibrate(15);
    if (MG.music && MG.music.micStart) MG.music.micStart();
    await startAudio();
    if (!active) { dropAudio(); return; }      // closed while the microphone was starting
    listen();
    paint();
    if (MG.laptop && MG.laptop.paired && MG.laptop.paired()) refreshAccounts();
  }
  function close() {
    active = false; paused = false;
    clearInterval(timer);
    try { rec && rec.abort(); } catch (e) { /* stopped */ }
    rec = null;
    dropAudio();
    if (MG.music && MG.music.micEnd) MG.music.micEnd();
    if (!el) return;
    el.classList.remove('open');
    setTimeout(() => { if (!el.classList.contains('open')) el.hidden = true; }, 300);
  }
  async function finish() {
    active = false;
    if (rec) {
      await new Promise(res => { const r = rec; r.addEventListener('end', res, { once: true }); try { r.stop(); } catch (e) { res(); } setTimeout(res, 1500); });
    }
    keep(); // anything heard but not folded in yet (also if the recogniser never said it ended)
    let blob = await stopAudio();
    const secs = Math.round(recMs / 1000) || Math.round((Date.now() - startedAt) / 1000);
    const text = tidy(fin);
    // some phones give the microphone to speech recognition only: then the recording is silence
    if (blob && peak < 0.015 && text) blob = null;
    close();
    if (!text && !blob) { MG.toast("Didn't catch anything"); return; }
    save(text, { ...stats }, blob, secs);
  }
  async function onClick(e) {
    const b = e.target.closest('[data-vn]');
    if (!b) return;
    const a = b.dataset.vn;
    if (a === 'cancel') {
      const said = [fin, sess, interim].join('').trim();
      if ((said || chunks.length > 2) && !(await MG.confirm('Discard this voice note?', '', 'Discard', true))) return;
      close();
    } else if (a === 'done') finish();
    else if (a === 'pause') pause(!paused);
    else if (a === 'lang') {
      lang = lang === 'en-IN' ? 'hi-IN' : 'en-IN';
      store.set('vnLang', lang);
      if (rec) { keep(); try { rec.abort(); } catch (er) { /* restarted by onend */ } }
      paint();
    } else if (a === 'ai') {
      aiMode = { auto: 'always', always: 'never', never: 'auto' }[aiMode];
      store.set('vnAi', aiMode);
      paint();
      MG.toast({ auto: 'ChatGPT writes up only unclear or long notes', always: 'ChatGPT writes up every voice note', never: 'Voice notes are saved as you say them' }[aiMode], null, null, 2200);
    } else if (a === 'acct') accounts();
  }

  // spoken punctuation, your word fixes, capitals
  function tidy(t) {
    t = String(t || '').replace(/\s+/g, ' ').trim();
    if (!t) return '';
    if (MG.voice && MG.voice.tidy) t = MG.voice.tidy(t, lang);
    t = t.replace(/\s+([,.?!।])/g, '$1').replace(/[ \t]+/g, ' ').trim();
    if (lang !== 'hi-IN') t = t.replace(/(^|[.?!]\s+|\n)([a-z])/g, (m, p, c) => p + c.toUpperCase());
    return t;
  }

  // ---------- clear enough, or ChatGPT? ----------
  function needsAI(text, st) {
    if (aiMode === 'never') return '';
    if (!text) return 'no words';
    if (aiMode === 'always') return 'you asked for it';
    const words = text.split(/\s+/).filter(Boolean).length;
    if (words > 45) return 'long';
    if (st.confW && st.conf / st.confW < 0.78) return 'unclear';
    if (st.low / Math.max(1, words) > 0.15) return 'unclear';
    if (/\b(\S+)(\s+\1\b){2,}/i.test(text)) return 'repeats';
    return '';
  }
  const near = () => MG.laptop && MG.laptop.paired && MG.laptop.paired() && MG.laptop.connected();

  async function save(text, st, blob, secs) {
    const id = uid();
    let audio = false;
    if (blob) {
      try { await MG.idb.put('vnaudio', { id, blob, secs, created: Date.now() }); audio = true; } catch (e) { MG.toast("Couldn't keep the recording (storage full?)"); }
    }
    const why = needsAI(text, st);
    const shown = text || `Voice note · ${fmt(secs)}`;
    const n = MG.notes.add({ id, text: shown, raw: text, updated: Date.now(), created: Date.now(), voice: true, lang, audio, secs, ai: why ? (near() ? 'pending' : 'later') : 'off' });
    if (!why) { MG.toast('Voice note saved', 'Open', () => MG.notes.open(n.id), 3500); return; }
    if (n.ai === 'later') { MG.toast('Saved. ChatGPT will write it up when the laptop is near.', 'Open', () => MG.notes.open(n.id), 4000); return; }
    MG.toast(audio ? 'Saved. Sending the recording to ChatGPT on the laptop…' : 'Saved. ChatGPT is making it clearer…', null, null, 3000);
    tidyNote(n.id);
  }

  // ---------- ChatGPT on the laptop ----------
  let busy = false;
  const queue = [];
  const CHATS = { temporary: 'temporary chat, not kept', deleted: 'chat deleted', 'signed out': 'signed-out chat, saved to no account' };
  async function tidyNote(id, asked) {
    const n = MG.notes.get(id);
    if (!n) return;
    if (!near()) {
      MG.notes.update(id, { ai: 'later' });
      if (asked) MG.toast('The laptop is not connected. ChatGPT will write it up when it is near.');
      return;
    }
    if (busy) { if (!queue.includes(id)) queue.push(id); MG.notes.update(id, { ai: 'pending' }); return; }
    busy = true;
    const since = Date.now();
    const typed = n.text !== (n.raw || n.text) && !/^Voice note · \d/.test(n.text);
    const input = asked && typed ? n.text : (n.raw || '');     // asked from the note: use it as it is now
    const edited = !asked && typed;                            // you already changed it: don't overwrite
    MG.notes.update(id, { ai: 'pending', aiErr: '' });
    try {
      const acct = store.get('vnAcct', '') || undefined;
      let r = null;
      const rec = n.audio ? await MG.idb.get('vnaudio', id).catch(() => null) : null;
      if (rec && rec.blob) {
        let wav = null;
        try { wav = await toWav(rec.blob, rec.secs || n.secs || 0); } catch (e) { wav = null; }
        if (wav) {
          try {
            // ChatGPT's Dictate hears the recording in real time on the laptop, then writes the summary
            const secs = rec.secs || n.secs || 60;
            r = await MG.laptop.post('/api/ainote', { text: input, lang: n.lang || lang, account: acct, audio: await b64(wav) }, 150000 + secs * 1700);
          } catch (e) {
            if (!/not found/i.test(e.message || '')) throw e;     // an older laptop helper: send the words only
          }
        }
      }
      if (!r) {
        if (!input) throw new Error('Update the laptop helper to send recordings');
        r = await MG.laptop.act({ type: 'aitidy', text: input, lang: n.lang || lang, account: acct });
      }
      const m = r && r.msg;
      if (!m || !(m.title || m.body || m.summary || m.transcript)) throw new Error('ChatGPT sent back nothing');
      const sum = m.summary != null ? m.summary : m.body;
      const out = [m.title, sum, m.transcript ? `\nTranscript:\n${m.transcript}` : ''].filter(Boolean).join('\n').replace(/\n{3,}/g, '\n\n');
      const cur = MG.notes.get(id);
      if (!cur) return;
      const chat = String(m.chat || '');
      const kept = /fail/.test(chat);
      const info = { ai: 'done', aiChat: chat, aiHeard: !!m.heard, aiAudio: m.audio || '', aiAcct: m.account || '' };
      if (m.dictated && !cur.raw) info.raw = m.dictated;      // "Original" then shows exactly what Dictate heard
      const made = makeTasks(id, m);
      const madeTxt = madeText(made);
      if (cur.updated > since || edited) {
        // you changed the note meanwhile: don't overwrite it, offer ChatGPT's version
        MG.notes.update(id, { ...info, aiText: out });
        MG.toast("ChatGPT's version is ready", 'Use it', () => MG.notes.update(id, { text: out, updated: Date.now() }, { text: true }), 6000);
      } else {
        MG.notes.update(id, { ...info, text: out, updated: Date.now() }, { text: true });
        if (!kept) {
          const how = m.heard ? 'from your recording' : m.audio === 'signed out' ? 'from the words (sign in to send recordings)' : n.audio && m.audio && m.audio !== 'none' ? "from the phone's words (the recording didn't go through)" : '';
          if (made && made.flagged) MG.toast(`Written up ${how}${madeTxt ? ' · added ' + madeTxt : ''} · ${made.flagged} to check`.replace('  ', ' '), 'Check', () => MG.noteCheck.open(id), 8000);
          else if (madeTxt) MG.toast(`Written up by ChatGPT ${how} · added ${madeTxt}`.replace('  ', ' '), 'Undo', () => undoTasks(id), 7000);
          else MG.toast(`Written up by ChatGPT ${how} · ${CHATS[chat] || 'chat not saved'}`.replace('  ', ' '), 'Open', () => MG.notes.open(id), 5000);
        }
      }
      if (kept) MG.toast('Done, but ChatGPT may have kept the chat. Open ChatGPT on the laptop to delete it.', 'Open it', () => signIn(), 8000);
    } catch (e) {
      const msg = e.network ? "Can't reach the laptop" : String(e.message || e).slice(0, 160);
      MG.notes.update(id, { ai: e.network ? 'later' : 'failed', aiErr: msg });
      MG.toast(e.network ? 'Laptop not reachable. ChatGPT will write it up later.' : `ChatGPT couldn't do it: ${msg}`, /check|sign/i.test(msg) ? 'Sign in' : null, () => signIn(), 6000);
    } finally {
      busy = false;
      const next = queue.shift();
      if (next) tidyNote(next);
    }
  }

  // ---------- to-dos and reminders from the write-up ----------
  // "[ ] …" lines of the summary go to To-do; things said for a time or day go to Reminders.
  // Writing the note up again replaces what the earlier write-up added (unless you ticked it off).
  function makeTasks(id, m) {
    const n = MG.notes.get(id);
    if (!n) return null;
    if (n.made) { MG.todos && MG.todos.remove(n.made.todos || []); MG.reminders && MG.reminders.remove(n.made.rems || []); }
    // check everything against the exact words that were heard
    const check = MG.noteCheck ? MG.noteCheck.verify(m, m.transcript || n.raw || '') : { todos: [], rems: [], points: [], heard: '' };
    const auto = MG.settings.vnTasks !== false;
    const okT = auto ? check.todos.filter(x => x.ok).slice(0, 20) : [];
    const okR = auto ? check.rems.filter(x => x.ok).slice(0, 10) : [];
    const made = {
      todos: okT.length && MG.todos && MG.todos.add ? MG.todos.add(okT.map(x => x.text), id) : [],
      rems: okR.length && MG.reminders && MG.reminders.add ? MG.reminders.add(okR.map(x => ({ text: x.text, at: x.at })), id) : []
    };
    okT.forEach((x, i) => { x.added = true; x.id = made.todos[i]; });
    okR.forEach((x, i) => { x.added = true; x.id = made.rems[i]; });
    MG.notes.mark(id, { made, check });
    made.flagged = MG.noteCheck ? MG.noteCheck.flagged(check) : 0;
    return made;
  }
  const plural = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
  function madeText(made) {
    if (!made || !made.todos) return '';
    return [made.todos.length ? plural(made.todos.length, 'to-do') : '', made.rems.length ? plural(made.rems.length, 'reminder') : ''].filter(Boolean).join(' and ');
  }
  function undoTasks(id) {
    const n = MG.notes.get(id);
    if (!n || !n.made) return;
    MG.todos && MG.todos.remove(n.made.todos || []);
    MG.reminders && MG.reminders.remove(n.made.rems || []);
    MG.notes.mark(id, { made: { todos: [], rems: [] } });
    MG.notes.update(id, {});
    MG.toast('Took the to-dos and reminders back');
  }

  // ---------- ChatGPT accounts (each one is its own Brave profile on the laptop) ----------
  async function refreshAccounts() {
    try {
      const a = await MG.laptop.get('/api/aiaccounts', 4000);
      if (a && a.accounts) { store.set('vnAccts', a); if (!a.accounts.some(x => x.id === store.get('vnAcct', ''))) store.set('vnAcct', a.current); paint(); }
      return a;
    } catch (e) { return null; }
  }
  const hide = w => { const m = /^([^@]{1,3})[^@]*(@.*)$/.exec(w || ''); return m ? m[1] + '…' + m[2] : w; };
  async function waitSignIn(id, name) {
    const ok = await MG.confirm(`Sign in: ${name}`, 'ChatGPT is open on the laptop in its own Brave window. Sign in there (Google, Apple or email), then tap Done.', 'Done');
    if (!ok) return;
    MG.toast('Checking…', null, null, 1500);
    try {
      const r = await MG.laptop.act({ type: 'aicheck', account: id });
      const m = r.msg || {};
      if (m.accounts) store.set('vnAccts', m);
      paint();
      MG.toast(m.who ? `${name}: signed in as ${hide(m.who)}` : `${name} is not signed in yet. Tap the account to try again.`, null, null, 4500);
    } catch (e) { MG.toast(e.network ? "Can't reach the laptop" : e.message); }
  }
  async function signIn(id) {
    if (!near()) { MG.toast('Connect to the laptop first'); return; }
    const a = store.get('vnAccts', null);
    id = id || store.get('vnAcct', '') || (a && a.current) || undefined;
    const name = (a && (a.accounts.find(x => x.id === id) || {}).name) || 'ChatGPT';
    try { await MG.laptop.act({ type: 'aiopen', account: id }); } catch (e) { MG.toast(e.network ? "Can't reach the laptop" : e.message); return; }
    waitSignIn(id, name);
  }
  async function accounts() {
    if (!near()) { MG.toast('Connect to the laptop to choose a ChatGPT account'); return; }
    const a = await refreshAccounts();
    if (!a) { MG.toast('Update the laptop helper to use your ChatGPT accounts'); return; }
    const cur = store.get('vnAcct', '') || a.current;
    const items = [{ header: 'Voice notes use' }, ...a.accounts.map(x => ({ v: 'use', acc: x, label: x.name,
      sub: x.who ? `Signed in as ${hide(x.who)}` : 'Not signed in: recordings need an account',
      icon: `<span class="fl-pic">${MG.ic(x.id === cur ? 'check' : 'user')}</span>` })),
      { v: 'add', label: 'Add another ChatGPT account', icon: `<span class="fl-pic">${MG.ic('plus')}</span>` },
      { v: 'signin', label: 'Sign in or switch login', sub: 'Opens this account\'s ChatGPT window on the laptop', icon: `<span class="fl-pic">${MG.ic('laptop')}</span>` }];
    if (a.accounts.length > 1) items.push({ v: 'remove', label: 'Remove an account', icon: `<span class="fl-pic">${MG.ic('trash')}</span>` });
    const it = await MG.pick('ChatGPT accounts', items, { short: true });
    if (!it) return;
    try {
      if (it.v === 'use') {
        store.set('vnAcct', it.acc.id);
        MG.laptop.act({ type: 'aiaccount', op: 'use', id: it.acc.id }).catch(() => {});
        paint();
        if (!it.acc.who) signIn(it.acc.id);
        else MG.toast(`Voice notes use ${it.acc.name}`);
      } else if (it.v === 'add') {
        const name = await MG.prompt('Name for this account', '', 'e.g. Work');
        if (name == null) return;
        const r = await MG.laptop.act({ type: 'aiaccount', op: 'add', name });
        const m = r.msg || {};
        store.set('vnAccts', m); store.set('vnAcct', m.current);
        paint();
        waitSignIn(m.current, (m.accounts.find(x => x.id === m.current) || {}).name || name);
      } else if (it.v === 'signin') signIn(cur);
      else if (it.v === 'remove') {
        const r = await MG.pick('Remove which account?', a.accounts.map(x => ({ acc: x, label: x.name, sub: x.who ? hide(x.who) : 'not signed in', icon: `<span class="fl-pic">${MG.ic('trash')}</span>` })), { short: true });
        if (!r || !(await MG.confirm(`Remove ${r.acc.name}?`, 'Its ChatGPT login is removed from the laptop. Your ChatGPT account itself stays as it is.', 'Remove', true))) return;
        const res = await MG.laptop.act({ type: 'aiaccount', op: 'remove', id: r.acc.id });
        store.set('vnAccts', res.msg); if (store.get('vnAcct', '') === r.acc.id) store.set('vnAcct', res.msg.current);
        paint();
        MG.toast(`${r.acc.name} removed`);
      }
    } catch (e) { MG.toast(e.network ? "Can't reach the laptop" : e.message); }
  }

  async function original(id) {
    const n = MG.notes.get(id);
    if (!n || !n.raw) return;
    const use = await MG.confirm('What the phone heard', n.raw, 'Use this text');
    if (use) MG.notes.update(id, { text: n.raw, ai: 'off', updated: Date.now() }, { text: true });
  }
  // play the recording of a note
  let player = null;
  async function play(id) {
    if (player) { const p = player; player = null; p.pause(); URL.revokeObjectURL(p.src); MG.emit('vnplay', null); if (p.dataset.id === id) return; }
    const r = await MG.idb.get('vnaudio', id).catch(() => null);
    if (!r || !r.blob) { MG.toast('The recording is not on this phone'); return; }
    const a = new Audio(URL.createObjectURL(r.blob));
    a.dataset.id = id;
    a.onended = () => { if (player === a) { player = null; URL.revokeObjectURL(a.src); MG.emit('vnplay', null); } };
    player = a;
    a.play().catch(() => MG.toast("Couldn't play it"));
    MG.emit('vnplay', id);
  }
  const playing = () => (player ? player.dataset.id : null);

  // notes waiting for the laptop get written up once it is near again (one at a time)
  function retry() {
    if (busy || !near() || !MG.notes) return;
    const n = MG.notes.all().find(x => x.voice && (x.ai === 'later' || x.ai === 'pending'));
    if (n) tidyNote(n.id);
  }
  MG.on('lapstats', () => setTimeout(retry, 1500));
  MG.on('start', () => {
    // a write-up that was running when the app closed is tried again later
    if (MG.notes) MG.notes.all().forEach(n => { if (n.voice && n.ai === 'pending') n.ai = 'later'; });
    // notes that failed with the old upload way (2.27) go again, now through ChatGPT's Dictate
    if (MG.notes) MG.notes.all().forEach(n => { if (n.voice && n.ai === 'failed' && /did not take the recording|took too long/.test(n.aiErr || '')) n.ai = 'later'; });
    const b = $('#vnStart');
    if (b) b.onclick = open;
    // recordings of deleted notes are removed (a while later, after the Undo)
    setTimeout(async () => {
      try {
        const ids = new Set(MG.notes.all().map(n => n.id));
        const all = await MG.idb.all('vnaudio');
        for (const r of all) if (!ids.has(r.id)) await MG.idb.del('vnaudio', r.id);
      } catch (e) { /* no storage */ }
    }, 20000);
  });

  MG.voicenote = { open, tidy: tidyNote, original, signIn, accounts, needsAI, play, playing, undoTasks, madeText };
})();
