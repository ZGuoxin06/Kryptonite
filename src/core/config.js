/** 全局参数 —— 与 docs/game-spec.html 中的数值保持一致 */
// 星球在 1.35 的基础上再放大 3 倍；自转与轨道飞行再慢一倍。
// 相机、引力、轨道半径、挖掘深度、特效尺寸全部按这两个系数联动。
export const PLANET_RADIUS = 4.05;
export const BASE_RADIUS = 1.35; // 上一版基准，用于保留放大前的手感系数
export const WORLD_SCALE = PLANET_RADIUS / BASE_RADIUS; // 3
export const SLOW_FACTOR = 2; // 时长 ×2，速度 ÷2，加速度 ÷4
export const SEGMENTS = 180; // 12° chunk 对齐：360/12 = 30，每 chunk 6 格
export const RINGS = 120; // 180/12 = 15，每 chunk 8 行

export const CLAY_TOTAL = 1000;

/** 堆叠 */
export const BLOB_AMOUNT = 0.035 * WORLD_SCALE; // 规格 blob.height 0.035R，按半径联动
export const BLOB_ANGLE = 0.05; // 规格 blob.radius 0.05R
export const STACK_INTERVAL = 60; // ms
// 高度上限已移除：土可以一直往上堆，想堆多高堆多高（下限仍保住，避免挖穿球心后数值爆炸）
export const MAX_HEIGHT = Infinity;
// 允许一直挖到接近球心：反复轰击同一处可以真正打穿，而不是停在浅坑
export const MIN_HEIGHT = -(PLANET_RADIUS - 0.06);

/**
 * 笔刷范围：堆土 / 挖土 / 捏压 / 拉伸 / 拳击 / 斩击 / 爆炸 / 爆炸碎片共用的作用半径（rad）。
 * 运行时由 HUD 滑块 / PointerProvider 的 [ ] 键或 Shift+滚轮修改 angle，所有形变入口读同一个对象，
 * 于是"笔刷调大"能同时放大堆土、破坏技能和碎片喷出的范围。
 * baseAngle 是技能倍率基准：angle / baseAngle = 各技能半径的统一倍率。
 */
export const BRUSH = {
  angle: 0.09, // 当前笔刷半径（rad），默认略大于旧的 0.05
  baseAngle: 0.09, // 技能半径倍率基准
  min: 0.012, // 最小笔刷：比原来小约 1/3，能精修单块土（贴地预览圈仍按 angle×2.8 显示）
  max: 0.32,
  step: 0.015, // 每次按键 / 滚轮调节增量
  sliderStep: 0.001, // HUD 滑块步进：与 setBrushAngle 的 0.001 量化对齐，默认值和键盘步进都落在刻度上
  stackDepth: 0.11, // 左键单击堆土深度（×R），比旧的 0.035R 明显加厚
  digDepth: 0.055, // 右键挖土深度（×R）
};

/** 修改笔刷半径并返回量化后的值（三位小数，避免浮点累积误差） */
export function setBrushAngle(value) {
  const v = Math.min(BRUSH.max, Math.max(BRUSH.min, value));
  BRUSH.angle = Math.round(v * 1000) / 1000;
  return BRUSH.angle;
}

/** 笔刷相对基准的倍率，技能/特效/碎片范围统一乘它 */
export function brushScale() {
  return BRUSH.angle / BRUSH.baseAngle;
}

/**
 * POC-2 剪切响应（非牛顿粘土）。
 * 剪切率单位 R/s；0.15 / 0.50 与方案书 2.2 SHEAR PARAMS 对齐。
 * 慢压 → 深而宽（软），快击 → 浅而窄（硬）+ 打击泛白；
 * 峰值深度比 slowDepth / fastDepth ≈ 4.4，满足验收 ≥ 4 倍。
 */
export const SHEAR = {
  low: 0.15, // 流体 / 粘弹分界
  high: 0.5, // 粘弹 / 增稠分界
  slowDepth: 0.08 * WORLD_SCALE, // 慢压形变峰值（R）
  fastDepth: 0.018 * WORLD_SCALE, // 快击形变峰值（R）
  slowAngle: 0.075, // 慢压影响半径（rad，摊开）
  fastAngle: 0.045, // 快击影响半径（rad，集中）
  flashThreshold: 0.55, // 剪切插值 t 超过此值才泛白
  flashStrength: 0.45, // 泛白强度（与 harden.desat 对齐）
  flashDecay: 0.55, // s，0.6s 内归零（留一帧余量）
};

