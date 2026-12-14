// The simulation runs here, off the main thread, in fixed 60 Hz steps.

import { World } from './world';
import { Boat } from './boat';
import { DEG } from './constants';
import { Shelter } from './shelter';
import type { ToWorker, StateMsg, ReadyMsg, HudState } from './protocol';

const STEP = 1 / 60;
let world: World | null = null;
let acc = 0;
let windVersion = 0;
let lastWindStamp = -1;
let lastShelter = -1;
const pool = new Map<number, ArrayBuffer[]>();
let foamJ = 0.2;
let whitecap = 0;
let foamClock = 0;
const bandVar = [0, 0, 0];

/** Variance of the realized surface in each cascade (for the local wave height). */
function updateBandVariance(w: World) {
  w.ocean.cascades.forEach((c, i) => {
    let s = 0;
    const F = c.field, n = c.N * c.N;
    for (let g = 0; g < n; g++) s += F[g * 4] * F[g * 4];
    bandVar[i] = s / n;
  });
}

/**
 * Whitecaps: the fraction of sea surface covered by whitecaps follows the wind
 * (Monahan & O'Muircheartaigh 1980: W = 3.84e-6 U10^3.41). About a quarter of that is
 * actively breaking; the rest is foam left behind, which the renderer lets decay. The
 * breaking area is put where the simulated surface is most folded: the threshold is the
 * quantile of the Jacobian at that fraction, measured on the live wave field.
 */
function updateFoamThreshold(w: World) {
  const U = Math.max(0, w.regionalWind.speed);
  whitecap = Math.min(0.2, 3.84e-6 * Math.pow(U, 3.41));
  const active = whitecap * 0.25;
  const N = 6000;
  const js = new Float32Array(N);
  const cx = w.boat.cg.x, cz = w.boat.cg.z;
  for (let i = 0; i < N; i++) js[i] = w.ocean.jacobian(cx + (Math.random() - 0.5) * 300, cz + (Math.random() - 0.5) * 300);
  js.sort();
  const k = active * N;
  const i0 = Math.floor(k);
  const q = i0 + 1 < N ? js[i0] + (js[i0 + 1] - js[i0]) * (k - i0) : js[N - 1];
  foamJ += ((active > 0 ? q : -1) - foamJ) * 0.35;
}

function take(len: number): Float32Array {
  const list = pool.get(len * 4);
  const buf = list && list.length ? list.pop()! : new ArrayBuffer(len * 4);
  return new Float32Array(buf);
}

function rms(v: Float64Array, n: number) {
  let s = 0;
  for (let i = 0; i < n * 3; i++) s += v[i] * v[i];
  return Math.sqrt(s / n);
}

function tell(w: World, which: 'main' | 'jib', awaS: number) {
  const b = w.boat;
  const al = b.vlm.stripAlpha.get(which === 'main' ? b.main : b.jib)!;
  return (-(al[2] + al[3] + al[4]) / 3 / DEG) * Math.sign(awaS || 1);
}

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.type === 'init') {
    world = new World({
      weather: m.weather,
      seaHistory: [{ hours: m.seaHours, u10: m.weather.aloftSpeed * 0.8, dir: m.weather.aloftDir }],
      start: m.start,
    });
    const b = world.boat;
    b.controls.mainSheet = 2.4;
    b.controls.jibSheet = 0.6;
    const at = world.atmos;
    const ready: ReadyMsg = {
      type: 'ready',
      cascades: world.ocean.cascades.map((c) => ({ L: c.L, N: c.N })),
      wake: { n: world.wake.n, cell: world.wake.cell },
      wind: { n: world.atmos.n, L: world.atmos.L, tn: world.atmos.tn, tL: world.atmos.tL, tu: at.tu.slice(), tv: at.tv.slice() },
      terrain: { n: world.terrain.n, cell: world.terrain.cell, h: world.terrain.h.slice() },
    };
    post(ready);
    return;
  }
  if (m.type === 'tick') {
    for (const buf of m.recycle) {
      const l = pool.get(buf.byteLength) ?? [];
      if (l.length < 4) l.push(buf);
      pool.set(buf.byteLength, l);
    }
    if (!world) return;
    const w = world, b = w.boat;
    Object.assign(b.controls, m.controls);
    acc += Math.min(m.dt, 0.1);
    let steps = 0;
    const t0 = performance.now();
    while (acc >= STEP && steps < 4) {
      w.step(STEP);
      acc -= STEP;
      steps++;
    }
    if (steps === 4) acc = Math.min(acc, STEP);
    foamClock -= steps * STEP;
    if (foamClock <= 0) {
      foamClock = 0.5;
      updateFoamThreshold(w);
      updateBandVariance(w);
    }
    const simMs = performance.now() - t0;
    sendState(w, steps, simMs);
  }
};

