// Separates the lower jaw from the rest of the skull, on the reduced copy of the scan the 3D model
// is drawn from. It runs here, off the page's own thread, so nothing on screen waits for it.
//
// The idea: mark bone that is certainly lower jaw and bone that is certainly upper jaw, then let
// both marks grow outwards through the bone, thickest bone first. They meet at the narrowest
// places, which are the jaw joints and the contacts between upper and lower teeth.
//
//   1. Bone, and for every bone voxel how deep inside the bone it is.
//   2. Marks for each jaw: bone well under and well over the bite, at the front of the jaw curve
//      the panoramic found.
//   3. The surface the teeth meet on, found step by step along the tooth-bearing part of that
//      curve: the height with the least bone and tooth, and with enamel just above and just below.
//      The body of each tooth crown, a few millimetres either side of that surface, is marked for
//      its own jaw, so teeth that touch still part at their real contacts.
//   4. Corrections from the user: the thick middle of a piece they clicked is marked for the jaw
//      it should join, and the growth is run again.
//   5. The growth, then a thin coat of the surroundings given to each part so its surface is
//      shaded as it was.

export interface JawClick {
  /** The voxel of the reduced copy that was clicked, and the direction of the line of sight there. */
  at: [number, number, number];
  dir: [number, number, number];
  /** What the piece there should join: 1 the lower jaw, 2 the upper jaw, 4 nothing (it is removed from both). */
  to: 1 | 2 | 4;
}

export interface JawWhere {
  /** Which of i, j, k run across the jaw curve's two axes and up the head, and +1 when up is towards higher indices. */
  axes: [number, number, number];
  up: number;
  /** The height of the bite, as a (fractional) index along the up axis. */
  bite: number;
  /** The jaw curve at each height from index `w0` along the up axis: flat pairs along the first two axes. */
  w0: number;
  lines: Float32Array[];
}

export interface JawInit extends JawWhere {
  type: 'init';
  data: Uint8Array;
  dims: [number, number, number];
  voxelMm: [number, number, number];
  /** Levels in the copy's own 0 to 255 units: bone, and teeth or metal. */
  bone: number;
  dense: number;
}

export type JawRequest = JawInit | { type: 'clicks'; id: number; clicks: JawClick[] };
/**
 * The occlusal plane: a flat surface through the middle of where the two jaws meet, or of the gap
 * between them. `point` is a place on it and `normal` its unit normal towards the top of the head,
 * both in the copy's millimetre space. `teeth` is false when it could not be taken from teeth of
 * both jaws meeting, and is then only an estimate.
 */
export interface OcclusalPlane {
  point: [number, number, number];
  normal: [number, number, number];
  teeth: boolean;
}

export interface JawResponse {
  id: number;
  plane: OcclusalPlane;
  /**
   * For every voxel: 1 with the lower jaw, 2 with the upper jaw and skull, 3 with the spine and the
   * other bones of the neck (shown with neither jaw), 4 removed by the user, 0 with nothing.
   */
  part: Uint8Array;
  ms: number;
}

/** Depth inside bone is counted in voxel steps up to this; anything deeper counts the same. */
const CAP = 12;
/** Jaw marks: bone this far (mm) from the bite, within this distance (mm) of the front part of the curve. */
const SEED_FROM = 8;
const SEED_TO = 30;
const SEED_NEAR = 9;
const SEED_MIDDLE = 0.4;
/** The tooth-bearing part of the curve: this far (mm) either way from its front, and this wide (mm). */
const TEETH_ARC = 48;
const TEETH_BAND = 10;
const STEP_MM = 1.5;
/** How far (mm) above and below the bite the meeting surface is looked for. */
const REACH = 10;
/** Enamel within this distance (mm) above and below counts towards a height being where teeth meet. */
const ENAMEL_MM = 5;
const ENAMEL_MIN = 40;
const ENAMEL_PULL = 0.7;
/** A step of the curve is trusted only if this little bone and tooth crosses the surface there. */
const GATE = 0.6;
/** Crown marks: bone or tooth this far (mm) from the meeting surface and at least this deep (voxels). */
const CORE_FROM = 2;
const CORE_TO = 6;
const CORE_DEPTH = 3;
/** A click looks this far (mm) into the piece, marks a ball this big (mm), and clears crown marks this near (mm). */
/** For the occlusal plane: this little bone and tooth counts as a gap; the plane may tip this much (a slope);
 * and this many steps of the curve must have teeth of both jaws meeting for it to count as taken from teeth. */
