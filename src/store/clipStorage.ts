import type { CapturedFrame, ClipStorageStats } from '../types/baseball';

const DB_NAME = 'teeoptics_clips_v1';
const DB_VERSION = 1;
const STORE_NAME = 'clipFrames';
export const MAX_STORED_REGULAR_CLIPS = 30;

export interface StoredClipRecord {
  clipId: string;
  frames: CapturedFrame[];
  savedAtMs: number;
  isFavorite?: boolean;
  estimatedBytes?: number;
}

export interface ClipPruneCandidate {
  clipId: string;
  savedAtMs: number;
  isFavorite?: boolean;
}

/**
 * Estimates the serialized storage footprint of captured JPEG data-URL frames
 * plus lightweight per-frame telemetry metadata.
 */
export function estimateFramesBytes(frames: CapturedFrame[]): number {
  let bytes = 0;
  for (let i = 0; i < frames.length; i++) {
    bytes += (frames[i].dataUrl?.length ?? 0) + 240;
  }
  return bytes;
}

/**
 * Pure rolling-cap selector: keeps the newest `maxRegularClips` non-favorite clips
 * and ALWAYS preserves any clip marked `isFavorite` or listed in `protectedClipIds`.
 * Returns the array of `clipId`s to prune.
 */
export function selectClipIdsToPrune(
  records: ReadonlyArray<ClipPruneCandidate>,
  maxRegularClips: number = MAX_STORED_REGULAR_CLIPS,
  protectedClipIds?: ReadonlySet<string>,
): string[] {
  const sorted = [...records].sort((a, b) => b.savedAtMs - a.savedAtMs);
  const toDelete: string[] = [];
  let regularKept = 0;

  for (const rec of sorted) {
    const isProtected = Boolean(rec.isFavorite) || Boolean(protectedClipIds?.has(rec.clipId));
    if (isProtected) {
      continue;
    }
    if (regularKept < Math.max(0, maxRegularClips)) {
      regularKept++;
    } else {
      toDelete.push(rec.clipId);
    }
  }

  return toDelete;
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

function readAllRecordMeta(db: IDBDatabase): Promise<
  Array<{
    clipId: string;
    savedAtMs: number;
    isFavorite: boolean;
    estimatedBytes: number;
  }>
> {
  return new Promise((resolve) => {
    const items: Array<{
      clipId: string;
      savedAtMs: number;
      isFavorite: boolean;
      estimatedBytes: number;
    }> = [];
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const rec = cursor.value as StoredClipRecord;
          items.push({
            clipId: rec.clipId,
            savedAtMs: rec.savedAtMs ?? 0,
            isFavorite: Boolean(rec.isFavorite),
            estimatedBytes:
              typeof rec.estimatedBytes === 'number'
                ? rec.estimatedBytes
                : estimateFramesBytes(rec.frames ?? []),
          });
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve(items);
      tx.onerror = () => resolve(items);
    } catch {
      resolve(items);
    }
  });
}

/**
 * Persists real captured video/camera frames in IndexedDB so slow-motion clips
 * survive page reloads without hitting localStorage's 5 MB quota.
 * Enforces a rolling cap on non-favorite clips while always keeping Favorites.
 */
