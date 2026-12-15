import type { CapturedFrame } from '../types/baseball';

const DB_NAME = 'teeoptics_clips_v1';
const DB_VERSION = 1;
const STORE_NAME = 'clipFrames';
const MAX_STORED_CLIPS = 30;

interface StoredClipRecord {
  clipId: string;
  frames: CapturedFrame[];
  savedAtMs: number;
}

function openClipDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'clipId' });
          store.createIndex('savedAtMs', 'savedAtMs', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Persists real captured video/camera frames in IndexedDB so slow-motion clips
 * survive page reloads without hitting localStorage's 5 MB quota.
 */
export async function saveClipFrames(
  clipId: string,
  frames: CapturedFrame[],
): Promise<void> {
  if (!clipId || frames.length === 0) return;
  const db = await openClipDb();
  if (!db) return;

  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const record: StoredClipRecord = {
        clipId,
        frames,
        savedAtMs: Date.now(),
      };
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    await pruneOldClips(db);
  } catch {
    // Ignore quota or private-browsing IndexedDB restrictions gracefully
  } finally {
    db.close();
  }
}

export async function loadClipFrames(clipId: string): Promise<CapturedFrame[] | null> {
  if (!clipId) return null;
  const db = await openClipDb();
  if (!db) return null;

  try {
    return await new Promise<CapturedFrame[] | null>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(clipId);
      req.onsuccess = () => {
        const rec = req.result as StoredClipRecord | undefined;
        resolve(rec?.frames ?? null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function deleteClipFrames(clipId: string): Promise<void> {
  if (!clipId) return;
  const db = await openClipDb();
  if (!db) return;

  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(clipId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore errors
  } finally {
    db.close();
  }
}

async function pruneOldClips(db: IDBDatabase): Promise<void> {
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const index = store.index('savedAtMs');
    const keysToDelete: string[] = [];
    const req = index.openCursor(null, 'prev');
    let seen = 0;

    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        seen++;
        if (seen > MAX_STORED_CLIPS) {
          keysToDelete.push(String(cursor.primaryKey));
        }
        cursor.continue();
      } else {
        for (const key of keysToDelete) {
          store.delete(key);
        }
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}
