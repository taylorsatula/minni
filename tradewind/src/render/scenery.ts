// Drifting cumulus, and the islands with their palms and boulders.

import * as THREE from 'three';
import { ISLANDS, terrainHeight, WORLD_SIZE, vnoise } from '../sim/terrain';
import { lambert, addSway } from './environment';
import * as TX from './textures';

function hash(i: number) {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** Fair-weather cumulus: flat bases at the condensation level, drifting with the wind aloft. */
export class Clouds {
  readonly group = new THREE.Group();
  private items: { mesh: THREE.Object3D; x: number; z: number }[] = [];
  private readonly tile = 16000;
  constructor(count = 46) {
    const mat = lambert({ color: 0xffffff, emissive: 0x9fb4cc, emissiveIntensity: 0.45 });
    for (let i = 0; i < count; i++) {
      const geos: THREE.BufferGeometry[] = [];
      const puffs = 4 + Math.floor(hash(i) * 6);
      const size = 90 + hash(i + 7) * 160;
      for (let k = 0; k < puffs; k++) {
        const r = size * (0.45 + 0.55 * hash(i * 13 + k));
        const g = new THREE.IcosahedronGeometry(r, 1);
        const px = (hash(i * 31 + k) - 0.5) * size * 2.2, pz = (hash(i * 17 + k * 3) - 0.5) * size * 1.2;
        const py = r * 0.35 + hash(i * 7 + k) * size * 0.5;
        g.translate(px, py, pz);
        const p = g.getAttribute('position') as THREE.BufferAttribute;
        for (let v = 0; v < p.count; v++) if (p.getY(v) < 0) p.setY(v, 0); // flat base
        geos.push(g.index ? g.toNonIndexed() : g);
      }
      const m = new THREE.Mesh(mergeGeos(geos), mat);
      const x = hash(i * 3.3) * this.tile, z = hash(i * 5.7) * this.tile;
      m.position.y = 650 + hash(i * 9.1) * 250;
      m.rotation.y = hash(i) * 6.28;
      this.group.add(m);
      this.items.push({ mesh: m, x, z });
    }
  }
  update(dt: number, cam: THREE.Vector3, aloftSpeed: number, aloftDir: number) {
    const T = this.tile;
    for (const it of this.items) {
      it.x += Math.cos(aloftDir) * aloftSpeed * dt;
      it.z += Math.sin(aloftDir) * aloftSpeed * dt;
      const dx = it.x - cam.x - Math.round((it.x - cam.x) / T) * T;
      const dz = it.z - cam.z - Math.round((it.z - cam.z) / T) * T;
      it.mesh.position.x = cam.x + dx;
      it.mesh.position.z = cam.z + dz;
    }
  }
}

function mergeGeos(list: THREE.BufferGeometry[]) {
  let n = 0;
  for (const g of list) n += g.getAttribute('position').count;
  const out = new Float32Array(n * 3);
  let o = 0;
  for (const g of list) {
    const a = g.getAttribute('position').array as Float32Array;
    out.set(a, o);
    o += a.length;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(out, 3));
  return g;
}

/** Palm: a curved, ringed trunk with coconuts (bark-textured), and drooping fronds (alpha-cut). */
function palmGeometries() {
  // trunk
  const tp: number[] = [], tu: number[] = [], tc: number[] = [];
  const H = 8, segs = 4, sides = 5;
  const center = (t: number) => [1.4 * t * t, H * t, 0];
  for (let s = 0; s < segs; s++) {
    const t0 = s / segs, t1 = (s + 1) / segs;
    const c0 = center(t0), c1 = center(t1);
    const r0 = 0.28 - 0.12 * t0, r1 = 0.28 - 0.12 * t1;
    for (let k = 0; k < sides; k++) {
      const a0 = (k / sides) * Math.PI * 2, a1 = ((k + 1) / sides) * Math.PI * 2;
      const P = (c: number[], r: number, a: number) => [c[0] + r * Math.cos(a), c[1], r * Math.sin(a)];
      const q = [P(c0, r0, a0), P(c1, r1, a0), P(c1, r1, a1), P(c0, r0, a0), P(c1, r1, a1), P(c0, r0, a1)];
      const uv = [[k / sides, t0], [k / sides, t1], [(k + 1) / sides, t1], [k / sides, t0], [(k + 1) / sides, t1], [(k + 1) / sides, t0]];
      for (let i = 0; i < 6; i++) {
        tp.push(...q[i]);
        tu.push(uv[i][0], uv[i][1]);
        tc.push(1, 1, 1);
      }
    }
  }
  const top = center(1);
  for (let k = 0; k < 3; k++) {
    const a = k * 2.1;
    const g = new THREE.OctahedronGeometry(0.17, 0);
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      tp.push(p.getX(i) + top[0] + 0.25 * Math.cos(a), p.getY(i) + top[1] - 0.25, p.getZ(i) + 0.25 * Math.sin(a));
      tu.push(0.1, 0.05);
      tc.push(0.45, 0.32, 0.2);
    }
  }
  const trunk = new THREE.BufferGeometry();
  trunk.setAttribute('position', new THREE.Float32BufferAttribute(tp, 3));
  trunk.setAttribute('uv', new THREE.Float32BufferAttribute(tu, 2));
  trunk.setAttribute('color', new THREE.Float32BufferAttribute(tc, 3));
  // fronds
  const fp: number[] = [], fu: number[] = [];
  const fronds = 8;
  for (let f = 0; f < fronds; f++) {
    const a = (f / fronds) * Math.PI * 2 + 0.3 * Math.sin(f * 2.1);
    const dx = Math.cos(a), dz = Math.sin(a), px = -dz, pz = dx;
    const len = 3.8 + 0.7 * Math.sin(f * 1.7);
    const rise = 0.9 + 0.4 * Math.sin(f * 3.1);
    const n = 4;
    const rib: number[][] = [], L: number[][] = [], R: number[][] = [];
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const out = len * t;
      const y = top[1] + rise * t - 2.6 * t * t;
      const w = 0.75 * Math.sin(Math.PI * Math.min(1, t * 1.02 + 0.02));
      rib.push([top[0] + dx * out, y, dz * out]);
      // leaflets fold up from the rib in a shallow V
      L.push([top[0] + dx * out + px * w, y + 0.18 * w, dz * out + pz * w]);
      R.push([top[0] + dx * out - px * w, y + 0.18 * w, dz * out - pz * w]);
    }
    for (let k = 0; k < n; k++) {
      const u0 = k / n, u1 = (k + 1) / n;
      const quad = (A: number[][], va: number) => {
        const tri = [
          [rib[k], u0, 0.5], [A[k], u0, va], [A[k + 1], u1, va],
          [rib[k], u0, 0.5], [A[k + 1], u1, va], [rib[k + 1], u1, 0.5],
        ] as [number[], number, number][];
        for (const [p, u, v] of tri) {
          fp.push(p[0], p[1], p[2]);
          fu.push(u, v);
        }
      };
      quad(L, 1);
      quad(R, 0);
    }
  }
  const frond = new THREE.BufferGeometry();
  frond.setAttribute('position', new THREE.Float32BufferAttribute(fp, 3));
  frond.setAttribute('uv', new THREE.Float32BufferAttribute(fu, 2));
  return { trunk, frond };
}

