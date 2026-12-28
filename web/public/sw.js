const CACHE_NAME = 'ferry-shell-v10';
const SHARE_MAX_AGE_MS = 10 * 60 * 1000;
const SHARE_DB_NAME = 'ferry-share-target';
const SHARE_STORE_NAME = 'pending';
const SHARE_IDB_MAX_BYTES = 512 * 1024 * 1024; // Persist up to 512 MB in IDB to survive SW restarts

// In-memory handoff avoids copying multi-GB Files into IndexedDB (zero duplicate disk write).
// Files <= 512 MB are also backed up to IndexedDB so they survive SW restarts while a sleeping
// signalling backend wakes up.
let pendingShare = null;
let shareInFlight = false;
let shareError = null;
let shareClaimed = false;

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

async function persistShareToIdb(payload) {
  try {
    const db = await openShareDb();
    await new Promise((resolve) => {
      const tx = db.transaction(SHARE_STORE_NAME, 'readwrite');
      tx.objectStore(SHARE_STORE_NAME).put(payload, 'latest');
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // Non-fatal: in-memory handoff still works while SW stays alive
  }
}

async function clearShareFromIdb() {
  try {
    const db = await openShareDb();
    await new Promise((resolve) => {
      const tx = db.transaction(SHARE_STORE_NAME, 'readwrite');
      tx.objectStore(SHARE_STORE_NAME).delete('latest');
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // Non-fatal
  }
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

async function notifyClients(msg) {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) {
    client.postMessage(msg);
  }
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

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'claim_shared') {
    const source = event.source;
    if (!source || typeof source.postMessage !== 'function') return;

    if (pendingShare) {
      if (Date.now() - pendingShare.receivedAt <= SHARE_MAX_AGE_MS) {
        source.postMessage({ type: 'shared_payload', payload: pendingShare });
      } else {
        source.postMessage({ type: 'shared_empty' });
      }
      pendingShare = null;
      shareError = null;
      shareClaimed = true;
      clearShareFromIdb();
    } else if (shareInFlight) {
      source.postMessage({ type: 'shared_loading' });
    } else if (shareError) {
      source.postMessage({ type: 'shared_error', reason: shareError });
      shareError = null;
    } else {
      source.postMessage({ type: 'shared_empty' });
    }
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
  // Redirect immediately so the app UI opens instantaneously, while parsing formData()
  // in event.waitUntil without copying bytes into IndexedDB.
  if (url.pathname === '/share-target' && event.request.method === 'POST') {
    pendingShare = null;
    shareError = null;
    shareClaimed = false;
    shareInFlight = true;

    const handoffPromise = (async () => {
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
          const payload = { files, label, receivedAt: Date.now() };
          pendingShare = payload;
          shareInFlight = false;
          await notifyClients({ type: 'shared_ready' });

          // Persist smaller/medium files so they survive SW restarts during server wake-up.
          const totalBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);
          if (!shareClaimed && totalBytes <= SHARE_IDB_MAX_BYTES) {
            await persistShareToIdb(payload);
            // If a client claimed while IDB write was finishing, clean it right back up.
            if (shareClaimed) {
              await clearShareFromIdb();
            }
          }
        } else {
          shareInFlight = false;
          shareError = 'empty';
          await notifyClients({ type: 'shared_error', reason: 'empty' });
        }
      } catch {
        shareInFlight = false;
        shareError = 'failed';
        await notifyClients({ type: 'shared_error', reason: 'failed' });
      }
    })();

    event.waitUntil(handoffPromise);
    event.respondWith(Response.redirect('/?shared=pending', 303));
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
