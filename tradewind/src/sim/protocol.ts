// Messages between the main thread (rendering, input, audio) and the simulation worker.

import type { BoatControls } from './boat';

export interface InitMsg {
  type: 'init';
  start: { x: number; z: number; heading: number };
  weather: { aloftSpeed: number; aloftDir: number };
  seaHours: number;
}

export interface TickMsg {
  type: 'tick';
  dt: number; // wall-clock seconds since the last tick
  controls: BoatControls;
  /** Buffers handed back for reuse after the previous state was drawn. */
  recycle: ArrayBuffer[];
}

export interface ReadyMsg {
  type: 'ready';
  cascades: { L: number; N: number }[];
  wake: { n: number; cell: number };
  wind: { n: number; L: number; tn: number; tL: number; tu: Float32Array; tv: Float32Array };
  terrain: { n: number; cell: number; h: Float32Array };
}

export interface HudState {
  speed: number; // through the water, m/s
  sog: number; // over ground, m/s
  heading: number;
  heel: number;
  pitch: number;
  tws: number;
  twd: number; // direction the true wind comes FROM, rad (atan2 convention)
  aws: number;
  awa: number; // signed, + = from starboard
  leeway: number;
  boomAngle: number;
  boomLimit: number;
  mainTell: number; // flow angle at the main's luff (deg), + = drawing
  jibTell: number;
  mainLuff: number; // cloth motion (m/s rms) — luffing / flogging
  jibLuff: number;
  hs: number;
  tp: number;
  grounded: number;
  boomImpulse: number;
  jibSide: number;
  rudder: number;
  heelMoment: number;
}

export interface StateMsg {
  type: 'state';
  time: number;
  steps: number;
  simMs: number;
  // boat
  origin: number[]; // world position of the boat-frame origin
  quat: number[];
  vel: number[];
  angVel: number[];
  boom: number;
  rudder: number;
  crew: number[]; // boat frame
  main: Float32Array; // cloth vertex positions, boat frame
  jib: Float32Array;
  jibClewSheet: number[]; // [port, stbd] sheet lengths
  /** Per horizontal strip of each sail: flow angle (rad, signed) and separated fraction 0..1. */
  mainAlpha: number[];
  mainSep: number[];
  jibAlpha: number[];
  jibSep: number[];
  // sea
  cascades: Float32Array[]; // N*N*4 (eta, Dx, Dz, 0)
  wake: Float32Array; // n*n*2: wake elevation, hull pressure head (depth of hull below the surface)
  wakeOrigin: number[];
  // air
  windVersion: number;
  windU?: Float32Array;
  windV?: Float32Array;
  turbOff: number[];
  regionalWind: number[]; // speed, direction (toward) of the wind driving the sea
  /** Surface folding threshold: the area with J below this is actively breaking. */
  foamJ: number;
  shelterVersion: number;
  fetch?: Float32Array; // SHELTER_N^2, metres of open water upwind (sent when it changes)
  whitecap: number; // whitecap coverage fraction for the current wind
  z0: number;
  aloft: number[]; // speed, direction (toward)
  hud: HudState;
}

export type ToWorker = InitMsg | TickMsg;
export type FromWorker = ReadyMsg | StateMsg;
