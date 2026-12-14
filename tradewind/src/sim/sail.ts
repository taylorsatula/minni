// Sails: cloth whose shape comes from the wind, and the wind's pressure computed from
// the cloth's actual shape.
//
// Structure: each sail is a cloth (position-based dynamics, XPBD). Its rest lengths come
// from the sail's cut (a designed 3D shape with camber, which is how real sails are made).
// The luff is attached to the mast or forestay, the mainsail's foot to the boom, the jib's
// clew to its sheet. The cloth can inflate on either side, invert, and flap.
//
// Aerodynamics: a vortex lattice (potential flow) over the deformed cloth of both sails
// together, with the sea surface as a mirror plane. Each cloth quad carries a vortex ring;
// the circulations are solved so that no air flows through the sail at any control point.
// Forces come from Kutta-Joukowski on every vortex segment, so lift, induced drag, twist,
// the jib-main interaction (slot effect), and backwinding all come out of the solution.
// Potential flow cannot separate, so stalled strips (high angle of attack, e.g. running
// downwind) blend to a separated-plate normal force. That is the one empirical piece.
//
// Everything here is in the boat frame (x forward, y up, z starboard).

import { RHO_A } from './constants';

export type V3 = [number, number, number];

export interface SailDesign {
  name: string;
  rows: number;
  cols: number;
  luffBottom: V3;
  luffTop: V3;
  clew: V3;
  headWidth: number;
  depth: number; // camber depth / chord
  draftPos: number; // chordwise position of max depth
  density: number; // kg/m^2
  /** Extra leech curve: how far the leech bows aft of the clew-head line at mid-height, m. */
  roach?: number;
  /** Rows (0..rows) carrying a full-length batten, which holds the row's molded curve. */
  battens?: number[];
}

const STRETCH_COMPLIANCE = 2e-6;
const SHEAR_COMPLIANCE = 1e-4;
const BEND_COMPLIANCE = 4e-2;
const BATTEN_COMPLIANCE = 2e-5;

export class Cloth {
  readonly d: SailDesign;
  readonly R: number;
  readonly C: number;
  readonly nv: number;
  pos: Float64Array;
  prev: Float64Array;
  vel: Float64Array;
  invMass: Float64Array;
  force: Float64Array; // aero force on each vertex (boat frame), N
  pinned: Uint8Array;
  pinPos: Float64Array;
  private cA: Int32Array;
  private cB: Int32Array;
  private cRest: Float64Array;
  private cComp: Float64Array;
  mass = 0;
  extraDamp = 0.5;
  /** Linearized aerodynamic damping per panel (N s/m) and normal velocity at the last solve. */
  panelDamp: Float64Array;
  panelVn0: Float64Array;

  constructor(d: SailDesign, side: number) {
    this.d = d;
    this.R = d.rows;
    this.C = d.cols;
    const R = this.R, C = this.C;
    this.nv = (R + 1) * (C + 1);
    const n = this.nv;
    this.pos = new Float64Array(n * 3);
    this.prev = new Float64Array(n * 3);
    this.vel = new Float64Array(n * 3);
    this.invMass = new Float64Array(n);
    this.force = new Float64Array(n * 3);
    this.pinned = new Uint8Array(n);
    this.pinPos = new Float64Array(n * 3);
    const design = this.designShape(1);
    const start = this.designShape(side);
    this.pos.set(start);
    this.prev.set(start);
    // masses from panel areas
    const m = new Float64Array(n);
    for (let r = 0; r < R; r++)
      for (let c = 0; c < C; c++) {
        const a = this.idx(r, c), b = this.idx(r, c + 1), cc = this.idx(r + 1, c + 1), dd = this.idx(r + 1, c);
        const area = quadArea(design, a, b, cc, dd);
        const pm = (area * d.density) / 4;
        m[a] += pm;
        m[b] += pm;
        m[cc] += pm;
        m[dd] += pm;
        this.mass += area * d.density;
      }
    // Air moving with the sail adds inertia: about rho * pi * c / 4 per unit area for a plate
    // of chord c accelerating normal to itself. It dominates the cloth's own mass.
    const air = new Float64Array(n);
    for (let r = 0; r < R; r++) {
      const ch = dist(design, this.idx(r, 0), this.idx(r, C));
      for (let c = 0; c < C; c++) {
        const a = this.idx(r, c), b = this.idx(r, c + 1), cc = this.idx(r + 1, c + 1), dd = this.idx(r + 1, c);
        const area = quadArea(design, a, b, cc, dd);
        const pm = (RHO_A * Math.PI * 0.25 * ch * area) / 4;
        air[a] += pm;
        air[b] += pm;
        air[cc] += pm;
        air[dd] += pm;
      }
    }
    for (let i = 0; i < n; i++) this.invMass[i] = 1 / Math.max(m[i] + air[i], 0.005);
    this.panelDamp = new Float64Array(R * C);
    this.panelVn0 = new Float64Array(R * C);
    // constraints
    const A: number[] = [], B: number[] = [], rest: number[] = [], comp: number[] = [];
    const link = (a: number, b: number, cmp: number) => {
      A.push(a);
      B.push(b);
      rest.push(dist(design, a, b));
      comp.push(cmp);
    };
    for (let r = 0; r <= R; r++)
      for (let c = 0; c <= C; c++) {
        const i = this.idx(r, c);
        if (c < C) link(i, this.idx(r, c + 1), STRETCH_COMPLIANCE);
        if (r < R) link(i, this.idx(r + 1, c), STRETCH_COMPLIANCE);
        if (r < R && c < C) {
          link(i, this.idx(r + 1, c + 1), SHEAR_COMPLIANCE);
          link(this.idx(r, c + 1), this.idx(r + 1, c), SHEAR_COMPLIANCE);
        }
        const batten = d.battens?.includes(r) ?? false;
        if (c < C - 1) link(i, this.idx(r, c + 2), batten ? BATTEN_COMPLIANCE : BEND_COMPLIANCE);
        if (batten && c < C - 2) link(i, this.idx(r, c + 3), BATTEN_COMPLIANCE);
        if (r < R - 1) link(i, this.idx(r + 2, c), BEND_COMPLIANCE);
      }
    this.cA = Int32Array.from(A);
    this.cB = Int32Array.from(B);
    this.cRest = Float64Array.from(rest);
    this.cComp = Float64Array.from(comp);
  }

