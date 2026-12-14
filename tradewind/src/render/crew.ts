// The helmsman: a low-poly sailor in a white tank top and red shorts, white headband and
// wraparound sunglasses, seated on the windward side with the tiller in her aft hand. Her
// hair is a handful of strands blown by the apparent wind.

import * as THREE from 'three';
import { lambert, metal } from './environment';

const SKIN = new THREE.Color(0xb9764c), SKIN_D = new THREE.Color(0x9c603c), TOP = new THREE.Color(0xf4f1ea), SHORTS = new THREE.Color(0xd8413a), HAIR = 0x2a1a12;

interface Ring {
  y: number;
  rx: number; // half-width (left-right)
  rz: number; // half-depth (front-back)
  x?: number; // fore-aft offset
  color: THREE.Color;
}

/** A faceted solid lofted through elliptical rings along +y; colours per band. */
function loft(rings: Ring[], sides = 8, axis: 'y' | 'x' = 'y') {
  const pos: number[] = [], col: number[] = [];
  const ringPts = rings.map((r) => {
    const pts: number[][] = [];
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2 + Math.PI / sides;
      pts.push([(r.x ?? 0) + Math.cos(a) * r.rz, r.y, Math.sin(a) * r.rx]);
    }
    return pts;
  });
  const push = (p: number[], c: THREE.Color) => {
    if (axis === 'x') pos.push(p[1], -p[0], p[2]);
    else pos.push(p[0], p[1], p[2]);
    col.push(c.r, c.g, c.b);
  };
  for (let i = 0; i < rings.length - 1; i++) {
    const A = ringPts[i], B = ringPts[i + 1], c = rings[i + 1].color;
    for (let k = 0; k < sides; k++) {
      const k1 = (k + 1) % sides;
      for (const p of [A[k], B[k], B[k1], A[k], B[k1], A[k1]]) push(p, c);
    }
  }
  // caps
  for (const [R, flip] of [[ringPts[0], true], [ringPts[ringPts.length - 1], false]] as [number[][], boolean][]) {
    const c = flip ? rings[0].color : rings[rings.length - 1].color;
    const cx = R.reduce((s, p) => s + p[0], 0) / sides, cy = R[0][1];
    for (let k = 0; k < sides; k++) {
      const k1 = (k + 1) % sides;
      const tri = flip ? [[cx, cy, 0], R[k1], R[k]] : [[cx, cy, 0], R[k], R[k1]];
      for (const p of tri) push(p, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

/** A limb from the joint along -y: tapered, faceted. */
function limb(len: number, r0: number, r1: number, c0: THREE.Color, c1 = c0, split = 0.5) {
  return loft(
    [
      { y: 0, rx: r0, rz: r0, color: c0 },
      { y: -len * split, rx: (r0 + r1) / 2, rz: (r0 + r1) / 2, color: c0 },
      { y: -len, rx: r1, rz: r1, color: c1 },
    ],
    6,
  );
}

export class Crew {
  readonly root = new THREE.Group(); // at the hips; local +x = forward
  private torso = new THREE.Group();
  private head = new THREE.Group();
  private upperArm = new THREE.Group();
  private foreArm = new THREE.Group();
  private hairGeo: THREE.BufferGeometry;
  private strands: { base: THREE.Vector3; pts: THREE.Vector3[]; prev: THREE.Vector3[] }[] = [];
  private readonly seg = 0.07;
  private readonly nodes = 6;

  constructor() {
    const body = lambert({ vertexColors: true });
    const hair = lambert({ color: HAIR, side: THREE.DoubleSide });
    // hips and thighs (seated, thighs forward), shins down, feet
    this.root.add(new THREE.Mesh(loft([
      { y: -0.08, rx: 0.15, rz: 0.11, color: SHORTS },
      { y: 0.0, rx: 0.17, rz: 0.12, color: SHORTS },
      { y: 0.08, rx: 0.15, rz: 0.1, color: SHORTS },
    ], 8), body));
    for (const s of [-1, 1]) {
      const thigh = new THREE.Mesh(loft([
        { y: 0, rx: 0.08, rz: 0.085, color: SHORTS },
        { y: 0.2, rx: 0.07, rz: 0.075, color: SHORTS },
        { y: 0.24, rx: 0.065, rz: 0.065, color: SKIN },
        { y: 0.42, rx: 0.055, rz: 0.055, color: SKIN },
      ], 6, 'x'), body);
      thigh.position.set(0.0, -0.02, s * 0.085);
      thigh.rotation.z = -Math.PI; // loft 'x' runs along -x; turn it to point forward
      thigh.rotation.z = 0;
      const shin = new THREE.Mesh(limb(0.42, 0.05, 0.04, SKIN, SKIN_D), body);
      shin.position.set(0.42, -0.02, s * 0.085);
      shin.rotation.z = 0.2;
      const foot = new THREE.Mesh(loft([
        { y: 0, rx: 0.04, rz: 0.03, color: SKIN_D },
        { y: 0.16, rx: 0.045, rz: 0.025, color: SKIN_D },
      ], 5, 'x'), body);
      foot.position.set(0.48, -0.43, s * 0.09);
      this.root.add(thigh, shin, foot);
    }
    // torso: waist, chest, shoulders; tank top with bare shoulders
    this.torso.position.set(-0.02, 0.06, 0);
    this.torso.add(new THREE.Mesh(loft([
      { y: 0.0, rx: 0.15, rz: 0.1, color: TOP },
      { y: 0.14, rx: 0.13, rz: 0.09, x: 0.005, color: TOP },
      { y: 0.3, rx: 0.155, rz: 0.11, x: 0.015, color: TOP },
      { y: 0.42, rx: 0.17, rz: 0.1, x: 0.0, color: TOP },
      { y: 0.47, rx: 0.17, rz: 0.085, x: -0.01, color: SKIN },
      { y: 0.5, rx: 0.08, rz: 0.06, x: -0.01, color: SKIN },
    ], 8), body));
    const neck = new THREE.Mesh(limb(0.09, 0.045, 0.05, SKIN), body);
    neck.position.set(-0.01, 0.58, 0);
    this.torso.add(neck);
    // head: faceted skull and jaw, hair cap, headband, wraparound glasses
    this.head.position.set(0.0, 0.66, 0);
    const skull = new THREE.IcosahedronGeometry(0.105, 1);
    skull.scale(1.05, 1.18, 0.92);
    const sp = skull.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < sp.count; i++) if (sp.getY(i) < -0.02) sp.setX(i, sp.getX(i) * 0.9 + 0.006); // jaw forward, narrower
    const sc: number[] = [];
    for (let i = 0; i < sp.count; i++) sc.push(SKIN.r, SKIN.g, SKIN.b);
    skull.setAttribute('color', new THREE.Float32BufferAttribute(sc, 3));
    this.head.add(new THREE.Mesh(skull, body));
    const cap = new THREE.IcosahedronGeometry(0.115, 1);
    cap.scale(1.08, 1.12, 0.98);
    const cp = cap.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < cp.count; i++) {
      // hairline: keep the back and top, open the face
      const x = cp.getX(i), y = cp.getY(i);
      if (x > 0.04 && y < 0.05) cp.setXYZ(i, x * 0.2, Math.max(y, 0.04), cp.getZ(i) * 0.9);
      if (y < -0.07) cp.setY(i, -0.07);
    }
    cap.translate(-0.012, 0.018, 0);
    this.head.add(new THREE.Mesh(cap, hair));
    const band = new THREE.CylinderGeometry(0.118, 0.121, 0.04, 10, 1, true);
    band.translate(0, 0.06, 0);
    this.head.add(new THREE.Mesh(band, lambert({ color: 0xf4f1ea, side: THREE.DoubleSide })));
    const frame = new THREE.CylinderGeometry(0.112, 0.112, 0.05, 12, 1, true, -Math.PI * 0.42, Math.PI * 0.84);
    frame.rotateY(Math.PI / 2);
    frame.translate(0.006, 0.0, 0);
    this.head.add(new THREE.Mesh(frame, metal(0x1d7f9c, 140)));
    const rim = new THREE.CylinderGeometry(0.114, 0.114, 0.012, 12, 1, true, -Math.PI * 0.45, Math.PI * 0.9);
    rim.rotateY(Math.PI / 2);
    rim.translate(0.006, 0.028, 0);
    this.head.add(new THREE.Mesh(rim, lambert({ color: 0xf4f1ea, side: THREE.DoubleSide })));
    this.torso.add(this.head);
    // forward arm rests on the knee; the aft arm works the tiller
    const rest = new THREE.Group();
    rest.position.set(0.0, 0.43, -0.17);
    const ra = new THREE.Mesh(limb(0.28, 0.042, 0.035, SKIN), body);
    ra.rotation.z = 0.75;
    rest.add(ra);
    const rf = new THREE.Mesh(limb(0.26, 0.035, 0.03, SKIN, SKIN_D), body);
    rf.position.set(0.2, -0.19, 0);
    rf.rotation.z = 1.4;
    rest.add(rf);
    this.torso.add(rest);
    this.upperArm.position.set(0.0, 0.43, 0.17);
    this.upperArm.add(new THREE.Mesh(limb(0.29, 0.042, 0.035, SKIN), body));
    this.foreArm.position.set(0, -0.29, 0);
    this.foreArm.add(new THREE.Mesh(limb(0.27, 0.035, 0.03, SKIN, SKIN_D), body));
    const hand = new THREE.BoxGeometry(0.06, 0.08, 0.04);
    hand.translate(0, -0.3, 0);
    const hc: number[] = [];
    for (let i = 0; i < hand.getAttribute('position').count; i++) hc.push(SKIN_D.r, SKIN_D.g, SKIN_D.b);
    hand.setAttribute('color', new THREE.Float32BufferAttribute(hc, 3));
    this.foreArm.add(new THREE.Mesh(hand, body));
    this.upperArm.add(this.foreArm);
    this.torso.add(this.upperArm);
    this.root.add(this.torso);
    // hair: strands from the back of the head
    const nS = 8;
    for (let i = 0; i < nS; i++) {
      const a = (i / (nS - 1) - 0.5) * 2.0;
      const base = new THREE.Vector3(-0.1, 0.02 - 0.035 * Math.abs(a), Math.sin(a) * 0.08);
      const pts = Array.from({ length: this.nodes }, (_, k) => base.clone().add(new THREE.Vector3(-0.01 * k, -k * this.seg, 0)));
      this.strands.push({ base, pts, prev: pts.map((p) => p.clone()) });
    }
    this.hairGeo = new THREE.BufferGeometry();
    this.hairGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nS * (this.nodes - 1) * 6 * 3), 3));
    const hairMesh = new THREE.Mesh(this.hairGeo, hair);
    hairMesh.frustumCulled = false;
    this.head.add(hairMesh);
  }

  update(dt: number, crewPos: number[], side: number, hike: number, tillerGrip: THREE.Vector3, windBoat: THREE.Vector3, gravBoat: THREE.Vector3) {
    // up on the coaming, sliding out to the rail as she hikes
    const z = side * Math.max(0.8, Math.abs(crewPos[2]));
    this.root.position.set(crewPos[0], 0.95 + 0.03 * hike, z);
    this.root.rotation.set(0, side * 0.35, 0);
    this.root.updateMatrix();
    this.torso.rotation.set(side * hike * 0.7, 0, -0.08 - 0.1 * hike);
    this.torso.updateMatrix();
    // aft arm: two-bone IK toward the tiller grip, elbow bent down and outboard
    const toTorso = new THREE.Matrix4().copy(this.root.matrix).multiply(this.torso.matrix).invert();
    const T = tillerGrip.clone().applyMatrix4(toTorso).sub(this.upperArm.position);
    const L1 = 0.29, L2 = 0.3;
    const d = Math.min(L1 + L2 - 1e-3, Math.max(0.1, T.length()));
    const dir = T.clone().normalize();
    const a = Math.acos(Math.max(-1, Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d))));
    const hint = new THREE.Vector3(-0.3, -1, 0.4);
    const perp = hint.sub(dir.clone().multiplyScalar(hint.dot(dir))).normalize();
    const E = dir.clone().multiplyScalar(L1 * Math.cos(a)).addScaledVector(perp, L1 * Math.sin(a));
    const down = new THREE.Vector3(0, -1, 0);
    const qU = new THREE.Quaternion().setFromUnitVectors(down, E.clone().normalize());
    this.upperArm.quaternion.copy(qU);
    const hand = dir.clone().multiplyScalar(d);
    const local = hand.sub(E).applyQuaternion(qU.clone().invert()).normalize();
    this.foreArm.quaternion.setFromUnitVectors(down, local);
    this.simHair(dt, windBoat, gravBoat);
  }

  private simHair(dt: number, windBoat: THREE.Vector3, gravBoat: THREE.Vector3) {
    this.head.updateMatrix();
    const toHead = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().copy(this.root.matrix).multiply(this.torso.matrix).multiply(this.head.matrix)).invert();
    const w = windBoat.clone().applyMatrix3(toHead);
    const g = gravBoat.clone().applyMatrix3(toHead);
    const h = Math.min(dt, 1 / 30);
    let t = performance.now() * 0.001;
    for (const s of this.strands) {
      t += 0.7;
      s.pts[0].copy(s.base);
      for (let k = 1; k < s.pts.length; k++) {
        const p = s.pts[k], pv = s.prev[k];
        const vel = p.clone().sub(pv).divideScalar(h || 1);
        // drag toward the air, a little gusty flutter, gravity
        const flutter = new THREE.Vector3(0, Math.sin(t * 9 + k), Math.cos(t * 7.3 + k * 1.3)).multiplyScalar(0.25 * w.length());
        const acc = w.clone().add(flutter).sub(vel).multiplyScalar(2.4).add(g);
        pv.copy(p);
        p.addScaledVector(vel, h * 0.98).addScaledVector(acc, h * h);
        // keep clear of the skull
        if (p.length() < 0.12) p.setLength(0.12);
      }
      for (let it = 0; it < 3; it++)
        for (let k = 1; k < s.pts.length; k++) {
          const A = s.pts[k - 1], B = s.pts[k];
          const dd = B.clone().sub(A);
          const l = dd.length() || 1;
          B.copy(A).addScaledVector(dd, this.seg / l);
        }
    }
    const arr = (this.hairGeo.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
    let o = 0;
    for (const s of this.strands) {
      for (let k = 0; k < s.pts.length - 1; k++) {
        const A = s.pts[k], B = s.pts[k + 1];
        const wA = 0.045 * (1 - k / this.nodes), wB = 0.045 * (1 - (k + 1) / this.nodes);
        const quad = [
          [A.x, A.y, A.z - wA], [B.x, B.y, B.z - wB], [B.x, B.y, B.z + wB],
          [A.x, A.y, A.z - wA], [B.x, B.y, B.z + wB], [A.x, A.y, A.z + wA],
        ];
        for (const q of quad) {
          arr[o++] = q[0];
          arr[o++] = q[1];
          arr[o++] = q[2];
        }
      }
    }
    (this.hairGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }
}
