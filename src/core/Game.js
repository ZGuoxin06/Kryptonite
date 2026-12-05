import * as THREE from 'three';
import { BLOB_AMOUNT, BLOB_ANGLE, MAX_FRAGMENTS, ORBIT_PERIOD } from './config.js';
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
    this.fragments = new Fragments(MAX_FRAGMENTS);
    this.minions = new MinionSystem();

    this.ledger = new ClayLedger();
    this.bus = new EventBus();
    this.craters = [];

    this.scene.add(createStars(), this.world);
    this.world.add(this.planet.group, this.fragments.group, this.minions.group);

    this.ecology = new Ecology(this.bus);
    this.world.add(this.ecology.group);

    this.addLights();

    this.skills = new SkillSystem(
      this.scene,
      this.planet,
      this.fragments,
      this.ledger,
      this.bus,
      this.craters,
    );

    // 6.5 B：命中反馈统一走 bus 'impact'（与 MinionSystem / PhoneRemote 同一条事件），不再用 SkillSystem 直连回调
    this.bus.on('impact', ({ skill, power }) => this.onImpact(skill, power));

    this.motion = new MotionProvider(
      `ws://${location.hostname || 'localhost'}:8787`,
      (skill, power) => this.cast(skill, this.camera.position.clone().normalize().negate(), power),
    );
    this.gesture = new GestureProvider();

    this.hud = new Hud({
      onSkill: (skill) => this.cast(skill, this.pointer.pointerDir(), 1),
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
   * 堆一块土。
   * shearRate（R/s，可选）：POC-2 剪切响应。慢压 → 深而柔（宽），快击 → 浅而硬（窄）+ 泛白。
   * 不传则保持 POC-1 的固定 blob 参数，保证 stack200 基准与旧行为逐位不回退。
   */
  stack(worldDir, shearRate = null) {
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
    this.bus.emit('deform', { dir, amount: 1, shear: shear ? shear.rate : 0, state: shear ? shear.state : 'legacy' });
    this.hud.setClay(this.ledger.get('surface'));
    this.hud.hideIntro();
  }

  dig(worldDir) {
    if (!this.ledger.strip(1)) return;
    const dir = this.toLocal(worldDir);
    this.planet.deform(dir, 0.07, -0.05);
    this.planet.bounce(0.02);
    this.craters.push({ dir, radius: 0.07, depth: 0.05 });
    this.fragments.spawn(dir, 1);
    this.hud.setClay(this.ledger.get('surface'));
  }

  cast(skill, worldDir, power = 1) {
    const ok = this.skills.cast(skill, this.toLocal(worldDir), power);
    if (ok) {
      this.hud.activateSkill(skill);
      this.hud.hideIntro();
      this.hud.setClay(this.ledger.get('surface'));
    }
  }

  onImpact(skill) {
    const shake = skill === 'boom' ? 0.42 : skill === 'slash' ? 0.18 : 0.24;
    this.rig.addShake(shake);
    this.hitstop = skill === 'boom' ? 0.07 : skill === 'slash' ? 0.025 : 0.035;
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
    this.planet.reset();
    this.fragments.clear();
    this.craters.length = 0;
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

    if (!this.orbitPaused) this.world.rotation.y += dt * ((Math.PI * 2) / ORBIT_PERIOD);
    this._invWorldQ.copy(this.world.quaternion).invert();
    this.planet.viewDir.copy(this.camera.position).applyQuaternion(this._invWorldQ).normalize();

    this.planet.update(dt);
    this.fragments.update(dt);
    this.minions.update(dt, this.fragments, this.planet, this.craters, this.ledger, this.bus, this.ecology);
    this.ecology.update(dt);
    this.skills.update(dt);
    this.rig.update(dt);
    if (this.cameraHook) this.cameraHook(dt);

    this.hud.setCooldown('punch', this.skills.cooldownRatio('punch'));
    this.hud.setCooldown('slash', this.skills.cooldownRatio('slash'));
    this.hud.setCooldown('boom', this.skills.cooldownRatio('boom'));

    this.renderer.render(this.scene, this.camera);
  };
}
