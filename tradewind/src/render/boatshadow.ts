// The boat's shadow on the sea: a depth map of the boat seen from the sun, sampled by the
// water shader. (The boat's shadows on itself use the renderer's own shadow map.)

import * as THREE from 'three';

export const BOAT_LAYER = 1;

export class BoatShadow {
  readonly rt: THREE.WebGLRenderTarget;
  readonly cam = new THREE.OrthographicCamera(-16, 16, 16, -16, 1, 160);
  readonly matrix = new THREE.Matrix4();
  private depthMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, colorWrite: false });
  constructor(size = 1024) {
    this.rt = new THREE.WebGLRenderTarget(size, size, { depthBuffer: true });
    this.rt.depthTexture = new THREE.DepthTexture(size, size);
    this.rt.depthTexture.type = THREE.UnsignedIntType;
    this.cam.layers.set(BOAT_LAYER);
  }
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, target: THREE.Vector3, sunDir: THREE.Vector3) {
    this.cam.position.copy(target).addScaledVector(sunDir, 80);
    this.cam.lookAt(target);
    this.cam.updateMatrixWorld();
    const bg = scene.background, ov = scene.overrideMaterial, fog = scene.fog;
    scene.overrideMaterial = this.depthMat;
    scene.fog = null;
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(scene, this.cam);
    renderer.setRenderTarget(prev);
    scene.overrideMaterial = ov;
    scene.background = bg;
    scene.fog = fog;
    // world -> [0,1]^3 shadow coordinates
    this.matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.matrix.multiply(this.cam.projectionMatrix).multiply(this.cam.matrixWorldInverse);
  }
}
