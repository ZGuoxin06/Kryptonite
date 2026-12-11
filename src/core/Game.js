import * as THREE from 'three';
import {
  BRUSH,
  ECO_TREE_INTEGRITY,
  IMPACT_FEEDBACK,
  MAX_FRAGMENTS,
  ORBIT_PERIOD,
  PLANET_RADIUS,
  POWER,
  SQUEEZE,
  STRETCH,
  TIME,
  brushScale,
  setBrushAngle,
} from './config.js';
import { ClayLedger } from './ClayLedger.js';
import { EventBus } from './EventBus.js';
import { shearProfile } from './shear.js';
import { Planet } from '../world/Planet.js';
import { CameraRig } from '../world/CameraRig.js';
import { createBackdrop, createStars } from '../world/Stars.js';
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
import { gradeFromForce, strikeFor } from './force.js';

/** 笔刷预览圈的临时向量（每帧复用，避免 GC 抖动） */
const _pvT1 = new THREE.Vector3();
const _pvT2 = new THREE.Vector3();
const _pvD = new THREE.Vector3();
const _pvHit = new THREE.Vector3();

export class Game {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    // 实体碎石投影：PCF 软阴影，代价可控（只有 key 光投影，范围限定在星球附近）
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06; // 略降曝光：压住极地/冰面的高光泛白，暗部更有层次

    this.scene = new THREE.Scene();
    // 程序化深空渐变（1024² 贴图），比纯色背景更有纵深；无外部资源、几乎零开销
    this.scene.background = createBackdrop();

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