  idx(r: number, c: number) {
    return r * (this.C + 1) + c;
  }

  /** Panel normal (unnormalized length = 2*area) and mean normal velocity. */
  panelNormalVel(r: number, c: number, out: number[]) {
    const P = this.pos, V = this.vel;
    const a = this.idx(r, c) * 3, b = this.idx(r, c + 1) * 3, cc = this.idx(r + 1, c + 1) * 3, d = this.idx(r + 1, c) * 3;
    const d1x = P[cc] - P[a], d1y = P[cc + 1] - P[a + 1], d1z = P[cc + 2] - P[a + 2];
    const d2x = P[d] - P[b], d2y = P[d + 1] - P[b + 1], d2z = P[d + 2] - P[b + 2];
    let nx = d2y * d1z - d2z * d1y, ny = d2z * d1x - d2x * d1z, nz = d2x * d1y - d2y * d1x;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    const vx = 0.25 * (V[a] + V[b] + V[cc] + V[d]), vy = 0.25 * (V[a + 1] + V[b + 1] + V[cc + 1] + V[d + 1]), vz = 0.25 * (V[a + 2] + V[b + 2] + V[cc + 2] + V[d + 2]);
    out[0] = nx;
    out[1] = ny;
    out[2] = nz;
    return vx * nx + vy * ny + vz * nz;
  }

  private pn = [0, 0, 0];
  /**
   * Between lattice solves the aerodynamic load is held fixed; its change with the panel's
   * own normal velocity (dF/dv_n = pi rho |V| A in attached flow) is applied here so the
   * cloth feels aerodynamic damping at every substep.
   */
  private applyPanelDamping(dt: number) {
    const R = this.R, C = this.C, w = this.invMass, V = this.vel;
    for (let r = 0; r < R; r++)
      for (let c = 0; c < C; c++) {
        const k = r * C + c;
        const cd = this.panelDamp[k];
        if (cd === 0) continue;
        const vn = this.panelNormalVel(r, c, this.pn);
        const f = -cd * (vn - this.panelVn0[k]) * 0.25;
        for (const v of [this.idx(r, c), this.idx(r, c + 1), this.idx(r + 1, c + 1), this.idx(r + 1, c)]) {
          if (this.pinned[v]) continue;
          // implicit in the damping coefficient
          const kk = (f * w[v] * dt) / (1 + 0.25 * cd * w[v] * dt);
          V[v * 3] += kk * this.pn[0];
          V[v * 3 + 1] += kk * this.pn[1];
          V[v * 3 + 2] += kk * this.pn[2];
        }
      }
  }

