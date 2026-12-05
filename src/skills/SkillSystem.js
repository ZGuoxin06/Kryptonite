import * as THREE from 'three';
import { brushScale, PLANET_RADIUS, POWER, RINGS, SEGMENTS, SKILLS } from '../core/config.js';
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

    this.cooldowns = { punch: 0, slash: 0, boom: 0 };
    this.rings = [];
  }

  /**
   * 释放技能。
   * force=true 时忽略冷却（摄像头/捏压/拉伸这些自带节流的通道用，
   * 保证“识别到就一定出效果”，不会被 1.5s 的爆炸冷却悄悄吞掉）。
   */
  cast(skill, dir, power = 1, force = false, opts = {}) {
    if (!force && this.cooldowns[skill] > 0) return false;

    const cfg = SKILLS[skill];
    this.cooldowns[skill] = cfg.cooldown;

    const d = dir.clone().normalize();
    const p = Math.min(1, Math.max(0.4, power));
    // 力感评级：这一击临时放大笔刷范围与冲击深度，不改玩家的全局笔刷设置
    const strike = strikeFor(opts.grade, opts.force);

    // 本次事件实际挖掉多少土：变形前快照，变形后按真实高度差统计（与 power 双挂钩）
    const volBefore = this._volBefore && this._volBefore.length === this.planet.count
      ? this._volBefore
      : (this._volBefore = new Float32Array(this.planet.count));
    volBefore.set(this.planet.heights);

    // 笔刷 × 力度统一放大破坏尺寸：笔刷调大，拳/斩/爆的坑一起变大
    const radius = cfg.radius * brushScale() * strike.brush * (POWER.radiusBase + POWER.radiusGain * p);
    const count = Math.max(3, Math.round(cfg.fragments * strike.brush * (POWER.fragmentBase + POWER.fragmentGain * p)));
    // cfg.depth 以 R 为单位：星球放大后坑仍然同比变深
    const depthScale = PLANET_RADIUS;

    if (skill === 'slash') {
      const axis = new THREE.Vector3(0, 1, 0).cross(d);
      if (axis.lengthSq() < 0.001) axis.set(1, 0, 0);
      axis.normalize();

      for (let i = -4; i <= 4; i++) {
        const q = new THREE.Quaternion().setFromAxisAngle(axis, i * 0.043);
        const sd = d.clone().applyQuaternion(q).normalize();
        const depth = cfg.depth * depthScale * strike.depth * (1 - Math.abs(i) * 0.14) * p;
        this.planet.deform(sd, radius, -depth);
        this.craters.push({ dir: sd, radius, depth });
      }
    } else {
      const depth = cfg.depth * depthScale * strike.depth * p;
      this.planet.deform(d, radius, -depth);
      this.craters.push({ dir: d.clone(), radius, depth });
    }

    this.planet.flashAt(d, Math.min(1, 0.16 + 0.4 * p));
    this.planet.bounce((skill === 'boom' ? 0.14 + 0.14 * p : 0.05 + 0.05 * p) * strike.shake);

    // 本次事件挖掉的土方（R³）：变形前后高度场差值，整球统计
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
    // 碎石实体预算 = 碎片池余量（已在场 + 排队等待生成 + 空中未落地，都占名额）
    const pending = this.fragments.pending ? this.fragments.pending.length : 0;
    const budget = Math.max(
      0,
      this.fragments.max - this.fragments.items.length - pending - (this.ejecta ? this.ejecta.flyingCount() : 0),
    );
    // 块数与单块尺寸都由坑体积反推（不是固定条数）；power 同时影响初速
    const plan = planBurst({ power: p, skill, craterVol, budget });
    let spawnCount = 0;
    if (this.ejecta) {
      // 飞行碎石由 Ejecta 在 'impact' 事件里生成（同一次 cast、同一 power/方向），
      // 落地后转成 Fragments 持久实体，交给小人搬运。
      spawnCount = plan.count;
    } else {
      // 没有 Ejecta 的旧运行方式：保持原有碎片行为
      spawnCount = count;
      this.fragments.spawn(d, count, {
        power: p,
        skill,
        spread: (skill === 'boom' ? 0.62 : skill === 'slash' ? 0.42 : 0.34) * brushScale() * strike.brush,
        // 冲量方向以实际炸点为准；每块按自身质量和相对炸点角度得到不同速度
        blastDir: d,
      });
    }
    // 挖掉多少土 = 待搬运多少质量：Σ碎块质量 = massPerR3 × 实测坑体积（坑与碎石同一质量账）
    this.ledger.strip(this.ejecta ? plan.massTotal : cfg.clayCost);
    // 任务 A：有特效层就交给 ImpactFx（贴片/碎屑/冲击波/闪光），没有则用旧单环；
    // 贴片/冲击波范围也随笔刷放大，和真实坑口对齐
    if (this.fx) {
      this.fx.impact({
        skill,
        dir: d,
        power: p,
        radiusScale: brushScale() * strike.brush,
        grade: strike.grade.id,
        fxBoost: strike.fx,
        force: Number.isFinite(opts.force) ? opts.force : p,
      });
    } else {
      this.spawnRing(d, radius * (skill === 'boom' ? 2.8 : 2.0) * (0.75 + 0.35 * p), skill === 'boom' ? '#ffb27a' : '#bfe9ff');
    }

    // 实际命中范围：与 deform 的核心半径一致；斩击要把 9 个采样点的跨度也算进去
    const hitAngle = skill === 'slash' ? radius + 4 * 0.043 : radius * 1.25;
    // 命中反馈只走 bus（Game 震屏/顿帧、MinionSystem 布偶、PhoneRemote 回推各自订阅）
    this.bus.emit('impact', {
      skill, dir: d, power: p, hitAngle, craterVolume: craterVol, plan,
      grade: strike.grade.id,
      force: Number.isFinite(opts.force) ? opts.force : p,
    });
    this.bus.emit('fragment', { count: spawnCount, mass: this.ejecta ? plan.massTotal : cfg.clayCost });
    return true;
  }

  cooldownRatio(skill) {
    return Math.min(1, Math.max(0, this.cooldowns[skill] / SKILLS[skill].cooldown));
  }

  update(dt) {
    this.cooldowns.punch = Math.max(0, this.cooldowns.punch - dt);
    this.cooldowns.slash = Math.max(0, this.cooldowns.slash - dt);
    this.cooldowns.boom = Math.max(0, this.cooldowns.boom - dt);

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

  clearCooldowns() {
    this.cooldowns = { punch: 0, slash: 0, boom: 0 };
  }
}
