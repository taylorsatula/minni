// Waves made by the boat.
//
// The hull presses on the sea surface. In linear potential-flow theory a pressure
// distribution p on a free surface obeys
//     d(phi)/dt = -g eta - p / rho        (dynamic surface condition)
//     d(eta)/dt = |k| phi_k               (kinematic condition, deep water, per mode)
// Solved spectrally (exact dispersion) on a grid that follows the boat. Moving the
// pressure patch produces the Kelvin wake, the bow and stern waves, and the wave-making
// resistance (the hull feels the elevated water at the bow and the trough under the stern).
// Heaving and pitching radiate waves too, which damps those motions.
// Waves leaving the domain are absorbed by a sponge layer at its edges.

import { FFT2D, freqIndex } from './fft';
import { G, RHO_W, TWO_PI } from './constants';

export class WakeSim {
  readonly n: number;
  readonly cell: number;
  readonly size: number;
  originX = 0; // world position of grid index (0,0)
  originZ = 0;
  eta: Float64Array;
  phi: Float64Array;
  press: Float64Array; // hull pressure / (rho g) = depth of hull below the ambient surface, m
  private re: Float64Array;
  private im: Float64Array;
  private tmp: Float64Array;
  private fft: FFT2D;
  private omega: Float64Array;
  private kmag: Float64Array;
  private sponge: Float64Array;
  initialized = false;

