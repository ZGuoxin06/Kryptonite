/** 全局参数 —— 与 docs/game-spec.html 中的数值保持一致 */
// 星球在 1.35 的基础上再放大 3 倍；自转与轨道飞行再慢一倍。
// 相机、引力、轨道半径、挖掘深度、特效尺寸全部按这两个系数联动。
export const PLANET_RADIUS = 4.05;
export const BASE_RADIUS = 1.35; // 上一版基准，用于保留放大前的手感系数
export const WORLD_SCALE = PLANET_RADIUS / BASE_RADIUS; // 3
export const SLOW_FACTOR = 2; // 时长 ×2，速度 ÷2，加速度 ÷4
export const SEGMENTS = 600; // 12° chunk 对齐：360/12 = 30，每 chunk 20 格
export const RINGS = 360; // 180/12 = 15，每 chunk 24 行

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
  // 最小笔刷：0.001 —— 爆炸默认就走这个点状档，能精确穿针眼
  min: 0.001,
  max: 0.32,
  step: 0.015, // 每次按键 / 滚轮调节增量
  sliderStep: 0.001, // HUD 滑块步进：与 setBrushAngle 的 0.001 量化对齐，默认值和键盘步进都落在刻度上
  stackDepth: 0.11, // 左键单击堆土深度（×R），比旧的 0.035R 明显加厚
  digDepth: 0.055, // 右键挖土深度（×R）
  // 用户是否手动调过笔刷：没调过时爆炸 / 一阳指走各自的专属默认值；调过之后完全听滑块的。
  userSet: false,
};

/** 修改笔刷半径并返回量化后的值（三位小数，避免浮点累积误差） */
export function setBrushAngle(value) {
  const v = Math.min(BRUSH.max, Math.max(BRUSH.min, value));
  BRUSH.angle = Math.round(v * 1000) / 1000;
  BRUSH.userSet = true;
  return BRUSH.angle;
}

/** 笔刷相对基准的倍率，技能/特效/碎片范围统一乘它 */
export function brushScale() {
  return BRUSH.angle / BRUSH.baseAngle;
}

/**
 * 技能实际用的笔刷角。用户没碰过滑块时，爆炸 / 一阳指走专属默认笔刷（点状爆破 / 细激光）；
 * 一旦手动调过笔刷，就完全按滑块的全局值走，避免“我调了笔刷怎么没反应”。
 */
export function skillBrush(skill) {
  const own = SKILLS[skill] && SKILLS[skill].brush;
  return !BRUSH.userSet && own ? own : BRUSH.angle;
}

/** 技能笔刷相对基准的倍率 */
export function skillBrushScale(skill) {
  return skillBrush(skill) / BRUSH.baseAngle;
}

/**
 * 手势通道（摄像头 / 手机体感）的固定笔刷倍率：不跟随用户滑块，只取技能默认笔刷。
 * 手势的力度由挥动速度决定，尺寸再随笔刷漂移会让"这一拳多大"变得不可预期；
 * 所以手势一律用技能初始档（拳/斩=基准 0.09，爆=点状 0.001，激光=细束 0.012）。
 */
export function gestureBrushScale(skill) {
  const own = SKILLS[skill] && SKILLS[skill].brush;
  return (own || BRUSH.baseAngle) / BRUSH.baseAngle;
}

/**
 * 笔刷倍率 → 视觉尺寸倍率（武器本体 + 命中特效共用）。
 *
 * 真实坑口半径 ∝ 笔刷倍率；但爆炸默认笔刷只有 0.001（倍率 0.011），
 * 若视觉也按 0.011 缩会小到看不见，若像旧代码那样把倍率夹到下限 0.6
 * 又会让针眼坑配上一大圈爆炸特效 —— 这就是“爆炸大小和笔刷显示范围不一致”的根因。
 *
 * 用平方根压缩 + 可见性下限：小笔刷的特效明显更小（点状 explosion 就是小火花），
 * 大笔刷单调变大，且与 HUD 圆点显示的实际生效笔刷同源。
 *   0.011(爆炸点状) → 0.32   0.133(激光) → 0.50
 *   1(基准) → 1.00           2.6(最大笔刷) → 1.48
 */
