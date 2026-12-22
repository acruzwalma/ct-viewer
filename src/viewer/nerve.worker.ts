// Traces the mandibular (nerve) canal through one side of the lower jaw. The page hands over the
// jaw of that side straightened along its curve, at the scan's full detail: a block of samples
// along the jaw (s), up (h) and across (d).
//
// What a canal looks like was learned from cone-beam scans in which clinicians marked the canal
// in three dimensions (the ToothFairy2 set, University of Modena and Reggio Emilia, CC BY-SA 4.0).
// Four small networks, kept in nerve.nets.ts, look at the block:
//
//   1. Where to look: on the block at 2.4 mm, which cells could hold canal at all.
//   2. The canal: on the block at 0.6 mm, in those cells only, how much each place looks like
//      canal. It sees the place closely (a few millimetres) and widely (the jaw around it).
//   3. The mental foramen: the same two views, for the canal's front tip where it reaches the
//      cheek side of the jaw near the premolars.
//   4. The lingula: the same again for the canal's back tip, where it enters the ramus (or where
//      the scan stops).
//
// Then the cheapest unbroken line through the second network's answer, one place for each step
// along the jaw and never moving far from one step to the next, started at the foramen and ended
// at the lingula (or, where either was not found, for as long as the second network keeps seeing
// canal under it), passing through every point the user has clicked.
//
// It stays alive after the first trace, so a click is answered by the line-finding alone.

import { NERVE_NETS } from './nerve.nets';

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
  /** True when the user is drawing this canal themselves: the line then runs through their points alone, however far apart. */
  own?: boolean;
  /**
   * The user's points, four numbers each: s, h, d and what the point is (0 a point on the canal,
   * 1 its front end, 2 its back end). A d under 0 means the depth across the jaw was not given
   * (a point put on the panoramic): the line takes the best depth there itself.
   */
  anchors: number[];
}

export interface NerveTrace {
  side: number;
  /** For each step along the jaw: h and d of the line. */
  line: Int16Array;
  /** For each step: 1 where the line lies on what looks like canal. */
  clear: Uint8Array;
  /** The step at which the canal leaves the bone (the mental foramen) and the height there, or null when none was found. */
  foramen: [number, number] | null;
  /** The steps the canal runs between: from the mental foramen to the lingula. */
  first: number;
  last: number;
  ms: number;
}

/** The line may move this many cells up or down, and across, from one of its steps to the next. */
const RISE = 4;
const DRIFT = 2;
/** A place that does not look like canal costs at most this. */
const WORST = 6;
/** Each cell the line is off a point of the user's, at that point's step, costs this. */
const PIN = 30;
/** Between two of the user's points no further apart than this (mm) the line is a smooth curve from one to the other, and the networks have no say. */
const STRAIGHT_MM = 15;
/** A lingula is believed only this far (mm) or more behind the line's start. */
const SHORTEST_MM = 20;

interface Net {
  hidden: number;
  /** For each hidden unit, its weights over the close view (absent in the first network) and the wide view. */
  close: Float32Array | null;
  wide: Float32Array;
  b1: Float32Array;
  /** A second layer, in some networks: for each of its units, its weights over the hidden units. */
  second: number;
  mid: Float32Array | null;
  bm: Float32Array | null;
  w2: Float32Array;
  b2: number;
}

interface Nets {
  /** Sizes of the close and the wide view (along, up, across), and how many 0.6 mm cells make a wide one. */
  kf: [number, number, number];
  kc: [number, number, number];
  co: number;
  look: Net;
  canal: Net;
  foramen: Net;
  lingula: Net;
  /** The first network passes a cell above this; the canal is worked out at every `stride`th step. */
  pass: number;
  stride: number;
  bend: number;
  /** The line counts as on the canal above this; a foramen and a lingula are believed above theirs. */
  sure: number;
  sureForamen: number;
  sureLingula: number;
  /** A stretch of line is a canal when its steps' votes add up to more than this. */
  least: number;
  /** The two tips are looked for only where the canal network answers above this. */
  near: number;
}

