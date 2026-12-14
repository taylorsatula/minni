// The boat as drawn: the hull is the physics mesh itself; sails are the simulated cloth.

import * as THREE from 'three';
import { buildHull, sheerHeight, deckHalfBeam, HULL } from '../sim/hull';
import { RIG, MAIN_DESIGN, JIB_DESIGN, KEEL, RUDDER } from '../sim/boat';
import { toonMaterial, inked, sharedUniforms, outlineMaterial, addSmoothNormals } from './toon';
import { SKY_GLSL, TOON_GLSL } from './shaders';
import type { StateMsg } from '../sim/protocol';

const INK = 0x1a1030;

function hullMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...sharedUniforms },
    vertexShader: /* glsl */ `
      attribute float kind;
      varying vec3 vView;
      varying vec3 vLocal;
      varying float vKind;
      void main() {
        vec4 vp = modelViewMatrix * vec4(position, 1.0);
        vView = vp.xyz;
        vLocal = position;
        vKind = kind;
        gl_Position = projectionMatrix * vp;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vView;
      varying vec3 vLocal;
      varying float vKind;
      ${SKY_GLSL}
      ${TOON_GLSL}
      void main() {
        vec3 n = normalize(cross(dFdx(vView), dFdy(vView)));
        vec3 v = normalize(-vView);
        if (dot(n, v) < 0.0) n = -n;
        vec3 sunV = normalize(mat3(viewMatrix) * sunDir);
        vec3 base;
        if (vKind > 1.5) {
          // deck: warm cream with teak strakes toward the edges
          base = vec3(0.96, 0.90, 0.76);
          if (abs(vLocal.z) > 0.82 * (0.9 + 0.1 * smoothstep(-3.0, 3.0, vLocal.x))) base = vec3(0.72, 0.48, 0.32);
        } else {
          float y = vLocal.y;
          base = vec3(0.98, 0.97, 0.95);
          if (y < 0.34) base = vec3(0.12, 0.80, 0.78);
          if (y < 0.27) base = vec3(0.98, 0.97, 0.95);
          if (y < 0.10) base = vec3(1.0, 0.33, 0.62);
          if (y < 0.03) base = vec3(0.16, 0.10, 0.36);
        }
        vec3 c = toonLight(base, n, v, sunV);
        gl_FragColor = vec4(haze(c, transpose(mat3(viewMatrix)) * vView), 1.0);
      }
    `,
  });
}

function prism(a: THREE.Vector3, b: THREE.Vector3, ra: number, rb: number, sides = 6) {
  const g = new THREE.CylinderGeometry(rb, ra, a.distanceTo(b), sides, 1);
  const mid = a.clone().add(b).multiplyScalar(0.5);
  const dir = b.clone().sub(a).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  g.applyQuaternion(q);
  g.translate(mid.x, mid.y, mid.z);
  return g;
}

function finGeometry(root: number[], tip: number[], chordRoot: number, chordTip: number, thick: number) {
  // a tapered foil slab, leading edge forward (+x), centered on the quarter chord
  const v: number[] = [];
  const sec = (p: number[], c: number) => {
    const le = p[0] + 0.3 * c, te = p[0] - 0.7 * c;
    return [
      [le, p[1], 0],
      [le - 0.3 * c, p[1], thick / 2],
      [te, p[1], 0],
      [le - 0.3 * c, p[1], -thick / 2],
    ];
  };
  const A = sec(root, chordRoot), B = sec(tip, chordTip);
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    v.push(...A[i], ...B[i], ...B[j], ...A[i], ...B[j], ...A[j]);
  }
  v.push(...B[0], ...B[2], ...B[1], ...B[0], ...B[3], ...B[2]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  return g;
}

