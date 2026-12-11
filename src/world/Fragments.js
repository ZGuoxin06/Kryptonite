import * as THREE from 'three';
import { FRAGMENT_PHYSICS, IMPACT_FEEDBACK, ORBIT_GRAVITY, PLANET_RADIUS, SURFACE_CRUST } from '../core/config.js';


/** 破坏产生的缺口，等待小人修补 */
export class Crater {
  constructor(dir, radius, depth) {
    this.dir = dir;
    this.radius = radius;
    this.depth = depth;
  }
}

/**
 * 轨道碎片：破坏产生，沿中心引力走椭圆轨道，等待小人回收。
 * 不再用 lerp 飞出 + 绕 Y 轴恒速公转；每颗碎片有自己的速度矢量，
 * 起跳速度按 vis-viva 给到目标轨道高度，之后只受软化中心引力。
 */

const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
const _acc = new THREE.Vector3();
const _radial = new THREE.Vector3();
const _t1 = new THREE.Vector3();
const _t2 = new THREE.Vector3();
const _tangent = new THREE.Vector3();
const _normal = new THREE.Vector3();
const _tangentVel = new THREE.Vector3();
const _groundDir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _placeNormal = new THREE.Vector3();
const _planeNormal = new THREE.Vector3(0, 0, 1);
const _blastDir = new THREE.Vector3();
const _rollAxis = new THREE.Vector3();

