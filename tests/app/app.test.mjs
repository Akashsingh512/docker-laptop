// The phone app in a real (headless) browser at the Lava Z3's screen size, with a fake laptop.
// Run: node --test tests/app/   (screenshots of each check land in tests/app/shots/)
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch, sleep } from './harness.mjs';

let B;
before(async () => { B = await launch(); });
after(async () => { if (B) await B.close(); });
const noErrors = what => assert.deepEqual(B.errors, [], `${what}: the page threw errors`);

// Anything in the dock's three cards that spills out, overlaps or gets cut off
const DOCK_PROBLEMS = `(() => {
  const out = [], R = e => e.getBoundingClientRect();
  const vis = e => { const b = R(e), cs = getComputedStyle(e); return b.width > 0 && b.height > 0 && cs.visibility !== 'hidden' && cs.opacity !== '0' && !e.closest('[hidden]'); };
  const name = e => (e.id ? '#' + e.id : e.tagName.toLowerCase() + '.' + [...e.classList].join('.')) + (e.innerText ? ' "' + e.innerText.trim().replace(/\\s+/g, ' ').slice(0, 18) + '"' : '');
  const cards = [...document.querySelectorAll('.dock .dk-in > section')].filter(vis);
  for (const c of cards) {
    const cb = R(c);
    if (cb.left < -1 || cb.top < -1 || cb.right > innerWidth + 1 || cb.bottom > innerHeight + 1) out.push('card off screen ' + name(c));
    for (const e of c.querySelectorAll('*')) {
      if (!vis(e) || (e.closest('svg') && e.tagName !== 'svg')) continue;
      const b = R(e);
      if (b.left < cb.left - 1 || b.right > cb.right + 1 || b.top < cb.top - 1 || b.bottom > cb.bottom + 1) out.push('sticks out of its card: ' + name(e));
    }
    for (const p of [c, ...c.querySelectorAll('*')]) {
      const kids = [...p.children].filter(k => vis(k) && !['absolute', 'fixed'].includes(getComputedStyle(k).position));
      for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) {
        const a = R(kids[i]), b = R(kids[j]);
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2) out.push('overlap: ' + name(kids[i]) + ' x ' + name(kids[j]));
      }
    }
  }
  for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) {
    const a = R(cards[i]), b = R(cards[j]);
    if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) out.push('cards overlap');
  }
  return [...new Set(out)];
})()`;

test('starts without errors and shows the home cards', async () => {
  await B.open();
  const tiles = await B.ev(`[...document.querySelectorAll('#tiles .tile')].map(t => t.dataset.go)`);
  assert.deepEqual(tiles, ['pet', 'todo', 'reminders', 'notes', 'calc', 'laptop', 'settings']);
  assert.ok(await B.ev(`!!document.querySelector('#miniWeather[data-go="weather"]')`), 'weather stays reachable from the weather line');
  await B.shot('home');
  noErrors('home');
});

test('every page opens without errors', async () => {
  await B.open();
  const views = await B.ev(`[...new Set([...document.querySelectorAll('[data-go]')].map(b => b.dataset.go).concat(Object.keys(MG.views)))].filter(v => v !== 'camera')`);
  assert.ok(views.length >= 10, 'found the pages');
  for (const v of views) {
    await B.ev(`MG.go(${JSON.stringify(v)})`);
    await sleep(250);
    assert.equal(await B.ev('MG.current()'), v, `opened ${v}`);
    noErrors(`page ${v}`);
  }
  await B.ev(`MG.go('home')`);
});

for (const [w, h, busy, clock, h24] of [[800, 360, false], [800, 360, true], [690, 360, true], [690, 360, true, '12:58'], [800, 360, false, '23:58', true]]) {
  test(`dock fits a ${w}x${h} screen${busy ? ' with laptop lights' : ''}${clock ? ' at ' + clock : ''}`, async () => {
    await B.open({ w, h, settings: { dock: true, h24: !!h24 }, clock });
    B.S.busy = busy;
    await B.waitFor(`!!document.querySelector('.dock.on')`, 8000, 'the dock');
    await sleep(busy ? 3500 : 1200);
    await B.shot(`dock-${w}x${h}${busy ? '-busy' : ''}${clock ? '-' + clock.replace(':', '') : ''}`);
    if (clock) assert.match(await B.ev(`document.querySelector('#dkTime').textContent.replace(/\\s/g, '')`), new RegExp('^' + clock.replace(/^0/, '')));
    assert.deepEqual(await B.ev(DOCK_PROBLEMS), []);
    noErrors('dock');
  });
}

