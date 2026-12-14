import { NavierStokesLBMSolver, CELL_FLUID, CELL_SOLID } from './lbm-solver.js';
import {
  VORTEX_PRESETS,
  drawDisk,
  drawLine,
  drawRect,
  drawRing,
  drawAirfoil,
  drawStar,
  drawDiamond,
  clearObstacles
} from './geometries.js';
import { VortexRenderer, COLORMAPS } from './renderer.js';

const canvas = document.getElementById('sim-canvas');
const overlayCanvas = document.getElementById('overlay-canvas');
const stageEl = document.getElementById('canvas-stage');
const isCompactScreen = window.innerWidth <= 820;
const solver = new NavierStokesLBMSolver(isCompactScreen ? 280 : 384, isCompactScreen ? 136 : 160);
const renderer = new VortexRenderer(canvas, overlayCanvas);

// On compact mobile screens disable the on-canvas loupe by default (still inspectable in Calculus tab)
if (isCompactScreen) {
  renderer.showLoupe = false;
}

const state = {
  running: true,
  stepsPerFrame: isCompactScreen ? 7 : 10,
  activePresetIdx: 0,
  tool: 'view', // view (safe locked default) | solid | erase | vortex | jet | dye
  shape: 'brush', // brush | line | circle | airfoil | ring | rect | star | diamond
  radius: 5.0,
  starPoints: 8,
  symmetry: 'none',
  undoStack: [],
  liftHistory: [],
  // Inspected D2Q9 cell for the 10x Mesh Loupe & Live Stencil Microscope
  pinnedCell: null,
  defaultInspectCell: { x: Math.round(solver.nx * 0.22 + solver.ny * 0.04), y: Math.round(solver.ny * 0.5 - solver.ny * 0.088) }
};

const pointer = {
  down: false,
  hovering: false,
  startX: 0,
  startY: 0,
  curX: 0,
  curY: 0,
  prevX: 0,
  prevY: 0
};

window.__VORTEX_LBM__ = { solver, renderer, state, loadPreset };

// ---------------------------------------------------------------------------
// HiDPI Aspect-Locked Display Canvas
// ---------------------------------------------------------------------------
function resizeDisplayCanvas() {
  const rect = stageEl.getBoundingClientRect();
  const pad = window.innerWidth <= 820 ? 4 : 14;
  const availW = Math.max(160, rect.width - pad);
  const availH = Math.max(100, rect.height - pad);
  const gridAspect = solver.nx / solver.ny;

  let cssW = availW;
  let cssH = cssW / gridAspect;
  if (cssH > availH) {
    cssH = availH;
    cssW = cssH * gridAspect;
  }

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const wCss = `${Math.floor(cssW)}px`;
  const hCss = `${Math.floor(cssH)}px`;
  const wPx = Math.max(solver.nx, Math.floor(cssW * dpr));
  const hPx = Math.max(solver.ny, Math.floor(cssH * dpr));

  canvas.style.width = wCss;
  canvas.style.height = hCss;
  canvas.width = wPx;
  canvas.height = hPx;

  overlayCanvas.width = wPx;
  overlayCanvas.height = hPx;
}

window.addEventListener('resize', resizeDisplayCanvas);
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(resizeDisplayCanvas).observe(stageEl);
}

function clientToGrid(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  const gx = ((clientX - rect.left) / rect.width) * solver.nx;
  const gy = ((clientY - rect.top) / rect.height) * solver.ny;
  return [
    Math.max(0, Math.min(solver.nx - 1, gx)),
    Math.max(0, Math.min(solver.ny - 1, gy))
  ];
}

function getInspectedCell() {
  if (state.tool === 'view' && pointer.hovering && !state.pinnedCell) {
    return { x: pointer.curX | 0, y: pointer.curY | 0 };
  }
  if (state.pinnedCell) return state.pinnedCell;
  return state.defaultInspectCell;
}

function computeDefaultInspectCell() {
  // Find an interesting boundary-layer cell right on the obstacle edge (or wake)
  const nx = solver.nx;
  const ny = solver.ny;
  for (let y = Math.round(ny * 0.25); y < Math.round(ny * 0.75); y++) {
    for (let x = Math.round(nx * 0.14); x < Math.round(nx * 0.55); x++) {
      if (solver.solid[y * nx + x] === CELL_SOLID && solver.solid[(y - 1) * nx + x] === CELL_FLUID) {
        state.defaultInspectCell = { x: Math.min(nx - 8, x + 2), y: Math.max(8, y - 1) };
        return;
      }
    }
  }
  state.defaultInspectCell = { x: Math.round(nx * 0.30), y: Math.round(ny * 0.48) };
}

