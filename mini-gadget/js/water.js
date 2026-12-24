/* Water counter: glasses per day, resets at midnight, 7-day history, optional drink nudge. */
(() => {
  const { $, store } = MG;
  const C = 2 * Math.PI * 90;
  let w = Object.assign({ goal: 8, size: 250, nudge: false, log: {} }, store.get('water', {}));
  const save = () => store.set('water', w);
  const today = () => w.log[MG.dayKey()] || 0;

  function trim() {
    const keys = Object.keys(w.log).sort();
    keys.slice(0, -30).forEach(k => delete w.log[k]);
  }
  function render() {
    const n = today(), goal = w.goal;
    $('#waterCount').textContent = n;
    $('#waterSub').textContent = n >= goal ? `goal reached · ${goal} glasses` : `of ${goal} glasses`;
    $('#waterRing').style.strokeDashoffset = String(C * (1 - Math.min(1, n / goal)));
    $('#waterRing').classList.toggle('full', n >= goal);
    $('#waterMl').textContent = n ? `${parseFloat(((n * w.size) / 1000).toFixed(2))} L` : '';
    $('#waterMinus').disabled = n === 0;
    const tile = $('#waterTile');
    if (tile) tile.textContent = n ? `Water ${n}/${goal}` : 'Water';
    // last 7 days
    let bars = '';
    for (let i = 6; i >= 0; i--) {
      const d = new Date(Date.now() - i * 864e5), k = MG.dayKey(d), v = w.log[k] || 0;
      const h = Math.max(4, Math.min(100, (v / goal) * 100));
      bars += `<div class="bar-col${v >= goal ? ' hit' : ''}${i === 0 ? ' now' : ''}"><span class="bv">${v || ''}</span><div class="bt"><i style="height:${h}%"></i></div><small>${i === 0 ? 'Today' : d.toLocaleDateString('en-IN', { weekday: 'narrow' })}</small></div>`;
    }
    $('#waterBars').innerHTML = bars;
  }
  function addGlass(delta) {
    const k = MG.dayKey();
    const before = today();
    w.log[k] = Math.max(0, before + delta);
    trim(); save(); render();
    MG.vibrate(15);
    if (delta > 0 && before < w.goal && w.log[k] >= w.goal) { MG.chime(1, 660); MG.toast('Daily water goal reached. Nice!'); }
  }

  // gentle nudge every 90 min during the day if you haven't logged a glass recently
  let lastAdd = store.get('waterLast', Date.now());
  function nudge() {
    if (!w.nudge) return;
    const h = new Date().getHours();
    if (h < 8 || h >= 21 || today() >= w.goal) return;
    if (Date.now() - lastAdd >= 90 * 6e4) {
      lastAdd = Date.now(); store.set('waterLast', lastAdd);
      MG.chime(1, 700);
      MG.toast(`Time for a glass of water · ${today()}/${w.goal} today`, 'Add glass', () => addGlass(1), 15000);
    }
  }

  MG.views.water = { enter: render };

  MG.on('start', () => {
    $('#waterRing').style.strokeDasharray = String(C);
    $('#waterAdd').onclick = () => { addGlass(1); lastAdd = Date.now(); store.set('waterLast', lastAdd); };
    $('#waterMinus').onclick = () => addGlass(-1);
    $('#waterGoal').value = String(w.goal);
    $('#waterSize').value = String(w.size);
    $('#waterNudge').checked = !!w.nudge;
    $('#waterGoal').onchange = e => { w.goal = Number(e.target.value); save(); render(); };
    $('#waterSize').onchange = e => { w.size = Number(e.target.value); save(); render(); };
    $('#waterNudge').onchange = e => { w.nudge = e.target.checked; save(); if (w.nudge) MG.toast('Water reminders on (while the app is open)'); };
    render();
  });
  MG.on('day', render); // midnight: new day starts at 0
  MG.on('minute', nudge);
})();
