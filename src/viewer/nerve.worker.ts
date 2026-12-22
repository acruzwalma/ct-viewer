// Traces the mandibular (nerve) canal through one side of the lower jaw. The page hands over the
// jaw of that side straightened along its curve, at the scan's full detail: a block of samples
// along the jaw (s), up (h) and across (d). The canal shows in it as a dark tube with brighter
// bone round it, running from end to end.
//
//   1. The inside of the jaw: its bone, closed up and filled, with the outer layer taken off.
//   2. How much each place looks like the canal: a dark middle with a white line of wall close
//      above it and another close below (the two lines a panoramic shows), and better still with
//      wall to either side as well. This is after smoothing along the jaw, so that only what runs
//      that way keeps its contrast. Places high in the body of the jaw, where the roots are, count
//      for less.
//   3. The best line through the block: one place for each step along the jaw, never moving far
//      from one step to the next (the nerve does not jump about), passing through every point the
//      user has clicked.
//   4. The mental foramen, where the canal leaves the bone near the premolars: a gap in the
//      outer wall of the jaw beside the line. The canal ends there.
//
// It stays alive after the first trace, so a click is answered by step 3 alone.

export interface NerveBlock {
  type: 'block';
  side: number;
  /** Samples along the jaw, up and across, and their spacing (mm). Index: d + nd * (h + nh * s). */
  ns: number;
  nh: number;
  nd: number;
  step: number;
  values: Float32Array;
  /** 1 where the sample lies in bone of the lower jaw. */
  jaw: Uint8Array;
  /** The level of bone in the scan's own values. */
  bone: number;
  /** How far round the jaw the first step is (mm from the front), and which way across is towards the cheek (+1 or -1). */
  from: number;
  cheek: number;
  anchors: number[];
}

export interface NerveRetrace {
  type: 'retrace';
  side: number;
  /** Clicked points, as s, h, d for each. */
  anchors: number[];
}

export interface NerveTrace {
  side: number;
  /** For each step along the jaw: h and d of the line. */
  line: Int16Array;
  /** For each step: 1 where a clear tube lies under the line. */
  clear: Uint8Array;
  /** The step at which the canal leaves the bone (the mental foramen) and the height there, or null when none was found. */
  foramen: [number, number] | null;
  ms: number;
}

/** The line may move this many samples up or down, and across, from one step to the next; each sample moved costs this. */
const SLOPE = 2;
const DRIFT = 1;
const BEND = 0.12;
/** The walls of the canal are looked for this far (mm) from its middle. */
const WALL = [1.2, 1.6, 2.0, 2.4];
/** In the body of the jaw (up to BODY mm round from the front, fading out over the next 10), the canal keeps to the lower part: above this share of the jaw's height a place counts for less, by up to HIGH. */
const BODY = 52;
const LOW_PART = 0.6;
const HIGH = 1.5;
/** The mental foramen is looked for between these distances (mm) round from the front. */
const FORAMEN = [17, 38];

interface Kept {
  ns: number;
  nh: number;
  nd: number;
  /** Negative tube-likeness, in units of a clearly tube-like place; high outside the jaw. */
  cost: Float32Array;
  /** At or under this cost, a clear tube. */
  clearAt: number;
  /** The block lightly smoothed across the jaw only, the level of bone, and the two things the page said about it. */
  plain: Float32Array;
  bone: number;
  step: number;
  from: number;
  cheek: number;
}

const kept = new Map<number, Kept>();

/** One pass of a running mean along lines of a block. */
function mean(src: Float32Array, dst: Float32Array, starts: Int32Array, len: number, stride: number, r: number): void {
  const w = 2 * r + 1;
  for (let q = 0; q < starts.length; q++) {
    const base = starts[q];
    let sum = 0;
    for (let e = -r; e <= r; e++) sum += src[base + Math.min(len - 1, Math.max(0, e)) * stride];
    for (let e = 0; e < len; e++) {
      dst[base + e * stride] = sum / w;
      sum += src[base + Math.min(len - 1, e + r + 1) * stride] - src[base + Math.max(0, e - r) * stride];
    }
  }
}

/** Three running means in a row are near enough a Gaussian blur of this width, at a cost that does not grow with it. */
function blur(data: Float32Array, spare: Float32Array, starts: Int32Array, len: number, stride: number, sigma: number): void {
  const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2));
  mean(data, spare, starts, len, stride, r);
  mean(spare, data, starts, len, stride, r);
  mean(data, spare, starts, len, stride, r);
  data.set(spare);
}

