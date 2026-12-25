// Shortcuts: your own multi-step actions for the laptop, with If / Otherwise, menus, repeats and
// automatic triggers (a time of day, a call starting or ending, the first connection of the day).
// Steps run one after another from the phone; each laptop step is one request to the helper.
(() => {
  const { $, $$, store, esc, uid } = MG;
  const lap = () => MG.laptop;
  let flows = store.get('flows', []);
  if (!Array.isArray(flows)) flows = [];
  const saveAll = () => { store.set('flows', flows); MG.emit('flows', flows); render(); };

  const COLORS = ['#8ea2ff', '#43c59e', '#f2a65a', '#ef6f86', '#55b9ec', '#b58cff', '#e3c25a', '#9a9aa2'];
  const ICONS = ['zap', 'play', 'music', 'headphones', 'video', 'call-end', 'coffee', 'moon', 'sun', 'lock', 'monitor', 'laptop', 'code', 'globe', 'note', 'timer', 'bell', 'star', 'power', 'mic', 'grid', 'keyboard', 'camera', 'folder'];
  const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  const QS = [['wifi', 'Wi-Fi'], ['bluetooth', 'Bluetooth'], ['mic', 'Microphone muted'], ['dark', 'Dark mode'], ['awake', 'Keep awake'], ['hotspot', 'Hotspot']];

  // ---------- what a step can do ----------
  const ACTIONS = {
    open_app: { cat: 'Apps', icon: 'grid', name: 'Open app', f: [{ k: 'app', type: 'app' }] },
    show_app: { cat: 'Apps', icon: 'switch', name: 'Switch to app', f: [{ k: 'exe', type: 'win' }] },
    close_app: { cat: 'Apps', icon: 'x', name: 'Close app', f: [{ k: 'exe', type: 'win' }] },
    open_url: { cat: 'Apps', icon: 'globe', name: 'Open website', f: [{ k: 'url', type: 'text', ph: 'https://…', im: 'url' }] },
    media: { cat: 'Music', icon: 'playpause', name: 'Music control', f: [{ k: 'op', type: 'select', def: 'pause', opts: [['play', 'Play'], ['pause', 'Pause'], ['toggle', 'Play / pause'], ['next', 'Next song'], ['prev', 'Previous song']] }] },
    play_song: { cat: 'Music', icon: 'music', name: 'Play a song', f: [{ k: 'q', type: 'text', ph: 'Song or artist, e.g. lofi focus' }] },
    create: { cat: 'Apps', icon: 'plus', name: 'Create new (Google)', f: [{ k: 'what', type: 'select', def: 'meet', opts: [['sheet', 'Google Sheet'], ['doc', 'Google Doc'], ['slides', 'Google Slides'], ['meet', 'Meet link'], ['mail', 'Email'], ['event', 'Calendar event'], ['form', 'Google Form'], ['drive', 'Google Drive']] }] },
    volume: { cat: 'Sound & screen', icon: 'volup', name: 'Set volume', f: [{ k: 'level', type: 'range', def: 40 }] },
    mute: { cat: 'Sound & screen', icon: 'mute', name: 'Mute sound', f: [{ k: 'on', type: 'onoff', def: true }] },
    brightness: { cat: 'Sound & screen', icon: 'sun', name: 'Set brightness', f: [{ k: 'level', type: 'range', def: 70 }] },
    setting: { cat: 'Laptop', icon: 'toggles', name: 'Laptop setting', f: [{ k: 'name', type: 'select', def: 'dark', opts: QS }, { k: 'on', type: 'onoff', def: true }] },
    system: { cat: 'Laptop', icon: 'power', name: 'Laptop action', f: [{ k: 'action', type: 'select', def: 'lock', opts: [['lock', 'Lock'], ['monitor_off', 'Screen off'], ['wake', 'Wake screen'], ['desktop', 'Show desktop'], ['screenshot', 'Screenshot'], ['sleep', 'Sleep']] }] },
    keys: { cat: 'Keyboard', icon: 'keyboard', name: 'Press keys', f: [{ k: 'keys', type: 'text', ph: 'e.g. ctrl+shift+t' }] },
    type: { cat: 'Keyboard', icon: 'note', name: 'Type text', f: [{ k: 'text', type: 'area', ph: 'Text to type on the laptop' }] },
    if: { cat: 'Logic', icon: 'branch', name: 'If / Otherwise', block: true },
    menu: { cat: 'Logic', icon: 'list', name: 'Choose from menu', block: true },
    repeat: { cat: 'Logic', icon: 'repeat', name: 'Repeat', block: true, f: [{ k: 'times', type: 'num', def: 2, min: 1, max: 20, unit: 'times' }] },
    wait: { cat: 'Logic', icon: 'timer', name: 'Wait', f: [{ k: 'sec', type: 'num', def: 2, min: 1, max: 600, unit: 'seconds' }] },
    notify: { cat: 'Logic', icon: 'bell', name: 'Show message', f: [{ k: 'text', type: 'text', ph: 'Message on the phone' }] },
    run: { cat: 'Logic', icon: 'zap', name: 'Run another shortcut', f: [{ k: 'id', type: 'flow' }] },
    stop: { cat: 'Logic', icon: 'stop', name: 'Stop this shortcut', f: [] }
  };
  const CONDS = {
    app_open: { name: 'App is open', f: [{ k: 'exe', type: 'win' }] },
    app_front: { name: 'App is in front', f: [{ k: 'exe', type: 'win' }] },
    music: { name: 'Music is playing' },
    call: { name: "I'm on a call" },
    battery: { name: 'Battery is below', f: [{ k: 'pct', type: 'range', def: 30 }] },
    charging: { name: 'Laptop is charging' },
    time: { name: 'Time is between', f: [{ k: 'from', type: 'time', def: '09:00' }, { k: 'to', type: 'time', def: '13:00' }] },
    day: { name: 'Today is', f: [{ k: 'days', type: 'days', def: [1, 2, 3, 4, 5] }] },
    wifi: { name: 'Laptop Wi-Fi is', f: [{ k: 'name', type: 'text', ph: 'Wi-Fi name' }] },
    setting: { name: 'Laptop setting is on', f: [{ k: 'name', type: 'select', def: 'dark', opts: QS }] },
    ask: { name: 'I say Yes to', f: [{ k: 'q', type: 'text', ph: 'Question, e.g. Start music?' }] }
  };
  const AUTOS = [['none', 'Only when I tap it'], ['time', 'At a time of day'], ['connect', 'First time the phone connects each day'], ['callstart', 'When a call starts'], ['callend', 'When a call ends']];

  const defaults = (fields, o = {}) => { (fields || []).forEach(f => { if (f.def !== undefined) o[f.k] = JSON.parse(JSON.stringify(f.def)); }); return o; };
  function newStep(t) {
    const s = defaults(ACTIONS[t].f, { id: uid(), t });
    if (t === 'if') Object.assign(s, { c: newCond('music'), then: [], else: [] });
    if (t === 'menu') Object.assign(s, { q: '', opts: [{ label: 'Option 1', steps: [] }, { label: 'Option 2', steps: [] }] });
    if (t === 'repeat') s.steps = [];
    return s;
  }
  const newCond = t => defaults(CONDS[t].f, { t, not: false });
  const kidsOf = s => s.t === 'if' ? [s.then, s.else] : s.t === 'menu' ? s.opts.map(o => o.steps) : s.t === 'repeat' ? [s.steps] : [];
  function walk(arr, fn, depth = 0) { arr.forEach((s, i) => { fn(s, arr, i, depth); kidsOf(s).forEach(k => walk(k, fn, depth + 1)); }); }
  function findStep(arr, id) { let hit = null; walk(arr, (s, a, i) => { if (s.id === id) hit = { s, a, i }; }); return hit; }
  const exeName = x => String(x || '').replace(/\.exe$/i, '');
  const exeEq = (a, b) => exeName(a).toLowerCase() === exeName(b).toLowerCase();
  const pretty = x => { const n = exeName(x); return n ? n.charAt(0).toUpperCase() + n.slice(1) : ''; };
  const iconSvg = (f, size) => MG.ic(f.icon || 'zap').replace('<svg ', `<svg style="color:${f.color || COLORS[0]}${size ? `;width:${size}px;height:${size}px` : ''}" `);

  // ---------- templates ----------
  const TEMPLATES = [
    { name: 'Blank shortcut', icon: 'zap', color: COLORS[0], sub: 'Start from nothing', steps: () => [] },
    { name: 'Meeting', icon: 'video', color: COLORS[3], sub: 'Pause music, sound up, mic on, open Meet', steps: () => [
      { ...newStep('if'), c: newCond('music'), then: [{ ...newStep('media'), op: 'pause' }] },
      { ...newStep('volume'), level: 70 },
      { ...newStep('setting'), name: 'mic', on: false },
      { ...newStep('open_url'), url: 'https://meet.google.com' }] },
    { name: 'Leave desk', icon: 'lock', color: COLORS[7], sub: 'Pause music, then lock the laptop', steps: () => [
      { ...newStep('if'), c: newCond('music'), then: [{ ...newStep('media'), op: 'pause' }] },
      { ...newStep('system'), action: 'lock' }] },
    { name: 'Start work', icon: 'coffee', color: COLORS[1], sub: 'Morning or not, set up the laptop and pick music', steps: () => [
      { ...newStep('brightness'), level: 70 },
      { ...newStep('volume'), level: 35 },
      { ...newStep('if'), c: { ...newCond('time'), from: '06:00', to: '12:00' }, then: [{ ...newStep('notify'), text: 'Good morning! Have a great day.' }], else: [] },
      { ...newStep('menu'), q: 'Music?', opts: [{ label: 'Focus music', steps: [{ ...newStep('play_song'), q: 'lofi focus music' }] }, { label: 'No music', steps: [] }] }] }
  ];

  // ---------- deck tiles ----------
  let editMode = false;
  function render() {
    const g = $('#flowGrid');
    if (!g) return;
    g.innerHTML = flows.map(f => `<button class="dk flow-tile${editMode ? ' editing' : ''}" data-flow="${f.id}" style="--fc:${f.color}">${iconSvg(f)}<span>${esc(f.name)}</span>${f.auto && f.auto.on !== 'none' ? `<i class="flow-auto" title="Runs by itself">${MG.ic('clock')}</i>` : ''}</button>`).join('') +
      `<button class="dk add" data-flow="new">${MG.ic('plus')}<span>New shortcut</span></button>`;
    $('#flowEditBtn').textContent = editMode ? 'Done' : 'Edit';
    $('#flowEditBtn').hidden = !flows.length;
  }

  // ---------- a list sheet (pickers and menus) ----------
  function pickSheet(title, items, opts = {}) {
    return new Promise(res => {
      let el = $('#flSheet');
      if (!el) {
        el = document.createElement('div');
        el.className = 'vol-sheet app-sheet fl-sheet';
        el.id = 'flSheet';
        el.innerHTML = `<div class="vs-panel" role="dialog"><div class="vs-head"><b id="flSheetT"></b><button class="icon-btn" data-flx aria-label="Close">${MG.ic('x')}</button></div><ul class="app-list" id="flSheetL"></ul></div>`;
        document.body.appendChild(el);
      }
      $('#flSheetT').textContent = title;
      el.classList.toggle('short', !!opts.short);
      $('#flSheetL').innerHTML = items.map((it, i) => it.header ? `<li class="fl-hd">${esc(it.header)}</li>`
        : `<li class="app-row"><button class="app-main" data-fli="${i}">${it.icon || ''}<span class="fl-it"><b>${esc(it.label)}</b>${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</span></button></li>`).join('') || '<li class="empty">Nothing here yet</li>';
      el.hidden = false;
      requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('open')));
      const done = v => {
        el.classList.remove('open');
        el.onclick = null;
        setTimeout(() => { if (!el.classList.contains('open')) el.hidden = true; }, 330);
        res(v);
      };
      el.onclick = e => {
        if (e.target === el || e.target.closest('[data-flx]')) { done(null); return; }
        const b = e.target.closest('[data-fli]');
        if (b) done(items[+b.dataset.fli]);
      };
    });
  }
  const ic = (name, color) => `<span class="fl-pic"${color ? ` style="color:${color}"` : ''}>${MG.ic(name)}</span>`;

  // ---------- editor ----------
  let draft = null, editingId = null;
  function editor() {
    if ($('#flowEd')) return $('#flowEd');
    const el = document.createElement('div');
    el.id = 'flowEd';
    el.className = 'flow-ed';
    el.hidden = true;
    document.body.appendChild(el);
    el.addEventListener('click', edClick);
    el.addEventListener('input', edInput);
    el.addEventListener('change', edInput);
    return el;
  }
  function openEditor(f) {
    editingId = f && f.id ? f.id : null;
    draft = JSON.parse(JSON.stringify(f));
    draft.auto = draft.auto || { on: 'none', time: '09:30', days: [1, 2, 3, 4, 5] };
    if (draft.dock === undefined) draft.dock = true;
    const el = editor();
    paintEditor();
    el.hidden = false;
    el.scrollTop = 0;
    requestAnimationFrame(() => el.classList.add('open'));
    history.pushState({ flowEd: 1 }, '');
  }
  function closeEditor(fromBack) {
    const el = $('#flowEd');
    if (!el || el.hidden) return;
    el.classList.remove('open');
    setTimeout(() => { el.hidden = true; }, 250);
    draft = null;
    if (!fromBack && history.state && history.state.flowEd) history.back();
  }
  window.addEventListener('popstate', () => { if ($('#flowEd') && !$('#flowEd').hidden) closeEditor(true); });

  function fieldHtml(f, obj, sid, isCond) {
    const v = obj[f.k], at = `data-sid="${sid}" data-k="${f.k}"${isCond ? ' data-c="1"' : ''}`;
    switch (f.type) {
      case 'text': return `<input class="field" ${at} value="${esc(v || '')}" placeholder="${esc(f.ph || '')}" autocomplete="off"${f.im ? ` inputmode="${f.im}"` : ''}>`;
      case 'area': return `<textarea class="field area" ${at} placeholder="${esc(f.ph || '')}">${esc(v || '')}</textarea>`;
      case 'num': return `<label class="fl-num"><input class="field" type="number" ${at} value="${esc(v ?? f.def)}" min="${f.min}" max="${f.max}" inputmode="numeric"><span>${esc(f.unit || '')}</span></label>`;
      case 'range': return `<label class="fl-range"><input type="range" ${at} value="${esc(v ?? f.def)}" min="0" max="100" step="5"><b>${esc(v ?? f.def)}%</b></label>`;
      case 'onoff': return `<div class="seg mini fl-seg"><button type="button" ${at} data-val="true" class="${v ? 'on' : ''}">On</button><button type="button" ${at} data-val="false" class="${v ? '' : 'on'}">Off</button></div>`;
      case 'select': return `<select class="field" ${at}>${f.opts.map(([k, n]) => `<option value="${k}"${k === v ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
      case 'time': return `<input class="field fl-time" type="time" ${at} value="${esc(v || f.def)}">`;
      case 'days': return `<div class="fl-days">${DAYS.map((d, i) => `<button type="button" ${at} data-day="${i}" class="${(v || []).includes(i) ? 'on' : ''}">${d}</button>`).join('')}</div>`;
      case 'app': return `<button type="button" class="btn cb-pick${v ? ' chosen' : ''}" ${at} data-pick="app">${v ? lap().appIcon(v.name, v.id) : MG.ic('grid')}<span>${esc(v ? v.name : 'Choose app…')}</span></button>`;
      case 'win': return `<button type="button" class="btn cb-pick${v ? ' chosen' : ''}" ${at} data-pick="win">${MG.ic('switch')}<span>${esc(v ? pretty(v) : 'Choose app…')}</span></button>`;
      case 'flow': {
        const others = flows.filter(x => x.id !== editingId);
        return others.length ? `<select class="field" ${at}><option value="">Choose a shortcut…</option>${others.map(x => `<option value="${x.id}"${x.id === v ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : '<p class="mut small">Make another shortcut first.</p>';
      }
    }
    return '';
  }
  function stepsHtml(arr, where) {
    return `<div class="fl-steps">${arr.map(s => stepHtml(s)).join('')}<button type="button" class="fl-add" data-add="${where}">${MG.ic('plus')}<span>Add action</span></button></div>`;
  }
  function stepHtml(s) {
    const a = ACTIONS[s.t];
    if (!a) return '';
    let body = (a.f || []).map(f => fieldHtml(f, s, s.id)).join('');
    if (s.t === 'if') {
      const c = CONDS[s.c.t] || CONDS.music;
      body = `<div class="fl-cond"><div class="fl-cond-top"><span class="fl-word">If</span>
          <select class="field" data-sid="${s.id}" data-k="t" data-c="1">${Object.entries(CONDS).map(([k, d]) => `<option value="${k}"${k === s.c.t ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</select></div>
          ${(c.f || []).map(f => fieldHtml(f, s.c, s.id, true)).join('')}
          <div class="seg mini fl-seg"><button type="button" data-sid="${s.id}" data-k="not" data-c="1" data-val="false" class="${s.c.not ? '' : 'on'}">Yes, it is</button><button type="button" data-sid="${s.id}" data-k="not" data-c="1" data-val="true" class="${s.c.not ? 'on' : ''}">No, it isn't</button></div></div>
        <div class="fl-branch"><div class="fl-lbl">Then</div>${stepsHtml(s.then, s.id + ':then')}</div>
        <div class="fl-branch"><div class="fl-lbl">Otherwise</div>${stepsHtml(s.else, s.id + ':else')}</div>`;
    }
    if (s.t === 'menu') {
      body = `<input class="field" data-sid="${s.id}" data-k="q" value="${esc(s.q || '')}" placeholder="Question on the phone, e.g. What are you doing?">
        ${s.opts.map((o, i) => `<div class="fl-branch"><div class="fl-lbl fl-opt"><input class="field" data-sid="${s.id}" data-opt="${i}" value="${esc(o.label)}" placeholder="Choice ${i + 1}">${s.opts.length > 2 ? `<button type="button" class="icon-btn" data-optx="${s.id}:${i}" aria-label="Remove choice">${MG.ic('x')}</button>` : ''}</div>${stepsHtml(o.steps, s.id + ':o' + i)}</div>`).join('')}
        ${s.opts.length < 6 ? `<button type="button" class="chip" data-optadd="${s.id}">${MG.ic('plus')}<span>Add choice</span></button>` : ''}`;
    }
    if (s.t === 'repeat') body += `<div class="fl-branch">${stepsHtml(s.steps, s.id + ':steps')}</div>`;
    return `<div class="fl-step${a.block ? ' block' : ''}" data-step="${s.id}">
      <div class="fl-h">${ic(a.icon)}<b>${esc(a.name)}</b><button type="button" class="icon-btn fl-more" data-more="${s.id}" aria-label="Step options">${MG.ic('more')}</button></div>
      ${body ? `<div class="fl-b">${body}</div>` : ''}</div>`;
  }
  function paintEditor() {
    const el = editor(), d = draft, au = d.auto;
    el.innerHTML = `<div class="fl-top">
        <button class="icon-btn" data-ed="close" aria-label="Close">${MG.ic('x')}</button>
        <b>${editingId ? 'Edit shortcut' : 'New shortcut'}</b>
        <button class="btn primary" data-ed="save">Save</button></div>
      <div class="fl-wrap">
        <div class="fl-name"><button type="button" class="fl-badge" data-ed="look" style="--fc:${d.color}">${iconSvg(d, 26)}</button>
          <input class="field" id="flName" value="${esc(d.name)}" placeholder="Shortcut name" maxlength="28"></div>
        <div class="fl-look" id="flLook" hidden>
          <div class="fl-colors">${COLORS.map(c => `<button type="button" data-color="${c}" style="background:${c}" class="${c === d.color ? 'on' : ''}" aria-label="Colour"></button>`).join('')}</div>
          <div class="fl-icons">${ICONS.map(n => `<button type="button" data-icon="${n}" class="${n === d.icon ? 'on' : ''}">${MG.ic(n)}</button>`).join('')}</div>
        </div>
        <h3 class="sec">Steps</h3>
        ${stepsHtml(d.steps, 'root')}
        <h3 class="sec">Run by itself</h3>
        <div class="card fl-autocard">
          <select class="field" id="flAuto">${AUTOS.map(([k, n]) => `<option value="${k}"${k === au.on ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>
          ${au.on === 'time' ? `<div class="fl-autotime"><input class="field fl-time" type="time" id="flAutoTime" value="${esc(au.time)}">
            <div class="fl-days" id="flAutoDays">${DAYS.map((x, i) => `<button type="button" data-aday="${i}" class="${au.days.includes(i) ? 'on' : ''}">${x}</button>`).join('')}</div></div>` : ''}
          ${au.on !== 'none' ? '<p class="mut small">Runs while this app is open on the phone and the laptop is connected.</p>' : ''}
          <label class="vc-opt"><input type="checkbox" id="flDock"${d.dock ? ' checked' : ''}><span>Show on the dock screen</span></label>
        </div>
        <div class="btns fl-foot"><button class="btn" data-ed="test">${MG.ic('play')}<span>Run now</span></button>${editingId ? '<button class="btn danger" data-ed="delete">Delete</button>' : ''}</div>
      </div>`;
  }

  function targetList(where) {
    if (where === 'root') return draft.steps;
    const [id, part] = where.split(':');
    const hit = findStep(draft.steps, id);
    if (!hit) return null;
    const s = hit.s;
    if (part === 'then') return s.then;
    if (part === 'else') return s.else;
    if (part === 'steps') return s.steps;
    if (part[0] === 'o') return s.opts[+part.slice(1)] && s.opts[+part.slice(1)].steps;
    return null;
  }
  function keepScroll(fn) { const el = $('#flowEd'), y = el.scrollTop; fn(); paintEditor(); el.scrollTop = y; }

  async function addStep(where) {
    const items = [];
    let cat = '';
    Object.entries(ACTIONS).forEach(([k, a]) => {
      if (a.cat !== cat) { cat = a.cat; items.push({ header: cat }); }
      items.push({ key: k, label: a.name, icon: ic(a.icon) });
    });
    const it = await pickSheet('Add action', items);
    if (!it) return;
    const arr = targetList(where);
    if (!arr) return;
    const s = newStep(it.key);
    keepScroll(() => arr.push(s));
    const card = $(`[data-step="${s.id}"]`);
    if (card) { card.classList.add('flash'); card.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    const first = ACTIONS[it.key].f && ACTIONS[it.key].f[0];
    if (first && (first.type === 'app' || first.type === 'win')) pickField(first.type, s.id, first.k, false);
  }

  async function pickField(type, sid, k, isCond) {
    const hit = findStep(draft.steps, sid);
    if (!hit) return;
    const obj = isCond ? hit.s.c : hit.s;
    if (type === 'app') {
      lap().pickApp(a => { obj[k] = { id: a.id, name: a.name }; keepScroll(() => {}); });
      return;
    }
    // an app by its program: the windows open on the laptop now, or a typed name
    const seen = new Set(), items = [];
    (lap().windows() || []).forEach(w => {
      const key = String(w.exe || '').toLowerCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      items.push({ exe: w.exe, label: pretty(w.exe), sub: w.title, icon: ic('switch') });
    });
    items.push({ exe: '', label: 'Type the app name…', sub: 'e.g. spotify, chrome, code', icon: ic('edit') });
    const it = await pickSheet('Choose an app', [{ header: 'Open on the laptop now' }, ...items.slice(0, -1), { header: 'Not open right now?' }, items[items.length - 1]]);
    if (!it) return;
    let exe = it.exe;
    if (!exe) {
      const typed = await MG.prompt('App name', obj[k] ? exeName(obj[k]) : '', 'e.g. spotify');
      if (!typed || !typed.trim()) return;
      exe = typed.trim().replace(/\s+/g, '');
    }
    obj[k] = exe.toLowerCase().endsWith('.exe') ? exe : exe + '.exe';
    keepScroll(() => {});
  }

  async function stepMenu(sid) {
    const hit = findStep(draft.steps, sid);
    if (!hit) return;
    const { a, i } = hit;
    const it = await pickSheet(ACTIONS[hit.s.t].name, [
      ...(i > 0 ? [{ key: 'up', label: 'Move up', icon: ic('chev-up') }] : []),
      ...(i < a.length - 1 ? [{ key: 'down', label: 'Move down', icon: ic('chev-down') }] : []),
      { key: 'dup', label: 'Duplicate', icon: ic('copy') },
      { key: 'del', label: 'Delete', icon: ic('trash', 'var(--bad)') }], { short: true });
    if (!it) return;
    keepScroll(() => {
      if (it.key === 'up') a.splice(i - 1, 0, a.splice(i, 1)[0]);
      if (it.key === 'down') a.splice(i + 1, 0, a.splice(i, 1)[0]);
      if (it.key === 'del') a.splice(i, 1);
      if (it.key === 'dup') {
        const copy = JSON.parse(JSON.stringify(hit.s));
        walk([copy], s => { s.id = uid(); });
        a.splice(i + 1, 0, copy);
      }
    });
  }

  function edInput(e) {
    const t = e.target;
    if (!draft) return;
    if (t.id === 'flName') { draft.name = t.value; return; }
    if (t.id === 'flAuto') { draft.auto.on = t.value; keepScroll(() => {}); return; }
    if (t.id === 'flAutoTime') { draft.auto.time = t.value; return; }
    if (t.id === 'flDock') { draft.dock = t.checked; return; }
    const sid = t.dataset.sid;
    if (!sid || t.tagName === 'BUTTON') return;
    const hit = findStep(draft.steps, sid);
    if (!hit) return;
    if (t.dataset.opt !== undefined) { hit.s.opts[+t.dataset.opt].label = t.value; return; }
    const obj = t.dataset.c ? hit.s.c : hit.s, k = t.dataset.k;
    if (t.dataset.c && k === 't') { hit.s.c = newCond(t.value); keepScroll(() => {}); return; }
    if (t.type === 'number') obj[k] = Math.max(+t.min || 0, Math.min(+t.max || 1e6, Math.round(+t.value || 0)));
    else if (t.type === 'range') { obj[k] = +t.value; const b = t.parentElement.querySelector('b'); if (b) b.textContent = t.value + '%'; }
    else obj[k] = t.value;
  }

  async function edClick(e) {
    const t = e.target;
    const ed = t.closest('[data-ed]');
    if (ed) {
      const a = ed.dataset.ed;
      if (a === 'close') { closeEditor(); return; }
      if (a === 'look') { $('#flLook').hidden = !$('#flLook').hidden; return; }
      if (a === 'save') { save(); return; }
      if (a === 'test') { if (check(draft)) runFlow(JSON.parse(JSON.stringify(draft))); return; }
      if (a === 'delete') {
        if (await MG.confirm(`Delete "${draft.name}"?`, '', 'Delete', true)) { flows = flows.filter(f => f.id !== editingId); saveAll(); closeEditor(); }
        return;
      }
    }
    const col = t.closest('[data-color]');
    if (col) { draft.color = col.dataset.color; keepScroll(() => {}); $('#flLook').hidden = false; return; }
    const icn = t.closest('[data-icon]');
    if (icn) { draft.icon = icn.dataset.icon; keepScroll(() => {}); $('#flLook').hidden = false; return; }
    const ad = t.closest('[data-aday]');
    if (ad) { const n = +ad.dataset.aday, ds = draft.auto.days; draft.auto.days = ds.includes(n) ? ds.filter(x => x !== n) : [...ds, n].sort(); ad.classList.toggle('on'); return; }
    const add = t.closest('[data-add]');
    if (add) { addStep(add.dataset.add); return; }
    const more = t.closest('[data-more]');
    if (more) { stepMenu(more.dataset.more); return; }
    const pk = t.closest('[data-pick]');
    if (pk) { pickField(pk.dataset.pick, pk.dataset.sid, pk.dataset.k, !!pk.dataset.c); return; }
    const oa = t.closest('[data-optadd]');
    if (oa) { const h = findStep(draft.steps, oa.dataset.optadd); if (h) keepScroll(() => h.s.opts.push({ label: `Option ${h.s.opts.length + 1}`, steps: [] })); return; }
    const ox = t.closest('[data-optx]');
    if (ox) { const [id, i] = ox.dataset.optx.split(':'); const h = findStep(draft.steps, id); if (h) keepScroll(() => h.s.opts.splice(+i, 1)); return; }
    const sid = t.closest('[data-sid]');
    if (sid && sid.tagName === 'BUTTON') {
      const hit = findStep(draft.steps, sid.dataset.sid);
      if (!hit) return;
      const obj = sid.dataset.c ? hit.s.c : hit.s, k = sid.dataset.k;
      if (sid.dataset.val !== undefined) { obj[k] = sid.dataset.val === 'true'; keepScroll(() => {}); }
      if (sid.dataset.day !== undefined) { const n = +sid.dataset.day, ds = obj[k] || []; obj[k] = ds.includes(n) ? ds.filter(x => x !== n) : [...ds, n].sort(); sid.classList.toggle('on'); }
    }
  }

  // a step that can't run: say which one and what's missing
  function problem(s) {
    const need = (v, msg) => (v === undefined || v === null || v === '' ? msg : null);
    switch (s.t) {
      case 'open_app': return need(s.app, 'choose the app');
      case 'show_app': case 'close_app': return need(s.exe, 'choose the app');
      case 'open_url': return /^https?:\/\/\S+$/i.test(s.url || '') ? null : 'the website must start with https://';
      case 'play_song': return need((s.q || '').trim(), 'write what to play');
      case 'keys': return /^[\w,.\-=/;'[\]\\`]+(\s*\+\s*[\w,.\-=/;'[\]\\`]+)*$/i.test(s.keys || '') ? null : 'keys should look like ctrl+shift+t';
      case 'type': return need(s.text, 'write the text to type');
      case 'notify': return need((s.text || '').trim(), 'write the message');
      case 'run': return need(s.id, 'choose the shortcut');
      case 'if': {
        const c = s.c;
        if ((c.t === 'app_open' || c.t === 'app_front') && !c.exe) return 'choose the app in the If';
        if (c.t === 'wifi' && !(c.name || '').trim()) return 'write the Wi-Fi name in the If';
        if (c.t === 'day' && !(c.days || []).length) return 'pick at least one day in the If';
        return null;
      }
    }
    return null;
  }
  function check(d) {
    $$('#flowEd .fl-step.bad').forEach(x => x.classList.remove('bad'));
    if (!d.steps.length) { MG.toast('Add at least one action'); return false; }
    let n = 0, bad = null;
    walk(d.steps, s => { n++; if (!bad) { const p = problem(s); if (p) bad = { s, p, n }; } });
    if (!bad) return true;
    const card = $(`[data-step="${bad.s.id}"]`);
    if (card) { card.classList.add('bad'); card.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    MG.toast(`Step ${bad.n} (${ACTIONS[bad.s.t].name}): ${bad.p}`);
    return false;
  }
  function save() {
    draft.name = (draft.name || '').trim();
    if (!draft.name) { MG.toast('Give the shortcut a name'); $('#flName').focus(); return; }
    if (draft.auto.on === 'time' && !draft.auto.days.length) { MG.toast('Pick at least one day for the time'); return; }
    if (!check(draft)) return;
    if (editingId) flows = flows.map(f => (f.id === editingId ? { ...draft, id: editingId } : f));
    else flows.push({ ...draft, id: uid() });
    saveAll();
    MG.toast(`Saved "${draft.name}"`);
    closeEditor();
  }

  async function newFlow() {
    const it = await pickSheet('New shortcut', TEMPLATES.map((t, i) => ({ i, label: t.name, sub: t.sub, icon: ic(t.icon, t.color) })));
    if (!it) return;
    const t = TEMPLATES[it.i];
    openEditor({ name: it.i ? t.name : '', icon: t.icon, color: t.color, steps: t.steps() });
  }

  // ---------- running ----------
  const STOP = { stop: true }, CANCEL = { cancel: true };
  let running = null;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  function runBar() {
    let el = $('#flowRun');
    if (!el) {
      el = document.createElement('div');
      el.id = 'flowRun';
      el.className = 'flow-run';
      el.innerHTML = '<span class="fr-spin"></span><span class="fr-t"><b id="frName"></b><small id="frStep"></small></span><button class="chip" id="frStop">Stop</button>';
      document.body.appendChild(el);
      $('#frStop').onclick = () => { if (running) running.cancel = true; };
    }
    return el;
  }
  function showStep(s) {
    if (!running) return;
    running.n++;
    $('#frStep').textContent = `${ACTIONS[s.t] ? ACTIONS[s.t].name : ''} · step ${running.n}`;
  }
  async function wait(ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (running && running.cancel) throw CANCEL; await sleep(Math.min(250, end - Date.now())); }
  }
  const act = p => lap().act(p);

  async function evalCond(c) {
    let r = false;
    const L = lap();
    switch (c.t) {
      case 'app_open': r = (L.windows() || []).some(w => exeEq(w.exe, c.exe)); break;
      case 'app_front': { const f = L.front(); r = !!(f && exeEq(f.exe, c.exe)); break; }
      case 'music': { const n = L.nowPlaying(); r = !!(n && n.playing); break; }
      case 'call': r = !!(L.events() && L.events().call); break;
      case 'battery': { const b = L.battery(); r = !!(b && b.present && b.percent != null && b.percent < c.pct); break; }
      case 'charging': { const b = L.battery(); r = !!(b && b.plugged); break; }
      case 'time': {
        const d = new Date(), m = d.getHours() * 60 + d.getMinutes();
        const [fh, fm] = (c.from || '00:00').split(':').map(Number), [th, tm] = (c.to || '23:59').split(':').map(Number);
        const a = fh * 60 + fm, b = th * 60 + tm;
        r = a <= b ? m >= a && m < b : m >= a || m < b;     // also "22:00 to 06:00"
        break;
      }
      case 'day': r = (c.days || []).includes(new Date().getDay()); break;
      case 'wifi': r = String(L.net() || '').trim().toLowerCase() === String(c.name || '').trim().toLowerCase(); break;
      case 'setting': { const q = await L.json('/api/quick'); r = !!(q && q[c.name] && q[c.name].state === 'on'); break; }
      case 'ask': r = !!(await MG.confirm(c.q || 'Continue?', running ? `Shortcut: ${running.name}` : '', 'Yes')); break;
    }
    return c.not ? !r : r;
  }

  async function execList(arr, depth) {
    for (const s of arr) {
      if (running.cancel) throw CANCEL;
      await execStep(s, depth);
    }
  }
  async function execStep(s, depth) {
    showStep(s);
    const L = lap();
    switch (s.t) {
      case 'open_app': await act({ type: 'launch', id: s.app.id }); await wait(500); break;
      case 'show_app': await act({ type: 'appfocus', exe: s.exe }); break;
      case 'close_app': await act({ type: 'appclose', exe: s.exe }); break;
      case 'open_url': await act({ type: 'url', url: s.url }); break;
      case 'create': await act({ type: 'url', url: MG.create.url(s.what) }); break;
      case 'media': {
        const n = L.nowPlaying(), playing = !!(n && n.playing);
        if (s.op === 'next' || s.op === 'prev') await act({ type: 'key', key: s.op });
        else if (s.op === 'toggle' || (s.op === 'play' && !playing) || (s.op === 'pause' && playing)) await act({ type: 'key', key: 'playpause' });
        break;
      }
      case 'play_song': {
        const d = await L.search(s.q, 'yt');
        const r = d && d.items && d.items[0];
        if (!r) throw new Error(`nothing found for "${s.q}"`);
        await act({ type: 'play', url: `https://music.youtube.com/watch?v=${r.id}`, title: r.title || '', artist: r.channel || '' });
        break;
      }
      case 'volume': await act({ type: 'volume', level: s.level }); break;
      case 'mute': await act({ type: 'volume', muted: !!s.on }); break;
      case 'brightness': await act({ type: 'brightness', level: s.level }); break;
      case 'setting': await act({ type: 'qs', name: s.name, on: !!s.on }); break;
      case 'system': await act({ type: 'sys', action: s.action }); break;
      case 'keys': await act({ type: 'combo', keys: s.keys }); break;
      case 'type': await act({ type: 'type', text: s.text }); break;
      case 'wait': await wait(s.sec * 1000); return;
      case 'notify': MG.toast(s.text, null, null, 4500); running.said = Date.now(); return;
      case 'stop': throw STOP;
      case 'run': {
        const f = flows.find(x => x.id === s.id);
        if (!f) throw new Error('that shortcut was deleted');
        if (depth >= 4) throw new Error('too many shortcuts inside each other');
        await execList(f.steps, depth + 1);
        return;
      }
      case 'if': await execList((await evalCond(s.c)) ? s.then : s.else, depth); return;
      case 'menu': {
        const it = await pickSheet(s.q || 'Choose', s.opts.map((o, i) => ({ i, label: o.label || `Choice ${i + 1}`, icon: ic('chev-right') })), { short: true });
        if (!it) throw CANCEL;
        await execList(s.opts[it.i].steps, depth);
        return;
      }
      case 'repeat': for (let k = 0; k < s.times; k++) await execList(s.steps, depth); return;
    }
    await sleep(250);     // a moment between laptop steps, so each one lands
  }

  // "Done" unless the shortcut just showed its own message (don't cover it)
  function done() { if (!running.said || Date.now() - running.said > 4000) MG.toast(`Done: ${running.name}`, null, null, 2500); }
  async function runFlow(f, auto) {
    if (!lap() || !lap().paired()) { MG.toast('Connect the laptop first'); return; }
    if (running) { MG.toast(`"${running.name}" is still running`); return; }
    running = { name: f.name || 'Shortcut', cancel: false, n: 0 };
    const bar = runBar();
    $('#frName').textContent = running.name;
    $('#frStep').textContent = auto ? 'Running by itself' : 'Starting…';
    bar.classList.add('show');
    MG.vibrate(12);
    try {
      if (lap().refreshMedia) await Promise.race([lap().refreshMedia(), sleep(2500)]);
      await execList(f.steps, 0);
      done();
    } catch (e) {
      if (e === STOP) done();
      else if (e === CANCEL) MG.toast(`Stopped "${running.name}"`);
      else MG.toast(`"${running.name}" stopped at step ${running.n}: ${e.network ? "can't reach the laptop" : e.message}`, null, null, 6000);
    } finally {
      running = null;
      bar.classList.remove('show');
    }
  }

  // ---------- running by itself ----------
  const today = () => new Date().toDateString();
  let autoDone = store.get('flowAutoDone', {});
  function autoRun(f, tag) {
    const key = `${f.id}:${tag}`;
    if (autoDone[key] === today()) return;
    autoDone[key] = today();
    store.set('flowAutoDone', autoDone);
    runFlow(f, true);
  }
  function tick() {
    if (!lap() || !lap().paired() || !lap().connected()) return;
    const d = new Date(), hm = `${MG.pad(d.getHours())}:${MG.pad(d.getMinutes())}`;
    flows.forEach(f => {
      const a = f.auto;
      if (a && a.on === 'time' && a.time === hm && (a.days || []).includes(d.getDay())) autoRun(f, 'time');
    });
  }
  let callWas = null, connectedToday = store.get('flowConnectDay', '');
  MG.on('lapevents', ev => {
    const on = !!(ev && ev.call);
    if (callWas !== null && on !== callWas) flows.filter(f => f.auto && f.auto.on === (on ? 'callstart' : 'callend')).forEach(f => runFlow(f, true));
    callWas = on;
  });
  MG.on('lapstats', () => {
    if (connectedToday === today()) return;
    connectedToday = today();
    store.set('flowConnectDay', connectedToday);
    flows.filter(f => f.auto && f.auto.on === 'connect').forEach(f => setTimeout(() => autoRun(f, 'connect'), 1500));
  });

  // ---------- start ----------
  function onDeckClick(e) {
    const b = e.target.closest('[data-flow]');
    if (!b) return;
    const id = b.dataset.flow;
    if (id === 'new') { newFlow(); return; }
    const f = flows.find(x => x.id === id);
    if (!f) return;
    if (editMode) openEditor(f);
    else { b.classList.remove('hit'); void b.offsetWidth; b.classList.add('hit'); runFlow(f); }
  }
  let pressT = null;
  MG.on('start', () => {
    const g = $('#flowGrid');
    if (g) {
      g.addEventListener('click', onDeckClick);
      // long-press a shortcut to edit it
      g.addEventListener('pointerdown', e => {
        const b = e.target.closest('[data-flow]');
        if (!b || b.dataset.flow === 'new') return;
        clearTimeout(pressT);
        pressT = setTimeout(() => { pressT = 'fired'; const f = flows.find(x => x.id === b.dataset.flow); if (f) { MG.vibrate(20); openEditor(f); } }, 550);
      });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => g.addEventListener(ev, () => { if (pressT !== 'fired') clearTimeout(pressT); }));
      g.addEventListener('click', e => { if (pressT === 'fired') { e.stopImmediatePropagation(); pressT = null; } }, true);
      g.addEventListener('contextmenu', e => e.preventDefault());
    }
    const eb = $('#flowEditBtn');
    if (eb) eb.onclick = () => { editMode = !editMode; render(); };
    render();
    setInterval(tick, 15000);
    setTimeout(tick, 3000);
  });

  MG.pick = pickSheet;   // a list sheet other parts use too (Quick create's account picker)
  MG.flows = {
    list: () => flows.slice(),
    dockList: () => flows.filter(f => f.dock !== false),
    icon: f => iconSvg(f),
    run: id => { const f = flows.find(x => x.id === id); if (f) runFlow(f); },
    edit: id => { const f = flows.find(x => x.id === id); if (f) openEditor(f); },
    create: newFlow
  };
})();
