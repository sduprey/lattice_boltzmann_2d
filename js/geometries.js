import { CELL_FLUID, CELL_SOLID } from './lbm-solver.js';

export function applyWithSymmetry(nx, ny, x, y, symmetry, fn) {
  fn(x, y);
  if (symmetry === 'y' || symmetry === 'xy') {
    fn(x, ny - 1 - y);
  }
  if (symmetry === 'x' || symmetry === 'xy') {
    fn(nx - 1 - x, y);
  }
  if (symmetry === 'xy') {
    fn(nx - 1 - x, ny - 1 - y);
  }
}

export function drawDisk(solver, cx, cy, radius, isSolid = true, symmetry = 'none') {
  const r2 = radius * radius;
  const x0 = Math.floor(cx - radius);
  const x1 = Math.ceil(cx + radius);
  const y0 = Math.floor(cy - radius);
  const y1 = Math.ceil(cy + radius);
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) {
        applyWithSymmetry(solver.nx, solver.ny, x, y, symmetry, (sx, sy) => {
          solver.setSolid(sx, sy, isSolid);
        });
      }
    }
  }
}

export function drawLine(solver, x0, y0, x1, y1, radius, isSolid = true, symmetry = 'none') {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) * 1.6));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    drawDisk(solver, x0 + dx * t, y0 + dy * t, radius, isSolid, symmetry);
  }
}

export function drawRect(solver, x0, y0, x1, y1, isSolid = true, symmetry = 'none') {
  const minX = Math.floor(Math.min(x0, x1));
  const maxX = Math.ceil(Math.max(x0, x1));
  const minY = Math.floor(Math.min(y0, y1));
  const maxY = Math.ceil(Math.max(y0, y1));
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      applyWithSymmetry(solver.nx, solver.ny, x, y, symmetry, (sx, sy) => {
        solver.setSolid(sx, sy, isSolid);
      });
    }
  }
}

export function drawRing(solver, cx, cy, rIn, rOut, isSolid = true, symmetry = 'none') {
  const rIn2 = rIn * rIn;
  const rOut2 = rOut * rOut;
  const x0 = Math.floor(cx - rOut);
  const x1 = Math.ceil(cx + rOut);
  const y0 = Math.floor(cy - rOut);
  const y1 = Math.ceil(cy + rOut);
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const d2 = dx * dx + dy * dy;
      if (d2 >= rIn2 && d2 <= rOut2) {
        applyWithSymmetry(solver.nx, solver.ny, x, y, symmetry, (sx, sy) => {
          solver.setSolid(sx, sy, isSolid);
        });
      }
    }
  }
}

/**
 * Exact NACA 4-digit cambered airfoil (default NACA 2415) rotated by AoA (radians).
 * Leading edge sits at (leX, leY), chord extends along angle `aoaRad`.
 */
export function drawAirfoil(solver, cx, cy, chord, aoaDeg, thickness = 0.16, camber = 0.04, isSolid = true, symmetry = 'none') {
  const rad = (aoaDeg * Math.PI) / 180;
  const cosA = Math.cos(-rad);
  const sinA = Math.sin(-rad);
  const p = 0.4; // max camber location

  const bound = chord * 0.62 + 3;
  const x0 = Math.floor(cx - bound);
  const x1 = Math.ceil(cx + bound);
  const y0 = Math.floor(cy - bound);
  const y1 = Math.ceil(cy + bound);

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dy = y - cy;
      // Local airfoil coordinates centered at mid-chord (lx in [-0.5, 0.5] * chord)
      const lx = dx * cosA - dy * sinA;
      const ly = dx * sinA + dy * cosA;
      const xc = lx / chord + 0.45;
      if (xc < 0 || xc > 1) continue;

      // NACA thickness distribution yt(xc)
      const yt =
        5.0 *
        thickness *
        (0.2969 * Math.sqrt(xc) - 0.126 * xc - 0.3516 * xc * xc + 0.2843 * xc * xc * xc - 0.1015 * xc * xc * xc * xc);

      // Mean camber line yc(xc) (negative screen-y is upward camber)
      let yc = 0;
      if (camber > 0) {
        if (xc < p) yc = -(camber / (p * p)) * (2 * p * xc - xc * xc);
        else yc = -(camber / ((1 - p) * (1 - p))) * (1 - 2 * p + 2 * p * xc - xc * xc);
      }

      if (Math.abs(ly / chord - yc) <= yt) {
        applyWithSymmetry(solver.nx, solver.ny, x, y, symmetry, (sx, sy) => {
          solver.setSolid(sx, sy, isSolid);
        });
      }
    }
  }
}