/** 镜头：随半径等比拉远，画面构图不变 */
export const CAM_MIN = 2.6 * WORLD_SCALE;
export const CAM_MAX = 9.5 * WORLD_SCALE;
export const CAM_START = 4.2 * WORLD_SCALE;

/** 自转：星球更大、转得更慢（42s → 84s） */
export const ORBIT_PERIOD = 42 * SLOW_FACTOR;

/** 技能 */
export const SKILLS = {
  punch: { label: '拳击', cooldown: 0.25, clayCost: 8, fragments: 7, radius: 0.17, depth: 0.07, impulse: 1.0 },
  slash: { label: '斩击', cooldown: 0.6, clayCost: 15, fragments: 11, radius: 0.075, depth: 0.18, impulse: 0.9 },
  boom: { label: '爆炸', cooldown: 1.5, clayCost: 40, fragments: 30, radius: 0.4, depth: 0.26, impulse: 2.6 },
};

/**
 * 力度（0.4–1）对破坏表现的整体放大。
 * 手机挥速 / 摄像头挥臂幅度 / 键鼠蓄力都归一化成 power 后走同一套系数：
 * 挥得越猛，坑越大、碎片越多、震屏越强。
 */
export const POWER = {
  radiusBase: 0.85, // 半径倍率 = base + gain * power
  radiusGain: 0.3,
  fragmentBase: 0.55, // 碎片数倍率 = base + gain * power
  fragmentGain: 0.65,
  shakeBase: 0.65, // 震屏 / 顿帧倍率
  shakeGain: 0.5,
};

/**
 * 捏压：按住星球持续施力，越捏越深，超过极限直接炸开。
 * 指针位移超过 moveTolerance 视为拖拽堆叠，不进入蓄力。
 */
export const SQUEEZE = {
  holdMs: 320, // 按住多久开始蓄力
  limitMs: 1650, // 开始蓄力 → 爆炸的时长
  tickMs: 70, // 形变与反馈步进
  moveTolerance: 22, // px（手抖/触控板微动不打断捏压）
  angle: 0.085, // 每步下陷影响半径（rad）
  depth: 0.016, // 每步下陷深度（R）
  flash: 0.6, // 接近极限时泛白强度
  warnAt: 0.72, // 超过该进度提示“快到极限”
};


export const STRETCH = {
  startRadius: 1.08, // 指针离开球心投影半径的倍数，才开始拉伸（球面外一点）
  limitSpan: 0.55, // 从开始拉到拉爆，再向外拉多少倍球半径
  bulge: 0.4, // 累计隆起上限（R），拉成尖角
  flash: 0.55, // 拉伸泛白强度
  warnAt: 0.72, // 超过该进度提示“快拉爆了”
};

/** 小人 */
export const MINION_COUNT = 27; // 默认演示人数 ×3（9 → 27，仍低于 MINION_MAX）
export const MINION_SPEED = 0.1833; // 弧度 / 秒（原 0.55 的 1/3，慢悠悠行动）
// 星球放大后爆炸块更大更多：提高同屏实体上限，超出部分进入 Fragments 队列补生成，
// 确保“炸多少 = 地上/空中与小人手上有多少”，不会被上限悄悄吞掉。
export const MAX_FRAGMENTS = 160;

/**
 * 土块质量 / 爆炸冲量 / 轨道耦合。
 * 质量 ∝ 体积；冲量 ∝ 迎风面积 ∝ m^(2/3)，所以 a = J/m ∝ m^(-1/3)。
 * 小块被炸得更快更高、切向占比不同 → 不同椭圆轨道；大块慢而近。
 */
export const FRAGMENT_PHYSICS = {
  // 质量单位统一为「粘土」（与 ClayLedger 同货币）：density 把碎块世界体积换算成黏土质量。
  // 参考块（0.022R 立方）≈ 0.078 粘土；爆炸/挖掘出的碎块被小人搬运时按这份质量记账。
  // 冲量模型只用到 refMass/mass 的比值，调 density 不改变弹道手感（比值不变）。
  density: 110,
  refSize: 0.022 * PLANET_RADIUS, // 小块成为主流后调小参考质量，避免全部撞速度上限
  impulse: (0.34 * WORLD_SCALE) / SLOW_FACTOR, // 参考质量块在炸点轴向的速度
  massExponent: 1 / 3,
  boomAngular: 0.5, // 边缘相对轴向的冲量衰减
  slashImpulse: 0.62,
  boomRadialCenter: 0.94,
  boomRadialEdge: 0.38,
  slashRadialCenter: 0.52,
  slashRadialEdge: 0.18,
  orbitMix: 0.32, // 混入圆轨道速度，直接接到环绕飞行
  maxSpeed: 0.92, // 相对逃逸速度上限，保证最终回落
};

