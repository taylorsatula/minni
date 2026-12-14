import { World } from '../src/sim/world';
import * as THREE from 'three';
const w = new World({ weather: { aloftSpeed: 0, aloftDir: 0 }, seaHistory: [], start: { x: 4000, z: 4000, heading: 0 }, calm: true });
const b = w.boat;
console.log('mass', b.mass.toFixed(0), 'cgLocal', b.cgLocal.toArray().map((v) => v.toFixed(3)), 'I diag', [0, 4, 8].map((i) => b.inertia.elements[i].toFixed(0)));
b.controls.mainSheet = 1.0; // sheeted hard so the boom stays put
const dt = 1 / 60;
let t0 = performance.now();
for (let i = 0; i < 60 * 20; i++) {
  w.step(dt);
  if (i % 120 === 0) {
    const o = b.origin();
    console.log(`t=${(i * dt).toFixed(1)} originY=${o.y.toFixed(3)} heel=${(b.heel * 57.3).toFixed(2)} pitch=${(b.pitch * 57.3).toFixed(2)} vy=${b.vel.y.toFixed(3)} vol=${b.hydroOut.volume.toFixed(3)} boom=${(b.boom * 57.3).toFixed(1)}`);
  }
}
console.log('ms/frame', ((performance.now() - t0) / 1200).toFixed(2));
// roll test: impulse
b.angVel.copy(new THREE.Vector3(1, 0, 0).applyQuaternion(b.quat).multiplyScalar(0.4));
const rolls: number[] = [];
for (let i = 0; i < 60 * 15; i++) { w.step(dt); rolls.push(b.heel * 57.3); }
let zc: number[] = []; for (let i = 1; i < rolls.length; i++) if (rolls[i - 1] < 0 && rolls[i] >= 0) zc.push(i * dt);
console.log('roll peak', Math.max(...rolls).toFixed(1), 'deg; up-crossings at', zc.map((t) => t.toFixed(2)).join(' '), ' final', rolls[rolls.length - 1].toFixed(2));
