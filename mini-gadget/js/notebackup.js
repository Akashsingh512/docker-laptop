'use strict';
/* Notes backup: every note (and a voice note's recording) is copied to the laptop, into
   Documents › Mini Gadget Notes, as a readable .md file plus the audio. If this phone loses a
   recording (Chrome's data cleared, new phone), it is fetched back from the laptop. */
(() => {
  const { $, store } = MG;
  const on = () => MG.settings.noteBackup !== false;
  const near = () => MG.laptop && MG.laptop.paired && MG.laptop.paired() && MG.laptop.connected();
  let busy = false, timer = 0, old = false, info = store.get('noteBakInfo', null), restored = false;
  const b64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });

  function later(ms = 3000) { clearTimeout(timer); timer = setTimeout(run, ms); }
  async function run() {
    if (busy || old || !on() || !near() || !MG.notes) return;
    const due = MG.notes.all().filter(n => n.text && n.text.trim() && n.ai !== 'pending' && (n.bak !== n.updated || (n.audio && !n.bakA)));
    if (!due.length) { restore(); return; }
    busy = true;
    try {
      for (const n of due.slice(0, 8)) {
        const body = { note: { id: n.id, text: n.text, raw: n.raw || '', created: n.created || 0, updated: n.updated, voice: !!n.voice, secs: n.secs || 0, ai: n.ai || '' } };
        let sentAudio = false;
        if (n.audio && !n.bakA) {
          const r = await MG.idb.get('vnaudio', n.id).catch(() => null);
          if (r && r.blob) { body.audio = await b64(r.blob); body.mime = r.blob.type; sentAudio = true; }
        }
        const res = await MG.laptop.post('/api/notebackup', body, 90000);
        MG.notes.mark(n.id, { bak: n.updated, bakA: !!(n.bakA || sentAudio) });
        if (res && res.folder) { info = { folder: res.folder, at: Date.now() }; store.set('noteBakInfo', info); }
      }
      paint();
    } catch (e) {
      if (/not found/i.test(e.message || '')) old = true;          // an older laptop helper: no backups there yet
    } finally {
      busy = false;
      if (!old && due.length > 8) later(1500);
    }
  }
  // recordings this phone no longer has come back from the laptop (once per start)
  async function restore() {
    if (restored || old || !near() || !MG.notes) return;
    restored = true;
    const want = MG.notes.all().filter(n => n.audio);
    for (const n of want) {
      const has = await MG.idb.get('vnaudio', n.id).catch(() => null);
      if (has && has.blob) continue;
      try {
        const blob = await MG.laptop.getBlob('/api/notebackup/audio?id=' + encodeURIComponent(n.id), 60000);
        if (blob && blob.size) await MG.idb.put('vnaudio', { id: n.id, blob, secs: n.secs || 0, created: n.created || n.updated });
      } catch (e) { /* not on the laptop either */ }
    }
  }
  function paint() {
    const el = $('#noteBak');
    if (!el) return;
    el.hidden = !on() || !info;
    if (!el.hidden) el.innerHTML = `${MG.ic('laptop')}<span>Backed up on the laptop in <b>${MG.esc(String(info.folder).split(/[\\/]/).slice(-2).join(' › '))}</b></span><button class="linkish" id="noteBakOpen" type="button">Open folder</button>`;
  }
  async function openFolder() {
    if (!near()) { MG.toast('Connect to the laptop first'); return; }
    try { const r = await MG.laptop.act({ type: 'notesfolder' }); MG.toast((r && r.msg) || 'Opened on the laptop'); } catch (e) { MG.toast(e.network ? "Can't reach the laptop" : e.message); }
  }

  MG.on('noteschange', () => later(4000));
  MG.on('lapstats', () => later(2500));
  MG.on('settings', () => { paint(); later(1000); });
  MG.on('start', () => {
    paint();
    document.addEventListener('click', e => { if (e.target.closest('#noteBakOpen')) openFolder(); });
  });
  MG.noteBackup = { run, openFolder };
})();
