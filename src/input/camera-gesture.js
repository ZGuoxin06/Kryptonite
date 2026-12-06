/**
 * 摄像头体感手势（任务 B）—— 纯函数 + 状态机，不碰 DOM，可用 node 直接测。
 * cam-v3：围绕「真人一定能触发」重写判定，先灵敏度、后细腻度。
 *
 * 输入为 MediaPipe Hand Landmarker 的 21 个归一化手部 landmark（无 visibility 字段）。
 * 四招：
 *   ① 握拳朝屏幕推 → punch（拳头连击），推近速度 → power
 *   ② 张掌朝屏幕推 → boom（如来神掌），推近速度 → power
 *   ③ 竖起一根手指指向屏幕 → laser（一阳指），激光贯穿星球
 *   ④ 拇指食指先捏合再捏开 → slash（斩击），张开速度 → power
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

  // —— 推近 → punch / boom（握拳=拳击，张掌=如来神掌） ——
  pushStart: 0.28,     // 推近指标起势阈值（相对速度 1/s）
  pushStrong: 0.85,    // 强推直接出手，不等收招
  pushDisarm: 0.16,    // 收招阈值
  quietFrames: 1,      // 连续多少帧低于收招阈值算推拳结束（越小越跟手）
  minPushMs: 40,
  maxPushMs: 420,
  // 连续攻击：拳击 / 掌击都没有攻击间隔；强推 ~130ms 即可出手，快回拳立刻接下一发
  strongFireMs: 130,   // 强推最短等待（旧 260ms 太肉）
  punchCooldownMs: 40,
  punchSuppressMs: 45, // 出手后的最小防抖，快速回拳会立刻接上下一发
  zWeight: 0.9,        // z 逼近在读近指标里的权重
  powerMin: 0.4,       // 力度映射：指标 0.4 → 最低力度
  powerMax: 2.2,       // 指标 2.2 → 满力度
  powerFloor: 0.35,
  powerEase: 0.75,

  // —— 握拳 / 张掌 ——
  curlRatio: 1.6,      // 指尖到腕 < 指根到腕 × 该值 → 该指蜷曲
  fistFingers: 3,      // 至少 3 根手指蜷曲才算拳头
  palmCurlMax: 1,      // 蜷曲 ≤ 1 根算张掌（掌击 → 爆炸）
  fistHoldBoom: false, // 握拳不再炸：拳头只负责拳击
  fistHoldMs: 180,
  fistStillSpeed: 2.0,
  fistCooldownMs: 0,
  fistReleaseMs: 150,
  punchBoomGapMs: 0,

  // —— 一阳指 ——
  pointRatio: 1.18,      // 指尖到腕 > 指根到腕 × 该值 → 该指伸直
  oneFingerOthers: 3,    // 其余三指蜷曲才算“竖一根”
  laserHoldMs: 90,       // 竖指保持这么久就发激光（不用非要推）
  laserCooldownMs: 110,  // 两次一阳指最短间隔

  // —— 捏开 → 斩击 ——
  // 拇指尖(4)与食指尖(8)的距离 / 掌尺寸：捏合很小、张开变大。
  pinchClose: 0.45,       // 低于该比值算“捏合”，进入待发状态
  pinchOpen: 1.0,         // 从捏合张开超过该比值 → 释放斩击
  pinchHoldMs: 45,        // 捏合保持这么久才 arm，避免瞬间抖动误触
  pinchCooldownMs: 110,   // 两次捏开最短间隔
  pinchSuppressLaserMs: 150, // 捏开后短暂抑制一阳指（张开瞬间食指会伸直）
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

/** 指尖贴着画面边缘时先不发射，避免手刚伸进画面就误触激光 */
function touchEdgePending(lms, opts) {
  const box = handBox(lms);
  if (!box) return true;
  return box.minX < EDGE_MARGIN || box.maxX > 1 - EDGE_MARGIN
    || box.minY < EDGE_MARGIN || box.maxY > 1 - EDGE_MARGIN;
}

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

/** 单指是否伸直（默认食指：5→8） */
export function fingerExtended(lms, mcpIdx = 5, tipIdx = 8, opts = HAND_DEFAULTS) {
  if (!lms || lms.length < 21) return false;
  const wrist = lms[0];
  const mcp = lms[mcpIdx];
  const tip = lms[tipIdx];
  if (!wrist || !mcp || !tip) return false;
  const dmcp = Math.hypot(mcp.x - wrist.x, mcp.y - wrist.y, (mcp.z || 0) - (wrist.z || 0));
  const dtip = Math.hypot(tip.x - wrist.x, tip.y - wrist.y, (tip.z || 0) - (wrist.z || 0));
  return dmcp > 1e-5 && dtip > dmcp * opts.pointRatio;
}

