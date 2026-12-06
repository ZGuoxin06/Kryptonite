/**
 * 摇动蓄力数学（纯函数，可在 node 里直接测）。
 * 手机端只负责采加速度，蓄力进度 / 档位换算都走这里，
 * 保证「3 秒从 C 叠到 SSS」的节奏不依赖 DOM。
 */

export const GRADE_IDS = ['C', 'B', 'A', 'S', 'SS', 'SSS'];

/** 0–1 蓄力 → 六档均分（0~1/6 C，1/6~2/6 B … 5/6~1 SSS） */
export function chargeGrade(value) {
  const v = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  return GRADE_IDS[Math.min(GRADE_IDS.length - 1, Math.floor(v * GRADE_IDS.length))];
}

/** 档位序号（0=C … 5=SSS），HUD 用 */
export function gradeIndex(gradeId) {
  const i = GRADE_IDS.indexOf(String(gradeId || '').toUpperCase());
  return i < 0 ? 0 : i;
}

/**
 * 推进一步蓄力。
 * @param {number} value 当前 0–1
 * @param {number} dtMs 这一帧的毫秒
 * @param {number} intensity 摇动强度倍率（1 = 标准，3 秒满）
 * @param {number} windowMs 满蓄力时长，默认 3000
 */
export function stepCharge(value, dtMs, intensity = 1, windowMs = 3000) {
  const v = Number.isFinite(value) ? value : 0;
  const dt = Number.isFinite(dtMs) ? Math.min(120, Math.max(0, dtMs)) : 0;
  const k = Number.isFinite(intensity) ? Math.min(1.6, Math.max(0, intensity)) : 1;
  const win = windowMs > 0 ? windowMs : 3000;
  return Math.min(1, v + (dt / win) * k);
}

/** 蓄力值 → 这一击的 force（和 strikeFor 的六档门槛对齐，蓄满 ≈ 1） */
export function forceFromCharge(value) {
  const v = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  return Math.max(0.12, Math.round(v * 1000) / 1000);
}
