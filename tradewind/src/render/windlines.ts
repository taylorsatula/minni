// Wind made visible: streaks carried by the simulated air (resolved flow + gusts + the
// log-law profile), the way spray and haze show it. They go where the wind goes.

import * as THREE from 'three';
import type { ReadyMsg } from '../sim/protocol';

export class WindSampler {
  u: Float32Array;
  v: Float32Array;
  readonly n: number;
  readonly cell: number;
  readonly tu: Float32Array;
  readonly tv: Float32Array;
  readonly tn: number;
  readonly tcell: number;
  turbOff = [0, 0];
  z0 = 2e-4;
  mean = 6;
  constructor(info: ReadyMsg) {
    this.n = info.wind.n;
    this.cell = info.wind.L / info.wind.n;
    this.u = new Float32Array(this.n * this.n);
    this.v = new Float32Array(this.n * this.n);
    this.tu = info.wind.tu;
    this.tv = info.wind.tv;
    this.tn = info.wind.tn;
    this.tcell = info.wind.tL / info.wind.tn;
  }
  setGrid(u: Float32Array, v: Float32Array) {
    this.u = u;
    this.v = v;
    let s = 0;
    for (let i = 0; i < u.length; i++) s += Math.hypot(u[i], v[i]);
    this.mean = s / u.length;
  }
  private bil(f: Float32Array, n: number, x: number, z: number) {
    let u = x, v = z;
    u -= Math.floor(u / n) * n;
    v -= Math.floor(v / n) * n;
    let i0 = Math.floor(u), j0 = Math.floor(v);
    if (i0 >= n) i0 = n - 1;
    if (j0 >= n) j0 = n - 1;
    const fu = u - i0, fv = v - j0, i1 = (i0 + 1) % n, j1 = (j0 + 1) % n;
    return (f[j0 * n + i0] * (1 - fu) + f[j0 * n + i1] * fu) * (1 - fv) + (f[j1 * n + i0] * (1 - fu) + f[j1 * n + i1] * fu) * fv;
  }
  /** Wind at height y above the sea, m/s, into out = [x, z]. */
  at(x: number, y: number, z: number, out: number[]) {
    const ux = this.bil(this.u, this.n, x / this.cell, z / this.cell), uz = this.bil(this.v, this.n, x / this.cell, z / this.cell);
    const sp = Math.hypot(ux, uz);
    const us = (0.41 * sp) / Math.log(10 / this.z0);
    const a = sp > 1e-3 ? ux / sp : 1, b = sp > 1e-3 ? uz / sp : 0;
    const tx = (x - this.turbOff[0]) / this.tcell, tz = (z - this.turbOff[1]) / this.tcell;
    const tl = 2.4 * us * this.bil(this.tu, this.tn, tx, tz), tt = 1.9 * us * this.bil(this.tv, this.tn, tx, tz);
    const f = Math.log(Math.max(y, 2 * this.z0) / this.z0) / Math.log(10 / this.z0);
    out[0] = (ux + a * tl - b * tt) * f;
    out[1] = (uz + b * tl + a * tt) * f;
    return out;
  }
}

interface Streak {
  pts: Float32Array; // M * 3, newest first
  count: number;
  age: number;
  life: number;
  x: number;
  y: number;
  z: number;
  phase: number;
}