let nets: Nets | null = null;

function read(): Nets {
  const bin = atob(NERVE_NETS);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const f = new Float32Array(bytes.buffer);
  const kf: [number, number, number] = [f[1], f[2], f[3]];
  const kc: [number, number, number] = [f[4], f[5], f[6]];
  const nf = kf[0] * kf[1] * kf[2];
  const nc = kc[0] * kc[1] * kc[2];
  let at = 24;
  const take = (n: number) => f.subarray(at, (at += n));
  const net = (hidden: number, second: number, close: boolean): Net => ({
    hidden,
    close: close ? take(hidden * nf) : null,
    wide: take(hidden * nc),
    b1: take(hidden),
    second,
    mid: second ? take(second * hidden) : null,
    bm: second ? take(second) : null,
    w2: take(second || hidden),
    b2: take(1)[0],
  });
  const look = net(f[8], f[12], false);
  const canal = net(f[9], f[13], true);
  const foramen = net(f[10], f[14], true);
  const lingula = net(f[11], f[15], true);
  return { kf, kc, co: f[7], look, canal, foramen, lingula, pass: f[16], stride: f[17], bend: f[18], sure: f[19], sureForamen: f[20], sureLingula: f[21], least: f[22], near: f[23] };
}

/** A network's answer from its hidden units' sums. */
function finish(net: Net, sums: Float32Array): number {
  let out = net.b2;
  if (net.mid) {
    for (let j = 0; j < net.second; j++) {
      let acc = net.bm![j];
      const base = j * net.hidden;
      for (let k = 0; k < net.hidden; k++) if (sums[k] > 0) acc += net.mid[base + k] * sums[k];
      if (acc > 0) out += net.w2[j] * acc;
    }
  } else {
    for (let k = 0; k < net.hidden; k++) if (sums[k] > 0) out += net.w2[k] * sums[k];
  }
  return out;
}

interface Kept {
  ns: number;
  nh: number;
  nd: number;
  cheek: number;
  /** The block at 0.6 mm: its size, and how many of its steps the line has (every `stride`th). */
  ms: number;
  mh: number;
  md: number;
  steps: number;
  /** For each of the line's steps and each place: how much it looks like canal (the network's answer), and what passing through it costs. */
  score: Float32Array;
  cost: Float32Array;
  /** The mental foramen and the lingula, if found: the step (of the line's), and the place there. */
  foramen: [number, number, number] | null;
  lingula: [number, number, number] | null;
}

const kept = new Map<number, Kept>();
/** How many steps each side's block has, for answering about a side nothing could be made of. */
const sizes = new Map<number, number>();

