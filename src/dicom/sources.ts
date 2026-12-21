// Turns whatever the user dropped or picked (a folder, loose files, a zip) into a flat list
// of readable sources. Nothing is read into memory here beyond zip directories.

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
  for (const file of files) {
    const path = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    if (/\.zip$/i.test(file.name) || (file.size > 4096 && !/\.dcm$/i.test(file.name) && (await isZip(file)))) {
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

/** Must be called synchronously inside the drop handler: the item list is emptied afterwards. */
export function sourcesFromDrop(data: DataTransfer): Promise<FileSource[]> {
  const entries: FileSystemEntry[] = [];
  const loose: File[] = [];
  for (const item of Array.from(data.items)) {
    if (item.kind !== 'file') continue;
    const entry = item.webkitGetAsEntry?.();
    if (entry) entries.push(entry);
    else {
      const f = item.getAsFile();
      if (f) loose.push(f);
    }
  }
  return (async () => {
    const files = [...loose];
    for (const e of entries) await walk(e, files);
    return expand(files);
  })();
}
