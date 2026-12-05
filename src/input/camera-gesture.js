/**
 * 摄像头体感手势识别 —— 纯函数 + 状态机，不碰 DOM，可用 node 直接测。
 *
 * 输入是 MediaPipe Pose 的归一化 landmark（x 向右、y 向下、z 越小越靠近镜头）。
 * 双腕各自缓存短时间窗样本，取「峰值速度」时刻的速度向量做方向分类：
 *   朝镜头推近（-z，且手腕-肩距离变大）→ punch
 *   拉回（+z，且距离变小）→ boom
 *   其余（横向 / 纵向挥动）→ slash
 * 力度由峰值速度归一化（与手机 swing.js 的 power 语义一致，0.35–1）。
 */

export const CAMERA_DEFAULTS = {
  windowMs: 110,        // 速度估计窗口（毫秒）
  historyMs: 320,       // 每个手腕保留的样本时长
  armSpeed: 1.0,        // 起挥阈值（归一化单位 / 秒）
  disarmSpeed: 0.4,     // 收招阈值
  quietFrames: 3,       // 连续多少帧低于收招阈值算结束
  minSwingMs: 80,       // 有效挥动最短时长（30fps 下约 3 帧）
  maxSwingMs: 700,
  cooldownMs: 320,      // 两次出招最小间隔
  zDominance: 1.15,     // 推/拉证据需强于横向证据的倍数
  sizeWeight: 0.45,     // 手腕-肩距离变化率在推/拉证据里的权重
  powerMinSpeed: 1.1,   // 力度最低速度（低于此按最低力度）
  powerMaxSpeed: 3.6,   // 力度拉满速度
  powerFloor: 0.35,
  powerEase: 0.75,
  minVisibility: 0.5,   // landmark 可见度低于此忽略该手腕
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** 峰值速度 → 0.35–1 的力度（对数感的手感曲线，与手机端一致的量纲语义） */
export function powerFromSpeed(speed, opts = CAMERA_DEFAULTS) {
  const t = clamp((speed - opts.powerMinSpeed) / (opts.powerMaxSpeed - opts.powerMinSpeed), 0, 1);
  return clamp(opts.powerFloor + (1 - opts.powerFloor) * Math.pow(t, opts.powerEase), opts.powerFloor, 1);
}

/**
 * 速度向量 → 招式。sizeRate 是手腕-肩 2D 距离的变化率（1/s）：
 * 推近镜头时手会显得更“长”（距离变大），拉回时变小，用来辅助 z 轴判定。
 */
export function classifyVelocity(vx, vy, vz, sizeRate = 0, opts = CAMERA_DEFAULTS) {
  const lateral = Math.hypot(vx, vy);
  const push = Math.max(0, -vz) + Math.max(0, sizeRate) * opts.sizeWeight;
  const pull = Math.max(0, vz) + Math.max(0, -sizeRate) * opts.sizeWeight;
  if (push > 0 && push > lateral * opts.zDominance) return 'punch';
  if (pull > 0 && pull > lateral * opts.zDominance) return 'boom';
  return 'slash';
}

/**
 * 单手（或双手各一个实例/同实例多 id）挥动检测器。
 * 用法：每帧对每个手腕调用 push(id, t, wrist, shoulder)，
 * 返回非 null 表示完成一次挥动：{ skill, power, speed, hand }。
 */
export class CameraSwingTracker {
  constructor(opts = {}) {
    this.opts = { ...CAMERA_DEFAULTS, ...opts };
    this.hands = new Map();
    this.lastEmit = -Infinity;
  }

  reset() {
    this.hands.clear();
    this.lastEmit = -Infinity;
  }

  push(id, t, wrist, shoulder) {
    const o = this.opts;
    if (!wrist || !shoulder) return null;
    if ((wrist.visibility ?? 1) < o.minVisibility) return null;
    if (!Number.isFinite(wrist.x) || !Number.isFinite(wrist.y)) return null;

    let st = this.hands.get(id);
    if (!st) {
      st = {
        samples: [],
        active: false,
        startT: 0,
        peakSpeed: 0,
        peakV: { x: 0, y: 0, z: 0 },
        peakSizeRate: 0,
        quiet: 0,
      };
      this.hands.set(id, st);
    }

    const size = Math.hypot(wrist.x - shoulder.x, wrist.y - shoulder.y);
    st.samples.push({ t, x: wrist.x, y: wrist.y, z: wrist.z, size });
    const minT = t - o.historyMs;
    while (st.samples.length > 2 && st.samples[0].t < minT) st.samples.shift();

    // —— 用约 windowMs 前的样本估计速度（降低单帧抖动）——
    let v = null;
    let sizeRate = 0;
    const target = t - o.windowMs;
    let ref = null;
    for (let i = st.samples.length - 2; i >= 0; i -= 1) {
      if (st.samples[i].t <= target + 1) {
        ref = st.samples[i];
        break;
      }
    }
    if (!ref) ref = st.samples[0];
    const cur = st.samples[st.samples.length - 1];
    const dt = (t - ref.t) / 1000;
    if (dt >= 0.03) {
      v = {
        x: (cur.x - ref.x) / dt,
        y: (cur.y - ref.y) / dt,
        z: (cur.z - ref.z) / dt,
      };
      sizeRate = (cur.size - ref.size) / dt;
    }
    const speed = v ? Math.hypot(v.x, v.y, v.z) : 0;

    // —— 挥动分段状态机 ——
    if (!st.active) {
      if (speed >= o.armSpeed) {
        st.active = true;
        st.startT = t;
        st.peakSpeed = speed;
        st.peakV = v || { x: 0, y: 0, z: 0 };
        st.peakSizeRate = sizeRate;
        st.quiet = 0;
      }
      return null;
    }

    if (v && speed > st.peakSpeed) {
      st.peakSpeed = speed;
      st.peakV = v;
      st.peakSizeRate = sizeRate;
    }
    if (speed < o.disarmSpeed) st.quiet += 1;
    else st.quiet = 0;

    const elapsed = t - st.startT;
    if (elapsed < o.maxSwingMs && st.quiet < o.quietFrames) return null;

    st.active = false;
    st.quiet = 0;
    if (elapsed < o.minSwingMs || st.peakSpeed < o.armSpeed) return null;
    if (t - this.lastEmit < o.cooldownMs) return null;
    this.lastEmit = t;

    return {
      skill: classifyVelocity(st.peakV.x, st.peakV.y, st.peakV.z, st.peakSizeRate, o),
      power: powerFromSpeed(st.peakSpeed, o),
      speed: st.peakSpeed,
      hand: id,
    };
  }
}
