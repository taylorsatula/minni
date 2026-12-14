// Atmospheric surface layer over the archipelago.
//
// The near-surface wind (reported at 10 m) is simulated as a 2D incompressible fluid on a
// periodic grid. Its momentum budget:
//   - advection by itself (semi-Lagrangian)
//   - downward turbulent mixing of momentum from the free-atmosphere wind aloft
//     (the weather), slow in the background, fast inside convective downdraft cells.
//     Those cells are where gusts come from: they carry faster, veered air down.
//   - surface drag: over the sea with the drag coefficient implied by the sea roughness
//     the waves report; over land via terrain roughness and blocking (islands leave
//     wind shadows and accelerate flow around headlands)
//   - Coriolis (15 N): turns the surface wind relative to the wind aloft (Ekman turning)
//   - pressure projection (incompressibility) and eddy viscosity, done spectrally
//
// Smaller turbulence than the 64 m grid is a frozen von Karman field carried by the mean
// wind (Taylor's hypothesis), with intensity set by the friction velocity u*.
// The vertical profile is the log law with the roughness the waves provide.

import { FFT2D, freqIndex } from './fft';
import { RNG } from './rng';
import { KAPPA, TWO_PI } from './constants';
import { WORLD_SIZE, TerrainMap } from './terrain';

const OMEGA_EARTH = 7.292e-5;
const LAT = 15 * (Math.PI / 180);
const F_CORIOLIS = 2 * OMEGA_EARTH * Math.sin(LAT);
const H_BL = 300; // depth over which surface stress acts on the layer, m
const K_MIX_BG = 1.5e-4; // background momentum exchange with air aloft, 1/s
const NU_EDDY = 25; // eddy viscosity at grid scale, m^2/s

interface MixCell {
  x: number;
  z: number;
  r: number;
  age: number;
  life: number;
  k: number;
}

export interface WeatherState {
  aloftSpeed: number; // m/s
  aloftDir: number; // direction the wind aloft blows toward, rad (atan2(z, x))
}

export class Atmosphere {
  readonly n = 128;
  readonly L = WORLD_SIZE;
  readonly dx: number;
  u: Float64Array; // x component of U10
  v: Float64Array; // z component of U10
  private u2: Float64Array;
  private v2: Float64Array;
  private landK: Float32Array; // land drag rate 1/s
  private kmix: Float64Array;
  private fft: FFT2D;
  private re: Float64Array;
  private im: Float64Array;
  cells: MixCell[] = [];
  private rng: RNG;
  weather: WeatherState;
  private weatherTarget: WeatherState;
  private weatherClock = 0;
  z0Sea = 1.5e-4; // set from the wave model
  time = 0;

  // sub-grid turbulence (frozen field)
  readonly tn = 64;
  readonly tL = 640;
  private tu!: Float32Array;
  private tv!: Float32Array;
  turbOffX = 0;
  turbOffZ = 0;
  meanU = 0;
  meanV = 0;