test('Google Meet: raise hand presses the button on the laptop, leaving takes a second tap', async () => {
  await B.open({ w: 800, h: 360, settings: { dock: true } });
  B.S.windows = [{ id: 77, exe: 'brave.exe', title: 'Meet - abc-defg-hij - Brave' }, { id: 22, exe: 'WhatsApp.exe', title: 'WhatsApp' }, { id: 33, exe: 'Code.exe', title: 'Code' }];
  const tap = t => B.ev(`(() => { const b = [...document.querySelectorAll('.dock .dk-q')].find(x => x.innerText.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(t)}); if (b) b.click(); return !!b; })()`);
  const label = t => B.waitFor(`[...document.querySelectorAll('.dock .dk-q')].some(x => x.innerText.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(t)})`, 10000, t);
  const meets = () => B.S.posts.filter(p => p.type === 'meet').map(p => p.op);
  // the browser's Google Meet page, while another app is in front
  await B.waitFor(`document.querySelectorAll('.dock .dk-chip').length >= 2`, 10000, 'the app chips');
  await B.ev(`MG.appctx.dockRun('page:77')`);
  await label('Leave call');
  await B.shot('meet-page');
  assert.equal(await B.ev(`getComputedStyle(document.querySelector('.dock .dk-q.leave')).backgroundColor`), 'rgb(214, 58, 58)', 'leaving is red');
  assert.ok(await tap('Raise hand'));
  await sleep(400);
  assert.deepEqual(meets(), ['hand']);
  assert.ok(await tap('Leave call'));
  await label('Tap again');
  assert.deepEqual(meets(), ['hand'], 'the first tap only asks');
  assert.ok(await tap('Tap again'));
  await sleep(400);
  assert.deepEqual(meets(), ['hand', 'leave']);
  // the call page, which comes up by itself while the mic is in use
  B.S.call = { on: true, kind: 'meet', win: 77, title: 'Meet', mic: true, cam: false, micMuted: false };
  await label('Mute mic');
  assert.ok(await tap('Raise hand'));
  await sleep(400);
  assert.ok(await tap('Leave call'));
  await label('Tap again');
  await B.shot('meet-call');
  assert.ok(await tap('Tap again'));
  await sleep(400);
  assert.deepEqual(meets(), ['hand', 'leave', 'hand', 'leave']);
  assert.equal(B.S.posts.filter(p => p.type === 'meet').every(p => p.target === 77), true, 'sent to the Meet window');
  noErrors('Meet');
});

test('the seconds dot stays inside its bar as the minute turns', async () => {
  await B.open({ w: 800, h: 360, settings: { dock: true }, clock: '10:05:53' });
  await B.waitFor(`!!document.querySelector('.dock.on')`, 8000, 'the dock');
  const r = await B.ev(`new Promise(done => { let out = 0; const seen = new Set(), t0 = performance.now();
    const t = setInterval(() => { const h = document.querySelector('#dkSecHead').getBoundingClientRect(), b = document.querySelector('.dk-sec').getBoundingClientRect();
      out = Math.max(out, b.left - h.left, h.right - b.right); seen.add(new Date().getSeconds());
      if (performance.now() - t0 > 9000) { clearInterval(t); done({ out, end: seen.has(59), start: seen.has(1) }); } }, 60); })`);
  assert.ok(r.end && r.start, 'saw the minute turn');
  assert.ok(r.out <= 1, `the dot stuck out by ${r.out}px`);
});

