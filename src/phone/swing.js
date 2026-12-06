/**
 * 挥动识别 · 速度 + 方向 + 力感 分类器（自适应 / 多传感器融合）。
 *
 * 与 DOM 完全无关的纯模块，可以直接用 node 跑模拟样本测试。
 *
 * 相比旧版的变化：
 *   1) 自适应阈值：calibrate() 采集静止样本估出噪声底，阈值随设备灵敏度调整，
 *      不再对安卓旗舰和小米入门机用同一套数字；
 *   2) 方向判定：用「施力段净位移 + 峰值速度」加权，而不是只看瞬时速度向量，
 *      手抖 / 挥到一半转向不会再把横斩判成拳击；
 *   3) 陀螺仪融合：rotationRate 参与横 / 竖判定，平移（推 / 收）仍以加速度为准；
 *   4) 换向即斩：从一次发力的起点开始累计加速度方向，方向反转的那一帧立即结算，
 *      不再需要来回摇动蓄力，也不再吞掉回手那一招；
 *   5) 平滑积分：积分用平滑加速度、爆发力用原始峰值，既稳又不丢爆发感。
 *
 * 输出格式与旧版完全一致（额外多了 gyroAxis / calibrated 等诊断字段），
 * force.js / controller.js / 桌面链路无需改动即可继续工作。
 */
import { forceFromSwing, gradeFromForce } from '../core/force.js';

export const SWING_DEFAULTS = {
  // —— 信号处理 ——
  gravityTau: 0.3,     // 重力低通时间常数（s），仅在没有线性加速度的设备上用
  gravityBand: 1.6,    // 只在 | |a| - 9.81 | 小于该值（≈静止）时才更新重力估计
  velocityTau: 0.4,    // 速度积分阻尼（s）
  smooth: 0.55,        // 积分用加速度的平滑系数（0=完全平滑，1=不平滑）

  // —— 挥动起止 ——
  armAccel: 7.5,       // 未校准时的起挥阈值；校准后由噪声底自适应
  armAccelMin: 3.0,    // 校准后起挥阈值下限，避免超灵敏设备误触
  noiseK: 4.0,         // 起挥阈值 = max(armAccelMin, 静止噪声 × noiseK)
  disarmAccel: 2.5,    // 未校准时收尾阈值；校准后 = max(1.2, 噪声 × 1.5)
  quietSamples: 3,     // 连续安静样本数（60Hz ≈ 50ms）
  minSwingMs: 45,      // 一次蓄势的最短时长：换向出招要跟手
  maxSwingMs: 500,     // 超时强制收尾
  cooldownMs: 70,      // 两次识别最小间隔（连击要快）
  reverseDot: -0.38,   // 新发力方向与起点累计方向夹角 >112° 视为换向
  reverseMinAccel: 3.8,// 换向必须是一记真发力，不是手抖
  reverseMinMs: 40,    // 换向出招的最短蓄势时间

  // —— 速度 → 力度 ——
  minSpeed: 0.55,
  fullSpeed: 3.2,
  powerFloor: 0.35,

  // —— 方向 ——
  zDominance: 1.12,    // |vz| 至少是侧向最大分量的多少倍才判为推 / 收
  dispWeight: 0.6,     // 方向判定里净位移的权重（其余给峰值速度）
  gyroAxis: 55,        // 角速度模长（°/s）超过该值才参与横 / 竖判定
  gyroMargin: 1.15,    // 主导旋转轴相对另一轴的领先倍数
};

/** 方向 → 招式 映射表（可扩展） */
export const DIRECTION_RULES = [
  { id: 'push', axis: 'z', sign: -1, skill: 'punch', label: '推 · 拳击' },
  { id: 'pull', axis: 'z', sign: 1, skill: 'boom', label: '收 · 爆破' },
  { id: 'sweep', axis: 'x', sign: 0, skill: 'slash', label: '横 · 斩击' },
  { id: 'chop', axis: 'y', sign: 0, skill: 'slash', label: '竖 · 斩击' },
];

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const norm = (v) => Math.hypot(v.x, v.y, v.z);

/** 峰值速度 → 归一化力度 */
export function powerFromSpeed(speed, cfg = SWING_DEFAULTS) {
  const span = Math.max(0.0001, cfg.fullSpeed - cfg.minSpeed);
  const t = clamp((speed - cfg.minSpeed) / span, 0, 1);
  const eased = Math.pow(t, 0.7);
  return clamp(cfg.powerFloor + (1 - cfg.powerFloor) * eased, 0, 1);
}

/**
 * 方向 → 招式。
 * @param v 峰值速度向量（力度仍用它）
 * @param extra.disp 施力段净位移，用来稳定方向
 * @param extra.gyro 峰值角速度（已映射到设备坐标 x=beta, y=gamma, z=alpha）
 */
