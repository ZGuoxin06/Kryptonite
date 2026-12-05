import { SHEAR } from './config.js';

/**
 * POC-2：把作用速度（剪切率，R/s）映射为软 / 粘 / 硬三态与形变参数。
 *
 *  - state：< low 流体；low–high 粘弹；> high 增稠（用于埋点与基准展示）
 *  - t：0 = 软，1 = 硬，在 low–high 之间用 smoothstep 连续插值
 *  - depth / angle：形变峰值与影响半径
 *  - flash：增稠态打击泛白强度（0 表示不泛白）
 */
export function shearProfile(rate) {
  const r = Number.isFinite(rate) ? Math.max(0, rate) : 0;
  const t = smoothstep(SHEAR.low, SHEAR.high, r);
  const state = r < SHEAR.low ? 'fluid' : r <= SHEAR.high ? 'viscoelastic' : 'thickening';
  return {
    rate: r,
    state,
    t,
    depth: lerp(SHEAR.slowDepth, SHEAR.fastDepth, t),
    angle: lerp(SHEAR.slowAngle, SHEAR.fastAngle, t),
    flash: t > SHEAR.flashThreshold ? SHEAR.flashStrength * t : 0,
  };
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(edge0, edge1, x) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}