type Cls = 0 | 1 | 2 | 3; // wet sand / reef, sand, grass, rock

/** Merge geometries that all carry position, uv and color. */
function mergeFull(list: THREE.BufferGeometry[]) {
  const parts = list.map((g) => (g.index ? g.toNonIndexed() : g));
  let n = 0;
  for (const g of parts) n += g.getAttribute('position').count;
  const P = new Float32Array(n * 3), U = new Float32Array(n * 2), C = new Float32Array(n * 3);
  let o = 0;
  for (const g of parts) {
    const c = g.getAttribute('position').count;
    P.set(g.getAttribute('position').array as Float32Array, o * 3);
    const uv = g.getAttribute('uv');
    if (uv) U.set(uv.array as Float32Array, o * 2);
    const col = g.getAttribute('color');
    if (col) C.set(col.array as Float32Array, o * 3);
    else C.fill(1, o * 3, (o + c) * 3);
    o += c;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(P, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(U, 2));
  g.setAttribute('color', new THREE.BufferAttribute(C, 3));
  return g;
}

function blob(r: number, x: number, y: number, z: number, sy = 0.8, seed = 0) {
  const g = new THREE.IcosahedronGeometry(r, 0);
  // knock the vertices about a little so no two canopies read as the same solid
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const k = 1 + 0.18 * (hash(seed * 7.1 + p.getX(i) * 3.3 + p.getY(i) * 5.7 + p.getZ(i) * 1.9) - 0.5);
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * k * sy, p.getZ(i) * k);
  }
  g.translate(x, y, z);
  return g;
}

