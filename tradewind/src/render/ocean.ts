// The sea surface. Geometry is a world-anchored grid around the camera (fine near, coarse
// far) displaced on the GPU by the same spectral cascades the physics uses, plus the
// boat's own wake field. Shading is toon: banded by facet orientation, foam where the
// surface folds (Jacobian of the horizontal displacement < 1), lighter where shallow,
// darker where the local wind is gusting (cat's paws), glitter from the short waves.

import * as THREE from 'three';
import { sharedUniforms } from './toon';
import { SKY_GLSL } from './shaders';
import type { ReadyMsg } from '../sim/protocol';

const BIL = /* glsl */ `
vec4 bil(sampler2D t, vec2 u, float N) {
  vec2 f = floor(u);
  vec2 fr = u - f;
  ivec2 i0 = ivec2(mod(f, N));
  ivec2 i1 = ivec2(mod(f + 1.0, N));
  vec4 a = texelFetch(t, ivec2(i0.x, i0.y), 0);
  vec4 b = texelFetch(t, ivec2(i1.x, i0.y), 0);
  vec4 c = texelFetch(t, ivec2(i0.x, i1.y), 0);
  vec4 d = texelFetch(t, ivec2(i1.x, i1.y), 0);
  return mix(mix(a, b, fr.x), mix(c, d, fr.x), fr.y);
}
`;