  /** The sail's cut: a cambered surface. side = +1 bellies to starboard, -1 to port. */
  designShape(side: number): Float64Array {
    const d = this.d, R = this.R, C = this.C;
    const out = new Float64Array(this.nv * 3);
    const lb = d.luffBottom, lt = d.luffTop, cl = d.clew;
    const hx = cl[0] - lb[0], hz = cl[2] - lb[2];
    const hl = Math.hypot(hx, hz) || 1;
    const headLeech: V3 = [lt[0] + (hx / hl) * d.headWidth, lt[1], lt[2] + (hz / hl) * d.headWidth];
    const p = Math.log(0.5) / Math.log(d.draftPos);
    for (let r = 0; r <= R; r++) {
      const u = r / R;
      const L = lerp3(lb, lt, u), E = lerp3(cl, headLeech, u);
      if (d.roach) {
        const ex = E[0] - L[0], ez = E[2] - L[2], el = Math.hypot(ex, ez) || 1;
        const k = d.roach * Math.sin(Math.PI * u);
        E[0] += (ex / el) * k;
        E[2] += (ez / el) * k;
      }
      const ch = Math.hypot(E[0] - L[0], E[1] - L[1], E[2] - L[2]);
      for (let c = 0; c <= C; c++) {
        const v = c / C;
        const P = lerp3(L, E, v);
        const off = side * d.depth * ch * Math.sin(Math.PI * Math.pow(v, p));
        const i = this.idx(r, c) * 3;
        out[i] = P[0];
        out[i + 1] = P[1];
        out[i + 2] = P[2] + off;
      }
    }
    return out;
  }

  /** One XPBD substep. gravity in boat frame. */
  substep(dt: number, g: number[], extra?: (cl: Cloth) => void) {
    const n = this.nv, pos = this.pos, prev = this.prev, vel = this.vel, w = this.invMass, F = this.force;
    const airDamp = Math.exp(-(this.extraDamp ?? 0.5) * dt);
    this.applyPanelDamping(dt);
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      prev[o] = pos[o];
      prev[o + 1] = pos[o + 1];
      prev[o + 2] = pos[o + 2];
      if (this.pinned[i]) continue;
      vel[o] = (vel[o] + dt * (F[o] * w[i] + g[0])) * airDamp;
      vel[o + 1] = (vel[o + 1] + dt * (F[o + 1] * w[i] + g[1])) * airDamp;
      vel[o + 2] = (vel[o + 2] + dt * (F[o + 2] * w[i] + g[2])) * airDamp;
      pos[o] += vel[o] * dt;
      pos[o + 1] += vel[o + 1] * dt;
      pos[o + 2] += vel[o + 2] * dt;
    }
    for (let i = 0; i < n; i++)
      if (this.pinned[i]) {
        pos[i * 3] = this.pinPos[i * 3];
        pos[i * 3 + 1] = this.pinPos[i * 3 + 1];
        pos[i * 3 + 2] = this.pinPos[i * 3 + 2];
      }
    const dt2 = dt * dt;
    for (let iter = 0; iter < 2; iter++) {
      for (let k = 0; k < this.cA.length; k++) {
        const a = this.cA[k], b = this.cB[k];
        const wa = this.pinned[a] ? 0 : w[a], wb = this.pinned[b] ? 0 : w[b];
        const ws = wa + wb;
        if (ws === 0) continue;
        const ax = a * 3, bx = b * 3;
        const dx = pos[bx] - pos[ax], dy = pos[bx + 1] - pos[ax + 1], dz = pos[bx + 2] - pos[ax + 2];
        const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (len < 1e-9) continue;
        const C = len - this.cRest[k];
        // cloth resists stretching but not compression (it buckles)
        const comp = this.cComp[k];
        if (C < 0 && comp === STRETCH_COMPLIANCE) continue;
        const alpha = comp / dt2;
        const lam = -C / (ws + alpha);
        const sx = (dx / len) * lam, sy = (dy / len) * lam, sz = (dz / len) * lam;
        pos[ax] -= sx * wa;
        pos[ax + 1] -= sy * wa;
        pos[ax + 2] -= sz * wa;
        pos[bx] += sx * wb;
        pos[bx + 1] += sy * wb;
        pos[bx + 2] += sz * wb;
      }
      if (extra) extra(this);
    }
    for (let i = 0; i < n * 3; i++) vel[i] = (pos[i] - prev[i]) / dt;
  }
}

