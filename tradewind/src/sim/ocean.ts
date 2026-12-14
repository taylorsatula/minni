// Ocean surface synthesized from the evolving wave spectrum.
//
// Every grid wavevector k is an individual linear deep-water wave obeying the
// dispersion relation omega^2 = g|k|. Its amplitude follows the spectrum that the wind
// has built (see spectrum.ts); its phase advances at omega. Surface particles move on
// the first-order Lagrangian orbits of linear theory (horizontal displacement
// D = i k/|k| eta), which is what makes crests sharp and troughs wide.
//
// Three periodic cascades of different sizes cover long swell down to short chop.
// Each field is stored as RGBA float: (eta, Dx, Dz, 0). Surface particle velocities
// come from differencing successive frames at the same Lagrangian label.

import { FFT2D, freqIndex } from './fft';
import { WaveSpectrum } from './spectrum';
import { RNG } from './rng';
import { G, TWO_PI } from './constants';

export interface CascadeSpec {
  L: number;
  kLo: number;
  kHi: number;
  N: number;
}

export const DEFAULT_CASCADES: CascadeSpec[] = [
  { L: 1013, kLo: 0, kHi: 0.3, N: 128 },
  { L: 137, kLo: 0.3, kHi: 1.4, N: 64 },
  { L: 17.3, kLo: 1.4, kHi: 10.5, N: 64 },
];

export class OceanCascade {
  readonly N: number;
  readonly L: number;
  readonly dk: number;
  readonly modes: Int32Array; // grid indices in band
  readonly mirror: Int32Array; // grid index of -k for each grid index
  readonly kx: Float32Array;
  readonly kz: Float32Array;
  readonly kmag: Float32Array;
  readonly omega: Float32Array;
  readonly amp: Float32Array; // current rms-consistent amplitude per grid index
  readonly xiRe: Float32Array;
  readonly xiIm: Float32Array;
  readonly field: Float32Array; // N*N*4: eta, Dx, Dz, 0
  readonly prevField: Float32Array;
  private aRe: Float64Array;
  private aIm: Float64Array;
  private r1: Float64Array;
  private i1: Float64Array;
  private r2: Float64Array;
  private i2: Float64Array;

  constructor(spec: CascadeSpec, rng: RNG) {
    const N = spec.N;
    this.N = N;
    this.L = spec.L;
    this.dk = TWO_PI / spec.L;
    const n2 = N * N;
    this.kx = new Float32Array(n2);
    this.kz = new Float32Array(n2);
    this.kmag = new Float32Array(n2);
    this.omega = new Float32Array(n2);
    this.amp = new Float32Array(n2);
    this.xiRe = new Float32Array(n2);
    this.xiIm = new Float32Array(n2);
    this.mirror = new Int32Array(n2);
    this.field = new Float32Array(n2 * 4);
    this.prevField = new Float32Array(n2 * 4);
    this.aRe = new Float64Array(n2);
    this.aIm = new Float64Array(n2);
    this.r1 = new Float64Array(n2);
    this.i1 = new Float64Array(n2);
    this.r2 = new Float64Array(n2);
    this.i2 = new Float64Array(n2);
    const list: number[] = [];
    for (let iz = 0; iz < N; iz++) {
      for (let ix = 0; ix < N; ix++) {
        const g = iz * N + ix;
        const mx = freqIndex(ix, N), mz = freqIndex(iz, N);
        const kx = mx * this.dk, kz = mz * this.dk;
        const k = Math.hypot(kx, kz);
        this.kx[g] = kx;
        this.kz[g] = kz;
        this.kmag[g] = k;
        this.omega[g] = Math.sqrt(G * k);
        this.mirror[g] = ((N - iz) % N) * N + ((N - ix) % N);
        this.xiRe[g] = rng.gauss() * Math.SQRT1_2;
        this.xiIm[g] = rng.gauss() * Math.SQRT1_2;
        const nyq = Math.abs(mx) === N / 2 || Math.abs(mz) === N / 2;
        if (!nyq && k > 0 && k >= spec.kLo && k < spec.kHi) list.push(g);
      }
    }
    this.modes = Int32Array.from(list);
  }

  /** Recompute each mode's amplitude from the spectrum. */
  refresh(sp: WaveSpectrum) {
    const dk2 = this.dk * this.dk;
    for (let m = 0; m < this.modes.length; m++) {
      const g = this.modes[m];
      const k = this.kmag[g];
      const om = this.omega[g];
      const f = om / TWO_PI;
      const th = Math.atan2(this.kz[g], this.kx[g]);
      const E = sp.sample(f, th);
      const cg = 0.5 * Math.sqrt(G / k);
      const F2 = (E * cg) / (TWO_PI * k);
      this.amp[g] = Math.sqrt(2 * F2 * dk2);
    }
  }

