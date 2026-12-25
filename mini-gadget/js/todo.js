'use strict';
/* Feature 3: To-do list — add, edit, tick off, delete (with undo). */
(() => {
  const { $, store, esc, uid } = MG;
  let tasks = store.get('todos', []);

  function save() { store.set('todos', tasks); render(); }

  function render() {
    const open = tasks.filter(t => !t.done);
    const done = tasks.filter(t => t.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
    $('#todoCount').textContent = open.length ? `${open.length} left` : (tasks.length ? 'All done' : '');
    $('#todoEmpty').hidden = tasks.length > 0;
    $('#todoClear').hidden = done.length === 0;
    $('#todoList').innerHTML = [...open, ...done].map(t => `
      <li class="task${t.done ? ' done' : ''}" data-id="${t.id}">
        <button class="chk" data-act="toggle" aria-label="${t.done ? 'Mark not done' : 'Mark done'}">${t.done ? MG.ic('check') : ''}</button>
        <span class="txt" data-act="edit">${esc(t.text)}</span>
        <button class="del" data-act="del" aria-label="Delete">${MG.ic('trash')}</button>
      </li>`).join('');
  }

  async function onListClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = btn.closest('.task').dataset.id;
    const t = tasks.find(x => x.id === id);
    if (!t) return;
    const act = btn.dataset.act;
    if (act === 'toggle') {
      t.done = !t.done;
      t.doneAt = t.done ? Date.now() : null;
      if (t.done) MG.vibrate(20);
      save();
    } else if (act === 'edit') {
      const v = await MG.prompt('Edit task', t.text);
      if (v === null) return;
      if (v.trim()) { t.text = v.trim(); save(); }
      else MG.toast('Task text cannot be empty');
    } else if (act === 'del') {
      const idx = tasks.indexOf(t);
      tasks.splice(idx, 1);
      save();
      MG.toast('Task deleted', 'Undo', () => { tasks.splice(Math.min(idx, tasks.length), 0, t); save(); }, 5000);
    }
  }

  async function clearDone() {
    const removed = tasks.filter(t => t.done);
    if (!removed.length) return;
    tasks = tasks.filter(t => !t.done);
    save();
    MG.toast(`Cleared ${removed.length} task${removed.length > 1 ? 's' : ''}`, 'Undo', () => { tasks = tasks.concat(removed); save(); }, 5000);
  }

  MG.todos = {
    list: () => tasks.slice(),
    // voice notes add their to-dos here; returns the new ids (to take them back with Undo)
    add(texts, from) {
      const made = texts.map(text => ({ id: uid(), text: String(text).slice(0, 300), done: false, created: Date.now(), doneAt: null, from }));
      tasks = made.concat(tasks);
      save();
      return made.map(t => t.id);
    },
    remove(ids) {    // only the ones not ticked off yet
      const n = tasks.length;
      tasks = tasks.filter(t => !(ids.includes(t.id) && !t.done));
      if (tasks.length !== n) save();
    }
  };
  MG.views.todo = { enter() { tasks = store.get('todos', []); render(); } };

  MG.on('start', () => {
    $('#todoForm').addEventListener('submit', e => {
      e.preventDefault();
      const inp = $('#todoInput');
      const v = inp.value.trim();
      if (!v) return;
      tasks.unshift({ id: uid(), text: v, done: false, created: Date.now(), doneAt: null });
      inp.value = '';
      save();
    });
    $('#todoList').addEventListener('click', onListClick);
    $('#todoClear').onclick = clearDone;
    render();
  });
})();
