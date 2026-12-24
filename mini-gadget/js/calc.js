/* Calculator with GST: add or remove 5 / 12 / 18 / 28 %, with CGST + SGST split. No eval(). */
(() => {
  const { $, $$, store, esc } = MG;
  let expr = '';            // what the user typed, using + - * / % .
  let justEvaluated = false;
  let rate = store.get('gstRate', 18);
  let hist = store.get('calcHist', []); // {expr, result, gst?}
  const OPS = '+-*/';

  const inr = (n, max = 2) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: max });
  const money = n => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pretty = s => s.replace(/\*/g, ' × ').replace(/\//g, ' ÷ ').replace(/(\d)-/g, '$1 − ').replace(/\+/g, ' + ')
    .replace(/\d+(\.\d*)?/g, m => { const [i, d] = m.split('.'); return Number(i).toLocaleString('en-IN') + (d !== undefined ? '.' + d : ''); });

  // ---------- tiny parser: numbers, + - * / %, unary minus ----------
  function evaluate(s) {
    const t = s.match(/\d*\.?\d+|\d+\.|[-+*/%]/g);
    if (!t || t.join('') !== s) throw new Error('bad');
    let i = 0;
    const peek = () => t[i], next = () => t[i++];
    function num() {
      let sign = 1;
      while (peek() === '-' || peek() === '+') { if (next() === '-') sign = -sign; }
      const v = next();
      if (v === undefined || OPS.includes(v) || v === '%') throw new Error('bad');
      let n = parseFloat(v) * sign;
      if (peek() === '%') { next(); n = n / 100; }
      return n;
    }
    function term() {
      let v = num();
      while (peek() === '*' || peek() === '/') {
        const op = next(), r = num();
        if (op === '/' && r === 0) throw new Error('div0');
        v = op === '*' ? v * r : v / r;
      }
      return v;
    }
    function sum() {
      let v = term();
      while (peek() === '+' || peek() === '-') {
        const op = next();
        // "200 + 10%" means 200 + 10% of 200 (like a phone calculator)
        let r;
        const save = i;
        const n = num();
        if (t[i - 1] === '%' && (peek() === undefined || peek() === '+' || peek() === '-')) r = v * n;
        else { i = save; r = term(); }
        v = op === '+' ? v + r : v - r;
      }
      return v;
    }
    const v = sum();
    if (i !== t.length) throw new Error('bad');
    return Math.round(v * 1e10) / 1e10;
  }
  function preview() {
    if (!expr) return 0;
    let s = expr;
    while (s && (OPS.includes(s.slice(-1)) || s.slice(-1) === '.')) s = s.slice(0, -1);
    try { return evaluate(s || '0'); } catch (e) { return null; }
  }

  function render(gstHtml) {
    $('#calcExpr').textContent = justEvaluated ? '' : pretty(expr);
    const v = preview();
    $('#calcOut').textContent = v == null ? (expr ? '…' : '0') : inr(v, 6);
    $('#calcOut').classList.toggle('small', String(inr(v ?? 0, 6)).length > 11);
    $('#calcGst').hidden = !gstHtml;
    if (gstHtml) $('#calcGst').innerHTML = gstHtml;
    $$('#gstRates button').forEach(b => b.classList.toggle('on', Number(b.dataset.rate) === rate));
  }
  function press(k) {
    MG.vibrate(8);
    if (k === 'C') { expr = ''; justEvaluated = false; render(); return; }
    if (k === 'back') { expr = justEvaluated ? '' : expr.slice(0, -1); justEvaluated = false; render(); return; }
    if (k === '=') {
      const v = preview();
      if (v == null || !expr) { if (expr) MG.toast("Can't divide by zero"); return; }
      if (/[-+*/%]/.test(expr.replace(/^-/, ''))) addHist({ expr: pretty(expr), result: inr(v, 6) });
      expr = String(v);
      justEvaluated = true;
      render();
      return;
    }
    const last = expr.slice(-1);
    if (OPS.includes(k)) {
      justEvaluated = false;
      if (!expr) { if (k === '-') expr = '-'; render(); return; }
      if (OPS.includes(last)) expr = expr.slice(0, -1) + k; // replace operator
      else expr += k;
      render(); return;
    }
    if (k === '%') { if (expr && !OPS.includes(last) && last !== '%') { expr += '%'; justEvaluated = false; } render(); return; }
    // digits and dot
    if (justEvaluated) { expr = ''; justEvaluated = false; }
    const curNum = expr.split(/[-+*/%]/).pop();
    if (k === '.') { if (curNum.includes('.')) return; if (!curNum) k = '0.'; }
    if (last === '%') expr += '*';
    if (curNum === '0' && k !== '.' && k !== '00') expr = expr.slice(0, -1);
    if (k === '00' && (!curNum || curNum === '0')) k = '0';
    if (curNum.replace('.', '').length >= 15) return;
    expr += k;
    render();
  }

  // ---------- GST ----------
  function gst(mode) {
    const v = preview();
    if (v == null || !v) { MG.toast('Type an amount first'); return; }
    const r = rate / 100;
    let base, tax, total;
    if (mode === 'add') { base = v; tax = v * r; total = v + tax; }
    else { total = v; base = v / (1 + r); tax = total - base; }
    base = Math.round(base * 100) / 100; tax = Math.round(tax * 100) / 100; total = Math.round(total * 100) / 100;
    const half = Math.round((tax / 2) * 100) / 100;
    const html = `<div><span>${mode === 'add' ? 'Amount' : 'Amount before GST'}</span><b>${money(base)}</b></div>
      <div><span>GST ${rate}%</span><b>${money(tax)}</b></div>
      <div class="sub"><span>CGST ${rate / 2}% + SGST ${rate / 2}%</span><span>${money(half)} + ${money(tax - half)}</span></div>
      <div class="tot"><span>${mode === 'add' ? 'Total with GST' : 'Total (incl. GST)'}</span><b>${money(total)}</b></div>`;
    addHist({ expr: `${money(v)} ${mode === 'add' ? '+' : '−'} GST ${rate}%`, result: money(mode === 'add' ? total : base), gst: true });
    expr = String(mode === 'add' ? total : base);
    justEvaluated = true;
    render(html);
    MG.vibrate(15);
  }

  // ---------- history ----------
  function addHist(h) { hist.unshift({ ...h, at: Date.now() }); hist = hist.slice(0, 30); store.set('calcHist', hist); }
  function renderHist() {
    $('#calcHistList').innerHTML = hist.length ? hist.map((h, i) => `<li class="note" data-i="${i}"><button class="note-main"><small>${esc(h.expr)}</small><b>= ${esc(h.result)}</b></button></li>`).join('')
      : '<p class="empty">No calculations yet.</p>';
  }
  function toggleHist(show) {
    const on = show ?? $('#calcHist').hidden;
    $('#calcHist').hidden = !on;
    $('.calc').hidden = on;
    if (on) renderHist();
  }

  MG.views.calc = { enter() { toggleHist(false); render(); } };

  MG.on('start', () => {
    $('#calcKeys').addEventListener('click', e => { const b = e.target.closest('[data-k]'); if (b) press(b.dataset.k); });
    $('#gstRates').addEventListener('click', e => { const b = e.target.closest('[data-rate]'); if (b) { rate = Number(b.dataset.rate); store.set('gstRate', rate); render(); } });
    $('#gstRow').addEventListener('click', e => { const b = e.target.closest('[data-gst]'); if (b) gst(b.dataset.gst); });
    $('#calcHistBtn').onclick = () => toggleHist();
    $('#calcHistClear').onclick = () => { hist = []; store.set('calcHist', hist); renderHist(); };
    $('#calcHistList').addEventListener('click', e => {
      const li = e.target.closest('[data-i]');
      if (!li) return;
      const h = hist[+li.dataset.i];
      expr = h.result.replace(/[₹,]/g, '');
      justEvaluated = true;
      toggleHist(false); render();
    });
    // keyboard support (handy when testing on a laptop)
    document.addEventListener('keydown', e => {
      if (MG.current() !== 'calc' || e.target.matches('input, textarea')) return;
      const map = { Enter: '=', '=': '=', Backspace: 'back', Escape: 'C', x: '*', X: '*' };
      const k = map[e.key] || e.key;
      if (/^[0-9.+\-*/%]$/.test(k) || ['=', 'back', 'C'].includes(k)) { e.preventDefault(); press(k); }
    });
    render();
  });
})();
