import { MINION_RAGDOLL } from '../core/config.js';

/**
 * W4 · 小人姿态目标库（纯计算，不碰场景、不碰状态迁移）。
 * 输入小人对象，输出一组弹簧目标值；由 MinionRig 负责积分与落地。
 *
 * 骨架关节：lean / roll / yaw / headX / headZ / 肩 x,z / 肘 / 髋 x,z / 膝 / squash。
 * 姿态集合：idle / walk / carry / flight / ragdoll / getup / cheer / build。
 * repair 用 carry + cheer 组合，不单列。
 */

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const TAU = Math.PI * 2;

export function poseFor(m) {
  const p = m.phase;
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

  if (m.state === 'ragdoll') {
    // 被击飞：整个身体大幅翻滚 + 四肢乱甩；flail 由 MinionSystem.tickRagdoll 积分
    m.pose = 'ragdoll';
    const t = (m.rag.flail || 0) + m.phase * 0.6;
    lean = Math.sin(seed) * 1.15 + Math.sin(t * 1.9 + seed) * 0.55;
    roll = Math.cos(seed * 1.3) * 0.95 + Math.cos(t * 1.5 + seed * 0.7) * 0.55;
    yaw = Math.sin(t * 1.1 + seed) * 0.45;
    headX = Math.sin(t * 2.3 + seed) * 0.65;
    headZ = Math.cos(t * 1.8 + seed) * 0.55;
    axl = -0.7 + Math.sin(t * 3.4 + seed) * 1.05;
    axr = -0.7 + Math.cos(t * 3.1 + seed * 1.7) * 1.05;
    azl = -0.75 - Math.sin(t * 2.5 + seed) * 0.75;
    azr = 0.75 + Math.cos(t * 2.7 + seed) * 0.75;
    elbL = -0.35 + Math.sin(t * 4.2 + seed) * 0.9;
    elbR = -0.35 + Math.cos(t * 4.6 + seed) * 0.9;
    lxl = 0.55 + Math.sin(t * 3.2 + seed * 0.9) * 0.95;
    lxr = 0.55 + Math.cos(t * 3.6 + seed * 1.2) * 0.95;
    lzl = -0.35 - Math.sin(t * 2.2 + seed) * 0.65;
    lzr = 0.35 + Math.cos(t * 2.4 + seed) * 0.65;
    kneeL = 0.35 + Math.sin(t * 4.1 + seed) * 0.75;
    kneeR = 0.35 + Math.cos(t * 4.4 + seed) * 0.75;
    squash = 0.9 + Math.sin(t * 5.2 + seed) * 0.12;
  } else if (m.state === 'getup') {
    // 爬起：从趴地/侧躺收回到直立，带一点撑地动作
    m.pose = 'getup';
    const k = clamp(1 - (m.timer || 0) / MINION_RAGDOLL.getup, 0, 1);
    const e = 1 - (1 - k) ** 2;
    lean = 0.42 * (1 - e) + 0.03;
    roll = 0.28 * (1 - e);
    headX = 0.38 * (1 - e);
    axl = -0.9 * (1 - e);
    axr = -0.9 * (1 - e);
    azl = -0.9 - 0.2 * e;
    azr = 0.9 + 0.2 * e;
    elbL = -0.55 + 0.2 * e;
    elbR = -0.55 + 0.2 * e;
    lxl = 0.35 * (1 - e);
    lxr = 0.35 * (1 - e);
    kneeL = 0.7 * (1 - e) + 0.08;
    kneeR = 0.7 * (1 - e) + 0.08;
    squash = 0.9 + 0.1 * e;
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
    // 抱块：身体前倾、双手向前环抱、短步摇晃
    m.pose = 'carry';
    const s = Math.sin(p * 8.5);
    lean = 0.22 + Math.sin(p * 4.2) * 0.035;
    roll = Math.sin(p * 4.2) * 0.2;
    headX = 0.2;
    headZ = Math.sin(p * 4.2) * 0.08;
    axl = axr = -1.28;
    azl = -0.32;
    azr = 0.32;
    elbL = elbR = -1.35;
    lxl = s * 0.38;
    lxr = -s * 0.38;
    kneeL = 0.25 + Math.max(0, -s) * 0.3;
    kneeR = 0.25 + Math.max(0, s) * 0.3;
    squash = 1 + Math.abs(s) * 0.025;
    bob = 0.0024 * Math.abs(Math.sin(p * 4.2));
  } else if (m.state === 'cheer') {
    // 欢呼：双臂高举，身体上下弹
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
    // 建造 / 修补：弯腰作业，两臂交替敲打
    m.pose = 'build';
    const s = Math.sin(p * 11);
    lean = 0.32;
    roll = 0.04 * Math.sin(p * 3);
    headX = 0.3;
    axl = -1.35 + s * 0.22;
    axr = -1.35 - s * 0.22;
    azl = -0.3;
    azr = 0.3;
    elbL = -0.85 - Math.max(0, s) * 0.35;
    elbR = -0.85 - Math.max(0, -s) * 0.35;
    lxl = 0.08;
    lxr = 0.08;
    kneeL = 0.3;
    kneeR = 0.3;
    squash = 1 + Math.abs(s) * 0.02;
  } else {
    // idle / fetch（步行或站立呼吸）
    const walking = m.state === 'fetch' || m.dir.angleTo(m.targetDir) > 0.004;
    if (walking) {
      m.pose = 'walk';
      const s = Math.sin(p * 9.5);
      const c = Math.cos(p * 9.5);
      lean = 0.1;
      roll = c * 0.12;
      headX = -0.03;
      headZ = -c * 0.06;
      axl = s * 0.68;
      axr = -s * 0.68;
      azl = -0.26;
      azr = 0.26;
      elbL = -0.2 - Math.max(0, s) * 0.35;
      elbR = -0.2 - Math.max(0, -s) * 0.35;
      lxl = -s * 0.78;
      lxr = s * 0.78;
      kneeL = 0.1 + Math.max(0, s) * 0.65;
      kneeR = 0.1 + Math.max(0, -s) * 0.65;
      squash = 1 + Math.abs(s) * 0.035;
      bob = 0.0045 * Math.abs(c);
    } else {
      m.pose = 'idle';
      const b = Math.sin(p * 1.5);
      const b2 = Math.sin(p * 0.8);
      lean = 0.03 + b * 0.018;
      roll = b2 * 0.045;
      headX = Math.sin(p * 1.1) * 0.035;
      headZ = Math.sin(p * 0.75) * 0.03;
      axl = Math.sin(p * 1.2) * 0.06;
      axr = -axl;
      elbL = -0.16 + Math.sin(p * 1.1) * 0.04;
      elbR = -0.16 - Math.sin(p * 1.1) * 0.04;
      lxl = Math.sin(p * 1.0) * 0.03;
      lxr = -lxl;
      kneeL = 0.08 + b * 0.015;
      kneeR = 0.08 - b * 0.015;
      squash = 1 + b * 0.016;
      bob = 0.0012 + Math.max(0, b) * 0.0012;
    }
  }

  if (m.squashHold > 0) squash = Math.min(squash, 0.72);

  return {
    lean, roll, yaw, headX, headZ,
    axl, axr, azl, azr, elbL, elbR,
    lxl, lxr, lzl, lzr, kneeL, kneeR,
    squash, bob,
    flying: m.air.active,
    speed: m.air.active ? m.air.vel.length() : 0,
  };
}
