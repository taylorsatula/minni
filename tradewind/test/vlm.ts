import { Cloth, VortexLattice } from '../src/sim/sail';
import { RHO_A } from '../src/sim/constants';
// flat rectangular "sail": luff vertical at x=0 from y=1 to y=9, chord 2 m aft (-x)
const mk = (depth: number) => new Cloth({ name: "t", rows: 7, cols: 5, luffBottom: [0, 1, 0], luffTop: [0, 9, 0], clew: [-2, 1, 0], headWidth: 2, depth, draftPos: 0.4, density: 0.3 }, -1);
for (const [depth, mirror] of [[0, false], [0, true], [0.1, false]] as const) {
  const s = mk(depth);
  const vlm = new VortexLattice([s]);
  for (const aDeg of [0, 5, 10]) {
    const a = (aDeg * Math.PI) / 180, V = 5;
    // flow coming from ahead (+x) going aft, angled so it hits the +z face?  flow toward -x and -z component
    const ux = -V * Math.cos(a), uz = -V * Math.sin(a);
    vlm.solve((x, y, z, o) => { o[0] = ux; o[1] = 0; o[2] = uz; }, mirror ? { n: [0, 1, 0], d: 0.0 } : null);
    let fx = 0, fy = 0, fz = 0;
    for (let i = 0; i < s.nv; i++) { fx += s.force[i * 3]; fy += s.force[i * 3 + 1]; fz += s.force[i * 3 + 2]; }
    // lift: perpendicular to flow in xz plane; drag along flow
    const ex = Math.cos(a), ez = Math.sin(a); // unit flow dir is (-ex, 0, -ez)
    const D = -(fx * ex + fz * ez);
    const L = Math.abs(-fx * ez + fz * ex);
    const q = 0.5 * RHO_A * V * V, S = 16;
    console.log(`depth ${depth} mirror ${mirror} a=${aDeg}  CL=${(L / q / S).toFixed(3)} CD=${(D / q / S).toFixed(4)} fy=${fy.toFixed(2)} (LL theory flat AR4: ${(2 * Math.PI * 4 / 6 * a).toFixed(3)}, AR8: ${(2 * Math.PI * 8 / 10 * a).toFixed(3)}) CDi_theory=${(((2 * Math.PI * 4 / 6 * a) ** 2) / (Math.PI * 4)).toFixed(4)}`);
  }
}
let t0 = performance.now();
const s1 = mk(0.1), s2 = new Cloth({ name: 'j', rows: 7, cols: 4, luffBottom: [3, 1, 0], luffTop: [1, 8.5, 0], clew: [1, 1.1, 0], headWidth: 0.1, depth: 0.12, draftPos: 0.4, density: 0.3 }, 1);
const v2 = new VortexLattice([s1, s2]);
for (let i = 0; i < 50; i++) v2.solve((x, y, z, o) => { o[0] = -5; o[1] = 0; o[2] = -2; }, { n: [0, 1, 0], d: 0 });
console.log('two-sail solve ms', ((performance.now() - t0) / 50).toFixed(2), 'M', v2.M);
