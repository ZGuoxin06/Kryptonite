/**
 * 摄像头体感手势（任务 B）—— 纯函数 + 状态机，不碰 DOM，可用 node 直接测。
 * cam-v3：围绕「真人一定能触发」重写判定，先灵敏度、后细腻度。
 *
 * 输入为 MediaPipe Hand Landmarker 的 21 个归一化手部 landmark（无 visibility 字段）。
 * 两招：
 *   ① 握拳保持 ~0.2s（自然握 0.5~1s 同样触发，且一次握拳只炸一次）→ boom
 *   ② 张掌或握拳朝镜头推近 → punch，推近速度 → power
 *
 * 关键设计（对应真机「识别到手但没反应」的排查结论）：
 *  - 手部尺寸用 21 点 2D 包围盒对角线（最稳）；z 仅作辅助证据。
 *  - 推近指标 metric = max(相对尺寸增长率, 相对 z 逼近率)，单位 1/s；
 *    强推约 300ms 立即出手，普通推在收招时结算，不再依赖单一 z 速度阈值。
 *  - 时间戳内部强制单调递增，避免 VIDEO 模式重复/回退时间戳抛错。
 *  - 手贴画面边缘（刚入画）不判定推近，避免「手伸进来」被当成推拳。
 *  - 不再因推拳锁死握拳；握拳爆炸只靠冷却 + 松手复位控制。
 */

export const HAND_DEFAULTS = {
  // —— 通用 ——
  minSize: 0.05,       // 手部包围盒对角线下限（归一化），太小视为没伸进画面
  historyMs: 320,      // 每只手保留的样本时长
  windowMs: 150,       // 速度 / 增长参考窗口
  minDt: 0.05,         // 参考窗最小时间跨度（秒）

  // —— 推近 → punch（张掌或拳都可） ——
  pushStart: 0.3,      // 推近指标起势阈值（相对速度 1/s）
  pushStrong: 0.95,    // 强推直接出手，不等收招
  pushDisarm: 0.16,    // 收招阈值
  quietFrames: 3,      // 连续多少帧低于收招阈值算推拳结束
  minPushMs: 70,
  maxPushMs: 600,
  punchCooldownMs: 420,
  punchSuppressMs: 550, // 出手后的不应期，防止一次推近连发
  zWeight: 0.9,        // z 逼近在读近指标里的权重
  powerMin: 0.4,       // 力度映射：指标 0.4 → 最低力度
  powerMax: 2.2,       // 指标 2.2 → 满力度
  powerFloor: 0.35,
  powerEase: 0.75,

  // —— 握拳 → boom ——
  curlRatio: 1.6,      // 指尖到腕 < 指根到腕 × 该值 → 该指蜷曲（队友放宽到 1.6，保留）
  fistFingers: 3,      // 至少 3 根手指蜷曲才算拳头
  fistHoldMs: 180,     // 保持时长（规范 ~200ms）
  fistStillSpeed: 2.0, // 手移动太快 = 在推拳，不累积爆炸蓄力
  fistCooldownMs: 900, // 两次握拳爆炸最小间隔
  fistReleaseMs: 150,  // 松手多久后允许下一次握拳
  punchBoomGapMs: 500, // 推拳后至少隔多久才允许握拳爆炸（防顺势炸）
};

const FINGERS = [
  [5, 8],   // 食指 mcp / tip
  [9, 12],  // 中指
  [13, 16], // 无名指
  [17, 20], // 小指
];
const PALM_POINTS = [0, 5, 9, 13, 17];
const EDGE_MARGIN = 0.015;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** 峰值推近指标 → 0.35–1 的力度（与手机端 power 语义一致） */
export function powerFromSpeed(speed, opts = HAND_DEFAULTS) {
  const t = clamp((speed - opts.powerMin) / (opts.powerMax - opts.powerMin), 0, 1);
  return clamp(opts.powerFloor + (1 - opts.powerFloor) * Math.pow(t, opts.powerEase), opts.powerFloor, 1);
}

/** 21 点 2D 包围盒：尺寸最稳的「手有多大 / 在变多大」度量 */
export function handBox(lms) {
  if (!lms || lms.length < 21) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let n = 0;
  for (let i = 0; i < 21; i += 1) {
    const p = lms[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    n += 1;
  }
  if (n < 15) return null;
  const w = maxX - minX;
  const h = maxY - minY;
  return {
    minX, minY, maxX, maxY, w, h,
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    size: Math.hypot(w, h),
  };
}

/** 手掌中心 / 尺寸（3D 距离，手朝镜头时 2D 会缩水；用于 z 逼近与调试显示） */
export function palmInfo(lms) {
  if (!lms || lms.length < 21) return null;
  const wrist = lms[0];
  if (!wrist || !Number.isFinite(wrist.x) || !Number.isFinite(wrist.y)) return null;
  if ((wrist.visibility ?? 1) < 0.01) return null;

  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const idx of PALM_POINTS) {
    const p = lms[idx] || wrist;
    sx += p.x;
    sy += p.y;
    sz += p.z || 0;
  }
  const n = PALM_POINTS.length;
  const mcp = lms[9] || wrist;
  const dx = mcp.x - wrist.x;
  const dy = mcp.y - wrist.y;
  const dz = (mcp.z || 0) - (wrist.z || 0);
  return {
    x: sx / n,
    y: sy / n,
    z: sz / n,
    size: Math.hypot(dx, dy, dz),
  };
}