export function classifyVelocity(v, cfg = SWING_DEFAULTS, rules = DIRECTION_RULES, extra = {}) {
  const speed = norm(v);
  if (!Number.isFinite(speed) || speed < cfg.minSpeed) return null;

  // 峰值速度与净位移都归一化后加权，避免大幅挥动时位移量级压过速度
  let dir = { x: v.x, y: v.y, z: v.z };
  const vm = speed || 1;
  const disp = extra.disp;
  if (disp) {
    const dm = norm(disp);
    if (dm > 0.02) {
      const w = clamp(cfg.dispWeight, 0, 0.85);
      dir = {
        x: (v.x / vm) * (1 - w) + (disp.x / dm) * w,
        y: (v.y / vm) * (1 - w) + (disp.y / dm) * w,
        z: (v.z / vm) * (1 - w) + (disp.z / dm) * w,
      };
    }
  }

  const ax = Math.abs(dir.x);
  const ay = Math.abs(dir.y);
  const az = Math.abs(dir.z);
  let axis = ax >= ay ? 'x' : 'y';
  if (az >= Math.max(ax, ay) * cfg.zDominance) axis = 'z';

  // 角速度只在横 / 竖之间裁决：绕 y 转 = 横挥，绕 x 转 = 竖劈；
  // 推 / 收是平移，角速度通常很弱，不会把 punch / boom 抢走。
  let gyroAxis = null;
  const g = extra.gyro;
  if (g) {
    const gx = Math.abs(g.x);
    const gy = Math.abs(g.y);
    if (Math.max(gx, gy) > cfg.gyroAxis) {
      if (gy > gx * cfg.gyroMargin) {
        axis = 'x';
        gyroAxis = 'x';
      } else if (gx > gy * cfg.gyroMargin) {
        axis = 'y';
        gyroAxis = 'y';
      }
    }
  }

  const sign = dir[axis] < 0 ? -1 : 1;
  const rule = rules.find((r) => r.axis === axis && (r.sign === 0 || r.sign === sign));
  if (!rule) return null;
  return {
    skill: rule.skill, id: rule.id, label: rule.label, axis, sign, speed, gyroAxis,
  };
}

export class SwingDetector {
  constructor(cfg = {}) {
    this.cfg = { ...SWING_DEFAULTS, ...cfg };
    this.reset();
  }

  reset() {
    const cfg = this.cfg;
    this.gravity = null;
    this.vel = { x: 0, y: 0, z: 0 };
    this.lastT = 0;
    this.lastAcc = null;
    this.smoothAcc = null;
    this.seg = null;
    this.lastEmitT = -Infinity;
    this.lastEmit = null;
    this.noise = 0;
    this.gyroBias = null;
    this.calibrated = false;
    this.armThreshold = cfg.armAccel;
    this.disarmThreshold = cfg.disarmAccel;
  }

  /**
   * 静止校准：建议开启体感后连续喂 30~40 个样本（约 0.5 秒）。
   * 估出每轴噪声的合模长，据此设定起挥 / 收尾阈值，并记录重力向量。
   * @param {Array<{x,y,z}>} accSamples 加速度样本（含重力或线性均可）
   * @param {Array<{alpha,beta,gamma}>} gyroSamples 角速度样本，可空
   * @returns {{noise:number,threshold:number,gravity:object}}
   */
  calibrate(accSamples = [], gyroSamples = []) {
    const cfg = this.cfg;
    const acc = accSamples.filter((s) => s && Number.isFinite(s.x));
    if (acc.length >= 3) {
      const mean = { x: 0, y: 0, z: 0 };
      for (const s of acc) {
        mean.x += s.x;
        mean.y += s.y;
        mean.z += s.z;
      }
      mean.x /= acc.length;
      mean.y /= acc.length;
      mean.z /= acc.length;
      let variance = 0;
      for (const s of acc) {
        variance += (s.x - mean.x) ** 2 + (s.y - mean.y) ** 2 + (s.z - mean.z) ** 2;
      }
      this.noise = Math.sqrt(variance / (acc.length - 1));
      this.gravity = { ...mean };
    } else {
      this.noise = cfg.armAccel / cfg.noiseK;
    }
    this.armThreshold = Math.max(cfg.armAccelMin, this.noise * cfg.noiseK);
    this.disarmThreshold = Math.max(1.2, this.noise * 1.5);

    const gs = (gyroSamples || []).filter((s) => s && Number.isFinite(s.beta));
    if (gs.length >= 3) {
      this.gyroBias = {
        x: gs.reduce((a, s) => a + s.beta, 0) / gs.length,
        y: gs.reduce((a, s) => a + s.gamma, 0) / gs.length,
        z: gs.reduce((a, s) => a + s.alpha, 0) / gs.length,
      };
    }
    this.calibrated = true;
    return { noise: this.noise, threshold: this.armThreshold, gravity: this.gravity };
  }

