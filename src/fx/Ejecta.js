/**
 * 爆炸碎石层（与既有 Fragments / 小人搬运对接的「飞行段」）：
 *
 *  1) 同一事件同源：订阅 bus 'impact'，直接用 SkillSystem 在同一次 cast 里算出的
 *     power / dir / 实测坑体积 / plan（与闪光、冲击环共用一个来源，不各算各的）。
 *  2) 质量对应：块数与单块尺寸都由坑体积反推（planBurst），不是固定条数。
 *  3) 弹道按块头：小球轻 → 高且远；大块重 → 低且近；从坑缘沿法线外抛。
 *  4) 落地不消失：飞行段用 InstancedMesh；落地后立刻转成 Fragments 的持久实体
 *     （贴地形放置、可被小人拾取搬运），不会融入地表或按计时消失。
 *
 * 性能：飞行碎石一个 InstancedMesh（池 240），逐帧只写矩阵；落地即腾出实例位。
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
  geo.computeVertexNormals();
  return geo;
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

    // 世界尺度换算：常量按「R / 旧时间尺度」标定，星球放大 + 慢放后整体联动
    this.R = PLANET_RADIUS;
    this.velScale = PLANET_RADIUS / SLOW_FACTOR; // 速度：R/s → 世界单位/s
    this.gravity = (EJECTA.gravity * PLANET_RADIUS) / (SLOW_FACTOR * SLOW_FACTOR);
    this.drag = EJECTA.drag / SLOW_FACTOR;

    this.root = new THREE.Group();
    this.root.name = 'ejecta';
    parent.add(this.root);

    // 临时对象（避免每帧分配）
    this._v = new THREE.Vector3();
    this._dir = new THREE.Vector3();
    this._out = new THREE.Vector3();
    this._lat = new THREE.Vector3();
    this._t1 = new THREE.Vector3();
    this._t2 = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._e = new THREE.Euler();
    this._m = new THREE.Matrix4();
    this._s = new THREE.Vector3();
    this._zero = new THREE.Matrix4().makeScale(0, 0, 0);

    // 共用的碎石几何：飞行实例和落地后的 Fragments 实体沿用同一形状/颜色
    this.geometry = makeChunkGeometry(7);
    this.materials = CHUNK_COLORS.map(
      (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.94, metalness: 0, flatShading: true }),
    );

    // 飞行碎石（InstancedMesh，落地即转持久实体并腾出实例位）
    this.chunkMesh = new THREE.InstancedMesh(
      this.geometry,
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.94, metalness: 0, flatShading: true }),
      EJECTA.poolMax,
    );
    this.chunkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.chunkMesh.frustumCulled = false;
    this.chunkMesh.name = 'ejecta-chunks';
    this.root.add(this.chunkMesh);

    const color = new THREE.Color(0xb98a63);
    this.chunks = [];
    for (let i = 0; i < EJECTA.poolMax; i += 1) {
      this.chunkMesh.setMatrixAt(i, this._zero);
      this.chunkMesh.setColorAt(i, color);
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
        age: 0,
        orbit: false,
        orbitHold: EJECTA.orbitDecayStart,
        reorbits: 0,
        orbitDir: null,
        orbitSign: 1, // 赤道环绕行方向：同一爆发内的环绕块共用一个方向
        burst: null,
      });
    }
    this.chunkMesh.instanceMatrix.needsUpdate = true;
    if (this.chunkMesh.instanceColor) this.chunkMesh.instanceColor.needsUpdate = true;

    this._chunkCursor = 0;
    this.bursts = [];
    this.lastBurst = null;
    this.converted = 0;
    this.massConverted = 0; // 已落地转为持久实体的总质量（与 burst.massTotal 对账）
    this.overflow = 0;
    this.landCooldown = 0; // 落地节流：相邻两块最小间隔
    this.updateMs = 0;

    if (bus) {
      this._unsub = bus.on('impact', (e) => this._onImpact(e));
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

  /* ---------------- 爆发 ---------------- */

  _onImpact(e = {}) {
    const plan = e.plan;
    if (!plan || !plan.count || !plan.chunks || !this.planet || !e.dir) return;
    const p = clamp(e.power ?? plan.power ?? 1, 0.4, 1);
    const center = this._v.copy(e.dir).normalize();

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
    // 炸点所在经度：环绕块以它为基准进入赤道环，所以环带仍与爆炸位置有关联。
    const equatorAz = Math.atan2(center.z, center.x);

    for (let i = 0; i < plan.chunks.length; i += 1) {
      if (this.freeSlots() <= 0) break; // 池满：宁可少放，也不覆盖仍在飞的碎石
      const c = plan.chunks[i];
      const slot = this._claimChunk();
      const chunk = this.chunks[slot];

      const sx = c.size * this.R * (0.82 + this.rng() * 0.5);
      const sy = c.size * this.R * (0.62 + this.rng() * 0.5);
      const sz = c.size * this.R * (0.82 + this.rng() * 0.5);

      chunk.active = true;
      chunk.orbit = !!c.orbit;
      chunk.orbitHold = c.orbitHold ?? EJECTA.orbitDecayStart;
      chunk.reorbits = 0;
      chunk.orbitDir = null;
      chunk.orbitSign = c.orbitSign ?? 1;

      if (chunk.orbit) {
        // 赤道环：位置与切向速度都落在局部赤道面（y=0）。重力指向球心，
        // 轨道会自然保持在这一平面内 —— 所有环绕块共用一条赤道，而不是各自随机大圆。
        const az = equatorAz + (c.orbitAzOffset ?? 0);
        const radial = this._dir.set(Math.cos(az), 0, Math.sin(az)).normalize();
        const lane = c.orbitLane ?? EJECTA.orbitLift;
        const lift = this.planet.surfaceRadius(radial) + sy * 0.5 + lane * this.R;
        chunk.pos.copy(radial).multiplyScalar(lift);
        const sign = chunk.orbitSign;
        const tangent = this._out.set(-Math.sin(az) * sign, 0, Math.cos(az) * sign);
        // 圆轨道速度 v = √(g·r)：与半径匹配，不会一出生就贴地或甩出去。
        const vCirc = Math.sqrt(Math.max(0, this.gravity * lift));
        chunk.vel.copy(tangent).multiplyScalar(vCirc * (0.98 + this.rng() * 0.04));
        chunk.orbitDir = tangent.clone();
      } else {
        // 少数非环绕块：仍从坑缘沿随机 flightAz 抛出，抛物落地。
        const ring = cap * c.rimFrac;
        const sinR = Math.sin(ring);
        const cosR = Math.cos(ring);
        const dirR = this._dir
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
      chunk.rot.set(this.rng() * TAU, this.rng() * TAU, this.rng() * TAU);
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
      chunk.colorIdx = c.colorIdx;
      chunk.age = 0;
      chunk.burst = burst;

      this.chunkMesh.setColorAt(slot, new THREE.Color(CHUNK_COLORS[c.colorIdx]));
      burst.count += 1;
      burst.massSpawned += chunk.mass;
    }
    if (this.chunkMesh.instanceColor) this.chunkMesh.instanceColor.needsUpdate = true;
    this._writeChunkMatrices();

    this.lastBurst = burst;
    this.bursts.push(burst);
    while (this.bursts.length > 8) this.bursts.shift();
  }

  _claimChunk() {
    for (let n = 0; n < EJECTA.poolMax; n += 1) {
      const i = (this._chunkCursor + n) % EJECTA.poolMax;
      if (!this.chunks[i].active) {
        this._chunkCursor = (i + 1) % EJECTA.poolMax;
        return i;
      }
    }
    const i = this._chunkCursor;
    this._chunkCursor = (i + 1) % EJECTA.poolMax;
    return i;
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

    const g = this.gravity;
    const dragBase = this.drag;
    this.landCooldown = Math.max(0, this.landCooldown - dt);
    // 地上待搬碎片数：达到上限就暂时不放行落地，让天上的碎石继续绕行。
    const queued = this.fragments && typeof this.fragments.claimable === 'function'
      ? this.fragments.claimable().length
      : 0;
    const gateOpen = queued < EJECTA.landQueueMax;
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
      c.vel.addScaledVector(dir, -g * dt);
      c.vel.multiplyScalar(Math.exp(-(dragBase + extra) * dt));
      c.pos.addScaledVector(c.vel, dt);

      c.rot.x += c.rate.x * dt;
      c.rot.y += c.rate.y * dt;
      c.rot.z += c.rate.z * dt;

      const nr = c.pos.length();
      const floor = this.planet.surfaceRadius(dir) + c.sy * 0.45;
      if (nr <= floor || c.age > EJECTA.hardCap) {
        // 供需门控：绕行时间不够、地上已排队、或落地间隔没到 → 抬回轨道再绕一圈。
        // 硬上限兜底，保证碎石最终一定会落地，不会永远挂在天上。
        // 门控：绕够时间 + 地上不排队 + 节流冷却 → 落地。
        // 硬上限（默认）强制落地，避免碎石永远挂在天上反复绕。
        // 回轨过多说明轨道退化（切向丢失），强制落地避免永久擦地循环。
        const pastCap = c.age >= EJECTA.hardCap || (c.reorbits || 0) >= 3;
        // 无论是否到硬上限，都要遵守落地节流冷却，避免同一帧集体落地造成排队。
        const blocked = c.orbit && (this.landCooldown > 0
          || (!pastCap && (c.age < c.orbitHold || !gateOpen)));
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
      this._s.set(c.sx, c.sy, c.sz);
      this._m.compose(c.pos, this._q, this._s);
      this.chunkMesh.setMatrixAt(i, this._m);
      dirty = true;
    }
    if (dirty) this.chunkMesh.instanceMatrix.needsUpdate = true;

    const ms = performance.now() - t0;
    this.updateMs = this.updateMs * 0.92 + ms * 0.08;
  }

  /**
   * 擦地但未获放行：抬回高空、重新切入赤道轨道。
   * 环绕块沿星球赤道面按原绕行方向回轨；非环绕块沿用惯性切向。
   */
  _reorbit(c, dir, floor) {
    c.reorbits = (c.reorbits || 0) + 1;
    if (c.orbit) {
      // 赤道块回轨必须回到同一条赤道面：用当前经度重建径向/切向，
      // 沿用本块入轨时的绕行方向，避免切向投影退化后乱飞。
      const az = Math.atan2(c.pos.z, c.pos.x);
      const radial = this._lat.set(Math.cos(az), 0, Math.sin(az)).normalize();
      const lift = this.planet.surfaceRadius(radial) + c.sy * 0.45 + EJECTA.reorbitLift * this.R;
      const sign = c.orbitSign || 1;
      const tangent = this._v.set(-Math.sin(az) * sign, 0, Math.cos(az) * sign);
      c.pos.copy(radial).multiplyScalar(lift);
      const vCirc = Math.sqrt(Math.max(0, this.gravity * lift));
      c.vel.copy(tangent).multiplyScalar(vCirc * EJECTA.reorbitSpeed * (0.98 + this.rng() * 0.04))
        .addScaledVector(radial, vCirc * 0.1); // 轻微径向抬升，张开新轨道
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
  _land(index, c, dir) {
    c.active = false;
    if (c.burst) c.burst.landed += 1;

    // 碎石真的砸回地表：接进统一 surfaceImpact 管线（星球 Q 弹 + 轻震 + 接地特效）。
    // Game 侧按 fragmentCooldown 节流，几十块碎石同时落地不会把屏幕震散。
    if (this.bus) {
      this.bus.emit('surfaceImpact', {
        dir: dir.clone(),
        power: clamp(0.3 + (c.mass ?? 0) * 5, 0.3, 0.7),
        kind: 'fragment',
      });
    }

    let item = null;
    if (this.fragments) {
      item = this.fragments.placeAt(
        dir,
        c.sy,
        this.geometry,
        this.materials[c.colorIdx],
        this.planet,
        { x: c.sx, y: c.sy, z: c.sz },
        { mass: c.mass },
      );
    }
    if (item) {
      this.chunkMesh.setMatrixAt(index, this._zero);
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
    this._s.set(c.sx, c.sy, c.sz);
    this._v.copy(dir).multiplyScalar(this.planet.surfaceRadius(dir) + c.sy * 0.45);
    this._m.compose(this._v, this._q, this._s);
    this.chunkMesh.setMatrixAt(index, this._m);
    this.overflow += 1;
  }

  _writeChunkMatrices() {
    for (let i = 0; i < this.chunks.length; i += 1) {
      const c = this.chunks[i];
      if (!c.active) continue;
      this._q.setFromEuler(c.rot);
      this._s.set(c.sx, c.sy, c.sz);
      this._m.compose(c.pos, this._q, this._s);
      this.chunkMesh.setMatrixAt(i, this._m);
    }
    this.chunkMesh.instanceMatrix.needsUpdate = true;
  }

  /* ---------------- 清理 / 诊断 ---------------- */

  clear() {
    for (let i = 0; i < this.chunks.length; i += 1) {
      this.chunks[i].active = false;
      this.chunkMesh.setMatrixAt(i, this._zero);
    }
    this.chunkMesh.instanceMatrix.needsUpdate = true;
    this.bursts.length = 0;
    this.lastBurst = null;
    this._chunkCursor = 0;
    this.converted = 0;
    this.massConverted = 0;
    this.overflow = 0;
    this.landCooldown = 0;
  }

  stats() {
    return {
      bursts: this.bursts.map((b) => ({ ...b })),
      flying: this.flyingCount(),
      flyingMass: this.flyingMass(),
      converted: this.converted,
      massConverted: this.massConverted,
      overflow: this.overflow,
      updateMs: this.updateMs,
      pools: { chunks: EJECTA.poolMax },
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
