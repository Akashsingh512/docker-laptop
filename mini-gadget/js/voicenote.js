'use strict';
/* Voice notes that become written notes.
   The phone writes down what you say (its own speech recognition, the same one voice typing uses).
   If the result is clear, it is saved as it is. If it is unclear or long, ChatGPT on the laptop turns
   it into a clean note; the helper uses a Temporary Chat (or ChatGPT signed out) and deletes the chat
   if one was saved. Only the words go to the laptop, never audio. */
(() => {
  const { $, store, esc, uid } = MG;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const LANGS = { 'en-IN': 'English', 'hi-IN': 'हिंदी' };
  const AIMODE = { auto: 'ChatGPT: when needed', always: 'ChatGPT: always', never: 'ChatGPT: never' };
  let lang = store.get('vnLang', 'en-IN');
  let aiMode = store.get('vnAi', 'auto');

  let el = null, rec = null, active = false, paused = false, startedAt = 0, timer = null;
  let fin = '', interim = '', sess = '', sessStats = null, stats = null, quiet = 0;

  // ---------- recognition ----------
  const pick = r => (MG.voice && MG.voice.best ? MG.voice.best(r) : r[0].transcript);
  function listen() {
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
        if (e.error === 'no-speech') { if (++quiet >= 4) { pause(true); paint('Paused: nothing heard. Tap the mic to go on.'); } return; }
        if (e.error === 'aborted' || e.error === 'phrases-not-supported') return;
        active = false;
        paint(e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'Allow the microphone for this app (Chrome › Site settings › Microphone)'
          : e.error === 'network' ? 'Voice notes need internet on the phone' : `The microphone stopped (${e.error})`);
      };
      rec.onend = () => {
        rec = null;
        keep();
        if (active && !paused) setTimeout(() => { if (active && !paused) listen(); }, 80);
        paint();
      };
      rec.start();
    } catch (err) {
      active = false;
      paint("Couldn't start the microphone");
    }
  }
  // fold what this listening session heard into the note
  function keep() {
    const add = [sess, interim].filter(Boolean).join(' ').trim();
    if (add) fin = fin ? fin + ' ' + add : add;
    if (sessStats) {
      stats.conf += sessStats.conf; stats.confW += sessStats.confW; stats.low += sessStats.low; stats.words += sessStats.words;
      if (!sessStats.words && interim) stats.words += interim.split(/\s+/).length;
    }
    sess = ''; interim = ''; sessStats = null;
  }
  function pause(p) {
    paused = p;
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
      <div class="vn-head"><b>Voice note</b><button class="icon-btn" data-vn="cancel" aria-label="Discard">${MG.ic('x')}</button></div>
      <div class="vn-orb"><i></i><i></i><i></i><button class="vn-mic" data-vn="pause" aria-label="Pause or go on">${MG.ic('mic')}</button></div>
      <div class="vn-time" id="vnTime">0:00</div>
      <div class="vn-text" id="vnText"></div>
      <div class="vn-opts"><button class="chip" data-vn="lang" type="button"></button><button class="chip" data-vn="ai" type="button"></button></div>
      <div class="vn-btns"><button class="btn" data-vn="cancel" type="button">Discard</button><button class="btn primary" data-vn="done" type="button">${MG.ic('check')}<span>Save note</span></button></div>
      <p class="mut small vn-foot">Clear notes are saved as you say them. Unclear or long ones are tidied by ChatGPT on the laptop (only the words are sent), and the chat is deleted afterwards. <button class="linkish" data-vn="signin" type="button">Use my ChatGPT account</button></p>
    </div>`;
    document.body.append(el);
    el.addEventListener('click', onClick);
    return el;
  }
  const fmt = s => `${Math.floor(s / 60)}:${MG.pad(Math.floor(s % 60))}`;
  function paint(msg) {
    if (!el) return;
    el.classList.toggle('on', active && !paused);
    el.classList.toggle('paused', paused);
    const said = [fin, sess].filter(Boolean).join(' ');
    $('#vnText').innerHTML = msg ? `<em class="vn-msg">${esc(msg)}</em>` :
      said || interim ? `${esc(said)}${interim ? ` <span class="mid">${esc(interim)}</span>` : ''}` :
      `<em>${paused ? 'Paused. Tap the mic to go on.' : lang === 'hi-IN' ? 'बोलिए… आपकी बात यहाँ लिखी जाएगी' : 'Start speaking… your words appear here'}</em>`;
    const tx = $('#vnText'); tx.scrollTop = tx.scrollHeight;
    el.querySelector('[data-vn="lang"]').innerHTML = `${MG.ic('globe')}<span>${LANGS[lang]}</span>`;
    el.querySelector('[data-vn="ai"]').innerHTML = `${MG.ic('sparkle')}<span>${AIMODE[aiMode]}</span>`;
    el.querySelector('.vn-mic').innerHTML = MG.ic(paused ? 'play' : 'mic');
  }

  function open() {
    if (!SR) { MG.toast("This browser can't write down speech. Use Chrome on the phone."); return; }
    sheet();
    fin = ''; interim = ''; sess = ''; stats = { conf: 0, confW: 0, low: 0, words: 0 }; quiet = 0;
    active = true; paused = false; startedAt = Date.now();
    el.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('open')));
    clearInterval(timer);
    timer = setInterval(() => { if (!paused) $('#vnTime').textContent = fmt((Date.now() - startedAt) / 1000); else startedAt += 250; }, 250);
    $('#vnTime').textContent = '0:00';
    listen();
    paint();
    MG.vibrate(15);
  }
  function close() {
    active = false; paused = false;
    clearInterval(timer);
    try { rec && rec.abort(); } catch (e) { /* stopped */ }
    rec = null;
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
    const text = tidy(fin);
    close();
    if (!text) { MG.toast("Didn't catch anything"); return; }
    save(text, { ...stats });
  }
  async function onClick(e) {
    const b = e.target.closest('[data-vn]');
    if (!b) return;
    const a = b.dataset.vn;
    if (a === 'cancel') {
      const said = [fin, sess, interim].join('').trim();
      if (said && !(await MG.confirm('Discard this voice note?', '', 'Discard', true))) return;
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
      MG.toast({ auto: 'ChatGPT tidies only unclear or long notes', always: 'ChatGPT tidies every voice note', never: 'Voice notes are saved as you say them' }[aiMode], null, null, 2200);
    } else if (a === 'signin') signIn();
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
    if (aiMode === 'always') return 'you asked for it';
    const words = text.split(/\s+/).filter(Boolean).length;
    if (words > 45) return 'long';
    if (st.confW && st.conf / st.confW < 0.78) return 'unclear';
    if (st.low / Math.max(1, words) > 0.15) return 'unclear';
    if (/\b(\S+)(\s+\1\b){2,}/i.test(text)) return 'repeats';
    return '';
  }
  const near = () => MG.laptop && MG.laptop.paired && MG.laptop.paired() && MG.laptop.connected();

  function save(text, st) {
    const why = needsAI(text, st);
    const n = MG.notes.add({ id: uid(), text, raw: text, updated: Date.now(), voice: true, lang, ai: why ? (near() ? 'pending' : 'later') : 'off' });
    if (!why) { MG.toast('Voice note saved', 'Open', () => MG.notes.open(n.id), 3500); return; }
    if (n.ai === 'later') { MG.toast('Saved. ChatGPT will tidy it when the laptop is near.', 'Open', () => MG.notes.open(n.id), 4000); return; }
    MG.toast(why === 'long' ? 'Saved. ChatGPT is turning it into a tidy note…' : 'Saved. ChatGPT is making it clearer…', null, null, 3000);
    tidyNote(n.id);
  }

  // ---------- ChatGPT on the laptop ----------
  let busy = false;
  const queue = [];
  async function tidyNote(id, asked) {
    const n = MG.notes.get(id);
    if (!n) return;
    if (!near()) {
      MG.notes.update(id, { ai: 'later' });
      if (asked) MG.toast('The laptop is not connected. ChatGPT will tidy it when it is near.');
      return;
    }
    if (busy) { if (!queue.includes(id)) queue.push(id); MG.notes.update(id, { ai: 'pending' }); return; }
    busy = true;
    const since = Date.now();
    const input = asked ? n.text : (n.raw || n.text);      // asked from the note: tidy it as it is now
    const edited = !asked && n.text !== (n.raw || n.text);  // you already changed it: don't overwrite
    MG.notes.update(id, { ai: 'pending', aiErr: '' });
    try {
      const r = await MG.laptop.act({ type: 'aitidy', text: input, lang: n.lang || lang });
      const m = r && r.msg;
      if (!m || !(m.title || m.body)) throw new Error('ChatGPT sent back nothing');
      const out = [m.title, m.body].filter(Boolean).join('\n');
      const cur = MG.notes.get(id);
      if (!cur) return;
      const chat = String(m.chat || '');
      const kept = /fail/.test(chat);
      if (cur.updated > since || edited) {
        // you changed the note meanwhile: don't overwrite it, offer ChatGPT's version
        MG.notes.update(id, { ai: 'done', aiText: out, aiChat: chat });
        MG.toast("ChatGPT's version is ready", 'Use it', () => MG.notes.update(id, { text: out, updated: Date.now() }, { text: true }), 6000);
      } else {
        MG.notes.update(id, { text: out, ai: 'done', aiChat: chat, updated: Date.now() }, { text: true });
        if (!kept) MG.toast(`Voice note tidied by ChatGPT · ${chat === 'temporary' ? 'temporary chat, not kept' : chat === 'deleted' ? 'chat deleted' : 'chat not saved'}`, 'Open', () => MG.notes.open(id), 4000);
      }
      if (kept) MG.toast('Tidied, but ChatGPT may have kept the chat. Open ChatGPT on the laptop to delete it.', 'Open it', signIn, 8000);
    } catch (e) {
      const msg = e.network ? "Can't reach the laptop" : String(e.message || e).slice(0, 140);
      MG.notes.update(id, { ai: e.network ? 'later' : 'failed', aiErr: msg });
      MG.toast(e.network ? 'Laptop not reachable. ChatGPT will tidy it later.' : `ChatGPT couldn't tidy it: ${msg}`, /check|sign/i.test(msg) ? 'Open ChatGPT' : null, signIn, 6000);
    } finally {
      busy = false;
      const next = queue.shift();
      if (next) tidyNote(next);
    }
  }
  async function signIn() {
    if (!near()) { MG.toast('Connect to the laptop first'); return; }
    try {
      const r = await MG.laptop.act({ type: 'aiopen' });
      MG.toast((r && r.msg) || 'ChatGPT is open on the laptop', null, null, 6000);
    } catch (e) { MG.toast(e.network ? "Can't reach the laptop" : e.message); }
  }
  async function original(id) {
    const n = MG.notes.get(id);
    if (!n || !n.raw) return;
    const use = await MG.confirm('What you said', n.raw, 'Use this text');
    if (use) MG.notes.update(id, { text: n.raw, ai: 'off', updated: Date.now() }, { text: true });
  }

  // notes waiting for the laptop get tidied once it is near again (one at a time)
  function retry() {
    if (busy || !near() || !MG.notes) return;
    const n = MG.notes.all().find(x => x.voice && (x.ai === 'later' || x.ai === 'pending'));
    if (n) tidyNote(n.id);
  }
  MG.on('lapstats', () => setTimeout(retry, 1500));
  MG.on('start', () => {
    // a tidy that was running when the app closed is tried again later
    if (MG.notes) MG.notes.all().forEach(n => { if (n.voice && n.ai === 'pending') n.ai = 'later'; });
    const b = $('#vnStart');
    if (b) b.onclick = open;
  });

  MG.voicenote = { open, tidy: tidyNote, original, signIn, needsAI };
})();
