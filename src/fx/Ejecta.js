/**
 * 爆炸碎石层（与既有 Fragments / 小人搬运对接的「飞行段」）：
 *
 *  1) 同一事件同源：订阅 bus 'impact'，直接用 SkillSystem 在同一次 cast 里算出的
 *     power / dir / 实测坑体积 / plan（与闪光、冲击环共用一个来源，不各算各的）。
 *  2) 质量对应：块数与单块尺寸都由坑体积反推（planBurst），不是固定条数。
 *  3) 弹道按块头：小球轻 → 高且远；大块重 → 低且近；从石头原本的位置外抛。
 *  4) 同一实体：飞出去的石头不是特效，而是 Fragments 实体星球里被「征用」的
 *     那一块（地表 → 太空 → 落地全程共用几何/颜色/尺寸/朝向/crustId）。
 *     InstancedMesh 只用来省 draw call；落地后转成 Fragments 持久实体可搬。
 *
 * 性能：飞行碎石按形状变体分 InstancedMesh，逐帧只写矩阵；落地即腾出实例位。
 */
import * as THREE from 'three';
import { PLANET_RADIUS, POWER, SKILLS, SLOW_FACTOR } from '../core/config.js';
import { EJECTA } from './ejectaMath.js';

const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const UP = new THREE.Vector3(0, 1, 0);

/** 确定性随机（方便自动化验收复现） */
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * 带棱角的低模碎石：二十面体按顶点位置做确定性扰动。
 * 同一角上的重复顶点得到相同扰动，面不会裂开。
 */
function makeChunkGeometry(salt) {
  const geo = new THREE.IcosahedronGeometry(1, 1);
  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  const hash = (x, y, z) => {
    const h = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719 + salt * 4.13) * 43758.5453;
    return h - Math.floor(h);
  };
  for (let i = 0; i < pos.count; i += 1) {
    v.fromBufferAttribute(pos, i);
    const kx = Math.round(v.x * 1000);
    const ky = Math.round(v.y * 1000);
    const kz = Math.round(v.z * 1000);
    const r = 0.8 + hash(kx, ky, kz) * 0.34;
    const squash = 0.76 + hash(kz, kx, ky) * 0.26;
    pos.setXYZ(i, v.x * r, v.y * r * squash, v.z * r);
  }
  // 非索引化：每个三角面有独立法线，flatShading 下棱角出现锐利高光面，
  // 而不是被平滑法线糊成一团（"硬高光"的关键）。
  const flat = geo.toNonIndexed();
  flat.computeVertexNormals();
  geo.dispose();
  return flat;
}

const CHUNK_COLORS = [0xb98a63, 0xad7d57, 0xc4946e, 0xa2764f];

