// Things people put on and around islands, and things that fly over them.
// Floating objects ride the simulated sea; moored boats swing head to wind; gulls drift
// downwind as they circle.

import * as THREE from 'three';
import { ISLANDS, terrainHeight } from '../sim/terrain';
import { buildHull, HULL } from '../sim/hull';
import { lambert, metal } from './environment';
import * as TX from './textures';

type SeaFn = (x: number, z: number) => number;
type WindFn = (x: number, y: number, z: number, out: number[]) => number[];

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const island = (name: string) => ISLANDS.find((i) => i.name === name)!;

/** Coastal point on an island nearest to a target, with ground in [hMin, hMax]. */
function coastPoint(name: string, target: THREE.Vector3, hMin: number, hMax: number) {
  const is = island(name);
  let best: { x: number; z: number; h: number; out: THREE.Vector2 } | null = null;
  let bestD = Infinity;
  for (let a = 0; a < 360; a += 2) {
    const ang = (a * Math.PI) / 180;
    // walk inland from the sea until the ground is in range
    for (let r = is.r * 1.6; r > is.r * 0.3; r -= 4) {
      const x = is.x + Math.cos(ang) * r, z = is.z + Math.sin(ang) * r;
      const h = terrainHeight(x, z);
      if (h >= hMin) {
        if (h <= hMax) {
          const d = Math.hypot(x - target.x, z - target.z);
          if (d < bestD) {
            bestD = d;
            best = { x, z, h, out: new THREE.Vector2(Math.cos(ang), Math.sin(ang)) };
          }
        }
        break;
      }
    }
  }
  return best!;
}

export interface Sites {
  lighthouse: { x: number; z: number; h: number; out: THREE.Vector2 } | null;
  village: { x: number; z: number; h: number; out: THREE.Vector2 } | null;
}

/** Where the buildings go, decided before the islands are planted so the ground is cleared. */
export function propSites(start: THREE.Vector3): Sites {
  return { lighthouse: coastPoint('Paru', start, 7, 16), village: coastPoint('Little Paru', start, 1.2, 2.6) };
}

/** Ground kept clear of trees around buildings: [x, z, radius]. */
export function clearings(s: Sites): number[][] {
  const out: number[][] = [];
  if (s.lighthouse) out.push([s.lighthouse.x - s.lighthouse.out.x * 4, s.lighthouse.z - s.lighthouse.out.y * 4, 26]);
  if (s.village) {
    const v = s.village;
    out.push([v.x, v.z, 12]);
    const side = [-v.out.y, v.out.x];
    for (const [a, b] of [[-10, 9], [-12, -6]]) out.push([v.x + v.out.x * a + side[0] * b, v.z + v.out.y * a + side[1] * b, 8]);
  }
  return out;
}

function bands(geo: THREE.BufferGeometry, colorAt: (y: number) => THREE.Color) {
  const p = geo.getAttribute('position');
  const g = geo.index ? geo.toNonIndexed() : geo;
  const pp = g.getAttribute('position');
  const c = new Float32Array(pp.count * 3);
  for (let i = 0; i < pp.count; i += 3) {
    const y = (pp.getY(i) + pp.getY(i + 1) + pp.getY(i + 2)) / 3;
    const k = colorAt(y);
    for (let j = 0; j < 3; j++) {
      c[(i + j) * 3] = k.r;
      c[(i + j) * 3 + 1] = k.g;
      c[(i + j) * 3 + 2] = k.b;
    }
  }
  void p;
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}

