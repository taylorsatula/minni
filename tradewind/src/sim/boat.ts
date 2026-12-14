// The boat: a rigid body acted on by gravity, the water (hull pressure integration,
// keel and rudder foils), and the air (sails, mast, hull windage). The rig has its own
// moving parts: the boom swings on its gooseneck limited only by the mainsheet; the jib
// clew is held by whichever jib sheet is loaded; the cloth of both sails moves freely.
// The crew can move to windward.

import * as THREE from 'three';
import { G, RHO_A, RHO_W, DEG } from './constants';
import { buildHull, HullGeometry, HullHydro, HydroResult, halfBreadthAt, bottomY, sheerHeight, HULL } from './hull';
import { foilForce, FoilSpec, FoilOut } from './foil';
import { Cloth, SailDesign, VortexLattice, MirrorPlane } from './sail';

export interface BoatControls {
  steer: number; // -1 (port) .. +1 (starboard): rudder command
  mainSheet: number; // mainsheet length, m
  jibSheet: number; // working (leeward) jib sheet length, m
  hike: number; // 0..1, crew to windward
}

export interface BoatEnv {
  /** Water surface height at world (x,z) and the water particle velocity there. */
  water(x: number, z: number, vel: number[]): number;
  /** Wind vector (x, z components) at world (x, z), height y above the sea surface. */
  wind(x: number, y: number, z: number, out: { x: number; z: number }): void;
  terrain(x: number, z: number): number;
  /** Peak wavenumber, for orbital velocity decay with depth. */
  peakK: number;
}

// --- rig geometry (boat frame) ---
export const RIG = {
  mastX: 0.9,
  mastBase: 0.85,
  mastTop: 10.0,
  gooseneckY: 1.55,
  boomLen: 3.1,
  travelerX: -2.15,
  travelerY: 0.55,
  stemhead: [3.65, 0.88, 0] as number[],
  forestayTop: [0.9, 8.9, 0] as number[],
  fairleadX: 0.6,
  fairleadY: 0.85,
  fairleadZ: 0.85,
};

export const MAIN_DESIGN: SailDesign = {
  name: 'main',
  rows: 7,
  cols: 5,
  luffBottom: [RIG.mastX - 0.05, 1.62, 0],
  luffTop: [RIG.mastX - 0.05, 9.7, 0],
  clew: [RIG.mastX - 0.05 - 3.0, 1.62, 0],
  headWidth: 0.3,
  depth: 0.1,
  draftPos: 0.45,
  density: 0.28,
  roach: 0.35,
  battens: [1, 2, 3, 4, 5, 6],
};

function forestayPoint(s: number): number[] {
  const a = RIG.stemhead, b = RIG.forestayTop;
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const t = s / L;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 0];
}
const JIB_TACK = forestayPoint(0.18);
const JIB_HEAD = forestayPoint(7.95);

export const JIB_DESIGN: SailDesign = {
  name: 'jib',
  rows: 7,
  cols: 4,
  luffBottom: JIB_TACK as [number, number, number],
  luffTop: JIB_HEAD as [number, number, number],
  clew: [1.05, 1.12, 0],
  headWidth: 0.08,
  depth: 0.12,
  draftPos: 0.4,
  density: 0.25,
};

export const KEEL: FoilSpec = {
  area: 0.56,
  span: 1.0,
  arEff: 3.0,
  cd0: 0.009,
  stall: 13 * DEG,
  cn90: 1.2,
  root: [0.05, -0.28, 0],
  tip: [-0.18, -1.25, 0],
  cp: [0.0, -0.78, 0],
  oswald: 0.9,
};

export const RUDDER: FoilSpec = {
  area: 0.26,
  span: 0.85,
  arEff: 4.0,
  cd0: 0.01,
  stall: 14 * DEG,
  cn90: 1.2,
  root: [-3.25, -0.08, 0],
  tip: [-3.3, -0.93, 0],
  cp: [-3.27, -0.5, 0],
  oswald: 0.9,
};

const KEEL_VOLUME = 0.075; // fin + lead bulb, m^3
const KEEL_VOLUME_POS = [-0.2, -1.0, 0];
const BULB_POS = [-0.42, -1.33, 0];

interface PointMass {
  m: number;
  p: number[];
  I?: number[]; // own principal inertia (diag) about its center
}

