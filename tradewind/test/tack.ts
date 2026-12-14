// Tack: close-hauled on starboard, put the helm over, come through the wind, settle on port.
import { World } from '../src/sim/world';
import { Boat } from '../src/sim/boat';
import { KNOT, DEG } from '../src/sim/constants';
const TWS = Number(process.argv[2] ?? 6);
const w = new World({ weather: { aloftSpeed: 0, aloftDir: 0 }, seaHistory: [], start: { x: 4000, z: 4000, heading: -50 * DEG }, calm: true });
w.fixedWind = { x: -TWS, z: 0 };
const b = w.boat;
b.vel.set(Math.cos(-50 * DEG), 0, Math.sin(-50 * DEG)).multiplyScalar(2.5);
const dt = 1 / 60;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
let target = -50 * DEG;
let auto = true;
for (let i = 0; i < 60 * 70; i++) {
  const t = i * dt;
  if (Math.abs(t - 35) < 1e-9) auto = false; // helm over
  const aw = b.apparentWind.clone().applyQuaternion(b.quat.clone().invert());
  const awaS = Math.atan2(-aw.z, -aw.x);
  if (auto) {
    const err = wrap(target - b.heading);
    b.controls.steer = Math.max(-1, Math.min(1, 3 * err + 1.5 * -b.angVel.y));
  } else {
    // bear the bow through the wind to port tack (heading +50 deg); hand back to the autopilot once past
    b.controls.steer = 1;
    if (b.heading > 25 * DEG) {
      target = 50 * DEG;
      auto = true;
    }
  }
  const tell = (cl: typeof b.main) => {
    const al = b.vlm.stripAlpha.get(cl)!;
    return (-(al[2] + al[3] + al[4]) / 3 / DEG) * Math.sign(awaS || 1);
  };
  if (i === 1) { b.controls.mainSheet = Boat.mainSheetMin() + 0.1; b.controls.jibSheet = 0.5; }
  if (i > 60) {
    const slack = Math.abs(b.boom) < b.boomLimit(b.controls.mainSheet) - 2 * DEG;
    const eMain = slack ? -15 : Math.max(-20, Math.min(20, tell(b.main) - 15));
    b.controls.mainSheet = Math.max(Boat.mainSheetMin(), Math.min(5, b.controls.mainSheet + 0.01 * eMain * dt));
    b.controls.jibSheet = Math.max(0.3, Math.min(3, b.controls.jibSheet + 0.002 * Math.max(-20, Math.min(20, tell(b.jib) - 15)) * dt));
  }
  b.controls.hike = Math.max(0, Math.min(1, (Math.abs(b.heel) / DEG - 2) / 8));
  w.step(dt);
  if (i % 60 === 0 && t >= 30)
    console.log(`t=${t.toFixed(0)} v=${(b.speedThroughWater / KNOT).toFixed(2)} hdg=${(b.heading / DEG).toFixed(0)} awa=${(awaS / DEG).toFixed(0)} heel=${(b.heel / DEG).toFixed(1)} boom=${(b.boom / DEG).toFixed(0)} jibSide=${b.jibSide} crewZ=${b.crewPos.z.toFixed(2)} tells=${tell(b.main).toFixed(0)}/${tell(b.jib).toFixed(0)} jibSheets=${b.jibSheetPort.toFixed(2)}/${b.jibSheetStbd.toFixed(2)}`);
}
