/**
 * 2D Navier-Stokes Lattice Boltzmann Method (D2Q9) Vortex Solver
 * - Collision: Two-Relaxation-Time (TRT, Lambda = 1/4) + fast-path Smagorinsky LES
 * - Boundaries: Exact Zou-He velocity inlet (with corner damping), Zou-He pressure outlet,
 *   free-slip / no-slip / periodic walls, halfway bounce-back on arbitrary obstacles.
 * - Ultra-crisp Smoke/Dye: 2nd-order MacCormack (predictor-corrector) semi-Lagrangian
 *   advection with min/max flux limiter, stepped every 3 LBM ticks to eliminate numerical blur!
 */

export const CELL_FLUID = 0;
export const CELL_SOLID = 1;

const W0 = 4 / 9;
const WS = 1 / 9;
const WD = 1 / 36;

export class NavierStokesLBMSolver {
  constructor(nx = 460, ny = 192) {
    this.nx = nx;
    this.ny = ny;
    this.n = nx * ny;

    // Flow physics parameters
    this.inletSpeed = 0.115;
    this.viscosity = 0.0085;
    this.inletMode = 'uniform'; // 'uniform' | 'poiseuille' | 'jet' | 'shear' | 'cavity'
    this.wallMode = 'freeslip'; // 'freeslip' | 'noslip' | 'periodic'
    this.smokeMode = 'ribbons'; // 'ribbons' | 'center' | 'split' | 'rainbow' | 'off'
    this.advectSmoke = false;   // disabled automatically in Pure Vorticity / Speed / Pressure modes for max FPS
    this.smagorinskyCs = 0.11;

    // Derived TRT parameters
    this.tau = 0.5 + 3.0 * this.viscosity;
    this.omegaPlus = 1.0 / this.tau;
    this.omegaMinus = 1.0;

    // Diagnostics & telemetry
    this.stepCount = 0;
    this.maxSpeed = 0;
    this.enstrophy = 0;
    this.dragForce = 0;
    this.liftForce = 0;
    this.reynolds = 300;
    this.charLength = 34;

    // Advected tracer particles
    this.numParticles = 2600;
    this.px = new Float32Array(this.numParticles);
    this.py = new Float32Array(this.numParticles);
    this.pPrevX = new Float32Array(this.numParticles);
    this.pPrevY = new Float32Array(this.numParticles);
    this.pAge = new Float32Array(this.numParticles);

    this._allocate();
    this.updatePhysicsParams();
    this.resetFlow();
  }

  _allocate() {
    const n = this.n;
    this.solid = new Uint8Array(n);

    // Macroscopic Navier-Stokes fields
    this.rho = new Float32Array(n);
    this.ux = new Float32Array(n);
    this.uy = new Float32Array(n);
    this.curl = new Float32Array(n);

    // 2-channel passive dye / wind-tunnel smoke + MacCormack scratch buffers
    this.dyeA = new Float32Array(n);
    this.dyeB = new Float32Array(n);
    this.dyeAHat = new Float32Array(n);
    this.dyeBHat = new Float32Array(n);
    this.dyeANext = new Float32Array(n);
    this.dyeBNext = new Float32Array(n);

    // D2Q9 populations (Structure of Arrays, double-buffered)
    this.f0 = new Float32Array(n);
    this.f1 = new Float32Array(n);
    this.f2 = new Float32Array(n);
    this.f3 = new Float32Array(n);
    this.f4 = new Float32Array(n);
    this.f5 = new Float32Array(n);
    this.f6 = new Float32Array(n);
    this.f7 = new Float32Array(n);
    this.f8 = new Float32Array(n);

    this.fn0 = new Float32Array(n);
    this.fn1 = new Float32Array(n);
    this.fn2 = new Float32Array(n);
    this.fn3 = new Float32Array(n);
    this.fn4 = new Float32Array(n);
    this.fn5 = new Float32Array(n);
    this.fn6 = new Float32Array(n);
    this.fn7 = new Float32Array(n);
    this.fn8 = new Float32Array(n);
  }

  resize(nx, ny) {
    this.nx = nx;
    this.ny = ny;
    this.n = nx * ny;
    this._allocate();
    this.updatePhysicsParams();
    this.resetFlow();
  }

  updatePhysicsParams() {
    const nu = Math.max(0.0020, Math.min(0.18, this.viscosity));
    this.viscosity = nu;
    this.tau = 0.5 + 3.0 * nu;
    const lambda = 0.25;
    this.omegaPlus = 1.0 / this.tau;
    this.omegaMinus = 1.0 / (0.5 + lambda / Math.max(0.004, this.tau - 0.5));
    this.charLength = Math.max(14, Math.round(this.ny * 0.18));
    this.reynolds = (Math.abs(this.inletSpeed) * this.charLength) / nu;
  }