const GAP = 0.08;
const MAX_TIP = 0.36;
const MEETING_STEPS = 6;
/** The spine is looked for this far (mm) below the bite, this far behind the back teeth, and this far either
 * side of the middle line of the head. */
const SPINE_FROM = 10;
const SPINE_TO = 45;
const SPINE_BEHIND = [22, 60];
const SPINE_HALF = 18;
const CLICK_DEPTH = 3.5;
const CLICK_BALL = 2.5;
const CLICK_CLEAR = 3;

interface State {
  init: JawInit;
  dist: Uint8Array;
  /** 1, 2: jaw marks. 3, 4: crown marks. Odd for the lower jaw, even for the upper. 7: the spine. (5, 6 and 8 are the user's.) */
  mark: Uint8Array;
  marked: Int32Array;
  plane: OcclusalPlane;
}

let state: State | null = null;

function prepare(init: JawInit): State {
  const { data, dims, voxelMm, axes, up, bite, w0, lines } = init;
  const [ni, nj, nk] = dims;
  const N = ni * nj * nk;
  const stride = [1, ni, ni * nj];
  const sU = stride[axes[0]];
  const sV = stride[axes[1]];
  const sW = stride[axes[2]];
  const nu = dims[axes[0]];
  const nv = dims[axes[1]];
  const nw = dims[axes[2]];
  const mmU = voxelMm[axes[0]];
  const mmW = voxelMm[axes[2]];
  const s2 = stride[2];

  // 1. Depth inside bone: steps to the nearest voxel that is not bone, in two sweeps.
  const dist = new Uint8Array(N);
  for (let k = 1; k < nk - 1; k++) {
    for (let j = 1; j < nj - 1; j++) {
      let p = 1 + ni * (j + nj * k);
      for (let i = 1; i < ni - 1; i++, p++) if (data[p] >= init.bone) dist[p] = CAP;
    }
  }
  for (let p = s2; p < N - s2; p++) {
    const d = dist[p];
    if (d) {
      const m = Math.min(dist[p - 1], dist[p - ni], dist[p - s2]) + 1;
      if (m < d) dist[p] = m;
    }
  }
  for (let p = N - s2 - 1; p >= s2; p--) {
    const d = dist[p];
    if (d) {
      const m = Math.min(dist[p + 1], dist[p + ni], dist[p + s2]) + 1;
      if (m < d) dist[p] = m;
    }
  }

  const mark = new Uint8Array(N);
  const marked: number[] = [];
  // Until something better is found, the occlusal plane is level, at the height of the bite.
  const along = (u: number, v: number, w: number): [number, number, number] => {
    const p: [number, number, number] = [0, 0, 0];
    p[axes[0]] = u;
    p[axes[1]] = v;
    p[axes[2]] = w;
    return p;
  };
  let plane: OcclusalPlane = { point: along((nu / 2) * mmU, (nv / 2) * voxelMm[axes[1]], (bite + 0.5) * mmW), normal: along(0, 0, up), teeth: false };
  const lineAt = (w: number) => lines[Math.min(lines.length - 1, Math.max(0, w - w0))];

  // 2. Jaw marks.
  for (const which of [1, 2]) {
    const sign = which === 2 ? up : -up;
    const r = SEED_NEAR / mmU;
    for (let mm = SEED_FROM; mm <= SEED_TO; mm += mmW) {
      const w = Math.round(bite + (sign * mm) / mmW);
      if (w < 1 || w >= nw - 1) continue;
      const line = lineAt(w);
      const np = line.length / 2;
      for (let q = Math.floor(np * (0.5 - SEED_MIDDLE / 2)); q < Math.ceil(np * (0.5 + SEED_MIDDLE / 2)); q += 2) {
        const cu = line[2 * q];
        const cv = line[2 * q + 1];
        for (let b = Math.max(1, Math.floor(cv - r)); b <= Math.min(nv - 2, Math.ceil(cv + r)); b++) {
          for (let a = Math.max(1, Math.floor(cu - r)); a <= Math.min(nu - 2, Math.ceil(cu + r)); a++) {
            if ((a - cu) * (a - cu) + (b - cv) * (b - cv) > r * r) continue;
            const p = a * sU + b * sV + w * sW;
            // Only well inside bone, so a mark cannot sit on the tip of a tooth of the other jaw.
            if (dist[p] >= 2 && !mark[p]) {
              mark[p] = which;
              marked.push(p);
            }
          }
        }
      }
    }
  }

  // 3. The surface the teeth meet on, and the crown marks either side of it.
  const centre = lineAt(Math.round(bite));
  const np = centre.length / 2;
  if (np >= 4) {
    // The front of the curve is its point furthest from the line joining its two ends.
    let apex = 0;
    let far = -1;
    const x0 = centre[0];
    const y0 = centre[1];
    const x1 = centre[2 * np - 2];
    const y1 = centre[2 * np - 1];
    const span = Math.hypot(x1 - x0, y1 - y0) || 1;
    for (let q = 0; q < np; q++) {
      const d = Math.abs((centre[2 * q] - x0) * (y1 - y0) - (centre[2 * q + 1] - y0) * (x1 - x0)) / span;
      if (d > far) {
        far = d;
        apex = q;
      }
    }
    const arc = new Float32Array(np);
    const gap = (q: number, r: number) => Math.hypot(centre[2 * q] - centre[2 * r], centre[2 * q + 1] - centre[2 * r + 1]) * mmU;
    for (let q = apex + 1; q < np; q++) arc[q] = arc[q - 1] + gap(q, q - 1);
    for (let q = apex - 1; q >= 0; q--) arc[q] = arc[q + 1] - gap(q, q + 1);

    // The spine: bone in a corridor down the middle of the head, well behind the back teeth and
    // below the bite. It is marked as a part of its own, so that it grows up to the joint with
    // the skull and no further, and can be left out of both jaws.
    let left = apex;
    let right = apex;
    for (let q = 0; q < np; q++) {
      if (Math.abs(arc[q] + TEETH_ARC) < Math.abs(arc[left] + TEETH_ARC)) left = q;
      if (Math.abs(arc[q] - TEETH_ARC) < Math.abs(arc[right] - TEETH_ARC)) right = q;
    }
    const ax = centre[2 * apex];
    const ay = centre[2 * apex + 1];
    const mx = (centre[2 * left] + centre[2 * right]) / 2 - ax;
    const my = (centre[2 * left + 1] + centre[2 * right + 1]) / 2 - ay;
    const depth = Math.hypot(mx, my);
    if (depth * mmU > 15) {
      const bx = mx / depth;
      const by = my / depth;
      for (let mm = SPINE_FROM; mm <= SPINE_TO; mm += mmW) {
        const w = Math.round(bite - (up * mm) / mmW);
        if (w < 1 || w >= nw - 1) continue;
        for (let b = 1; b < nv - 1; b++) {
          for (let a = 1; a < nu - 1; a++) {
            const back = ((a - ax) * bx + (b - ay) * by - depth) * mmU;
            if (back < SPINE_BEHIND[0] || back > SPINE_BEHIND[1]) continue;
            if (Math.abs((a - ax) * by - (b - ay) * bx) * mmU > SPINE_HALF) continue;
            const p = a * sU + b * sV + w * sW;
            if (dist[p] >= 2 && !mark[p]) {
              mark[p] = 7;
              marked.push(p);
            }
          }
        }
      }
    }

    // Each place near the curve belongs to the step of the curve nearest it.
    const steps = Math.ceil(TEETH_ARC / STEP_MM) * 2;
    const R = TEETH_BAND / mmU;
    const stepOf = new Int16Array(nu * nv).fill(-1);
    const nearest = new Float32Array(nu * nv).fill(1e9);
    // Where on the curve each step is: the sum of its points, and how many.
    const where = new Float32Array(steps * 3);
    for (let q = 0; q < np; q++) {
      if (Math.abs(arc[q]) >= TEETH_ARC) continue;
      const step = Math.min(steps - 1, Math.max(0, Math.floor(arc[q] / STEP_MM) + steps / 2));
      const cu = centre[2 * q];
      const cv = centre[2 * q + 1];
      where[3 * step] += cu;
      where[3 * step + 1] += cv;
      where[3 * step + 2]++;
      for (let b = Math.max(1, Math.floor(cv - R)); b <= Math.min(nv - 2, Math.ceil(cv + R)); b++) {
        for (let a = Math.max(1, Math.floor(cu - R)); a <= Math.min(nu - 2, Math.ceil(cu + R)); a++) {
          const d = (a - cu) * (a - cu) + (b - cv) * (b - cv);
          if (d <= R * R && d < nearest[a + nu * b]) {
            nearest[a + nu * b] = d;
            stepOf[a + nu * b] = step;
          }
        }
      }
    }

    // How much bone and tooth, and how much enamel, each step holds at each height.
    const reach = Math.round(REACH / mmW);
    const nh = 2 * reach + 1;
    const h0 = Math.round(bite) - reach;
    const solid = new Float32Array(steps * nh);
    const hard = new Float32Array(steps * nh);
    for (let b = 1; b < nv - 1; b++) {
      for (let a = 1; a < nu - 1; a++) {
        const step = stepOf[a + nu * b];
        if (step < 0) continue;
        for (let h = 0; h < nh; h++) {
          const w = h0 + h;
          if (w < 1 || w >= nw - 1) continue;
          const p = a * sU + b * sV + w * sW;
          if (dist[p]) {
            solid[step * nh + h]++;
            if (data[p] >= init.dense) hard[step * nh + h]++;
          }
        }
      }
    }

    // The cost of the surface passing each height of each step: low where there is little in the
    // way, lower still where there is enamel on both sides.
    const cost = new Float32Array(steps * nh);
    // The same before the reward for enamel is taken off, and how much enamel on both sides each step has.
    const bare = new Float32Array(steps * nh);
    const meeting = new Uint8Array(steps);
    const both = new Float32Array(nh);
    const win = Math.round(ENAMEL_MM / mmW);
    for (let step = 0; step < steps; step++) {
      let top = 1;
      for (let h = 0; h < nh; h++) {
        let sum = 0;
        let n = 0;
        for (let ds = -1; ds <= 1; ds++) {
          for (let dh = -1; dh <= 1; dh++) {
            const s = step + ds;
            const hh = h + dh;
            if (s >= 0 && s < steps && hh >= 0 && hh < nh) {
              sum += solid[s * nh + hh];
              n++;
            }
          }
        }
        cost[step * nh + h] = sum / n;
        if (sum / n > top) top = sum / n;
      }
      let most = 0;
      for (let h = 0; h < nh; h++) {
        cost[step * nh + h] /= top;
        bare[step * nh + h] = cost[step * nh + h];
        let above = 0;
        let below = 0;
        for (let e = 1; e <= win; e++) {
          for (let ds = -1; ds <= 1; ds++) {
            const s = step + ds;
            if (s < 0 || s >= steps) continue;
            const ha = h + up * e;
            const hb = h - up * e;
            if (ha >= 0 && ha < nh) above += hard[s * nh + ha];
            if (hb >= 0 && hb < nh) below += hard[s * nh + hb];
          }
        }
        both[h] = Math.min(above, below);
        if (both[h] > most) most = both[h];
      }
      if (most >= ENAMEL_MIN) {
        meeting[step] = 1;
        for (let h = 0; h < nh; h++) cost[step * nh + h] -= (ENAMEL_PULL * both[h]) / most;
      }
    }

    // The cheapest surface whose height changes only gently from one step to the next.
    const total = new Float32Array(steps * nh);
    const from = new Int16Array(steps * nh);
    for (let step = 0; step < steps; step++) {
      for (let h = 0; h < nh; h++) {
        // A slight preference for the bite's own height keeps empty stretches from wandering.
        const own = cost[step * nh + h] + (0.02 * Math.abs(h - reach)) / reach;
        if (step === 0) {
          total[h] = own;
          continue;
        }
        let best = 1e9;
        let bestH = h;
        for (let dh = -2; dh <= 2; dh++) {
          const hh = h + dh;
          if (hh < 0 || hh >= nh) continue;
          const value = total[(step - 1) * nh + hh] + 0.15 * Math.abs(dh);
          if (value < best) {
            best = value;
            bestH = hh;
          }
        }
        total[step * nh + h] = best + own;
        from[step * nh + h] = bestH;
      }
    }
    const path = new Int16Array(steps);
    let h = 0;
    let least = 1e9;
    for (let hh = 0; hh < nh; hh++) {
      if (total[(steps - 1) * nh + hh] < least) {
        least = total[(steps - 1) * nh + hh];
        h = hh;
      }
    }
    for (let step = steps - 1; step >= 0; step--) {
      path[step] = h;
      h = from[step * nh + h];
    }

    // The occlusal plane: at each step, the middle of the gap between the jaws there (or the
    // height the teeth meet at, where there is no gap), then the flat surface that best fits
    // those, leaving out any that lie well off it.
    const mmV = voxelMm[axes[1]];
    const us: number[] = [];
    const vs: number[] = [];
    const ws: number[] = [];
    let met = 0;
    for (let step = 0; step < steps; step++) {
      const n = where[3 * step + 2];
      if (!n || cost[step * nh + path[step]] > GATE) continue;
      let a = path[step];
      let b = path[step];
      while (a > 0 && bare[step * nh + a - 1] < GAP) a--;
      while (b < nh - 1 && bare[step * nh + b + 1] < GAP) b++;
      // A gap that runs to the edge of what was looked at is open on that side: not a gap between jaws.
      const mid = bare[step * nh + path[step]] < GAP && a > 0 && b < nh - 1 ? (a + b) / 2 : path[step];
      us.push((where[3 * step] / n) * mmU);
      vs.push((where[3 * step + 1] / n) * mmV);
      ws.push((h0 + mid + 0.5) * mmW);
      met += meeting[step];
    }
    if (ws.length >= 8) {
      const mean = (x: number[]) => x.reduce((s, q) => s + q, 0) / x.length;
      const mu = mean(us);
      const mv = mean(vs);
      let A = [...ws].sort((x, y) => x - y)[ws.length >> 1];
      let B = 0;
      let C = 0;
      for (let round = 0; round < 6; round++) {
        const off = ws.map((w, q) => Math.abs(w - (A + B * (us[q] - mu) + C * (vs[q] - mv))));
        const allow = Math.max(1.5, 2 * [...off].sort((x, y) => x - y)[off.length >> 1]);
        let n = 0, sx = 0, sy = 0, sw = 0, sxx = 0, sxy = 0, syy = 0, sxw = 0, syw = 0;
        for (let q = 0; q < ws.length; q++) {
          if (off[q] > allow) continue;
          const x = us[q] - mu;
          const y = vs[q] - mv;
          n++;
          sx += x;
          sy += y;
          sw += ws[q];
          sxx += x * x;
          sxy += x * y;
          syy += y * y;
          sxw += x * ws[q];
          syw += y * ws[q];
        }
        if (n < 6) break;
        const cxx = sxx - (sx * sx) / n;
        const cxy = sxy - (sx * sy) / n;
        const cyy = syy - (sy * sy) / n;
        const det = cxx * cyy - cxy * cxy;
        if (Math.abs(det) < 1e-6) break;
        const cxw = sxw - (sx * sw) / n;
        const cyw = syw - (sy * sw) / n;
        B = (cxw * cyy - cyw * cxy) / det;
        C = (cyw * cxx - cxw * cxy) / det;
        A = (sw - B * sx - C * sy) / n;
      }
      // A head is never tipped far in the scanner: a steep fit is a bad one, and level is safer.
      if (Math.hypot(B, C) > MAX_TIP) B = C = 0;
      const len = Math.hypot(B, C, 1);
      plane = { point: along(mu, mv, A), normal: along((-B / len) * up, (-C / len) * up, up / len), teeth: met >= MEETING_STEPS };
    }

    const lo = Math.ceil(CORE_FROM / mmW);
    const hi = Math.floor(CORE_TO / mmW);
    for (let b = 1; b < nv - 1; b++) {
      for (let a = 1; a < nu - 1; a++) {
        const step = stepOf[a + nu * b];
        // Where solid bone runs straight through the surface there are no teeth meeting: leave it.
        if (step < 0 || cost[step * nh + path[step]] > GATE) continue;
        const at = h0 + path[step];
        for (const [which, side] of [[4, up], [3, -up]]) {
          for (let e = lo; e <= hi; e++) {
            const w = at + side * e;
            if (w < 1 || w >= nw - 1) break;
            const p = a * sU + b * sV + w * sW;
            if (dist[p] >= CORE_DEPTH && !mark[p]) {
              mark[p] = which;
              marked.push(p);
            }
          }
        }
      }
    }
  }

  // The scan itself is not needed again: only the depths and the marks are kept.
  return { init: { ...init, data: new Uint8Array(0), lines: [] }, dist, mark, marked: Int32Array.from(marked), plane };
}

