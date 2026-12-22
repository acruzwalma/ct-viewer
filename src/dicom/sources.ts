// Turns whatever the user dropped or picked (a folder, loose files, a zip) into a flat list
// of readable sources. Nothing is read into memory here beyond zip directories.

import { filesFromHandle } from '../recent';
import { isZip, listZip, readZipEntry, type ZipEntry } from './zip';

export interface FileSource {
  name: string;
  blob: Blob;
  /** Present when the source is an entry inside a zip held in `blob`. */
  zip?: Pick<ZipEntry, 'method' | 'compSize' | 'headerOffset'>;
  size: number;
}

export function readSource(src: FileSource, maxBytes?: number): Promise<ArrayBuffer> {
  if (src.zip) return readZipEntry(src.blob, src.zip, maxBytes);
  return (maxBytes ? src.blob.slice(0, maxBytes) : src.blob).arrayBuffer();
}

const SKIP_EXT = /\.(jpe?g|png|gif|bmp|tiff?|pdf|txt|xml|html?|css|js|json|ini|inf|exe|dll|bat|lnk|db|log|stl|ply|obj|docx?|xlsx?)$/i;

function wanted(name: string, size: number): boolean {
  const base = name.split('/').pop() ?? name;
  if (!base || base.startsWith('.') || name.includes('__MACOSX/')) return false;
  if (base.toUpperCase() === 'DICOMDIR') return false;
  if (SKIP_EXT.test(base)) return false;
  return size > 256;
}

async function expand(files: File[]): Promise<FileSource[]> {
  const out: FileSource[] = [];
  // Whether a file with no telling name is a zip takes a look at its first bytes: all of those
  // looks are started together, not one after another.
  const zipped = await Promise.all(files.map((file) => (/\.zip$/i.test(file.name) ? true : file.size > 4096 && !/\.dcm$/i.test(file.name) ? isZip(file) : false)));
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const path = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    if (zipped[i]) {
      for (const e of await listZip(file)) {
        if (wanted(e.name, e.size)) {
          out.push({ name: e.name, blob: file, size: e.size, zip: { method: e.method, compSize: e.compSize, headerOffset: e.headerOffset } });
        }
      }
    } else if (wanted(path, file.size)) {
      out.push({ name: path, blob: file, size: file.size });
    }
  }
  return out;
}

export function sourcesFromFiles(list: FileList | File[]): Promise<FileSource[]> {
  return expand(Array.from(list));
}

function entryFile(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function walk(entry: FileSystemEntry, out: File[]): Promise<void> {
  if (entry.isFile) {
    out.push(await entryFile(entry as FileSystemFileEntry));
    return;
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  // readEntries hands back results in batches and signals the end with an empty one.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) break;
    for (const child of batch) await walk(child, out);
  }
}

type Handle = Parameters<typeof filesFromHandle>[0];

/**
 * Must be called synchronously inside the drop handler: the item list is emptied afterwards.
 *
 * A dropped folder is read through its file-system handle where the browser offers one. The older
 * way (directory entries) is kept as the fallback, but Chrome refuses it for a page opened from a
 * file on disk, which is how the office copy runs.
 */
export function sourcesFromDrop(data: DataTransfer): Promise<FileSource[]> {
  const dropped: { handle: Promise<Handle | null> | null; entry: FileSystemEntry | null; file: File | null }[] = [];
  for (const item of Array.from(data.items)) {
    if (item.kind !== 'file') continue;
    const asHandle = (item as DataTransferItem & { getAsFileSystemHandle?: () => Promise<Handle | null> }).getAsFileSystemHandle;
    let handle: Promise<Handle | null> | null = null;
    try {
      handle = asHandle ? asHandle.call(item) : null;
    } catch {
      handle = null;
    }
    // A promise that fails is dealt with below; this only stops it being reported as unhandled.
    handle?.catch(() => {});
    dropped.push({ handle, entry: item.webkitGetAsEntry?.() ?? null, file: item.getAsFile() });
  }
  return (async () => {
    const files: File[] = [];
    for (const d of dropped) {
      try {
        const handle = d.handle ? await d.handle : null;
        if (handle) {
          files.push(...(await filesFromHandle(handle)));
          continue;
        }
      } catch {
        /* fall back to the older way */
      }
      try {
        if (d.entry) await walk(d.entry, files);
        else if (d.file) files.push(d.file);
      } catch (e) {
        if (d.entry?.isDirectory) {
          throw new Error('This browser could not read the folder that was dropped. Use “Choose folder” instead, or drop a zip of the folder.');
        }
        if (d.file) files.push(d.file);
        else throw e;
      }
    }
    return expand(files);
  })();
}
