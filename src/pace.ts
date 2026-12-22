// Background work done on the page's own thread (the 3D copy, the panoramic, the nerve canals'
// blocks) is done in short pieces through this, so that the views stay smooth meanwhile:
//
//   - a piece lasts about 10 ms, then the page gets its turn;
//   - while the user is scrolling or dragging, pieces are shorter and further apart (about a
//     third of the time goes to the job, the rest to the views);
//   - a job the user is waiting for (they have switched to that view) is hurried: it works in
//     longer pieces, and the other jobs stand aside until it is done.

let urgent: string | null = null;
let lastInput = -1e9;

const note = () => {
  lastInput = performance.now();
};
if (typeof window !== 'undefined') {
  const quiet = { capture: true, passive: true } as const;
  window.addEventListener('wheel', note, quiet);
  window.addEventListener('pointerdown', note, quiet);
  window.addEventListener('keydown', note, quiet);
  window.addEventListener('pointermove', (e) => (e.buttons ? note() : undefined), quiet);
}

/** True while the user is scrolling, dragging or typing, and for a moment after. */
export function interacting(): boolean {
  return performance.now() - lastInput < 200;
}

/** The user is waiting for this job; or, with `false`, no longer. */
export function hurry(job: string, on: boolean): void {
  if (on) urgent = job;
  else if (urgent === job) urgent = null;
}

// Giving the page its turn without the few milliseconds' wait a timer adds each time.
const channel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
const turns: (() => void)[] = [];
if (channel) channel.port1.onmessage = () => turns.shift()?.();

function turn(): Promise<void> {
  return new Promise((resolve) => {
    if (!channel) {
      setTimeout(resolve);
      return;
    }
    turns.push(resolve);
    channel.port2.postMessage(0);
  });
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface Pacer {
  /** True when this piece of work has gone on long enough. */
  due(): boolean;
  /** Lets the page have its turn; longer while the user is busy, or while another job is being hurried. */
  rest(): Promise<void>;
}

export function pacer(job: string): Pacer {
  let since = performance.now();
  return {
    due: () => performance.now() - since > (urgent === job ? 50 : interacting() ? 6 : 10),
    async rest() {
      if (urgent !== null && urgent !== job) {
        // Stand aside for the job the user is waiting for (but never for ever).
        const until = performance.now() + 15000;
        while (urgent !== null && urgent !== job && performance.now() < until) await sleep(30);
      } else if (urgent !== job && interacting()) await sleep(14);
      else await turn();
      since = performance.now();
    },
  };
}