function lerp3(a: V3 | number[], b: V3 | number[], t: number): V3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function dist(p: Float64Array, a: number, b: number) {
  return Math.hypot(p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]);
}
function quadArea(p: Float64Array, a: number, b: number, c: number, d: number) {
  const ux = p[c * 3] - p[a * 3], uy = p[c * 3 + 1] - p[a * 3 + 1], uz = p[c * 3 + 2] - p[a * 3 + 2];
  const vx = p[d * 3] - p[b * 3], vy = p[d * 3 + 1] - p[b * 3 + 1], vz = p[d * 3 + 2] - p[b * 3 + 2];
  return 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
}

// ---------------------------------------------------------------------------------
// Vortex lattice

const FOUR_PI_INV = 1 / (4 * Math.PI);
const WAKE_LEN = 120;

/** Velocity at (px,py,pz) induced by a unit vortex segment a->b, regularized core. */
function segVel(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, out: number[], scale: number) {
  const r1x = px - ax, r1y = py - ay, r1z = pz - az;
  const r2x = px - bx, r2y = py - by, r2z = pz - bz;
  const r0x = bx - ax, r0y = by - ay, r0z = bz - az;
  const cx = r1y * r2z - r1z * r2y, cy = r1z * r2x - r1x * r2z, cz = r1x * r2y - r1y * r2x;
  const r1 = Math.sqrt(r1x * r1x + r1y * r1y + r1z * r1z), r2 = Math.sqrt(r2x * r2x + r2y * r2y + r2z * r2z);
  if (r1 < 1e-6 || r2 < 1e-6) return;
  const r0sq = r0x * r0x + r0y * r0y + r0z * r0z;
  const den = cx * cx + cy * cy + cz * cz + 0.0025 * r0sq; // core ~5% of segment length
  if (den < 1e-12) return;
  const k = (scale * FOUR_PI_INV * (r0x * (r1x / r1 - r2x / r2) + r0y * (r1y / r1 - r2y / r2) + r0z * (r1z / r1 - r2z / r2))) / den;
  out[0] += k * cx;
  out[1] += k * cy;
  out[2] += k * cz;
}

export interface Onset {
  /** Air velocity relative to the (rigid) boat at boat-frame point p. */
  (px: number, py: number, pz: number, out: number[]): void;
}

export interface MirrorPlane {
  n: number[]; // unit normal (boat frame), pointing up out of the water
  d: number; // plane: n.p = d
}

interface PanelRef {
  cloth: Cloth;
  r: number;
  c: number;
}

export class VortexLattice {
  readonly panels: PanelRef[] = [];
  readonly M: number;
  gamma: Float64Array;
  private A: Float64Array;
  private Ux: Float64Array;
  private Uy: Float64Array;
  private Uz: Float64Array;
  private rhs: Float64Array;
  private cp: Float64Array;
  private nrm: Float64Array;
  private ring: Float64Array; // 4 corners per panel
  private wakeDir: Float64Array;
  private Q: Float64Array; // onset at cp
  private Vtot: Float64Array; // onset + induced at cp
  private area: Float64Array;
  stripSep: Map<Cloth, Float64Array> = new Map();
  stripAlpha: Map<Cloth, Float64Array> = new Map();

  constructor(readonly sails: Cloth[]) {
    for (const s of sails) {
      for (let r = 0; r < s.R; r++) for (let c = 0; c < s.C; c++) this.panels.push({ cloth: s, r, c });
      this.stripSep.set(s, new Float64Array(s.R));
      this.stripAlpha.set(s, new Float64Array(s.R));
    }
    const M = (this.M = this.panels.length);
    this.gamma = new Float64Array(M);
    this.A = new Float64Array(M * M);
    this.Ux = new Float64Array(M * M);
    this.Uy = new Float64Array(M * M);
    this.Uz = new Float64Array(M * M);
    this.rhs = new Float64Array(M);
    this.cp = new Float64Array(M * 3);
    this.nrm = new Float64Array(M * 3);
    this.ring = new Float64Array(M * 12);
    this.wakeDir = new Float64Array(M * 3);
    this.Q = new Float64Array(M * 3);
    this.Vtot = new Float64Array(M * 3);
    this.area = new Float64Array(M);
  }

  private ringCorner(s: Cloth, r: number, c: number, out: Float64Array, o: number) {
    const P = s.pos;
    if (c < s.C) {
      const a = s.idx(r, c) * 3, b = s.idx(r, c + 1) * 3;
      out[o] = P[a] + 0.25 * (P[b] - P[a]);
      out[o + 1] = P[a + 1] + 0.25 * (P[b + 1] - P[a + 1]);
      out[o + 2] = P[a + 2] + 0.25 * (P[b + 2] - P[a + 2]);
    } else {
      const a = s.idx(r, c) * 3, b = s.idx(r, c - 1) * 3;
      out[o] = P[a] + 0.25 * (P[a] - P[b]);
      out[o + 1] = P[a + 1] + 0.25 * (P[a + 1] - P[b + 1]);
      out[o + 2] = P[a + 2] + 0.25 * (P[a + 2] - P[b + 2]);
    }
  }

