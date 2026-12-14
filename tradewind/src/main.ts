import * as THREE from 'three';
THREE.ColorManagement.enabled = false;

import { OceanView } from './render/ocean';
import { BoatView } from './render/boatview';
import { makeSky, Clouds, Islands } from './render/scenery';
import { WindLines, WindSampler } from './render/windlines';
import { sharedUniforms } from './render/toon';
import { Hud } from './hud';
import { Music } from './audio';
import { Boat } from './sim/boat';
import type { FromWorker, StateMsg, ReadyMsg, InitMsg, TickMsg } from './sim/protocol';
import type { BoatControls } from './sim/boat';

const DEG = Math.PI / 180;
const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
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

// ---- simulation worker
const params = new URLSearchParams(location.search);
const worker = new Worker(new URL('./sim/worker.ts', import.meta.url), { type: 'module' });
const init: InitMsg = {
  type: 'init',
  start: { x: Number(params.get('x') ?? 4300), z: Number(params.get('z') ?? 4500), heading: Number(params.get('hdg') ?? -90) * DEG },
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
    islands = new Islands();
    scene.add(islands.group);
    clouds = new Clouds();
    scene.add(clouds.group);
    windS = new WindSampler(m);
    windLines = new WindLines(windS);
    scene.add(windLines.mesh);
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
const keys = new Set<string>();
window.addEventListener('keydown', (e) => {
  keys.add(e.code);
  if (e.code === 'Enter' && info && !started) start();
  if (e.code === 'KeyT') autoTrim = !autoTrim;
  if (e.code === 'KeyC') camMode = (camMode + 1) % 3;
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
}

// camera: orbit with the mouse, follows the boat
let camYaw = 0, camPitch = 0.2, camDist = 19, camMode = 0;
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
      const i = Math.floor(u) % N, j = Math.floor(v) % N;
      const k = (j * N + i) * 4;
      eta += F[k];
      dx += F[k + 1];
      dz += F[k + 2];
    }
    px = x - dx;
    pz = z - dz;
  }
  return eta;
}

function updateControls(dt: number, s: StateMsg | null) {
  const left = keys.has('KeyA') || keys.has('ArrowLeft'), right = keys.has('KeyD') || keys.has('ArrowRight');
  // tiller: A/left turns the bow to port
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
  // crew hikes to windward as she heels
  if (s) controls.hike = Math.max(0, Math.min(1, (Math.abs(s.hud.heel) / DEG - 2) / 8));
}

const clock = new THREE.Timer();
const camTarget = new THREE.Vector3();
const camPos = new THREE.Vector3();
let titleOrbit = 0;
let hudClock = 0;
function frame() {
  requestAnimationFrame(frame);
  clock.update();
  const dt = Math.min(clock.getDelta(), 0.1);
  sharedUniforms.time.value += dt;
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
    boat.update(s);
    const hdg = s.hud.heading;
    const o = boat.root.position;
    camTarget.lerp(new THREE.Vector3(o.x, o.y + 2.6, o.z), latestFirst ? 1 : 1 - Math.exp(-dt * 8));
    latestFirst = false;
    if (!started) titleOrbit += dt * 0.08;
    const yaw = hdg + Math.PI + camYaw + (started ? 0 : titleOrbit + 2.2);
    if (camMode === 1) {
      // at the helm
      const p = new THREE.Vector3(-2.2, 1.55, s.crew[2] * 0.7).applyQuaternion(boat.root.quaternion).add(o);
      const f = new THREE.Vector3(Math.cos(hdg + camYaw), 0, Math.sin(hdg + camYaw));
      camera.position.copy(p);
      camera.lookAt(p.clone().add(f.multiplyScalar(10)).add(new THREE.Vector3(0, 1.5 - camPitch * 6, 0)));
    } else {
      const d = camMode === 2 ? camDist * 3 : camDist;
      const pitch = camMode === 2 ? Math.max(camPitch, 0.5) : camPitch;
      const want = new THREE.Vector3(
        camTarget.x + Math.cos(yaw) * Math.cos(pitch) * d,
        camTarget.y + Math.sin(pitch) * d,
        camTarget.z + Math.sin(yaw) * Math.cos(pitch) * d,
      );
      camPos.lerp(want, camFirst ? 1 : 1 - Math.exp(-dt * 6));
      camFirst = false;
      const floor = seaHeight(s, camPos.x, camPos.z) + 1.0;
      if (camPos.y < floor) camPos.y = floor;
      camera.position.copy(camPos);
      camera.lookAt(camTarget);
    }
    sky.position.copy(camera.position);
    ocean.setFrame(camera.position, s.turbOff, windS.mean, s.z0, o, hdg, s.hud.speed);
    islands.update(camera.position);
    clouds.update(dt, camera.position, s.aloft[0] * 1.2, s.aloft[1]);
    windLines.update(dt, o, camera.position);
    const w10 = [0, 0];
    windS.at(o.x, 10, o.z, w10);
    (sharedUniforms.windVec.value as THREE.Vector2).set(w10[0], w10[1]);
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
let camFirst = true;
let latestFirst = true;
frame();

// for automated checks
(window as unknown as { __tw: unknown }).__tw = {
  controls,
  get state() { return latest; },
  get ready() { return !!info; },
  start,
  setCam(yaw: number, pitch: number, dist: number, mode = 0) { camYaw = yaw; camPitch = pitch; camDist = dist; camMode = mode; },
  setAuto(v: boolean) { autoTrim = v; },
};
