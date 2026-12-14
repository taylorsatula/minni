// Foam as a substance on the water, in a window around the boat.
//
// Made where the sea breaks (the surface folds past the threshold the worker measures from
// the whitecap coverage for this wind) and where the hull churns the water (the rim of its
// pressure footprint, and steep wake waves), in proportion to boat speed. Then it is carried
// downwind by the wind drift, herded into lines by Langmuir circulation, and decays: fresh
// foam in seconds, the residual lace over tens of seconds.

import * as THREE from 'three';
import { BIL, DISP } from './glsl';

export class FoamField {
  readonly N = 512;
  readonly cell = 0.5;
  readonly size = 256;
  private rts: THREE.WebGLRenderTarget[];
  private cur = 0;
  readonly origin = new THREE.Vector2();
  private init = false;
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  readonly mat: THREE.ShaderMaterial;

  constructor(textures: { casc0: THREE.Texture; casc1: THREE.Texture; wake: THREE.Texture; cascL: THREE.Vector3; cascN: THREE.Vector3; wakeInfo: THREE.Vector4; fetch: THREE.Texture; fetchInfo: THREE.Vector2 }) {
    const mk = () =>
      new THREE.WebGLRenderTarget(this.N, this.N, {
        type: THREE.HalfFloatType,
        format: THREE.RGBAFormat,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        generateMipmaps: false,
      });
    this.rts = [mk(), mk()];
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        prev: { value: null },
        oldOrigin: { value: new THREE.Vector2() },
        newOrigin: { value: new THREE.Vector2() },
        cell: { value: this.cell },
        N: { value: this.N },
        casc0: { value: textures.casc0 },
        casc1: { value: textures.casc1 },
        cascL: { value: textures.cascL },
        cascN: { value: textures.cascN },
        fetchTex: { value: textures.fetch },
        fetchInfo: { value: textures.fetchInfo },
        wakeTex: { value: textures.wake },
        wakeInfo: { value: textures.wakeInfo },
        dt: { value: 0 },
        foamJ: { value: 0.8 },
        speed: { value: 0 },
        drift: { value: new THREE.Vector2() },
        windDir: { value: new THREE.Vector2(1, 0) },
        reset: { value: 1 },
      },
      vertexShader: /* glsl */ `void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D prev;
        uniform vec2 oldOrigin, newOrigin;
        uniform float cell, N, dt, foamJ, speed, reset;
        uniform vec2 drift, windDir;
        uniform sampler2D wakeTex;
        uniform vec4 wakeInfo;
        ${BIL}
        ${DISP}
        float wakeEta(vec2 p) {
          vec2 u = (p - wakeInfo.xy) / wakeInfo.z;
          if (u.x < 1.0 || u.y < 1.0 || u.x > wakeInfo.w - 2.0 || u.y > wakeInfo.w - 2.0) return 0.0;
          return bil(wakeTex, u, wakeInfo.w).r;
        }
        float wakePress(vec2 p) {
          vec2 u = (p - wakeInfo.xy) / wakeInfo.z;
          if (u.x < 1.0 || u.y < 1.0 || u.x > wakeInfo.w - 2.0 || u.y > wakeInfo.w - 2.0) return 0.0;
          return bil(wakeTex, u, wakeInfo.w).g;
        }
        void main() {
          vec2 texel = floor(gl_FragCoord.xy);
          vec2 world = newOrigin + (texel + 0.5) * cell;
          // Langmuir circulation: crosswind convergence into windrows ~18 m apart
          vec2 cw = vec2(-windDir.y, windDir.x);
          float yc = dot(world, cw);
          vec2 vel = drift + cw * (-0.05 * sin(6.2831853 * yc / 18.0));
          vec2 src = world - vel * dt;
          vec2 uvOld = (src - oldOrigin) / (cell * N);
          vec4 F = vec4(0.0);
          if (reset < 0.5 && uvOld.x > 0.0 && uvOld.y > 0.0 && uvOld.x < 1.0 && uvOld.y < 1.0) F = texture(prev, uvOld);
          F.r *= exp(-dt / 3.0);
          F.g *= exp(-dt / 24.0);
          // breaking: the most folded part of the surface
          float J = jacobian(world, 0.5, 1.0, 1.0, 1.0);
          float brk = smoothstep(foamJ + 0.035, foamJ - 0.015, J);
          // micro-breaking: steep crests short of a whitecap still spill a few bubbles
          float spill = smoothstep(foamJ + 0.12, foamJ + 0.03, J) * (1.0 - brk);
          // the hull: rim of the pressure footprint, scaled by speed; steep wake waves
          float pr = wakePress(world);
          float rim = smoothstep(0.0, 0.03, pr) * (1.0 - smoothstep(0.06, 0.2, pr));
          float hull = rim * clamp((speed - 0.4) / 2.2, 0.0, 1.0);
          float e = 0.5;
          float sl = length(vec2(wakeEta(world + vec2(e, 0.0)) - wakeEta(world - vec2(e, 0.0)), wakeEta(world + vec2(0.0, e)) - wakeEta(world - vec2(0.0, e)))) / (2.0 * e);
          float steep = smoothstep(0.22, 0.4, sl);
          float s = 3.0 * brk + 2.2 * hull + 1.5 * steep;
          F.r = min(F.r + s * dt, 1.4);
          F.g = min(F.g + (0.22 * F.r + 0.4 * s + 0.35 * spill) * dt, 1.0);
          gl_FragColor = F;
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    quad.frustumCulled = false;
    this.scene.add(quad);
  }

  get texture() {
    return this.rts[this.cur].texture;
  }

  update(renderer: THREE.WebGLRenderer, dt: number, boatX: number, boatZ: number, p: { foamJ: number; speed: number; wind: number[] }) {
    const u = this.mat.uniforms;
    const half = this.size / 2;
    const nx = Math.floor((boatX - half) / this.cell) * this.cell, nz = Math.floor((boatZ - half) / this.cell) * this.cell;
    (u.oldOrigin.value as THREE.Vector2).copy(this.origin);
    this.origin.set(nx, nz);
    (u.newOrigin.value as THREE.Vector2).copy(this.origin);
    u.reset.value = this.init ? 0 : 1;
    this.init = true;
    u.dt.value = dt;
    u.foamJ.value = p.foamJ;
    u.speed.value = p.speed;
    // surface drift: wind drift plus Stokes drift, a few percent of the 10 m wind
    const ws = Math.hypot(p.wind[0], p.wind[1]) || 1;
    (u.drift.value as THREE.Vector2).set(p.wind[0] * 0.035, p.wind[1] * 0.035);
    (u.windDir.value as THREE.Vector2).set(p.wind[0] / ws, p.wind[1] / ws);
    u.prev.value = this.rts[this.cur].texture;
    const next = 1 - this.cur;
    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(this.rts[next]);
    renderer.render(this.scene, this.cam);
    renderer.setRenderTarget(prevTarget);
    this.cur = next;
  }
}
