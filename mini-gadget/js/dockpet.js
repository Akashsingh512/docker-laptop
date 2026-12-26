'use strict';
/* Pet visits on the dock: now and then your pet (the same animal and accessory as on the Pet page)
   walks in from the left edge, stays a little in the empty strip under the clock, then walks back out.
   It is small and only comes when that strip has room, so it never sits on the clock, cards or buttons.
   Tap it for a hop and a heart. Asleep at night like the Pet page (10 PM – 6:30 AM). */
(() => {
  const { store } = MG;
  const SPEED = 42;                 // px a second
  let timer = null, visit = null;

  const on = () => MG.settings.petVisits !== false;
  const night = () => { const d = new Date(), h = d.getHours() + d.getMinutes() / 60; return h >= 22 || h < 6.5; };
  const rnd = (a, b) => a + Math.random() * (b - a);

  function plan(ms) {
    clearTimeout(timer);
    timer = setTimeout(come, ms == null ? rnd(6, 14) * 60e3 : ms);
  }

  // where an element sits inside the dock, in the dock's own pixels (layout, so it holds when the page is turned)
  function pos(e, dock) {
    let x = 0, y = 0;
    for (let n = e; n && n !== dock; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop; }
    return { x, y };
  }
  // the empty strip under the clock column: { left, width, top, bottom }
  function room(dock) {
    const col = dock.querySelector('.dk-clock');
    if (!col) return null;
    let low = 0;
    for (const c of col.children) if (c.offsetParent && c.offsetHeight) low = Math.max(low, pos(c, dock).y + c.offsetHeight);
    return { left: pos(col, dock).x, width: col.offsetWidth, top: low + 4, bottom: dock.clientHeight - 3 };
  }

  function busy(dock) {
    return !dock.classList.contains('on') || dock.classList.contains('away') || dock.classList.contains('hint')
      || dock.querySelector('.dk-nsheet:not([hidden]), .dk-ncard:not([hidden])') || document.querySelector('dialog[open], .vol-sheet:not([hidden]), .app-sheet:not([hidden])');
  }

  function petSvg() {
    const src = document.getElementById('pet');
    if (!src) return null;
    const c = src.cloneNode(true);
    c.removeAttribute('id');
    c.querySelectorAll('[id]').forEach(x => x.removeAttribute('id'));
    c.querySelector('.zzz')?.remove();
    c.classList.remove('blink');
    c.setAttribute('data-state', 'idle');
    c.setAttribute('viewBox', '0 -16 200 226');   // room for a hat
    c.setAttribute('aria-hidden', 'true');
    return c;
  }

  function look(v, x, y) { v.svg.querySelectorAll('.look').forEach(l => l.setAttribute('transform', `translate(${x} ${y})`)); }
  function heart(v) {
    const h = document.createElement('i');
    h.className = 'dkp-heart';
    h.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.3 3 4.5 6.7 4.5c2.2 0 3.7 1.3 5.3 3.2 1.6-1.9 3.1-3.2 5.3-3.2 3.7 0 5.8 3.8 4.3 7.3C19.5 16.4 12 21 12 21z"/></svg>';
    v.el.append(h);
    h.addEventListener('animationend', () => h.remove());
  }
  function blink(v) {
    if (!v.svg) return;
    v.svg.classList.add('blink');
    setTimeout(() => v.svg && v.svg.classList.remove('blink'), 140);
  }

  function walkTo(v, x, then) {
    const d = Math.abs(x - v.x);
    v.el.classList.add('walk');
    look(v, x > v.x ? 5 : -5, 1);
    v.el.style.transitionDuration = (d / SPEED).toFixed(2) + 's';
    v.el.style.translate = `${x}px 0`;
    v.x = x;
    v.later(() => { v.el.classList.remove('walk'); look(v, 0, 0); then(); }, d / SPEED * 1000 + 60);
  }

  function come(force) {
    plan();
    const dock = document.querySelector('.dock');
    if (!dock || visit || (!force && (!on() || night() || document.hidden || busy(dock)))) return false;
    const r = room(dock);
    if (!r) return false;
    const H = Math.min(44, r.bottom - r.top);
    if (H < 28) return false;                      // no room under the clock today
    const W = Math.round(H * 200 / 226);
    const svg = petSvg();
    if (!svg) return false;

    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'dkp';
    el.setAttribute('aria-label', `${store.get('petName', 'Mochi')} came to say hi`);
    el.style.cssText = `width:${W}px;height:${H}px;top:${r.bottom - H}px;translate:${-W - 6}px 0`;
    const body = document.createElement('span');
    body.className = 'dkp-body';
    body.append(svg);
    el.append(body);
    dock.append(el);

    const timers = [];
    const v = visit = { el, svg, x: -W - 6, later: (fn, ms) => timers.push(setTimeout(fn, ms)), stop: () => { timers.forEach(clearTimeout); timers.length = 0; } };
    const spot = Math.round(r.left + rnd(0.15, 0.7) * Math.max(0, r.width - W));
    const leave = () => { if (visit !== v) return; walkTo(v, -W - 6, () => gone(v)); };

    el.addEventListener('pointerdown', e => e.stopPropagation());     // not a swipe on the dock
    el.addEventListener('click', e => {
      e.stopPropagation();
      if (el.classList.contains('walk')) return;
      MG.vibrate(12);
      svg.setAttribute('data-state', 'happy');
      el.classList.remove('hop'); void el.offsetWidth; el.classList.add('hop');
      heart(v);
      v.later(() => svg.setAttribute('data-state', 'idle'), 1400);
      const c = store.get('petPats', { day: MG.dayKey(), n: 0 });   // counts as a pat on the Pet page
      if (c.day !== MG.dayKey()) { c.day = MG.dayKey(); c.n = 0; }
      c.n++; store.set('petPats', c);
    });

    void el.offsetWidth;                            // start from just off the left edge, then walk in
    // if the clock column grows while it is here (a new laptop light), it walks off straight away
    const watch = setInterval(() => { const n = room(dock); if (visit !== v) clearInterval(watch); else if (n && n.top > r.bottom - H) { clearInterval(watch); v.stop(); leave(); } }, 1000);
    timers.push(watch);
    requestAnimationFrame(() => walkTo(v, spot, () => {
      // stay: blink, glance around, maybe a hop and a heart
      const stay = rnd(9, 16) * 1000;
      v.later(() => blink(v), 700);
      v.later(() => look(v, 5, -2), 2200);
      v.later(() => { look(v, 0, -4); blink(v); }, 4200);
      if (Math.random() < 0.6) v.later(() => { el.classList.add('hop'); svg.setAttribute('data-state', 'happy'); heart(v); }, 5600);
      v.later(() => { el.classList.remove('hop'); svg.setAttribute('data-state', 'idle'); look(v, -4, 0); }, 7000);
      v.later(() => blink(v), stay - 1200);
      v.later(leave, stay);
    }));
    return true;
  }

  function gone(v) {
    if (!v) return;
    v.stop();
    v.el.remove();
    v.svg = null;
    if (visit === v) visit = null;
  }

  MG.on('dock', shown => {
    if (shown) plan(rnd(1.5, 4) * 60e3);          // the first visit a few minutes after docking
    else { clearTimeout(timer); gone(visit); }
  });
  MG.on('settings', () => { if (!on()) gone(visit); });

  MG.dockPet = { come: () => come(true), visiting: () => !!visit };
})();