class SailMesh {
  readonly geo: THREE.BufferGeometry;
  readonly mesh: THREE.Mesh;
  readonly edges: THREE.LineSegments;
  private map: Int32Array;
  private edgeMap: Int32Array;
  constructor(rows: number, cols: number, colorAt: (r: number, c: number) => THREE.Color) {
    const quads = rows * cols;
    this.map = new Int32Array(quads * 6);
    const col = new Float32Array(quads * 6 * 3);
    const idx = (r: number, c: number) => r * (cols + 1) + c;
    let o = 0;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const a = idx(r, c), b = idx(r, c + 1), cc = idx(r + 1, c + 1), d = idx(r + 1, c);
        const k = colorAt(r, c);
        for (const v of [a, b, cc, a, cc, d]) {
          this.map[o] = v;
          col[o * 3] = k.r;
          col[o * 3 + 1] = k.g;
          col[o * 3 + 2] = k.b;
          o++;
        }
      }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(quads * 18), 3));
    this.geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = toonMaterial({ vertexColors: true, side: THREE.DoubleSide, translucent: 0.5, emissive: 0.22 });
    // the luff rides in the mast groove and the foot on the boom: let the spars win
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = 2;
    mat.polygonOffsetUnits = 2;
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    // outline along the sail's edges
    const e: number[] = [];
    for (let c = 0; c < cols; c++) e.push(idx(0, c), idx(0, c + 1), idx(rows, c), idx(rows, c + 1));
    for (let r = 0; r < rows; r++) e.push(idx(r, cols), idx(r + 1, cols), idx(r, 0), idx(r + 1, 0));
    // seams / battens
    for (let r = 1; r < rows; r++) for (let c = 0; c < cols; c++) e.push(idx(r, c), idx(r, c + 1));
    this.edgeMap = Int32Array.from(e);
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(e.length * 3), 3));
    this.edges = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x3a2a55, transparent: true, opacity: 0.55 }));
    this.edges.frustumCulled = false;
  }
  update(p: Float32Array) {
    const a = this.geo.getAttribute('position') as THREE.BufferAttribute;
    const arr = a.array as Float32Array;
    for (let i = 0; i < this.map.length; i++) {
      const v = this.map[i] * 3;
      arr[i * 3] = p[v];
      arr[i * 3 + 1] = p[v + 1];
      arr[i * 3 + 2] = p[v + 2];
    }
    a.needsUpdate = true;
    const ea = this.edges.geometry.getAttribute('position') as THREE.BufferAttribute;
    const ed = ea.array as Float32Array;
    for (let i = 0; i < this.edgeMap.length; i++) {
      const v = this.edgeMap[i] * 3;
      ed[i * 3] = p[v];
      ed[i * 3 + 1] = p[v + 1];
      ed[i * 3 + 2] = p[v + 2];
    }
    ea.needsUpdate = true;
  }
}

export class BoatView {
  readonly root = new THREE.Group();
  private boom = new THREE.Group();
  private rudder = new THREE.Group();
  private main: SailMesh;
  private jib: SailMesh;
  private crew = new THREE.Group();
  private crewTorso = new THREE.Group();
  private lines: THREE.LineSegments;
  private linePos: Float32Array;
  private fairlead = (side: number) => new THREE.Vector3(RIG.fairleadX, RIG.fairleadY, side * RIG.fairleadZ);

  constructor() {
    // hull (the physics mesh)
    const h = buildHull();
    const pos: number[] = [], kind: number[] = [];
    for (let t = 0; t < h.tris.length / 3; t++) {
      for (let k = 0; k < 3; k++) {
        const i = h.tris[t * 3 + k];
        pos.push(h.verts[i * 3], h.verts[i * 3 + 1], h.verts[i * 3 + 2]);
        kind.push(h.triKind[t]);
      }
    }
    const hg = new THREE.BufferGeometry();
    hg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    hg.setAttribute('kind', new THREE.Float32BufferAttribute(kind, 1));
    this.root.add(inked(hg, hullMaterial(), 0.02));

    // cabin trunk
    const cab = this.cabin();
    this.root.add(inked(cab, toonMaterial({ vertexColors: true }), 0.015));

    // keel fin and bulb
    const white = toonMaterial({ color: 0x2a1f4a });
    const keel = finGeometry(KEEL.root, KEEL.tip, 0.68, 0.5, 0.08);
    this.root.add(inked(keel, white, 0.012));
    const bulb = new THREE.SphereGeometry(1, 8, 5);
    bulb.scale(0.55, 0.13, 0.15);
    bulb.translate(-0.42, -1.3, 0);
    this.root.add(inked(bulb, white, 0.012));

    // rudder (rotates about its stock) and tiller
    const rb = finGeometry([0, 0, 0], [RUDDER.tip[0] - RUDDER.root[0], RUDDER.tip[1] - RUDDER.root[1], 0], 0.36, 0.26, 0.04);
    this.rudder.position.set(RUDDER.root[0], RUDDER.root[1], 0);
    this.rudder.add(inked(rb, white, 0.01));
    const stockTop = sheerHeight(0) - RUDDER.root[1] + 0.08;
    const stock = prism(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, stockTop, 0), 0.03, 0.03);
    this.rudder.add(new THREE.Mesh(stock, toonMaterial({ color: 0x5a3a2a })));
    const tiller = prism(new THREE.Vector3(0, stockTop, 0), new THREE.Vector3(1.25, stockTop + 0.18, 0), 0.035, 0.025);
    this.rudder.add(inked(tiller, toonMaterial({ color: 0xc8874f }), 0.008));
    this.root.add(this.rudder);

