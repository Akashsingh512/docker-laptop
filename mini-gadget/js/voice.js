// Voice typing: speak on the phone, the words are typed into the app in front on the laptop.
// Uses Chrome's speech recognition (needs internet on the phone). English (India) or Hindi.
// Accuracy: the mic keeps listening through pauses (no words lost while it restarts), your own
// "words it gets wrong" list fixes and steers the result, and in review mode you can edit before typing.
(() => {
  const { $, store, esc } = MG;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const Phrase = window.SpeechRecognitionPhrase;
  const LANGS = [['en-IN', 'English'], ['hi-IN', 'हिंदी']];
  let lang = store.get('voiceLang', 'en-IN');
  let live = store.get('voiceLive', true), enterAfter = store.get('voiceEnter', false);
  let words = store.get('voiceWords', []);            // [{ from: 'cloud code', to: 'Claude Code' }]
  let noPhrases = store.get('voiceNoPhrases', false);  // this phone's Chrome can't take a word list
  let rec = null, active = false, pressStart = 0, pressStarted = false, quiet = 0;
  let typed = '', lastChunk = '', pending = '', interim = '', queue = Promise.resolve(), sessionTyped = false, sessDone = '';

  const lap = () => MG.laptop;
  const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const wordsOf = s => norm(s).split(' ').filter(Boolean);

  function sheet() {
    if ($('#vcSheet')) return $('#vcSheet');
    const el = document.createElement('div');
    el.className = 'vol-sheet vc-sheet';
    el.id = 'vcSheet';
    el.hidden = true;
    el.innerHTML = `<div class="vs-panel" role="dialog" aria-labelledby="vcTitle">
      <div class="vs-head"><b id="vcTitle">Voice typing</b><button class="icon-btn" data-vc="close" aria-label="Close">${MG.ic('x')}</button></div>
      <div class="vc-body">
        <div class="vc-left">
          <button class="vc-mic" id="vcMic" aria-label="Talk">${MG.ic('mic')}</button>
          <div class="vc-state" id="vcState"></div>
        </div>
        <div class="vc-right">
          <div class="seg mini" id="vcLang">${LANGS.map(([k, n]) => `<button data-lang="${k}">${n}</button>`).join('')}</div>
          <div class="vc-text" id="vcText"></div>
          <textarea class="vc-edit" id="vcEdit" placeholder="Speak, then fix anything here before it's typed" hidden></textarea>
          <div class="vc-row">
            <button class="chip" data-vc="undo">${MG.ic('back')}<span>Undo last</span></button>
            <button class="chip" data-vc="space"><span>Space</span></button>
            <button class="chip" data-vc="enter"><span>Enter ↵</span></button>
            <button class="chip" data-vc="words">${MG.ic('edit')}<span>Fix words</span></button>
          </div>
          <div class="vc-words" id="vcWords" hidden></div>
          <button class="btn primary wide" data-vc="send" id="vcSend" hidden>Type it on the laptop</button>
          <label class="vc-opt"><input type="checkbox" id="vcLive"><span>Type while I speak</span></label>
          <label class="vc-opt"><input type="checkbox" id="vcEnter"><span>Press Enter when I stop (send to an AI chat)</span></label>
        </div>
      </div></div>`;
    document.body.appendChild(el);
    el.addEventListener('click', onClick);
    const mic = $('#vcMic');
    mic.addEventListener('pointerdown', micDown);
    ['pointerup', 'pointercancel'].forEach(ev => mic.addEventListener(ev, micUp));
    mic.addEventListener('contextmenu', e => e.preventDefault());
    $('#vcLive').onchange = e => { live = e.target.checked; store.set('voiceLive', live); paint(); };
    $('#vcEnter').onchange = e => { enterAfter = e.target.checked; store.set('voiceEnter', enterAfter); };
    $('#vcEdit').addEventListener('input', e => { pending = e.target.value; $('#vcSend').hidden = !pending.trim(); });
    return el;
  }

  function open() {
    const el = sheet();
    $('#vcLive').checked = live;
    $('#vcEnter').checked = enterAfter;
    typed = ''; lastChunk = ''; pending = ''; interim = '';
    $('#vcWords').hidden = true;
    if (MG.music && MG.music.micStart) MG.music.micStart();
    el.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('open')));
    paint(SR ? '' : "This phone's browser can't do voice typing. Use Chrome.");
  }
  function close() {
    stop();
    if (MG.music && MG.music.micEnd) MG.music.micEnd();
    const el = $('#vcSheet');
    if (!el) return;
    el.classList.remove('open');
    setTimeout(() => { if (!el.classList.contains('open')) el.hidden = true; }, 330);
  }

  function paint(msg) {
    if (!$('#vcSheet')) return;
    $('#vcMic').classList.toggle('on', active);
    $('#vcState').textContent = msg || (active ? 'Listening… tap to stop' : 'Tap to talk, or hold while you speak');
    [...$('#vcLang').children].forEach(b => b.classList.toggle('on', b.dataset.lang === lang));
    const edit = $('#vcEdit'), box = $('#vcText');
    edit.hidden = live;
    if (live) {
      box.classList.remove('mini');
      box.innerHTML = typed || interim
        ? `${esc(typed)}<i>${esc(interim ? (typed && !/\s$/.test(typed) ? ' ' : '') + interim : '')}</i>`
        : '<span class="mut">Speak and your words are typed into the app in front on the laptop.</span>';
    } else {
      if (document.activeElement !== edit && edit.value !== pending) edit.value = pending;
      box.classList.add('mini');
      box.innerHTML = interim ? `<i>${esc(interim)}</i>` : '<span class="mut">Speak, fix the text if needed, then tap "Type it".</span>';
    }
    box.scrollTop = 1e6;
    $('#vcSend').hidden = live || !pending.trim();
  }

  // ---------- talking ----------
  function micDown(e) {
    e.preventDefault();
    if (!SR) return;
    if (active) { pressStarted = false; stop(); return; }
    pressStarted = true; pressStart = Date.now();
    start();
  }
  function micUp() {
    if (pressStarted && active && Date.now() - pressStart > 650) stop();   // held down: stop on release
    pressStarted = false;
  }
  function start() {
    if (!lap() || !lap().paired()) { paint('Connect the laptop first'); return; }
    active = true; quiet = 0; sessionTyped = false;
    MG.vibrate(15);
    listen();
    paint();
  }
  // the alternative that has one of your words in it, else the recogniser's first choice
  function best(r) {
    if (r.length > 1 && words.length) {
      for (let k = 0; k < r.length; k++) {
        const t = norm(r[k].transcript);
        if (words.some(w => w.to && t.includes(norm(w.to)))) return r[k].transcript;
      }
    }
    return r[0].transcript;
  }
  function listen() {
    try {
      rec = new SR();
      rec.lang = lang;
      rec.interimResults = true;
      rec.continuous = true;             // keep listening through pauses: no words lost restarting
      rec.maxAlternatives = 3;
      if (!noPhrases && Phrase && words.length && 'phrases' in rec) {
        try { rec.phrases = words.filter(w => w.to).slice(0, 50).map(w => new Phrase(w.to, 5)); } catch (e) { /* not supported here */ }
      }
      sessDone = '';
      rec.onresult = e => {
        // Some phones repeat everything said so far in each result: keep the longest version only
        const parts = [];
        let mid = '';
        for (let i = 0; i < e.results.length; i++) {
          const r = e.results[i], t = best(r).trim();
          if (!t) continue;
          if (!r.isFinal) { mid += (mid ? ' ' : '') + t; continue; }
          const so = parts.join(' ');
          if (parts.length && norm(t).startsWith(norm(so))) parts.splice(0, parts.length, t);
          else if (!(parts.length && norm(so).endsWith(norm(t)))) parts.push(t);
        }
        const fin = parts.join(' ');
        if (mid && fin && norm(mid).startsWith(norm(fin))) mid = mid.slice(fin.length).trim();
        interim = mid;
        // type only the words that are new since last time (counted in words, so a fixed-up earlier word can't double up)
        const fw = fin.split(/\s+/).filter(Boolean), dw = wordsOf(sessDone);
        if (fw.length > dw.length) { quiet = 0; commit(fw.slice(dw.length).join(' ')); sessDone = fin; }
        paint();
      };
      rec.onerror = e => {
        if (e.error === 'no-speech') { if (++quiet >= 3) { stop(); paint('Stopped: no speech heard'); } return; }
        if (e.error === 'aborted') return;
        if (e.error === 'phrases-not-supported') { noPhrases = true; store.set('voiceNoPhrases', true); return; }   // restarts without the list
        active = false;
        paint(e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'Allow the microphone for this app (Chrome › Site settings › Microphone)'
          : e.error === 'network' ? 'Voice typing needs internet on the phone' : `Voice typing stopped (${e.error})`);
      };
      rec.onend = () => {
        rec = null;
        if (interim) { commit(interim); interim = ''; }        // the phone ended mid-sentence: keep what it heard
        if (active) setTimeout(() => { if (active) listen(); }, 80);
        else paint();
      };
      rec.start();
    } catch (err) {
      active = false;
      paint("Couldn't start the microphone");
    }
  }
  function stop() {
    if (!active && !rec) return;
    active = false;
    try { rec && rec.stop(); } catch (e) { /* already stopped */ }   // onend keeps the last words
    if (!rec && interim) { commit(interim); interim = ''; }
    setTimeout(() => { if (live && enterAfter && sessionTyped) { send('\n'); sessionTyped = false; } }, rec ? 700 : 0);
    MG.vibrate(10);
    paint();
  }

  // spoken punctuation, your word fixes, then spacing and capitals
  function tidy(t, l = lang) {
    if (l.startsWith('hi')) {
      t = t.replace(/\s*(पूर्ण विराम|फुल स्टॉप)/g, '।').replace(/\s*(नई लाइन|न्यू लाइन)\s*/g, '\n').replace(/\s*(कॉमा|अल्पविराम)/g, ',').replace(/\s*(प्रश्नवाचक चिह्न|क्वेश्चन मार्क)/g, '?');
    } else {
      t = t.replace(/\s*\b(full stop|period)\b/gi, '.').replace(/\s*\bcomma\b/gi, ',').replace(/\s*\bquestion mark\b/gi, '?')
        .replace(/\s*\bexclamation mark\b/gi, '!').replace(/\s*\bnew paragraph\b\s*/gi, '\n\n').replace(/\s*\bnew line\b\s*/gi, '\n');
    }
    for (const w of words) {
      if (!w.from || !w.to) continue;
      const re = new RegExp(`(?<![\\p{L}\\p{N}])${esc2(w.from)}(?![\\p{L}\\p{N}])`, 'giu');
      t = t.replace(re, w.to);
      t = t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${esc2(w.to)}(?![\\p{L}\\p{N}])`, 'giu'), w.to);   // your spelling and capitals
    }
    return t;
  }
  const esc2 = x => String(x).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  function commit(raw) {
    if (!raw || !raw.trim()) return;
    let t = tidy(raw.trim());
    const before = live ? typed : pending;
    if (!lang.startsWith('hi') && (!before || /[.?!\n]\s*$/.test(before))) t = t.replace(/^\s*([a-z])/, (m, c) => m.replace(c, c.toUpperCase()));
    if (before && !/\s$/.test(before) && !/^[\n.,?!।]/.test(t)) t = ' ' + t;
    if (!t.trim()) return;
    if (live) { typed += t; lastChunk = t; send(t); sessionTyped = true; }
    else pending += t;
  }
  function send(text) {
    queue = queue.then(() => lap().act({ type: 'type', text })).catch(e => paint(e.network ? "Can't reach the laptop" : e.message));
    return queue;
  }

  // ---------- your words ----------
  function paintWords() {
    $('#vcWords').innerHTML = `<p class="mut small">Words it gets wrong, and what you meant. They're fixed as you speak, and the phone listens out for them.</p>
      ${words.map((w, i) => `<div class="vc-w"><span>${esc(w.from)}</span>${MG.ic('chev-right')}<b>${esc(w.to)}</b><button class="icon-btn" data-wx="${i}" aria-label="Remove">${MG.ic('x')}</button></div>`).join('')}
      <button class="chip" data-vc="addword">${MG.ic('plus')}<span>Add a word</span></button>`;
  }
  async function addWord(fromGuess) {
    const from = await MG.prompt('What it types by mistake', fromGuess || '', 'e.g. cloud code');
    if (!from || !from.trim()) return;
    const to = await MG.prompt('What it should type', '', 'e.g. Claude Code');
    if (!to || !to.trim()) return;
    words = [...words.filter(w => norm(w.from) !== norm(from)), { from: from.trim(), to: to.trim() }];
    store.set('voiceWords', words);
    paintWords();
    MG.toast(`Saved: "${from.trim()}" → "${to.trim()}"`);
  }

  function onClick(e) {
    if (e.target.id === 'vcSheet') { close(); return; }
    const l = e.target.closest('[data-lang]');
    if (l) { lang = l.dataset.lang; store.set('voiceLang', lang); if (active) { try { rec && rec.abort(); } catch (er) { /* restarts */ } } paint(); return; }
    const wx = e.target.closest('[data-wx]');
    if (wx) { words = words.filter((w, i) => i !== +wx.dataset.wx); store.set('voiceWords', words); paintWords(); return; }
    const b = e.target.closest('[data-vc]');
    if (!b) return;
    const a = b.dataset.vc;
    if (a === 'close') close();
    if (a === 'words') { const w = $('#vcWords'); w.hidden = !w.hidden; if (!w.hidden) paintWords(); }
    if (a === 'addword') addWord(lastChunk.trim().split(/\s+/).slice(-2).join(' ').replace(/[.,?!।]$/, ''));
    if (a === 'enter') { MG.vibrate(10); send('\n'); if (live) typed += '\n'; paint(); }
    if (a === 'space') { MG.vibrate(10); send(' '); if (live) typed += ' '; paint(); }
    if (a === 'undo') {
      if (!live) { pending = ''; $('#vcEdit').value = ''; paint(); return; }
      if (!lastChunk) { paint('Nothing to undo'); return; }
      MG.vibrate(10);
      send('\b'.repeat([...lastChunk].length));
      typed = typed.slice(0, typed.length - lastChunk.length);
      lastChunk = '';
      paint('Removed the last part');
    }
    if (a === 'send' && pending.trim()) {
      const t = pending; pending = ''; $('#vcEdit').value = '';
      send(t).then(() => { if (enterAfter) send('\n'); });
      typed += t; lastChunk = t;
      paint('Typed on the laptop');
    }
  }

  // voice notes (notes.js) reuse the spoken punctuation, your word fixes and the best-alternative pick
  MG.voice = { open, close, supported: !!SR, tidy, best, phrases: () => (!noPhrases && Phrase && words.length ? words.filter(w => w.to).slice(0, 50).map(w => new Phrase(w.to, 5)) : null) };
})();
