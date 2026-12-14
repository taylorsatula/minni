// Painted surface textures, generated at startup (no image assets). Low resolution and
// filtered, in the manner of late-90s texture-mapped games; geometry stays low-poly.

import * as THREE from 'three';

type RGB = [number, number, number];

function hash(x: number, y: number, s: number) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Periodic value noise: period px (in lattice cells) along x and y. */
function pnoise(x: number, y: number, px: number, py: number, s: number) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const w = (a: number, p: number) => ((a % p) + p) % p;
  const a = hash(w(ix, px), w(iy, py), s), b = hash(w(ix + 1, px), w(iy, py), s);
  const c = hash(w(ix, px), w(iy + 1, py), s), d = hash(w(ix + 1, px), w(iy + 1, py), s);
  return (a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy;
}

/** Periodic fBm over a W x H texture; base cells cx x cy across the texture. */
function pfbm(u: number, v: number, cx: number, cy: number, s: number, oct = 4) {
  let sum = 0, amp = 0.5, norm = 0;
  for (let o = 0; o < oct; o++) {
    const f = 1 << o;
    sum += amp * pnoise(u * cx * f, v * cy * f, cx * f, cy * f, s + o * 31);
    norm += amp;
    amp *= 0.5;
  }
  return sum / norm;
}

function canvasTex(w: number, h: number, paint: (u: number, v: number, x: number, y: number) => RGB | [number, number, number, number], opts: { srgb?: boolean; alpha?: boolean } = {}) {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const g = cv.getContext('2d')!;
  const img = g.createImageData(w, h);
  const d = img.data;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = paint(x / w, y / h, x, y);
      const o = (y * w + x) * 4;
      d[o] = Math.max(0, Math.min(255, c[0]));
      d[o + 1] = Math.max(0, Math.min(255, c[1]));
      d[o + 2] = Math.max(0, Math.min(255, c[2]));
      d[o + 3] = c.length > 3 ? Math.max(0, Math.min(255, (c as number[])[3])) : 255;
    }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = opts.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  return t;
}

const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const mul = (a: RGB, k: number): RGB => [a[0] * k, a[1] * k, a[2] * k];
const hex = (h: number): RGB => [(h >> 16) & 255, (h >> 8) & 255, h & 255];

/** Teak decking: planks along u, black caulking seams, grain, butt joints. */
export function teak(planks = 8) {
  const base = hex(0xb27a48), dark = hex(0x8a5a33), caulk = hex(0x2a1d14);
  return canvasTex(256, 256, (u, v) => {
    const pv = v * planks, pi = Math.floor(pv), fv = pv - pi;
    const joint = hash(pi, 7, 3); // where this plank's butt joint falls
    const seg = Math.floor(u * 2 + joint * 2);
    const tone = 0.88 + 0.22 * hash(pi, seg, 5);
    const grain = pfbm(u, v, 3, 64, 11, 3);
    const streak = Math.pow(pfbm(u, v, 1, 128, 17, 2), 2);
    let c = mix(base, dark, 0.55 * grain + 0.35 * streak);
    c = mul(c, tone);
    if (fv < 0.07 || fv > 0.97) c = caulk;
    const ju = (u * 2 + joint * 2) % 1;
    if (ju < 0.008) c = caulk;
    return c;
  });
}

/** Gelcoat: near-white with faint mottling and the odd grime streak. */
export function gelcoat() {
  return canvasTex(128, 128, (u, v) => {
    const m = pfbm(u, v, 4, 4, 21, 3);
    const streak = Math.pow(pfbm(u, v, 24, 2, 23, 2), 6) * 0.6;
    const k = 0.955 + 0.05 * m - 0.07 * streak;
    return mul(hex(0xf6f4ef), k);
  });
}

/** Anodized aluminium: brushed lengthwise (v). */
export function aluminium() {
  return canvasTex(64, 64, (u, v) => {
    const b = pfbm(u, v, 32, 1, 41, 3);
    return mul(hex(0xc3c9cf), 0.88 + 0.16 * b);
  });
}

/** Three-strand rope along u: twisted lay with a coloured tracer. */
export function rope(tracer: number) {
  const tr = hex(tracer);
  return canvasTex(64, 16, (u, v) => {
    const lay = (u * 8 + v * 1.0) % 1;
    const strand = Math.floor((u * 8 + v) * 3) % 3;
    let c: RGB = mul(hex(0xefe9da), 0.8 + 0.25 * Math.sin(lay * Math.PI));
    if (strand === 0 && lay > 0.35 && lay < 0.6) c = mul(tr, 0.9 + 0.2 * Math.sin(lay * Math.PI));
    return c;
  });
}

/**
 * Sailcloth over the whole sail (u: luff -> leech, v: foot -> head): Dacron weave,
 * cross-cut seams at the batten rows, tablings along the edges, coloured leech panels.
 */
