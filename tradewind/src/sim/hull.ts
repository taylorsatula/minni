// Hull geometry, mass properties, and hydrodynamic forces from pressure integration.
//
// Boat frame: x forward, y up, z to starboard. Origin on the design waterline, midships.
// The low-poly hull mesh IS the physics mesh: every triangle feels the hydrostatic
// (Froude-Krylov) pressure of the water above it, a dynamic pressure when it is pushed
// into or pulled out of the water, and skin friction. Buoyancy, stability, trim,
// slamming and wave-induced motion all come from summing these.

import { G, RHO_W, NU_W } from './constants';

export interface HullGeometry {
  verts: Float64Array; // xyz per vertex, boat frame
  tris: Uint16Array; // 3 indices per triangle (outward winding)
  triKind: Uint8Array; // 0 = hull side/bottom, 1 = transom, 2 = deck
  stations: number;
  perSide: number;
  sheerIdx: number[][]; // [station] -> [port, starboard] vertex indices at the sheer
  // analytic description used for the wake pressure footprint and water masking
  xStern: number;
  xBow: number;
}

export const HULL = {
  xStern: -3.65,
  xBow: 3.75,
  beamMax: 1.25, // half-beam at deck
  draftMax: 0.31, // canoe body depth below the design waterline
};

// half-section profile: (height fraction from bottom to sheer, half-breadth fraction)
const SECTION: [number, number][] = [
  [0.0, 0.0],
  [0.08, 0.42],
  [0.22, 0.74],
  [0.4, 0.9],
  [0.65, 0.98],
  [1.0, 1.0],
];

function tOf(x: number) {
  return (x - HULL.xStern) / (HULL.xBow - HULL.xStern);
}

export function sheerHeight(t: number) {
  return 0.62 + 0.28 * t * t;
}

export function deckHalfBeam(t: number) {
  if (t <= 0.42) return 1.0 + 0.25 * Math.sin((Math.PI / 2) * (t / 0.42));
  const u = (t - 0.42) / 0.58;
  return HULL.beamMax * Math.pow(Math.max(0, Math.cos((Math.PI / 2) * u)), 0.85);
}

/** y of the hull's lowest point (keel line of the canoe body) at station t. */
export function bottomY(t: number) {
  const d = HULL.draftMax;
  if (t >= 0.45) {
    const u = (t - 0.45) / 0.45;
    return -d * (1 - u * u);
  }
  return -(d - (d - 0.04) * Math.pow((0.45 - t) / 0.45, 1.6));
}

/** Half-breadth of the hull at boat-frame (x, y); 0 outside the hull. */
export function halfBreadthAt(x: number, y: number) {
  const t = tOf(x);
  if (t < 0 || t > 1) return 0;
  const yb = bottomY(t), ys = sheerHeight(t), B = deckHalfBeam(t);
  if (y < yb) return 0;
  const s = Math.min(1, (y - yb) / (ys - yb));
  for (let i = 1; i < SECTION.length; i++) {
    if (s <= SECTION[i][0]) {
      const [s0, w0] = SECTION[i - 1], [s1, w1] = SECTION[i];
      return B * (w0 + ((s - s0) / (s1 - s0)) * (w1 - w0));
    }
  }
  return B;
}