  _inletProfile(y) {
    const ny = this.ny;
    const u0 = this.inletSpeed;
    const yn = y / Math.max(1, ny - 1);

    if (this.inletMode === 'uniform') {
      if (this.wallMode === 'noslip') {
        const edge = Math.min(y, ny - 1 - y);
        return u0 * Math.min(1.0, edge / 4.0);
      }
      return u0;
    }
    if (this.inletMode === 'poiseuille') {
      return 1.35 * u0 * 4.0 * yn * (1.0 - yn);
    }
    if (this.inletMode === 'jet') {
      const dy = (yn - 0.5) / 0.11;
      const jet = Math.exp(-dy * dy * dy * dy);
      return u0 * (0.08 + 1.15 * jet);
    }
    if (this.inletMode === 'shear') {
      const s = Math.tanh((yn - 0.5) * 18.0);
      return u0 * (0.58 - 0.48 * s);
    }
    if (this.inletMode === 'cavity') {
      return 0.0;
    }
    return u0;
  }

  _initCellEquilibrium(idx, rho, ux, uy) {
    this.rho[idx] = rho;
    this.ux[idx] = ux;
    this.uy[idx] = uy;

    const u2 = 1.5 * (ux * ux + uy * uy);
    const eu1 = 3 * ux;
    const eu2 = 3 * uy;
    const eu5 = 3 * (ux + uy);
    const eu6 = 3 * (-ux + uy);

    this.f0[idx] = W0 * rho * (1 - u2);
    this.f1[idx] = WS * rho * (1 + eu1 + 0.5 * eu1 * eu1 - u2);
    this.f3[idx] = WS * rho * (1 - eu1 + 0.5 * eu1 * eu1 - u2);
    this.f2[idx] = WS * rho * (1 + eu2 + 0.5 * eu2 * eu2 - u2);
    this.f4[idx] = WS * rho * (1 - eu2 + 0.5 * eu2 * eu2 - u2);
    this.f5[idx] = WD * rho * (1 + eu5 + 0.5 * eu5 * eu5 - u2);
    this.f7[idx] = WD * rho * (1 - eu5 + 0.5 * eu5 * eu5 - u2);
    this.f6[idx] = WD * rho * (1 + eu6 + 0.5 * eu6 * eu6 - u2);
    this.f8[idx] = WD * rho * (1 - eu6 + 0.5 * eu6 * eu6 - u2);
  }

  setSolid(x, y, isSolid) {
    if (x < 0 || x >= this.nx || y < 0 || y >= this.ny) return;
    if (this.inletMode !== 'cavity' && x === this.nx - 1) return;
    const idx = y * this.nx + x;
    const val = isSolid ? CELL_SOLID : CELL_FLUID;
    const prev = this.solid[idx];
    this.solid[idx] = val;

    if (val === CELL_FLUID && prev === CELL_SOLID) {
      let sr = 0, sux = 0, suy = 0, cnt = 0;
      const nb = [idx + 1, idx - 1, idx + this.nx, idx - this.nx];
      for (let k = 0; k < 4; k++) {
        const ni = nb[k];
        if (ni >= 0 && ni < this.n && this.solid[ni] === CELL_FLUID) {
          sr += this.rho[ni];
          sux += this.ux[ni];
          suy += this.uy[ni];
          cnt++;
        }
      }
      this._initCellEquilibrium(idx, cnt ? sr / cnt : 1.0, cnt ? sux / cnt : this.inletSpeed * 0.5, cnt ? suy / cnt : 0);
    } else if (val === CELL_SOLID) {
      this.ux[idx] = 0;
      this.uy[idx] = 0;
      this.curl[idx] = 0;
      this.dyeA[idx] = 0;
      this.dyeB[idx] = 0;
    }
  }

  resetFlow() {
    const nx = this.nx;
    const ny = this.ny;
    this.stepCount = 0;
    this.dragForce = 0;
    this.liftForce = 0;
    this.maxSpeed = 0;
    this.enstrophy = 0;
    this.dyeA.fill(0);
    this.dyeB.fill(0);
    this.curl.fill(0);

    for (let y = 0; y < ny; y++) {
      const uIn = this._inletProfile(y);
      for (let x = 0; x < nx; x++) {
        const idx = y * nx + x;
        if (this.solid[idx] === CELL_SOLID) {
          this.rho[idx] = 1.0;
          this.ux[idx] = 0;
          this.uy[idx] = 0;
          continue;
        }
        const uySeed = this.inletMode === 'cavity' ? 0 : 0.002 * Math.sin(2 * Math.PI * (x / nx) * 3.0) * Math.sin(Math.PI * (y / ny));
        this._initCellEquilibrium(idx, 1.0, uIn, uySeed);
      }
    }

    this._injectInletDye();
    this.resetParticles();
  }

  resetParticles() {
    for (let i = 0; i < this.numParticles; i++) {
      this._respawnParticle(i, true);
      this.pAge[i] = Math.random() * 240;
    }
  }

