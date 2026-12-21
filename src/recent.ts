// "Reopen last scan": remembers a pointer to the last folder or file, on this device only.
// Works where the browser offers file-system handles (Chrome, Edge); elsewhere it stays off.
// The browser asks for permission again before any file is read.

const DB = 'ctv';
const STORE = 'kv';
const KEY = 'last';

export type ScanHandle = FileSystemDirectoryHandle | FileSystemFileHandle;

interface Permissible {
  requestPermission?(opts: { mode: 'read' }): Promise<PermissionState>;
}

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = run(d.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    d.close();
  }
}

/** Storage can be missing or blocked (private windows, embedded frames); then nothing is remembered. */
export async function rememberScan(handle: ScanHandle): Promise<boolean> {
  try {
    await tx('readwrite', (s) => s.put(handle, KEY));
    return true;
  } catch {
    return false;
  }
}

export async function lastScan(): Promise<ScanHandle | null> {
  try {
    return ((await tx('readonly', (s) => s.get(KEY))) as ScanHandle | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function forgetScan(): Promise<void> {
  try {
    await tx('readwrite', (s) => s.delete(KEY));
  } catch {
    /* nothing stored */
  }
}

/** Must be called from a click: the browser shows its own permission prompt. */
export async function allowRead(handle: ScanHandle): Promise<boolean> {
  const h = handle as ScanHandle & Permissible;
  if (!h.requestPermission) return true;
  return (await h.requestPermission({ mode: 'read' })) === 'granted';
}

async function walk(dir: FileSystemDirectoryHandle, path: string, out: File[]): Promise<void> {
  const entries = (dir as FileSystemDirectoryHandle & { values(): AsyncIterable<ScanHandle> }).values();
  for await (const child of entries) {
    if (child.kind === 'file') {
      const file = await child.getFile();
      // Carry the path so nested folders keep their meaning to the file filter.
      Object.defineProperty(file, 'webkitRelativePath', { value: `${path}${file.name}` });
      out.push(file);
    } else {
      await walk(child, `${path}${child.name}/`, out);
    }
  }
}

export async function filesFromHandle(handle: ScanHandle): Promise<File[]> {
  if (handle.kind === 'file') return [await handle.getFile()];
  const out: File[] = [];
  await walk(handle, `${handle.name}/`, out);
  return out;
}

/** Folder pickers that return handles are unavailable inside embedded frames. */
export function canPickHandles(): boolean {
  try {
    return 'showDirectoryPicker' in window && window.self === window.top;
  } catch {
    return false;
  }
}

export async function pickFolderHandle(): Promise<FileSystemDirectoryHandle> {
  const pick = (window as unknown as { showDirectoryPicker(o: { mode: 'read' }): Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
  return pick.call(window, { mode: 'read' });
}
