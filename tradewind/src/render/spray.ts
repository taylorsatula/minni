// Bow spray: droplets thrown up when the stem drives down into the water or cuts it fast,
// then carried by gravity and the wind.

import * as THREE from 'three';

function dotTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(16, 16, 2, 16, 16, 15);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.6, 'rgba(255,255,255,0.9)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.beginPath();
  g.arc(16, 16, 15, 0, Math.PI * 2);
  g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Spray {
  readonly points: THREE.Points;
  private readonly max = 500;
  private p: Float32Array;
  private v: Float32Array;
  private age: Float32Array;
  private alive = 0;
  private acc = 0;
  private prevEta = NaN;

  constructor() {
    this.p = new Float32Array(this.max * 3);
    this.v = new Float32Array(this.max * 3);
    this.age = new Float32Array(this.max);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.p, 3));
    g.setDrawRange(0, 0);
    this.points = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.13, map: dotTexture(), transparent: true, depthWrite: false, color: 0xffffff, sizeAttenuation: true }));
    this.points.frustumCulled = false;
  }

  /**
   * bow: world position of the stem at the waterline; bowVel: its velocity; eta: sea level
   * there; side: unit world vector to starboard; wind: [x, z] at deck height.
   */
  update(dt: number, bow: THREE.Vector3, bowVel: THREE.Vector3, eta: number, side: THREE.Vector3, wind: number[], seaAt: (x: number, z: number) => number) {
    if (dt <= 0) return;
    const w = isNaN(this.prevEta) ? 0 : (eta - this.prevEta) / dt;
    this.prevEta = eta;
    const imm = bow.y - eta; // < 0: stem below the surface
    const slam = Math.max(0, -(bowVel.y - w) - 0.25); // stem moving down into the water
    const cut = Math.max(0, Math.hypot(bowVel.x, bowVel.z) - 1.2);
    const wet = imm < 0.25 ? 1 : 0;
    this.acc += (60 * slam + 8 * cut) * wet * dt;
    while (this.acc >= 1 && this.alive < this.max) {
      this.acc -= 1;
      const i = this.alive++;
      const s = Math.random() < 0.5 ? -1 : 1;
      const out = 0.8 + Math.random() * 1.8 + slam;
      const up = 0.8 + Math.random() * 1.6 + 1.5 * slam;
      this.p[i * 3] = bow.x + side.x * s * 0.1;
      this.p[i * 3 + 1] = eta + 0.05;
      this.p[i * 3 + 2] = bow.z + side.z * s * 0.1;
      this.v[i * 3] = bowVel.x * 0.7 + side.x * s * out;
      this.v[i * 3 + 1] = up;
      this.v[i * 3 + 2] = bowVel.z * 0.7 + side.z * s * out;
      this.age[i] = 0;
    }
    if (this.acc > 20) this.acc = 0;
    // flight: gravity plus drag toward the wind (fine droplets follow the air quickly)
    for (let i = 0; i < this.alive; i++) {
      const o = i * 3;
      this.age[i] += dt;
      const k = 1.8 * dt;
      this.v[o] += (wind[0] - this.v[o]) * k;
      this.v[o + 2] += (wind[1] - this.v[o + 2]) * k;
      this.v[o + 1] -= 9.81 * dt;
      this.p[o] += this.v[o] * dt;
      this.p[o + 1] += this.v[o + 1] * dt;
      this.p[o + 2] += this.v[o + 2] * dt;
      const dead = this.age[i] > 1.6 || (this.v[o + 1] < 0 && this.p[o + 1] < seaAt(this.p[o], this.p[o + 2]));
      if (dead) {
        const j = --this.alive;
        this.p[o] = this.p[j * 3];
        this.p[o + 1] = this.p[j * 3 + 1];
        this.p[o + 2] = this.p[j * 3 + 2];
        this.v[o] = this.v[j * 3];
        this.v[o + 1] = this.v[j * 3 + 1];
        this.v[o + 2] = this.v[j * 3 + 2];
        this.age[i] = this.age[j];
        i--;
      }
    }
    const g = this.points.geometry;
    g.setDrawRange(0, this.alive);
    (g.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }
}
