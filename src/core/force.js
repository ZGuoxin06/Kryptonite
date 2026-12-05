/**
 * 力感评级 · 手机挥砍的加速度 → C / B / A / S / SS / SSS 六档。
 *
 * 纯数学模块，不依赖 DOM / three，可在 node 里直接跑数值测试。
 * 三件事：
 *   1) forceFromSwing() 把「峰值加速度 + 加速度变化率 + 峰值速度」压成 0–1 的力感值；
 *   2) gradeFromForce() 把力感值切成六档，档位越高越接近“挥爆”；
 *   3) strikeFor() 输出这一击的笔刷 / 深度 / 特效 / 震屏倍率。
 *
 * 设计取舍：加速度权重最高（用户要求“挥的加速度越快”），速度只做下限保证，
 * 免得手机静止端着不动时因为重力漂移被判成高评级。
 */

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** 传感器量纲：m/s² 与 m/s³；数值 32 / 900 对应一次很用力的挥砍 */
export const FORCE_NORM = {
  accelFull: 32,
  jerkFull: 900,
  accelWeight: 0.55,
  jerkWeight: 0.25,
  speedWeight: 0.2,
};

/**
 * 六档评级。brush/depth/fx/shake 都是这一击的临时倍率，
 * 不改全局笔刷状态，避免和 [ ] / 滚轮调节冲突。
 */
export const FORCE_GRADES = [
  { id: 'C',   min: 0,    name: '轻击', color: '#9ba4b3', brush: 1.00, depth: 1.00, fx: 0.85, shake: 0.85 },
  { id: 'B',   min: 0.22, name: '稳击', color: '#8fcbb8', brush: 1.10, depth: 1.10, fx: 1.05, shake: 1.00 },
  { id: 'A',   min: 0.40, name: '快击', color: '#7fd4ff', brush: 1.20, depth: 1.22, fx: 1.30, shake: 1.15 },
  { id: 'S',   min: 0.58, name: '重击', color: '#ffd166', brush: 1.32, depth: 1.38, fx: 1.60, shake: 1.35 },
  { id: 'SS',  min: 0.75, name: '裂空', color: '#ff9a5e', brush: 1.46, depth: 1.58, fx: 1.95, shake: 1.60 },
  { id: 'SSS', min: 0.90, name: '极意', color: '#ff5e7a', brush: 1.62, depth: 1.80, fx: 2.40, shake: 1.90 },
];

/** 0–1 力感 → 档位对象（含 index），保证 force NaN 时落到 C */
export function gradeFromForce(force) {
  const f = Number.isFinite(force) ? clamp(force, 0, 1) : 0;
  let i = 0;
  for (let k = FORCE_GRADES.length - 1; k >= 0; k -= 1) {
    if (f >= FORCE_GRADES[k].min) {
      i = k;
      break;
    }
  }
  return { ...FORCE_GRADES[i], index: i };
}

/** 档位 id → 档位对象；未知 id 退回 C（远端传来的脏数据不会炸掉游戏） */
export function gradeById(id) {
  const k = FORCE_GRADES.findIndex((g) => g.id === String(id || '').toUpperCase());
  return gradeFromForce(k < 0 ? 0 : FORCE_GRADES[k].min);
}

/**
 * 峰值加速度 / 加速度变化率 / 峰值速度 → 0–1 力感。
 * @param {{peakAccel?:number, peakJerk?:number, speed?:number, power?:number}} swing
 */
export function forceFromSwing(swing = {}, norm = FORCE_NORM) {
  const a = clamp((Number(swing.peakAccel) || 0) / norm.accelFull, 0, 1);
  const j = clamp((Number(swing.peakJerk) || 0) / norm.jerkFull, 0, 1);
  const speedPower = Number.isFinite(swing.power)
    ? clamp(swing.power, 0, 1)
    : clamp((Number(swing.speed) || 0) / 3.2, 0, 1);
  const raw = norm.accelWeight * a + norm.jerkWeight * j + norm.speedWeight * speedPower;
  return Math.round(clamp(raw, 0, 1) * 1000) / 1000;
}

/**
 * 兼容旧服务端：服务端的 /api/phone 与 /api/hit 原本只转发 power 一个数字。
 * 把档位序号藏进 power 的第 4 位小数（base 量化到 3 位），旧服务不认识也能原样转发；
 * 新服务恢复后仍优先读显式的 force / grade 字段。
 */
export function encodeGradeInPower(power, gradeId) {
  const base = Math.round(clamp(Number(power) || 0, 0, 1) * 1000) / 1000;
  const idx = FORCE_GRADES.findIndex((g) => g.id === String(gradeId || '').toUpperCase());
  return Math.round((base - (idx < 0 ? 0 : idx) * 0.0001) * 10000) / 10000;
}

/** 从兼容编码里还原 { power, grade }；未编码的普通 power 也能安全读成 C */
export function decodeGradeFromPower(wire) {
  const w = clamp(Number(wire) || 0, 0, 1);
  const base = Math.round(w * 1000) / 1000;
  const idx = Math.round((base - w) * 10000);
  const i = clamp(idx, 0, FORCE_GRADES.length - 1);
  return { power: base, grade: FORCE_GRADES[i].id };
}

/**
 * 这一击的最终修正量。grade 来自手机端，force 缺省用档位下限；
 * 桌面端 HUD / 手机端回显都读同一份结果。
 */
export function strikeFor(gradeId, force) {
  const grade = gradeById(gradeId);
  const f = Number.isFinite(force) ? clamp(force, 0, 1) : grade.min;
  // 同档内再做一点细调：刚过门槛不会和档位上限一样猛
  const span = grade.index + 1 < FORCE_GRADES.length
    ? FORCE_GRADES[grade.index + 1].min - grade.min
    : 1 - grade.min;
  const within = span > 0 ? clamp((f - grade.min) / span, 0, 1) : 0;
  return {
    grade,
    force: f,
    brush: Math.round((grade.brush + 0.04 * within) * 1000) / 1000,
    depth: Math.round((grade.depth + 0.06 * within) * 1000) / 1000,
    fx: Math.round((grade.fx + 0.12 * within) * 1000) / 1000,
    shake: Math.round((grade.shake + 0.08 * within) * 1000) / 1000,
  };
}