    // mast and boom
    const spar = toonMaterial({ color: 0xd8d4e8 });
    const mast = prism(new THREE.Vector3(RIG.mastX, RIG.mastBase, 0), new THREE.Vector3(RIG.mastX, RIG.mastTop, 0), 0.07, 0.045);
    this.root.add(inked(mast, spar, 0.008));
    const spreader = prism(new THREE.Vector3(RIG.mastX - 0.05, 5.6, -0.7), new THREE.Vector3(RIG.mastX - 0.05, 5.6, 0.7), 0.02, 0.02, 4);
    this.root.add(new THREE.Mesh(spreader, spar));
    const boomG = prism(new THREE.Vector3(0, 0, 0), new THREE.Vector3(-RIG.boomLen - 0.1, 0, 0), 0.06, 0.05);
    this.boom.add(inked(boomG, spar, 0.008));
    this.boom.position.set(RIG.mastX - 0.05, MAIN_DESIGN.luffBottom[1] - 0.075, 0);
    this.root.add(this.boom);

    // sails: off-white cloth with vaporwave stripes
    const cream = new THREE.Color(0xfff6ea), pink = new THREE.Color(0xff4f9a), teal = new THREE.Color(0x19d3c5), sun = new THREE.Color(0xffb347);
    this.main = new SailMesh(MAIN_DESIGN.rows, MAIN_DESIGN.cols, (r, c) => {
      // a sunset stripe climbing toward the leech
      if (r === 1 && c >= 2) return pink;
      if (r === 2 && c >= 3) return sun;
      if (r === 3 && c >= 4) return teal;
      return cream;
    });
    this.jib = new SailMesh(JIB_DESIGN.rows, JIB_DESIGN.cols, (r) => (r === 0 ? teal : cream));
    this.root.add(this.main.mesh, this.main.edges, this.jib.mesh, this.jib.edges);

    // crew
    this.buildCrew();
    this.root.add(this.crew);

