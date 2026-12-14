import { buildHull, HullHydro, HydroResult } from '../src/sim/hull';
import { G, RHO_W } from '../src/sim/constants';
const g = buildHull();
console.log('verts', g.verts.length / 3, 'tris', g.tris.length / 3);
// closedness: sum of area vectors ~ 0
let sx = 0, sy = 0, sz = 0, vol = 0;
const v = g.verts, t = g.tris;
for (let i = 0; i < t.length; i += 3) {
  const a = t[i] * 3, b = t[i + 1] * 3, c = t[i + 2] * 3;
  const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
  const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
  const nx = (uy * wz - uz * wy) / 2, ny = (uz * wx - ux * wz) / 2, nz = (ux * wy - uy * wx) / 2;
  sx += nx; sy += ny; sz += nz;
  vol += (v[a] * (v[b + 1] * v[c + 2] - v[b + 2] * v[c + 1]) - v[a + 1] * (v[b] * v[c + 2] - v[b + 2] * v[c]) + v[a + 2] * (v[b] * v[c + 1] - v[b + 1] * v[c])) / 6;
}
console.log('sum area vec', sx.toFixed(4), sy.toFixed(4), sz.toFixed(4), 'enclosed volume', vol.toFixed(3));
const hh = new HullHydro(g);
const out = {} as HydroResult;
const vel = new Float64Array(g.verts.length);
for (const dy of [0.15, 0.1, 0.05, 0, -0.05]) {
  const wv = Float64Array.from(g.verts);
  for (let i = 1; i < wv.length; i += 3) wv[i] -= dy; // boat sinks by dy (water at y=0)
  hh.compute(wv, vel, (x, z, w) => { w[0] = w[1] = w[2] = 0; return 0; }, [0, 0, 0], [1, 0, 0], 0, out);
  console.log(`sink ${dy}: V=${out.volume.toFixed(3)} m3 (${(out.volume * RHO_W).toFixed(0)} kg)  fx=${out.fx.toFixed(1)} fz=${out.fz.toFixed(1)}  LCB~${(out.tz / out.fy).toFixed(3)} wl ${out.waterplaneMinX.toFixed(2)}..${out.waterplaneMaxX.toFixed(2)} wet ${out.wettedArea.toFixed(2)}`);
}
