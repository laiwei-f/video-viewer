import type {CachedMediaRecord, VideoItem} from '../types/media';

const DB_NAME = 'PureReelOfflineDB';
const DB_VERSION = 1;
const STORE_NAME = 'videos';

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前环境不支持 IndexedDB 离线存储'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, {keyPath: 'id'});
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('打开离线数据库失败'));
  });
}

export async function listCachedRecords(): Promise<CachedMediaRecord[]> {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const records = (req.result as CachedMediaRecord[]) || [];
        records.sort((a, b) => b.cachedAt - a.cachedAt);
        resolve(records);
      };
      req.onerror = () => reject(req.error || new Error('读取缓存列表失败'));
    });
  } catch {
    return [];
  }
}

export async function getCachedRecord(id: string): Promise<CachedMediaRecord | undefined> {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(id);
      req.onsuccess = () => resolve(req.result as CachedMediaRecord | undefined);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return undefined;
  }
}

export async function putCachedRecord(record: CachedMediaRecord): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(record);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error || new Error('写入离线缓存失败（可能存储空间不足）'));
  });
}

export async function deleteCachedRecord(id: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error || new Error('删除缓存失败'));
  });
}

export async function clearAllCachedRecords(): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.clear();
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error || new Error('清空缓存失败'));
  });
}

export async function cacheVideoFromUrl(
  item: VideoItem,
  onProgress?: (loaded: number, total: number, percent: number) => void,
  signal?: AbortSignal
): Promise<CachedMediaRecord> {
  const res = await fetch(item.src, {signal});
  if (!res.ok) {
    throw new Error(`下载失败 (${res.status})，可能受跨域限制`);
  }

  const contentType = res.headers.get('content-type') || 'video/mp4';
  const totalBytes = Number(res.headers.get('content-length')) || item.sizeBytes || 0;

  let blob: Blob;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: BlobPart[] = [];
    let loaded = 0;

    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        const percent = totalBytes > 0 ? Math.min(99, Math.round((loaded / totalBytes) * 100)) : 50;
        onProgress?.(loaded, totalBytes || loaded, percent);
      }
    }
    blob = new Blob(chunks, {type: contentType});
  } else {
    blob = await res.blob();
    onProgress?.(blob.size, blob.size, 99);
  }

  const record: CachedMediaRecord = {
    id: item.id,
    title: item.title,
    subtitle: item.subtitle,
    format: item.format,
    sourceKind: item.sourceKind,
    mimeType: blob.type || contentType,
    sizeBytes: blob.size,
    duration: item.duration,
    poster: item.poster,
    codecHint: item.codecHint,
    cachedAt: Date.now(),
    blob,
    subtitles: item.subtitles.map((s) => ({...s})),
  };

  await putCachedRecord(record);
  onProgress?.(blob.size, blob.size, 100);
  return record;
}

export async function cacheLocalFile(item: VideoItem, file: File): Promise<CachedMediaRecord> {
  const record: CachedMediaRecord = {
    id: item.id,
    title: item.title,
    subtitle: item.subtitle,
    format: item.format,
    sourceKind: 'local',
    mimeType: file.type || 'video/mp4',
    sizeBytes: file.size,
    duration: item.duration,
    poster: item.poster,
    codecHint: item.codecHint,
    cachedAt: Date.now(),
    blob: file,
    subtitles: item.subtitles.map((s) => ({...s})),
  };
  await putCachedRecord(record);
  return record;
}

export async function getStorageUsage(): Promise<{usage: number; quota: number}> {
  if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.estimate) {
    try {
      const est = await navigator.storage.estimate();
      return {
        usage: est.usage ?? 0,
        quota: est.quota ?? 0,
      };
    } catch {
      return {usage: 0, quota: 0};
    }
  }
  return {usage: 0, quota: 0};
}