  /**
   * 喂一个传感器样本。
   * @param {number} t 毫秒时间戳
   * @param {{x,y,z}|null} incl 加速度（含重力，m/s²）
   * @param {{x,y,z}|null} lin 线性加速度（不含重力，m/s²，可空）
   * @param {{alpha,beta,gamma}|null} gyro 角速度（°/s，可空）
   */
  push(t, incl, lin, gyro = null) {
    const cfg = this.cfg;
    if (!incl && !lin) return null;

    const dt = this.lastT ? clamp((t - this.lastT) / 1000, 0.002, 0.06) : 0;
    this.lastT = t;

    const raw = this.linearFrom(incl, lin, dt);
    if (!raw) return null;

    // 积分用平滑值抗噪；爆发力仍取原始峰值，不损失“猛甩”的手感
    const s = clamp(cfg.smooth, 0, 1);
    const acc = this.smoothAcc
      ? {
          x: this.smoothAcc.x * (1 - s) + raw.x * s,
          y: this.smoothAcc.y * (1 - s) + raw.y * s,
          z: this.smoothAcc.z * (1 - s) + raw.z * s,
        }
      : raw;
    this.smoothAcc = acc;

    const decay = Math.exp(-dt / cfg.velocityTau);
    this.vel.x = this.vel.x * decay + acc.x * dt;
    this.vel.y = this.vel.y * decay + acc.y * dt;
    this.vel.z = this.vel.z * decay + acc.z * dt;
    const speed = norm(this.vel);
    const aMag = norm(raw);
    const smoothMag = norm(acc);
    const prev = this.lastAcc;
    const jerk = prev && dt > 0
      ? Math.min(3000, Math.hypot(raw.x - prev.x, raw.y - prev.y, raw.z - prev.z) / dt)
      : 0;
    this.lastAcc = raw;

    // 角速度映射到设备坐标：x=beta(绕 x 轴), y=gamma(绕 y 轴), z=alpha(绕 z 轴)
    let g = null;
    let gMag = 0;
    if (gyro && Number.isFinite(gyro.beta) && Number.isFinite(gyro.gamma)) {
      g = {
        x: gyro.beta - (this.gyroBias?.x || 0),
        y: gyro.gamma - (this.gyroBias?.y || 0),
        z: (gyro.alpha || 0) - (this.gyroBias?.z || 0),
      };
      gMag = norm(g);
    }

    const disarmT = this.disarmThreshold;

    if (this.seg) {
      const seg = this.seg;
      if (speed > seg.peakSpeed) {
        seg.peakSpeed = speed;
        seg.peakV = { x: this.vel.x, y: this.vel.y, z: this.vel.z };
      }
      if (aMag > seg.peakAccel) seg.peakAccel = aMag;
      // 施力段累计净位移：方向判定比瞬时速度稳得多
      if (smoothMag >= disarmT * 0.6) {
        seg.disp.x += this.vel.x * dt;
        seg.disp.y += this.vel.y * dt;
        seg.disp.z += this.vel.z * dt;
      }
      // 收手减速不算“挥得快”，只在施力段记录 jerk / 角速度
      if (aMag >= disarmT && jerk > seg.peakJerk) seg.peakJerk = jerk;
      if (g && gMag > seg.peakGyroMag) {
        seg.peakGyroMag = gMag;
        seg.peakGyro = g;
      }
      if (aMag >= disarmT) seg.quiet = 0;
      else seg.quiet += 1;

      // 从起点累计施力方向：换向的判定基准始终是这一记发力的起点，
      // 不是上一帧，所以一次挥动里不会在抖动中反复触发。
      if (smoothMag >= disarmT * 0.6) {
        const w = Math.min(smoothMag, 12) * dt;
        seg.accSum.x += acc.x * w;
        seg.accSum.y += acc.y * w;
        seg.accSum.z += acc.z * w;
        const m = norm(seg.accSum);
        if (m > 0.2) {
          seg.dir.x = seg.accSum.x / m;
          seg.dir.y = seg.accSum.y / m;
          seg.dir.z = seg.accSum.z / m;
        }
      }

      const dur = t - seg.t0;
      // 方向改变的瞬间就收尾：新的一记发力与起点方向相反 → 立即出招。
      // 不需要回头再挥一次来「蓄力」，也不用等速度衰减到静止。
      const reverseStrength = Math.max(this.armThreshold * 0.8, cfg.reverseMinAccel);
      if (
        dur >= cfg.reverseMinMs
        && aMag >= reverseStrength
        && norm(seg.accSum) > 0.2
        && (raw.x * seg.dir.x + raw.y * seg.dir.y + raw.z * seg.dir.z) / aMag < cfg.reverseDot
      ) {
        // 先结算上一记发力（换向就是它的结束帧），再以这一帧为新起点接着蓄力，
        // 于是来回挥时每一次换向都会出一招，而不是只在停手时出一次。
        const result = this.finish(seg, t, 'reverse');
        const seed = Math.max(1e-6, aMag);
        this.seg = {
          t0: t,
          peakSpeed: speed,
          peakV: { x: this.vel.x, y: this.vel.y, z: this.vel.z },
          peakAccel: aMag,
          peakJerk: aMag >= disarmT ? jerk : 0,
          peakGyroMag: g ? gMag : 0,
          peakGyro: g,
          disp: { x: 0, y: 0, z: 0 },
          accSum: { x: raw.x / seed, y: raw.y / seed, z: raw.z / seed },
          dir: { x: raw.x / seed, y: raw.y / seed, z: raw.z / seed },
          quiet: 0,
        };
        this.vel.x = 0;
        this.vel.y = 0;
        this.vel.z = 0;
        return result;
      }
      if (seg.quiet >= cfg.quietSamples || dur >= cfg.maxSwingMs) {
        this.seg = null;
        this.vel.x = 0;
        this.vel.y = 0;
        this.vel.z = 0;
        return this.finish(seg, t, 'end');
      }
      return null;
    }

    if (aMag >= this.armThreshold && t - this.lastEmitT >= cfg.cooldownMs) {
      this.seg = {
        t0: t,
        peakSpeed: speed,
        peakV: { x: this.vel.x, y: this.vel.y, z: this.vel.z },
        peakAccel: aMag,
        peakJerk: aMag >= disarmT ? jerk : 0,
        peakGyroMag: 0,
        peakGyro: null,
        disp: { x: 0, y: 0, z: 0 },
        accSum: { x: 0, y: 0, z: 0 },
        dir: { x: 0, y: 0, z: 0 },
        quiet: 0,
      };
    }
    return null;
  }

