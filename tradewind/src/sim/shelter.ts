// Fetch: how far the wind has blown over open water to reach a point. Waves are made by
// the wind over that distance, so behind an island, or inside a reef, the sea is smaller.
//
// The ocean spectrum is regional (open-sea fetch). Here each wave band is scaled by the
// local fetch: the wind sea grows like the square root of fetch (fetch-limited growth),
// short chop re-forms within a few hundred metres, and long swell bends around islands
// (diffraction), so it is only partly blocked.

import { WORLD_SIZE, TerrainMap } from './terrain';

export const SHELTER_N = 128;

export class Shelter {
  readonly n = SHELTER_N;
  readonly cell = WORLD_SIZE / SHELTER_N;
  readonly fetch = new Float32Array(SHELTER_N * SHELTER_N);
  dir = NaN; // direction the wind blows toward, rad, when last computed
  version = 0;

  constructor(private terrain: TerrainMap) {
    this.fetch.fill(8000);
  }

  private back = new Float32Array(SHELTER_N * SHELTER_N);
  private row = -1; // next row of a recompute in progress (-1: idle)
  private pendingDir = 0;

  /**
   * Keep the fetch field current. A swing of more than a few degrees starts a recompute,
   * done a few rows per call so the simulation never stalls; full = do it all now.
   */
  update(windDir: number, full = false) {
    if (this.row < 0) {
      if (!isNaN(this.dir)) {
        const d = Math.abs(Math.atan2(Math.sin(windDir - this.dir), Math.cos(windDir - this.dir)));
        if (d < 6 * (Math.PI / 180)) return false;
      }
      this.row = 0;
      this.pendingDir = windDir;
    }
    const rows = full ? this.n : 3;
    const end = Math.min(this.n, this.row + rows);
    this.computeRows(this.row, end, this.pendingDir);
    this.row = end;
    if (this.row >= this.n) {
      this.fetch.set(this.back);
      this.dir = this.pendingDir;
      this.row = -1;
      this.version++;
      return true;
    }
    return false;
  }

  private computeRows(j0: number, j1: number, windDir: number) {
    const ux = -Math.cos(windDir), uz = -Math.sin(windDir); // upwind
    const n = this.n, step = 32, max = 8000;
    for (let j = j0; j < j1; j++)
      for (let i = 0; i < n; i++) {
        const x0 = (i + 0.5) * this.cell, z0 = (j + 0.5) * this.cell;
        let f = max;
        if (this.terrain.at(x0, z0) > 0.3) f = 0;
        else
          for (let s = step; s < max; s += step) {
            if (this.terrain.at(x0 + ux * s, z0 + uz * s) > 0.3) {
              f = s;
              break;
            }
          }
        this.back[j * n + i] = f;
      }
  }

  fetchAt(x: number, z: number) {
    const n = this.n;
    let u = x / this.cell - 0.5, v = z / this.cell - 0.5;
    u -= Math.floor(u / n) * n;
    v -= Math.floor(v / n) * n;
    const i0 = Math.floor(u) % n, j0 = Math.floor(v) % n, i1 = (i0 + 1) % n, j1 = (j0 + 1) % n;
    const fu = u - Math.floor(u), fv = v - Math.floor(v);
    const F = this.fetch;
    return (F[j0 * n + i0] * (1 - fu) + F[j0 * n + i1] * fu) * (1 - fv) + (F[j1 * n + i0] * (1 - fu) + F[j1 * n + i1] * fu) * fv;
  }

  /** Amplitude factors for the three cascades (swell, wind sea, chop) at a fetch. */
  static weights(f: number, out: number[]) {
    out[0] = Math.min(1, 0.35 + 0.65 * Math.sqrt(f / 8000));
    out[1] = Math.max(0.15, Math.min(1, Math.sqrt(f / 3000)));
    out[2] = Math.max(0.3, Math.min(1, Math.sqrt(f / 400)));
    return out;
  }
}
