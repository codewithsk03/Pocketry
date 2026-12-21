const CACHE_NAME = 'pocketry-v28';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './js/app.js',
  './js/db.js',
  './js/state.js',
  './js/charts.js',
  './js/cloud.js',
  './js/firebase-config.js',
  './js/ocr.js',
  './icons/logo.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let reqUrl;
  try {
    reqUrl = new URL(request.url);
  } catch {
    return;
  }

  // Only handle same-origin HTTP(S) requests; never intercept cross-origin or extension traffic
  if (reqUrl.origin !== self.location.origin || (reqUrl.protocol !== 'https:' && reqUrl.protocol !== 'http:')) {
    return;
  }

  // Network-first for HTML navigations so fresh updates always show on first load when online
  const isNav = request.mode === 'navigate' || reqUrl.pathname.endsWith('.html') || reqUrl.pathname === '/';
  if (isNav) {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res && res.ok && res.type === 'basic') {
            caches.open(CACHE_NAME).then((cache) => cache.put(request, res.clone()));
          }
          return res;
        })
        .catch(() => caches.match(request).then((cached) => cached || caches.match('./index.html'))),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) {
        fetch(request)
          .then((res) => {
            if (res && res.ok && res.type === 'basic') {
              caches.open(CACHE_NAME).then((cache) => cache.put(request, res.clone()));
            }
          })
          .catch(() => {});
        return cached;
      }
      return fetch(request)
        .then((res) => {
          if (res && res.ok && res.type === 'basic') {
            caches.open(CACHE_NAME).then((cache) => cache.put(request, res.clone()));
          }
          return res;
        })
        .catch(() => caches.match('./index.html'));
    }),
  );
});
