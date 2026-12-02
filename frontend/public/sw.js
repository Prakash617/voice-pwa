const CACHE_NAME = 'hermes-voice-nextjs-v3';
const APP_SHELL = [
  '/',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
];

// Background sync tags
const SYNC_TAG_VOICE = 'voice-pwa-sync';
const SYNC_TAG_KEEPALIVE = 'voice-pwa-keepalive';
const PERIODIC_SYNC_TAG = 'voice-pwa-periodic-sync';

// ---------------------------------------------------------------------------
// Install
// ---------------------------------------------------------------------------
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

// ---------------------------------------------------------------------------
// Activate
// ---------------------------------------------------------------------------
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
      .then(() => self.clients.matchAll({ type: 'window' }))
      .then((clients) => clients.forEach((c) => c.postMessage({ type: 'UPDATE_AVAILABLE' })))
  );
});

// ---------------------------------------------------------------------------
// Fetch — network-first for WS/auth/health, cache-first for static assets
// ---------------------------------------------------------------------------
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache WebSocket upgrade, auth, health, or ready endpoints
  if (
    url.pathname.startsWith('/ws') ||
    url.pathname.startsWith('/auth') ||
    url.pathname === '/health' ||
    url.pathname === '/ready'
  ) {
    return;
  }

  // Navigation requests: network-first, fall back to cache, then shell
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(request, copy));
          }
          return res;
        })
        .catch(() => caches.match(request).then((c) => c || caches.match('/')))
    );
    return;
  }

  // Other GETs: cache-first, then network, populate cache on hit
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(request, copy));
        }
        return res;
      });
    })
  );
});

// ---------------------------------------------------------------------------
// Background Sync — flush offline outbox when connectivity returns
// ---------------------------------------------------------------------------
self.addEventListener('sync', (event) => {
  if (event.tag === SYNC_TAG_VOICE || event.tag === SYNC_TAG_KEEPALIVE) {
    event.waitUntil(
      self.clients.matchAll({ type: 'window' }).then((clients) => {
        clients.forEach((c) => c.postMessage({ type: 'BACKGROUND_SYNC_FLUSH' }));
      })
    );
  }
});

// ---------------------------------------------------------------------------
// Periodic Background Sync — keep-alive heartbeat to the server
// ---------------------------------------------------------------------------
self.addEventListener('periodicsync', (event) => {
  if (event.tag === PERIODIC_SYNC_TAG) {
    event.waitUntil(
      (async () => {
        // Ping the health endpoint to keep the connection warm
        try {
          await fetch(`${self.location.origin}/health`, { cache: 'no-store' });
        } catch {
          // Ignore — server may be unreachable
        }
        // Notify any open clients to flush their outbox
        const clients = await self.clients.matchAll({ type: 'window' });
        clients.forEach((c) => c.postMessage({ type: 'BACKGROUND_SYNC_FLUSH' }));
      })()
    );
  }
});

// ---------------------------------------------------------------------------
// Push notifications — surface server messages even when PWA is closed
// ---------------------------------------------------------------------------
self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {};
  const title = data.title || 'Hermes Voice';
  const options = {
    body: data.body || 'New message from Hermes',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: 'voice-pwa-push',
    data: data.url || '/',
    requireInteraction: data.requireInteraction || false,
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(url);
      }
    })
  );
});

// ---------------------------------------------------------------------------
// Messages from the page
// ---------------------------------------------------------------------------
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  if (event.data && event.data.type === 'REQUEST_KEEPALIVE_SYNC') {
    event.waitUntil(
      self.registration.sync.register(SYNC_TAG_KEEPALIVE).catch(() => {})
    );
  }
});