export function sailcloth(rows: number, panels: { row: number; from: number; color: number }[], tabling = 0xd8d0bf) {
  const base = hex(0xf5f1e6), seam = hex(0xcfc6b2), tab = hex(tabling);
  return canvasTex(512, 512, (u, v) => {
    const y = 1 - v; // canvas y grows down; uv v grows up
    const r = y * rows, ri = Math.floor(r), fr = r - ri;
    let c = base;
    for (const p of panels) if (ri === p.row && u >= p.from) c = hex(p.color);
    const weave = pfbm(u, y, 128, 128, 61, 1) * 0.05 + pfbm(u, y, 8, 8, 67, 3) * 0.04;
    c = mul(c, 0.97 + weave - 0.03);
    // seams (double stitched) at panel joins
    if (fr < 0.012 || fr > 0.988) c = mul(seam, 0.97);
    if (Math.abs(fr - 0.02) < 0.003 || Math.abs(fr - 0.98) < 0.003) c = mul(c, 0.9);
    // tablings at luff, leech and foot
    if (u < 0.018 || u > 0.982 || y < 0.012) c = mix(c, tab, 0.85);
    return c;
  });
}

/** Rock: layered strata with cracks and lichen. */
export function rock() {
  const a = hex(0x7a6a5e), b = hex(0x574a44), lichen = hex(0x8a8a5a);
  return canvasTex(256, 256, (u, v) => {
    const warp = pfbm(u, v, 4, 4, 71, 3);
    const strata = Math.sin((v * 10 + warp * 2.2) * Math.PI * 2) * 0.5 + 0.5;
    const n = pfbm(u, v, 8, 8, 73, 4);
    let c = mix(a, b, 0.55 * strata + 0.45 * n);
    const crack = Math.abs(pfbm(u, v, 6, 6, 79, 3) - 0.5);
    if (crack < 0.018) c = mul(c, 0.6);
    const l = pfbm(u, v, 10, 10, 83, 3);
    if (l > 0.66) c = mix(c, lichen, (l - 0.66) * 2.2);
    return c;
  });
}

/** Grass and scrub: clumped greens with dark tufts. */
export function grass() {
  const a = hex(0x4f9840), b = hex(0x357a3a), c2 = hex(0x7cb34f);
  return canvasTex(256, 256, (u, v) => {
    const n = pfbm(u, v, 6, 6, 91, 4);
    const m = pfbm(u, v, 24, 24, 93, 2);
    let c = mix(b, a, n);
    if (m > 0.62) c = mix(c, c2, (m - 0.62) * 2);
    if (hash(Math.floor(u * 256), Math.floor(v * 256), 97) > 0.985) c = mul(c, 0.7);
    return c;
  });
}

/** Sand: fine grain and soft wind ripples. */
export function sand() {
  const a = hex(0xecd8a6), b = hex(0xd8bf86);
  return canvasTex(256, 256, (u, v) => {
    const rip = Math.sin((u * 18 + pfbm(u, v, 4, 4, 101, 3) * 3) * Math.PI * 2) * 0.5 + 0.5;
    const g = hash(Math.floor(u * 256), Math.floor(v * 256), 103);
    return mul(mix(a, b, 0.25 * rip + 0.35 * pfbm(u, v, 8, 8, 107, 3)), 0.94 + 0.08 * g);
  });
}

/** Palm bark: ringed segments along v. */
export function bark() {
  const a = hex(0x8c6440), b = hex(0x5e4129);
  return canvasTex(64, 128, (u, v) => {
    const ring = (v * 14) % 1;
    const n = pfbm(u, v, 4, 8, 111, 3);
    let c = mix(a, b, n * 0.6);
    if (ring < 0.12) c = mul(c, 0.7);
    return c;
  });
}

/** Palm frond with alpha: a rib along u and leaflets angled toward the tip. */
export function frond() {
  const a = hex(0x3f9a3c), b = hex(0x7ec455), rib = hex(0xb9c86a);
  return canvasTex(128, 64, (u, v) => {
    const y = Math.abs(v - 0.5) * 2; // 0 at the rib
    const width = Math.sin(Math.PI * Math.min(1, u * 1.05)) * 0.95;
    // leaflets: diagonal strips
    const leaf = ((u * 22 - y * 1.6) % 1 + 1) % 1;
    const inLeaf = leaf < 0.72 && y < width;
    if (y < 0.05) return [...rib, 255] as [number, number, number, number];
    if (!inLeaf) return [0, 0, 0, 0];
    const c = mix(a, b, 0.5 + 0.5 * Math.sin(leaf * Math.PI) * (1 - y));
    return [...mul(c, 0.85 + 0.25 * (1 - y)), 255] as [number, number, number, number];
  });
}

/** Foam: bubbly cellular pattern (grey levels), used to break foam into patches. */
export function foamPattern() {
  const N = 256, cells = 10;
  const px = (i: number, j: number) => {
    const ii = ((i % cells) + cells) % cells, jj = ((j % cells) + cells) % cells;
    return [(i + hash(ii, jj, 131)) / cells, (j + hash(ii, jj, 137)) / cells];
  };
  const cell = (u: number, v: number) => {
    const ci = Math.floor(u * cells), cj = Math.floor(v * cells);
    let d1 = 9, d2 = 9;
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++) {
        const p = px(ci + a, cj + b);
        const dx = u - p[0], dy = v - p[1];
        const d = dx * dx + dy * dy;
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) d2 = d;
      }
    return Math.sqrt(d2) - Math.sqrt(d1);
  };
  return canvasTex(
    N,
    N,
    (u, v) => {
      const e = cell(u, v) * cells; // 0 on cell borders
      const fine = pfbm(u, v, 32, 32, 139, 2);
      const k = Math.min(1, e * 1.6) * 0.75 + fine * 0.25;
      const g = 255 * k;
      return [g, g, g];
    },
    { srgb: false },
  );
}
