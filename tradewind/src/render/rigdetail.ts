// Small things that show the air: the masthead vane, the ensign, and the telltales on the
// sails. All in the boat frame, driven by the apparent wind and the sail's simulated flow.

import * as THREE from 'three';
import { lambert, metal } from './environment';
import * as TX from './textures';

/** Masthead wind vane: points into the apparent wind, with fixed reference tabs. */
export class Windex {
  readonly group = new THREE.Group();
  private vane = new THREE.Group();
  private ang = 0;
  constructor(top: THREE.Vector3) {
    this.group.position.copy(top);
    const dark = lambert({ color: 0x20242c });
    const spindle = new THREE.CylinderGeometry(0.008, 0.008, 0.45, 4);
    spindle.translate(0, 0.22, 0);
    this.group.add(new THREE.Mesh(spindle, dark));
    // reference tabs, set for close-hauled on either tack
    for (const s of [-1, 1]) {
      const tab = new THREE.BoxGeometry(0.12, 0.05, 0.004);
      tab.translate(-0.38, 0.35, 0);
      const m = new THREE.Mesh(tab, lambert({ color: 0xe0563a }));
      const pivot = new THREE.Group();
      pivot.rotation.y = s * 0.55;
      pivot.add(m);
      this.group.add(pivot);
      const arm = new THREE.BoxGeometry(0.34, 0.006, 0.006);
      arm.translate(-0.2, 0.35, 0);
      pivot.add(new THREE.Mesh(arm, dark));
    }
    // the vane: arrow forward, fin aft
    const shaft = new THREE.BoxGeometry(0.7, 0.012, 0.012);
    shaft.translate(0.05, 0, 0);
    this.vane.add(new THREE.Mesh(shaft, dark));
    const head = new THREE.ConeGeometry(0.035, 0.12, 4);
    head.rotateZ(-Math.PI / 2);
    head.translate(0.45, 0, 0);
    this.vane.add(new THREE.Mesh(head, dark));
    const fin = new THREE.BufferGeometry();
    fin.setAttribute('position', new THREE.Float32BufferAttribute([-0.3, 0, 0, -0.12, 0, 0, -0.3, 0.14, 0, -0.3, 0, 0, -0.12, 0, 0, -0.3, -0.06, 0], 3));
    this.vane.add(new THREE.Mesh(fin, lambert({ color: 0xffc24a, side: THREE.DoubleSide })));
    this.vane.position.y = 0.46;
    this.group.add(this.vane);
  }
  /** air: apparent wind at the masthead, boat frame (where the air goes). */
  update(dt: number, air: THREE.Vector3) {
    if (Math.hypot(air.x, air.z) < 0.3) return;
    const want = Math.atan2(-air.z, -air.x); // into the wind
    let d = want - this.ang;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    this.ang += d * Math.min(1, dt * 8);
    this.vane.rotation.y = -this.ang;
  }
}

