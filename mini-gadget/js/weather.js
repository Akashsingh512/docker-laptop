'use strict';
/* Feature 2: Weather for Bengaluru from Open-Meteo (free, no API key). Last data is saved for offline use. */
(() => {
  const { $, store, esc } = MG;
  const PLACE = 'Bengaluru';
  const LAT = 12.9716, LON = 77.5946;
  const API = 'https://api.open-meteo.com/v1/forecast' +
    `?latitude=${LAT}&longitude=${LON}` +
    '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day,wind_speed_10m' +
    '&hourly=temperature_2m,precipitation_probability,weather_code,is_day' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset' +
    '&timezone=Asia%2FKolkata&forecast_days=5';
  const FRESH = 20 * 60e3; // refresh at most every 20 minutes

  // WMO weather codes → [text, day icon, night icon]
  const WMO = {
    0: ['Clear sky', 'sun', 'moon'], 1: ['Mainly clear', 'cloud-sun', 'cloud-moon'], 2: ['Partly cloudy', 'cloud-sun', 'cloud-moon'], 3: ['Overcast', 'cloud'],
    45: ['Fog', 'fog'], 48: ['Foggy', 'fog'],
    51: ['Light drizzle', 'drizzle'], 53: ['Drizzle', 'drizzle'], 55: ['Heavy drizzle', 'drizzle'], 56: ['Freezing drizzle', 'drizzle'], 57: ['Freezing drizzle', 'drizzle'],
    61: ['Light rain', 'drizzle'], 63: ['Rain', 'rain'], 65: ['Heavy rain', 'rain'], 66: ['Freezing rain', 'rain'], 67: ['Freezing rain', 'rain'],
    71: ['Light snow', 'snow'], 73: ['Snow', 'snow'], 75: ['Heavy snow', 'snow'], 77: ['Snow grains', 'snow'],
    80: ['Rain showers', 'drizzle'], 81: ['Showers', 'rain'], 82: ['Heavy showers', 'storm'], 85: ['Snow showers', 'snow'], 86: ['Snow showers', 'snow'],
    95: ['Thunderstorm', 'storm'], 96: ['Thunderstorm, hail', 'storm'], 99: ['Thunderstorm, hail', 'storm']
  };
  const wx = (code, isDay = 1) => { const w = WMO[code] || ['—', 'thermo']; return { text: w[0], icon: (!isDay && w[2]) || w[1] }; };
  const r0 = n => (n == null || isNaN(n) ? '–' : Math.round(n));
  const hourKey = (d = new Date()) => `${MG.dayKey(d)}T${MG.pad(d.getHours())}`;

  let busy = false, error = null;

  function ago(t) {
    const m = Math.round((Date.now() - t) / 60e3);
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    return h < 24 ? `${h} hr ago` : new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  }

  async function load(force) {
    const c = store.get('weather');
    if (!force && c && Date.now() - c.at < FRESH) { render(); return; }
    if (busy) return;
    busy = true;
    error = null;
    render();
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12000);
      const res = await fetch(API, { signal: ctrl.signal, cache: 'no-store' });
      clearTimeout(timer);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const d = await res.json();
      if (!d.current || !d.daily || !d.hourly) throw new Error('Bad data');
      store.set('weather', { at: Date.now(), d });
    } catch (e) {
      error = navigator.onLine ? 'Could not reach the weather service' : "You're offline";
    }
    busy = false;
    render();
  }

  function summary(d) {
    const hk = hourKey();
    const hi = d.hourly.time.findIndex(t => t.startsWith(hk));
    const rain = hi >= 0 ? d.hourly.precipitation_probability[hi] : null;
    return { rain, hi };
  }

  function renderMini(c) {
    const el = $('#miniWeather');
    if (!c) { el.innerHTML = MG.ic('cloud') + (error ? 'Weather · tap to retry' : 'Loading weather…'); return; }
    const d = c.d, w = wx(d.current.weather_code, d.current.is_day);
    const { rain } = summary(d);
    const old = Date.now() - c.at > 3 * 3600e3 ? ' · saved' : '';
    el.innerHTML = `${MG.ic(w.icon)}<span>${r0(d.current.temperature_2m)}°</span><span class="sep">·</span><span>${esc(w.text)}</span><span class="sep">·</span><span>${rain == null ? '–' : rain}% rain${old}</span>`;
  }

  function render() {
    const c = store.get('weather');
    renderMini(c);
    const body = $('#wxBody');
    $('#wxRefresh').classList.toggle('spin', busy);
    if (!c) {
      body.innerHTML = busy
        ? '<p class="empty">Getting the weather for Bengaluru…</p>'
        : `<p class="empty">${esc(error || 'No weather yet')}.<br>Connect to the internet and tap refresh.</p>`;
      return;
    }
    const d = c.d, cur = d.current, w = wx(cur.weather_code, cur.is_day);
    const { rain, hi } = summary(d);
    const today = MG.dayKey();
    const di = Math.max(0, d.daily.time.indexOf(today));

    let status;
    if (busy) status = '<div class="wx-status">Updating…</div>';
    else if (error) status = `<div class="wx-status warn">${esc(error)} — showing saved data from ${esc(ago(c.at))}</div>`;
    else status = `<div class="wx-status">Updated ${esc(ago(c.at))}</div>`;

    // next 8 hours
    let hours = '';
    if (hi >= 0) {
      for (let i = hi + 1; i <= hi + 8 && i < d.hourly.time.length; i++) {
        const t = new Date(d.hourly.time[i]);
        const hw = wx(d.hourly.weather_code[i], d.hourly.is_day ? d.hourly.is_day[i] : 1);
        const label = MG.settings.h24 ? `${MG.pad(t.getHours())}:00` : `${t.getHours() % 12 || 12} ${t.getHours() < 12 ? 'AM' : 'PM'}`;
        hours += `<div>${label}${MG.ic(hw.icon)}<b>${r0(d.hourly.temperature_2m[i])}°</b>${r0(d.hourly.precipitation_probability[i])}%</div>`;
      }
    }

    // next 3 days
    let days = '';
    for (let i = di + 1; i <= di + 3 && i < d.daily.time.length; i++) {
      const dt = new Date(d.daily.time[i] + 'T00:00');
      const dw = wx(d.daily.weather_code[i]);
      const label = i === di + 1 ? 'Tomorrow' : dt.toLocaleDateString('en-IN', { weekday: 'short' });
      days += `<div><div class="d">${label}<small>${esc(dw.text)}</small></div>${MG.ic(dw.icon)}` +
        `<div class="r">${r0(d.daily.precipitation_probability_max[i])}%</div><div class="t">${r0(d.daily.temperature_2m_max[i])}° <small>${r0(d.daily.temperature_2m_min[i])}°</small></div></div>`;
    }

    const asOf = Date.now() - c.at > 60 * 60e3 ? ` (as of ${MG.fmtTime(c.at)})` : '';
    body.innerHTML = `
      ${status}
      <div class="card wx-hero">
        ${MG.ic(w.icon, 'wx-ic')}
        <div class="wx-temp">${r0(cur.temperature_2m)}°C</div>
        <div class="wx-desc">${esc(w.text)}${esc(asOf)}</div>
        <div class="wx-place">${PLACE}</div>
        <div class="wx-rain">${MG.ic('droplet')}Rain chance now · ${rain == null ? '–' : rain}%</div>
        <div class="wx-stats">
          <div><b>${r0(d.daily.temperature_2m_max[di])}° / ${r0(d.daily.temperature_2m_min[di])}°</b>Today</div>
          <div><b>${r0(cur.apparent_temperature)}°</b>Feels like</div>
          <div><b>${r0(cur.relative_humidity_2m)}%</b>Humidity</div>
          <div><b>${r0(d.daily.precipitation_probability_max[di])}%</b>Rain today</div>
          <div><b>${r0(cur.wind_speed_10m)}</b>Wind km/h</div>
          <div><b>${d.daily.sunset && d.daily.sunset[di] ? MG.fmtTime(d.daily.sunset[di]) : '–'}</b>Sunset</div>
        </div>
      </div>
      ${hours ? `<div class="card"><h2>Next hours</h2><div class="wx-hours">${hours}</div></div>` : ''}
      ${days ? `<div class="card"><h2>Next 3 days</h2><div class="wx-days">${days}</div></div>` : ''}
      <p class="mut small" style="text-align:center">Data: Open-Meteo.com</p>`;
  }

  // for the dock: just an icon and the temperature (a rain icon once rain is likely)
  function now() {
    const c = store.get('weather');
    if (!c) return null;
    const d = c.d, w = wx(d.current.weather_code, d.current.is_day);
    const { rain } = summary(d);
    const wet = /rain|drizzle|storm|snow/.test(w.icon);
    return { temp: r0(d.current.temperature_2m), icon: !wet && rain >= 60 ? 'rain' : w.icon, text: w.text, rain };
  }
  MG.weather = { load, render, now };
  MG.views.weather = { enter() { load(false); } };

  MG.on('start', () => {
    $('#wxRefresh').onclick = () => load(true);
    render();
    load(false);
    setInterval(() => { if (document.visibilityState === 'visible') load(false); }, 5 * 60e3);
    window.addEventListener('online', () => load(true));
    window.addEventListener('offline', () => { error = "You're offline"; render(); });
  });
  MG.on('minute', d => { if (d.getMinutes() % 5 === 0) renderMini(store.get('weather')); });
})();
