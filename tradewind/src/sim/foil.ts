// Lifting surfaces (keel fin, rudder) from wing theory.
//
// Attached flow: thin-airfoil lift slope 2*pi per radian corrected for finite span with
// Prandtl's lifting-line result a = 2*pi*AR/(AR+2), induced drag CL^2/(pi*e*AR), plus
// profile drag. Separated flow (past stall, or flow from behind): flat-plate normal force.
// A hull above a fin acts as an end plate, which raises the effective aspect ratio.
// The fraction of the span that is under water scales the force (a rudder lifted clear
// of the water by heel stops steering).

import { RHO_W } from './constants';

export interface FoilSpec {
  area: number;
  span: number;
  arEff: number; // effective aspect ratio
  cd0: number;
  stall: number; // stall angle, rad
  cn90: number; // separated normal force coefficient at 90 deg
  root: number[]; // boat-frame point where the fin meets the hull
  tip: number[]; // boat-frame tip point
  cp: number[]; // boat-frame center of pressure (quarter chord, mid span)
  oswald: number;
}

export interface FoilOut {
  f: number[]; // boat frame force
  alpha: number;
  speed: number;
  cl: number;
}

function smoothstep(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * Force on a foil. flow: velocity of the water relative to the foil, boat frame.
 * chord: unit chord direction leading->trailing edge (boat frame, already rotated for
 * rudder angle). spanDir: unit span direction root->tip. wetFrac: 0..1.
 */
export function foilForce(spec: FoilSpec, flow: number[], chord: number[], spanDir: number[], wetFrac: number, out: FoilOut) {
  const s = spanDir, c = chord;
  // remove spanwise flow
  const vs = flow[0] * s[0] + flow[1] * s[1] + flow[2] * s[2];
  const vx = flow[0] - vs * s[0], vy = flow[1] - vs * s[1], vz = flow[2] - vs * s[2];
  const V = Math.hypot(vx, vy, vz);
  out.f[0] = out.f[1] = out.f[2] = 0;
  out.speed = V;
  if (V < 1e-4 || wetFrac <= 0) {
    out.alpha = 0;
    out.cl = 0;
    return out;
  }
  // n = s x c
  const nx = s[1] * c[2] - s[2] * c[1], ny = s[2] * c[0] - s[0] * c[2], nz = s[0] * c[1] - s[1] * c[0];
  const ex = vx / V, ey = vy / V, ez = vz / V;
  const vc = ex * c[0] + ey * c[1] + ez * c[2];
  const vn = ex * nx + ey * ny + ez * nz;
  const alpha = Math.atan2(vn, vc); // (-pi, pi]
  // attached-flow angle (flow from the trailing edge acts as a reversed foil)
  let a1 = alpha;
  if (a1 > Math.PI / 2) a1 -= Math.PI;
  else if (a1 < -Math.PI / 2) a1 += Math.PI;
  const ar = spec.arEff;
  const slope = (2 * Math.PI * ar) / (ar + 2);
  const cl = slope * a1;
  const cdA = spec.cd0 + (cl * cl) / (Math.PI * spec.oswald * ar);
  const fsep = smoothstep(spec.stall, spec.stall + 0.15, Math.abs(a1));
  const q = 0.5 * RHO_W * V * V * spec.area * wetFrac;
  // lift direction perpendicular to the flow: L = cos(alpha) n - sin(alpha) c
  const ca = Math.cos(alpha), sa = Math.sin(alpha);
  const lx = ca * nx - sa * c[0], ly = ca * ny - sa * c[1], lz = ca * nz - sa * c[2];
  const att = 1 - fsep;
  const cn = spec.cn90 * sa;
  out.f[0] = q * (att * (cl * lx + cdA * ex) + fsep * (cn * nx + spec.cd0 * ex));
  out.f[1] = q * (att * (cl * ly + cdA * ey) + fsep * (cn * ny + spec.cd0 * ey));
  out.f[2] = q * (att * (cl * lz + cdA * ez) + fsep * (cn * nz + spec.cd0 * ez));
  out.alpha = alpha;
  out.cl = att * cl + fsep * cn * ca;
  return out;
}