/**
 * 一阳指：食指伸直，其余三指蜷曲。拇指不参与判定（各人习惯差异太大）。
 * 返回是否成立；伸错手指（只竖中指）不算，避免误触发。
 */
export function isOneFinger(lms, opts = HAND_DEFAULTS) {
  if (!lms || lms.length < 21) return false;
  const wrist = lms[0];
  if (!fingerExtended(lms, 5, 8, opts)) return false;
  let curled = 0;
  for (const [mcpIdx, tipIdx] of [[9, 12], [13, 16], [17, 20]]) {
    const mcp = lms[mcpIdx];
    const tip = lms[tipIdx];
    if (!mcp || !tip) continue;
    const dmcp = Math.hypot(mcp.x - wrist.x, mcp.y - wrist.y, (mcp.z || 0) - (wrist.z || 0));
    const dtip = Math.hypot(tip.x - wrist.x, tip.y - wrist.y, (tip.z || 0) - (wrist.z || 0));
    if (dmcp > 1e-5 && dtip < dmcp * opts.curlRatio) curled += 1;
  }
  return curled >= opts.oneFingerOthers;
}

/**
 * 捏合比值：拇指尖(4)到食指尖(8)的 3D 距离 / 掌尺寸（腕→中指指根）。
 * 捏在一起时接近 0，张开时明显变大；用掌尺寸归一化，手远近都能用。
 */