function grow(s: State, clicks: JawClick[]): Uint8Array {
  const { dist } = s;
  const [ni, nj, nk] = s.init.dims;
  const N = ni * nj * nk;
  const next = new Int32Array(N);
  const s2 = ni * nj;
  const mm = s.init.voxelMm[s.init.axes[0]];
  const around = [1, -1, ni, -ni, s2, -s2];
  const idx = (i: number, j: number, k: number) => i + ni * (j + nj * k);

  // 4. Corrections. Marks 5, 6 and 8 are the user's: for the lower jaw, the upper jaw, and for nothing.
  const mark = clicks.length ? s.mark.slice() : s.mark;
  const extra: number[] = [];
  for (const c of clicks) {
    // Under the click, a little way into the piece along the line of sight, find where the piece
    // is thickest.
    let depth = 0;
    let pos: [number, number, number] | null = null;
    let inside = false;
    for (let t = 0; t <= CLICK_DEPTH / mm; t += 0.5) {
      const i = Math.round(c.at[0] + c.dir[0] * t);
      const j = Math.round(c.at[1] + c.dir[1] * t);
      const k = Math.round(c.at[2] + c.dir[2] * t);
      if (i < 1 || j < 1 || k < 1 || i >= ni - 1 || j >= nj - 1 || k >= nk - 1) break;
      const d = dist[idx(i, j, k)];
      if (!d) {
        if (inside) break;
        continue;
      }
      inside = true;
      if (d > depth) {
        depth = d;
        pos = [i, j, k];
      }
    }
    if (!pos) continue;
    // Crown marks for the other jaw close to this point are what got the piece wrong: drop them.
    const clear = Math.ceil(CLICK_CLEAR / mm);
    const ball = Math.min(depth - 1, Math.round(CLICK_BALL / mm));
    for (let dk = -clear; dk <= clear; dk++) {
      for (let dj = -clear; dj <= clear; dj++) {
        for (let di = -clear; di <= clear; di++) {
          const i = pos[0] + di;
          const j = pos[1] + dj;
          const k = pos[2] + dk;
          if (i < 1 || j < 1 || k < 1 || i >= ni - 1 || j >= nj - 1 || k >= nk - 1) continue;
          const q = idx(i, j, k);
          if (di * di + dj * dj + dk * dk <= clear * clear && (mark[q] === 3 || mark[q] === 4) && mark[q] - 2 !== c.to) mark[q] = 0;
          // The ball of bone that fits inside the piece there is the body of that piece and
          // nothing else: it is marked for the jaw the piece should join.
          if (Math.abs(di) + Math.abs(dj) + Math.abs(dk) <= ball && dist[q]) {
            if (!mark[q]) extra.push(q);
            mark[q] = c.to + 4;
          }
        }
      }
    }
  }

  // 5. Grow outwards from every mark, thickest bone first. Waiting voxels are kept in one queue
  //    for each depth, as linked lists threaded through `next`.
  const label = new Uint8Array(N);
  const heads = new Int32Array(CAP + 1).fill(-1);
  const tails = new Int32Array(CAP + 1).fill(-1);
  const push = (p: number, level: number) => {
    next[p] = -1;
    if (tails[level] < 0) heads[level] = p;
    else next[tails[level]] = p;
    tails[level] = p;
  };
  const seed = (p: number) => {
    const m = mark[p];
    if (!m) return;
    label[p] = m === 7 ? 3 : m === 8 ? 4 : ((m - 1) % 2) + 1;
    // The user's marks go first, so nothing reaches their piece before they do.
    push(p, m === 5 || m === 6 || m === 8 ? CAP : dist[p]);
  };
  for (let q = 0; q < s.marked.length; q++) seed(s.marked[q]);
  for (const p of extra) seed(p);
  let level = CAP;
  while (level >= 1) {
    const p = heads[level];
    if (p < 0) {
      level--;
      continue;
    }
    heads[level] = next[p];
    if (heads[level] < 0) tails[level] = -1;
    const L = label[p];
    for (let n = 0; n < 6; n++) {
      const q = p + around[n];
      const d = dist[q];
      if (d && label[q] === 0) {
        label[q] = L;
        push(q, d < level ? d : level);
      }
    }
  }

  // Each part spreads a few steps into what surrounds it. Bone it reaches that nothing had claimed
  // (small islands inside the jaw) joins it; of everything else, only the first two steps are
  // kept, as a thin coat that leaves the part's surface shaded as it was.
  const spread = (start: number[], rounds: number, coat: number) => {
    let edge = start;
    for (let round = 1; round <= rounds && edge.length; round++) {
      const reached: number[] = [];
      for (const p of edge) {
        // Past the coat, what is not bone is only passed through: it carries the part's number
        // plus 4, and is cleared afterwards.
        const L = ((label[p] - 1) % 4) + 1;
        for (let n = 0; n < 6; n++) {
          const q = p + around[n];
          if (q < 0 || q >= N || label[q]) continue;
          label[q] = round > coat && !dist[q] ? L + 4 : L;
          reached.push(q);
        }
      }
      edge = reached;
    }
  };
  const surface: number[] = [];
  for (let p = s2; p < N - s2; p++) {
    if (label[p] && (!label[p + 1] || !label[p - 1] || !label[p + ni] || !label[p - ni] || !label[p + s2] || !label[p - s2])) surface.push(p);
  }
  spread(surface, 6, 2);
  // Bone still unclaimed is a piece on its own. Above the bite it goes with the skull; below it,
  // it is some other bone of the neck (the hyoid, a loose piece of the spine) and goes with those.
  const others: number[] = [];
  const { axes, up, bite } = s.init;
  for (let p = 0; p < N; p++) {
    if (label[p] > 4) label[p] = 0;
    else if (dist[p] && !label[p]) {
      const i = p % ni;
      const j = ((p - i) / ni) % nj;
      const k = (p - i - ni * j) / s2;
      label[p] = ([i, j, k][axes[2]] - bite) * up > 0 ? 2 : 3;
      others.push(p);
    }
  }
  spread(others, 2, 2);
  return label;
}

self.onmessage = (e: MessageEvent<JawRequest>) => {
  const started = performance.now();
  const request = e.data;
  if (request.type === 'init') state = prepare(request);
  if (!state) return;
  const part = grow(state, request.type === 'clicks' ? request.clicks : []);
  const response: JawResponse = { id: request.type === 'clicks' ? request.id : 0, plane: state.plane, part, ms: Math.round(performance.now() - started) };
  (self as unknown as Worker).postMessage(response, [part.buffer]);
};
