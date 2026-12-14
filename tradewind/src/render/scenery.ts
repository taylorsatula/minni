// Sky dome, drifting cumulus, and the islands with their palms.

import * as THREE from 'three';
import { ISLANDS, terrainHeight, WORLD_SIZE, vnoise } from '../sim/terrain';
import { toonMaterial, sharedUniforms } from './toon';
import { SKY_GLSL } from './shaders';

export function makeSky() {
  const geo = new THREE.SphereGeometry(10000, 32, 16);
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...sharedUniforms },
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      ${SKY_GLSL}
      void main() { gl_FragColor = vec4(skyColor(normalize(vDir)), 1.0); }
    `,
  });
  const m = new THREE.Mesh(geo, mat);
  m.renderOrder = -10;
  m.frustumCulled = false;
  return m;
}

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
    const mat = toonMaterial({ color: 0xffffff, emissive: 0.25 });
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
      const merged = mergeGeos(geos);
      const m = new THREE.Mesh(merged, mat);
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
      // nearest periodic image around the camera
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

function palmGeometry() {
  const v: number[] = [], c: number[] = [];
  const trunk = new THREE.Color(0x9a6a44), trunk2 = new THREE.Color(0x7a4e36), leaf = new THREE.Color(0x2fae55), leaf2 = new THREE.Color(0x7bd35a), nut = new THREE.Color(0x5a3a20);
  const push = (p: number[], col: THREE.Color) => {
    v.push(p[0], p[1], p[2]);
    c.push(col.r, col.g, col.b);
  };
  // trunk: curved, hexagonal, ringed
  const H = 8, segs = 6, sides = 5;
  const center = (t: number) => [1.4 * t * t, H * t, 0];
  for (let s = 0; s < segs; s++) {
    const t0 = s / segs, t1 = (s + 1) / segs;
    const c0 = center(t0), c1 = center(t1);
    const r0 = 0.28 - 0.12 * t0, r1 = 0.28 - 0.12 * t1;
    for (let k = 0; k < sides; k++) {
      const a0 = (k / sides) * Math.PI * 2, a1 = ((k + 1) / sides) * Math.PI * 2;
      const p00 = [c0[0] + r0 * Math.cos(a0), c0[1], r0 * Math.sin(a0)], p01 = [c0[0] + r0 * Math.cos(a1), c0[1], r0 * Math.sin(a1)];
      const p10 = [c1[0] + r1 * Math.cos(a0), c1[1], r1 * Math.sin(a0)], p11 = [c1[0] + r1 * Math.cos(a1), c1[1], r1 * Math.sin(a1)];
      const col = s % 2 ? trunk : trunk2;
      for (const p of [p00, p10, p11, p00, p11, p01]) push(p, col);
    }
  }
  // fronds: drooping blades from the crown
  const top = center(1);
  const fronds = 8;
  for (let f = 0; f < fronds; f++) {
    const a = (f / fronds) * Math.PI * 2 + 0.3 * Math.sin(f * 2.1);
    const dx = Math.cos(a), dz = Math.sin(a);
    const len = 3.6 + 0.6 * Math.sin(f * 1.7);
    const pts: number[][] = [];
    for (let k = 0; k <= 4; k++) {
      const t = k / 4;
      const out = len * t;
      const y = top[1] + 0.9 * t - 2.4 * t * t;
      pts.push([top[0] + dx * out, y, top[2] + dz * out]);
    }
    for (let k = 0; k < 4; k++) {
      const w0 = 0.55 * Math.sin(Math.PI * (k / 4) * 0.9 + 0.15), w1 = 0.55 * Math.sin(Math.PI * ((k + 1) / 4) * 0.9 + 0.15);
      const px = -dz, pz = dx;
      const a0 = pts[k], a1 = pts[k + 1];
      const l0 = [a0[0] + px * w0, a0[1] - 0.12, a0[2] + pz * w0], r0 = [a0[0] - px * w0, a0[1] - 0.12, a0[2] - pz * w0];
      const l1 = [a1[0] + px * w1, a1[1] - 0.12, a1[2] + pz * w1], r1 = [a1[0] - px * w1, a1[1] - 0.12, a1[2] - pz * w1];
      const col = (f + k) % 2 ? leaf : leaf2;
      for (const p of [a0, l0, l1, a0, l1, a1, a0, a1, r1, a0, r1, r0]) push(p, col);
    }
  }
  // coconuts
  for (let k = 0; k < 3; k++) {
    const a = k * 2.1;
    const cx = top[0] + 0.25 * Math.cos(a), cz = 0.25 * Math.sin(a), cy = top[1] - 0.25;
    const g = new THREE.OctahedronGeometry(0.17, 0);
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) push([p.getX(i) + cx, p.getY(i) + cy, p.getZ(i) + cz], nut);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
  return g;
}

export class Islands {
  readonly group = new THREE.Group();
  private meshes: { obj: THREE.Object3D; x: number; z: number }[] = [];
  constructor() {
    const mat = toonMaterial({ vertexColors: true });
    const palmMat = toonMaterial({ vertexColors: true, sway: true, translucent: 0.4 });
    const palmGeo = palmGeometry();
    const sand = new THREE.Color(0xf6dfa4), wetSand = new THREE.Color(0xe2c08a), grass = new THREE.Color(0x44b35a), grass2 = new THREE.Color(0x2f9150);
    const rock = new THREE.Color(0xa07a6a), rock2 = new THREE.Color(0x7d5f6e), reef = new THREE.Color(0xd8c89a);
    for (const is of ISLANDS) {
      const R = is.r * 1.9;
      const cell = Math.max(7, Math.min(26, is.r / 40));
      const n = Math.ceil((2 * R) / cell) + 1;
      const H = new Float32Array(n * n), X = new Float32Array(n * n), Z = new Float32Array(n * n);
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          // jitter the lattice so facets are irregular
          const jx = i > 0 && i < n - 1 ? (hash(i * 92.1 + j * 13.7 + is.seed) - 0.5) * 0.6 * cell : 0;
          const jz = j > 0 && j < n - 1 ? (hash(i * 41.3 + j * 77.9 + is.seed * 3) - 0.5) * 0.6 * cell : 0;
          const x = -R + i * cell + jx, z = -R + j * cell + jz;
          X[j * n + i] = x;
          Z[j * n + i] = z;
          H[j * n + i] = terrainHeight(is.x + x, is.z + z);
        }
      const v: number[] = [], col: number[] = [];
      const tri = (a: number, b: number, c: number) => {
        const ha = H[a], hb = H[b], hc = H[c];
        const hmax = Math.max(ha, hb, hc);
        if (hmax < -3) return;
        const mean = (ha + hb + hc) / 3;
        // slope from the face normal
        const ux = X[b] - X[a], uy = hb - ha, uz = Z[b] - Z[a];
        const vx = X[c] - X[a], vy = hc - ha, vz = Z[c] - Z[a];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const steep = 1 - Math.abs(ny) / Math.hypot(nx, ny, nz);
        const nse = vnoise((is.x + X[a]) / 60, (is.z + Z[a]) / 60, is.seed + 9);
        let k: THREE.Color;
        if (mean < -0.5) k = reef;
        else if (mean < 0.8) k = wetSand;
        else if (mean < 2.6 + 1.5 * nse) k = sand;
        else if (steep > 0.55 || mean > is.h * 0.82) k = nse > 0.5 ? rock : rock2;
        else k = nse > 0.45 ? grass : grass2;
        for (const q of [a, b, c]) {
          v.push(X[q], H[q], Z[q]);
          col.push(k.r, k.g, k.b);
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
      g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      const grp = new THREE.Group();
      grp.add(new THREE.Mesh(g, mat));
      // palms on low, gentle ground
      const mats: THREE.Matrix4[] = [];
      const tries = Math.floor(is.r * is.r * 0.0016) + 40;
      for (let t = 0; t < tries && mats.length < 900; t++) {
        const x = (hash(t * 3.1 + is.seed * 11) - 0.5) * 2 * R, z = (hash(t * 7.7 + is.seed * 5) - 0.5) * 2 * R;
        const h = terrainHeight(is.x + x, is.z + z);
        if (h < 1.6 || h > 28) continue;
        const hx = terrainHeight(is.x + x + 4, is.z + z) - h, hz = terrainHeight(is.x + x, is.z + z + 4) - h;
        if (Math.hypot(hx, hz) > 2.2) continue;
        if (vnoise((is.x + x) / 90, (is.z + z) / 90, 4) < 0.42 && h > 4) continue;
        const s = 0.75 + 0.5 * hash(t * 1.3 + is.seed);
        const m = new THREE.Matrix4().compose(
          new THREE.Vector3(x, h - 0.2, z),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(0, hash(t * 9.9) * 6.28, 0)),
          new THREE.Vector3(s, s, s),
        );
        mats.push(m);
      }
      if (mats.length) {
        const inst = new THREE.InstancedMesh(palmGeo, palmMat, mats.length);
        mats.forEach((m, i) => inst.setMatrixAt(i, m));
        inst.frustumCulled = false;
        grp.add(inst);
      }
      this.group.add(grp);
      this.meshes.push({ obj: grp, x: is.x, z: is.z });
    }
  }
  /** Place each island at its periodic image nearest the camera. */
  update(cam: THREE.Vector3) {
    for (const m of this.meshes) {
      m.obj.position.set(
        m.x + Math.round((cam.x - m.x) / WORLD_SIZE) * WORLD_SIZE,
        0,
        m.z + Math.round((cam.z - m.z) / WORLD_SIZE) * WORLD_SIZE,
      );
    }
  }
}
