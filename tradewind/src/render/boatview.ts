// The boat as drawn: the hull is the physics mesh itself; sails are the simulated cloth.

import * as THREE from 'three';
import { buildHull, sheerHeight, deckHalfBeam, HULL } from '../sim/hull';
import { RIG, MAIN_DESIGN, JIB_DESIGN, KEEL, RUDDER } from '../sim/boat';
import { lambert, metal } from './environment';
import { Crew } from './crew';
import { Windex, Flag, Telltales } from './rigdetail';
import { BOAT_LAYER } from './boatshadow';
import * as TX from './textures';
import type { StateMsg } from '../sim/protocol';

const tAt = (x: number) => (x - HULL.xStern) / (HULL.xBow - HULL.xStern);
const deckY = (x: number) => sheerHeight(Math.max(0, Math.min(1, tAt(x))));
const deckZ = (x: number) => deckHalfBeam(Math.max(0, Math.min(1, tAt(x))));

function prism(a: THREE.Vector3, b: THREE.Vector3, ra: number, rb: number, sides = 6) {
  const g = new THREE.CylinderGeometry(rb, ra, a.distanceTo(b), sides, 1);
  const mid = a.clone().add(b).multiplyScalar(0.5);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  g.applyQuaternion(q);
  g.translate(mid.x, mid.y, mid.z);
  return g;
}
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

function finGeometry(root: number[], tip: number[], chordRoot: number, chordTip: number, thick: number) {
  const v: number[] = [];
  const sec = (p: number[], c: number) => {
    const le = p[0] + 0.3 * c, te = p[0] - 0.7 * c;
    return [[le, p[1], 0], [le - 0.3 * c, p[1], thick / 2], [te, p[1], 0], [le - 0.3 * c, p[1], -thick / 2]];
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

/** A tube through a polyline, re-shaped every frame (sheets). */
class RopeMesh {
  readonly mesh: THREE.Mesh;
  private pos: Float32Array;
  constructor(private n: number, private r: number, mat: THREE.Material, private sides = 5) {
    const verts = (n + 1) * sides;
    this.pos = new Float32Array(verts * 3);
    const uv = new Float32Array(verts * 2);
    const idx: number[] = [];
    for (let i = 0; i <= n; i++)
      for (let k = 0; k < sides; k++) {
        uv[(i * sides + k) * 2] = i * 0.6;
        uv[(i * sides + k) * 2 + 1] = k / sides;
        if (i < n) {
          const a = i * sides + k, b = i * sides + ((k + 1) % sides), c = a + sides, d = b + sides;
          idx.push(a, c, b, b, c, d);
        }
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
  }
  set(pts: THREE.Vector3[]) {
    const n = this.n, s = this.sides;
    const t = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i <= n; i++) {
      const p = pts[Math.min(i, pts.length - 1)];
      const p0 = pts[Math.max(i - 1, 0)], p1 = pts[Math.min(i + 1, pts.length - 1)];
      t.copy(p1).sub(p0).normalize();
      a.crossVectors(t, Math.abs(t.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : up).normalize();
      b.crossVectors(t, a);
      for (let k = 0; k < s; k++) {
        const ang = (k / s) * Math.PI * 2, c = Math.cos(ang) * this.r, sn = Math.sin(ang) * this.r;
        const o = (i * s + k) * 3;
        this.pos[o] = p.x + a.x * c + b.x * sn;
        this.pos[o + 1] = p.y + a.y * c + b.y * sn;
        this.pos[o + 2] = p.z + a.z * c + b.z * sn;
      }
    }
    (this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }
}

/** Points along a hanging rope from a to b with a given slack (parabolic sag). */
function hang(a: THREE.Vector3, b: THREE.Vector3, slack: number, n: number, floorY = -1e9) {
  const d = a.distanceTo(b);
  const sag = Math.min(0.9, Math.sqrt(Math.max(0, slack) * d * 0.375));
  const out: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const p = a.clone().lerp(b, t);
    p.y = Math.max(floorY, p.y - sag * 4 * t * (1 - t));
    out.push(p);
  }
  return out;
}

class SailMesh {
  readonly geo: THREE.BufferGeometry;
  readonly mesh: THREE.Mesh;
  constructor(rows: number, cols: number, tex: THREE.Texture) {
    const nv = (rows + 1) * (cols + 1);
    const uv = new Float32Array(nv * 2);
    const idx: number[] = [];
    const id = (r: number, c: number) => r * (cols + 1) + c;
    for (let r = 0; r <= rows; r++)
      for (let c = 0; c <= cols; c++) {
        uv[id(r, c) * 2] = c / cols;
        uv[id(r, c) * 2 + 1] = r / rows;
        if (r < rows && c < cols) idx.push(id(r, c), id(r, c + 1), id(r + 1, c + 1), id(r, c), id(r + 1, c + 1), id(r + 1, c));
      }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nv * 3), 3));
    this.geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    this.geo.setIndex(idx);
    // thin Dacron lets light through: the shaded side still glows with the cloth's own colour
    const mat = lambert({ map: tex, side: THREE.DoubleSide, emissive: 0xfff3e0, emissiveIntensity: 0.55 });
    mat.emissiveMap = tex;
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = 2;
    mat.polygonOffsetUnits = 2;
    mat.shadowSide = THREE.DoubleSide;
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
  }
  update(p: Float32Array) {
    const a = this.geo.getAttribute('position') as THREE.BufferAttribute;
    (a.array as Float32Array).set(p);
    a.needsUpdate = true;
  }
}

