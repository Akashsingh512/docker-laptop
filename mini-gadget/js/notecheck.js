'use strict';
/* Checking ChatGPT against what you said.
   Every to-do, reminder and number ChatGPT wrote is looked up in the exact words that were heard
   (ChatGPT's Dictate, or the phone's own recognition). Reminders also carry the quote ChatGPT says
   they came from: the quote has to really be in your words, and the time and day have to match it.
   Only what passes is added by itself; the rest waits in the Check screen with an "Add" button. */
(() => {
  const { esc } = MG;
  const norm = s => String(s || '').toLowerCase().normalize('NFKC').replace(/[’']/g, '').replace(/[^\p{L}\p{N}:]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const NUMW = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
    fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70,
    eighty: 80, ninety: 90, hundred: 100, noon: 12, midnight: 12, half: 30, quarter: 15,
    ek: 1, do: 2, teen: 3, char: 4, chaar: 4, panch: 5, paanch: 5, chhe: 6, che: 6, chhah: 6, saat: 7, aath: 8, nau: 9, das: 10, gyarah: 11, barah: 12, baarah: 12, sadhe: 30, saade: 30,
    'एक': 1, 'दो': 2, 'तीन': 3, 'चार': 4, 'पांच': 5, 'पाँच': 5, 'छह': 6, 'छः': 6, 'सात': 7, 'आठ': 8, 'नौ': 9, 'दस': 10, 'ग्यारह': 11, 'बारह': 12, 'साढ़े': 30, 'सवा': 15 };
  const STOP = new Set(('the a an and or to of in on at for with my me i you it is be by from this that these those will should need want also then just about '
    + 'remind reminder remember please call make do get go some any all into up out tomorrow today evening morning night ka ki ke ko hai hain se me mein aur bhi '
    + 'karna karni karne kal aaj').split(' '));
  const DAYS = [['sunday', 'ravivar', 'itvar', 'रविवार', 'इतवार'], ['monday', 'somvar', 'सोमवार'], ['tuesday', 'mangalvar', 'मंगलवार'], ['wednesday', 'budhvar', 'बुधवार'],
    ['thursday', 'guruvar', 'veervar', 'गुरुवार', 'वीरवार'], ['friday', 'shukravar', 'शुक्रवार'], ['saturday', 'shanivar', 'शनिवार']];
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  function numbers(s) {
    const out = new Set();
    for (const m of String(s || '').matchAll(/\d+/g)) out.add(+m[0]);
    for (const w of norm(s).split(' ')) if (w in NUMW) out.add(NUMW[w]);
    return out;
  }
  const words = s => norm(s).split(' ').filter(Boolean);
  const stem = w => (/^[a-z]+$/.test(w) ? w.slice(0, 5) : w);
  const content = s => words(s).filter(w => !STOP.has(w) && !/^\d+$/.test(w) && !(w in NUMW) && (w.length >= 4 || /[^\x00-\x7f]/.test(w) && w.length >= 2));
  // share of an item's words that are in what you said (0..1)
  function overlap(item, heardStems) {
    const c = content(item);
    if (!c.length) return 1;
    return c.filter(w => heardStems.has(stem(w))).length / c.length;
  }
  // the sentence of what you said that matches an item best (to show next to it)
  function source(item, sentences) {
    const c = new Set(content(item).map(stem));
    let best = '', score = 0;
    for (const s of sentences) {
      const k = content(s).filter(w => c.has(stem(w))).length;
      if (k > score) { score = k; best = s; }
    }
    return best;
  }
  const dayDiff = at => { const a = new Date(at), b = new Date(); a.setHours(0, 0, 0, 0); b.setHours(0, 0, 0, 0); return Math.round((a - b) / 864e5); };

  // times of day said in words, with the hours they can mean
  const PARTS = [[/\bmorning\b|\bsubah\b|सुबह/, 6, 11], [/\bnoon\b|\bafternoon\b|\bdopahar\b|\bdopehar\b|दोपहर/, 12, 16],
    [/\bevening\b|\bshaam\b|\bsham\b|शाम/, 16, 20], [/\bnight\b|\btonight\b|\braat\b|रात/, 19, 23]];
  function timeOk(at, said) {
    const d = new Date(at), h = d.getHours(), mm = d.getMinutes(), h12 = h % 12 || 12;
    const nums = numbers(said);
    const hasHour = nums.has(h12) || nums.has(h);
    const minOk = mm === 0 || nums.has(mm) || (mm === 30 && /half|sadhe|saade|साढ़े/.test(norm(said))) || (mm === 15 && /quarter|sava|सवा/.test(norm(said)));
    if (hasHour && minOk) return '';
    const w = norm(said), noNum = ![...nums].some(n => n >= 1 && n <= 24), parts = PARTS.filter(([re]) => re.test(w));
    if (noNum && parts.some(([, lo, hi]) => h >= lo && h <= hi)) return '';                // "in the evening" → 6 PM
    if (noNum && !parts.length && h === 9 && mm === 0) return '';                          // a day with no time said: 9 AM
    return `${MG.fmtTime(d)} isn't in your words`;
  }
  function dayOk(at, said) {
    const n = dayDiff(at), w = norm(said), d = new Date(at);
    if (n <= 0) return '';
    if (n === 1 && /\b(tomorrow|kal)\b|कल/.test(w)) return '';
    if (n === 2 && /day after tomorrow|parso|परसों/.test(w)) return '';
    if (DAYS[d.getDay()].some(x => w.includes(x))) return '';
    if (MONTHS.some((m, i) => i === d.getMonth() && w.includes(m)) || numbers(said).has(d.getDate())) return '';
    if (/next week|agle hafte|अगले हफ्ते/.test(w) && n <= 13) return '';
    return `${d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })} isn't in your words`;
  }

  // check a write-up: returns { todos, rems, points } with ok / why / src for each
  function verify(m, heard) {
    const H = norm(heard);
    const heardStems = new Set(words(heard).map(stem));
    const heardNums = numbers(heard);
    const sentences = String(heard || '').split(/(?<=[.?!।])\s+|\n+/).map(s => s.trim()).filter(Boolean);
    const sum = String(m.summary != null ? m.summary : m.body || '');
    const todos = [], points = [];
    for (const line of sum.split('\n')) {
      const t = (/^\s*(?:[-*•]\s*)?\[\s?\]\s*(.+)$/.exec(line) || [])[1];
      const txt = (t || line.replace(/^\s*[-*•]\s*/, '')).trim();
      if (!txt) continue;
      const badNums = [...numbers(txt)].filter(x => !heardNums.has(x) && !(x >= 1 && x <= 12 && heardNums.has(x + 12)) && !(x > 12 && heardNums.has(x - 12)));
      const ov = overlap(txt, heardStems);
      const why = badNums.length ? `${badNums.join(', ')} isn't in your words` : ov < 0.6 ? "Not clearly in your words" : '';
      (t ? todos : points).push({ text: txt, ok: !why, why, src: source(txt, sentences) });
    }
    const rems = (m.reminders || []).map(r => {
      const at = new Date(String(r.at).replace(' ', 'T')).getTime();
      const q = String(r.quote || '').trim();
      const qIn = q && (H.includes(norm(q)) || overlap(q, heardStems) >= 0.85);
      const said = qIn ? q : (source(r.text, sentences) || heard);
      let why = !at || isNaN(at) ? 'No clear time' : at < Date.now() - 60e3 ? 'That time has passed' : '';
      if (!why && q && !qIn) why = 'ChatGPT quoted words you didn\'t say';
      if (!why && overlap(r.text, heardStems) < 0.5) why = 'Not clearly in your words';
      if (!why) why = timeOk(at, said) || dayOk(at, heard);     // the time from the quote; the day can be said earlier
      return { text: r.text, at, quote: q, ok: !why, why, src: qIn ? q : source(r.text, sentences) };
    });
    return { todos, rems, points, heard: String(heard || '') };
  }
  const flagged = c => !c ? 0 : c.todos.filter(x => !x.ok && !x.added).length + c.rems.filter(x => !x.ok && !x.added).length + c.points.filter(x => !x.ok).length;

  // ---------- the Check screen ----------
  let el = null, curId = null;
  function sheet() {
    if (el) return el;
    el = document.createElement('div');
    el.className = 'vn-sheet nc-sheet';
    el.hidden = true;
    el.innerHTML = `<div class="vn-panel nc-panel" role="dialog" aria-label="Check this note"><div class="vn-head"><b>Check this note</b><button class="icon-btn" data-nc="close" aria-label="Close">${MG.ic('x')}</button></div><div class="nc-body"></div></div>`;
    document.body.append(el);
    el.addEventListener('click', e => {
      if (e.target === el || e.target.closest('[data-nc="close"]')) { close(); return; }
      const b = e.target.closest('[data-nc]');
      if (!b) return;
      if (b.dataset.nc === 'play' && MG.voicenote) MG.voicenote.play(curId);
      if (b.dataset.nc === 'add') addOne(b.dataset.kind, +b.dataset.i);
    });
    MG.on('vnplay', () => { if (el && !el.hidden) paint(); });
    return el;
  }
  const mark = (text, src) => {     // highlight the matching sentence inside what you said
    if (!src) return esc(text);
    const i = text.indexOf(src);
    return i < 0 ? esc(text) : esc(text.slice(0, i)) + '<mark>' + esc(src) + '</mark>' + esc(text.slice(i + src.length));
  };
  let focus = null;
  function paint() {
    const n = MG.notes.get(curId);
    if (!n || !n.check) { close(); return; }
    const c = n.check;
    const row = (x, kind, i) => `<li class="nc-row${x.ok ? '' : ' warn'}" data-nc="focus" data-kind="${kind}" data-i="${i}">
        <span class="nc-ic">${MG.ic(x.ok ? 'check' : 'alert')}</span>
        <span class="nc-t"><b>${esc(x.text)}</b>${kind === 'rems' && x.at ? `<small>${esc(MG.reminders ? MG.reminders.when(x.at) : new Date(x.at).toLocaleString())}</small>` : ''}
          <small class="${x.ok ? '' : 'nc-why'}">${x.ok ? (x.src ? `from “${esc(x.src.slice(0, 120))}”` : 'in your words') : esc(x.why)}</small></span>
        ${kind === 'points' ? '' : x.added ? '<span class="nc-tag">added</span>'
          : `<button class="chip" data-nc="add" data-kind="${kind}" data-i="${i}" type="button">${MG.ic('plus')}<span>${x.ok ? 'Add' : 'Add anyway'}</span></button>`}</li>`;
    const sec = (title, kind) => {
      const items = c[kind].map((x, i) => [x, i]).filter(([x]) => kind !== 'points' || !x.ok);
      return items.length ? `<h4 class="nc-h">${title}</h4><ul class="nc-list">${items.map(([x, i]) => row(x, kind, i)).join('')}</ul>` : '';
    };
    const fs = focus && c[focus.kind] && c[focus.kind][focus.i];
    const playing = MG.voicenote && MG.voicenote.playing && MG.voicenote.playing() === n.id;
    el.querySelector('.nc-body').innerHTML = `
      <div class="nc-said"><div class="nc-sh"><b>What you said</b><small>${n.aiHeard ? 'exactly as ChatGPT Dictate heard it' : "as the phone heard it"}</small>
        ${n.audio ? `<button class="chip" data-nc="play" type="button">${MG.ic(playing ? 'pause' : 'play')}<span>${playing ? 'Stop' : 'Listen'}</span></button>` : ''}</div>
        <p class="nc-heard">${mark(c.heard || n.raw || '', fs && fs.src)}</p></div>
      ${sec('To-dos', 'todos')}${sec('Reminders', 'rems')}${sec('Numbers to check', 'points')}
      <p class="mut small nc-key">${MG.ic('check')} found in your words &nbsp; ${MG.ic('alert')} not clearly in your words: not added by itself. Tap an item to see where it came from.</p>`;
  }
  function addOne(kind, i) {
    const n = MG.notes.get(curId);
    if (!n || !n.check) return;
    const x = n.check[kind][i];
    if (!x || x.added) return;
    const made = n.made || { todos: [], rems: [] };
    if (kind === 'todos' && MG.todos) { const ids = MG.todos.add([x.text], n.id); made.todos = (made.todos || []).concat(ids); x.id = ids[0]; }
    if (kind === 'rems' && MG.reminders) {
      if (!x.at || x.at < Date.now()) { MG.toast('That time has passed: set it in Reminders'); return; }
      const ids = MG.reminders.add([{ text: x.text, at: x.at }], n.id); made.rems = (made.rems || []).concat(ids); x.id = ids[0];
    }
    x.added = true;
    MG.notes.mark(n.id, { made, check: n.check });
    MG.notes.update(n.id, {});
    paint();
    MG.toast(kind === 'todos' ? 'Added to To-do' : 'Reminder set');
  }
  function open(id) {
    curId = id; focus = null;
    sheet();
    paint();
    el.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('open')));
    el.onpointerup = e => { const r = e.target.closest('[data-nc="focus"]'); if (r && !e.target.closest('button')) { focus = { kind: r.dataset.kind, i: +r.dataset.i }; paint(); } };
  }
  function close() {
    if (!el) return;
    el.classList.remove('open');
    setTimeout(() => { if (!el.classList.contains('open')) el.hidden = true; }, 300);
  }

  MG.noteCheck = { verify, flagged, open, close };
})();