function trunkGeo(h: number, r0: number, r1: number, lean = 0) {
  const g = new THREE.CylinderGeometry(r1, r0, h, 5, 2);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const t = (p.getY(i) + h / 2) / h;
    p.setX(i, p.getX(i) + lean * t * t);
  }
  g.translate(0, h / 2, 0);
  return g;
}

/** Tree species as (trunk, canopy) geometry pairs, in metres. */
function treeGeometries() {
  // broad tropical hardwood: short trunk, wide clustered crown
  const broad = {
    trunk: trunkGeo(4.2, 0.36, 0.2, 0.5),
    crown: mergeFull([blob(3.3, 0.4, 5.8, 0, 0.72, 1), blob(2.8, -2.0, 5.0, 1.3, 0.72, 2), blob(2.7, 2.1, 4.9, -1.2, 0.72, 3), blob(2.4, 0.0, 7.0, -1.6, 0.7, 4)]),
  };
  // tall emergent tree with a lifted crown
  const tall = {
    trunk: trunkGeo(10, 0.42, 0.2, -0.4),
    crown: mergeFull([blob(2.7, -0.4, 11.5, 0, 0.7, 6), blob(2.1, 1.2, 10.6, 0.9, 0.7, 7), blob(2.0, -1.4, 10.6, -0.8, 0.7, 8)]),
  };
  // understory scrub
  const bush = {
    trunk: null,
    crown: mergeFull([blob(1.6, 0, 0.9, 0, 0.65, 10), blob(1.25, 1.0, 0.7, 0.5, 0.6, 11)]),
  };
  return { broad, tall, bush };
}

/** Distant stand-ins: one solid per crown, a bare stick for a palm. */
function farGeometries() {
  const broad = mergeFull([blob(4.2, 0.2, 5.7, -0.3, 0.75, 21)]);
  const tall = mergeFull([blob(3.0, -0.3, 11.0, 0, 0.85, 22), trunkGeo(9, 0.4, 0.25, -0.3)]);
  // palm: thin trunk and a flat star of four fronds
  const pp: number[] = [], pu: number[] = [];
  const top = [1.4, 8, 0];
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + 0.4, dx = Math.cos(a), dz = Math.sin(a);
    const tip = [top[0] + dx * 3.6, top[1] - 1.6, dz * 3.6];
    const l = [top[0] - dz * 0.7 + dx * 1.6, top[1] + 0.3, dx * 0.7 + dz * 1.6], r = [top[0] + dz * 0.7 + dx * 1.6, top[1] + 0.3, -dx * 0.7 + dz * 1.6];
    for (const [p, u, v] of [[top, 0, 0.5], [l, 0.45, 1], [tip, 1, 0.5], [top, 0, 0.5], [tip, 1, 0.5], [r, 0.45, 0]] as [number[], number, number][]) {
      pp.push(p[0], p[1], p[2]);
      pu.push(u, v);
    }
  }
  const frond = new THREE.BufferGeometry();
  frond.setAttribute('position', new THREE.Float32BufferAttribute(pp, 3));
  frond.setAttribute('uv', new THREE.Float32BufferAttribute(pu, 2));
  const trunk = new THREE.CylinderGeometry(0.16, 0.28, 8, 3, 1);
  trunk.translate(0, 4, 0);
  const tp = trunk.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < tp.count; i++) {
    const t = tp.getY(i) / 8;
    tp.setX(i, tp.getX(i) + 1.4 * t * t);
  }
  const tc: number[] = [];
  for (let i = 0; i < tp.count; i++) tc.push(1, 1, 1);
  trunk.setAttribute('color', new THREE.Float32BufferAttribute(tc, 3));
  return { broad, tall, palmTrunk: trunk, palmFrond: frond };
}

/**
 * Instances of one species on one island, drawn in two levels of detail: full models near
 * the camera, stand-ins further out, nothing beyond. Matrices are computed once; the split
 * is redone by copying them when the camera has moved.
 */