export class BoatView {
  readonly root = new THREE.Group();
  private boom = new THREE.Group();
  private rudder = new THREE.Group();
  private main: SailMesh;
  private jib: SailMesh;
  readonly crew = new Crew();
  private rigging: THREE.LineSegments;
  private rigPos: Float32Array;
  private ropes: RopeMesh[] = [];
  private tillerLen = 1.25;
  /** The vane sees stronger air than the deck (log profile, ~10 m vs ~2 m). */
  mastAirScale = 1.25;
  private windex!: Windex;
  private flag!: Flag;
  private tells!: Telltales;
  private stockTop = 0;

  constructor() {
    const gel = TX.gelcoat(), teakT = TX.teak(), alu = TX.aluminium();
    const white = lambert({ map: gel, vertexColors: true });
    const whiteBox = lambert({ map: gel });
    const dark = lambert({ color: 0x2a2f38 });
    const teak = lambert({ map: teakT });
    const teakDark = lambert({ map: teakT, color: 0xe8d2b8 });
    const spar = lambert({ map: alu });
    const steel = metal(0xc8ced4, 80);
    const winchMat = metal(0xd2d7dc, 110);
    const black = lambert({ color: 0x1b2430 });

    // hull (the physics mesh), painted: antifouling, boot stripe and cove stripe on the
    // topsides, the name on the transom, moulded non-skid on deck
    const h = buildHull();
    const yMin = -0.45, yMax = 1.0;
    const sides = { p: [] as number[], uv: [] as number[] }, deck = { p: [] as number[], uv: [] as number[] }, tr = { p: [] as number[], uv: [] as number[] };
    let tz = 0, ty0 = 9, ty1 = -9;
    for (let t = 0; t < h.tris.length / 3; t++)
      if (h.triKind[t] === 1)
        for (let k = 0; k < 3; k++) {
          const i = h.tris[t * 3 + k];
          tz = Math.max(tz, Math.abs(h.verts[i * 3 + 2]));
          ty0 = Math.min(ty0, h.verts[i * 3 + 1]);
          ty1 = Math.max(ty1, h.verts[i * 3 + 1]);
        }
    for (let t = 0; t < h.tris.length / 3; t++) {
      const kind = h.triKind[t];
      const B = kind === 2 ? deck : kind === 1 ? tr : sides;
      for (let k = 0; k < 3; k++) {
        const i = h.tris[t * 3 + k];
        const x = h.verts[i * 3], y = h.verts[i * 3 + 1], z = h.verts[i * 3 + 2];
        B.p.push(x, y, z);
        if (kind === 2) B.uv.push(x / 1.3, z / 1.3);
        else if (kind === 1) B.uv.push(0.5 + z / (2 * tz) * 0.92, 0.12 + ((y - ty0) / (ty1 - ty0)) * 0.76);
        else B.uv.push((x - HULL.xStern) / (HULL.xBow - HULL.xStern), (y - yMin) / (yMax - yMin));
      }
    }
    const mk = (B: { p: number[]; uv: number[] }, mat: THREE.Material) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(B.p, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(B.uv, 2));
      this.root.add(new THREE.Mesh(g, mat));
    };
    const sheerAt = (u: number) => sheerHeight(u);
    mk(sides, lambert({ map: TX.hullPaint(sheerAt, yMin, yMax) }));
    mk(tr, lambert({ map: TX.transomName('TRADEWIND', 'KALEA') }));
    mk(deck, lambert({ map: TX.nonskid() }));

