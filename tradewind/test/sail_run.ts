// Sail the boat at a fixed true wind angle with an autopilot and a simple trimmer.
import { World } from '../src/sim/world';
import { Boat } from '../src/sim/boat';
import { KNOT, DEG } from '../src/sim/constants';
import * as THREE from 'three';
const args = process.argv.slice(2).map(Number);
const TWA = args[0] ?? 90, TWS = args[1] ?? 6, secs = args[2] ?? 60, verbose = args[3] ?? 0;
const w = new World({ weather: { aloftSpeed: 0, aloftDir: 0 }, seaHistory: [], start: { x: 4000, z: 4000, heading: -TWA * DEG }, calm: true });
w.fixedWind = { x: -TWS, z: 0 }; // blowing toward -x: wind comes FROM +x (direction 0)
const b = w.boat;
b.vel.set(Math.cos(-TWA * DEG), 0, Math.sin(-TWA * DEG)).multiplyScalar(1.5);
const hdgTarget = -TWA * DEG;
const dt = 1 / 60;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
let acc = { v: 0, heel: 0, leeway: 0, awa: 0, rud: 0, boom: 0, n: 0, drive: 0, side: 0 };
let t0 = performance.now();
for (let i = 0; i < secs * 60; i++) {
  // autopilot
  const err = wrap(hdgTarget - b.heading);
  const yawRate = b.angVel.y; // world y; heading increases with -y rotation? heading = atan2(z,x); rotation about +y by phi turns x toward -z => heading decreases
  b.controls.steer = Math.max(-1, Math.min(1, 3.0 * err + 1.5 * -yawRate));
  // trimmer: works each sheet by the flow at the sail's luff, like reading telltales.
  // eff > 0 is the sail drawing on its proper side; ease when it is too high (stalled),
  // trim when it falls toward zero (luffing).
  const aw = b.apparentWind.clone().applyQuaternion(b.quat.clone().invert()); // boat-frame vector the air moves toward
  const awaS = Math.atan2(-aw.z, -aw.x); // + = from starboard
  const awa = Math.abs(awaS);
  const tell = (cl: typeof b.main) => {
    const al = b.vlm.stripAlpha.get(cl)!;
    return (-(al[2] + al[3] + al[4]) / 3 / DEG) * Math.sign(awaS || 1);
  };
  if (i === 1) {
    const boomT = Math.max(0, Math.min(80 * DEG, awa - 22 * DEG));
    let lo = Boat.mainSheetMin(), hi = 5;
    for (let k = 0; k < 30; k++) { const m = (lo + hi) / 2; if (b.boomLimit(m) < boomT) lo = m; else hi = m; }
    b.controls.mainSheet = hi;
    b.controls.jibSheet = 0.55;
  } else if (i > 60) {
    // a boom swinging off the sheet means the main is luffing: trim in
    const slack = Math.abs(b.boom) < b.boomLimit(b.controls.mainSheet) - 2 * DEG;
    const eMain = slack ? -15 : Math.max(-20, Math.min(20, tell(b.main) - 15));
    b.controls.mainSheet = Math.max(Boat.mainSheetMin(), Math.min(5, b.controls.mainSheet + 0.01 * eMain * dt));
    b.controls.jibSheet = Math.max(0.3, Math.min(3, b.controls.jibSheet + 0.002 * Math.max(-20, Math.min(20, tell(b.jib) - 15)) * dt));
  }
  b.controls.hike = 1;
  w.step(dt);
  if (i > (secs - 20) * 60) {
    const vb = b.vel.clone().applyQuaternion(b.quat.clone().invert());
    acc.v += b.speedThroughWater; acc.heel += Math.abs(b.heel); acc.leeway += Math.atan2(vb.z, vb.x); acc.awa += awa; acc.rud += b.rudder; acc.boom += b.boom; acc.drive += b.sailForceBoat.x; acc.side += b.sailForceBoat.z; acc.n++;
  }
  if (verbose && i % 300 === 0) console.log(`t=${(i * dt).toFixed(0)} v=${(b.speedThroughWater / KNOT).toFixed(2)}kn hdg=${(b.heading / DEG).toFixed(0)} heel=${(b.heel / DEG).toFixed(1)} boom=${(b.boom / DEG).toFixed(0)} awa=${(awa / DEG).toFixed(0)} sail F boat=(${b.sailForceBoat.x.toFixed(0)},${b.sailForceBoat.y.toFixed(0)},${b.sailForceBoat.z.toFixed(0)}) rud=${(b.rudder / DEG).toFixed(1)} sheet=${b.controls.mainSheet.toFixed(2)}/${b.controls.jibSheet.toFixed(2)} tell=${tell(b.main).toFixed(0)}/${tell(b.jib).toFixed(0)} jibside=${b.jibSide}`);
}
const n = acc.n;
console.log(`TWA ${TWA} TWS ${(TWS / KNOT).toFixed(1)}kn: speed ${(acc.v / n / KNOT).toFixed(2)} kn  VMG ${((acc.v / n) * Math.cos(TWA * DEG) / KNOT).toFixed(2)}  heel ${(acc.heel / n / DEG).toFixed(1)}  leeway ${(acc.leeway / n / DEG).toFixed(1)}  AWA ${(acc.awa / n / DEG).toFixed(0)}  rudder ${(acc.rud / n / DEG).toFixed(1)}  boom ${(acc.boom / n / DEG).toFixed(0)}  drive ${(acc.drive / n).toFixed(0)}N side ${(acc.side / n).toFixed(0)}N  [${((performance.now() - t0) / 1000).toFixed(1)}s]`);