class LodSet {
  private mats: Float32Array;
  private cols: Float32Array | null;
  private pos: Float32Array;
  private near: THREE.InstancedMesh[] = [];
  private far: THREE.InstancedMesh[] = [];
  constructor(
    group: THREE.Group,
    list: number[][],
    parts: { near: [THREE.BufferGeometry, THREE.Material][]; far: [THREE.BufferGeometry, THREE.Material][] },
    tint: (t: number[]) => THREE.Color | null,
    sink: number,
    private nearR: number,
    private farR: number,
  ) {
    const n = list.length;
    this.mats = new Float32Array(n * 16);
    this.pos = new Float32Array(n * 3);
    this.cols = null;
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3(), p = new THREE.Vector3();
    list.forEach((t, i) => {
      e.set(0, t[4], 0);
      q.setFromEuler(e);
      sc.setScalar(t[3]);
      p.set(t[0], t[1] - sink * t[3], t[2]);
      m4.compose(p, q, sc).toArray(this.mats, i * 16);
      this.pos[i * 3] = t[0];
      this.pos[i * 3 + 1] = t[1];
      this.pos[i * 3 + 2] = t[2];
      const c = tint(t);
      if (c) {
        if (!this.cols) this.cols = new Float32Array(n * 3);
        this.cols[i * 3] = c.r;
        this.cols[i * 3 + 1] = c.g;
        this.cols[i * 3 + 2] = c.b;
      }
    });
    const mk = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
      const im = new THREE.InstancedMesh(geo, mat, Math.max(1, n));
      if (this.cols) im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, n) * 3), 3);
      im.count = 0;
      im.frustumCulled = false;
      group.add(im);
      return im;
    };
    this.near = parts.near.map(([g, m]) => mk(g, m));
    this.far = parts.far.map(([g, m]) => mk(g, m));
  }
  /** cx, cz: camera position in the island group's local frame. */
  update(cx: number, cz: number) {
    const n = this.pos.length / 3;
    const nr2 = this.nearR * this.nearR, fr2 = this.farR * this.farR;
    let a = 0, b = 0;
    const nm = this.near.map((m) => m.instanceMatrix.array as Float32Array), fm = this.far.map((m) => m.instanceMatrix.array as Float32Array);
    const nc = this.near.map((m) => m.instanceColor?.array as Float32Array | undefined), fc = this.far.map((m) => m.instanceColor?.array as Float32Array | undefined);
    for (let i = 0; i < n; i++) {
      const dx = this.pos[i * 3] - cx, dz = this.pos[i * 3 + 2] - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 < nr2) {
        const src = this.mats.subarray(i * 16, i * 16 + 16);
        for (const arr of nm) arr.set(src, a * 16);
        if (this.cols) for (const arr of nc) arr?.set(this.cols.subarray(i * 3, i * 3 + 3), a * 3);
        a++;
      } else if (d2 < fr2 && this.far.length) {
        const src = this.mats.subarray(i * 16, i * 16 + 16);
        for (const arr of fm) arr.set(src, b * 16);
        if (this.cols) for (const arr of fc) arr?.set(this.cols.subarray(i * 3, i * 3 + 3), b * 3);
        b++;
      }
    }
    for (const m of this.near) {
      m.count = a;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    for (const m of this.far) {
      m.count = b;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }
}

const GREENS = [0x4fa040, 0x5cab44, 0x3e8c3e, 0x78b84f, 0x6aa63a, 0x98bd55, 0x479058, 0x3a8240].map((h) => new THREE.Color(h));