function lighthouse() {
  const g = new THREE.Group();
  const red = new THREE.Color(0xc8343a), white = new THREE.Color(0xf4f1ea);
  const tower = bands(new THREE.CylinderGeometry(1.15, 1.7, 17, 8, 8), (y) => (Math.floor((y + 8.5) / 2.125) % 2 ? red : white));
  tower.translate(0, 8.5, 0);
  g.add(new THREE.Mesh(tower, lambert({ vertexColors: true })));
  const gallery = new THREE.CylinderGeometry(1.9, 1.9, 0.25, 10);
  gallery.translate(0, 17.1, 0);
  g.add(new THREE.Mesh(gallery, lambert({ color: 0x2a2f38 })));
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const post = new THREE.BoxGeometry(0.06, 0.9, 0.06);
    post.translate(Math.cos(a) * 1.8, 17.6, Math.sin(a) * 1.8);
    g.add(new THREE.Mesh(post, lambert({ color: 0x2a2f38 })));
  }
  const rail = new THREE.TorusGeometry(1.8, 0.04, 4, 16);
  rail.rotateX(Math.PI / 2);
  rail.translate(0, 18.05, 0);
  g.add(new THREE.Mesh(rail, lambert({ color: 0x2a2f38 })));
  const lantern = new THREE.CylinderGeometry(0.95, 0.95, 1.5, 8);
  lantern.translate(0, 18.0, 0);
  g.add(new THREE.Mesh(lantern, lambert({ color: 0xfff1b0, emissive: 0xffd36a, emissiveIntensity: 0.7 })));
  const cap = new THREE.ConeGeometry(1.2, 1.3, 8);
  cap.translate(0, 19.4, 0);
  g.add(new THREE.Mesh(cap, lambert({ color: 0xc8343a })));
  const ball = new THREE.SphereGeometry(0.2, 6, 4);
  ball.translate(0, 20.15, 0);
  g.add(new THREE.Mesh(ball, metal(0x30343a)));
  // keeper's cottage
  const house = new THREE.BoxGeometry(5, 3, 4);
  house.translate(4.5, 1.5, 0.5);
  g.add(new THREE.Mesh(house, lambert({ map: TX.gelcoat() })));
  const roof = new THREE.ConeGeometry(3.9, 1.8, 4);
  roof.rotateY(Math.PI / 4);
  roof.scale(1.25, 1, 1);
  roof.translate(4.5, 3.9, 0.5);
  g.add(new THREE.Mesh(roof, lambert({ color: 0xb8463a })));
  return g;
}

function hut(thatchT: THREE.Texture, plankT: THREE.Texture, stilt: number) {
  const g = new THREE.Group();
  const wood = lambert({ map: plankT });
  for (const [x, z] of [[-1.8, -1.8], [1.8, -1.8], [-1.8, 1.8], [1.8, 1.8]]) {
    const post = new THREE.CylinderGeometry(0.12, 0.14, stilt + 0.2, 5);
    post.translate(x, stilt / 2 - 0.1, z);
    g.add(new THREE.Mesh(post, wood));
  }
  const floor = new THREE.BoxGeometry(4.6, 0.2, 4.6);
  floor.translate(0, stilt, 0);
  g.add(new THREE.Mesh(floor, wood));
  const walls = new THREE.BoxGeometry(3.6, 2.2, 3.6);
  walls.translate(0, stilt + 1.2, 0);
  g.add(new THREE.Mesh(walls, wood));
  const door = new THREE.BoxGeometry(0.05, 1.5, 0.9);
  door.translate(1.81, stilt + 0.9, 0);
  g.add(new THREE.Mesh(door, lambert({ color: 0x2a1d14 })));
  const roof = new THREE.ConeGeometry(3.7, 2.6, 4);
  roof.rotateY(Math.PI / 4);
  const uv = roof.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 3, uv.getY(i) * 2);
  roof.translate(0, stilt + 3.55, 0);
  g.add(new THREE.Mesh(roof, lambert({ map: thatchT })));
  return g;
}

interface Floater {
  obj: THREE.Object3D;
  x: number;
  z: number;
  heading: number;
  weathervane: boolean;
  draft: number;
  tilt: number; // how much it follows the surface slope
}

interface Gull {
  g: THREE.Group;
  wl: THREE.Object3D;
  wr: THREE.Object3D;
  cx: number;
  cz: number;
  y: number;
  r: number;
  w: number; // angular speed
  phase: number;
  flap: number;
}

export class Props {
  readonly group = new THREE.Group();
  private floaters: Floater[] = [];
  private gulls: Gull[] = [];
  private tmp = [0, 0];
  /** Where things were put (for inspection). */
  sites: Record<string, number[]> = {};