export function visualScaleFromBrush(radiusScale) {
  const rs = Number.isFinite(radiusScale) ? Math.max(0, radiusScale) : 1;
  return Math.min(1.8, Math.max(0.32, 0.25 + 0.75 * Math.sqrt(rs)));
}

/**
 * Boom 专属点状笔刷的武器本体缩放 —— 只给默认 0.001 的如来神掌用。
 *
 * visualScaleFromBrush 的下限 0.32 是为了让爆炸的坑口/焦痕缩成针眼，
 * 但飞下来的"如来神掌"是攻击演出：套同一条曲线就只有拳头 1/6 大，读不出手形。
 * 这条只在小笔刷段把下限抬到 0.9；正常笔刷段与 visualScaleFromBrush 完全相同。
 * 只对玩家没碰滑块的 Boom 专属默认生效——玩家主动调小笔刷时仍尊重其选择，
 * 所以拳头/斩击/激光的小笔刷缩放不变。坑口/焦痕仍走 visualScaleFromBrush，
 * "显示范围 = 实际坑口"不受影响。
 *   0.011(爆炸点状) → 0.90   0.5 → 0.90   1(基准) → 1.00   2.44(大笔刷) → 1.42
 */
export function weaponScaleFromBrush(radiusScale) {
  return Math.max(0.9, visualScaleFromBrush(radiusScale));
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

/** 镜头：默认机位拉近到旧构图的约 2 倍（用户要求"把地球放大一倍"），
 *  滚轮拉远仍可看全球（CAM_MAX 不变）。世界单位物理不变，只改默认取景。 */
export const CAM_MIN = 1.55 * WORLD_SCALE;
export const CAM_MAX = 9.5 * WORLD_SCALE;
export const CAM_START = 2.22 * WORLD_SCALE;

/** 自转：星球更大、转得更慢（42s → 84s） */
export const ORBIT_PERIOD = 42 * SLOW_FACTOR;

/** 技能 */
// 三招都改成“可连发”：拳击 / 掌击没有攻击间隔，斩击由摇动蓄力决定节奏。
// cooldown 只做防抖（同帧重复事件），不再当作“攻击间隔”用。
export const SKILLS = {
  // 拳击：一拳砸出明显坑，深度/半径都比旧版大，连打能把地面锤穿
  punch: { label: '拳击', cooldown: 0.05, clayCost: 8, fragments: 10, radius: 0.20, depth: 0.16, impulse: 1.0 },
  // 斩击：沿一条线挖出深沟，depth 是沟核心深度（另有一条更窄更深的中心槽）
  slash: { label: '斩击', cooldown: 0.12, clayCost: 15, fragments: 11, radius: 0.125, depth: 0.34, impulse: 0.9 },
  // 爆炸默认走点状笔刷 0.001（不受全局 0.09 影响），手动调过滑块后改听滑块
  boom: { label: '爆炸', cooldown: 0.1, clayCost: 40, fragments: 30, radius: 0.4, depth: 0.26, impulse: 2.6, brush: 0.001 },
  // 一阳指：指尖粗细的贯穿光束。默认笔刷 0.045（约为基准的一半，仍是一阳指的"细"），
  // 半径 0.085 + 笔刷倍率给出看得见的穿孔；命中时直接挖到球心，前后两端真正打通。
  laser: { label: '一阳指', cooldown: 0.18, clayCost: 26, fragments: 14, radius: 0.085, depth: 1, impulse: 1.4, brush: 0.045 },
};

/**
 * 技能坑口角半径（rad）的硬上下限。deform 的实际作用半径 = angle × 2.8。
 *
 * 下限：600×360 网格的顶点间距约 0.0087（纬向）~ 0.0105（经向）rad，
 * 坑口必须跨到 5~6 个顶点以上才读得出「坑」。低于这个量级时（比如爆炸默认的
 * 点状笔刷 0.001 → 半径 0.005 rad）挖掘只落在 1~2 个顶点上，渲染出来是
 * 一圈放射状尖刺 + 黑斑，而不是坑。
 *
 * 上限：一次攻击最多挖掉一个约 30° 的球冠。超过这个量级（最大笔刷下爆炸的
 * reach 会到 131°）单次就要动 18 万顶点，自愈队列按行推进、chunk 重建跟不上，
 * 画面会出现「半边星球还是旧几何」的陈旧网格 —— 表现为极区整圈台地 + 竖条扇面。
 */
export const SKILL_RADIUS_LIMITS = {
  punch: { min: 0.03, max: 0.24 }, // 默认 0.19~0.23 不触顶，力度/笔刷仍能调大小；reach ≤ 0.67 rad ≈ 38°
  slash: { min: 0.03, max: 0.18 }, // 默认 0.12~0.14 不触顶
  boom: { min: 0.04, max: 0.24 }, // 默认点状笔刷会被抬到下限；滑块拉满也只挖一个 38° 球冠
  laser: { min: 0.025, max: 0.11 }, // 贯穿光束：孔径上限
};

/** 把「配置半径 × 笔刷倍率 × 力度倍率」的结果夹到该技能的合理区间 */
export function clampSkillRadius(skill, radius) {
  const lim = SKILL_RADIUS_LIMITS[skill];
  if (!lim || !Number.isFinite(radius)) return radius;
  return Math.min(lim.max, Math.max(lim.min, radius));
}

/**
 * 当前技能「实际生效的笔刷角」：把坑口半径夹紧后的结果换算回笔刷角，
 * 让 HUD 圆点 / 读数与真实坑口同源。
 * 爆炸默认的点状笔刷 0.001 会被下限抬到 0.008 左右 —— 读数显示的就是这个实际值，
 * 不会出现「HUD 写 0.001、砸下去却是一个看得见的坑」的错位。
 * 力度按满力估算（HUD 只做范围指示，不参与逐击计算）。
 */
export function effectiveSkillBrush(skill) {
  const cfg = SKILLS[skill];
  if (!cfg) return BRUSH.angle;
  const powerMul = POWER.radiusBase + POWER.radiusGain;
  const radius = clampSkillRadius(skill, cfg.radius * skillBrushScale(skill) * powerMul);
  return (radius / (cfg.radius * powerMul)) * BRUSH.baseAngle;
}

/**
 * 手机「摇动蓄力」：不断摇晃手机，3 秒把斩击从 C 叠到 SSS。
 * 摇得越密充能越快；停手 chargeRelease 毫秒后自动释放这一斩。
 */
export const CHARGE = {
  window: 3000, // 满蓄力时长（ms）：持续摇 3 秒到 SSS
  shakeWindow: 420, // 超过这么久没摇动就算停手
  releaseAfter: 420, // 停手后延迟释放（ms），留一口气给“再补一下”
  tick: 70, // 蓄力预览上传到桌面的最小间隔（ms）
  minStart: 0.05, // 起手最小蓄力，避免轻碰就放
  energyGain: 1.35, // 摇动强度对充能速度的放大上限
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
// 碎石整体调碎后单次爆发块数上限提到 280（EJECTA.countMax），
// 同屏实体上限同步抬高，避免落地排队把天上绕行的块堵住。
export const MAX_FRAGMENTS = 280;

/**
 * 星球内部土块：整颗星球是一整块可破坏的实体，土块平时藏在地表之下，
 * 地表看起来是完整的（草地/海洋/冰盖），不铺散石。
 * 破坏时才把命中处、对应深度的土块从星球上剥离并抛飞 —— 同一块土
 * 从「地表之下」→ 太空 → 落地始终是同一个几何/颜色/身份。
 * 土块颜色取自它原本所在的地表/地层，所以草地炸出绿土、冰盖炸出白土。
 */
export const SURFACE_CRUST = {
  count: 560, // 最外层土块数；内层按 (半径/球半径)² 递减
  layers: 44, // 从地表到球心的层数（土块来源深度）
  layerStep: 0.095, // 层间距（世界单位）：44 × 0.095 ≈ 4.18 ≈ 球半径
  minSize: 0.016, // 世界单位半径
  maxSize: 0.042,
  seat: 0.42, // 保持兼容（地表不再常态显示散石）
  revealMargin: 0.03,
  refreshInterval: 0.3,
  refillAt: 1200,
  refillBatch: 96,
  refillInterval: 1.6,
  exposedOnSurface: 0, // 0 = 平时地表不显示任何散石，只有被炸出的土块可见
  deepRockMix: 0.72, // 深层土块混入岩灰的比例（越深越像岩石）
};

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
  // 一个坑大约几趟补完：补坑按「坑的土方」分摊，不按碎块质量逐块搬，
  // 否则碎块被切得很碎时（单块 0.01 黏土）一个坑要跑几十上百趟。
  // 一个坑分几趟补完。实测：自愈单独 45 秒只补 19%，但小人 15 秒就能补掉 38%，
  // 「恢复太快」主要来自这里。9 → 16 → 48 仍嫌快，96 把小人 15 秒的贡献压到 ~7%。
  tripsPerCrater: 200,
  // deform 的有效面积系数：deform 内部 reach=angle×2.8，衰减 cos²(θπ/2reach) 的
  // 面积积分 = 2×2.8²×∫₀¹u·cos²(uπ/2)du ≈ 2.332。抬升量必须除掉它，否则会堆出尖刺。
  deformAreaK: 2.332,
  maxFraction: 0.48, // 单块最多填掉坑深的 48%，保证至少两趟
  // ×R，剩余小于此值视为填平。必须小于 ECO_DAMAGE_TOL(0.005R)，
  // 否则坑刚从列表删掉时地表仍低于完整度容差，HUD 数字不会回升。
  minDepth: 0.0035,
};

/**
 * 星球自愈：被挖掉的地表会自动朝原始球面慢慢收敛，保证最终一定能补圆。
 * 小人搬土保留为视觉表现和局部加速，不再是「补不圆」的瓶颈。
 * 只追踪被挖过的顶点，玩家手动堆土不会被抹平。
 */
export const SELF_HEAL = {
  delay: 20, // 破坏后多久开始自愈（秒，模拟时间）：留出欣赏坑洞的时间
  // 指数收敛时间常数（秒）。实测一次 boom 的坑：tau=40 时 45 秒补 81%（太快），
  // tau=150 时 45 秒补 19%、90 秒补 40%；600 → 45 秒 4%、90 秒 12%、5 分钟 37%，
  // 10 分钟 63%。坑洞能留得住，最终仍然补得圆。
  tau: 600,
  interval: 0.18, // 批处理间隔（秒）：限流 chunk 标脏，避免压垮 worker
  maxPerTick: 12000, // 每批最多处理的顶点数：slash 8000+ 顶点也能一轮扫完
  epsilon: 0.0008, // ×R，差值小于此值直接吸附到基准，保证真正补圆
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
  // 重击抛飞：爆炸 / 满力命中不再只是贴地弹一下，而是真正被抛离球面
  // （高度 ∝ 初速²，2.6 倍 ≈ 升到 1R 高空），轻击仍保持贴地翻滚。
  blastPower: 0.55, // 达到该力度即按重击处理
  blastLift: 2.6, // 离地初速倍率
  blastFling: 1.35, // 切向甩飞倍率
  blastTime: 2.4, // 滞空额外追加的倒地时长（避免空中就爬起）
  bounces: 2, // 落地额外弹跳次数（+round(power）)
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
/** 长树门槛：星球完整度（完好地表占比，原始星球 = 100%）高于该值才在平整处自然长树 */
export const ECO_TREE_INTEGRITY = 0.8;
/** 平整判定：地表高度偏离基准球面超过该值（坑 / 土堆）就不算平整，不长树；超过 2 倍则已长出的树被埋掉 */
export const ECO_TREE_FLAT = 0.02 * PLANET_RADIUS;
/** 完整度统计：地表比基准面低超过该值就算被破坏（比平整容差更严，坑口边缘也算塌陷） */
export const ECO_DAMAGE_TOL = 0.005 * PLANET_RADIUS;

/**
 * 生态物件（树 / 田 / 小屋）被炸飞、飘在太空里被碎块撞碎。
 * 起飞速度、引力、阻尼都与 Ejecta 的碎石同一套标定（Ecology 内部读 EJECTA），
 * 这里只放「物件专属」的倍率，保证树和碎石在同一片天空里按同一套物理飞。
 */
export const ECO_FLIGHT = {
  rimFrac: 1.45, // 掀飞范围 = 本次坑缘角半径 × 该倍率（坑沿外的物件也会被掀起来）
  minRim: 0.1, // rad：拳击/斩击的小坑也要能吹飞脚边的树
  maxRim: 0.66, // rad：爆炸坑口覆盖范围上限
  up: 1.15, // 径向初速（世界单位/s）：先真的被掀起来
  orbitK: 0.8, // 切向初速 = 该高度圆速度 × k（低于圆速度 → 起手是一条大弧）
  lateral: 0.33, // 沿「远离炸点」方向的额外初速
  /** 入轨段：飞出坑沿后被拉进碎块带所在的高度，之后就像碎石一样飘着 */
  settle: 1.8, // 入轨过渡时长（s）
  laneMin: 0.26, // 并入的轨道高度下限（R，与碎石环带一致）
  laneMax: 0.4, // 上限
  settleK: 16, // 径向弹簧刚度：把物件拉到目标轨道半径
  settleDamp: 5.5, // 径向阻尼
  settleTangent: 1.6, // 切向收敛速度（把切向速度调到该高度的圆速度）
  orbitHold: 1.02, // 入轨后的切向速度 = 圆速度 × 该值（略高 → 椭圆，近地点不会掉地表）
  drag: 0.05, // 近真空阻尼（/s）
  holdMin: 7, // 稳定飘行时长下限（s）：之后阻尼加大，开始螺旋下降
  holdMax: 14, // 上限
  decayDrag: 0.35, // 到时长后额外叠加的阻尼（/s）
  spinMin: 2.4, // 翻滚角速度下限（rad/s）
  spinMax: 6.2, // 翻滚角速度上限
  roofBoost: 1.65, // 小屋裂开时屋顶比墙体多出来的上抛倍率
  pieceSpread: 0.5, // 墙体 / 屋顶互相分开的速度
  grace: 1.1, // 起飞后这段时间不参与碎块碰撞（否则一炸就当场成粉）
  hitPad: 0.24, // 正面撞上的判定半径（世界单位）
  hitScan: 2.4, // 陨石密度扫描半径：附近碎块越多越容易被打中
  hitRate: 0.05, // 每块附近碎块每秒的命中概率
  landLift: 0.02, // 离地表多近算撞地
  ttl: 26, // 最长飘多久（s）：超时自行碎成粉末，绝不留在天上
  puff: 11, // 成粉时喷几团尘雾
};

/**
 * 河流：一条贴着球面蜿蜒的水带。
 * 不再用“球壳切一片”那种直筒弧带——那样河是笔直的一段圆环，还会从树/房子/田里穿过去。
 * 现在按球面路径一段段铺 ribbon，路径本身做避障转向，绕开已有物件。
 */
export const RIVER = {
  seg: 34, // 路径段数（每段约 0.03 rad，弯得顺、顶点又不多）
  len: 0.95, // 总弧长（rad）：约 3.8 世界单位，绕球约 1/7 周
  wide: 0.34, // 河宽（世界单位）：和树高 0.396 差不多，从天上看是一条明显的水线
  wideMouth: 0.46, // 河口（路径末端）宽度：出水口张开放宽
  narrowHead: 0.3, // 源头宽度倍率：水从山脚细细渗出来
  lift: 0.004 * WORLD_SCALE, // 水面抬离地表（世界单位）：贴地但不被三角面吞掉
  clear: 0.085, // rad：河道中线与树/田/房的最小角距（不种在河里）
  avoid: 0.17, // rad：前方这个范围内有物件就转向绕开
  curve: 0.2, // rad/段：蜿蜒的最大转向角（0.2 已经是很明显的 S 弯）
  wiggle: 0.06, // rad/段：叠加的随机抖动，避免两条河弯成一模一样
  edgeJitter: 0.12, // 河岸宽度的随机抖动比例：岸边不是尺子画出来的直线
  splashClear: 0.11, // rad：爆炸落点离河道中线小于这个距离就会掀出水花
  splashN: 30, // 水花粒子数（基准，按威力再乘）
  splashUp: 3.4, // 水柱初速（世界单位/s）：水要真的被掀到一人多高
  splashSpread: 1.2, // 水花横向散开速度
  splashGrav: 6, // 水花回落的重力（世界单位/s²）：水珠要真的落回河里
};

/**
 * 火山：两条河都出现之后才隆起（生态值拉满阶段的“地标”）。
 * 高度 / 半径都按星球半径取比例，不写死，星球再放大也不用改。
 */
export const VOLCANO = {
  from: 42, // 生态值门槛：两条河之后（第一条 24 / 第二条 38）才隆起
  height: 0.26 * PLANET_RADIUS, // 山高（世界单位）≈ 1.05
  baseR: 0.22 * PLANET_RADIUS, // 山脚半径 ≈ 0.89：比高度略小，侧看是个明显的锥形
  topR: 0.06 * PLANET_RADIUS, // 火山口半径 ≈ 0.24
  craterDepth: 0.07 * PLANET_RADIUS, // 火山口内凹深度
  seg: 22, // 周向分段
  smokeEvery: 1.4, // 秒：冒一股烟
  eruptEvery: 7.5, // 秒：喷一次火（火星 + 火光）
  eruptPower: 0.9, // 喷发强度
  clear: 0.28, // rad：与树/田/房/河的最小角距（山脚不能压村子）
};

/**
 * 角色 / 植被真实身高（世界单位），用于"树比人大 1.5 倍"这类相对定尺。
 * MINION_HEIGHT = MinionModel 的 TARGET_HEIGHT 0.132（模型归一化身高）× MinionRig 的 MINION_SCALE 2。
 * 两者任一改动，这里必须跟着改，否则树高会一起错。
 */
export const MINION_HEIGHT = 0.264;

/** 树高 / 小人高：用户要求"树应该比人大 1.5 倍" */
export const TREE_HEIGHT_RATIO = 1.5;

/** 树的目标总高（世界单位，含树干与树冠） */
export const TREE_HEIGHT = MINION_HEIGHT * TREE_HEIGHT_RATIO;

/** 房屋高 / 小人高：用户要求"房子要比人大 1.5 倍" */
export const HOUSE_HEIGHT_RATIO = 1.5;

/** 房屋目标总高（世界单位，含墙体与屋顶尖） */
export const HOUSE_HEIGHT = MINION_HEIGHT * HOUSE_HEIGHT_RATIO;

/**
 * 农田边长相对原始建模尺寸的倍数：用户要求"田要比现在再大四倍"。
 * 原始地块边长 0.05 × WORLD_SCALE = 0.15，×4 之后是 0.6（约为小人身高的 2.3 倍）。
 */
export const FARM_SCALE = 4;

/** 农田边长（世界单位） */
export const FARM_SIZE = 0.05 * WORLD_SCALE * FARM_SCALE;

/**
 * 时间流逝倍率：HUD 底部滑块控制。
 * 所有模拟（公转 / 地形 / 小人 / 生态 / 技能冷却 / 碎石）统一乘该倍率；
 * 倍率 >1 时主循环把加速后的 dt 拆成 ≤maxStep 的子步，避免弹簧、碰撞、
 * 粒子积分在大 dt 下发散或穿透。命中停顿、蓄力窗口、音频按真实时间走，不受影响。
 */
export const TIME = {
  min: 0.5,
  max: 5,
  step: 0.25,
  default: 1,
  maxStep: 1 / 60, // 单个子步的模拟时间上限（秒）
  maxSteps: 24, // 每帧最多子步数（防止切回后台时一次补算过多）
};
