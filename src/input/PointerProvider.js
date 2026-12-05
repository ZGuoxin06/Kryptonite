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
    this.moveSamples = []; // 最近 120ms 指针位置，用于 POC-2 剪切率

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
        this.handlers.onStack(p.normalize(), this.shearRate());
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
    const now = performance.now();
    this.moveSamples.push({ t: now, x: e.clientX, y: e.clientY });
    while (this.moveSamples.length > 2 && now - this.moveSamples[0].t > 120) this.moveSamples.shift();

    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;

    if (this.orbiting) {
      this.rig.rotate(dx, dy);
      return;
    }

    if (this.stacking) {
      if (now - this.lastStackAt < STACK_INTERVAL) return;
      const p = this.pick();
      if (p) {
        this.lastStackAt = now;
        this.handlers.onStack(p.normalize(), this.shearRate());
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

  /**
   * 最近 120ms 指针屏幕位移 → 球面剪切率（R/s）。
   * 静止 / 无样本 → 0（软态）；快速拖拽 → 高值（增稠）。
   * 换算：世界单位/像素 ≈ 2·tan(fov/2)·相机距离 / 画布高度，R = 1。
   */
  shearRate() {
    const s = this.moveSamples;
    if (s.length < 2) return 0;
    const now = performance.now();
    while (s.length > 2 && now - s[0].t > 120) s.shift();
    const a = s[0];
    const b = s[s.length - 1];
    if (now - b.t > 120) return 0;
    const dt = (b.t - a.t) / 1000;
    if (dt <= 0.008) return 0;
    const px = Math.hypot(b.x - a.x, b.y - a.y);
    if (px < 0.5) return 0;
    const fov = (this.camera.fov * Math.PI) / 180;
    const worldPerPx =
      (2 * Math.tan(fov / 2) * this.camera.position.length()) / Math.max(1, this.canvas.clientHeight);
    return (px / dt) * worldPerPx;
  }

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