function prepare(b: NerveBlock): Kept | null {
  const n = (nets ??= read());
  const { ns, nh, nd, values, jaw, cheek } = b;
  // A common scale for the values: from the jaw's own bone, a quarter of the way up and near the top.
  let count = 0;
  for (let l = 0; l < jaw.length; l++) count += jaw[l];
  // (Where the lower jaw was not made out, any bone in the block has to do.)
  let of: (l: number) => boolean = (l) => jaw[l] === 1;
  if (count < 14000) {
    count = 0;
    for (let l = 0; l < values.length; l++) if (values[l] >= b.bone) count++;
    if (count < 14000) return null;
    of = (l) => values[l] >= b.bone;
  }
  const sample = new Float32Array(Math.ceil(count / 7));
  for (let l = 0, c = 0, q = 0; l < values.length; l++) {
    if (!of(l)) continue;
    if (c++ % 7 === 0) sample[q++] = values[l];
  }
  sample.sort();
  const level = (p: number) => {
    const x = (sample.length - 1) * p;
    const i = Math.floor(x);
    return sample[i] + (sample[Math.min(sample.length - 1, i + 1)] - sample[i]) * (x - i);
  };
  const lo = level(0.25);
  const scale = 1 / Math.max(1, level(0.95) - lo);

  // The block at 0.6 mm, with the cheek side always last.
  const ms = ns >> 1;
  const mh = nh >> 1;
  const md = nd >> 1;
  const x = new Float32Array(ms * mh * md);
  for (let s = 0; s < ms; s++) {
    for (let h = 0; h < mh; h++) {
      for (let d = 0; d < md; d++) {
        const d0 = cheek > 0 ? 2 * d : nd - 2 - 2 * d;
        let sum = 0;
        for (let e = 0; e < 2; e++) {
          const row = d0 + nd * (2 * h + nh * (2 * s + e));
          sum += values[row] + values[row + 1] + values[row + nd] + values[row + nd + 1];
        }
        x[d + md * (h + mh * s)] = Math.min(3, Math.max(-3, (sum / 8 - lo) * scale));
      }
    }
  }
  // And at 2.4 mm.
  const co = n.co;
  const cs = Math.ceil(ms / co);
  const ch = Math.ceil(mh / co);
  const cd = Math.ceil(md / co);
  const wide = new Float32Array(cs * ch * cd);
  for (let s = 0; s < cs; s++) {
    for (let h = 0; h < ch; h++) {
      for (let d = 0; d < cd; d++) {
        let sum = 0;
        for (let a = 0; a < co; a++) {
          const ss = Math.min(ms - 1, s * co + a);
          for (let c = 0; c < co; c++) {
            const hh = Math.min(mh - 1, h * co + c);
            for (let e = 0; e < co; e++) sum += x[Math.min(md - 1, d * co + e) + md * (hh + mh * ss)];
          }
        }
        wide[d + cd * (h + ch * s)] = sum / (co * co * co);
      }
    }
  }

  // The wide view at every cell: which cells to look in, and the wide half of the other two networks' sums.
  const [ks, kh, kd] = n.kc;
  const nc = ks * kh * kd;
  const view = new Float32Array(nc);
  const cells = cs * ch * cd;
  const pass = new Uint8Array(cells);
  const wideCanal = new Float32Array(cells * n.canal.hidden);
  const wideForamen = new Float32Array(cells * n.foramen.hidden);
  const wideLingula = new Float32Array(cells * n.lingula.hidden);
  const sums = (net: Net, weights: Float32Array, size: number, out: Float32Array, at: number) => {
    for (let k = 0; k < net.hidden; k++) {
      let acc = 0;
      const base = k * size;
      for (let i = 0; i < size; i++) acc += weights[base + i] * view[i];
      out[at + k] = acc;
    }
  };
  const lookSums = new Float32Array(n.look.hidden);
  for (let s = 0; s < cs; s++) {
    for (let h = 0; h < ch; h++) {
      for (let d = 0; d < cd; d++) {
        let i = 0;
        for (let a = 0; a < ks; a++) {
          const ss = Math.min(cs - 1, Math.max(0, s + a - (ks >> 1)));
          for (let c = 0; c < kh; c++) {
            const hh = Math.min(ch - 1, Math.max(0, h + c - (kh >> 1)));
            for (let e = 0; e < kd; e++) view[i++] = wide[Math.min(cd - 1, Math.max(0, d + e - (kd >> 1))) + cd * (hh + ch * ss)];
          }
        }
        const cell = d + cd * (h + ch * s);
        sums(n.look, n.look.wide, nc, lookSums, 0);
        for (let k = 0; k < n.look.hidden; k++) lookSums[k] += n.look.b1[k];
        if (finish(n.look, lookSums) > n.pass) {
          pass[cell] = 1;
          sums(n.canal, n.canal.wide, nc, wideCanal, cell * n.canal.hidden);
          sums(n.foramen, n.foramen.wide, nc, wideForamen, cell * n.foramen.hidden);
          sums(n.lingula, n.lingula.wide, nc, wideLingula, cell * n.lingula.hidden);
        }
      }
    }
  }

  // The close view, at every `stride`th step, in the cells that passed.
  const [fs, fh, fd] = n.kf;
  const nf = fs * fh * fd;
  const close = new Float32Array(nf);
  const stride = n.stride;
  const steps = Math.ceil(ms / stride);
  const slice = mh * md;
  const score = new Float32Array(steps * slice).fill(-20);
  const tip = new Float32Array(steps * slice).fill(-20);
  const back = new Float32Array(steps * slice).fill(-20);
  const units = new Float32Array(Math.max(n.canal.hidden, n.foramen.hidden, n.lingula.hidden));
  const answer = (net: Net, wideSums: Float32Array, cell: number): number => {
    const w = net.close!;
    for (let k = 0; k < net.hidden; k++) {
      let acc = net.b1[k] + wideSums[cell * net.hidden + k];
      const base = k * nf;
      for (let i = 0; i < nf; i++) acc += w[base + i] * close[i];
      units[k] = acc;
    }
    return finish(net, units);
  };
  for (let e = 0; e < steps; e++) {
    const s = e * stride;
    const cellS = Math.floor(s / co);
    for (let h = 0; h < mh; h++) {
      const cellH = Math.floor(h / co);
      for (let d = 0; d < md; d++) {
        const cell = Math.floor(d / co) + cd * (cellH + ch * cellS);
        if (!pass[cell]) continue;
        let i = 0;
        for (let a = 0; a < fs; a++) {
          const ss = Math.min(ms - 1, Math.max(0, s + a - (fs >> 1)));
          for (let c = 0; c < fh; c++) {
            const row = md * (Math.min(mh - 1, Math.max(0, h + c - (fh >> 1))) + mh * ss);
            for (let g = 0; g < fd; g++) close[i++] = x[Math.min(md - 1, Math.max(0, d + g - (fd >> 1))) + row];
          }
        }
        const l = d + md * h + slice * e;
        score[l] = answer(n.canal, wideCanal, cell);
        if (score[l] > n.near) {
          tip[l] = answer(n.foramen, wideForamen, cell);
          back[l] = answer(n.lingula, wideLingula, cell);
        }
      }
    }
  }
  const cost = new Float32Array(score.length);
  for (let l = 0; l < cost.length; l++) cost[l] = Math.min(WORST, Math.log1p(Math.exp(-Math.min(20, Math.max(-20, score[l])))));

  // The mental foramen and the lingula: the best place of each one's network, averaged over its neighbours.
  const bestOf = (of: Float32Array, above: number): [number, number, number] | null => {
    let best = -1e30;
    let where: [number, number, number] | null = null;
    for (let e = 0; e < steps; e++) {
      for (let h = 0; h < mh; h++) {
        for (let d = 0; d < md; d++) {
          if (of[d + md * h + slice * e] <= -20) continue;
          let sum = 0;
          for (let a = -1; a <= 1; a++) {
            const ee = Math.min(steps - 1, Math.max(0, e + a));
            for (let c = -1; c <= 1; c++) {
              const row = md * Math.min(mh - 1, Math.max(0, h + c)) + slice * ee;
              for (let g = -1; g <= 1; g++) sum += of[Math.min(md - 1, Math.max(0, d + g)) + row];
            }
          }
          if (sum / 27 > best) {
            best = sum / 27;
            where = [e, h, d];
          }
        }
      }
    }
    return best > above ? where : null;
  };
  return { ns, nh, nd, cheek, ms, mh, md, steps, score, cost, foramen: bestOf(tip, n.sureForamen), lingula: bestOf(back, n.sureLingula) };
}