for (const [w, h] of [[800, 360], [690, 360]]) {
  test(`window previews stay readable with 5 windows open (${w}x${h})`, async () => {
    await B.open({ w, h, settings: { dock: true } });
    B.S.pics = true; B.S.busy = true;
    B.S.windows = ['brave.exe', 'Code.exe', 'WhatsApp.exe', 'Code.exe', 'Code.exe'].map((exe, i) => ({ id: 101 + i, exe, title: `Window number ${i + 1}`, min: i === 4 }));
    await B.waitFor(`document.querySelectorAll('#dkWins .dk-win').length === 5 && document.querySelectorAll('#dkWins .dk-wth').length >= 4 && document.querySelectorAll('#dkWins .dk-wbadge').length >= 3`, 20000, 'five previews with icons');
    await sleep(500);
    await B.shot(`dock-5-windows-${w}`);
    const r = await B.ev(`(() => { const R = e => e.getBoundingClientRect(), box = document.querySelector('#dkWins'), b = R(box), card = R(box.parentElement);
      box.scrollLeft = 0; const wins = [...box.children].map(k => { const v = R(k.querySelector('.dk-wv')), g = k.querySelector('.dk-wbadge'); return { w: v.width, h: v.height, badge: g ? R(g).width / v.width : 0 }; });
      const first = R(box.children[0]).left >= b.left; box.scrollLeft = 9999;
      return { wins, first, last: R(box.children[4]).right <= b.right + 1, inside: b.right <= card.right + 1 && b.bottom <= innerHeight, scrolled: box.scrollLeft }; })()`);
    for (const x of r.wins) { assert.ok(x.w >= 60 && x.h >= 37, `preview too small: ${x.w}x${x.h}`); assert.ok(x.badge <= 0.4, `the icon covers the preview: ${x.badge}`); }
    assert.ok(r.first && r.last && r.scrolled > 0 && r.inside, 'every window can be reached: ' + JSON.stringify(r));
    // new previews and one missed answer must not rebuild or hide the strip (that is what blinked)
    await B.ev(`(() => { const box = document.querySelector('#dkWins'), W = window.__blink = { gone: 0, added: 0, hidden: 0, empty: 0, pics: 0 };
      box.scrollLeft = 40;
      new MutationObserver(ms => { for (const m of ms) {
        if (m.target === box && m.type === 'childList') { W.gone += m.removedNodes.length; W.added += m.addedNodes.length; }
        else if (m.type === 'childList') { W.pics += [...m.addedNodes].filter(n => n.className === 'dk-wth').length; }
      } if (box.hidden) W.hidden++; if ([...box.querySelectorAll('.dk-wth')].some(i => !i.complete || !i.naturalWidth)) W.empty++; })
        .observe(box, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] }); })()`);
    B.S.drop = 1;
    await B.waitFor(`window.__blink.pics >= 4`, 20000, 'fresh previews');
    assert.equal(B.S.drop, 0, 'one answer was missed');
    const k = await B.ev(`({ ...window.__blink, x: document.querySelector('#dkWins').scrollLeft })`);
    assert.deepEqual([k.gone, k.added, k.hidden, k.empty, k.x], [0, 0, 0, 0, 40], 'the strip blinked: ' + JSON.stringify(k));
    noErrors('5 windows');
  });
}

