'use strict';
/* Feature 1: Desktop pet — blinks, sleeps at night, reacts to taps, tilting and shaking. */
(() => {
  const { $, $$, store, clamp } = MG;
  const SLEEP_FROM = 22, WAKE_AT = 6.5; // 10:00 PM → 6:30 AM

  let svg, stage, view, looks;
  let state = 'idle', stateTimer = null, blinkTimer = null, active = false;
  let taps = [], lastOrient = 0, baseBeta = null, lastShake = 0, shakeHits = 0, lastAcc = null;
  let lean = 0, lookX = 0, lookY = 0, rafPending = false, idleLine = 0;
  let name = store.get('petName', 'Mochi');

  const isNight = () => { const d = new Date(), h = d.getHours() + d.getMinutes() / 60; return h >= SLEEP_FROM || h < WAKE_AT; };
  const baseState = () => (isNight() ? 'sleep' : 'idle');
  const IDLE = ['is chilling', 'is watching you', 'is happy to see you', 'is humming a tune', 'wants a pat', 'is daydreaming'];
  // the animals: [id, name, about, happy line, own idle lines]
  const KINDS = [
    ['teddy', 'Mochi bear', 'The original. Soft and round', 'Hehe, that tickles.', ['is hugging itself', 'wants honey']],
    ['cat', 'Cat', 'Curious and a little sassy', 'Purrr… more please.', ['is purring', 'is plotting something', 'wants to sit on your keyboard']],
    ['dog', 'Puppy', 'Loyal and always excited', 'Woof! Best day ever!', ['is wagging its tail', 'wants to play fetch', 'is guarding your desk']],
    ['bunny', 'Bunny', 'Soft, shy and bouncy', 'Boing boing!', ['is wiggling its nose', 'wants a carrot', 'is thumping happily']],
    ['panda', 'Panda', 'Sleepy bamboo lover', 'Bamboo party!', ['is munching bamboo', 'is rolling around', 'wants a nap']],
    ['fox', 'Fox', 'Clever and quick', 'Yip yip!', ['is being sneaky', 'is chasing its tail', 'has a clever idea']],
    ['penguin', 'Penguin', 'Waddles and keeps it cool', 'Waddle waddle!', ['is sliding on ice', 'feels very cool', 'wants a fish']],
    ['frog', 'Frog', 'Chill pond vibes', 'Ribbit!', ['is catching flies', 'is sitting on a lily pad', 'says ribbit']],
    ['chick', 'Chick', 'A tiny ball of sunshine', 'Peep peep!', ['is peeping', 'is looking for seeds', 'is fluffing up']],
    ['dino', 'Dino', 'Small but mighty', 'Rawr! (a friendly one)', ['is stomping around', 'is practising its roar', 'is a tiny T-rex today']],
    ['robot', 'Robot', 'Beeps, boops and loves you', 'Beep boop! Joy level: max.', ['is charging up', 'is computing how awesome you are', 'says beep boop']]
  ];
  const ACCS = [
    ['none', 'Nothing', 'Just your pet'],
    ['party', 'Party hat', 'Every day is a party'],
    ['crown', 'Crown', 'Royalty of the desk'],
    ['bow', 'Bow', 'Cute and tidy'],
    ['phones', 'Headphones', 'Vibing to your music'],
    ['glasses', 'Glasses', 'Very smart, very focused'],
    ['flower', 'Flower', 'Fresh and sunny'],
    ['cap', 'Cap', 'Sporty and cool']
  ];
  let kind = store.get('petKind', 'teddy'), acc = store.get('petAcc', 'none');
  const K = () => KINDS.find(k => k[0] === kind) || KINDS[0];
  const idleLines = () => [...IDLE, ...K()[4]];

  function mood() {
    const lines = {
      idle: `${name} ${idleLines()[idleLine % idleLines().length]}`,
      happy: K()[3],
      love: `${name} loves you.`,
      sleep: `${name} is asleep · wakes at 6:30 AM`,
      grumpy: 'Mmm… five more minutes…',
      dizzy: 'Whoa… so dizzy.',
      surprised: "Whoa, don't tip me over."
    };
    $('#petMood').textContent = lines[state] || '';
    view.classList.toggle('night', isNight());
  }

  function setState(s, ms) {
    clearTimeout(stateTimer);
    state = s;
    svg.dataset.state = s;
    mood();
    if (ms) stateTimer = setTimeout(() => setState(baseState()), ms);
  }

  // ---------- blinking ----------
  function scheduleBlink() {
    clearTimeout(blinkTimer);
    blinkTimer = setTimeout(() => {
      if (state === 'idle' || state === 'surprised') {
        svg.classList.add('blink');
        setTimeout(() => svg.classList.remove('blink'), 140);
        if (Math.random() < 0.25) setTimeout(() => { svg.classList.add('blink'); setTimeout(() => svg.classList.remove('blink'), 130); }, 300);
      }
      if (active) scheduleBlink();
    }, 2000 + Math.random() * 4500);
  }

  // ---------- eyes + lean ----------
  function applyPose() {
    rafPending = false;
    $('#petTilt').style.transform = `rotate(${lean.toFixed(1)}deg)`;
    const t = `translate(${lookX.toFixed(1)} ${lookY.toFixed(1)})`;
    looks.forEach(l => l.setAttribute('transform', t));
  }
  function pose(nLean, nx, ny) {
    lean = nLean; lookX = clamp(nx, -6, 6); lookY = clamp(ny, -6, 6);
    if (!rafPending) { rafPending = true; requestAnimationFrame(applyPose); }
  }

  // ---------- floating hearts etc. ----------
  function fx(x, y, char, dx = 0) {
    const el = document.createElement('span');
    el.className = 'fx';
    if (char === 'h') el.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22"><path fill="#e88b8b" d="M12 21s-7.5-4.6-9.6-9.2C.9 8.3 3 4.5 6.7 4.5c2.2 0 3.7 1.3 5.3 3.2 1.6-1.9 3.1-3.2 5.3-3.2 3.7 0 5.8 3.8 4.3 7.3C19.5 16.4 12 21 12 21z"/></svg>';
    else { el.textContent = char; el.style.color = 'var(--mut)'; el.style.fontWeight = '600'; }
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    el.style.setProperty('--dx', dx + 'px');
    stage.append(el);
    el.addEventListener('animationend', () => el.remove());
  }

  function countPat() {
    const today = MG.dayKey();
    const c = store.get('petPats', { day: today, n: 0 });
    if (c.day !== today) { c.day = today; c.n = 0; }
    c.n++;
    store.set('petPats', c);
    renderCount(c);
  }
  function renderCount(c = store.get('petPats', { day: '', n: 0 })) {
    const n = c.day === MG.dayKey() ? c.n : 0;
    $('#petCount').textContent = n ? `Pats today: ${n}` : 'Tap to pat · tilt or shake the phone';
  }

  // ---------- taps ----------
  function onTap(e) {
    const r = stage.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const now = Date.now();
    taps = taps.filter(t => now - t < 2500);
    taps.push(now);
    MG.vibrate(15);
    countPat();

    if (state === 'sleep' || (state === 'grumpy' && isNight())) {
      setState('grumpy', 6000);
      fx(x, y, 'z');
      return;
    }
    if (state === 'love') { fx(x, y, 'h', Math.random() * 40 - 20); return; }
    if (taps.length >= 6) {
      taps = [];
      setState('love', 2600);
      for (let i = 0; i < 7; i++) setTimeout(() => fx(r.width / 2 + (Math.random() * 160 - 80), r.height / 2, 'h', Math.random() * 60 - 30), i * 120);
      MG.vibrate([20, 40, 20]);
      return;
    }
    setState('happy', 1500);
    fx(x, y, 'h', Math.random() * 40 - 20);
  }

  // ---------- tilt (deviceorientation) ----------
  function onOrient(e) {
    if (!active || e.gamma == null || e.beta == null) return;
    lastOrient = Date.now();
    const g = e.gamma, b = e.beta;
    baseBeta = baseBeta == null ? b : baseBeta + (b - baseBeta) * 0.01; // slowly learns the stand angle
    const dB = b - baseBeta;
    pose(clamp(g, -35, 35) * 0.6, (g / 25) * 6, (dB / 25) * 6);
    if (Math.abs(g) > 40 || Math.abs(dB) > 40) {
      if (state === 'idle') setState('surprised', 1600);
      else if (state === 'sleep') setState('grumpy', 5000);
    }
  }

  // ---------- shake (devicemotion) ----------
  function onMotion(e) {
    if (!active) return;
    const a = e.accelerationIncludingGravity;
    if (!a || a.x == null) return;
    if (lastAcc) {
      const d = Math.abs(a.x - lastAcc.x) + Math.abs(a.y - lastAcc.y) + Math.abs(a.z - lastAcc.z);
      const now = Date.now();
      if (d > 28) {
        shakeHits = now - lastShake < 600 ? shakeHits + 1 : 1;
        lastShake = now;
        if (shakeHits >= 3 && state !== 'dizzy') { setState('dizzy', 3500); MG.vibrate(60); }
      }
    }
    lastAcc = { x: a.x, y: a.y, z: a.z };
  }

  // ---------- pointer fallback (PC testing / no sensors) ----------
  function onPointerMove(e) {
    if (Date.now() - lastOrient < 2000) return;
    const r = svg.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height * 0.5;
    pose(0, ((e.clientX - cx) / r.width) * 14, ((e.clientY - cy) / r.height) * 14);
  }

  // ---------- choosing the animal and an accessory ----------
  function preview(k, a) {
    const c = svg.cloneNode(true);
    c.removeAttribute('id');
    c.querySelectorAll('[id]').forEach(x => x.removeAttribute('id'));
    c.querySelector('.zzz')?.remove();
    c.setAttribute('data-state', 'idle'); c.setAttribute('data-kind', k); c.setAttribute('data-acc', a);
    c.classList.remove('blink');
    c.setAttribute('aria-hidden', 'true');
    c.setAttribute('viewBox', '0 -16 200 226');
    return `<span class="pet-pv">${c.outerHTML}</span>`;
  }
  function applyLook() {
    svg.dataset.kind = kind;
    svg.dataset.acc = acc;
    mood();
  }
  async function pickKind() {
    const it = await MG.pick('Choose your pet', KINDS.map(k => ({ v: k[0], label: k[1] + (k[0] === kind ? '  ✓' : ''), sub: k[2], icon: preview(k[0], acc) })), { short: true });
    if (!it || it.v === kind) return;
    kind = it.v; store.set('petKind', kind);
    applyLook();
    setState('happy', 1500);
    MG.vibrate([15, 40, 15]);
  }
  async function pickAcc() {
    const it = await MG.pick('Accessory', ACCS.map(a => ({ v: a[0], label: a[1] + (a[0] === acc ? '  ✓' : ''), sub: a[2], icon: preview(kind, a[0]) })), { short: true });
    if (!it || it.v === acc) return;
    acc = it.v; store.set('petAcc', acc);
    applyLook();
    setState('love', 1800);
    MG.vibrate(15);
  }

  async function renamePet() {
    const v = await MG.prompt('Name your pet', name, 'Pet name');
    if (v && v.trim()) { name = v.trim().slice(0, 20); store.set('petName', name); $('#petName').textContent = name; mood(); }
  }

  MG.views.pet = {
    enter() {
      active = true;
      baseBeta = null;
      if (state !== 'grumpy') setState(baseState());
      renderCount();
      scheduleBlink();
    },
    leave() {
      active = false;
      clearTimeout(blinkTimer);
    }
  };

  MG.on('minute', d => {
    if (!svg) return;
    if (d.getMinutes() % 3 === 0) idleLine++;
    if (state === 'idle' || state === 'sleep') setState(baseState());
  });

  MG.on('start', () => {
    svg = $('#pet'); stage = $('#petStage'); view = $('#view-pet');
    looks = $$('#pet .look');
    $('#petName').textContent = name;
    $('#petName').onclick = renamePet;
    $('#petKindBtn').onclick = pickKind;
    $('#petAccBtn').onclick = pickAcc;
    applyLook();
    stage.addEventListener('pointerdown', onTap);
    stage.addEventListener('pointermove', onPointerMove);
    window.addEventListener('deviceorientation', onOrient);
    window.addEventListener('devicemotion', onMotion);
    setState(baseState());
  });
})();
