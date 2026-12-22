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
//      From it, the occlusal plane.
//   4. The spine, marked as a part of its own.
//   5. The ramus on each side. Thick bone and a joint that touches the skull are not enough to
//      tell it from the skull, and where the scan stops short of the joint the two would otherwise
//      race for it from both ends. So it is found for what it is: bone to the side of the head and
//      behind the teeth that stands unbroken through the occlusal plane. From there it is followed
//      through the bone, down into the jaw and up to the joint; the lower part of it is marked for
//      the lower jaw, and all of it is the lower jaw's to take before anything else may.
//   6. The body of each tooth crown, a few millimetres either side of the meeting surface, marked
//      for its own jaw, so teeth that touch still part at their real contacts.
//   7. The skull: above the occlusal plane, all bone well away from the jaw curve and the ramus,
//      marked for the upper part. The lower jaw cannot pass the joint.
//   8. The growth, then a thin coat of the surroundings given to each part so its surface is
//      shaded as it was.
//
// Checked on 28 public scans from three makes of machine.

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

export type JawRequest = JawInit;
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
  plane: OcclusalPlane;
  /**
   * For every voxel: 1 with the lower jaw, 2 with the upper jaw and skull, 3 with the spine and the
   * other bones of the neck (shown with neither jaw), 0 with nothing. (The page adds 4, for
   * what the user has removed.)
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
/** For the occlusal plane: this little bone and tooth counts as a gap; the plane may tip this much (a slope);
 * and this many steps of the curve must have teeth of both jaws meeting for it to count as taken from teeth. */
const GAP = 0.08;
const MAX_TIP = 0.36;
const MEETING_STEPS = 6;
/** The spine is looked for this far (mm) below the bite, this far behind the back teeth, and this far either
 * side of the middle line of the head. */
const SPINE_FROM = -14;
const SPINE_TO = 45;
const SPINE_BEHIND = [22, 60];
const SPINE_HALF = 18;
/** Above the occlusal plane by SKULL_ABOVE (mm), bone further than SKULL_AWAY (mm) from the jaw curve can only be
 * skull. Behind the teeth, near the middle and below NECK_TOP (mm above the plane) it may be the neck, and is left open. */
const SKULL_ABOVE = 8;
const SKULL_AWAY = 18;
const NECK_HALF = 42;
const NECK_TOP = 36;
/** The ramus is looked for where bone stands unbroken from RAMUS_RUN[0] to RAMUS_RUN[1] (mm about the occlusal
 * plane) within RAMUS_HALF (mm), at least RAMUS_OUT (mm) to the side of the middle line and between RAMUS_BACK[0]
 * and RAMUS_BACK[1] (mm) behind the back teeth: the largest such patch on each side, of at least RAMUS_AREA (mm2).
 * From there it is followed upwards and downwards through the bone. It is marked for the lower jaw from RAMUS_FROM
 * to RAMUS_TO (mm about the plane), and up to RAMUS_TOP the lower jaw has it first. */
const RAMUS_RUN = [-8, 16];
const RAMUS_HALF = 5;
const RAMUS_OUT = 33;
const RAMUS_BACK = [-8, 62];
const RAMUS_AREA = 120;
const RAMUS_FROM = -12;
const RAMUS_TO = 14;
const RAMUS_TOP = 50;
/** A piece of the ramus narrower than this (mm2) has come to a tip. */
const RAMUS_TIP = 25;
/** Skull marks keep this far (mm) from where the ramus stands, for the head of its joint, and this far from
 * everything the ramus was followed through. */
const RAMUS_CLEAR = 16;
const RAMUS_CLEAR_UP = 10;

