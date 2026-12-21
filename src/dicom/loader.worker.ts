/// <reference lib="webworker" />
import { decodeSlice, readHeader, type SliceHeader } from './parse';
import { readSource, type FileSource } from './sources';

export type WorkerRequest =
  | { id: number; type: 'header'; src: FileSource }
  | { id: number; type: 'headers'; srcs: FileSource[] }
  | { id: number; type: 'pixels'; src: FileSource; half: boolean };

export type WorkerResponse =
  | { id: number; ok: true; header?: SliceHeader | null; headers?: (SliceHeader | null)[]; pixels?: Int16Array }
  | { id: number; ok: false; error: string };

// Headers are almost always within the first few kilobytes, so avoid reading whole slices to find them.
const HEAD_BYTES = 64 * 1024;

async function header(src: FileSource): Promise<SliceHeader | null> {
  const complete = src.size <= HEAD_BYTES;
  const first = readHeader(await readSource(src, complete ? undefined : HEAD_BYTES), complete);
  if (first !== 'more') return first;
  const full = readHeader(await readSource(src), true);
  return full === 'more' ? null : full;
}

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  const scope = self as unknown as DedicatedWorkerGlobalScope;
  try {
    if (msg.type === 'header') {
      scope.postMessage({ id: msg.id, ok: true, header: await header(msg.src) } satisfies WorkerResponse);
    } else if (msg.type === 'headers') {
      // A batch at a time: hundreds of tiny reads cost more in messaging than in reading.
      const headers = await Promise.all(msg.srcs.map((s) => header(s).catch(() => null)));
      scope.postMessage({ id: msg.id, ok: true, headers } satisfies WorkerResponse);
    } else {
      const pixels = decodeSlice(await readSource(msg.src), msg.half);
      scope.postMessage({ id: msg.id, ok: true, pixels } satisfies WorkerResponse, [pixels.buffer]);
    }
  } catch (e) {
    scope.postMessage({ id: msg.id, ok: false, error: e instanceof Error ? e.message : String(e) } satisfies WorkerResponse);
  }
};
