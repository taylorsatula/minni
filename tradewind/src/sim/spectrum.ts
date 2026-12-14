// Directional wave energy spectrum E(f, theta) evolved by the wave action balance.
//
// dE/dt = S_in + S_nl + S_ds + S_lin
//
//  S_in  : wind input. Janssen (1991) quasi-linear theory of Miles' critical-layer
//          mechanism. Air pressure in phase with the wave slope does work on the wave.
//  S_lin : Phillips-type resonance with turbulent air pressure fluctuations
//          (Cavaleri & Malanotte-Rizzoli 1981). Seeds waves on flat water.
//  S_nl  : resonant four-wave interactions (Hasselmann), via the Discrete Interaction
//          Approximation (Hasselmann et al. 1985). Moves energy to lower frequencies,
//          which is what lets a sea mature into long waves.
//  S_ds  : whitecapping (Komen et al. 1984 / Janssen 1994): breaking dissipation that
//          depends on the overall steepness of the sea.
//
// The sea roughness the wind feels (and therefore the wind profile) is fed back
// from the wave-supported stress (Janssen 1991): rough young seas drag more on the air.
//
// Directions: theta is the direction the wave travels, measured in the world x/z plane
// as atan2(z, x). Wind direction is the direction the wind blows toward.

import { G, RHO_A, RHO_W, KAPPA, NU_A, TWO_PI } from './constants';

const EPS = RHO_A / RHO_W;
const BETA_M = 1.2;
const Z_ALPHA = 0.011;
const ALPHA_CH = 0.01;
const C_DS = 4.5;
const DELTA_DS = 0.5;
const C_NL = 3e7;
const LAMBDA = 0.25;

export interface SeaStats {
  hs: number; // significant wave height, m
  tp: number; // peak period, s
  fp: number; // peak frequency, Hz
  meanDir: number; // energy-weighted mean direction, rad
  ustar: number;
  z0: number;
}

interface Interp {
  di: number; // integer frequency offset
  wi: number; // frequency weight of di+1
  dj: number; // integer direction offset
  wj: number; // direction weight of dj+1
}

export class WaveSpectrum {
  readonly nf: number;
  readonly nd: number;
  readonly ratio: number;
  readonly f: Float64Array;
  readonly df: Float64Array;
  readonly omega: Float64Array;
  readonly k: Float64Array;
  readonly c: Float64Array;
  readonly theta: Float64Array;
  readonly dth: number;
  readonly E: Float64Array;
  private S: Float64Array;
  private Lnl: Float64Array;
  private rate: Float64Array;
  private cosT: Float64Array;
  private sinT: Float64Array;
  private dia: Interp[][]; // [config][plus, minus]

  u10 = 0;
  windDir = 0;
  ustar = 0.01;
  z0 = 1e-4;
  tauW = 0;
  fTail = 1;

  constructor(opts: { f0?: number; ratio?: number; nf?: number; nd?: number } = {}) {
    const f0 = opts.f0 ?? 0.035;
    this.ratio = opts.ratio ?? 1.1;
    this.nf = opts.nf ?? 46;
    this.nd = opts.nd ?? 24;
    const nf = this.nf, nd = this.nd, r = this.ratio;
    this.f = new Float64Array(nf);
    this.df = new Float64Array(nf);
    this.omega = new Float64Array(nf);
    this.k = new Float64Array(nf);
    this.c = new Float64Array(nf);
    for (let i = 0; i < nf; i++) {
      const f = f0 * Math.pow(r, i);
      this.f[i] = f;
      this.df[i] = f * (Math.sqrt(r) - 1 / Math.sqrt(r));
      this.omega[i] = TWO_PI * f;
      this.k[i] = (this.omega[i] * this.omega[i]) / G;
      this.c[i] = G / this.omega[i];
    }
    this.dth = TWO_PI / nd;
    this.theta = new Float64Array(nd);
    this.cosT = new Float64Array(nd);
    this.sinT = new Float64Array(nd);
    for (let j = 0; j < nd; j++) {
      this.theta[j] = j * this.dth;
      this.cosT[j] = Math.cos(this.theta[j]);
      this.sinT[j] = Math.sin(this.theta[j]);
    }
    this.E = new Float64Array(nf * nd);
    this.S = new Float64Array(nf * nd);
    this.Lnl = new Float64Array(nf * nd);
    this.rate = new Float64Array(nf * nd);

    // DIA quadruplet geometry: k+ at f(1+lambda), theta +- 11.48 deg; k- at f(1-lambda), theta -+ 33.56 deg.
    const ip = Math.log(1 + LAMBDA) / Math.log(r);
    const im = Math.log(1 - LAMBDA) / Math.log(r);
    const t1 = (11.48 * Math.PI) / 180 / this.dth;
    const t2 = (33.56 * Math.PI) / 180 / this.dth;
    const mk = (fi: number, fj: number): Interp => {
      const di = Math.floor(fi), dj = Math.floor(fj);
      return { di, wi: fi - di, dj, wj: fj - dj };
    };
    this.dia = [
      [mk(ip, t1), mk(im, -t2)],
      [mk(ip, -t1), mk(im, t2)],
    ];
  }