/** Cloth flag on a staff: a small verlet sheet in the apparent wind. */
export class Flag {
  readonly mesh: THREE.Mesh;
  private readonly cols = 7;
  private readonly rows = 5;
  private p: THREE.Vector3[] = [];
  private q: THREE.Vector3[] = [];
  private rest: [number, number, number][] = [];
  private pos: Float32Array;
  private t = 0;
  constructor(private hoistTop: THREE.Vector3, private hoistBot: THREE.Vector3, private fly = 0.5) {
    const C = this.cols, R = this.rows;
    const uv: number[] = [], idx: number[] = [];
    for (let r = 0; r < R; r++)
      for (let c = 0; c < C; c++) {
        const p = hoistBot.clone().lerp(hoistTop, r / (R - 1)).add(new THREE.Vector3(-(c / (C - 1)) * fly, 0, 0));
        this.p.push(p);
        this.q.push(p.clone());
        uv.push(c / (C - 1), r / (R - 1));
        if (r < R - 1 && c < C - 1) {
          const a = r * C + c;
          idx.push(a, a + 1, a + C + 1, a, a + C + 1, a + C);
        }
      }
    const link = (a: number, b: number) => this.rest.push([a, b, this.p[a].distanceTo(this.p[b])]);
    for (let r = 0; r < R; r++)
      for (let c = 0; c < C; c++) {
        const a = r * C + c;
        if (c < C - 1) link(a, a + 1);
        if (r < R - 1) link(a, a + C);
        if (r < R - 1 && c < C - 1) {
          link(a, a + C + 1);
          link(a + 1, a + C);
        }
      }
    this.pos = new Float32Array(C * R * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    this.mesh = new THREE.Mesh(g, lambert({ map: TX.ensign(), side: THREE.DoubleSide }));
    this.mesh.frustumCulled = false;
  }
  update(dt: number, air: THREE.Vector3, grav: THREE.Vector3) {
    const C = this.cols, R = this.rows;
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = Math.min(dt, 0.05) / n;
    for (let s = 0; s < n; s++) {
      this.t += h;
      for (let i = 0; i < this.p.length; i++) {
        const c = i % C;
        if (c === 0) {
          const r = Math.floor(i / C);
          this.p[i].copy(this.hoistBot).lerp(this.hoistTop, r / (R - 1));
          this.q[i].copy(this.p[i]);
          continue;
        }
        const p = this.p[i], q = this.q[i];
        const v = p.clone().sub(q).divideScalar(h);
        // drag toward the moving air, with the flutter a flag shows in a breeze
        const wv = air.clone();
        const sp = wv.length();
        const fl = 0.35 * sp * Math.sin(this.t * (6 + sp * 1.2) - c * 1.3 + Math.floor(i / C) * 0.4);
        wv.y += fl;
        const acc = wv.sub(v).multiplyScalar(5.0).add(grav);
        q.copy(p);
        p.addScaledVector(v, h * 0.995).addScaledVector(acc, h * h);
      }
      for (let it = 0; it < 4; it++)
        for (const [a, b, L] of this.rest) {
          const pa = this.p[a], pb = this.p[b];
          const d = pb.clone().sub(pa);
          const l = d.length() || 1;
          const k = (l - L) / l;
          const wa = a % C === 0 ? 0 : 0.5, wb = b % C === 0 ? 0 : 0.5;
          const sum = wa + wb || 1;
          pa.addScaledVector(d, (k * wa) / sum);
          pb.addScaledVector(d, (-k * wb) / sum);
        }
    }
    for (let i = 0; i < this.p.length; i++) {
      this.pos[i * 3] = this.p[i].x;
      this.pos[i * 3 + 1] = this.p[i].y;
      this.pos[i * 3 + 2] = this.p[i].z;
    }
    (this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }
}

interface Tell {
  sail: 'main' | 'jib';
  row: number; // strip index for the flow state
  vr: number; // cloth row of the attachment
  frac: number; // chord fraction of the attachment (0 luff .. 1 leech)
  side: number; // +1 / -1 relative to the cloth normal (0 = leech, both sides)
  pts: THREE.Vector3[];
  prev: THREE.Vector3[];
  color: number;
}

/**
 * Telltales: yarn on the jib luff (both sides) and the main leech. A leeward luff tell and a
 * leech tell stream aft while the flow is attached and twirl when the strip separates; a
 * windward luff tell lifts and dances when the sail is luffing.
 */
export class Telltales {
  readonly mesh: THREE.Mesh;
  private tells: Tell[] = [];
  private pos: Float32Array;
  private col: Float32Array;
  private readonly seg = 0.075;
  private readonly nodes = 4;
  private t = 0;
  constructor() {
    const add = (sail: 'main' | 'jib', row: number, vr: number, frac: number, side: number, color: number) => {
      const pts = Array.from({ length: this.nodes }, () => new THREE.Vector3());
      this.tells.push({ sail, row, vr, frac, side, pts, prev: pts.map((p) => p.clone()), color });
    };
    for (const r of [1, 3, 5]) {
      add('jib', r, r, 0.14, 1, 0x2fbf5a);
      add('jib', r, r, 0.14, -1, 0xd8343a);
    }
    for (const r of [2, 3, 4, 5, 6]) add('main', Math.min(6, r), r, 1.0, 0, 0xd8343a);
    const quads = this.tells.length * (this.nodes - 1);
    this.pos = new Float32Array(quads * 6 * 3);
    this.col = new Float32Array(quads * 6 * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    this.mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    this.mesh.frustumCulled = false;
    let o = 0;
    for (const t of this.tells) {
      const c = new THREE.Color(t.color);
      for (let k = 0; k < (this.nodes - 1) * 6; k++) {
        this.col[o++] = c.r;
        this.col[o++] = c.g;
        this.col[o++] = c.b;
      }
    }
  }

  private first = true;

  update(dt: number, sails: { main: Float32Array; jib: Float32Array; mainCols: number; jibCols: number }, flow: { mainAlpha: number[]; mainSep: number[]; jibAlpha: number[]; jibSep: number[] }, air: THREE.Vector3, grav: THREE.Vector3) {
    this.t += dt;
    const h = Math.min(dt, 1 / 30);
    const at = (P: Float32Array, cols: number, r: number, c: number) => new THREE.Vector3(P[(r * (cols + 1) + c) * 3], P[(r * (cols + 1) + c) * 3 + 1], P[(r * (cols + 1) + c) * 3 + 2]);
    let o = 0;
    for (const t of this.tells) {
      const P = t.sail === 'main' ? sails.main : sails.jib, cols = t.sail === 'main' ? sails.mainCols : sails.jibCols;
      const fc = t.frac * cols, c0 = Math.min(cols - 1, Math.floor(fc)), fr = fc - c0;
      const a = at(P, cols, t.vr, c0), b = at(P, cols, t.vr, c0 + 1);
      const anchor = a.clone().lerp(b, fr);
      const chord = at(P, cols, t.vr, cols).sub(at(P, cols, t.vr, 0)).normalize();
      const up = at(P, cols, Math.min(t.vr + 1, 7), c0).sub(at(P, cols, Math.max(t.vr - 1, 0), c0)).normalize();
      const nrm = new THREE.Vector3().crossVectors(chord, up).normalize();
      anchor.addScaledVector(nrm, 0.015 * t.side);
      const alpha = (t.sail === 'main' ? flow.mainAlpha : flow.jibAlpha)[t.row] ?? 0;
      const sep = (t.sail === 'main' ? flow.mainSep : flow.jibSep)[t.row] ?? 0;
      const aDeg = Math.abs(alpha) * 57.3;
      // which face is to windward: the one the air arrives at
      const windward = t.side !== 0 && nrm.clone().multiplyScalar(t.side).dot(air) < 0;
      let lively: number;
      if (t.side === 0) lively = sep > 0.3 || aDeg > 26 ? 1 : 0;
      else if (windward) lively = aDeg < 6 ? 1 : 0;
      else lively = sep > 0.3 || aDeg > 24 ? 1 : 0;
      const sp = Math.max(1.5, air.length());
      const stream = chord.clone().multiplyScalar(sp);
      const swirl = new THREE.Vector3(Math.sin(this.t * 17 + t.vr), Math.sin(this.t * 13.7 + t.vr * 2) + 0.6, Math.cos(this.t * 15.3 + t.vr)).multiplyScalar(sp * 0.9);
      const flowV = lively ? stream.multiplyScalar(-0.3).add(swirl) : stream;
      if (this.first) for (let k = 0; k < this.nodes; k++) t.pts[k].copy(anchor).addScaledVector(chord, k * this.seg), t.prev[k].copy(t.pts[k]);
      t.pts[0].copy(anchor);
      t.prev[0].copy(anchor);
      for (let k = 1; k < this.nodes; k++) {
        const p = t.pts[k], q = t.prev[k];
        const v = p.clone().sub(q).divideScalar(h);
        const acc = flowV.clone().sub(v).multiplyScalar(12).add(grav);
        q.copy(p);
        p.addScaledVector(v, h * 0.98).addScaledVector(acc, h * h);
      }
      for (let it = 0; it < 3; it++)
        for (let k = 1; k < this.nodes; k++) {
          const d = t.pts[k].clone().sub(t.pts[k - 1]);
          const l = d.length() || 1;
          t.pts[k].copy(t.pts[k - 1]).addScaledVector(d, this.seg / l);
        }
      // ribbon, broad face toward the sail normal
      for (let k = 0; k < this.nodes - 1; k++) {
        const A = t.pts[k], B = t.pts[k + 1];
        const w = up.clone().multiplyScalar(0.012);
        const q = [A.clone().add(w), B.clone().add(w), B.clone().sub(w), A.clone().add(w), B.clone().sub(w), A.clone().sub(w)];
        for (const v of q) {
          this.pos[o++] = v.x;
          this.pos[o++] = v.y;
          this.pos[o++] = v.z;
        }
      }
    }
    this.first = false;
    (this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }
}

export { metal };