  constructor(n = 128, cell = 0.5) {
    this.n = n;
    this.cell = cell;
    this.size = n * cell;
    const n2 = n * n;
    this.eta = new Float64Array(n2);
    this.phi = new Float64Array(n2);
    this.press = new Float64Array(n2);
    this.re = new Float64Array(n2);
    this.im = new Float64Array(n2);
    this.tmp = new Float64Array(n2);
    this.fft = new FFT2D(n);
    this.omega = new Float64Array(n2);
    this.kmag = new Float64Array(n2);
    const dk = TWO_PI / this.size;
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const k = Math.hypot(freqIndex(i, n) * dk, freqIndex(j, n) * dk);
        this.kmag[j * n + i] = k;
        this.omega[j * n + i] = Math.sqrt(G * k);
      }
    this.sponge = new Float64Array(n2);
    const w = 14; // cells
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const d = Math.min(i, j, n - 1 - i, n - 1 - j);
        const s = d >= w ? 0 : Math.pow(1 - d / w, 2);
        this.sponge[j * n + i] = s;
      }
  }

  /** Keep the grid centered on (x, z) by shifting whole cells. */
  recenter(x: number, z: number) {
    const n = this.n, c = this.cell;
    const wantX = Math.floor(x / c) * c - (n / 2) * c;
    const wantZ = Math.floor(z / c) * c - (n / 2) * c;
    const di = Math.round((wantX - this.originX) / c), dj = Math.round((wantZ - this.originZ) / c);
    if (!this.initialized || Math.abs(di) >= n || Math.abs(dj) >= n) {
      this.originX = wantX;
      this.originZ = wantZ;
      this.eta.fill(0);
      this.phi.fill(0);
      return;
    }
    if (di === 0 && dj === 0) return;
    for (const f of [this.eta, this.phi]) {
      const t = this.tmp;
      t.fill(0);
      for (let j = 0; j < n; j++) {
        const sj = j + dj;
        if (sj < 0 || sj >= n) continue;
        for (let i = 0; i < n; i++) {
          const si = i + di;
          if (si < 0 || si >= n) continue;
          t[j * n + i] = f[sj * n + si];
        }
      }
      f.set(t);
    }
    this.originX += di * c;
    this.originZ += dj * c;
  }

  /**
   * Advance by dt. depthAt(x, z) returns how far the hull bottom is below the ambient
   * water surface at world (x, z) (0 where there is no hull).
   */
  step(dt: number, depthAt: (x: number, z: number) => number, bbox: { x0: number; x1: number; z0: number; z1: number }) {
    const n = this.n, c = this.cell;
    const P = this.press;
    P.fill(0);
    const i0 = Math.max(0, Math.floor((bbox.x0 - this.originX) / c)), i1 = Math.min(n - 1, Math.ceil((bbox.x1 - this.originX) / c));
    const j0 = Math.max(0, Math.floor((bbox.z0 - this.originZ) / c)), j1 = Math.min(n - 1, Math.ceil((bbox.z1 - this.originZ) / c));
    // supersample each cell for a smooth footprint
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        let s = 0;
        for (let a = 0; a < 2; a++)
          for (let b = 0; b < 2; b++) s += depthAt(this.originX + (i + 0.25 + 0.5 * a) * c, this.originZ + (j + 0.25 + 0.5 * b) * c);
        P[j * n + i] = s * 0.25;
      }
    if (!this.initialized) {
      // start in hydrostatic equilibrium: the water under the hull is depressed by its draft
      for (let g = 0; g < n * n; g++) this.eta[g] = -P[g];
      this.initialized = true;
    }
    // forcing: d(phi)/dt = -p/rho = -g * depth
    const phi = this.phi, eta = this.eta;
    for (let g = 0; g < n * n; g++) phi[g] -= G * P[g] * dt;
    // spectral free-surface propagation, packed Z = eta + i phi
    const re = this.re, im = this.im;
    re.set(eta);
    im.set(phi);
    this.fft.transform(re, im, false);
    const nuNum = 2e-4; // small numerical viscosity for grid-scale noise
    for (let j = 0; j <= n / 2; j++) {
      for (let i = 0; i < n; i++) {
        if ((j === 0 || j === n / 2) && i > n / 2) continue;
        const g = j * n + i;
        const mg = ((n - j) % n) * n + ((n - i) % n);
        const k = this.kmag[g], w = this.omega[g];
        // unpack eta_k, phi_k
        const Er = 0.5 * (re[g] + re[mg]), Ei = 0.5 * (im[g] - im[mg]);
        const Pr = 0.5 * (im[g] + im[mg]), Pi = -0.5 * (re[g] - re[mg]);
        let nEr = Er, nEi = Ei, nPr = Pr, nPi = Pi;
        if (k > 0) {
          const cs = Math.cos(w * dt), sn = Math.sin(w * dt);
          const damp = Math.exp(-2 * nuNum * k * k * dt);
          const a = (k / w) * sn, b = (w / k) * sn;
          nEr = damp * (cs * Er + a * Pr);
          nEi = damp * (cs * Ei + a * Pi);
          nPr = damp * (-b * Er + cs * Pr);
          nPi = damp * (-b * Ei + cs * Pi);
        } else {
          // mean level: keep it, and drop the (physically irrelevant) mean potential
          nPr = 0;
          nPi = 0;
        }
        re[g] = nEr - nPi;
        im[g] = nEi + nPr;
        if (mg !== g) {
          re[mg] = nEr + nPi;
          im[mg] = -nEi + nPr;
        }
      }
    }
    this.fft.transform(re, im, true);
    const inv = 1 / (n * n);
    const sp = this.sponge;
    const kdt = Math.min(1, 6 * dt);
    for (let g = 0; g < n * n; g++) {
      const s = 1 - sp[g] * kdt;
      eta[g] = re[g] * inv * s;
      phi[g] = im[g] * inv * s;
    }
  }

  private bil(f: Float64Array, x: number, z: number) {
    const n = this.n;
    const u = (x - this.originX) / this.cell - 0.5, v = (z - this.originZ) / this.cell - 0.5;
    if (u < 0 || v < 0 || u >= n - 1 || v >= n - 1) return 0;
    const i0 = Math.floor(u), j0 = Math.floor(v), fu = u - i0, fv = v - j0;
    const g = j0 * n + i0;
    return (f[g] * (1 - fu) + f[g + 1] * fu) * (1 - fv) + (f[g + n] * (1 - fu) + f[g + n + 1] * fu) * fv;
  }

  /** Wave elevation made by the boat (what is drawn), m. */
  elevation(x: number, z: number) {
    return this.bil(this.eta, x, z);
  }

  /** Dynamic part felt by the hull: wake elevation minus the static depression of its own weight. */
  dynamicElevation(x: number, z: number) {
    return this.bil(this.eta, x, z) + this.bil(this.press, x, z);
  }
}