export function buildHull(stations = 14): HullGeometry {
  const P = SECTION.length;
  const verts: number[] = [];
  const sheerIdx: number[][] = [];
  // vertex layout per station: centerline bottom shared, then starboard points 1..P-1, port points 1..P-1
  const idx: number[][] = []; // [station][k] k in -(P-1)..(P-1) mapped to 0..2P-2
  for (let s = 0; s < stations; s++) {
    const t = s / (stations - 1);
    const x = HULL.xStern + t * (HULL.xBow - HULL.xStern);
    const yb = bottomY(t), ys = sheerHeight(t), B = deckHalfBeam(t);
    const row: number[] = new Array(2 * P - 1);
    for (let k = -(P - 1); k <= P - 1; k++) {
      const [hs, ws] = SECTION[Math.abs(k)];
      const y = yb + hs * (ys - yb);
      const z = Math.sign(k) * ws * B;
      row[k + P - 1] = verts.length / 3;
      verts.push(x, y, z);
    }
    idx.push(row);
    sheerIdx.push([row[0], row[2 * P - 2]]);
  }
  const tris: number[] = [];
  const kinds: number[] = [];
  const V = (i: number) => [verts[i * 3], verts[i * 3 + 1], verts[i * 3 + 2]];
  const area = (a: number, b: number, c: number) => {
    const A = V(a), B = V(b), C = V(c);
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
    const vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
    return 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  };
  const add = (a: number, b: number, c: number, kind: number) => {
    if (area(a, b, c) < 1e-6) return;
    tris.push(a, b, c);
    kinds.push(kind);
  };
  // hull sides: quads between stations s (aft) and s+1 (fwd), between profile points
  for (let s = 0; s < stations - 1; s++) {
    for (let k = 0; k < 2 * P - 2; k++) {
      const a = idx[s][k], b = idx[s][k + 1], c = idx[s + 1][k + 1], d = idx[s + 1][k];
      // winding chosen so normals point outward (checked numerically in tests)
      add(a, c, b, 0);
      add(a, d, c, 0);
    }
  }
  // transom (station 0): fan around the centerline bottom, facing aft
  {
    const row = idx[0];
    const center = row[P - 1];
    for (let k = 0; k < 2 * P - 2; k++) add(center, row[k + 1], row[k], 1);
    // the middle of the transom, up to the deck edge
    add(center, row[0], row[2 * P - 2], 1);
  }
  // deck: strip between port and starboard sheer points
  for (let s = 0; s < stations - 1; s++) {
    const p0 = idx[s][0], s0 = idx[s][2 * P - 2], p1 = idx[s + 1][0], s1 = idx[s + 1][2 * P - 2];
    add(p0, s0, s1, 2);
    add(p0, s1, p1, 2);
  }
  const geo: HullGeometry = {
    verts: Float64Array.from(verts),
    tris: Uint16Array.from(tris),
    triKind: Uint8Array.from(kinds),
    stations,
    perSide: P,
    sheerIdx,
    xStern: HULL.xStern,
    xBow: HULL.xBow,
  };
  fixWinding(geo);
  return geo;
}

/** Make every triangle's normal point away from the hull's interior. */
function fixWinding(g: HullGeometry) {
  const { verts: v, tris: t } = g;
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i] * 3, b = t[i + 1] * 3, c = t[i + 2] * 3;
    const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
    const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const cx = (v[a] + v[b] + v[c]) / 3, cy = (v[a + 1] + v[b + 1] + v[c + 1]) / 3, cz = (v[a + 2] + v[b + 2] + v[c + 2]) / 3;
    // interior reference point: on the centerline at this x, halfway between bottom and sheer
    const tt = Math.min(1, Math.max(0, tOf(cx)));
    const ref = [Math.min(Math.max(cx, HULL.xStern + 0.3), HULL.xBow - 0.6), 0.5 * (bottomY(tt) + sheerHeight(tt)), 0];
    const dot = nx * (cx - ref[0]) + ny * (cy - ref[1]) + nz * (cz - ref[2]);
    if (dot < 0) {
      const tmp = t[i + 1];
      t[i + 1] = t[i + 2];
      t[i + 2] = tmp;
    }
  }
}

// ---------------------------------------------------------------------------------
// Pressure integration

export interface HydroResult {
  fx: number;
  fy: number;
  fz: number;
  tx: number;
  ty: number;
  tz: number;
  wettedArea: number;
  volume: number; // submerged volume estimate (from vertical force)
  waterplaneMinX: number;
  waterplaneMaxX: number;
}

export interface WaterQuery {
  /** Water surface height and particle velocity at world (x, z). */
  (x: number, z: number, vel: number[]): number;
}

/** ITTC-1957 friction line. */
export function ittcCf(speed: number, length: number) {
  const Re = Math.max((Math.abs(speed) * length) / NU_W, 1e4);
  const l = Math.log10(Re) - 2;
  return 0.075 / (l * l);
}

const C_DYN_IN = 1.0; // dynamic pressure coefficient, panel moving into the water
// Radiation damping for oscillations too short for the wake grid to carry away
// (heave/pitch/roll at ~1 Hz radiate ~1.5 m waves). Linear in normal velocity,
// p = rho * C_RAD * sqrt(g * 1 m) * v_n, about a third of critical damping in heave.
const C_RAD = 0.25;
const RAD_SPEED = Math.sqrt(9.81 * 1.0);
const C_DYN_OUT = 0.3; // panel withdrawing (flow separates, partial suction)
const FORM_FACTOR = 1.12;

/**
 * Integrate water forces over the hull's world-space triangles.
 * wv: world vertex positions (3 per vertex); vv: world vertex velocities.
 * cg: world center of mass for torques. fwd: boat forward unit vector (world).
 */
