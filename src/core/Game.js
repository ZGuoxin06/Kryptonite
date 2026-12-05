import * as THREE from 'three';
import { BLOB_AMOUNT, BLOB_ANGLE, IMPACT_FEEDBACK, MAX_FRAGMENTS, ORBIT_PERIOD, PLANET_RADIUS, POWER, SQUEEZE, STRETCH } from './config.js';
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
import { strikeFor } from './force.js';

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
    // 屏幕中心射线：摄像头/手机等没有指针的通道用它判断“前面有没有球体”
    this.aimRay = new THREE.Raycaster();
    this.aimNdc = new THREE.Vector2(0, 0);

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
    this.bus.on('impact', ({ skill, power, grade, force }) => this.onImpact(skill, power, { grade, force }));
    // 小人 / 陨石砸回地表：与技能命中分开，不会误触发击飞和顿帧
    this.bus.on('surfaceImpact', (e) => this.onSurfaceImpact(e));

    this.motion = new MotionProvider(
      `ws://${location.hostname || 'localhost'}:8787`,
      (skill, power) => this.cast(skill, this.camera.position.clone().normalize().negate(), power),
    );
    this.gesture = new GestureProvider();

    this.hud = new Hud({
      // 爆炸类技能要有球体：优先指针命中处，HUD 按钮点击时退回屏幕中心
      onSkill: (skill) =>
        this.cast(
          skill,
          skill === 'boom' ? this.pointer.aimDir() ?? this.centerAimDir() : this.pointer.pointerDir(),
          1,
        ),
      onInputCycle: () => this.cycleInput(),
      onReset: () => this.reset(),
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
    });

    this.clock = new THREE.Clock();
    this.hitstop = 0;
    this._invWorldQ = new THREE.Quaternion();
    this.sourceIndex = 0;
    /** ?demo=minion 等演示模式：暂停公转 / 覆盖相机（都为空时保持正常游戏） */
    this.orbitPaused = false;
    this.cameraHook = null;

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
   * 屏幕中心是否正对球体：命中返回球面方向，球体不在画面里返回 null。
   * 摄像头 / 手机等没有指针的通道用它做「有球体才爆炸」判定。
   */
  centerAimDir() {
    if (!this.planet.group.visible) return null;
    this.aimRay.setFromCamera(this.aimNdc, this.camera);
    const hits = this.aimRay.intersectObject(this.planet.mesh, false);
    return hits.length ? hits[0].point.clone().normalize() : null;
  }

  /**
   * 堆一块土。
   * shearRate（R/s，可选）：POC-2 剪切响应。慢压 → 深而柔（宽），快击 → 浅而硬（窄）+ 泛白。
   * 不传则保持 POC-1 的固定 blob 参数，保证 stack200 基准与旧行为逐位不回退。
   */
  stack(worldDir, shearRate = null, opts = {}) {
    if (!this.ledger.stack(1)) {
      this.hud.setHint('土核空了，等小人搬土回来');
      return;
    }
    const dir = this.toLocal(worldDir);
    let angle = BLOB_ANGLE;
    let amount = BLOB_AMOUNT;
    let shear = null;

    if (shearRate != null) {
      shear = shearProfile(shearRate);
      angle = shear.angle;
      amount = shear.depth;
    }

    this.planet.deform(dir, angle, amount);
    if (shear && shear.flash > 0) this.planet.flashAt(dir, shear.flash);
    this.planet.bounce(0.012);
    // 手机「捏/堆」也吃力感评级：高评级给一圈可见的土屑冲击
    if (opts.grade && this.fx) {
      const strike = strikeFor(opts.grade, opts.force);
      this.fx.impact({
        skill: 'mold',
        dir,
        power: 0.5,
        radiusScale: 1,
        grade: strike.grade.id,
        fxBoost: strike.fx,
      });
    }
    this.bus.emit('deform', { dir, amount: 1, shear: shear ? shear.rate : 0, state: shear ? shear.state : 'legacy' });
    this.hud.setClay(this.ledger.get('surface'));
    this.hud.hideIntro();
  }

  dig(worldDir) {
    if (!this.ledger.strip(1)) return;
    const dir = this.toLocal(worldDir);
    this.planet.deform(dir, 0.07, -0.05 * PLANET_RADIUS);
    this.planet.bounce(0.02);
    this.craters.push({ dir, radius: 0.07, depth: 0.05 });
    this.fragments.spawn(dir, 1);
    // 右键挖土也是攻击：土屑 + 浅坑贴片 + 小冲击环
    if (this.fx) this.fx.impact({ skill: 'dig', dir, power: 0.5, radiusScale: 1 });
    this.hud.setClay(this.ledger.get('surface'));
  }

  /** 捏压：按住星球持续下陷，接近极限时泛白，超过极限由 squeezeBurst 炸开 */
  squeeze(worldDir, progress) {
    if (!this._squeezeDir) this._squeezeDir = this.toLocal(worldDir);
    const dir = this._squeezeDir;
    this.planet.deform(dir, SQUEEZE.angle, -SQUEEZE.depth * PLANET_RADIUS);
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
    const local = this._squeezeDir;
    const dir = local ? local.clone().applyQuaternion(this.world.quaternion) : worldDir;
    this._squeezeWarned = false;
    this._squeezeDir = null;

    this.cast('boom', dir, 1, true);
    this.planet.bounce(0.3);
    this.hud.setHint('捏爆了');
  }

  /** 拉伸：向外拖拽球面，越拉越长；超过极限由 stretchBurst 炸开 */
  stretch(worldDir, progress) {
    if (!this._stretchDir) this._stretchDir = this.toLocal(worldDir);
    const dir = this._stretchDir;
    const prev = this._stretchProgress || 0;
    if (progress > prev) {
      this.planet.deform(dir, 0.06, (progress - prev) * STRETCH.bulge * PLANET_RADIUS);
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

  cast(skill, worldDir, power = 1, force = false, opts = {}) {
    // 爆炸只在球体存在时发生：没有命中球面（点在太空 / 球体已不存在）就不炸
    if (skill === 'boom' && !worldDir) {
      this.hud.setHint('这里没有星球，爆炸没有发生');
      return;
    }
    const ok = this.skills.cast(skill, this.toLocal(worldDir), power, force, opts);
    if (ok) {
      this.hud.activateSkill(skill);
      this.hud.hideIntro();
      this.hud.setClay(this.ledger.get('surface'));
    }
  }

  onImpact(skill, power = 1, meta = {}) {
    // 力度越大，震屏与顿帧越强；手机力感评级再叠一档倍率
    const base = POWER.shakeBase + POWER.shakeGain * Math.min(1, Math.max(0.4, power));
    const strike = meta.grade ? strikeFor(meta.grade, meta.force) : null;
    const scale = base * (strike ? strike.shake : 1);
    const shake = (skill === 'boom' ? 0.6 : skill === 'slash' ? 0.18 : 0.24) * scale;
    this.rig.addShake(shake);
    this.hitstop = (skill === 'boom' ? 0.095 : skill === 'slash' ? 0.025 : 0.035) * scale;
    if (strike) this.hud.setGrade(strike.grade, strike.force, strike.depth);
  }

  /** 小人 / 碎片落地：星球被砸得 Q 弹一下 + 轻震 + 接地特效，不走顿帧 */
  onSurfaceImpact({ dir, power = 0.5, kind = 'minion' } = {}) {
    if (!dir) return;
    const meteor = kind === 'fragment';
    const now = performance.now() / 1000;
    this._surfaceImpactAt = this._surfaceImpactAt || {};
    const key = meteor ? 'fragment' : 'minion';
    const cooldown = meteor
      ? IMPACT_FEEDBACK.fragmentCooldown
      : IMPACT_FEEDBACK.minionCooldown;
    if (now - (this._surfaceImpactAt[key] ?? -1) < cooldown) return;
    this._surfaceImpactAt[key] = now;

    const p = Math.max(0.15, Math.min(1, power));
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
    this.planet.group.scale.setScalar(1);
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
    this.fragments.update(dt, this.planet);
    this.minions.update(dt, this.fragments, this.planet, this.craters, this.ledger, this.bus, this.ecology);
    this.ecology.update(dt);
    this.skills.update(dt);
    this.fx.update(dt);
    this.rig.update(dt);
    if (this.cameraHook) this.cameraHook(dt);

    this.hud.setCooldown('punch', this.skills.cooldownRatio('punch'));
    this.hud.setCooldown('slash', this.skills.cooldownRatio('slash'));
    this.hud.setCooldown('boom', this.skills.cooldownRatio('boom'));

    this.renderer.render(this.scene, this.camera);
  };
}
