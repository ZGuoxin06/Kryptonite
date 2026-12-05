import * as THREE from 'three';
import { BRUSH, IMPACT_FEEDBACK, MAX_FRAGMENTS, ORBIT_PERIOD, PLANET_RADIUS, POWER, SQUEEZE, STRETCH, setBrushAngle } from './config.js';
import { ClayLedger } from './ClayLedger.js';
import { EventBus } from './EventBus.js';
import { shearProfile } from './shear.js';
import { Planet } from '../world/Planet.js';
import { CameraRig } from '../world/CameraRig.js';
import { createStars } from '../world/Stars.js';
import { Fragments } from '../world/Fragments.js';
import { SkillSystem } from '../skills/SkillSystem.js';
import { MinionSystem } from '../minions/MinionSystem.js';
import { Ecology } from '../ecology/Ecology.js';
import { Hud } from '../ui/Hud.js';
import { StartScreen } from '../ui/StartScreen.js';
import { PointerProvider } from '../input/PointerProvider.js';
import { GestureProvider } from '../input/GestureProvider.js';
import { MotionProvider } from '../input/MotionProvider.js';
import { ImpactFx } from '../fx/ImpactFx.js';

export class Game {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#05070c');

    this.camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 200);
    this.rig = new CameraRig(this.camera);

    /** 所有绕星球旋转的东西都挂在这里 */
    this.world = new THREE.Group();

    this.planet = new Planet();
    // 总线先建：碎片落地反馈与小人的 impact 走同一条管线
    this.bus = new EventBus();
    this.fragments = new Fragments(MAX_FRAGMENTS, this.bus, this.planet);
    this.minions = new MinionSystem();

    this.ledger = new ClayLedger();
    this.craters = [];

    this.scene.add(createStars(), this.world);
    this.world.add(this.planet.group, this.fragments.group, this.minions.group);

    this.ecology = new Ecology(this.bus);
    this.world.add(this.ecology.group);

    this.addLights();

    // 破坏特效层（任务 A）：裂纹/焦痕贴片 + 碎屑 + 冲击闪光/冲击波 + 尘雾，
    // 挂在 world 组里跟星球一起转；SkillSystem 有它时不再走旧的 spawnRing。
    this.fx = new ImpactFx(this.world, this.planet);

    this.skills = new SkillSystem(
      this.scene,
      this.planet,
      this.fragments,
      this.ledger,
      this.bus,
      this.craters,
      this.fx,
    );

    // 6.5 B：命中反馈统一走 bus 'impact'（与 MinionSystem / PhoneRemote 同一条事件），不再用 SkillSystem 直连回调
    this.bus.on('impact', ({ skill, power }) => this.onImpact(skill, power));
    // 小人 / 陨石砸回地表：与技能命中分开，不会误触发击飞和顿帧
    this.bus.on('surfaceImpact', (e) => this.onSurfaceImpact(e));

    this.motion = new MotionProvider(
      `ws://${location.hostname || 'localhost'}:8787`,
      (skill, power) => this.cast(skill, this.camera.position.clone().normalize().negate(), power),
    );
    this.gesture = new GestureProvider();

    this.hud = new Hud({
      onSkill: (skill) => this.cast(skill, this.pointer.pointerDir(), 1),
      onInputCycle: () => this.cycleInput(),
      onReset: () => this.reset(),
      onBrush: (delta) => this.adjustBrush(delta),
    });

    this.startScreen = new StartScreen({
      onStart: () => this.hud.setHint('点击星球，长出第一块土'),
    });

    this.pointer = new PointerProvider(canvas, this.camera, this.planet, this.rig, {
      // shearRate：最近 120ms 指针位移速度（R/s），POC-2 剪切响应用；缺省按旧行为
      onStack: (dir, shearRate) => this.stack(dir, shearRate),
      onDig: (dir) => this.dig(dir),
      onSkill: (skill, dir) => this.cast(skill, dir, 1),
      onSqueeze: (dir, progress) => this.squeeze(dir, progress),
      onSqueezeBurst: (dir) => this.squeezeBurst(dir),
      onSqueezeEnd: () => {
        this._squeezeDir = null;
        this._squeezeWarned = false;
      },
      onStretch: (dir, progress) => this.stretch(dir, progress),
      onStretchBurst: (dir) => this.stretchBurst(dir),
      onStretchEnd: () => {
        this._stretchDir = null;
        this._stretchProgress = 0;
        this._stretchWarned = false;
      },
      onInteract: () => this.hud.hideIntro(),
      onBrush: (delta) => this.adjustBrush(delta),
    });
    // HUD 初始化后同步一次笔刷显示
    this.hud.setBrush(BRUSH.angle);
    // 贴地笔刷预览圈：指针指到哪，就把真实作用范围画在哪
    this._initBrushPreview();

    this.clock = new THREE.Clock();
    this.hitstop = 0;
    this._invWorldQ = new THREE.Quaternion();
    this.sourceIndex = 0;
    /** ?demo=minion 等演示模式：暂停公转 / 覆盖相机（都为空时保持正常游戏） */
    this.orbitPaused = false;
    this.cameraHook = null;

    /** 连续捏爆计数：10 秒内捏爆 3 次，整颗星球炸成碎片 */
    this._shattered = false;
    this._gathering = false;
    this._gatherAt = 0;
    this._blending = false;
    this._blendStart = 0;
    this._blendMats = null;
    this._burstCount = 0;
    this._lastBurstAt = 0;
    /** 捏爆前的形状快照：重聚后恢复成捏爆前的样子 */
    this._preShape = null;
    this._preCraterCount = 0;

    this.bus.on('repair', () => this.hud.setHint('小人补上了一块'));
    this.bus.on('build', ({ kind }) => {
      if (kind === 'farm') this.hud.setHint('小人开垦了一块田');
      else if (kind === 'house') this.hud.setHint('小人盖好一间小屋');
      else if (kind === 'river') this.hud.setHint('生态值够了，星球上涌出一条河');
    });
    this.bus.on('eco', ({ value }) => this.hud.setEco(value));

    window.addEventListener('resize', this.onResize);
    this.hud.setSource('键鼠', true);
    this.hud.setClay(this.ledger.get('surface'));

    this.animate();
  }

  addLights() {
    this.scene.add(new THREE.AmbientLight(0x2a3a52, 1.4));

    const key = new THREE.DirectionalLight(0xfff1de, 2.8);
    key.position.set(4, 3, 5);
    this.scene.add(key);

    const fill = new THREE.DirectionalLight(0x7fd0ff, 0.9);
    fill.position.set(-5, -1, -4);
    this.scene.add(fill);

    const rim = new THREE.PointLight(0xff9a6a, 1.2, 24);
    rim.position.set(0, 2, -6);
    this.scene.add(rim);
  }

  /** 世界坐标方向 → 星球本地方向 */
  toLocal(worldDir) {
    const q = this.world.quaternion.clone().invert();
    return worldDir.clone().applyQuaternion(q).normalize();
  }

  /**
   * 堆一块土。
   * shearRate（R/s，可选）：POC-2 剪切响应。慢压 → 深而柔（宽），快击 → 浅而硬（窄）+ 泛白。
   * 不传则保持 POC-1 的固定 blob 参数，保证 stack200 基准与旧行为逐位不回退。
   */
  stack(worldDir, shearRate = null) {
    if (this._shattered) return;
    if (!this.ledger.stack(1)) {
      this.hud.setHint('土核空了，等小人搬土回来');
      return;
    }
    const dir = this.toLocal(worldDir);
    // 笔刷统一控制范围：静态单击堆出明显的一坨；快速剪切时保留软硬形态，
    // 但角度按笔刷倍率放大/缩小，让"笔刷调大 → 堆土范围变大"对所有通道一致。
    const scale = BRUSH.angle / BRUSH.baseAngle;
    let angle = BRUSH.angle;
    let amount = BRUSH.stackDepth * PLANET_RADIUS;
    let shear = null;

    if (shearRate != null) {
      shear = shearProfile(shearRate);
      angle = shear.angle * scale;
      amount = shear.depth * scale;
    }

    this.planet.deform(dir, angle, amount);
    if (shear && shear.flash > 0) this.planet.flashAt(dir, shear.flash);
    this.planet.bounce(0.012);
    this.bus.emit('deform', { dir, amount: 1, shear: shear ? shear.rate : 0, state: shear ? shear.state : 'legacy' });
    this.hud.setClay(this.ledger.get('surface'));
    this.hud.hideIntro();
  }

  dig(worldDir) {
    if (this._shattered) return;
    if (!this.ledger.strip(1)) return;
    const dir = this.toLocal(worldDir);
    this.planet.deform(dir, BRUSH.angle, -BRUSH.digDepth * PLANET_RADIUS);
    this.planet.bounce(0.02);
    this._registerCrater(dir, BRUSH.angle, BRUSH.digDepth * PLANET_RADIUS);
    this.fragments.spawn(dir, 1);
    this.hud.setClay(this.ledger.get('surface'));
  }

  /** 登记/合并破坏坑：同一片区域的连续挖掘合并成一个深坑，避免小人来回跑碎坑 */
  _registerCrater(dir, radius, depth) {
    if (!(depth > 0)) return;
    for (const c of this.craters) {
      if (c.dir.angleTo(dir) < Math.max(radius, c.radius) * 0.8) {
        c.depth += depth;
        c.radius = Math.max(c.radius, radius);
        return;
      }
    }
    this.craters.push({ dir: dir.clone(), radius, depth });
  }

  /** 捏压：按住星球持续下陷，接近极限时泛白，超过极限由 squeezeBurst 炸开 */
  squeeze(worldDir, progress) {
    if (this._shattered) return;
    if (!this._squeezeDir) this._squeezeDir = this.toLocal(worldDir);
    const dir = this._squeezeDir;
    this.planet.deform(dir, BRUSH.angle, -SQUEEZE.depth * PLANET_RADIUS);
    // 捏压也是实际挖掉的体积：登记为坑，小人之后会来补
    this._registerCrater(dir, BRUSH.angle, SQUEEZE.depth * PLANET_RADIUS);
    this.planet.flashAt(dir, Math.min(SQUEEZE.flash, 0.1 + progress * SQUEEZE.flash));
    this.planet.bounce(0.004);
    if (progress < 0.05) this._squeezeWarned = false;
    if (!this._squeezeWarned && progress >= SQUEEZE.warnAt) {
      this._squeezeWarned = true;
      this.hud.setHint('星球快到极限了，快松手！');
    }
  }

  /** 捏过头：直接炸开（忽略冷却，用捏压时钉住的锚点方向） */
  squeezeBurst(worldDir) {
    if (this._shattered) return;
    const local = this._squeezeDir;
    const dir = local ? local.clone().applyQuaternion(this.world.quaternion) : worldDir;
    this._squeezeWarned = false;
    this._squeezeDir = null;

    // 连续捏爆计数（10 秒内）：第 3 次整颗星球炸成碎片
    const now = performance.now();
    if (now - this._lastBurstAt > 10000) this._burstCount = 0;
    this._lastBurstAt = now;
    this._burstCount += 1;
    const third = this._burstCount >= 3;
    // 记下这一爆之前的形状与陨坑，重聚时恢复成捏爆前的样子
    if (third) {
      this._preShape = this.planet.heights.slice();
      this._preCraterCount = this.craters.length;
    }

    this.cast('boom', dir, 1, true);
    this.planet.bounce(0.3);
    if (third) {
      this.shatterAll();
      return;
    }
    this.hud.setHint(this._burstCount === 2 ? '捏爆了，再来一次整颗球会炸' : '捏爆了');
  }

  /** 整颗星球炸成碎片：藏起星球与小人，碎片四散，等碎片拼完才复原 */
  shatterAll() {
    this._burstCount = 0;
    this._shattered = true;
    this._gathering = false;
    this._blending = false;
    this._gatherAt = performance.now() + 2500;
    this.planet.group.visible = false;
    this.minions.group.visible = false;

    // 沿球面均匀撒 10 簇碎片，拼出“整颗球炸开”的观感
    for (let i = 0; i < 10; i++) {
      const y = 1 - (i + 0.5) * 0.2;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const a = i * 2.399963;
      const d = new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r).normalize();
      this.fragments.spawn(d, 6, { power: 1, spread: 0.9 });
    }

    // 土块散到球外一圈并放大，等会儿再一块块飞回来
    for (const f of this.fragments.items) {
      if (f.dead) continue;
      const d = new THREE.Vector3(
        Math.random() * 2 - 1,
        Math.random() * 2 - 1,
        Math.random() * 2 - 1,
      ).normalize();
      f.mesh.position.copy(d).multiplyScalar(PLANET_RADIUS * (1.3 + Math.random() * 0.4));
      f.mesh.scale.multiplyScalar(2.2);
      f.mesh.rotation.set(Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28);
    }
    this.rig.addShake(0.5);
    this.hud.setHint('星球炸成碎片了');
  }

  /** 碎片重聚：恢复捏爆前的形状，再亮出星球与小人 */
  restoreAll() {
    this._shattered = false;
    this._gathering = false;
    if (this._preShape) {
      // 恢复成捏爆之前的形状，而不是重置成全新的球
      this.planet.heights.set(this._preShape);
      this.planet.dirty.clear();
      this.planet._latency = null;
      if (this.planet._worker) {
        const copy = this.planet.heights.slice();
        this.planet._worker.postMessage({ type: 'heights-full', heights: copy }, [copy.buffer]);
        this.planet._inflight.clear();
        this.planet._ready.length = 0;
      }
      this.planet.rebuildAll();
      this.planet.squash = 0;
      this.planet.squashVel = 0;
      this.craters.length = this._preCraterCount;
      this._preShape = null;
      this.fragments.clear();
      this.planet.group.visible = true;
      this.minions.group.visible = true;
      this.planet.bounce(0.3);
    } else {
      this.planet.group.visible = true;
      this.minions.group.visible = true;
      this.reset();
    }
    this.hud.setHint('星球又聚回来了');
  }

  /** 重聚：给每块土块分配球面落点，各自独立飞过去拼成球 */
  startGather() {
    const list = this.fragments.items.filter((f) => !f.dead);
    const n = Math.max(1, list.length);
    list.forEach((f, i) => {
      const y = 1 - (i + 0.5) * (2 / n);
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const a = i * 2.399963; // 黄金角，落点均匀铺满球面
      f.pgSeated = false;
      f.pgT = 0;
      f.pgFrom = f.mesh.position.clone();
      f.pgTo = new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r)
        .normalize()
        .multiplyScalar(PLANET_RADIUS * 0.94);
      f.pgScale = f.mesh.scale.clone();
      f.pgDur = Math.max(
        2.4,
        Math.min(3.6, 2.4 + (f.pgFrom.length() - PLANET_RADIUS) * 0.4 + Math.random() * 0.4),
      );
    });
  }

  updateGather(dt) {
    for (const f of this.fragments.items) {
      if (f.pgSeated) continue;
      f.pgT += dt;
      const k = Math.min(1, f.pgT / f.pgDur);
      const e = 1 - Math.pow(1 - k, 3);
      f.mesh.position.lerpVectors(f.pgFrom, f.pgTo, e);
      f.mesh.scale.copy(f.pgScale).multiplyScalar(1 + 0.55 * e);
      f.mesh.rotation.x += dt * f.spinX * (1 - e);
      f.mesh.rotation.y += dt * f.spinY * (1 - e);
      if (k >= 1) {
        f.pgSeated = true;
        f.mesh.position.copy(f.pgTo);
      }
    }
  }

  /** 拉伸：向外拖拽球面，越拉越长；超过极限由 stretchBurst 炸开 */
  stretch(worldDir, progress) {
    if (!this._stretchDir) this._stretchDir = this.toLocal(worldDir);
    const dir = this._stretchDir;
    const prev = this._stretchProgress || 0;
    if (progress > prev) {
      this.planet.deform(dir, BRUSH.angle, (progress - prev) * STRETCH.bulge * PLANET_RADIUS);
      this._stretchProgress = progress;
    }
    this.planet.flashAt(dir, Math.min(STRETCH.flash, 0.1 + progress * STRETCH.flash));
    if (progress < 0.05) this._stretchWarned = false;
    if (!this._stretchWarned && progress >= STRETCH.warnAt) {
      this._stretchWarned = true;
      this.hud.setHint('快拉爆了，松手！');
    }
  }

  /** 拉过头：直接炸开（忽略冷却，用拉伸锚点方向） */
  stretchBurst(worldDir) {
    const local = this._stretchDir;
    const dir = local ? local.clone().applyQuaternion(this.world.quaternion) : worldDir;
    this._stretchProgress = 0;
    this._stretchWarned = false;
    this._stretchDir = null;
    this.cast('boom', dir, 1, true);
    this.planet.bounce(0.3);
    this.hud.setHint('拉爆了');
  }

  cast(skill, worldDir, power = 1, force = false) {
    if (this._shattered) return;
    const ok = this.skills.cast(skill, this.toLocal(worldDir), power, force);
    if (ok) {
      this.hud.activateSkill(skill);
      this.hud.hideIntro();
      this.hud.setClay(this.ledger.get('surface'));
    }
  }

  /** 调节笔刷范围（[ ] 键 / Shift+滚轮 / HUD 按钮共用），并同步显示 */
  adjustBrush(delta) {
    const angle = setBrushAngle(BRUSH.angle + delta);
    this.hud.setBrush(angle);
    this.hud.setHint(`笔刷范围 ${angle.toFixed(3)} rad · 作用直径 ${(angle * 5.6 * PLANET_RADIUS).toFixed(1)}`);
    return angle;
  }

  /** 贴地笔刷预览：外圈=实际 deform 边界（angle×2.8），内圈=核心衰减区 */
  _initBrushPreview() {
    const N = 96;
    const makeLine = (opacity) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((N + 1) * 3), 3));
      const line = new THREE.Line(
        geo,
        new THREE.LineBasicMaterial({ color: 0x9fe6ff, transparent: true, opacity, depthWrite: false }),
      );
      line.frustumCulled = false;
      line.renderOrder = 12;
      line.visible = false;
      this.world.add(line);
      return line;
    };
    this.brushRing = makeLine(0.9);
    this.brushCore = makeLine(0.28);
    this._brushN = N;
    this._brushT1 = new THREE.Vector3();
    this._brushT2 = new THREE.Vector3();
    this._brushDir = new THREE.Vector3();
    this._brushCenter = new THREE.Vector3();
    this._brushHit = new THREE.Vector3();
  }

  _updateBrushPreview() {
    if (!this.brushRing) return;
    const ring = this.brushRing;
    const core = this.brushCore;
    if (this._shattered) {
      ring.visible = false;
      core.visible = false;
      return;
    }
    // 用射线与球面求交代替逐帧拾取 4 万面的 mesh；两次迭代贴到高度场表面
    this.pointer.raycaster.setFromCamera(this.pointer.ndc, this.camera);
    const ray = this.pointer.raycaster.ray;
    const o = ray.origin;
    const v = ray.direction;
    let radius = PLANET_RADIUS;
    let found = false;
    for (let iter = 0; iter < 3; iter++) {
      const b = o.dot(v);
      const disc = b * b - (o.lengthSq() - radius * radius);
      if (disc < 0) break;
      const t = -b - Math.sqrt(disc);
      if (t <= 0) break;
      const d = this._brushHit.copy(o).addScaledVector(v, t).normalize().applyQuaternion(this._invWorldQ).normalize();
      const next = this.planet.surfaceRadius(d);
      this._brushCenter.copy(d);
      found = true;
      if (Math.abs(next - radius) < 0.01) break;
      radius = next;
    }
    if (!found) {
      ring.visible = false;
      core.visible = false;
      return;
    }
    // 本地方向：顶点挂在 world 组下，与 planet.group 同坐标系
    const d = this._brushCenter;
    const t1 = this._brushT1.set(0, 1, 0).cross(d);
    if (t1.lengthSq() < 1e-8) t1.set(1, 0, 0).cross(d);
    t1.normalize();
    const t2 = this._brushT2.crossVectors(d, t1).normalize();

    // Planet.deform 的真实影响角是 angle * 2.8，圈必须与之一致
    const reach = BRUSH.angle * 2.8;
    const draw = (line, radius, lift) => {
      const arr = line.geometry.attributes.position.array;
      const k = Math.tan(radius);
      for (let i = 0; i <= this._brushN; i++) {
        const a = (i / this._brushN) * Math.PI * 2;
        const dir = this._brushDir.copy(d)
          .addScaledVector(t1, Math.cos(a) * k)
          .addScaledVector(t2, Math.sin(a) * k)
          .normalize();
        const r = this.planet.surfaceRadius(dir) + lift;
        arr[i * 3] = dir.x * r;
        arr[i * 3 + 1] = dir.y * r;
        arr[i * 3 + 2] = dir.z * r;
      }
      line.geometry.attributes.position.needsUpdate = true;
      line.visible = true;
    };
    draw(this.brushRing, reach, 0.035);
    draw(this.brushCore, reach * 0.34, 0.042);
  }

  onImpact(skill, power = 1) {
    // 力度越大，震屏与顿帧越强（手机挥速 / 摄像头挥臂幅度同一条管线）
    const scale = POWER.shakeBase + POWER.shakeGain * Math.min(1, Math.max(0.4, power));
    const shake = (skill === 'boom' ? 0.6 : skill === 'slash' ? 0.18 : 0.24) * scale;
    this.rig.addShake(shake);
    this.hitstop = (skill === 'boom' ? 0.095 : skill === 'slash' ? 0.025 : 0.035) * scale;
  }

  /** 小人 / 碎片落地：星球被砸得 Q 弹一下 + 轻震 + 接地特效，不走顿帧 */
  onSurfaceImpact({ dir, power = 0.5, kind = 'minion' } = {}) {
    if (!dir) return;
    const meteor = kind === 'fragment';
    const p = Math.max(0.15, Math.min(1, power));
    // 碎石落地溅射：每次落地都炸开一圈贴地石屑，不受下方震屏/Q弹节流影响
    if (meteor && this.fx?.splash) this.fx.splash(dir, p);

    const now = performance.now() / 1000;
    this._surfaceImpactAt = this._surfaceImpactAt || {};
    const key = meteor ? 'fragment' : 'minion';
    const cooldown = meteor
      ? IMPACT_FEEDBACK.fragmentCooldown
      : IMPACT_FEEDBACK.minionCooldown;
    if (now - (this._surfaceImpactAt[key] ?? -1) < cooldown) return;
    this._surfaceImpactAt[key] = now;

    this.planet.bounce((meteor ? 0.018 : 0.005) * p);
    this.rig.addShake((meteor ? 0.07 : 0.025) * p);
    this.fx.impact({ skill: 'land', dir, power: p, kind });
  }

  async cycleInput() {
    this.sourceIndex = (this.sourceIndex + 1) % 3;

    if (this.sourceIndex === 0) {
      this.motion.disable();
      this.hud.setSource('键鼠', true);
      return;
    }

    if (this.sourceIndex === 1) {
      const ok = await this.motion.enable();
      if (ok) {
        this.hud.setSource('手机体感', true);
        this.hud.setHint('手机已连接，挥动手机出招');
      } else {
        this.sourceIndex = 0;
        this.hud.setSource('键鼠', true);
        this.hud.setHint('手机未连接：先在 8787 端口启动手柄服务');
      }
      return;
    }

    const ok = await this.gesture.enable();
    if (ok) {
      this.hud.setSource(this.gesture.name, true);
    } else {
      this.sourceIndex = 0;
      this.hud.setSource('键鼠', true);
      this.hud.setHint('手势通道待接入 MediaPipe');
    }
  }

  reset() {
    this._shattered = false;
    this._gathering = false;
    this._burstCount = 0;
    this.planet.group.visible = true;
    this.minions.group.visible = true;
    this.planet.reset();
    this.fragments.clear();
    this.craters.length = 0;
    this.fx.clear();
    this.minions.reset();
    this.ecology.reset();
    this.skills.clearCooldowns();
    this.ledger.reset();
    this.hud.setClay(this.ledger.get('surface'));
    // ECO 归零由 Ecology.reset() 广播 eco=0 统一刷新，避免 HUD 双写
    this.hud.setHint('星球已重置');
  }

  onResize = () => {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  };

  animate = () => {
    requestAnimationFrame(this.animate);

    let dt = this.clock.getDelta();
    dt = Math.min(dt, 0.05);

    if (this.hitstop > 0) {
      this.hitstop -= dt;
      dt *= 0.15;
    }

    // 按住星球（捏压蓄力）时暂停公转，球面不会在指针下转走
    if (!this.orbitPaused && !this.pointer.squeeze) {
      this.world.rotation.y += dt * ((Math.PI * 2) / ORBIT_PERIOD);
    }
    this._invWorldQ.copy(this.world.quaternion).invert();
    this.planet.viewDir.copy(this.camera.position).applyQuaternion(this._invWorldQ).normalize();

    this.planet.update(dt);
    // 炸开与重聚期间由 Game 自己接管土块，不走碎片物理
    if (!this._shattered) this.fragments.update(dt, this.planet);
    if (this._shattered) {
      const now = performance.now();
      // 先散开，再把土块一块块聚拢到球面，全部就位后恢复
      if (!this._gathering && now >= this._gatherAt) {
        this._gathering = true;
        this.startGather();
        this.hud.setHint('土块正在从四周聚拢成球…');
      }
      if (this._gathering) {
        this.updateGather(dt);
        const items = this.fragments.items;
        if (items.length === 0 || items.every((f) => f.pgSeated)) this.restoreAll();
      }
    } else {
      this.minions.update(dt, this.fragments, this.planet, this.craters, this.ledger, this.bus, this.ecology);
    }
    this.ecology.update(dt);
    this.skills.update(dt);
    this.fx.update(dt);
    this.rig.update(dt);
    if (this.cameraHook) this.cameraHook(dt);
    this._updateBrushPreview();

    this.hud.setCooldown('punch', this.skills.cooldownRatio('punch'));
    this.hud.setCooldown('slash', this.skills.cooldownRatio('slash'));
    this.hud.setCooldown('boom', this.skills.cooldownRatio('boom'));

    this.renderer.render(this.scene, this.camera);
  };
}
