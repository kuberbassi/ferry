const SHARE_DB_NAME = 'ferry-share-target';
const SHARE_STORE_NAME = 'pending';
const SHARE_MAX_AGE_MS = 10 * 60 * 1000; // Discard stale handoffs older than 10 min

export interface SharedPayload {
  files: File[];
  label?: string;
  receivedAt?: number;
}

function openShareDb(): Promise<IDBDatabase> {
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

/**
 * Reads and removes any pending files shared into Ferry via the PWA Web Share Target.
 */
export async function consumePendingSharedPayload(): Promise<SharedPayload | null> {
  if (typeof indexedDB === 'undefined') return null;

  try {
    const db = await openShareDb();
    return await new Promise<SharedPayload | null>((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(SHARE_STORE_NAME);
      const getReq = store.get('latest');

      getReq.onsuccess = () => {
        const result = getReq.result as SharedPayload | undefined;
        if (result && Array.isArray(result.files) && result.files.length > 0) {
          store.delete('latest');
          if (result.receivedAt && Date.now() - result.receivedAt > SHARE_MAX_AGE_MS) {
            resolve(null);
            return;
          }
          resolve(result);
        } else {
          resolve(null);
        }
      };
      getReq.onerror = () => reject(getReq.error);
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    });
  } catch {
    return null;
  }
}
