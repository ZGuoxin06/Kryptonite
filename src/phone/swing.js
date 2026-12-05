/**
 * 挥动识别 · 速度 + 方向 分类器。
 *
 * 与 DOM 完全无关的纯模块，可以直接用 node 跑模拟样本测试：
 *   node swing_test.mjs ./swing.js
 *
 * 算法：
 *   - 速度估计：线性加速度（优先用设备给的 e.acceleration，缺失时低通估重力再相减）
 *     对时间积分，加指数阻尼抑制漂移；一次挥动内记录峰值速度向量。
 *   - 方向判定：设备坐标系（x 右 / y 上 / z 垂直屏幕指向使用者）中峰值速度的主导轴：
 *       z 负向（朝电脑推出、远离使用者） → punch 拳击
 *       x / y 主导（横挥、竖劈）          → slash 斩击
 *       z 正向（拉回使用者）              → boom  爆破
 *   - 力度：峰值速度在 [minSpeed, fullSpeed] 上归一化 → power ∈ [powerFloor, 1]。
 *
 * 招式映射集中在 DIRECTION_RULES：加新招式只需往表里加一条规则
 * （axis + sign，sign 为 0 表示不分正负）。
 *
 * 力感：除了峰值速度，还记录峰值线性加速度与加速度变化率（jerk），
 * 交给 core/force.js 换算成 C/B/A/S/SS/SSS 六档，供特效/笔刷/坑深联动。
 */
import { forceFromSwing, gradeFromForce } from '../core/force.js';

export const SWING_DEFAULTS = {
  // —— 信号处理 ——
  gravityTau: 0.3,     // 重力低通时间常数（s），仅在没有线性加速度的设备上用
  gravityBand: 1.6,    // 只在 | |a| - 9.81 | 小于该值（≈静止）时才更新重力估计，
                       // 避免剧烈挥动把重力拖偏、收尾时产生假回弹
  velocityTau: 0.4,    // 速度积分阻尼（s）：抑制漂移，挥动峰值仍能跟上

  // —— 挥动起止 ——
  armAccel: 7.5,       // 起挥阈值：线性加速度模长 m/s²
  disarmAccel: 2.5,    // 收尾阈值：低于该加速度视为动作结束
  quietSamples: 3,     // 连续安静样本数（60Hz ≈ 50ms）
  minSwingMs: 100,     // 有效挥动最短时长
  maxSwingMs: 650,     // 超时强制收尾，防止端着手机持续倾斜被当成挥动
  cooldownMs: 320,     // 两次识别最小间隔（过滤出拳后的自然回手）

  // —— 速度 → 力度 ——
  minSpeed: 0.55,      // 低于此峰值速度（m/s）视为无效挥动
  fullSpeed: 3.2,      // 达到此峰值速度即 power = 1
  powerFloor: 0.35,    // 有效挥动的最小力度

  // —— 方向 ——
  zDominance: 1.12,    // |vz| 至少是侧向最大分量的多少倍，才判为推 / 收
};

/** 方向 → 招式 映射表（可扩展） */
export const DIRECTION_RULES = [
  { id: 'push', axis: 'z', sign: -1, skill: 'punch', label: '推 · 拳击' },
  { id: 'pull', axis: 'z', sign: 1, skill: 'boom', label: '收 · 爆破' },
  { id: 'sweep', axis: 'x', sign: 0, skill: 'slash', label: '横 · 斩击' },
  { id: 'chop', axis: 'y', sign: 0, skill: 'slash', label: '竖 · 斩击' },
];

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** 峰值速度 → 归一化力度 */
export function powerFromSpeed(speed, cfg = SWING_DEFAULTS) {
  const span = Math.max(0.0001, cfg.fullSpeed - cfg.minSpeed);
  const t = clamp((speed - cfg.minSpeed) / span, 0, 1);
  const eased = Math.pow(t, 0.7); // 轻微前置曲线：中等挥速也有可观力度
  return clamp(cfg.powerFloor + (1 - cfg.powerFloor) * eased, 0, 1);
}

/** 峰值速度向量 → 招式（速度不足返回 null） */
export function classifyVelocity(v, cfg = SWING_DEFAULTS, rules = DIRECTION_RULES) {
  const speed = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(speed) || speed < cfg.minSpeed) return null;

  const ax = Math.abs(v.x);
  const ay = Math.abs(v.y);
  const az = Math.abs(v.z);
  let axis = ax >= ay ? 'x' : 'y';
  if (az >= Math.max(ax, ay) * cfg.zDominance) axis = 'z';

  const sign = v[axis] < 0 ? -1 : 1;
  const rule = rules.find((r) => r.axis === axis && (r.sign === 0 || r.sign === sign));
  if (!rule) return null;
  return { skill: rule.skill, id: rule.id, label: rule.label, axis, sign, speed };
}

export class SwingDetector {
  constructor(cfg = {}) {
    this.cfg = { ...SWING_DEFAULTS, ...cfg };
    this.reset();
  }

  reset() {
    this.gravity = null;
    this.vel = { x: 0, y: 0, z: 0 };
    this.lastT = 0;
    this.lastAcc = null;
    this.seg = null;
    this.lastEmitT = -Infinity;
  }

