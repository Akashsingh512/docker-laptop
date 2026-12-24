/* Focus timer: 5 / 25 / 50 / custom minutes. Keeps time by end timestamp, so it survives reloads. */
(() => {
  const { $, $$, store } = MG;
  const C = 2 * Math.PI * 90;
  // st: { min, endAt (running), left (ms, when paused), sound }
  let st = Object.assign({ min: 25, endAt: 0, left: 0, sound: true }, store.get('focus', {}));
  let timer = null, baseTitle = '';
  const save = () => store.set('focus', st);
  const total = () => st.min * 6e4;
  const running = () => st.endAt > 0;
  const remaining = () => running() ? Math.max(0, st.endAt - Date.now()) : (st.left || total());
  const fmt = ms => { const s = Math.ceil(ms / 1000); return `${MG.pad(Math.floor(s / 60))}:${MG.pad(s % 60)}`; };
  const playIcon = on => `<svg viewBox="0 0 24 24"><path d="${on ? 'M7 4.5h3.5v15H7zM13.5 4.5H17v15h-3.5z' : 'M8 5v14l11-7z'}"/></svg>`;

  function todayCount() {
    const t = store.get('focusLog', {});
    return t[MG.dayKey()] || 0;
  }
  function render() {
    const left = remaining();
    $('#focusTime').textContent = fmt(left);
    $('#focusRing').style.strokeDashoffset = String(C * (1 - left / total()));
    $('#focusSub').textContent = running() ? 'Focusing' : (st.left ? 'Paused' : `${st.min} minute session`);
    $('#focusStart').innerHTML = playIcon(running());
    $('#focusStart').setAttribute('aria-label', running() ? 'Pause' : 'Start');
    $$('#focusPresets button').forEach(b => b.classList.toggle('on', b.dataset.min === String(st.min) || (b.dataset.min === 'custom' && ![5, 25, 50].includes(st.min))));
    $('#focusCustom').textContent = [5, 25, 50].includes(st.min) ? 'Custom' : `${st.min} min`;
    $('#focusSound').style.color = st.sound ? '' : 'var(--dim)';
    const n = todayCount();
    $('#focusToday').textContent = n ? `${n} done today` : '';
    const tile = $('#focusTile');
    if (tile) tile.textContent = running() ? `Focus ${fmt(left)}` : (st.left ? 'Focus · paused' : 'Focus');
    if (running()) { if (!baseTitle) baseTitle = document.title; document.title = `${fmt(left)} · Focus`; }
    else if (baseTitle) { document.title = baseTitle; baseTitle = ''; }
  }
  function loop() {
    clearInterval(timer);
    if (!running()) { render(); return; }
    timer = setInterval(() => {
      if (remaining() <= 0) finish(); else render();
    }, 500);
    render();
  }
  function start() {
    st.endAt = Date.now() + (st.left || total());
    st.left = 0;
    save(); loop();
    MG.vibrate(20);
  }
  function pause() { st.left = remaining(); st.endAt = 0; save(); loop(); }
  function reset() { st.endAt = 0; st.left = 0; save(); loop(); }
  function setMin(m) {
    st.min = MG.clamp(Math.round(m), 1, 180);
    reset();
  }
  function finish() {
    st.endAt = 0; st.left = 0; save();
    clearInterval(timer);
    const log = store.get('focusLog', {});
    log[MG.dayKey()] = (log[MG.dayKey()] || 0) + 1;
    // keep only the last 30 days
    Object.keys(log).sort().slice(0, -30).forEach(k => delete log[k]);
    store.set('focusLog', log);
    if (MG.saver) MG.saver.hide();
    if (st.sound) MG.chime(4, 784);
    MG.vibrate([500, 200, 500, 200, 800]);
    MG.toast(`${st.min} minute focus done. Take a short break.`, 'Again', start, 10000);
    render();
  }

  MG.views.focus = { enter: render };
  MG.focus = { running, remaining };

  MG.on('start', () => {
    $('#focusPresets').addEventListener('click', async e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (running() && !(await MG.confirm('Stop the current timer?', 'The running session will be reset.', 'Stop', true))) return;
      if (b.dataset.min === 'custom') {
        const v = await MG.prompt('Minutes', String([5, 25, 50].includes(st.min) ? 15 : st.min), '1 – 180');
        if (v == null) return;
        const m = parseInt(v, 10);
        if (!(m >= 1 && m <= 180)) { MG.toast('Pick between 1 and 180 minutes'); return; }
        setMin(m);
      } else setMin(Number(b.dataset.min));
    });
    $('#focusStart').onclick = () => (running() ? pause() : start());
    $('#focusReset').onclick = reset;
    $('#focusSound').onclick = () => { st.sound = !st.sound; save(); render(); MG.toast(st.sound ? 'Sound on' : 'Sound off — vibration only'); };
    $('#focusRing').style.strokeDasharray = String(C);
    // a session that ended while the app was closed
    if (running() && remaining() <= 0) finish(); else loop();
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') loop(); });
})();