  binArea(i: number) {
    return this.df[i] * this.dth;
  }

  /** Energy density with a f^-5 tail above the prognostic range and zero below it. */
  private Eat(i: number, j: number): number {
    const nd = this.nd;
    if (j < 0) j += nd;
    else if (j >= nd) j -= nd;
    if (j < 0 || j >= nd) j = ((j % nd) + nd) % nd;
    if (i < 0) return 0;
    if (i >= this.nf) {
      const last = this.nf - 1;
      return this.E[last * nd + j] * Math.pow(this.ratio, -5 * (i - last));
    }
    return this.E[i * nd + j];
  }

  private interp(i: number, j: number, p: Interp): number {
    const a = this.Eat(i + p.di, j + p.dj);
    const b = this.Eat(i + p.di + 1, j + p.dj);
    const c = this.Eat(i + p.di, j + p.dj + 1);
    const d = this.Eat(i + p.di + 1, j + p.dj + 1);
    return (a * (1 - p.wi) + b * p.wi) * (1 - p.wj) + (c * (1 - p.wi) + d * p.wi) * p.wj;
  }

  /** Add an energy amount (m^2) at a fractional bin location; converts to density. */
  private deposit(i: number, j: number, p: Interp, amount: number) {
    const nd = this.nd, nf = this.nf, S = this.S, dth = this.dth;
    const i0 = i + p.di;
    let j0 = j + p.dj;
    j0 = ((j0 % nd) + nd) % nd;
    const j1 = j0 + 1 === nd ? 0 : j0 + 1;
    const wi = p.wi, wj = p.wj;
    if (i0 >= 0 && i0 < nf) {
      const a = amount / (this.df[i0] * dth);
      S[i0 * nd + j0] += a * (1 - wi) * (1 - wj);
      S[i0 * nd + j1] += a * (1 - wi) * wj;
    }
    const i1 = i0 + 1;
    if (i1 >= 0 && i1 < nf) {
      const a = amount / (this.df[i1] * dth);
      S[i1 * nd + j0] += a * wi * (1 - wj);
      S[i1 * nd + j1] += a * wi * wj;
    }
  }

  /** Friction velocity and roughness from U10, the current wave-supported stress, and the log law. */
  private updateAirSide() {
    const U = Math.max(this.u10, 0.2);
    let us = this.ustar > 0 ? this.ustar : 0.035 * U;
    for (let it = 0; it < 8; it++) {
      const tau = RHO_A * us * us;
      const frac = Math.min(this.tauW / Math.max(tau, 1e-9), 0.95);
      const z0 = (ALPHA_CH * us * us) / (G * Math.sqrt(1 - frac)) + (0.11 * NU_A) / us;
      us = (KAPPA * U) / Math.log(10 / z0);
      this.z0 = z0;
    }
    this.ustar = us;
  }