export class HullHydro {
  private depth: Float64Array;
  private wvel: Float64Array;
  private tmpVel = [0, 0, 0];

  constructor(public geo: HullGeometry) {
    const n = geo.verts.length / 3;
    this.depth = new Float64Array(n);
    this.wvel = new Float64Array(n * 3);
  }

  compute(
    wv: Float64Array,
    vv: Float64Array,
    water: WaterQuery,
    cg: number[],
    fwd: number[],
    speed: number,
    out: HydroResult,
  ) {
    const n = wv.length / 3;
    const dep = this.depth, wvel = this.wvel, tv = this.tmpVel;
    for (let i = 0; i < n; i++) {
      const h = water(wv[i * 3], wv[i * 3 + 2], tv);
      dep[i] = h - wv[i * 3 + 1];
      wvel[i * 3] = tv[0];
      wvel[i * 3 + 1] = tv[1];
      wvel[i * 3 + 2] = tv[2];
    }
    out.fx = out.fy = out.fz = out.tx = out.ty = out.tz = 0;
    out.wettedArea = 0;
    out.waterplaneMinX = 1e9;
    out.waterplaneMaxX = -1e9;
    const cf = ittcCf(speed, 6.2) * FORM_FACTOR;
    const t = this.geo.tris;
    for (let i = 0; i < t.length; i += 3) {
      const a = t[i], b = t[i + 1], c = t[i + 2];
      const da = dep[a], db = dep[b], dc = dep[c];
      if (da <= 0 && db <= 0 && dc <= 0) continue;
      if (da > 0 && db > 0 && dc > 0) {
        this.subTri(wv, vv, a, b, c, da, db, dc, null, null, out, cg, fwd, cf);
        continue;
      }
      // clip against the waterline: rotate so that the vertex with the odd sign is first
      const sa = da > 0, sb = db > 0, sc = dc > 0;
      let p = a, q = b, r = c, dp = da, dq = db, dr = dc;
      if (sb !== sa && sb !== sc) {
        p = b; q = c; r = a; dp = db; dq = dc; dr = da;
      } else if (sc !== sa && sc !== sb) {
        p = c; q = a; r = b; dp = dc; dq = da; dr = db;
      }
      // p is the odd one out; edges p-q and p-r cross the waterline
      const tq = dp / (dp - dq), tr = dp / (dp - dr);
      const X = this.cut1, Y = this.cut2;
      for (let k = 0; k < 3; k++) {
        X[k] = wv[p * 3 + k] + (wv[q * 3 + k] - wv[p * 3 + k]) * tq;
        Y[k] = wv[p * 3 + k] + (wv[r * 3 + k] - wv[p * 3 + k]) * tr;
        X[k + 3] = vv[p * 3 + k] + (vv[q * 3 + k] - vv[p * 3 + k]) * tq;
        Y[k + 3] = vv[p * 3 + k] + (vv[r * 3 + k] - vv[p * 3 + k]) * tr;
        X[k + 6] = wvel[p * 3 + k] + (wvel[q * 3 + k] - wvel[p * 3 + k]) * tq;
        Y[k + 6] = wvel[p * 3 + k] + (wvel[r * 3 + k] - wvel[p * 3 + k]) * tr;
      }
      const wx = (X[0] + Y[0]) * 0.5;
      if (wx < out.waterplaneMinX) out.waterplaneMinX = wx;
      if (wx > out.waterplaneMaxX) out.waterplaneMaxX = wx;
      if (dp > 0) {
        // only p submerged: triangle p, X, Y
        this.subTri(wv, vv, p, -1, -2, dp, 0, 0, X, Y, out, cg, fwd, cf);
      } else {
        // q and r submerged: quad X, q, r, Y -> (X, q, r) + (X, r, Y)
        this.subTri(wv, vv, -1, q, r, 0, dq, dr, X, Y, out, cg, fwd, cf);
        this.subTri(wv, vv, -1, r, -2, 0, dr, 0, X, Y, out, cg, fwd, cf);
      }
    }
    out.volume = out.fy / (RHO_W * G);
  }

  private cut1 = new Float64Array(9);
  private cut2 = new Float64Array(9);
  private P = new Float64Array(9);
  private Vv = new Float64Array(9);
  private Wv = new Float64Array(9);