  _respawnParticle(i, randomX = false) {
    const nx = this.nx;
    const ny = this.ny;
    const solid = this.solid;
    for (let attempt = 0; attempt < 20; attempt++) {
      const rx = randomX || this.inletMode === 'cavity'
        ? 2 + Math.random() * (nx - 4)
        : 1.5 + Math.random() * 6;
      const ry = 2 + Math.random() * (ny - 4);
      const idx = (ry | 0) * nx + (rx | 0);
      if (solid[idx] === CELL_FLUID) {
        this.px[i] = rx;
        this.py[i] = ry;
        this.pPrevX[i] = rx;
        this.pPrevY[i] = ry;
        this.pAge[i] = 0;
        return;
      }
    }
    this.px[i] = 4;
    this.py[i] = ny * 0.5;
    this.pPrevX[i] = 4;
    this.pPrevY[i] = ny * 0.5;
    this.pAge[i] = 0;
  }

  applyFluidBrush(cx, cy, radius, mode, dx, dy) {
    const nx = this.nx;
    const ny = this.ny;
    const r2 = radius * radius;
    const x0 = Math.max(1, Math.floor(cx - radius));
    const x1 = Math.min(nx - 2, Math.ceil(cx + radius));
    const y0 = Math.max(1, Math.floor(cy - radius));
    const y1 = Math.min(ny - 2, Math.ceil(cy + radius));

    for (let y = y0; y <= y1; y++) {
      const rdy = y - cy;
      for (let x = x0; x <= x1; x++) {
        const rdx = x - cx;
        const d2 = rdx * rdx + rdy * rdy;
        if (d2 > r2) continue;
        const idx = y * nx + x;
        if (this.solid[idx] === CELL_SOLID) continue;

        const w = Math.exp((-2.8 * d2) / Math.max(1, r2));
        let ux = this.ux[idx];
        let uy = this.uy[idx];

        if (mode === 'vortex') {
          const dist = Math.sqrt(d2) + 0.6;
          const swirl = 0.09 * w * Math.min(1.0, dist / (radius * 0.35));
          ux += (-rdy / dist) * swirl;
          uy += (rdx / dist) * swirl;
          this.dyeA[idx] = Math.min(1.0, this.dyeA[idx] + 0.65 * w);
          this.dyeB[idx] = Math.min(1.0, this.dyeB[idx] + 0.25 * w);
        } else if (mode === 'jet') {
          const jx = Math.abs(dx) + Math.abs(dy) > 0.2 ? dx : 1.0;
          const jy = Math.abs(dx) + Math.abs(dy) > 0.2 ? dy : 0.0;
          const mag = Math.hypot(jx, jy) || 1.0;
          ux += (jx / mag) * 0.07 * w;
          uy += (jy / mag) * 0.07 * w;
          this.dyeB[idx] = Math.min(1.0, this.dyeB[idx] + 0.7 * w);
        } else if (mode === 'dye') {
          this.dyeA[idx] = Math.min(1.0, this.dyeA[idx] + 0.85 * w);
          this.dyeB[idx] = Math.min(1.0, this.dyeB[idx] + 0.15 * w);
        }

        const spd = Math.hypot(ux, uy);
        if (spd > 0.22) {
          ux *= 0.22 / spd;
          uy *= 0.22 / spd;
        }
        if (mode !== 'dye') {
          this._initCellEquilibrium(idx, this.rho[idx], ux, uy);
        }
      }
    }
  }

  _injectInletDye() {
    if (this.smokeMode === 'off') return;
    const nx = this.nx;
    const ny = this.ny;
    const dyeA = this.dyeA;
    const dyeB = this.dyeB;
    const solid = this.solid;

    if (this.inletMode === 'cavity') {
      const yTop = 2;
      for (let x = 3; x < nx - 3; x++) {
        const idx = yTop * nx + x;
        if (solid[idx] === CELL_FLUID) {
          if (x < nx * 0.5) dyeA[idx] = Math.max(dyeA[idx], 0.95);
          else dyeB[idx] = Math.max(dyeB[idx], 0.95);
        }
      }
      return;
    }

    const xCols = [1, 2];
    for (let y = 2; y < ny - 2; y++) {
      const yn = y / ny;
      let a = 0;
      let b = 0;

      if (this.smokeMode === 'ribbons') {
        // 9 crisp, thin laser-like smoke streamers
        const stripes = 9;
        const pos = yn * (stripes + 1) - 0.5;
        const nearest = Math.round(pos);
        if (nearest >= 1 && nearest <= stripes) {
          const dist = Math.abs(pos - nearest);
          if (dist < 0.14) {
            const intensity = Math.cos((dist / 0.14) * Math.PI * 0.5);
            if (nearest % 2 === 1) a = intensity;
            else b = intensity;
          }
        }
      } else if (this.smokeMode === 'center') {
        const d = Math.abs(yn - 0.5);
        if (d < 0.09) {
          const v = Math.cos((d / 0.09) * Math.PI * 0.5);
          a = yn < 0.5 ? v : v * 0.15;
          b = yn >= 0.5 ? v : v * 0.15;
        }
      } else if (this.smokeMode === 'split') {
        if (yn < 0.492) a = 0.95;
        else if (yn > 0.508) b = 0.95;
      } else if (this.smokeMode === 'rainbow') {
        a = Math.pow(0.5 + 0.5 * Math.sin(yn * Math.PI * 8), 1.4);
        b = Math.pow(0.5 + 0.5 * Math.cos(yn * Math.PI * 8), 1.4);
      }

      for (let c = 0; c < xCols.length; c++) {
        const idx = y * nx + xCols[c];
        if (solid[idx] === CELL_FLUID) {
          if (a > 0) dyeA[idx] = Math.max(dyeA[idx], a);
          if (b > 0) dyeB[idx] = Math.max(dyeB[idx], b);
        }
      }
    }
  }