/** 手指蜷曲计数 → 是否握拳（3D 距离，避免“手掌朝向镜头”被误判） */
export function fistScore(lms, opts = HAND_DEFAULTS) {
  if (!lms || lms.length < 21) return 0;
  const wrist = lms[0];
  let curled = 0;
  for (const [mcpIdx, tipIdx] of FINGERS) {
    const mcp = lms[mcpIdx];
    const tip = lms[tipIdx];
    if (!mcp || !tip) continue;
    const dmcp = Math.hypot(mcp.x - wrist.x, mcp.y - wrist.y, (mcp.z || 0) - (wrist.z || 0));
    const dtip = Math.hypot(tip.x - wrist.x, tip.y - wrist.y, (tip.z || 0) - (wrist.z || 0));
    if (dmcp > 1e-5 && dtip < dmcp * opts.curlRatio) curled += 1;
  }
  return curled;
}

export function isFist(lms, opts = HAND_DEFAULTS) {
  return fistScore(lms, opts) >= opts.fistFingers;
}

/** 旧版接口保留：速度向量 → 是否朝镜头推（新逻辑改用 metric，不再单看 z） */
export function isForwardPush(vx, vy, vz, sizeRate = 0) {
  const lateral = Math.hypot(vx, vy);
  const push = Math.max(0, -vz) + Math.max(0, sizeRate) * 0.7;
  return push > 0.05 && push > lateral * 1.05;
}

/**
 * 单手手势检测器。每帧对每只手调用 push(id, t, landmarks)：
 * 返回 null 或 { skill: 'punch'|'boom', power, speed, hand }。
 */
export class HandGestureTracker {
  constructor(opts = {}) {
    this.opts = { ...HAND_DEFAULTS, ...opts };
    this.hands = new Map();
    this.lastPunch = -Infinity;
    this.lastBoom = -Infinity;
    this.lastT = 0;
  }

  reset() {
    this.hands.clear();
    this.lastPunch = -Infinity;
    this.lastBoom = -Infinity;
    this.lastT = 0;
  }

  /** 手从画面消失时调用：推拳进行到一半也可能立刻结算（真人推完手常直接收回） */
  drop(id, t = this.lastT) {
    const st = this.hands.get(id);
    this.hands.delete(id);
    if (!st || !st.push || !st.push.active) return null;
    const at = this._mono(t);
    const elapsed = at - st.push.startT;
    st.push.active = false;
    if (elapsed < this.opts.minPushMs || st.push.peak < this.opts.pushStart) return null;
    if (at - this.lastPunch < this.opts.punchCooldownMs) return null;
    this.lastPunch = at;
    return { skill: 'punch', power: powerFromSpeed(st.push.peak, this.opts), speed: st.push.peak, hand: id };
  }

  /** 诊断读数（面板用）：当前这只手的状态 */
  debug(id, t = this.lastT) {
    const st = this.hands.get(id);
    if (!st) return null;
    return {
      fist: !!st.lastFist,
      curled: st.lastCurled || 0,
      holdMs: st.fistSince ? Math.max(0, t - st.fistSince) : 0,
      metric: st.metric || 0,
      pushActive: !!(st.push && st.push.active),
      latched: !!st.boomLatched,
      size: st.size || 0,
    };
  }

  _mono(t) {
    const v = Number.isFinite(t) ? t : this.lastT + 16;
    this.lastT = Math.max(this.lastT + 0.01, v); // VIDEO 模式时间戳严格递增
    return this.lastT;
  }

  _state(id) {
    let st = this.hands.get(id);
    if (!st) {
      st = {
        samples: [],
        since: 0,
        size: 0,
        metric: 0,
        lastFist: false,
        lastCurled: 0,
        fistSince: 0,
        boomLatched: false,
        openSince: 0,
        push: { active: false, startT: 0, peak: 0, quiet: 0, suppressUntil: 0 },
      };
      this.hands.set(id, st);
    }
    return st;
  }

