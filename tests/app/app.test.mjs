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
