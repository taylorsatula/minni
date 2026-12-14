// The world: terrain, atmosphere, ocean, the boat's wake, and the boat, stepped together.

import * as THREE from 'three';
import { Atmosphere, WeatherState } from './atmosphere';
import { Ocean } from './ocean';
import { WakeSim } from './wake';
import { Boat, BoatEnv } from './boat';
import { TerrainMap } from './terrain';
import { Shelter } from './shelter';
import { halfBreadthAt, bottomY, sheerHeight, HULL } from './hull';
import { G, TWO_PI } from './constants';

export interface WorldOptions {
  weather: WeatherState;
  /** Wind history (hours, speed, direction) run through the wave model before the start. */
  seaHistory: { hours: number; u10: number; dir: number }[];
  start: { x: number; z: number; heading: number };
  calm?: boolean; // flat water and no wind (testing)
}

class BottomMap {
  readonly x0 = HULL.xStern;
  readonly dx = 0.1;
  readonly dz = 0.05;
  readonly nx: number;
  readonly nz = 28;
  readonly y: Float32Array;
  constructor() {
    this.nx = Math.ceil((HULL.xBow - HULL.xStern) / this.dx) + 1;
    this.y = new Float32Array(this.nx * this.nz).fill(NaN);
    for (let i = 0; i < this.nx; i++) {
      const x = this.x0 + i * this.dx;
      const t = (x - HULL.xStern) / (HULL.xBow - HULL.xStern);
      const yb = bottomY(Math.min(1, t)), ys = sheerHeight(Math.min(1, t));
      for (let j = 0; j < this.nz; j++) {
        const z = j * this.dz;
        if (halfBreadthAt(x, ys - 1e-6) < z) continue;
        let lo = yb, hi = ys;
        for (let it = 0; it < 30; it++) {
          const mid = 0.5 * (lo + hi);
          if (halfBreadthAt(x, mid) >= z) hi = mid;
          else lo = mid;
        }
        this.y[i * this.nz + j] = hi;
      }
    }
  }
  at(x: number, z: number) {
    const u = (x - this.x0) / this.dx, v = Math.abs(z) / this.dz;
    if (u < 0 || u >= this.nx - 1 || v >= this.nz - 1) return NaN;
    const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
    const a = this.y[i * this.nz + j], b = this.y[(i + 1) * this.nz + j], c = this.y[i * this.nz + j + 1], d = this.y[(i + 1) * this.nz + j + 1];
    if (isNaN(a) || isNaN(b) || isNaN(c) || isNaN(d)) {
      // edge of the footprint: nearest defined value
      const vals = [a, b, c, d].filter((q) => !isNaN(q));
      return vals.length >= 2 ? Math.max(...vals) : NaN;
    }
    return (a * (1 - fu) + b * fu) * (1 - fv) + (c * (1 - fu) + d * fu) * fv;
  }
}

export class World {
  readonly terrain: TerrainMap;
  readonly atmos: Atmosphere;
  readonly ocean: Ocean;
  readonly wake: WakeSim;
  readonly boat: Boat;
  readonly env: BoatEnv;
  readonly shelter: Shelter;
  private bottom = new BottomMap();
  time = 0;
  private atmosClock = 0;
  private regionClock = 0;
  private wakeClock = 0;
  regionalWind = { speed: 0, dir: 0 };
  calm: boolean;
  // ambient water plane around the boat: h = a + bx*(x-x0) + bz*(z-z0)
  private plane = { a: 0, bx: 0, bz: 0, x0: 0, z0: 0 };

  constructor(opts: WorldOptions) {
    this.calm = !!opts.calm;
    this.terrain = new TerrainMap(512);
    this.atmos = new Atmosphere(this.terrain, opts.weather);
    this.atmos.setBaseWeather(opts.weather);
    this.ocean = new Ocean();
    this.wake = new WakeSim(128, 0.5);
    this.boat = new Boat();
    this.shelter = new Shelter(this.terrain);
    if (!this.calm) {
      // let the wind field develop around the islands
      for (let i = 0; i < 900; i++) this.atmos.step(4);
      this.ocean.spinUp(opts.seaHistory);
      this.atmos.z0Sea = this.ocean.spectrum.z0;
      this.shelter.update(opts.weather.aloftDir, true);
      this.ocean.weightsAt = (x, z, out) => Shelter.weights(this.shelter.fetchAt(x, z), out);
    }
    this.boat.place(opts.start.x, opts.start.z, opts.start.heading, 0);
    const self = this;
    const wakeVel = [0, 0, 0];
    this.env = {
      water(x, z, vel) {
        if (self.calm) {
          vel[0] = vel[1] = vel[2] = 0;
          return self.noWake ? 0 : self.wake.dynamicElevation(x, z);
        }
        const h = self.ocean.surfaceAt(x, z, vel);
        void wakeVel;
        // waves shoal and break over reefs and beaches: deep-water waves fade with depth
        const depth = -self.terrain.at(x, z);
        const t = Math.max(0, Math.min(1, (depth - 0.3) / 8.7));
        const shoal = t * t * (3 - 2 * t);
        vel[0] *= shoal;
        vel[1] *= shoal;
        vel[2] *= shoal;
        return h * shoal + (self.noWake ? 0 : self.wake.dynamicElevation(x, z));
      },
      wind(x, y, z, out) {
        if (self.calm && !self.fixedWind) {
          out.x = out.z = 0;
          return;
        }
        if (self.fixedWind) {
          const z0 = 2e-4;
          const f = Math.log(Math.max(y, 2 * z0) / z0) / Math.log(10 / z0);
          out.x = self.fixedWind.x * f;
          out.z = self.fixedWind.z * f;
          return;
        }
        self.atmos.windAt(x, y, z, out);
      },
      terrain: (x, z) => this.terrain.at(x, z),
      peakK: 0.1,
    };
    this.updatePlane();
    this.stepWake(0.001);
  }