// ---------------------------------------------------------------------------
// Live D2Q9 Velocity Stencil Microscope (Calculus Tab)
// ---------------------------------------------------------------------------
const stencilCanvas = document.getElementById('stencil-canvas');
const stencilCtx = stencilCanvas.getContext('2d');

function drawD2Q9Stencil(cellX, cellY) {
  const ctx = stencilCtx;
  const w = stencilCanvas.width;
  const h = stencilCanvas.height;
  ctx.clearRect(0, 0, w, h);

  const nx = solver.nx;
  const ny = solver.ny;
  const x = Math.max(1, Math.min(nx - 2, cellX | 0));
  const y = Math.max(1, Math.min(ny - 2, cellY | 0));
  const idx = y * nx + x;
  const isSolid = solver.solid[idx] === CELL_SOLID;

  document.getElementById('stencil-cell-label').textContent = isSolid
    ? `(${x}, ${y}) SOLID`
    : `(${x}, ${y})${state.pinnedCell ? ' PINNED' : ''}`;

  const cx = w * 0.33;
  const cy = h * 0.52;
  const maxArm = Math.min(w * 0.25, h * 0.39);

  // Subtle lattice box frame around the center cell
  ctx.save();
  ctx.strokeStyle = 'rgba(203, 214, 206, 0.16)';
  ctx.setLineDash([3, 3]);
  ctx.strokeRect(cx - maxArm * 0.92, cy - maxArm * 0.92, maxArm * 1.84, maxArm * 1.84);
  ctx.setLineDash([]);

  const dirs = [
    { name: 'f₀', dx: 0, dy: 0, w: 4 / 9, val: solver.f0[idx] },
    { name: 'f₁', dx: 1, dy: 0, w: 1 / 9, val: solver.f1[idx] },
    { name: 'f₂', dx: 0, dy: 1, w: 1 / 9, val: solver.f2[idx] },
    { name: 'f₃', dx: -1, dy: 0, w: 1 / 9, val: solver.f3[idx] },
    { name: 'f₄', dx: 0, dy: -1, w: 1 / 9, val: solver.f4[idx] },
    { name: 'f₅', dx: 1, dy: 1, w: 1 / 36, val: solver.f5[idx] },
    { name: 'f₆', dx: -1, dy: 1, w: 1 / 36, val: solver.f6[idx] },
    { name: 'f₇', dx: -1, dy: -1, w: 1 / 36, val: solver.f7[idx] },
    { name: 'f₈', dx: 1, dy: -1, w: 1 / 36, val: solver.f8[idx] }
  ];

  if (isSolid) {
    // Solid cell schematic showing bounce-back arrows
    ctx.fillStyle = 'rgba(37, 43, 44, 0.9)';
    ctx.fillRect(cx - 26, cy - 26, 52, 52);
    ctx.strokeStyle = '#eaae30';
    ctx.lineWidth = 2;
    ctx.strokeRect(cx - 26, cy - 26, 52, 52);

    ctx.fillStyle = '#fde08d';
    ctx.font = '600 11px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('SOLID', cx, cy - 5);
    ctx.fillStyle = '#9caea6';
    ctx.font = '500 9.5px ui-monospace, Menlo, monospace';
    ctx.fillText('bounce-back', cx, cy + 9);
  } else {
    // Draw the 8 directional populations scaled relative to their equilibrium weights w_i
    for (let i = 1; i <= 8; i++) {
      const d = dirs[i];
      const norm = Math.min(1.65, Math.max(0.35, d.val / d.w));
      const diagFactor = d.dx !== 0 && d.dy !== 0 ? 0.72 : 1.0;
      const len = maxArm * 0.58 * norm * diagFactor;
      const ex = cx + d.dx * len;
      const ey = cy + d.dy * len;

      // Check if neighbor in this direction is solid (bounce-back link!)
      const nIdx = (y + d.dy) * nx + (x + d.dx);
      const hitsWall = solver.solid[nIdx] === CELL_SOLID;

      ctx.strokeStyle = hitsWall ? '#f5be49' : (norm >= 1.0 ? '#1ec68a' : 'rgba(167, 243, 208, 0.52)');
      ctx.lineWidth = hitsWall ? 2.2 : 1.6;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(ex, ey);
      ctx.stroke();

      // Arrowhead
      const ang = Math.atan2(ey - cy, ex - cx);
      const ah = 5;
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - Math.cos(ang - 0.5) * ah, ey - Math.sin(ang - 0.5) * ah);
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - Math.cos(ang + 0.5) * ah, ey - Math.sin(ang + 0.5) * ah);
      ctx.stroke();

      // Direction label
      const lx = cx + d.dx * (maxArm * (diagFactor === 1 ? 0.96 : 0.78));
      const ly = cy + d.dy * (maxArm * (diagFactor === 1 ? 0.96 : 0.78));
      ctx.fillStyle = hitsWall ? '#fde08d' : '#8c9e96';
      ctx.font = '600 9px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(d.name, lx, ly);
    }

    // Center rest population f0 dot
    const r0 = 4.5 + 3.5 * Math.min(1.4, dirs[0].val / dirs[0].w);
    ctx.fillStyle = '#0c1112';
    ctx.strokeStyle = '#6ee7b7';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy, r0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Resultant macroscopic velocity vector u (thick bright saffron-gold arrow)
    const ux = solver.ux[idx];
    const uy = solver.uy[idx];
    const spd = Math.hypot(ux, uy);
    if (spd > 0.002) {
      const uLen = Math.min(maxArm * 0.92, spd * maxArm * 5.8);
      const ex = cx + (ux / spd) * uLen;
      const ey = cy + (uy / spd) * uLen;
      ctx.strokeStyle = '#fef08a';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      const ang = Math.atan2(ey - cy, ex - cx);
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - Math.cos(ang - 0.45) * 7, ey - Math.sin(ang - 0.45) * 7);
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - Math.cos(ang + 0.45) * 7, ey - Math.sin(ang + 0.45) * 7);
      ctx.stroke();
    }
  }

  // Right-side live f_0..f_8 readout table inside the microscope canvas
  const tx = w * 0.65;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = '600 9.5px ui-monospace, Menlo, monospace';
  ctx.fillStyle = '#8c9e96';
  ctx.fillText('LIVE fᵢ POPULATIONS', tx, 13);

  for (let i = 0; i < 9; i++) {
    const py = 28 + i * 14;
    const d = dirs[i];
    ctx.fillStyle = i === 0 ? '#6ee7b7' : '#9eb0a8';
    ctx.fillText(`${d.name}`, tx, py);
    ctx.fillStyle = isSolid ? '#64748b' : '#edf1ec';
    ctx.fillText(isSolid ? '  —  ' : d.val.toFixed(4), tx + 22, py);
    // Tiny mini bar
    if (!isSolid) {
      const barW = Math.min(34, Math.max(2, (d.val / d.w) * 20));
      ctx.fillStyle = i === 0 ? '#1ec68a' : '#eaae30';
      ctx.fillRect(tx + 66, py - 3, barW, 5);
    }
  }

  ctx.restore();

  // Update macroscopic moment boxes below stencil
  if (isSolid) {
    document.getElementById('m-rho').textContent = 'wall';
    document.getElementById('m-ux').textContent = '0.000';
    document.getElementById('m-uy').textContent = '0.000';
    document.getElementById('m-curl').textContent = '0.000';
  } else {
    const r = solver.rho[idx];
    const u = solver.ux[idx];
    const v = solver.uy[idx];
    const c = solver.curl[idx];
    document.getElementById('m-rho').textContent = r.toFixed(4);
    document.getElementById('m-ux').textContent = (u >= 0 ? '+' : '') + u.toFixed(3);
    document.getElementById('m-uy').textContent = (v >= 0 ? '+' : '') + v.toFixed(3);
    document.getElementById('m-curl').textContent = (c >= 0 ? '+' : '') + c.toFixed(4);
  }
}

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------
const presetGridEl = document.getElementById('preset-grid');

