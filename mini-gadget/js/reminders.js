/* Reminders: ring with sound + vibration while the app is open; due-today line on home. */
(() => {
  const { $, store, esc, uid } = MG;
  let list = store.get('reminders', []); // {id, text, at(ms), repeat:'none'|'daily'|'weekly', done, firedAt}
  let showing = null;
  const save = () => store.set('reminders', list);
  const DAY = 864e5;

  const sameDay = (a, b) => MG.dayKey(new Date(a)) === MG.dayKey(new Date(b));
  function whenText(at) {
    const d = new Date(at), now = Date.now();
    const t = MG.fmtTime(d);
    if (sameDay(at, now)) return `Today ${t}`;
    if (sameDay(at, now + DAY)) return `Tomorrow ${t}`;
    if (sameDay(at, now - DAY)) return `Yesterday ${t}`;
    return `${d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}, ${t}`;
  }
  const REP = { daily: 'Every day', weekly: 'Every week' };

  // ---------- form ----------
  function setWhen(d) {
    $('#remDate').value = MG.dayKey(d);
    $('#remTime').value = `${MG.pad(d.getHours())}:${MG.pad(d.getMinutes())}`;
  }
  function defaultWhen() {
    const d = new Date(Date.now() + 60 * 6e4);
    d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15 % 60, 0, 0);
    if (d.getMinutes() === 0 && new Date().getMinutes() > 45) d.setHours(d.getHours() + 1);
    setWhen(d);
  }
  function quick(e) {
    const b = e.target.closest('.chip');
    if (!b) return;
    let d = new Date();
    if (b.dataset.in) d = new Date(Date.now() + b.dataset.in * 6e4);
    else if (b.dataset.at === 'tomorrow') { d = new Date(Date.now() + DAY); d.setHours(9, 0, 0, 0); }
    else {
      const [h, m] = b.dataset.at.split(':').map(Number);
      d.setHours(h, m, 0, 0);
      if (d < new Date()) d = new Date(d.getTime() + DAY);
    }
    setWhen(d);
    if (!$('#remText').value.trim()) $('#remText').focus();
  }
  function add(e) {
    e.preventDefault();
    const text = $('#remText').value.trim();
    if (!text) { MG.toast('Type what to remind you about'); $('#remText').focus(); return; }
    const at = new Date(`${$('#remDate').value}T${$('#remTime').value || '09:00'}`).getTime();
    if (!at || isNaN(at)) { MG.toast('Pick a date and time'); return; }
    if (at < Date.now() - 60e3) { MG.toast('That time has already passed'); return; }
    list.push({ id: uid(), text, at, repeat: $('#remRepeat').value, done: false, firedAt: 0 });
    save();
    $('#remText').value = '';
    $('#remRepeat').value = 'none';
    $('#remText').blur();
    defaultWhen();
    render();
    MG.toast(`Reminder set for ${whenText(at)}`);
    askNotify();
  }

  // optional system notification while the page is alive (still not when the app is closed)
  function askNotify() {
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
  }

  // ---------- list ----------
  function render() {
    const now = Date.now();
    const open = list.filter(r => !r.done).sort((a, b) => a.at - b.at);
    const today = open.filter(r => sameDay(r.at, now) || r.at < now);
    const later = open.filter(r => !today.includes(r));
    const done = list.filter(r => r.done).sort((a, b) => b.at - a.at).slice(0, 15);
    const row = r => `<li class="task rem${r.at < now && !r.done ? ' late' : ''}${r.done ? ' done' : ''}" data-id="${r.id}">
        <button class="chk" data-act="done" aria-label="${r.done ? 'Mark not done' : 'Mark done'}">${r.done ? MG.ic('check') : ''}</button>
        <span class="rem-t"><b>${esc(r.text)}</b><small>${esc(whenText(r.at))}${r.repeat !== 'none' ? ' · ' + REP[r.repeat] : ''}${r.at < now && !r.done ? ' · missed' : ''}</small></span>
        <button class="del" data-act="del" aria-label="Delete">${MG.ic('trash')}</button></li>`;
    const group = (title, items) => items.length ? `<h3 class="sec">${title}</h3><ul class="tasks">${items.map(row).join('')}</ul>` : '';
    $('#remLists').innerHTML = (open.length || done.length)
      ? group('Today', today) + group('Upcoming', later) + group('Done', done)
      : '<p class="empty">No reminders yet.</p>';
    $('#remCount').textContent = open.length ? `${open.length} active` : '';
    renderHome();
  }
  function renderHome() {
    const now = Date.now();
    const todays = list.filter(r => !r.done && (sameDay(r.at, now) || r.at < now)).sort((a, b) => a.at - b.at);
    const el = $('#dueToday');
    el.hidden = !todays.length;
    if (todays.length) {
      const next = todays.find(r => r.at >= now) || todays[0];
      el.innerHTML = `${MG.ic('bell')}<span><b>${esc(next.text)}</b> · ${esc(MG.fmtTime(next.at))}${todays.length > 1 ? ` <span class="mut">+${todays.length - 1} more today</span>` : ''}</span>`;
    }
    const tile = $('#remTile');
    if (tile) tile.textContent = todays.length ? `Reminders · ${todays.length}` : 'Reminders';
  }
  function onList(e) {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const r = list.find(x => x.id === b.closest('.rem').dataset.id);
    if (!r) return;
    if (b.dataset.act === 'del') {
      list = list.filter(x => x !== r); save(); render();
      MG.toast('Reminder deleted', 'Undo', () => { list.push(r); save(); render(); });
    } else if (r.done) { r.done = false; save(); render(); }
    else complete(r);
  }
  // finishing a repeating reminder moves it to the next time instead
  function complete(r) {
    if (r.repeat !== 'none') {
      const step = r.repeat === 'daily' ? DAY : 7 * DAY;
      while (r.at <= Date.now()) r.at += step;
      r.firedAt = 0;
    } else r.done = true;
    save(); render();
  }

  // ---------- ringing ----------
  let ringTimer = null;
  function fire(r) {
    showing = r;
    r.firedAt = Date.now();
    save();
    if (MG.saver) MG.saver.hide();
    $('#remAlertText').textContent = r.text;
    $('#remAlertTime').textContent = whenText(r.at);
    $('#remAlert').hidden = false;
    const ring = () => { MG.chime(3, 988); MG.vibrate([400, 200, 400, 200, 400]); };
    ring();
    clearInterval(ringTimer);
    let n = 0;
    ringTimer = setInterval(() => { if (++n > 4) clearInterval(ringTimer); else ring(); }, 15e3); // ring for ~1 minute
    try {
      if ('Notification' in window && Notification.permission === 'granted' && document.visibilityState !== 'visible') new Notification('Reminder', { body: r.text, icon: 'icons/icon-192.png', tag: r.id });
    } catch (e) { /* ignore */ }
  }
  function closeAlert() { clearInterval(ringTimer); $('#remAlert').hidden = true; showing = null; check(); }
  function check() {
    if (showing) return;
    const now = Date.now();
    // ring for anything due in the last 12 hours that hasn't rung yet (e.g. phone was off)
    const due = list.filter(r => !r.done && !r.firedAt && r.at <= now && now - r.at < 12 * 36e5).sort((a, b) => a.at - b.at)[0];
    if (due) fire(due);
  }

  MG.views.reminders = { enter() { if (!$('#remText').value) defaultWhen(); render(); } };
  MG.reminders = {
    list: () => list,
    // voice notes add reminders here; returns the new ids
    add(items, from) {
      const made = items.map(r => ({ id: uid(), text: String(r.text).slice(0, 200), at: r.at, repeat: 'none', done: false, firedAt: 0, from }));
      list.push(...made);
      save();
      render();
      if (made.length) askNotify();
      return made.map(r => r.id);
    },
    remove(ids) {
      const n = list.length;
      list = list.filter(r => !(ids.includes(r.id) && !r.done));
      if (list.length !== n) { save(); render(); }
    },
    when: at => whenText(at)
  };

  MG.on('start', () => {
    $('#remForm').addEventListener('submit', add);
    $('#remQuick').addEventListener('click', quick);
    $('#remLists').addEventListener('click', onList);
    $('#remDone').onclick = () => { if (showing) complete(showing); closeAlert(); };
    $('#remSnooze').onclick = () => {
      if (showing) { showing.at = Date.now() + 10 * 6e4; showing.firedAt = 0; save(); render(); MG.toast('Snoozed for 10 minutes'); }
      closeAlert();
    };
    defaultWhen();
    render();
    setInterval(check, 10e3);
    setTimeout(check, 1500);
  });
  MG.on('minute', () => renderHome());
  MG.on('day', () => render());
})();
