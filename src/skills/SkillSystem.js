import * as THREE from 'three';
import { brushScale, skillBrushScale, gestureBrushScale, clampSkillRadius, PLANET_RADIUS, POWER, RINGS, SEGMENTS, SKILLS } from '../core/config.js';
import { craterVolume, planBurst } from '../fx/ejectaMath.js';
import { strikeFor } from '../core/force.js';

/** 三种破坏技能：拳击 / 斩击 / 爆炸 */
export class SkillSystem {
  constructor(scene, planet, fragments, ledger, bus, craters, fx = null) {
    this.scene = scene;
    this.planet = planet;
    this.fragments = fragments;
    this.ledger = ledger;
    this.bus = bus;
    this.craters = craters;
    /** 任务 A 的破坏特效层；为空时退回旧的单环 spawnRing */
    this.fx = fx;
    /** 爆炸碎石飞行层（main.js 注入）：有它时碎石走 Ejecta，落地转 Fragments 实体 */
    this.ejecta = null;
    this._volBefore = null;

    this.cooldowns = { punch: 0, slash: 0, boom: 0, laser: 0 };
    this.rings = [];
    /** 飞行中的攻击：等具象武器命中才结算破坏，ttl 兜底防止破坏被吞掉 */
    this.pending = [];
  }

  /**
   * 释放技能。
   * force=true 时忽略冷却（摄像头/捏压/拉伸这些自带节流的通道用，
   * 保证“识别到就一定出效果”，不会被 1.5s 的爆炸冷却悄悄吞掉）。
   */
  /**
   * 释放技能。这里只做「起手」：设冷却、算出这一击的评级，然后把具象武器放出去。
   * 真正的地形破坏 / 账本 / impact 事件统一在武器命中帧结算（见 _resolve），
   * 否则会出现「坑已经挖好、导弹还在半空」的错位。
   *
   * force=true 时忽略冷却（摄像头/手机连续出拳走这条，保证不被 cooldown 吞掉）。
   */
  cast(skill, dir, power = 1, force = false, opts = {}) {
    if (!force && this.cooldowns[skill] > 0) return false;

    const cfg = SKILLS[skill];
    this.cooldowns[skill] = cfg.cooldown;

    const d = dir.clone().normalize();
    const p = Math.min(1, Math.max(0.4, power));
    // 力感评级：这一击临时放大笔刷范围与冲击深度，不改玩家的全局笔刷设置
    const strike = strikeFor(opts.grade, opts.force);

    const hasFx = !!(this.fx && typeof this.fx.impact === 'function');
    // 手势通道用固定笔刷（不跟随滑块）；键鼠仍走 skillBrushScale
    const rawMul = opts.gesture ? gestureBrushScale(skill) : skillBrushScale(skill);
    // 坑口半径夹在技能各自的合理区间内：太小（<5 个顶点）会渲染成放射状尖刺，
    // 太大（最大笔刷下 reach 会到 131°）会一次性挖掉大半个星球、自愈与 chunk 重建都跟不上。
    const powerMul = POWER.radiusBase + POWER.radiusGain * p;
    const radius = clampSkillRadius(skill, cfg.radius * rawMul * strike.brush * powerMul);
    // 反算回「等效笔刷倍率」：后面 spread / 特效尺寸都用它，
    // 这样特效与碎片的散布范围和真实坑口保持一致，不会出现「坑大特效小」。
    const brushMul = radius / (cfg.radius * strike.brush * powerMul);
    const job = {
      done: false,
      ttl: 0.95, // 用游戏 dt 计时（与特效同一时钟），远长于最长动画 0.54s
      skill, d, p, cfg, strike, opts, hasFx, brushMul, radius,
      resolve: null,
    };
    job.resolve = () => {
      if (job.done) return; // 命中回调与超时兜底只会生效一次
      job.done = true;
      this._resolve(job);
    };
    this.pending.push(job);

    if (hasFx) {
      // ImpactFx 会先把武器放出去，命中帧回调 onHit：先结算破坏，再铺贴片/碎屑/火光
      this.fx.impact({
        skill,
        dir: d,
        power: p,
        radiusScale: brushMul * strike.brush,
        grade: strike.grade.id,
        fxBoost: strike.fx,
        force: Number.isFinite(opts.force) ? opts.force : p,
        charge: Math.min(1, Math.max(0, Number(opts.charge) || 0)),
        onHit: job.resolve,
      });
    } else {
      // 没有特效层的旧运行方式：立即结算，行为不变
      job.resolve();
    }
    return true;
  }

