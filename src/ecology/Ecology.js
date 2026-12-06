import * as THREE from 'three';
import {
  ECO_FLIGHT,
  ECO_PER_REPAIR,
  ECO_TICK,
  ECO_DAMAGE_TOL,
  ECO_TREE_FLAT,
  ECO_TREE_INTEGRITY,
  FARM_SIZE,
  HOUSE_HEIGHT,
  PLANET_RADIUS,
  RIVER,
  SLOW_FACTOR,
  TREE_HEIGHT,
  VOLCANO,
  WORLD_SCALE,
} from '../core/config.js';
import { EJECTA } from '../fx/ejectaMath.js';
import { ANIMAL_KINDS, createAnimal } from './Animals.js';
import { SpawnFx } from './SpawnFx.js';

const UP = new THREE.Vector3(0, 1, 0);
const _up = new THREE.Vector3();
const _n = new THREE.Vector3();
const _t = new THREE.Vector3();
const _side = new THREE.Vector3();
const _q = new THREE.Quaternion();
// 家畜行走用的临时量（都是复用对象，避免每帧给几十只动物各分配一次）
const _ax = new THREE.Vector3();
const _want = new THREE.Vector3();
const _xAxis = new THREE.Vector3();
const _m4 = new THREE.Matrix4();
/** 四条腿的摆动相位：前左与后右同相、前右与后左同相（对角步态） */
const LEG_PHASE = [0, Math.PI, Math.PI, 0];

/** 美术尺寸基准：放大前的建模尺寸 × WORLD_SCALE，与星球半径同比例 */
const S = WORLD_SCALE;

/**
 * 树的定尺基准：总高 = 小人高 × 1.5（config.TREE_HEIGHT），各部件按总高比例切分。
 * 之前用的是绝对建模尺寸（0.07S 高 ≈ 0.21），比小人还矮，看起来像灌木。
 */
const TREE_H = TREE_HEIGHT; // 0.396（= 小人 0.264 × 1.5）
const TREE_LIFT = 0.004 * S; // 种下时抬离地表一点点，避免树干底边与地面 z-fighting
const TREE_BODY_H = TREE_H - TREE_LIFT; // 树干+树冠本身的高度：抬离后离地总高仍等于 TREE_H
const TREE_TRUNK_H = 0.46 * TREE_BODY_H;
const TREE_TRUNK_TOP_R = 0.042 * TREE_BODY_H;
const TREE_TRUNK_BOT_R = 0.058 * TREE_BODY_H;
const TREE_CANOPY_H = 0.7 * TREE_BODY_H;
const TREE_CANOPY_R = 0.3 * TREE_BODY_H;
const TREE_CANOPY_Y = 0.65 * TREE_BODY_H; // 树冠中心 → 顶端正好落在 1.0×TREE_BODY_H
const TREE_TRUNK_Y = 0.2 * TREE_BODY_H; // 树干中心 → 底部 -0.03H，略微埋进地表

/**
 * 屋子的定尺：总高 = 小人高 × 1.5（config.HOUSE_HEIGHT）。各部件按总高比例切分，
 * 沿用原来「墙体 0.55、屋顶 0.45」的比例，只把整体抬高到小人的 1.5 倍。
 */
const HOUSE_LIFT = 0.002 * S;
const HOUSE_H = HOUSE_HEIGHT - HOUSE_LIFT; // 抬离地表后，屋顶尖离地正好是 HOUSE_HEIGHT
const HOUSE_WALL_H = 0.55 * HOUSE_H;
const HOUSE_WALL_W = 0.66 * HOUSE_H;
const HOUSE_WALL_Y = HOUSE_WALL_H / 2; // 底边正好在 0
const HOUSE_ROOF_H = 0.45 * HOUSE_H;
const HOUSE_ROOF_R = 0.59 * HOUSE_H; // 方锥的外接半径 → 屋檐外挑，比墙宽一圈
const HOUSE_ROOF_Y = HOUSE_WALL_H + HOUSE_ROOF_H / 2; // 屋顶底边压住墙顶，尖顶落在 1.0H
const HOUSE_SEP = (HOUSE_WALL_W * 1.3) / PLANET_RADIUS; // rad：屋子之间不叠在一起

/**
 * 房屋户型：四种轮廓（尖顶 / 人字顶 / 圆顶 / 谷仓），都严格压在同一条总高 H 上，
 * 所以不管抽到哪种，都是「比小人高 1.5 倍」，不会突然冒出一间两层楼高的怪东西。
 */
const HOUSE_KINDS = ['peak', 'gable', 'dome', 'barn'];

/** 后建的房子有 50% 落在已有房子旁边，慢慢长成村落 */
const HOUSE_NEAR_CHANCE = 0.5;
const HOUSE_NEAR_MIN = 0.1; // rad：邻居最小角距（0.1×4.05 ≈ 0.41，约 1.6 个屋宽）
const HOUSE_NEAR_MAX = 0.17; // rad：最远角距，超了就不算“旁边”了

/**
 * 田的定尺：地块边长 = FARM_SIZE（原始 0.15 ×4 = 0.6）。
 * 地块放大后不能只是把原来的 3×3 小方块等比放大（会变成 9 个大土块），
 * 改成 4×4 的秧苗阵列铺满整块地。
 */
const FARM_W = FARM_SIZE;
const FARM_THICK = 0.008 * S; // 地块厚度：4 倍大之后不能是薄纸，也不能变成厚墩
const FARM_LIFT = 0.002 * S; // 底边略埋进地表，弯曲地表的边角不会翘空
const FARM_ROWS = 5; // 每边 5 株 → 5×5 秧苗铺满整块地
const FARM_STEP = (FARM_W * 0.9) / FARM_ROWS; // 秧苗间距
const FARM_CROP = FARM_W * 0.125; // 单株秧苗边宽（田放大后秧苗不能跟着等比放大成大土块）
const FARM_CROP_H = FARM_W * 0.085;
const FARM_SEP = FARM_W / PLANET_RADIUS; // rad：两块田不会互相压住

// 生态值门槛（每次回填 +1.4）：原先 12/25/35/55 要等小人回填九~四十趟，
// 树早长到一百多棵了其他东西才冒出来；整体下调约 1/3，让村子跟植被同步长起来。
const FARM_FROM = 8;
const HOUSE_FROM = 16;
const RIVER_FROM = 24; // 第一条河
const RIVER_TWO_FROM = 38; // 第二条河：两条河都出现后才会隆起火山
const MAX_FARMS = 6;
const MAX_HOUSES = 3;
const MAX_TREES = 120;
const MAX_RIVERS = 2;

/**
 * 家畜：每块田建好后在田边随机放几只（猪 / 牛 / 羊 / 狗 / 鸡 混着来）。
 * 活动圈以田为中心、半径约一块田宽，所以牲口就在自家地里转悠，
 * 不会跑到地图另一头去。数量上限压住，别让 6 块田繁殖出上百只。
 */
const FARM_ANIMAL_CHANCE = 0.88; // 每块田出现家畜的概率（偶尔留一块空田）
const FARM_ANIMALS_MIN = 2;
const FARM_ANIMALS_MAX = 5;
const MAX_ANIMALS = 24;
const ANIMAL_HOME = (FARM_W * 1.15) / PLANET_RADIUS; // rad：活动半径 ≈ 一块田宽多一点（牲口绕着田边吃草）
const ANIMAL_LIFT = 0.003 * S; // 贴地抬一点点，蹄子不会插进地表
const ANIMAL_SEP = 0.075; // rad：牲口之间的最小角距（≈0.30 世界单位，比一头牛的身长略大，不会互相插进去）
// 完整度达标的星球每 ECO_TICK 秒长一棵树（ECO_TICK = 5s）
const TREE_INTERVAL = ECO_TICK;

const TREE_MIN_SEP = 0.08; // rad：树与树的最小角距；最大树冠直径 0.32 ≈ 0.079 rad 弧长，避免树冠互插
const TREE_TRY = 40; // 找一块平地的最大尝试次数
const INTEGRITY_EVERY = 0.3; // 秒：完整度采样间隔（heightAt 很便宜，但不必逐帧）
const SAMPLES = 192; // 完整度采样点数

/** 斐波那契球：均匀撒在球面上的采样方向，用于统计“完好地表占比” */
const SAMPLE_DIRS = (() => {
  const out = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < SAMPLES; i++) {
    const y = 1 - ((i + 0.5) * 2) / SAMPLES;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const phi = i * golden;
    out.push(new THREE.Vector3(Math.cos(phi) * r, y, Math.sin(phi) * r));
  }
  return out;
})();


/**
 * 生态演替：
 * - 星球完整度（完好地表占比，原始星球 = 100%）> 80% 时，在平整地面上自然长树；
 *   挖坑会暂停、回填后继续；树所在的地皮被挖穿 / 埋掉时树一起消失
 * - 生态值（每次回填 +ECO_PER_REPAIR）驱动农田 / 小屋 / 河流
 * - 爆炸会把坑缘附近的树 / 田 / 小屋连根掀飞（小屋当场裂成墙 + 屋顶两块），
 *   飞出去的东西和碎石共用一套引力，在轨道上飘着；飘到碎块带上就会被撞成粉末消失
 */
