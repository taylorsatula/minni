import { Ocean } from '../src/sim/ocean';
const oc = new Ocean();
let t0 = performance.now();
oc.spinUp([{ hours: 12, u10: 9, dir: 0.3 }]);
console.log('spinup ms', (performance.now() - t0).toFixed(0), oc.spectrum.stats());
t0 = performance.now();
for (let i = 0; i < 60; i++) oc.update(1 / 60, 9, 0.3);
console.log('update ms/frame', ((performance.now() - t0) / 60).toFixed(2));
// realized variance per cascade
let tot = 0;
for (const c of oc.cascades) {
  let s = 0; const n = c.N * c.N;
  for (let g = 0; g < n; g++) s += c.field[g * 4] ** 2;
  console.log('L', c.L, 'modes', c.modes.length, 'Hs part', (4 * Math.sqrt(s / n)).toFixed(3));
  tot += s / n;
}
console.log('realized Hs', (4 * Math.sqrt(tot)).toFixed(3), 'spectrum Hs', oc.spectrum.stats().hs.toFixed(3));
// point time series: zero-crossing period at a fixed point
const ts: number[] = [];
for (let i = 0; i < 60 * 120; i++) { oc.update(1 / 60, 9, 0.3); ts.push(oc.heightAt(10, 20)); }
let zc = 0; for (let i = 1; i < ts.length; i++) if (ts[i - 1] < 0 && ts[i] >= 0) zc++;
const mx = Math.max(...ts), mn = Math.min(...ts);
console.log('zero-up crossings in 120 s:', zc, 'Tz~', (120 / zc).toFixed(1), 'max', mx.toFixed(2), 'min', mn.toFixed(2));
t0 = performance.now(); let acc = 0;
for (let i = 0; i < 10000; i++) acc += oc.heightAt(i * 0.37, i * 0.11);
console.log('heightAt us', ((performance.now() - t0) / 10).toFixed(2));