function buildPresetList() {
  presetGridEl.innerHTML = '';
  VORTEX_PRESETS.forEach((p, idx) => {
    const btn = document.createElement('button');
    btn.className = 'preset-card' + (idx === state.activePresetIdx ? ' active' : '');
    btn.innerHTML = `
      <div class="preset-card-top">
        <span class="preset-card-title">${p.name}</span>
        <span class="preset-card-tag">${p.category}</span>
      </div>
      <div class="preset-card-desc">${p.description}</div>
    `;
    btn.addEventListener('click', () => loadPreset(idx, true));
    presetGridEl.appendChild(btn);
  });
}

function syncSmokeAdvection() {
  solver.advectSmoke =
    solver.smokeMode !== 'off' &&
    (renderer.fieldMode === 'vortex-smoke' || renderer.fieldMode === 'smoke');
}

function loadPreset(idx, prewarm = false) {
  state.activePresetIdx = ((idx % VORTEX_PRESETS.length) + VORTEX_PRESETS.length) % VORTEX_PRESETS.length;
  const preset = VORTEX_PRESETS[state.activePresetIdx];

  solver.inletSpeed = preset.inletSpeed;
  solver.viscosity = preset.viscosity;
  solver.inletMode = preset.inletMode;
  solver.wallMode = preset.wallMode;
  solver.smokeMode = preset.smokeMode;
  syncSmokeAdvection();
  solver.updatePhysicsParams();

  preset.build(solver);
  solver.resetFlow();

  state.undoStack = [];
  state.liftHistory = [];
  state.pinnedCell = null;
  computeDefaultInspectCell();

  if (prewarm) {
    for (let i = 0; i < 260; i++) solver.step();
  }

  document.getElementById('active-preset-cat').textContent = preset.category;
  document.getElementById('active-preset-name').textContent = preset.name;
  document.getElementById('active-preset-desc').textContent = preset.description;

  document.getElementById('slider-speed-in').value = solver.inletSpeed.toFixed(3);
  document.getElementById('slider-visc').value = Math.log10(solver.viscosity).toFixed(2);
  document.getElementById('select-inlet').value = solver.inletMode;
  document.getElementById('select-walls').value = solver.wallMode;

  document.querySelectorAll('#smoke-buttons .chip').forEach((b) => {
    b.classList.toggle('active', b.dataset.smoke === solver.smokeMode);
  });

  syncPhysicsUI();

  document.querySelectorAll('.preset-card').forEach((card, i) => {
    card.classList.toggle('active', i === state.activePresetIdx);
  });
}