  constructor(start: THREE.Vector3, sites: Sites) {
    const thatchT = TX.thatch(), plankT = TX.planks();
    // lighthouse on the Paru headland nearest the start
    const lp = sites.lighthouse;
    if (lp) {
      const lh = lighthouse();
      lh.position.set(lp.x - lp.out.x * 6, lp.h - 0.5, lp.z - lp.out.y * 6);
      lh.rotation.y = -Math.atan2(lp.out.y, lp.out.x);
      this.group.add(lh);
      this.sites.lighthouse = [lh.position.x, lh.position.y, lh.position.z, lp.out.x, lp.out.y];
    }
    // a little settlement on the beach of Little Paru: stilt huts and a pier
    const bp = sites.village;
    if (bp) {
      const out = new THREE.Vector3(bp.out.x, 0, bp.out.y);
      const side = new THREE.Vector3(-out.z, 0, out.x);
      const base = V(bp.x, 0, bp.z);
      this.sites.village = [bp.x, 0, bp.z, bp.out.x, bp.out.y];
      const wood = lambert({ map: plankT });
      // pier: deck on posts running out into the water
      const len = 46;
      const deck = new THREE.BoxGeometry(len, 0.25, 2.4);
      deck.translate(len / 2 - 4, 0, 0);
      const pier = new THREE.Group();
      const dm = new THREE.Mesh(deck, wood);
      dm.position.y = 1.9;
      pier.add(dm);
      for (let x = -4; x <= len - 4; x += 4)
        for (const z of [-1.1, 1.1]) {
          const post = new THREE.CylinderGeometry(0.13, 0.15, 6, 5);
          post.translate(x, -1.0, z);
          pier.add(new THREE.Mesh(post, wood));
        }
      pier.position.copy(base);
      pier.rotation.y = -Math.atan2(out.z, out.x);
      this.group.add(pier);
      // huts: two over the water beside the pier, two on the beach
      const spots: [number, number, number][] = [[14, 7, 2.6], [24, -7, 2.6], [-10, 9, 1.3], [-12, -6, 1.3]];
      for (const [a, b, st] of spots) {
        const p = base.clone().addScaledVector(out, a).addScaledVector(side, b);
        const gy = Math.max(-0.3, a < 0 ? terrainHeight(p.x, p.z) : -0.3);
        const h = hut(thatchT, plankT, st + Math.max(0, 1.6 - gy));
        h.position.set(p.x, gy, p.z);
        h.rotation.y = -Math.atan2(out.z, out.x) + (a * 0.7) % 0.6;
        this.group.add(h);
      }
      // moored boats off the pier head
      for (const [a, b] of [[62, 10], [70, -12]] as [number, number][]) {
        const p = base.clone().addScaledVector(out, a).addScaledVector(side, b);
        const boat = this.mooredBoat();
        this.group.add(boat);
        this.floaters.push({ obj: boat, x: p.x, z: p.z, heading: Math.random() * 6, weathervane: true, draft: 0.05, tilt: 0.7 });
        const ball = new THREE.Mesh(new THREE.SphereGeometry(0.35, 8, 6), lambert({ color: 0xf2efe6 }));
        this.group.add(ball);
        this.floaters.push({ obj: ball, x: p.x + 6, z: p.z, heading: 0, weathervane: false, draft: 0.12, tilt: 0 });
      }
    }
    // channel buoys around the start
    const red = lambert({ color: 0xc8343a }), green = lambert({ color: 0x2f9a52 });
    const buoy = (mat: THREE.Material, cone: boolean) => {
      const g = new THREE.Group();
      const body = new THREE.CylinderGeometry(0.55, 0.65, 1.0, 8);
      body.translate(0, 0.3, 0);
      g.add(new THREE.Mesh(body, mat));
      const mast = new THREE.CylinderGeometry(0.06, 0.06, 1.6, 5);
      mast.translate(0, 1.6, 0);
      g.add(new THREE.Mesh(mast, lambert({ color: 0x2a2f38 })));
      const top = cone ? new THREE.ConeGeometry(0.3, 0.45, 6) : new THREE.CylinderGeometry(0.25, 0.25, 0.4, 6);
      top.translate(0, 2.55, 0);
      g.add(new THREE.Mesh(top, mat));
      return g;
    };
    const marks: [number, number, boolean][] = [[-70, -260, false], [60, -300, true], [-90, -620, false], [45, -660, true]];
    for (const [dx, dz, starboard] of marks) {
      const b = buoy(starboard ? green : red, starboard);
      this.group.add(b);
      this.floaters.push({ obj: b, x: start.x + dx, z: start.z + dz, heading: 0, weathervane: false, draft: 0.25, tilt: 0.9 });
    }
    // gulls
    const gullMat = lambert({ color: 0xf6f6f2 }), tipMat = lambert({ color: 0x30343c });
    for (let i = 0; i < 14; i++) {
      const g = new THREE.Group();
      const body = new THREE.OctahedronGeometry(0.18, 0);
      body.scale(2.4, 0.8, 0.9);
      g.add(new THREE.Mesh(body, gullMat));
      const wing = (s: number) => {
        const w = new THREE.Group();
        const geo = new THREE.BufferGeometry();
        const v = [0.12, 0, 0, -0.18, 0, 0, -0.05, 0, s * 0.62, 0.12, 0, 0, -0.05, 0, s * 0.62, 0.1, 0, s * 0.55];
        geo.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
        w.add(new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: 0xeeeeea, side: THREE.DoubleSide, flatShading: true })));
        const tip = new THREE.BufferGeometry();
        tip.setAttribute('position', new THREE.Float32BufferAttribute([-0.05, 0, s * 0.62, 0.1, 0, s * 0.55, 0.0, 0, s * 0.85], 3));
        w.add(new THREE.Mesh(tip, new THREE.MeshLambertMaterial({ color: 0x30343c, side: THREE.DoubleSide, flatShading: true })));
        g.add(w);
        return w;
      };
      void tipMat;
      const wl = wing(-1), wr = wing(1);
      g.scale.setScalar(1.4);
      this.group.add(g);
      this.gulls.push({ g, wl, wr, cx: start.x + (Math.random() - 0.5) * 200, cz: start.z + (Math.random() - 0.5) * 200, y: 12 + Math.random() * 25, r: 15 + Math.random() * 30, w: (Math.random() < 0.5 ? -1 : 1) * (0.25 + Math.random() * 0.2), phase: Math.random() * 6.28, flap: Math.random() * 6 });
    }
  }

  private mooredBoat() {
    const g = new THREE.Group();
    const h = buildHull(10);
    const hullCol = [0x1f3a6e, 0xf2efe8, 0x2f8f8a][this.boatCount++ % 3];
    const deckPos: number[] = [], sidePos: number[] = [];
    for (let t = 0; t < h.tris.length / 3; t++) {
      const B = h.triKind[t] === 2 ? deckPos : sidePos;
      for (let k = 0; k < 3; k++) {
        const i = h.tris[t * 3 + k];
        B.push(h.verts[i * 3] * 0.85, h.verts[i * 3 + 1] * 0.85, h.verts[i * 3 + 2] * 0.85);
      }
    }
    const mk = (p: number[], m: THREE.Material) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
      g.add(new THREE.Mesh(geo, m));
    };
    mk(sidePos, lambert({ color: hullCol }));
    mk(deckPos, lambert({ color: 0xece6d8 }));
    const cabin = new THREE.BoxGeometry(2.0, 0.34, 1.1);
    cabin.translate(0.3, 0.78, 0);
    g.add(new THREE.Mesh(cabin, lambert({ color: 0xf4f1ea })));
    for (const s of [-1, 1]) {
      const port = new THREE.BoxGeometry(1.2, 0.08, 0.02);
      port.translate(0.3, 0.8, s * 0.56);
      g.add(new THREE.Mesh(port, lambert({ color: 0x1b2430 })));
    }
    const cockpit = new THREE.BoxGeometry(1.4, 0.03, 0.9);
    cockpit.translate(-1.9, 0.56, 0);
    g.add(new THREE.Mesh(cockpit, lambert({ map: TX.teak() })));
    const mast = new THREE.CylinderGeometry(0.04, 0.06, 8, 5);
    mast.translate(0.7, 4.6, 0);
    g.add(new THREE.Mesh(mast, lambert({ map: TX.aluminium() })));
    const boom = new THREE.CylinderGeometry(0.05, 0.05, 2.6, 5);
    boom.rotateZ(Math.PI / 2);
    boom.translate(-0.6, 1.5, 0);
    g.add(new THREE.Mesh(boom, lambert({ map: TX.aluminium() })));
    // furled main under a sail cover
    const cover = new THREE.CylinderGeometry(0.12, 0.17, 2.4, 6);
    cover.rotateZ(Math.PI / 2);
    cover.translate(-0.55, 1.68, 0);
    g.add(new THREE.Mesh(cover, lambert({ color: 0x1f3a6e })));
    // furled jib wrapped round the forestay
    const jib = new THREE.CylinderGeometry(0.05, 0.12, 6.6, 6);
    const fs = new THREE.Vector3(3.1, 0.75, 0), ft = new THREE.Vector3(0.75, 7.6, 0);
    jib.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), ft.clone().sub(fs).normalize()));
    jib.translate((fs.x + ft.x) / 2, (fs.y + ft.y) / 2, 0);
    g.add(new THREE.Mesh(jib, lambert({ color: 0xf2eee2 })));
    void HULL;
    return g;
  }
  private boatCount = 0;

  update(dt: number, sea: SeaFn, wind: WindFn) {
    const w = this.tmp;
    for (const f of this.floaters) {
      const h = sea(f.x, f.z);
      const e = 1.2;
      const sx = (sea(f.x + e, f.z) - sea(f.x - e, f.z)) / (2 * e), sz = (sea(f.x, f.z + e) - sea(f.x, f.z - e)) / (2 * e);
      if (f.weathervane) {
        // a boat on a mooring lies head to wind
        wind(f.x, 3, f.z, w);
        const want = Math.atan2(-w[1], -w[0]);
        let d = want - f.heading;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        f.heading += d * Math.min(1, dt * 0.15) + 0.002 * Math.sin(performance.now() * 0.0003 + f.x);
      }
      f.obj.position.set(f.x, h - f.draft, f.z);
      const nrm = new THREE.Vector3(-sx * f.tilt, 1, -sz * f.tilt).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), nrm);
      q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -f.heading));
      f.obj.quaternion.slerp(q, Math.min(1, dt * 6));
    }
    for (const g of this.gulls) {
      wind(g.cx, g.y, g.cz, w);
      // circle while the whole flight drifts slowly downwind
      g.cx += w[0] * 0.25 * dt;
      g.cz += w[1] * 0.25 * dt;
      g.phase += g.w * dt;
      const x = g.cx + Math.cos(g.phase) * g.r, z = g.cz + Math.sin(g.phase) * g.r;
      const y = g.y + Math.sin(g.phase * 2.3) * 1.5;
      g.g.position.set(x, y, z);
      // heading along the circle, banked into the turn
      const hd = g.phase + (g.w > 0 ? Math.PI / 2 : -Math.PI / 2);
      g.g.rotation.set(0, -hd, 0);
      g.g.rotateX(-Math.sign(g.w) * 0.35);
      g.flap += dt;
      const flapping = Math.sin(g.flap * 0.4 + g.phase) > 0.55;
      const a = flapping ? Math.sin(g.flap * 11) * 0.55 : 0.12;
      g.wl.rotation.x = a;
      g.wr.rotation.x = -a;
    }
  }

  /** Keep the gulls near the boat. */
  herd(boat: THREE.Vector3) {
    for (const g of this.gulls) {
      if (Math.hypot(g.cx - boat.x, g.cz - boat.z) > 350) {
        g.cx = boat.x + (Math.random() - 0.5) * 160;
        g.cz = boat.z + (Math.random() - 0.5) * 160;
      }
    }
  }
}