interface State {
  init: JawInit;
  dist: Uint8Array;
  /** 1, 2: jaw marks. 3, 4: crown marks. Odd for the lower jaw, even for the upper. 7: the spine. */
  mark: Uint8Array;
  marked: Int32Array;
  plane: OcclusalPlane;
}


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
  let solidN = 0;
  for (let k = 1; k < nk - 1; k++) {
    for (let j = 1; j < nj - 1; j++) {
      let p = 1 + ni * (j + nj * k);
      for (let i = 1; i < ni - 1; i++, p++) {
        if (data[p] >= init.bone) {
          dist[p] = CAP;
          solidN++;
        }
      }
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
  // Every voxel is marked at most once, so there are never more marks than bone.
  const marked = new Int32Array(solidN);
  let markedN = 0;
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
              marked[markedN++] = p;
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
    const bx = mx / (depth || 1);
    const by = my / (depth || 1);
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

    // The height of the occlusal plane over every place of the head, as an index along the up axis.
    const pn = plane.normal;
    const pp = plane.point;
    const planeW = new Int16Array(nu * nv);
    for (let b = 0; b < nv; b++) {
      for (let a = 0; a < nu; a++) {
        planeW[a + nu * b] = Math.round((pp[axes[2]] - (((a + 0.5) * mmU - pp[axes[0]]) * pn[axes[0]] + ((b + 0.5) * mmV - pp[axes[1]]) * pn[axes[1]]) / pn[axes[2]]) / mmW - 0.5);
      }
    }

    // The spine: bone in a corridor down the middle of the head, well behind the back teeth, from
    // a little above the occlusal plane downwards. It is marked as a part of its own, so that it
    // grows up to the joint with the skull and no further, and can be left out of both jaws.
    if (depth * mmU > 15) {
      for (let b = 1; b < nv - 1; b++) {
        for (let a = 1; a < nu - 1; a++) {
          const back = ((a - ax) * bx + (b - ay) * by - depth) * mmU;
          if (back < SPINE_BEHIND[0] || back > SPINE_BEHIND[1]) continue;
          if (Math.abs((a - ax) * by - (b - ay) * bx) * mmU > SPINE_HALF) continue;
          const wp = planeW[a + nu * b];
          const from = Math.max(1, Math.min(nw - 2, wp - Math.round((up * SPINE_FROM) / mmW)));
          const to = Math.max(1, Math.min(nw - 2, wp - Math.round((up * SPINE_TO) / mmW)));
          for (let w = Math.min(from, to); w <= Math.max(from, to); w++) {
            const p = a * sU + b * sV + w * sW;
            if (dist[p] >= 2 && !mark[p]) {
              mark[p] = 7;
              marked[markedN++] = p;
            }
          }
        }
      }
    }

    // The ramus on each side. First where it stands: out to the side and behind the teeth, bone
    // that runs unbroken through the occlusal plane. Nothing of the upper jaw does that there.
    const rb = Math.max(2, Math.round(RAMUS_HALF / mmU));
    const tall = new Uint8Array(nu * nv);
    const zone = new Uint8Array(nu * nv);
    let any = 0;
    if (depth * mmU > 15) {
      for (let b = 1; b < nv - 1; b++) {
        for (let a = 1; a < nu - 1; a++) {
          const back = ((a - ax) * bx + (b - ay) * by - depth) * mmU;
          const side = ((a - ax) * by - (b - ay) * bx) * mmU;
          if (Math.abs(side) >= RAMUS_OUT && back >= RAMUS_BACK[0] && back <= RAMUS_BACK[1]) {
            zone[a + nu * b] = side < 0 ? 1 : 2;
            tall[a + nu * b] = 1;
            any++;
          }
        }
      }
    }
    const blob = new Uint8Array(nu * nv);
    if (any) {
      // Only the part of the head that holds those places, and a margin, is looked at.
      let za0 = nu, za1 = -1, zb0 = nv, zb1 = -1;
      for (let b = 0; b < nv; b++) {
        for (let a = 0; a < nu; a++) {
          if (!zone[a + nu * b]) continue;
          if (a < za0) za0 = a;
          if (a > za1) za1 = a;
          if (b < zb0) zb0 = b;
          if (b > zb1) zb1 = b;
        }
      }
      za0 = Math.max(0, za0 - rb);
      za1 = Math.min(nu - 1, za1 + rb);
      zb0 = Math.max(0, zb0 - rb);
      zb1 = Math.min(nv - 1, zb1 + rb);
      const flat = new Uint8Array(nu * nv);
      const rows = new Uint16Array(nu * nv);
      const need = Math.max(3, Math.round(0.08 * (2 * rb + 1) * (2 * rb + 1)));
      const stepW = Math.max(1, Math.round(1.5 / mmW));
      for (let dw = Math.round(RAMUS_RUN[0] / mmW); dw <= Math.round(RAMUS_RUN[1] / mmW); dw += stepW) {
        // Bone in this layer, which lies parallel to the plane; then how much of it is near each place.
        for (let b = zb0; b <= zb1; b++) {
          for (let a = za0; a <= za1; a++) {
            const w = planeW[a + nu * b] + up * dw;
            flat[a + nu * b] = w >= 1 && w < nw - 1 && dist[a * sU + b * sV + w * sW] ? 1 : 0;
          }
        }
        for (let b = zb0; b <= zb1; b++) {
          let sum = 0;
          for (let a = za0; a <= za1; a++) {
            sum += flat[a + nu * b];
            if (a - za0 > 2 * rb) sum -= flat[a - 2 * rb - 1 + nu * b];
            if (a - za0 >= rb) rows[a - rb + nu * b] = sum;
          }
        }
        for (let a = za0; a <= za1 - rb; a++) {
          let sum = 0;
          for (let b = zb0; b <= zb1; b++) {
            sum += rows[a + nu * b];
            if (b - zb0 > 2 * rb) sum -= rows[a + nu * (b - 2 * rb - 1)];
            if (b - zb0 >= rb && sum < need) tall[a + nu * (b - rb)] = 0;
          }
        }
      }
      // The largest patch on each side.
      const seen = new Uint8Array(nu * nv);
      const best: number[][] = [[], []];
      for (let c0 = 0; c0 < nu * nv; c0++) {
        if (!tall[c0] || seen[c0]) continue;
        const cells = [c0];
        seen[c0] = 1;
        for (let h = 0; h < cells.length; h++) {
          const c = cells[h];
          for (const n of [c - 1, c + 1, c - nu, c + nu]) {
            if (n >= 0 && n < nu * nv && tall[n] && !seen[n] && zone[n] === zone[c0]) {
              seen[n] = 1;
              cells.push(n);
            }
          }
        }
        if (cells.length > best[zone[c0] - 1].length) best[zone[c0] - 1] = cells;
      }
      for (const cells of best) if (cells.length * mmU * mmV >= RAMUS_AREA) for (const c of cells) blob[c] = 1;
    }

    // Then the bone of it, followed layer by layer up from the plane and down from it: in each
    // layer, the bone that lies over (or under) the bone of the layer before, give or take a voxel.
    const nearRamus = new Uint8Array(nu * nv);
    // Where the ramus was followed through, and of that, where it was above the plane.
    const through = new Uint8Array(nu * nv);
    const throughUp = new Uint8Array(nu * nv);
    {
      let a0 = nu, a1 = -1, b0 = nv, b1 = -1;
      for (let b = 0; b < nv; b++) {
        for (let a = 0; a < nu; a++) {
          if (!blob[a + nu * b]) continue;
          if (a < a0) a0 = a;
          if (a > a1) a1 = a;
          if (b < b0) b0 = b;
          if (b > b1) b1 = b;
        }
      }
      if (a1 >= 0) {
        // Skull marks keep clear of it.
        const clear = RAMUS_CLEAR / mmU;
        for (let b = b0; b <= b1; b += 3) {
          for (let a = a0; a <= a1; a += 3) {
            if (!blob[a + nu * b]) continue;
            for (let y = Math.max(0, Math.floor(b - clear)); y <= Math.min(nv - 1, Math.ceil(b + clear)); y++) {
              for (let x = Math.max(0, Math.floor(a - clear)); x <= Math.min(nu - 1, Math.ceil(a + clear)); x++) {
                if ((x - a) * (x - a) + (y - b) * (y - b) <= clear * clear) nearRamus[x + nu * y] = 1;
              }
            }
          }
        }
        const start = new Uint8Array(nu * nv);
        for (let b = b0; b <= b1; b++) {
          for (let a = a0; a <= a1; a++) {
            const c = a + nu * b;
            const w = planeW[c];
            if (blob[c] && w >= 1 && w < nw - 1 && dist[a * sU + b * sV + w * sW]) start[c] = 1;
          }
        }
        // Down first, from the plane into the body of the jaw; then up again from the lowest layer
        // reached, so that a part of the ramus that only joins the rest lower down (the root of the
        // coronoid process, across a thin middle) is followed as well. Going up, it stays to the
        // side and behind the teeth, where the ramus is.
        const layers = [new Uint8Array(nu * nv), new Uint8Array(nu * nv), new Uint8Array(nu * nv)];
        let [cur, prev, next] = layers;
        cur.set(start);
        prev.set(start);
        // The box that holds the layer before: each layer can only be a voxel wider.
        let [xa, xb, ya, yb] = [a0, a1, b0, b1];
        const lowest = Math.round(RAMUS_FROM / mmW);
        const highest = Math.round(RAMUS_TOP / mmW);
        const seedsTo = Math.round(RAMUS_TO / mmW);
        // Above the plane the ramus divides into pieces (the coronoid process and the neck of the
        // joint), and each is followed on its own. A piece that has narrowed to a tip and then
        // widens again has run into the skull, where the tip touches it: it stops at the tip.
        const pieceOf = [new Int32Array(nu * nv), new Int32Array(nu * nv), new Int32Array(nu * nv)];
        let [idCur, idPrev, idNext] = pieceOf;
        const least: number[] = [0];
        const ended: boolean[] = [false];
        const tipCells = RAMUS_TIP / (mmU * mmV);
        let found = new Int32Array(4096);
        const one = (h: number, goingUp: boolean): number => {
          const fa = Math.max(1, xa - 1);
          const fb = Math.min(nu - 2, xb + 1);
          const ga = Math.max(1, ya - 1);
          const gb = Math.min(nv - 2, yb + 1);
          for (let b = ga; b <= gb; b++) {
            next.fill(0, fa + nu * b, fb + 1 + nu * b);
            idNext.fill(0, fa + nu * b, fb + 1 + nu * b);
          }
          // The bone of this layer that stands on the layer before, or the one before that.
          let n = 0;
          for (let b = ga; b <= gb; b++) {
            for (let a = fa; a <= fb; a++) {
              const c = a + nu * b;
              if (!(cur[c] || cur[c - 1] || cur[c + 1] || cur[c - nu] || cur[c + nu] || (prev[c] && !ended[idPrev[c]]) || (h === 0 && start[c]))) continue;
              if (goingUp && !zone[c]) continue;
              const w = planeW[c] + up * h;
              if (w < 1 || w >= nw - 1 || !dist[a * sU + b * sV + w * sW]) continue;
              next[c] = 1;
              if (n === found.length) {
                const bigger = new Int32Array(found.length * 2);
                bigger.set(found);
                found = bigger;
              }
              found[n++] = c;
            }
          }
          if (!n) return 0;
          // Its pieces.
          let kept = 0;
          const whole = !(goingUp && h > 0);
          if (whole) {
            least.push(1e9);
            ended.push(false);
            for (let e = 0; e < n; e++) idNext[found[e]] = least.length - 1;
            kept = n;
          } else {
            const queue: number[] = [];
            for (let e = 0; e < n; e++) {
              if (idNext[found[e]] || !next[found[e]]) continue;
              const id = least.length;
              least.push(0);
              ended.push(false);
              queue.length = 0;
              queue.push(found[e]);
              idNext[found[e]] = id;
              // Where pieces join (a speck of bone meeting the body it broke from), the larger one counts.
              let low = -1;
              const from: number[] = [];
              for (let q = 0; q < queue.length; q++) {
                const c = queue[q];
                for (const o of [idCur[c], idCur[c - 1], idCur[c + 1], idCur[c - nu], idCur[c + nu], idPrev[c]]) {
                  if (o && !ended[o]) {
                    if (least[o] > low) low = least[o];
                    if (from.length < 8 && !from.includes(o)) from.push(o);
                  }
                }
                for (const m of [c - 1, c + 1, c - nu, c + nu]) {
                  if (next[m] && !idNext[m]) {
                    idNext[m] = id;
                    queue.push(m);
                  }
                }
              }
              const area = queue.length;
              const narrowest = low < 0 ? area : Math.min(area, low);
              least[id] = narrowest;
              if (narrowest < tipCells && area > 2.5 * narrowest + 4) {
                // It has widened again past a tip: this is the skull. The tip was the end of the piece.
                ended[id] = true;
                for (const o of from) ended[o] = true;
                for (const c of queue) next[c] = 0;
              } else kept += area;
            }
          }
          if (!kept) return 0;
          for (let e = 0; e < n; e++) {
            const c = found[e];
            if (!next[c]) continue;
            const a = c % nu;
            const b = (c - a) / nu;
            const p = a * sU + b * sV + (planeW[c] + up * h) * sW;
            through[c] = 1;
            if (h > 0) throughUp[c] = 1;
            if (a < xa) xa = a;
            if (a > xb) xb = a;
            if (b < ya) ya = b;
            if (b > yb) yb = b;
            if (mark[p]) continue;
            if (h <= seedsTo && dist[p] >= 2) {
              mark[p] = 1;
              marked[markedN++] = p;
            } else mark[p] = 8;
          }
          const spare = prev;
          prev = cur;
          cur = next;
          next = spare;
          const spareId = idPrev;
          idPrev = idCur;
          idCur = idNext;
          idNext = spareId;
          return kept;
        };
        let reached = 0;
        for (let h = -1; h >= lowest; h--) {
          if (!one(h, false)) break;
          reached = h;
        }
        // Turn round: what is under the lowest layer is forgotten.
        prev.set(cur);
        idPrev.set(idCur);
        for (let h = Math.min(reached + 1, 0); h <= highest; h++) if (!one(h, true)) break;
        // Skull marks keep clear of all of it, too.
        const clearUp = RAMUS_CLEAR_UP / mmU;
        for (let b = 1; b < nv - 1; b += 2) {
          for (let a = 1; a < nu - 1; a += 2) {
            if (!through[a + nu * b]) continue;
            for (let y = Math.max(0, Math.floor(b - clearUp)); y <= Math.min(nv - 1, Math.ceil(b + clearUp)); y++) {
              for (let x = Math.max(0, Math.floor(a - clearUp)); x <= Math.min(nu - 1, Math.ceil(a + clearUp)); x++) {
                if ((x - a) * (x - a) + (y - b) * (y - b) <= clearUp * clearUp) nearRamus[x + nu * y] = 1;
              }
            }
          }
        }
      }
    }

    // The crown marks. They keep off the ramus, whose front edge stands beside the last molars
    // and is as thick as a crown.
    const lo = Math.ceil(CORE_FROM / mmW);
    const hi = Math.floor(CORE_TO / mmW);
    for (let b = 1; b < nv - 1; b++) {
      for (let a = 1; a < nu - 1; a++) {
        const step = stepOf[a + nu * b];
        // Where solid bone runs straight through the surface there are no teeth meeting: leave it.
        if (step < 0 || blob[a + nu * b] || cost[step * nh + path[step]] > GATE) continue;
        const at = h0 + path[step];
        for (const [which, side] of [[4, up], [3, -up]]) {
          // No upper crown stands where the ramus rises.
          if (which === 4 && throughUp[a + nu * b]) continue;
          for (let e = lo; e <= hi; e++) {
            const w = at + side * e;
            if (w < 1 || w >= nw - 1) break;
            const p = a * sU + b * sV + w * sW;
            if (dist[p] >= CORE_DEPTH && !mark[p]) {
              mark[p] = which;
              marked[markedN++] = p;
            }
          }
        }
      }
    }

    // The skull: above the occlusal plane, bone well away from the jaw curve and from the ramus
    // cannot be lower jaw. Marked for the upper part, it stops the lower jaw at the joint. The
    // neck, behind the teeth and near the middle, is left to grow as it will.
    const away = SKULL_AWAY / mmU;
    const near = new Uint8Array(nu * nv);
    let made = -99;
    const every = 6;
    const skullFrom = Math.round(SKULL_ABOVE / mmW);
    const neckTo = Math.round(NECK_TOP / mmW);
    const neck = new Uint8Array(nu * nv);
    if (depth * mmU > 15) {
      for (let b = 0; b < nv; b++) {
        for (let a = 0; a < nu; a++) {
          const back = ((a - ax) * bx + (b - ay) * by - depth) * mmU;
          if (back > SPINE_BEHIND[0] && Math.abs((a - ax) * by - (b - ay) * bx) * mmU < NECK_HALF) neck[a + nu * b] = 1;
        }
      }
    }
    let planeLow = 1e9;
    let planeHigh = -1e9;
    for (let c = 0; c < nu * nv; c++) {
      if (planeW[c] < planeLow) planeLow = planeW[c];
      if (planeW[c] > planeHigh) planeHigh = planeW[c];
    }
    for (let w = 1; w < nw - 1; w++) {
      // Slices wholly under the least height at which there can be skull hold none.
      if (up > 0 ? w - planeHigh < skullFrom - (planeHigh - planeLow) : planeLow - w < skullFrom - (planeHigh - planeLow)) continue;
      if (Math.floor(w / every) !== made) {
        made = Math.floor(w / every);
        near.set(nearRamus);
        const line = lineAt(w);
        const n = line.length / 2;
        for (let q = 0; q < n; q += 5) {
          const cu = line[2 * q];
          const cv = line[2 * q + 1];
          const b0 = Math.max(1, Math.floor(cv - away));
          const b1 = Math.min(nv - 2, Math.ceil(cv + away));
          const a0 = Math.max(1, Math.floor(cu - away));
          const a1 = Math.min(nu - 2, Math.ceil(cu + away));
          for (let b = b0; b <= b1; b++) {
            const dv = (b - cv) * (b - cv);
            for (let a = a0; a <= a1; a++) if ((a - cu) * (a - cu) + dv <= away * away) near[a + nu * b] = 1;
          }
        }
      }
      for (let b = 1; b < nv - 1; b++) {
        let p = sU + b * sV + w * sW;
        let c = 1 + nu * b;
        for (let a = 1; a < nu - 1; a++, p += sU, c++) {
          if (!dist[p] || mark[p] || near[c]) continue;
          const above = up * (w - planeW[c]);
          if (above < skullFrom || (above < neckTo && neck[c])) continue;
          mark[p] = 2;
          marked[markedN++] = p;
        }
      }
    }
  }

  // The scan itself is not needed again: only the depths and the marks are kept.
  return { init: { ...init, data: new Uint8Array(0), lines: [] }, dist, mark, marked: marked.subarray(0, markedN), plane };
}

