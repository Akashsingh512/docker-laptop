/* Camera: front/back, 3 s / 10 s timer, grid, download or share the photo. */
(() => {
  const { $, store } = MG;
  let stream = null, facing = store.get('camFacing', 'user'), timerSec = store.get('camTimer', 0), grid = store.get('camGrid', false);
  let lastBlob = null, lastUrl = null, counting = false;
  const TIMERS = [0, 3, 10];

  function msg(html) { const m = $('#camMsg'); m.hidden = !html; m.innerHTML = html || ''; }

  async function startCam() {
    stopCam();
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      msg(MG.secureHelp('Camera'));
      return;
    }
    msg('');
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false
      });
    } catch (e) {
      msg(`<div class="card"><h2>Camera not available</h2><p class="mut small">${e.name === 'NotAllowedError'
        ? 'Camera permission was blocked. Tap the lock icon in Chrome’s address bar → Permissions → Camera → Allow, then come back.'
        : 'Another app may be using the camera. Close it and try again.'}</p><button class="btn primary" id="camRetry">Try again</button></div>`);
      const r = $('#camRetry'); if (r) r.onclick = startCam;
      return;
    }
    if (MG.current() !== 'camera') { stopCam(); return; } // left while waiting for permission
    const v = $('#camVideo');
    v.srcObject = stream;
    v.classList.toggle('mirror', facing === 'user');
    v.play().catch(() => {});
  }
  function stopCam() {
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null;
    const v = $('#camVideo');
    if (v) v.srcObject = null;
  }

  function renderTop() {
    $('#camTimer span').textContent = timerSec ? `${timerSec}s` : 'Off';
    $('#camTimer').classList.toggle('on', !!timerSec);
    $('#camGrid').classList.toggle('on', grid);
    $('#camStage').classList.toggle('grid', grid);
  }

  async function shoot() {
    if (!stream || counting) return;
    if (timerSec) {
      counting = true;
      const c = $('#camCount');
      c.hidden = false;
      for (let s = timerSec; s > 0; s--) {
        c.textContent = s;
        c.classList.remove('pop'); void c.offsetWidth; c.classList.add('pop');
        MG.chime(1, s === 1 ? 1046 : 660);
        await new Promise(r => setTimeout(r, 1000));
        if (!stream) { c.hidden = true; counting = false; return; }
      }
      c.hidden = true;
      counting = false;
    }
    const v = $('#camVideo');
    const w = v.videoWidth, h = v.videoHeight;
    if (!w || !h) { MG.toast('Camera is still starting'); return; }
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    if (facing === 'user') { ctx.translate(w, 0); ctx.scale(-1, 1); } // save the selfie as you saw it
    ctx.drawImage(v, 0, 0, w, h);
    const f = $('#camFlash');
    f.classList.remove('go'); void f.offsetWidth; f.classList.add('go');
    MG.vibrate(30);
    const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.92));
    if (!blob) { MG.toast('Could not take the photo'); return; }
    lastBlob = blob;
    if (lastUrl) URL.revokeObjectURL(lastUrl);
    lastUrl = URL.createObjectURL(blob);
    $('#camThumb').style.backgroundImage = `url("${lastUrl}")`;
    $('#camThumb').classList.add('has');
    download(); // save straight away, like a normal camera
  }
  const fileName = () => { const d = new Date(); return `IMG_${MG.dayKey(d).replace(/-/g, '')}_${MG.pad(d.getHours())}${MG.pad(d.getMinutes())}${MG.pad(d.getSeconds())}.jpg`; };
  function download() {
    if (!lastBlob) return;
    const a = document.createElement('a');
    a.href = lastUrl;
    a.download = fileName();
    document.body.append(a); a.click(); a.remove();
    MG.toast('Photo saved to Downloads');
  }
  async function share() {
    if (!lastBlob) return;
    const file = new File([lastBlob], fileName(), { type: 'image/jpeg' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); } catch (e) { /* cancelled */ }
    } else MG.toast('Sharing is not supported here — use Download');
  }

  MG.views.camera = {
    enter() { $('#camSheet').hidden = true; renderTop(); startCam(); },
    leave() { stopCam(); counting = false; $('#camCount').hidden = true; }
  };

  MG.on('start', () => {
    $('#camShot').onclick = shoot;
    $('#camFlip').onclick = () => { facing = facing === 'user' ? 'environment' : 'user'; store.set('camFacing', facing); startCam(); };
    $('#camTimer').onclick = () => { timerSec = TIMERS[(TIMERS.indexOf(timerSec) + 1) % TIMERS.length]; store.set('camTimer', timerSec); renderTop(); };
    $('#camGrid').onclick = () => { grid = !grid; store.set('camGrid', grid); renderTop(); };
    $('#camThumb').onclick = () => { if (!lastUrl) return; $('#camPreview').src = lastUrl; $('#camSheet').hidden = false; };
    $('#camClose').onclick = () => { $('#camSheet').hidden = true; };
    $('#camSave').onclick = download;
    $('#camShare').onclick = share;
    // volume keys aren't available to web pages, so the whole preview is also a shutter
    $('#camVideo').addEventListener('dblclick', shoot);
  });
  document.addEventListener('visibilitychange', () => {
    if (MG.current() !== 'camera') return;
    if (document.visibilityState === 'hidden') stopCam(); else startCam();
  });
})();