export class Ecology {
  constructor(bus, planet = null, craters = null) {
    this.bus = bus;
    this.planet = planet;
    this.craters = craters;
    this.group = new THREE.Group();
    // 物件出现特效（光圈 + 柔光池）：跟落成缩放同步，按物件尺寸 / 颜色区分
    this.spawnFx = new SpawnFx(this.group);
    this.value = 0;
    this.integrity = 1;
    this.trees = [];
    this.farms = [];
    this.houses = [];
    this.animals = [];
    this.rivers = [];
    this.river = null; // 第一条河（旧代码 / 测试里的单河引用，保留）
    this.volcano = null;
    this.volcanoSmoke = 0;
    this.volcanoErupt = 0;
    this.tasks = [];
    this.acc = 0;
    this.time = 0;
    this.treeTimer = 0;
    this.sampleTimer = 0;
    // 被炸飞、正在天上飘的物件（树 / 田 / 小屋的墙、屋顶）：
    // { obj, pos, vel, spin, radius, age, grace, kind, owned }
    this.flying = [];
    /** 飞行碎块来源（main.js 注入 Ejecta）：有它才会被“陨石”撞碎 */
    this.debris = null;
    this.dustCount = 0;
    this.dustCause = { debris: 0, ground: 0, ttl: 0 };
    // 与 Ejecta 同一套标定：引力按半径 / 慢放换算，物件和碎石在同一片天空里飞
    this.gravity = (EJECTA.gravity * PLANET_RADIUS) / (SLOW_FACTOR * SLOW_FACTOR);
    this.flightDrag = ECO_FLIGHT.drag / SLOW_FACTOR;
    // 星球刚生成时的高度场作为完整度基准（必须在被挖之前采，构造时最稳）
    this.baseHeights = this.snapshotBase();

    // 树按「小人高 × 1.5」定尺（见 TREE_H）：树干 0.46H、树冠 0.70H，树冠底部 0.30H 起，
    // 树干露出一截才有树的轮廓，而不是一根粗柱子顶着一坨。
    this.coneGeo = new THREE.ConeGeometry(TREE_CANOPY_R, TREE_CANOPY_H, 7);
    this.trunkGeo = new THREE.CylinderGeometry(TREE_TRUNK_TOP_R, TREE_TRUNK_BOT_R, TREE_TRUNK_H, 6);
    // 星球地表本身是浅绿（#5fa866 一类），树冠必须用更深的绿才看得出轮廓
    this.leafMat = new THREE.MeshStandardMaterial({
      color: '#22532e',
      emissive: '#0a1f10',
      emissiveIntensity: 0.22,
      roughness: 0.75,
      flatShading: true,
    });
    this.trunkMat = new THREE.MeshStandardMaterial({ color: '#4e3620', roughness: 0.95 });

    this.soilMat = new THREE.MeshStandardMaterial({ color: '#8a5a3b', roughness: 1 });
    this.cropMat = new THREE.MeshStandardMaterial({ color: '#86b04c', roughness: 0.85, flatShading: true });
    // 房屋配色：同一套户型换墙色 / 屋顶色，村子才不会像复制粘贴出来的
    this.wallMats = ['#eadcc4', '#e4d3ae', '#d3dfe4', '#e6cfc6', '#dfd8c0'].map(
      (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.8 }),
    );
    this.roofMats = ['#c26a4a', '#a9553c', '#b3803f', '#8d5a4c', '#9c6145'].map(
      (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.85, flatShading: true }),
    );
    this.wallMat = this.wallMats[0];
    this.roofMat = this.roofMats[0];
    this.waterMat = new THREE.MeshPhysicalMaterial({
      color: '#4ea8de',
      roughness: 0.12,
      metalness: 0,
      clearcoat: 1,
      transparent: true,
      opacity: 0.82,
      side: THREE.DoubleSide,
    });
    // 火山：焦黑山体 + 更暗的火山口内壁 + 自发光的熔岩（不需要额外光源也会亮）
    this.rockMat = new THREE.MeshStandardMaterial({
      color: '#5b463a',
      emissive: '#2a0d06',
      emissiveIntensity: 0.45,
      roughness: 1,
      flatShading: true,
    });
    this.craterMat = new THREE.MeshStandardMaterial({
      color: '#3a2119',
      emissive: '#7a1f05',
      emissiveIntensity: 0.35,
      roughness: 1,
      flatShading: true,
      side: THREE.DoubleSide,
    });
    this.lavaMat = new THREE.MeshStandardMaterial({
      color: '#ff7a2a',
      emissive: '#ff3d00',
      emissiveIntensity: 1.5,
      roughness: 0.55,
      side: THREE.DoubleSide,
    });

    bus.on('repair', () => {
      this.value = Math.min(100, this.value + ECO_PER_REPAIR);
      this.grow();
      this.emitEco();
    });

    // 同一次 cast：SkillSystem 先 deform，再广播 impact。
    // 这里按本次坑缘角半径把附近的树 / 田 / 小屋掀飞（与特效、碎石同源）。
    bus.on('impact', (e) => this.onImpact(e));
  }

  update(dt) {
    this.time += dt;
    this.spawnFx.update(dt);

    for (const t of this.trees) this.pose(t);
    for (const m of this.farms) this.pose(m);
    for (const m of this.houses) this.pose(m);
    for (const a of this.animals) this.pose(a);
    this.updateAnimals(dt);
    this.updateFlight(dt);

    // 完整度：原始星球 = 1.0。挖坑 / 捏塌拉低，小人回填后回升。
    this.sampleTimer += dt;
    if (this.sampleTimer >= INTEGRITY_EVERY) {
      this.sampleTimer = 0;
      const prevIntegrity = this.integrity;
      this.integrity = this.measureIntegrity();
      this.pruneBuriedTrees();
      // 完整度是玩家最直接的反馈（挖一铲就该掉）：变化够明显就立刻推给 HUD，
      // 不用等 5 秒一次的生态节拍；0.5% 的下限过滤掉采样抖动
      if (Math.abs(this.integrity - prevIntegrity) >= 0.005) this.emitEco();
    }

    // 完整度 > 80%：在平整地面上每 ECO_TICK 秒长一棵树；低于门槛就暂停并清空计时
    if (this.integrity >= ECO_TREE_INTEGRITY && this.trees.length < MAX_TREES) {
      this.treeTimer += dt;
      if (this.treeTimer >= TREE_INTERVAL) {
        this.treeTimer -= TREE_INTERVAL;
        this.addTree();
        this.emitEco();
      }
    } else {
      this.treeTimer = 0;
    }

    // 河水渐显：从源头往下漫开（用材质透明度而不是缩放，缩放会把整条河往球心拽）。
    // 水面再叠一点极轻的呼吸，远看像水在慢慢流。
    for (const r of this.rivers) {
      const k = Math.min(1, (this.time - (r.userData.born || 0)) / 1.8);
      const mat = r.userData.mat;
      if (mat) {
        const breathe = 0.035 * Math.sin(this.time * 1.5 + (r.userData.phase || 0));
        mat.opacity = 0.22 + 0.6 * k + breathe;
      }
    }

    this.updateVolcano(dt);

    this.acc += dt;
    if (this.acc >= ECO_TICK) {
      this.acc = 0;
      this.grow();
      this.emitEco();
    }
  }

  /**
   * 完好地表占比：以“刚生成时的地表”为基准，只看相对形变。
   * 星球本身带 ±0.05 的程序化起伏，直接和完美球面比会把 17% 的自然地形误判成破坏。
   */
  measureIntegrity() {
    const p = this.planet;
    if (!p || typeof p.heightAt !== 'function') return 1;
    if (!this.baseHeights) this.baseHeights = this.snapshotBase();
    if (!this.baseHeights) return 1;
    let intact = 0;
    for (let i = 0; i < SAMPLE_DIRS.length; i++) {
      if (p.heightAt(SAMPLE_DIRS[i]) - this.baseHeights[i] > -ECO_DAMAGE_TOL) intact++;
    }
    const areaRatio = intact / SAMPLE_DIRS.length;

    // 点状深坑补检：boom 默认笔刷 0.001 → 坑口半径只有 ~0.005rad，
    // 192 个均匀采样点会全部落在坑外（实测坑心 −0.76、192 点差值全 0），
    // 只看采样点会让爆炸的挖掘与回填在完整度上完全隐身。
    // 直接扫高度场找最深缺口，折算成惩罚；2R 是「一击打穿半颗星」的量级。
    let deepest = 0;
    const h = p.heights;
    const b = p.baseHeights;
    if (h && b) {
      for (let i = 0; i < h.length; i++) {
        const d = b[i] - h[i];
        if (d > deepest) deepest = d;
      }
    }
    const depthRatio = 1 - Math.min(0.25, deepest / (2 * PLANET_RADIUS));
    return Math.min(areaRatio, depthRatio);
  }

  /** 采样一遍原始高度场；星球还没就绪时返回 null，下次再采 */
  snapshotBase() {
    const p = this.planet;
    if (!p || typeof p.heightAt !== 'function') return null;
    const base = SAMPLE_DIRS.map((d) => p.heightAt(d));
    return base.every((h) => Number.isFinite(h)) ? base : null;
  }

  emitEco() {
    this.bus.emit('eco', { value: this.value, integrity: this.integrity });
  }

  /**
   * 按生态值滚动生成建造任务。
   * 完整度不达标 = 生态整体停摆：树不长了，田 / 屋 / 河 / 火山也一律不排新单。
   * 未认领的单子直接撤回（等恢复后会按当前生态值重排）；已被小人接走的不撤，
   * 免得它走到一半发现单子没了、任务引用对不上。小人回填照常进行——不然永远回不到 80%。
   */
  grow() {
    if (this.integrity < ECO_TREE_INTEGRITY) {
      this.tasks = this.tasks.filter((t) => t.claimed);
      return;
    }

    if (this.value >= FARM_FROM) {
      const target = Math.min(MAX_FARMS, Math.floor((this.value - FARM_FROM) / 7) + 1);
      while (this.farms.length + this.countTasks('farm') < target) this.queueTask('farm');
    }

    if (this.value >= HOUSE_FROM) {
      const target = Math.min(MAX_HOUSES, Math.floor((this.value - HOUSE_FROM) / 16) + 1);
      while (this.houses.length + this.countTasks('house') < target) this.queueTask('house');
    }

    // 第一条河 24 / 第二条河 38；两条都有了（生态值 42）才在远处隆起火山
    const riverTarget =
      this.value >= RIVER_TWO_FROM ? MAX_RIVERS : this.value >= RIVER_FROM ? 1 : 0;
    while (this.rivers.length + this.countTasks('river') < riverTarget) this.queueTask('river');

    if (
      this.value >= VOLCANO.from &&
      this.rivers.length >= MAX_RIVERS &&
      !this.volcano &&
      !this.countTasks('volcano')
    ) {
      this.queueTask('volcano');
    }
  }

  countTasks(kind) {
    return this.tasks.reduce((n, t) => (t.kind === kind ? n + 1 : n), 0);
  }

  /** 派一个建造任务给小人 */
  queueTask(kind) {
    // 田 / 屋比树大得多，落点要按自身尺寸留间距，否则会盖在别的田或树上
    const sep =
      kind === 'farm' ? FARM_SEP
        : kind === 'house' ? HOUSE_SEP
          : kind === 'volcano' ? VOLCANO.clear
            : TREE_MIN_SEP;
    let dir = null;
    if (kind === 'house') dir = this.pickHouseDir();
    else if (kind === 'volcano') dir = this.pickVolcanoDir() || this.pickFlatDir(VOLCANO.clear);
    if (!dir) dir = this.pickFlatDir(sep);
    this.tasks.push({ kind, dir: dir || randomDir(), claimed: false });
  }

  /** 小人就近接单，没有则返回 null */
  takeTask(fromDir, maxAngle = 1.4) {
    let best = null;
    let bestAngle = maxAngle;
    for (const t of this.tasks) {
      if (t.claimed) continue;
      const a = fromDir.angleTo(t.dir);
      if (a < bestAngle) {
        bestAngle = a;
        best = t;
      }
    }
    if (best) best.claimed = true;
    return best;
  }

  /** 小人走到位置后落成 */
  complete(task) {
    const idx = this.tasks.indexOf(task);
    if (idx >= 0) this.tasks.splice(idx, 1);

    if (task.kind === 'farm') {
      const farm = this.createFarm();
      this.attach(farm, task.dir, FARM_LIFT);
      this._spawnFx(farm, task.dir, FARM_SIZE * 0.6, 0xd4b06a);
      this.farms.push(farm);
      // 田一落成，田边就有了牲口（有概率空着）
      this.populateFarm(task.dir);
    } else if (task.kind === 'house') {
      const house = this.createHouse();
      this.attach(house, task.dir, HOUSE_LIFT);
      this._spawnFx(house, task.dir, HOUSE_HEIGHT * 0.8, 0xe8a878);
      this.houses.push(house);
    } else if (task.kind === 'river') {
      this.createRiver();
    } else if (task.kind === 'volcano') {
      this.createVolcano();
    }

    this.bus.emit('build', {
      kind: task.kind,
      // 第几条河（1 / 2）：HUD 提示要能说清“又涌出一条”
      index: task.kind === 'river' ? this.rivers.length : 0,
    });
  }

  /** 种一棵树；传 dir 可指定落点（测试 / 脚本用），不传就自己找一块平地 */
  addTree(dir = null) {
    const spot = dir || this.pickFlatDir();
    if (!spot) return false;

    const tree = new THREE.Group();
    const trunk = new THREE.Mesh(this.trunkGeo, this.trunkMat);
    trunk.position.y = TREE_TRUNK_Y;
    const leaves = new THREE.Mesh(this.coneGeo, this.leafMat);
    leaves.position.y = TREE_CANOPY_Y;
    tree.add(trunk, leaves);

    // lift 用 TREE_LIFT：抬离后树顶正好在 TREE_H（= 小人 ×1.5）高度上
    this.attach(tree, spot, TREE_LIFT);
    tree.userData.baseH = this.planet && typeof this.planet.heightAt === 'function'
      ? this.planet.heightAt(spot)
      : 0;
    // 高矮不一致：0.72~1.32 倍（小人高度的 1.1~2.0 倍），成片看才有疏密层次；
    // 树冠再单独做 0.88~1.18 的粗细抖动，只缩放 x/z，锥底仍然贴着树干顶部
    tree.userData.targetScale = 0.72 + Math.random() * 0.6;
    const crown = 0.88 + Math.random() * 0.3;
    leaves.scale.set(crown, 1, crown);
    tree.userData.born = this.time;
    this._spawnFx(tree, spot, TREE_HEIGHT * tree.userData.targetScale * 0.45, 0x7fd08a);

    this.trees.push(tree);
    this.bus.emit('build', { kind: 'tree' });
    return true;
  }

  /* ---------------- 家畜（田建好之后才出现） ---------------- */

  /**
   * 田建好后在田边放一群家畜：随机 2~5 只、五种混着来（猪牛羊狗鸡）。
   * 有一成多的田不放牲口，看起来才像是「各家的田不一样」。
   */
  populateFarm(farmDir) {
    if (!farmDir) return 0;
    if (this.animals.length >= MAX_ANIMALS) return 0;
    if (Math.random() > FARM_ANIMAL_CHANCE) return 0;

    const want =
      FARM_ANIMALS_MIN + ((Math.random() * (FARM_ANIMALS_MAX - FARM_ANIMALS_MIN + 1)) | 0);
    const n = Math.min(want, MAX_ANIMALS - this.animals.length);
    let added = 0;
    for (let i = 0; i < n; i++) {
      const kind = ANIMAL_KINDS[(Math.random() * ANIMAL_KINDS.length) | 0];
      if (this.addAnimal(kind, farmDir)) added++;
    }
    if (added) this.bus.emit('animals', { count: added, dir: farmDir.clone() });
    return added;
  }

  /** 放一只动物；homeDir 是它认的「家」（一般是那块田的中心），不传就随机找块地方 */
  addAnimal(kind, homeDir = null) {
    const home = homeDir ? homeDir.clone().normalize() : randomDir();
    // 落在田块外沿一圈（0.55~0.95 倍活动半径）：不踩在秧苗上，也不会跑出自家地界
    const spot = offsetDir(home, ANIMAL_HOME * (0.55 + Math.random() * 0.4), Math.random() * Math.PI * 2);
    const animal = createAnimal(kind);
    this.attach(animal, spot, ANIMAL_LIFT);
    this._spawnFx(animal, spot, 0.13, 0xd8c8a0);

    const u = animal.userData;
    u.homeDir = home;
    u.goal = this._animalGoal(animal);
    u.think = 0;
    u.pause = Math.random() * 1.2;
    // 初始朝向 = 目标方向在切平面上的投影，出生瞬间不会背对着要走的方向
    const n = this._surfaceNormal(spot);
    u.heading = u.goal.clone().addScaledVector(n, -u.goal.dot(n));
    if (u.heading.lengthSq() < 1e-10) u.heading.copy(spot).cross(n);
    u.heading.normalize();
    this._orientAnimal(animal, spot, n);

    this.animals.push(animal);
    return animal;
  }

  /** 活动圈内随机挑一个目标点 */
  _animalGoal(animal) {
    const home = animal.userData.homeDir || animal.userData.dir;
    const k = ANIMAL_HOME * (0.15 + Math.random() * 0.85);
    return offsetDir(home, k, Math.random() * Math.PI * 2);
  }

  /**
   * 家畜每帧：走走停停、换目标、互相让开、贴地、朝行进方向转。
   * 只动「方向 + 四元数 + 腿的摆角」，几何体是共享的，几十只也不费。
   */
  updateAnimals(dt) {
    const list = this.animals;
    if (!list.length) return;
    const p = this.planet;
    const hasNormal = !!(p && typeof p.surfaceNormal === 'function');
    const moved = [];

    // 第一遍：决定往哪走、走到哪（只改 userData.dir）
    for (const a of list) {
      const u = a.userData;
      if (u.flying) continue; // 已经被掀上天，交给 updateFlight
      const dir = u.dir;

      // 走到目标附近、或者卡住 8 秒以上，就重新挑一个目标
      u.think = (u.think || 0) + dt;
      const remain = dir.angleTo(u.goal);
      if (remain < 0.004 || u.think > 8) {
        u.goal = this._animalGoal(a);
        u.think = 0;
        // 三成概率站着吃会儿草 —— 一直走个不停太机械
        u.pause = Math.random() < 0.35 ? 0.8 + Math.random() * 2.2 : 0;
      }

      u.moving = false;
      if (u.pause > 0) {
        u.pause -= dt;
      } else if (remain > 1e-4) {
        _ax.crossVectors(dir, u.goal);
        if (_ax.lengthSq() > 1e-12) {
          _ax.normalize();
          // 角步长 = 线速度 / 半径，保证不同朝向走起来一样快
          const step = Math.min((u.speed * dt) / Math.max(this.radiusAt(dir), 1e-3), remain);
          dir.applyAxisAngle(_ax, step).normalize();
          u.moving = true;
        }
      }
      moved.push(a);
    }

    // 第二遍：互相挤开（牲口不会几只叠成一个「多腿怪物」）
    this._separateAnimals(moved);

    // 第三遍：贴地 + 转向 + 迈腿
    for (const a of moved) {
      const u = a.userData;
      const dir = u.dir;
      const moving = u.moving;

      const rr = this.radiusAt(dir) + ANIMAL_LIFT;
      a.position.copy(dir).multiplyScalar(rr);
      if (hasNormal) p.surfaceNormal(dir, _n);
      else _n.copy(dir);

      // 朝向 = 目标方向投影到切平面；用 lerp 平滑转向，换目标时不会瞬间打转
      _want.copy(u.goal).addScaledVector(_n, -u.goal.dot(_n));
      if (_want.lengthSq() < 1e-10) _want.crossVectors(_n, dir);
      _want.normalize();
      u.heading.lerp(_want, Math.min(1, dt * 4));
      u.heading.addScaledVector(_n, -u.heading.dot(_n));
      if (u.heading.lengthSq() < 1e-10) u.heading.copy(_want);
      else u.heading.normalize();
      this._orientAnimal(a, dir, _n);

      // 步态：对角腿交替；停下时腿基本不动，身子轻轻起伏
      u.phase += (moving ? u.gait : u.gait * 0.15) * dt;
      const amp = moving ? 0.6 : 0.05;
      const legs = u.legs;
      if (legs) {
        for (let i = 0; i < legs.length; i++) {
          legs[i].rotation.x = Math.sin(u.phase + LEG_PHASE[i % LEG_PHASE.length]) * amp;
        }
      }
      if (u.body) {
        u.body.position.y = u.baseY + (moving ? Math.abs(Math.sin(u.phase)) * 0.004 : 0);
      }
    }
  }

  /**
   * 两两挤开：距离小于 ANIMAL_SEP 就沿连线各推一半（每帧最多推 0.006 rad）。
   * 数量上限 24，两两比较最多 276 次，代价可以忽略。
   */
  _separateAnimals(list) {
    for (let i = 0; i < list.length; i += 1) {
      const a = list[i];
      const da = a.userData.dir;
      for (let j = i + 1; j < list.length; j += 1) {
        const b = list[j];
        const db = b.userData.dir;
        const gap = da.angleTo(db);
        if (gap >= ANIMAL_SEP) continue;
        _ax.crossVectors(da, db);
        if (_ax.lengthSq() < 1e-12) continue; // 完全重合：留给下一帧的随机目标去分开
        _ax.normalize();
        const push = Math.min(ANIMAL_SEP - gap, 0.006) * 0.5;
        da.applyAxisAngle(_ax, -push).normalize();
        db.applyAxisAngle(_ax, push).normalize();
      }
    }
  }

  /** 用「上 = 地表法线、前 = heading」搭一组基，把动物摆正 */
  _orientAnimal(animal, dir, normal) {
    _xAxis.crossVectors(normal, animal.userData.heading).normalize();
    _m4.makeBasis(_xAxis, normal, animal.userData.heading);
    animal.quaternion.setFromRotationMatrix(_m4);
  }

  _surfaceNormal(dir) {
    const p = this.planet;
    if (p && typeof p.surfaceNormal === 'function') return p.surfaceNormal(dir, new THREE.Vector3());
    return dir.clone();
  }

  /**
   * 房屋落点：50% 概率贴着已有房子长（村子会连成片），其余随机找空地。
   * 贴邻居时按 HOUSE_NEAR_MIN~MAX 的角距撒点，再走一遍「平地 + 间距」检查，
   * 所以既成村又不会两间屋子压在一起。
   */
  pickHouseDir() {
    if (!this.houses.length || Math.random() >= HOUSE_NEAR_CHANCE) return null;
    for (let i = 0; i < TREE_TRY; i++) {
      const base = this.houses[(Math.random() * this.houses.length) | 0].userData.dir;
      if (!base) continue;
      const k = HOUSE_NEAR_MIN + Math.random() * (HOUSE_NEAR_MAX - HOUSE_NEAR_MIN);
      const dir = offsetDir(base, k, Math.random() * Math.PI * 2);
      if (!this.isFlat(dir)) continue;
      if (!this.isSeparated(dir, HOUSE_SEP)) continue;
      return dir;
    }
    return null;
  }

  /** 随机找一块又平又空的落脚点；找不到这轮就先不长 */
  pickFlatDir(minSep = TREE_MIN_SEP) {
    for (let i = 0; i < TREE_TRY; i++) {
      const dir = randomDir();
      if (!this.isFlat(dir)) continue;
      if (!this.isSeparated(dir, minSep)) continue;
      return dir;
    }
    return null;
  }

  /** 平整 = 地表高度贴近基准球面，且法线基本沿径向（避开坑壁 / 陡坡） */
  isFlat(dir) {
    const p = this.planet;
    if (!p || typeof p.heightAt !== 'function') return true;
    if (Math.abs(p.heightAt(dir)) > ECO_TREE_FLAT) return false;
    if (typeof p.surfaceNormal === 'function') {
      const n = p.surfaceNormal(dir, _up);
      if (n.dot(dir) < 0.985) return false;
    }
    return true;
  }

  /**
   * 与已有物件（树 / 田 / 屋）以及排队中的任务保持间距。
   * 田和屋的尺寸是树的好几倍，各自用自己那档最小角距，避免新房压着旧田。
   */
  isSeparated(dir, minSep = TREE_MIN_SEP) {
    const clear = (list, sep) => {
      for (const obj of list) {
        const od = obj.userData && obj.userData.dir;
        if (od && od.angleTo(dir) < sep) return false;
      }
      return true;
    };
    if (!clear(this.trees, minSep)) return false;
    if (!clear(this.farms, Math.max(minSep, FARM_SEP))) return false;
    if (!clear(this.houses, Math.max(minSep, HOUSE_SEP))) return false;
    // 河道上不种树、不盖房：河是修好之后才出现的，这里要反过来避让已有的河
    if (this.rivers.length && this.riverHitAt(dir, RIVER.clear)) return false;
    for (const t of this.tasks) {
      if (t.dir && t.dir.angleTo(dir) < Math.max(minSep, FARM_SEP)) return false;
    }
    return true;
  }

  /** 地皮被挖穿 / 被土堆埋掉时，树跟着消失（同样按相对初始地形的形变量判断） */
  pruneBuriedTrees() {
    const p = this.planet;
    if (!p || typeof p.heightAt !== 'function') return;
    const limit = ECO_TREE_FLAT * 2;
    for (let i = this.trees.length - 1; i >= 0; i--) {
      const tree = this.trees[i];
      const dir = tree.userData.dir;
      if (!dir) continue;
      const d = p.heightAt(dir) - (tree.userData.baseH || 0);
      if (d > -limit && d < limit) continue;
      this.group.remove(tree);
      this.trees.splice(i, 1);
    }
  }

  /* ---------------- 被炸飞 / 飘着被撞碎 ---------------- */

  /**
   * 爆炸：把本次坑缘角半径覆盖到的树 / 田 / 小屋全部掀飞。
   * hitAngle 来自 SkillSystem（与碎石、特效同一次 cast），所以「土炸飞的范围」
   * 和「生态物件被炸飞的范围」永远是同一个坑。
   */
  onImpact({ dir, hitAngle } = {}) {
    if (!dir) return;
    const center = _n.copy(dir).normalize();
    const rim = Math.min(
      ECO_FLIGHT.maxRim,
      Math.max(ECO_FLIGHT.minRim, (Number.isFinite(hitAngle) ? hitAngle : 0) * ECO_FLIGHT.rimFrac),
    );

    let launched = 0;
    for (let i = this.trees.length - 1; i >= 0; i--) {
      const t = this.trees[i];
      if (!t.userData.dir || t.userData.dir.angleTo(center) > rim) continue;
      this.trees.splice(i, 1);
      this.launchProp(t, t.position.clone(), t.userData.dir, center, {
        kind: 'tree',
        // 碰撞半径按树高取（树高 0.396 = 小人 ×1.5，树冠半径约 0.115）
        radius: TREE_H * 0.4,
        owned: false,
      });
      launched += 1;
    }

    for (let i = this.farms.length - 1; i >= 0; i--) {
      const f = this.farms[i];
      if (!f.userData.dir || f.userData.dir.angleTo(center) > rim) continue;
      this.farms.splice(i, 1);
      this.launchProp(f, f.position.clone(), f.userData.dir, center, {
        kind: 'farm',
        // 地块边长 0.6，碰撞半径按边长的三分之一取
        radius: FARM_W * 0.35,
        owned: true,
      });
      launched += 1;
    }

    for (let i = this.houses.length - 1; i >= 0; i--) {
      const h = this.houses[i];
      if (!h.userData.dir || h.userData.dir.angleTo(center) > rim) continue;
      this.houses.splice(i, 1);
      launched += this.launchHouse(h, center);
    }

    // 牲口在坑缘范围内的一起掀上天（活着的时候被炸飞，落地/超时就成粉）
    for (let i = this.animals.length - 1; i >= 0; i--) {
      const a = this.animals[i];
      if (!a.userData.dir || a.userData.dir.angleTo(center) > rim) continue;
      this.animals.splice(i, 1);
      this.launchProp(a, a.position.clone(), a.userData.dir, center, {
        kind: 'animal',
        radius: a.userData.radius || 0.1 * S,
        // 几何体是五种原型共享的，绝不能跟着成粉一起 dispose
        owned: false,
      });
      launched += 1;
    }

    if (launched) this.bus.emit('ecoFlight', { count: launched, dir: center.clone() });

    // 炸到河里：从最近的水面点掀一团水起来（水珠会受重力落回河里）
    const wet = this.rivers.length
      ? this.riverHitAt(center, RIVER.splashClear + rim * 0.3)
      : null;
    if (wet) {
      const r = this.radiusAt(wet.dir) + RIVER.lift;
      this.bus.emit('ecoWater', {
        pos: [wet.dir.x * r, wet.dir.y * r, wet.dir.z * r],
        up: [wet.dir.x, wet.dir.y, wet.dir.z],
        scale: 0.7 + rim * 1.7,
      });
    }
  }

  /**
   * 小屋被掀飞：墙体和屋顶是两个独立网格，直接拆成两块各自飞出。
   * 屋顶额外多一份上抛速度 + 两块互相分开的速度，所以看着就是「当场裂开再散开」。
   */
  launchHouse(house, center) {
    const dir = house.userData.dir;
    const base = house.position.clone();
    const quat = house.quaternion.clone();
    const pieces = [];

    for (const child of [...house.children]) {
      if (!child.isMesh) continue;
      // 子网格的本地偏移转到世界姿势 → 裂开后的每一块都从原来的位置起飞
      const offset = child.position.clone().applyQuaternion(quat);
      const piece = new THREE.Group();
      const mesh = new THREE.Mesh(child.geometry, child.material);
      mesh.rotation.copy(child.rotation);
      piece.add(mesh);
      piece.position.copy(base).add(offset);
      piece.quaternion.copy(quat);
      piece.userData.piece = child.userData.piece || 'wall';
      this.group.add(piece);
      pieces.push({ piece, offset });
    }
    this.group.remove(house);

    for (const { piece, offset } of pieces) {
      const up = offset.lengthSq() > 1e-8 ? offset.clone().normalize() : UP.clone();
      // 屋顶 / 烟囱这类挂在上面的部件飞得急，墙体沉一点
      const isRoof = piece.userData.piece !== 'wall';
      // 屋顶被掀得又高又急，墙体沉回一点；两块再朝相反方向分开 → 看着就是当场裂开
      const f = this.launchProp(piece, piece.position.clone(), dir, center, {
        kind: 'house',
        boost: isRoof ? ECO_FLIGHT.roofBoost : 0.82,
        // 碰撞半径跟着墙体 / 屋顶的实际尺寸走（屋子总高 0.396 = 小人 ×1.5）
        radius: isRoof ? HOUSE_ROOF_R * 0.6 : HOUSE_WALL_W * 0.6,
        owned: true,
      });
      // 切平面上的分开方向（各自随机，避免两块沿同一根轴直上直下）
      const lat = new THREE.Vector3(Math.random() * 2 - 1, 0, Math.random() * 2 - 1);
      if (lat.lengthSq() < 1e-6) lat.set(1, 0, 0);
      lat.normalize().applyQuaternion(quat);
      f.vel.addScaledVector(up, ECO_FLIGHT.pieceSpread * (isRoof ? 1 : -0.75));
      f.vel.addScaledVector(lat, ECO_FLIGHT.pieceSpread * (isRoof ? 1.0 : 0.6) * (0.7 + Math.random() * 0.6));
      f.vel.multiplyScalar(0.94 + Math.random() * 0.12);
      if (isRoof) f.rate *= 1.6;
    }
    return pieces.length;
  }

  /**
   * 把一个物件变成「天上的物件」：
   * 初速 = 径向外抛 + 沿球面远离炸点 + 切向速度（接近该高度的圆速度）
   * 之后只受引力和极小阻尼 → 椭圆轨道慢慢衰减，最终落回地表或超时成粉。
   */
  launchProp(obj, pos, dir, center, { kind = 'tree', boost = 1, radius = 0.12 * S, owned = false } = {}) {
    // 落成动画没走完就被掀飞：先给最终尺寸，否则会小小一坨飞出去
    const target = obj.userData.targetScale || 1;
    obj.scale.setScalar(target);
    obj.userData.flying = true;
    obj.position.copy(pos);

    const r = Math.max(pos.length(), 1e-6);
    // 该点的径向（物件贴在地表，几乎等于 dir，但已飘起来后位置更准）
    const n = _up.copy(pos).multiplyScalar(1 / Math.max(pos.length(), 1e-6));
    // 沿球面「远离炸点」的方向 = dir 去掉朝向炸点的分量
    const away = _t.copy(dir).addScaledVector(center, -dir.dot(center));
    if (away.lengthSq() < 1e-8) {
      away.copy(UP).cross(dir);
      if (away.lengthSq() < 1e-8) away.set(1, 0, 0).cross(dir);
    }
    away.normalize();
    // 绕行切向：与碎石同一个绕行方向（+Y 角动量），整片天空朝同一侧转
    const side = _side.copy(UP).cross(n);
    if (side.lengthSq() < 1e-8) side.set(1, 0, 0).cross(n);
    side.normalize();

    const vCirc = Math.sqrt(Math.max(0, this.gravity * r));
    // 每件东西速度略有快慢（±12%）：同一片地一起被掀起来时不会排成一条整齐的队
    const jitter = 0.88 + Math.random() * 0.24;
    const vel = n.clone().multiplyScalar(ECO_FLIGHT.up * boost * (0.85 + Math.random() * 0.3))
      .addScaledVector(away, ECO_FLIGHT.lateral * boost * (0.7 + Math.random() * 0.6))
      .addScaledVector(side, vCirc * ECO_FLIGHT.orbitK * jitter);

    const axis = new THREE.Vector3(
      Math.random() * 2 - 1,
      Math.random() * 2 - 1,
      Math.random() * 2 - 1,
    );
    if (axis.lengthSq() < 1e-8) axis.set(1, 0, 0);
    axis.normalize();
    const rate = ECO_FLIGHT.spinMin + Math.random() * (ECO_FLIGHT.spinMax - ECO_FLIGHT.spinMin);

    const state = {
      obj,
      pos: pos.clone(),
      vel,
      axis,
      rate: rate * (0.7 + Math.random() * 0.6),
      radius,
      kind,
      owned,
      // 并入碎块带的轨道高度（R）与稳定飘行时长：每件略有差别，天上不会整齐排列
      lane: ECO_FLIGHT.laneMin + Math.random() * (ECO_FLIGHT.laneMax - ECO_FLIGHT.laneMin),
      hold: ECO_FLIGHT.holdMin + Math.random() * (ECO_FLIGHT.holdMax - ECO_FLIGHT.holdMin),
      age: 0,
      grace: ECO_FLIGHT.grace,
    };
    this.flying.push(state);
    return state;
  }

  updateFlight(dt) {
    if (!this.flying.length) return;
    const g = this.gravity;
    const settle = ECO_FLIGHT.settle;

    for (let i = this.flying.length - 1; i >= 0; i--) {
      const f = this.flying[i];
      f.age += dt;

      const r = Math.max(f.pos.length(), 1e-6);
      const n = _n.copy(f.pos).multiplyScalar(1 / r);

      if (f.age < settle) {
        // 入轨段：一边沿初速继续飞，一边被拉进碎块带所在的高度；
        // 切向速度同时收敛到该高度的圆速度。这样物件是真被掀飞出去，
        // 而不是凭空出现在轨道上（和 Ejecta 里碎石并入环带的做法一致）。
        const targetR = this.radiusAt(n) + (f.lane || 0.3) * PLANET_RADIUS;
        const vr = f.vel.dot(n);
        const aR = (targetR - r) * ECO_FLIGHT.settleK - vr * ECO_FLIGHT.settleDamp;
        f.vel.addScaledVector(n, aR * dt);

        const vtan = _t.copy(f.vel).addScaledVector(n, -f.vel.dot(n));
        if (vtan.lengthSq() > 1e-8) {
          vtan.normalize();
          const vt = f.vel.dot(vtan);
          const want = Math.sqrt(Math.max(0, g * targetR)) * ECO_FLIGHT.orbitHold;
          const dv = (want - vt) * ECO_FLIGHT.settleTangent * dt;
          f.vel.addScaledVector(vtan, Math.max(-want * 0.2, Math.min(want * 0.2, dv)));
        }
      } else {
        // 稳定飘行：只受引力。超过 hold 后叠加阻力，螺旋下降、最终砸回地表。
        f.vel.addScaledVector(n, -g * dt);
      }

      const extra = f.age > (f.hold || ECO_FLIGHT.holdMax) ? ECO_FLIGHT.decayDrag : 0;
      f.vel.multiplyScalar(Math.exp(-(this.flightDrag + extra) * dt));
      f.pos.addScaledVector(f.vel, dt);

      if (f.rate) {
        _q.setFromAxisAngle(f.axis, f.rate * dt);
        f.obj.quaternion.premultiply(_q);
      }
      f.obj.position.copy(f.pos);

      f.grace = Math.max(0, f.grace - dt);
      if (f.grace <= 0 && this.hitByDebris(f, dt)) {
        this.powder(f, i, 'debris');
        continue;
      }

      const nr = f.pos.length();
      // 刚被掀起的这一秒还在离地的瞬间，别被自己脚下的地形判成落地
      if (f.grace <= 0) {
        const floor = this.radiusAt(_n.copy(f.pos).multiplyScalar(1 / Math.max(nr, 1e-6)))
          + ECO_FLIGHT.landLift;
        if (nr <= floor) {
          this.powder(f, i, 'ground');
          continue;
        }
      }
      if (f.age > ECO_FLIGHT.ttl) this.powder(f, i, 'ttl');
    }
  }

  /**
   * 正在飘的物件有没有被飞行碎块（“陨石”）撞到。
   * 两层判定：正面撞上（几何距离）立刻成粉；擦身而过则按附近碎块密度掷骰，
   * 因为碎石是几百块小体量在绕行，纯几何命中会让“被陨石撞碎”几乎不发生。
   */
  hitByDebris(f, dt = 1 / 60) {
    const d = this.debris;
    if (!d || !d.chunks) return false;
    const pad = f.radius + ECO_FLIGHT.hitPad;
    const scan = ECO_FLIGHT.hitScan;
    const scan2 = scan * scan;
    let near = 0;
    const chunks = d.chunks;
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      if (!c.active) continue;
      const dx = c.pos.x - f.pos.x;
      const dy = c.pos.y - f.pos.y;
      const dz = c.pos.z - f.pos.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      const reach = pad + (c.sy || 0) * 0.5;
      if (d2 <= reach * reach) return true;
      if (d2 <= scan2) near += 1;
    }
    if (near <= 0) return false;
    return Math.random() < 1 - Math.exp(-ECO_FLIGHT.hitRate * near * dt);
  }

  /** 成粉：从场景里摘掉，交给 Game 的尘雾层喷一团土雾。cause 用于诊断（撞碎/落地/超时） */
  powder(f, index, cause = 'debris') {
    const at = index ?? this.flying.indexOf(f);
    if (at >= 0) this.flying.splice(at, 1);
    this.group.remove(f.obj);
    if (f.owned) {
      f.obj.traverse((o) => {
        if (o.isMesh && o.geometry) o.geometry.dispose();
      });
    }
    this.dustCount += 1;
    this.dustCause[cause] = (this.dustCause[cause] || 0) + 1;
    this.bus.emit('ecoDust', {
      pos: f.pos.clone(),
      normal: f.pos.clone().normalize(),
      scale: f.kind === 'house' ? 0.85 : 1.15,
      kind: f.kind,
    });
  }

  /** 某方向的真实地表半径（没有星球时退回标称半径） */
  radiusAt(dir) {
    const p = this.planet;
    if (p && typeof p.surfaceRadius === 'function') return p.surfaceRadius(dir);
    return PLANET_RADIUS;
  }

  createFarm() {
    const g = new THREE.Group();
    // 地块：边长 FARM_SIZE（0.6，原来的 4 倍），厚度只给到 0.024，仍然是一块「田」而不是方墩
    const soil = new THREE.Mesh(new THREE.BoxGeometry(FARM_W, FARM_THICK, FARM_W), this.soilMat);
    g.add(soil);

    // 5×5 秧苗铺满整块地：边长按 FARM_W 推导，田再放大也不会只剩孤零零几个大土块
    const cropGeo = new THREE.BoxGeometry(FARM_CROP, FARM_CROP_H, FARM_CROP);
    const cropY = FARM_THICK * 0.5 + FARM_CROP_H * 0.4; // 下半截插进土里，看着是种下去的
    for (let i = 0; i < FARM_ROWS; i++) {
      for (let j = 0; j < FARM_ROWS; j++) {
        const crop = new THREE.Mesh(cropGeo, this.cropMat);
        crop.position.set(
          (i - (FARM_ROWS - 1) / 2) * FARM_STEP,
          cropY,
          (j - (FARM_ROWS - 1) / 2) * FARM_STEP,
        );
        g.add(crop);
      }
    }
    return g;
  }

  /**
   * 随机造一栋房子：四种轮廓 + 五套配色，同一条总高 H。
   * 每个直接子网格都是一个独立部件（被炸飞时 launchHouse 会把它们逐个拆开扔出去）。
   */
  createHouse(kind = null) {
    const g = new THREE.Group();
    const variant = kind || HOUSE_KINDS[(Math.random() * HOUSE_KINDS.length) | 0];
    const wallMat = this.wallMats[(Math.random() * this.wallMats.length) | 0];
    const roofMat = this.roofMats[(Math.random() * this.roofMats.length) | 0];
    g.userData.variant = variant;
    if (variant === 'gable') this._houseGable(g, wallMat, roofMat, HOUSE_WALL_W, 0.5);
    else if (variant === 'dome') this._houseDome(g, wallMat, roofMat);
    else if (variant === 'barn') this._houseBarn(g, wallMat, roofMat);
    else this._housePeak(g, wallMat, roofMat);
    return g;
  }

  /** A. 尖顶小屋：方墙 + 四棱锥顶（原来那款） */
  _housePeak(g, wallMat, roofMat) {
    const wall = new THREE.Mesh(
      new THREE.BoxGeometry(HOUSE_WALL_W, HOUSE_WALL_H, HOUSE_WALL_W),
      wallMat,
    );
    wall.position.y = HOUSE_WALL_Y;
    wall.userData.piece = 'wall';
    const roof = new THREE.Mesh(new THREE.ConeGeometry(HOUSE_ROOF_R, HOUSE_ROOF_H, 4), roofMat);
    roof.position.y = HOUSE_ROOF_Y;
    roof.rotation.y = Math.PI / 4;
    roof.userData.piece = 'roof';
    g.add(wall, roof);
  }

  /**
   * 通用人字顶：墙顶先补一块三角形「阁楼」实体，再盖上两块斜板。
   * 没有这块阁楼，屋顶和墙之间会空出一条缝，看着像屋顶飘在半空中；
   * 坡板长度按 檐口(±wallW×0.62) → 屋脊(0, totalH×ridgeRatio) 的斜边算，所以屋檐自带外挑。
   */
  _houseGableRoof(g, wallMat, roofMat, wallW, wallH, depth, totalH, ridgeRatio) {
    const halfW = wallW * 0.62;
    const eaveY = wallH;
    const ridgeY = totalH * ridgeRatio;
    const dy = ridgeY - eaveY;
    const len = Math.hypot(halfW, dy);
    const thick = totalH * 0.06;
    const angle = Math.atan2(dy, halfW);

    // 阁楼：底面贴着墙顶、顶尖顶到屋脊的三棱柱，山墙端面因此是实体而不是空洞
    const shape = new THREE.Shape();
    shape.moveTo(-wallW / 2, 0);
    shape.lineTo(wallW / 2, 0);
    shape.lineTo(0, dy);
    shape.closePath();
    const atticGeo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false });
    atticGeo.translate(0, 0, -depth / 2);
    const attic = new THREE.Mesh(atticGeo, wallMat);
    attic.position.y = wallH;
    attic.userData.piece = 'wall';
    g.add(attic);

    for (const side of [-1, 1]) {
      const slab = new THREE.Mesh(new THREE.BoxGeometry(len, thick, depth * 1.1), roofMat);
      slab.position.set((side * halfW) / 2, (eaveY + ridgeY) / 2, 0);
      // 檐口在外侧要低、屋脊在中间要高：+x 侧逆时针（+angle）、-x 侧顺时针（-angle）
      slab.rotation.z = -side * angle;
      slab.userData.piece = 'roof';
      g.add(slab);
    }
  }

  /** B. 人字顶农舍：略瘦的墙 + 45° 左右的双坡顶 */
  _houseGable(g, wallMat, roofMat, width, wallHRatio) {
    const wallH = HOUSE_H * wallHRatio;
    const depth = width * 0.8;
    const wall = new THREE.Mesh(new THREE.BoxGeometry(width * 0.92, wallH, depth), wallMat);
    wall.position.y = wallH / 2;
    wall.userData.piece = 'wall';
    g.add(wall);
    // 0.9815 = 使斜板上沿正好落在 1.0H 的屋脊比例（数值解出来的，改墙宽就要重算）
    this._houseGableRoof(g, wallMat, roofMat, width * 0.92, wallH, depth, HOUSE_H, 0.9815);
  }

  /** C. 圆顶小屋：矮胖方墙 + 半球顶 */
  _houseDome(g, wallMat, roofMat) {
    const domeR = HOUSE_H * 0.36;
    const wallH = HOUSE_H - domeR; // 墙 + 半球 = 1.0H，屋顶最高点不变
    const wall = new THREE.Mesh(new THREE.BoxGeometry(HOUSE_WALL_W, wallH, HOUSE_WALL_W), wallMat);
    wall.position.y = wallH / 2;
    wall.userData.piece = 'wall';
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(domeR, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2),
      roofMat,
    );
    dome.position.y = wallH;
    dome.userData.piece = 'roof';
    g.add(wall, dome);
  }

  /** D. 谷仓：又宽又矮的身子 + 陡人字顶 + 一根烟囱 */
  _houseBarn(g, wallMat, roofMat) {
    const width = HOUSE_WALL_W * 1.35;
    const wallH = HOUSE_H * 0.5;
    const depth = width * 0.78;
    const wall = new THREE.Mesh(new THREE.BoxGeometry(width, wallH, depth), wallMat);
    wall.position.y = wallH / 2;
    wall.userData.piece = 'wall';
    g.add(wall);
    this._houseGableRoof(g, wallMat, roofMat, width, wallH, depth, HOUSE_H, 0.9773);

    const chimney = new THREE.Mesh(
      new THREE.BoxGeometry(HOUSE_WALL_W * 0.16, HOUSE_H * 0.3, HOUSE_WALL_W * 0.16),
      wallMat,
    );
    chimney.position.set(width * 0.3, HOUSE_H * 0.68, -width * 0.12);
    chimney.userData.piece = 'ext';
    g.add(chimney);
  }

  /* ---------------- 河流 / 火山 ---------------- */

  /**
   * 一条河：先在球面上踩出一条路径（蜿蜒 + 绕开树/田/房），再沿路径铺一条水带。
   * 旧版是“球壳切一片”，河是笔直的一段圆环、方向随机，还会从村子里穿过去。
   */
  createRiver(startDir = null) {
    if (this.rivers.length >= MAX_RIVERS) return this.river;
    const path = this.buildRiverPath(startDir);
    const river = this.buildRiverMesh(path);
    this.rivers.push(river);
    if (!this.river) this.river = river;
    // 河不是 attach 出来的，单独补出现特效：从源头冒一圈蓝光
    const src = path[0];
    if (src) this._spawnFx({ position: src.clone().multiplyScalar(this.planet.surfaceRadius(src)) }, src, RIVER.wide * 1.3, 0x6fc8e8);
    return river;
  }

  /** 起点：优先从村子边上冒出来（河穿过人住的地方才好看），没有村子就随机 */
  pickRiverStart() {
    const anchors = [...this.houses, ...this.farms];
    if (anchors.length) {
      const a = anchors[Math.floor(Math.random() * anchors.length)];
      const dir = a.userData && a.userData.dir;
      if (dir) return offsetDir(dir, 0.12 + Math.random() * 0.2, Math.random() * Math.PI * 2);
    }
    return randomDir();
  }

  /** reach 范围内离得最近的物件方向（树 / 田 / 屋 / 牲口），没有返回 null */
  obstacleNear(dir, reach) {
    let best = null;
    let bestA = reach;
    const scan = (list) => {
      for (const o of list) {
        const od = o.userData && o.userData.dir;
        if (!od) continue;
        const a = od.angleTo(dir);
        if (a < bestA) {
          bestA = a;
          best = od;
        }
      }
    };
    scan(this.trees);
    scan(this.farms);
    scan(this.houses);
    scan(this.animals);
    return best;
  }

  /**
   * 在球面上踩一条蜿蜒路径。
   * 每段先转一个正弦弯（自然河道的 S 形），再看前方 avoid 范围内有没有树/田/房：
   * 有就把“朝它走”的切向分量反向抹掉 —— 河于是自己从旁边绕过去，而不是穿房而过。
   */
  buildRiverPath(startDir = null) {
    const pts = [];
    let dir = (startDir || this.pickRiverStart()).clone().normalize();
    pts.push(dir.clone());
    // 初始方向随机转一圈：两条河不会都朝同一侧流
    let heading = tangentAt(dir).applyAxisAngle(dir, Math.random() * Math.PI * 2).normalize();
    const step = RIVER.len / RIVER.seg;
    const phase = Math.random() * Math.PI * 2;
    const freq = 1.4 + Math.random() * 1.1;
    const probe = new THREE.Vector3();
    const toObs = new THREE.Vector3();

    for (let i = 1; i <= RIVER.seg; i += 1) {
      const t = i / RIVER.seg;
      // 主弯（正弦）+ 随机抖动：既有大的河曲，岸边又不呆板
      const turn =
        Math.sin(t * Math.PI * freq + phase) * RIVER.curve +
        (Math.random() - 0.5) * RIVER.wiggle;
      heading.applyAxisAngle(dir, turn).projectOnPlane(dir);
      if (heading.lengthSq() < 1e-8) heading.copy(tangentAt(dir));
      heading.normalize();

      // 避障：最多修正 5 次；被围死也要往前走，绝不能原地打转
      const want = heading.clone();
      for (let k = 0; k < 5; k += 1) {
        stepOnSphere(dir, heading, step * 1.8, probe);
        const obs = this.obstacleNear(probe, RIVER.avoid);
        if (!obs) break;
        // 障碍在当前切平面上的方向
        toObs.copy(obs).addScaledVector(dir, -obs.dot(dir));
        if (toObs.lengthSq() < 1e-8) break;
        toObs.normalize();
        const along = heading.dot(toObs);
        if (along <= 0) break; // 已经在朝远离它的方向走
        // 沿「垂直于障碍」的方向绕行：选和当前流向同侧的那一边转过去，
        // 而不是把 heading 反着叠加（那会掉头，河会原地打架）
        toObs.crossVectors(dir, toObs);
        const sgn = toObs.dot(heading) >= 0 ? 1 : -1;        heading.applyAxisAngle(dir, sgn * Math.min(0.3, along * 0.9)).projectOnPlane(dir);
        if (heading.lengthSq() < 1e-8) heading.copy(want);
        heading.normalize();
      }
      // 一段之内最多拐 60°：绕不过去的树缝就硬穿过去，也比原地打转强
      if (want.angleTo(heading) > Math.PI / 3) heading.copy(want);

      dir = stepOnSphere(dir, heading, step);
      pts.push(dir.clone());
    }
    return pts;
  }

  /** 沿路径铺水带：每条截面两个顶点，源头细、中段满宽、河口再张开 */
  buildRiverMesh(path) {
    const n = path.length;
    const verts = new Float32Array(n * 2 * 3);
    const idx = [];
    const side = new THREE.Vector3();
    const tan = new THREE.Vector3();
    const d = new THREE.Vector3();
    const p = new THREE.Vector3();

    for (let i = 0; i < n; i += 1) {
      p.copy(path[i]);
      const a = path[Math.max(0, i - 1)];
      const b = path[Math.min(n - 1, i + 1)];
      tan.copy(b).sub(a).projectOnPlane(p);
      if (tan.lengthSq() < 1e-10) tan.copy(tangentAt(p));
      else tan.normalize();
      side.crossVectors(p, tan).normalize(); // 球面上与流向垂直的“横向”

      const t = n > 1 ? i / (n - 1) : 0;
      const head = RIVER.narrowHead + (1 - RIVER.narrowHead) * Math.min(1, t / 0.22);
      const mouth = 1 + (RIVER.wideMouth / RIVER.wide - 1) * Math.max(0, (t - 0.68) / 0.32);
      // 河岸宽度带一点随机：岸边不是尺子画出来的
      const jitter = 1 + (Math.random() - 0.5) * RIVER.edgeJitter;
      const arc = (0.5 * RIVER.wide * head * mouth * jitter) / PLANET_RADIUS;

      for (let s = 0; s < 2; s += 1) {
        const sign = s === 0 ? 1 : -1;
        d.copy(p).multiplyScalar(Math.cos(arc)).addScaledVector(side, sign * Math.sin(arc)).normalize();
        // 水面贴真实地表：星球有起伏，按每个顶点自己的地表半径铺才不会时埋时浮
        const r = this.radiusAt(d) + RIVER.lift;
        const o = (i * 2 + s) * 3;
        verts[o] = d.x * r;
        verts[o + 1] = d.y * r;
        verts[o + 2] = d.z * r;
      }

      if (i > 0) {
        const a0 = (i - 1) * 2;
        const a1 = a0 + 1;
        const b0 = i * 2;
        const b1 = b0 + 1;
        // 绕序让法线朝外（径向），否则水面会背光发黑
        idx.push(a0, a1, b0, a1, b1, b0);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();

    // 每条河各自一份材质：分开渐显、各自的呼吸相位
    const mat = this.waterMat.clone();
    mat.opacity = 0.22;
    const river = new THREE.Mesh(geo, mat);
    river.userData.born = this.time;
    river.userData.mat = mat;
    river.userData.path = path.map((v) => v.clone());
    river.userData.phase = Math.random() * Math.PI * 2;
    this.group.add(river);
    return river;
  }

  /** dir 附近有没有河：返回最近的河道中心方向（超过 reach 就没打中水） */
  riverHitAt(dir, reach) {
    let best = null;
    let bestA = reach;
    for (const r of this.rivers) {
      const path = r.userData.path;
      if (!path) continue;
      for (const pd of path) {
        const a = pd.angleTo(dir);
        if (a < bestA) {
          bestA = a;
          best = pd;
        }
      }
    }
    return best ? { dir: best, angle: bestA } : null;
  }

  /** 两条河之后：在远处隆起一座火山（锥台山体 + 火山口 + 熔岩池 + 山脚焦岩） */
  createVolcano() {
    if (this.volcano) return false;
    const dir = this.pickVolcanoDir();
    if (!dir) return false;

    const H = VOLCANO.height;
    const topR = VOLCANO.topR;
    const g = new THREE.Group();

    // 山体：上窄下宽的锥台，openEnded → 不封顶，火山口单独做内壁
    const cone = new THREE.Mesh(
      new THREE.CylinderGeometry(topR, VOLCANO.baseR, H, VOLCANO.seg, 3, true),
      this.rockMat,
    );
    cone.position.y = H / 2;
    g.add(cone);

    // 火山口内壁：从口沿往下收，看起来是往里凹的坑
    const inner = new THREE.Mesh(
      new THREE.CylinderGeometry(topR * 0.98, topR * 0.5, VOLCANO.craterDepth, VOLCANO.seg, 1, true),
      this.craterMat,
    );
    inner.position.y = H - VOLCANO.craterDepth / 2;
    g.add(inner);

    // 熔岩池：贴在火山口底，自发光，背光面也看得见
    const lava = new THREE.Mesh(new THREE.CircleGeometry(topR * 0.78, VOLCANO.seg), this.lavaMat);
    lava.rotation.x = -Math.PI / 2;
    lava.position.y = H - VOLCANO.craterDepth + 0.002 * S;
    g.add(lava);
    g.userData.lava = lava;

    // 山脚几块焦岩：破掉锥台太规整的轮廓
    const rockGeo = new THREE.DodecahedronGeometry(1, 0);
    for (let i = 0; i < 7; i += 1) {
      const az = (i / 7) * Math.PI * 2 + Math.random() * 0.5;
      const rr = VOLCANO.baseR * (0.86 + Math.random() * 0.2);
      const rock = new THREE.Mesh(rockGeo, this.rockMat);
      rock.position.set(
        Math.cos(az) * rr,
        VOLCANO.baseR * 0.08 + Math.random() * 0.04,
        Math.sin(az) * rr,
      );
      const sc = VOLCANO.baseR * (0.1 + Math.random() * 0.09);
      rock.scale.set(sc, sc * (0.7 + Math.random() * 0.5), sc);
      rock.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
      g.add(rock);
    }

    // 山脚略埋进地表（负 lift），否则平地边缘会露出一圈缝
    this.attach(g, dir, -0.02 * S);
    this._spawnFx(g, dir, VOLCANO.baseR, 0xff8a5c);
    g.userData.targetScale = 1;
    this.volcano = g;
    this.volcanoSmoke = 0;
    this.volcanoErupt = 0;
    this.bus.emit('volcano', { dir: dir.clone() });
    return true;
  }

  /** 火山选点：平地、离村子（树/田/房）和河都远 */
  pickVolcanoDir() {
    for (let i = 0; i < 60; i += 1) {
      const dir = randomDir();
      if (!this.isFlat(dir)) continue;
      if (this.riverHitAt(dir, VOLCANO.clear)) continue;
      if (!this.isSeparated(dir, VOLCANO.clear)) continue;
      return dir;
    }
    return null;
  }

  /** 冒烟 + 定期喷火（都通过事件交给 Game 转给特效层，Ecology 不直接碰渲染） */
  updateVolcano(dt) {
    const g = this.volcano;
    if (!g) return;
    const dir = g.userData.dir;
    if (!dir) return;
    // 山还在“隆起”的那一下别冒烟，否则烟会从地里冒出来
    if (this.time - (g.userData.born || 0) < 1.2) return;

    this.volcanoSmoke += dt;
    if (this.volcanoSmoke >= VOLCANO.smokeEvery) {
      this.volcanoSmoke = 0;
      const r = this.radiusAt(dir) + VOLCANO.height - VOLCANO.craterDepth * 0.4;
      this.bus.emit('volcanoSmoke', {
        pos: [dir.x * r, dir.y * r, dir.z * r],
        scale: 1.15,
      });
    }

    this.volcanoErupt += dt;
    if (this.volcanoErupt >= VOLCANO.eruptEvery) {
      this.volcanoErupt = 0;
      this.bus.emit('volcanoErupt', {
        dir: [dir.x, dir.y, dir.z],
        height: VOLCANO.height - VOLCANO.craterDepth,
        power: VOLCANO.eruptPower,
      });
    }

    // 喷发时熔岩池一亮（放大），之后慢慢缩回去
    const lava = g.userData.lava;
    if (lava) {
      const pulse = 1 + 0.22 * Math.max(0, 1 - this.volcanoErupt / 0.7);
      lava.scale.setScalar(pulse);
    }
  }

  attach(obj, dir, lift) {
    // 贴真实地表：旧版按半径 1.0 放置，星球放大到 4.05 后物体会埋进地里
    const r =
      this.planet && typeof this.planet.surfaceRadius === 'function'
        ? this.planet.surfaceRadius(dir)
        : PLANET_RADIUS;
    obj.position.copy(dir).multiplyScalar(r + lift);
    const up =
      this.planet && typeof this.planet.surfaceNormal === 'function'
        ? this.planet.surfaceNormal(dir, _up)
        : dir;
    obj.quaternion.setFromUnitVectors(UP, up);
    obj.userData.born = this.time;
    // 方向统一在这里记账：被炸飞时要按「离炸点多远」挑物件，树/田/小屋都要有
    obj.userData.dir = dir.clone();
    obj.scale.setScalar(0.01);
    this.group.add(obj);
  }

  /** 物件出现的那一圈光：半径按物件实际尺寸走，颜色按类别区分 */
  _spawnFx(obj, dir, radius, color) {
    if (!this.spawnFx || !obj) return;
    if (obj.userData && obj.userData.flying) return; // 已经飞上天的物件不再补出现光
    this.spawnFx.spawn(obj.position, this._surfaceNormal(dir), radius, color);
  }

  /** 落成动画：约 0.45 秒从 0.01 弹到目标尺寸 */
  pose(obj) {
    // 已经被掀飞的物件由 updateFlight 接管姿势，这里不能再按落成动画压缩放
    if (obj.userData.flying) return;
    const k = Math.min(1, (this.time - (obj.userData.born || 0)) / 0.45);
    const e = 1 + 0.12 * Math.sin(Math.PI * k);
    const target = obj.userData.targetScale || 1;
    obj.scale.setScalar(Math.max(0.01, k * e * target));
  }

  reset() {
    this.spawnFx.clear();
    for (const t of this.trees) this.group.remove(t);
    for (const f of this.farms) this.group.remove(f);
    for (const h of this.houses) this.group.remove(h);
    for (const a of this.animals) this.group.remove(a);
    for (const f of this.flying) {
      this.group.remove(f.obj);
      if (f.owned) {
        f.obj.traverse((o) => {
          if (o.isMesh && o.geometry) o.geometry.dispose();
        });
      }
    }
    // 河流：几何与材质都是每条独有的，一起释放
    for (const r of this.rivers) {
      this.group.remove(r);
      if (r.geometry) r.geometry.dispose();
      if (r.userData.mat) r.userData.mat.dispose();
    }
    // 火山：几何每次新建可以释放，材质是共享的（下一座还要用）绝不能 dispose
    if (this.volcano) {
      this.group.remove(this.volcano);
      const geos = new Set();
      this.volcano.traverse((o) => {
        if (o.isMesh && o.geometry) geos.add(o.geometry);
      });
      for (const geo of geos) geo.dispose();
    }

    this.trees = [];
    this.farms = [];
    this.houses = [];
    this.animals = [];
    this.flying = [];
    this.dustCount = 0;
    this.dustCause = { debris: 0, ground: 0, ttl: 0 };
    this.rivers = [];
    this.river = null;
    this.volcano = null;
    this.volcanoSmoke = 0;
    this.volcanoErupt = 0;
    this.tasks = [];
    this.value = 0;
    this.integrity = 1;
    this.acc = 0;
    this.time = 0;
    this.treeTimer = 0;
    this.sampleTimer = 0;
    this.baseHeights = this.snapshotBase();
    this.bus.emit('eco', { value: 0, integrity: 1 });
  }
}

function randomDir() {
  return new THREE.Vector3(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize();
}

/** dir 处随便取一个单位切向量（河流初始流向用；跨极点也不会退化） */
function tangentAt(dir) {
  const helper = Math.abs(dir.y) < 0.9 ? UP : new THREE.Vector3(1, 0, 0);
  return new THREE.Vector3().crossVectors(dir, helper).normalize();
}

/** 球面上从 dir 沿切向 heading 走 arc 弧度后的新方向（dir / heading 都是单位向量且互相垂直） */
function stepOnSphere(dir, heading, arc, out = new THREE.Vector3()) {
  out.copy(dir).multiplyScalar(Math.cos(arc)).addScaledVector(heading, Math.sin(arc));
  return out.normalize();
}

/**
 * 以 base 为中心、沿球面走 angle 弧度、方位角 azimuth 的方向。
 * 用于「新房挨着旧房」：先把 base 转成局部切平面基，再在切平面里量角，
 * 这样在球面上任意位置撒点的角距都一致（直接对向量加偏移会在大角度处失真）。
 */
function offsetDir(base, angle, azimuth) {
  const up = base.clone().normalize();
  const helper = Math.abs(up.y) < 0.9 ? UP : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(helper, up).normalize();
  const t2 = new THREE.Vector3().crossVectors(up, t1).normalize();
  return up
    .clone()
    .multiplyScalar(Math.cos(angle))
    .addScaledVector(t1, Math.cos(azimuth) * Math.sin(angle))
    .addScaledVector(t2, Math.sin(azimuth) * Math.sin(angle))
    .normalize();
}