/**
 * Stores ONLY lightweight Chromium FileSystemFileHandle references (NOT video bytes)
 * so web users can re-open imported local videos with saved progress across sessions.
 */
const DB_NAME = 'PureReelHandlesDB';
const DB_VERSION = 1;
const STORE_NAME = 'handles';

function openHandleDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function supportsFileSystemAccess(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as {showOpenFilePicker?: unknown}).showOpenFilePicker === 'function';
}

export async function pickLocalFilesWithHandles(): Promise<Array<{file: File; handle: FileSystemFileHandle}>> {
  const picker = (window as unknown as {
    showOpenFilePicker?: (opts: {
      multiple?: boolean;
      types?: Array<{description: string; accept: Record<string, string[]>}>;
    }) => Promise<FileSystemFileHandle[]>;
  }).showOpenFilePicker;
  if (!picker) return [];
  const handles = await picker({
    multiple: true,
    types: [
      {
        description: '视频文件',
        accept: {
          'video/*': ['.mp4', '.webm', '.mov', '.m4v', '.mkv', '.flv', '.ts', '.m2ts', '.ogv', '.ogg', '.avi'],
        },
      },
    ],
  });
  const results: Array<{file: File; handle: FileSystemFileHandle}> = [];
  for (const handle of handles) {
    const file = await handle.getFile();
    results.push({file, handle});
  }
  return results;
}

export async function saveFileHandle(id: string, handle: FileSystemFileHandle): Promise<void> {
  try {
    const db = await openHandleDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).put(handle, id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // ignore storage failures
  }
}

export async function getFileHandle(id: string): Promise<FileSystemFileHandle | undefined> {
  try {
    const db = await openHandleDB();
    return await new Promise<FileSystemFileHandle | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve(req.result as FileSystemFileHandle | undefined);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return undefined;
  }
}

export async function deleteFileHandle(id: string): Promise<void> {
  try {
    const db = await openHandleDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // ignore
  }
}

export async function readFileFromStoredHandle(handle: FileSystemFileHandle): Promise<File | null> {
  try {
    const h = handle as FileSystemFileHandle & {
      queryPermission?: (opts: {mode: 'read'}) => Promise<PermissionState>;
      requestPermission?: (opts: {mode: 'read'}) => Promise<PermissionState>;
    };
    if (h.queryPermission) {
      const state = await h.queryPermission({mode: 'read'});
      if (state !== 'granted') {
        if (!h.requestPermission) return null;
        const reqState = await h.requestPermission({mode: 'read'});
        if (reqState !== 'granted') return null;
      }
    }
    return await handle.getFile();
  } catch {
    return null;
  }
}
