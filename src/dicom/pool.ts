// A small fixed pool of loader workers with a shared queue.

import LoaderWorker from './loader.worker.ts?worker&inline';
import type { SliceHeader } from './parse';
import type { FileSource } from './sources';
import type { WorkerRequest, WorkerResponse } from './loader.worker';

type Job =
  | { type: 'header'; src: FileSource }
  | { type: 'headers'; srcs: FileSource[] }
  | { type: 'pixels'; src: FileSource; half: boolean };

interface Pending {
  job: Job;
  resolve: (r: WorkerResponse & { ok: true }) => void;
  reject: (e: Error) => void;
}

export class Cancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

export class WorkerPool {
  private idle: Worker[] = [];
  private queue: Pending[] = [];
  private running = new Map<number, Pending>();
  private nextId = 1;

  constructor(size = Math.max(2, Math.min(6, (navigator.hardwareConcurrency || 4) - 1))) {
    for (let i = 0; i < size; i++) {
      const w = new LoaderWorker();
      w.onmessage = (ev: MessageEvent<WorkerResponse>) => this.finish(w, ev.data);
      this.idle.push(w);
    }
  }

  header(src: FileSource): Promise<SliceHeader | null> {
    return this.run({ type: 'header', src }).then((r) => r.header ?? null);
  }

  headers(srcs: FileSource[]): Promise<(SliceHeader | null)[]> {
    return this.run({ type: 'headers', srcs }).then((r) => r.headers ?? []);
  }

  pixels(src: FileSource, half: boolean): Promise<Int16Array> {
    return this.run({ type: 'pixels', src, half }).then((r) => r.pixels!);
  }

  /** Drops everything still waiting; jobs already on a worker finish and are ignored by the caller. */
  cancelQueued(): void {
    const dropped = this.queue;
    this.queue = [];
    for (const p of dropped) p.reject(new Cancelled());
  }

  private run(job: Job): Promise<WorkerResponse & { ok: true }> {
    return new Promise((resolve, reject) => {
      this.queue.push({ job, resolve, reject });
      this.pump();
    });
  }

  private pump(): void {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.pop()!;
      const p = this.queue.shift()!;
      const id = this.nextId++;
      this.running.set(id, p);
      w.postMessage({ id, ...p.job } as WorkerRequest);
    }
  }

  private finish(w: Worker, res: WorkerResponse): void {
    const p = this.running.get(res.id);
    this.running.delete(res.id);
    this.idle.push(w);
    if (p) {
      if (res.ok) p.resolve(res);
      else p.reject(new Error(res.error));
    }
    this.pump();
  }
}