export function drawStar(solver, cx, cy, outerR, innerR, points, angleOffset, isSolid = true, symmetry = 'none') {
  const x0 = Math.floor(cx - outerR - 1);
  const x1 = Math.ceil(cx + outerR + 1);
  const y0 = Math.floor(cy - outerR - 1);
  const y1 = Math.ceil(cy + outerR + 1);

  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const r = Math.hypot(dx, dy);
      if (r > outerR) continue;
      const theta = Math.atan2(dy, dx) - angleOffset;
      const wave = 0.5 + 0.5 * Math.cos(points * theta);
      const rLimit = innerR + (outerR - innerR) * Math.pow(wave, 1.35);
      if (r <= rLimit) {
        applyWithSymmetry(solver.nx, solver.ny, x, y, symmetry, (sx, sy) => {
          solver.setSolid(sx, sy, isSolid);
        });
      }
    }
  }
}

export function drawDiamond(solver, cx, cy, rx, ry, angle, isSolid = true, symmetry = 'none') {
  const maxR = Math.max(rx, ry) + 1;
  const cosA = Math.cos(-angle);
  const sinA = Math.sin(-angle);
  const x0 = Math.floor(cx - maxR);
  const x1 = Math.ceil(cx + maxR);
  const y0 = Math.floor(cy - maxR);
  const y1 = Math.ceil(cy + maxR);

  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const lx = dx * cosA - dy * sinA;
      const ly = dx * sinA + dy * cosA;
      if (Math.abs(lx) / Math.max(0.5, rx) + Math.abs(ly) / Math.max(0.5, ry) <= 1.0) {
        applyWithSymmetry(solver.nx, solver.ny, x, y, symmetry, (sx, sy) => {
          solver.setSolid(sx, sy, isSolid);
        });
      }
    }
  }
}

export function clearObstacles(solver) {
  solver.solid.fill(CELL_FLUID);
}

/**
 * 11 Curated 2D Navier-Stokes Wind-Tunnel & Vortex Geometries.
 */