  /**
   * 2nd-order MacCormack (BFECC) Semi-Lagrangian Advection with local min/max limiter.
   * Virtually eliminates numerical diffusion so smoke ribbons curl into razor-sharp spirals!
   */
  _advectDyeMacCormack(dt = 3.0) {
    if (this.smokeMode === 'off') return;
    const nx = this.nx;
    const ny = this.ny;
    const ux = this.ux;
    const uy = this.uy;
    const solid = this.solid;
    const dA = this.dyeA;
    const dB = this.dyeB;
    const dAHat = this.dyeAHat;
    const dBHat = this.dyeBHat;
    const dAN = this.dyeANext;
    const dBN = this.dyeBNext;
    const maxX = nx - 1.5;
    const maxY = ny - 1.5;

    // Pass 1: Forward predictor (backtrace by +dt) -> dHat
    for (let y = 1; y < ny - 1; y++) {
      const row = y * nx;
      for (let x = 1; x < nx - 1; x++) {
        const idx = row + x;
        if (solid[idx] === CELL_SOLID) {
          dAHat[idx] = 0;
          dBHat[idx] = 0;
          continue;
        }
        let sx = x - ux[idx] * dt;
        let sy = y - uy[idx] * dt;
        if (sx < 0.5) sx = 0.5; else if (sx > maxX) sx = maxX;
        if (sy < 0.5) sy = 0.5; else if (sy > maxY) sy = maxY;

        const ix = sx | 0, iy = sy | 0;
        const fx = sx - ix, fy = sy - iy;
        const i00 = iy * nx + ix;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;

        dAHat[idx] = dA[i00] * w00 + dA[i00 + 1] * w10 + dA[i00 + nx] * w01 + dA[i00 + nx + 1] * w11;
        dBHat[idx] = dB[i00] * w00 + dB[i00 + 1] * w10 + dB[i00 + nx] * w01 + dB[i00 + nx + 1] * w11;
      }
    }

    // Pass 2: Backward error estimate (+dt forward trace of dHat) + flux-limited correction
    const decay = 0.9985;
    for (let y = 1; y < ny - 1; y++) {
      const row = y * nx;
      for (let x = 1; x < nx - 1; x++) {
        const idx = row + x;
        if (solid[idx] === CELL_SOLID) {
          dAN[idx] = 0;
          dBN[idx] = 0;
          continue;
        }
        // Forward trace on dHat to measure diffusion error
        let bx = x + ux[idx] * dt;
        let by = y + uy[idx] * dt;
        if (bx < 0.5) bx = 0.5; else if (bx > maxX) bx = maxX;
        if (by < 0.5) by = 0.5; else if (by > maxY) by = maxY;

        const bix = bx | 0, biy = by | 0;
        const bfx = bx - bix, bfy = by - biy;
        const b00 = biy * nx + bix;
        const bw00 = (1 - bfx) * (1 - bfy);
        const bw10 = bfx * (1 - bfy);
        const bw01 = (1 - bfx) * bfy;
        const bw11 = bfx * bfy;

        const revA = dAHat[b00] * bw00 + dAHat[b00 + 1] * bw10 + dAHat[b00 + nx] * bw01 + dAHat[b00 + nx + 1] * bw11;
        const revB = dBHat[b00] * bw00 + dBHat[b00 + 1] * bw10 + dBHat[b00 + nx] * bw01 + dBHat[b00 + nx + 1] * bw11;

        let corrA = dAHat[idx] + 0.5 * (dA[idx] - revA);
        let corrB = dBHat[idx] + 0.5 * (dB[idx] - revB);

        // Clamp strictly within the donor 2x2 stencil min/max to guarantee zero ringing/overshoot
        let sx = x - ux[idx] * dt;
        let sy = y - uy[idx] * dt;
        if (sx < 0.5) sx = 0.5; else if (sx > maxX) sx = maxX;
        if (sy < 0.5) sy = 0.5; else if (sy > maxY) sy = maxY;
        const s00 = (sy | 0) * nx + (sx | 0);
        const a0 = dA[s00], a1 = dA[s00 + 1], a2 = dA[s00 + nx], a3 = dA[s00 + nx + 1];
        const minA = Math.min(a0, a1, a2, a3);
        const maxA = Math.max(a0, a1, a2, a3);
        if (corrA < minA) corrA = minA; else if (corrA > maxA) corrA = maxA;

        const b0 = dB[s00], b1 = dB[s00 + 1], b2 = dB[s00 + nx], b3 = dB[s00 + nx + 1];
        const minB = Math.min(b0, b1, b2, b3);
        const maxB = Math.max(b0, b1, b2, b3);
        if (corrB < minB) corrB = minB; else if (corrB > maxB) corrB = maxB;

        dAN[idx] = corrA * decay;
        dBN[idx] = corrB * decay;
      }
    }

    this.dyeA = dAN;
    this.dyeANext = dA;
    this.dyeB = dBN;
    this.dyeBNext = dB;
    this._injectInletDye();
  }