  /** Energy growth rate of a wave component from the wind (1/s). Janssen 1991. */
  static windGrowthRate(omega: number, cosRel: number, ustar: number, z0: number): number {
    if (cosRel <= 0) return 0;
    const c = G / omega;
    const k = (omega * omega) / G;
    const x = (ustar / c + Z_ALPHA) * cosRel;
    const mu = k * z0 * Math.exp(KAPPA / x);
    if (mu >= 1) return 0;
    const lm = Math.log(mu);
    const beta = (BETA_M / (KAPPA * KAPPA)) * mu * lm * lm * lm * lm;
    return EPS * beta * omega * x * x;
  }

  step(dt: number, u10: number, windDir: number) {
    this.u10 = u10;
    this.windDir = windDir;
    this.updateAirSide();
    const { nf, nd, E, S, Lnl, rate } = this;
    const us = this.ustar, z0 = this.z0;
    S.fill(0);
    Lnl.fill(0);

    // Integrated parameters for whitecapping.
    let m0 = 0, mInvF = 0, mInvSqrtK = 0;
    for (let i = 0; i < nf; i++) {
      const a = this.binArea(i);
      let e = 0;
      for (let j = 0; j < nd; j++) e += E[i * nd + j];
      e *= a;
      m0 += e;
      mInvF += e / this.f[i];
      mInvSqrtK += e / Math.sqrt(this.k[i]);
    }
    let gammaDsBase = 0, kbar = 1;
    if (m0 > 1e-12) {
      const fbar = m0 / mInvF;
      kbar = Math.pow(mInvSqrtK / m0, -2);
      const steep = kbar * kbar * m0;
      gammaDsBase = C_DS * TWO_PI * fbar * steep * steep;
    }

    // Wind input, linear seeding, dissipation: per-bin linear rates and additive terms.
    const cwd = Math.cos(windDir), swd = Math.sin(windDir);
    const sigPM = ((0.13 * G) / (28 * us)) * TWO_PI;
    let tauW = 0;
    for (let i = 0; i < nf; i++) {
      const om = this.omega[i];
      const kr = this.k[i] / kbar;
      const gds = gammaDsBase * ((1 - DELTA_DS) * kr + DELTA_DS * kr * kr);
      const H = Math.exp(-Math.pow(om / sigPM, -4));
      const a = this.binArea(i);
      for (let j = 0; j < nd; j++) {
        const b = i * nd + j;
        const cr = this.cosT[j] * cwd + this.sinT[j] * swd;
        const gin = WaveSpectrum.windGrowthRate(om, cr, us, z0);
        rate[b] = gin - gds;
        if (cr > 0) {
          const uc = us * cr;
          const sl = (1.5e-3 / (G * G)) * uc * uc * uc * uc * H;
          if (sl > 1e-30) S[b] += sl;
        }
        tauW += (gin * E[b] * cr * a) / this.c[i];
      }
    }
    this.tauW = RHO_W * G * Math.max(tauW, 0);

    // Four-wave nonlinear transfer (DIA).
    const g4 = 1 / (G * G * G * G);
    const lp4 = Math.pow(1 + LAMBDA, 4), lm4 = Math.pow(1 - LAMBDA, 4), l24 = Math.pow(1 - LAMBDA * LAMBDA, 4);
    for (let i = 0; i < nf; i++) {
      const f = this.f[i];
      const f11 = Math.pow(f, 11);
      const a = this.binArea(i);
      for (let j = 0; j < nd; j++) {
        const b = i * nd + j;
        const e0 = E[b];
        if (e0 <= 0) continue;
        for (let cfg = 0; cfg < 2; cfg++) {
          const [pp, pm] = this.dia[cfg];
          const ep = this.interp(i, j, pp);
          const em = this.interp(i, j, pm);
          const coef = C_NL * g4 * f11;
          const d = coef * (e0 * e0 * (ep / lp4 + em / lm4) - (2 * e0 * ep * em) / l24);
          S[b] -= 2 * d;
          Lnl[b] -= 2 * coef * (2 * e0 * (ep / lp4 + em / lm4) - (2 * ep * em) / l24);
          this.deposit(i, j, pp, d * a * (1 + LAMBDA));
          this.deposit(i, j, pm, d * a * (1 - LAMBDA));
        }
      }
    }

    // Integrate: exact exponential for the linear (input - dissipation) part,
    // implicit diagonal for the nonlinear part, and the Hersbach & Janssen (1999)
    // limiter on the change per step, as in WAM.
    const fbarNow = m0 > 1e-12 ? m0 / mInvF : this.f[nf - 1];
    const fPM = (0.13 * G) / (28 * Math.max(us, 0.05)) / 1;
    const fTail = Math.min(Math.max(2.5 * fbarNow, 4 * fPM), this.f[nf - 1]);
    for (let i = 0; i < nf; i++) {
      const f = this.f[i];
      const lim = 3e-7 * G * Math.max(us, 0.05) * Math.pow(f, -4) * fTail * dt;
      for (let j = 0; j < nd; j++) {
        const b = i * nd + j;
        const r = rate[b];
        const lnl = Math.min(Lnl[b], 0);
        let de = E[b] * (Math.exp(r * dt) - 1) + (S[b] * dt) / (1 - dt * lnl);
        if (de > lim) de = lim;
        else if (de < -lim) de = -lim;
        const e = E[b] + de;
        E[b] = e > 1e-24 ? e : 0; // flush tiny values (avoids denormal slowdowns)
      }
    }
    // Above the prognostic cutoff the spectrum is in equilibrium: diagnostic f^-5 tail.
    const it = Math.max(1, Math.ceil(Math.log(fTail / this.f[0]) / Math.log(this.ratio)));
    for (let i = it + 1; i < nf; i++) {
      const fac = Math.pow(this.f[i] / this.f[it], -5);
      for (let j = 0; j < nd; j++) {
        const v = E[it * nd + j] * fac;
        E[i * nd + j] = v > 1e-24 ? v : 0;
      }
    }
    this.fTail = fTail;
  }