export class Boat {
  readonly geo: HullGeometry;
  readonly hydro: HullHydro;
  readonly main: Cloth;
  readonly jib: Cloth;
  readonly vlm: VortexLattice;

  // rigid body state (world)
  cg = new THREE.Vector3();
  quat = new THREE.Quaternion();
  vel = new THREE.Vector3();
  angVel = new THREE.Vector3();

  // mass properties (boat frame)
  private baseMass = 0;
  private baseCg = new THREE.Vector3();
  private baseI = new THREE.Matrix3();
  mass = 0;
  cgLocal = new THREE.Vector3();
  inertia = new THREE.Matrix3();
  private addedLin = new THREE.Vector3();
  private addedRot = new THREE.Vector3();
  readonly crewMass = 85;
  crewPos = new THREE.Vector3(-2.55, 0.78, 0);

  // rig state
  rudder = 0; // rad, + = trailing edge to starboard (bow turns to starboard)
  boom = 0.2; // rad, + = boom to starboard
  boomVel = 0;
  readonly boomInertia = 38;
  readonly boomMass = 10;
  jibSheetPort = 4;
  jibSheetStbd = 4;
  jibSide = 1; // +1 clew to starboard

  controls: BoatControls = { steer: 0, mainSheet: 2.2, jibSheet: 1.0, hike: 0 };

  // diagnostics
  hydroOut: HydroResult = { fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0, wettedArea: 0, volume: 0, waterplaneMinX: 0, waterplaneMaxX: 0 };
  keelOut: FoilOut = { f: [0, 0, 0], alpha: 0, speed: 0, cl: 0 };
  rudderOut: FoilOut = { f: [0, 0, 0], alpha: 0, speed: 0, cl: 0 };
  sailForce = new THREE.Vector3(); // world
  sailForceBoat = new THREE.Vector3();
  apparentWind = new THREE.Vector3(); // world, at 6 m height
  trueWind = new THREE.Vector3();
  boomImpulse = 0; // last gybe slam (N m s)
  grounded = 0;
  private aeroClock = 0;
  aeroDt = 1 / 30;
  private lastAccel = new THREE.Vector3();
  private lastAngAcc = new THREE.Vector3();

  // scratch
  private wv: Float64Array;
  private vv: Float64Array;
  private R = new THREE.Matrix3();
  private Rt = new THREE.Matrix3();
  private tmpV = [0, 0, 0];
  private windTmp = { x: 0, z: 0 };
  waterAtBoat = 0;
  noAero = false; // testing
  extForce: { f: number[]; p: number[] } | null = null; // testing: boat-frame force at boat-frame point
  noRig = false; // testing: skip cloth

  constructor() {
    this.geo = buildHull();
    this.hydro = new HullHydro(this.geo);
    const nv = this.geo.verts.length / 3;
    this.wv = new Float64Array(nv * 3);
    this.vv = new Float64Array(nv * 3);
    this.main = new Cloth(MAIN_DESIGN, 1);
    this.jib = new Cloth(JIB_DESIGN, 1);
    this.vlm = new VortexLattice([this.main, this.jib]);
    this.buildMass();
    this.updateMassProps();
    this.setupPins();
  }

