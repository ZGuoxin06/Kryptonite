import { MINION_RAGDOLL } from '../core/config.js';

/**
 * W4 · 小人姿态目标库（纯计算，不碰场景、不碰状态迁移）。
 * 输入小人对象，输出一组弹簧目标值；由 MinionRig 负责积分与落地。
 *
 * 骨架关节：lean / roll / yaw / headX / headZ / 肩 x,z / 肘 / 髋 x,z / 膝 / squash。
 * 姿态集合：idle / walk / carry / flight / ragdoll / getup / cheer / build。
 * repair 用 carry + cheer 组合，不单列。
 *
 * 节奏：m.phase 由 MinionSystem 减速；walkPhase 由实际位移驱动（脚不滑行）。
 * 全身低频 swayNoise 叠加到躯干/头/肩，idle/走/取/搬/放/欢呼/飞行/爬起都有。
 */

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/** 平滑的伪随机摇摆（三个不可公度正弦叠加，范围约 -1..1） */
function swayNoise(t, seed) {
  return (
    Math.sin(t * 1.05 + seed) * 0.55 +
    Math.sin(t * 0.47 + seed * 1.7) * 0.3 +
    Math.sin(t * 2.1 + seed * 2.3) * 0.15
  );
}

export function poseFor(m) {
  const p = m.phase;
  const wp = m.walkPhase == null ? p : m.walkPhase;
  const seed = m.rag.seed || 0;
  let lean = 0.03;
  let roll = 0;
  let yaw = 0;
  let headX = 0;
  let headZ = 0;
  let axl = 0;
  let axr = 0;
  let azl = -0.28;
  let azr = 0.28;
  let elbL = -0.16;
  let elbR = -0.16;
  let lxl = 0;
  let lxr = 0;
  let lzl = -0.055;
  let lzr = 0.055;
  let kneeL = 0.08;
  let kneeR = 0.08;
  let squash = 1;
  let bob = 0;
  let walking = false;

  if (m.state === 'ragdoll') {
    // 软趴趴：身体翻滚为主动量，四肢是被带着甩的"被动摆"——
    // 相位滞后 + 频率略低于身体 + 幅度随 slack 衰减，越躺越瘫。
    m.pose = 'ragdoll';
    // 四肢相位由身体真实角速度驱动（MinionPhysics.flailPhase），
    // 身体翻得越凶四肢甩得越乱；rag.flail 只留作随机相位差，避免全员同步
    const spinPhase = m.rig?.physics?.flailPhase || 0;
    const t = spinPhase + (m.rag.flail || 0);
    const slack = clamp(m.rag.slack || 0, 0, 1); // 0 紧绷乱甩 → 1 瘫软
    const amp = 1 - 0.55 * slack; // 瘫软后摆幅收敛
    const slow = 0.72 + 0.2 * slack; // 四肢比身体慢半拍，软感来源
    const lag = 0.55 + 0.45 * slack; // 相位滞后随时间加深
    const bodyLean = Math.sin(seed) * 1.15 + Math.sin(t * 1.9 + seed) * 0.55;
    const bodyRoll = Math.cos(seed * 1.3) * 0.95 + Math.cos(t * 1.5 + seed * 0.7) * 0.55;
    lean = bodyLean;
    roll = bodyRoll;
    yaw = Math.sin(t * 1.1 + seed) * 0.45;
    // 头：跟身体但滞后，瘫软后垂下
    headX = Math.sin(t * 2.3 * slow - lag + seed) * 0.7 * amp + 0.12 * slack;
    headZ = Math.cos(t * 1.8 * slow - lag + seed) * 0.6 * amp;
    // 双臂：被翻滚带着甩，左右反相、幅度递减
    axl = -0.7 + Math.sin(t * 3.4 * slow - lag + seed) * 1.15 * amp;
    axr = -0.7 + Math.cos(t * 3.1 * slow - lag + seed * 1.7) * 1.15 * amp;
    azl = -0.75 - Math.sin(t * 2.5 * slow - lag + seed) * 0.85 * amp;
    azr = 0.75 + Math.cos(t * 2.7 * slow - lag + seed) * 0.85 * amp;
    elbL = -0.32 + Math.sin(t * 4.2 * slow - lag + seed) * 1.0 * amp;
    elbR = -0.32 + Math.cos(t * 4.6 * slow - lag + seed) * 1.0 * amp;
    // 双腿：比手臂更慢更重，瘫软后自然摊开
    lxl = 0.45 + Math.sin(t * 2.6 * slow - lag * 0.7 + seed * 0.9) * 1.05 * amp;
    lxr = 0.45 + Math.cos(t * 2.9 * slow - lag * 0.7 + seed * 1.2) * 1.05 * amp;
    lzl = -0.32 - Math.sin(t * 1.9 * slow + seed) * 0.72 * amp;
    lzr = 0.32 + Math.cos(t * 2.1 * slow + seed) * 0.72 * amp;
    kneeL = 0.35 + Math.sin(t * 3.4 * slow - lag + seed) * 0.85 * amp;
    kneeR = 0.35 + Math.cos(t * 3.7 * slow - lag + seed) * 0.85 * amp;
    squash = 0.92 + Math.sin(t * 4.4 * slow + seed) * 0.12 * amp;
  } else if (m.state === 'getup') {
    // 摔落后起立：先摊在地上（身体前趴、四肢摊开），再撑手屈膝把自己顶起来。
    // 三段：0–0.35 仍趴着；0.35–0.75 撑手起身；0.75–1 站直拍拍灰。
    m.pose = 'getup';
    const k = clamp(1 - (m.timer || 0) / MINION_RAGDOLL.getup, 0, 1);
    const e = k * k * (3 - 2 * k);
    const prone = 1 - clamp(k / 0.45, 0, 1); // 前期趴地权重
    lean = 0.95 * prone + 0.35 * (1 - e) + 0.03; // 前趴很深 → 慢慢直起
    roll = 0.3 * prone * Math.sign(Math.sin(seed));
    headX = 0.55 * prone + 0.15 * (1 - e);
    // 趴地时手臂向两侧摊开撑地，起身时收回身侧
    axl = -1.1 * prone - 0.5 * (1 - e);
    axr = -1.1 * prone - 0.5 * (1 - e);
    azl = -1.25 * prone - 0.3;
    azr = 1.25 * prone + 0.3;
    elbL = -0.35 - 0.3 * prone;
    elbR = -0.35 - 0.3 * prone;
    // 腿：趴地时摊平，起身时屈膝撑起
    lxl = 0.7 * prone;
    lxr = 0.7 * prone;
    lzl = -0.5 * prone - 0.055;
    lzr = 0.5 * prone + 0.055;
    kneeL = 0.95 * prone + 0.35 * (1 - e) + 0.08;
    kneeR = 0.95 * prone + 0.35 * (1 - e) + 0.08;
    // 趴着时压扁贴地，起身时弹回（末尾轻轻一弹像拍掉灰）
    squash = 0.78 + 0.22 * e + Math.sin(k * Math.PI) * 0.04;
  } else if (m.placeTimer > 0 && !m.air.active) {
    // 放置动作：蹲下把石头往前送 → 松手 → 起身。约 0.45s。
    m.pose = 'place';
    const k = clamp(1 - m.placeTimer / 0.45, 0, 1); // 0 开始 → 1 结束
    const dip = Math.sin(k * Math.PI); // 中段蹲得最深
    lean = 0.1 + dip * 0.45; // 身体前倾下蹲
    roll = Math.sin(p * 2) * 0.05;
    headX = 0.18 + dip * 0.2;
    // 双手前伸放下：从胸前 ax≈-1.28 推到前方 ax≈-1.9
    axl = axr = -1.35 - dip * 0.5;
    azl = -0.30;
    azr = 0.30;
    elbL = elbR = -0.9 + dip * 0.55; // 伸直手臂把石头送出
    lxl = 0;
    lxr = 0;
    kneeL = kneeR = 0.12 + dip * 0.55; // 屈膝下蹲
    squash = 0.94 - dip * 0.08;
  } else if (m.air.active && !m.carry) {
    // 太空飞行（空手）：四肢飘散、身体后仰；速度越快整只被拉长一点
    m.pose = 'flight';
    const t = m.phase * 1.7 + seed;
    lean = -0.14 + Math.sin(t * 0.8) * 0.05;
    roll = Math.sin(t * 0.7) * 0.22;
    headX = -0.22 + Math.sin(t * 0.9) * 0.06;
    axl = -0.42 + Math.sin(t * 1.1) * 0.12;
    axr = -0.42 + Math.cos(t * 1.2) * 0.12;
    azl = -1.18 - Math.sin(t * 0.9) * 0.14;
    azr = 1.18 + Math.cos(t * 0.85) * 0.14;
    elbL = -0.3 + Math.sin(t * 1.5) * 0.12;
    elbR = -0.3 + Math.cos(t * 1.4) * 0.12;
    lxl = 0.18;
    lxr = 0.18;
    lzl = -0.62 - Math.sin(t * 1.2) * 0.12;
    lzr = 0.62 + Math.cos(t * 1.1) * 0.12;
    kneeL = 0.42 + Math.sin(t * 1.3) * 0.1;
    kneeR = 0.42 + Math.cos(t * 1.2) * 0.1;
    squash = clamp(1 + m.air.vel.length() * 0.035, 1, 1.16);
  } else if (m.state === 'carry') {
    // 抱块：身体前倾、双手向前环抱、慢步摇晃；空中抱块也用这个姿态
    m.pose = 'carry';
    const moving = !m.air.active && m.dir.angleTo(m.targetDir) > 0.004;
    walking = moving;
    const s = Math.sin(wp);
    lean = 0.22 + Math.sin(p * 3.4) * 0.03;
    roll = Math.sin(p * 3.4) * 0.16;
    headX = 0.2;
    headZ = Math.sin(p * 3.4) * 0.06;
    axl = axr = -1.28;
    azl = -0.32;
    azr = 0.32;
    elbL = elbR = -1.35;
    lxl = moving ? s * 0.9 : 0;
    lxr = moving ? -s * 0.9 : 0;
    kneeL = 0.25 + Math.max(0, -s) * (moving ? 0.35 : 0);
    kneeR = 0.25 + Math.max(0, s) * (moving ? 0.35 : 0);
    squash = 1 + (moving ? Math.abs(s) * 0.02 : 0);
    bob = moving ? 0.0022 * Math.abs(s) : 0;
  } else if (m.state === 'cheer') {
    // 欢呼：双臂高举，身体上下弹（p 已减速）
    m.pose = 'cheer';
    const s = Math.sin(p * 7.5);
    lean = -0.1;
    roll = Math.sin(p * 7) * 0.14;
    headX = -0.18;
    axl = axr = -0.18;
    azl = -2.15 - Math.abs(s) * 0.15;
    azr = 2.15 + Math.abs(s) * 0.15;
    elbL = elbR = -0.22;
    lxl = s * 0.18;
    lxr = -s * 0.18;
    kneeL = 0.12 + Math.abs(s) * 0.18;
    kneeR = 0.12 + Math.abs(s) * 0.18;
    squash = 1 + Math.abs(s) * 0.07;
    bob = 0.008 * Math.abs(s);
  } else if (m.state === 'build') {
    // 建造 / 修补：弯腰作业，两臂交替敲打；走向任务时也有迈步
    m.pose = 'build';
    const s = Math.sin(p * 11);
    const moving = m.dir.angleTo(m.targetDir) > 0.004 && !m.air.active;
    walking = moving;
    const ws = Math.sin(wp);
    lean = 0.32;
    roll = 0.04 * Math.sin(p * 3);
    headX = 0.3;
    axl = -1.35 + s * 0.22;
    axr = -1.35 - s * 0.22;
    azl = -0.3;
    azr = 0.3;
    elbL = -0.85 - Math.max(0, s) * 0.35;
    elbR = -0.85 - Math.max(0, -s) * 0.35;
    lxl = moving ? ws * 0.8 : 0.08;
    lxr = moving ? -ws * 0.8 : 0.08;
    kneeL = moving ? 0.15 + Math.max(0, -ws) * 0.35 : 0.3;
    kneeR = moving ? 0.15 + Math.max(0, ws) * 0.35 : 0.3;
    squash = 1 + Math.abs(s) * 0.02;
  } else {
    // idle / fetch（步行或站立呼吸）
    walking = m.state === 'fetch' || m.dir.angleTo(m.targetDir) > 0.004;
    if (walking) {
      m.pose = 'walk';
      const s = Math.sin(wp);
      const c = Math.cos(wp);
      // HFF 步态：重心随步子左右倾倒（roll 滞后于腿），身体略前倾，
      // 手臂被动反相摆、肘部随惯性弯，膝盖在抬腿时收、落地脚蹬直。
      lean = 0.12 + Math.abs(c) * 0.03;
      roll = c * 0.17;
      yaw = Math.sin(wp) * 0.05;
      headX = -0.02;
      headZ = -c * 0.1; // 头反向稳住，像站着不稳的胖娃娃
      // 手臂松软垂着、被身体带得小幅反相摆（不再大幅机械摆臂）
      const armSwing = Math.sin(wp - 0.5);
      axl = 0.06 + armSwing * 0.42;
      axr = 0.06 - armSwing * 0.42;
      azl = -0.16 - Math.max(0, armSwing) * 0.08;
      azr = 0.16 + Math.max(0, -armSwing) * 0.08;
      elbL = -0.12 - Math.max(0, armSwing) * 0.22;
      elbR = -0.12 - Math.max(0, -armSwing) * 0.22;
      lxl = -s * 1.1;
      lxr = s * 1.1;
      // 抬腿时屈膝、支撑腿蹬直；落地瞬间轻微压缩（squash）
      kneeL = 0.1 + Math.max(0, s) * 0.8;
      kneeR = 0.1 + Math.max(0, -s) * 0.8;
      squash = 1 + Math.abs(c) * 0.05 - 0.03;
      bob = 0.0045 * Math.abs(c) + 0.001 * Math.abs(s);
    } else {
      // HFF 风格站姿：明显"活着"——缓慢重心左右转移、呼吸起伏、
      // 头四处张望、手臂自然松垂轻摆。多频率叠加避免机械感。
      m.pose = 'idle';
      const breath = Math.sin(p * 2.4);          // 呼吸
      const sway = Math.sin(p * 0.85);           // 重心左右移（慢）
      const sway2 = Math.sin(p * 0.85 + 1.1);    // 重心相位差
      const look = Math.sin(p * 0.63 + 0.4);     // 头左右张望（更慢）
      const fidget = Math.sin(p * 1.9 + 1.3);    // 小动作
      lean = 0.05 + breath * 0.035 + Math.abs(sway) * 0.03;
      roll = sway * 0.14 + sway2 * 0.035;
      yaw = look * 0.13;
      headX = -0.04 + breath * 0.06 + fidget * 0.03;
      headZ = look * 0.16 + sway2 * 0.04;
      // 手臂松垂，随重心轻微反向摆（比原来大 3 倍）
      axl = 0.12 + sway * 0.18 + fidget * 0.05;
      axr = 0.12 - sway * 0.18 - fidget * 0.05;
      azl = -0.34 + Math.sin(p * 1.1) * 0.06;
      azr = 0.34 - Math.sin(p * 1.1 + 0.5) * 0.06;
      elbL = -0.22 + fidget * 0.08;
      elbR = -0.22 - fidget * 0.08;
      // 膝盖随重心微屈，脚像在原地踩来踩去
      lxl = sway * 0.07;
      lxr = -sway * 0.07;
      kneeL = 0.1 + Math.max(0, sway) * 0.1;
      kneeR = 0.1 + Math.max(0, -sway) * 0.1;
      squash = 1 + breath * 0.045;
      bob = 0.0015 + Math.abs(breath) * 0.0022;
    }
  }

  // 打招呼：右臂高举、来回挥两下（NPC 悬停互动触发；覆盖常规手臂姿态）
  if (m.waveHold > 0 && !m.air.active && !m.carry && (m.state === 'idle' || m.state === 'fetch')) {
    const wv = Math.sin(m.phase * 17);
    axr = -0.12 + wv * 0.12;
    azr = 2.02 + wv * 0.3;
    elbR = -0.34 - Math.abs(wv) * 0.18;
    headZ += 0.07;
    lean -= 0.03;
  }

  // 全身低频随机摇摆：所有非 ragdoll 姿态都带一点松弛的 QQ 感
  if (m.state !== 'ragdoll') {
    const s1 = swayNoise(p, m.swaySeed || 0);
    const s2 = swayNoise(p + 7.3, (m.swaySeed || 0) * 1.7);
    lean += s1 * 0.02;
    roll += s2 * 0.05;
    headX += s1 * 0.02;
    headZ += s2 * 0.045;
    axl += s2 * 0.04;
    axr -= s2 * 0.04;
    azl += s1 * 0.025;
    azr -= s1 * 0.025;
  }

  if (m.squashHold > 0) squash = Math.min(squash, 0.72);

  // 软度：ragdoll 全软，getup 半软（撑地爬起带余晃），其余为 0 走原弹簧
  const soft = m.state === 'ragdoll' ? 1 : m.state === 'getup' ? 0.45 : 0;

  return {
    lean, roll, yaw, headX, headZ,
    axl, axr, azl, azr, elbL, elbR,
    lxl, lxr, lzl, lzr, kneeL, kneeR,
    squash, bob,
    walking,
    soft,
    // 给物理层读取的状态信息
    state: m.state,
    carrying: !!m.carry,
    ragSlack: m.rag.slack || 0,
    stateTimer: m.timer || 0,
    flying: m.air.active,
    speed: m.air.active ? m.air.vel.length() : 0,
  };
}
