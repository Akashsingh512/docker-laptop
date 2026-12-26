/* Mini Gadget service worker: makes the app open offline.
   Bump CACHE when you change any file so phones pick up the update. */
const CACHE = 'mg-v2.35.2';
const ASSETS = [
  './',
  'index.html',
  'css/app.css',
  'js/app.js', 'js/clockfx.js',
  'js/icons.js',
  'js/pet.js',
  'js/weather.js',
  'js/todo.js',
  'js/music.js',
  'js/secure.js',
  'js/laptop.js',
  'js/reminders.js',
  'js/focus.js',
  'js/water.js',
  'js/notes.js', 'js/voicenote.js', 'js/notecheck.js', 'js/notebackup.js',
  'js/calc.js',
  'js/camera.js',
  'js/lyrics.js',
  'js/saver.js',
  'js/theme-boot.js',
  'js/arrange.js', 'js/appctx.js', 'js/quick.js', 'js/dock.js', 'js/dockpet.js', 'js/voice.js', 'js/flows.js', 'js/create.js',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', e => {
  if (e.data === 'skip') self.skipWaiting();
  if (e.data === 'version' && e.ports && e.ports[0]) e.ports[0].postMessage(CACHE.replace('mg-v', ''));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // weather API etc. go straight to the network
  if (!url.href.startsWith(self.registration.scope)) return; // laptop helper API (/api/…) is never cached

  if (req.mode === 'navigate') {
    if (!/\/(index\.html)?$/.test(url.pathname)) return;   // other pages (setup.html) load from the network as usual
    e.respondWith(caches.match('index.html').then(r => r || fetch(req)));
    return;
  }
  if (/\.(zip|ps1)$/.test(url.pathname)) return;   // laptop helper downloads are never cached
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }))
  );
});
