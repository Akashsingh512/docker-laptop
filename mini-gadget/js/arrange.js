/* Rearrange: long-press a home tile or a laptop button, then drag things where you want them.
   Each group remembers its own order. Containers opt in with data-arrange="name". */
(() => {
  const { $, $$, store } = MG;
  const groups = new Map();      // name -> { el, original: [keys], onOrder }
  let active = null;             // name of the group being arranged
  let drag = null;               // { el, id, grabX, grabY }
  let swallowClick = false, swallowTimer = null;
  // ignore the tap that ends a long press or a drag, but only for a moment
  const swallowNext = () => { swallowClick = true; clearTimeout(swallowTimer); swallowTimer = setTimeout(() => { swallowClick = false; }, 400); };

  const keyOf = el => el.dataset.go || el.dataset.do || el.dataset.lap || el.dataset.vol || el.dataset.cb || '';
  const items = g => [...g.el.children].filter(c => keyOf(c) && !c.classList.contains('add'));
  const saved = () => store.get('layout', {});

  function apply(name) {
    const g = groups.get(name);
    const order = saved()[name];
    if (!g || !Array.isArray(order) || g.onOrder) return;
    const map = new Map(items(g).map(el => [keyOf(el), el]));
    const tail = [...g.el.children].filter(c => !map.has(keyOf(c)) || c.classList.contains('add'));
    order.forEach(k => { const el = map.get(k); if (el) { g.el.append(el); map.delete(k); } });
    map.forEach(el => g.el.append(el));   // new items keep their default spot at the end
    tail.forEach(el => g.el.append(el));
  }

  function save(name) {
    const g = groups.get(name);
    const keys = items(g).map(keyOf);
    if (g.onOrder) { g.onOrder(keys); return; }
    const all = saved();
    all[name] = keys;
    store.set('layout', all);
  }

  function register(el, name, onOrder) {
    if (!el) return;
    const g = { el, name, onOrder, original: [] };
    groups.set(name, g);
    g.original = items(g).map(keyOf);
    apply(name);
    el.addEventListener('contextmenu', e => { if (e.target.closest('[data-arrange] > *')) e.preventDefault(); });
  }

  // ---------- arrange mode ----------
  function bar() {
    let b = $('#arrangeBar');
    if (b) return b;
    b = document.createElement('div');
    b.id = 'arrangeBar';
    b.className = 'arrange-bar';
    b.innerHTML = `<span>${MG.ic('move')}<b>Drag to move</b></span><button class="btn ghost" data-ar="reset">Reset</button><button class="btn primary" data-ar="done">Done</button>`;
    b.addEventListener('click', e => {
      const a = e.target.closest('[data-ar]');
      if (!a) return;
      if (a.dataset.ar === 'done') stop();
      else reset();
    });
    document.body.append(b);
    return b;
  }

  function start(name) {
    if (active === name) return;
    stop();
    const g = groups.get(name);
    if (!g) return;
    active = name;
    g.el.classList.add('arranging');
    items(g).forEach((el, i) => { el.style.animationDelay = `${-(i % 4) * 0.09}s`; });
    bar().classList.add('show');
    MG.vibrate([15, 30, 15]);
  }

  function stop() {
    if (!active) return;
    const g = groups.get(active);
    g.el.classList.remove('arranging');
    items(g).forEach(el => { el.style.animationDelay = ''; el.style.transform = ''; });
    save(active);
    active = null;
    const b = $('#arrangeBar');
    if (b) b.classList.remove('show');
  }

  async function reset() {
    const g = groups.get(active);
    if (!g) return;
    if (!(await MG.confirm('Back to the original order?', '', 'Reset'))) return;
    const map = new Map(items(g).map(el => [keyOf(el), el]));
    const tail = [...g.el.children].filter(c => c.classList.contains('add'));
    g.original.forEach(k => { const el = map.get(k); if (el) { g.el.append(el); map.delete(k); } });
    map.forEach(el => g.el.append(el));
    tail.forEach(el => g.el.append(el));
    if (g.onOrder) save(active);
    else { const all = saved(); delete all[active]; store.set('layout', all); }
    MG.toast('Order reset');
  }

  // FLIP: animate the other items sliding to their new spots
  function moveWithAnimation(g, fn) {
    const els = items(g).filter(el => el !== (drag && drag.el));
    const before = new Map(els.map(el => [el, el.getBoundingClientRect()]));
    fn();
    els.forEach(el => {
      const a = before.get(el), b = el.getBoundingClientRect();
      const dx = a.left - b.left, dy = a.top - b.top;
      if (!dx && !dy) return;
      el.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration: 220, easing: 'cubic-bezier(.2,.9,.25,1)' });
    });
  }

  function place() {
    const r = drag.el.getBoundingClientRect();
    const cur = (drag.el.style.translate || '0px 0px').split(' ').map(parseFloat);
    // natural spot without our translate
    const nx = r.left - (cur[0] || 0), ny = r.top - (cur[1] || 0);
    drag.el.style.translate = `${drag.x - drag.grabX - nx}px ${drag.y - drag.grabY - ny}px`;
  }

  function onDown(e) {
    const it = e.target.closest('[data-arrange] > *');
    if (!it || !keyOf(it) || it.classList.contains('add')) return;
    const name = it.parentElement.dataset.arrange;
    if (active === name) {
      // in arrange mode: pick it up
      e.preventDefault();
      const r = it.getBoundingClientRect();
      drag = { el: it, id: e.pointerId, grabX: e.clientX - r.left, grabY: e.clientY - r.top, x: e.clientX, y: e.clientY };
      it.setPointerCapture(e.pointerId);
      it.classList.add('dragging');
      MG.vibrate(8);
      return;
    }
    swallowClick = false;
    // not arranging: a long press starts it
    const sx = e.clientX, sy = e.clientY;
    let timer = setTimeout(() => {
      timer = null;
      swallowNext();
      start(name);
    }, 550);
    const cancel = ev => {
      if (ev.type === 'pointermove' && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 10) return;
      clearTimeout(timer);
      window.removeEventListener('pointermove', cancel, true);
      window.removeEventListener('pointerup', cancel, true);
      window.removeEventListener('pointercancel', cancel, true);
    };
    window.addEventListener('pointermove', cancel, true);
    window.addEventListener('pointerup', cancel, true);
    window.addEventListener('pointercancel', cancel, true);
  }

  function onMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    drag.x = e.clientX; drag.y = e.clientY;
    place();
    const g = groups.get(active);
    drag.el.style.pointerEvents = 'none';
    const under = document.elementFromPoint(e.clientX, e.clientY);
    drag.el.style.pointerEvents = '';
    const target = under && under.closest(`[data-arrange="${active}"] > *`);
    if (!target || target === drag.el || !keyOf(target) || target.classList.contains('add')) return;
    const list = items(g);
    const from = list.indexOf(drag.el), to = list.indexOf(target);
    moveWithAnimation(g, () => target.parentElement.insertBefore(drag.el, from < to ? target.nextSibling : target));
    place();
  }

  function onUp(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const el = drag.el;
    drag = null;
    el.classList.remove('dragging');
    el.animate([{ translate: el.style.translate || '0 0' }, { translate: '0 0' }], { duration: 200, easing: 'cubic-bezier(.2,.9,.25,1)' });
    el.style.translate = '';
    swallowNext();
    save(active);
  }

  // taps never trigger buttons while arranging (or right after a long press)
  document.addEventListener('click', e => {
    if (e.target.closest('#arrangeBar')) return;
    if (swallowClick || (active && e.target.closest(`[data-arrange="${active}"]`))) {
      e.stopPropagation(); e.preventDefault();
    }
    swallowClick = false;
  }, true);
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('pointermove', onMove, true);
  document.addEventListener('pointerup', onUp, true);
  document.addEventListener('pointercancel', onUp, true);
  window.addEventListener('hashchange', stop);

  MG.arrange = { register, start, stop, refresh: apply };

  MG.on('start', () => {
    register($('#tiles'), 'home');
    $$('[data-lpane="deck"] .deck[data-arrange]').forEach(d => { if (!groups.has(d.dataset.arrange)) register(d, d.dataset.arrange); });
    const ar = $('#arrangeHome');
    if (ar) ar.addEventListener('click', () => { MG.go('home'); setTimeout(() => start('home'), 350); });
  });
})();