  /** Velocity induced at point p by ring j with unit circulation (and its mirror image). */
  private ringVel(j: number, px: number, py: number, pz: number, plane: MirrorPlane | null, out: number[]) {
    out[0] = out[1] = out[2] = 0;
    const R = this.ring, o = j * 12;
    const pr = this.panels[j];
    const leech = pr.c === pr.cloth.C - 1;
    const wx = this.wakeDir[j * 3] * WAKE_LEN, wy = this.wakeDir[j * 3 + 1] * WAKE_LEN, wz = this.wakeDir[j * 3 + 2] * WAKE_LEN;
    const passes = plane ? 2 : 1;
    for (let pass = 0; pass < passes; pass++) {
      let qx = px, qy = py, qz = pz;
      if (pass === 1) {
        // image of the field point == field point mirrored; equivalently mirror the ring.
        // Mirror the field point, evaluate, and mirror the resulting velocity back.
        const n = plane!.n;
        const dd = 2 * (n[0] * px + n[1] * py + n[2] * pz - plane!.d);
        qx = px - dd * n[0];
        qy = py - dd * n[1];
        qz = pz - dd * n[2];
      }
      const t = this.rt;
      t[0] = t[1] = t[2] = 0;
      segVel(qx, qy, qz, R[o], R[o + 1], R[o + 2], R[o + 3], R[o + 4], R[o + 5], t, 1);
      segVel(qx, qy, qz, R[o + 3], R[o + 4], R[o + 5], R[o + 6], R[o + 7], R[o + 8], t, 1);
      if (leech) {
        segVel(qx, qy, qz, R[o + 6], R[o + 7], R[o + 8], R[o + 6] + wx, R[o + 7] + wy, R[o + 8] + wz, t, 1);
        segVel(qx, qy, qz, R[o + 9] + wx, R[o + 10] + wy, R[o + 11] + wz, R[o + 9], R[o + 10], R[o + 11], t, 1);
      } else {
        segVel(qx, qy, qz, R[o + 6], R[o + 7], R[o + 8], R[o + 9], R[o + 10], R[o + 11], t, 1);
      }
      segVel(qx, qy, qz, R[o + 9], R[o + 10], R[o + 11], R[o], R[o + 1], R[o + 2], t, 1);
      if (pass === 0) {
        out[0] += t[0];
        out[1] += t[1];
        out[2] += t[2];
      } else {
        // Image system (mirrored ring, opposite circulation) keeps air from flowing through
        // the sea surface. Its velocity at p equals the reflection of the real ring's
        // velocity at the mirrored point: v_img(p) = M v(Mp).
        const n = plane!.n;
        const vn = t[0] * n[0] + t[1] * n[1] + t[2] * n[2];
        out[0] += t[0] - 2 * vn * n[0];
        out[1] += t[1] - 2 * vn * n[1];
        out[2] += t[2] - 2 * vn * n[2];
      }
    }
  }

