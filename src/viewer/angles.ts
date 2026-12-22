// A small floating window that compares the paths of draw of the implants in one jaw: the angle
// between each one's path and the selected implant's, kept up to date while implants and
// abutments are being adjusted. Angles up to a limit the user sets show green, larger ones red.

import type { Vec3 } from '../volume';

export interface AnglePath {
  id: number;
  /** What the implant is called: the user's label, or "No. 3". */
  name: string;
  /** 1 lower jaw, 2 upper jaw. */
  jaw: 1 | 2;
  /** Unit vector along the path of draw, away from the implant. */
  path: Vec3;
  /** What gives it that path: "30° abutment", or "no abutment" when it is the implant's own axis. */
  note: string;
}

export interface AngleHost {
  paths(): AnglePath[];
  selected(): number | null;
  select(id: number): void;
  /** Called when the user changes the limit, so it can be remembered. */
  limitChanged(degrees: number): void;
}

/** The angle between two unit vectors, in degrees. */
export function angleBetween(a: Vec3, b: Vec3): number {
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return (Math.acos(Math.max(-1, Math.min(1, d))) * 180) / Math.PI;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent: HTMLElement, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  parent.appendChild(e);
  return e;
}

export class AngleWindow {
  readonly el: HTMLElement;
  private title: HTMLElement;
  private lead: HTMLElement;
  private rows: HTMLElement;
  private widest: HTMLElement;
  private limitInput: HTMLInputElement;
  /** Which implants the rows on screen are for, so they are only rebuilt when that changes. */
  private built = '';
  private cells = new Map<number, { note: HTMLElement; angle: HTMLElement }>();

  constructor(stage: HTMLElement, private host: AngleHost, private limit: number) {
    const w = (this.el = el('div', 'angle-window', stage));
    w.hidden = true;
    const head = el('div', 'angle-head', w);
    this.title = el('span', 'angle-title', head, 'Abutment angles');
    const close = el('button', 'angle-close', head, '✕');
    close.title = 'Close';
    close.setAttribute('aria-label', 'Close the abutment angles window');
    close.addEventListener('click', () => this.hide());
    this.lead = el('div', 'angle-lead', w);
    this.rows = el('div', 'angle-rows', w);
    this.widest = el('div', 'angle-widest', w);
    const foot = el('label', 'angle-foot', w);
    el('span', '', foot, 'Green up to');
    this.limitInput = el('input', 'angle-limit', foot);
    this.limitInput.type = 'number';
    this.limitInput.min = '0';
    this.limitInput.max = '90';
    this.limitInput.step = '1';
    this.limitInput.value = String(limit);
    this.limitInput.title = 'Angles up to this show green, larger ones red. Set it to what your abutment system allows.';
    el('span', '', foot, '°');
    this.limitInput.addEventListener('input', () => {
      const v = Number(this.limitInput.value);
      if (!Number.isFinite(v) || v < 0 || v > 90) return;
      this.limit = v;
      this.host.limitChanged(v);
      this.update();
    });

    // The window is moved by its title bar, and kept inside the views.
    let grab: { x: number; y: number; left: number; top: number } | null = null;
    head.addEventListener('pointerdown', (ev) => {
      if ((ev.target as HTMLElement).closest('.angle-close')) return;
      head.setPointerCapture(ev.pointerId);
      grab = { x: ev.clientX, y: ev.clientY, left: w.offsetLeft, top: w.offsetTop };
      ev.preventDefault();
    });
    head.addEventListener('pointermove', (ev) => {
      if (!grab) return;
      const left = Math.max(0, Math.min(stage.clientWidth - w.offsetWidth, grab.left + ev.clientX - grab.x));
      const top = Math.max(0, Math.min(stage.clientHeight - w.offsetHeight, grab.top + ev.clientY - grab.y));
      w.style.left = `${left}px`;
      w.style.top = `${top}px`;
    });
    const drop = () => (grab = null);
    head.addEventListener('pointerup', drop);
    head.addEventListener('pointercancel', drop);
  }

  get open(): boolean {
    return !this.el.hidden;
  }

  setLimit(degrees: number): void {
    this.limit = degrees;
    this.limitInput.value = String(degrees);
    this.update();
  }

  show(): void {
    this.el.hidden = false;
    this.update();
  }

  hide(): void {
    this.el.hidden = true;
  }

  private tone(e: HTMLElement, degrees: number): void {
    e.classList.toggle('angle-good', degrees <= this.limit);
    e.classList.toggle('angle-over', degrees > this.limit);
  }

  /** Brings the numbers up to date. Cheap enough to call on every mouse move of a drag. */
  update(): void {
    if (this.el.hidden) return;
    const all = this.host.paths();
    const chosen = all.find((p) => p.id === this.host.selected());
    const jaw = chosen?.jaw ?? (all.filter((p) => p.jaw === 1).length >= all.filter((p) => p.jaw === 2).length ? 1 : 2);
    const mine = all.filter((p) => p.jaw === jaw);
    const others = chosen ? mine.filter((p) => p.id !== chosen.id) : [];
    this.title.textContent = `Abutment angles  ·  ${jaw === 1 ? 'Lower' : 'Upper'} jaw`;
    this.lead.textContent = !all.length
      ? 'Place implants to compare their paths of draw.'
      : !chosen
        ? 'Select an implant to compare the others in its jaw with it.'
        : !others.length
          ? `${chosen.name} is the only implant in this jaw.`
          : `Compared with ${chosen.name}  (${chosen.note})`;

    const key = `${chosen?.id ?? 0}:${others.map((p) => `${p.id}=${p.name}`).join(',')}`;
    if (key !== this.built) {
      this.built = key;
      this.rows.replaceChildren();
      this.cells.clear();
      for (const p of others) {
        const row = el('button', 'angle-row', this.rows);
        row.title = `Compare with ${p.name} instead`;
        row.addEventListener('click', () => this.host.select(p.id));
        el('span', 'angle-name', row, p.name);
        this.cells.set(p.id, { note: el('span', 'angle-note', row), angle: el('span', 'angle-value', row) });
      }
    }
    for (const p of others) {
      const cell = this.cells.get(p.id)!;
      const degrees = angleBetween(p.path, chosen!.path);
      const text = `${degrees.toFixed(1)}°`;
      if (cell.angle.textContent !== text) cell.angle.textContent = text;
      if (cell.note.textContent !== p.note) cell.note.textContent = p.note;
      this.tone(cell.angle, degrees);
    }

    // The two paths furthest apart in this jaw, whichever implant is selected.
    let most = -1;
    let pair: [string, string] = ['', ''];
    for (let a = 0; a < mine.length; a++) {
      for (let b = a + 1; b < mine.length; b++) {
        const degrees = angleBetween(mine[a].path, mine[b].path);
        if (degrees > most) {
          most = degrees;
          pair = [mine[a].name, mine[b].name];
        }
      }
    }
    this.widest.hidden = most < 0;
    if (most >= 0) {
      this.widest.textContent = `Furthest apart: ${pair[0]} and ${pair[1]}  ·  ${most.toFixed(1)}°`;
      this.tone(this.widest, most);
    }
  }
}
