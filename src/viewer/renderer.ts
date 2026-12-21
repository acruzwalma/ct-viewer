// WebGL2 slice renderer. Each view's current slice lives on the GPU as a 16-bit integer
// texture, so brightness/contrast and zooming never touch the CPU and no precision is lost.
// Interpolation is done in the shader on the raw values, before windowing.

import type { Slice } from '../volume';

const VERT = `#version 300 es
void main() {
  // One triangle that covers the viewport.
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp isampler2D;

uniform isampler2D uTex;
uniform vec2 uOrigin;      // view's top-left corner in framebuffer coordinates
uniform vec3 uRowX;        // view pixel -> texel x
uniform vec3 uRowY;        // view pixel -> texel y
uniform float uCenter;
uniform float uWidth;
uniform float uTexPerPx;   // > 1 when the image is being shrunk
uniform int uFilter;       // 0 nearest, 1 linear, 2 cubic
uniform bool uInvert;
out vec4 outColor;

ivec2 size;

float fetch(ivec2 q) {
  return float(texelFetch(uTex, clamp(q, ivec2(0), size - 1), 0).r);
}

float linear(vec2 t) {
  vec2 p = t - 0.5;
  vec2 b = floor(p);
  vec2 f = p - b;
  ivec2 i = ivec2(b);
  return mix(mix(fetch(i), fetch(i + ivec2(1, 0)), f.x),
             mix(fetch(i + ivec2(0, 1)), fetch(i + ivec2(1, 1)), f.x), f.y);
}

vec4 catmullRom(float f) {
  float f2 = f * f, f3 = f2 * f;
  return vec4(-0.5 * f3 + f2 - 0.5 * f,
               1.5 * f3 - 2.5 * f2 + 1.0,
              -1.5 * f3 + 2.0 * f2 + 0.5 * f,
               0.5 * f3 - 0.5 * f2);
}

float cubic(vec2 t) {
  vec2 p = t - 0.5;
  vec2 b = floor(p);
  vec2 f = p - b;
  ivec2 i = ivec2(b);
  vec4 wx = catmullRom(f.x);
  vec4 wy = catmullRom(f.y);
  float s = 0.0;
  for (int y = 0; y < 4; y++) {
    int r = y - 1;
    s += wy[y] * (wx.x * fetch(i + ivec2(-1, r)) + wx.y * fetch(i + ivec2(0, r)) +
                  wx.z * fetch(i + ivec2(1, r)) + wx.w * fetch(i + ivec2(2, r)));
  }
  return s;
}

void main() {
  size = textureSize(uTex, 0);
  vec2 p = vec2(gl_FragCoord.x - uOrigin.x, uOrigin.y - gl_FragCoord.y);
  vec2 t = vec2(dot(uRowX, vec3(p, 1.0)), dot(uRowY, vec3(p, 1.0)));
  if (t.x < 0.0 || t.y < 0.0 || t.x > float(size.x) || t.y > float(size.y)) {
    outColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  float v;
  if (uFilter == 0) {
    v = fetch(ivec2(floor(t)));
  } else if (uTexPerPx > 1.0) {
    // Shrinking: average several samples across the pixel so fine detail does not shimmer.
    int n = int(min(ceil(uTexPerPx), 4.0));
    vec2 dx = vec2(uRowX.x, uRowY.x);
    vec2 dy = vec2(uRowX.y, uRowY.y);
    float s = 0.0;
    for (int a = 0; a < n; a++) {
      for (int b = 0; b < n; b++) {
        vec2 o = (vec2(float(a), float(b)) + 0.5) / float(n) - 0.5;
        s += linear(t + o.x * dx + o.y * dy);
      }
    }
    v = s / float(n * n);
  } else if (uFilter == 2) {
    v = cubic(t);
  } else {
    v = linear(t);
  }
  float g = clamp((v - uCenter) / uWidth + 0.5, 0.0, 1.0);
  if (uInvert) g = 1.0 - g;
  outColor = vec4(g, g, g, 1.0);
}`;