  /**
   * Execute one fused D2Q9 TRT (+ fast-path Smagorinsky LES) Collision + Streaming step.
   */
  step() {
    const nx = this.nx;
    const ny = this.ny;
    const solid = this.solid;

    const f0 = this.f0, f1 = this.f1, f2 = this.f2, f3 = this.f3, f4 = this.f4;
    const f5 = this.f5, f6 = this.f6, f7 = this.f7, f8 = this.f8;
    const fn0 = this.fn0, fn1 = this.fn1, fn2 = this.fn2, fn3 = this.fn3, fn4 = this.fn4;
    const fn5 = this.fn5, fn6 = this.fn6, fn7 = this.fn7, fn8 = this.fn8;

    const rhoArr = this.rho;
    const uxArr = this.ux;
    const uyArr = this.uy;

    const baseTau = this.tau;
    const baseOmP = this.omegaPlus;
    const baseOmM = this.omegaMinus;
    const smagCoeff = 18.0 * this.smagorinskyCs * this.smagorinskyCs;
    const periodicY = this.wallMode === 'periodic';
    const freeSlipY = this.wallMode === 'freeslip';
    const isCavity = this.inletMode === 'cavity';

    let maxU2 = 0;
    let fxSolid = 0;
    let fySolid = 0;

    for (let y = 0; y < ny; y++) {
      const row = y * nx;
      const yUp = y > 0 ? y - 1 : (periodicY ? ny - 1 : -1);
      const yDn = y < ny - 1 ? y + 1 : (periodicY ? 0 : -1);
      const rowUp = yUp >= 0 ? yUp * nx : -1;
      const rowDn = yDn >= 0 ? yDn * nx : -1;
      const isInteriorY = y > 2 && y < ny - 3;

      for (let x = 0; x < nx; x++) {
        const idx = row + x;
        if (solid[idx] === CELL_SOLID) continue;

        const c0 = f0[idx], c1 = f1[idx], c2 = f2[idx], c3 = f3[idx], c4 = f4[idx];
        const c5 = f5[idx], c6 = f6[idx], c7 = f7[idx], c8 = f8[idx];

        let rho = c0 + c1 + c2 + c3 + c4 + c5 + c6 + c7 + c8;
        if (rho < 0.3 || !Number.isFinite(rho)) rho = 1.0;

        const invRho = 1.0 / rho;
        let ux = (c1 - c3 + c5 - c6 - c7 + c8) * invRho;
        let uy = (c2 - c4 + c5 + c6 - c7 - c8) * invRho;

        let u2 = ux * ux + uy * uy;
        if (u2 > 0.0676) {
          const s = 0.26 / Math.sqrt(u2);
          ux *= s;
          uy *= s;
          u2 = 0.0676;
        }

        rhoArr[idx] = rho;
        uxArr[idx] = ux;
        uyArr[idx] = uy;
        if (u2 > maxU2) maxU2 = u2;

        const u2Term = 1.5 * u2;
        const feq0 = W0 * rho * (1.0 - u2Term);

        const feq13P = WS * rho * (1.0 + 4.5 * ux * ux - u2Term);
        const feq13M = WS * rho * (3.0 * ux);

        const feq24P = WS * rho * (1.0 + 4.5 * uy * uy - u2Term);
        const feq24M = WS * rho * (3.0 * uy);

        const u5 = ux + uy;
        const feq57P = WD * rho * (1.0 + 4.5 * u5 * u5 - u2Term);
        const feq57M = WD * rho * (3.0 * u5);

        const u6 = -ux + uy;
        const feq68P = WD * rho * (1.0 + 4.5 * u6 * u6 - u2Term);
        const feq68M = WD * rho * (3.0 * u6);

        const c13P = 0.5 * (c1 + c3), c13M = 0.5 * (c1 - c3);
        const c24P = 0.5 * (c2 + c4), c24M = 0.5 * (c2 - c4);
        const c57P = 0.5 * (c5 + c7), c57M = 0.5 * (c5 - c7);
        const c68P = 0.5 * (c6 + c8), c68M = 0.5 * (c6 - c8);

        // Fast-path Smagorinsky LES: only engage in high-speed / intense shear regions
        // (TRT Lambda=1/4 is already rock-solid in calm laminar zones)
        let omP = baseOmP;
        let omM = baseOmM;
        if (u2 > 0.018 || baseTau < 0.522) {
          const n13 = 2.0 * (c13P - feq13P);
          const n24 = 2.0 * (c24P - feq24P);
          const n57 = 2.0 * (c57P - feq57P);
          const n68 = 2.0 * (c68P - feq68P);
          const qxx = n13 + n57 + n68;
          const qyy = n24 + n57 + n68;
          const qxy = n57 - n68;
          const qNormSq = qxx * qxx + qyy * qyy + 2.0 * qxy * qxy;
          if (qNormSq > 2.0e-5) {
            const tauEff = 0.5 * (baseTau + Math.sqrt(baseTau * baseTau + smagCoeff * Math.sqrt(qNormSq) * invRho));
            omP = 1.0 / tauEff;
            omM = 1.0 / (0.5 + 0.25 / Math.max(0.004, tauEff - 0.5));
          }
        }

        // TRT collision
        const f0s = c0 - omP * (c0 - feq0);

        const d13P = omP * (c13P - feq13P), d13M = omM * (c13M - feq13M);
        const f1s = c1 - d13P - d13M;
        const f3s = c3 - d13P + d13M;

        const d24P = omP * (c24P - feq24P), d24M = omM * (c24M - feq24M);
        const f2s = c2 - d24P - d24M;
        const f4s = c4 - d24P + d24M;

        const d57P = omP * (c57P - feq57P), d57M = omM * (c57M - feq57M);
        const f5s = c5 - d57P - d57M;
        const f7s = c7 - d57P + d57M;

        const d68P = omP * (c68P - feq68P), d68M = omM * (c68M - feq68M);
        const f6s = c6 - d68P - d68M;
        const f8s = c8 - d68P + d68M;

        // Streaming + Halfway Bounce-Back
        fn0[idx] = f0s;

        const hasR = x < nx - 1;
        const hasL = x > 0;
        const isInterior = isInteriorY && x > 2 && x < nx - 3;

        if (hasR) {
          const n1 = idx + 1;
          if (solid[n1] === CELL_FLUID) fn1[n1] = f1s;
          else { fn3[idx] = f1s; if (isInterior) fxSolid += 2.0 * f1s; }
        } else if (isCavity) {
          fn3[idx] = f1s;
        }

        if (hasL) {
          const n3 = idx - 1;
          if (solid[n3] === CELL_FLUID) fn3[n3] = f3s;
          else { fn1[idx] = f3s; if (isInterior) fxSolid -= 2.0 * f3s; }
        } else if (isCavity) {
          fn1[idx] = f3s;
        }

        if (rowDn >= 0) {
          const n2 = rowDn + x;
          if (solid[n2] === CELL_FLUID) fn2[n2] = f2s;
          else { fn4[idx] = f2s; if (isInterior) fySolid += 2.0 * f2s; }
        } else {
          fn4[idx] = f2s;
        }

        if (rowUp >= 0) {
          const n4 = rowUp + x;
          if (solid[n4] === CELL_FLUID) fn4[n4] = f4s;
          else { fn2[idx] = f4s; if (isInterior) fySolid -= 2.0 * f4s; }
        } else {
          fn2[idx] = f4s;
        }

        if (hasR && rowDn >= 0) {
          const n5 = rowDn + x + 1;
          if (solid[n5] === CELL_FLUID) fn5[n5] = f5s;
          else { fn7[idx] = f5s; if (isInterior) { fxSolid += 2.0 * f5s; fySolid += 2.0 * f5s; } }
        } else if (rowDn < 0 && freeSlipY && hasR) {
          fn8[idx + 1] = f5s;
        } else {
          fn7[idx] = f5s;
        }

        if (hasL && rowDn >= 0) {
          const n6 = rowDn + x - 1;
          if (solid[n6] === CELL_FLUID) fn6[n6] = f6s;
          else { fn8[idx] = f6s; if (isInterior) { fxSolid -= 2.0 * f6s; fySolid += 2.0 * f6s; } }
        } else if (rowDn < 0 && freeSlipY && hasL) {
          fn7[idx - 1] = f6s;
        } else {
          fn8[idx] = f6s;
        }

        if (hasL && rowUp >= 0) {
          const n7 = rowUp + x - 1;
          if (solid[n7] === CELL_FLUID) fn7[n7] = f7s;
          else { fn5[idx] = f7s; if (isInterior) { fxSolid -= 2.0 * f7s; fySolid -= 2.0 * f7s; } }
        } else if (rowUp < 0 && freeSlipY && hasL) {
          fn6[idx - 1] = f7s;
        } else {
          fn5[idx] = f7s;
        }

        if (hasR && rowUp >= 0) {
          const n8 = rowUp + x + 1;
          if (solid[n8] === CELL_FLUID) fn8[n8] = f8s;
          else { fn6[idx] = f8s; if (isInterior) { fxSolid += 2.0 * f8s; fySolid -= 2.0 * f8s; } }
        } else if (rowUp < 0 && freeSlipY && hasR) {
          fn5[idx + 1] = f8s;
        } else {
          fn6[idx] = f8s;
        }
      }
    }

    // Inlet & Outlet Boundary Conditions
    if (isCavity) {
      const uLid = this.inletSpeed;
      for (let x = 1; x < nx - 1; x++) {
        if (solid[x] === CELL_SOLID) continue;
        const rhoW = fn0[x] + fn1[x] + fn3[x] + 2.0 * (fn4[x] + fn7[x] + fn8[x]);
        fn2[x] = fn4[x];
        fn5[x] = fn7[x] - 0.5 * (fn1[x] - fn3[x]) + 0.5 * rhoW * uLid;
        fn6[x] = fn8[x] + 0.5 * (fn1[x] - fn3[x]) - 0.5 * rhoW * uLid;
      }
    } else {
      for (let y = 0; y < ny; y++) {
        const idx = y * nx;
        if (solid[idx] === CELL_SOLID) continue;
        const blocked = solid[idx + 1] === CELL_SOLID || solid[idx + 2] === CELL_SOLID;
        const uxIn = blocked ? 0.0 : this._inletProfile(y);
        const uyIn = (!blocked && (this.inletMode === 'jet' || this.inletMode === 'shear'))
          ? 0.0045 * Math.sin(this.stepCount * 0.05)
          : 0.0;

        if (y === 0 || y === ny - 1) {
          const u2 = 1.5 * uxIn * uxIn;
          const eu1 = 3.0 * uxIn;
          fn0[idx] = W0 * (1 - u2);
          fn1[idx] = WS * (1 + eu1 + 0.5 * eu1 * eu1 - u2);
          fn3[idx] = WS * (1 - eu1 + 0.5 * eu1 * eu1 - u2);
          fn2[idx] = WS * (1 - u2);
          fn4[idx] = WS * (1 - u2);
          fn5[idx] = WD * (1 + eu1 + 0.5 * eu1 * eu1 - u2);
          fn8[idx] = WD * (1 + eu1 + 0.5 * eu1 * eu1 - u2);
          fn6[idx] = WD * (1 - eu1 + 0.5 * eu1 * eu1 - u2);
          fn7[idx] = WD * (1 - eu1 + 0.5 * eu1 * eu1 - u2);
          continue;
        }

        let rhoIn = (fn0[idx] + fn2[idx] + fn4[idx] + 2.0 * (fn3[idx] + fn6[idx] + fn7[idx])) / Math.max(0.55, 1.0 - uxIn);
        rhoIn = 0.85 * rhoIn + 0.15 * 1.0;
        if (rhoIn > 1.18) rhoIn = 1.18;
        else if (rhoIn < 0.85) rhoIn = 0.85;

        fn1[idx] = fn3[idx] + (2.0 / 3.0) * rhoIn * uxIn;
        fn5[idx] = fn7[idx] - 0.5 * (fn2[idx] - fn4[idx]) + (1.0 / 6.0) * rhoIn * uxIn + 0.5 * rhoIn * uyIn;
        fn8[idx] = fn6[idx] + 0.5 * (fn2[idx] - fn4[idx]) + (1.0 / 6.0) * rhoIn * uxIn - 0.5 * rhoIn * uyIn;
      }

      const rhoOut = 1.0;
      for (let y = 1; y < ny - 1; y++) {
        const idx = y * nx + (nx - 1);
        if (solid[idx] === CELL_SOLID) continue;
        let uxOut = -1.0 + (fn0[idx] + fn2[idx] + fn4[idx] + 2.0 * (fn1[idx] + fn5[idx] + fn8[idx])) / rhoOut;
        if (uxOut > 0.22) uxOut = 0.22;
        else if (uxOut < -0.05) uxOut = -0.05;

        fn3[idx] = fn1[idx] - (2.0 / 3.0) * rhoOut * uxOut;
        fn7[idx] = fn5[idx] + 0.5 * (fn2[idx] - fn4[idx]) - (1.0 / 6.0) * rhoOut * uxOut;
        fn6[idx] = fn8[idx] - 0.5 * (fn2[idx] - fn4[idx]) - (1.0 / 6.0) * rhoOut * uxOut;
      }
    }

    // Swap D2Q9 buffers
    this.f0 = fn0; this.fn0 = f0;
    this.f1 = fn1; this.fn1 = f1;
    this.f2 = fn2; this.fn2 = f2;
    this.f3 = fn3; this.fn3 = f3;
    this.f4 = fn4; this.fn4 = f4;
    this.f5 = fn5; this.fn5 = f5;
    this.f6 = fn6; this.fn6 = f6;
    this.f7 = fn7; this.fn7 = f7;
    this.f8 = fn8; this.fn8 = f8;

    this.stepCount++;

    // Advect smoke only when a smoke display mode is active (0 ms overhead in Pure Vorticity!)
    if (this.advectSmoke && (this.stepCount % 3) === 0) {
      this._advectDyeMacCormack(3.0);
    }

    this.maxSpeed = Math.sqrt(maxU2);
    this.dragForce = this.dragForce * 0.85 + fxSolid * 0.15;
    this.liftForce = this.liftForce * 0.85 + (-fySolid) * 0.15;
  }

