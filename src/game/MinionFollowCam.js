import * as THREE from 'three';

/**
 * 点击小人 → 第三人称跟随视角；ESC 退出。
 *
 * 设计取舍：
 * - 拾取走屏幕空间投影（与 NPC 气泡同一套），不依赖射线，坑边也能点中；
 * - 只在「按下—抬起位移小于阈值」才算点击，拖动转视角 / 右键挖土不误触发；
 * - 通过 game.cameraHook 接管相机（Game.animate 在 rig.update 之后调用），
 *   退出时恢复原 hook（?demo=minion 的演示镜头）与默认 camera.up；
 * - 相机 up 对齐小人所在处的地表法线，跟随小人球面运动。
 */
const CLICK_SLOP = 7; // px：按下到抬起的允许抖动
const FOLLOW_BACK = 0.62; // 沿小人背后方向退开（世界单位，体型放大后约 2.4 倍身高）
const FOLLOW_UP = 0.22; // 沿地表法线抬高
const FOLLOW_SIDE = 0.10; // 侧偏一点，避免正后方被身体挡住

export class MinionFollowCam {
  constructor(game) {
    this.game = game;
    this.canvas = game.canvas;
    this.target = null;
    this.active = false;
    this._down = null;

    this._cam = new THREE.Vector3();
    this._v = new THREE.Vector3();
    this._rad = new THREE.Vector3();
    this._p1 = new THREE.Vector3();
    this._p2 = new THREE.Vector3();
    this._up = new THREE.Vector3(0, 1, 0);
    this._face = new THREE.Vector3();
    this._side = new THREE.Vector3();
    this._center = new THREE.Vector3();
    this._camTarget = new THREE.Vector3();
    this._look = new THREE.Vector3();
    this._lookNow = new THREE.Vector3();
    this._worldUp = new THREE.Vector3(0, 1, 0);
    this._prevHook = null;
    this._prevRigUpdate = null;
    this._prevUp = new THREE.Vector3(0, 1, 0);
    this._hook = (dt) => this._follow(dt);
    this._noopRigUpdate = () => {};
    this._savedFov = game.camera.fov;

    // 捕获阶段先于 PointerProvider 的冒泡监听：点中小人时吞掉整次点击，
    // 免得「进入跟随」顺手又堆了一铲土 / 挖了一块。
    this._onDownCapture = (e) => {
      if (e.target !== this.canvas || e.button !== 0) return;
      const m = this.pickAtScreen(e.clientX, e.clientY);
      if (!m) return;
      this._down = { x: e.clientX, y: e.clientY, minion: m };
      e.stopPropagation();
    };
    this._onUpCapture = (e) => {
      const d = this._down;
      this._down = null;
      if (!d || e.button !== 0) return;
      e.stopPropagation();
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > CLICK_SLOP) return;
      // 被点一下先压扁再弹回来：复用现有 squash 弹簧，Q 弹手感不用新机制
      d.minion.squashHold = Math.max(d.minion.squashHold || 0, 0.26);
      this.enter(d.minion);
    };
    this._onKey = (e) => {
      if (e.key === 'Escape' && this.active) {
        e.preventDefault();
        this.exit();
      }
    };
    this.canvas.addEventListener('pointerdown', this._onDownCapture, { capture: true });
    this.canvas.addEventListener('pointerup', this._onUpCapture, { capture: true });
    this.canvas.addEventListener('pointercancel', () => { this._down = null; }, { capture: true });
    window.addEventListener('keydown', this._onKey);
  }

  /** 屏幕空间找鼠标下的小人（脚底到头顶的投影线段，取最近） */
  pickAtScreen(x, y) {
    const list = (this.game.minions && this.game.minions.minions) || [];
    if (!list.length) return null;
    this._cam.copy(this.game.camera.position).normalize();

    let best = null;
    let bestDist = Infinity;
    for (const m of list) {
      if (!m || !m.group || m.group.visible === false) continue;
      m.group.getWorldPosition(this._v);
      if (this._v.lengthSq() < 1e-8) continue;
      this._rad.copy(this._v).normalize();
      // 背面小人直接排除，避免点中星球另一侧
      if (this._rad.dot(this._cam) < 0.2) continue;

      const scale = m.group.scale.x || 1;
      this._p2.copy(this._v).addScaledVector(this._rad, 0.13 * scale);
      this._p1.copy(this._v).project(this.game.camera);
      this._p2.project(this.game.camera);
      if (this._p1.z < -1 || this._p1.z > 1 || this._p2.z < -1 || this._p2.z > 1) continue;

      const w = window.innerWidth;
      const h = window.innerHeight;
      const x1 = (this._p1.x * 0.5 + 0.5) * w;
      const y1 = (-this._p1.y * 0.5 + 0.5) * h;
      const x2 = (this._p2.x * 0.5 + 0.5) * w;
      const y2 = (-this._p2.y * 0.5 + 0.5) * h;
      const cx = (x1 + x2) * 0.5;
      const cy = (y1 + y2) * 0.5;
      const bodyH = Math.hypot(x2 - x1, y2 - y1);
      const radius = Math.max(18, bodyH * 0.75);
      const d = Math.hypot(x - cx, y - cy);
      if (d < radius && d < bestDist) {
        bestDist = d;
        best = m;
      }
    }
    return best;
  }

  enter(m) {
    if (!m) return;
    if (!this.active) {
      this._prevHook = this.game.cameraHook;
      this._prevUp.copy(this.game.camera.up);
      this._savedFov = this.game.camera.fov;
      // 关键：Game.animate 每帧先 rig.update（把相机拉回轨道），再调 cameraHook。
      // 只接管 hook 会被 rig 反复拽走；接管期间把 rig.update 换成空操作。
      const rig = this.game.rig;
      if (rig) {
        this._prevRigUpdate = rig.update;
        rig.update = this._noopRigUpdate;
      }
      this.active = true;
      this.game.cameraHook = this._hook;
      // 镜头贴脸时鼠标必然停在小人身上，关掉「凝视打招呼」避免误冒气泡
      this.game.npcTalk?.setPaused?.(true);
      // 第三人称贴近观察：视场收窄一点更有临场感
      this.game.camera.fov = Math.max(32, this._savedFov - 5);
      this.game.camera.updateProjectionMatrix();
    }
    this.target = m;
    // 切换目标时先站到目标机位，避免从旧目标横穿星球
    this._computeTarget(this._camTarget, this._look);
    this.game.camera.position.copy(this._camTarget);
    this._lookNow.copy(this._look);
    this.game.camera.up.copy(this._up);
    this.game.camera.lookAt(this._lookNow);
    this.game.hud?.setHint('第三人称：跟着小人看世界 · ESC 退出');
  }

  exit() {
    if (!this.active) return;
    this.active = false;
    this.target = null;
    this.game.npcTalk?.setPaused?.(false);
    this.game.cameraHook = this._prevHook;
    if (this._prevRigUpdate && this.game.rig) {
      this.game.rig.update = this._prevRigUpdate;
      this._prevRigUpdate = null;
    }
    this.game.camera.up.copy(this._prevUp);
    this.game.camera.fov = this._savedFov;
    this.game.camera.updateProjectionMatrix();
    this.game.hud?.setHint('已退出第三人称视角');
  }

  /** 目标机位：背后 + 上方，up 对齐地表法线 */
  _computeTarget(out, look) {
    const g = this.game;
    const m = this.target;
    m.group.getWorldPosition(this._center);
    // 地表法线在小人局部坐标里算，再转到世界（星球整体会公转）
    if (g.planet && typeof g.planet.surfaceNormal === 'function') {
      this._worldUp.copy(g.planet.surfaceNormal(m.dir, this._up));
    } else {
      this._worldUp.copy(this._center).normalize();
    }
    this._up.copy(this._worldUp).applyQuaternion(g.world.quaternion).normalize();

    this._face.copy(m.faceDir).applyQuaternion(g.world.quaternion);
    this._face.addScaledVector(this._up, -this._face.dot(this._up));
    if (this._face.lengthSq() < 1e-8) {
      this._face.crossVectors(this._up, new THREE.Vector3(0, 1, 0));
      if (this._face.lengthSq() < 1e-8) this._face.set(1, 0, 0);
    }
    this._face.normalize();
    this._side.crossVectors(this._up, this._face).normalize();

    out.copy(this._center)
      .addScaledVector(this._face, -FOLLOW_BACK)
      .addScaledVector(this._up, FOLLOW_UP)
      .addScaledVector(this._side, FOLLOW_SIDE);
    look.copy(this._center).addScaledVector(this._up, 0.13);
    return out;
  }

  _follow(dt) {
    if (!this.active || !this.target) return;
    const list = this.game.minions && this.game.minions.minions;
    if (!list || !list.includes(this.target)) {
      this.exit();
      return;
    }
    this._computeTarget(this._camTarget, this._look);
    const k = 1 - Math.exp(-9 * Math.min(0.1, Math.max(0, dt)));
    this.game.camera.position.lerp(this._camTarget, k);
    this.game.camera.up.lerp(this._up, k).normalize();
    this._lookNow.lerp(this._look, k);
    this.game.camera.lookAt(this._lookNow);
  }

  dispose() {
    this.canvas.removeEventListener('pointerdown', this._onDownCapture, { capture: true });
    this.canvas.removeEventListener('pointerup', this._onUpCapture, { capture: true });
    window.removeEventListener('keydown', this._onKey);
    this.exit();
  }
}