function sendState(w: World, steps: number, simMs: number) {
  const b = w.boat;
  const transfer: ArrayBuffer[] = [];
  const cascades = w.ocean.cascades.map((c) => {
    const f = take(c.field.length);
    f.set(c.field);
    transfer.push(f.buffer as ArrayBuffer);
    return f;
  });
  const wn = w.wake.n * w.wake.n;
  const wake = take(wn * 2);
  for (let i = 0; i < wn; i++) {
    wake[i * 2] = w.wake.eta[i];
    wake[i * 2 + 1] = w.wake.press[i];
  }
  transfer.push(wake.buffer as ArrayBuffer);
  const main = new Float32Array(b.main.pos);
  const jib = new Float32Array(b.jib.pos);
  transfer.push(main.buffer as ArrayBuffer, jib.buffer as ArrayBuffer);
  const at = w.atmos;
  let windU: Float32Array | undefined, windV: Float32Array | undefined;
  if (at.time !== lastWindStamp) {
    lastWindStamp = at.time;
    windVersion++;
    windU = new Float32Array(at.u);
    windV = new Float32Array(at.v);
    transfer.push(windU.buffer as ArrayBuffer, windV.buffer as ArrayBuffer);
  }
  let fetch: Float32Array | undefined;
  if (w.shelter.version !== lastShelter) {
    lastShelter = w.shelter.version;
    fetch = w.shelter.fetch.slice();
    transfer.push(fetch.buffer as ArrayBuffer);
  }
  const o = b.toWorld([0, 0, 0]);
  const Rt = b.quat.clone().invert();
  const awB = b.apparentWind.clone().applyQuaternion(Rt);
  const awaS = Math.atan2(-awB.z, -awB.x);
  const vB = b.vel.clone().applyQuaternion(Rt);
  const st = w.ocean.spectrum.stats();
  const hud: HudState = {
    speed: b.speedThroughWater,
    sog: Math.hypot(b.vel.x, b.vel.z),
    heading: b.heading,
    heel: b.heel,
    pitch: b.pitch,
    tws: Math.hypot(b.trueWind.x, b.trueWind.z),
    twd: Math.atan2(-b.trueWind.z, -b.trueWind.x),
    aws: b.apparentWind.length(),
    awa: awaS,
    leeway: Math.atan2(vB.z, Math.max(0.05, Math.abs(vB.x))),
    boomAngle: b.boom,
    boomLimit: b.boomLimit(b.controls.mainSheet),
    mainTell: tell(w, 'main', awaS),
    jibTell: tell(w, 'jib', awaS),
    mainLuff: rms(b.main.vel, b.main.nv),
    jibLuff: rms(b.jib.vel, b.jib.nv),
    hs: (() => {
      // significant height where the boat is: each band scaled by the local fetch
      const wts = Shelter.weights(w.shelter.fetchAt(b.cg.x, b.cg.z), [0, 0, 0]);
      const v = bandVar[0] * wts[0] ** 2 + bandVar[1] * wts[1] ** 2 + bandVar[2] * wts[2] ** 2;
      return v > 0 ? 4 * Math.sqrt(v) : st.hs;
    })(),
    tp: st.tp,
    grounded: b.grounded,
    boomImpulse: b.boomImpulse,
    jibSide: b.jibSide,
    rudder: b.rudder,
    heelMoment: 0,
  };
  const msg: StateMsg = {
    type: 'state',
    time: w.time,
    steps,
    simMs,
    origin: [o.x, o.y, o.z],
    quat: [b.quat.x, b.quat.y, b.quat.z, b.quat.w],
    vel: [b.vel.x, b.vel.y, b.vel.z],
    angVel: [b.angVel.x, b.angVel.y, b.angVel.z],
    boom: b.boom,
    rudder: b.rudder,
    crew: [b.crewPos.x, b.crewPos.y, b.crewPos.z],
    main,
    jib,
    jibClewSheet: [b.jibSheetPort, b.jibSheetStbd],
    mainAlpha: Array.from(b.vlm.stripAlpha.get(b.main)!),
    mainSep: Array.from(b.vlm.stripSep.get(b.main)!),
    jibAlpha: Array.from(b.vlm.stripAlpha.get(b.jib)!),
    jibSep: Array.from(b.vlm.stripSep.get(b.jib)!),
    cascades,
    wake,
    wakeOrigin: [w.wake.originX, w.wake.originZ],
    windVersion,
    windU,
    windV,
    turbOff: [at.turbOffX, at.turbOffZ],
    regionalWind: [w.regionalWind.speed, w.regionalWind.dir],
    foamJ,
    whitecap,
    shelterVersion: w.shelter.version,
    fetch,
    z0: at.z0Sea,
    aloft: [at.weather.aloftSpeed, at.weather.aloftDir],
    hud,
  };
  post(msg, transfer);
}

void Boat;
