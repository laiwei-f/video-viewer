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

const WEB_VIDEO_EXT_RE = /\.(mp4|mkv|webm|mov|m4v|flv|ts|m2ts|mts|ogv|ogg|avi)$/i;

export interface PickedDirectoryEntry {
  file: File;
  relativeDir: string;
  handle?: FileSystemFileHandle;
}

export interface PickedDirectoryResult {
  rootName: string;
  entries: PickedDirectoryEntry[];
  truncated: boolean;
}

export function supportsDirectoryPicker(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as {showDirectoryPicker?: unknown}).showDirectoryPicker === 'function'
  );
}

export async function pickLocalDirectoryWithHandles(): Promise<PickedDirectoryResult | null> {
  const picker = (window as unknown as {
    showDirectoryPicker?: (opts?: {mode?: 'read'}) => Promise<FileSystemDirectoryHandle>;
  }).showDirectoryPicker;
  if (!picker) return null;

  const rootHandle = await picker({mode: 'read'});
  const entries: PickedDirectoryEntry[] = [];
  let truncated = false;
  const MAX_DEPTH = 6;
  const MAX_FILES = 1000;

  async function walk(dirHandle: FileSystemDirectoryHandle, relDir: string, depth: number) {
    if (depth > MAX_DEPTH || entries.length >= MAX_FILES) {
      if (entries.length >= MAX_FILES) truncated = true;
      return;
    }
    const iterable = dirHandle as FileSystemDirectoryHandle & {
      entries?: () => AsyncIterable<[string, FileSystemHandle]>;
    };
    if (!iterable.entries) return;
    for await (const [name, handle] of iterable.entries()) {
      if (entries.length >= MAX_FILES) {
        truncated = true;
        return;
      }
      if (handle.kind === 'directory') {
        if (name.startsWith('.')) continue;
        const nextRel = relDir ? `${relDir}/${name}` : name;
        await walk(handle as FileSystemDirectoryHandle, nextRel, depth + 1);
      } else if (handle.kind === 'file' && WEB_VIDEO_EXT_RE.test(name)) {
        try {
          const fh = handle as FileSystemFileHandle;
          const file = await fh.getFile();
          entries.push({file, relativeDir: relDir, handle: fh});
        } catch {
          // skip unreadable file
        }
      }
    }
  }

  await walk(rootHandle, '', 0);
  return {
    rootName: rootHandle.name || '未命名文件夹',
    entries,
    truncated,
  };
}

export interface DroppedFolder {
  rootName: string;
  entries: PickedDirectoryEntry[];
  truncated: boolean;
}

export interface DroppedItemsResult {
  files: File[];
  folders: DroppedFolder[];
}

interface WebKitFileSystemEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
}

interface WebKitFileEntry extends WebKitFileSystemEntry {
  isFile: true;
  file: (success: (file: File) => void, error?: (err: unknown) => void) => void;
}

interface WebKitDirectoryEntry extends WebKitFileSystemEntry {
  isDirectory: true;
  createReader: () => {
    readEntries: (
      success: (entries: WebKitFileSystemEntry[]) => void,
      error?: (err: unknown) => void
    ) => void;
  };
}

export function hasDroppedDirectory(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer?.items) return false;
  for (let i = 0; i < dataTransfer.items.length; i++) {
    const item = dataTransfer.items[i] as DataTransferItem & {
      webkitGetAsEntry?: () => WebKitFileSystemEntry | null;
    };
    if (typeof item.webkitGetAsEntry === 'function') {
      const entry = item.webkitGetAsEntry();
      if (entry?.isDirectory) return true;
    }
  }
  return false;
}

function readAllDirectoryEntries(dir: WebKitDirectoryEntry): Promise<WebKitFileSystemEntry[]> {
  return new Promise((resolve) => {
    const reader = dir.createReader();
    const collected: WebKitFileSystemEntry[] = [];
    const readBatch = () => {
      reader.readEntries(
        (batch) => {
          if (!batch.length) {
            resolve(collected);
            return;
          }
          collected.push(...batch);
          readBatch();
        },
        () => resolve(collected)
      );
    };
    readBatch();
  });
}

function readEntryFile(entry: WebKitFileEntry): Promise<File | null> {
  return new Promise((resolve) => {
    entry.file(
      (f) => resolve(f),
      () => resolve(null)
    );
  });
}

/**
 * Synchronously captures DataTransfer entries before awaiting async directory traversal.
 * Separates dropped directories (recursive video scan) from dropped regular files.
 */
export function readDroppedItems(dataTransfer: DataTransfer): Promise<DroppedItemsResult> {
  const capturedEntries: WebKitFileSystemEntry[] = [];
  let hasEntryApi = false;

  if (dataTransfer.items && dataTransfer.items.length > 0) {
    for (let i = 0; i < dataTransfer.items.length; i++) {
      const item = dataTransfer.items[i] as DataTransferItem & {
        webkitGetAsEntry?: () => WebKitFileSystemEntry | null;
      };
      if (typeof item.webkitGetAsEntry === 'function') {
        hasEntryApi = true;
        const entry = item.webkitGetAsEntry();
        if (entry) capturedEntries.push(entry);
      }
    }
  }

  if (!hasEntryApi || capturedEntries.length === 0) {
    return Promise.resolve({
      files: Array.from(dataTransfer.files || []),
      folders: [],
    });
  }

  const MAX_DEPTH = 6;
  const MAX_FILES = 1000;

  return (async () => {
    const files: File[] = [];
    const folders: DroppedFolder[] = [];

    const walkDir = async (
      dir: WebKitDirectoryEntry,
      relDir: string,
      depth: number,
      out: PickedDirectoryEntry[],
      state: {truncated: boolean}
    ) => {
      if (depth > MAX_DEPTH || out.length >= MAX_FILES) {
        if (out.length >= MAX_FILES) state.truncated = true;
        return;
      }
      const children = await readAllDirectoryEntries(dir);
      for (const child of children) {
        if (out.length >= MAX_FILES) {
          state.truncated = true;
          return;
        }
        if (child.isDirectory) {
          if (child.name.startsWith('.')) continue;
          const nextRel = relDir ? `${relDir}/${child.name}` : child.name;
          await walkDir(child as WebKitDirectoryEntry, nextRel, depth + 1, out, state);
        } else if (child.isFile && WEB_VIDEO_EXT_RE.test(child.name)) {
          const f = await readEntryFile(child as WebKitFileEntry);
          if (f) out.push({file: f, relativeDir: relDir});
        }
      }
    };

    for (const entry of capturedEntries) {
      if (entry.isDirectory) {
        const out: PickedDirectoryEntry[] = [];
        const state = {truncated: false};
        await walkDir(entry as WebKitDirectoryEntry, '', 0, out, state);
        folders.push({
          rootName: entry.name || '导入文件夹',
          entries: out,
          truncated: state.truncated,
        });
      } else if (entry.isFile) {
        const f = await readEntryFile(entry as WebKitFileEntry);
        if (f) files.push(f);
      }
    }

    return {files, folders};
  })();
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