export const VORTEX_PRESETS = [
  {
    id: 'karman-cylinder',
    name: 'Kármán Vortex Street',
    category: 'Classic',
    description: 'Circular cylinder in uniform flow shedding textbook alternating vortices across the wind tunnel.',
    inletSpeed: 0.115,
    viscosity: 0.0095,
    inletMode: 'uniform',
    wallMode: 'freeslip',
    smokeMode: 'ribbons',
    build(solver) {
      clearObstacles(solver);
      const cx = solver.nx * 0.22;
      const cy = solver.ny * 0.5;
      const r = Math.max(8, solver.ny * 0.088);
      drawDisk(solver, cx, cy, r, true);
    }
  },
  {
    id: 'stalled-airfoil',
    name: 'Stalled NACA Airfoil',
    category: 'Aero',
    description: 'Cambered NACA wing at 22° angle of attack shedding dramatic leading-edge and trailing-edge rolling vortices.',
    inletSpeed: 0.11,
    viscosity: 0.0085,
    inletMode: 'uniform',
    wallMode: 'freeslip',
    smokeMode: 'ribbons',
    build(solver) {
      clearObstacles(solver);
      const cx = solver.nx * 0.26;
      const cy = solver.ny * 0.50;
      const chord = solver.nx * 0.18;
      drawAirfoil(solver, cx, cy, chord, 22, 0.16, 0.045, true);
    }
  },
  {
    id: 'twin-cylinders',
    name: 'Twin Vortex Collision',
    category: 'Wake',
    description: 'Staggered twin cylinders whose wakes collide, pair, and dance into chaotic swirling vortex dipoles.',
    inletSpeed: 0.105,
    viscosity: 0.009,
    inletMode: 'uniform',
    wallMode: 'freeslip',
    smokeMode: 'split',
    build(solver) {
      clearObstacles(solver);
      const r = Math.max(7, solver.ny * 0.072);
      drawDisk(solver, solver.nx * 0.20, solver.ny * 0.37, r, true);
      drawDisk(solver, solver.nx * 0.27, solver.ny * 0.63, r, true);
    }
  },
  {
    id: 'star-gear',
    name: 'Stellar Gear Rotor',
    category: 'Geometric',
    description: 'Sharp 8-pointed star obstacle tearing the boundary layer into intricate multi-scale vortex filaments.',
    inletSpeed: 0.105,
    viscosity: 0.0085,
    inletMode: 'uniform',
    wallMode: 'freeslip',
    smokeMode: 'ribbons',
    build(solver) {
      clearObstacles(solver);
      const cx = solver.nx * 0.23;
      const cy = solver.ny * 0.50;
      const rOut = solver.ny * 0.165;
      drawStar(solver, cx, cy, rOut, rOut * 0.48, 8, 0.2, true);
    }
  },
  {
    id: 'kelvin-helmholtz',
    name: 'Kelvin–Helmholtz Jet',
    category: 'Instability',
    description: 'High-speed central jet bursting into calm fluid, rolling up into classic spiraling Kelvin–Helmholtz billows.',
    inletSpeed: 0.105,
    viscosity: 0.0065,
    inletMode: 'jet',
    wallMode: 'freeslip',
    smokeMode: 'center',
    build(solver) {
      clearObstacles(solver);
      // Flush nozzle lips starting cleanly at x = 0 framing the central jet
      const lipLen = Math.round(solver.nx * 0.055);
      const gapHalf = Math.round(solver.ny * 0.14);
      const midY = Math.round(solver.ny * 0.5);
      drawRect(solver, 0, 0, lipLen, midY - gapHalf, true);
      drawRect(solver, 0, midY + gapHalf, lipLen, solver.ny - 1, true);
    }
  },
  {
    id: 'tesla-valve',
    name: 'Tesla Fluidic Valve',
    category: 'Architecture',
    description: 'Valvular conduit with angled teardrop loops that trap swirling recirculation eddies inside each stage.',
    inletSpeed: 0.062,
    viscosity: 0.0075,
    inletMode: 'poiseuille',
    wallMode: 'noslip',
    smokeMode: 'ribbons',
    build(solver) {
      clearObstacles(solver);
      const nx = solver.nx;
      const ny = solver.ny;
      const wallH = Math.round(ny * 0.10);
      drawRect(solver, 0, 0, nx - 2, wallH, true);
      drawRect(solver, 0, ny - 1 - wallH, nx - 2, ny - 1, true);

      const stages = 4;
      const startX = nx * 0.16;
      const span = (nx * 0.66) / stages;
      const thick = Math.max(2.0, ny * 0.018);

      for (let i = 0; i < stages; i++) {
        const sx = startX + i * span;
        const flip = i % 2 === 0 ? 1 : -1;
        const midY = ny * 0.5;
        drawLine(
          solver,
          sx,
          midY + flip * ny * 0.37,
          sx + span * 0.52,
          midY + flip * ny * 0.08,
          thick,
          true
        );
        drawAirfoil(
          solver,
          sx + span * 0.30,
          midY - flip * ny * 0.13,
          span * 0.44,
          flip * -22,
          0.22,
          0.0,
          true
        );
      }
    }
  },
  {
    id: 'fluidic-oscillator',
    name: 'Coandă Sweeping Jet',
    category: 'Engineering',
    description: 'Converging nozzle entering a sculpted diffuser cavity — Coandă attachment makes the jet whip and shed giant eddies.',
    inletSpeed: 0.062,
    viscosity: 0.0068,
    inletMode: 'poiseuille',
    wallMode: 'noslip',
    smokeMode: 'center',
    build(solver) {
      clearObstacles(solver);
      const nx = solver.nx;
      const ny = solver.ny;
      const midY = ny * 0.5;

      // Flush converging inlet throat leaving a smooth 32% nozzle exit
      drawLine(solver, 0, 0, nx * 0.19, midY - ny * 0.22, ny * 0.09, true);
      drawLine(solver, 0, ny - 1, nx * 0.19, midY + ny * 0.22, ny * 0.09, true);

      drawLine(solver, nx * 0.25, midY - ny * 0.32, nx * 0.44, midY - ny * 0.18, ny * 0.024, true);
      drawLine(solver, nx * 0.25, midY + ny * 0.32, nx * 0.44, midY + ny * 0.18, ny * 0.024, true);
      drawDiamond(solver, nx * 0.54, midY, nx * 0.030, ny * 0.072, 0, true);
    }
  },
  {
    id: 'vortex-forest',
    name: 'Vortex Pin Forest',
    category: 'Turbulence',
    description: 'Staggered lattice of micro-cylinders and diamonds producing a sparkling cascade of interacting micro-vortices.',
    inletSpeed: 0.10,
    viscosity: 0.0085,
    inletMode: 'uniform',
    wallMode: 'freeslip',
    smokeMode: 'rainbow',
    build(solver) {
      clearObstacles(solver);
      const nx = solver.nx;
      const ny = solver.ny;
      const cols = 4;
      const rows = 4;
      const r = Math.max(4, ny * 0.038);

      for (let c = 0; c < cols; c++) {
        const cx = nx * (0.17 + c * 0.11);
        const shift = (c % 2) * (ny * 0.10);
        for (let row = 0; row < rows; row++) {
          const cy = ny * (0.18 + row * 0.20) + shift;
          if (cy < ny * 0.10 || cy > ny * 0.90) continue;
          if (c % 2 === 0) {
            drawDisk(solver, cx, cy, r, true);
          } else {
            drawDiamond(solver, cx, cy, r * 1.15, r * 1.15, 0, true);
          }
        }
      }
    }
  },
  {
    id: 'backward-step',
    name: 'Step & Open Cavity',
    category: 'CFD Classic',
    description: 'Flow over a backward-facing step and deep trench developing trapped recirculating vortices and shear rollers.',
    inletSpeed: 0.088,
    viscosity: 0.0075,
    inletMode: 'uniform',
    wallMode: 'noslip',
    smokeMode: 'ribbons',
    build(solver) {
      clearObstacles(solver);
      const nx = solver.nx;
      const ny = solver.ny;
      // Inlet raised floor flush with x = 0 (backward-facing step)
      drawRect(solver, 0, Math.round(ny * 0.56), Math.round(nx * 0.24), ny - 1, true);
      // Deep open trench wall downstream
      drawRect(solver, Math.round(nx * 0.50), Math.round(ny * 0.62), Math.round(nx * 0.66), ny - 1, true);
      // Small upper baffle to energize the shear layer
      drawDiamond(solver, nx * 0.34, ny * 0.26, nx * 0.024, ny * 0.065, 0.35, true);
    }
  },
  {
    id: 'venturi-nozzle',
    name: 'Venturi Vortex Nozzle',
    category: 'Aero',
    description: 'Hourglass converging-diverging nozzle accelerating flow into a turbulent twin-shear vortex plume.',
    inletSpeed: 0.068,
    viscosity: 0.007,
    inletMode: 'uniform',
    wallMode: 'freeslip',
    smokeMode: 'ribbons',
    build(solver) {
      clearObstacles(solver);
      const nx = solver.nx;
      const ny = solver.ny;
      for (let x = Math.round(nx * 0.10); x < Math.round(nx * 0.46); x++) {
        const t = (x - nx * 0.10) / (nx * 0.36);
        const bump = Math.exp(-Math.pow((t - 0.42) / 0.26, 2)) * (ny * 0.28);
        const h = Math.round(bump);
        if (h > 1) {
          drawRect(solver, x, 0, x, h, true);
          drawRect(solver, x, ny - 1 - h, x, ny - 1, true);
        }
      }
    }
  },
  {
    id: 'empty-tunnel',
    name: 'Blank Wind Tunnel',
    category: 'Sandbox',
    description: 'Open laminar wind tunnel ready to sketch custom airfoils, rings, gears, and labyrinths live.',
    inletSpeed: 0.105,
    viscosity: 0.009,
    inletMode: 'uniform',
    wallMode: 'freeslip',
    smokeMode: 'ribbons',
    build(solver) {
      clearObstacles(solver);
    }
  }
];
