import * as THREE from 'three';
import { CAM_MAX, CAM_MIN, CAM_START, WORLD_SCALE } from '../core/config.js';

/** 球面轨道相机：拖拽旋转、滚轮缩放、受击震动 */
export class CameraRig {
  constructor(camera) {
    this.camera = camera;
    this.theta = 0.7;
    this.phi = 1.15;
    this.dist = CAM_START;
    this.thetaT = 0.7;
    this.phiT = 1.15;
    this.distT = CAM_START;
    this.shake = 0;
    this.shakeSeed = Math.random() * 1000;
    this.apply();
  }

  rotate(dx, dy) {
    this.thetaT -= dx * 0.005;
    this.phiT = THREE.MathUtils.clamp(this.phiT - dy * 0.005, 0.22, Math.PI - 0.22);
  }

  zoom(deltaY) {
    this.distT = THREE.MathUtils.clamp(this.distT * (1 + deltaY * 0.0012), CAM_MIN, CAM_MAX);
  }

  addShake(amount) {
    this.shake = Math.min(0.5, this.shake + amount);
  }

  update(dt) {
    const k = 1 - Math.exp(-10 * dt);
    this.theta += (this.thetaT - this.theta) * k;
    this.phi += (this.phiT - this.phi) * k;
    this.dist += (this.distT - this.dist) * k;
    this.apply();

    if (this.shake > 0.001) {
      this.shakeSeed += dt * 60;
      const s = this.shake;
      this.camera.position.x += Math.sin(this.shakeSeed * 1.7) * s * 0.02 * WORLD_SCALE;
      this.camera.position.y += Math.cos(this.shakeSeed * 2.3) * s * 0.02;
      this.shake *= Math.exp(-14 * dt);
    }
  }

  apply() {
    const sp = Math.sin(this.phi);
    this.camera.position.set(
      this.dist * sp * Math.sin(this.theta),
      this.dist * Math.cos(this.phi),
      this.dist * sp * Math.cos(this.theta),
    );
    this.camera.lookAt(0, 0, 0);
  }
}