// ---------------------------------------------------------------------------
// Drawing & Safe Probe Interaction
// ---------------------------------------------------------------------------
function pushUndo() {
  state.undoStack.push(solver.captureGeometry());
  if (state.undoStack.length > 25) state.undoStack.shift();
}

function undoGeometry() {
  const snap = state.undoStack.pop();
  if (snap) solver.restoreGeometry(snap);
}

function commitShape(x0, y0, x1, y1) {
  const isSolid = state.tool === 'solid';
  const sym = state.symmetry;

  if (state.shape === 'line') {
    drawLine(solver, x0, y0, x1, y1, state.radius, isSolid, sym);
  } else if (state.shape === 'circle') {
    const r = Math.max(2, Math.hypot(x1 - x0, y1 - y0));
    drawDisk(solver, x0, y0, r, isSolid, sym);
  } else if (state.shape === 'ring') {
    const rOut = Math.max(4, Math.hypot(x1 - x0, y1 - y0));
    drawRing(solver, x0, y0, rOut * 0.65, rOut, isSolid, sym);
  } else if (state.shape === 'rect') {
    drawRect(solver, x0, y0, x1, y1, isSolid, sym);
  } else if (state.shape === 'airfoil') {
    const chord = Math.max(18, Math.hypot(x1 - x0, y1 - y0));
    const aoaDeg = (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI;
    drawAirfoil(solver, (x0 + x1) * 0.5, (y0 + y1) * 0.5, chord, aoaDeg, 0.16, 0.04, isSolid, sym);
  } else if (state.shape === 'star') {
    const rOut = Math.max(4, Math.hypot(x1 - x0, y1 - y0));
    const angle = Math.atan2(y1 - y0, x1 - x0);
    drawStar(solver, x0, y0, rOut, rOut * 0.46, state.starPoints, angle, isSolid, sym);
  } else if (state.shape === 'diamond') {
    const rx = Math.max(2, Math.abs(x1 - x0));
    const ry = Math.max(2, Math.abs(y1 - y0));
    drawDiamond(solver, x0, y0, rx, ry, 0, isSolid, sym);
  }
}

canvas.addEventListener('pointerdown', (e) => {
  const [gx, gy] = clientToGrid(e.clientX, e.clientY);

  // In safe View & Probe mode, clicking ONLY pins/unpins the read-only D2Q9 microscope cell!
  if (state.tool === 'view') {
    const cx = gx | 0, cy = gy | 0;
    if (state.pinnedCell && Math.hypot(state.pinnedCell.x - cx, state.pinnedCell.y - cy) < 6) {
      state.pinnedCell = null; // click again to unpin
    } else {
      state.pinnedCell = { x: cx, y: cy };
    }
    drawD2Q9Stencil(cx, cy);
    return;
  }

  canvas.setPointerCapture(e.pointerId);
  pointer.down = true;
  pointer.startX = gx;
  pointer.startY = gy;
  pointer.curX = gx;
  pointer.curY = gy;
  pointer.prevX = gx;
  pointer.prevY = gy;

  if (state.tool === 'solid' || state.tool === 'erase') {
    pushUndo();
    if (state.shape === 'brush') {
      drawDisk(solver, gx, gy, state.radius, state.tool === 'solid', state.symmetry);
    }
  } else {
    solver.applyFluidBrush(gx, gy, Math.max(8, state.radius * 2.4), state.tool, 1, 0);
  }
});

canvas.addEventListener('pointermove', (e) => {
  const [gx, gy] = clientToGrid(e.clientX, e.clientY);
  pointer.hovering = true;
  const dx = gx - pointer.curX;
  const dy = gy - pointer.curY;
  pointer.prevX = pointer.curX;
  pointer.prevY = pointer.curY;
  pointer.curX = gx;
  pointer.curY = gy;

  updateProbeHUD(gx | 0, gy | 0);

  if (!pointer.down || state.tool === 'view') return;
  if (state.tool === 'solid' || state.tool === 'erase') {
    if (state.shape === 'brush') {
      drawLine(solver, pointer.prevX, pointer.prevY, gx, gy, state.radius, state.tool === 'solid', state.symmetry);
    }
  } else {
    solver.applyFluidBrush(gx, gy, Math.max(8, state.radius * 2.4), state.tool, dx, dy);
  }
});

canvas.addEventListener('pointerup', (e) => {
  if (!pointer.down) return;
  const [gx, gy] = clientToGrid(e.clientX, e.clientY);
  pointer.down = false;
  if (state.tool === 'view') return;
  if ((state.tool === 'solid' || state.tool === 'erase') && state.shape !== 'brush') {
    commitShape(pointer.startX, pointer.startY, gx, gy);
  }
});

canvas.addEventListener('pointerleave', () => {
  pointer.hovering = false;
  document.getElementById('probe-coords').textContent = state.pinnedCell
    ? `Pinned (${state.pinnedCell.x}, ${state.pinnedCell.y}) · click to unpin`
    : 'Hover or click to inspect D2Q9 cell';
  document.getElementById('probe-vel').textContent = '';
  document.getElementById('probe-curl').textContent = '';
  document.getElementById('probe-rho').textContent = '';
});

function updateProbeHUD(x, y) {
  const idx = y * solver.nx + x;
  document.getElementById('probe-coords').textContent = `(${x}, ${y})`;
  if (solver.solid[idx] === CELL_FLUID) {
    const spd = Math.hypot(solver.ux[idx], solver.uy[idx]);
    const w = solver.curl[idx];
    const r = solver.rho[idx];
    document.getElementById('probe-vel').textContent = `|u| ${spd.toFixed(3)}`;
    document.getElementById('probe-curl').textContent = `ω ${w >= 0 ? '+' : ''}${w.toFixed(4)}`;
    document.getElementById('probe-rho').textContent = `ρ ${r.toFixed(3)}`;
  } else {
    document.getElementById('probe-vel').textContent = 'Solid Voxel';
    document.getElementById('probe-curl').textContent = 'Halfway bounce-back';
    document.getElementById('probe-rho').textContent = '';
  }
}

// ---------------------------------------------------------------------------
// Colorbar & Lift Sparkline
// ---------------------------------------------------------------------------
function updateColorbar() {
  const cb = document.getElementById('colorbar-canvas');
  const ctx = cb.getContext('2d');
  const mode = renderer.fieldMode;
  const lut = mode === 'speed'
    ? (renderer.isLightColormap() ? COLORMAPS['ink-speed'] : COLORMAPS.copper)
    : (COLORMAPS[renderer.colormap] || COLORMAPS['ink-white']);

  // Match stage plate backdrop cleanly to light paper palettes so there are zero harsh dark bars
  stageEl.classList.toggle('plate-white', renderer.colormap === 'ink-white');
  stageEl.classList.toggle('plate-parchment', renderer.colormap === 'archival-ink');

  const img = ctx.createImageData(cb.width, cb.height);
  for (let x = 0; x < cb.width; x++) {
    const li = Math.round((x / (cb.width - 1)) * 255);
    const r = lut[li * 3], g = lut[li * 3 + 1], b = lut[li * 3 + 2];
    for (let y = 0; y < cb.height; y++) {
      const p = (y * cb.width + x) * 4;
      img.data[p] = r;
      img.data[p + 1] = g;
      img.data[p + 2] = b;
      img.data[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const minLbl = document.getElementById('cb-min');
  const maxLbl = document.getElementById('cb-max');
  if (mode === 'speed') {
    minLbl.textContent = '0';
    maxLbl.textContent = 'Fast |u|';
  } else if (mode === 'pressure') {
    minLbl.textContent = 'Low P (Core)';
    maxLbl.textContent = 'High P';
  } else if (mode === 'smoke') {
    minLbl.textContent = 'Stream A';
    maxLbl.textContent = 'Stream B';
  } else {
    minLbl.textContent = 'CCW (-ω)';
    maxLbl.textContent = 'CW (+ω)';
  }
}

function drawSparkline() {
  const sc = document.getElementById('sparkline-canvas');
  const ctx = sc.getContext('2d');
  const w = sc.width;
  const h = sc.height;
  ctx.clearRect(0, 0, w, h);

  const hist = state.liftHistory;
  if (hist.length < 2) return;

  let maxAbs = 0.05;
  for (let i = 0; i < hist.length; i++) {
    const a = Math.abs(hist[i]);
    if (a > maxAbs) maxAbs = a;
  }
  maxAbs *= 1.18;

  const midY = h * 0.5;
  ctx.strokeStyle = 'rgba(203, 214, 206, 0.22)';
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(0, midY);
  ctx.lineTo(w, midY);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.beginPath();
  for (let i = 0; i < hist.length; i++) {
    const x = (i / (hist.length - 1)) * w;
    const y = midY - (hist[i] / maxAbs) * (h * 0.42);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#1ec68a';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  const cur = hist[hist.length - 1];
  document.getElementById('spark-label').textContent = `Lift = ${cur >= 0 ? '+' : ''}${cur.toFixed(2)}`;
}

// ---------------------------------------------------------------------------
// UI Wiring
// ---------------------------------------------------------------------------
function syncPhysicsUI() {
  document.getElementById('val-u0').textContent = solver.inletSpeed.toFixed(3);
  document.getElementById('val-visc').textContent = solver.viscosity.toFixed(4);
  const reStr = Math.round(solver.reynolds).toLocaleString();
  document.getElementById('val-re-side').textContent = `Re ≈ ${reStr}`;
  document.getElementById('stat-re').textContent = reStr;

  const reg = document.getElementById('re-regime');
  if (solver.reynolds < 55) reg.textContent = 'Steady Laminar';
  else if (solver.reynolds < 380) reg.textContent = 'Kármán Vortex Street';
  else reg.textContent = 'Turbulent Vortex Cascade';

  // Sync live Calculus tab numbers
  document.getElementById('math-grid-badge').textContent = `${solver.nx} × ${solver.ny}`;
  document.getElementById('math-cell-count').textContent = solver.n.toLocaleString();
  document.getElementById('math-dof-count').textContent = (solver.n * 9).toLocaleString();
  document.getElementById('m-tau').textContent = solver.tau.toFixed(4);
  document.getElementById('m-nu').textContent = solver.viscosity.toFixed(4);
  document.getElementById('m-omp').textContent = solver.omegaPlus.toFixed(2);
  document.getElementById('m-omm').textContent = solver.omegaMinus.toFixed(2);
}

function syncMeshButtons() {
  document.getElementById('btn-mesh-quick').classList.toggle('active', renderer.showLoupe);
  document.getElementById('btn-toggle-loupe').classList.toggle('active', renderer.showLoupe);
  document.getElementById('btn-toggle-mesh').classList.toggle('active', renderer.showMesh);
  document.getElementById('toggle-loupe').checked = renderer.showLoupe;
  document.getElementById('toggle-mesh').checked = renderer.showMesh;
}

function toggleLoupe() {
  renderer.showLoupe = !renderer.showLoupe;
  syncMeshButtons();
}

function toggleMeshGrid() {
  renderer.showMesh = !renderer.showMesh;
  syncMeshButtons();
}

document.getElementById('btn-mesh-quick').addEventListener('click', toggleLoupe);
document.getElementById('btn-toggle-loupe').addEventListener('click', toggleLoupe);
document.getElementById('btn-toggle-mesh').addEventListener('click', toggleMeshGrid);
document.getElementById('toggle-loupe').addEventListener('change', (e) => {
  renderer.showLoupe = e.target.checked;
  syncMeshButtons();
});
document.getElementById('toggle-mesh').addEventListener('change', (e) => {
  renderer.showMesh = e.target.checked;
  syncMeshButtons();
});

// Tabs
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
  });
});

function togglePlay() {
  state.running = !state.running;
  document.getElementById('play-icon').textContent = state.running ? '❚❚' : '▶';
  document.getElementById('play-label').textContent = state.running ? 'Pause' : 'Run';
}
document.getElementById('btn-play').addEventListener('click', togglePlay);

document.getElementById('btn-step').addEventListener('click', () => {
  state.running = false;
  document.getElementById('play-icon').textContent = '▶';
  document.getElementById('play-label').textContent = 'Run';
  solver.step();
  if (renderer.showParticles) solver.advectParticles(1.2);
  const ic = getInspectedCell();
  drawD2Q9Stencil(ic.x, ic.y);
});

document.getElementById('btn-reset-flow').addEventListener('click', () => {
  solver.resetFlow();
  state.liftHistory = [];
});

document.getElementById('btn-undo').addEventListener('click', undoGeometry);

document.getElementById('btn-snapshot').addEventListener('click', () => {
  const out = document.createElement('canvas');
  out.width = canvas.width;
  out.height = canvas.height;
  const ctx = out.getContext('2d');
  ctx.drawImage(canvas, 0, 0);
  ctx.drawImage(overlayCanvas, 0, 0);
  const link = document.createElement('a');
  link.download = `vortex-lbm-${VORTEX_PRESETS[state.activePresetIdx].id}-${solver.stepCount}.png`;
  link.href = out.toDataURL('image/png');
  link.click();
});

document.getElementById('btn-prev-preset').addEventListener('click', () => loadPreset(state.activePresetIdx - 1, true));
document.getElementById('btn-next-preset').addEventListener('click', () => loadPreset(state.activePresetIdx + 1, true));

function selectTool(tool) {
  state.tool = tool;
  canvas.classList.toggle('interactive', tool !== 'view');
  document.querySelectorAll('.tool-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tool === tool);
  });
}
document.querySelectorAll('.tool-btn').forEach((btn) => {
  btn.addEventListener('click', () => selectTool(btn.dataset.tool));
});

