// Quick create: one tap opens a new Google Sheet, Doc, Slides, Meet, mail, event, form or Drive on the
// laptop, in the Google account you picked once (saved; Google's own "authuser" setting picks the account).
// Without a laptop it opens on the phone instead.
(() => {
  const { $, store, esc } = MG;
  const ITEMS = [
    { k: 'sheet', name: 'Sheet', long: 'Google Sheet', icon: 'grid', color: '#34a853', url: 'https://docs.google.com/spreadsheets/create' },
    { k: 'doc', name: 'Doc', long: 'Google Doc', icon: 'note', color: '#4285f4', url: 'https://docs.google.com/document/create' },
    { k: 'slides', name: 'Slides', long: 'Google Slides', icon: 'slides', color: '#fbbc04', url: 'https://docs.google.com/presentation/create' },
    { k: 'meet', name: 'Meet', long: 'Google Meet', icon: 'video', color: '#00ac47', url: 'https://meet.google.com/new' },
    { k: 'mail', name: 'Mail', long: 'email', icon: 'mail', color: '#ea4335', url: 'https://mail.google.com/mail/?view=cm&fs=1' },
    { k: 'event', name: 'Event', long: 'calendar event', icon: 'calendar', color: '#4285f4', url: 'https://calendar.google.com/calendar/r/eventedit' },
    { k: 'form', name: 'Form', long: 'Google Form', icon: 'list', color: '#a06cd5', url: 'https://docs.google.com/forms/create' },
    { k: 'drive', name: 'Drive', long: 'Google Drive', icon: 'drive', color: '#1fa463', url: 'https://drive.google.com/drive/my-drive' }
  ];
  const isMail = s => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '').trim());
  const accounts = () => store.get('gAccounts', []);
  const chosen = () => store.get('gAccount', null);          // null = never asked; '' = the browser's default account
  const short = a => (a ? (a.length > 24 ? a.slice(0, 22) + '…' : a) : 'Default account');

  function url(k, acct = chosen()) {
    const it = ITEMS.find(x => x.k === k);
    if (!it) return null;
    if (!acct) return it.url;
    return it.url + (it.url.includes('?') ? '&' : '?') + 'authuser=' + encodeURIComponent(acct);
  }

  // the Google accounts signed in to the laptop's browser (the helper reads them from the browser's Gmail
  // history); the last list is kept so the picker still shows it when the laptop is away
  async function laptopAccounts() {
    const L = MG.laptop;
    if (L && L.get && L.paired() && L.connected()) {
      try {
        const r = await L.get('/api/gaccounts', 4000);
        if (r && Array.isArray(r.accounts)) store.set('gLaptop', { browser: r.browser || 'browser', list: r.accounts.filter(a => isMail(a.email)) });
      } catch { /* older helper or away: use the saved list */ }
    }
    return store.get('gLaptop', null);
  }
  const DAY = 86400;
  function usedAgo(t) {
    if (!t) return '';
    const d = Math.floor((Date.now() / 1000 - t) / DAY);
    return d <= 0 ? 'Used today' : d === 1 ? 'Used yesterday' : d < 30 ? `Used ${d} days ago` : d < 365 ? `Used ${Math.floor(d / 30)} mo ago` : 'Not used for a year';
  }

  // pick (and save) the account — shown the first time only, or when you tap the account chip
  async function pickAccount(first) {
    const cur = chosen();
    const lap = await laptopAccounts();
    const lapList = (lap && lap.list) || [];
    const lapSet = new Set(lapList.map(a => a.email));
    const own = accounts().filter(a => !lapSet.has(a));
    const pic = (a, fb) => `<span class="fl-pic"${a === cur ? ' style="color:var(--ac2)"' : ''}>${MG.ic(a === cur ? 'check' : fb)}</span>`;
    const tag = (a, s) => [a === cur ? 'In use' : '', s].filter(Boolean).join(' · ');
    const items = [
      ...(lapList.length ? [{ header: `Signed in on the laptop's ${lap.browser}` }] : []),
      ...lapList.map(a => ({ v: a.email, label: a.email, sub: tag(a.email, usedAgo(a.used)), icon: pic(a.email, 'mail') })),
      ...(own.length ? [{ header: lapList.length ? 'Added by you' : 'Your accounts' }] : []),
      ...own.map(a => ({ v: a, label: a, sub: tag(a, ''), icon: pic(a, 'mail') })),
      ...(lapList.length || own.length ? [{ header: 'More' }] : []),
      { v: '', label: "The browser's default account", sub: cur === '' ? 'In use' : 'Whichever account the browser opens first', icon: pic('', 'globe') },
      { v: '+', label: 'Add another account…', sub: lapList.length ? 'Not in the list? Type its email once' : 'Type the email address once', icon: `<span class="fl-pic">${MG.ic('plus')}</span>` },
      ...(own.length ? [{ v: '-', label: 'Remove an account you added…', icon: `<span class="fl-pic">${MG.ic('trash')}</span>` }] : [])
    ];
    const it = await MG.pick(first ? 'Which Google account should these open in?' : 'Google account', items, { short: true });
    if (!it) return first ? null : cur;
    if (it.v === '+') {
      const a = await MG.prompt('Google account email', '', 'name@gmail.com');
      if (!a) return pickAccount(first);
      if (!isMail(a)) { MG.toast("That doesn't look like an email address"); return pickAccount(first); }
      const e = a.trim().toLowerCase();
      store.set('gAccounts', [...accounts().filter(x => x !== e), e]);
      return save(e);
    }
    if (it.v === '-') {
      const r = await MG.pick('Remove which account?', own.map(a => ({ v: a, label: a, icon: `<span class="fl-pic">${MG.ic('trash')}</span>` })), { short: true });
      if (r) {
        store.set('gAccounts', accounts().filter(x => x !== r.v));
        if (chosen() === r.v) store.set('gAccount', '');
        MG.toast(`Removed ${r.v}`);
        paintAll();
      }
      return chosen();
    }
    return save(it.v);
  }
  function save(a) {
    store.set('gAccount', a);
    paintAll();
    MG.toast(a ? `New files open in ${a}` : "New files open in the browser's default account", null, null, 3000);
    return a;
  }

  async function open(k, el) {
    let acct = chosen();
    if (acct === null) { acct = await pickAccount(true); if (acct === null) return; }
    const it = ITEMS.find(x => x.k === k), u = url(k, acct);
    if (!it || !u) return;
    if (el) { el.classList.remove('hit'); void el.offsetWidth; el.classList.add('hit'); }
    MG.vibrate(10);
    const L = MG.laptop;
    if (L && L.paired() && L.connected()) {
      const r = await L.send({ type: 'url', url: u }, null, true);
      if (r) MG.toast(`Opening a new ${it.long} on the laptop${acct ? ` (${acct})` : ''}`, null, null, 2500);
    } else {
      window.open(u, '_blank', 'noopener');
    }
  }

  // ---------- the panels (dock middle card when no music plays; Laptop › Deck) ----------
  const tile = (it, cls) => `<button class="${cls}" data-qc="${it.k}" type="button" aria-label="New ${esc(it.long)}"><span class="qc-ic" style="--qc:${it.color}">${MG.ic(it.icon)}</span><span>${esc(it.name)}</span></button>`;
  function paintAll() {
    const a = chosen();
    document.querySelectorAll('[data-qc-acct]').forEach(b => { b.innerHTML = `${MG.ic('mail')}<span>${esc(a === null ? 'Choose account' : short(a))}</span>`; b.title = a || "The browser's default Google account"; });
    const deck = $('#qcDeck');
    if (deck && !deck.children.length) deck.innerHTML = ITEMS.map(it => tile(it, 'dk qc-tile')).join('');
  }
  const panel = () => `<div class="qc-head"><b>Quick create</b><button class="qc-acct" data-qc-acct type="button"></button></div>
    <div class="qc-grid">${ITEMS.map(it => tile(it, 'qc-t')).join('')}</div>`;

  document.addEventListener('click', e => {
    const a = e.target.closest('[data-qc-acct]');
    if (a) { e.stopPropagation(); pickAccount(false); return; }
    const t = e.target.closest('[data-qc]');
    if (t) { e.stopPropagation(); open(t.dataset.qc, t); }
  }, true);

  MG.on('start', paintAll);
  MG.create = { items: ITEMS, url, open, pickAccount, panel, paint: paintAll };
})();
