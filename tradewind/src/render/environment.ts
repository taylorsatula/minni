// Sky, sun, sky light and haze. Everything lit by the same sun; the haze color is the sky's
// horizon color so distant islands melt into it.

import * as THREE from 'three';

const lin = (hex: number) => new THREE.Color(hex); // ColorManagement converts sRGB hex to linear

export const ENV = {
  sunDir: new THREE.Vector3(-0.62, 0.95, 0.58).normalize(),
  zenith: lin(0x1f74cc),
  horizon: lin(0xbfe6f4),
  sunColor: lin(0xfff2dc),
  fogDensity: 1 / 8500,
};

export const SKY_GLSL = /* glsl */ `
uniform vec3 skyZenith;
uniform vec3 skyHorizon;
uniform vec3 sunDir;
uniform vec3 sunColor;
vec3 skyBase(vec3 d) {
  float h = max(d.y, 0.0);
  vec3 c = mix(skyHorizon, skyZenith, pow(smoothstep(0.0, 1.0, h), 0.5));
  float s = max(dot(d, sunDir), 0.0);
  c += sunColor * (pow(s, 10.0) * 0.18 + pow(s, 180.0) * 0.9);
  return c;
}
`;

export const FOG_GLSL = /* glsl */ `
uniform float fogDensity;
vec3 applyHaze(vec3 c, float dist) {
  float f = 1.0 - exp(-pow(fogDensity * dist, 2.0));
  return mix(c, skyHorizon, clamp(f, 0.0, 1.0));
}
`;

export const envUniforms = {
  skyZenith: { value: ENV.zenith },
  skyHorizon: { value: ENV.horizon },
  sunDir: { value: ENV.sunDir },
  sunColor: { value: ENV.sunColor },
  fogDensity: { value: ENV.fogDensity },
  time: { value: 0 },
};

export function makeSky() {
  const geo = new THREE.SphereGeometry(10000, 48, 24);
  const mat = new THREE.ShaderMaterial({
    uniforms: envUniforms,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      uniform float time;
      ${SKY_GLSL}
      float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n2(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y);
      }
      float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * n2(p); p *= 2.03; a *= 0.5; } return s; }
      // high cirrus: long brushed wisps, stretched along the wind aloft
      float cirrus(vec3 d) {
        if (d.y < 0.015) return 0.0;
        vec2 p = d.xz / (d.y + 0.06);
        p = mat2(0.82, -0.57, 0.57, 0.82) * p;
        p.x += time * 0.004;
        float n = fbm(vec2(p.x * 0.45, p.y * 4.2));
        float m = fbm(vec2(p.x * 1.1, p.y * 9.0) + 7.3);
        float w = smoothstep(0.56, 0.82, n) * (0.55 + 0.45 * m);
        return w * smoothstep(0.015, 0.22, d.y) * (1.0 - smoothstep(0.7, 1.0, d.y));
      }
      void main() {
        vec3 d = normalize(vDir);
        vec3 c = skyBase(d);
        float s = max(dot(d, sunDir), 0.0);
        c = mix(c, vec3(1.0, 0.99, 0.95) * 3.0, smoothstep(0.99955, 0.9997, s));
        c = mix(c, vec3(1.0), cirrus(d) * 0.42);
        if (d.y < 0.0) c = skyHorizon;
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
  const m = new THREE.Mesh(geo, mat);
  m.renderOrder = -10;
  m.frustumCulled = false;
  return m;
}

export interface Lights {
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
}

export function makeLights(scene: THREE.Scene): Lights {
  const sun = new THREE.DirectionalLight(ENV.sunColor, 3.3);
  sun.position.copy(ENV.sunDir).multiplyScalar(60);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -14;
  sc.right = 14;
  sc.top = 14;
  sc.bottom = -14;
  sc.near = 1;
  sc.far = 140;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);
  const hemi = new THREE.HemisphereLight(lin(0x9cc8f0), lin(0x3c8f9a), 0.9);
  scene.add(hemi);
  scene.fog = new THREE.FogExp2(ENV.horizon, ENV.fogDensity);
  return { sun, hemi };
}

/** Low-poly lit material: facet normals, painted texture, the scene's sun, sky light and haze. */
export function lambert(o: {
  map?: THREE.Texture;
  color?: THREE.ColorRepresentation;
  vertexColors?: boolean;
  side?: THREE.Side;
  alphaTest?: number;
  emissive?: THREE.ColorRepresentation;
  emissiveIntensity?: number;
}) {
  return new THREE.MeshLambertMaterial({
    map: o.map ?? null,
    color: o.color ?? 0xffffff,
    vertexColors: !!o.vertexColors,
    side: o.side ?? THREE.FrontSide,
    alphaTest: o.alphaTest ?? 0,
    flatShading: true,
    emissive: o.emissive ?? 0x000000,
    emissiveIntensity: o.emissiveIntensity ?? 1,
  });
}

/** Phong for metal fittings. */
export function metal(color: THREE.ColorRepresentation, shininess = 60, map?: THREE.Texture) {
  return new THREE.MeshPhongMaterial({ color, shininess, specular: 0x666666, flatShading: true, map: map ?? null });
}

/**
 * Bend instanced vegetation downwind, more with height (drag on the crown),
 * with gust flutter. Wind vector in world xz, m/s.
 */
export function addSway(mat: THREE.Material, wind: { value: THREE.Vector2 }, k = 0.0022) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.windVec = wind;
    sh.uniforms.time = envUniforms.time;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform vec2 windVec;\nuniform float time;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
        {
          vec4 wp0 = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          float ph = wp0.x * 0.05 + wp0.z * 0.043;
          float gust = 0.75 + 0.25 * sin(time * 1.7 + ph) + 0.12 * sin(time * 5.3 + ph * 3.0);
          float hgt = max(position.y, 0.0);
          vec3 off = vec3(windVec.x, 0.0, windVec.y) * ${k.toFixed(5)} * hgt * hgt * gust;
          mat3 m = mat3(instanceMatrix);
          float s2 = dot(m[0], m[0]);
          transformed += transpose(m) * off / s2;
        }
        #endif`,
      );
  };
  return mat;
}