document.querySelectorAll('#shape-buttons .chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.shape = btn.dataset.shape;
    document.querySelectorAll('#shape-buttons .chip').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    if (state.tool !== 'solid' && state.tool !== 'erase') selectTool('solid');
  });
});

document.getElementById('slider-radius').addEventListener('input', (e) => {
  state.radius = parseFloat(e.target.value);
  document.getElementById('val-radius').textContent = `${state.radius} px`;
});
document.getElementById('slider-star-pts').addEventListener('input', (e) => {
  state.starPoints = parseInt(e.target.value, 10);
  document.getElementById('val-star-pts').textContent = String(state.starPoints);
});

document.querySelectorAll('#symmetry-buttons .chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.symmetry = btn.dataset.sym;
    document.querySelectorAll('#symmetry-buttons .chip').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
  });
});

document.getElementById('btn-clear-obstacles').addEventListener('click', () => {
  pushUndo();
  clearObstacles(solver);
  solver.resetFlow();
  computeDefaultInspectCell();
});

document.getElementById('btn-random-cylinders').addEventListener('click', () => {
  pushUndo();
  for (let i = 0; i < 6; i++) {
    const cx = (0.14 + Math.random() * 0.55) * solver.nx;
    const cy = (0.15 + Math.random() * 0.70) * solver.ny;
    const r = 4 + Math.random() * 7;
    drawDisk(solver, cx, cy, r, true, state.symmetry);
  }
});