  /**
   * Solve the lattice and write aerodynamic forces into each cloth's force array.
   * onset: air velocity relative to the rigid boat. The cloth's own velocity is included.
   */
  solve(onset: Onset, plane: MirrorPlane | null) {
    const M = this.M, P = this.panels;
    const tmp = [0, 0, 0];
    // geometry
    for (let i = 0; i < M; i++) {
      const { cloth: s, r, c } = P[i];
      const o = i * 12;
      this.ringCorner(s, r, c, this.ring, o);
      this.ringCorner(s, r + 1, c, this.ring, o + 3);
      this.ringCorner(s, r + 1, c + 1, this.ring, o + 6);
      this.ringCorner(s, r, c + 1, this.ring, o + 9);
      const X = s.pos;
      const a = s.idx(r, c) * 3, b = s.idx(r, c + 1) * 3, cc = s.idx(r + 1, c + 1) * 3, d = s.idx(r + 1, c) * 3;
      for (let k = 0; k < 3; k++) {
        const lo = X[a + k] + 0.75 * (X[b + k] - X[a + k]);
        const hi = X[d + k] + 0.75 * (X[cc + k] - X[d + k]);
        this.cp[i * 3 + k] = 0.5 * (lo + hi);
      }
      // normal = diag2 x diag1, diag1 = cc - a, diag2 = d - b
      const d1x = X[cc] - X[a], d1y = X[cc + 1] - X[a + 1], d1z = X[cc + 2] - X[a + 2];
      const d2x = X[d] - X[b], d2y = X[d + 1] - X[b + 1], d2z = X[d + 2] - X[b + 2];
      let nx = d2y * d1z - d2z * d1y, ny = d2z * d1x - d2x * d1z, nz = d2x * d1y - d2y * d1x;
      const nl = Math.hypot(nx, ny, nz) || 1;
      this.area[i] = 0.5 * nl;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      this.nrm[i * 3] = nx;
      this.nrm[i * 3 + 1] = ny;
      this.nrm[i * 3 + 2] = nz;
      // onset at cp, minus local cloth velocity
      const cx = this.cp[i * 3], cy = this.cp[i * 3 + 1], cz = this.cp[i * 3 + 2];
      onset(cx, cy, cz, tmp);
      const V = s.vel;
      for (let k = 0; k < 3; k++) {
        const cv = 0.25 * (V[a + k] + V[b + k] + V[cc + k] + V[d + k]);
        this.Q[i * 3 + k] = tmp[k] - cv;
      }
      const ql = Math.hypot(tmp[0], tmp[1], tmp[2]) || 1;
      this.wakeDir[i * 3] = tmp[0] / ql;
      this.wakeDir[i * 3 + 1] = tmp[1] / ql;
      this.wakeDir[i * 3 + 2] = tmp[2] / ql;
    }
    // influence matrices
    for (let i = 0; i < M; i++) {
      const px = this.cp[i * 3], py = this.cp[i * 3 + 1], pz = this.cp[i * 3 + 2];
      const nx = this.nrm[i * 3], ny = this.nrm[i * 3 + 1], nz = this.nrm[i * 3 + 2];
      for (let j = 0; j < M; j++) {
        this.ringVel(j, px, py, pz, plane, tmp);
        const g = i * M + j;
        this.Ux[g] = tmp[0];
        this.Uy[g] = tmp[1];
        this.Uz[g] = tmp[2];
        this.A[g] = tmp[0] * nx + tmp[1] * ny + tmp[2] * nz;
      }
      this.rhs[i] = -(this.Q[i * 3] * nx + this.Q[i * 3 + 1] * ny + this.Q[i * 3 + 2] * nz);
      // tiny regularization keeps crumpled (near-degenerate) cloth from producing huge circulations
      this.A[i * M + i] += 1e-3 * Math.sign(this.A[i * M + i] || 1);
    }
    solveDense(this.A, this.rhs, M, this.gamma);
    this.plane = plane;
    // total velocity at control points
    for (let i = 0; i < M; i++) {
      let vx = this.Q[i * 3], vy = this.Q[i * 3 + 1], vz = this.Q[i * 3 + 2];
      for (let j = 0; j < M; j++) {
        const gj = this.gamma[j], g = i * M + j;
        vx += gj * this.Ux[g];
        vy += gj * this.Uy[g];
        vz += gj * this.Uz[g];
      }
      this.Vtot[i * 3] = vx;
      this.Vtot[i * 3 + 1] = vy;
      this.Vtot[i * 3 + 2] = vz;
    }
    this.forces();
  }

  private panelIndex = new Map<Cloth, number>();
  private rt = [0, 0, 0];
  private tn = [0, 0, 0];
  private bv = [0, 0, 0];
  private plane: MirrorPlane | null = null;
  sepEnabled = true;