  /** 武器命中帧：改高度场、记账、抛碎石、广播命中事件 */
  _resolve(job) {
    const { skill, d, p, cfg, strike, opts, hasFx, brushMul } = job;

    // 快照必须在 deform 前一刻做：飞行期间可能有别的攻击改过高度场
    const volBefore = this._volBefore && this._volBefore.length === this.planet.count
      ? this._volBefore
      : (this._volBefore = new Float32Array(this.planet.count));
    volBefore.set(this.planet.heights);

    const radius = job.radius;
    const count = Math.max(3, Math.round(cfg.fragments * strike.brush * (POWER.fragmentBase + POWER.fragmentGain * p)));
    const depthScale = PLANET_RADIUS;
    let slashSpan = 4 * 0.043; // 沟壑半跨度，slash 分支会按实际采样更新

    if (skill === 'laser') {
      // 一阳指：从入射点一路挖到球心，出射点同样挖到球心 —— 两端坑底在球心相接，
      // 形成真正贯通的隧道。深度给足到下限，由 deform 的 MIN_HEIGHT 截断在球心附近，
      // 这样任何力度都能打穿；力度/笔感只改洞口大小，不再让"打不穿"发生。
      const exit = d.clone().negate();
      const through = depthScale * cfg.depth * strike.depth; // ≥ 球心，余量交给下限截断
      this.planet.deform(d, radius, -through);
      this.planet.deform(exit, radius, -through);
      this.craters.push({ dir: d.clone(), radius, depth: through });
      this.craters.push({ dir: exit, radius, depth: through });
      this.planet.flashAt(exit, Math.min(1, 0.2 + 0.4 * p));
    } else if (skill === 'slash') {
      const axis = new THREE.Vector3(0, 1, 0).cross(d);
      if (axis.lengthSq() < 0.001) axis.set(1, 0, 0);
      axis.normalize();

      // 沿横扫方向挖一条真正的沟：中段深、两端收窄，叠加出可见的沟壁。
      // deform 对挖掘会把坡度量化成台阶，正好让沟壁有棱角而不是圆碗。
      const STEPS = 5;
      const GAP = 0.042; // 相邻采样点角距（rad）
      slashSpan = STEPS * GAP;
      const baseDepth = cfg.depth * depthScale * strike.depth * p;
      for (let i = -STEPS; i <= STEPS; i += 1) {
        const q = new THREE.Quaternion().setFromAxisAngle(axis, i * GAP);
        const sd = d.clone().applyQuaternion(q).normalize();
        const t = Math.abs(i) / STEPS;
        const profile = 0.3 + 0.7 * (1 - t * t); // 中心 1 → 两端 0.3
        const depth = baseDepth * profile * 0.32;
        this.planet.deform(sd, radius, -depth);
        this.craters.push({ dir: sd, radius, depth });
      }
      // 中心再压一条更窄更深的槽 → V 型沟底，能直接看到地面里去
      const coreDepth = baseDepth * 0.62;
      this.planet.deform(d, radius * 0.42, -coreDepth);
      this.craters.push({ dir: d.clone(), radius: radius * 0.42, depth: coreDepth });
    } else {
      const depth = cfg.depth * depthScale * strike.depth * p;
      this.planet.deform(d, radius, -depth);
      this.craters.push({ dir: d.clone(), radius, depth });
    }

    this.planet.flashAt(d, Math.min(1, 0.16 + 0.4 * p));
    this.planet.bounce((skill === 'boom' ? 0.14 + 0.14 * p : skill === 'laser' ? 0.1 + 0.08 * p : 0.05 + 0.05 * p) * strike.shake);

    const craterVol = craterVolume({
      heights: this.planet.heights,
      baseHeights: volBefore,
      dirs: this.planet.dirs,
      count: this.planet.count,
      cols: SEGMENTS + 1,
      rows: RINGS + 1,
      center: d,
      reachRad: Math.PI,
      radius: PLANET_RADIUS,
    });
    const pending = this.fragments.pending ? this.fragments.pending.length : 0;
    const budget = Math.max(
      0,
      this.fragments.max - this.fragments.items.length - pending - (this.ejecta ? this.ejecta.flyingCount() : 0),
    );
    const plan = planBurst({ power: p, skill, craterVol, budget });
    let spawnCount = 0;
    if (this.ejecta) {
      spawnCount = plan.count;
    } else {
      spawnCount = count;
      this.fragments.spawn(d, count, {
        power: p,
        skill,
        spread: (skill === 'boom' ? 0.62 : skill === 'slash' ? 0.42 : 0.34) * brushMul * strike.brush,
        blastDir: d,
      });
    }
    this.ledger.strip(this.ejecta ? plan.massTotal : cfg.clayCost);

    // 没有特效层时退回旧单环；有特效层时命中视觉由 ImpactFx 的 hit 阶段铺
    if (!hasFx) {
      this.spawnRing(d, radius * (skill === 'boom' ? 2.8 : 2.0) * (0.75 + 0.35 * p), skill === 'boom' ? '#ffb27a' : '#bfe9ff');
    }

    const hitAngle = skill === 'slash' ? radius + slashSpan : radius * 1.25;
    this.bus.emit('impact', {
      skill, dir: d, power: p, hitAngle, craterVolume: craterVol, plan,
      grade: strike.grade.id,
      force: Number.isFinite(opts.force) ? opts.force : p,
      // 破坏延后后，PhoneRemote 不能再靠同步 pending 回执，改为随事件带手机 id
      phoneId: opts.phoneId || null,
      reportGrade: opts.reportGrade || strike.grade.id,
    });
    this.bus.emit('fragment', { count: spawnCount, mass: this.ejecta ? plan.massTotal : cfg.clayCost });
  }

