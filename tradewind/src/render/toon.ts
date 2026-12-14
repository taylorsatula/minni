// A flat-shaded toon material for every solid object: facet normals from screen-space
// derivatives (so any mesh reads as low-poly), banded sun light with lavender shadows,
// and the sky's haze with distance.

import * as THREE from 'three';
import { SKY_GLSL, TOON_GLSL } from './shaders';

export const sharedUniforms = {
  sunDir: { value: new THREE.Vector3(-0.72, 0.42, 0.55).normalize() },
  fogDist: { value: 5200 },
  time: { value: 0 },
  windVec: { value: new THREE.Vector2(-6, 0) },
};

export interface ToonOpts {
  color?: THREE.ColorRepresentation;
  vertexColors?: boolean;
  side?: THREE.Side;
  translucent?: number; // light through a thin surface (sails, leaves)
  sway?: boolean; // palms bending in the wind
  emissive?: number;
}

export function toonMaterial(o: ToonOpts = {}) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      ...sharedUniforms,
      baseColor: { value: new THREE.Color(o.color ?? 0xffffff) },
      translucent: { value: o.translucent ?? 0 },
      emissive: { value: o.emissive ?? 0 },
    },
    vertexColors: !!o.vertexColors,
    side: o.side ?? THREE.FrontSide,
    defines: o.sway ? { SWAY: 1 } : {},
    vertexShader: /* glsl */ `
      uniform float time;
      uniform vec2 windVec;
      varying vec3 vView;
      varying vec3 vColor;
      void main() {
        vec4 lp = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          vec4 vp = modelViewMatrix * instanceMatrix * lp;
        #else
          vec4 vp = modelViewMatrix * lp;
        #endif
        #ifdef SWAY
          // bend with height: the wind's drag on fronds, plus gust flutter
          vec4 wp = modelMatrix * instanceMatrix * lp;
          float hgt = max(position.y, 0.0);
          float ph = wp.x * 0.05 + wp.z * 0.043;
          float gust = 0.75 + 0.25 * sin(time * 1.7 + ph) + 0.12 * sin(time * 5.3 + ph * 3.0);
          vec2 off = windVec * 0.0022 * hgt * hgt * gust;
          vp.xyz += mat3(viewMatrix) * vec3(off.x, 0.0, off.y);
        #endif
        vView = vp.xyz;
        #ifdef USE_COLOR
          vColor = color;
        #else
          vColor = vec3(1.0);
        #endif
        gl_Position = projectionMatrix * vp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 baseColor;
      uniform float translucent;
      uniform float emissive;
      varying vec3 vView;
      varying vec3 vColor;
      ${SKY_GLSL}
      ${TOON_GLSL}
      void main() {
        // facet normal from view-space derivatives (camera-relative: precise anywhere in the world)
        vec3 n = normalize(cross(dFdx(vView), dFdy(vView)));
        vec3 v = normalize(-vView);
        if (dot(n, v) < 0.0) n = -n;
        vec3 sunV = normalize(mat3(viewMatrix) * sunDir);
        vec3 base = baseColor * vColor;
        vec3 c = toonLight(base, n, v, sunV);
        if (translucent > 0.0) {
          float back = smoothstep(0.0, 0.2, -dot(n, sunV)) * max(dot(-v, sunV), 0.0);
          c += base * vec3(1.0, 0.85, 0.6) * back * translucent;
        }
        c = mix(c, base, emissive);
        vec3 rel = transpose(mat3(viewMatrix)) * vView;
        gl_FragColor = vec4(haze(c, rel), 1.0);
      }
    `,
  });
  return mat;
}

/** Dark back-face shell for ink outlines (inverted hull). */
export function outlineMaterial(thickness = 0.03, color: THREE.ColorRepresentation = 0x1a1030) {
  return new THREE.ShaderMaterial({
    uniforms: { ...sharedUniforms, thick: { value: thickness }, ink: { value: new THREE.Color(color) } },
    side: THREE.BackSide,
    vertexShader: /* glsl */ `
      uniform float thick;
      attribute vec3 smoothNormal;
      varying vec3 vWorld;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vec3 wn = normalize(mat3(modelMatrix) * smoothNormal);
        float d = length(cameraPosition - wp.xyz);
        vec3 vp = (modelViewMatrix * vec4(position, 1.0)).xyz + mat3(viewMatrix) * wn * thick * clamp(d / 12.0, 0.6, 4.0);
        vWorld = transpose(mat3(viewMatrix)) * vp;
        gl_Position = projectionMatrix * vec4(vp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 ink;
      varying vec3 vWorld;
      ${SKY_GLSL}
      void main() { gl_FragColor = vec4(haze(ink, vWorld), 1.0); }
    `,
  });
}

/** Adds a 'smoothNormal' attribute: normals averaged over coincident positions. */
export function addSmoothNormals(geo: THREE.BufferGeometry) {
  const pos = geo.getAttribute('position');
  const idx = geo.getIndex();
  const n = pos.count;
  const acc = new Map<string, THREE.Vector3>();
  const key = (i: number) => `${pos.getX(i).toFixed(3)},${pos.getY(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`;
  const triCount = idx ? idx.count / 3 : n / 3;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const get = (t: number, k: number) => (idx ? idx.getX(t * 3 + k) : t * 3 + k);
  for (let t = 0; t < triCount; t++) {
    const i0 = get(t, 0), i1 = get(t, 1), i2 = get(t, 2);
    a.fromBufferAttribute(pos, i0);
    b.fromBufferAttribute(pos, i1);
    c.fromBufferAttribute(pos, i2);
    const fn = b.clone().sub(a).cross(c.clone().sub(a));
    for (const i of [i0, i1, i2]) {
      const k = key(i);
      const v = acc.get(k) ?? new THREE.Vector3();
      v.add(fn);
      acc.set(k, v);
    }
  }
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const v = acc.get(key(i))!.clone().normalize();
    out[i * 3] = v.x;
    out[i * 3 + 1] = v.y;
    out[i * 3 + 2] = v.z;
  }
  geo.setAttribute('smoothNormal', new THREE.BufferAttribute(out, 3));
  return geo;
}

/** Mesh plus ink outline sharing its geometry. */
export function inked(geo: THREE.BufferGeometry, mat: THREE.Material, thickness = 0.025) {
  addSmoothNormals(geo);
  const g = new THREE.Group();
  const m = new THREE.Mesh(geo, mat);
  const o = new THREE.Mesh(geo, outlineMaterial(thickness));
  g.add(m, o);
  return g;
}
