// Closes the scan when nobody has touched the viewer for a while, so patient images are not left
// on an unattended screen. A warning with a countdown comes first; any movement cancels it.

const LIMIT_MS = 15 * 60_000;
const WARN_MS = 60_000;
const RESUMED_MS = 8_000;

export interface IdleHost {
  /** Whether there is a scan to protect right now. */
  active(): boolean;
  /**
   * Seconds left before the scan closes; 'resumed' for a few seconds after someone comes back, so
   * there is time to press "Keep it open"; null when there is nothing to say.
   */
  warn(state: number | 'resumed' | null): void;
  close(): void;
}

export class IdleWatch {
  /** True when the person has asked for this scan to stay open, for example during surgery. */
  keepOpen = false;
  private last = Date.now();
  private state: number | 'resumed' | null = null;
  private resumedAt = 0;
  private closed = false;

  constructor(private host: IdleHost) {
    const touched = () => this.touched();
    for (const type of ['pointermove', 'pointerdown', 'wheel', 'keydown', 'touchstart']) {
      window.addEventListener(type, touched, { capture: true, passive: true });
    }
    document.addEventListener('visibilitychange', () => this.check());
    window.setInterval(() => this.check(), 1000);
  }

  /** Starts the clock again, for example when a scan is opened. */
  restart(): void {
    this.last = Date.now();
    this.check();
  }

  private touched(): void {
    // Timers stop while a computer sleeps. The first movement after waking must not count as
    // activity if the time had already run out.
    this.check();
    if (this.closed) return;
    this.last = Date.now();
    if (typeof this.state === 'number') {
      this.resumedAt = this.last;
      this.show('resumed');
    }
  }

  private check(): void {
    if (this.closed) return;
    if (this.keepOpen || !this.host.active()) {
      this.last = Date.now();
      this.show(null);
      return;
    }
    const left = this.last + LIMIT_MS - Date.now();
    if (left <= 0) {
      this.closed = true;
      this.show(null);
      this.host.close();
    } else if (left <= WARN_MS) this.show(Math.ceil(left / 1000));
    else this.show(this.state === 'resumed' && Date.now() - this.resumedAt < RESUMED_MS ? 'resumed' : null);
  }

  private show(state: number | 'resumed' | null): void {
    if (state === this.state) return;
    this.state = state;
    this.host.warn(state);
  }
}