  update(dt) {
    // 兜底：特效层因 clear / 页面隐藏 / 动画被打断而没能回调时，也要把破坏放出来
    if (this.pending.length) {
      for (const job of this.pending) {
        if (job.done) continue;
        job.ttl -= dt;
        if (job.ttl <= 0) job.resolve();
      }
      this.pending = this.pending.filter((job) => !job.done);
    }

    this.cooldowns.punch = Math.max(0, this.cooldowns.punch - dt);
    this.cooldowns.slash = Math.max(0, this.cooldowns.slash - dt);
    this.cooldowns.boom = Math.max(0, this.cooldowns.boom - dt);
    this.cooldowns.laser = Math.max(0, this.cooldowns.laser - dt);

    for (const r of this.rings) {
      r.t += dt;
      const k = r.t / r.life;
      if (k >= 1) {
        this.scene.remove(r.mesh);
        r.material.dispose();
        r.mesh.geometry.dispose();
        continue;
      }
      const s = 0.4 + k * 3.2;
      r.mesh.scale.set(s, s, s);
      r.material.opacity = 0.55 * (1 - k) ** 2;
    }
    this.rings = this.rings.filter((r) => r.t < r.life);
  }

  spawnRing(dir, size, color) {
    const material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const arc = size * PLANET_RADIUS; // 命中圈是角度，画成环时换算成世界半径
    const mesh = new THREE.Mesh(new THREE.RingGeometry(arc * 0.62, arc * 0.78, 56), material);
    mesh.position.copy(dir).multiplyScalar(PLANET_RADIUS * 1.009);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
    this.scene.add(mesh);
    this.rings.push({ mesh, material, t: 0, life: 0.5 });
  }

  /** HUD 冷却圈：剩余冷却比例，1=刚出手、0=已就绪 */
  cooldownRatio(skill) {
    const total = SKILLS[skill]?.cooldown ?? 0;
    if (!(total > 0)) return 0;
    return Math.min(1, Math.max(0, (this.cooldowns[skill] ?? 0) / total));
  }

  clearCooldowns() {
    this.cooldowns = { punch: 0, slash: 0, boom: 0, laser: 0 };
  }
}
