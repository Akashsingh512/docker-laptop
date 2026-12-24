// Voice typing: speak on the phone, the words are typed into the app in front on the laptop.
// Uses Chrome's speech recognition (needs internet on the phone). English (India) or Hindi.
(() => {
  const { $, store, esc } = MG;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const LANGS = [['en-IN', 'English'], ['hi-IN', 'हिंदी']];
  let lang = store.get('voiceLang', 'en-IN');
  let live = store.get('voiceLive', true), enterAfter = store.get('voiceEnter', false);
  let rec = null, active = false, pressStart = 0, pressStarted = false, quiet = 0;
  let typed = '', lastChunk = '', pending = '', interim = '', queue = Promise.resolve(), sessionTyped = false;

  const lap = () => MG.laptop;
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
          <div class="vc-row">
            <button class="chip" data-vc="undo">${MG.ic('back')}<span>Undo last</span></button>
            <button class="chip" data-vc="space"><span>Space</span></button>
            <button class="chip" data-vc="enter"><span>Enter ↵</span></button>
          </div>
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
    return el;
  }

  function open() {
    const el = sheet();
    $('#vcLive').checked = live;
    $('#vcEnter').checked = enterAfter;
    typed = ''; lastChunk = ''; pending = ''; interim = '';
    el.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('open')));
    paint(SR ? '' : "This phone's browser can't do voice typing. Use Chrome.");
  }
  function close() {
    stop();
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
    const shown = live ? typed : pending;
    $('#vcText').innerHTML = shown || interim
      ? `${esc(shown)}<i>${esc(interim ? (shown && !/\s$/.test(shown) ? ' ' : '') + interim : '')}</i>`
      : `<span class="mut">${live ? 'Speak and your words are typed into the app in front on the laptop.' : 'Speak, check the text, then tap "Type it".'}</span>`;
    $('#vcText').scrollTop = 1e6;
    $('#vcSend').hidden = live || !pending;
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
  function listen() {
    try {
      rec = new SR();
      rec.lang = lang;
      rec.interimResults = true;
      rec.continuous = false;            // one sentence at a time is the most reliable on Android
      rec.maxAlternatives = 1;
      rec.onresult = e => {
        let fin = '', mid = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          if (e.results[i].isFinal) fin += e.results[i][0].transcript;
          else mid += e.results[i][0].transcript;
        }
        interim = mid.trim();
        if (fin.trim()) { quiet = 0; interim = ''; commit(fin.trim()); }
        paint();
      };
      rec.onerror = e => {
        if (e.error === 'no-speech') { if (++quiet >= 3) { stop(); paint('Stopped: no speech heard'); } return; }
        if (e.error === 'aborted') return;
        active = false;
        paint(e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'Allow the microphone for this app (Chrome › Site settings › Microphone)'
          : e.error === 'network' ? 'Voice typing needs internet on the phone' : `Voice typing stopped (${e.error})`);
      };
      rec.onend = () => {
        rec = null;
        if (active) setTimeout(() => { if (active) listen(); }, 120);   // keep listening until you stop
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
    if (interim) { commit(interim); interim = ''; }       // keep what was still being heard
    try { rec && rec.stop(); } catch (e) { /* already stopped */ }
    if (live && enterAfter && sessionTyped) send('\n');
    MG.vibrate(10);
    paint();
  }

  // spoken punctuation, then spacing and capitals
  function tidy(t) {
    if (lang.startsWith('hi')) {
      t = t.replace(/\s*(पूर्ण विराम|फुल स्टॉप)/g, '।').replace(/\s*(नई लाइन|न्यू लाइन)\s*/g, '\n').replace(/\s*(कॉमा|अल्पविराम)/g, ',').replace(/\s*(प्रश्नवाचक चिह्न|क्वेश्चन मार्क)/g, '?');
    } else {
      t = t.replace(/\s*\b(full stop|period)\b/gi, '.').replace(/\s*\bcomma\b/gi, ',').replace(/\s*\bquestion mark\b/gi, '?')
        .replace(/\s*\bexclamation mark\b/gi, '!').replace(/\s*\bnew paragraph\b\s*/gi, '\n\n').replace(/\s*\bnew line\b\s*/gi, '\n');
    }
    return t;
  }
  function commit(raw) {
    let t = tidy(raw);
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

  function onClick(e) {
    if (e.target.id === 'vcSheet') { close(); return; }
    const l = e.target.closest('[data-lang]');
    if (l) { lang = l.dataset.lang; store.set('voiceLang', lang); if (active) { try { rec && rec.abort(); } catch (er) { /* restarts */ } } paint(); return; }
    const b = e.target.closest('[data-vc]');
    if (!b) return;
    const a = b.dataset.vc;
    if (a === 'close') close();
    if (a === 'enter') { MG.vibrate(10); send('\n'); if (live) typed += '\n'; paint(); }
    if (a === 'space') { MG.vibrate(10); send(' '); if (live) typed += ' '; paint(); }
    if (a === 'undo') {
      if (!live) { pending = ''; paint(); return; }
      if (!lastChunk) { paint('Nothing to undo'); return; }
      MG.vibrate(10);
      send('\b'.repeat([...lastChunk].length));
      typed = typed.slice(0, typed.length - lastChunk.length);
      lastChunk = '';
      paint('Removed the last part');
    }
    if (a === 'send' && pending) {
      const t = pending; pending = '';
      send(t).then(() => { if (enterAfter) send('\n'); });
      typed += t; lastChunk = t;
      paint('Typed on the laptop');
    }
  }

  MG.voice = { open, close, supported: !!SR };
})();