export class Ejecta {
  /**
   * @param {THREE.Object3D} parent 建议传 game.world（与星球同一本地坐标系，随球转）
   * @param {import('../world/Planet.js').Planet} planet
   * @param {import('../core/EventBus.js').EventBus|null} bus
   * @param {import('../world/Fragments.js').Fragments|null} fragments 落地转成的持久实体系统
   */
  constructor(parent, planet, bus = null, fragments = null) {
    this.parent = parent;
    this.planet = planet;
    this.bus = bus;
    this.fragments = fragments;
    this.rng = makeRng(20261205);
    // 镜头（可选）：用来把贴到镜头跟前的飞行石块按距离缩小，见 update 里的近距收敛
    this.camera = null;
    this._camLocal = new THREE.Vector3();
    this._camReady = false;

    // 世界尺度换算：常量按「R / 旧时间尺度」标定，星球放大 + 慢放后整体联动
    this.R = PLANET_RADIUS;
    this.velScale = PLANET_RADIUS / SLOW_FACTOR; // 速度：R/s → 世界单位/s
    this.gravity = (EJECTA.gravity * PLANET_RADIUS) / (SLOW_FACTOR * SLOW_FACTOR);
    // 平方反比引力的 μ = g·R²（世界单位³/s²）。
    // 只有这样 a = μ/r² 下的环绕轨迹才是真正的椭圆（开普勒轨道）；
    // 之前用的 g·r/ρ 是「常重力」近似，再怎么样都只能绕成匀速圆。
    this.mu = this.gravity * PLANET_RADIUS * PLANET_RADIUS;
    this.drag = EJECTA.drag / SLOW_FACTOR;

    this.root = new THREE.Group();
    this.root.name = 'ejecta';
    parent.add(this.root);

    // 临时对象（避免每帧分配）
    this._v = new THREE.Vector3();
    this._center = new THREE.Vector3(); // 独立保存炸点方向：_makeRoom 回收时会覆写 _v
    this._dir = new THREE.Vector3();
    this._out = new THREE.Vector3();
    this._lat = new THREE.Vector3();
    this._t1 = new THREE.Vector3();
    this._t2 = new THREE.Vector3();
    this._ringRad = new THREE.Vector3(); // 圆环水平径向（投影到赤道面）
    this._ringTan = new THREE.Vector3(); // 圆环水平切向
    this._q = new THREE.Quaternion();
    this._e = new THREE.Euler();
    this._m = new THREE.Matrix4();
    this._s = new THREE.Vector3();
    this._zero = new THREE.Matrix4().makeScale(0, 0, 0);

    // 共用的碎石几何：飞行实例和落地后的 Fragments 实体沿用同一形状/颜色
    // 碎石形状：多套变体（每套顶点扰动不同），避免所有块看起来是同一块被反复拉伸。
    // InstancedMesh 只能挂一个 geometry，所以每种变体各一个实例网格，共用材质与调色板。
    this.geomVariants = Math.max(1, EJECTA.geomVariants | 0);
    this.perVariant = Math.ceil(EJECTA.poolMax / this.geomVariants);
    // 一点暖色自发光当作环境反弹光：碎石背光面不会糊成黑块，爆炸烟尘里轮廓更清楚。
    // 场景的环境光/补光偏蓝（0x2a3a52 / 0x86d4ff），背光面只吃得到蓝光，
    // 暖色土块会整块变成深蓝剪影 —— 刚炸开、闪光还没铺开的那几帧尤其明显。
    // 0x1c1008 换算成线性只有 0.01，等于没加；提到 0x4d2e18 才把背光面拉回暖褐色。
    const chunkEmissive = new THREE.Color(0x4d2e18);
    this.chunkMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.04,
      flatShading: true,
      emissive: chunkEmissive,
      emissiveIntensity: 1.0,
    });
    // 落地转持久实体时用带颜色的材质（飞行段靠 instanceColor 上色）
    this.materials = CHUNK_COLORS.map(
      (color) =>
        new THREE.MeshStandardMaterial({
          color,
          roughness: 0.42,
          metalness: 0.04,
          flatShading: true,
          emissive: chunkEmissive,
          emissiveIntensity: 1.0,
        }),
    );
    this.variants = [];
    for (let v = 0; v < this.geomVariants; v += 1) {
      const geo = makeChunkGeometry(7 + v * 37);
      const mesh = new THREE.InstancedMesh(geo, this.chunkMaterial, this.perVariant);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.castShadow = true; // 飞行碎石在地表投下移动的影子
      mesh.receiveShadow = true; // 石块之间互相投影
      mesh.name = `ejecta-chunks-${v}`;
      this.root.add(mesh);
      this.variants.push({ geo, mesh });
    }
    // 兼容旧引用（stats/debug 只读 isInstancedMesh）
    this.chunkMesh = this.variants[0].mesh;

    const color = new THREE.Color(0xb98a63);
    this.chunks = [];
    const total = this.perVariant * this.geomVariants;
    for (let i = 0; i < total; i += 1) {
      this._setChunkMatrix(i, this._zero);
      this._setChunkColor(i, color);
      this.chunks.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rot: new THREE.Euler(),
        rate: new THREE.Vector3(),
        sx: 1,
        sy: 1,
        sz: 1,
        size: 0.02, // R（规划值）
        mass: 0, // 粘土单位（与 size³ 一致的物理质量）
        colorIdx: 0,
        color: null, // 飞行态显示色（压暗偏土色，保证在地表背景上可见）
        landColor: null, // 落地后沿用的真实地表色
        age: 0,
        orbit: false,
        orbitHold: EJECTA.orbitDecayStart,
        reorbits: 0,
        orbitDir: null,
        orbitSign: 1, // 全局统一绕行方向
        orbitY: 0, // 所属环层高度（同层共面，形成平行赤道的多层轨道）
        orbitK: 1, // 该块的椭圆偏心率倍数：切向初速 = 圆速度 × k
        orbitLocked: false, // 入轨过渡是否已完成（完成后纯引力飞椭圆）
        crustId: null, // 来自哪一块地表石头；同一身份贯穿飞行与落地
        burst: null,
      });
    }
    this._flushChunks();

    this._chunkCursor = 0;
    this.bursts = [];
    this.lastBurst = null;
    this.converted = 0;
    this.massConverted = 0; // 已落地转为持久实体的总质量（与 burst.massTotal 对账）
    this.overflow = 0;
    this.landCooldown = 0; // 落地节流：相邻两块最小间隔
    this.updateMs = 0;
    this.damage = 0; // 当前星球缺失土方（R³），由 planet.damageVolume() 低频刷新
    this.damageRatio = 0; // 0..1，越空越多的碎石留在天上环绕
    this._damageTick = 0;

    // 地表碎石壳层：与飞行块共用同一套几何/颜色，被征用的石头直接飞出去。
    if (fragments && typeof fragments.initCrust === 'function') {
      fragments.initCrust(this, planet);
    }

    if (bus) {
      this._unsub = bus.on('impact', (e) => this._onImpact(e));
    }
  }

  /* ---------------- 实例网格分组（多变体） ---------------- */

  _variantOf(i) {
    return this.variants[(i / this.perVariant) | 0] || this.variants[0];
  }

  _setChunkMatrix(i, m) {
    this._variantOf(i).mesh.setMatrixAt(i % this.perVariant, m);
  }

  _setChunkColor(i, color) {
    this._variantOf(i).mesh.setColorAt(i % this.perVariant, color);
  }

  _flushChunks() {
    // 活跃块按槽位升序原地压缩到每个变体的前 N 个槽位，再把 mesh.count 裁到 N。
    // 旧实现固定 count=perVariant：闲置(0 活跃)也提交 4×600 个退化实例（19.2 万面）。
    // 索引 i 只是 chunk 数据下标，槽位只写不读（无 getMatrixAt），故压缩安全；
    // update 每帧会重写各 chunk 的源槽位，下一帧再压缩，状态稳定。
    if (!this._flushColor) this._flushColor = new THREE.Color();
    const counts = this._flushCounts || (this._flushCounts = []);
    for (let v = 0; v < this.variants.length; v += 1) counts[v] = 0;
    const total = this.chunks.length;
    for (let i = 0; i < total; i += 1) {
      const c = this.chunks[i];
      if (!c.active) continue;
      const vi = (i / this.perVariant) | 0;
      const variant = this.variants[vi] || this.variants[0];
      const mesh = variant.mesh;
      const src = i % this.perVariant;
      const dst = counts[vi]++;
      if (dst !== src) {
        mesh.getMatrixAt(src, this._m);
        mesh.setMatrixAt(dst, this._m);
        if (mesh.instanceColor) {
          mesh.getColorAt(src, this._flushColor);
          mesh.setColorAt(dst, this._flushColor);
        }
      }
    }
    for (let v = 0; v < this.variants.length; v += 1) {
      const mesh = this.variants[v].mesh;
      mesh.count = counts[v];
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  freeSlots() {
    let n = 0;
    for (let i = 0; i < this.chunks.length; i += 1) if (!this.chunks[i].active) n += 1;
    return n;
  }

  flyingCount() {
    return this.chunks.length - this.freeSlots();
  }

  /** 仍在空中的碎石总质量（与 burst.massSpawned - massConverted 对账） */
  flyingMass() {
    let m = 0;
    for (let i = 0; i < this.chunks.length; i += 1) {
      if (this.chunks[i].active) m += this.chunks[i].mass;
    }
    return m;
  }

  /* ---------------- 破坏度 ---------------- */

  /** 星球越空 → damageRatio 越高 → 环绕比例、绕行时长、落地节流同步收紧。 */
  _refreshDamage() {
    if (!this.planet || typeof this.planet.damageVolume !== 'function') return;
    this.damage = this.planet.damageVolume();
    this.damageRatio = clamp(this.damage / EJECTA.damageFull, 0, 1);
  }

  /* ---------------- 爆发 ---------------- */

  _onImpact(e = {}) {
    const plan = e.plan;
    if (!plan || !plan.count || !plan.chunks || !this.planet || !e.dir) return;
    const p = clamp(e.power ?? plan.power ?? 1, 0.4, 1);
    const center = this._center.copy(e.dir).normalize();

    // 破坏度即时刷新（本次 deform 已完成，高度场就是最新的）
    this._refreshDamage();

    // 坑缘角半径：优先用本次 cast 的命中角度，退化为技能公式
    let cap;
    if (Number.isFinite(e.hitAngle) && e.hitAngle > 0) {
      cap = clamp(e.hitAngle * 1.15, 0.18, 0.7);
    } else {
      const cfg = SKILLS[e.skill] ?? SKILLS.boom;
      const reach = cfg.radius * (POWER.radiusBase + POWER.radiusGain * p) * 2.8;
      cap = Math.min(reach, 0.66);
    }

    const burst = {
      skill: e.skill,
      power: p,
      at: performance.now(),
      reachRad: cap,
      craterVolume: e.craterVolume ?? 0,
      debrisVolume: plan.debrisVolume,
      targetVolume: plan.targetVolume,
      count: 0,
      sizeMinR: plan.sizeMin,
      sizeMaxR: plan.sizeMax,
      sizeAvgR: plan.sizeAvg,
      // 质量（粘土单位）：计划值 vs 实际放出，落地转化后再累计 massConverted
      massTotal: plan.massTotal,
      targetMass: plan.targetMass,
      massMin: plan.massMin,
      massMax: plan.massMax,
      massAvg: plan.massAvg,
      massSpawned: 0,
      massConverted: 0,
      speedUpMin: plan.speedUpMin,
      speedUpMax: plan.speedUpMax,
      speedAtMinSize: plan.speedAtMinSize,
      speedAtMaxSize: plan.speedAtMaxSize,
      landed: 0,
      converted: 0,
    };

    const t1 = this._t1.set(0, 1, 0).cross(center);
    if (t1.lengthSq() < 1e-8) t1.set(1, 0, 0).cross(center);
    t1.normalize();
    const t2 = this._t2.crossVectors(center, t1).normalize();
    // 破坏度 → 环绕比例：星球越空，越多碎石改走环绕（而不是抛物落地）。
    const orbitFrac = clamp(EJECTA.orbitFrac + this.damageRatio * EJECTA.orbitDamageGain, 0, 1);
    // 破坏度 → 绕行时长：越空绕得越久。
    const holdGain = 1 + this.damageRatio * EJECTA.damageHoldGain;

    // 先腾实例位：池里全是在飞碎石时（连续爆炸），把最老的一批放回地表，
    // 保证这次爆发一定能喷出完整的一批，而不是"炸了却什么都没有"。
    this._makeRoom(plan.chunks.length);

    // 从命中处的真实地表征用石头：飞出去的就是刚才躺在坑边的那一块，
    // 几何、颜色、尺寸、初始朝向都取自它，不再凭空造一批飞行实例。
    const want = Math.min(plan.chunks.length, this.freeSlots());
    const crusts = this.fragments && typeof this.fragments.takeCrust === 'function'
      ? this.fragments.takeCrust(center, want, this.planet)
      : [];

    for (let i = 0; i < plan.chunks.length; i += 1) {
      if (this.freeSlots() <= 0) break; // 池满：宁可少放，也不覆盖仍在飞的碎石
      const c = plan.chunks[i];
      const crust = crusts[i] || null;
      const slot = this._claimChunk();
      const chunk = this.chunks[slot];
      chunk.crustId = crust ? crust.id : null; // 身份随石头贯穿地表→飞行→落地

      // 优先沿用被征用石块的外形；没有地表层时才退回按坑体积反推的尺寸。
      // 飞行放大：土块本身很小（碎一点），但空中要能看清"被炸飞"，
      // 所以飞行段按 FLIGHT_SCALE 放大，落地时再缩回真实尺寸。
      const flightScale = EJECTA.flightVisualScale;
      const sx = (crust ? crust.sx : c.size * this.R * (0.82 + this.rng() * 0.5)) * flightScale;
      const sy = (crust ? crust.sy : c.size * this.R * (0.62 + this.rng() * 0.5)) * flightScale;
      const sz = (crust ? crust.sz : c.size * this.R * (0.82 + this.rng() * 0.5)) * flightScale;

      chunk.active = true;
      // 原计划没选中环绕的块，按当前破坏度追加：星球被挖得越空，天上碎块越多。
      // plan 已按基础 orbitFrac 选过一次，这里只对落选的块按增量比例翻转。
      const extraFrac = clamp(
        (orbitFrac - EJECTA.orbitFrac) / Math.max(1e-6, 1 - EJECTA.orbitFrac), 0, 1,
      );
      chunk.orbit = !!c.orbit || (!c.orbit && this.rng() < extraFrac);
      chunk.orbitHold = (c.orbitHold ?? EJECTA.orbitDecayStart) * holdGain;
      chunk.reorbits = 0;
      chunk.orbitDir = null;
      chunk.orbitSign = c.orbitSign ?? 1;
      chunk.orbitY = (c.orbitY ?? 0) * this.R;
      chunk.orbitLane = c.orbitLane ?? EJECTA.orbitLift;
      // 该块的目标偏心率（按大小分级）；入轨时按它定速度，大块近圆小块扁椭圆。
      chunk.orbitK = c.orbitK ?? 1;

      if (chunk.orbit) {
        // 出生点 = 被征用地表石头的真实位置；没有地表层时才退回坑缘采样。
        // 因此从画面上看是「坑边那些石头被炸起来了」，而不是凭空冒出飞行实例。
        const ring = cap * c.rimFrac;
        const sinR = Math.sin(ring);
        const cosR = Math.cos(ring);
        const dirR = crust
          ? this._dir.copy(crust.dir)
          : this._dir
            .copy(center)
            .multiplyScalar(cosR)
            .addScaledVector(t1, sinR * Math.cos(c.azimuth))
            .addScaledVector(t2, sinR * Math.sin(c.azimuth))
            .normalize();
        const ground = this.planet.surfaceRadius(dirR);

        // 初速 = 统一绕行切向（角动量恒指 +Y）+ 一点径向外抛。
        // 切向速度取「圆速度 ×(1 + 0..orbitEccMax)」：出生点即近地点，
        // 速度超出越多偏心率越大 → 远地点越高、飞行段越慢，形成真正的椭圆。
        const az0 = Math.atan2(dirR.z, dirR.x);
        const sign = chunk.orbitSign;
        const tangent = this._out.set(-Math.sin(az0) * sign, 0, Math.cos(az0) * sign);
        // 略微抬离地表，避免第一帧就判定落地；依然是同一块石头原位起飞。
        chunk.pos.copy(dirR).multiplyScalar(ground + sy * 0.5 + this.R * (crust ? 0.008 : 0.04));
        const rho0 = Math.max(chunk.pos.length(), 1e-6);
        const vCirc = Math.sqrt(Math.max(0, this.mu / rho0));
        // 炸开瞬间：径向朝外 + 切向绕行 + 垂直三方向都给随机初速，
        // 让石块真正"朝四面八方纷飞"，再被引力慢慢弯成各自的椭圆轨道。
        // 切向仍统一符号（个人审美：所有陨石绕同一方向），但大小按块分级。
        const k = chunk.orbitK;
        chunk.orbitLocked = false;
        // 径向：冲出坑口（坑底到地表是引力井），速度足够大才有炸裂感。
        const vRad = vCirc * (EJECTA.burstRadMin + this.rng() * EJECTA.burstRadSpread);
        // 切向：入轨前的初始角动量，统一方向但大小分散。
        // 故意给得很小：默认机位离地表只有 2.6，俯视的地面视野只有 3.6 个单位宽，
        // 切向速度接近圆速度（≈2.9/s）时石块 0.4 秒就横着飞出画面，爆裂只剩一闪。
        // 入轨过渡期（orbitSettleTime）里 terrainTangentK 会把它们重新加速到圆速度，
        // 所以这里只负责「先在坑口上方炸开、停一拍」，不负责入轨。
        const vTan0 = vCirc * (EJECTA.burstTanMin + this.rng() * EJECTA.burstTanSpread);
        // 垂直：随机上下散开，制造"炸成一团"的层次，之后由环层弹簧收进各自高度。
        const vLat = vCirc * (this.rng() - 0.5) * EJECTA.burstLatSpread;
        const lat = this._lat.crossVectors(dirR, tangent).normalize();
        chunk.vel
          .copy(tangent).multiplyScalar(vTan0)
          .addScaledVector(dirR, vRad)
          .addScaledVector(lat, vLat);
        chunk.orbitDir = tangent.clone();
      } else {
        // 少数非环绕块：同样从被征用的地表位置沿随机 flightAz 抛出，抛物落地。
        const ring = cap * c.rimFrac;
        const sinR = Math.sin(ring);
        const cosR = Math.cos(ring);
        const dirR = crust
          ? this._dir.copy(crust.dir)
          : this._dir
            .copy(center)
            .multiplyScalar(cosR)
            .addScaledVector(t1, sinR * Math.cos(c.azimuth))
            .addScaledVector(t2, sinR * Math.sin(c.azimuth))
            .normalize();
        const out = this._out
          .copy(t1)
          .multiplyScalar(Math.cos(c.flightAz ?? c.azimuth))
          .addScaledVector(t2, Math.sin(c.flightAz ?? c.azimuth))
          .normalize();
        const lat = this._lat.crossVectors(dirR, out).normalize();
        const ground = this.planet.surfaceRadius(dirR);
        chunk.pos.copy(dirR).multiplyScalar(ground + sy * 0.5);
        chunk.vel
          .copy(dirR)
          .multiplyScalar(c.vUp * this.velScale)
          .addScaledVector(out, c.vTan * this.velScale)
          .addScaledVector(lat, c.lateral * this.velScale);
      }
      // 保留地表石头被炸起来时的朝向，飞行自转从它开始（同一块石头的连续运动）
      chunk.rot.set(this.rng() * TAU, crust ? crust.yaw : this.rng() * TAU, this.rng() * TAU);
      chunk.rate.set(
        (this.rng() - 0.5) * 2 * c.spin,
        (this.rng() - 0.5) * 2 * c.spin,
        (this.rng() - 0.5) * 2 * c.spin,
      );
      chunk.sx = sx;
      chunk.sy = sy;
      chunk.sz = sz;
      chunk.size = c.size; // R
      chunk.mass = c.mass ?? 0; // 粘土单位：决定弹道（轻高远/重低近）、落地下沉与搬运负载
      chunk.colorIdx = crust ? crust.colorIdx : c.colorIdx;
      // 双色：landColor 是原本的真实地表色（落地后沿用，炸绿地仍落绿土）；
      // color 是飞行态显示色——向「坑壁露出来的岩土色」靠拢，否则绿地飞绿块、
      // 冰盖飞白块会融进背景，看着像"没有实体碎石、只有特效"。
      // 海面更糟：海底壳层是深蓝的，飞出来的石块和海面同色，闪光一灭就整片消失，
      // 爆裂只剩 0.3 秒。目标色取浅暖岩土色（不是原来的深褐），把深色石块提亮。
      chunk.landColor = crust?.color
        ? crust.color.clone()
        : new THREE.Color(CHUNK_COLORS[chunk.colorIdx]);
      chunk.color = chunk.landColor.clone().lerp(
        new THREE.Color(EJECTA.flightTint),
        EJECTA.flightColorContrast,
      );
      chunk.age = 0;
      chunk.burst = burst;

      this._setChunkColor(slot, chunk.color);
      burst.count += 1;
      burst.massSpawned += chunk.mass;
    }
    this._flushChunks();
    this._writeChunkMatrices();

    this.lastBurst = burst;
    this.bursts.push(burst);
    while (this.bursts.length > 8) this.bursts.shift();
  }

  _claimChunk() {
    const total = this.chunks.length;
    for (let n = 0; n < total; n += 1) {
      const i = (this._chunkCursor + n) % total;
      if (!this.chunks[i].active) {
        this._chunkCursor = (i + 1) % total;
        return i;
      }
    }
    const i = this._chunkCursor;
    this._chunkCursor = (i + 1) % total;
    return i;
  }

  /**
   * 腾实例位：新爆发前若剩余槽位不足，把"最该落地"的在飞碎石提前放回地表。
   * 之前池满时直接 break，新爆炸连一块都喷不出来（表现为碎石凭空消失）。
   * 回收顺序：已过保持时间 → 年龄最大 → 飞得最远，保证回收的是观众早看腻的那批。
   * @returns {number} 实际回收数量
   */
  _makeRoom(need) {
    const free = this.freeSlots();
    if (free >= need) return 0;
    const debt = Math.min(need - free, this.chunks.length);

    const list = [];
    for (let i = 0; i < this.chunks.length; i += 1) {
      const c = this.chunks[i];
      if (c.active) list.push({ i, c });
    }
    list.sort((a, b) => {
      const aPast = a.c.age >= (a.c.orbitHold ?? EJECTA.orbitDecayStart) ? 1 : 0;
      const bPast = b.c.age >= (b.c.orbitHold ?? EJECTA.orbitDecayStart) ? 1 : 0;
      if (aPast !== bPast) return bPast - aPast;
      if (b.c.age !== a.c.age) return b.c.age - a.c.age;
      return b.c.pos.lengthSq() - a.c.pos.lengthSq();
    });

    let n = 0;
    for (const { i, c } of list) {
      if (n >= debt) break;
      const r = c.pos.length() || 1;
      const dir = this._dir.copy(c.pos).multiplyScalar(1 / r);
      this._land(i, c, dir, true); // 静默回收：不触发落地震屏
      n += 1;
    }
    return n;
  }

  /* ---------------- 每帧（只积分飞行段） ---------------- */

  update(dt) {
    if (!this.planet) return;
    const t0 = performance.now();
    this.root.visible = this.planet.group ? this.planet.group.visible : true;
    if (!this.root.visible) {
      this.updateMs = this.updateMs * 0.9 + (performance.now() - t0) * 0.1;
      return;
    }

    // 维持地表碎石密度：被炸走的石头变成飞行/落地实体，地表由后台实例位慢慢补齐。
    if (this.fragments && typeof this.fragments.updateCrust === 'function') {
      this.fragments.updateCrust(dt, this.planet);
    }

    const g = this.gravity;
    const dragBase = this.drag;
    this.landCooldown = Math.max(0, this.landCooldown - dt);

    // 镜头在本地坐标系里的位置（parent 跟着星球自转，chunk.pos 是本地坐标）
    this._camReady = false;
    if (this.camera && this.parent) {
      this._camLocal.copy(this.camera.position);
      this.parent.worldToLocal(this._camLocal);
      this._camReady = true;
    }
    // 地上待搬碎片数：达到上限就暂时不放行落地，让天上的碎石继续绕行。
    // 破坏度低频刷新：星球被挖空后，地上的碎石会被小人搬走补坑，
    // damageVolume 随之下降，环绕块才逐步放行落地。
    this._damageTick = Math.max(0, this._damageTick - dt);
    if (this._damageTick <= 0) {
      this._damageTick = 0.4;
      this._refreshDamage();
    }
    const queued = this.fragments && typeof this.fragments.claimable === 'function'
      ? this.fragments.claimable().length
      : 0;
    // 星球越空，地上允许待搬的越少 → 更多碎石留在天上环绕，而不是排队落地。
    const queueMax = Math.max(2, Math.round(
      EJECTA.landQueueMax * (1 - this.damageRatio * EJECTA.damageQueueCut),
    ));
    const gateOpen = queued < queueMax;
    let dirty = false;

    for (let i = 0; i < this.chunks.length; i += 1) {
      const c = this.chunks[i];
      if (!c.active) continue;
      c.age += dt;

      const r = c.pos.length();
      const dir = this._dir.copy(c.pos).multiplyScalar(1 / Math.max(r, 1e-6));

      // 环绕块先稳定绕行，超过各自的保持时间后阻力渐进加大，螺旋落地而不是到时限瞬移；
      // orbitHold 随质量变化：重块更早衰减落地，轻块绕得更久（质量→落点）。
      const decayStart = c.orbitHold ?? EJECTA.orbitDecayStart;
      const extra = c.orbit && c.age > decayStart
        ? Math.min(EJECTA.orbitDecayRate, (c.age - decayStart) * EJECTA.orbitDecayRate * 0.6)
        : 0;
      if (c.orbit) {
        // 真实二体运动：只受平方反比引力，轨道自然是椭圆 —— 近地点快、远地点慢，
        // 高度也在变（开普勒第二定律）。垂直方向不再用弹簧硬锁，否则会持续
        // 给系统注入/抽走能量，轨道被拉大后飞出镜头。
        const rH = Math.hypot(c.pos.x, c.pos.z);
        if (rH > 1e-6) {
          const nx = c.pos.x / rH;
          const nz = c.pos.z / rH;
          const rho = Math.max(Math.hypot(rH, c.pos.y), 1e-6);
          const inv3 = 1 / (rho * rho * rho);
          // 平方反比引力 a = μ/ρ²，水平/垂直分量各取投影。
          const gH = this.mu * rH * inv3;
          c.vel.x -= gH * nx * dt;
          c.vel.z -= gH * nz * dt;
          c.vel.y -= this.mu * c.pos.y * inv3 * dt;

          // 远轨软边界：兜底把任何超出可视范围的碎块拉回星球附近。
          const rNow = c.pos.length();
          const rSoft = EJECTA.maxOrbitR * PLANET_RADIUS;
          if (rNow > rSoft) {
            const pull = EJECTA.orbitBoundK * (rNow - rSoft) / rSoft;
            c.vel.addScaledVector(dir, -pull * dt);
          }

          // 入轨引导：前 orbitFreeTime 秒完全自由飞（真正的炸裂纷飞 + 引力弯轨），
          // 之后引导强度从 0 平滑升到 1，把石块缓缓收进「各自的」目标轨道，
          // 而不是到点一刀切把所有速度设成一样（那正是"同一轨道没层次"的根因）。
          if (c.age < EJECTA.orbitSettleTime) {
            const free = EJECTA.orbitFreeTime;
            const guide = free > 0 && c.age < free
              ? 0
              : Math.min(1, (c.age - free) / Math.max(1e-3, EJECTA.orbitSettleTime - free));
            if (guide > 0) {
              this._ringRad.set(nx, 0, nz);
              const lane = c.orbitLane ?? EJECTA.orbitLift;
              const rhoTarget = this.planet.surfaceRadius(this._ringRad) + c.sy * 0.45 + lane * this.R;
              const targetR = Math.sqrt(Math.max(1e-4, rhoTarget * rhoTarget - c.orbitY * c.orbitY));
              const vr = c.vel.x * nx + c.vel.z * nz;
              const aR = ((targetR - rH) * EJECTA.terrainFollowK - vr * EJECTA.terrainFollowDamp) * guide;
              c.vel.x += aR * nx * dt;
              c.vel.z += aR * nz * dt;
              // 高度层：渐进收进本层，之后交给引力自由振荡。
              const ay = ((c.orbitY - c.pos.y) * EJECTA.ringPlaneK - c.vel.y * EJECTA.ringPlaneDamp) * guide;
              c.vel.y += ay * dt;
              const tx = -nz * (c.orbitSign || 1);
              const tz = nx * (c.orbitSign || 1);
              const vt = c.vel.x * tx + c.vel.z * tz;
              const wantVt = Math.sqrt(Math.max(0, this.mu / Math.max(targetR, 1e-6))) * (c.orbitK || 1);
              const dVt = clamp((wantVt - vt) * EJECTA.terrainTangentK * dt, -wantVt * 0.15, wantVt * 0.15) * guide;
              c.vel.x += tx * dVt;
              c.vel.z += tz * dVt;
            }
          } else if (!c.orbitLocked) {
            // 过渡结束：不再把所有块设成同一个圆速度。只做一次温和的径向阻尼，
            // 让轨道稳定下来，同时保留各自的半径/偏心率/高度 → 速度随半径分层。
            c.orbitLocked = true;
            const vr = c.vel.x * nx + c.vel.z * nz;
            c.vel.x -= nx * vr * EJECTA.orbitLockRadialDamp;
            c.vel.z -= nz * vr * EJECTA.orbitLockRadialDamp;
            c.vel.y *= 1 - EJECTA.orbitLockVerticalDamp;
          }
        }
      } else {
        c.vel.addScaledVector(dir, -g * dt);
      }
      c.vel.multiplyScalar(Math.exp(-(dragBase + extra) * dt));
      c.pos.addScaledVector(c.vel, dt);

      c.rot.x += c.rate.x * dt;
      c.rot.y += c.rate.y * dt;
      c.rot.z += c.rate.z * dt;

      const nr = c.pos.length();
      const floor = this.planet.surfaceRadius(dir) + c.sy * 0.45;
      // 只有真正擦到地表才考虑落地。陨石不再因为"飘太远 / 绕太久 / 圈数太多"
      // 被强制落地或抹掉 —— 椭圆轨道被引力束缚，会一直环绕，飞远了也会回来。
      // 地上石头的来源交给非环绕块（抛物落地），环绕块长期的留在天上。
      if (nr <= floor) {
        const blocked = c.orbit && (this.landCooldown > 0
          || c.age < (c.orbitHold ?? EJECTA.orbitDecayStart) || !gateOpen);
        if (blocked) {
          this._reorbit(c, dir, floor);
        } else {
          this._land(i, c, dir);
          if (c.orbit) this.landCooldown = EJECTA.landInterval;
          dirty = true;
          continue;
        }
      }

      this._q.setFromEuler(c.rot);
      // 近距收敛：飞行段石块被放大了好几倍，默认机位离地表只有 2.6，
      // 石块飞到镜头跟前时会在画面上糊成一面墙，把「从坑里炸出来」整个盖住。
      // 按到镜头的距离等比缩小 → 屏幕上视角大小保持不变，飞过镜头也不遮挡画面。
      let near = 1;
      if (this._camReady) {
        near = Math.min(1, Math.max(EJECTA.nearShrinkMin, c.pos.distanceTo(this._camLocal) / EJECTA.nearShrinkDist));
      }
      this._s.set(c.sx * near, c.sy * near, c.sz * near);
      this._m.compose(c.pos, this._q, this._s);
      this._setChunkMatrix(i, this._m);
      dirty = true;
    }
    if (dirty) this._flushChunks();

    const ms = performance.now() - t0;
    this.updateMs = this.updateMs * 0.92 + ms * 0.08;
  }

  /**
   * 擦地但未获放行：抬回高空、重新切入自己的平行圆环。
   * 环绕块保持环层高度与绕行方向回轨；非环绕块沿用惯性切向。
   */
  _reorbit(c, dir, floor) {
    c.reorbits = (c.reorbits || 0) + 1;
    if (c.orbit) {
      // 回轨：保持绕行方向与当前经度，只补切向速度 + 一点径向抬升让它重新浮起；
      // 不重置位置、也不硬摆到赤道高度，避免看起来像"瞬移"。
      const rH = Math.hypot(c.pos.x, c.pos.z);
      const nx = rH > 1e-6 ? c.pos.x / rH : 1;
      const nz = rH > 1e-6 ? c.pos.z / rH : 0;
      // 擦地回轨：速度按 μ/ρ 的圆速度给，再叠一点径向抬升，重新张开椭圆。
      const vCirc = Math.sqrt(Math.max(0, this.mu / Math.max(rH, 1e-6)));
      const sign = c.orbitSign || 1;
      const radial = this._ringRad.set(nx, 0, nz);
      const tangent = this._ringTan.set(-nz * sign, 0, nx * sign);
      c.vel.copy(tangent).multiplyScalar(vCirc * EJECTA.reorbitSpeed * (0.98 + this.rng() * 0.04))
        .addScaledVector(radial, vCirc * 0.28); // 径向抬升：把近地点抬离地表，避免每圈都擦地
      c.vel.y = Math.max(c.vel.y, vCirc * 0.05); // 轻微上抬，交给环层弹簧收敛
      c.orbitDir = tangent.clone();
      return;
    }
    const lift = floor + EJECTA.reorbitLift * this.R;
    // 只在第一次回轨时固化切向方向（来自 flightAz 随机），之后复用，避免每帧乱跳。
    if (!c.orbitDir) {
      this._v.copy(c.vel).addScaledVector(dir, -c.vel.dot(dir));
      if (this._v.lengthSq() < 1e-8) {
        this._t1.set(0, 1, 0).cross(dir);
        if (this._t1.lengthSq() < 1e-8) this._t1.set(1, 0, 0).cross(dir);
        this._v.copy(this._t1);
      }
      c.orbitDir = this._v.clone().normalize();
    }
    const tan = this._v.copy(c.orbitDir).addScaledVector(dir, -c.orbitDir.dot(dir));
    if (tan.lengthSq() < 1e-6) {
      this._t1.set(0, 1, 0).cross(dir);
      if (this._t1.lengthSq() < 1e-8) this._t1.set(1, 0, 0).cross(dir);
      tan.copy(this._t1);
    }
    tan.normalize();
    c.pos.copy(dir).multiplyScalar(lift);
    // 该半径的圆轨道速度 v = sqrt(g·r)（常数向心加速度模型）
    const vCirc = Math.sqrt(Math.max(0, this.gravity * lift));
    c.vel.copy(tan).multiplyScalar(vCirc * EJECTA.reorbitSpeed * (0.95 + this.rng() * 0.1))
      .addScaledVector(dir, vCirc * 0.12); // 一点径向抬升，张开新轨道
  }

  /**
   * 落地：交给 Fragments 变成贴地持久实体（可拾取搬运）。
   * 实体池满时保留在本层（静止实例），不消失、不覆盖别的碎石。
   */
  _land(index, c, dir, silent = false) {
    c.active = false;
    if (c.burst) c.burst.landed += 1;

    // 碎石真的砸回地表：接进统一 surfaceImpact 管线（星球 Q 弹 + 轻震 + 接地特效）。
    // Game 侧按 fragmentCooldown 节流，几十块碎石同时落地不会把屏幕震散。
    if (this.bus && !silent) {
      this.bus.emit('surfaceImpact', {
        dir: dir.clone(),
        power: clamp(0.3 + (c.mass ?? 0) * 5, 0.3, 0.7),
        kind: 'fragment',
      });
    }

    let item = null;
    if (this.fragments) {
      // 沿用飞行时的形状变体与缩放：落地后是同一块石头，而不是"换了个模型"。
      const variant = this._variantOf(index);
      item = this.fragments.placeAt(
        dir,
        c.sy / EJECTA.flightVisualScale,
        variant.geo,
        this.fragments.matFor(c.landColor || c.color),
        this.planet,
        {
          x: c.sx / EJECTA.flightVisualScale,
          y: c.sy / EJECTA.flightVisualScale,
          z: c.sz / EJECTA.flightVisualScale,
        },
        { mass: c.mass, yaw: c.rot.y + c.rot.x * 0.5, crustId: c.crustId },
      );
    }
    if (item) {
      this._setChunkMatrix(index, this._zero);
      this.converted += 1;
      this.massConverted += c.mass ?? 0;
      if (c.burst) {
        c.burst.converted += 1;
        c.burst.massConverted += c.mass ?? 0;
      }
      return;
    }

    // 兜底：Fragments 池满 → 原地静止（与地形贴合），等 reset 清理
    const normal = this.planet.surfaceNormal(dir, this._v);
    this._q.setFromUnitVectors(UP, normal.lengthSq() > 1e-8 ? normal : dir);
    this._s.set(c.sx, c.sy, c.sz).divideScalar(EJECTA.flightVisualScale);
    this._v.copy(dir).multiplyScalar(this.planet.surfaceRadius(dir) + this._s.y * 0.45);
    this._m.compose(this._v, this._q, this._s);
    this._setChunkMatrix(index, this._m);
    this.overflow += 1;
  }

  _writeChunkMatrices() {
    // 与 update 同一条近距收敛，避免新生石块第一帧以全尺寸糊在镜头前
    let camReady = false;
    if (this.camera && this.parent) {
      this._camLocal.copy(this.camera.position);
      this.parent.worldToLocal(this._camLocal);
      camReady = true;
    }
    for (let i = 0; i < this.chunks.length; i += 1) {
      const c = this.chunks[i];
      if (!c.active) continue;
      let near = 1;
      if (camReady) {
        near = Math.min(1, Math.max(EJECTA.nearShrinkMin, c.pos.distanceTo(this._camLocal) / EJECTA.nearShrinkDist));
      }
      this._q.setFromEuler(c.rot);
      this._s.set(c.sx * near, c.sy * near, c.sz * near);
      this._m.compose(c.pos, this._q, this._s);
      this._setChunkMatrix(i, this._m);
    }
    this._flushChunks();
  }

  /* ---------------- 清理 / 诊断 ---------------- */

  clear() {
    for (let i = 0; i < this.chunks.length; i += 1) {
      this.chunks[i].active = false;
      this._setChunkMatrix(i, this._zero);
    }
    this._flushChunks();
    this.bursts.length = 0;
    this.lastBurst = null;
    this._chunkCursor = 0;
    this.converted = 0;
    this.massConverted = 0;
      this.overflow = 0;
      this.landCooldown = 0;
      this.damage = 0;
      this.damageRatio = 0;
      this._damageTick = 0;
    }

  stats() {
    return {
      bursts: this.bursts.map((b) => ({ ...b })),
      flying: this.flyingCount(),
      flyingMass: this.flyingMass(),
      converted: this.converted,
      massConverted: this.massConverted,
      overflow: this.overflow,
      damage: this.damage,
      damageRatio: this.damageRatio,
      updateMs: this.updateMs,
      pools: { chunks: EJECTA.poolMax },
      crust: this.fragments && typeof this.fragments.crustStats === 'function'
        ? this.fragments.crustStats() : null,
      instanced: this.chunkMesh.isInstancedMesh === true,
      velScale: this.velScale,
      gravity: this.gravity,
    };
  }

  debug() {
    return {
      flying: this.flyingCount(),
      flyingMass: this.flyingMass(),
      converted: this.converted,
      massConverted: this.massConverted,
      overflow: this.overflow,
      updateMs: this.updateMs,
      instanced: this.chunkMesh.isInstancedMesh === true,
      chunkPool: EJECTA.poolMax,
      last: this.lastBurst,
    };
  }
}
