/** 全局参数 —— 与 docs/game-spec.html 中的数值保持一致 */
export const PLANET_RADIUS = 1;
export const SEGMENTS = 180; // 12° chunk 对齐：360/12 = 30，每 chunk 6 格
export const RINGS = 120; // 180/12 = 15，每 chunk 8 行

export const CLAY_TOTAL = 1000;

/** 堆叠 */
export const BLOB_AMOUNT = 0.035; // 规格 blob.height 0.035R
export const BLOB_ANGLE = 0.05; // 规格 blob.radius 0.05R
export const STACK_INTERVAL = 60; // ms
export const MAX_HEIGHT = 0.5;
export const MIN_HEIGHT = -0.1;

/**
 * POC-2 剪切响应（非牛顿粘土）。
 * 剪切率单位 R/s；0.15 / 0.50 与方案书 2.2 SHEAR PARAMS 对齐。
 * 慢压 → 深而宽（软），快击 → 浅而窄（硬）+ 打击泛白；
 * 峰值深度比 slowDepth / fastDepth ≈ 4.4，满足验收 ≥ 4 倍。
 */
export const SHEAR = {
  low: 0.15, // 流体 / 粘弹分界
  high: 0.5, // 粘弹 / 增稠分界
  slowDepth: 0.08, // 慢压形变峰值（R）
  fastDepth: 0.018, // 快击形变峰值（R）
  slowAngle: 0.075, // 慢压影响半径（rad，摊开）
  fastAngle: 0.045, // 快击影响半径（rad，集中）
  flashThreshold: 0.55, // 剪切插值 t 超过此值才泛白
  flashStrength: 0.45, // 泛白强度（与 harden.desat 对齐）
  flashDecay: 0.55, // s，0.6s 内归零（留一帧余量）
};

/** 镜头 */
export const CAM_MIN = 1.9;
export const CAM_MAX = 7.0;
export const CAM_START = 3.1;

/** 公转 */
export const ORBIT_PERIOD = 24;

/** 技能 */
export const SKILLS = {
  punch: { label: '拳击', cooldown: 0.25, clayCost: 8, fragments: 5, radius: 0.14, depth: 0.05, impulse: 1.0 },
  slash: { label: '斩击', cooldown: 0.6, clayCost: 15, fragments: 9, radius: 0.055, depth: 0.055, impulse: 0.8 },
  boom: { label: '爆炸', cooldown: 1.5, clayCost: 40, fragments: 24, radius: 0.34, depth: 0.12, impulse: 2.4 },
};

/** 小人 */
export const MINION_COUNT = 9;
export const MINION_SPEED = 0.1833; // 弧度 / 秒（原 0.55 的 1/3，慢悠悠行动）
export const MAX_FRAGMENTS = 60;

/**
 * W4 小人：飞行回收 + 布偶。
 * 碎片入轨半径 1.32–1.66R：小人从地表起跳，转向目标；引力只指向球心，
 * 抓到后靠重力回落，落地 squash 恢复行走。
 */
export const MINION_MAX = 30; // 基准底线：同屏 30（默认演示 9，?bench=minions 压测 20 / 30）
export const MINION_FLIGHT = {
  launch: 2.2, // R/s 起跳初速（沿目标方向）
  steer: 12.0, // 追碎片的转向加速度
  gravity: 2.0, // R/s²，只向球心
  drag: 0.35, // 空气阻尼 / s
  grab: 0.06, // 抓取半径（R）
  ground: PLANET_RADIUS + 0.008, // 站立半径
};
export const MINION_RAGDOLL = {
  hitBase: 0.18, // 受击角度基数（rad）
  hitPower: 0.18, // 随技能威力追加
  minTime: 1.4, // 倒地时长
  maxTime: 2.0,
  getup: 0.9, // 爬起过渡（放慢、软化），总时长 < 3s（4.2 验收）
  fling: 0.8, // 沿切向被击飞的初速（rad/s）
  flingPower: 1.2, // 随技能威力追加
  hop: 0.42, // 击飞离地初速（R/s）
  hopPower: 0.5,
  bounces: 2, // 落地额外弹跳次数（+round(power)）
  bounce: 0.42, // 弹跳速度保留
  spin: 3.2, // 空中翻滚/四肢乱甩角速度
  spinPower: 3.8,
};

/** 生态 */
export const ECO_TICK = 5; // 秒
export const ECO_PER_REPAIR = 1.4;
