// Archipelago terrain. The world is periodic with period WORLD_SIZE (the same period
// as the atmosphere grid), so sailing off one edge brings you back on the other.

export const WORLD_SIZE = 8192;

export interface Island {
  name: string;
  x: number;
  z: number;
  r: number; // footprint radius, m
  h: number; // peak height, m
  kind: 'volcano' | 'hill' | 'atoll' | 'key' | 'spire';
  seed: number;
}

export const ISLANDS: Island[] = [
  { name: 'Kalea', x: 2000, z: 2500, r: 1150, h: 300, kind: 'volcano', seed: 1 },
  { name: 'Moana Rings', x: 5400, z: 5300, r: 720, h: 4, kind: 'atoll', seed: 2 },
  { name: 'Twin Keys', x: 6200, z: 1500, r: 420, h: 18, kind: 'hill', seed: 3 },
  { name: 'Long Key', x: 3200, z: 6200, r: 650, h: 9, kind: 'key', seed: 4 },
  { name: 'The Needle', x: 900, z: 5100, r: 160, h: 85, kind: 'spire', seed: 5 },
  { name: 'Paru', x: 5600, z: 3200, r: 650, h: 130, kind: 'hill', seed: 6 },
  { name: 'Little Paru', x: 6450, z: 3700, r: 220, h: 25, kind: 'hill', seed: 7 },
];

const SEAFLOOR = -40;

function hash2(ix: number, iz: number, seed: number) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise in [0,1]. */
export function vnoise(x: number, z: number, seed: number) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, seed), b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed), d = hash2(ix + 1, iz + 1, seed);
  return (a * (1 - sx) + b * sx) * (1 - sz) + (c * (1 - sx) + d * sx) * sz;
}

export function fbm(x: number, z: number, seed: number, oct = 4) {
  let s = 0, a = 0.5, f = 1;
  for (let i = 0; i < oct; i++) {
    s += a * vnoise(x * f, z * f, seed + i * 17);
    f *= 2;
    a *= 0.5;
  }
  return s;
}

/** Ridged noise: sharp crests where the noise crosses its mid value, like eroded ridgelines. */
export function ridged(x: number, z: number, seed: number, oct = 4) {
  let s = 0, a = 0.5, f = 1, w = 1, norm = 0;
  for (let i = 0; i < oct; i++) {
    let n = 1 - Math.abs(2 * vnoise(x * f, z * f, seed + i * 13) - 1);
    n *= n;
    n *= w;
    w = Math.min(1, n * 1.6);
    s += a * n;
    norm += a;
    f *= 2.07;
    a *= 0.5;
  }
  return s / norm;
}

/** Periodic offset from a to b. */
export function wrapDelta(d: number) {
  return d - Math.round(d / WORLD_SIZE) * WORLD_SIZE;
}

function islandHeight(is: Island, x: number, z: number): number {
  const dx = wrapDelta(x - is.x), dz = wrapDelta(z - is.z);
  const rr = Math.hypot(dx, dz);
  if (rr > is.r * 1.9) return -Infinity;
  const ang = Math.atan2(dz, dx);
  // irregular coastline
  const wob = 1 + 0.22 * (fbm(Math.cos(ang) * 1.5 + is.seed * 3, Math.sin(ang) * 1.5, is.seed, 3) - 0.5) * 2;
  const d = rr / (is.r * wob);
  const rough = fbm(x / 180, z / 180, is.seed + 50, 4) - 0.5;
  // eroded ridges and gullies on high ground
  const ridge = ridged(x / 260, z / 260, is.seed + 70, 4) - 0.35;
  // sea cliffs along part of the coast: the land stands up from the shore there
  const cliffMask = Math.max(0, Math.min(1, (fbm(Math.cos(ang) * 2.2 + is.seed, Math.sin(ang) * 2.2, is.seed + 7, 2) - 0.5) / 0.12));
  const cliff = cliffMask * Math.max(0, Math.min(1, (1.0 - d) / 0.07));
  switch (is.kind) {
    case 'volcano': {
      // cone with a summit crater and a fringing reef shelf
      const cone = is.h * Math.pow(Math.max(0, 1 - d), 1.6);
      const crater = d < 0.12 ? -is.h * 0.18 * (1 - d / 0.12) : 0;
      const shelf = 6 * Math.exp(-Math.pow((d - 1.05) / 0.18, 2));
      return cone + crater + shelf + rough * 40 * Math.max(0, 1 - d) + ridge * is.h * 0.45 * Math.pow(Math.max(0, 1 - d), 0.8) + cliff * 16 - 14 * d + 8;
    }
    case 'hill': {
      const dome = is.h * Math.pow(Math.max(0, 1 - d * d), 1.3);
      return dome + rough * 25 * Math.max(0, 1 - d) + ridge * is.h * 0.5 * Math.max(0, 1 - d * d) + cliff * Math.min(14, is.h * 0.4) - 18 * d + 10;
    }
    case 'atoll': {
      // ring reef with a lagoon
      const ring = Math.exp(-Math.pow((d - 0.85) / 0.1, 2));
      const lagoon = d < 0.85 ? -7 : -40 * Math.max(0, d - 1.0);
      return is.h * 2.2 * ring + lagoon + rough * 6 + (d < 0.85 ? 0 : -2);
    }
    case 'key': {
      // elongated low island
      const ex = dx / (is.r * 1.0), ez = dz / (is.r * 0.32);
      const e = Math.hypot(ex, ez) * wob;
      return is.h * Math.pow(Math.max(0, 1 - e * e), 0.8) + rough * 5 - 30 * Math.max(0, e - 1) + 2;
    }
    case 'spire': {
      const sp = is.h * Math.pow(Math.max(0, 1 - d), 0.7);
      return sp + rough * 15 - 25 * d + 6;
    }
  }
}

/** Terrain elevation above mean sea level (negative = seafloor depth). */
export function terrainHeight(x: number, z: number): number {
  let h = SEAFLOOR + 6 * (fbm(x / 900, z / 900, 99, 3) - 0.5);
  for (const is of ISLANDS) {
    const v = islandHeight(is, x, z);
    if (v > h) h = h + (v - h) * 1; // max blend
  }
  return h;
}

/** Precomputed periodic heightmap for fast lookups. */
export class TerrainMap {
  readonly n: number;
  readonly cell: number;
  readonly h: Float32Array;
  constructor(n = 512) {
    this.n = n;
    this.cell = WORLD_SIZE / n;
    this.h = new Float32Array(n * n);
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) this.h[j * n + i] = terrainHeight(i * this.cell, j * this.cell);
  }
  at(x: number, z: number): number {
    const n = this.n;
    let u = x / this.cell, v = z / this.cell;
    u -= Math.floor(u / n) * n;
    v -= Math.floor(v / n) * n;
    let i0 = Math.floor(u), j0 = Math.floor(v);
    if (i0 >= n) i0 = n - 1;
    if (j0 >= n) j0 = n - 1;
    const fu = u - i0, fv = v - j0;
    const i1 = (i0 + 1) % n, j1 = (j0 + 1) % n;
    const H = this.h;
    return (H[j0 * n + i0] * (1 - fu) + H[j0 * n + i1] * fu) * (1 - fv) + (H[j1 * n + i0] * (1 - fu) + H[j1 * n + i1] * fu) * fv;
  }
}
