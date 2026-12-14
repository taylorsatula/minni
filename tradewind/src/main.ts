import * as THREE from 'three';

import { OceanView } from './render/ocean';
import { BoatView } from './render/boatview';
import { Clouds, Islands } from './render/scenery';
import { makeSky, makeLights, envUniforms, ENV } from './render/environment';
import { WindLines, WindSampler } from './render/windlines';
import { BoatShadow } from './render/boatshadow';
import { Spray } from './render/spray';
import { Props, propSites, clearings } from './render/props';
import { Hud } from './hud';
import { Music } from './audio';
import { Boat } from './sim/boat';
import type { FromWorker, StateMsg, ReadyMsg, InitMsg, TickMsg } from './sim/protocol';
import type { BoatControls } from './sim/boat';

const DEG = Math.PI / 180;
const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 22000);
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

const sky = makeSky();
scene.add(sky);
const lights = makeLights(scene);
const windUniform = { value: new THREE.Vector2(-6, 0) };

// ---- simulation worker
const params = new URLSearchParams(location.search);
const worker = new Worker(new URL('./sim/worker.ts', import.meta.url), { type: 'module' });
const init: InitMsg = {
  type: 'init',
  start: { x: Number(params.get('x') ?? 6550), z: Number(params.get('z') ?? 2800), heading: Number(params.get('hdg') ?? -90) * DEG },
  weather: { aloftSpeed: Number(params.get('wind') ?? 7.5), aloftDir: Math.PI },
  seaHours: 30,
};
worker.postMessage(init);

let info: ReadyMsg | null = null;
let ocean: OceanView;
let boat: BoatView;
let islands: Islands;
let clouds: Clouds;
let windS: WindSampler;
let windLines: WindLines;
let spray: Spray;
let props: Props;
const boatShadow = new BoatShadow();
let latest: StateMsg | null = null;
let pending = false;
let recycle: ArrayBuffer[] = [];
let tickAcc = 0;
const hud = new Hud();
const music = new Music();

const controls: BoatControls = { steer: 0, mainSheet: 2.4, jibSheet: 0.6, hike: 0 };
let autoTrim = false;
let started = false;

worker.onmessage = (e: MessageEvent<FromWorker>) => {
  const m = e.data;
  if (m.type === 'ready') {
    info = m;
    ocean = new OceanView(m);
    scene.add(ocean.mesh);
    boat = new BoatView();
    scene.add(boat.root);
    const sites = propSites(new THREE.Vector3(init.start.x, 0, init.start.z));
    islands = new Islands(windUniform, clearings(sites));
    scene.add(islands.group);
    clouds = new Clouds();
    scene.add(clouds.group);
    windS = new WindSampler(m);
    windLines = new WindLines(windS);
    scene.add(windLines.mesh);
    spray = new Spray();
    scene.add(spray.points);
    props = new Props(new THREE.Vector3(init.start.x, 0, init.start.z), sites);
    (window as unknown as { __props: unknown }).__props = props.sites;
    scene.add(props.group);
    document.getElementById('status')!.textContent = 'PRESS ENTER TO SAIL';
    document.body.classList.add('ready');
    return;
  }
  if (m.type === 'state') {
    if (latest) {
      for (const c of latest.cascades) recycle.push(c.buffer as ArrayBuffer);
      recycle.push(latest.wake.buffer as ArrayBuffer);
    }
    latest = m;
    pending = false;
    ocean.updateFields(m.cascades, m.wake, m.wakeOrigin);
    if (m.windU && m.windV) {
      ocean.updateWind(m.windU, m.windV);
      windS.setGrid(m.windU, m.windV);
    }
    windS.turbOff = m.turbOff;
    windS.z0 = m.z0;
  }
};