export async function saveClipFrames(
  clipId: string,
  frames: CapturedFrame[],
  options?: {
    isFavorite?: boolean;
    protectedClipIds?: ReadonlySet<string>;
    maxRegularClips?: number;
  },
): Promise<void> {
  if (!clipId || frames.length === 0) return;
  const db = await openClipDb();
  if (!db) return;

  try {
    const estimatedBytes = estimateFramesBytes(frames);
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const record: StoredClipRecord = {
        clipId,
        frames,
        savedAtMs: Date.now(),
        isFavorite: Boolean(options?.isFavorite),
        estimatedBytes,
      };
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    await pruneOldClips(db, options?.maxRegularClips ?? MAX_STORED_REGULAR_CLIPS, options?.protectedClipIds);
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

/**
 * Updates the `isFavorite` flag on an existing stored clip blob so rolling pruning
 * never deletes starred favorites.
 */
export async function setClipFavorite(clipId: string, isFavorite: boolean): Promise<void> {
  if (!clipId) return;
  const db = await openClipDb();
  if (!db) return;

  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(clipId);
      req.onsuccess = () => {
        const rec = req.result as StoredClipRecord | undefined;
        if (rec) {
          store.put({ ...rec, isFavorite });
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore errors
  } finally {
    db.close();
  }
}

/**
 * Computes compact clip storage stats for the Storage Guard usage bar in Settings.
 */
export async function getClipStorageStats(
  protectedClipIds?: ReadonlySet<string>,
): Promise<ClipStorageStats> {
  let quotaBytes: number | null = null;
  let usageBytes: number | null = null;

  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      quotaBytes = typeof est.quota === 'number' ? est.quota : null;
      usageBytes = typeof est.usage === 'number' ? est.usage : null;
    } catch {
      // Ignore StorageManager errors
    }
  }

  const db = await openClipDb();
  if (!db) {
    return {
      totalClips: 0,
      favoriteClips: 0,
      regularClips: 0,
      maxRegularClips: MAX_STORED_REGULAR_CLIPS,
      estimatedBytes: 0,
      quotaBytes,
      usageBytes,
    };
  }

  try {
    const items = await readAllRecordMeta(db);
    let favoriteClips = 0;
    let regularClips = 0;
    let estimatedBytes = 0;
    for (const item of items) {
      estimatedBytes += item.estimatedBytes;
      if (item.isFavorite || protectedClipIds?.has(item.clipId)) {
        favoriteClips++;
      } else {
        regularClips++;
      }
    }
    return {
      totalClips: items.length,
      favoriteClips,
      regularClips,
      maxRegularClips: MAX_STORED_REGULAR_CLIPS,
      estimatedBytes,
      quotaBytes,
      usageBytes,
    };
  } finally {
    db.close();
  }
}

/**
 * Prunes raw video frame blobs for non-favorite clips beyond `keepNewestRegular`.
 * Defaults to `0` for explicit user "Prune Old Clips" actions so all older raw blobs
 * are freed while Favorites and all numeric swing history remain untouched.
 */
export async function pruneOldClipBlobs(options?: {
  keepNewestRegular?: number;
  protectedClipIds?: ReadonlySet<string>;
}): Promise<{ deletedCount: number; freedBytes: number }> {
  const db = await openClipDb();
  if (!db) return { deletedCount: 0, freedBytes: 0 };

  try {
    const items = await readAllRecordMeta(db);
    const keep = options?.keepNewestRegular ?? 0;
    const idsToDelete = selectClipIdsToPrune(items, keep, options?.protectedClipIds);
    if (idsToDelete.length === 0) {
      return { deletedCount: 0, freedBytes: 0 };
    }

    const byteMap = new Map<string, number>(items.map((it) => [it.clipId, it.estimatedBytes]));
    let freedBytes = 0;
    for (const id of idsToDelete) {
      freedBytes += byteMap.get(id) ?? 0;
    }

    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const id of idsToDelete) {
        store.delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });

    return { deletedCount: idsToDelete.length, freedBytes };
  } catch {
    return { deletedCount: 0, freedBytes: 0 };
  } finally {
    db.close();
  }
}

async function pruneOldClips(
  db: IDBDatabase,
  maxRegularClips: number,
  protectedClipIds?: ReadonlySet<string>,
): Promise<void> {
  const items = await readAllRecordMeta(db);
  const keysToDelete = selectClipIdsToPrune(items, maxRegularClips, protectedClipIds);
  if (keysToDelete.length === 0) return;

  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const key of keysToDelete) {
      store.delete(key);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}