    // teak toe rails along the sheer
    for (const s of [-1, 1]) {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 24; i++) {
        const x = HULL.xStern + 0.05 + (i / 24) * (HULL.xBow - HULL.xStern - 0.15);
        pts.push(V(x, deckY(x) + 0.03, s * (deckZ(x) - 0.03)));
      }
      const rail = new RopeMesh(24, 0.035, teak, 4);
      rail.set(pts);
      this.root.add(rail.mesh);
    }

    // cabin trunk with portlights, companionway and handrails
    this.root.add(this.cabin(white, whiteBox, teak, black));
    // cockpit: coamings, benches, teak sole
    const cx0 = -3.25, cx1 = -0.95;
    for (const s of [-1, 1]) {
      const zc = s * 0.8;
      const co = new THREE.BoxGeometry(cx1 - cx0, 0.26, 0.05);
      co.translate((cx0 + cx1) / 2, deckY(-2) + 0.13, zc);
      this.root.add(new THREE.Mesh(co, whiteBox));
      const bench = new THREE.BoxGeometry(cx1 - cx0 - 0.3, 0.05, 0.38);
      bench.translate((cx0 + cx1) / 2 + 0.1, deckY(-2) + 0.04, s * 0.58);
      this.root.add(new THREE.Mesh(bench, teak));
    }
    const sole = new THREE.BoxGeometry(cx1 - cx0 - 0.2, 0.02, 0.75);
    sole.translate((cx0 + cx1) / 2, deckY(-2) + 0.005, 0);
    this.root.add(new THREE.Mesh(sole, teakDark));
    // primary winches on the coamings, halyard winches by the mast
    const winch = (x: number, y: number, z: number, r = 0.075) => {
      const g = new THREE.CylinderGeometry(r * 0.85, r, r * 1.6, 8);
      g.translate(x, y + r * 0.8, z);
      this.root.add(new THREE.Mesh(g, winchMat));
    };
    for (const s of [-1, 1]) {
      winch(-1.45, deckY(-2) + 0.26, s * 0.8);
      winch(0.55, deckY(0.5) + 0.37, s * 0.3, 0.05);
    }

    // stanchions, lifelines and pulpits
    const stX = [2.35, 1.0, -0.4, -1.8, -2.95];
    const top1 = 0.6, mid = 0.32;
    const lifeTop: THREE.Vector3[][] = [[], []], lifeMid: THREE.Vector3[][] = [[], []];
    for (const [si, s] of [[0, -1], [1, 1]] as [number, number][]) {
      for (const x of stX) {
        const b = V(x, deckY(x), s * (deckZ(x) - 0.07));
        const tp = V(x, deckY(x) + top1, s * (deckZ(x) - 0.04));
        this.root.add(new THREE.Mesh(prism(b, tp, 0.014, 0.012, 5), steel));
        lifeTop[si].push(tp);
        lifeMid[si].push(V(x, deckY(x) + mid, s * (deckZ(x) - 0.055)));
      }
    }
    // bow pulpit: a hoop around the stem
    const bow: THREE.Vector3[] = [];
    for (let i = 0; i <= 8; i++) {
      const a = -Math.PI / 2 + (i / 8) * Math.PI;
      bow.push(V(3.05 + 0.5 * Math.cos(a), deckY(3.3) + top1 + 0.05, 0.42 * Math.sin(a)));
    }
    const stern: THREE.Vector3[] = [];
    for (let i = 0; i <= 8; i++) {
      const a = Math.PI / 2 + (i / 8) * Math.PI;
      stern.push(V(-3.2 + 0.35 * Math.cos(a), deckY(-3.4) + top1, 0.85 * Math.sin(a)));
    }
    const tube = (pts: THREE.Vector3[], r: number, mat: THREE.Material) => {
      const t = new RopeMesh(pts.length - 1, r, mat, 5);
      t.set(pts);
      this.root.add(t.mesh);
    };
    tube(bow, 0.016, steel);
    tube(stern, 0.016, steel);
    for (const p of [bow[0], bow[8], V(3.3, deckY(3.3) + top1 + 0.05, 0)]) this.root.add(new THREE.Mesh(prism(V(p.x, deckY(p.x), p.z), p, 0.014, 0.014, 5), steel));
    for (const p of [stern[0], stern[8], stern[4]]) this.root.add(new THREE.Mesh(prism(V(p.x, deckY(p.x), p.z * 0.95), p, 0.014, 0.014, 5), steel));
    for (const si of [0, 1]) {
      const s = si ? 1 : -1;
      const fwd = s < 0 ? bow[0] : bow[8], aft = s < 0 ? stern[8] : stern[0];
      tube([fwd, ...lifeTop[si], aft], 0.006, steel);
      tube([fwd.clone().setY(fwd.y - 0.28), ...lifeMid[si], aft.clone().setY(aft.y - 0.28)], 0.006, steel);
    }

    // keel fin and bulb
    const lead = lambert({ color: 0x24375c });
    this.root.add(new THREE.Mesh(finGeometry(KEEL.root, KEEL.tip, 0.68, 0.5, 0.08), lead));
    const bulb = new THREE.SphereGeometry(1, 8, 5);
    bulb.scale(0.55, 0.13, 0.15);
    bulb.translate(-0.42, -1.3, 0);
    this.root.add(new THREE.Mesh(bulb, lead));

    // rudder on its stock, tiller
    const rb = finGeometry([0, 0, 0], [RUDDER.tip[0] - RUDDER.root[0], RUDDER.tip[1] - RUDDER.root[1], 0], 0.36, 0.26, 0.04);
    this.rudder.position.set(RUDDER.root[0], RUDDER.root[1], 0);
    this.rudder.add(new THREE.Mesh(rb, lead));
    this.stockTop = deckY(-3.3) - RUDDER.root[1] + 0.12;
    this.rudder.add(new THREE.Mesh(prism(V(0, 0, 0), V(0, this.stockTop, 0), 0.03, 0.03), steel));
    this.rudder.add(new THREE.Mesh(prism(V(0, this.stockTop, 0), V(this.tillerLen, this.stockTop + 0.16, 0), 0.03, 0.022), teak));
    this.root.add(this.rudder);

    // mast, spreaders, boom
    this.root.add(new THREE.Mesh(prism(V(RIG.mastX, RIG.mastBase, 0), V(RIG.mastX, RIG.mastTop, 0), 0.065, 0.045), spar));
    this.root.add(new THREE.Mesh(prism(V(RIG.mastX - 0.05, 5.6, -0.7), V(RIG.mastX - 0.05, 5.6, 0.7), 0.018, 0.018, 4), spar));
    this.boom.add(new THREE.Mesh(prism(V(0, 0, 0), V(-RIG.boomLen - 0.1, 0, 0), 0.055, 0.045), spar));
    this.boom.position.set(RIG.mastX - 0.05, MAIN_DESIGN.luffBottom[1] - 0.075, 0);
    this.root.add(this.boom);

    // sails: Dacron with cross-cut seams, the main's leech panels in teal, orange, pink
    this.main = new SailMesh(MAIN_DESIGN.rows, MAIN_DESIGN.cols, TX.sailcloth(MAIN_DESIGN.rows, [
      { row: 2, from: 0.48, color: 0xec4a8b },
      { row: 3, from: 0.52, color: 0xf6a23a },
      { row: 4, from: 0.56, color: 0x2fbfb4 },
    ], 0xd8d0bf, { battens: [1, 2, 3, 4, 5, 6], reef: 1.35, insignia: true }));
    this.jib = new SailMesh(JIB_DESIGN.rows, JIB_DESIGN.cols, TX.sailcloth(JIB_DESIGN.rows, [], 0x2f7f9f, { uvStrip: 0.045 }));
    this.root.add(this.main.mesh, this.jib.mesh);

    this.root.add(this.crew.root);
    this.hardware(steel, dark, teak);
    this.windex = new Windex(V(RIG.mastX, RIG.mastTop + 0.02, 0));
    this.root.add(this.windex.group);
    const staffBase = V(-3.45, deckY(-3.45) + 0.02, -0.62), staffTop = V(-3.62, deckY(-3.45) + 1.25, -0.66);
    this.root.add(new THREE.Mesh(prism(staffBase, staffTop, 0.015, 0.012, 5), teak));
    this.flag = new Flag(staffTop.clone().add(V(0, -0.04, 0)), staffTop.clone().add(V(0.03, -0.34, 0)), 0.5);
    this.root.add(this.flag.mesh);
    this.tells = new Telltales();
    this.root.add(this.tells.mesh);

    // standing rigging (wire)
    this.rigPos = new Float32Array(16 * 6);
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(this.rigPos, 3));
    this.rigging = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0x8e979f }));
    this.rigging.frustumCulled = false;
    this.root.add(this.rigging);
    // running rigging (rope): mainsheet tackle, two jib sheets
    const ropeMat = lambert({ map: TX.rope(0x2b4f8a) });
    for (let i = 0; i < 4; i++) {
      const r = new RopeMesh(10, 0.011, ropeMat, 5);
      this.ropes.push(r);
      this.root.add(r.mesh);
    }

    this.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        o.layers.enable(BOAT_LAYER);
      }
    });
  }

  private cabin(white: THREE.Material, whiteBox: THREE.Material, teak: THREE.Material, black: THREE.Material) {
    const g = new THREE.Group();
    const x0 = -0.9, x1 = 1.55, x2 = 2.0;
    const w = (x: number) => Math.min(0.78, deckZ(x) - 0.34);
    const top = 0.36;
    const P = [
      [x0, deckY(x0) - 0.03, -w(x0)], [x0, deckY(x0) - 0.03, w(x0)], [x2, deckY(x2) - 0.03, w(x2) * 0.75], [x2, deckY(x2) - 0.03, -w(x2) * 0.75],
      [x0, deckY(x0) + top, -w(x0) + 0.08], [x0, deckY(x0) + top, w(x0) - 0.08], [x1, deckY(x1) + top - 0.03, w(x1) * 0.8 - 0.08], [x1, deckY(x1) + top - 0.03, -w(x1) * 0.8 + 0.08],
    ];
    const quads = [[0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7], [4, 5, 6, 7]];
    const v: number[] = [], uv: number[] = [], c: number[] = [];
    for (const q of quads)
      for (const i of [q[0], q[1], q[2], q[0], q[2], q[3]]) {
        v.push(...P[i]);
        uv.push(P[i][0] / 1.5 + P[i][2] * 0.2, P[i][1] / 1.5 + P[i][2] * 0.3);
        c.push(1, 1, 1);
      }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
    g.add(new THREE.Mesh(geo, white));
    // portlights
    for (const s of [-1, 1])
      for (const px of [-0.35, 0.3, 0.95]) {
        const y = deckY(px) + 0.18, z = s * (w(px) - 0.005);
        const port = new THREE.BoxGeometry(0.34, 0.1, 0.02);
        port.translate(px, y, z);
        g.add(new THREE.Mesh(port, black));
      }
    // companionway: dark opening in the aft face, teak frame, sliding hatch on the roof
    const yb = deckY(x0);
    const open = new THREE.BoxGeometry(0.02, 0.32, 0.52);
    open.translate(x0 - 0.005, yb + 0.16, 0);
    g.add(new THREE.Mesh(open, black));
    for (const s of [-1, 1]) {
      const jamb = new THREE.BoxGeometry(0.05, 0.36, 0.05);
      jamb.translate(x0 - 0.01, yb + 0.17, s * 0.28);
      g.add(new THREE.Mesh(jamb, teak));
    }
    const hatch = new THREE.BoxGeometry(0.75, 0.05, 0.62);
    hatch.translate(x0 + 0.45, yb + top + 0.03, 0);
    g.add(new THREE.Mesh(hatch, whiteBox));
    const hatchOpen = new THREE.BoxGeometry(0.5, 0.01, 0.48);
    hatchOpen.translate(x0 + 0.2, yb + top + 0.005, 0);
    g.add(new THREE.Mesh(hatchOpen, black));
    // handrails along the roof
    for (const s of [-1, 1]) {
      const hr = new THREE.BoxGeometry(1.7, 0.05, 0.04);
      hr.translate(0.45, deckY(0.4) + top + 0.04, s * 0.5);
      g.add(new THREE.Mesh(hr, teak));
    }
    return g;
  }

  /** Cleats, bow roller and anchor, lights, life ring, outboard, traveler, tracks. */
  private hardware(steel: THREE.Material, dark: THREE.Material, teak: THREE.Material) {
    const add = (g: THREE.BufferGeometry, m: THREE.Material) => this.root.add(new THREE.Mesh(g, m));
    const cleat = (x: number, z: number, rot = 0) => {
      const y = deckY(x) + 0.01;
      const base = new THREE.BoxGeometry(0.06, 0.04, 0.05);
      const horn = new THREE.BoxGeometry(0.22, 0.025, 0.035);
      horn.translate(0, 0.045, 0);
      for (const g of [base, horn]) {
        g.rotateY(rot);
        g.translate(x, y + 0.02, z);
        add(g, steel);
      }
    };
    cleat(3.2, 0, 0);
    for (const s of [-1, 1]) {
      cleat(-3.25, s * 0.85, 0);
      cleat(0.2, s * (deckZ(0.2) - 0.12), 0);
    }
    // bow roller with a plough anchor stowed in it
    const roller = new THREE.BoxGeometry(0.34, 0.06, 0.1);
    roller.translate(HULL.xBow + 0.02, deckY(1) + 0.03, 0);
    add(roller, steel);
    const shank = new THREE.BoxGeometry(0.34, 0.025, 0.025);
    shank.rotateZ(-0.35);
    shank.translate(HULL.xBow + 0.08, deckY(1) - 0.03, 0);
    add(shank, steel);
    const fluke = new THREE.ConeGeometry(0.06, 0.14, 4);
    fluke.rotateZ(Math.PI * 0.7);
    fluke.translate(HULL.xBow + 0.22, deckY(1) - 0.12, 0);
    add(fluke, steel);
    // navigation lights on the pulpit legs, stern light
    for (const s of [-1, 1]) {
      const l = new THREE.BoxGeometry(0.06, 0.05, 0.03);
      l.translate(3.05, deckY(3.3) + 0.66, s * 0.42);
      this.root.add(new THREE.Mesh(l, lambert({ color: s < 0 ? 0xff3030 : 0x30ff60, emissive: s < 0 ? 0xff2020 : 0x20ff50, emissiveIntensity: 0.6 })));
    }
    // life ring on the stern pulpit
    const ring = new THREE.TorusGeometry(0.24, 0.055, 5, 12);
    const rp = ring.getAttribute('position');
    const rc: number[] = [];
    const or = new THREE.Color(0xff6a1a), wh = new THREE.Color(0xf6f4ef);
    for (let i = 0; i < rp.count; i++) {
      const a = Math.atan2(rp.getY(i), rp.getX(i));
      const k = Math.floor(((a + Math.PI) / (Math.PI * 2)) * 8) % 2 ? or : wh;
      rc.push(k.r, k.g, k.b);
    }
    ring.setAttribute('color', new THREE.Float32BufferAttribute(rc, 3));
    ring.rotateY(Math.PI / 2 - 0.25);
    ring.translate(-3.28, deckY(-3.3) + 0.35, 0.78);
    this.root.add(new THREE.Mesh(ring, lambert({ vertexColors: true })));
    // traveler bar across the cockpit, jib tracks on the side decks
    const trav = new THREE.BoxGeometry(0.06, 0.05, 1.5);
    trav.translate(RIG.travelerX, deckY(-2) + 0.03, 0);
    add(trav, steel);
    for (const s of [-1, 1]) {
      const track = new THREE.BoxGeometry(0.9, 0.025, 0.04);
      track.translate(RIG.fairleadX - 0.1, deckY(RIG.fairleadX) + 0.012, s * RIG.fairleadZ);
      add(track, dark);
      const car = new THREE.BoxGeometry(0.1, 0.06, 0.06);
      car.translate(RIG.fairleadX, deckY(RIG.fairleadX) + 0.04, s * RIG.fairleadZ);
      add(car, steel);
    }
    // VHF whip at the masthead, radar reflector on the backstay side of the mast
    add(prism(V(RIG.mastX - 0.05, RIG.mastTop, 0.04), V(RIG.mastX - 0.05, RIG.mastTop + 1.0, 0.04), 0.006, 0.003, 3), dark);
    const rr = new THREE.OctahedronGeometry(0.16, 0);
    rr.translate(RIG.mastX + 0.12, 6.8, 0);
    add(rr, steel);
    void teak;
  }

  tillerGrip(rudder: number) {
    const L = this.tillerLen * 0.85;
    return V(RUDDER.root[0] + L * Math.cos(rudder), RUDDER.root[1] + this.stockTop + 0.13, -L * Math.sin(rudder));
  }

  update(s: StateMsg, dt: number, windBoat: THREE.Vector3, gravBoat: THREE.Vector3) {
    this.root.position.set(s.origin[0], s.origin[1], s.origin[2]);
    this.root.quaternion.set(s.quat[0], s.quat[1], s.quat[2], s.quat[3]);
    this.boom.rotation.y = s.boom;
    this.rudder.rotation.y = s.rudder;
    this.main.update(s.main);
    this.jib.update(s.jib);
    const windward = s.boom > 0 ? -1 : 1;
    const hike = Math.max(0, Math.min(1, (Math.abs(s.crew[2]) - 0.8) / 0.35));
    this.crew.update(dt, s.crew, windward, hike, this.tillerGrip(s.rudder), windBoat, gravBoat);
    this.updateRigging(s);
    const mastAir = windBoat.clone().multiplyScalar(this.mastAirScale);
    this.windex.update(dt, mastAir);
    this.flag.update(dt, windBoat, gravBoat);
    this.tells.update(dt, { main: s.main, jib: s.jib, mainCols: MAIN_DESIGN.cols, jibCols: JIB_DESIGN.cols }, s, windBoat.clone().multiplyScalar(1.1), gravBoat);
  }

  private updateRigging(s: StateMsg) {
    const L = this.rigPos;
    let o = 0;
    const seg = (a: number[], b: number[]) => {
      L[o++] = a[0]; L[o++] = a[1]; L[o++] = a[2];
      L[o++] = b[0]; L[o++] = b[1]; L[o++] = b[2];
    };
    const mx = RIG.mastX;
    seg(RIG.stemhead, RIG.forestayTop);
    seg([mx, RIG.mastTop, 0], [HULL.xStern + 0.05, sheerHeight(0) + 0.02, 0]);
    // halyards down the front of the mast; the vang from boom to mast foot
    seg([mx + 0.07, RIG.mastTop - 0.1, 0.02], [mx + 0.07, RIG.mastBase + 0.1, 0.02]);
    seg([mx + 0.07, 8.9, -0.02], [mx + 0.07, RIG.mastBase + 0.1, -0.02]);
    {
      const bv = 0.9, b = s.boom;
      seg([mx - 0.05 - bv * Math.cos(b), MAIN_DESIGN.luffBottom[1] - 0.12, bv * Math.sin(b)], [mx - 0.02, RIG.mastBase + 0.12, 0]);
    }
    for (const z of [-1, 1]) {
      seg([mx, 8.9, 0], [mx - 0.05, 5.6, z * 0.7]);
      seg([mx - 0.05, 5.6, z * 0.7], [mx - 0.25, 0.8, z * 1.18]);
      seg([mx, 5.6, 0], [mx - 0.25, 0.8, z * 1.18]);
    }
    while (o < L.length) L[o++] = 0;
    (this.rigging.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    // mainsheet: two parts from the boom end down to the traveler
    const b = s.boom;
    const be = V(mx - 0.05 - (RIG.boomLen - 0.05) * Math.cos(b), MAIN_DESIGN.luffBottom[1] - 0.12, (RIG.boomLen - 0.05) * Math.sin(b));
    const tr = V(RIG.travelerX, RIG.travelerY + 0.12, 0);
    this.ropes[0].set(hang(be, tr, 0, 10));
    this.ropes[1].set(hang(be.clone().add(V(0.06, 0, 0)), tr.clone().add(V(0.06, 0, 0)), 0, 10));
    // jib sheets: clew to fairlead, the lazy one sags across the deck
    const ci = JIB_DESIGN.cols * 3;
    const clew = V(s.jib[ci], s.jib[ci + 1], s.jib[ci + 2]);
    for (const [k, side] of [[2, -1], [3, 1]] as [number, number][]) {
      const f = V(RIG.fairleadX, RIG.fairleadY + 0.03, side * RIG.fairleadZ);
      const len = side > 0 ? s.jibClewSheet[1] : s.jibClewSheet[0];
      const pts = hang(clew, f, len - clew.distanceTo(f), 10, deckY(1) + 0.02);
      this.ropes[k].set(pts);
    }
  }
}