export class Fragments {
  constructor(max = 60, bus = null, planet = null) {
    this.group = new THREE.Group();
    this.items = [];
    // 爆炸请求队列：达到上限时排队，空出位置再补生成，保证炸多少就有多少实体
    this.pending = [];
    this.max = max;
    this.bus = bus;
    // 有星球时碎片从「炸出来的坑底」起跳，而不是固定球面上方
    this.planet = planet;
    // 粘土碎块：三种带棱角的碎石几何 + 四档土色，尺寸在 spawn 时随机
    this.geos = [1, 2, 3, 4, 5].map((salt) => makeClayChunk(salt));
    this.mats = ['#b98a63', '#ad7d57', '#c4946e', '#a2764f'].map(
      (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.42, metalness: 0.04, flatShading: true }),
    );
    this.crust = null; // 地表碎石壳层：由 Ejecta 注入共享几何后初始化
    // 被炸出的土块颜色跟它原本所在的地表一致（草地绿/海洋蓝/冰盖白），
    // 这里按颜色缓存材质，避免每块土都新建一份 MeshStandardMaterial。
    this.colorMats = new Map();
    this._initContactShadows();
  }

  /** 接触阴影：所有静止落地的石块脚下贴一个软暗圆片，一个 InstancedMesh 合批 */
  _initContactShadows() {
    // 程序化径向渐变贴图：中心不透明、边缘全透明
    const size = 64;
    const cv = typeof document !== 'undefined' ? document.createElement('canvas') : null;
    if (cv) {
      cv.width = cv.height = size;
      const ctx = cv.getContext('2d');
      const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
      g.addColorStop(0, 'rgba(0,0,0,0.62)');
      g.addColorStop(0.45, 'rgba(0,0,0,0.34)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
    }
    const mat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      side: THREE.DoubleSide,
      alphaMap: cv ? new THREE.CanvasTexture(cv) : null,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mat, this.max);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    mesh.name = 'fragment-contact-shadows';
    this.contactShadows = mesh;
    this.group.add(mesh);
    this._csM = new THREE.Matrix4();
    this._csQ = new THREE.Quaternion();
    this._csP = new THREE.Vector3();
    this._csS = new THREE.Vector3();
    this._csN = new THREE.Vector3();
    this._csZero = new THREE.Matrix4().makeScale(0, 0, 0);
  }

  /** 每帧同步接触阴影到静止落地的石块脚下 */
  _syncContactShadows() {
    const mesh = this.contactShadows;
    if (!mesh) return;
    let n = 0;
    for (const f of this.items) {
      if (n >= this.max) break;
      if (f.dead || !f.resting || f.phase === 'gather' || f.solid === false) {
        mesh.setMatrixAt(n, this._csZero);
        n += 1;
        continue;
      }
      const d = f.dir;
      const nrm = this._csN.copy(d);
      if (this.planet && typeof this.planet.surfaceNormal === 'function') {
        this.planet.surfaceNormal(d, nrm);
      }
      nrm.normalize();
      // 贴片中心略低于石块底面，避免与石块穿插；沿法线抬起一丝防止 z-fighting
      let floor = PLANET_RADIUS * 1.02;
      if (this.planet && typeof this.planet.surfaceRadius === 'function') {
        floor = this.planet.surfaceRadius(d);
      }
      this._csP.copy(d).multiplyScalar(floor + 0.004);
      this._csQ.setFromUnitVectors(_planeNormal, nrm);
      // 阴影范围略大于石块落地面积，越大的石块影子越大
      const foot = Math.max(f.size, (f.mesh?.scale?.x ?? f.size) * 0.9);
      const s = foot * 2.6;
      this._csS.set(s, s, 1);
      this._csM.compose(this._csP, this._csQ, this._csS);
      mesh.setMatrixAt(n, this._csM);
      n += 1;
    }
    // 剩余槽位清零
    for (; n < this.max; n += 1) mesh.setMatrixAt(n, this._csZero);
    mesh.instanceMatrix.needsUpdate = true;
  }

  matFor(color) {
    if (!color) return this.mats[0];
    const hex = typeof color.getHex === 'function' ? color.getHex() : color;
    let mat = this.colorMats.get(hex);
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.42, metalness: 0.04, flatShading: true });
      this.colorMats.set(hex, mat);
    }
    return mat;
  }

  /* ---------------- 星球实体碎石层 ----------------
   * 从表面到球心，每一层都是真实碎石块，不是贴图也不是特效。
   * 挖开多深就露出多深的石头；爆炸时 takeCrust() 把命中处的石头直接抛飞，
   * 同一块石头（几何/颜色/尺寸/朝向/身份）贯穿 星球 → 太空 → 落地。
   * InstancedMesh 只用来省 draw call，每块石头有独立 slot 身份。
   */

  /** 第 layer 层的块数：半径越小块越少，密度大致恒定 */
  _crustLayerCount(layer) {
    const cfg = SURFACE_CRUST;
    const r = PLANET_RADIUS - layer * cfg.layerStep;
    if (r < PLANET_RADIUS * 0.08) return 0;
    return Math.max(6, Math.round(cfg.count * (r / PLANET_RADIUS) ** 2));
  }

  initCrust(ejecta, planet = this.planet) {
    this.clearCrust();
    if (!ejecta || !ejecta.variants || !ejecta.variants.length) return;
    const cfg = SURFACE_CRUST;
    const variants = ejecta.variants;
    let total = 0;
    for (let layer = 0; layer < cfg.layers; layer += 1) total += this._crustLayerCount(layer);
    const per = Math.ceil(total / variants.length);
    const meshes = variants.map((v, vi) => {
      const mesh = new THREE.InstancedMesh(v.geo, ejecta.chunkMaterial, per);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.name = `planet-crust-${vi}`;
      // 土块藏在地表之下：地表是完整的草地/海洋，不铺散石。
      // 被炸出的土块由 Ejecta 的飞行实例渲染，落地后由 placeAt 独立 Mesh 渲染。
      mesh.visible = false;
      this.group.add(mesh);
      return mesh;
    });
    this.crust = {
      slots: [],
      meshes,
      perVariant: per,
      colors: ejecta.materials.map((m) => new THREE.Color(m.color)),
      freeInstances: [],
      nextInstance: 0,
      nextId: 0,
      layerCursor: new Array(cfg.layers).fill(0),
      lastRefresh: typeof performance !== 'undefined' ? performance.now() : Date.now(),
      lastRefill: 0,
      takenTotal: 0,
      exposedCount: 0,
      _m: new THREE.Matrix4(),
      _q: new THREE.Quaternion(),
      _qYaw: new THREE.Quaternion(),
      _s: new THREE.Vector3(),
      _p: new THREE.Vector3(),
      _zero: new THREE.Matrix4().makeScale(0, 0, 0),
    };
    for (let layer = 0; layer < cfg.layers; layer += 1) {
      const n = this._crustLayerCount(layer);
      for (let k = 0; k < n; k += 1) this._spawnCrustSlot(layer, planet);
    }
    this._refreshCrust(planet);
    this._flushCrust();
  }

  clearCrust() {
    if (!this.crust) return;
    for (const mesh of this.crust.meshes) this.group.remove(mesh);
    this.crust = null;
  }

  /** 在指定深度层生成一块实体碎石，占用一个实例位（征用过的实例位优先回收） */
  _spawnCrustSlot(layer, planet = this.planet) {
    const c = this.crust;
    if (!c) return null;
    const cfg = SURFACE_CRUST;
    let instance;
    if (c.freeInstances.length) {
      instance = c.freeInstances.pop();
    } else {
      if (c.nextInstance >= c.perVariant * c.meshes.length) return null;
      instance = c.nextInstance;
      c.nextInstance += 1;
    }
    const variant = (instance / c.perVariant) | 0;
    const idx = instance % c.perVariant;

    // 每层按 Fibonacci 球均匀铺开，层间相位错开 —— 挖开后不会看到整齐的柱子。
    const layerN = Math.max(1, this._crustLayerCount(layer));
    const k = c.layerCursor[layer]++;
    const y = 1 - (((k + 0.5) % layerN) / layerN) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = (k + layer * 0.61803398875) * Math.PI * (3 - Math.sqrt(5));
    const dir = new THREE.Vector3(Math.cos(theta) * r, y, Math.sin(theta) * r);
    if (dir.lengthSq() < 1e-6) dir.set(0, 1, 0);
    dir.normalize();

    const size = cfg.minSize + Math.pow(Math.random(), 1.6) * (cfg.maxSize - cfg.minSize);
    const slot = {
      id: c.nextId++,
      dir,
      layer,
      depth: layer * cfg.layerStep, // 埋藏深度：0 = 紧邻地表之下
      variant,
      idx,
      size,
      sx: size * (0.8 + Math.random() * 0.45),
      sy: size * (0.62 + Math.random() * 0.5),
      sz: size * (0.8 + Math.random() * 0.45),
      yaw: Math.random() * TAU,
      colorIdx: (Math.random() * c.colors.length) | 0,
      color: null, // 被征用时才按原始地表/地层取色
      exposed: false, // 不再常态显露；沿用字段只是兼容统计
      taken: false,
    };
    c.slots.push(slot);
    return slot;
  }

  /** 土块埋在地表之下，平时不渲染；飞行/落地分别由 Ejecta 与 placeAt 负责。 */
  _writeCrustSlot() {}

  /**
   * 星球表面保持完整：土块不会因为挖掘而显露到坑壁上。
   * 坑壁是 Planet 的真实高度场断面（草地/泥土/岩石断面），不是贴满碎石。
   * 土块只在被爆炸「剥离」时才从地表下方现身并飞出去。
   */
  _refreshCrust() {
    if (this.crust) this.crust.exposedCount = 0;
  }

  /** 地表不渲染散石：飞行实例与落地实体各自负责上传矩阵，这里无需刷新。 */
  _flushCrust() {}

  /**
   * 爆炸征用：取命中处最近、最浅的实体石头（刚被挖开的坑壁优先）。
   * 返回的 slot 自带几何变体/颜色/尺寸/朝向，Ejecta 直接沿用它们抛飞。
   */
  takeCrust(dir, count, planet = this.planet) {
    const c = this.crust;
    if (!c || !dir || count <= 0) return [];
    // 先按最新高度场刷新，保证刚炸开的那一层已经显露出来
    this._refreshCrust(planet);
    const list = [];
    for (const s of c.slots) {
      if (s.taken) continue;
      const ang = Math.acos(clamp(s.dir.dot(dir), -1, 1));
      // 命中处优先；同距离下浅层优先（先炸掉地表那层土）
      list.push({ s, score: ang + s.depth * 0.12 });
    }
    list.sort((a, b) => a.score - b.score);
    const chosen = [];
    while (chosen.length < count) {
      if (!list.length) {
        // 实体块耗尽（极端连炸）：就地补一层，仍是先有石头再飞，不是凭空生成飞行特效
        let added = 0;
        for (let k = 0; k < SURFACE_CRUST.refillBatch && chosen.length + added < count; k += 1) {
          const s = this._spawnCrustSlot(0, planet);
          if (!s) break;
          added += 1;
          list.push({ s, score: Math.acos(clamp(s.dir.dot(dir), -1, 1)) });
        }
        if (!added) break;
        list.sort((a, b) => a.score - b.score);
      }
      const { s } = list.shift();
      s.taken = true;
      // 土块被剥离的瞬间取它原本所在位置的颜色：草地绿、海洋蓝、冰盖白，
      // 越深越混岩灰。整块从地下现身 → 飞行 → 落地始终是这一个颜色。
      s.color = planet && typeof planet.surfaceColorAt === 'function'
        ? planet.surfaceColorAt(s.dir, s.depth)
        : new THREE.Color(c.colors[s.colorIdx]);
      c.takenTotal += 1;
      chosen.push(s);
      // 实例位留给日后补充，但 slot 身份随石头进入飞行态
      c.freeInstances.push(s.variant * c.perVariant + s.idx);
      const at = c.slots.indexOf(s);
      if (at >= 0) c.slots.splice(at, 1);
    }
    this._flushCrust();
    return chosen;
  }

  /** 低频维持显露状态与实体密度；只改地表实例，不碰飞行中的碎石。
   *  用真实时钟而不是帧累计：低帧率下坑壁的石头也会按时露出来。 */
  updateCrust(dt, planet = this.planet) {
    const c = this.crust;
    if (!c) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - c.lastRefresh >= SURFACE_CRUST.refreshInterval * 1000) {
      c.lastRefresh = now;
      this._refreshCrust(planet);
    }
    if (now - c.lastRefill >= SURFACE_CRUST.refillInterval * 1000) {
      c.lastRefill = now;
      if (c.slots.length < SURFACE_CRUST.refillAt) {
        for (let k = 0; k < SURFACE_CRUST.refillBatch; k += 1) {
          this._spawnCrustSlot((Math.random() * SURFACE_CRUST.layers) | 0, planet);
        }
      }
    }
    this._flushCrust();
  }

  crustStats() {
    const c = this.crust;
    if (!c) return null;
    return {
      total: c.slots.length + c.takenTotal,
      exposed: c.exposedCount,
      taken: c.takenTotal,
      capacity: c.perVariant * c.meshes.length,
    };
  }

  /**
   * 破坏碎片：沿受击点炸开，按中心引力走椭圆轨道。
   * opts.power（0.4–1）放大散射锥、初速与体积；opts.spread 控制锥角。
   */
  /** 只登记爆炸请求，每一块都会排队生成，绝不被 MAX_FRAGMENTS 悄悄丢掉 */
  spawn(dir, count, opts = {}) {
    for (let i = 0; i < count; i++) {
      this.pending.push({ dir: dir.clone(), opts: { ...opts } });
    }
    this._flushPending();
  }

  _flushPending() {
    while (this.pending.length && this.items.length < this.max) {
      this._spawnOne(this.pending.shift());
    }
  }

  /** 真正生成一颗实体碎片；保留同事做的坑底抬高、爆炸弹道与棱角几何 */
  _spawnOne({ dir, opts }) {
    const power = Math.min(1, Math.max(0.4, opts.power ?? 1));
    const spread = (opts.spread ?? 0.35) * (0.8 + 0.45 * power);
    const mu = ORBIT_GRAVITY.mu;

    {
      // 大小不一致：0.007–0.035R（整体再碎一档，原来最大块近 0.06R，看着像整块石头）
      // 以小土块为主：随机值做幂次偏移，大多数块 0.005–0.02R，只留少量稍大的
      const size =
        PLANET_RADIUS *
        (0.007 + Math.pow(Math.random(), 2.4) * 0.028) *
        (0.85 + 0.35 * power);
      const sizeNorm = Math.min(1, size / (PLANET_RADIUS * 0.075));
      const lightness = 1 - sizeNorm;
      // 小块轻、飞得快而远；大块重、飞得慢而近
      const speedFactor = 0.65 + lightness * 1.0 + power * 0.15;
      const mesh = new THREE.Mesh(
        this.geos[(Math.random() * this.geos.length) | 0],
        this.mats[(Math.random() * this.mats.length) | 0],
      );
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.scale.set(
        size * (0.82 + Math.random() * 0.5),
        size * (0.6 + Math.random() * 0.5),
        size * (0.82 + Math.random() * 0.5),
      );
      // 土块质量 ∝ 体积；冲量按迎风面积(m^(2/3))给，所以加速度 ∝ m^(-1/3)
      const mass = Math.max(
        1e-6,
        FRAGMENT_PHYSICS.density * mesh.scale.x * mesh.scale.y * mesh.scale.z,
      );
      const refMass = FRAGMENT_PHYSICS.density * FRAGMENT_PHYSICS.refSize ** 3;

      // 四散：以受击方向为中心撒开一个锥，越小的块散得越开
      const cone = spread * (1.15 - 0.45 * sizeNorm);
      const d = dir
        .clone()
        .add(
          new THREE.Vector3(
            (Math.random() - 0.5) * 2 * cone,
            (Math.random() - 0.5) * 2 * cone,
            (Math.random() - 0.5) * 2 * cone,
          ),
        )
        .normalize();

      // 碎裂起点精确落在命中点 dir 上：所有石块都从这里崩开，
      // 只留极小抖动避免完全重叠；散射锥只影响飞出去的方向。
      const spawnDir = dir
        .clone()
        .add(
          new THREE.Vector3(
            (Math.random() - 0.5) * 0.016,
            (Math.random() - 0.5) * 0.016,
            (Math.random() - 0.5) * 0.016,
          ),
        )
        .normalize();
      let r0 = PLANET_RADIUS + 0.05;
      if (this.planet && typeof this.planet.surfaceRadius === 'function') {
        r0 = Math.max(
          this.planet.surfaceRadius(spawnDir) + mesh.scale.y * 0.9 + 0.01,
          PLANET_RADIUS * 0.12,
        );
      }
      const targetRadius = Math.min(
        PLANET_RADIUS * (1.2 + speedFactor * 0.28 + Math.random() * 0.25 + power * 0.08),
        PLANET_RADIUS * 2.0,
      );
      const semiMajor = Math.max((r0 + targetRadius) * 0.5, r0 + PLANET_RADIUS * 0.05);
      const baseSpeed = Math.sqrt(Math.max(0, mu * (2 / r0 - 1 / semiMajor)));
      // 只允许在目标轨道速度附近轻微浮动：之前叠乘到 1.3 倍会把碎片甩到 4R 外，
      // 十几秒都不回来，也就完全看不到砸落地表的反馈。
      let speed = baseSpeed * (0.82 + Math.random() * 0.2);
      // 不超过逃逸速度，保证碎片最终会被吸回而不是飞出宇宙
      speed = Math.min(speed, Math.sqrt((2 * mu) / r0) * 0.9);

      _radial.copy(d);
      _t1.set(0, 1, 0).cross(_radial);
      if (_t1.lengthSq() < 1e-8) _t1.set(1, 0, 0).cross(_radial);
      _t1.normalize();
      _t2.crossVectors(_radial, _t1).normalize();
      const ang = Math.random() * TAU;
      _tangent
        .copy(_t1)
        .multiplyScalar(Math.cos(ang))
        .addScaledVector(_t2, Math.sin(ang))
        .normalize();

      // 爆炸/斩击给的是冲量 J，不是直接给速度：a = J/m。
      // 角度决定冲量方向与衰减：越靠炸点轴向越向外喷，越靠边缘越偏切向。
      const blastDir = opts.blastDir ? _blastDir.copy(opts.blastDir).normalize() : dir;
      const blastAngle = Math.acos(clamp(blastDir.dot(d), -1, 1));
      const edge = clamp(blastAngle / Math.max(0.08, spread), 0, 1);
      const isBoom = opts.skill === 'boom';
      const angular = 1 - FRAGMENT_PHYSICS.boomAngular * edge;
      const impulseSpeed =
        FRAGMENT_PHYSICS.impulse *
        (isBoom ? 1 : FRAGMENT_PHYSICS.slashImpulse) *
        power *
        angular *
        Math.pow(refMass / mass, FRAGMENT_PHYSICS.massExponent);
      const radialWeight = isBoom
        ? lerp(FRAGMENT_PHYSICS.boomRadialCenter, FRAGMENT_PHYSICS.boomRadialEdge, edge)
        : lerp(FRAGMENT_PHYSICS.slashRadialCenter, FRAGMENT_PHYSICS.slashRadialEdge, edge);
      const tangentWeight = Math.sqrt(Math.max(0, 1 - radialWeight * radialWeight));
      // 切向混入对应半径的圆轨道速度：冲量决定“飞多远”，引力接管“怎么绕回来”
      const orbitSpeed = Math.sqrt(mu / r0);
      const tangential = impulseSpeed * tangentWeight + orbitSpeed * FRAGMENT_PHYSICS.orbitMix;
      const vel = _radial.clone().multiplyScalar(impulseSpeed * radialWeight);
      vel.addScaledVector(_tangent, tangential);
      const escapeSpeed = Math.sqrt((2 * mu) / r0);
      if (vel.length() > escapeSpeed * FRAGMENT_PHYSICS.maxSpeed) {
        vel.setLength(escapeSpeed * FRAGMENT_PHYSICS.maxSpeed);
      }
      speed = vel.length();

      const item = {
        mesh,
        size,
        dir: d,
        radius: r0,
        vel,
        phase: 'fly',
        t: 0,
        flightDur: (0.55 + Math.random() * 0.25) / speedFactor,
        spinX: 0.6 + Math.random() * 1.2,
        spinY: 0.4 + Math.random() * 1.0,
        // 质量链：同一炸点冲量下小块加速度/速度更大，且轨道更高更远
        mass,
        invMass: 1 / mass,
        impulseSpeed,
        launchSpeed: speed,
        radialSpeed: impulseSpeed * radialWeight,
        tangentSpeed: tangential,
        blastAngle,
        radialWeight,
        // 石块躺在地表时球心要抬高约一个自身半高，不能半个埋进土里
        restOffset: mesh.scale.y * 0.9,
        sink: 0,
        solid: true,
        ownsMaterial: false,
        resting: false,
        grounded: false,
        groundTime: 0,
        claimed: false,
        dead: false,
      };

      mesh.position.copy(spawnDir).multiplyScalar(r0);
      this.group.add(mesh);
      this.items.push(item);
    }
  }

  /** 整球重聚：碎片边收缩边等长大的球面把它们吸收，像一块块拼回去 */
  gather(duration = 2.2) {
    for (const f of this.items) {
      if (f.dead || f.phase === 'gather') continue;
      f.phase = 'gather';
      f.gatherT = 0;
      f.gatherDur = duration * (0.9 + Math.random() * 0.15);
      f.gatherDir = f.mesh.position.clone().normalize();
      f.gatherR0 = f.mesh.position.length();
      f.gatherScale = f.mesh.scale.clone();
    }
  }

  /**
   * @param {number} dt
   * @param {object|null} planet 提供 surfaceRadius(dir) 的星球；碎片按真实地表回撞
   */
  update(dt, planet = null) {
    const steps = Math.max(1, Math.ceil(dt / ORBIT_GRAVITY.substep));
    const h = dt / steps;
    const mu = ORBIT_GRAVITY.mu;
    const eps2 = ORBIT_GRAVITY.soft * ORBIT_GRAVITY.soft;
    const fallbackGround = PLANET_RADIUS * 1.02;
    // 注意：surfaceRadius(dir) 接收单位方向；直接传位置向量会被内部的 qlen 再除一次，
    // 算出来的地表半径偏小，碎片就会直接穿过球面（此前“穿模”的根因）。
    const groundAt = (v, f = null) => {
      const lift = (f?.restOffset ?? 0) + PLANET_RADIUS * 0.006;
      if (!planet || typeof planet.surfaceRadius !== 'function') return fallbackGround + lift;
      _groundDir.copy(v).normalize();
      return planet.surfaceRadius(_groundDir) + lift;
    };

    for (const f of this.items) {
      if (f.dead) continue;
      f.t += dt;

      // 重聚：碎片缓缓向球心收，球面不断长大，碰到球面就被吸收
      if (f.phase === 'gather') {
        f.gatherT += dt;
        const k = Math.min(1, f.gatherT / f.gatherDur);
        const r = f.gatherR0 * (1 - 0.45 * k);
        f.mesh.position.copy(f.gatherDir).multiplyScalar(r);
        f.mesh.scale.copy(f.gatherScale).multiplyScalar(1 - 0.55 * k);
        f.mesh.rotation.x += dt * f.spinX * (1 - k);
        f.mesh.rotation.y += dt * f.spinY * (1 - k);
        // 重聚时星球从核心向外长大，球面扫过的碎片即被吸收
        const ballR = PLANET_RADIUS * (planet && planet.group ? planet.group.scale.x : 1) * 1.01;
        if (r <= ballR || k >= 1) f.dead = true;
        continue;
      }
      // fly 只是“刚炸出来还不能捡”的窗口，物理从第一帧就按轨道积分
      if (f.phase === 'fly' && f.t >= f.flightDur) f.phase = 'orbit';

      const pos = f.mesh.position;
      const vel = f.vel;
      let hitSpeed = 0;

      // 已经静止在地表的碎片：贴着地形等小人来捡；地形被炸低后重新下落
      if (f.resting) {
        const floorNow = groundAt(pos, f);
        if (pos.length() > floorNow + PLANET_RADIUS * 0.015) {
          f.resting = false;
        } else {
          pos.setLength(floorNow);
          f.dir.copy(pos).normalize();
          f.radius = floorNow;
          continue;
        }
      }

      // 贴地滚动：坡度大就顺着坡往下滑，坡缓且速度低才真正停住
      if (f.grounded) {
        const floor = groundAt(pos, f);
        pos.setLength(floor);
        _radial.copy(pos).normalize();
        f.dir.copy(_radial);
        f.radius = floor;
        const n =
          planet && typeof planet.surfaceNormal === 'function'
            ? planet.surfaceNormal(_radial, _normal)
            : _normal.copy(_radial);
        const gMag = mu / Math.max(1e-6, floor * floor);
        // 重力的坡面切向分量：真正的“往低处滚”
        _acc.copy(_radial).multiplyScalar(-gMag);
        _acc.addScaledVector(n, -_acc.dot(n));
        _tangentVel.copy(vel).addScaledVector(n, -vel.dot(n));
        _tangentVel.addScaledVector(_acc, dt);
        const speedT = _tangentVel.length();
        const decel = 0.55 * gMag * dt; // 滚动摩擦
        if (speedT <= decel) _tangentVel.set(0, 0, 0);
        else _tangentVel.multiplyScalar((speedT - decel) / speedT);
        vel.copy(_tangentVel);

        if (speedT > 0.02) {
          // 像球一样滚：转轴 = 法线 × 速度，转过的弧长 / 半径
          _rollAxis.crossVectors(n, vel);
          if (_rollAxis.lengthSq() > 1e-8) {
            _rollAxis.normalize();
            f.mesh.rotateOnWorldAxis(_rollAxis, (speedT * dt) / Math.max(1e-4, f.size * 0.9));
          }
        }

        const slope = Math.acos(clamp(n.dot(_radial), -1, 1));
        if (speedT < 0.03 && slope < 0.1) {
          f.groundTime = (f.groundTime || 0) + dt;
          if (f.groundTime > 0.35) {
            f.grounded = false;
            f.resting = true;
            f.landedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
            vel.set(0, 0, 0);
            // 停稳即可被捡：这块原来直接 continue，跳过了下面的 fly→orbit 切换，
            // 结果提前落定的碎石永远停在 fly 相，小人的 claimable() 一直看不到它们。
            if (f.phase === 'fly') f.phase = 'orbit';
          }
        } else {
          f.groundTime = 0;
        }
        continue;
      }

      for (let s = 0; s < steps; s++) {
        const r2 = pos.lengthSq();
        const soft = r2 + eps2;
        const invR3 = 1 / (soft * Math.sqrt(soft));
        _acc.copy(pos).multiplyScalar(-mu * invR3);

        // 半隐式 Euler：先更新速度再更新位置，固定子步长保证轨道稳定
        vel.addScaledVector(_acc, h);
        pos.addScaledVector(vel, h);

        const floor = groundAt(pos, f);
        if (pos.length() < floor) {
          _radial.copy(pos).normalize();
          // restOffset 已含半高，球心抬到这里才真正“躺”在地表上
          pos.setLength(floor);
          // 用高度场法线做斜向反弹：砸在坑壁/斜坡上会顺着坡面擦出去，而不是笔直弹回
          const n =
            planet && typeof planet.surfaceNormal === 'function'
              ? planet.surfaceNormal(_radial, _normal)
              : _normal.copy(_radial);
          const vn = vel.dot(n);
          if (vn < 0) {
            const impact = -vn;
            hitSpeed = Math.max(hitSpeed, impact); // 反弹前的撞击速度
            // 撞击越猛越“闷”：高速落地几乎不弹，低速才有一点点回跳
            const hardness = clamp(impact / (PLANET_RADIUS * 0.5), 0, 1);
            const rest = lerp(0.42, 0.1, hardness);
            const fric = clamp(0.86 - hardness * 0.28, 0.55, 0.9);
            _tangentVel.copy(vel).addScaledVector(n, -vn);
            _tangentVel.multiplyScalar(fric);
            vel.copy(_tangentVel).addScaledVector(n, impact * rest);
            // 撞击带动翻滚
            const kick = Math.min(2.4, _tangentVel.length() * 2.2) * (0.7 + Math.random() * 0.9);
            f.spinX += kick * (Math.random() < 0.5 ? -1 : 1);
            f.spinY += kick * (Math.random() < 0.5 ? -1 : 1);
            // 又慢又贴地：进入贴地滚动，坡陡会继续往下滑
            if (impact < ORBIT_GRAVITY.settleSpeed && _tangentVel.length() < ORBIT_GRAVITY.settleTangent) {
              vel.set(0, 0, 0);
              f.phase = 'orbit';
              f.grounded = true;
              f.groundTime = 0;
            }
          } else {
            vel.multiplyScalar(0.9);
          }
        }

        // 坑底起跳时地形比坑心高，边界推挤可能把碎片弹到很远；给轨道封顶
        const ceiling = PLANET_RADIUS * ORBIT_GRAVITY.ceiling;
        if (pos.length() > ceiling) {
          _radial.copy(pos).normalize();
          pos.setLength(ceiling);
          const vr = vel.dot(_radial);
          if (vr > 0) vel.addScaledVector(_radial, -vr * 1.2);
          vel.multiplyScalar(0.9);
        }
      }

      f.dir.copy(pos).normalize();
      f.radius = pos.length();
      f.mesh.rotation.x += dt * f.spinX;
      f.mesh.rotation.y += dt * f.spinY;

      // 每颗碎片自己限频：贴地滚动 / 连续微弹不会一直闪
      if (
        hitSpeed >= IMPACT_FEEDBACK.fragmentMinSpeed &&
        f.t - (f.lastImpactAt ?? -1) > 0.22 &&
        this.bus
      ) {
        f.lastImpactAt = f.t;
        this.bus.emit('surfaceImpact', {
          dir: f.dir.clone(),
          power: clamp(hitSpeed / IMPACT_FEEDBACK.fragmentRefSpeed, 0.18, 1),
          kind: 'fragment',
          speed: hitSpeed,
          size: f.size,
        });
      }
    }

    // 落地/贴地石块互挤，避免堆叠穿插
    this._separateRocks();
    // 接触阴影跟随静止落地的石块（每帧全量重写槽位，items 重排也不受影响）
    this._syncContactShadows();

    this.items = this.items.filter((f) => {
      if (f.dead) {
        this.group.remove(f.mesh);
        // 几何与材质是所有碎石共享的池子，单块移除时不能 dispose，
        // 否则会把还在场的碎片一起变成黑块/不可见。
        return false;
      }
      return true;
    });
    // 有空位就把排队的爆炸块补齐，数量守恒
    this._flushPending();
  }

  /** 星球重新出现后把落地实体贴回新地表——只 reposition，不吸收 */
  reseat(planet = this.planet) {
    for (const f of this.items) {
      if (f.dead || f.phase === 'gather') continue;
      const d = f.mesh.position.clone().normalize();
      let floor = PLANET_RADIUS * 1.02 + (f.restOffset ?? 0);
      if (planet && typeof planet.surfaceRadius === 'function') {
        floor = planet.surfaceRadius(d) + PLANET_RADIUS * 0.006 + (f.restOffset ?? 0);
      }
      if (f.mesh.position.length() < floor) f.mesh.position.setLength(floor);
      f.dir.copy(d);
      f.radius = f.mesh.position.length();
      if (f.resting) f.vel.set(0, 0, 0);
    }
  }

  /**
   * 小人放下土块：在脚前方真实地表放下一颗静止实体。
   * 复用原碎石的几何/材质/缩放，尺寸颜色不变；按地表法线摆正，立刻可再捡。
   */
  placeAt(dir, size, geometry, material, planet = this.planet, scale = null, opts = {}) {
    // 实体池满：不再往场上加，让调用方（Ejecta）走原地静止的兜底，绝不覆盖别的碎石
    if (this.items.length >= this.max) return null;
    const d = dir.clone().normalize();
    const mesh = new THREE.Mesh(geometry || this.geos[0], material || this.mats[0]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (scale) mesh.scale.copy(scale);
    else mesh.scale.set(size, size * 0.8, size);

    // 质量决定埋深：重块落地陷得更深（最多半埋），轻块只轻轻压出个印子。
    // opts.mass 单位为粘土（与 ClayLedger 同货币）；opts.embed 是基础半高比例（补坑 0.35 更嵌）。
    const mass = Math.max(0, Number(opts.mass ?? 1));
    const sinkFrac = Math.min(0.5, 0.1 + 0.08 * mass);
    // 普通放下 embed=0.9；补坑时 embed 更小，土块半嵌在地表里像真的填进去
    const restOffset = mesh.scale.y * Math.max(-0.25, (opts.embed ?? 0.9) - sinkFrac);
    const n = _placeNormal.copy(d);
    let floor = PLANET_RADIUS * 1.02 + restOffset;
    if (planet && typeof planet.surfaceRadius === 'function') {
      floor = planet.surfaceRadius(d) + PLANET_RADIUS * 0.006 + restOffset;
      if (typeof planet.surfaceNormal === 'function') planet.surfaceNormal(d, n);
    }
    n.normalize();
    mesh.position.copy(d).multiplyScalar(floor);
    mesh.quaternion.setFromUnitVectors(_up, n);
    // 落地朝向：默认随机；由爆炸抛来的碎石传 opts.yaw，延续它飞行时的自转，
    // 落地后看起来还是"同一块石头"，而不是换成另一个随机朝向的模型。
    mesh.rotateOnWorldAxis(n, Number.isFinite(opts.yaw) ? opts.yaw : Math.random() * TAU);

    const item = {
      mesh,
      size,
      dir: d,
      radius: floor,
      vel: new THREE.Vector3(),
      phase: 'orbit',
      t: 0,
      flightDur: 0,
      spinX: 0,
      spinY: 0,
      restOffset,
      sink: mesh.scale.y * sinkFrac,
      mass,
      solid: true,
      ownsMaterial: false,
      resting: true,
      landedAt: typeof performance !== 'undefined' ? performance.now() : Date.now(),
      grounded: false,
      groundTime: 0,
      claimed: !!opts.claimed,
      dead: false,
      placed: true,
      repaired: !!opts.repaired,
      crustId: Number.isFinite(opts.crustId) ? opts.crustId : null, // 与飞行段同一块石头的身份
    };
    this.group.add(mesh);
    this.items.push(item);
    return item;
  }

  /** 技能命中把附近已落地/贴地的石块再次掀飞（否则坑炸开后旧石头悬空/嵌土） */
  blastAt(dir, angle, impulse, power = 1) {
    if (!dir) return 0;
    const d = _blastDir.copy(dir).normalize();
    const cosA = Math.cos(Math.min(Math.PI, angle));
    let n = 0;
    for (const f of this.items) {
      if (f.dead || f.claimed || f.phase === 'gather') continue;
      if (!f.resting && !f.grounded && f.radius > PLANET_RADIUS * 1.3) continue;
      const dot = clamp(f.dir.dot(d), -1, 1);
      if (dot < cosA) continue;
      const fall = 1 - Math.acos(dot) / Math.max(1e-4, angle);
      f.resting = false;
      f.grounded = false;
      f.groundTime = 0;
      f.phase = 'fly';
      f.t = 0;
      f.flightDur = 0.25;
      _radial.copy(f.dir);
      _t1.set(0, 1, 0).cross(_radial);
      if (_t1.lengthSq() < 1e-8) _t1.set(1, 0, 0).cross(_radial);
      _t1.normalize();
      _t2.crossVectors(_radial, _t1).normalize();
      const ang = Math.random() * TAU;
      _tangent.copy(_t1).multiplyScalar(Math.cos(ang)).addScaledVector(_t2, Math.sin(ang)).normalize();
      const sp = impulse * (0.5 + 0.7 * fall) * (0.7 + 0.5 * power);
      f.vel.copy(_radial).multiplyScalar(sp).addScaledVector(_tangent, sp * 0.45);
      f.spinX += (Math.random() - 0.5) * 6;
      f.spinY += (Math.random() - 0.5) * 6;
      n += 1;
    }
    return n;
  }

  /** 屏幕空间拾取一颗可交互的落地石块（玩家点它即踢飞）；未命中返回 null。
   *  用投影距离而非射线求交：落地石块小且贴地，射线求交受矩阵刷新时序影响易漏，
   *  屏幕空间"点到的就是看到的"更稳。 */
  pickResting(camera, ndc) {
    let best = null;
    let bestD = Infinity;
    const v = new THREE.Vector3();
    const tanHalf = Math.tan(((camera.fov * Math.PI) / 180) / 2);
    for (const f of this.items) {
      if (f.dead || f.claimed || !f.resting || f.solid === false) continue;
      f.mesh.getWorldPosition(v);
      const dist = v.distanceTo(camera.position);
      v.project(camera);
      if (v.z < -1 || v.z > 1) continue;
      const d = Math.hypot(v.x - ndc.x, v.y - ndc.y);
      const thr = Math.max(0.035, ((f.size * 1.4) / Math.max(0.1, dist)) / tanHalf);
      if (d < thr && d < bestD) {
        bestD = d;
        best = f;
      }
    }
    return best ? { item: best, point: best.mesh.position.clone() } : null;
  }

  /** 落地/贴地石块互相挤开，避免堆叠时互相穿插（粗网格邻域，O(n·k)） */
  _separateRocks() {
    const list = this.items.filter((f) => !f.dead && (f.resting || f.grounded));
    if (list.length < 2) return;
    const BINS = 24;
    const binOf = (d) => {
      const lat = Math.asin(clamp(d.y, -1, 1));
      const lon = Math.atan2(d.z, d.x);
      const yi = clamp(Math.floor(((lat + Math.PI / 2) / Math.PI) * BINS), 0, BINS - 1);
      const xi = ((Math.floor(((lon + Math.PI) / TAU) * BINS) % BINS) + BINS) % BINS;
      return [yi, xi];
    };
    const grid = new Map();
    for (const f of list) {
      const [yi, xi] = binOf(f.dir);
      const k = yi * BINS + xi;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(f);
    }
    for (const f of list) {
      const [yi, xi] = binOf(f.dir);
      for (let dy = -1; dy <= 1; dy += 1) {
        const yj = yi + dy;
        if (yj < 0 || yj >= BINS) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const xj = (xi + dx + BINS) % BINS;
          const cell = grid.get(yj * BINS + xj);
          if (!cell) continue;
          for (const o of cell) {
            if (o === f) continue;
            const minD = (f.size + o.size) * 0.9;
            const dist = f.mesh.position.distanceTo(o.mesh.position);
            if (dist >= minD || dist < 1e-6) continue;
            _tangent.copy(f.mesh.position).sub(o.mesh.position);
            _radial.copy(f.dir);
            _tangent.addScaledVector(_radial, -_tangent.dot(_radial));
            if (_tangent.lengthSq() < 1e-8) continue;
            _tangent.normalize();
            const push = (minD - dist) * 0.5;
            f.mesh.position.addScaledVector(_tangent, push);
            o.mesh.position.addScaledVector(_tangent, -push);
            f.dir.copy(f.mesh.position).normalize();
            o.dir.copy(o.mesh.position).normalize();
            f.radius = f.mesh.position.length();
            o.radius = o.mesh.position.length();
          }
        }
      }
    }
  }

  claimable() {
    return this.items.filter((f) => !f.claimed && !f.dead && f.solid !== false && f.phase === 'orbit');
  }

  remove(f) {
    f.dead = true;
  }

  clear() {
    for (const f of this.items) {
      this.group.remove(f.mesh);
    }
    this.items = [];
    this.pending.length = 0;
    this.clearCrust();
  }
}