  /**
   * 喂一个传感器样本。
   * @param {number} t 毫秒时间戳（event.timeStamp 或 performance.now()）
   * @param {{x:number,y:number,z:number}|null} incl 加速度（含重力，m/s²）
   * @param {{x:number,y:number,z:number}|null} lin 线性加速度（不含重力，m/s²，可空）
   * @returns {{skill:string,label:string,power:number,force:number,grade:string,speed:number,axis:string,sign:number,duration:number}|null}
   *          一次挥动收尾时返回识别结果（含力感评级），其余情况返回 null
   */
  push(t, incl, lin) {
    const cfg = this.cfg;
    if (!incl && !lin) return null;

    const dt = this.lastT ? clamp((t - this.lastT) / 1000, 0.002, 0.06) : 0;
    this.lastT = t;

    const acc = this.linearFrom(incl, lin, dt);
    if (!acc) return null;

    // 积分 + 阻尼
    const decay = Math.exp(-dt / cfg.velocityTau);
    this.vel.x = this.vel.x * decay + acc.x * dt;
    this.vel.y = this.vel.y * decay + acc.y * dt;
    this.vel.z = this.vel.z * decay + acc.z * dt;
    const speed = Math.hypot(this.vel.x, this.vel.y, this.vel.z);
    const aMag = Math.hypot(acc.x, acc.y, acc.z);
    // 加速度变化率：味精一样的“爆发感”，比峰值速度更早出现；限幅防传感器尖峰
    const prev = this.lastAcc;
    const jerk = prev && dt > 0
      ? Math.min(3000, Math.hypot(acc.x - prev.x, acc.y - prev.y, acc.z - prev.z) / dt)
      : 0;
    this.lastAcc = acc;

    if (this.seg) {
      const seg = this.seg;
      if (speed > seg.peakSpeed) {
        seg.peakSpeed = speed;
        seg.peakV = { x: this.vel.x, y: this.vel.y, z: this.vel.z };
      }
      if (aMag > seg.peakAccel) seg.peakAccel = aMag;
      // 收手减速不算“挥得快”，只在施力段记录加速度变化率
      if (aMag >= cfg.disarmAccel && jerk > seg.peakJerk) seg.peakJerk = jerk;
      if (aMag >= cfg.disarmAccel) seg.quiet = 0;
      else seg.quiet += 1;

      const dur = t - seg.t0;
      if (seg.quiet >= cfg.quietSamples || dur >= cfg.maxSwingMs) {
        this.seg = null;
        // 收尾清零速度，避免残余漂移影响下一挥的方向判断
        this.vel.x = 0;
        this.vel.y = 0;
        this.vel.z = 0;
        return this.finish(seg, t);
      }
      return null;
    }

    if (aMag >= cfg.armAccel && t - this.lastEmitT >= cfg.cooldownMs) {
      this.seg = {
        t0: t,
        peakSpeed: speed,
        peakV: { x: this.vel.x, y: this.vel.y, z: this.vel.z },
        peakAccel: aMag,
        peakJerk: aMag >= cfg.armAccel ? jerk : 0,
        quiet: 0,
      };
    }
    return null;
  }

  finish(seg, t) {
    const dur = t - seg.t0;
    if (dur < this.cfg.minSwingMs) return null;

    const cls = classifyVelocity(seg.peakV, this.cfg);
    if (!cls) return null;

    this.lastEmitT = t;
    const power = Math.round(powerFromSpeed(cls.speed, this.cfg) * 1000) / 1000;
    // 加速度主导：轻挥即使速度不低也拿不到高评级，猛甩一下就能冲上 S/SS/SSS
    const force = forceFromSwing({
      peakAccel: seg.peakAccel,
      peakJerk: seg.peakJerk,
      speed: cls.speed,
      power,
    });
    const grade = gradeFromForce(force);
    return {
      skill: cls.skill,
      id: cls.id,
      label: cls.label,
      axis: cls.axis,
      sign: cls.sign,
      speed: Math.round(cls.speed * 100) / 100,
      power,
      force,
      grade: grade.id,
      gradeName: grade.name,
      peakAccel: Math.round(seg.peakAccel * 10) / 10,
      duration: Math.round(dur),
    };
  }

  /** 线性加速度：优先用设备给的 e.acceleration，否则低通估重力后相减 */
  linearFrom(incl, lin, dt) {
    const cfg = this.cfg;
    if (lin && Number.isFinite(lin.x) && Number.isFinite(lin.y) && Number.isFinite(lin.z)) {
      return { x: lin.x, y: lin.y, z: lin.z };
    }
    if (!incl || !Number.isFinite(incl.x)) return null;
    if (!this.gravity) {
      this.gravity = { x: incl.x, y: incl.y, z: incl.z };
      return null;
    }
    // 只在接近静止（模长≈g）时更新重力估计，运动段保持重力方向不变
    const nearRest = Math.abs(Math.hypot(incl.x, incl.y, incl.z) - 9.81) < cfg.gravityBand;
    if (nearRest) {
      const k = 1 - Math.exp(-(dt || 1 / 60) / cfg.gravityTau);
      this.gravity.x += (incl.x - this.gravity.x) * k;
      this.gravity.y += (incl.y - this.gravity.y) * k;
      this.gravity.z += (incl.z - this.gravity.z) * k;
    }
    return { x: incl.x - this.gravity.x, y: incl.y - this.gravity.y, z: incl.z - this.gravity.z };
  }
}
