// 3D rendering of the scan by ray casting on the graphics card.
//
// The scan is reduced to an 8-bit copy small enough for any GPU (about 40 MB for a typical
// cone-beam scan) and uploaded as a 3D texture. A fragment shader then marches a ray through
// it for every pixel, building up shaded surfaces where the values cross a chosen level.
// The picture is drawn into an off-screen buffer and only redrawn when the view changes, so
// the slice views stay quick while it is on screen.

import type { Vec3, Volume } from '../volume';

/** Values are squeezed into 0..255 from this range; 16 units per step is ample for surfaces. */
const VALUE_LOW = -1024;
const VALUE_RANGE = 4096;

/** Longest side, in voxels, of the copy sent to the GPU. */
const MAX_SIDE = 400;

export interface Volume3D {
  data: Uint8Array;
  dims: Vec3;
  /** Edge length of one reduced voxel, and the whole block's extent, in mm along i, j, k. */
  voxelMm: Vec3;
  sizeMm: Vec3;
  /** Levels found in this scan, in texture units (0..1): the skin surface, bone, and teeth or metal. */
  levels: { skin: number; bone: number; dense: number };
}

export function unitToValue(u: number): number {
  return Math.round(u * VALUE_RANGE + VALUE_LOW);
}

function otsu(hist: Float64Array, lo: number, hi: number): number {
  let total = 0;
  let sumAll = 0;
  for (let b = lo; b <= hi; b++) {
    total += hist[b];
    sumAll += b * hist[b];
  }
  let wB = 0;
  let sumB = 0;
  let best = -1;
  let split = lo;
  for (let b = lo; b < hi; b++) {
    wB += hist[b];
    sumB += b * hist[b];
    const wF = total - wB;
    if (wB === 0 || wF === 0) continue;
    const diff = sumB / wB - (sumAll - sumB) / wF;
    const between = wB * wF * diff * diff;
    if (between > best) {
      best = between;
      split = b;
    }
  }
  return split;
}

function percentile(hist: Float64Array, lo: number, hi: number, fraction: number): number {
  let total = 0;
  for (let b = lo; b <= hi; b++) total += hist[b];
  let acc = 0;
  for (let b = lo; b <= hi; b++) {
    acc += hist[b];
    if (acc >= total * fraction) return b;
  }
  return hi;
}

/** Averages the scan down to the GPU copy, in slices of work so the page stays responsive. */
export async function buildVolume3D(vol: Volume, onProgress: (fraction: number) => void): Promise<Volume3D> {
  const [ni, nj, nk] = vol.dims;
  const f = Math.max(1, Math.ceil(Math.max(ni, nj, nk) / MAX_SIDE));
  const dims: Vec3 = [Math.floor(ni / f), Math.floor(nj / f), Math.floor(nk / f)];
  const [mi, mj, mk] = dims;
  const src = vol.data;
  const out = new Uint8Array(mi * mj * mk);
  const row = new Int32Array(mi);
  const scale = 255 / (VALUE_RANGE * f * f * f);
  const hist = new Float64Array(256);
  let paused = performance.now();
  let o = 0;
  for (let z = 0; z < mk; z++) {
    for (let y = 0; y < mj; y++) {
      row.fill(0);
      for (let dz = 0; dz < f; dz++) {
        for (let dy = 0; dy < f; dy++) {
          let p = ni * (y * f + dy + nj * (z * f + dz));
          for (let x = 0; x < mi; x++) {
            let s = 0;
            for (let dx = 0; dx < f; dx++) s += src[p++];
            row[x] += s;
          }
        }
      }
      const base = VALUE_LOW * f * f * f;
      for (let x = 0; x < mi; x++) {
        const v = (row[x] - base) * scale;
        const b = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
        out[o++] = b;
        hist[b]++;
      }
    }
    if (performance.now() - paused > 40) {
      onProgress((z + 1) / mk);
      await new Promise((resolve) => setTimeout(resolve));
      paused = performance.now();
    }
  }
  onProgress(1);

  // The same two splits the panoramic uses: air from tissue, then soft tissue from bone.
  const lo = percentile(hist, 0, 255, 0.005);
  const hi = percentile(hist, 0, 255, 0.995);
  const air = otsu(hist, lo, hi) + 1;
  const tissueTop = percentile(hist, air, 255, 0.995);
  const bone = otsu(hist, air, tissueTop) + 1;

  const voxelMm: Vec3 = [vol.spacing[0] * f, vol.spacing[1] * f, vol.spacing[2] * f];
  return {
    data: out,
    dims,
    voxelMm,
    sizeMm: [mi * voxelMm[0], mj * voxelMm[1], mk * voxelMm[2]],
    levels: { skin: air / 255, bone: bone / 255, dense: tissueTop / 255 },
  };
}