function floatTex(data: Float32Array, w: number, h: number, format: THREE.PixelFormat) {
  const t = new THREE.DataTexture(data, w, h, format, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

function gridCoords(c0: number, inner: number, grow: number, far: number) {
  const pos: number[] = [0];
  let x = 0, c = c0;
  for (let i = 0; i < inner; i++) {
    x += c0;
    pos.push(x);
  }
  while (x < far) {
    c *= grow;
    x += c;
    pos.push(x);
  }
  const all = [...pos.slice(1).map((v) => -v).reverse(), ...pos];
  return all;
}

export class OceanView {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  private casc: THREE.DataTexture[];
  private wakeTex: THREE.DataTexture;
  private windTex: THREE.DataTexture;
  private windData: Float32Array;
  readonly cell = 1.5;

  constructor(info: ReadyMsg) {
    const xs = gridCoords(this.cell, 64, 1.075, 7000);
    const n = xs.length;
    const pos = new Float32Array(n * n * 3);
    const cellA = new Float32Array(n * n);
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        pos[k * 3] = xs[i];
        pos[k * 3 + 2] = xs[j];
        const ci = xs[Math.min(i + 1, n - 1)] - xs[Math.max(i - 1, 0)];
        const cj = xs[Math.min(j + 1, n - 1)] - xs[Math.max(j - 1, 0)];
        cellA[k] = 0.5 * Math.max(ci, cj);
      }
    const idx = new Uint32Array((n - 1) * (n - 1) * 6);
    let o = 0;
    for (let j = 0; j < n - 1; j++)
      for (let i = 0; i < n - 1; i++) {
        const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
        // alternate the diagonal for a less regular facet pattern
        if ((i + j) & 1) {
          idx[o++] = a; idx[o++] = c; idx[o++] = b;
          idx[o++] = b; idx[o++] = c; idx[o++] = d;
        } else {
          idx[o++] = a; idx[o++] = c; idx[o++] = d;
          idx[o++] = a; idx[o++] = d; idx[o++] = b;
        }
      }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('cell', new THREE.BufferAttribute(cellA, 1));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));

    this.casc = info.cascades.map((c) => floatTex(new Float32Array(c.N * c.N * 4), c.N, c.N, THREE.RGBAFormat));
    this.wakeTex = floatTex(new Float32Array(info.wake.n * info.wake.n), info.wake.n, info.wake.n, THREE.RedFormat);
    this.windData = new Float32Array(info.wind.n * info.wind.n * 2);
    this.windTex = floatTex(this.windData, info.wind.n, info.wind.n, THREE.RGFormat);
    const turb = new Float32Array(info.wind.tn * info.wind.tn * 2);
    for (let i = 0; i < info.wind.tn * info.wind.tn; i++) {
      turb[i * 2] = info.wind.tu[i];
      turb[i * 2 + 1] = info.wind.tv[i];
    }
    const turbTex = floatTex(turb, info.wind.tn, info.wind.tn, THREE.RGFormat);
    const terrTex = floatTex(info.terrain.h, info.terrain.n, info.terrain.n, THREE.RedFormat);

    const C = info.cascades;
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        ...sharedUniforms,
        casc0: { value: this.casc[0] },
        casc1: { value: this.casc[1] },
        casc2: { value: this.casc[2] },
        cascL: { value: new THREE.Vector3(C[0].L, C[1].L, C[2].L) },
        cascN: { value: new THREE.Vector3(C[0].N, C[1].N, C[2].N) },
        center: { value: new THREE.Vector2() },
        wakeTex: { value: this.wakeTex },
        wakeInfo: { value: new THREE.Vector4(0, 0, info.wake.cell, info.wake.n) },
        terrTex: { value: terrTex },
        terrInfo: { value: new THREE.Vector2(info.terrain.cell, info.terrain.n) },
        windTex: { value: this.windTex },
        windInfo: { value: new THREE.Vector4(info.wind.L / info.wind.n, info.wind.n, info.wind.tL / info.wind.tn, info.wind.tn) },
        turbTex: { value: turbTex },
        turbOff: { value: new THREE.Vector2() },
        meanWind: { value: 6 },
        ustarK: { value: 0.1 },
        hullRel: { value: new THREE.Vector3() },
        centerRel: { value: new THREE.Vector2() },
        hullFwd: { value: new THREE.Vector2(1, 0) },
        boatSpeed: { value: 0 },
      },
      vertexShader: /* glsl */ `
        uniform sampler2D casc0, casc1;
        uniform vec3 cascL, cascN;
        uniform vec2 center;
        uniform vec2 centerRel; // center - camera.xz, computed in double precision
        uniform sampler2D wakeTex;
        uniform vec4 wakeInfo;
        uniform sampler2D terrTex;
        uniform vec2 terrInfo;
        attribute float cell;
        varying vec3 vRel;
        varying vec2 vWorldXZ;
        varying vec2 vLabel;
        varying float vJ;
        varying float vDepth;
        varying float vWakeSlope;
        ${BIL}
        vec3 disp(vec2 p, float w0, float w1) {
          vec4 a = bil(casc0, p / cascL.x * cascN.x, cascN.x);
          vec4 b = bil(casc1, p / cascL.y * cascN.y, cascN.y);
          return w0 * vec3(a.y, a.x, a.z) + w1 * vec3(b.y, b.x, b.z);
        }
        float wakeAt(vec2 p) {
          vec2 u = (p - wakeInfo.xy) / wakeInfo.z;
          float e = min(min(u.x, u.y), min(wakeInfo.w - 1.0 - u.x, wakeInfo.w - 1.0 - u.y));
          if (e <= 0.0) return 0.0;
          return bil(wakeTex, u, wakeInfo.w).r * smoothstep(0.0, 12.0, e);
        }
        void main() {
          vec2 p = center + position.xz;
          float w0 = 1.0 - smoothstep(10.0, 40.0, cell);
          float w1 = 1.0 - smoothstep(2.5, 7.0, cell);
          float depth = -bil(terrTex, p / terrInfo.x, terrInfo.y).r;
          float shoal = smoothstep(0.3, 9.0, depth);
          vec3 d = disp(p, w0, w1) * shoal;
          float e = 0.9;
          vec3 xp = disp(p + vec2(e, 0.0), w0, w1), xm = disp(p - vec2(e, 0.0), w0, w1);
          vec3 zp = disp(p + vec2(0.0, e), w0, w1), zm = disp(p - vec2(0.0, e), w0, w1);
          float jxx = 1.0 + shoal * (xp.x - xm.x) / (2.0 * e);
          float jzz = 1.0 + shoal * (zp.z - zm.z) / (2.0 * e);
          float jxz = shoal * (zp.x - zm.x) / (2.0 * e);
          float jzx = shoal * (xp.z - xm.z) / (2.0 * e);
          vJ = jxx * jzz - jxz * jzx;
          vec2 q = p + d.xz;
          float wk = wakeAt(q);
          float ws = length(vec2(wakeAt(q + vec2(0.5, 0.0)) - wakeAt(q - vec2(0.5, 0.0)), wakeAt(q + vec2(0.0, 0.5)) - wakeAt(q - vec2(0.0, 0.5))));
          vWakeSlope = ws;
          vec3 rel = vec3(position.x + centerRel.x + d.x, d.y + wk - cameraPosition.y, position.z + centerRel.y + d.z);
          vRel = rel;
          vWorldXZ = q;
          vLabel = p;
          vDepth = depth;
          gl_Position = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(rel, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D casc2;
        uniform vec3 cascL, cascN;
        uniform sampler2D windTex, turbTex;
        uniform vec4 windInfo;
        uniform vec2 turbOff;
        uniform float meanWind;
        uniform float ustarK;
        uniform float time;
        uniform vec3 hullRel; // hull position relative to the camera
        uniform vec2 hullFwd;
        uniform float boatSpeed;
        varying vec3 vRel;
        varying vec2 vWorldXZ;
        varying vec2 vLabel;
        varying float vJ;
        varying float vDepth;
        varying float vWakeSlope;
        ${SKY_GLSL}
        ${BIL}
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float vnoise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
        }
        vec2 wind10(vec2 p) {
          vec2 u = bil(windTex, p / windInfo.x, windInfo.y).rg;
          vec2 t = bil(turbTex, (p - turbOff) / windInfo.z, windInfo.w).rg;
          float sp = length(u);
          vec2 a = sp > 0.001 ? u / sp : vec2(1.0, 0.0);
          float us = ustarK * sp;
          return u + a * (2.4 * us * t.x) + vec2(-a.y, a.x) * (1.9 * us * t.y);
        }
        void main() {
          vec3 n = normalize(cross(dFdx(vRel), dFdy(vRel)));
          if (n.y < 0.0) n = -n;
          vec3 v = normalize(-vRel);
          float dist = length(vRel);
          float ndv = max(dot(n, v), 0.0);
          float ndl = dot(n, sunDir);
          // short waves: slope of the finest cascade, felt as ripples on each facet
          vec2 u2 = vLabel / cascL.z * cascN.z;
          float h0 = bil(casc2, u2, cascN.z).r;
          float hx = bil(casc2, u2 + vec2(1.0, 0.0), cascN.z).r;
          float hz = bil(casc2, u2 + vec2(0.0, 1.0), cascN.z).r;
          vec2 slope = vec2(hx - h0, hz - h0) / (cascL.z / cascN.z);
          // local wind: gust patches roughen the surface (darker), lulls go glassy
          vec2 w = wind10(vWorldXZ);
          float ratio = length(w) / max(meanWind, 0.5);
          float rough = smoothstep(0.95, 1.25, ratio);
          float glassy = smoothstep(0.8, 0.55, ratio);
          float fade = 1.0 - smoothstep(80.0, 600.0, dist);
          vec3 nr = normalize(n + vec3(-slope.x, 0.0, -slope.y) * (0.6 + 0.8 * rough) * fade);
          // tone: reflection of the bright sky toward grazing angles, sun-facing facets
          float fres = pow(1.0 - max(dot(nr, v), 0.0), 2.2);
          float tone = 0.62 * fres + 0.28 * smoothstep(-0.1, 0.8, ndl) + 0.1 * smoothstep(0.4, 0.95, n.y);
          tone -= 0.08 * rough * fade;
          tone += 0.10 * glassy * fade;
          vec3 deep = vec3(0.02, 0.17, 0.42);
          vec3 mid = vec3(0.04, 0.36, 0.68);
          vec3 lite = vec3(0.17, 0.62, 0.84);
          vec3 pale = vec3(0.55, 0.86, 0.95);
          float s = 0.03;
          vec3 c = deep;
          c = mix(c, mid, smoothstep(0.30 - s, 0.30 + s, tone));
          c = mix(c, lite, smoothstep(0.52 - s, 0.52 + s, tone));
          c = mix(c, pale, smoothstep(0.78 - s, 0.78 + s, tone));
          // shallows over sand and reef
          float sh = 1.0 - smoothstep(1.5, 14.0, vDepth);
          c = mix(c, mix(vec3(0.15, 0.78, 0.78), vec3(0.62, 0.95, 0.86), 1.0 - smoothstep(0.5, 4.0, vDepth)), sh * 0.85);
          // whitecaps where the surface folds; broken into shapes
          float nz = vnoise(vLabel * 0.35 + time * 0.05) * 0.6 + vnoise(vLabel * 1.3) * 0.4;
          float foam = smoothstep(0.62, 0.48, vJ + 0.18 * nz);
          // shore break
          foam = max(foam, (1.0 - smoothstep(0.15, 0.9, vDepth + 0.4 * nz + 0.25 * sin(time * 0.9 + vLabel.x * 0.05))) * step(-0.5, vDepth));
          // boat wake: steep wake slopes and the churned water just behind the hull
          vec2 rel = vRel.xz - hullRel.xz;
          float along = dot(rel, hullFwd);
          float across = abs(dot(rel, vec2(-hullFwd.y, hullFwd.x)));
          float spd = clamp(hullFwd.x * 0.0 + boatSpeed / 3.0, 0.0, 1.0);
          float len = 4.0 + 10.0 * spd;
          float churn = smoothstep(-3.2, -4.2, along) * (1.0 - smoothstep(0.2, 0.7 + 0.05 * max(-along - 4.0, 0.0), across)) * (1.0 - smoothstep(len * 0.5, len, -along - 3.5));
          foam = max(foam, smoothstep(0.2, 0.32, vWakeSlope + 0.08 * nz) * (1.0 - smoothstep(12.0, 22.0, length(rel))));
          foam = max(foam, step(0.5, churn * spd * (0.35 + 0.9 * vnoise(vec2(along * 0.9 - time * 0.0, across * 3.0) + 0.0) * nz + 0.2)));
          c = mix(c, vec3(0.96, 0.97, 1.0), foam * (ndl > 0.0 ? 1.0 : 0.85));
          // sun glitter
          float sp = dot(reflect(-sunDir, nr), v);
          float glit = step(0.992 - 0.004 * rough, sp) * fade;
          c = mix(c, vec3(1.0, 0.97, 0.85), glit);
          gl_FragColor = vec4(haze(c, vRel), 1.0);
        }
      `,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
  }

  updateFields(cascades: Float32Array[], wake: Float32Array, wakeOrigin: number[]) {
    for (let i = 0; i < this.casc.length; i++) {
      (this.casc[i].image as { data: Float32Array }).data = cascades[i];
      this.casc[i].needsUpdate = true;
    }
    (this.wakeTex.image as { data: Float32Array }).data = wake;
    this.wakeTex.needsUpdate = true;
    const wi = this.material.uniforms.wakeInfo.value as THREE.Vector4;
    wi.x = wakeOrigin[0];
    wi.y = wakeOrigin[1];
  }

  updateWind(u: Float32Array, v: Float32Array) {
    const d = this.windData;
    let sx = 0, sz = 0;
    for (let i = 0; i < u.length; i++) {
      d[i * 2] = u[i];
      d[i * 2 + 1] = v[i];
    }
    void sx;
    void sz;
    this.windTex.needsUpdate = true;
  }

  setFrame(camPos: THREE.Vector3, turbOff: number[], meanWind: number, z0: number, hull: THREE.Vector3, heading: number, speed: number) {
    const u = this.material.uniforms;
    u.boatSpeed.value = speed;
    const cx = Math.floor(camPos.x / this.cell) * this.cell, cz = Math.floor(camPos.z / this.cell) * this.cell;
    (u.center.value as THREE.Vector2).set(cx, cz);
    (u.centerRel.value as THREE.Vector2).set(cx - camPos.x, cz - camPos.z);
    (u.turbOff.value as THREE.Vector2).set(turbOff[0], turbOff[1]);
    u.meanWind.value = meanWind;
    u.ustarK.value = 0.41 / Math.log(10 / Math.max(z0, 1e-6));
    (u.hullRel.value as THREE.Vector3).copy(hull).sub(camPos);
    (u.hullFwd.value as THREE.Vector2).set(Math.cos(heading), Math.sin(heading));
  }
}
