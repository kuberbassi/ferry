const CACHE_NAME = 'ferry-shell-v11';
const SHARE_DB_NAME = 'ferry-share-target';
const SHARE_STORE_NAME = 'pending';
// Safe ceiling for OS Share Sheet -> Service Worker -> IndexedDB handoff.
// Larger files (e.g. 4 GB+) can hang/OOM Chrome/Edge while parsing multipart POST bodies
// inside a service worker; redirect immediately so the user can pick them directly from disk.
const MAX_SHARE_TARGET_BYTES = 512 * 1024 * 1024;
const MAX_SHARE_CONTENT_LENGTH_BYTES = MAX_SHARE_TARGET_BYTES + 1024 * 1024;
const SHARE_PARSE_TIMEOUT_MS = 12_000;
const SHARE_IDB_TIMEOUT_MS = 8_000;

function openShareDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('indexedDB unavailable'));
      return;
    }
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
    tx.onabort = () => {
      db.close();
      reject(tx.error || new Error('IndexedDB transaction aborted'));
    };
  });
}

function withTimeout(promise, ms, label = 'share_timeout') {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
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

function notifyShareReady() {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel('ferry-share-target');
      ch.postMessage({ type: 'shared' });
      ch.close();
    }
  } catch {
    // Non-fatal
  }
  return self.clients
    .matchAll({ type: 'window', includeUncontrolled: true })
    .then((clients) => {
      for (const client of clients) {
        client.postMessage({ type: 'shared_ready' });
      }
    })
    .catch(() => {});
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache
        .addAll([
          '/',
          '/manifest.webmanifest',
          '/favicon.svg?v=6',
          '/ferry-app-192.png',
          '/ferry-app-512.png',
          '/ferry-app-maskable-512.png',
          '/ferry-apple-180.png',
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

// Reply immediately if an older tab asks via claim_shared so it never stays stuck spinning.
self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'claim_shared' && event.source && typeof event.source.postMessage === 'function') {
    event.source.postMessage({ type: 'shared_empty' });
  }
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

  // Handle Web Share Target POST from the OS share sheet (Android/Windows PWA).
  // Await formData() and IndexedDB write INSIDE respondWith so Chromium never aborts
  // the POST body stream on redirect, and files survive Render wake-ups and SW restarts.
  if (url.pathname === '/share-target' && event.request.method === 'POST') {
    event.respondWith(
      (async () => {
        try {
          const rawLen = event.request.headers.get('content-length');
          if (rawLen) {
            const parsedLen = Number(rawLen);
            if (Number.isFinite(parsedLen) && parsedLen > MAX_SHARE_CONTENT_LENGTH_BYTES) {
              return Response.redirect('/?share_error=too_large', 303);
            }
          }

          const formData = await withTimeout(
            event.request.formData(),
            SHARE_PARSE_TIMEOUT_MS,
            'share_timeout'
          );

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

          if (files.length === 0) {
            return Response.redirect('/?share_error=empty', 303);
          }

          const totalBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);
          if (totalBytes > MAX_SHARE_TARGET_BYTES) {
            return Response.redirect('/?share_error=too_large', 303);
          }

          const label = typeof title === 'string' && title.trim() ? title.trim().slice(0, 80) : '';
          await withTimeout(
            savePendingShare({ files, label, receivedAt: Date.now() }),
            SHARE_IDB_TIMEOUT_MS,
            'share_timeout'
          );
          await notifyShareReady();
          return Response.redirect('/?shared=1', 303);
        } catch (err) {
          const reason = err && err.message === 'share_timeout' ? 'timeout' : 'failed';
          return Response.redirect(`/?share_error=${reason}`, 303);
        }
      })()
    );
    return;
  }

  if (url.pathname === '/share-target' && event.request.method === 'GET') {
    event.respondWith(Response.redirect('/', 303));
    return;
  }

  // Never intercept signalling API, health checks, WebSocket, or non-GET requests
  if (
    event.request.method !== 'GET' ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/ws') ||
    url.pathname === '/health' ||
    url.pathname === '/healthz'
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