    // standing and running rigging
    const segs = 14;
    this.linePos = new Float32Array(segs * 2 * 3 * 4);
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(this.linePos, 3));
    this.lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: INK }));
    this.lines.frustumCulled = false;
    this.root.add(this.lines);
    void outlineMaterial;
    void addSmoothNormals;
  }

  private cabin() {
    // trapezoid trunk on the deck, with a sloped front
    const x0 = -0.9, x1 = 1.55, x2 = 2.0;
    const tAt = (x: number) => (x - HULL.xStern) / (HULL.xBow - HULL.xStern);
    const yDeck = (x: number) => sheerHeight(tAt(x)) - 0.03;
    const w = (x: number) => Math.min(0.78, deckHalfBeam(tAt(x)) - 0.32);
    const top = 0.34;
    const P = [
      [x0, yDeck(x0), -w(x0)], [x0, yDeck(x0), w(x0)], [x2, yDeck(x2), w(x2) * 0.75], [x2, yDeck(x2), -w(x2) * 0.75],
      [x0, yDeck(x0) + top, -w(x0) + 0.08], [x0, yDeck(x0) + top, w(x0) - 0.08], [x1, yDeck(x1) + top - 0.03, w(x1) * 0.8 - 0.08], [x1, yDeck(x1) + top - 0.03, -w(x1) * 0.8 + 0.08],
    ];
    const quads = [[0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7], [4, 5, 6, 7]];
    const v: number[] = [], col: number[] = [];
    const cTop = new THREE.Color(0xf5efe0), cSide = new THREE.Color(0xfffcf5);
    for (const [a, b, c, d] of quads) {
      const cc = a === 4 ? cTop : cSide;
      for (const i of [a, b, c, a, c, d]) {
        v.push(...P[i]);
        col.push(cc.r, cc.g, cc.b);
      }
    }
    // portholes as dark quads on each side
    for (const s of [-1, 1]) {
      for (const px of [-0.4, 0.3, 0.95]) {
        const y = yDeck(px) + 0.17, z = s * (w(px) - 0.02 + 0.005);
        const q = [[px - 0.16, y - 0.05, z], [px + 0.16, y - 0.05, z], [px + 0.16, y + 0.05, z], [px - 0.16, y + 0.05, z]];
        for (const i of [0, 1, 2, 0, 2, 3]) {
          v.push(...q[i]);
          col.push(0.12, 0.1, 0.3);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    return g;
  }

  private buildCrew() {
    const skin = toonMaterial({ color: 0xc98b62 });
    const jacket = toonMaterial({ color: 0xff5fa2 });
    const pants = toonMaterial({ color: 0x2b3d8f });
    const cap = toonMaterial({ color: 0x19d3c5 });
    // seated on the rail: hips at origin, legs into the cockpit
    const legs = new THREE.BoxGeometry(0.5, 0.16, 0.34);
    legs.translate(0.2, 0.02, 0);
    this.crew.add(inked(legs, pants, 0.01));
    const torso = new THREE.BoxGeometry(0.26, 0.55, 0.36);
    torso.translate(0, 0.3, 0);
    this.crewTorso.add(inked(torso, jacket, 0.01));
    const head = new THREE.IcosahedronGeometry(0.13, 0);
    head.translate(0, 0.7, 0);
    this.crewTorso.add(inked(head, skin, 0.008));
    const capG = new THREE.CylinderGeometry(0.12, 0.13, 0.08, 7);
    capG.translate(0, 0.8, 0);
    this.crewTorso.add(inked(capG, cap, 0.008));
    const brim = new THREE.BoxGeometry(0.16, 0.02, 0.16);
    brim.translate(0.13, 0.77, 0);
    this.crewTorso.add(new THREE.Mesh(brim, cap));
    const arm = new THREE.BoxGeometry(0.42, 0.09, 0.09);
    arm.translate(0.2, 0.42, 0);
    this.crewTorso.add(inked(arm, jacket, 0.008));
    this.crew.add(this.crewTorso);
  }

  update(s: StateMsg) {
    this.root.position.set(s.origin[0], s.origin[1], s.origin[2]);
    this.root.quaternion.set(s.quat[0], s.quat[1], s.quat[2], s.quat[3]);
    this.boom.rotation.y = s.boom;
    this.rudder.rotation.y = s.rudder;
    this.main.update(s.main);
    this.jib.update(s.jib);
    // crew sits on the windward rail, leaning out as they hike
    const side = Math.sign(s.crew[2]) || 1;
    const out = Math.min(1, Math.abs(s.crew[2]) / 1.15);
    this.crew.position.set(s.crew[0], 0.66, s.crew[2] * 0.85);
    this.crew.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    this.crewTorso.rotation.z = 0;
    this.crewTorso.rotation.x = 0;
    this.crew.rotation.z = 0;
    this.crewTorso.rotation.set(0, 0, 0);
    // lean outboard: in crew frame the outboard direction is -x after the yaw above
    this.crewTorso.rotation.z = out * 0.75;
    this.updateLines(s);
  }

  private updateLines(s: StateMsg) {
    const L = this.linePos;
    let o = 0;
    const seg = (a: THREE.Vector3 | number[], b: THREE.Vector3 | number[]) => {
      const A = a instanceof THREE.Vector3 ? [a.x, a.y, a.z] : a, B = b instanceof THREE.Vector3 ? [b.x, b.y, b.z] : b;
      L[o++] = A[0]; L[o++] = A[1]; L[o++] = A[2];
      L[o++] = B[0]; L[o++] = B[1]; L[o++] = B[2];
    };
    const mx = RIG.mastX;
    seg(RIG.stemhead, RIG.forestayTop);
    seg([mx, RIG.mastTop, 0], [HULL.xStern + 0.05, sheerHeight(0) + 0.02, 0]);
    for (const z of [-1, 1]) {
      seg([mx, 8.9, 0], [mx - 0.05, 5.6, z * 0.7]);
      seg([mx - 0.05, 5.6, z * 0.7], [mx - 0.25, 0.8, z * 1.18]);
      seg([mx, 5.6, 0], [mx - 0.25, 0.8, z * 1.18]);
    }
    // mainsheet: boom end to traveler
    const b = s.boom;
    const be = new THREE.Vector3(mx - 0.05 - RIG.boomLen * Math.cos(b), MAIN_DESIGN.luffBottom[1] - 0.05, RIG.boomLen * Math.sin(b));
    const tr = new THREE.Vector3(RIG.travelerX, RIG.travelerY + 0.1, 0);
    seg(be, tr);
    seg(be.clone().add(new THREE.Vector3(0.05, 0, 0)), tr.clone().add(new THREE.Vector3(0.05, 0, 0)));
    // jib sheets from the clew
    const C = JIB_DESIGN.cols;
    const ci = C * 3; // row 0, col C
    const clew = new THREE.Vector3(s.jib[ci], s.jib[ci + 1], s.jib[ci + 2]);
    for (const side of [-1, 1]) {
      const f = this.fairlead(side);
      const len = side > 0 ? s.jibClewSheet[1] : s.jibClewSheet[0];
      const d = clew.distanceTo(f);
      const slack = Math.max(0, len - d);
      const sag = Math.min(0.8, Math.sqrt(Math.max(0, slack) * d * 0.4));
      const n = 3;
      let prev = clew.clone();
      for (let k = 1; k <= n; k++) {
        const t = k / n;
        const p = clew.clone().lerp(f, t);
        p.y -= sag * 4 * t * (1 - t);
        p.y = Math.max(p.y, 0.86);
        seg(prev, p);
        prev = p;
      }
    }
    while (o < L.length) L[o++] = 0;
    (this.lines.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }
}