  computeCurl() {
    const nx = this.nx;
    const ny = this.ny;
    const ux = this.ux;
    const uy = this.uy;
    const solid = this.solid;
    const curl = this.curl;
    let sumCurl2 = 0;
    let count = 0;

    for (let y = 1; y < ny - 1; y++) {
      const row = y * nx;
      const rowUp = (y - 1) * nx;
      const rowDn = (y + 1) * nx;
      const edgeFadeY = (this.wallMode === 'freeslip' && (y === 1 || y === ny - 2)) ? 0.0 : 1.0;
      for (let x = 1; x < nx - 1; x++) {
        const idx = row + x;
        if (solid[idx] === CELL_SOLID) {
          curl[idx] = 0;
          continue;
        }
        const edgeFadeL = x < 5 ? x / 5.0 : 1.0;
        const edgeFadeR = x > nx - 6 ? (nx - 1 - x) / 5.0 : 1.0;
        const w = 0.5 * ((uy[idx + 1] - uy[idx - 1]) - (ux[rowDn + x] - ux[rowUp + x])) * edgeFadeY * edgeFadeL * edgeFadeR;
        curl[idx] = w;
        sumCurl2 += w * w;
        count++;
      }
    }
    this.enstrophy = count > 0 ? (sumCurl2 / count) * 1e4 : 0;
  }