test('pet visits the dock without covering anything', async () => {
  await B.open({ w: 800, h: 360, settings: { dock: true }, store: { petKind: 'cat', petAcc: 'party' } });
  await B.waitFor(`!!document.querySelector('.dock.on')`, 8000, 'the dock');
  await sleep(1200);
  await B.ev(`document.querySelector('.dock').classList.remove('hint')`);
  assert.equal(await B.ev('MG.dockPet.come()'), true, 'the pet came');
  await B.waitFor(`!!document.querySelector('.dkp.walk')`, 3000, 'the pet to walk in');
  await B.waitFor(`!document.querySelector('.dkp.walk')`, 9000, 'the pet to stop walking');
  const covers = await B.ev(`(() => {
    const pr = document.querySelector('.dkp').getBoundingClientRect(), out = [];
    for (const e of document.querySelectorAll('.dock .dk-in > section *')) {
      const b = e.getBoundingClientRect(), cs = getComputedStyle(e);
      if (!b.width || !b.height || cs.visibility === 'hidden' || e.closest('[hidden]') || (e.closest('svg') && e.tagName !== 'svg')) continue;
      if (Math.min(pr.right, b.right) - Math.max(pr.left, b.left) > 1 && Math.min(pr.bottom, b.bottom) - Math.max(pr.top, b.top) > 1) out.push(e.id || e.className);
    }
    return out;
  })()`);
  await B.shot('dock-pet');
  assert.deepEqual(covers, [], 'the pet sits only in empty space');
  await B.ev(`document.querySelector('.dkp').click()`);
  assert.equal(await B.ev(`JSON.parse(localStorage.getItem('mg:petPats')).n`), 1, 'a tap counts as a pat');
  assert.equal(await B.ev(`!!document.querySelector('.dock.on:not(.away)')`), true, 'tapping the pet does not leave the dock');
  noErrors('pet visit');
});

test('voice note: only items that match your words are added', async () => {
  await B.open({ hash: 'notes' });
  await B.ev(`window.__heard.push('um tomorrow apples bread water plants plumber five')`);
  await B.ev(`document.querySelector('#vnStart').click()`);
  await sleep(1800);
  await B.ev(`document.querySelector('[data-vn="done"]').click()`);
  await B.waitFor(`MG.todos.list().length > 0`, 20000, 'the to-dos from the voice note');
  await sleep(500);
  assert.deepEqual(await B.ev(`MG.todos.list().map(t => t.text)`), ['Buy apples and bread', 'Water the plants in the evening', 'Call the plumber at 5'],
    '"Pay the electricity bill" was never said, so it is not added');
  const rems = await B.ev(`MG.reminders.list().map(r => r.text)`);
  assert.deepEqual(rems.sort(), ['Call the plumber', 'Water the plants'], '"Meet Rahul" quotes words that were never said');
  const toast = await B.ev(`[...document.querySelectorAll('.toast')].map(t => t.innerText).join(' ')`);
  assert.match(toast, /3 to check/);
  const id = await B.ev('MG.notes.all()[0].id');
  await B.ev(`MG.noteCheck.open(${JSON.stringify(id)})`);
  await sleep(500);
  assert.equal(await B.ev(`document.querySelectorAll('.nc-row.warn').length`), 3, 'three items wait for a check');
  assert.match(await B.ev(`document.querySelector('.nc-said').innerText`), /call the plumber at five/);
  await B.shot('voice-note-check');
  await B.ev(`document.querySelector('.nc-row.warn [data-nc="add"]').click()`);
  await sleep(300);
  assert.equal(await B.ev('MG.todos.list().length'), 4, '"Add anyway" adds it');
  noErrors('voice note');
});

test('notes search finds notes by any word', async () => {
  const now = Date.now();
  await B.open({ hash: 'notes', store: { notes: [
    { id: 'n1', text: 'Shopping\nmilk, bread and eggs', updated: now }, { id: 'n2', text: 'Work\ncall the plumber about the sink', updated: now - 1000 },
    { id: 'n3', text: 'Ideas\nnew dock theme', updated: now - 2000 }] } });
  const visible = () => B.ev(`[...document.querySelectorAll('#noteList .note')].filter(n => !n.hidden && n.offsetParent).length`);
  assert.equal(await visible(), 3);
  await B.ev(`(i => { i.value = 'plumber sink'; i.dispatchEvent(new Event('input', { bubbles: true })); })(document.querySelector('#noteSearch'))`);
  await sleep(300);
  assert.equal(await visible(), 1);
  assert.match(await B.ev(`document.querySelector('#noteList mark').textContent`), /plumber|sink/i);
  await B.ev(`(i => { i.value = 'nothing like this'; i.dispatchEvent(new Event('input', { bubbles: true })); })(document.querySelector('#noteSearch'))`);
  await sleep(300);
  assert.equal(await visible(), 0);
  noErrors('notes search');
});