  /** Fill hRe/hIm with H(k) = (a(k) + conj(a(-k)))/2 at time t, where a(k) = A xi e^{-i omega t}. */
  computeH(t: number) {
    const { N, modes, aRe, aIm } = this;
    const n2 = N * N;
    aRe.fill(0);
    aIm.fill(0);
    for (let m = 0; m < modes.length; m++) {
      const g = modes[m];
      const A = this.amp[g];
      if (A === 0) continue;
      const ph = this.omega[g] * t;
      const c = Math.cos(ph), s = -Math.sin(ph);
      const xr = this.xiRe[g], xi = this.xiIm[g];
      aRe[g] = A * (xr * c - xi * s);
      aIm[g] = A * (xr * s + xi * c);
    }
    const hRe = this.r1, hIm = this.i1;
    for (let g = 0; g < n2; g++) {
      const mg = this.mirror[g];
      hRe[g] = 0.5 * (aRe[g] + aRe[mg]);
      hIm[g] = 0.5 * (aIm[g] - aIm[mg]);
    }
  }

  get hRe() {
    return this.r1;
  }
  get hIm() {
    return this.i1;
  }
  /** Scratch complex buffer (used for packed transforms). */
  get bufRe() {
    return this.r2;
  }
  get bufIm() {
    return this.i2;
  }
}

export interface SurfaceSample {
  eta: number;
  dx: number;
  dz: number;
  w: number;
}

export class Ocean {
  readonly spectrum: WaveSpectrum;
  readonly cascades: OceanCascade[];
  private ffts = new Map<number, FFT2D>();
  time = 0;
  private specClock = 0;
  readonly specDt = 1.0;
  private tmp: SurfaceSample = { eta: 0, dx: 0, dz: 0, w: 0 };
  private tmp2: SurfaceSample = { eta: 0, dx: 0, dz: 0, w: 0 };

  constructor(opts: { seed?: number; cascades?: CascadeSpec[] } = {}) {
    this.spectrum = new WaveSpectrum();
    const rng = new RNG(opts.seed ?? 7);
    this.cascades = (opts.cascades ?? DEFAULT_CASCADES).map((c) => new OceanCascade(c, rng));
    for (const c of this.cascades) if (!this.ffts.has(c.N)) this.ffts.set(c.N, new FFT2D(c.N));
  }

  /** Run the spectrum through a wind history before the game starts. */
  spinUp(history: { hours: number; u10: number; dir: number }[], dt = 60) {
    for (const seg of history) {
      const steps = Math.ceil((seg.hours * 3600) / dt);
      for (let i = 0; i < steps; i++) this.spectrum.step(dt, seg.u10, seg.dir);
    }
    for (const c of this.cascades) c.refresh(this.spectrum);
    this.synthesize();
    this.synthesize();
  }

  /** Advance the sea: spectrum physics in fixed steps, then surface synthesis at the new time. */
  update(dt: number, u10: number, windDir: number) {
    this.time += dt;
    this.specClock += dt;
    let stepped = false;
    while (this.specClock >= this.specDt) {
      this.specClock -= this.specDt;
      this.spectrum.step(this.specDt, u10, windDir);
      stepped = true;
    }
    if (stepped) for (const c of this.cascades) c.refresh(this.spectrum);
    this.synthesize();
  }

  /**
   * Inverse-transform all cascades. Real fields are packed two per complex transform:
   * per cascade (eta + i Dx); the Dz fields of cascades with equal N are paired.
   */
  private synthesize() {
    const t = this.time;
    for (const c of this.cascades) {
      c.prevField.set(c.field);
      c.computeH(t);
    }
    this.prevFieldTime = this.fieldTime;
    this.fieldTime = t;
    // eta + i Dx = H (1 - ux)  (H Hermitian, Dx = i ux H)
    const dzPending: OceanCascade[] = [];
    for (const c of this.cascades) {
      const n2 = c.N * c.N;
      const re = c.bufRe, im = c.bufIm, hr = c.hRe, hi = c.hIm;
      for (let g = 0; g < n2; g++) {
        const k = c.kmag[g];
        const f = k > 0 ? 1 - c.kx[g] / k : 1;
        re[g] = hr[g] * f;
        im[g] = hi[g] * f;
      }
      this.ffts.get(c.N)!.transform(re, im, true);
      const F = c.field;
      for (let g = 0; g < n2; g++) {
        F[g * 4] = re[g];
        F[g * 4 + 1] = im[g];
      }
      dzPending.push(c);
    }
    // Dz = i uz H. Pair cascades of equal size: Z = Dz_a + i Dz_b = i uz_a H_a - uz_b H_b
    while (dzPending.length) {
      const a = dzPending.shift()!;
      const bi = dzPending.findIndex((c) => c.N === a.N);
      const b = bi >= 0 ? dzPending.splice(bi, 1)[0] : null;
      const n2 = a.N * a.N;
      const re = a.bufRe, im = a.bufIm;
      for (let g = 0; g < n2; g++) {
        const k = a.kmag[g];
        const uz = k > 0 ? a.kz[g] / k : 0;
        re[g] = -uz * a.hIm[g];
        im[g] = uz * a.hRe[g];
      }
      if (b) {
        for (let g = 0; g < n2; g++) {
          const k = b.kmag[g];
          const uz = k > 0 ? b.kz[g] / k : 0;
          re[g] -= uz * b.hRe[g];
          im[g] -= uz * b.hIm[g];
        }
      }
      this.ffts.get(a.N)!.transform(re, im, true);
      const Fa = a.field;
      for (let g = 0; g < n2; g++) Fa[g * 4 + 2] = re[g];
      if (b) {
        const Fb = b.field;
        for (let g = 0; g < n2; g++) Fb[g * 4 + 2] = im[g];
      }
    }
  }
  private fieldTime = 0;
  private prevFieldTime = 0;