  constructor(terrain: TerrainMap, weather: WeatherState, seed = 11) {
    const n = this.n;
    this.dx = this.L / n;
    this.u = new Float64Array(n * n);
    this.v = new Float64Array(n * n);
    this.u2 = new Float64Array(n * n);
    this.v2 = new Float64Array(n * n);
    this.re = new Float64Array(n * n);
    this.im = new Float64Array(n * n);
    this.landK = new Float32Array(n * n);
    this.kmix = new Float64Array(n * n);
    this.fft = new FFT2D(n);
    this.rng = new RNG(seed);
    this.weather = { ...weather };
    this.weatherTarget = { ...weather };
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        // average terrain over the cell
        let hmax = -1e9, land = 0;
        for (let a = 0; a < 4; a++)
          for (let b = 0; b < 4; b++) {
            const h = terrain.at((i + (a + 0.5) / 4) * this.dx, (j + (b + 0.5) / 4) * this.dx);
            if (h > 0) land++;
            hmax = Math.max(hmax, h);
          }
        const frac = land / 16;
        // rough land (vegetation) plus blocking by relief
        const k = frac * (1 / 600) + Math.max(0, hmax) / 60 / 80;
        this.landK[j * n + i] = k;
      }
    }
    // initial condition: equilibrium-ish open-sea wind
    const ue = 0.8 * weather.aloftSpeed;
    const dir = weather.aloftDir + 0.17;
    this.u.fill(ue * Math.cos(dir));
    this.v.fill(ue * Math.sin(dir));
    this.buildTurbulence(seed + 1);
  }

  private buildTurbulence(seed: number) {
    const n = this.tn, rng = new RNG(seed), fft = new FFT2D(n);
    const Lt = 60; // integral length scale, m
    const make = () => {
      const re = new Float64Array(n * n), im = new Float64Array(n * n);
      const dk = TWO_PI / this.tL;
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const kx = freqIndex(i, n) * dk, kz = freqIndex(j, n) * dk;
          const k = Math.hypot(kx, kz);
          if (k === 0) continue;
          const kl = k * Lt;
          const P = Math.pow(1 + kl * kl, -11 / 6) * kl * kl; // von Karman-like, 2D slice
          const a = Math.sqrt(P / Math.max(k, 1e-6));
          re[j * n + i] = a * rng.gauss();
          im[j * n + i] = a * rng.gauss();
        }
      fft.transform(re, im, true);
      let s = 0;
      for (let g = 0; g < n * n; g++) s += re[g] * re[g];
      const sd = Math.sqrt(s / (n * n));
      const out = new Float32Array(n * n);
      for (let g = 0; g < n * n; g++) out[g] = re[g] / sd;
      return out;
    };
    this.tu = make();
    this.tv = make();
  }

  /** Slowly wander the weather aloft. */
  private evolveWeather(dt: number) {
    this.weatherClock -= dt;
    if (this.weatherClock <= 0) {
      this.weatherClock = this.rng.range(600, 1500);
      const base = this.baseWeather;
      this.weatherTarget = {
        aloftSpeed: Math.max(3, base.aloftSpeed * this.rng.range(0.8, 1.2)),
        aloftDir: base.aloftDir + this.rng.range(-0.25, 0.25),
      };
    }
    const a = Math.min(1, dt / 400);
    this.weather.aloftSpeed += (this.weatherTarget.aloftSpeed - this.weather.aloftSpeed) * a;
    let dd = this.weatherTarget.aloftDir - this.weather.aloftDir;
    dd = Math.atan2(Math.sin(dd), Math.cos(dd));
    this.weather.aloftDir += dd * a;
  }
  baseWeather: WeatherState = { aloftSpeed: 9, aloftDir: Math.PI };

  setBaseWeather(w: WeatherState) {
    this.baseWeather = { ...w };
    this.weatherTarget = { ...w };
  }

  private sampleGrid(f: Float64Array, x: number, z: number) {
    const n = this.n;
    let u = x / this.dx - 0.5, v = z / this.dx - 0.5;
    u -= Math.floor(u / n) * n;
    v -= Math.floor(v / n) * n;
    let i0 = Math.floor(u), j0 = Math.floor(v);
    if (i0 >= n) i0 = n - 1;
    if (j0 >= n) j0 = n - 1;
    const fu = u - i0, fv = v - j0;
    const i1 = i0 + 1 === n ? 0 : i0 + 1, j1 = j0 + 1 === n ? 0 : j0 + 1;
    return (f[j0 * n + i0] * (1 - fu) + f[j0 * n + i1] * fu) * (1 - fv) + (f[j1 * n + i0] * (1 - fu) + f[j1 * n + i1] * fu) * fv;
  }

  step(dt: number) {
    this.time += dt;
    this.evolveWeather(dt);
    const n = this.n, dx = this.dx, u = this.u, v = this.v, u2 = this.u2, v2 = this.v2;
    const W = this.weather;
    const ua = W.aloftSpeed * Math.cos(W.aloftDir), va = W.aloftSpeed * Math.sin(W.aloftDir);

    // convective downdraft cells: spawn (Poisson), move with the air aloft, decay
    const area = this.L * this.L;
    const rate = 5e-9 * area * Math.min(1.5, W.aloftSpeed / 8);
    if (this.rng.next() < rate * dt) {
      this.cells.push({
        x: this.rng.next() * this.L,
        z: this.rng.next() * this.L,
        r: this.rng.range(120, 380),
        age: 0,
        life: this.rng.range(150, 420),
        k: this.rng.range(1 / 70, 1 / 30),
      });
    }
    for (const c of this.cells) {
      c.age += dt;
      c.x += 0.85 * ua * dt;
      c.z += 0.85 * va * dt;
    }
    this.cells = this.cells.filter((c) => c.age < c.life);

    // semi-Lagrangian advection
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const g = j * n + i;
        const x = (i + 0.5) * dx - u[g] * dt;
        const z = (j + 0.5) * dx - v[g] * dt;
        u2[g] = this.sampleGrid(u, x, z);
        v2[g] = this.sampleGrid(v, x, z);
      }
    }

    // mixing from aloft, surface drag, land, Coriolis
    const cdSea = Math.pow(KAPPA / Math.log(10 / this.z0Sea), 2);
    const kmix = this.kmix;
    kmix.fill(K_MIX_BG);
    for (const c of this.cells) {
      const env = Math.sin((Math.PI * c.age) / c.life);
      const rc = Math.ceil((1.8 * c.r) / dx);
      const amp = c.k * env, ir2 = 1 / (c.r * c.r);
      const ci = Math.floor(c.x / dx), cj = Math.floor(c.z / dx);
      for (let dj = -rc; dj <= rc; dj++)
        for (let di = -rc; di <= rc; di++) {
          const ii = (((ci + di) % n) + n) % n, jj = (((cj + dj) % n) + n) % n;
          const px = (ci + di + 0.5) * dx - c.x, pz = (cj + dj + 0.5) * dx - c.z;
          const q = (px * px + pz * pz) * ir2;
          if (q < 3.2) kmix[jj * n + ii] += amp * Math.exp(-q);
        }
    }
    let su = 0, sv = 0;
    for (let g = 0; g < n * n; g++) {
      let uu = u2[g], vv = v2[g];
      const sp = Math.hypot(uu, vv);
      const km = kmix[g];
      // Coriolis acceleration in (x, z): (-f v, +f u); damping terms implicit
      const damp = (cdSea * sp) / H_BL + this.landK[g];
      uu = (uu + dt * (km * ua - F_CORIOLIS * vv)) / (1 + dt * (km + damp));
      vv = (vv + dt * (km * va + F_CORIOLIS * uu)) / (1 + dt * (km + damp));
      u2[g] = uu;
      v2[g] = vv;
      su += uu;
      sv += vv;
    }
    this.meanU = su / (n * n);
    this.meanV = sv / (n * n);

    // spectral projection + eddy viscosity: pack (u + i v)
    const re = this.re, im = this.im;
    re.set(u2);
    im.set(v2);
    this.fft.transform(re, im, false);
    const dk = TWO_PI / this.L;
    for (let j = 0; j <= n / 2; j++) {
      for (let i = 0; i < n; i++) {
        const g = j * n + i;
        const mg = ((n - j) % n) * n + ((n - i) % n);
        if (j === n / 2 && i > n / 2) continue;
        if ((j === 0 || j === n / 2) && i > n / 2) continue;
        const kx = freqIndex(i, n) * dk, kz = freqIndex(j, n) * dk;
        const k2 = kx * kx + kz * kz;
        // unpack the two real fields
        const Ur = 0.5 * (re[g] + re[mg]), Ui = 0.5 * (im[g] - im[mg]);
        const Vr = 0.5 * (im[g] + im[mg]), Vi = -0.5 * (re[g] - re[mg]);
        let pUr = Ur, pUi = Ui, pVr = Vr, pVi = Vi;
        if (k2 > 0) {
          const dr = (kx * Ur + kz * Vr) / k2, di = (kx * Ui + kz * Vi) / k2;
          pUr -= kx * dr;
          pUi -= kx * di;
          pVr -= kz * dr;
          pVi -= kz * di;
          const visc = Math.exp(-NU_EDDY * k2 * dt);
          pUr *= visc;
          pUi *= visc;
          pVr *= visc;
          pVi *= visc;
        }
        // repack: Z(k) = U + iV ; Z(-k) = conj(U) + i conj(V)
        re[g] = pUr - pVi;
        im[g] = pUi + pVr;
        if (mg !== g) {
          re[mg] = pUr + pVi;
          im[mg] = -pUi + pVr;
        }
      }
    }
    this.fft.transform(re, im, true);
    const inv = 1 / (n * n);
    for (let g = 0; g < n * n; g++) {
      u[g] = re[g] * inv;
      v[g] = im[g] * inv;
    }

    // frozen turbulence carried by the regional mean wind
    this.turbOffX += this.meanU * dt;
    this.turbOffZ += this.meanV * dt;
  }

  /** Friction velocity for a 10 m wind speed over the sea. */
  ustarFor(speed: number) {
    return (KAPPA * speed) / Math.log(10 / this.z0Sea);
  }

  private sampleTurb(f: Float32Array, x: number, z: number) {
    const n = this.tn, c = this.tL / n;
    let u = (x - this.turbOffX) / c, v = (z - this.turbOffZ) / c;
    u -= Math.floor(u / n) * n;
    v -= Math.floor(v / n) * n;
    let i0 = Math.floor(u), j0 = Math.floor(v);
    if (i0 >= n) i0 = n - 1;
    if (j0 >= n) j0 = n - 1;
    const fu = u - i0, fv = v - j0;
    const i1 = (i0 + 1) % n, j1 = (j0 + 1) % n;
    return (f[j0 * n + i0] * (1 - fu) + f[j0 * n + i1] * fu) * (1 - fv) + (f[j1 * n + i0] * (1 - fu) + f[j1 * n + i1] * fu) * fv;
  }

  /** Resolved 10 m wind (no sub-grid turbulence). */
  windResolved(x: number, z: number, out: { x: number; z: number }) {
    out.x = this.sampleGrid(this.u, x, z);
    out.z = this.sampleGrid(this.v, x, z);
    return out;
  }

  /** 10 m wind including sub-grid turbulence. */
  wind10(x: number, z: number, out: { x: number; z: number }) {
    const ux = this.sampleGrid(this.u, x, z), uz = this.sampleGrid(this.v, x, z);
    const sp = Math.hypot(ux, uz);
    const us = this.ustarFor(sp);
    const a = sp > 1e-3 ? ux / sp : 1, b = sp > 1e-3 ? uz / sp : 0;
    const tl = 2.4 * us * this.sampleTurb(this.tu, x, z);
    const tt = 1.9 * us * this.sampleTurb(this.tv, x, z);
    out.x = ux + a * tl - b * tt;
    out.z = uz + b * tl + a * tt;
    return out;
  }

  /** Wind vector at height y above the sea surface (log law, z0 from the waves). */
  windAt(x: number, y: number, z: number, out: { x: number; z: number }) {
    this.wind10(x, z, out);
    const z0 = this.z0Sea;
    const yy = Math.max(y, z0 * 2);
    const f = Math.log(yy / z0) / Math.log(10 / z0);
    out.x *= f;
    out.z *= f;
    return out;
  }
}