  finish(seg, t, reason = 'end') {
    const dur = t - seg.t0;
    if (dur < this.cfg.minSwingMs) return null;

    const cls = classifyVelocity(seg.peakV, this.cfg, DIRECTION_RULES, {
      disp: seg.disp,
      gyro: seg.peakGyro,
    });
    // 换向那一帧速度可能已经掉下来，但发力已经攒够，仍要出招。
    if (!cls && reason !== 'reverse') return null;

    const speed = cls ? cls.speed : Math.max(0.3, norm(seg.peakV));
    this.lastEmitT = t;
    this.lastEmit = { t, speed, dir: { ...seg.peakV } };
    const power = Math.round(powerFromSpeed(speed, this.cfg) * 1000) / 1000;
    // 加速度主导：轻挥即使速度不低也拿不到高评级
    const force = forceFromSwing({
      peakAccel: seg.peakAccel,
      peakJerk: seg.peakJerk,
      speed,
      power,
    });
    const grade = gradeFromForce(force);
    const reverse = reason === 'reverse';
    return {
      // 方向改变 = 一次斩击结束，无论此前累计方向指向哪条轴
      skill: reverse ? 'slash' : cls.skill,
      id: reverse ? 'reverse' : cls.id,
      label: reverse ? '换向 · 斩击' : cls.label,
      axis: reverse ? this._dominantAxis(seg.accSum) : cls.axis,
      sign: reverse ? (seg.accSum.x < 0 ? -1 : 1) : cls.sign,
      reason,
      speed: Math.round(speed * 100) / 100,
      power,
      force,
      grade: grade.id,
      gradeName: grade.name,
      peakAccel: Math.round(seg.peakAccel * 10) / 10,
      duration: Math.round(dur),
      progress: clamp(seg.peakAccel / Math.max(1, this.armThreshold * 3.2), 0, 1),
      gyroAxis: cls ? cls.gyroAxis : null,
      calibrated: this.calibrated,
    };
  }

  /** 取累计加速度的主轴，只用于换向斩的挥砍方向提示 */
  _dominantAxis(v) {
    const ax = Math.abs(v.x);
    const ay = Math.abs(v.y);
    const az = Math.abs(v.z);
    if (az >= Math.max(ax, ay)) return 'z';
    return ax >= ay ? 'x' : 'y';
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
    const nearRest = Math.abs(norm(incl) - 9.81) < cfg.gravityBand;
    if (nearRest) {
      const k = 1 - Math.exp(-(dt || 1 / 60) / cfg.gravityTau);
      this.gravity.x += (incl.x - this.gravity.x) * k;
      this.gravity.y += (incl.y - this.gravity.y) * k;
      this.gravity.z += (incl.z - this.gravity.z) * k;
    }
    return { x: incl.x - this.gravity.x, y: incl.y - this.gravity.y, z: incl.z - this.gravity.z };
  }
}
