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
  /** How far over the occlusal plane the first sample upwards is (mm; negative is under it). */
  floor: number;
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
  /** The steps the canal runs between: from the mental foramen to the lingula. */
  first: number;
  last: number;
  ms: number;
}

/** The line may move this many samples up or down, and across, from one step to the next; each sample moved costs this. */
const SLOPE = 2;
const DRIFT = 1;
const BEND = 0.12;
/** The walls of the canal are looked for this far (mm) from its middle. */
const WALL = [1.2, 1.6, 2.0, 2.4];
/**
 * Where the canal runs, from sixteen canals marked by the user on eight public scans. It is
 * 53 mm long (sd 4). Its lingula lies LINGULA mm behind where the ramus begins (bone of the lower
 * jaw 12 mm over the occlusal plane), and its foramen CANAL mm in front of that. ABOVE is its
 * height over the lower border of the jaw (mm) at each tenth of the way from foramen to lingula;
 * the marks kept within about 2 to 4 mm of that. The line is looked for within BAND of it.
 */
const LINGULA = 17;
const CANAL = 53;
const ABOVE = [14.3, 11.1, 11.0, 11.0, 11.0, 11.4, 12.5, 14.8, 18.8, 24.0, 29.7];
const BAND = 4.5;
/** The foramen is looked for this far (mm) either way from where the canal should begin: a hollow in the cheek side of the jaw at least this deep (mm). */
const FORAMEN_NEAR = 9;
const HOLLOW = 1.2;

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
  /** The steps the canal runs between, and the height it is expected at for each step. */
  first: number;
  last: number;
  expect: Float32Array;
  /** The mental foramen, if a hollow was found for it: its step and height. */
  foramen: [number, number] | null;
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
  // Where the canal should be. The lower border of the jaw at each step; where the ramus begins;
  // from that, the stretch from foramen to lingula, and the height to expect along it.
  const border = new Float32Array(ns).fill(-1);
  for (let sI = 0; sI < ns; sI++) {
    for (let h = 0; h < nh && border[sI] < 0; h++) {
      for (let d = 0; d < nd; d += 3) {
        if (jaw[d + nd * (h + nh * sI)]) {
          border[sI] = h;
          break;
        }
      }
    }
  }
  const over = Math.min(nh - 1, Math.max(0, Math.round((12 - b.floor) / step)));
  // (Bone that high for a few millimetres on end, so that a tall tooth is not taken for it.)
  let ramus = -1;
  let run = 0;
  const enough = Math.round(5 / step);
  for (let sI = Math.round((30 - b.from) / step); sI < ns && ramus < 0; sI++) {
    let bone = false;
    for (let d = 0; d < nd && !bone; d += 3) bone = jaw[d + nd * (over + nh * sI)] === 1 && jaw[d + nd * (Math.min(nh - 1, over + Math.round(5 / step)) + nh * sI)] === 1;
    run = bone ? run + 1 : 0;
    if (run >= enough) ramus = sI - enough + 1;
  }
  if (ramus < 0) ramus = Math.round((65 - b.from) / step);
  let last = Math.min(ns - 1, ramus + Math.round(LINGULA / step));
  let first = Math.max(0, last - Math.round(CANAL / step));
  const plain = across(values, 0.4);

  // The mental foramen, the obvious place to start from: near where the canal should begin, a
  // hollow in the cheek side of the jaw. The surface is where bone is first met coming in from the
  // cheek; a hollow is where that lies deeper than the surface round about.
  let foramen: [number, number] | null = null;
  {
    const near = Math.round(FORAMEN_NEAR / step);
    const s0 = Math.max(0, first - near);
    const s1 = Math.min(ns - 1, first + near);
    const begin = border[first] >= 0 ? border[first] + ABOVE[0] / step : nh / 2;
    const h0 = Math.max(0, Math.round(begin - 7 / step));
    const h1 = Math.min(nh - 1, Math.round(begin + 7 / step));
    const ws = s1 - s0 + 1;
    const wh = h1 - h0 + 1;
    const depth = new Float32Array(ws * wh);
    for (let sI = s0; sI <= s1; sI++) {
      for (let h = h0; h <= h1; h++) {
        let found = nd;
        for (let e = 0; e < nd; e++) {
          const d = b.cheek > 0 ? nd - 1 - e : e;
          if (plain[d + nd * (h + nh * sI)] >= bone) {
            found = e;
            break;
          }
        }
        depth[sI - s0 + ws * (h - h0)] = found;
      }
    }
    const half = Math.round(2.4 / step);
    let deepest = HOLLOW / step;
    const ring: number[] = [];
    for (let y = half; y < wh - half; y++) {
      for (let x = half; x < ws - half; x++) {
        // The surface round about: the middle value on a ring a few millimetres out.
        ring.length = 0;
        for (let e = -half; e <= half; e += 2) ring.push(depth[x + e + ws * (y - half)], depth[x + e + ws * (y + half)], depth[x - half + ws * (y + e)], depth[x + half + ws * (y + e)]);
        ring.sort((p, q) => p - q);
        const around = ring[ring.length >> 1];
        // The hollow itself: the least of this place and its neighbours, so one stray sample is not one.
        const here = Math.min(depth[x + ws * y], depth[x + 1 + ws * y], depth[x - 1 + ws * y], depth[x + ws * (y + 1)], depth[x + ws * (y - 1)]);
        if (around < nd && here - around > deepest) {
          deepest = here - around;
          foramen = [s0 + x, h0 + y];
        }
      }
    }
    if (foramen) {
      // The canal begins there, and keeps its length.
      first = foramen[0];
      last = Math.min(ns - 1, Math.max(last, first + Math.round((CANAL - 8) / step)));
    }
  }
  const expect = new Float32Array(ns).fill(-1);
  for (let sI = first; sI <= last; sI++) {
    if (border[sI] < 0) continue;
    const t = ((sI - first) / Math.max(1, last - first)) * (ABOVE.length - 1);
    const t0 = Math.min(ABOVE.length - 2, Math.floor(t));
    expect[sI] = border[sI] + (ABOVE[t0] * (1 - (t - t0)) + ABOVE[t0 + 1] * (t - t0)) / step;
  }
  if (foramen) {
    // From the foramen's own height the line eases over to the usual height within the first centimetre.
    const ease = Math.round(10 / step);
    const lift = foramen[1] - (expect[first] >= 0 ? expect[first] : foramen[1]);
    for (let e = 0; e <= ease && first + e <= last; e++) if (expect[first + e] >= 0) expect[first + e] += lift * (1 - e / ease);
  }
  const band = BAND / step;
  const cost = tube;
  for (let sI = 0; sI < ns; sI++) {
    for (let h = 0; h < nh; h++) {
      const off = expect[sI] >= 0 ? (h - expect[sI]) / band : 0;
      // Near where it should be, a place counts in full; further off, less and less; beyond twice the band, not at all.
      const away = expect[sI] < 0 ? 0 : Math.abs(off) > 2 ? 4 : 0.5 * off * off;
      for (let d = 0; d < nd; d++) {
        const l = d + nd * (h + nh * sI);
        cost[l] = (inside[l] ? -tube[l] / unit : 1.5) + away;
      }
    }
  }
  return { ns, nh, nd, cost, clearAt, plain, bone, step, from: b.from, cheek: b.cheek, first, last, expect, foramen };
}