  /**
   * Forces on one fully submerged (sub)triangle. Vertex ids >= 0 index the mesh;
   * -1 and -2 refer to the waterline cut points X and Y.
   */
  private subTri(
    wv: Float64Array,
    vv: Float64Array,
    i0: number,
    i1: number,
    i2: number,
    d0: number,
    d1: number,
    d2: number,
    X: Float64Array | null,
    Y: Float64Array | null,
    out: HydroResult,
    cg: number[],
    fwd: number[],
    cf: number,
  ) {
    const P = this.P, Vv = this.Vv, Wv = this.Wv, wvel = this.wvel;
    const ids = [i0, i1, i2];
    for (let k = 0; k < 3; k++) {
      const id = ids[k];
      for (let c = 0; c < 3; c++) {
        if (id >= 0) {
          P[k * 3 + c] = wv[id * 3 + c];
          Vv[k * 3 + c] = vv[id * 3 + c];
          Wv[k * 3 + c] = wvel[id * 3 + c];
        } else {
          const S = id === -1 ? X! : Y!;
          P[k * 3 + c] = S[c];
          Vv[k * 3 + c] = S[c + 3];
          Wv[k * 3 + c] = S[c + 6];
        }
      }
    }
    const ux = P[3] - P[0], uy = P[4] - P[1], uz = P[5] - P[2];
    const vx = P[6] - P[0], vy = P[7] - P[1], vz = P[8] - P[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const twoA = Math.hypot(nx, ny, nz);
    if (twoA < 1e-9) return;
    const A = 0.5 * twoA;
    nx /= twoA;
    ny /= twoA;
    nz /= twoA;
    // hydrostatic: p = rho g depth, linear over the triangle
    const sumD = d0 + d1 + d2;
    const pAvg = (RHO_W * G * sumD) / 3;
    let fx = -pAvg * A * nx, fy = -pAvg * A * ny, fz = -pAvg * A * nz;
    // center of pressure of a linear load on a triangle
    let cx: number, cy: number, cz: number;
    if (sumD > 1e-9) {
      const sx = P[0] + P[3] + P[6], sy = P[1] + P[4] + P[7], sz = P[2] + P[5] + P[8];
      cx = (d0 * P[0] + d1 * P[3] + d2 * P[6] + sumD * sx) / (4 * sumD);
      cy = (d0 * P[1] + d1 * P[4] + d2 * P[7] + sumD * sy) / (4 * sumD);
      cz = (d0 * P[2] + d1 * P[5] + d2 * P[8] + sumD * sz) / (4 * sumD);
    } else {
      cx = (P[0] + P[3] + P[6]) / 3;
      cy = (P[1] + P[4] + P[7]) / 3;
      cz = (P[2] + P[5] + P[8]) / 3;
    }
    // relative velocity of the panel through the water (centroid)
    const rvx = (Vv[0] + Vv[3] + Vv[6] - Wv[0] - Wv[3] - Wv[6]) / 3;
    const rvy = (Vv[1] + Vv[4] + Vv[7] - Wv[1] - Wv[4] - Wv[7]) / 3;
    const rvz = (Vv[2] + Vv[5] + Vv[8] - Wv[2] - Wv[5] - Wv[8]) / 3;
    // dynamic pressure on panels moving normal to themselves (excluding the steady
    // forward motion, whose pressure field is the potential flow handled by the wake model)
    const along = rvx * fwd[0] + rvy * fwd[1] + rvz * fwd[2];
    const dvx = rvx - along * fwd[0], dvy = rvy - along * fwd[1], dvz = rvz - along * fwd[2];
    const vn = dvx * nx + dvy * ny + dvz * nz;
    const pd = (vn > 0 ? 0.5 * RHO_W * C_DYN_IN * vn * vn : -0.5 * RHO_W * C_DYN_OUT * vn * vn) + RHO_W * C_RAD * RAD_SPEED * vn;
    fx -= pd * A * nx;
    fy -= pd * A * ny;
    fz -= pd * A * nz;
    // skin friction (tangential)
    const vnf = rvx * nx + rvy * ny + rvz * nz;
    const tx = rvx - vnf * nx, ty = rvy - vnf * ny, tz = rvz - vnf * nz;
    const vt = Math.hypot(tx, ty, tz);
    const ff = 0.5 * RHO_W * cf * A * vt;
    fx -= ff * tx;
    fy -= ff * ty;
    fz -= ff * tz;
    out.fx += fx;
    out.fy += fy;
    out.fz += fz;
    const rx = cx - cg[0], ry = cy - cg[1], rz = cz - cg[2];
    out.tx += ry * fz - rz * fy;
    out.ty += rz * fx - rx * fz;
    out.tz += rx * fy - ry * fx;
    out.wettedArea += A;
  }
}
