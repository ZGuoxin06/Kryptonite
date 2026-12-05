/** 全局参数 —— 与 docs/game-spec.html 中的数值保持一致 */
export const PLANET_RADIUS = 1;
export const SEGMENTS = 192;
export const RINGS = 96;

export const CLAY_TOTAL = 1000;

/** 堆叠 */
export const BLOB_AMOUNT = 0.024;
export const BLOB_ANGLE = 0.075;
export const STACK_INTERVAL = 60; // ms
export const MAX_HEIGHT = 0.5;
export const MIN_HEIGHT = -0.1;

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
export const MINION_SPEED = 0.55; // 弧度 / 秒
export const MAX_FRAGMENTS = 60;

/** 生态 */
export const ECO_TICK = 5; // 秒
export const ECO_PER_REPAIR = 1.4;