  /** For tests: a steady uniform 10 m wind (x, z), m/s. */
  fixedWind: { x: number; z: number } | null = null;
  noWake = false; // testing

  private updatePlane() {
    const b = this.boat;
    const p = this.plane;
    p.x0 = b.cg.x;
    p.z0 = b.cg.z;
    if (this.calm) {
      p.a = p.bx = p.bz = 0;
      return;
    }
    const d = 3;
    const hc = this.ocean.heightAt(p.x0, p.z0);
    const hxp = this.ocean.heightAt(p.x0 + d, p.z0), hxm = this.ocean.heightAt(p.x0 - d, p.z0);
    const hzp = this.ocean.heightAt(p.x0, p.z0 + d), hzm = this.ocean.heightAt(p.x0, p.z0 - d);
    p.a = (hc * 2 + hxp + hxm + hzp + hzm) / 6;
    p.bx = (hxp - hxm) / (2 * d);
    p.bz = (hzp - hzm) / (2 * d);
  }

  private stepWake(dt: number) {
    const b = this.boat;
    this.wake.recenter(b.cg.x, b.cg.z);
    const R = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(b.quat));
    const Rt = R.clone().transpose();
    const r = R.elements, rt = Rt.elements;
    const cg = b.cg, cgL = b.cgLocal, p = this.plane, bm = this.bottom;
    const depthAt = (X: number, Z: number) => {
      const hw = p.a + p.bx * (X - p.x0) + p.bz * (Z - p.z0);
      const wx = X - cg.x, wy = hw - cg.y, wz = Z - cg.z;
      const bx = rt[0] * wx + rt[3] * wy + rt[6] * wz + cgL.x;
      const bz = rt[2] * wx + rt[5] * wy + rt[8] * wz + cgL.z;
      const yb = bm.at(bx, bz);
      if (isNaN(yb)) return 0;
      const lx = bx - cgL.x, ly = yb - cgL.y, lz = bz - cgL.z;
      const yw = cg.y + r[1] * lx + r[4] * ly + r[7] * lz;
      const D = hw - yw;
      return D > 0 ? D : 0;
    };
    const ext = 4.5;
    this.wake.step(dt, depthAt, { x0: cg.x - ext, x1: cg.x + ext, z0: cg.z - ext, z1: cg.z + ext });
  }

  step(dt: number) {
    this.time += dt;
    const b = this.boat;
    if (!this.calm) {
      this.atmosClock += dt;
      while (this.atmosClock >= 2) {
        this.atmosClock -= 2;
        this.atmos.step(2);
        this.atmos.z0Sea = this.ocean.spectrum.z0;
      }
      this.regionClock -= dt;
      if (this.regionClock <= 0) {
        this.regionClock = 1;
        // the sea state is driven by the wind over the surrounding few kilometres
        let sx = 0, sz = 0, ss = 0, n = 0;
        const o = { x: 0, z: 0 };
        for (let i = -2; i <= 2; i++)
          for (let j = -2; j <= 2; j++) {
            this.atmos.windResolved(b.cg.x + i * 700, b.cg.z + j * 700, o);
            sx += o.x;
            sz += o.z;
            ss += Math.hypot(o.x, o.z);
            n++;
          }
        const target = ss / n, dir = Math.atan2(sz, sx);
        this.regionalWind.speed = target;
        this.regionalWind.dir = dir;
        const st = this.ocean.spectrum.stats();
        const kp = Math.pow(TWO_PI * st.fp, 2) / G;
        this.env.peakK = isFinite(kp) ? kp : 0.1;
      }
      this.shelter.update(this.regionalWind.dir);
      this.ocean.update(dt, this.regionalWind.speed, this.regionalWind.dir);
      this.updatePlane();
    }
    // the wake's waves propagate exactly in the spectral domain, so 30 Hz is plenty
    this.wakeClock += dt;
    if (this.wakeClock >= 1 / 30 - 1e-9) {
      this.stepWake(this.wakeClock);
      this.wakeClock = 0;
    }
    b.step(dt, this.env);
  }
}
