import { CELL_FLUID, CELL_SOLID } from './lbm-solver.js';

function buildLUT(stops) {
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let s0 = stops[0];
    let s1 = stops[stops.length - 1];
    for (let k = 0; k < stops.length - 1; k++) {
      if (t >= stops[k][0] && t <= stops[k + 1][0]) {
        s0 = stops[k];
        s1 = stops[k + 1];
        break;
      }
    }
    const span = Math.max(1e-6, s1[0] - s0[0]);
    const f = (t - s0[0]) / span;
    lut[i * 3] = Math.round(s0[1] + (s1[1] - s0[1]) * f);
    lut[i * 3 + 1] = Math.round(s0[2] + (s1[2] - s0[2]) * f);
    lut[i * 3 + 2] = Math.round(s0[3] + (s1[3] - s0[3]) * f);
  }
  return lut;
}

export const COLORMAPS = {
  // Default: Spotless Pure White background -> Graphite Grey (-ω) vs Jet Black (+ω) ink vortices
  'ink-white': buildLUT([
    [0.0, 96, 102, 110],
    [0.14, 128, 134, 142],
    [0.30, 182, 186, 192],
    [0.44, 255, 255, 255],
    [0.50, 255, 255, 255],
    [0.56, 255, 255, 255],
    [0.70, 145, 149, 155],
    [0.86, 42, 45, 50],
    [1.0, 6, 7, 9]
  ]),
  // Signature Editorial Palette: Malachite Jade (-ω) vs Saffron Ochre (+ω) on mineral obsidian
  'jade-ochre': buildLUT([
    [0.0, 214, 252, 232],
    [0.14, 26, 198, 138],
    [0.32, 13, 102, 88],
    [0.45, 9, 24, 24],
    [0.50, 7, 10, 11],
    [0.55, 32, 18, 12],
    [0.68, 178, 72, 28],
    [0.86, 238, 174, 48],
    [1.0, 254, 249, 212]
  ]),
  // Archival Hydrodynamics: Prussian Indigo (-ω) & Cinnabar Vermilion (+ω) on warm drafting parchment
  'archival-ink': buildLUT([
    [0.0, 14, 38, 74],
    [0.18, 36, 86, 138],
    [0.38, 148, 178, 204],
    [0.50, 243, 239, 230],
    [0.62, 232, 172, 156],
    [0.82, 188, 52, 38],
    [1.0, 96, 16, 18]
  ]),
  // Mineral Botanical: Amethyst Violet (-ω) vs Luminous Citrine (+ω) on deep plum-slate
  'plum-citrine': buildLUT([
    [0.0, 237, 233, 254],
    [0.15, 147, 94, 246],
    [0.33, 74, 34, 136],
    [0.45, 20, 14, 34],
    [0.50, 9, 9, 14],
    [0.55, 24, 26, 12],
    [0.70, 118, 148, 34],
    [0.86, 196, 232, 74],
    [1.0, 250, 254, 218]
  ]),
  // Sequential palette for Velocity Speed |u| (light grayscale ink for ink-white)
  'ink-speed': buildLUT([
    [0.0, 255, 255, 255],
    [0.28, 206, 210, 216],
    [0.56, 122, 128, 136],
    [0.82, 46, 50, 56],
    [1.0, 10, 11, 13]
  ]),
  // Sequential palette for Velocity Speed |u| (dark themes)
  copper: buildLUT([
    [0.0, 8, 10, 12],
    [0.22, 28, 46, 54],
    [0.46, 46, 112, 104],
    [0.70, 186, 132, 52],
    [0.88, 238, 194, 96],
    [1.0, 254, 248, 220]
  ])
};

const VERT_SRC = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// Catmull-Rom Bicubic upscaling + subtle unsharp filament crispness + vector-smooth anti-aliased solids
const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 outColor;

uniform sampler2D uField; // r: primary scalar, g: dyeA, b: dyeB, a: solid mask
uniform sampler2D uLut;   // 256x1 colormap
uniform vec2 uGridSize;
uniform int uMode;        // 0: vortex-smoke, 1: curl, 2: smoke, 3: speed, 4: pressure
uniform int uIsLightBg;   // 1 for cfd-rdbu
uniform float uSharpness; // 0.0..1.5 unsharp detail boost
uniform int uBicubic;     // 1 = Catmull-Rom bicubic, 0 = crisp nearest

vec4 catmullWeights(float t) {
  float t2 = t * t;
  float t3 = t2 * t;
  return vec4(
    -0.5 * t3 + t2 - 0.5 * t,
     1.5 * t3 - 2.5 * t2 + 1.0,
    -1.5 * t3 + 2.0 * t2 + 0.5 * t,
     0.5 * t3 - 0.5 * t2
  );
}

