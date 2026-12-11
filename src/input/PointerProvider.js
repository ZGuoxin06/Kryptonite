import * as THREE from 'three';
import { PLANET_RADIUS, SQUEEZE, STRETCH, STACK_INTERVAL } from '../core/config.js';

/**
 * 键鼠 / 触屏通道。
 * 左键堆叠、右键挖走、拖空白转视角、滚轮缩放、1/2/3 释放技能。
 * 左键按住不动 = 捏压蓄力：越捏越深，超过极限直接爆炸。
 * 左键向外拖出球体 = 拉伸：拉得越远球面越尖，超过极限直接拉爆。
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
    this.moved = false; // 指针是否真正动过：没动过就不画贴地预览圈，免得开局中心冒出一个圈
    this.orbiting = false;
    this.stacking = false;
    this.lastX = 0;
    this.lastY = 0;
    this.lastStackAt = 0;
    this.moveSamples = []; // 最近 120ms 指针位置，用于 POC-2 剪切率
    this.squeeze = null; // 捏压状态：{ dir, x, y, start }
    this.squeezeTimer = 0;
    this.stretch = null; // 拉伸状态：{ dir, progress }
    this.stackDir = null; // 最近一次命中的球面方向，作为拉伸锚点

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

  /** 指针真正落在球面上的方向；没有命中球体时返回 null（爆炸类技能要求有球体才生效） */
  aimDir() {
    const p = this.pick();
    return p ? p.normalize() : null;
  }

  onDown = (e) => {
    this.handlers.onInteract();
    this.updateNdc(e);
    this.canvas.setPointerCapture(e.pointerId);
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.lastStackAt = 0;

    if (e.button === 0) {
      // 先拾取落地石块：点石头 = 踢飞（石块交互），不进入堆土
      const rock = this.fragments ? this.fragments.pickResting(this.camera, this.ndc) : null;
      if (rock) {
        this.handlers.onRockKick?.(rock.item, rock.point);
        return;
      }
      const p = this.pick();
      if (p) {
        this.stackDir = p.normalize();
        this.stacking = true;
        this.handlers.onStack(this.stackDir, this.shearRate());
        this.startSqueeze(this.stackDir, e.clientX, e.clientY);
      } else {
        this.stackDir = null;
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
    this.moved = true;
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

    // 已经进入拉伸：按指针离球心的距离推进
    if (this.stretch) {
      this.updateStretch(e);
      return;
    }

    // 按住不动 → 捏压蓄力；一旦拖动就转为堆叠 / 拉伸
    if (this.squeeze) {
      if (Math.hypot(e.clientX - this.squeeze.x, e.clientY - this.squeeze.y) > SQUEEZE.moveTolerance) {
        this.cancelSqueeze();
      } else {
        return;
      }
    }

    if (this.stacking) {
      const p = this.pick();
      if (!p) {
        // 指针拖出球体：尝试进入拉伸
        this.tryStartStretch(e);
        return;
      }
      this.stackDir = p.normalize();
      if (now - this.lastStackAt < STACK_INTERVAL) return;
      this.lastStackAt = now;
      this.handlers.onStack(this.stackDir, this.shearRate());
    }
  };

  onUp = (e) => {
    this.orbiting = false;
    this.stacking = false;
    this.cancelSqueeze();
    this.cancelStretch();
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
  };

  onWheel = (e) => {
    e.preventDefault();
    // Shift + 滚轮：调笔刷范围（滑块与 [ ] 键的等价操作），不缩放镜头
    if (e.shiftKey) {
      this.handlers.onBrushAdjust?.(e.deltaY > 0 ? -1 : 1);
      return;
    }
    this.rig.zoom(e.deltaY);
  };

  onContext = (e) => {
    e.preventDefault();
  };

  onKey = (e) => {
    if (e.key === '1') this.handlers.onSkill('punch', this.pointerDir());
    else if (e.key === '2') this.handlers.onSkill('slash', this.pointerDir());
    // 爆炸必须落在球体上：指针没打到球面就不触发
    else if (e.key === '3') this.handlers.onSkill('boom', this.aimDir());
    // 4 = 一阳指：沿屏幕中心射线贯穿星球
    else if (e.key === '4') this.handlers.onSkill('laser', this.aimDir());
    // [ / ] 缩小 / 放大笔刷
    else if (e.key === '[') this.handlers.onBrushAdjust?.(-1);
    else if (e.key === ']') this.handlers.onBrushAdjust?.(1);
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

  /** 开始捏压：按住超过 holdMs 后按 tick 推进入参，到 1 就爆炸 */
  startSqueeze(worldDir, x, y) {
    this.cancelSqueeze();
    this.squeeze = { dir: worldDir.clone(), x, y, start: performance.now() };
    this.squeezeTimer = window.setInterval(this.squeezeTick, SQUEEZE.tickMs);
  }

  squeezeTick = () => {
    const s = this.squeeze;
    if (!s) return;
    const elapsed = performance.now() - s.start;
    if (elapsed < SQUEEZE.holdMs) return;

    const span = Math.max(1, SQUEEZE.limitMs - SQUEEZE.holdMs);
    const progress = Math.min(1, (elapsed - SQUEEZE.holdMs) / span);
    this.handlers.onSqueeze(s.dir, progress);

    if (progress >= 1) {
      this.handlers.onSqueezeBurst(s.dir);
      this.cancelSqueeze();
    }
  };

  cancelSqueeze() {
    if (this.squeezeTimer) {
      window.clearInterval(this.squeezeTimer);
      this.squeezeTimer = 0;
    }
    const had = !!this.squeeze;
    this.squeeze = null;
    if (had && this.handlers.onSqueezeEnd) this.handlers.onSqueezeEnd();
  }

  /** 星球在屏幕上的投影中心与半径（像素），用于判断“向外拉” */
  planetScreen() {
    const rect = this.canvas.getBoundingClientRect();
    const project = (v) => {
      const p = v.project(this.camera);
      return {
        x: (p.x * 0.5 + 0.5) * rect.width + rect.left,
        y: (-p.y * 0.5 + 0.5) * rect.height + rect.top,
      };
    };
    const center = new THREE.Vector3();
    this.planet.mesh.getWorldPosition(center);
    const c = project(center.clone());
    const right = new THREE.Vector3()
      .setFromMatrixColumn(this.camera.matrixWorld, 0)
      .normalize()
      .multiplyScalar(PLANET_RADIUS);
    const edge = project(center.clone().add(right));
    return { x: c.x, y: c.y, r: Math.max(8, Math.hypot(edge.x - c.x, edge.y - c.y)) };
  }

  /** 指针拖出球体且向外 → 进入拉伸 */
  tryStartStretch(e) {
    if (!this.stackDir) return;
    const ps = this.planetScreen();
    const dist = Math.hypot(e.clientX - ps.x, e.clientY - ps.y);
    if (dist < ps.r * STRETCH.startRadius) return;
    this.cancelSqueeze();
    this.stretch = { dir: this.stackDir.clone(), progress: 0 };
    this.handlers.onStretch(this.stretch.dir, 0);
  }

  updateStretch(e) {
    // 指针回到球面：结束拉伸，之后继续按堆叠处理
    if (this.pick()) {
      this.cancelStretch();
      return;
    }
    const ps = this.planetScreen();
    const dist = Math.hypot(e.clientX - ps.x, e.clientY - ps.y);
    const progress = Math.min(1, Math.max(0, (dist / ps.r - STRETCH.startRadius) / STRETCH.limitSpan));
    if (progress <= this.stretch.progress) return;
    this.stretch.progress = progress;
    this.handlers.onStretch(this.stretch.dir, progress);
    if (progress >= 1) {
      this.handlers.onStretchBurst(this.stretch.dir);
      this.cancelStretch();
    }
  }

  cancelStretch() {
    if (!this.stretch) return;
    this.stretch = null;
    if (this.handlers.onStretchEnd) this.handlers.onStretchEnd();
  }

  updateNdc(e) {
    const r = this.canvas.getBoundingClientRect();
    this.ndc.set(
      ((e.clientX - r.left) / r.width) * 2 - 1,
      -((e.clientY - r.top) / r.height) * 2 + 1,
    );
  }

  dispose() {
    this.cancelSqueeze();
    this.cancelStretch();
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerup', this.onUp);
    this.canvas.removeEventListener('pointercancel', this.onUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('contextmenu', this.onContext);
    window.removeEventListener('keydown', this.onKey);
  }
}