  /** Energy density at continuous (f, theta), bilinear in log f and theta. */
  sample(f: number, theta: number): number {
    const fi = Math.log(f / this.f[0]) / Math.log(this.ratio);
    if (fi < 0 || fi > this.nf - 1) return 0;
    let tj = theta / this.dth;
    tj = ((tj % this.nd) + this.nd) % this.nd;
    const i0 = Math.min(Math.floor(fi), this.nf - 2), wi = fi - i0;
    const j0 = Math.floor(tj), wj = tj - j0;
    const j1 = (j0 + 1) % this.nd;
    const nd = this.nd, E = this.E;
    const a = E[i0 * nd + j0], b = E[(i0 + 1) * nd + j0];
    const c = E[i0 * nd + j1], d = E[(i0 + 1) * nd + j1];
    return (a * (1 - wi) + b * wi) * (1 - wj) + (c * (1 - wi) + d * wi) * wj;
  }

  stats(): SeaStats {
    const { nf, nd, E } = this;
    let m0 = 0, best = -1, ib = 0, sx = 0, sz = 0;
    const omni = new Float64Array(nf);
    for (let i = 0; i < nf; i++) {
      let e = 0;
      for (let j = 0; j < nd; j++) {
        const v = E[i * nd + j];
        e += v;
        sx += v * this.cosT[j] * this.binArea(i);
        sz += v * this.sinT[j] * this.binArea(i);
      }
      omni[i] = e * this.dth;
      m0 += omni[i] * this.df[i];
      if (omni[i] > best) {
        best = omni[i];
        ib = i;
      }
    }
    let fp = this.f[ib];
    if (ib > 0 && ib < nf - 1) {
      const y0 = Math.log(omni[ib - 1] + 1e-30), y1 = Math.log(omni[ib] + 1e-30), y2 = Math.log(omni[ib + 1] + 1e-30);
      const den = y0 - 2 * y1 + y2;
      if (den < 0) fp = this.f[ib] * Math.pow(this.ratio, (0.5 * (y0 - y2)) / den);
    }
    return { hs: 4 * Math.sqrt(m0), tp: 1 / fp, fp, meanDir: Math.atan2(sz, sx), ustar: this.ustar, z0: this.z0 };
  }
}