  // ------------------------------------------------------------------ mass
  private buildMass() {
    const items: PointMass[] = [];
    const v = this.geo.verts, t = this.geo.tris;
    let shellA = 0, deckA = 0;
    const areas: number[] = [];
    for (let i = 0; i < t.length; i += 3) {
      const a = t[i] * 3, b = t[i + 1] * 3, c = t[i + 2] * 3;
      const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
      const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
      const A = 0.5 * Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx);
      areas.push(A);
      if (this.geo.triKind[i / 3] === 2) deckA += A;
      else shellA += A;
    }
    const shellMass = 330, deckMass = 140;
    for (let i = 0; i < t.length; i += 3) {
      const a = t[i] * 3, b = t[i + 1] * 3, c = t[i + 2] * 3;
      const k = this.geo.triKind[i / 3];
      const m = k === 2 ? (deckMass * areas[i / 3]) / deckA : (shellMass * areas[i / 3]) / shellA;
      items.push({ m, p: [(v[a] + v[b] + v[c]) / 3, (v[a + 1] + v[b + 1] + v[c + 1]) / 3, (v[a + 2] + v[b + 2] + v[c + 2]) / 3] });
    }
    const mastLen = RIG.mastTop - RIG.mastBase;
    items.push({ m: 70, p: [-0.05, -0.75, 0] }); // keel fin
    items.push({ m: 520, p: BULB_POS, I: [0.6, 15, 15] }); // lead bulb
    items.push({ m: 12, p: [-3.27, -0.5, 0] }); // rudder
    items.push({ m: 28, p: [RIG.mastX, RIG.mastBase + mastLen / 2, 0], I: [(28 * mastLen * mastLen) / 12, 0.05, (28 * mastLen * mastLen) / 12] });
    items.push({ m: 10, p: [RIG.mastX - RIG.boomLen / 2, RIG.gooseneckY, 0] }); // boom
    items.push({ m: 25, p: [RIG.mastX - 0.6, 4.5, 0] }); // sails, rigging
    items.push({ m: 130, p: [-0.7, 0.1, 0] }); // interior, engine, stores
    let m = 0;
    const c = new THREE.Vector3();
    for (const it of items) {
      m += it.m;
      c.x += it.m * it.p[0];
      c.y += it.m * it.p[1];
      c.z += it.m * it.p[2];
    }
    c.divideScalar(m);
    const I = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const it of items) {
      const dx = it.p[0] - c.x, dy = it.p[1] - c.y, dz = it.p[2] - c.z;
      const r2 = dx * dx + dy * dy + dz * dz;
      I[0] += it.m * (r2 - dx * dx);
      I[4] += it.m * (r2 - dy * dy);
      I[8] += it.m * (r2 - dz * dz);
      I[1] -= it.m * dx * dy;
      I[2] -= it.m * dx * dz;
      I[5] -= it.m * dy * dz;
      if (it.I) {
        I[0] += it.I[0];
        I[4] += it.I[1];
        I[8] += it.I[2];
      }
    }
    I[3] = I[1];
    I[6] = I[2];
    I[7] = I[5];
    this.baseMass = m;
    this.baseCg.copy(c);
    this.baseI.fromArray(I);
  }

  updateMassProps() {
    const m0 = this.baseMass, mc = this.crewMass;
    const m = m0 + mc;
    const cg = this.baseCg.clone().multiplyScalar(m0).addScaledVector(this.crewPos, mc).divideScalar(m);
    const I = this.baseI.clone();
    const add = (mass: number, p: THREE.Vector3) => {
      const d = p.clone().sub(cg);
      const r2 = d.lengthSq();
      const e = I.elements;
      e[0] += mass * (r2 - d.x * d.x);
      e[4] += mass * (r2 - d.y * d.y);
      e[8] += mass * (r2 - d.z * d.z);
      e[1] -= mass * d.x * d.y;
      e[3] -= mass * d.x * d.y;
      e[2] -= mass * d.x * d.z;
      e[6] -= mass * d.x * d.z;
      e[5] -= mass * d.y * d.z;
      e[7] -= mass * d.y * d.z;
    };
    add(m0, this.baseCg);
    add(mc, this.crewPos);
    // The state is the world CG, which internal crew motion does not move: changing
    // cgLocal shifts the hull around it instead (origin = cg - R * cgLocal).
    this.mass = m;
    this.cgLocal.copy(cg);
    this.inertia.copy(I);
    // hydrodynamic added mass (boat frame axes): surge, heave, sway / roll, yaw, pitch
    this.addedLin.set(0.05 * m, 0.8 * m, 0.6 * m);
    this.addedRot.set(0.25 * I.elements[0], 0.5 * I.elements[4], 0.8 * I.elements[8]);
  }

  /** World position of the boat-frame origin. */
  origin(out = new THREE.Vector3()) {
    return out.copy(this.cgLocal).applyQuaternion(this.quat).multiplyScalar(-1).add(this.cg);
  }

  /** Place the boat at rest, floating, heading given (radians; atan2(z,x) of the bow). */
  place(x: number, z: number, heading: number, waterY = 0) {
    this.quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -heading);
    const o = new THREE.Vector3(x, waterY - 0.0, z);
    this.cg.copy(this.cgLocal).applyQuaternion(this.quat).add(o);
    this.vel.set(0, 0, 0);
    this.angVel.set(0, 0, 0);
  }

  // ------------------------------------------------------------------ rig
  private setupPins() {
    for (const s of [this.main, this.jib]) {
      for (let r = 0; r <= s.R; r++) s.pinned[s.idx(r, 0)] = 1;
    }
    for (let c = 0; c <= this.main.C; c++) this.main.pinned[this.main.idx(0, c)] = 1;
    this.updatePins();
    for (const s of [this.main, this.jib])
      for (let i = 0; i < s.nv; i++)
        if (s.pinned[i]) {
          s.pos[i * 3] = s.pinPos[i * 3];
          s.pos[i * 3 + 1] = s.pinPos[i * 3 + 1];
          s.pos[i * 3 + 2] = s.pinPos[i * 3 + 2];
        }
  }

  private updatePins() {
    const m = this.main, d = MAIN_DESIGN;
    for (let r = 0; r <= m.R; r++) {
      const u = r / m.R, i = m.idx(r, 0) * 3;
      m.pinPos[i] = d.luffBottom[0];
      m.pinPos[i + 1] = d.luffBottom[1] + (d.luffTop[1] - d.luffBottom[1]) * u;
      m.pinPos[i + 2] = 0;
    }
    const footLen = d.luffBottom[0] - d.clew[0];
    const cb = Math.cos(this.boom), sb = Math.sin(this.boom);
    for (let c = 1; c <= m.C; c++) {
      const L = (c / m.C) * footLen, i = m.idx(0, c) * 3;
      m.pinPos[i] = d.luffBottom[0] - L * cb;
      m.pinPos[i + 1] = d.luffBottom[1];
      m.pinPos[i + 2] = L * sb;
    }
    const j = this.jib, jd = JIB_DESIGN;
    for (let r = 0; r <= j.R; r++) {
      const u = r / j.R, i = j.idx(r, 0) * 3;
      j.pinPos[i] = jd.luffBottom[0] + (jd.luffTop[0] - jd.luffBottom[0]) * u;
      j.pinPos[i + 1] = jd.luffBottom[1] + (jd.luffTop[1] - jd.luffBottom[1]) * u;
      j.pinPos[i + 2] = 0;
    }
  }

  /** Max boom angle the mainsheet allows. */
  boomLimit(sheet: number) {
    const a = RIG.mastX - RIG.travelerX, Lb = RIG.boomLen, h = RIG.gooseneckY - RIG.travelerY;
    const c = (a * a + Lb * Lb + h * h - sheet * sheet) / (2 * a * Lb);
    if (c >= 1) return 0;
    if (c <= -1) return Math.PI;
    return Math.min(Math.acos(c), 85 * DEG);
  }

  /** Shortest mainsheet (boom on the centerline). */
  static mainSheetMin() {
    const a = RIG.mastX - RIG.travelerX, Lb = RIG.boomLen, h = RIG.gooseneckY - RIG.travelerY;
    return Math.sqrt((a - Lb) * (a - Lb) + h * h);
  }

  private jibClewConstraint = (cl: Cloth) => {
    const i = cl.idx(0, cl.C) * 3;
    const P = cl.pos;
    for (const side of [-1, 1]) {
      const L = side > 0 ? this.jibSheetStbd : this.jibSheetPort;
      const fx = RIG.fairleadX, fy = RIG.fairleadY, fz = side * RIG.fairleadZ;
      const dx = P[i] - fx, dy = P[i + 1] - fy, dz = P[i + 2] - fz;
      const d = Math.hypot(dx, dy, dz);
      if (d > L) {
        const s = L / d;
        P[i] = fx + dx * s;
        P[i + 1] = fy + dy * s;
        P[i + 2] = fz + dz * s;
      }
    }
  };

  // ------------------------------------------------------------------ simulation
  private syncRotation() {
    const m4 = new THREE.Matrix4().makeRotationFromQuaternion(this.quat);
    this.R.setFromMatrix4(m4);
    this.Rt.copy(this.R).transpose();
  }

  /** World point from boat frame. */
  toWorld(p: number[] | THREE.Vector3, out = new THREE.Vector3()) {
    const v = p instanceof THREE.Vector3 ? out.copy(p) : out.set(p[0], p[1], p[2]);
    return v.sub(this.cgLocal).applyMatrix3(this.R).add(this.cg);
  }

  private pointVel(world: THREE.Vector3, out = new THREE.Vector3()) {
    const r = world.clone().sub(this.cg);
    return out.copy(this.angVel).cross(r).add(this.vel);
  }

  step(dt: number, env: BoatEnv, substeps = 4) {
    const h = dt / substeps;
    for (let s = 0; s < substeps; s++) this.substep(h, env);
  }

  private substep(h: number, env: BoatEnv) {
    this.syncRotation();
    const c = this.controls;
    // crew movement toward windward
    const windward = this.boom > 0 ? -1 : 1;
    // the helmsman sits on the windward cockpit bench, and out on the rail when hiking
    const zt = (0.8 + 0.35 * c.hike) * windward;
    const dz = zt - this.crewPos.z;
    if (Math.abs(dz) > 1e-4) {
      this.crewPos.z += Math.sign(dz) * Math.min(Math.abs(dz), 1.2 * h);
      this.updateMassProps();
      this.syncRotation();
    }
    // rudder
    const target = Math.max(-1, Math.min(1, c.steer)) * 32 * DEG;
    const dr = target - this.rudder;
    this.rudder += Math.sign(dr) * Math.min(Math.abs(dr), 70 * DEG * h);
    // jib sheets: the crew works the leeward sheet and lets the windward one fly.
    // Leeward is decided by the apparent wind; they switch sheets once the bow has passed
    // through the wind (a tack) or the stern has (a gybe).
    {
      const awB = this.apparentWind.clone().applyMatrix3(this.Rt); // direction the air moves
      const awa = Math.atan2(-awB.z, -awB.x); // + = wind coming from starboard
      if (this.apparentWind.lengthSq() > 0.04) {
        const from = Math.sign(awa) || 1;
        // hysteresis: only switch when clearly past head-to-wind or dead downwind
        if (-from !== this.jibSide && Math.abs(awa) > 12 * DEG && Math.abs(awa) < 168 * DEG) this.jibSide = -from;
      }
    }
    const side = this.jibSide;
    const winch = 0.6 * h;
    const tgtS = side > 0 ? c.jibSheet : 4.2, tgtP = side < 0 ? c.jibSheet : 4.2;
    this.jibSheetStbd += Math.max(-winch, Math.min(6 * winch, tgtS - this.jibSheetStbd));
    this.jibSheetPort += Math.max(-winch, Math.min(6 * winch, tgtP - this.jibSheetPort));

    const F = new THREE.Vector3(), T = new THREE.Vector3();
    const addForce = (f: THREE.Vector3, at: THREE.Vector3) => {
      F.add(f);
      T.add(at.clone().sub(this.cg).cross(f));
    };

    // ---- gravity
    F.y -= this.mass * G;

    // ---- hull
    const geoV = this.geo.verts, nv = geoV.length / 3;
    const R = this.R.elements;
    const cgL = this.cgLocal;
    const w = this.angVel, v0 = this.vel;
    for (let i = 0; i < nv; i++) {
      const lx = geoV[i * 3] - cgL.x, ly = geoV[i * 3 + 1] - cgL.y, lz = geoV[i * 3 + 2] - cgL.z;
      const rx = R[0] * lx + R[3] * ly + R[6] * lz, ry = R[1] * lx + R[4] * ly + R[7] * lz, rz = R[2] * lx + R[5] * ly + R[8] * lz;
      this.wv[i * 3] = this.cg.x + rx;
      this.wv[i * 3 + 1] = this.cg.y + ry;
      this.wv[i * 3 + 2] = this.cg.z + rz;
      this.vv[i * 3] = v0.x + w.y * rz - w.z * ry;
      this.vv[i * 3 + 1] = v0.y + w.z * rx - w.x * rz;
      this.vv[i * 3 + 2] = v0.z + w.x * ry - w.y * rx;
    }
    const fwd = new THREE.Vector3(1, 0, 0).applyMatrix3(this.R);
    const speed = this.vel.dot(fwd);
    this.hydro.compute(this.wv, this.vv, env.water, [this.cg.x, this.cg.y, this.cg.z], [fwd.x, fwd.y, fwd.z], speed, this.hydroOut);
    const ho = this.hydroOut;
    F.x += ho.fx;
    F.y += ho.fy;
    F.z += ho.fz;
    T.x += ho.tx;
    T.y += ho.ty;
    T.z += ho.tz;

    // ---- keel ballast buoyancy and foils
    const kv = this.toWorld(KEEL_VOLUME_POS);
    const wl = [0, 0, 0];
    const hk = env.water(kv.x, kv.z, wl);
    this.waterAtBoat = hk;
    const keelSub = Math.max(0, Math.min(1, (hk - kv.y) / 0.5 + 0.5));
    addForce(new THREE.Vector3(0, RHO_W * G * KEEL_VOLUME * keelSub, 0), kv);
    this.applyFoil(KEEL, 0, env, addForce, this.keelOut);
    this.applyFoil(RUDDER, this.rudder, env, addForce, this.rudderOut);
    // bulb drag
    {
      const bp = this.toWorld(BULB_POS);
      const bv = this.pointVel(bp);
      const sp = bv.length();
      if (sp > 1e-3) addForce(bv.clone().multiplyScalar(-0.5 * RHO_W * 0.15 * 0.05 * sp), bp);
    }

    // ---- air: sails (vortex lattice at aeroDt), mast and hull windage
    this.aeroClock -= h;
    if (this.aeroClock <= 0) {
      this.aeroClock += this.aeroDt;
      if (!this.noAero) this.solveAero(env);
    }
    const sf = new THREE.Vector3();
    const tmpP = new THREE.Vector3();
    for (const cl of [this.main, this.jib]) {
      for (let i = 0; i < cl.nv; i++) {
        const fb = new THREE.Vector3(cl.force[i * 3], cl.force[i * 3 + 1], cl.force[i * 3 + 2]).applyMatrix3(this.R);
        this.toWorld([cl.pos[i * 3], cl.pos[i * 3 + 1], cl.pos[i * 3 + 2]], tmpP);
        addForce(fb, tmpP);
        sf.add(fb);
      }
    }
    this.sailForce.copy(sf);
    this.sailForceBoat.copy(sf).applyMatrix3(this.Rt);
    this.windage(env, addForce);
    // boom angular momentum exchange
    const mastAxis = new THREE.Vector3(0, 1, 0).applyMatrix3(this.R);
    T.addScaledVector(mastAxis, -this.boomAccel * this.boomInertia);

    if (this.extForce) addForce(new THREE.Vector3(...this.extForce.f).applyMatrix3(this.R), this.toWorld(this.extForce.p));
    // ---- grounding
    this.grounding(env, addForce);

    // ---- integrate (semi-implicit Euler, boat-frame added mass)
    const Fb = F.clone().applyMatrix3(this.Rt);
    const ab = new THREE.Vector3(Fb.x / (this.mass + this.addedLin.x), Fb.y / (this.mass + this.addedLin.y), Fb.z / (this.mass + this.addedLin.z));
    const acc = ab.applyMatrix3(this.R);
    this.lastAccel.copy(acc);
    this.vel.addScaledVector(acc, h);
    this.cg.addScaledVector(this.vel, h);

    const wb = this.angVel.clone().applyMatrix3(this.Rt);
    const Tb = T.clone().applyMatrix3(this.Rt);
    const Iw = wb.clone().applyMatrix3(this.inertia);
    const gyro = wb.clone().cross(Iw);
    const rhs = Tb.sub(gyro);
    const Ie = this.inertia.clone();
    Ie.elements[0] += this.addedRot.x;
    Ie.elements[4] += this.addedRot.y;
    Ie.elements[8] += this.addedRot.z;
    const alpha = rhs.applyMatrix3(Ie.invert());
    this.lastAngAcc.copy(alpha);
    wb.addScaledVector(alpha, h);
    this.angVel.copy(wb.applyMatrix3(this.R));
    const om = this.angVel.length();
    if (om > 1e-9) {
      const dq = new THREE.Quaternion().setFromAxisAngle(this.angVel.clone().divideScalar(om), om * h);
      this.quat.premultiply(dq).normalize();
    }

    // ---- rig dynamics (boom + cloth) in the boat frame
    if (!this.noRig) this.stepRig(h);
  }

  private boomAccel = 0;

  private applyFoil(spec: FoilSpec, angle: number, env: BoatEnv, addForce: (f: THREE.Vector3, at: THREE.Vector3) => void, out: FoilOut) {
    const cpW = this.toWorld(spec.cp);
    const rootW = this.toWorld(spec.root), tipW = this.toWorld(spec.tip);
    const wvel = [0, 0, 0];
    const hw = env.water(cpW.x, cpW.z, wvel);
    // submerged fraction of the span
    const yr = rootW.y - hw, yt = tipW.y - hw;
    let wet = 1;
    if (yr > 0 && yt > 0) wet = 0;
    else if (yr > 0) wet = -yt / (yr - yt);
    else if (yt > 0) wet = -yr / (yt - yr);
    const depth = Math.max(0, hw - cpW.y);
    const decay = Math.exp(-env.peakK * depth);
    const pv = this.pointVel(cpW);
    const flowW = new THREE.Vector3(wvel[0] * decay - pv.x, wvel[1] * decay - pv.y, wvel[2] * decay - pv.z);
    const flowB = flowW.applyMatrix3(this.Rt);
    const span = new THREE.Vector3(spec.tip[0] - spec.root[0], spec.tip[1] - spec.root[1], spec.tip[2] - spec.root[2]).normalize();
    const chord = [-Math.cos(angle), 0, Math.sin(angle)];
    foilForce(spec, [flowB.x, flowB.y, flowB.z], chord, [span.x, span.y, span.z], wet, out);
    const f = new THREE.Vector3(out.f[0], out.f[1], out.f[2]).applyMatrix3(this.R);
    addForce(f, cpW);
  }

  private windage(env: BoatEnv, addForce: (f: THREE.Vector3, at: THREE.Vector3) => void) {
    const wnd = this.windTmp;
    const water = this.waterAtBoat;
    // mast: cylinder, sampled at three heights
    for (const frac of [0.2, 0.5, 0.8]) {
      const y = RIG.mastBase + (RIG.mastTop - RIG.mastBase) * frac;
      const p = this.toWorld([RIG.mastX, y, 0]);
      env.wind(p.x, Math.max(0.5, p.y - water), p.z, wnd);
      const rel = new THREE.Vector3(wnd.x, 0, wnd.z).sub(this.pointVel(p));
      const sp = rel.length();
      const A = ((RIG.mastTop - RIG.mastBase) / 3) * 0.11;
      addForce(rel.multiplyScalar(0.5 * RHO_A * 1.1 * A * sp), p);
    }
    // hull topsides, deck gear and crew: a bluff body, projected area depends on direction
    const p = this.toWorld([-0.3, 0.75, 0]);
    env.wind(p.x, Math.max(0.5, p.y - water), p.z, wnd);
    const rel = new THREE.Vector3(wnd.x, 0, wnd.z).sub(this.pointVel(p));
    const sp = rel.length();
    if (sp > 1e-3) {
      const relB = rel.clone().applyMatrix3(this.Rt);
      const cx = Math.abs(relB.x) / sp, cz = Math.abs(relB.z) / sp;
      const A = 1.9 * cx + 4.6 * cz;
      addForce(rel.multiplyScalar(0.5 * RHO_A * 0.9 * A * sp), p);
    }
    // true and apparent wind at 6 m (for instruments)
    const top = this.toWorld([RIG.mastX, 6, 0]);
    env.wind(top.x, 6, top.z, wnd);
    this.trueWind.set(wnd.x, 0, wnd.z);
    this.apparentWind.set(wnd.x - this.vel.x, 0, wnd.z - this.vel.z);
  }

  private grounding(env: BoatEnv, addForce: (f: THREE.Vector3, at: THREE.Vector3) => void) {
    this.grounded = 0;
    const pts = [BULB_POS, [0.2, -1.3, 0], [-0.6, -1.35, 0], RUDDER.tip, [HULL.xBow - 0.1, 0.4, 0], [0, -0.3, 0], [-3.4, 0, 0.9], [-3.4, 0, -0.9], [0, 0, 1.2], [0, 0, -1.2]];
    for (const pb of pts) {
      const p = this.toWorld(pb);
      const tH = env.terrain(p.x, p.z);
      const pen = tH - p.y;
      if (pen > 0) {
        this.grounded++;
        const pv = this.pointVel(p);
        const k = 4e5, cdamp = 3e4;
        const fn = Math.max(0, k * pen - cdamp * pv.y);
        const f = new THREE.Vector3(0, fn, 0);
        const hv = new THREE.Vector3(pv.x, 0, pv.z);
        const hs = hv.length();
        if (hs > 1e-3) f.addScaledVector(hv, (-0.6 * fn) / Math.max(hs, 0.2));
        addForce(f, p);
      }
    }
  }

  /** Vortex lattice solve with the current apparent wind field over the sails. */
  private solveAero(env: BoatEnv) {
    const R = this.R.elements, Rt = this.Rt.elements;
    const cgL = this.cgLocal, cg = this.cg, w = this.angVel, v0 = this.vel;
    const water = this.waterAtBoat;
    const wnd = this.windTmp;
    const onset = (px: number, py: number, pz: number, out: number[]) => {
      const lx = px - cgL.x, ly = py - cgL.y, lz = pz - cgL.z;
      const rx = R[0] * lx + R[3] * ly + R[6] * lz, ry = R[1] * lx + R[4] * ly + R[7] * lz, rz = R[2] * lx + R[5] * ly + R[8] * lz;
      const wx = cg.x + rx, wy = cg.y + ry, wz = cg.z + rz;
      env.wind(wx, Math.max(0.3, wy - water), wz, wnd);
      // air relative to the moving boat point
      const ax = wnd.x - (v0.x + w.y * rz - w.z * ry);
      const ay = 0 - (v0.y + w.z * rx - w.x * rz);
      const az = wnd.z - (v0.z + w.x * ry - w.y * rx);
      out[0] = Rt[0] * ax + Rt[3] * ay + Rt[6] * az;
      out[1] = Rt[1] * ax + Rt[4] * ay + Rt[7] * az;
      out[2] = Rt[2] * ax + Rt[5] * ay + Rt[8] * az;
    };
    // sea surface mirror plane in the boat frame
    const nb = new THREE.Vector3(0, 1, 0).applyMatrix3(this.Rt);
    const ptW = new THREE.Vector3(cg.x, water, cg.z);
    const ptB = ptW.sub(cg).applyMatrix3(this.Rt).add(cgL);
    const plane: MirrorPlane = { n: [nb.x, nb.y, nb.z], d: nb.dot(ptB) };
    this.vlm.solve(onset, plane);
  }

  private stepRig(h: number) {
    const gB = new THREE.Vector3(0, -G, 0).applyMatrix3(this.Rt);
    // pseudo-forces of the accelerating boat frame (felt by cloth and boom)
    const aB = this.lastAccel.clone().applyMatrix3(this.Rt);
    const wB = this.angVel.clone().applyMatrix3(this.Rt);
    const alB = this.lastAngAcc.clone();
    // --- boom: torque about the mast axis from the mainsail and gravity
    const m = this.main;
    let M = 0;
    const ax = MAIN_DESIGN.luffBottom[0];
    for (let i = 0; i < m.nv; i++) {
      const rx = m.pos[i * 3] - ax, rz = m.pos[i * 3 + 2];
      M += rz * m.force[i * 3] - rx * m.force[i * 3 + 2];
    }
    const half = RIG.boomLen / 2;
    const bx = -half * Math.cos(this.boom), bz = half * Math.sin(this.boom);
    const gEff = gB.clone().sub(aB);
    M += (bz * gEff.x - bx * gEff.z) * (this.boomMass + 0.5 * this.main.mass);
    M -= alB.y * this.boomInertia;
    M -= 25 * this.boomVel; // gooseneck friction, air
    const prevVel = this.boomVel;
    this.boomVel += (M / this.boomInertia) * h;
    this.boom += this.boomVel * h;
    const lim = this.boomLimit(this.controls.mainSheet);
    this.boomImpulse *= 0.9;
    if (Math.abs(this.boom) > lim) {
      this.boom = Math.sign(this.boom) * lim;
      if (this.boomVel * this.boom > 0) {
        // sheet comes taut: the boom's angular momentum goes into the boat
        this.boomImpulse = Math.max(this.boomImpulse, Math.abs(this.boomVel) * this.boomInertia);
        this.boomVel = -0.1 * this.boomVel;
      }
    }
    this.boomAccel = (this.boomVel - prevVel) / h;
    this.updatePins();
    // --- cloth
    for (const cl of [this.main, this.jib]) {
      // pseudo-force folded into the effective gravity per vertex (translation part)
      const g = [gB.x - aB.x, gB.y - aB.y, gB.z - aB.z];
      cl.substep(h, g, cl === this.jib ? this.jibClewConstraint : undefined);
    }
    void wB;
  }

  // ------------------------------------------------------------------ helpers
  get heading() {
    const f = new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat);
    return Math.atan2(f.z, f.x);
  }
  get heel() {
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.quat);
    const right = new THREE.Vector3(0, 0, 1).applyQuaternion(this.quat);
    return Math.asin(Math.max(-1, Math.min(1, -right.y))) * Math.sign(up.y || 1);
  }
  get pitch() {
    const f = new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat);
    return Math.asin(Math.max(-1, Math.min(1, f.y)));
  }
  get speedThroughWater() {
    const f = new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat);
    return this.vel.dot(f);
  }
}

export { halfBreadthAt, bottomY, sheerHeight };