    this.ecology = new Ecology(this.bus, this.planet, this.craters);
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
    this.bus.on('impact', ({ skill, power, grade, force, dir, hitAngle }) => this.onImpact(skill, power, { grade, force, dir, hitAngle }));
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
      // 笔刷滑块 → 全局 BRUSH.angle；堆土/挖土/技能/碎片读同一份参数
      onBrushSet: (angle) => this.setBrush(angle),
      // 时间滑块 → 全局 timeScale；主循环与碎石循环读同一份参数
      onTimeScale: (value) => this.setTimeScale(value),
    });

    this.startScreen = new StartScreen({
      onStart: () => this.hud.setHint('点击星球，长出第一块土'),
    });

    this.pointer = new PointerProvider(canvas, this.camera, this.planet, this.rig, {
      // shearRate：最近 120ms 指针位移速度（R/s），POC-2 剪切响应用；缺省按旧行为
      onStack: (dir, shearRate) => this.stack(dir, shearRate),
      onDig: (dir) => this.dig(dir),
      onRockKick: (item, point) => this.kickRock(item, point),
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
      // [ ] 键 / Shift+滚轮：以 BRUSH.step 为步长微调笔刷
      onBrushAdjust: (dir) => this.adjustBrush(dir * BRUSH.step),
    });

    // 石块交互：指针通道需要能拾取落地石块
    this.pointer.fragments = this.fragments;

    // 贴地笔刷预览圈（挂在星球本地组里，跟着 squash 一起缩放）
    this.brushPreview = this._buildBrushPreview();
    this.planet.group.add(this.brushPreview.group);
    this.hud.setBrush(BRUSH.angle);

    this.clock = new THREE.Clock();
    /** 时间流逝倍率（HUD 滑块）：主循环与碎石循环读同一份 */
    this.timeScale = TIME.default;
    /** 累计模拟时间（秒）：调试 / 测试用，验证倍率确实生效 */
    this.simTime = 0;
    this.hud.setTimeScale(this.timeScale);
    this.hitstop = 0;
    this._invWorldQ = new THREE.Quaternion();
    this.sourceIndex = 0;
    /** ?demo=minion 等演示模式：暂停公转 / 覆盖相机（都为空时保持正常游戏） */
    this.orbitPaused = false;
    this.cameraHook = null;

    this.bus.on('repair', () => this.hud.setHint('小人补上了一块'));
    this.bus.on('build', ({ kind, index }) => {
      if (kind === 'farm') this.hud.setHint('小人开垦了一块田');
      else if (kind === 'house') this.hud.setHint('小人盖好一间小屋');
      else if (kind === 'river') {
        this.hud.setHint(index >= 2 ? '又涌出一条河，两条河都在这颗星球上了' : '生态值够了，星球上涌出一条河');
      } else if (kind === 'volcano') {
        this.hud.setHint('两条河之后，地底的火山隆起来了');
      }
      this.syncPlanetStats();
    });
    // 田建好后田边会冒出牲口（猪 / 牛 / 羊 / 狗 / 鸡）
    this.bus.on('animals', ({ count }) => {
      this.hud.setHint(`田边多了 ${count} 只牲口`);
      this.syncPlanetStats();
    });
    this.bus.on('eco', ({ value, integrity }) => {
      this.hud.setEco(value);
      if (typeof integrity === 'number') {
        this.hud.setIntegrity(integrity);
        this.syncEcoGate(integrity);
      }
      this.syncPlanetStats();
    });
    // 被掀飞的树 / 田 / 小屋：给一句提示，让玩家知道刚才吹飞了什么
    this.bus.on('ecoFlight', ({ count }) => {
      if (count >= 3) this.hud.setHint('一片树和小屋被掀上天了');
      else if (count > 0) this.hud.setHint('那东西被掀飞了');
    });
    // 飘在轨道上的物件被碎块撞碎：就地喷一团土雾（位置在星球本地坐标系）
    this.bus.on('ecoDust', ({ pos, scale }) => {
      if (this.fx) this.fx.puff(pos, scale);
    });
    // 炸到河里：水被掀起来（pos / up 都是星球本地坐标，由 Ecology 采样河道算出来）
    this.bus.on('ecoWater', ({ pos, up, scale }) => {
      if (!this.fx) return;
      this.fx.waterBurst(
        new THREE.Vector3(pos[0], pos[1], pos[2]),
        scale,
        new THREE.Vector3(up[0], up[1], up[2]),
      );
    });
    // 火山：平时冒烟，隔一阵喷一次火
    this.bus.on('volcanoSmoke', ({ pos, scale }) => {
      if (this.fx) this.fx.smoke(new THREE.Vector3(pos[0], pos[1], pos[2]), scale);
    });
    this.bus.on('volcanoErupt', ({ dir, height, power }) => {
      if (!this.fx) return;
      this.fx.erupt(new THREE.Vector3(dir[0], dir[1], dir[2]), height, power);
    });

    window.addEventListener('resize', this.onResize);
    this.hud.setSource('键鼠', true);
    this.hud.setClay(this.ledger.get('surface'));

    this.animate();
  }

  addLights() {
    // 主光偏左上前方、补光放右后：让明暗交界落在球面中线，粘土球更立体
    this.scene.add(new THREE.AmbientLight(0x2a3a52, 0.7));
    // 天光/地面反光：把「只有环境光」的暗部（尤其是碎石影子里的地表）抬起来，
    // 免得影子把地表颜色吃成纯黑
    this.scene.add(new THREE.HemisphereLight(0xa9d2ff, 0x3b3026, 0.55));

    const key = new THREE.DirectionalLight(0xfff3e2, 3.0);
    key.position.set(-4.5, 4.5, 5.5);
    // 只让主光投影：阴影相机紧贴星球+近地轨道
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 22;
    key.shadow.camera.left = -7;
    key.shadow.camera.right = 7;
    key.shadow.camera.top = 7;
    key.shadow.camera.bottom = -7;
    key.shadow.bias = -0.0008;
    key.shadow.normalBias = 0.028;
    key.shadow.radius = 3; // PCF 软阴影半径：石块影子边缘柔和不死黑
    key.shadow.intensity = 0.72; // 影子只压掉七成主光：影子是「读得出形状」的暗区，不是黑洞
    this.scene.add(key);

    const fill = new THREE.DirectionalLight(0x86d4ff, 1.15);
    fill.position.set(5, -2, -4);
    this.scene.add(fill);

    // 背面暖色轮廓光：让背光边缘有一圈橘色透光，和冷面分开
    const rim = new THREE.PointLight(0xff9a6a, 1.7, 30);
    rim.position.set(2, 3, -7);
    this.scene.add(rim);
  }

  /** 世界坐标方向 → 星球本地方向 */
  toLocal(worldDir) {
    const q = this.world.quaternion.clone().invert();
    return worldDir.clone().applyQuaternion(q).normalize();
  }

  /**
   * 设置笔刷半径（rad）。HUD 滑块 / [ ] 键 / Shift+滚轮 全部走这里，
   * 钳制与量化只在 config.setBrushAngle 一处，HUD 显示同步。
   */
  setBrush(angle) {
    const a = setBrushAngle(Number.isFinite(angle) ? angle : BRUSH.angle);
    this.hud?.setBrush(a);
    return a;
  }

  /** 相对当前笔刷增减（delta 为弧度增量，可为负） */
  adjustBrush(delta) {
    return this.setBrush(BRUSH.angle + (delta || 0));
  }

  /**
   * 设置时间流逝倍率。HUD 滑块是唯一入口，钳制与回写只在这里；
   * 主循环 / 碎石循环都直接读 this.timeScale，不各自缓存。
   */
  setTimeScale(value) {
    const n = Number(value);
    const v = Math.max(TIME.min, Math.min(TIME.max, Number.isFinite(n) ? n : TIME.default));
    this.timeScale = v;
    this.hud?.setTimeScale(v);
    return v;
  }

  /** 贴地预览圈：内外双环贴球面（亮青 + 深色边，亮土/暗土上都看得清），另加中心小十字 */
  _buildBrushPreview() {
    const seg = 72;
    const makeRing = (color, opacity, factor) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(seg * 3), 3));
      const line = new THREE.LineLoop(
        geo,
        new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false, depthTest: false }),
      );
      line.frustumCulled = false;
      line.renderOrder = 20;
      return { line, pos: geo.attributes.position, factor };
    };
    // 外环亮青、内环深蓝：单线在浅色地表上容易糊掉，双色描边对比度更稳
    const rings = [makeRing(0x7ceaff, 0.95, 1), makeRing(0x08384f, 0.6, 0.972)];

    // 半透明扇面：把"笔刷能影响这么大一片"直接铺在脸上，比一圈 1px 线直观得多
    const fillGeo = new THREE.BufferGeometry();
    fillGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((seg + 1) * 3), 3));
    const fan = [];
    for (let i = 1; i <= seg; i += 1) fan.push(0, i, i === seg ? 1 : i + 1);
    fillGeo.setIndex(fan);
    const fill = new THREE.Mesh(
      fillGeo,
      new THREE.MeshBasicMaterial({
        color: 0x6fe0ff,
        transparent: true,
        opacity: 0.17,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      }),
    );
    fill.frustumCulled = false;
    fill.renderOrder = 19;

    const coreGeo = new THREE.BufferGeometry();
    coreGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
    const core = new THREE.LineSegments(
      coreGeo,
      new THREE.LineBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
        depthTest: false,
      }),
    );
    core.frustumCulled = false;
    core.renderOrder = 21;

    const group = new THREE.Group();
    for (const r of rings) group.add(r.line);
    group.add(fill, core);
    group.visible = false;
    // ringPos 指向外环，供外部（测试/调试）读取当前圈的顶点
    return {
      group,
      seg,
      rings,
      fill,
      fillPos: fillGeo.attributes.position,
      ringPos: rings[0].pos,
      corePos: coreGeo.attributes.position,
    };
  }

  /**
   * 每帧把预览圈贴到指针下方的球面：
   * 射线 - 球求交拿方向 → 以该方向为轴、按 angle×2.8 的张角铺一圈顶点，
   * 每个顶点单独取 surfaceRadius，所以圈会顺着土堆起伏，而不是悬空的平面圆。
   */
  _updateBrushPreview() {
    const pv = this.brushPreview;
    if (!pv) return;
    const pointer = this.pointer;
    if (!pointer || !pointer.moved || !this.planet.group.visible) {
      pv.group.visible = false;
      return;
    }
    this.aimRay.setFromCamera(pointer.ndc, this.camera);
    const hits = this.aimRay.intersectObject(this.planet.mesh, false);
    if (!hits.length) {
      pv.group.visible = false;
      return;
    }

    _pvHit.copy(hits[0].point);
    this.planet.group.worldToLocal(_pvHit).normalize();
    const up = _pvHit;
    _pvT1.set(0, 1, 0).cross(up);
    if (_pvT1.lengthSq() < 1e-8) _pvT1.set(1, 0, 0).cross(up);
    if (_pvT1.lengthSq() < 1e-8) _pvT1.set(1, 0, 0);
    _pvT1.normalize();
    _pvT2.crossVectors(up, _pvT1).normalize();

    // 与 deform 的 reach = angle × 2.8 对齐：圈画多大，土就影响多大
    const span = BRUSH.angle * 2.8;
    for (const ring of pv.rings) {
      const a = span * ring.factor;
      const sinA = Math.sin(a);
      const cosA = Math.cos(a);
      const arr = ring.pos.array;
      for (let i = 0; i < pv.seg; i += 1) {
        const phi = (i / pv.seg) * Math.PI * 2;
        _pvD.copy(up)
          .multiplyScalar(cosA)
          .addScaledVector(_pvT1, Math.cos(phi) * sinA)
          .addScaledVector(_pvT2, Math.sin(phi) * sinA)
          .normalize();
        const r = this.planet.surfaceRadius(_pvD) * 1.004;
        arr[i * 3] = _pvD.x * r;
        arr[i * 3 + 1] = _pvD.y * r;
        arr[i * 3 + 2] = _pvD.z * r;
      }
      ring.pos.needsUpdate = true;
    }

    // 扇面：中心点 + 外环顶点（半径略收一点，避免和描边打架）
    const fillArr = pv.fillPos.array;
    const outer = pv.rings[0].pos.array;
    const c0 = this.planet.surfaceRadius(up) * 1.002;
    fillArr[0] = up.x * c0;
    fillArr[1] = up.y * c0;
    fillArr[2] = up.z * c0;
    for (let i = 0; i < pv.seg; i += 1) {
      fillArr[(i + 1) * 3] = outer[i * 3] * 0.999;
      fillArr[(i + 1) * 3 + 1] = outer[i * 3 + 1] * 0.999;
      fillArr[(i + 1) * 3 + 2] = outer[i * 3 + 2] * 0.999;
    }
    pv.fillPos.needsUpdate = true;

    // 中心十字：标出精确落点
    const c = this.planet.surfaceRadius(up) * 1.004;
    const tick = Math.max(c * 0.03, BRUSH.angle * 0.35 * c);
    const core = pv.corePos.array;
    const px = up.x * c;
    const py = up.y * c;
    const pz = up.z * c;
    core[0] = px + _pvT1.x * tick;
    core[1] = py + _pvT1.y * tick;
    core[2] = pz + _pvT1.z * tick;
    core[3] = px - _pvT1.x * tick;
    core[4] = py - _pvT1.y * tick;
    core[5] = pz - _pvT1.z * tick;
    core[6] = px + _pvT2.x * tick;
    core[7] = py + _pvT2.y * tick;
    core[8] = pz + _pvT2.z * tick;
    core[9] = px - _pvT2.x * tick;
    core[10] = py - _pvT2.y * tick;
    core[11] = pz - _pvT2.z * tick;
    pv.corePos.needsUpdate = true;

    pv.group.visible = true;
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
   * 一阳指专用的可见入射方向：把屏幕中心法线稍微倾斜一点，
   * 让贯穿光束在画面上成为一条穿过星球的亮线，而不是正对镜头的一个白点。
   */
  laserAimDir() {
    const base = this.centerAimDir();
    if (!base) return null;
    const axis = this.camera.up.clone().cross(base);
    if (axis.lengthSq() < 1e-6) axis.set(1, 0, 0);
    axis.normalize();
    return base.applyAxisAngle(axis, 0.34).normalize();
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
    // 笔刷决定影响范围；没有 shearRate（手机/脚本直调）时也用笔刷深度，不再回退到固定的 BLOB 常量
    let angle = BRUSH.angle;
    let amount = BRUSH.stackDepth * PLANET_RADIUS;
    let shear = null;

    if (shearRate != null) {
      shear = shearProfile(shearRate);
      angle = shear.angle * brushScale();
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
    const angle = BRUSH.angle;
    const depth = BRUSH.digDepth * PLANET_RADIUS;
    this.planet.deform(dir, angle, -depth);
    this.planet.bounce(0.02);
    this.craters.push({ dir, radius: angle, depth: depth / PLANET_RADIUS });
    this.fragments.spawn(dir, 1);
    // 右键挖土也是攻击：土屑 + 浅坑贴片 + 小冲击环
    if (this.fx) this.fx.impact({ skill: 'dig', dir, power: 0.5, radiusScale: 1 });
    this.hud.setClay(this.ledger.get('surface'));
  }

  /** 捏压：按住星球持续下陷，接近极限时泛白，超过极限由 squeezeBurst 炸开 */
  squeeze(worldDir, progress) {
    if (!this._squeezeDir) this._squeezeDir = this.toLocal(worldDir);
    const dir = this._squeezeDir;
    this.planet.deform(dir, SQUEEZE.angle * brushScale(), -SQUEEZE.depth * PLANET_RADIUS);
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
      this.planet.deform(dir, 0.06 * brushScale(), (progress - prev) * STRETCH.bulge * PLANET_RADIUS);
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

  /**
   * 手机「摇动蓄力」预览：不产生伤害，只把蓄力进度画到瞄准点的地面上。
   * 手机每 ~70ms 推一次进度；停手后 Game.update 会自动淡出。
   */
  previewCharge({ skill = 'slash', progress = 0, grade = null } = {}) {
    if (!this.fx) return;
    const worldDir = this.pointer.pointerDir() || this.centerAimDir();
    if (!worldDir) return;
    const dir = this.toLocal(worldDir);
    this._charge = {
      skill,
      progress: Math.min(1, Math.max(0, Number(progress) || 0)),
      dir,
      at: performance.now(),
    };
    this.fx.charge({ skill, dir, progress: this._charge.progress, active: true });
    // 右上角实时显示蓄力百分比与档位，让 C→SSS 的爬升看得见
    this.hud.setCharge(this._charge.progress, grade || gradeFromForce(this._charge.progress));
    this.bus.emit('charge', { skill, progress: this._charge.progress });
    this.hud.hideIntro();
  }

  cast(skill, worldDir, power = 1, force = false, opts = {}) {
    // 爆炸 / 一阳指只在球体存在时发生：没打到球面就别凭空炸或射
    if ((skill === 'boom' || skill === 'laser') && !worldDir) {
      this.hud.setHint('这里没有星球，招式没有发生');
      return;
    }
    // 无指针通道（摄像头竖指 / 手机按钮）用倾斜后的入射方向，保证光束在画面上可见
    if (skill === 'laser' && opts.tilt) worldDir = this.laserAimDir() || worldDir;
    const ok = this.skills.cast(skill, this.toLocal(worldDir), power, force, opts);
    if (ok) {
      this.bus.emit('cast', { skill, power, grade: opts.grade || null, force: opts.force ?? power });
      this.hud.activateSkill(skill);
      this.hud.hideIntro();
      // 土方读数要等武器命中、账本真的扣掉之后才更新（破坏与特效同一帧）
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
    // 命中把附近已落地/贴地的石块再次掀飞，避免旧石头悬空或嵌在新坑里
    if (meta.dir) {
      const reach = (meta.hitAngle || 0.2) * 1.3;
      this.fragments.blastAt(meta.dir, reach, PLANET_RADIUS * 0.5 * (0.6 + 0.6 * power), power);
    }
    if (strike) this.hud.setGrade(strike.grade, strike.force, strike.depth);
    this.hud.setClay(this.ledger.get('surface'));
  }

  /** 小人 / 碎片落地：星球被砸得 Q 弹一下 + 轻震 + 接地特效，不走顿帧 */
  onSurfaceImpact({ dir, power = 0.5, kind = 'minion' } = {}) {
    if (!dir) return;
    const meteor = kind === 'fragment';
    // 溅射是轻反馈：每次落地都喷，不受下面的震屏节流限制
    if (this.fx) {
      this.fx.splash(dir, power);
      // 陨石落地补一蓬贴地尘雾，强化"砸出一蓬土"的观感
      if (meteor && power > 0.4) {
        const r = this.planet.surfaceRadius ? this.planet.surfaceRadius(dir) : PLANET_RADIUS;
        this.fx.puff(dir.clone().multiplyScalar(r), 0.5 + 0.6 * power, 0xc9a279);
      }
    }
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

  /** 玩家点击落地石块：把它踢飞（石块交互），走与爆炸碎片同一套轨道物理 */
  kickRock(item) {
    if (!item || item.dead) return;
    item.resting = false;
    item.grounded = false;
    item.groundTime = 0;
    item.claimed = false;
    item.phase = 'fly';
    item.t = 0;
    item.flightDur = 0.25;
    const d = item.dir.clone();
    const t = new THREE.Vector3(0, 1, 0).cross(d);
    if (t.lengthSq() < 1e-8) t.set(1, 0, 0).cross(d);
    t.normalize();
    const sp = PLANET_RADIUS * (0.45 + Math.random() * 0.2);
    item.vel.copy(d).multiplyScalar(sp).addScaledVector(t, sp * (Math.random() - 0.5) * 0.8);
    item.spinX += (Math.random() - 0.5) * 8;
    item.spinY += (Math.random() - 0.5) * 8;
    if (this.fx) this.fx.splash(item.dir, 0.5);
    this.rig.addShake(0.05);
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

  /**
   * 完整度跌破 80% = 整个生态停摆（树 / 田 / 屋 / 河 / 火山都不生成），
   * 只在跨门槛那一次给提示，避免 0.3s 一采样的 eco 事件刷屏。
   */
  syncEcoGate(integrity) {
    const stalled = integrity < ECO_TREE_INTEGRITY;
    if (this._ecoStalled === undefined) {
      this._ecoStalled = stalled;
      return;
    }
    if (stalled === this._ecoStalled) return;
    this._ecoStalled = stalled;
    this.hud.setHint(stalled ? '地表破损，生态停摆了' : '地表恢复了，生态继续生长');
  }

  /** 完整度面板里的生态计数：只在事件点同步，不必逐帧重算 */
  syncPlanetStats() {
    const eco = this.ecology;
    if (!eco || !this.hud) return;
    this.hud.setPlanetStats({
      trees: eco.trees.length,
      houses: eco.houses.length,
      farms: eco.farms.length,
      animals: eco.animals.length,
    });
  }

  reset() {
    this._ecoStalled = false; // 重置不播“恢复生长”提示，让位给下面的“星球已重置”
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
    this.syncPlanetStats();
    this.hud.setHint('星球已重置');
  }

  onResize = () => {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  };

  animate = () => {
    requestAnimationFrame(this.animate);

    const raw = Math.min(this.clock.getDelta(), 0.05);
    let scale = this.timeScale || 1;
    // 命中停顿按真实时间衰减；停顿期间的 0.15× 减速仍作用在模拟时间上
    if (this.hitstop > 0) {
      this.hitstop -= raw;
      scale *= 0.15;
    }

    // 手机摇动蓄力：桌面在瞄准点画光环；停手 260ms 没新进度就淡出。
    // 用真实时间判断，不受倍率影响——玩家的输入节奏不该被加速。
    if (this._charge) {
      if (performance.now() - this._charge.at > 260) {
        this.fx.charge({ active: false });
        this.hud.clearCharge();
        this.bus.emit('chargeEnd');
        this._charge = null;
      } else {
        this.fx.charge({
          skill: this._charge.skill,
          dir: this._charge.dir,
          progress: this._charge.progress,
          active: true,
        });
      }
    }

    // 加速后的模拟时间拆成 ≤1/60 的子步：高倍率下弹簧、碰撞、粒子才不会发散 / 穿透
    const total = raw * scale;
    const steps = Math.max(1, Math.min(TIME.maxSteps, Math.ceil(total / TIME.maxStep)));
    const dt = total / steps;
    for (let i = 0; i < steps; i += 1) this.step(dt);

    this._updateBrushPreview();

    this.hud.setCooldown('punch', this.skills.cooldownRatio('punch'));
    this.hud.setCooldown('slash', this.skills.cooldownRatio('slash'));
    this.hud.setCooldown('boom', this.skills.cooldownRatio('boom'));
    this.hud.setCooldown('laser', this.skills.cooldownRatio('laser'));

    this.renderer.render(this.scene, this.camera);
  };

  /** 单步推进世界：主循环按时间倍率把它拆成若干小步，保证大倍率下物理稳定 */
  step(dt) {
    // 按住星球（捏压蓄力）时暂停公转，球面不会在指针下转走
    if (!this.orbitPaused && !this.pointer.squeeze) {
      this.world.rotation.y += dt * ((Math.PI * 2) / ORBIT_PERIOD);
    }
    this.simTime += dt;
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
  }
}