export interface View3D {
  /** Camera position and axes in the block's own millimetre space; right and up are pre-scaled by the field of view. */
  eye: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
  /** Opacity rises from 0 at `lo` to 1 at `hi` (texture units). */
  lo: number;
  hi: number;
  color: Vec3;
  /** 0 = shaded surfaces, 1 = brightest value along the ray (an X-ray-like look). */
  mode: 0 | 1;
  /** Distance between samples along a ray, mm. Larger is faster and rougher. */
  stepMm: number;
}

const VERT = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG_CAST = `#version 300 es
precision highp float;
precision highp sampler3D;

uniform sampler3D uVol;
uniform sampler3D uTint;
uniform int uTinted;
uniform vec3 uSize;
uniform vec3 uVoxel;
uniform vec3 uEye;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uForward;
uniform vec3 uColor;
uniform vec2 uViewport;
uniform float uLo;
uniform float uHi;
uniform float uStep;
uniform float uRefStep;
uniform int uMode;
out vec4 outColor;

float value(vec3 p) {
  return texture(uVol, p / uSize).r;
}

void main() {
  vec2 ndc = gl_FragCoord.xy / uViewport * 2.0 - 1.0;
  vec3 dir = normalize(uForward + ndc.x * uRight + ndc.y * uUp);
  vec3 bg = mix(vec3(0.028, 0.032, 0.040), vec3(0.070, 0.080, 0.096), gl_FragCoord.y / uViewport.y);

  // Where the ray enters and leaves the block.
  vec3 inv = 1.0 / dir;
  vec3 a = (vec3(0.0) - uEye) * inv;
  vec3 b = (uSize - uEye) * inv;
  vec3 lo = min(a, b);
  vec3 hi = max(a, b);
  float near = max(max(lo.x, lo.y), max(lo.z, 0.0));
  float far = min(min(hi.x, hi.y), hi.z);
  if (far <= near) {
    outColor = vec4(bg, 1.0);
    return;
  }

  // Starting each ray at a slightly different depth turns stepping bands into fine grain.
  float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  float t = near + jitter * uStep;
  vec3 colour = vec3(0.0);
  float alpha = 0.0;
  float brightest = 0.0;

  for (int i = 0; i < 1600; i++) {
    if (t >= far || alpha > 0.985) break;
    vec3 p = uEye + dir * t;
    float v = value(p);
    if (uMode == 1) {
      brightest = max(brightest, v);
    } else {
      float o = smoothstep(uLo, uHi, v);
      if (o > 0.004) {
        // The surface faces down the density slope; light it from the camera.
        vec3 g = vec3(
          value(p + vec3(uVoxel.x, 0.0, 0.0)) - value(p - vec3(uVoxel.x, 0.0, 0.0)),
          value(p + vec3(0.0, uVoxel.y, 0.0)) - value(p - vec3(0.0, uVoxel.y, 0.0)),
          value(p + vec3(0.0, 0.0, uVoxel.z)) - value(p - vec3(0.0, 0.0, uVoxel.z))) / uVoxel;
        float len = length(g);
        vec3 n = len > 1e-6 ? -g / len : -dir;
        float facing = max(dot(n, -dir), 0.0);
        float depth = (t - near) / max(far - near, 1e-3);
        vec3 c = uColor * (0.20 + 0.80 * facing) * mix(1.0, 0.72, depth) + pow(facing, 48.0) * 0.16;
        // The part marked to go is shown in red.
        if (uTinted == 1) c = mix(c, vec3(1.0, 0.22, 0.2) * (0.35 + 0.65 * facing), 0.8 * texture(uTint, p / uSize).r);
        // Keep the look the same whatever the step size.
        o = 1.0 - pow(1.0 - o, uStep / uRefStep);
        colour += (1.0 - alpha) * o * c;
        alpha += (1.0 - alpha) * o;
      }
    }
    t += uStep;
  }

  if (uMode == 1) {
    float g = clamp((brightest - uLo) / max(uHi - uLo, 1e-4), 0.0, 1.0);
    outColor = vec4(vec3(g), 1.0);
    return;
  }
  outColor = vec4(colour + (1.0 - alpha) * bg, 1.0);
}`;

const FRAG_BLIT = `#version 300 es
precision highp float;
uniform sampler2D uImage;
uniform vec4 uRect;
out vec4 outColor;
void main() {
  outColor = texture(uImage, (gl_FragCoord.xy - uRect.xy) / uRect.zw);
}`;

function program(gl: WebGL2RenderingContext, frag: string): WebGLProgram {
  const make = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Shader failed to compile: ' + gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, make(gl.VERTEX_SHADER, VERT));
  gl.attachShader(p, make(gl.FRAGMENT_SHADER, frag));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Shader failed to link: ' + gl.getProgramInfoLog(p));
  return p;
}

