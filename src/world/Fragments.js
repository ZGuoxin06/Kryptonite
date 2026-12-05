import * as THREE from 'three';
import { FRAGMENT_PHYSICS, IMPACT_FEEDBACK, ORBIT_GRAVITY, PLANET_RADIUS } from '../core/config.js';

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
      (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.92, metalness: 0, flatShading: true }),
    );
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
      // 大小不一致：0.02–0.095R；力度越大块越大
      // 以小土块为主：随机值做幂次偏移，大多数块 0.006–0.03R，只留少量大块
      const size =
        PLANET_RADIUS *
        (0.01 + Math.pow(Math.random(), 2.4) * 0.045) *
        (0.85 + 0.35 * power);
      const sizeNorm = Math.min(1, size / (PLANET_RADIUS * 0.11));
      const lightness = 1 - sizeNorm;
      // 小块轻、飞得快而远；大块重、飞得慢而近
      const speedFactor = 0.65 + lightness * 1.0 + power * 0.15;
      const mesh = new THREE.Mesh(
        this.geos[(Math.random() * this.geos.length) | 0],
        this.mats[(Math.random() * this.mats.length) | 0],
      );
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
            vel.set(0, 0, 0);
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
    mesh.rotateOnWorldAxis(n, Math.random() * TAU);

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
      grounded: false,
      groundTime: 0,
      claimed: !!opts.claimed,
      dead: false,
      placed: true,
      repaired: !!opts.repaired,
    };
    this.group.add(mesh);
    this.items.push(item);
    return item;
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
