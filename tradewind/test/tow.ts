import { World } from '../src/sim/world';
import { KNOT } from '../src/sim/constants';
for (const noWake of [false, true]) {
  console.log(noWake ? '--- without wake (friction + form only)' : '--- with wake model');
  for (const F of [100, 250, 500, 900, 1500, 2500]) {
    const w = new World({ weather: { aloftSpeed: 0, aloftDir: 0 }, seaHistory: [], start: { x: 4000, z: 4000, heading: 0 }, calm: true });
    w.noWake = noWake;
    const b = w.boat; b.noAero = true; b.noRig = true;
    b.extForce = { f: [F, 0, 0], p: [b.cgLocal.x, b.cgLocal.y, 0] };
    const dt = 1 / 60;
    let sum = 0, n = 0;
    for (let i = 0; i < 60 * 70; i++) { w.step(dt); if (i > 60 * 55) { sum += b.speedThroughWater; n++; } }
    const v = sum / n;
    console.log(`F=${F} N  speed ${(v / KNOT).toFixed(2)} kn  Fn=${(v / Math.sqrt(9.81 * 6.1)).toFixed(2)}  pitch ${(b.pitch * 57.3).toFixed(2)}  sink ${(b.origin().y).toFixed(3)}  wet ${b.hydroOut.wettedArea.toFixed(1)}`);
  }
}
