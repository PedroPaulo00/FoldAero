// Service worker: cache do "shell" do app para funcionar offline
const CACHE = 'foldaero-v20';
const SHELL = [
  './',
  './index.html',
  './error.html',
  './manifest.webmanifest',
  './css/styles.css',
  './assets/fonts/open-sans.ttf',
  './js/boot.js',
  './js/vendor/capacitor.js',
  './js/native.js',
  './js/db.js',
  './js/samples.js',
  './js/special.js',
  './js/places.js',
  './js/widgets.js',
  './data/cities.txt',
  './js/panorama.js',
  './js/app.js',
  './js/cleanup-math.js',
  './js/cleanup-worker.js',
  './js/smart-cleanup-engine.js',
  './assets/icon-64.png',
  './assets/task/photos.png',
  './assets/task/albums.png',
  './assets/task/star.png',
  './assets/task/trash.png',
  './assets/task/trash-full.png',
  './assets/icon-192.png',
  './assets/icon-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.location.origin)) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        // Erro ou trecho de arquivo não pode ocupar o lugar da cópia boa
        if (res.status === 200) {
          const copy = res.clone();
          e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {}));
        }
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});