// ---------- the encrypted link to the laptop ----------
const lapStore = () => B.ev(`JSON.parse(localStorage.getItem('mg:laptop') || 'null')`);

test('pairing with the laptop code makes an encrypted link', async () => {
  await B.open({ laptop: false, hash: 'laptop' });
  await B.ev(`document.querySelector('#lapHost').value = '192.168.0.47'; document.querySelector('#lapPin').value = 'testc-qde23'; document.querySelector('#lapConnect').click()`);
  await B.waitFor(`MG.laptop.paired()`, 15000, 'the phone to pair');
  const cfg = await lapStore();
  assert.equal(cfg.sid, 'paired0000000001');
  assert.match(cfg.key, /^[0-9a-f]{64}$/);
  assert.equal(cfg.token, undefined);
  assert.equal(await B.ev(`document.querySelector('#lapPin').value`), '', 'the code is not kept');
  await B.waitFor(`document.querySelector('#lapSetup').hidden`, 5000, 'the setup screen to close');
  const before = B.S.seen;
  const stats = await B.ev(`MG.laptop.get('/api/stats').then(r => r.name)`);
  assert.equal(stats, 'Test laptop', 'an encrypted request with the new key works');
  assert.ok(B.S.seen > before);
  assert.equal(B.S.bad, 0, 'the laptop never got a request it could not check');
  await B.shot('pair-ok');
  noErrors('pairing');
});

test('a wrong code: the laptop makes a new one and the phone waits 30 seconds', async () => {
  await B.open({ laptop: false, hash: 'laptop' });
  await B.ev(`document.querySelector('#lapHost').value = '192.168.0.47'; document.querySelector('#lapPin').value = 'AAAAA-BBBBB'; document.querySelector('#lapConnect').click()`);
  await B.waitFor(`/Wait \\d+ s/.test(document.querySelector('#lapConnect').textContent)`, 15000, 'the wait countdown');
  assert.equal(await B.ev(`document.querySelector('#lapConnect').disabled`), true);
  assert.match(await B.ev(`document.querySelector('#lapSetupMsg').innerText`), /new code/);
  assert.equal(B.S.link.wrong, 1);
  assert.equal(B.S.link.code, 'NEWCQDE234', 'the laptop changed its code');
  assert.equal(await B.ev(`MG.laptop.paired()`), false);
  await B.shot('pair-wrong');
  noErrors('wrong code');
});

test('unsigned answers are refused, and 9 hours unused asks to scan again', async () => {
  await B.open({ hash: 'laptop' });
  B.S.plain = true;
  const err = await B.ev(`MG.laptop.get('/api/stats').then(() => 'accepted', e => e.message)`);
  assert.match(err, /did not come from your laptop/);
  assert.equal(await B.ev(`MG.laptop.paired()`), true, 'a bad answer does not unpair');
  B.S.plain = false;
  B.S.expire = true;
  await B.ev(`MG.laptop.get('/api/stats').catch(() => 0)`);
  await B.waitFor(`!MG.laptop.paired()`, 5000, 'the phone to drop the expired link');
  assert.equal((await lapStore()).key, undefined, 'the old key is gone from the phone');
  await B.waitFor(`document.body.innerText.includes('9 hours')`, 5000, 'the message to show');
  assert.equal(await B.ev(`document.querySelector('#lapSetup').hidden`), false, 'the pairing screen is back');
  noErrors('expiry');
});

test('a phone paired before the upgrade is asked to scan once', async () => {
  await B.open({ laptop: false, store: { laptop: { host: '192.168.0.47', token: 'old-plain-token', name: 'Test laptop' } } });
  assert.equal(await B.ev(`MG.laptop.paired()`), false);
  assert.equal((await lapStore()).token, undefined, 'the old token is deleted');
  assert.equal((await lapStore()).host, '192.168.0.47', 'the address is kept');
  await B.waitFor(`document.body.innerText.includes('Scan the code on the laptop once')`, 5000, 'the upgrade message');
  assert.equal(B.S.bad, 0, 'nothing was sent with the old token');
  noErrors('upgrade');
});