vec4 sampleBicubic(vec2 uv) {
  vec2 texCoord = uv * uGridSize - 0.5;
  vec2 f = fract(texCoord);
  vec2 base = (floor(texCoord) + 0.5) / uGridSize;
  vec2 stepPx = 1.0 / uGridSize;

  vec4 wx = catmullWeights(f.x);
  vec4 wy = catmullWeights(f.y);

  vec4 res = vec4(0.0);
  for (int j = -1; j <= 2; j++) {
    vec4 rowSum = vec4(0.0);
    float yOff = float(j) * stepPx.y;
    rowSum += texture(uField, base + vec2(-stepPx.x, yOff)) * wx.x;
    rowSum += texture(uField, base + vec2( 0.0,      yOff)) * wx.y;
    rowSum += texture(uField, base + vec2( stepPx.x, yOff)) * wx.z;
    rowSum += texture(uField, base + vec2( 2.0 * stepPx.x, yOff)) * wx.w;
    float wj = (j == -1) ? wy.x : (j == 0) ? wy.y : (j == 1) ? wy.z : wy.w;
    res += rowSum * wj;
  }
  return clamp(res, 0.0, 1.0);
}

void main() {
  vec2 stepPx = 1.0 / uGridSize;
  vec4 s = (uBicubic == 1) ? sampleBicubic(vUv) : texture(uField, vUv);

  // Subtle Laplacian unsharp mask on fluid scalar & dye channels for razor-sharp vortex spirals
  if (uSharpness > 0.01 && uBicubic == 1) {
    vec4 nL = texture(uField, vUv - vec2(stepPx.x, 0.0));
    vec4 nR = texture(uField, vUv + vec2(stepPx.x, 0.0));
    vec4 nU = texture(uField, vUv - vec2(0.0, stepPx.y));
    vec4 nD = texture(uField, vUv + vec2(0.0, stepPx.y));
    vec3 avg = 0.25 * (nL.rgb + nR.rgb + nU.rgb + nD.rgb);
    // Avoid ringing across solid boundaries
    float nearSolid = max(max(nL.a, nR.a), max(nU.a, nD.a));
    float mask = 1.0 - smoothstep(0.15, 0.55, nearSolid);
    s.rgb = clamp(s.rgb + (s.rgb - avg) * (0.65 * uSharpness) * mask, 0.0, 1.0);
  }

  float scalar = s.r;
  float dyeA = s.g;
  float dyeB = s.b;
  float solidField = s.a;

  // Fluid color mapping
  vec3 fluidCol;
  if (uMode == 2) {
    // Wind-tunnel smoke mode: India ink on white paper for light themes, glowing filaments on dark
    float a = pow(clamp(dyeA * 1.18, 0.0, 1.0), 0.85);
    float b = pow(clamp(dyeB * 1.18, 0.0, 1.0), 0.85);
    float curlMag = abs(scalar - 0.5) * 2.0;
    if (uIsLightBg == 1) {
      float ink = clamp(a * 0.88 + b * 0.56 + curlMag * 0.22, 0.0, 1.0);
      fluidCol = mix(vec3(1.0), vec3(0.05, 0.06, 0.07), ink);
    } else {
      vec3 baseBg = vec3(0.024, 0.034, 0.036);
      vec3 colA = vec3(0.94, 0.68, 0.18);
      vec3 colB = vec3(0.11, 0.78, 0.56);
      vec3 coreHighlight = vec3(1.0, 0.98, 0.90) * pow(max(a, b), 2.4) * 0.24;
      fluidCol = baseBg + colA * a + colB * b + coreHighlight + vec3(0.05, 0.09, 0.08) * curlMag;
    }
  } else {
    fluidCol = texture(uLut, vec2(scalar, 0.5)).rgb;

    // Subtle crisp relief along strong vorticity gradients so spiral layers pop
    if (uMode == 0 || uMode == 1) {
      float gx = texture(uField, vUv + vec2(stepPx.x, 0.0)).r - texture(uField, vUv - vec2(stepPx.x, 0.0)).r;
      float gy = texture(uField, vUv + vec2(0.0, stepPx.y)).r - texture(uField, vUv - vec2(0.0, stepPx.y)).r;
      float grad = length(vec2(gx, gy));
      if (uIsLightBg == 0) {
        float relief = clamp((gx - gy) * 0.45 + grad * 0.28, -0.15, 0.25) * uSharpness;
        fluidCol = clamp(fluidCol * (1.0 + relief * 0.85) + vec3(grad * 0.08 * uSharpness), 0.0, 1.0);
      } else {
        // Subtle dark ink-edge crispness on white paper
        fluidCol = clamp(fluidCol - vec3(grad * 0.14 * uSharpness), 0.0, 1.0);
      }
    }

    // Mode 0: Vorticity + Crisp Smoke Ribbons overlay
    if (uMode == 0) {
      float a = pow(clamp(dyeA, 0.0, 1.0), 1.15);
      float b = pow(clamp(dyeB, 0.0, 1.0), 1.15);
      if (uIsLightBg == 1) {
        float sInk = clamp(a * 0.52 + b * 0.32, 0.0, 0.75);
        fluidCol = mix(fluidCol, vec3(0.07, 0.08, 0.10), sInk);
      } else {
        fluidCol += vec3(0.36, 0.28, 0.10) * a + vec3(0.06, 0.32, 0.24) * b;
      }
    }
  }

  // Vector-smooth anti-aliased solid obstacle contour
  float fw = max(fwidth(solidField), 0.04);
  float solidAlpha = smoothstep(0.48 - fw, 0.48 + fw, solidField);
  if (solidAlpha > 0.001) {
    vec2 px = gl_FragCoord.xy;
    float grain = (mod(floor(px.x + px.y), 4.0) < 1.0) ? 0.025 : 0.0;
    vec3 solidBody = (uIsLightBg == 1)
      ? vec3(0.11, 0.12, 0.13) + vec3(grain)
      : vec3(0.11, 0.13, 0.13) + vec3(grain);
    float rim = smoothstep(0.45, 0.56, solidField) * (1.0 - smoothstep(0.60, 0.84, solidField));
    vec3 rimCol = (uIsLightBg == 1) ? vec3(0.02, 0.02, 0.03) : vec3(0.84, 0.88, 0.82);
    vec3 solidCol = mix(solidBody, rimCol, rim * 0.90);
    fluidCol = mix(fluidCol, solidCol, solidAlpha);
  }

  outColor = vec4(clamp(fluidCol, 0.0, 1.0), 1.0);
}`;

export class VortexRenderer {
  constructor(canvas, overlayCanvas) {
    this.canvas = canvas;
    this.overlayCanvas = overlayCanvas;
    this.oCtx = overlayCanvas.getContext('2d');

    // Display settings
    this.fieldMode = 'curl'; // vortex-smoke | curl | smoke | speed | pressure
    this.colormap = 'ink-white';
    this.contrast = 1.45;
    this.sharpness = 0.95;
    this.showParticles = false;
    this.showVectors = false;
    this.showMesh = false;
    this.showLoupe = true; // Highlights D2Q9 meshing & discrete calculus right on the canvas!
    this.smoothUpscale = true;

    this.nx = 0;
    this.ny = 0;
    this.packBuf = null;
    this.lutRGBA = new Uint8Array(256 * 4);
    this.activeLutKey = '';

    // Initialize WebGL2 (with seamless 2D Canvas fallback)
    this.gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      preserveDrawingBuffer: true // enables crisp PNG snapshot export
    });

    if (this.gl) {
      this._initWebGL();
    } else {
      this.ctx2d = canvas.getContext('2d', { alpha: false });
      this.offCanvas = document.createElement('canvas');
      this.offCtx = this.offCanvas.getContext('2d');
      this.imgData = null;
    }
  }

  _compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.error('Shader compile error:', gl.getShaderInfoLog(sh));
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  _initWebGL() {
    const gl = this.gl;
    const vs = this._compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = this._compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) {
      this.gl = null;
      return;
    }

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error('Program link error:', gl.getProgramInfoLog(prog));
      this.gl = null;
      return;
    }
    this.prog = prog;
    gl.useProgram(prog);

    // Fullscreen quad
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.vao = vao;

    // Field texture (RGBA8)
    this.fieldTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fieldTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    // Colormap LUT texture (256x1 RGBA8)
    this.lutTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    this.uField = gl.getUniformLocation(prog, 'uField');
    this.uLut = gl.getUniformLocation(prog, 'uLut');
    this.uGridSize = gl.getUniformLocation(prog, 'uGridSize');
    this.uMode = gl.getUniformLocation(prog, 'uMode');
    this.uIsLightBg = gl.getUniformLocation(prog, 'uIsLightBg');
    this.uSharpness = gl.getUniformLocation(prog, 'uSharpness');
    this.uBicubic = gl.getUniformLocation(prog, 'uBicubic');

    gl.uniform1i(this.uField, 0);
    gl.uniform1i(this.uLut, 1);
  }

  isLightColormap() {
    return this.colormap === 'ink-white' || this.colormap === 'archival-ink';
  }

  _uploadLUTIfNeeded(lutKey) {
    if (this.activeLutKey === lutKey) return;
    this.activeLutKey = lutKey;
    const lut = COLORMAPS[lutKey] || COLORMAPS['ink-white'];
    for (let i = 0; i < 256; i++) {
      this.lutRGBA[i * 4] = lut[i * 3];
      this.lutRGBA[i * 4 + 1] = lut[i * 3 + 1];
      this.lutRGBA[i * 4 + 2] = lut[i * 3 + 2];
      this.lutRGBA[i * 4 + 3] = 255;
    }
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.lutRGBA);
  }

  _syncGrid(nx, ny) {
    if (this.nx === nx && this.ny === ny) return;
    this.nx = nx;
    this.ny = ny;
    this.packBuf = new Uint8Array(nx * ny * 4);
    if (this.gl) {
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.fieldTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, nx, ny, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.packBuf);
    } else if (this.offCanvas) {
      this.offCanvas.width = nx;
      this.offCanvas.height = ny;
      this.imgData = this.offCtx.createImageData(nx, ny);
    }
  }

  render(solver, preview = null) {
    const nx = solver.nx;
    const ny = solver.ny;
    this._syncGrid(nx, ny);
    solver.computeCurl();

    if (this.gl) {
      this._renderWebGL(solver);
    } else {
      this._renderCanvas2D(solver);
    }

    // Crisp HiDPI 2D Overlay (particles, vectors, interactive shape ghosting)
    const oCtx = this.oCtx;
    const cw = this.overlayCanvas.width;
    const ch = this.overlayCanvas.height;
    oCtx.clearRect(0, 0, cw, ch);

    const sx = cw / nx;
    const sy = ch / ny;

    if (this.showMesh) {
      this._drawMeshOverlay(oCtx, solver, sx, sy);
    }
    if (this.showVectors) {
      this._drawVectors(oCtx, solver, sx, sy);
    }
    if (this.showParticles) {
      this._drawParticles(oCtx, solver, sx, sy);
    }
    if (this.showLoupe && preview && preview.loupeCell) {
      this._drawMeshLoupe(oCtx, solver, sx, sy, preview.loupeCell.x, preview.loupeCell.y);
    }
    if (preview) {
      this._drawPreview(oCtx, solver, sx, sy, preview);
    }
  }

  _renderWebGL(solver) {
    const gl = this.gl;
    const nx = solver.nx;
    const ny = solver.ny;
    const n = nx * ny;
    const buf = this.packBuf;

    const solid = solver.solid;
    const curl = solver.curl;
    const ux = solver.ux;
    const uy = solver.uy;
    const rho = solver.rho;
    const dyeA = solver.dyeA;
    const dyeB = solver.dyeB;

    const mode = this.fieldMode;
    const curlGain = 36.0 * this.contrast;
    const speedScale = 1.0 / Math.max(0.08, Math.abs(solver.inletSpeed) * 1.6);
    const pGain = 68.0 * this.contrast;

    // Pack R = scalar, G = dyeA, B = dyeB, A = solid mask (0 or 255)
    // Uses fast algebraic sigmoid x/(1+|x|) instead of Math.tanh (~12x faster in V8!)
    if (mode === 'speed') {
      for (let i = 0; i < n; i++) {
        const p = i << 2;
        if (solid[i] === CELL_SOLID) {
          buf[p] = 128; buf[p + 1] = 0; buf[p + 2] = 0; buf[p + 3] = 255;
          continue;
        }
        const u = ux[i], v = uy[i];
        const sp = Math.sqrt(u * u + v * v) * speedScale;
        const s = sp >= 1.0 ? 1.0 : sp;
        buf[p] = (s * 255) | 0;
        buf[p + 1] = 0;
        buf[p + 2] = 0;
        buf[p + 3] = 0;
      }
    } else if (mode === 'pressure') {
      const pg = pGain * 1.35;
      for (let i = 0; i < n; i++) {
        const p = i << 2;
        if (solid[i] === CELL_SOLID) {
          buf[p] = 128; buf[p + 1] = 0; buf[p + 2] = 0; buf[p + 3] = 255;
          continue;
        }
        const x = (rho[i] - 1.0) * pg;
        const scalar = 0.5 + 0.5 * (x / (1.0 + (x < 0 ? -x : x)));
        buf[p] = (scalar * 255) | 0;
        buf[p + 1] = 0;
        buf[p + 2] = 0;
        buf[p + 3] = 0;
      }
    } else if (mode === 'curl') {
      const cg = curlGain * 1.45;
      for (let i = 0; i < n; i++) {
        const p = i << 2;
        if (solid[i] === CELL_SOLID) {
          buf[p] = 128; buf[p + 1] = 0; buf[p + 2] = 0; buf[p + 3] = 255;
          continue;
        }
        const x = curl[i] * cg;
        const scalar = 0.5 + 0.5 * (x / (1.0 + (x < 0 ? -x : x)));
        buf[p] = (scalar * 255) | 0;
        buf[p + 1] = 0;
        buf[p + 2] = 0;
        buf[p + 3] = 0;
      }
    } else {
      const cg = curlGain * 1.45;
      for (let i = 0; i < n; i++) {
        const p = i << 2;
        if (solid[i] === CELL_SOLID) {
          buf[p] = 128; buf[p + 1] = 0; buf[p + 2] = 0; buf[p + 3] = 255;
          continue;
        }
        const x = curl[i] * cg;
        const scalar = 0.5 + 0.5 * (x / (1.0 + (x < 0 ? -x : x)));
        buf[p] = (scalar * 255) | 0;
        const da = (dyeA[i] * 255) | 0;
        const db = (dyeB[i] * 255) | 0;
        buf[p + 1] = da > 255 ? 255 : da;
        buf[p + 2] = db > 255 ? 255 : db;
        buf[p + 3] = 0;
      }
    }

    const lutKey = mode === 'speed' ? (this.isLightColormap() ? 'ink-speed' : 'copper') : this.colormap;
    this._uploadLUTIfNeeded(lutKey);

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fieldTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, this.smoothUpscale ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, this.smoothUpscale ? gl.LINEAR : gl.NEAREST);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, nx, ny, gl.RGBA, gl.UNSIGNED_BYTE, buf);

    const modeId =
      mode === 'vortex-smoke' ? 0 :
      mode === 'curl' ? 1 :
      mode === 'smoke' ? 2 :
      mode === 'speed' ? 3 : 4;

    gl.uniform2f(this.uGridSize, nx, ny);
    gl.uniform1i(this.uMode, modeId);
    gl.uniform1i(this.uIsLightBg, this.isLightColormap() ? 1 : 0);
    gl.uniform1f(this.uSharpness, this.sharpness);
    gl.uniform1i(this.uBicubic, this.smoothUpscale ? 1 : 0);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  _renderCanvas2D(solver) {
    // Fallback if WebGL2 is unavailable
    const nx = solver.nx, ny = solver.ny;
    const data = this.imgData.data;
    const lut = COLORMAPS[this.colormap] || COLORMAPS['ink-white'];
    const curlGain = 36.0 * this.contrast;

    for (let i = 0; i < nx * ny; i++) {
      const p = i * 4;
      if (solver.solid[i] === CELL_SOLID) {
        data[p] = 42; data[p + 1] = 48; data[p + 2] = 62; data[p + 3] = 255;
        continue;
      }
      const v = 0.5 + 0.5 * Math.tanh(solver.curl[i] * curlGain);
      const li = (Math.max(0, Math.min(1, v)) * 255) | 0;
      data[p] = lut[li * 3];
      data[p + 1] = lut[li * 3 + 1];
      data[p + 2] = lut[li * 3 + 2];
      data[p + 3] = 255;
    }
    this.offCtx.putImageData(this.imgData, 0, 0);
    this.ctx2d.imageSmoothingEnabled = this.smoothUpscale;
    this.ctx2d.drawImage(this.offCanvas, 0, 0, this.canvas.width, this.canvas.height);
  }

  _drawParticles(ctx, solver, sx, sy) {
    const count = solver.numParticles;
    const px = solver.px;
    const py = solver.py;
    const pPrevX = solver.pPrevX;
    const pPrevY = solver.pPrevY;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1.0, Math.min(sx, sy) * 0.34);
    ctx.strokeStyle = this.isLightColormap()
      ? 'rgba(15, 23, 42, 0.55)'
      : 'rgba(241, 248, 255, 0.58)';

    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const x = px[i], y = py[i];
      const ox = pPrevX[i], oy = pPrevY[i];
      const dx = x - ox, dy = y - oy;
      if (dx * dx + dy * dy > 25) continue;
      const x1 = (x + 0.5) * sx, y1 = (y + 0.5) * sy;
      const x0 = (ox - dx * 2.0 + 0.5) * sx, y0 = (oy - dy * 2.0 + 0.5) * sy;
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1 + 0.3, y1 + 0.3);
    }
    ctx.stroke();
    ctx.restore();
  }

  _drawVectors(ctx, solver, sx, sy) {
    const nx = solver.nx, ny = solver.ny;
    const ux = solver.ux, uy = solver.uy, solid = solver.solid;
    const stride = Math.max(12, Math.round(nx / 32));
    const scale = (stride * Math.min(sx, sy)) / Math.max(0.06, Math.abs(solver.inletSpeed) * 1.4);

    ctx.save();
    ctx.strokeStyle = this.isLightColormap()
      ? 'rgba(15, 23, 42, 0.62)'
      : 'rgba(255, 255, 255, 0.52)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();

    for (let y = stride >> 1; y < ny - 1; y += stride) {
      for (let x = stride >> 1; x < nx - 1; x += stride) {
        const idx = y * nx + x;
        if (solid[idx] === CELL_SOLID) continue;
        const vx = ux[idx], vy = uy[idx];
        const mag = Math.hypot(vx, vy);
        if (mag < 0.002) continue;

        const len = Math.min(stride * Math.min(sx, sy) * 0.85, mag * scale);
        const dx = (vx / mag) * len, dy = (vy / mag) * len;
        const cx = (x + 0.5) * sx, cy = (y + 0.5) * sy;
        const ex = cx + dx, ey = cy + dy;

        ctx.moveTo(cx, cy);
        ctx.lineTo(ex, ey);
        const ah = Math.min(4.2, len * 0.34);
        const uxN = dx / len, uyN = dy / len;
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - uxN * ah - uyN * ah * 0.52, ey - uyN * ah + uxN * ah * 0.52);
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - uxN * ah + uyN * ah * 0.52, ey - uyN * ah - uxN * ah * 0.52);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Renders the uniform Cartesian D2Q9 mesh grid + highlighted bounce-back boundary cells.
   */
  _drawMeshOverlay(ctx, solver, sx, sy) {
    const nx = solver.nx;
    const ny = solver.ny;
    const cw = this.overlayCanvas.width;
    const ch = this.overlayCanvas.height;
    const isLight = this.isLightColormap();

    ctx.save();
    // Minor lattice lines every 4 cells, major block lines every 16 cells
    const minorStep = 4;
    const majorStep = 16;

    ctx.lineWidth = 1;
    ctx.strokeStyle = isLight ? 'rgba(15, 23, 32, 0.10)' : 'rgba(214, 252, 232, 0.09)';
    ctx.beginPath();
    for (let x = minorStep; x < nx; x += minorStep) {
      if (x % majorStep === 0) continue;
      const px = Math.round(x * sx) + 0.5;
      ctx.moveTo(px, 0);
      ctx.lineTo(px, ch);
    }
    for (let y = minorStep; y < ny; y += minorStep) {
      if (y % majorStep === 0) continue;
      const py = Math.round(y * sy) + 0.5;
      ctx.moveTo(0, py);
      ctx.lineTo(cw, py);
    }
    ctx.stroke();

    ctx.strokeStyle = isLight ? 'rgba(30, 58, 95, 0.24)' : 'rgba(238, 174, 48, 0.20)';
    ctx.beginPath();
    for (let x = majorStep; x < nx; x += majorStep) {
      const px = Math.round(x * sx) + 0.5;
      ctx.moveTo(px, 0);
      ctx.lineTo(px, ch);
    }
    for (let y = majorStep; y < ny; y += majorStep) {
      const py = Math.round(y * sy) + 0.5;
      ctx.moveTo(0, py);
      ctx.lineTo(cw, py);
    }
    ctx.stroke();

    // Highlight exact fluid-solid bounce-back boundary links in saffron-gold
    const solid = solver.solid;
    ctx.strokeStyle = isLight ? 'rgba(188, 52, 38, 0.85)' : 'rgba(244, 196, 78, 0.85)';
    ctx.lineWidth = Math.max(1.2, sx * 0.45);
    ctx.beginPath();
    for (let y = 1; y < ny - 1; y++) {
      const row = y * nx;
      for (let x = 1; x < nx - 1; x++) {
        if (solid[row + x] !== CELL_SOLID) continue;
        if (solid[row + x - 1] === CELL_FLUID) {
          ctx.moveTo(x * sx, y * sy);
          ctx.lineTo(x * sx, (y + 1) * sy);
        }
        if (solid[row + x + 1] === CELL_FLUID) {
          ctx.moveTo((x + 1) * sx, y * sy);
          ctx.lineTo((x + 1) * sx, (y + 1) * sy);
        }
        if (solid[row - nx + x] === CELL_FLUID) {
          ctx.moveTo(x * sx, y * sy);
          ctx.lineTo((x + 1) * sx, y * sy);
        }
        if (solid[row + nx + x] === CELL_FLUID) {
          ctx.moveTo(x * sx, (y + 1) * sy);
          ctx.lineTo((x + 1) * sx, (y + 1) * sy);
        }
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  /**
   * 10x Optical Lattice Microscope Loupe drawn directly on the simulation canvas:
   * Reveals the exact discrete D2Q9 Cartesian mesh, stairstep bounce-back boundary links,
   * local velocity arrows, and the 9 discrete population vectors at the inspected cell.
   */
  _drawMeshLoupe(ctx, solver, sx, sy, targetX, targetY) {
    const cw = this.overlayCanvas.width;
    const ch = this.overlayCanvas.height;
    // Hide loupe if canvas is too tiny (e.g. compact mobile viewport) to avoid crowding the wake
    if (cw < 520 || ch < 220) return;

    const nx = solver.nx;
    const ny = solver.ny;
    const cx = Math.max(6, Math.min(nx - 7, targetX | 0));
    const cy = Math.max(6, Math.min(ny - 7, targetY | 0));

    const halfCells = 5; // 11 x 11 cell window
    const gridCells = halfCells * 2 + 1;
    const boxSize = Math.round(Math.min(ch * 0.44, cw * 0.21, 186));
    const cellPx = boxSize / gridCells;
    const margin = Math.round(Math.max(12, cw * 0.015));

    // Anchor loupe in the upper-right corner (or upper-left if target is on the far right)
    const targetScreenX = (cx + 0.5) * sx;
    const targetScreenY = (cy + 0.5) * sy;
    const placeLeft = targetScreenX > cw * 0.68 && targetScreenY < ch * 0.55;
    const lx = placeLeft ? margin : cw - boxSize - margin;
    const ly = margin;

    ctx.save();

    const isLight = this.isLightColormap();
    // 1. Target reticle box on the actual fluid field
    const retW = gridCells * sx;
    const retH = gridCells * sy;
    const retX = (cx - halfCells) * sx;
    const retY = (cy - halfCells) * sy;

    ctx.strokeStyle = isLight ? 'rgba(15, 23, 32, 0.85)' : 'rgba(238, 174, 48, 0.92)';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(retX, retY, retW, retH);

    // Subtle callout leader line connecting reticle to loupe frame
    const anchorX = placeLeft ? lx + boxSize : lx;
    const anchorY = ly + boxSize * 0.5;
    const fromX = placeLeft ? retX : retX + retW;
    const fromY = retY + retH * 0.5;
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = isLight ? 'rgba(15, 23, 32, 0.52)' : 'rgba(238, 174, 48, 0.62)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(fromX, fromY);
    ctx.lineTo(anchorX, anchorY);
    ctx.stroke();
    ctx.setLineDash([]);

    // 2. Loupe frame backdrop & clipping
    const headerH = 22;
    ctx.fillStyle = isLight ? 'rgba(24, 27, 31, 0.94)' : 'rgba(8, 12, 13, 0.92)';
    ctx.strokeStyle = isLight ? 'rgba(15, 23, 32, 0.85)' : 'rgba(238, 174, 48, 0.72)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(lx - 1, ly - 1, boxSize + 2, boxSize + headerH + 2, 7);
    ctx.fill();
    ctx.stroke();

    // Header label
    ctx.fillStyle = isLight ? '#f4f6f8' : '#e8dfc5';
    ctx.font = `600 ${Math.max(10, Math.round(cw * 0.0095))}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.textBaseline = 'middle';
    ctx.fillText(`D2Q9 MESH (${cx},${cy})`, lx + 7, ly + headerH * 0.5);

    const gx0 = lx;
    const gy0 = ly + headerH;
    const lut = COLORMAPS[this.colormap] || COLORMAPS['ink-white'];
    const cg = 36.0 * this.contrast * 1.45;
    const velScale = cellPx * 4.2;

    // 3. Draw magnified 11x11 discrete Cartesian cells
    for (let dy = -halfCells; dy <= halfCells; dy++) {
      const y = cy + dy;
      const row = y * nx;
      for (let dx = -halfCells; dx <= halfCells; dx++) {
        const x = cx + dx;
        const idx = row + x;
        const px = gx0 + (dx + halfCells) * cellPx;
        const py = gy0 + (dy + halfCells) * cellPx;

        if (solver.solid[idx] === CELL_SOLID) {
          ctx.fillStyle = '#252b2c';
          ctx.fillRect(px, py, cellPx, cellPx);
          ctx.strokeStyle = 'rgba(220, 232, 224, 0.18)';
          ctx.lineWidth = 0.8;
          ctx.beginPath();
          ctx.moveTo(px + 2, py + cellPx - 2);
          ctx.lineTo(px + cellPx - 2, py + 2);
          ctx.stroke();
        } else {
          const val = solver.curl[idx] * cg;
          const s = 0.5 + 0.5 * (val / (1.0 + Math.abs(val)));
          const li = Math.max(0, Math.min(255, (s * 255) | 0));
          ctx.fillStyle = `rgb(${lut[li * 3]},${lut[li * 3 + 1]},${lut[li * 3 + 2]})`;
          ctx.fillRect(px, py, cellPx, cellPx);
        }

        // Crisp 1px Cartesian mesh line
        ctx.strokeStyle = isLight ? 'rgba(15, 23, 32, 0.16)' : 'rgba(255, 255, 255, 0.13)';
        ctx.lineWidth = 0.7;
        ctx.strokeRect(px, py, cellPx, cellPx);

        // Local velocity vector arrow inside each fluid cell
        if (solver.solid[idx] === CELL_FLUID) {
          const vx = solver.ux[idx];
          const vy = solver.uy[idx];
          const mag = Math.hypot(vx, vy);
          if (mag > 0.004) {
            const len = Math.min(cellPx * 0.44, mag * velScale);
            const mx = px + cellPx * 0.5;
            const my = py + cellPx * 0.5;
            const ex = mx + (vx / mag) * len;
            const ey = my + (vy / mag) * len;
            const isDarkCell = isLight && Math.abs(solver.curl[idx] * cg) > 1.2;
            ctx.strokeStyle = isLight
              ? (isDarkCell ? 'rgba(255, 255, 255, 0.86)' : 'rgba(15, 23, 32, 0.78)')
              : 'rgba(254, 252, 232, 0.78)';
            ctx.lineWidth = 1.0;
            ctx.beginPath();
            ctx.moveTo(mx, my);
            ctx.lineTo(ex, ey);
            ctx.stroke();
          }
        }
      }
    }

    // 4. Highlight exact halfway bounce-back wall segments inside the loupe in bright gold
    ctx.strokeStyle = '#f5be49';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let dy = -halfCells; dy <= halfCells; dy++) {
      const y = cy + dy;
      const row = y * nx;
      for (let dx = -halfCells; dx <= halfCells; dx++) {
        const x = cx + dx;
        if (solver.solid[row + x] !== CELL_SOLID) continue;
        const px = gx0 + (dx + halfCells) * cellPx;
        const py = gy0 + (dy + halfCells) * cellPx;
        if (x > 0 && solver.solid[row + x - 1] === CELL_FLUID) {
          ctx.moveTo(px, py); ctx.lineTo(px, py + cellPx);
        }
        if (x < nx - 1 && solver.solid[row + x + 1] === CELL_FLUID) {
          ctx.moveTo(px + cellPx, py); ctx.lineTo(px + cellPx, py + cellPx);
        }
        if (y > 0 && solver.solid[row - nx + x] === CELL_FLUID) {
          ctx.moveTo(px, py); ctx.lineTo(px + cellPx, py);
        }
        if (y < ny - 1 && solver.solid[row + nx + x] === CELL_FLUID) {
          ctx.moveTo(px, py + cellPx); ctx.lineTo(px + cellPx, py + cellPx);
        }
      }
    }
    ctx.stroke();

    // 5. Center inspected cell highlight square
    const cpx = gx0 + halfCells * cellPx;
    const cpy = gy0 + halfCells * cellPx;
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 1.8;
    ctx.strokeRect(cpx, cpy, cellPx, cellPx);

    ctx.restore();
  }

  _drawPreview(ctx, solver, sx, sy, preview) {
    if (!preview || preview.tool === 'view') return;
    ctx.save();

    if (preview.symmetry && preview.symmetry !== 'none') {
      ctx.setLineDash([4, 5]);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.34)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (preview.symmetry === 'y' || preview.symmetry === 'xy') {
        const my = this.overlayCanvas.height * 0.5;
        ctx.moveTo(0, my);
        ctx.lineTo(this.overlayCanvas.width, my);
      }
      if (preview.symmetry === 'x' || preview.symmetry === 'xy') {
        const mx = this.overlayCanvas.width * 0.5;
        ctx.moveTo(mx, 0);
        ctx.lineTo(mx, this.overlayCanvas.height);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const strokeMap = {
      solid: 'rgba(226, 232, 240, 0.92)',
      erase: 'rgba(248, 113, 113, 0.92)',
      vortex: 'rgba(251, 146, 60, 0.95)',
      jet: 'rgba(56, 189, 248, 0.95)',
      dye: 'rgba(232, 121, 249, 0.95)'
    };
    ctx.strokeStyle = strokeMap[preview.tool] || 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 1.6;

    const isShapeTool = (preview.tool === 'solid' || preview.tool === 'erase') && preview.shape !== 'brush';
    if (preview.dragging && isShapeTool) {
      const x0 = (preview.startX + 0.5) * sx;
      const y0 = (preview.startY + 0.5) * sy;
      const x1 = (preview.curX + 0.5) * sx;
      const y1 = (preview.curY + 0.5) * sy;

      ctx.beginPath();
      if (preview.shape === 'line') {
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
      } else if (preview.shape === 'circle' || preview.shape === 'ring') {
        const r = Math.hypot(x1 - x0, y1 - y0);
        ctx.arc(x0, y0, r, 0, Math.PI * 2);
        if (preview.shape === 'ring' && r > 6) {
          ctx.moveTo(x0 + r * 0.65, y0);
          ctx.arc(x0, y0, r * 0.65, 0, Math.PI * 2);
        }
      } else if (preview.shape === 'rect') {
        ctx.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      } else if (preview.shape === 'airfoil') {
        const chord = Math.max(18, Math.hypot(x1 - x0, y1 - y0));
        const angle = Math.atan2(y1 - y0, x1 - x0);
        const cx = (x0 + x1) * 0.5;
        const cy = (y0 + y1) * 0.5;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(angle);
        ctx.ellipse(0, 0, chord * 0.5, chord * 0.095, 0, 0, Math.PI * 2);
        ctx.moveTo(-chord * 0.5, 0);
        ctx.lineTo(chord * 0.5, 0);
        ctx.restore();
      } else if (preview.shape === 'star') {
        const r = Math.hypot(x1 - x0, y1 - y0);
        const angle0 = Math.atan2(y1 - y0, x1 - x0);
        const pts = preview.starPoints || 8;
        for (let i = 0; i <= pts * 12; i++) {
          const theta = (i / (pts * 12)) * Math.PI * 2;
          const wave = 0.5 + 0.5 * Math.cos(pts * theta);
          const rr = r * (0.45 + 0.55 * Math.pow(wave, 1.35));
          const px_ = x0 + Math.cos(theta + angle0) * rr;
          const py_ = y0 + Math.sin(theta + angle0) * rr;
          if (i === 0) ctx.moveTo(px_, py_);
          else ctx.lineTo(px_, py_);
        }
      } else if (preview.shape === 'diamond') {
        const rx = Math.abs(x1 - x0);
        const ry = Math.abs(y1 - y0);
        ctx.moveTo(x0, y0 - ry);
        ctx.lineTo(x0 + rx, y0);
        ctx.lineTo(x0, y0 + ry);
        ctx.lineTo(x0 - rx, y0);
        ctx.closePath();
      }
      ctx.stroke();
    } else if (preview.hovering) {
      const cx = (preview.curX + 0.5) * sx;
      const cy = (preview.curY + 0.5) * sy;
      const r = Math.max(3, preview.radius * Math.min(sx, sy));
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();
  }
}
