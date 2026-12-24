/* Lyrics from LRCLIB (free, no key). Synced (timed) lyrics when available, otherwise plain lyrics. */
(() => {
  const { store } = MG;
  const API = 'https://lrclib.net/api';
  const mem = new Map();
  let cache = store.get('lyricsCache', {}); // key -> {at, synced, plain} (kept small)

  // "Kesariya - Brahmāstra | Ranbir Kapoor (Official Video) 4K" -> "Kesariya - Brahmāstra"
  function clean(s) {
    return String(s || '')
      .replace(/\(.*?\)|\[.*?\]|【.*?】/g, ' ')
      .split(/\s[|│]\s|\s\/\/\s/)[0]
      .replace(/\b(official|full|lyrical|lyric|lyrics|video|audio|song|music|hd|4k|8k|hq|mv|visualizer|remastered|live)\b/gi, ' ')
      .replace(/\s(ft\.?|feat\.?|featuring)\s.*$/i, '')
      .replace(/[#@].*$/, '')
      .replace(/\s{2,}/g, ' ')
      .trim()
      .replace(/[-–—:,.]+$/, '')
      .trim();
  }
  function parseLRC(text) {
    const out = [];
    String(text || '').split('\n').forEach(line => {
      const tags = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
      if (!tags.length) return;
      const words = line.replace(/\[[^\]]*\]/g, '').trim();
      tags.forEach(t => out.push([Number(t[1]) * 60 + Number(t[2]), words]));
    });
    return out.sort((a, b) => a[0] - b[0]);
  }
  async function getJSON(url) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 9000);
    try {
      const r = await fetch(url, { signal: ctrl.signal });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  const pick = (list, dur) => {
    if (!Array.isArray(list) || !list.length) return null;
    const ok = list.filter(x => !x.instrumental && (x.syncedLyrics || x.plainLyrics));
    const near = dur ? ok.filter(x => Math.abs((x.duration || 0) - dur) <= 8) : [];
    return near.find(x => x.syncedLyrics) || ok.find(x => x.syncedLyrics) || near[0] || ok[0] || null;
  };

  async function find(title, artist, dur) {
    const t = clean(title), a = clean(artist);
    if (!t) return null;
    let failed = false; // network / server trouble: don't remember "no lyrics", try again later
    const get = url => getJSON(url).catch(() => { failed = true; return null; });
    const q = new URLSearchParams();
    let hit = null;
    if (a) {
      q.set('track_name', t); q.set('artist_name', a);
      if (dur > 0) q.set('duration', String(Math.round(dur)));
      hit = await get(`${API}/get?${q}`);
    }
    if (!hit || (!hit.syncedLyrics && !hit.plainLyrics)) {
      hit = pick(await get(`${API}/search?q=${encodeURIComponent([t, a].filter(Boolean).join(' '))}`), dur);
    }
    // YouTube titles are often "Song - Film/Artist": try the first part alone
    if (!hit && t.includes(' - ')) {
      const [p1, p2] = t.split(' - ');
      hit = pick(await get(`${API}/search?track_name=${encodeURIComponent(p1.trim())}&artist_name=${encodeURIComponent(p2.trim())}`), dur)
        || pick(await get(`${API}/search?q=${encodeURIComponent(p1.trim())}`), dur);
    }
    if (!hit) return failed ? null : { synced: [], plain: [] };
    return {
      synced: parseLRC(hit.syncedLyrics),
      plain: String(hit.plainLyrics || '').split('\n').map(x => x.trim()).filter(Boolean)
    };
  }

  // get lyrics for a track (memory → saved cache → network)
  MG.lyrics = {
    async get(title, artist, dur) {
      const key = `${clean(title)}|${clean(artist)}`.toLowerCase();
      if (mem.has(key)) return mem.get(key);
      if (cache[key]) { mem.set(key, cache[key]); return cache[key]; }
      if (!navigator.onLine) return null;
      const p = find(title, artist, dur).then(res => {
        if (res) {
          cache[key] = { ...res, at: Date.now() };
          const keys = Object.keys(cache).sort((x, y) => cache[y].at - cache[x].at);
          keys.slice(20).forEach(k => delete cache[k]);
          store.set('lyricsCache', cache);
        }
        return res;
      }).catch(() => null);
      mem.set(key, p);
      const r = await p;
      if (r) mem.set(key, r); else mem.delete(key); // network trouble: try again later
      return r;
    },
    clean
  };
})();