  push(id, t, lms) {
    const o = this.opts;
    const box = handBox(lms);
    if (!box || box.size < o.minSize) {
      this.hands.delete(id); // 手太小 / 缺失：清状态，等真正入画
      return null;
    }
    t = this._mono(t);

    const st = this._state(id);
    if (!st.since) st.since = t;
    const palm = palmInfo(lms) || { x: box.x, y: box.y, z: 0, size: box.size / 2 };
    st.size = box.size;
    st.samples.push({ t, size: palm.size, box: box.size, x: palm.x, y: palm.y, z: palm.z });
    const minT = t - o.historyMs;
    while (st.samples.length > 2 && st.samples[0].t < minT) st.samples.shift();

    // —— 参考样本（约 windowMs 前的点）→ 推近指标 ——
    let ref = st.samples[0];
    const target = t - o.windowMs;
    for (let i = st.samples.length - 2; i >= 0; i -= 1) {
      if (st.samples[i].t <= target + 1) {
        ref = st.samples[i];
        break;
      }
    }
    const cur = st.samples[st.samples.length - 1];
    const dt = (t - ref.t) / 1000;
    let metric = 0;
    let speed3 = 0;
    if (dt >= o.minDt) {
      // 取「手掌尺寸」与「包围盒」增长率的较小者：
      // 真推近两者都变大；张开/收回手指只让包围盒变大，手掌尺寸不变 → 不误判推拳。
      const relGrowPalm = (cur.size - ref.size) / Math.max(ref.size, 1e-3) / dt;
      const relGrowBox = (cur.box - ref.box) / Math.max(ref.box, 1e-3) / dt;
      const relGrow = Math.min(relGrowPalm, relGrowBox);
      const relZ = (ref.z - cur.z) / Math.max(cur.size, 1e-3) / dt;            // z 变小（逼近）1/s
      metric = Math.max(0, relGrow, relZ * o.zWeight);
      speed3 = Math.hypot(cur.x - ref.x, cur.y - ref.y, cur.z - ref.z) / dt;
    }
    st.metric = metric;

    // —— ① 握拳蓄力 → boom ——
    const curled = fistScore(lms, o);
    const fist = curled >= o.fistFingers;
    st.lastFist = fist;
    st.lastCurled = curled;
    if (!fist) {
      st.fistSince = 0;
      if (!st.openSince) st.openSince = t;
      if (st.boomLatched && t - st.openSince >= o.fistReleaseMs) st.boomLatched = false;
    } else if (speed3 >= o.fistStillSpeed || metric >= o.pushStart) {
      st.fistSince = 0; // 手在快速移动 / 明显推近：算推拳，不蓄爆炸
    } else {
      st.openSince = 0;
      if (!st.boomLatched) {
        if (!st.fistSince) st.fistSince = t;
        const cooled = t - this.lastBoom >= o.fistCooldownMs;
        const afterPunch = t - this.lastPunch >= o.punchBoomGapMs;
        if (t - st.fistSince >= o.fistHoldMs && cooled && afterPunch) {
          st.boomLatched = true;
          st.fistSince = 0;
          st.push.active = false;
          st.push.quiet = 0;
          this.lastBoom = t;
          return { skill: 'boom', power: 1, speed: speed3, hand: id };
        }
      }
    }

    // —— ② 推近 → punch（张掌或拳都算） ——
    const P = st.push;
    const touchEdge = box.minX < EDGE_MARGIN || box.maxX > 1 - EDGE_MARGIN || box.minY < EDGE_MARGIN || box.maxY > 1 - EDGE_MARGIN;
    if (!P.active) {
      const warmed = t - st.since >= 120; // 手刚入画的两三帧不判推，防“伸进来”被当成推拳
      if (warmed && !touchEdge && t >= P.suppressUntil && metric >= o.pushStart) {
        P.active = true;
        P.startT = t;
        P.peak = metric;
        P.quiet = 0;
      }
      return null;
    }

    if (metric > P.peak) P.peak = metric;
    if (metric < o.pushDisarm) P.quiet += 1;
    else P.quiet = 0;

    const elapsed = t - P.startT;
    if (elapsed < o.minPushMs) return null;

    // 强推：约 300ms 后不必等收招，直接出手（真人推掌反馈要快）
    const strongNow = P.peak >= o.pushStrong && elapsed >= 260;
    const released = P.quiet >= o.quietFrames || elapsed >= o.maxPushMs;
    if (!strongNow && !released) return null;

    P.active = false;
    P.quiet = 0;
    P.suppressUntil = t + o.punchSuppressMs;
    if (elapsed < o.minPushMs || P.peak < o.pushStart) return null;
    if (t - this.lastPunch < o.punchCooldownMs) return null;

    this.lastPunch = t;
    st.fistSince = 0;
    return {
      skill: 'punch',
      power: powerFromSpeed(P.peak, o),
      speed: P.peak,
      hand: id,
    };
  }
}