/**
 * 带棱角的碎石块：低模二十面体，按“顶点位置”做确定性扰动。
 * 同一角的重复顶点得到相同缩放，所以面不会裂开；几何是非索引的，
 * 法线按面计算 → 天然平面着色，炸出来是有棱有角的石块而不是圆土粒。
 */
function makeClayChunk(salt) {
  // 三种基底交替：20 面 / 80 面二十面体、12 面十二面体，避免所有石头一个轮廓
  const kind = salt % 3;
  const geo =
    kind === 0
      ? new THREE.IcosahedronGeometry(1, 0)
      : kind === 1
        ? new THREE.IcosahedronGeometry(1, 1)
        : new THREE.DodecahedronGeometry(1, 0);

  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  const hash = (x, y, z) => {
    const h = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719 + salt * 4.13) * 43758.5453;
    return h - Math.floor(h);
  };

  // 每块石头自己的长宽高比例：有的扁、有的长、有的敦实
  const ax = 0.78 + hash(salt, 1.7, 2.3) * 0.5;
  const ay = 0.6 + hash(salt, 3.1, 4.9) * 0.55;
  const az = 0.78 + hash(salt, 5.3, 6.1) * 0.5;

  // 按“顶点位置”做确定性径向起伏：同一角的重复顶点共享随机值，不会裂缝
  for (let i = 0; i < pos.count; i += 1) {
    v.fromBufferAttribute(pos, i);
    const kx = Math.round(v.x * 1000);
    const ky = Math.round(v.y * 1000);
    const kz = Math.round(v.z * 1000);
    const r = 0.68 + hash(kx, ky, kz) * 0.5; // 0.68–1.18，起伏比之前更大
    pos.setXYZ(i, v.x * r * ax, v.y * r * ay, v.z * r * az);
  }

  // 再削 1–2 个平面：做出崩裂的断口和锐利棱线，看起来像真的碎石
  let s = salt * 7919 + 977;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
  const chips = 1 + ((rnd() * 2) | 0);
  const n = new THREE.Vector3();
  for (let c = 0; c < chips; c += 1) {
    n.set(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1).normalize();
    const cut = 0.58 + rnd() * 0.28;
    for (let i = 0; i < pos.count; i += 1) {
      v.fromBufferAttribute(pos, i);
      const dot = v.dot(n);
      if (dot > cut) {
        v.addScaledVector(n, cut - dot);
        pos.setXYZ(i, v.x, v.y, v.z);
      }
    }
  }

  geo.computeVertexNormals();
  return geo;
}