// Physics controls
document.getElementById('slider-speed-in').addEventListener('input', (e) => {
  solver.inletSpeed = parseFloat(e.target.value);
  solver.updatePhysicsParams();
  syncPhysicsUI();
});

document.getElementById('slider-visc').addEventListener('input', (e) => {
  solver.viscosity = Math.pow(10, parseFloat(e.target.value));
  solver.updatePhysicsParams();
  syncPhysicsUI();
});

document.querySelectorAll('.re-preset').forEach((btn) => {
  btn.addEventListener('click', () => {
    solver.viscosity = parseFloat(btn.dataset.visc);
    document.getElementById('slider-visc').value = Math.log10(solver.viscosity).toFixed(2);
    solver.updatePhysicsParams();
    syncPhysicsUI();
    document.querySelectorAll('.re-preset').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
  });
});

document.getElementById('select-inlet').addEventListener('change', (e) => {
  solver.inletMode = e.target.value;
  solver.resetFlow();
});

document.getElementById('select-walls').addEventListener('change', (e) => {
  solver.wallMode = e.target.value;
});

document.getElementById('slider-spf').addEventListener('input', (e) => {
  state.stepsPerFrame = parseInt(e.target.value, 10);
  document.getElementById('val-spf').textContent = `${state.stepsPerFrame} steps/frame`;
});

