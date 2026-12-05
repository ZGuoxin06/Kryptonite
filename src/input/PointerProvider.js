import * as THREE from 'three';
import { STACK_INTERVAL } from '../core/config.js';

/**
 * 键鼠 / 触屏通道。
 * 左键堆叠、右键挖走、拖空白转视角、滚轮缩放、1/2/3 释放技能。
 */
export class PointerProvider {
  constructor(canvas, camera, planet, rig, handlers) {
    this.canvas = canvas;
    this.camera = camera;
    this.planet = planet;
    this.rig = rig;
    this.handlers = handlers;

    this.name = '键鼠';
    this.available = true;
    this.raycaster = new THREE.Raycaster();
    this.ndc = new THREE.Vector2();
    this.orbiting = false;
    this.stacking = false;
    this.lastX = 0;
    this.lastY = 0;
    this.lastStackAt = 0;

    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('pointercancel', this.onUp);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    canvas.addEventListener('contextmenu', this.onContext);
    window.addEventListener('keydown', this.onKey);
  }

  /** 射线拾取星球表面，未命中返回 null */
  pick() {
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const hits = this.raycaster.intersectObject(this.planet.mesh, false);
    if (!hits.length) return null;
    return hits[0].point.clone();
  }

  /** 当前指针方向；没打中就用相机朝向的球面点 */
  pointerDir() {
    const p = this.pick();
    if (p) return p.normalize();
    return this.camera.position.clone().normalize().negate();
  }

  onDown = (e) => {
    this.handlers.onInteract();
    this.updateNdc(e);
    this.canvas.setPointerCapture(e.pointerId);
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.lastStackAt = 0;

    if (e.button === 0) {
      const p = this.pick();
      if (p) {
        this.stacking = true;
        this.handlers.onStack(p.normalize());
      } else {
        this.orbiting = true;
      }
    } else if (e.button === 2 || e.button === 1) {
      const p = this.pick();
      this.orbiting = true;
      if (p && e.button === 2) this.handlers.onDig(p.normalize());
    }
  };

  onMove = (e) => {
    this.updateNdc(e);
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;

    if (this.orbiting) {
      this.rig.rotate(dx, dy);
      return;
    }

    if (this.stacking) {
      const now = performance.now();
      if (now - this.lastStackAt < STACK_INTERVAL) return;
      const p = this.pick();
      if (p) {
        this.lastStackAt = now;
        this.handlers.onStack(p.normalize());
      }
    }
  };

  onUp = (e) => {
    this.orbiting = false;
    this.stacking = false;
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
  };

  onWheel = (e) => {
    e.preventDefault();
    this.rig.zoom(e.deltaY);
  };

  onContext = (e) => {
    e.preventDefault();
  };

  onKey = (e) => {
    if (e.key === '1') this.handlers.onSkill('punch', this.pointerDir());
    else if (e.key === '2') this.handlers.onSkill('slash', this.pointerDir());
    else if (e.key === '3') this.handlers.onSkill('boom', this.pointerDir());
  };

  updateNdc(e) {
    const r = this.canvas.getBoundingClientRect();
    this.ndc.set(
      ((e.clientX - r.left) / r.width) * 2 - 1,
      -((e.clientY - r.top) / r.height) * 2 + 1,
    );
  }

  dispose() {
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerup', this.onUp);
    this.canvas.removeEventListener('pointercancel', this.onUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('contextmenu', this.onContext);
    window.removeEventListener('keydown', this.onKey);
  }
}
