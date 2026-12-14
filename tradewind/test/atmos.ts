import { Atmosphere } from '../src/sim/atmosphere';
import { TerrainMap, ISLANDS } from '../src/sim/terrain';
let t0 = performance.now();
const terr = new TerrainMap(512);
console.log('terrain ms', (performance.now() - t0).toFixed(0));
const W = { aloftSpeed: 10, aloftDir: Math.PI }; // from east, blowing west (-x)
t0 = performance.now();
const at = new Atmosphere(terr, W);
at.setBaseWeather(W);
console.log('atmos init ms', (performance.now() - t0).toFixed(0));
t0 = performance.now();
for (let i = 0; i < 1800; i++) at.step(2);
console.log('3h of steps ms', (performance.now() - t0).toFixed(0), 'per step', ((performance.now() - t0) / 1800).toFixed(3));
const o = { x: 0, z: 0 };
const deg = (a: number) => ((a * 180) / Math.PI).toFixed(0);
const report = (name: string, x: number, z: number) => {
  at.windResolved(x, z, o);
  console.log(name.padEnd(22), 'speed', Math.hypot(o.x, o.z).toFixed(2), 'toward', deg(Math.atan2(o.z, o.x)));
};
console.log('mean', Math.hypot(at.meanU, at.meanV).toFixed(2), deg(Math.atan2(at.meanV, at.meanU)), 'cells', at.cells.length);
report('open sea (4000,4000)', 4000, 4000);
const k = ISLANDS[0];
report('upwind of Kalea', k.x + 1800, k.z);
report('lee of Kalea 1.5km', k.x - 1700, k.z);
report('lee of Kalea 3km', k.x - 3000, k.z);
report('north flank', k.x, k.z - 1400);
// gust stats at a point over 20 min with turbulence
const sp: number[] = [];
for (let i = 0; i < 1200; i++) { at.step(1); at.wind10(4000, 4000, o); sp.push(Math.hypot(o.x, o.z)); }
const mean = sp.reduce((a, b) => a + b) / sp.length;
const sd = Math.sqrt(sp.reduce((a, b) => a + (b - mean) ** 2, 0) / sp.length);
console.log('20min at point: mean', mean.toFixed(2), 'sd', sd.toFixed(2), 'min', Math.min(...sp).toFixed(1), 'max', Math.max(...sp).toFixed(1));