document.getElementById('select-res').addEventListener('change', (e) => {
  const [nx, ny] = e.target.value.split('x').map(Number);
  solver.resize(nx, ny);
  resizeDisplayCanvas();
  loadPreset(state.activePresetIdx, true);
});

// Visuals controls
document.querySelectorAll('#field-buttons .chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    renderer.fieldMode = btn.dataset.field;
    syncSmokeAdvection();
    if (solver.advectSmoke) solver._injectInletDye();
    document.querySelectorAll('#field-buttons .chip').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    updateColorbar();
  });
});

document.querySelectorAll('#colormap-buttons .cmap-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    renderer.colormap = btn.dataset.cmap;
    document.querySelectorAll('#colormap-buttons .cmap-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    updateColorbar();
  });
});

document.querySelectorAll('#smoke-buttons .chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    solver.smokeMode = btn.dataset.smoke;
    syncSmokeAdvection();
    if (solver.smokeMode === 'off') {
      solver.dyeA.fill(0);
      solver.dyeB.fill(0);
    }
    document.querySelectorAll('#smoke-buttons .chip').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
  });
});

document.getElementById('slider-contrast').addEventListener('input', (e) => {
  renderer.contrast = parseFloat(e.target.value);
  document.getElementById('val-contrast').textContent = `${renderer.contrast.toFixed(2)}×`;
});