function trace(k: Kept, anchors: number[], side: number, started: number): NerveTrace {
  const { ns, nh, nd, cost } = k;
  const slice = nh * nd;
  // Clicked points: at their step along the jaw, the line may only pass through them. A point in
  // front of the foramen or behind the lingula moves that end of the canal out to it.
  const pinned = new Map<number, [number, number]>();
  let first = k.first;
  let last = k.last;
  for (let q = 0; q + 2 < anchors.length; q += 3) {
    const at = Math.min(ns - 1, Math.max(0, Math.round(anchors[q])));
    pinned.set(at, [anchors[q + 1], anchors[q + 2]]);
    if (at < first) first = at;
    if (at > last) last = at;
  }
  // The foramen pins the height the line starts at, unless the user has marked a point near there.
  let startAt = -1;
  if (k.foramen && first === k.foramen[0]) startAt = k.foramen[1];
  const n = last - first + 1;
  const total = new Float32Array(n * slice);
  const from = new Int8Array(n * slice);
  const own = (s: number, l: number) => {
    const d = l % nd;
    const h = (l - d) / nd;
    const pin = pinned.get(s);
    if (pin) return Math.abs(h - pin[0]) <= 1 && Math.abs(d - pin[1]) <= 1 ? -50 : 1e6;
    if (s === first && startAt >= 0) return Math.abs(h - startAt) <= 2 ? cost[s * slice + l] - 5 : 1e3;
    return cost[s * slice + l];
  };
  for (let l = 0; l < slice; l++) total[l] = own(first, l);
  const span = 2 * SLOPE + 1;
  for (let e = 1; e < n; e++) {
    const s = first + e;
    const before = (e - 1) * slice;
    const here = e * slice;
    for (let h = 0; h < nh; h++) {
      for (let d = 0; d < nd; d++) {
        let best = 1e30;
        let move = 0;
        for (let dh = -SLOPE; dh <= SLOPE; dh++) {
          const hh = h - dh;
          if (hh < 0 || hh >= nh) continue;
          for (let dd = -DRIFT; dd <= DRIFT; dd++) {
            const c = d - dd;
            if (c < 0 || c >= nd) continue;
            const value = total[before + c + nd * hh] + BEND * (Math.abs(dh) + Math.abs(dd));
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
    if (total[(n - 1) * slice + l] < least) {
      least = total[(n - 1) * slice + l];
      at = l;
    }
  }
  const line = new Int16Array(2 * ns);
  const clear = new Uint8Array(ns);
  for (let e = n - 1; e >= 0; e--) {
    const s = first + e;
    const d = at % nd;
    const h = (at - d) / nd;
    line[2 * s] = h;
    line[2 * s + 1] = d;
    // A clear canal: tube-like in its own right, not merely where it was expected.
    const away = k.expect[s] >= 0 ? 0.5 * ((h - k.expect[s]) / (BAND / k.step)) ** 2 : 0;
    clear[s] = cost[s * slice + at] - away <= k.clearAt ? 1 : 0;
    const move = from[e * slice + at];
    at = d - ((move % span) - SLOPE) + nd * (h - (Math.floor(move / span) - SLOPE));
  }
  // Outside the canal the line just carries on level, and is not shown.
  for (let s = first - 1; s >= 0; s--) {
    line[2 * s] = line[2 * (s + 1)];
    line[2 * s + 1] = line[2 * (s + 1) + 1];
  }
  for (let s = last + 1; s < ns; s++) {
    line[2 * s] = line[2 * (s - 1)];
    line[2 * s + 1] = line[2 * (s - 1) + 1];
  }
  return { side, line, clear, foramen: k.foramen, first, last, ms: Math.round(performance.now() - started) };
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