function prepare(b: NerveBlock): Kept {
  const { ns, nh, nd, step, values, jaw, bone } = b;
  const slice = nh * nd;
  const N = ns * slice;

  // 1. The inside of the jaw, slice by slice across it.
  const inside = new Uint8Array(N);
  const a = new Uint8Array(slice);
  const c = new Uint8Array(slice);
  const grow = (from: Uint8Array, to: Uint8Array, value: number) => {
    // `value` 1 grows what is set by one sample; 0 shrinks it.
    for (let h = 0; h < nh; h++) {
      for (let d = 0; d < nd; d++) {
        const l = d + nd * h;
        const edge = h === 0 || d === 0 || h === nh - 1 || d === nd - 1;
        const near = edge ? (value ? from[l] : 0) : value ? from[l] | from[l - 1] | from[l + 1] | from[l - nd] | from[l + nd] : from[l] & from[l - 1] & from[l + 1] & from[l - nd] & from[l + nd];
        to[l] = near;
      }
    }
  };
  const stack = new Int32Array(slice);
  for (let s = 0; s < ns; s++) {
    const base = s * slice;
    for (let l = 0; l < slice; l++) a[l] = jaw[base + l] && values[base + l] >= bone ? 1 : 0;
    // Closed up: grown twice, shrunk twice.
    grow(a, c, 1);
    grow(c, a, 1);
    grow(a, c, 0);
    grow(c, a, 0);
    // Filled: whatever cannot be reached from the edge of the slice without crossing bone.
    c.fill(1);
    let top = 0;
    const visit = (l: number) => {
      if (c[l] && !a[l]) {
        c[l] = 0;
        stack[top++] = l;
      }
    };
    for (let h = 0; h < nh; h++) {
      visit(nd * h);
      visit(nd - 1 + nd * h);
    }
    for (let d = 0; d < nd; d++) {
      visit(d);
      visit(d + nd * (nh - 1));
    }
    while (top) {
      const l = stack[--top];
      const d = l % nd;
      const h = (l - d) / nd;
      if (d > 0) visit(l - 1);
      if (d < nd - 1) visit(l + 1);
      if (h > 0) visit(l - nd);
      if (h < nh - 1) visit(l + nd);
    }
    // The outer layer off: the canal does not run in the jaw's hard shell.
    grow(c, a, 0);
    grow(a, c, 0);
    grow(c, a, 0);
    inside.set(a, base);
  }

  // 2. Tube-likeness.
  const alongS = new Int32Array(slice);
  for (let l = 0; l < slice; l++) alongS[l] = l;
  const alongH = new Int32Array(ns * nd);
  for (let s = 0; s < ns; s++) for (let d = 0; d < nd; d++) alongH[s * nd + d] = d + s * slice;
  const alongD = new Int32Array(ns * nh);
  for (let s = 0; s < ns; s++) for (let h = 0; h < nh; h++) alongD[s * nh + h] = nd * h + s * slice;
  const spare = new Float32Array(N);
  const smooth = values.slice();
  blur(smooth, spare, alongS, ns, slice, 2.0 / step);
  const across = (from: Float32Array, mm: number) => {
    const out = from.slice();
    blur(out, spare, alongH, nh, nd, mm / step);
    blur(out, spare, alongD, nd, 1, mm / step);
    return out;
  };
  const middle = across(smooth, 0.6);
  const wall = across(smooth, 0.4);
  const tube = new Float32Array(N);
  const reach = WALL.map((mm) => Math.max(1, Math.round(mm / step)));
  const far = reach[reach.length - 1];
  for (let sI = 0; sI < ns; sI++) {
    for (let h = far; h < nh - far; h++) {
      for (let d = far; d < nd - far; d++) {
        const l = d + nd * (h + nh * sI);
        if (!inside[l]) continue;
        let up = 0, down = 0, one = 0, other = 0;
        for (const r of reach) {
          if (wall[l + r * nd] > up) up = wall[l + r * nd];
          if (wall[l - r * nd] > down) down = wall[l - r * nd];
          if (wall[l + r] > one) one = wall[l + r];
          if (wall[l - r] > other) other = wall[l - r];
        }
        // The two white lines, above and below; and something for wall at the sides too.
        const lines = Math.min(up, down) - middle[l];
        const sides = Math.min(one, other) - middle[l];
        tube[l] = lines + (sides > 0 ? 0.5 * sides : 0);
      }
    }
  }
  // Its scale: what counts as clearly canal-like in this jaw.
  const sample: number[] = [];
  for (let l = 0; l < N; l += 7) if (inside[l] && tube[l] > 0) sample.push(tube[l]);
  sample.sort((p, q) => p - q);
  const unit = Math.max(1e-6, sample.length ? sample[Math.floor(sample.length * 0.9)] : 1);
  const clearAt = sample.length ? -sample[Math.floor(sample.length * 0.8)] / unit : -1;
  const cost = tube;
  for (let sI = 0; sI < ns; sI++) {
    // How high up the jaw each place is, from its lower border to its crest at this step.
    let low = nh;
    let high = -1;
    for (let h = 0; h < nh; h++) {
      for (let d = 0; d < nd; d++) {
        if (inside[d + nd * (h + nh * sI)]) {
          if (h < low) low = h;
          if (h > high) high = h;
          break;
        }
      }
    }
    const weight = Math.min(1, Math.max(0, (BODY + 10 - (b.from + sI * step)) / 10));
    for (let h = 0; h < nh; h++) {
      const part = high > low ? (h - low) / (high - low) : 0;
      const less = part > LOW_PART ? (HIGH * weight * (part - LOW_PART)) / (1 - LOW_PART) : 0;
      for (let d = 0; d < nd; d++) {
        const l = d + nd * (h + nh * sI);
        cost[l] = inside[l] ? -tube[l] / unit + less : 3;
      }
    }
  }
  return { ns, nh, nd, cost, clearAt, plain: across(values, 0.4), bone, step, from: b.from, cheek: b.cheek };

}