// ---- input
const CAMS = ['3RD-PERSON CHASE', 'ON-DECK BOW', 'WIDE'];
const keys = new Set<string>();
window.addEventListener('keydown', (e) => {
  keys.add(e.code);
  if (e.code === 'Enter' && info && !started) start();
  if (e.code === 'KeyT') autoTrim = !autoTrim;
  if (e.code === 'KeyC') setCam((camMode + 1) % CAMS.length);
  if (e.code === 'KeyH') document.body.classList.toggle('nohelp');
  if (e.code === 'KeyM') music.toggle();
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
document.getElementById('title')!.addEventListener('click', () => info && !started && start());
function start() {
  started = true;
  document.body.classList.add('playing');
  music.start();
  hud.banner(`CAMERA: ${CAMS[camMode]}`);
}
function setCam(m: number) {
  camMode = m;
  camYaw = 0;
  hud.banner(`CAMERA: ${CAMS[m]}`);
}

// camera: orbit with the mouse, follows the boat
let camYaw = 0, camPitch = 0.3, camDist = 14, camMode = 0;
let dragging = false, lastX = 0, lastY = 0;
canvas.addEventListener('pointerdown', (e) => {
  dragging = true;
  lastX = e.clientX;
  lastY = e.clientY;
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointerup', () => (dragging = false));
canvas.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  camYaw -= (e.clientX - lastX) * 0.005;
  camPitch = Math.max(-0.05, Math.min(1.3, camPitch + (e.clientY - lastY) * 0.004));
  lastX = e.clientX;
  lastY = e.clientY;
});
canvas.addEventListener('wheel', (e) => {
  camDist = Math.max(6, Math.min(120, camDist * Math.exp(e.deltaY * 0.001)));
});

/** Sea surface height at a world point from the latest cascades (bilinear, label inversion). */
function seaHeight(s: StateMsg, x: number, z: number) {
  if (!info) return 0;
  let px = x, pz = z, eta = 0;
  for (let it = 0; it < 3; it++) {
    let dx = 0, dz = 0;
    eta = 0;
    for (let c = 0; c < s.cascades.length; c++) {
      const { L, N } = info.cascades[c];
      const F = s.cascades[c];
      let u = (px / L) * N, v = (pz / L) * N;
      u -= Math.floor(u / N) * N;
      v -= Math.floor(v / N) * N;
      const i0 = Math.floor(u) % N, j0 = Math.floor(v) % N, i1 = (i0 + 1) % N, j1 = (j0 + 1) % N;
      const fu = u - Math.floor(u), fv = v - Math.floor(v);
      const k00 = (j0 * N + i0) * 4, k10 = (j0 * N + i1) * 4, k01 = (j1 * N + i0) * 4, k11 = (j1 * N + i1) * 4;
      const w00 = (1 - fu) * (1 - fv), w10 = fu * (1 - fv), w01 = (1 - fu) * fv, w11 = fu * fv;
      eta += F[k00] * w00 + F[k10] * w10 + F[k01] * w01 + F[k11] * w11;
      dx += F[k00 + 1] * w00 + F[k10 + 1] * w10 + F[k01 + 1] * w01 + F[k11 + 1] * w11;
      dz += F[k00 + 2] * w00 + F[k10 + 2] * w10 + F[k01 + 2] * w01 + F[k11 + 2] * w11;
    }
    px = x - dx;
    pz = z - dz;
  }
  return eta;
}

function updateControls(dt: number, s: StateMsg | null) {
  const left = keys.has('KeyA') || keys.has('ArrowLeft'), right = keys.has('KeyD') || keys.has('ArrowRight');
  if (left !== right) controls.steer = Math.max(-1, Math.min(1, controls.steer + (left ? -1 : 1) * 1.6 * dt));
  else controls.steer -= Math.sign(controls.steer) * Math.min(Math.abs(controls.steer), 2.2 * dt);
  if (keys.has('KeyW') || keys.has('ArrowUp')) controls.mainSheet -= 0.7 * dt;
  if (keys.has('KeyS') || keys.has('ArrowDown')) controls.mainSheet += 0.7 * dt;
  if (keys.has('KeyE')) controls.jibSheet -= 0.22 * dt;
  if (keys.has('KeyQ')) controls.jibSheet += 0.22 * dt;
  if (s && autoTrim) {
    const h = s.hud;
    const slack = Math.abs(h.boomAngle) < h.boomLimit - 2 * DEG;
    const eMain = slack ? -15 : Math.max(-20, Math.min(20, h.mainTell - 15));
    controls.mainSheet += 0.012 * eMain * dt;
    controls.jibSheet += 0.0025 * Math.max(-20, Math.min(20, h.jibTell - 15)) * dt;
  }
  controls.mainSheet = Math.max(Boat.mainSheetMin(), Math.min(5, controls.mainSheet));
  controls.jibSheet = Math.max(0.3, Math.min(3, controls.jibSheet));
  if (s) controls.hike = Math.max(0, Math.min(1, (Math.abs(s.hud.heel) / DEG - 4) / 8));
}

const timer = new THREE.Timer();
const camTarget = new THREE.Vector3();
const camPos = new THREE.Vector3();
let titleOrbit = 0;
let hudClock = 0;
let camFirst = true;
let debugCam: { pos: number[]; target: number[] } | null = null;
const tmpQ = new THREE.Quaternion();
function frame() {
  requestAnimationFrame(frame);
  timer.update();
  const dt = Math.min(timer.getDelta(), 0.1);
  envUniforms.time.value += dt;
  if (!info) {
    camera.position.set(0, 3, 0);
    camera.lookAt(1, 3, 0);
    sky.position.copy(camera.position);
    renderer.render(scene, camera);
    return;
  }
  if (started) updateControls(dt, latest);
  tickAcc += dt;
  if (!pending) {
    const msg: TickMsg = { type: 'tick', dt: tickAcc, controls: { ...controls }, recycle };
    worker.postMessage(msg, recycle);
    recycle = [];
    tickAcc = 0;
    pending = true;
  }
  const s = latest;
  if (s) {
    const o = new THREE.Vector3(s.origin[0], s.origin[1], s.origin[2]);
    const q = tmpQ.set(s.quat[0], s.quat[1], s.quat[2], s.quat[3]);
    const qi = q.clone().invert();
    // air and gravity as the crew feels them (boat frame)
    const w10 = [0, 0], w2 = [0, 0];
    windS.at(o.x, 10, o.z, w10);
    windS.at(o.x, 2.2, o.z, w2);
    windUniform.value.set(w10[0], w10[1]);
    const windBoat = new THREE.Vector3(w2[0] - s.vel[0], -s.vel[1], w2[1] - s.vel[2]).applyQuaternion(qi);
    const gravBoat = new THREE.Vector3(0, -9.81, 0).applyQuaternion(qi);
    boat.update(s, dt, windBoat, gravBoat);
    const hdg = s.hud.heading;
    camTarget.lerp(new THREE.Vector3(o.x, o.y + 2.4, o.z), camFirst ? 1 : 1 - Math.exp(-dt * 8));
    if (!started) titleOrbit += dt * 0.08;
    const yaw = hdg + Math.PI + camYaw + (started ? 0 : titleOrbit + 2.2);
    if (camMode === 1) {
      // on deck by the companionway, looking forward past the mast
      const p = new THREE.Vector3(-0.55, 1.95, 0.32).applyQuaternion(q).add(o);
      const f = new THREE.Vector3(1, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), -camYaw).applyQuaternion(q);
      camera.position.copy(p);
      camera.lookAt(p.clone().add(f.multiplyScalar(10)).add(new THREE.Vector3(0, 0.6 - camPitch * 4, 0)));
    } else {
      const d = camMode === 2 ? camDist * 3 : camDist;
      const pitch = camMode === 2 ? Math.max(camPitch, 0.5) : camPitch;
      const want = new THREE.Vector3(
        camTarget.x + Math.cos(yaw) * Math.cos(pitch) * d,
        camTarget.y + Math.sin(pitch) * d,
        camTarget.z + Math.sin(yaw) * Math.cos(pitch) * d,
      );
      camPos.lerp(want, camFirst ? 1 : 1 - Math.exp(-dt * 6));
      const floor = seaHeight(s, camPos.x, camPos.z) + 1.0;
      if (camPos.y < floor) camPos.y = floor;
      camera.position.copy(camPos);
      camera.lookAt(camTarget);
    }
    camFirst = false;
    if (debugCam) {
      camera.position.set(debugCam.pos[0], debugCam.pos[1], debugCam.pos[2]);
      camera.lookAt(debugCam.target[0], debugCam.target[1], debugCam.target[2]);
    }
    camera.updateMatrixWorld();
    sky.position.copy(camera.position);
    // sun and its shadows follow the boat
    lights.sun.position.copy(o).addScaledVector(ENV.sunDir, 60);
    lights.sun.target.position.copy(o);
    lights.sun.target.updateMatrixWorld();
    boat.root.updateMatrixWorld(true);
    boatShadow.render(renderer, scene, o, ENV.sunDir);
    ocean.setFrame({
      renderer, dt, camPos: camera.position, turbOff: s.turbOff, meanWind: windS.mean, z0: s.z0, boat: o,
      speed: s.hud.speed, hs: s.hud.hs, foamJ: s.foamJ, wind: w10,
      shadow: { tex: boatShadow.rt.depthTexture!, mat: boatShadow.matrix },
    });
    // bow spray
    const bowL = new THREE.Vector3(3.5, 0.22, 0);
    const bowW = bowL.clone().applyQuaternion(q).add(o);
    const om = new THREE.Vector3(s.angVel[0], s.angVel[1], s.angVel[2]);
    const bowV = new THREE.Vector3(s.vel[0], s.vel[1], s.vel[2]).add(om.cross(bowW.clone().sub(o)));
    const side = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    spray.update(dt, bowW, bowV, seaHeight(s, bowW.x, bowW.z), side, w2, (x, z) => seaHeight(s, x, z));
    islands.update(camera.position);
    props.update(dt, (x, z) => seaHeight(s, x, z), (x, y, z, out) => windS.at(x, y, z, out));
    props.herd(o);
    clouds.update(dt, camera.position, s.aloft[0] * 1.2, s.aloft[1]);
    windLines.update(dt, o, camera.position);
    hudClock += dt;
    if (started && hudClock > 1 / 20) {
      hud.update(s.hud, controls, autoTrim, hudClock);
      hudClock = 0;
      const perf = document.getElementById('perf');
      if (perf) perf.textContent = `sim ${s.simMs.toFixed(1)} ms`;
    }
    music.setSea(s.hud);
  }
  renderer.render(scene, camera);
}
frame();

// for automated checks
(window as unknown as { __tw: unknown }).__tw = {
  controls,
  get state() { return latest; },
  get ready() { return !!info; },
  start,
  setCam(yaw: number, pitch: number, dist: number, mode = 0) { camYaw = yaw; camPitch = pitch; camDist = dist; camMode = mode; },
  setAuto(v: boolean) { autoTrim = v; },
  setDebugCam(c: { pos: number[]; target: number[] } | null) { debugCam = c; },
  props: () => props,
};