  private forces() {
    const P = this.panels;
    if (this.panelIndex.size === 0) {
      let o = 0;
      for (const s of this.sails) {
        this.panelIndex.set(s, o);
        o += s.R * s.C;
      }
    }
    for (const s of this.sails) s.force.fill(0);
    const pf = new Float64Array(this.M * 3); // attached-flow force per panel
    const R = this.ring;
    const addSeg = (i: number, j: number, gam: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, bound: boolean) => {
      let vx: number, vy: number, vz: number;
      if (bound) {
        // spanwise bound vortex: onset + velocity induced by all vortices at its midpoint
        vx = this.Q[i * 3];
        vy = this.Q[i * 3 + 1];
        vz = this.Q[i * 3 + 2];
        const mx = 0.5 * (ax + bx), my = 0.5 * (ay + by), mz = 0.5 * (az + bz);
        const t = this.bv;
        for (let k = 0; k < this.M; k++) {
          const gk = this.gamma[k];
          if (gk === 0) continue;
          this.ringVel(k, mx, my, mz, this.plane, t);
          vx += gk * t[0];
          vy += gk * t[1];
          vz += gk * t[2];
        }
      } else {
        // chordwise (trailing-type) segments: onset flow
        vx = this.Q[i * 3];
        vy = this.Q[i * 3 + 1];
        vz = this.Q[i * 3 + 2];
        if (j >= 0) {
          vx = 0.5 * (vx + this.Q[j * 3]);
          vy = 0.5 * (vy + this.Q[j * 3 + 1]);
          vz = 0.5 * (vz + this.Q[j * 3 + 2]);
        }
      }
      const lx = bx - ax, ly = by - ay, lz = bz - az;
      const fx = RHO_A * gam * (vy * lz - vz * ly);
      const fy = RHO_A * gam * (vz * lx - vx * lz);
      const fz = RHO_A * gam * (vx * ly - vy * lx);
      if (j >= 0 && !bound) {
        pf[i * 3] += 0.5 * fx;
        pf[i * 3 + 1] += 0.5 * fy;
        pf[i * 3 + 2] += 0.5 * fz;
        pf[j * 3] += 0.5 * fx;
        pf[j * 3 + 1] += 0.5 * fy;
        pf[j * 3 + 2] += 0.5 * fz;
      } else {
        pf[i * 3] += fx;
        pf[i * 3 + 1] += fy;
        pf[i * 3 + 2] += fz;
      }
    };
    for (const s of this.sails) {
      const base = this.panelIndex.get(s)!;
      const id = (r: number, c: number) => (r < 0 || r >= s.R || c < 0 || c >= s.C ? -1 : base + r * s.C + c);
      const G = (r: number, c: number) => {
        const k = id(r, c);
        return k < 0 ? 0 : this.gamma[k];
      };
      for (let r = 0; r < s.R; r++)
        for (let c = 0; c < s.C; c++) {
          const i = id(r, c), o = i * 12;
          // spanwise bound segment R0 -> R1, net circulation G(r,c) - G(r,c-1)
          addSeg(i, id(r, c - 1), G(r, c) - G(r, c - 1), R[o], R[o + 1], R[o + 2], R[o + 3], R[o + 4], R[o + 5], true);
          // chordwise segment along the ring's lower edge, fwd->aft: R0 -> R3
          addSeg(i, id(r - 1, c), G(r - 1, c) - G(r, c), R[o], R[o + 1], R[o + 2], R[o + 9], R[o + 10], R[o + 11], false);
          if (r === s.R - 1) {
            // top edge, fwd->aft: R1 -> R2
            addSeg(i, -1, G(r, c), R[o + 3], R[o + 4], R[o + 5], R[o + 6], R[o + 7], R[o + 8], false);
          }
        }
      // separation model per horizontal strip
      const sep = this.stripSep.get(s)!, alp = this.stripAlpha.get(s)!;
      for (let r = 0; r < s.R; r++) {
        const X = s.pos;
        const l0 = s.idx(r, 0) * 3, l1 = s.idx(r + 1, 0) * 3, e0 = s.idx(r, s.C) * 3, e1 = s.idx(r + 1, s.C) * 3;
        const cx = 0.5 * (X[e0] + X[e1] - X[l0] - X[l1]), cy = 0.5 * (X[e0 + 1] + X[e1 + 1] - X[l0 + 1] - X[l1 + 1]), cz = 0.5 * (X[e0 + 2] + X[e1 + 2] - X[l0 + 2] - X[l1 + 2]);
        const sx = X[l1] - X[l0], sy = X[l1 + 1] - X[l0 + 1], sz = X[l1 + 2] - X[l0 + 2];
        const sl = Math.hypot(sx, sy, sz) || 1;
        const ux = sx / sl, uy = sy / sl, uz = sz / sl;
        // chord orthogonal to span
        const cs = cx * ux + cy * uy + cz * uz;
        let qx = cx - cs * ux, qy = cy - cs * uy, qz = cz - cs * uz;
        const ql = Math.hypot(qx, qy, qz) || 1;
        qx /= ql;
        qy /= ql;
        qz /= ql;
        // strip normal n = span x chord
        const nx = uy * qz - uz * qy, ny = uz * qx - ux * qz, nz = ux * qy - uy * qx;
        // strip onset: mean of its panels
        let ox = 0, oy = 0, oz = 0, area = 0;
        for (let c = 0; c < s.C; c++) {
          const i = id(r, c);
          ox += this.Q[i * 3];
          oy += this.Q[i * 3 + 1];
          oz += this.Q[i * 3 + 2];
          area += this.area[i];
        }
        ox /= s.C;
        oy /= s.C;
        oz /= s.C;
        const os = ox * ux + oy * uy + oz * uz;
        const px = ox - os * ux, py = oy - os * uy, pz = oz - os * uz;
        const V = Math.hypot(px, py, pz);
        const alpha = Math.atan2(px * nx + py * ny + pz * nz, px * qx + py * qy + pz * qz);
        let af = Math.abs(alpha);
        if (af > Math.PI / 2) af = Math.PI - af;
        const f = this.sepEnabled ? smoothstep(0.35, 0.66, af) : 0; // ~20 deg to ~38 deg
        sep[r] = f;
        alp[r] = alpha;
        const qdyn = 0.5 * RHO_A * V * V;
        const cn = 1.25 * Math.sin(alpha);
        for (let c = 0; c < s.C; c++) {
          const i = id(r, c);
          const share = this.area[i] / (area || 1);
          const fsx = qdyn * area * cn * nx * share, fsy = qdyn * area * cn * ny * share, fsz = qdyn * area * cn * nz * share;
          // skin friction along the local flow (both faces)
          const qv = Math.hypot(this.Q[i * 3], this.Q[i * 3 + 1], this.Q[i * 3 + 2]) || 1;
          const pk = r * s.C + c;
          s.panelDamp[pk] = Math.PI * RHO_A * qv * this.area[i];
          s.panelVn0[pk] = s.panelNormalVel(r, c, this.tn);
          const fr = 0.5 * RHO_A * qv * 0.012 * this.area[i];
          // attached load acts on the bound vortex at the panel's quarter chord; the
          // separated normal force and friction act at its middle
          const ax = (1 - f) * pf[i * 3], ay = (1 - f) * pf[i * 3 + 1], az = (1 - f) * pf[i * 3 + 2];
          const bx = f * fsx + fr * this.Q[i * 3], by = f * fsy + fr * this.Q[i * 3 + 1], bz = f * fsz + fr * this.Q[i * 3 + 2];
          // Physical bound: a panel cannot carry more than ~2.2 q A of pressure load
          // (beyond the max of any lifting or bluff surface); guards degenerate geometry.
          const fmag = Math.hypot(ax + bx, ay + by, az + bz);
          const qloc = 0.5 * RHO_A * qv * qv;
          const fmax = 2.2 * qloc * this.area[i] + 1e-6;
          const kcap = fmag > fmax ? fmax / fmag : 1;
          // spread to the quad's vertices: luff-side pair, leech-side pair
          const wF = 0.5 * kcap, wA = 0.5 * kcap;
          const fwd = [s.idx(r, c), s.idx(r + 1, c)], aft = [s.idx(r, c + 1), s.idx(r + 1, c + 1)];
          for (const v of fwd) {
            s.force[v * 3] += wF * (0.75 * ax + 0.5 * bx);
            s.force[v * 3 + 1] += wF * (0.75 * ay + 0.5 * by);
            s.force[v * 3 + 2] += wF * (0.75 * az + 0.5 * bz);
          }
          for (const v of aft) {
            s.force[v * 3] += wA * (0.25 * ax + 0.5 * bx);
            s.force[v * 3 + 1] += wA * (0.25 * ay + 0.5 * by);
            s.force[v * 3 + 2] += wA * (0.25 * az + 0.5 * bz);
          }
        }
      }
    }
  }
}

