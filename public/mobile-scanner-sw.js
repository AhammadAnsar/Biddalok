/* global self, caches, fetch, URL */
/* Biddalok Independent Offline Mobile Attendance Scanner Service Worker */
const CACHE_NAME = 'biddalok-mobile-scanner-v1';
const CORE_ASSETS = [
  '/mobile-scanner',
  '/mobile-scanner.html',
  '/mobile-scanner.webmanifest',
  '/icon.png',
  '/icon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          CORE_ASSETS.map((url) =>
            cache.add(url).catch(() => {
              // Tolerate optional icon missing during dev
            })
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('biddalok-mobile-scanner-') && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache API endpoints
  if (url.pathname.startsWith('/api/')) return;

  // Navigation / HTML shell: Network-first with offline cache fallback
  if (
    req.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname === '/mobile-scanner' ||
    url.pathname === '/mobile-scanner/' ||
    url.pathname === '/mobile-scanner.html'
  ) {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put('/mobile-scanner', copy).catch(() => {});
            });
          }
          return resp;
        })
        .catch(() =>
          caches.match(req).then((hit) => hit || caches.match('/mobile-scanner') || caches.match('/mobile-scanner.html'))
        )
    );
    return;
  }

  // Immutable hashed assets & fonts & icons: Cache-first with background fill
  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/fonts/') ||
    url.pathname === '/icon.png' ||
    url.pathname === '/icon.svg' ||
    url.pathname === '/mobile-scanner.webmanifest'
  ) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(req, copy).catch(() => {});
            });
          }
          return resp;
        });
      })
    );
  }
});

// Progressive enhancement: Background Sync API trigger
self.addEventListener('sync', (event) => {
  if (event.tag === 'biddalok-mobile-outbox-sync') {
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
        for (const client of clients) {
          client.postMessage({ type: 'BIDDALOK_TRIGGER_OUTBOX_SYNC' });
        }
      })
    );
  }
});