function trace(k: Kept, anchors: number[], side: number, started: number): NerveTrace {
  const { ns, nh, nd, cost } = k;
  const slice = nh * nd;
  // Clicked points: at their step along the jaw, the line may only pass through them.
  const pinned = new Map<number, [number, number]>();
  for (let q = 0; q + 2 < anchors.length + 0; q += 3) pinned.set(Math.min(ns - 1, Math.max(0, Math.round(anchors[q]))), [anchors[q + 1], anchors[q + 2]]);
  const total = new Float32Array(ns * slice);
  const from = new Int8Array(ns * slice);
  const own = (s: number, l: number) => {
    const pin = pinned.get(s);
    if (!pin) return cost[s * slice + l];
    const d = l % nd;
    const h = (l - d) / nd;
    return Math.abs(h - pin[0]) <= 1 && Math.abs(d - pin[1]) <= 1 ? -50 : 1e6;
  };
  for (let l = 0; l < slice; l++) total[l] = own(0, l);
  const span = 2 * SLOPE + 1;
  for (let s = 1; s < ns; s++) {
    const before = (s - 1) * slice;
    const here = s * slice;
    for (let h = 0; h < nh; h++) {
      for (let d = 0; d < nd; d++) {
        let best = 1e30;
        let move = 0;
        for (let dh = -SLOPE; dh <= SLOPE; dh++) {
          const hh = h - dh;
          if (hh < 0 || hh >= nh) continue;
          for (let dd = -DRIFT; dd <= DRIFT; dd++) {
            const e = d - dd;
            if (e < 0 || e >= nd) continue;
            const value = total[before + e + nd * hh] + BEND * (Math.abs(dh) + Math.abs(dd));
            if (value < best) {
              best = value;
              move = (dh + SLOPE) * span + dd + SLOPE;
            }
          }
        }
        const l = d + nd * h;
        total[here + l] = best + own(s, l);
        from[here + l] = move;
      }
    }
  }
  let at = 0;
  let least = 1e30;
  for (let l = 0; l < slice; l++) {
    if (total[(ns - 1) * slice + l] < least) {
      least = total[(ns - 1) * slice + l];
      at = l;
    }
  }
  const line = new Int16Array(2 * ns);
  const clear = new Uint8Array(ns);
  for (let s = ns - 1; s >= 0; s--) {
    const d = at % nd;
    const h = (at - d) / nd;
    line[2 * s] = h;
    line[2 * s + 1] = d;
    clear[s] = cost[s * slice + at] <= k.clearAt ? 1 : 0;
    const move = from[s * slice + at];
    at = d - ((move % span) - SLOPE) + nd * (h - (Math.floor(move / span) - SLOPE));
  }
  // 4. The mental foramen: beside the line, a place where nothing as hard as bone lies between
  // the canal and the cheek side of the jaw. The run of steps with the tallest such gap is it.
  let foramen: [number, number] | null = null;
  const tall = new Int16Array(ns);
  const where = new Int16Array(ns);
  for (let s = 0; s < ns; s++) {
    const mm = k.from + s * k.step;
    if (mm < FORAMEN[0] || mm > FORAMEN[1]) continue;
    const h0 = line[2 * s];
    const d0 = line[2 * s + 1];
    let n = 0;
    let sum = 0;
    for (let dh = -10; dh <= 10; dh++) {
      const h = h0 + dh;
      if (h < 0 || h >= nh) continue;
      let open = true;
      let reached = false;
      for (let d = d0; d >= 0 && d < nd; d += k.cheek) {
        const l = d + nd * (h + nh * s);
        if (k.plain[l] >= k.bone) {
          open = false;
          break;
        }
        // It has to come out of the jaw, not stay in its marrow.
        if (cost[l] === 3) reached = true;
      }
      if (open && reached) {
        n++;
        sum += h;
      }
    }
    tall[s] = n;
    where[s] = n ? Math.round(sum / n) : 0;
  }
  let best = 0;
  for (let s = 0; s < ns; ) {
    if (tall[s] < 3) {
      s++;
      continue;
    }
    let e = s;
    let size = 0;
    while (e < ns && tall[e] >= 3) size += tall[e++];
    if (e - s >= 4 && e - s <= 34 && size > best) {
      best = size;
      const mid = (s + e - 1) >> 1;
      foramen = [mid, where[mid]];
    }
    s = e;
  }
  return { side, line, clear, foramen, ms: Math.round(performance.now() - started) };
}

self.onmessage = (e: MessageEvent<NerveBlock | NerveRetrace>) => {
  const started = performance.now();
  const m = e.data;
  if (m.type === 'block') kept.set(m.side, prepare(m));
  const k = kept.get(m.side);
  if (!k) return;
  const answer = trace(k, m.anchors, m.side, started);
  (self as unknown as Worker).postMessage(answer, [answer.line.buffer, answer.clear.buffer]);
};