export interface PaneDraw {
  slot: number;
  /** View rectangle in framebuffer pixels, measured from the top-left. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Affine map from view pixel (top-left origin) to texel coordinates. */
  rowX: [number, number, number];
  rowY: [number, number, number];
  texPerPx: number;
  /** Brightness window for this view alone; the shared settings apply when absent. */
  center?: number;
  width?: number;
}

export interface DrawSettings {
  center: number;
  width: number;
  filter: 0 | 1 | 2;
  invert: boolean;
}

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    throw new Error('Shader failed to compile: ' + gl.getShaderInfoLog(s));
  }
  return s;
}

export class SliceRenderer {
  private gl: WebGL2RenderingContext;
  private program!: WebGLProgram;
  private vao!: WebGLVertexArrayObject;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private textures: (WebGLTexture | null)[] = [];
  private sizes: [number, number][] = [];
  /** Set when the GPU context was lost and restored; the owner must re-upload every slice. */
  onRestore: (() => void) | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('This browser does not support WebGL2, which the viewer needs.');
    this.gl = gl;
    this.init();
    canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => {
      this.init();
      this.onRestore?.();
    });
  }

  private init(): void {
    const gl = this.gl;
    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error('Shader failed to link: ' + gl.getProgramInfoLog(program));
    }
    this.program = program;
    for (const name of ['uTex', 'uOrigin', 'uRowX', 'uRowY', 'uCenter', 'uWidth', 'uTexPerPx', 'uFilter', 'uInvert']) {
      this.uniforms[name] = gl.getUniformLocation(program, name);
    }
    this.vao = gl.createVertexArray()!;
    this.textures = [];
    this.sizes = [];
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
  }

  /** The GPU context, shared with the 3D view so both draw into the one canvas. */
  get context(): WebGL2RenderingContext {
    return this.gl;
  }

  upload(slot: number, slice: Slice): void {
    const gl = this.gl;
    let tex = this.textures[slot];
    if (!tex) {
      tex = gl.createTexture()!;
      this.textures[slot] = tex;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      // Integer textures cannot be filtered by the GPU; the shader interpolates instead.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, tex);
    }
    const size = this.sizes[slot];
    if (size && size[0] === slice.width && size[1] === slice.height) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, slice.width, slice.height, gl.RED_INTEGER, gl.SHORT, slice.data);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16I, slice.width, slice.height, 0, gl.RED_INTEGER, gl.SHORT, slice.data);
      this.sizes[slot] = [slice.width, slice.height];
    }
  }

  draw(panes: PaneDraw[], settings: DrawSettings): void {
    const gl = this.gl;
    const H = this.canvas.height;
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, this.canvas.width, H);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    const u = this.uniforms;
    gl.uniform1i(u.uTex, 0);
    gl.uniform1i(u.uFilter, settings.filter);
    gl.uniform1i(u.uInvert, settings.invert ? 1 : 0);
    gl.enable(gl.SCISSOR_TEST);

    for (const p of panes) {
      const tex = this.textures[p.slot];
      if (!tex || p.w <= 0 || p.h <= 0) continue;
      const bottom = H - p.y - p.h;
      gl.viewport(p.x, bottom, p.w, p.h);
      gl.scissor(p.x, bottom, p.w, p.h);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform2f(u.uOrigin, p.x, H - p.y);
      gl.uniform3f(u.uRowX, p.rowX[0], p.rowX[1], p.rowX[2]);
      gl.uniform3f(u.uRowY, p.rowY[0], p.rowY[1], p.rowY[2]);
      gl.uniform1f(u.uTexPerPx, p.texPerPx);
      gl.uniform1f(u.uCenter, p.center ?? settings.center);
      gl.uniform1f(u.uWidth, Math.max(1, p.width ?? settings.width));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.SCISSOR_TEST);
  }
}