  /** Sum of all cascades at a Lagrangian label position (x, z). */
  /** Optional per-location amplitude factor for each cascade (local fetch, set by the world). */
  weightsAt: ((x: number, z: number, out: number[]) => number[]) | null = null;
  private wts = [1, 1, 1, 1];

  sample(x: number, z: number, out: SurfaceSample, prev = false, maxCascades = 99): SurfaceSample {
    out.eta = out.dx = out.dz = out.w = 0;
    const W = this.weightsAt ? this.weightsAt(x, z, this.wts) : null;
    for (let ci = 0; ci < this.cascades.length && ci < maxCascades; ci++) {
      const c = this.cascades[ci];
      const N = c.N;
      let u = (x / c.L) * N, v = (z / c.L) * N;
      u -= Math.floor(u / N) * N;
      v -= Math.floor(v / N) * N;
      let i0 = Math.floor(u), j0 = Math.floor(v);
      if (i0 >= N) i0 = N - 1;
      if (j0 >= N) j0 = N - 1;
      const fu = u - i0, fv = v - j0;
      const i1 = i0 + 1 === N ? 0 : i0 + 1;
      const j1 = j0 + 1 === N ? 0 : j0 + 1;
      const F = prev ? c.prevField : c.field;
      const a = (j0 * N + i0) * 4, b = (j0 * N + i1) * 4, cc = (j1 * N + i0) * 4, d = (j1 * N + i1) * 4;
      const w00 = (1 - fu) * (1 - fv), w10 = fu * (1 - fv), w01 = (1 - fu) * fv, w11 = fu * fv;
      const k = W ? W[ci] : 1;
      out.eta += k * (F[a] * w00 + F[b] * w10 + F[cc] * w01 + F[d] * w11);
      out.dx += k * (F[a + 1] * w00 + F[b + 1] * w10 + F[cc + 1] * w01 + F[d + 1] * w11);
      out.dz += k * (F[a + 2] * w00 + F[b + 2] * w10 + F[cc + 2] * w01 + F[d + 2] * w11);
    }
    return out;
  }

  /**
   * Jacobian of the horizontal displacement (cascades that make the drawn geometry),
   * central differences over e metres. J < 1 is compression; J -> 0 is the surface folding.
   */
  jacobian(x: number, z: number, e = 0.5, maxCascades = 2) {
    const s = this.tmp;
    this.sample(x + e, z, s, false, maxCascades);
    const xpx = s.dx, xpz = s.dz;
    this.sample(x - e, z, s, false, maxCascades);
    const xmx = s.dx, xmz = s.dz;
    this.sample(x, z + e, s, false, maxCascades);
    const zpx = s.dx, zpz = s.dz;
    this.sample(x, z - e, s, false, maxCascades);
    const zmx = s.dx, zmz = s.dz;
    const jxx = 1 + (xpx - xmx) / (2 * e), jzz = 1 + (zpz - zmz) / (2 * e);
    const jxz = (zpx - zmx) / (2 * e), jzx = (xpz - xmz) / (2 * e);
    return jxx * jzz - jxz * jzx;
  }

  /** Find the Lagrangian label whose displaced position is (x, z). */
  private label(x: number, z: number, s: SurfaceSample, out: { x: number; z: number }) {
    let px = x, pz = z;
    for (let it = 0; it < 3; it++) {
      this.sample(px, pz, s);
      px = x - s.dx;
      pz = z - s.dz;
    }
    out.x = px;
    out.z = pz;
  }
  private lab = { x: 0, z: 0 };

  /** Surface elevation at a fixed world point (inverts the horizontal displacement). */
  heightAt(x: number, z: number): number {
    const s = this.tmp;
    this.label(x, z, s, this.lab);
    this.sample(this.lab.x, this.lab.z, s);
    return s.eta;
  }

  /**
   * Surface elevation and water particle velocity at a world point.
   * vel = [vx, vy, vz] in m/s, from the motion of the particle at that location between frames.
   */
  surfaceAt(x: number, z: number, vel: Float64Array | number[]): number {
    const s = this.tmp, p = this.tmp2;
    this.label(x, z, s, this.lab);
    this.sample(this.lab.x, this.lab.z, s);
    this.sample(this.lab.x, this.lab.z, p, true);
    const dt = this.fieldTime - this.prevFieldTime;
    if (dt > 1e-6) {
      vel[0] = (s.dx - p.dx) / dt;
      vel[1] = (s.eta - p.eta) / dt;
      vel[2] = (s.dz - p.dz) / dt;
    } else {
      vel[0] = vel[1] = vel[2] = 0;
    }
    return s.eta;
  }
}