export class VolumeRenderer {
  private cast!: WebGLProgram;
  private blitProgram!: WebGLProgram;
  private vao!: WebGLVertexArrayObject;
  private texture: WebGLTexture | null = null;
  private tint: WebGLTexture | null = null;
  private tintData: Uint8Array | null = null;
  private target: WebGLTexture | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private targetSize: [number, number] = [0, 0];
  private volume: Volume3D | null = null;

  constructor(private gl: WebGL2RenderingContext) {
    this.init();
  }

  /** Builds (or, after the GPU context was lost, rebuilds) everything that lives on the GPU. */
  init(): void {
    const gl = this.gl;
    this.cast = program(gl, FRAG_CAST);
    this.blitProgram = program(gl, FRAG_BLIT);
    this.vao = gl.createVertexArray()!;
    this.texture = this.tint = this.target = this.fbo = null;
    this.targetSize = [0, 0];
    if (this.volume) this.upload(this.volume);
    if (this.tintData) this.setTint(this.tintData);
  }

  setVolume(volume: Volume3D | null): void {
    const gl = this.gl;
    if (this.texture) gl.deleteTexture(this.texture);
    this.texture = null;
    this.volume = volume;
    if (volume) this.upload(volume);
  }

  /**
   * Marks part of the model to be drawn in red: one value for each voxel of the volume, 0 to 255
   * for none to full. Null takes the red away.
   */
  setTint(mask: Uint8Array | null): void {
    const gl = this.gl;
    if (this.tint) gl.deleteTexture(this.tint);
    this.tint = null;
    this.tintData = mask;
    const v = this.volume;
    if (!mask || !v) return;
    this.tint = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, this.tint);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, v.dims[0], v.dims[1], v.dims[2], 0, gl.RED, gl.UNSIGNED_BYTE, mask);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
    for (const side of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, side, gl.LINEAR);
    for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, wrap, gl.CLAMP_TO_EDGE);
  }

  private upload(v: Volume3D): void {
    const gl = this.gl;
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, this.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, v.dims[0], v.dims[1], v.dims[2], 0, gl.RED, gl.UNSIGNED_BYTE, v.data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  }

  /** Ray casts the view into the off-screen picture, `width` x `height` pixels. */
  render(view: View3D, width: number, height: number): void {
    const gl = this.gl;
    const v = this.volume;
    if (!v || !this.texture || width < 1 || height < 1) return;
    if (!this.target || this.targetSize[0] !== width || this.targetSize[1] !== height) {
      if (this.target) gl.deleteTexture(this.target);
      this.target = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.target);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.fbo ??= gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.target, 0);
      this.targetSize = [width, height];
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.cast);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, this.texture);
    const u = (name: string) => gl.getUniformLocation(this.cast, name);
    gl.uniform1i(u('uVol'), 0);
    // The second texture must always be a real one; without a tint it is the scan again, unused.
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.tint ?? this.texture);
    gl.uniform1i(u('uTint'), 1);
    gl.uniform1i(u('uTinted'), this.tint ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform3fv(u('uSize'), v.sizeMm);
    gl.uniform3fv(u('uVoxel'), v.voxelMm);
    gl.uniform3fv(u('uEye'), view.eye);
    gl.uniform3fv(u('uRight'), view.right);
    gl.uniform3fv(u('uUp'), view.up);
    gl.uniform3fv(u('uForward'), view.forward);
    gl.uniform3fv(u('uColor'), view.color);
    gl.uniform2f(u('uViewport'), width, height);
    gl.uniform1f(u('uLo'), view.lo);
    gl.uniform1f(u('uHi'), view.hi);
    gl.uniform1f(u('uStep'), view.stepMm);
    gl.uniform1f(u('uRefStep'), Math.min(...v.voxelMm) * 0.6);
    gl.uniform1i(u('uMode'), view.mode);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Copies the off-screen picture into a rectangle of the canvas (pixels, from the top-left). */
  blit(x: number, y: number, w: number, h: number, canvasHeight: number): void {
    const gl = this.gl;
    if (!this.target || w < 1 || h < 1) return;
    const bottom = canvasHeight - y - h;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.enable(gl.SCISSOR_TEST);
    gl.viewport(x, bottom, w, h);
    gl.scissor(x, bottom, w, h);
    gl.useProgram(this.blitProgram);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.target);
    gl.uniform1i(gl.getUniformLocation(this.blitProgram, 'uImage'), 0);
    gl.uniform4f(gl.getUniformLocation(this.blitProgram, 'uRect'), x, bottom, w, h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.SCISSOR_TEST);
  }
}