/** 小人补坑：一块土能填多深，以及深坑需要多趟搬运 */
export const CRATER_FILL = {
  // 回填体积守恒：一块土抬起的土方 = mass / massPerR3 × massToSoil。
  // massPerR3 是每 R³ 坑折的粘土数；massToSoil 补偿碎片尺寸 clamp 造成的质量缺口，
  // 让「搬回来的总质量」恰好等于「挖掉的总土方」。不再是拍脑袋的体积膨胀。
  massToSoil: 1.41,
  // deform 的有效面积系数：deform 内部 reach=angle×2.8，衰减 cos²(θπ/2reach) 的
  // 面积积分 = 2×2.8²×∫₀¹u·cos²(uπ/2)du ≈ 2.332。抬升量必须除掉它，否则会堆出尖刺。
  deformAreaK: 2.332,
  maxFraction: 0.48, // 单块最多填掉坑深的 48%，保证至少两趟
  minDepth: 0.006, // ×R，剩余小于此值视为填平
};

/**
 * 中心引力（近似开普勒轨道）：μ = 4π²a³/T²，按 a≈1.5R、T≈24s 标定。
 * 碎片与小人的轨道飞行共用这一套；地表贴地与布娃娃弹跳仍用 MINION_FLIGHT.gravity。
 */
export const ORBIT_GRAVITY = {
  // μ 按 R³ 缩放：星球放大后轨道形状与往返时间保持原来的手感
  // 轨道形状不变、周期 ×SLOW_FACTOR：μ ∝ R³ / T²
  mu: (0.23 * PLANET_RADIUS ** 3) / SLOW_FACTOR ** 2, // R³/s²
  soft: 0.035 * PLANET_RADIUS, // 软化半径，避免近地奇点
  substep: 1 / 120, // 积分固定步长（s）
  restitution: 0.36, // 落地法向速度保留比例（<1，不会越弹越高）
  friction: 0.72, // 落地切向摩擦
  settleSpeed: (0.09 * WORLD_SCALE) / SLOW_FACTOR, // 法向速度阈值（随速度缩放）
  settleTangent: (0.14 * WORLD_SCALE) / SLOW_FACTOR, // 切向速度阈值
  ceiling: 2.2, // 轨道半径上限（×R），防止碎片被弹到视野外
};

/**
 * 落地撞击反馈：小人 / 轨道碎片砸回地表时的阅读阈值与强度标定。
 * 只有超过 minSpeed 的撞击才广播，避免走路和轻微起伏一直闪；
 * 视觉/震屏强度按 speed / refSpeed 归一化到 0–1。
 */
export const IMPACT_FEEDBACK = {
  // 绝对速度 ∝ R / 慢放系数：相对撞击速度与反馈强度保持不变
  minionMinSpeed: (0.18 * WORLD_SCALE) / SLOW_FACTOR, // 飞行落地 / 布娃娃弹跳的最小反馈速度
  fragmentMinSpeed: (0.04 * WORLD_SCALE) / SLOW_FACTOR, // 碎片回撞的最小反馈速度
  minionRefSpeed: (0.65 * WORLD_SCALE) / SLOW_FACTOR, // 达到该速度时反馈满强度
  fragmentRefSpeed: (0.13 * WORLD_SCALE) / SLOW_FACTOR,
  minionCooldown: 0.07, // s，同类反馈最短间隔（防连闪）
  fragmentCooldown: 0.09, // s
};

/**
 * W4 小人：飞行回收 + 布偶。
 * 起跳按 vis-viva 给轨道初速，之后只受中心引力 + 极小推力；
 * 抓到碎片后关闭推力，沿椭圆轨道自然回落，落地 squash 恢复行走。
 * 地表重力保持 4 R/s²，被击飞后能快速被吸回球面。
 */
