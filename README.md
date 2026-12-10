# VortexLBM 2D — Navier–Stokes Lattice Boltzmann Wind Tunnel

An interactive, zero-dependency 2D Navier–Stokes Computational Fluid Dynamics (CFD) simulator powered by the **Lattice Boltzmann Method (D2Q9)** and a **WebGL2 Catmull-Rom bicubic GPU renderer**, built for real-time experimentation with complex geometries and vortex shedding.

**[Live Demo on GitHub Pages → https://sduprey.github.io/lattice_boltzmann_2d/](https://sduprey.github.io/lattice_boltzmann_2d/)**

---

## Highlights

- **D2Q9 Navier–Stokes Solver (`TRT + Smagorinsky LES`)**
  - Two-Relaxation-Time ($\Lambda = 1/4$) collision with fast-path Smagorinsky sub-grid eddy viscosity for sharp, stable high-Reynolds vortex shedding ($Re \approx 50 \to 700+$).
  - Exact **Zou–He velocity inlet** (Uniform, Poiseuille Channel, Central Jet, Shear Layer, Lid-Driven Cavity), **Zou–He constant-pressure outlet**, and **halfway bounce-back** on arbitrary solid obstacles.
  - Real-time aerodynamic **Drag** & **Lift** forces via LBM momentum exchange + live oscillating `Lift(t)` vortex-shedding sparkline.
- **Razor-Sharp Wind-Tunnel Smoke & WebGL2 Rendering**
  - **2nd-order MacCormack (BFECC)** passive dye advection with min/max flux limiter so smoke ribbons curl into thin, multi-turn spiral filaments without numerical blur.
  - **16-tap Catmull-Rom bicubic WebGL2 shader** with Laplacian filament crispness and vector-smooth anti-aliased solid obstacle contours.
  - 5 scientific display fields (**Vorticity + Smoke**, **Pure Vorticity $\omega$**, **Laser Smoke**, **Velocity Speed $|\mathbf{u}|$**, **Pressure $\Delta\rho$**) and 4 colormaps (**Cyan–Amber**, **Neon Prism**, **CFD Red–Blue**, **Inferno**).
- **11 Curated Vortex Geometries & Interactive Draw Studio**
  - *Kármán Vortex Street*, *Stalled NACA Airfoil*, *Twin Vortex Collision*, *Stellar Gear Rotor*, *Kelvin–Helmholtz Jet*, *Tesla Fluidic Valve*, *Coandă Sweeping Jet*, *Vortex Pin Forest*, *Step & Open Cavity*, *Venturi Vortex Nozzle*, and *Blank Wind Tunnel*.
  - Paint or stamp custom obstacles live mid-simulation (**Freehand**, **Wall Line**, **Cylinder**, **NACA Airfoil Wing**, **Hollow Ring**, **Box**, **Star / Gear**, **Diamond**) with mirror symmetry, Undo (`Ctrl+Z`), and live **Spawn Vortex**, **Jet Push**, and **Spray Smoke** tools.

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play / Pause |
| `S` | Advance 10 LBM timesteps |
| `R` | Reset flow (keeps custom geometry) |
| `1` – `5` | Switch tools (Solid Wall, Eraser, Spawn Vortex, Jet Push, Spray Smoke) |
| `Ctrl + Z` | Undo last geometry edit |

## Running Locally

No build step or external dependencies required — serve with Node.js (or any static HTTP server):

```bash
node serve.mjs
```

Then open [http://127.0.0.1:4173](http://127.0.0.1:4173).