export class Islands {
  readonly group = new THREE.Group();
  private meshes: { obj: THREE.Object3D; x: number; z: number }[] = [];
  private lods: LodSet[][] = [];
  private lastLod = new THREE.Vector3(1e9, 0, 1e9);
  /** Ground height lookups on the drawn surface, for placing props. */
  readonly ground: ((x: number, z: number) => number)[] = [];
  constructor(windVec: { value: THREE.Vector2 }, clear: number[][] = []) {
    const sandT = TX.sand(), grassT = TX.grass(), rockT = TX.rock(), barkT = TX.bark(), frondT = TX.frond(), leafT = TX.leaves();
    const mats = [
      lambert({ map: sandT, color: 0xc9b48a, vertexColors: true }),
      lambert({ map: sandT, vertexColors: true }),
      lambert({ map: grassT, vertexColors: true }),
      lambert({ map: rockT, vertexColors: true }),
    ];
    const tile = [14, 14, 22, 18];
    const trunkMat = addSway(lambert({ map: barkT, vertexColors: true }), windVec, 0.0012);
    const frondMat = addSway(lambert({ map: frondT, side: THREE.DoubleSide, alphaTest: 0.5 }), windVec, 0.0022);
    const woodMat = lambert({ map: barkT, color: 0x9a8070 });
    const crownMat = addSway(lambert({ map: leafT }), windVec, 0.0008);
    const palm = palmGeometries();
    const trees = treeGeometries();
    const far = farGeometries();
    const boulderGeo = new THREE.IcosahedronGeometry(1, 0);
    const boulderMat = lambert({ map: rockT, color: 0xd8d0c8 });
    {
      const p = boulderGeo.getAttribute('position');
      const uv: number[] = [];
      for (let i = 0; i < p.count; i++) uv.push(p.getX(i) * 0.3 + p.getZ(i) * 0.2, p.getY(i) * 0.3);
      boulderGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    }

    for (const is of ISLANDS) {
      const R = is.r * 1.9;
      const cell = Math.max(8, Math.min(34, is.r / 24));
      const n = Math.ceil((2 * R) / cell) + 1;
      const H = new Float32Array(n * n), X = new Float32Array(n * n), Z = new Float32Array(n * n);
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const jx = i > 0 && i < n - 1 ? (hash(i * 92.1 + j * 13.7 + is.seed) - 0.5) * 0.6 * cell : 0;
          const jz = j > 0 && j < n - 1 ? (hash(i * 41.3 + j * 77.9 + is.seed * 3) - 0.5) * 0.6 * cell : 0;
          const x = -R + i * cell + jx, z = -R + j * cell + jz;
          X[j * n + i] = x;
          Z[j * n + i] = z;
          H[j * n + i] = terrainHeight(is.x + x, is.z + z);
        }
      const shade = new Float32Array(n * n), wet = new Float32Array(n * n);
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const k = j * n + i;
          const nb = (a: number, b: number) => H[Math.min(n - 1, Math.max(0, b)) * n + Math.min(n - 1, Math.max(0, a))];
          const lap = (nb(i - 1, j) + nb(i + 1, j) + nb(i, j - 1) + nb(i, j + 1)) / 4 - H[k];
          const v = vnoise((is.x + X[k]) / 40, (is.z + Z[k]) / 40, is.seed + 21);
          shade[k] = Math.min(1.05, Math.max(0.68, 1 - lap * 0.05)) * (0.92 + 0.16 * v);
          wet[k] = Math.max(0, Math.min(1, 0.5 + lap * 0.08)); // hollows hold water
        }
      const buf = [0, 1, 2, 3].map(() => ({ p: [] as number[], uv: [] as number[], c: [] as number[] }));
      // vegetation instances: [x, y, z, scale, rotY, colorIndex/variant]
      const inst = { broad: [] as number[][], tall: [] as number[][], bush: [] as number[][], palm: [] as number[][], rock: [] as number[][] };
      let seq = is.seed * 100000;
      const rnd = () => hash(++seq * 0.731);
      const scatter = (list: number[][], density: number, A: number[], Bv: number[], Cv: number[], area: number, sMin: number, sMax: number, cap: number) => {
        const expect = density * area;
        let count = Math.floor(expect);
        if (rnd() < expect - count) count++;
        for (let k = 0; k < count && list.length < cap; k++) {
          let r1 = rnd(), r2 = rnd();
          if (r1 + r2 > 1) {
            r1 = 1 - r1;
            r2 = 1 - r2;
          }
          const x = A[0] + (Bv[0] - A[0]) * r1 + (Cv[0] - A[0]) * r2;
          const y = A[1] + (Bv[1] - A[1]) * r1 + (Cv[1] - A[1]) * r2;
          const z = A[2] + (Bv[2] - A[2]) * r1 + (Cv[2] - A[2]) * r2;
          let blocked = false;
          for (const c of clear) if (Math.hypot(is.x + x - c[0], is.z + z - c[1]) < c[2]) blocked = true;
          if (blocked) continue;
          list.push([x, y, z, sMin + (sMax - sMin) * rnd(), rnd() * Math.PI * 2, Math.floor(rnd() * 1000)]);
        }
      };
      const tri = (a: number, b: number, c: number) => {
        const ha = H[a], hb = H[b], hc = H[c];
        if (Math.max(ha, hb, hc) < -4) return;
        const mean = (ha + hb + hc) / 3;
        const ux = X[b] - X[a], uy = hb - ha, uz = Z[b] - Z[a];
        const vx = X[c] - X[a], vy = hc - ha, vz = Z[c] - Z[a];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const nl = Math.hypot(nx, ny, nz) || 1;
        const steep = 1 - Math.abs(ny) / nl;
        const area = nl / 2;
        const wx0 = is.x + X[a], wz0 = is.z + Z[a];
        const nse = vnoise(wx0 / 60, wz0 / 60, is.seed + 9);
        let cls: Cls;
        if (mean < 0.6) cls = 0;
        else if (mean < 2.6 + 1.5 * nse && steep < 0.5) cls = 1;
        else if (steep > 0.55 || mean > is.h * 0.86) cls = 3;
        else cls = 2;
        const B = buf[cls];
        const ax = Math.abs(nx / nl), ay = Math.abs(ny / nl), az = Math.abs(nz / nl);
        const fh = hash(a * 0.37 + b * 1.13 + is.seed);
        const ft = 0.8 + 0.34 * fh;
        const warm = cls === 2 ? hash(a * 2.71 + c * 0.53) : 0;
        for (const q of [a, b, c]) {
          const wx = is.x + X[q], wz = is.z + Z[q], wy = H[q];
          B.p.push(X[q], H[q], Z[q]);
          let u: number, v: number;
          if (ay >= ax && ay >= az) [u, v] = [wx, wz];
          else if (ax >= az) [u, v] = [wz, wy];
          else [u, v] = [wx, wy];
          B.uv.push(u / tile[cls], v / tile[cls]);
          // under the forest the ground is in shade and leaf litter
          const under = cls === 2 ? Math.max(0, Math.min(1, (vnoise(wx / 340, wz / 340, is.seed + 31) - 0.28) / 0.3)) * (wy > 3.5 ? 1 : 0) : 0;
          const s = shade[q] * ft * (1 - 0.42 * under);
          B.c.push(s * (1 + 0.16 * warm - 0.1 * under), s * (1 + 0.06 * warm), s * (1 - 0.22 * warm - 0.05 * under));
        }
        // what grows here
        const PA = [X[a], ha, Z[a]], PB = [X[b], hb, Z[b]], PC = [X[c], hc, Z[c]];
        const moist = (wet[a] + wet[b] + wet[c]) / 3;
        const forest = Math.max(0, Math.min(1, (vnoise(wx0 / 340, wz0 / 340, is.seed + 31) - 0.28) / 0.3));
        const flatness = 1 - Math.max(0, Math.min(1, (steep - 0.4) / 0.25));
        const alt = 1 - Math.max(0, Math.min(1, (mean - is.h * 0.7) / (is.h * 0.25 + 1)));
        if (cls === 2 && mean > 3.5) {
          const d = forest * flatness * alt * (0.55 + 0.9 * moist);
          scatter(inst.broad, d / 150, PA, PB, PC, area, 1.15, 1.9, 16000);
          scatter(inst.tall, (d * 0.18) / 170, PA, PB, PC, area, 0.85, 1.35, 3000);
          scatter(inst.bush, (0.25 + 0.75 * (1 - forest)) * flatness / 260, PA, PB, PC, area, 0.7, 1.6, 9000);
        }
        // coconut palms crowd the top of the beach and the coastal flats
        if ((cls === 1 || cls === 2) && mean > 1.0 && mean < 10) {
          const beach = 1 - Math.max(0, Math.min(1, (mean - 3) / 7));
          scatter(inst.palm, (beach * flatness) / 70, PA, PB, PC, area, 1.4, 2.1, 6000);
        } else if (cls === 2 && mean < 40) scatter(inst.palm, 1 / 2500, PA, PB, PC, area, 1.4, 2.0, 6000);
        if ((cls === 0 || cls === 1 || cls === 3) && mean > -0.8 && mean < 6) {
          const m = vnoise(wx0 / 50, wz0 / 50, 8);
          scatter(inst.rock, m > 0.5 ? 1 / 220 : 1 / 2000, PA, PB, PC, area, 0.8, 3.5, 900);
        }
      };
      for (let j = 0; j < n - 1; j++)
        for (let i = 0; i < n - 1; i++) {
          const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
          if ((i + j) & 1) {
            tri(a, c, b);
            tri(b, c, d);
          } else {
            tri(a, c, d);
            tri(a, d, b);
          }
        }
      const g = new THREE.BufferGeometry();
      const total = buf.reduce((acc, B) => acc + B.p.length / 3, 0);
      const P = new Float32Array(total * 3), U = new Float32Array(total * 2), C = new Float32Array(total * 3);
      let start = 0;
      buf.forEach((B, k) => {
        const count = B.p.length / 3;
        P.set(B.p, start * 3);
        U.set(B.uv, start * 2);
        C.set(B.c, start * 3);
        g.addGroup(start, count, k);
        start += count;
      });
      g.setAttribute('position', new THREE.BufferAttribute(P, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(U, 2));
      g.setAttribute('color', new THREE.BufferAttribute(C, 3));
      const grp = new THREE.Group();
      grp.add(new THREE.Mesh(g, mats));

      const m4 = new THREE.Matrix4(), qq = new THREE.Quaternion(), e = new THREE.Euler(), sv = new THREE.Vector3(), pv = new THREE.Vector3();
      const green = (t: number[]) => GREENS[t[5] % GREENS.length].clone().multiplyScalar(0.85 + (0.3 * ((t[5] * 7) % 100)) / 100);
      const lods: LodSet[] = [];
      if (inst.broad.length) lods.push(new LodSet(grp, inst.broad, { near: [[trees.broad.trunk, woodMat], [trees.broad.crown, crownMat]], far: [[far.broad, crownMat]] }, green, 0.2, 550, 3600));
      if (inst.tall.length) lods.push(new LodSet(grp, inst.tall, { near: [[trees.tall.trunk, woodMat], [trees.tall.crown, crownMat]], far: [[far.tall, crownMat]] }, green, 0.2, 550, 3600));
      if (inst.bush.length) lods.push(new LodSet(grp, inst.bush, { near: [[trees.bush.crown, crownMat]], far: [] }, green, 0.3, 450, 0));
      if (inst.palm.length) lods.push(new LodSet(grp, inst.palm, { near: [[palm.trunk, trunkMat], [palm.frond, frondMat]], far: [[far.palmTrunk, trunkMat], [far.palmFrond, frondMat]] }, () => null, 0.2, 500, 2200));
      this.lods.push(lods);
      if (inst.rock.length) {
        const im = new THREE.InstancedMesh(boulderGeo, boulderMat, inst.rock.length);
        inst.rock.forEach((t, i) => {
          e.set(hash(i * 1.3) * 3, t[4], hash(i * 2.9) * 3);
          qq.setFromEuler(e);
          sv.set(t[3] * (1 + hash(i * 4.1) * 0.6), t[3] * 0.7, t[3]);
          pv.set(t[0], t[1] - 0.3 * t[3], t[2]);
          im.setMatrixAt(i, m4.compose(pv, qq, sv));
        });
        im.computeBoundingSphere();
        grp.add(im);
      }
      this.group.add(grp);
      void m4; void qq; void e; void sv; void pv;
      this.meshes.push({ obj: grp, x: is.x, z: is.z });
      // ground lookup on the drawn surface (bilinear on the lattice; for prop placement)
      this.ground.push((x: number, z: number) => terrainHeight(x, z));
      console.debug(`${is.name}: ${inst.broad.length} broadleaf, ${inst.tall.length} tall, ${inst.bush.length} bush, ${inst.palm.length} palms, ${inst.rock.length} rocks`);
    }
  }
  /** Place each island at its periodic image nearest the camera. */
  update(cam: THREE.Vector3) {
    const relod = Math.hypot(cam.x - this.lastLod.x, cam.z - this.lastLod.z) > 40;
    if (relod) this.lastLod.copy(cam);
    this.meshes.forEach((m, i) => {
      m.obj.position.set(m.x + Math.round((cam.x - m.x) / WORLD_SIZE) * WORLD_SIZE, 0, m.z + Math.round((cam.z - m.z) / WORLD_SIZE) * WORLD_SIZE);
      if (relod) for (const l of this.lods[i]) l.update(cam.x - m.obj.position.x, cam.z - m.obj.position.z);
    });
  }
}