export const MINION_MAX = 30; // 基准底线：同屏 30（默认演示 27，?bench=minions 压测 20 / 30）
export const MINION_FLIGHT = {
  launch: (0.55 * Math.sqrt(BASE_RADIUS) * WORLD_SCALE) / SLOW_FACTOR, // 轨道速度基准，按 vis-viva 修正
  steer: (0.12 * BASE_RADIUS * WORLD_SCALE) / SLOW_FACTOR ** 2, // 远距离微调推力（引力主导）
  gravity: (4.0 * BASE_RADIUS * WORLD_SCALE) / SLOW_FACTOR ** 2, // 地表下落 / 布娃娃弹跳
  drag: 0.04 / SLOW_FACTOR, // 近真空阻尼 / s
  grab: 0.06 * PLANET_RADIUS, // 抓取半径
  ground: PLANET_RADIUS * 1.008, // 站立半径
};
export const MINION_RAGDOLL = {
  hitBase: 0.18, // 受击角度基数（rad）
  hitPower: 0.18, // 随技能威力追加
  minTime: 1.4, // 倒地时长
  maxTime: 2.0,
  getup: 0.9, // 爬起过渡（放慢、软化），总时长 < 3s（4.2 验收）
  fling: 0.8, // 沿切向被击飞的初速（rad/s）
  flingPower: 1.2, // 随技能威力追加
  hop: (0.6 * Math.sqrt(BASE_RADIUS) * WORLD_SCALE) / SLOW_FACTOR, // 击飞离地初速
  hopPower: (0.7 * Math.sqrt(BASE_RADIUS) * WORLD_SCALE) / SLOW_FACTOR,
  bounces: 2, // 落地额外弹跳次数（+round(power)）
  bounce: 0.42, // 弹跳速度保留
  spin: 3.2, // 空中翻滚/四肢乱甩角速度
  spinPower: 3.8,
  // 软趴趴：随倒地时间从"狂甩"过渡到"瘫软"，落地注入余震
  slackTime: 1.2, // s，flail → limp 的过渡时长
  wobble: 0.85, // 每次落地弹跳注入的 flail/spin 余震
  slam: 1.6, // 首次摔砸落地时四肢向外拍开的 flail 冲量
  softStiff: 0.45, // ragdoll 关节刚度倍率（越小越软、过冲越大）
  softDamp: 0.35, // ragdoll 关节阻尼倍率（越小余晃越久）
};

/**
 * 轻量活动布娃娃（HFF 风格）物理参数。
 * 与旧的"目标姿态 + 固定弹簧"不同：身体用角速度积分真翻滚，
 * 关节刚度随 tonus 张力连续变化，力矩限速制造滞后/过冲 —— 橡胶感来源。
 */
export const MINION_PHYSICS = {
  tumble: 9.0, // 受击身体角速度基数 (rad/s)，决定飞出去翻几圈
  airDrag: 0.55, // 空中角速度衰减 /s（翻滚逐渐停下）
  landDrag: 6.0, // 落地角速度快速衰减 /s
  upright: 3.0, // 身体角度扶正速率 /s
  flailGain: 1.4, // 身体角速度 → 四肢甩动相位增益
  hitTonus: 0.4, // 受击瞬间张力（越低越软）
  limpTonus: 0.08, // 完全瘫软张力
  airTonus: 0.55, // 空中放松张力
  tonusFall: 4.0, // 张力下降速率 /s
  tonusRise: 2.5, // 张力恢复速率 /s
  getupTime: 0.9, // 与 MINION_RAGDOLL.getup 对齐
  softStiff: 0.42, // ragdoll 关节刚度倍率
  softDamp: 0.3, // ragdoll 关节阻尼倍率
  maxServo: 22, // 关节最大角速度 (rad/s)，力矩伺服限幅
  // 四肢重力摆：空闲时手臂/腿像软胶一样自然垂下、随身体惯性甩动
  limbGravity: 26,    // 重力回复刚度，越大垂得越快、越贴近自然下垂
  limbDamp: 3.2,      // 阻尼，收敛晃动避免风车乱转
  limbInertia: 0.9,   // 身体转动 → 四肢甩动增益（柔和）
  limbIdleDrive: 3.0, // 微扰幅度（幅度小但频率低，重力会压住整体）
  limbArmRest: 0.13,  // 手臂自然外张角 (rad)
  limbLegRest: 0.03,  // 腿自然外张角 (rad)
};

/** 生态 */
export const ECO_TICK = 5; // 秒
export const ECO_PER_REPAIR = 1.4;
