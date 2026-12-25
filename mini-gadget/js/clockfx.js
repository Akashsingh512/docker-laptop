'use strict';
/* Clock animations for the home clock and the dock: Flip (split-flap), Roll (odometer), Blur, Bounce or Off.
   Only the digits that change animate; the minute change pulses a soft glow and the hour flips every digit. */
(() => {
  const STYLES = ['flip', 'roll', 'blur', 'bounce', 'none'];
  const NAMES = { flip: 'Flip', roll: 'Roll', blur: 'Blur', bounce: 'Bounce', none: 'Off' };
  const style = () => (STYLES.includes(MG.settings.clockAnim) ? MG.settings.clockAnim : 'flip');
  const reduce = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  const LONG = { flip: 700, roll: 650, blur: 750, bounce: 850 };

  function digit(st, was, ch, delay) {
    const d = `style="--d:${delay}ms" data-c="${ch}"`;
    if (st === 'flip') {
      return `<span class="dg anim" ${d}><span class="d-sp">${ch}</span>` +
        `<span class="fh t">${ch}</span><span class="fh b">${was}</span>` +
        `<span class="fh t f-old">${was}</span><span class="fh b f-new">${ch}</span></span>`;
    }
    return `<span class="dg anim" ${d}><span class="d-new">${ch}</span><span class="d-old">${was}</span></span>`;
  }

  // Draw `str` into `el`, animating the characters that differ from what it shows now.
  // opts: { style, hour (flip every digit, stronger glow), glow (pulse on change), small (no glow) }
  function render(el, str, opts = {}) {
    if (!el) return;
    const prev = el.dataset.v || '';
    if (prev === str && !opts.force) return;
    el.dataset.v = str;
    const st = opts.style || style();
    const anim = st !== 'none' && !reduce.matches && prev && prev.length === str.length;
    const all = anim && opts.hour;
    let n = 0;
    STYLES.forEach(s => el.classList.remove('cfx-' + s));
    el.classList.add('cfx', 'cfx-' + st);
    el.innerHTML = [...str].map((ch, i) => {
      if (ch === ':' || ch === ' ') return `<span class="colon">${ch}</span>`;
      if (anim && (prev[i] !== ch || all)) return digit(st, prev[i], ch, all ? (n++) * 90 : 0);
      return `<span class="dg">${ch}</span>`;
    }).join('');
    if (!anim) return;
    if (opts.glow !== false && !opts.small) {
      const cls = opts.hour ? 'cfx-hour' : 'cfx-glow';
      el.classList.remove('cfx-glow', 'cfx-hour'); void el.offsetWidth; el.classList.add(cls);
      setTimeout(() => el.classList.remove(cls), opts.hour ? 2200 : 1500);
    }
    // afterwards keep only plain digits, so the clock stays light
    clearTimeout(el._cfx);
    el._cfx = setTimeout(() => {
      if (el.dataset.v !== str) return;
      el.querySelectorAll('.dg.anim').forEach(s => { s.className = 'dg'; s.removeAttribute('style'); s.textContent = s.dataset.c; });
    }, (LONG[st] || 700) + n * 90 + 120);
  }

  // ---------- Settings: choose a style, with a little live preview ----------
  let demoFlip = false;
  function demo() {
    const el = document.getElementById('clockDemo');
    if (!el) return;
    demoFlip = !demoFlip;
    render(el, demoFlip ? '11:00' : '10:59', { hour: demoFlip, force: true });
  }
  function mark() {
    const seg = document.getElementById('clockAnim');
    if (seg) [...seg.children].forEach(b => b.classList.toggle('on', b.dataset.v === style()));
  }
  MG.on('start', () => {
    const seg = document.getElementById('clockAnim');
    if (!seg) return;
    seg.innerHTML = STYLES.map(s => `<button type="button" data-v="${s}">${NAMES[s]}</button>`).join('');
    mark();
    const el = document.getElementById('clockDemo');
    if (el) { el.dataset.v = ''; render(el, '10:59'); }
    seg.addEventListener('click', e => {
      const b = e.target.closest('[data-v]');
      if (!b) return;
      MG.settings.clockAnim = b.dataset.v;
      MG.saveSettings();
      mark();
      MG.vibrate(8);
      demo();
    });
    el && el.addEventListener('click', demo);
  });

  MG.clockfx = { render, style, STYLES };
})();