function trace(k: Kept, anchors: number[], side: number, started: number, byHand: boolean): NerveTrace {
  const n = nets!;
  const { ns, nd, mh, md, steps, cost, score } = k;
  const slice = mh * md;
  const stride = n.stride;
  // The user's points, as the line's step and the cell there. The line may only pass through them;
  // where a point gives no depth, at its height at any depth.
  const pins = new Map<number, { h: number; d: number; s: number; rawH: number; rawD: number }>();
  let firstPin = 1e9;
  let lastPin = -1;
  let front = -1;
  let back = -1;
  for (let q = 0; q + 3 < anchors.length; q += 4) {
    const e = Math.min(steps - 1, Math.max(0, Math.round((anchors[q] - 0.5) / 2 / stride)));
    const h = (anchors[q + 1] - 0.5) / 2;
    const free = anchors[q + 2] < 0;
    const d = ((k.cheek > 0 ? anchors[q + 2] : nd - 1 - anchors[q + 2]) - 0.5) / 2;
    pins.set(e, { h: Math.min(mh - 1, Math.max(0, Math.round(h))), d: free ? -1 : Math.min(md - 1, Math.max(0, Math.round(d))), s: anchors[q], rawH: anchors[q + 1], rawD: anchors[q + 2] });
    firstPin = Math.min(firstPin, e);
    lastPin = Math.max(lastPin, e);
    if (anchors[q + 3] === 1) front = front < 0 ? e : Math.min(front, e);
    if (anchors[q + 3] === 2) back = Math.max(back, e);
  }
  if (back >= 0 && back <= Math.max(front, 0)) back = -1;
  // The line starts where the user put its front end; else at the foramen, or at a point they have put in front of it; else at the front of the block.
  const foramen = front < 0 && k.foramen && firstPin >= k.foramen[0] ? k.foramen : null;
  const e0 = front >= 0 ? front : foramen ? foramen[0] : k.foramen ? firstPin : 0;
  // And it stops where they put its back end.
  const len = (back >= 0 ? back + 1 : steps) - e0;
  const own = (e: number, h: number, d: number): number => {
    const pin = pins.get(e);
    if (pin) {
      // At the user's point, or as near to it as the line can get: never refused, only dearer the further off.
      const offH = Math.max(0, Math.abs(h - pin.h) - 1);
      if (pin.d < 0) return cost[d + md * h + slice * e] - 50 + PIN * offH;
      return -50 + PIN * (offH + Math.max(0, Math.abs(d - pin.d) - 1));
    }
    if (e === e0 && foramen) return cost[d + md * h + slice * e] + (Math.abs(h - foramen[1]) <= 3 && Math.abs(d - foramen[2]) <= 3 ? 0 : 50);
    return cost[d + md * h + slice * e];
  };
  let total = new Float32Array(slice);
  let next = new Float32Array(slice);
  const from = new Int8Array(len * slice);
  for (let h = 0; h < mh; h++) for (let d = 0; d < md; d++) total[d + md * h] = own(e0, h, d);
  const bend = n.bend * stride;
  const span = 2 * DRIFT + 1;
  for (let q = 1; q < len; q++) {
    for (let h = 0; h < mh; h++) {
      for (let d = 0; d < md; d++) {
        let least = 1e30;
        let move = 0;
        for (let dh = -RISE; dh <= RISE; dh++) {
          const hh = h - dh;
          if (hh < 0 || hh >= mh) continue;
          for (let dd = -DRIFT; dd <= DRIFT; dd++) {
            const c = d - dd;
            if (c < 0 || c >= md) continue;
            const value = total[c + md * hh] + bend * (Math.abs(dh) + Math.abs(dd));
            if (value < least) {
              least = value;
              move = (dh + RISE) * span + dd + DRIFT;
            }
          }
        }
        next[d + md * h] = least + own(e0 + q, h, d);
        from[q * slice + d + md * h] = move;
      }
    }
    const swap = total;
    total = next;
    next = swap;
  }
  let at = 0;
  for (let l = 1; l < slice; l++) if (total[l] < total[at]) at = l;
  const pathH = new Float32Array(len);
  const pathD = new Float32Array(len);
  const on = new Float32Array(len);
  for (let q = len - 1; q >= 0; q--) {
    const d = at % md;
    const h = (at - d) / md;
    pathH[q] = h;
    pathD[q] = d;
    on[q] = score[at + slice * (e0 + q)];
    const move = from[q * slice + at];
    at = d - ((move % span) - DRIFT) + md * (h - (Math.floor(move / span) - RISE));
  }
  // How sure the line is of itself at each step: the middle value of the network's answer over a short stretch.
  const reach = Math.max(1, Math.floor(Math.max(3, Math.floor(9 / stride)) / 2));
  const sure = new Float32Array(len);
  const window: number[] = [];
  for (let q = 0; q < len; q++) {
    window.length = 0;
    for (let a = -reach; a <= reach; a++) window.push(on[Math.min(len - 1, Math.max(0, q + a))]);
    window.sort((p, r) => p - r);
    sure[q] = window[window.length >> 1];
  }
  // Where it ends. Each step of the line votes for canal or against, by how sure the network is there (within
  // limits); the line runs for as long as the votes keep adding up: from the foramen where there is one, else
  // over the stretch whose votes add up to most.
  let first = 0;
  let last = -1;
  const vote = (q: number) => Math.min(3, Math.max(-3, on[q])) - n.sure;
  if (foramen || front >= 0) {
    let sum = 0;
    let most = front >= 0 ? -1e30 : n.least;
    for (let q = 0; q < len; q++) {
      sum += vote(q);
      if (sum > most) {
        most = sum;
        last = q;
      }
    }
  }
  if (last < 0) {
    let most = n.least;
    let run = 0;
    let a = 0;
    for (let q = 0; q < len; q++) {
      if (run <= 0) {
        run = 0;
        a = q;
      }
      run += vote(q);
      if (run > most) {
        most = run;
        first = a;
        last = q;
      }
    }
  }
  // The lingula, where one was found well behind the start, is where the line ends.
  if (last >= 0 && back < 0 && k.lingula && k.lingula[0] - (e0 + first) >= SHORTEST_MM / 0.6 / stride) last = k.lingula[0] - e0;
  // The user's own ends come before all of that.
  if (front >= 0) first = 0;
  if (back >= 0) last = len - 1;
  if (lastPin >= 0) {
    first = last < 0 ? firstPin - e0 : Math.min(first, firstPin - e0);
    last = Math.max(last, lastPin - e0);
  }
  first = Math.max(0, first);
  last = Math.min(len - 1, last);

  // Back to the block's own steps: smoothed a little, then laid between the line's steps.
  const smooth = (p: Float32Array) => {
    const out = new Float32Array(len);
    for (let q = 0; q < len; q++) out[q] = (p[Math.max(0, q - 1)] + p[q] + p[Math.min(len - 1, q + 1)]) / 3;
    return out;
  };
  const sh = smooth(pathH);
  const sd = smooth(pathD);
  const line = new Int16Array(2 * ns);
  const clear = new Uint8Array(ns);
  const exact = new Float32Array(2 * ns);
  for (let s = 0; s < ns; s++) {
    // This step of the block, as a place along the line (which may lie between two of its steps).
    const t = Math.min(len - 1, Math.max(0, (s - 0.5) / 2 / stride - e0));
    const q = Math.min(len - 2 < 0 ? 0 : len - 2, Math.floor(t));
    const f = len > 1 ? t - q : 0;
    const r = Math.min(len - 1, q + 1);
    const h = 2 * (sh[q] * (1 - f) + sh[r] * f) + 0.5;
    const d = 2 * (sd[q] * (1 - f) + sd[r] * f) + 0.5;
    exact[2 * s] = h;
    exact[2 * s + 1] = k.cheek > 0 ? d : nd - 1 - d;
    clear[s] = sure[q] * (1 - f) + sure[r] * f > n.sure ? 1 : 0;
  }
  // Through each clicked point exactly, easing back to the line over 3 mm either way.
  for (const pin of pins.values()) {
    const s0 = Math.min(ns - 1, Math.max(0, Math.round(pin.s)));
    const offH = pin.rawH - exact[2 * s0];
    const offD = pin.rawD < 0 ? 0 : pin.rawD - exact[2 * s0 + 1];
    for (let s = Math.max(0, s0 - 10); s <= Math.min(ns - 1, s0 + 10); s++) {
      const w = 1 - Math.abs(s - s0) / 10;
      exact[2 * s] += offH * w;
      exact[2 * s + 1] += offD * w;
    }
  }
  // Between two of the user's points that lie close together the line is theirs, not the networks':
  // a smooth curve from the one to the other, leaning the way its neighbours on either side do.
  // (Where the networks are wrong for a long way, as about a lesion, a canal is put down by a row
  // of points; nothing must pull it off them.)
  const mine = [...pins.values()].map((pin) => Math.min(ns - 1, Math.max(0, Math.round(pin.s)))).sort((p, q) => p - q);
  const lo = Math.max(0, Math.min(ns - 1, Math.round((e0 + first) * stride * 2 + 0.5)));
  const hi = Math.max(0, Math.min(ns - 1, Math.round((e0 + Math.max(first, last)) * stride * 2 + 0.5)));
  const fixed = Float32Array.from(exact);
  for (let i = 1; i < mine.length; i++) {
    const a = mine[i - 1];
    const b = mine[i];
    if (b - a < 2 || (!byHand && (b - a) * 0.3 > STRAIGHT_MM)) continue;
    // The neighbours: the user's next point either way, or the line itself as far off again.
    const before = i >= 2 ? mine[i - 2] : Math.max(lo, a - (b - a));
    const after = i + 1 < mine.length ? mine[i + 1] : Math.min(hi, b + (b - a));
    for (const c of [0, 1]) {
      const ya = fixed[2 * a + c];
      const yb = fixed[2 * b + c];
      const ta = before < a ? (yb - fixed[2 * before + c]) / (b - before) : (yb - ya) / (b - a);
      const tb = after > b ? (fixed[2 * after + c] - ya) / (after - a) : (yb - ya) / (b - a);
      for (let s = a + 1; s < b; s++) {
        const f = (s - a) / (b - a);
        const f2 = f * f;
        const f3 = f2 * f;
        exact[2 * s + c] = (2 * f3 - 3 * f2 + 1) * ya + (f3 - 2 * f2 + f) * (b - a) * ta + (-2 * f3 + 3 * f2) * yb + (f3 - f2) * (b - a) * tb;
      }
    }
  }
  for (let s = 0; s < ns; s++) {
    line[2 * s] = Math.min(k.nh - 1, Math.max(0, Math.round(exact[2 * s])));
    line[2 * s + 1] = Math.min(nd - 1, Math.max(0, Math.round(exact[2 * s + 1])));
  }
  const toStep = (q: number) => Math.min(ns - 1, Math.max(0, Math.round((e0 + q) * stride * 2 + 0.5)));
  const found: [number, number] | null = foramen ? [toStep(0), line[2 * toStep(0)]] : null;
  return { side, line, clear, foramen: found, first: last < 0 ? 0 : toStep(first), last: last < 0 ? 0 : toStep(last), ms: Math.round(performance.now() - started) };
}

self.onmessage = (e: MessageEvent<NerveBlock | NerveRetrace>) => {
  const started = performance.now();
  const m = e.data;
  if (m.type === 'block') {
    sizes.set(m.side, m.ns);
    const k = prepare(m);
    if (k) kept.set(m.side, k);
    else kept.delete(m.side);
  }
  const k = kept.get(m.side);
  if (!k) {
    // Too little bone in this block to judge by: no canal, whatever is asked.
    const ns = sizes.get(m.side) ?? 0;
    const none: NerveTrace = { side: m.side, line: new Int16Array(2 * ns), clear: new Uint8Array(ns), foramen: null, first: 0, last: 0, ms: Math.round(performance.now() - started) };
    (self as unknown as Worker).postMessage(none, [none.line.buffer, none.clear.buffer]);
    return;
  }
  const answer = trace(k, m.anchors, m.side, started, m.type === 'retrace' && !!m.own);
  (self as unknown as Worker).postMessage(answer, [answer.line.buffer, answer.clear.buffer]);
};