export class WindLines {
  readonly mesh: THREE.Mesh;
  private streaks: Streak[] = [];
  private readonly M = 22;
  private pos: Float32Array;
  private alpha: Float32Array;
  private sampleClock = 0;
  private tmp = [0, 0];
  constructor(private wind: WindSampler, count = 44) {
    const M = this.M;
    for (let i = 0; i < count; i++) this.streaks.push({ pts: new Float32Array(M * 3), count: 0, age: 0, life: 0, x: 0, y: 0, z: 0, phase: Math.random() * 6.28 });
    this.pos = new Float32Array(count * M * 2 * 3);
    this.alpha = new Float32Array(count * M * 2);
    const idx: number[] = [];
    for (let s = 0; s < count; s++)
      for (let k = 0; k < M - 1; k++) {
        const a = (s * M + k) * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1));
    g.setIndex(idx);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute float alpha;
        varying float vA;
        void main() { vA = alpha; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        varying float vA;
        void main() { gl_FragColor = vec4(1.0, 0.99, 0.97, vA); }
      `,
    });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
  }

  private spawn(s: Streak, around: THREE.Vector3, upwind: number[]) {
    const r = 14 + Math.random() * 70;
    const a = Math.random() * Math.PI * 2;
    // bias spawning upwind so streaks drift through the view; keep them low over the water
    s.x = around.x + Math.cos(a) * r + upwind[0] * 25;
    s.z = around.z + Math.sin(a) * r + upwind[1] * 25;
    s.y = 0.6 + Math.pow(Math.random(), 2) * 7;
    s.age = 0;
    s.life = 2.5 + Math.random() * 3.5;
    s.count = 0;
  }

  update(dt: number, around: THREE.Vector3, cam: THREE.Vector3) {
    const w = this.tmp;
    this.wind.at(around.x, 10, around.z, w);
    const sp = Math.hypot(w[0], w[1]) || 1;
    const up = [-w[0] / sp, -w[1] / sp];
    this.sampleClock += dt;
    const sample = this.sampleClock >= 1 / 30;
    if (sample) this.sampleClock = 0;
    const M = this.M;
    for (const s of this.streaks) {
      s.age += dt;
      if (s.age > s.life || s.count === 0 && s.life === 0) this.spawn(s, around, up);
      this.wind.at(s.x, s.y, s.z, w);
      // a little curl as gusts roll the air
      const cx = Math.sin(s.age * 2.2 + s.phase) * 0.35 * Math.hypot(w[0], w[1]) * 0.25;
      s.x += w[0] * dt - w[1] / (Math.hypot(w[0], w[1]) || 1) * cx * dt;
      s.z += w[1] * dt + w[0] / (Math.hypot(w[0], w[1]) || 1) * cx * dt;
      s.y += Math.sin(s.age * 1.3 + s.phase) * 0.15 * dt;
      if (sample) {
        s.pts.copyWithin(3, 0, (M - 1) * 3);
        s.pts[0] = s.x;
        s.pts[1] = s.y;
        s.pts[2] = s.z;
        s.count = Math.min(M, s.count + 1);
      } else {
        s.pts[0] = s.x;
        s.pts[1] = s.y;
        s.pts[2] = s.z;
      }
    }
    // ribbons facing the camera
    const P = this.pos, A = this.alpha;
    let o = 0;
    for (let si = 0; si < this.streaks.length; si++) {
      const s = this.streaks[si];
      const life = Math.min(1, s.age / 0.6) * Math.min(1, (s.life - s.age) / 0.8);
      for (let k = 0; k < M; k++) {
        const kk = Math.min(k, Math.max(0, s.count - 1));
        const p = kk * 3, q = Math.min(kk + 1, Math.max(0, s.count - 1)) * 3, r = Math.max(kk - 1, 0) * 3;
        const tx = s.pts[r] - s.pts[q], ty = s.pts[r + 1] - s.pts[q + 1], tz = s.pts[r + 2] - s.pts[q + 2];
        const vx = cam.x - s.pts[p], vy = cam.y - s.pts[p + 1], vz = cam.z - s.pts[p + 2];
        let nx = ty * vz - tz * vy, ny = tz * vx - tx * vz, nz = tx * vy - ty * vx;
        const nl = Math.hypot(nx, ny, nz) || 1;
        const dist = Math.hypot(vx, vy, vz);
        const t = k / (M - 1);
        const wdt = (0.035 + 0.0025 * dist) * Math.sin(Math.PI * Math.min(1, t * 1.15 + 0.05));
        nx = (nx / nl) * wdt;
        ny = (ny / nl) * wdt;
        nz = (nz / nl) * wdt;
        const near = Math.min(1, Math.max(0, (dist - 6) / 10));
        const a = k < s.count ? life * (1 - t) * 0.6 * near * (1 - Math.min(1, dist / 140)) : 0;
        P[o * 3] = s.pts[p] + nx; P[o * 3 + 1] = s.pts[p + 1] + ny; P[o * 3 + 2] = s.pts[p + 2] + nz; A[o] = a; o++;
        P[o * 3] = s.pts[p] - nx; P[o * 3 + 1] = s.pts[p + 1] - ny; P[o * 3 + 2] = s.pts[p + 2] - nz; A[o] = a; o++;
      }
    }
    const g = this.mesh.geometry;
    (g.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (g.getAttribute('alpha') as THREE.BufferAttribute).needsUpdate = true;
  }
}
