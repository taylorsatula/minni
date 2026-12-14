import { WaveSpectrum } from '../src/sim/spectrum';
for (const [U, dt] of [[10, 20], [10, 60], [7, 30], [15, 30]] as const) {
  const sp = new WaveSpectrum();
  const t0 = performance.now();
  let t = 0;
  const marks = [0.5, 1, 3, 6, 12, 24, 48].map((h) => h * 3600);
  let mi = 0;
  const out: string[] = [];
  while (mi < marks.length) {
    sp.step(dt, U, 0);
    t += dt;
    if (t >= marks[mi]) {
      const s = sp.stats();
      out.push(`${(t / 3600).toFixed(1)}h Hs=${s.hs.toFixed(2)} Tp=${s.tp.toFixed(1)} u*=${s.ustar.toFixed(3)} dir=${(s.meanDir * 57.3).toFixed(0)}`);
      mi++;
    }
  }
  console.log(`U10=${U} dt=${dt}  (${(performance.now() - t0).toFixed(0)} ms)  PM: Hs~${(0.0246 * U * U).toFixed(2)} Tp~${(U * 0.81).toFixed(1)}`);
  console.log('  ' + out.join('\n  '));
}