function smoothstep(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Gaussian elimination with partial pivoting. A is destroyed. */
function solveDense(A: Float64Array, b: Float64Array, n: number, x: Float64Array) {
  const rhs = Float64Array.from(b);
  for (let k = 0; k < n; k++) {
    let piv = k, best = Math.abs(A[k * n + k]);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(A[i * n + k]);
      if (v > best) {
        best = v;
        piv = i;
      }
    }
    if (best < 1e-14) continue;
    if (piv !== k) {
      for (let j = 0; j < n; j++) {
        const t = A[k * n + j];
        A[k * n + j] = A[piv * n + j];
        A[piv * n + j] = t;
      }
      const t = rhs[k];
      rhs[k] = rhs[piv];
      rhs[piv] = t;
    }
    const akk = A[k * n + k];
    for (let i = k + 1; i < n; i++) {
      const f = A[i * n + k] / akk;
      if (f === 0) continue;
      for (let j = k; j < n; j++) A[i * n + j] -= f * A[k * n + j];
      rhs[i] -= f * rhs[k];
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = rhs[i];
    for (let j = i + 1; j < n; j++) s -= A[i * n + j] * x[j];
    const d = A[i * n + i];
    x[i] = Math.abs(d) > 1e-14 ? s / d : 0;
  }
}