export function pinchRatio(lms) {
  if (!lms || lms.length < 21) return Infinity;
  const thumb = lms[4];
  const index = lms[8];
  const wrist = lms[0];
  const mcp = lms[9];
  if (!thumb || !index || !wrist || !mcp) return Infinity;
  const d = Math.hypot(thumb.x - index.x, thumb.y - index.y, (thumb.z || 0) - (index.z || 0));
  const palm = Math.hypot(mcp.x - wrist.x, mcp.y - wrist.y, (mcp.z || 0) - (wrist.z || 0));
  return d / Math.max(palm, 1e-3);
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
    this.lastLaser = -Infinity;
    this.lastSlash = -Infinity;
    this.lastT = 0;
  }

  reset() {
    this.hands.clear();
    this.lastPunch = -Infinity;
    this.lastBoom = -Infinity;
    this.lastLaser = -Infinity;
    this.lastSlash = -Infinity;
    this.lastT = 0;
  }

  /** 手从画面消失时调用：推拳进行到一半也可能立刻结算（真人推完手常直接收回） */
  drop(id, t = this.lastT) {
    const st = this.hands.get(id);
    this.hands.delete(id);
    if (!st || !st.push || !st.push.active) return null;
    if (st.lastOneFinger) return null; // 竖指收手不该补一拳
    const at = this._mono(t);
    const elapsed = at - st.push.startT;
    st.push.active = false;
    if (elapsed < this.opts.minPushMs || st.push.peak < this.opts.pushStart) return null;
    if (at - this.lastPunch < this.opts.punchCooldownMs) return null;
    this.lastPunch = at;
    const palm = !!st.lastPalm;
    const power = powerFromSpeed(st.push.peak, this.opts);
    return {
      skill: palm ? 'boom' : 'punch',
      power: palm ? Math.min(1, power * 1.15) : power,
      speed: st.push.peak,
      hand: id,
    };
  }

  /** 诊断读数（面板用）：当前这只手的状态 */
  debug(id, t = this.lastT) {
    const st = this.hands.get(id);
    if (!st) return null;
    return {
      fist: !!st.lastFist,
      oneFinger: !!st.lastOneFinger,
      curled: st.lastCurled || 0,
      holdMs: st.fistSince ? Math.max(0, t - st.fistSince) : 0,
      metric: st.metric || 0,
      pushActive: !!(st.push && st.push.active),
      latched: !!st.boomLatched,
      size: st.size || 0,
      pinchRatio: st.pinch ? st.pinch.ratio : Infinity,
      pinchArmed: !!(st.pinch && st.pinch.armed),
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
        lastOneFinger: false,
        pointSince: 0,
        laserLatched: false,
        lastCurled: 0,
        fistSince: 0,
        boomLatched: false,
        openSince: 0,
        pinch: { armed: false, since: 0, releaseT: 0, releaseFrom: 0, ratio: Infinity },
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

    // —— ① 握拳 / 张掌：只看这一推是“拳”还是“掌”，不再有握拳引爆 ——
    const curled = fistScore(lms, o);
    const fist = curled >= o.fistFingers;
    // 手指基本伸直 = 张掌（掌击 → 如来神掌）
    const openPalm = !fist && curled <= o.palmCurlMax;
    const oneFinger = isOneFinger(lms, o);
    st.lastFist = fist;
    st.lastPalm = openPalm;
    st.lastOneFinger = oneFinger;
    st.lastCurled = curled;

    // —— ④ 捏开 → 斩击 ——
    // 拇指食指捏合（ratio 小）保持一小会儿进入 armed；随后张开（ratio 大）释放一次。
    // 张开速度 → power：弹得越快力感越猛。手贴边缘时不判定，避免入画误触。
    const pinch = st.pinch;
    const pr = pinchRatio(lms);
    pinch.ratio = pr;
    let slashMove = null;
    if (pr <= o.pinchClose) {
      // 捏合：记录起点与捏合瞬间的尺寸（供张开速度用）
      if (!pinch.since) pinch.since = t;
      if (!pinch.armed && t - pinch.since >= o.pinchHoldMs) pinch.armed = true;
    } else if (pinch.armed && pr >= o.pinchOpen) {
      // 从捏合张开到越过阈值 → 释放
      const held = Math.max(1, t - pinch.since);
      const speed = clamp((pr - o.pinchClose) / (held / 1000), o.powerMin, o.powerMax);
      pinch.armed = false;
      pinch.since = 0;
      if (!touchEdgePending(lms, o) && t - this.lastSlash >= o.pinchCooldownMs) {
        this.lastSlash = t;
        // 张开这一帧食指会伸直，短暂屏蔽一阳指 + 推拳，避免一鱼两吃
        st.push.active = false;
        st.push.suppressUntil = t + o.pinchSuppressLaserMs;
        slashMove = {
          skill: 'slash',
          power: powerFromSpeed(speed, o),
          speed,
          hand: id,
        };
      }
    }
    // 张到一半又捏回去 / 手指散开：复位 armed，等下一次完整捏合
    if (pr > o.pinchClose && pr < o.pinchOpen && !slashMove) {
      pinch.armed = false;
      pinch.since = 0;
    }

    if (!oneFinger) {
      st.pointSince = 0;
      st.laserLatched = false;
    } else if (!st.pointSince) {
      st.pointSince = t;
    }
    if (slashMove) return slashMove;

    // 捏开后的一小段窗口内不射激光（张开瞬间食指伸直 + 其余指蜷曲会像一阳指）
    const pinchLaserGuard = t - this.lastSlash < o.pinchSuppressLaserMs;
    // —— 一阳指：竖起食指指向屏幕，保持一小会儿就射一次，松指复位后可再射 ——
    if (!slashMove && !pinchLaserGuard && oneFinger && !st.laserLatched && !touchEdgePending(lms, o)
      && t - st.pointSince >= o.laserHoldMs && t - this.lastLaser >= o.laserCooldownMs) {
      st.laserLatched = true;
      this.lastLaser = t;
      st.push.active = false; // 竖指期间别再混进推拳
      return { skill: 'laser', power: 0.95, speed: 0.9, hand: id };
    }
    if (!fist) {
      st.fistSince = 0;
      if (!st.openSince) st.openSince = t;
    } else {
      st.openSince = 0;
    }

    // —— ② 推近 → punch / boom（张掌或拳都算）；竖指状态交给一阳指 ——
    if (oneFinger) {
      st.push.active = false;
      return null;
    }
    const P = st.push;
    const touchEdge = box.minX < EDGE_MARGIN || box.maxX > 1 - EDGE_MARGIN || box.minY < EDGE_MARGIN || box.maxY > 1 - EDGE_MARGIN;
    if (!P.active) {
      const warmed = t - st.since >= 70; // 手刚入画的一两帧不判推，防“伸进来”被当成推拳
      const pinchingGuard = pinch.armed || pr <= o.pinchClose; // 捏合准备阶段不混进推拳
      if (warmed && !touchEdge && !pinchingGuard && t >= P.suppressUntil && metric >= o.pushStart) {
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

    // 强推：不必等收招，达到阈值就出手（真人推掌反馈要快）
    const strongNow = P.peak >= o.pushStrong && elapsed >= o.strongFireMs;
    const released = P.quiet >= o.quietFrames || elapsed >= o.maxPushMs;
    if (!strongNow && !released) return null;

    P.active = false;
    P.quiet = 0;
    P.suppressUntil = t + o.punchSuppressMs;
    if (elapsed < o.minPushMs || P.peak < o.pushStart) return null;
    if (t - this.lastPunch < o.punchCooldownMs) return null;

    this.lastPunch = t;
    st.fistSince = 0;
    const power = powerFromSpeed(P.peak, o);
    const skill = openPalm ? 'boom' : 'punch';
    if (skill === 'boom') this.lastBoom = t;
    return {
      skill,
      power: skill === 'boom' ? Math.min(1, power * 1.15) : power,
      speed: P.peak,
      hand: id,
    };
  }
}