document.getElementById('slider-sharpness').addEventListener('input', (e) => {
  renderer.sharpness = parseFloat(e.target.value);
  document.getElementById('val-sharpness').textContent = renderer.sharpness.toFixed(2);
});

document.getElementById('toggle-particles').addEventListener('change', (e) => {
  renderer.showParticles = e.target.checked;
});
document.getElementById('toggle-vectors').addEventListener('change', (e) => {
  renderer.showVectors = e.target.checked;
});
document.getElementById('toggle-smooth').addEventListener('change', (e) => {
  renderer.smoothUpscale = e.target.checked;
});

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.code === 'Space') {
    e.preventDefault();
    togglePlay();
  } else if (e.key === 'r' || e.key === 'R') {
    solver.resetFlow();
    state.liftHistory = [];
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    undoGeometry();
  } else if (e.key === 's' || e.key === 'S') {
    state.running = false;
    document.getElementById('play-icon').textContent = '▶';
    document.getElementById('play-label').textContent = 'Run';
    solver.step();
    if (renderer.showParticles) solver.advectParticles(1.2);
  } else if (e.key === 'm' || e.key === 'M') {
    toggleLoupe();
  } else if (e.key === '0' || e.key === 'Escape') {
    selectTool('view');
  } else if (e.key >= '1' && e.key <= '5') {
    const tools = ['solid', 'erase', 'vortex', 'jet', 'dye'];
    selectTool(tools[Number(e.key) - 1]);
  }
});

// ---------------------------------------------------------------------------
// Main Loop
// ---------------------------------------------------------------------------
let lastFrame = performance.now();
let fpsAccum = 0;
let fpsFrames = 0;
let stepsAccum = 0;
let hudTimer = 0;

function tick(now) {
  const dt = now - lastFrame;
  lastFrame = now;
  fpsAccum += dt;
  fpsFrames++;

  if (state.running) {
    for (let s = 0; s < state.stepsPerFrame; s++) {
      solver.step();
    }
    stepsAccum += state.stepsPerFrame;
    if (renderer.showParticles) {
      solver.advectParticles(Math.min(4.0, state.stepsPerFrame * 0.45));
    }
  }

  const inspectCell = getInspectedCell();

  renderer.render(solver, {
    hovering: pointer.hovering,
    dragging: pointer.down,
    startX: pointer.startX,
    startY: pointer.startY,
    curX: pointer.curX,
    curY: pointer.curY,
    radius: state.radius,
    shape: state.shape,
    tool: state.tool,
    symmetry: state.symmetry,
    starPoints: state.starPoints,
    loupeCell: inspectCell
  });

  hudTimer += dt;
  if (hudTimer >= 140) {
    const elapsedSec = Math.max(0.01, fpsAccum / 1000);
    const fps = fpsFrames > 0 ? Math.round(fpsFrames / elapsedSec) : 60;
    const mlups = (stepsAccum * solver.n) / (elapsedSec * 1e6);
    hudTimer = 0;
    fpsAccum = 0;
    fpsFrames = 0;
    stepsAccum = 0;

    document.getElementById('stat-mlups').textContent = mlups.toFixed(1);
    document.getElementById('stat-drag').textContent = solver.dragForce.toFixed(2);
    document.getElementById('stat-lift').textContent = (solver.liftForce >= 0 ? '+' : '') + solver.liftForce.toFixed(2);
    document.getElementById('stat-steps').textContent = solver.stepCount.toLocaleString();
    document.getElementById('stat-fps').textContent = String(fps);

    drawD2Q9Stencil(inspectCell.x, inspectCell.y);

    if (state.running) {
      state.liftHistory.push(solver.liftForce);
      if (state.liftHistory.length > 100) state.liftHistory.shift();
      drawSparkline();
    }
  }

  requestAnimationFrame(tick);
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------
buildPresetList();
if (isCompactScreen) {
  document.getElementById('slider-spf').value = String(state.stepsPerFrame);
  document.getElementById('val-spf').textContent = `${state.stepsPerFrame} steps/frame`;
  document.getElementById('select-res').value = '280x136';
}
resizeDisplayCanvas();
loadPreset(0, false);
updateColorbar();
syncMeshButtons();

for (let i = 0; i < 540; i++) {
  solver.step();
}
state.liftHistory.push(solver.liftForce);
drawD2Q9Stencil(state.defaultInspectCell.x, state.defaultInspectCell.y);

requestAnimationFrame(tick);
