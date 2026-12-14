// The helmsman: a low-poly sailor in a tank top and red shorts, headband and wraparound
// sunglasses, seated on the windward side with the tiller in the aft hand. Her hair is a
// handful of strands blown by the apparent wind.

import * as THREE from 'three';
import { lambert, metal } from './environment';

const SKIN = 0xb7774f, TOP = 0xf4f1ea, SHORTS = 0xd8413a, HAIR = 0x2a1c16, BAND = 0x2c4f8a;

function box(w: number, h: number, d: number, x: number, y: number, z: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return g;
}
function limb(len: number, r0: number, r1: number) {
  // along -y from the joint
  const g = new THREE.CylinderGeometry(r1, r0, len, 5, 1);
  g.translate(0, -len / 2, 0);
  return g;
}

export class Crew {
  readonly root = new THREE.Group(); // at the hips, facing +x of the boat frame when yaw = 0
  private torso = new THREE.Group();
  private head = new THREE.Group();
  private upperArm = new THREE.Group();
  private foreArm = new THREE.Group();
  private hairGeo: THREE.BufferGeometry;
  private strands: { base: THREE.Vector3; pts: THREE.Vector3[]; prev: THREE.Vector3[] }[] = [];
  private readonly seg = 0.075;

  constructor() {
    const skin = lambert({ color: SKIN }), top = lambert({ color: TOP }), shorts = lambert({ color: SHORTS }), hair = lambert({ color: HAIR, side: THREE.DoubleSide });
    const band = lambert({ color: BAND }), frame = lambert({ color: 0xf2f2f2 });
    const lens = metal(0x1a6f8f, 120);
    // pelvis and thighs (seated: thighs forward), shins down
    this.root.add(new THREE.Mesh(box(0.22, 0.14, 0.32, 0, 0.0, 0), shorts));
    for (const s of [-1, 1]) {
      const thigh = new THREE.Mesh(box(0.42, 0.13, 0.13, 0.2, 0.0, s * 0.09), shorts);
      const thighSkin = new THREE.Mesh(box(0.16, 0.11, 0.11, 0.37, 0.0, s * 0.09), skin);
      const shin = new THREE.Mesh(limb(0.42, 0.055, 0.045), skin);
      shin.position.set(0.44, 0.0, s * 0.1);
      shin.rotation.z = 0.25;
      const foot = new THREE.Mesh(box(0.18, 0.05, 0.08, 0.36, -0.4, s * 0.1), skin);
      this.root.add(thigh, thighSkin, shin, foot);
    }
    // torso
    this.torso.position.set(0, 0.06, 0);
    this.torso.add(new THREE.Mesh(box(0.2, 0.3, 0.3, 0, 0.17, 0), top));
    this.torso.add(new THREE.Mesh(box(0.18, 0.18, 0.34, 0, 0.4, 0), top));
    this.torso.add(new THREE.Mesh(box(0.08, 0.08, 0.08, 0, 0.53, 0), skin)); // neck
    // head
    this.head.position.set(0, 0.6, 0);
    const hg = new THREE.IcosahedronGeometry(0.115, 0);
    hg.scale(1.0, 1.15, 0.9);
    this.head.add(new THREE.Mesh(hg, skin));
    const hairCap = new THREE.IcosahedronGeometry(0.122, 0);
    hairCap.scale(1.02, 1.1, 0.95);
    hairCap.translate(-0.02, 0.025, 0);
    this.head.add(new THREE.Mesh(hairCap, hair));
    const bandG = new THREE.CylinderGeometry(0.122, 0.124, 0.045, 8, 1, true);
    bandG.translate(0, 0.05, 0);
    this.head.add(new THREE.Mesh(bandG, band));
    this.head.add(new THREE.Mesh(box(0.03, 0.045, 0.22, 0.1, 0.0, 0), frame));
    this.head.add(new THREE.Mesh(box(0.018, 0.04, 0.2, 0.115, -0.005, 0), lens));
    this.torso.add(this.head);
    // the free (forward) arm rests on the knee; the aft arm holds the tiller
    const rest = new THREE.Group();
    rest.position.set(0.02, 0.46, -0.19);
    const ra = new THREE.Mesh(limb(0.3, 0.045, 0.04), skin);
    ra.rotation.z = 0.9;
    rest.add(ra);
    this.torso.add(rest);
    this.upperArm.position.set(0.0, 0.46, 0.19);
    this.upperArm.add(new THREE.Mesh(limb(0.29, 0.045, 0.04), skin));
    this.foreArm.position.set(0, -0.29, 0);
    this.foreArm.add(new THREE.Mesh(limb(0.27, 0.04, 0.035), skin));
    this.upperArm.add(this.foreArm);
    this.torso.add(this.upperArm);
    this.root.add(this.torso);
    // hair strands from the back of the head
    const nS = 9;
    for (let i = 0; i < nS; i++) {
      const a = (i / (nS - 1) - 0.5) * 2.2;
      const base = new THREE.Vector3(-0.09, 0.03 - 0.03 * Math.abs(a), Math.sin(a) * 0.09);
      const pts = [0, 1, 2, 3, 4].map((k) => base.clone().add(new THREE.Vector3(0, -k * this.seg, 0)));
      this.strands.push({ base, pts, prev: pts.map((p) => p.clone()) });
    }
    this.hairGeo = new THREE.BufferGeometry();
    this.hairGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nS * 4 * 6 * 3), 3));
    const hairMesh = new THREE.Mesh(this.hairGeo, hair);
    hairMesh.frustumCulled = false;
    this.head.add(hairMesh);
  }

  /**
   * side: +1 seated on the starboard side; hike 0..1; tillerGrip: boat-frame point for the
   * aft hand; windHead: apparent wind at the head in boat frame (m/s); boatToRoot: inverse
   * of this.root's boat-frame transform is computed here.
   */
  update(dt: number, crewPos: number[], side: number, hike: number, tillerGrip: THREE.Vector3, windBoat: THREE.Vector3, gravBoat: THREE.Vector3) {
    const z = side * Math.max(0.55, Math.abs(crewPos[2]) * 0.95);
    this.root.position.set(crewPos[0], 0.7 + 0.05 * hike, z);
    // face forward, turned slightly inboard
    this.root.rotation.set(0, side * 0.35, 0);
    this.root.updateMatrix();
    // lean outboard when hiking (outboard = +side in boat z; root's local z ~ boat z)
    this.torso.rotation.set(side * hike * 0.7, 0, -0.08 - 0.1 * hike);
    this.torso.updateMatrixWorld(true);
    // aft arm: two-bone IK toward the tiller grip, elbow bent down and outboard
    this.torso.updateMatrix();
    const toTorso = new THREE.Matrix4().copy(this.root.matrix).multiply(this.torso.matrix).invert();
    const T = tillerGrip.clone().applyMatrix4(toTorso).sub(this.upperArm.position);
    const L1 = 0.29, L2 = 0.27;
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
    // wind and gravity into the head's frame
    this.head.updateMatrixWorld(true);
    const toHead = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().copy(this.root.matrix).multiply(this.torso.matrix).multiply(this.head.matrix)).invert();
    const w = windBoat.clone().applyMatrix3(toHead);
    const g = gravBoat.clone().applyMatrix3(toHead);
    const h = Math.min(dt, 1 / 30);
    for (const s of this.strands) {
      s.pts[0].copy(s.base);
      for (let k = 1; k < s.pts.length; k++) {
        const p = s.pts[k], pv = s.prev[k];
        const vel = p.clone().sub(pv).divideScalar(h || 1);
        // drag toward the air velocity, plus gravity
        const acc = w.clone().sub(vel).multiplyScalar(2.2).add(g);
        pv.copy(p);
        p.addScaledVector(vel, h * 0.98).addScaledVector(acc, h * h);
      }
      for (let it = 0; it < 3; it++)
        for (let k = 1; k < s.pts.length; k++) {
          const a = s.pts[k - 1], b = s.pts[k];
          const d = b.clone().sub(a);
          const l = d.length() || 1;
          b.copy(a).addScaledVector(d, this.seg / l);
        }
    }
    // ribbons
    const arr = (this.hairGeo.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
    let o = 0;
    for (const s of this.strands) {
      for (let k = 0; k < s.pts.length - 1; k++) {
        const a = s.pts[k], b = s.pts[k + 1];
        const wA = 0.03 * (1 - k / 5), wB = 0.03 * (1 - (k + 1) / 5);
        const quad = [
          [a.x, a.y, a.z - wA], [b.x, b.y, b.z - wB], [b.x, b.y, b.z + wB],
          [a.x, a.y, a.z - wA], [b.x, b.y, b.z + wB], [a.x, a.y, a.z + wA],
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
