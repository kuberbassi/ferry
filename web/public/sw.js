const CACHE_NAME = 'ferry-shell-v6';
const SHARE_DB_NAME = 'ferry-share-target';
const SHARE_STORE_NAME = 'pending';

function openShareDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE_NAME)) {
        db.createObjectStore(SHARE_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function savePendingShare(payload) {
  const db = await openShareDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SHARE_STORE_NAME, 'readwrite');
    tx.objectStore(SHARE_STORE_NAME).put(payload, 'latest');
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

function buildTextFileIfNeeded(title, text, url) {
  const parts = [title, text, url].map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean);
  if (parts.length === 0) return null;
  const content = parts.join('\n\n');
  const safeBase = (title || 'shared-note')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'shared-note';
  return new File([content], `${safeBase}.txt`, {
    type: 'text/plain;charset=utf-8',
    lastModified: Date.now(),
  });
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache
        .addAll([
          '/',
          '/manifest.webmanifest',
          '/favicon.svg?v=5',
          '/icon-192.png?v=5',
          '/icon-512.png?v=5',
          '/icon-maskable-512.png?v=5',
          '/apple-touch-icon.png?v=5',
        ])
        .catch(() => {})
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Ignore non-HTTP(S) schemes (e.g. chrome-extension://) and cross-origin requests
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.origin !== self.location.origin
  ) {
    return;
  }

  // Handle Web Share Target POST from the OS share sheet (installed Android/Windows PWA)
  if (url.pathname === '/share-target' && event.request.method === 'POST') {
    event.respondWith(
      (async () => {
        try {
          const formData = await event.request.formData();
          const title = formData.get('title');
          const text = formData.get('text');
          const sharedUrl = formData.get('url');
          const rawFiles = formData.getAll('files');
          const files = rawFiles.filter((entry) => entry instanceof File && entry.name);

          if (files.length === 0) {
            const noteFile = buildTextFileIfNeeded(title, text, sharedUrl);
            if (noteFile) {
              files.push(noteFile);
            }
          }

          if (files.length > 0) {
            const label = typeof title === 'string' && title.trim() ? title.trim().slice(0, 80) : '';
            await savePendingShare({ files, label, receivedAt: Date.now() });
            if (typeof BroadcastChannel !== 'undefined') {
              const ch = new BroadcastChannel('ferry-share-target');
              ch.postMessage({ type: 'shared' });
              ch.close();
            }
          }
        } catch {
          // Ignore malformed share payloads and still open Ferry cleanly
        }
        return Response.redirect('/?shared=1', 303);
      })()
    );
    return;
  }

  if (url.pathname === '/share-target' && event.request.method === 'GET') {
    event.respondWith(Response.redirect('/', 303));
    return;
  }

  // Never intercept signalling API, WebSocket, or non-GET requests
  if (
    event.request.method !== 'GET' ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/ws') ||
    url.pathname === '/health'
  ) {
    return;
  }

  // Network-first for HTML navigations so sessions & assets stay fresh
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(() => caches.match('/'))
    );
    return;
  }

  // Stale-while-revalidate for static assets
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const networkFetch = fetch(event.request)
        .then((response) => {
          if (response && response.status === 200 && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if ('focus' in client) {
            return client.focus();
          }
        }
        return self.clients.openWindow('/');
      })
  );
});
