// The sea surface. Geometry is a world-anchored grid around the camera (fine near, coarse
// far) displaced on the GPU by the same spectral cascades the physics uses, plus the
// boat's own wake. Shading: facet normals (low-poly), light scattered up out of the water
// (deep blue to turquoise, brighter on sunlit crests), sky reflection by Fresnel, sun
// glints, the boat's shadow, and foam from the foam field.

import * as THREE from 'three';
import { envUniforms, SKY_GLSL, FOG_GLSL } from './environment';
import { BIL, DISP } from './glsl';
import { FoamField } from './foam';
import * as TX from './textures';
import type { ReadyMsg } from '../sim/protocol';

function floatTex(data: Float32Array, w: number, h: number, format: THREE.PixelFormat) {
  const t = new THREE.DataTexture(data, w, h, format, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.generateMipmaps = false;
  t.colorSpace = THREE.NoColorSpace;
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
  return [...pos.slice(1).map((v) => -v).reverse(), ...pos];
}

const col = (hex: number) => new THREE.Color(hex);

export class OceanView {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  readonly foam: FoamField;
  private casc: THREE.DataTexture[];
  private wakeTex: THREE.DataTexture;
  private windTex: THREE.DataTexture;
  private windData: Float32Array;
  private fetchTex: THREE.DataTexture;
  readonly cell = 2.2;

  constructor(info: ReadyMsg) {
    const xs = gridCoords(this.cell, 48, 1.08, 7000);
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
    this.wakeTex = floatTex(new Float32Array(info.wake.n * info.wake.n * 2), info.wake.n, info.wake.n, THREE.RGFormat);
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
    const cascL = new THREE.Vector3(C[0].L, C[1].L, C[2].L), cascN = new THREE.Vector3(C[0].N, C[1].N, C[2].N);
    const wakeInfo = new THREE.Vector4(0, 0, info.wake.cell, info.wake.n);
    this.fetchTex = floatTex(new Float32Array(128 * 128).fill(8000), 128, 128, THREE.RedFormat);
    const fetchInfo = new THREE.Vector2(8192 / 128, 128);
    this.foam = new FoamField({ casc0: this.casc[0], casc1: this.casc[1], wake: this.wakeTex, cascL, cascN, wakeInfo, fetch: this.fetchTex, fetchInfo });
    const foamPat = TX.foamPattern();

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        ...envUniforms,
        casc0: { value: this.casc[0] },
        casc1: { value: this.casc[1] },
        casc2: { value: this.casc[2] },
        fetchTex: { value: this.fetchTex },
        fetchInfo: { value: fetchInfo },
        cascL: { value: cascL },
        cascN: { value: cascN },
        center: { value: new THREE.Vector2() },
        centerRel: { value: new THREE.Vector2() },
        wakeTex: { value: this.wakeTex },
        wakeInfo: { value: wakeInfo },
        terrTex: { value: terrTex },
        terrInfo: { value: new THREE.Vector2(info.terrain.cell, info.terrain.n) },
        windTex: { value: this.windTex },
        windInfo: { value: new THREE.Vector4(info.wind.L / info.wind.n, info.wind.n, info.wind.tL / info.wind.tn, info.wind.tn) },
        turbTex: { value: turbTex },
        turbOff: { value: new THREE.Vector2() },
        meanWind: { value: 6 },
        ustarK: { value: 0.1 },
        waveScale: { value: 0.3 },
        foamTex: { value: null },
        foamInfo: { value: new THREE.Vector3(0, 0, 256) },
        foamPat: { value: foamPat },
        foamJ: { value: 0.8 },
        shadowTex: { value: null },
        shadowMat: { value: new THREE.Matrix4() },
        deep: { value: col(0x0b5c86) },
        turq: { value: col(0x1a9ab8) },
        bright: { value: col(0x5cc9d4) },
        shallow: { value: col(0x52d8cf) },
      },
      vertexShader: /* glsl */ `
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
        varying float vHeight;
        ${BIL}
        ${DISP}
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
          vec3 d = disp2(p, w0, w1) * shoal;
          vJ = jacobian(p, 0.9, w0, w1, shoal);
          vec2 q = p + d.xz;
          float wk = wakeAt(q);
          vHeight = d.y + wk;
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
        uniform sampler2D windTex, turbTex;
        uniform vec4 windInfo;
        uniform vec2 turbOff;
        uniform float meanWind, ustarK, waveScale, time, foamJ;
        uniform sampler2D foamTex, foamPat;
        uniform vec3 foamInfo;
        uniform sampler2D shadowTex;
        uniform mat4 shadowMat;
        uniform vec3 deep, turq, bright, shallow;
        varying vec3 vRel;
        varying vec2 vWorldXZ;
        varying vec2 vLabel;
        varying float vJ;
        varying float vDepth;
        varying float vHeight;
        ${SKY_GLSL}
        ${FOG_GLSL}
        ${BIL}
        ${DISP}
        vec2 wind10(vec2 p) {
          vec2 u = bil(windTex, p / windInfo.x, windInfo.y).rg;
          vec2 t = bil(turbTex, (p - turbOff) / windInfo.z, windInfo.w).rg;
          float sp = length(u);
          vec2 a = sp > 0.001 ? u / sp : vec2(1.0, 0.0);
          float us = ustarK * sp;
          return u + a * (2.4 * us * t.x) + vec2(-a.y, a.x) * (1.9 * us * t.y);
        }
        float boatShadow(vec3 world) {
          vec4 sc = shadowMat * vec4(world, 1.0);
          if (sc.x < 0.0 || sc.y < 0.0 || sc.x > 1.0 || sc.y > 1.0) return 1.0;
          float lit = 0.0;
          vec2 px = vec2(1.0 / 1024.0);
          for (int i = -1; i <= 1; i++)
            for (int j = -1; j <= 1; j++) {
              float d = texture(shadowTex, sc.xy + vec2(float(i), float(j)) * px * 1.5).r;
              lit += sc.z - 0.0015 > d ? 0.0 : 1.0;
            }
          return lit / 9.0;
        }
        void main() {
          vec3 n = normalize(cross(dFdx(vRel), dFdy(vRel)));
          if (n.y < 0.0) n = -n;
          vec3 v = normalize(-vRel);
          float dist = length(vRel);
          vec3 world = vRel + cameraPosition;
          // short waves: slope of the finest cascade, felt as ripples on each facet
          vec2 u2 = vLabel / cascL.z * cascN.z;
          float h0 = bil(casc2, u2, cascN.z).r;
          float hx = bil(casc2, u2 + vec2(1.0, 0.0), cascN.z).r;
          float hz = bil(casc2, u2 + vec2(0.0, 1.0), cascN.z).r;
          vec2 slope = vec2(hx - h0, hz - h0) / (cascL.z / cascN.z) * shelterW(vLabel).z;
          // local wind: gusts roughen the surface, lulls go glassy
          vec2 w = wind10(vWorldXZ);
          float ratio = length(w) / max(meanWind, 0.5);
          float rough = smoothstep(0.95, 1.25, ratio);
          float glassy = smoothstep(0.8, 0.55, ratio);
          float near = 1.0 - smoothstep(60.0, 500.0, dist);
          // ripples only sparkle; the facets carry the shape
          vec3 nr = normalize(n + vec3(-slope.x, 0.0, -slope.y) * (0.35 + 0.5 * rough) * near);
          float sh = boatShadow(world);
          // light scattered up out of the water: each facet gets its own tone
          float ndl = max(dot(n, sunDir), 0.0);
          float crest = clamp(vHeight / waveScale, -1.0, 1.0);
          vec2 hv2 = normalize(vec2(v.x, v.z) + 1e-5);
          float facing = dot(n.xz, hv2); // + facet tilted toward the viewer
          float t = 0.42 + 0.9 * (ndl - 0.85) * (0.4 + 0.6 * sh) - 2.2 * facing + 0.22 * crest;
          t = clamp(t, 0.0, 1.0);
          vec3 body = mix(deep, turq, smoothstep(0.0, 0.6, t));
          body = mix(body, bright, smoothstep(0.55, 1.0, t) * (0.4 + 0.6 * sh));
          // thin crests let sunlight through: compressed water (J < 1) glows turquoise
          body = mix(body, bright * 1.08, smoothstep(1.0, foamJ + 0.05, vJ) * 0.5 * sh * (1.0 - smoothstep(100.0, 900.0, dist)));
          // shallows over sand and reef
          float shl = 1.0 - smoothstep(1.0, 12.0, vDepth);
          body = mix(body, shallow, shl * 0.8);
          body *= mix(0.6, 1.0, sh);
          // sky reflection off the facet (capped: the far sea stays blue, not white)
          float cosT = max(dot(n, v), 0.0);
          float F = (0.02 + 0.98 * pow(1.0 - cosT, 5.0)) * (1.0 - 0.3 * rough * near + 0.25 * glassy * near);
          vec3 rd = reflect(-v, n);
          rd.y = max(rd.y, 0.03);
          vec3 c = mix(body, skyBase(normalize(rd)) * vec3(0.85, 0.95, 1.0), clamp(F, 0.0, 0.55));
          // sun glints on the ripples
          vec3 hv = normalize(sunDir + v);
          c += sunColor * pow(max(dot(nr, hv), 0.0), 900.0) * 6.0 * sh * near;
          // foam
          vec2 fu = (vWorldXZ - foamInfo.xy) / foamInfo.z;
          vec2 fe = min(fu, 1.0 - fu);
          float win = smoothstep(0.0, 0.12, min(fe.x, fe.y));
          vec4 Fm = win > 0.0 ? texture(foamTex, fu) : vec4(0.0);
          float pat = 0.6 * texture(foamPat, vWorldXZ / 9.0).r + 0.4 * texture(foamPat, vWorldXZ / 3.3 + 0.37).r;
          float fresh = smoothstep(0.4, 0.5, Fm.r * (0.3 + 1.1 * pat)) * win;
          float lace = smoothstep(0.3, 0.6, Fm.g * pat) * 0.45 * win;
          // spilling crests: a broken white line along the steepest part of each crest
          float crestLine = smoothstep(foamJ + 0.13, foamJ + 0.04, vJ) * smoothstep(0.42, 0.62, pat) * (1.0 - smoothstep(150.0, 700.0, dist));
          lace = max(lace, crestLine * 0.7);
          // beyond the foam window: the breaking crests themselves
          float far = smoothstep(foamJ + 0.03, foamJ - 0.03, vJ) * smoothstep(0.35, 0.6, pat) * (1.0 - win) * (1.0 - smoothstep(600.0, 1500.0, dist));
          // shore break
          float shore = (1.0 - smoothstep(0.1, 0.8, vDepth + 0.5 * pat - 0.2 + 0.2 * sin(time * 0.9 + vLabel.x * 0.05))) * step(-0.6, vDepth);
          float foam = max(max(fresh, far), shore);
          vec3 foamCol = mix(vec3(0.72, 0.84, 0.9), vec3(0.97, 0.99, 1.0), 0.5 + 0.5 * sh) * (0.9 + 0.1 * dot(n, sunDir));
          c = mix(c, mix(c, foamCol, 0.55), lace);
          c = mix(c, foamCol, foam);
          gl_FragColor = vec4(applyHaze(c, dist), 1.0);
          #include <colorspace_fragment>
        }
      `,
    });
    this.material.uniforms.foamTex.value = this.foam.texture;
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

  updateFetch(f: Float32Array) {
    (this.fetchTex.image as { data: Float32Array }).data = f;
    this.fetchTex.needsUpdate = true;
  }

  updateWind(u: Float32Array, v: Float32Array) {
    const d = this.windData;
    for (let i = 0; i < u.length; i++) {
      d[i * 2] = u[i];
      d[i * 2 + 1] = v[i];
    }
    this.windTex.needsUpdate = true;
  }

  setFrame(o: {
    renderer: THREE.WebGLRenderer;
    dt: number;
    camPos: THREE.Vector3;
    turbOff: number[];
    meanWind: number;
    z0: number;
    boat: THREE.Vector3;
    speed: number;
    hs: number;
    foamJ: number;
    wind: number[];
    shadow: { tex: THREE.Texture; mat: THREE.Matrix4 };
  }) {
    const u = this.material.uniforms;
    const cx = Math.floor(o.camPos.x / this.cell) * this.cell, cz = Math.floor(o.camPos.z / this.cell) * this.cell;
    (u.center.value as THREE.Vector2).set(cx, cz);
    (u.centerRel.value as THREE.Vector2).set(cx - o.camPos.x, cz - o.camPos.z);
    (u.turbOff.value as THREE.Vector2).set(o.turbOff[0], o.turbOff[1]);
    u.meanWind.value = o.meanWind;
    u.ustarK.value = 0.41 / Math.log(10 / Math.max(o.z0, 1e-6));
    u.waveScale.value = Math.max(0.15, o.hs * 0.5);
    u.foamJ.value = o.foamJ;
    u.shadowTex.value = o.shadow.tex;
    (u.shadowMat.value as THREE.Matrix4).copy(o.shadow.mat);
    if (o.dt > 0) this.foam.update(o.renderer, o.dt, o.boat.x, o.boat.z, { foamJ: o.foamJ, speed: o.speed, wind: o.wind });
    u.foamTex.value = this.foam.texture;
    (u.foamInfo.value as THREE.Vector3).set(this.foam.origin.x, this.foam.origin.y, this.foam.size);
  }
}