  advectParticles(dtScale = 2.0) {
    const nx = this.nx;
    const ny = this.ny;
    const ux = this.ux;
    const uy = this.uy;
    const solid = this.solid;
    const px = this.px;
    const py = this.py;
    const pPrevX = this.pPrevX;
    const pPrevY = this.pPrevY;
    const pAge = this.pAge;
    const count = this.numParticles;

    for (let i = 0; i < count; i++) {
      const x = px[i];
      const y = py[i];
      pPrevX[i] = x;
      pPrevY[i] = y;
      pAge[i] += 1;

      if (pAge[i] > 260) {
        this._respawnParticle(i, false);
        continue;
      }

      const ix = x | 0;
      const iy = y | 0;
      if (ix < 1 || ix >= nx - 2 || iy < 1 || iy >= ny - 2) {
        this._respawnParticle(i, false);
        continue;
      }

      const fx = x - ix;
      const fy = y - iy;
      const i00 = iy * nx + ix;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const vx = ux[i00] * w00 + ux[i00 + 1] * w10 + ux[i00 + nx] * w01 + ux[i00 + nx + 1] * w11;
      const vy = uy[i00] * w00 + uy[i00 + 1] * w10 + uy[i00 + nx] * w01 + uy[i00 + nx + 1] * w11;

      const nxPos = x + vx * dtScale;
      const nyPos = y + vy * dtScale;
      const nix = nxPos | 0;
      const niy = nyPos | 0;

      if (nix < 1 || nix >= nx - 2 || niy < 1 || niy >= ny - 2 || solid[niy * nx + nix] === CELL_SOLID) {
        this._respawnParticle(i, false);
      } else {
        px[i] = nxPos;
        py[i] = nyPos;
      }
    }
  }

  captureGeometry() {
    return {
      solid: new Uint8Array(this.solid),
      inletMode: this.inletMode,
      wallMode: this.wallMode
    };
  }

  restoreGeometry(snap) {
    if (!snap || snap.solid.length !== this.n) return;
    this.inletMode = snap.inletMode;
    this.wallMode = snap.wallMode;
    for (let y = 0; y < this.ny; y++) {
      for (let x = 0; x < this.nx; x++) {
        const idx = y * this.nx + x;
        if (this.solid[idx] !== snap.solid[idx]) {
          this.setSolid(x, y, snap.solid[idx] === CELL_SOLID);
        }
      }
    }
  }
}