function grow(s: State): Uint8Array {
  const { dist, mark } = s;
  const [ni, nj, nk] = s.init.dims;
  const N = ni * nj * nk;
  const next = new Int32Array(N);
  const s2 = ni * nj;
  const around = [1, -1, ni, -ni, s2, -s2];

  // Grow outwards from every mark, thickest bone first. Waiting voxels are kept in one queue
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
    label[p] = m === 7 ? 3 : ((m - 1) % 2) + 1;
    push(p, dist[p]);
  };
  for (let q = 0; q < s.marked.length; q++) seed(s.marked[q]);
  let level = CAP;
  let open = false;
  const held: number[] = [];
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
        // The ramus is the lower jaw's to take first: the others wait at its edge.
        if (L !== 1 && !open && mark[q] === 8) {
          held.push(p);
          continue;
        }
        label[q] = L;
        push(q, d < level ? d : level);
      }
    }
    // When everything else is done, what is left of that corridor (the skull above the joint) is open to all.
    if (level === 1 && heads[1] < 0 && !open) {
      open = true;
      // (A voxel may be waiting more than once, so each is looked at here, not queued again.)
      for (let h = 0; h < held.length; h++) {
        const from = held[h];
        for (let n = 0; n < 6; n++) {
          const q = from + around[n];
          if (dist[q] && label[q] === 0) {
            label[q] = label[from];
            push(q, 1);
          }
        }
      }
    }
  }

  // Each part spreads a few steps into what surrounds it. Bone it reaches that nothing had claimed
  // (small islands inside the jaw) joins it; of everything else, only the first two steps are
  // kept, as a thin coat that leaves the part's surface shaded as it was.
  // (Lists of voxels are kept in plain blocks of memory that are swapped between rounds.)
  let listA = new Int32Array(1 << 20);
  let listB = new Int32Array(1 << 20);
  const spread = (count: number, rounds: number, coat: number) => {
    // The voxels to spread from are the first `count` of listA.
    for (let round = 1; round <= rounds && count; round++) {
      let n = 0;
      for (let e = 0; e < count; e++) {
        const p = listA[e];
        // Past the coat, what is not bone is only passed through: it carries the part's number
        // plus 4, and is cleared afterwards.
        const L = ((label[p] - 1) % 4) + 1;
        for (let k = 0; k < 6; k++) {
          const q = p + around[k];
          if (q < 0 || q >= N || label[q]) continue;
          label[q] = round > coat && !dist[q] ? L + 4 : L;
          if (n === listB.length) {
            const bigger = new Int32Array(listB.length * 2);
            bigger.set(listB);
            listB = bigger;
          }
          listB[n++] = q;
        }
      }
      const swap = listA;
      listA = listB;
      listB = swap;
      count = n;
    }
  };
  const keep = (n: number, p: number) => {
    if (n === listA.length) {
      const bigger = new Int32Array(listA.length * 2);
      bigger.set(listA);
      listA = bigger;
    }
    listA[n] = p;
  };
  let surfaceN = 0;
  for (let p = s2; p < N - s2; p++) {
    if (label[p] && (!label[p + 1] || !label[p - 1] || !label[p + ni] || !label[p - ni] || !label[p + s2] || !label[p - s2])) keep(surfaceN++, p);
  }
  spread(surfaceN, 6, 2);
  // Bone still unclaimed is a piece on its own. Above the bite it goes with the skull; below it,
  // it is some other bone of the neck (the hyoid, a loose piece of the spine) and goes with those.
  let othersN = 0;
  const { axes, up, bite } = s.init;
  for (let p = 0; p < N; p++) {
    if (label[p] > 4) label[p] = 0;
    else if (dist[p] && !label[p]) {
      const i = p % ni;
      const j = ((p - i) / ni) % nj;
      const k = (p - i - ni * j) / s2;
      label[p] = ([i, j, k][axes[2]] - bite) * up > 0 ? 2 : 3;
      keep(othersN++, p);
    }
  }
  spread(othersN, 2, 2);
  return label;
}

self.onmessage = (e: MessageEvent<JawRequest>) => {
  const started = performance.now();
  const request = e.data;
  const state = prepare(request);
  const part = grow(state);
  const response: JawResponse = { plane: state.plane, part, ms: Math.round(performance.now() - started) };
  (self as unknown as Worker).postMessage(response, [part.buffer]);
};
