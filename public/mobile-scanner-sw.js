/* global self, caches, fetch, URL, Response */
/* Biddalok Independent Offline Mobile Attendance Scanner Service Worker (Versioned Atomic Precache) */
const CACHE_PREFIX = 'biddalok-mobile-scanner-';
const FALLBACK_CACHE = `${CACHE_PREFIX}fallback`;
const CORE_SHELL = [
  '/mobile-scanner',
  '/mobile-scanner.html',
  '/mobile-scanner.webmanifest',
  '/icon.png',
  '/icon.svg',
];

let activeCacheName = FALLBACK_CACHE;

async function fetchPrecacheManifest() {
  try {
    const resp = await fetch('/mobile-scanner-precache.json', { cache: 'no-store' });
    if (!resp.ok) return null;
    const data = await resp.json();
    if (data && typeof data.version === 'string' && Array.isArray(data.assets) && data.assets.length > 0) {
      return data;
    }
  } catch {
    return null;
  }
  return null;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const manifest = await fetchPrecacheManifest();
      const targetCacheName = manifest ? `${CACHE_PREFIX}${manifest.version}` : FALLBACK_CACHE;
      const urlsToCache = manifest ? manifest.assets : CORE_SHELL;

      // Atomically populate versioned cache: every required JS/CSS/HTML asset must succeed
      const cache = await caches.open(targetCacheName);
      for (const url of urlsToCache) {
        const resp = await fetch(url, { cache: 'reload' });
        if (!resp || !resp.ok) {
          // Optional icons may not exist in dev; never fail on icon.png alone
          if (url === '/icon.png' || url === '/icon.svg') continue;
          throw new Error(`Precache failed for ${url} (${resp ? resp.status : 'network'})`);
        }
        await cache.put(url, resp.clone());
      }
      if (manifest) {
        await cache.put(
          '/mobile-scanner-precache.json',
          new Response(JSON.stringify(manifest), {
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      activeCacheName = targetCacheName;
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const manifest = await fetchPrecacheManifest();
      const keepName = manifest ? `${CACHE_PREFIX}${manifest.version}` : activeCacheName;
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith(CACHE_PREFIX) && k !== keepName)
          .map((k) => caches.delete(k))
      );
      activeCacheName = keepName;
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'BIDDALOK_CHECK_OFFLINE_READY') {
    const port = event.ports && event.ports[0];
    (async () => {
      try {
        const keys = await caches.keys();
        const scannerCaches = keys.filter((k) => k.startsWith(CACHE_PREFIX));
        let ready = false;
        let cachedCount = 0;
        let version = '';
        for (const k of scannerCaches) {
          const c = await caches.open(k);
          const shell = await c.match('/mobile-scanner');
          const mResp = await c.match('/mobile-scanner-precache.json');
          if (shell && mResp) {
            const manifest = await mResp.json();
            const required = (manifest.assets || []).filter((u) => u !== '/icon.png' && u !== '/icon.svg');
            let allPresent = true;
            for (const u of required) {
              if (!(await c.match(u))) {
                allPresent = false;
                break;
              }
            }
            if (allPresent) {
              ready = true;
              cachedCount = required.length;
              version = manifest.version || k;
              break;
            }
          }
        }
        if (port) port.postMessage({ ready, cachedCount, version });
      } catch {
        if (port) port.postMessage({ ready: false, cachedCount: 0, version: '' });
      }
    })();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache API endpoints or CA cert downloads
  if (url.pathname.startsWith('/api/') || url.pathname === '/ca.crt') return;

  // Navigation / HTML shell: Network-first with guaranteed offline cache fallback (ignoring query params like ?pair=)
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
            caches.open(activeCacheName).then((cache) => {
              cache.put('/mobile-scanner', copy).catch(() => {});
            });
          }
          return resp;
        })
        .catch(async () => {
          const hit =
            (await caches.match('/mobile-scanner')) ||
            (await caches.match('/mobile-scanner.html')) ||
            (await caches.match(req, { ignoreSearch: true }));
          return hit || new Response('Offline cache missing', { status: 503 });
        })
    );
    return;
  }

  // Immutable hashed assets, fonts, icons, local ONNX face models, ORT WASM & PWA manifest: Cache-first
  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/fonts/') ||
    url.pathname.startsWith('/models/face/') ||
    url.pathname.startsWith('/models/ort/') ||
    url.pathname === '/icon.png' ||
    url.pathname === '/icon.svg' ||
    url.pathname === '/mobile-scanner.webmanifest' ||
    url.pathname === '/mobile-scanner-precache.json'
  ) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(activeCacheName).then((cache) => {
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
