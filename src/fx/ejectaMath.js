/**
 * 爆炸抛射物（碎石 + 落地实体）的纯数学层。
 *
 * 与 three / DOM 解耦，方便 node 直接单测：
 *  - craterVolume：按「爆炸前后高度场的真实差值」估算这次炸掉的土方（R³），
 *    与 power 和高度场实际变形量双重挂钩，而不是只看技能常数。
 *  - planBurst：由坑体积反推碎石总目标体积与块数（不是固定条数），
 *    并按「小块轻→飞得远而高，大块重→飞得近而低」给出每块初速。
 *
 * 体积口径：size 是缩放半径（R）；体积代理 = size³ × shapeFill。
 * 游戏化配比（volRatio）远小于 1：坑里大部分土变成尘雾，只有一部分抛成石块；
 * 但同一技能内严格正比（坑越大，飞出的碎石总体积越大）。
 */

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export const EJECTA = {
  /** 碎石总体积 / 坑体积（同一配比适用于所有技能，保证「同尺寸=同质量」） */
  // 小坑也要炸出一群碎石（之前 5e-5 让普通 boom 只出 4 块，看不到飞散）。
  // 体积配比提高 + 目标块径压小 → 普通坑约 30 块、单块仍然小；总质量由 massPerR3 守恒。
  volRatio: 4.0e-4,
  /** 质量标定：每 1 R³ 炸掉的土折合多少黏土单位（与 ClayLedger 同一货币） */
  massPerR3: 1.6,
  minCraterVolume: 1e-5, // R³，太小的坑不出实体石块（只出尘）
  chunkMinR: 0.0020, // 碎屑级下限：单块最小缩放半径（R）
  chunkMaxR: 0.0120, // 上限同步缩小：大块也变成小碎石，总量仍由坑体积守恒
  shapeFill: 0.55, // 体积代理系数（几何非实心球的填充率）
  countMin: 4,
  countMax: 280, // 与 MAX_FRAGMENTS 对齐：块数上限提高，单块才能真的变小
  countMeanSize: 0.0045, // 目标平均块径：压小后同样坑体积能拆出更多块，小坑也有一群碎石
  poolMax: 2400, // 飞行碎石 InstancedMesh 池：陨石长期环绕不落地，池要够大才不挤掉在飞的
  geomVariants: 4, // 碎石形状变体数：每套顶点扰动不同，避免所有块看起来一模一样
  // 飞行段视觉放大：土块本体很小（落地碎一点），但空中必须看得见"炸飞/环绕"，
  // 否则 2~3 像素的碎屑混在背景里等于隐形。落地时缩回真实尺寸，不影响搬运/修复。
  // 4.5 是按旧默认机位（离地表 8.6）标的；默认机位拉近到离地表 2.6 之后同样大小
  // 在屏幕上会大 3 倍 —— 一次 boom 的 280 块同时出生在坑沿，正好把整屏糊成一面石墙。
  // 2.4 让同一次爆发在屏幕上约占 1/4 面积：看得出「一群石头炸开」，坑也还看得见。
  flightVisualScale: 2.4,
  // 近距收敛：飞行石块到镜头的距离小于 nearShrinkDist 时按距离等比缩小
  //（屏幕上视角大小保持不变），最少缩到 nearShrinkMin 倍。
  // 默认机位离地表很近，不收敛的话一块贴脸的石头就能糊住半个画面。
  nearShrinkDist: 2.6,
  nearShrinkMin: 0.2,
  // 飞行态显示色：向 flightTint 混合的比例，落地后恢复真实地表色（炸绿地飞出的土落地仍是绿的）。
  // 压得太狠（0.55）飞出来的土块会变成一团近黑的剪影，读不出「这是从地里炸出来的石头」，
  // 只剩糊在镜头前的黑影；太轻又和背景同色（海底壳层是深蓝的，闪光一灭就看不见）。
  // 0.6 + 浅暖岩土色：深蓝的海底石块被提亮成岩土色，陆地/冰盖的石块仍保留一部分本色。
  flightColorContrast: 0.6,
  flightTint: 0xb08a66,
  gravity: 3.4, // R/s²（旧基准），Ejecta 内部按星球半径/慢放系数换算
  drag: 0.018, // 基础低阻力：先稳定绕行，落地段由 Ejecta 渐进加大
  // 环绕块的起爆初速（单位：当地圆轨道速度 vCirc）。
  // 默认机位离地表只有 2.6、俯视地面视野只有 3.6 个单位宽，初速给到圆速度量级时
  // 石块 0.4 秒就横着飞出画面，爆裂只剩一闪；压低切向、保留径向，石块先在坑口上方
  // 炸开停一拍，再由入轨过渡（terrainTangentK）加速回圆轨道。
  burstRadMin: 0.55, // 径向：冲出坑口的力度，太小像贴地冒出来
  burstRadSpread: 0.35,
  burstTanMin: 0.15, // 切向：只给一点横向漂移，四散靠 burstLatSpread
  burstTanSpread: 0.45,
  burstLatSpread: 0.9, // 垂直于轨道面的随机散开（±）：把「炸成一团」铺开成一片而不是一条线
  speedBase: 0.62, // 初速整体倍率 = base + gain·power
  speedGain: 0.55,
  // 抛射力度：原 0.38/0.55 只把碎石抬到 0.7 世界单位（17%R），看起来像贴地冒出来。
  // 提到 0.9/0.85 后最高约 2.5u（62%R）、滞空 2.4s，才有真正被炸飞的感觉。
  upMin: 0.18, // 环绕优先：抛起速度压低，初速几乎全部走切向
  upLight: 0.12, // 轻块只多一点点径向，避免抛物线落地
  tanMin: 0.45, // 横向速度略收：先往上炸，再散落坑周围，方便小人就近搬运
  tanLight: 0.6,
  orbitFrac: 0.92, // 绝大多数土块进入环绕轨道：绕行后再落地
  orbitTan: 1.78, // 接近圆轨道速度：先稳定绕行，之后靠渐进阻力螺旋落地
  rimMinFrac: 0.55, // 出生环带：坑缘内侧 55%–95%
  rimMaxFrac: 0.95,
  orbitLift: 0.35, // 兼容旧字段：未带 orbitLane 的块仍用这个抬升高度
  // 环绕轨道高度（R）：距地表这一区间入轨，形成有厚度的碎片带。
  // 跨度拉大 + 按块大小分级（大块内圈快、小块外圈慢），才有层次感。
  orbitLaneMin: 0.30,
  orbitLaneMax: 0.80,
  // 多层平行赤道的同心环带：每条轨道都是水平圆（圆心在自转轴上、半径各不同），
  // 但分在若干不同高度的环层里 —— 不再全部挤在赤道一个平面上。
  orbitLayers: 5, // 环层数（奇数：含赤道层，上下对称）
  orbitLayerMax: 0.5, // 最外环层距赤道面的高度（R）
  orbitLayerJitter: 0.03, // 层内高度抖动（R）：避免看起来像刻度线
  orbitBand: 0.035, // 兼容旧字段：未分层时的薄带半厚度
  // 环层约束：把碎片垂直收进所属环层的弹簧（相当于环面约束力）。
  ringPlaneK: 3.2, // 垂直刚度：软一点，碎片要飞一段才并轨，看得出是从炸点飞出来的
  ringPlaneDamp: 2.0, // 垂直阻尼
  // 水平同心圆条数（半径档位）：离散成几圈，从上方看是清晰的同心圆而不是一片糊带。
  orbitRings: 6,
  orbitRingJitter: 0.008, // 半径档位抖动（R）：避免看起来像刻度线
  orbitDecayStart: 4.8, // 保留字段：陨石不再衰减落地，仅用于兼容
  orbitDecayRate: 0, // 取消螺旋衰减：陨石持续环绕，不会越绕越低最后消失
  // 供需平衡：碎石在轨绕行，地上待搬碎片少时才放行落地，避免全部堆在地表排队。
  orbitHoldMin: 9, // 环绕块最短绕行时间（s）：飘久一点
  orbitHoldMax: 18, // 环绕块最长绕行时间（s）：随机错峰
  landQueueMax: 7, // 地上未认领碎片上限：达到就暂缓落地，等小人搬走再补
  landInterval: 0.45, // 相邻两块落地的最小间隔（s）：只用于错帧，堆积由 landQueueMax 门控
  reorbitLift: 0.3, // 门控关闭时擦地碎石被抬回轨道的高度（R）
  reorbitSpeed: 1.03, // 重新入轨速度相对圆轨道的倍率（略高，防止立刻再坠）
  hardCap: Infinity, // 无硬上限：陨石飘到多远、飘多久都不会强制落地/消失

  /** 破坏度驱动：星球被挖得越空，天上环绕的碎石越多、绕得越久。 */
  damageFull: 3.2, // R³，当前缺失土方达到此值时破坏度视为 1（标定：约 4–6 次大爆炸）
  orbitDamageGain: 0.08, // 破坏满级时额外提升的环绕比例（0.92 → 1.0）
  damageHoldGain: 0.8, // 破坏满级时环绕时长延长倍率
  damageQueueCut: 0.6, // 破坏满级时地上待搬上限收紧比例（少落地、多留天上）

  /** 地形跟随：入轨引导半径贴着当前经度的真实地表起伏（坑上下凹、凸起上凸）。 */
  orbitDecaySpan: 12, // 绕行保持时间到期后，再用这么久把轨道降到地表（螺旋落地）
  terrainFollowK: 10, // 入轨引导弹簧刚度（只在 orbitSettleTime 内生效，之后纯引力飞椭圆）
  terrainFollowDamp: 4.5, // 入轨引导阻尼：抑制并轨震荡（ζ≈0.71，过渡不猛拽）
  terrainTangentK: 2.2, // 保留：仅入轨过渡期微调切向，避免第一圈就掉
  // 椭圆轨道：切向初速 = 圆速度 ×(1 + 0..orbitEccMax)。
  // 出生点即近地点，偏心率 e = k²-1，所以不同块远地点高低不同，
  // 绕到远地点时速度自然变慢（开普勒第二定律），形成真实椭圆而不是匀速圆。
  // 只做「贴地的小椭圆」：e≤0.13，远地点最多 1.3 倍轨道半径（约 6.4 世界单位），
  // 恰好贴着星球外侧绕，不会飞出镜头。
  orbitEccMax: 0.14, // 初速超出量：k∈1.04~1.14 → e∈0.08~0.30，远地点约 1.2~1.8 倍，椭圆明显
  orbitSettleTime: 5.5, // 入轨过渡时长（s）：先自由纷飞 1.5s，再缓慢被引力收进各自轨道（不一刀切）
  orbitFreeTime: 1.6, // 炸开后完全自由飞行的秒数：这段时间只受引力，石块朝各方向纷飞
  orbitLockRadialDamp: 0.55, // 入轨完成时保留的径向速度比例衰减（0=全清成圆，1=完全保留椭圆）
  orbitLockVerticalDamp: 0.25, // 垂直速度衰减：保留一点上下起伏，但不让轨道面乱飘
  // 远轨兜底：只有异常轨道飞到极远处（40×R）才极缓拉回，正常椭圆远地点 ~2R
  // 根本不会触发。陨石飘到多远都保持存在，不再因"飞出视野"被拉回/抹掉。
  maxOrbitR: 40,
  orbitBoundK: 6,
};

/**
 * 估算一次变形挖掉的土方（R³）。
 * 传 reachRad = π 时统计整球（配合「爆炸前快照 before」可精确统计本次事件）。
 * @param {object} p
 * @param {Float32Array} p.heights 当前高度场（相对球面，R）
 * @param {Float32Array} [p.baseHeights] 对比基底（没有则把 0 当基底）
 * @param {Float32Array} p.dirs 顶点单位方向 xyz
 * @param {number} p.count 顶点数
 * @param {number} p.cols 经向顶点数（SEGMENTS+1）
 * @param {number} p.rows 纬向顶点数（RINGS+1）
 * @param {{x:number,y:number,z:number}} p.center 统计区域中心方向（单位向量）
 * @param {number} p.reachRad 统计区域角半径；π = 整球
 * @param {number} [p.radius=1] 星球半径：面积元 ∝ R²，体积以 R³ 计
 */
export function craterVolume({ heights, baseHeights, dirs, count, cols, rows, center, reachRad, radius = 1 }) {
  const cosR = Math.cos(reachRad);
  const dTheta = Math.PI / Math.max(1, rows - 1);
  const dPhi = (Math.PI * 2) / Math.max(1, cols - 1);
  const area = radius * radius;
  let vol = 0;
  for (let i = 0; i < count; i += 1) {
    const ix = i * 3;
    const dx = dirs[ix];
    const dy = dirs[ix + 1];
    const dz = dirs[ix + 2];
    if (center && dx * center.x + dy * center.y + dz * center.z <= cosR) continue;
    const base = baseHeights ? baseHeights[i] : 0;
    const deficit = base - heights[i];
    if (deficit <= 0) continue;
    const sinT = Math.sqrt(Math.max(0, 1 - dy * dy)); // 球面面积元 ∝ sinθ
    vol += deficit * sinT * dTheta * dPhi;
  }
  return vol * area;
}

/**
 * 规划一次爆发的碎石。返回块数、每块尺寸/初速与总体积统计。
 * @param {object} p
 * @param {number} p.power 0.4–1（与 SkillSystem / ImpactFx 同源）
 * @param {string} p.skill boom|punch|slash
 * @param {number} p.craterVol 实测坑体积（R³）
 * @param {() => number} [p.rng] 随机源（测试可注入）
 * @param {number} [p.budget=Infinity] 本次最多能放出的实体数（碎片池余量）
 */
export function planBurst({ power = 1, skill = 'boom', craterVol = 0, rng = Math.random, budget = Infinity }) {
  const p = clamp(power, 0.4, 1);
  const ratio = EJECTA.volRatio;
  const crater = Math.max(0, craterVol);
  const targetVolume = crater * ratio;
  /**
   * 质量模型（粘土单位 = 质量单位，与 ClayLedger 同一货币）：
   *   ρ = massPerR3 / volRatio   —— 恒定密度（质量 / R³ 碎石体积）
   *   m_i = ρ · size_i³ · shapeFill  —— 质量 ∝ 体积（size 为缩放半径，shapeFill 为形状填充率）
   *   Σm_i = ρ · debrisVolume ≈ massPerR3 · craterVol
   * 即「炸掉多少土（R³）× 每 R³ 折多少粘土 = 碎块总质量」。
   */
  const density = EJECTA.massPerR3 / EJECTA.volRatio;
  const targetMass = EJECTA.massPerR3 * crater;
  const room = Math.max(0, Math.floor(budget));
  const count0 = targetVolume / (EJECTA.countMeanSize ** 3 * EJECTA.shapeFill);
  const hi = Math.min(EJECTA.countMax, room);
  const lo = Math.min(EJECTA.countMin, hi);
  const count = hi <= 0 ? 0 : Math.round(clamp(count0, lo, hi));

  const sizes = [];
  let rawVolume = 0;
  for (let i = 0; i < count; i += 1) {
    // 尺寸分布：指数调低到 1.4，块径更均匀 —— 不再有特别大的「石头」，
    // 整体看起来是碎屑而不是随机大块（重标定后最大块也压得更小）。
    const u = Math.pow(rng(), 1.4);
    const size = EJECTA.chunkMinR + (EJECTA.chunkMaxR - EJECTA.chunkMinR) * u;
    sizes.push(size);
    rawVolume += size ** 3 * EJECTA.shapeFill;
  }
  // 缩放尺寸让碎石总体积精确命中目标（坑越大，总碎石越多；比例恒定）。
  // 块数受实体池上限（countMax = MAX_FRAGMENTS）约束，封顶后只能靠尺寸补足体积；
  // 这里不能把 scale 或单块尺寸钳回 [chunkMinR, chunkMaxR]，否则大坑会凭空少掉质量
  //（实测 25R³ 坑只剩 22% 质量）。
  const scale = rawVolume > 0 ? Math.cbrt(targetVolume / rawVolume) : 1;
  let volume = 0;
  for (let i = 0; i < count; i += 1) {
    sizes[i] *= scale;
    volume += sizes[i] ** 3 * EJECTA.shapeFill;
  }
  // 缩放后的真实尺寸区间：轻重分级按实际区间算，
  // 否则大坑全部超出抽签上限后，所有块会得到同一个 vUp（质量→初速失效）。
  let sizeLo = Infinity;
  let sizeHi = 0;
  for (let i = 0; i < count; i += 1) {
    if (sizes[i] < sizeLo) sizeLo = sizes[i];
    if (sizes[i] > sizeHi) sizeHi = sizes[i];
  }

  const speedScale = EJECTA.speedBase + EJECTA.speedGain * p;
  const span = sizeHi - sizeLo || 1;
  // 全局统一绕行方向：所有爆发、所有环绕块都朝同一侧绕（角动量 y 分量恒正）。
  // 轨道本身都是平行赤道的同心圆，只是半径不同。
  const orbitSign = 1;
  // 环层：把碎片分到几个离散高度上，形成一叠平行赤道的同心圆环。
  const layerN = Math.max(1, Math.round(EJECTA.orbitLayers));
  const chunks = [];
  let sizeMin = Infinity;
  let sizeMax = 0;
  let massMin = Infinity;
  let massMax = 0;
  let massSum = 0;
  let upMin = Infinity;
  let upMax = 0;
  let tanMax = 0;
  let sizeSum = 0;
  let speedAtMinSize = 0;
  let speedAtMaxSize = 0;
  let massAtMinSize = 0;
  let massAtMaxSize = 0;
  for (let i = 0; i < count; i += 1) {
    const size = sizes[i];
    const mass = density * size ** 3 * EJECTA.shapeFill;
    const norm = count > 1 ? clamp((size - sizeLo) / span, 0, 1) : 0;
    const light = 1 - norm;
    // 质量 → 初速：v_up 随「越重越小」单调下降；因 m ∝ size³，等价于 v_up ∝ m^(1/3) 的负斜率
    // 每块再叠一点随机抖动，避免落点整齐地停在一个环带上，而是铺开覆盖整颗球
    const vUp = (EJECTA.upMin + EJECTA.upLight * light) * speedScale * (0.8 + rng() * 0.4);
    const willOrbit = rng() < EJECTA.orbitFrac;
    // 环层高度：离散分层（0、±1、±2…），层内再叠一点抖动，
    // 这样从侧面看是一叠平行赤道的环，而不是一条赤道线。
    const layerIdx = Math.min(layerN - 1, Math.floor(rng() * layerN));
    const layerT = layerN > 1 ? (layerIdx / (layerN - 1)) * 2 - 1 : 0;
    const orbitY = layerT * EJECTA.orbitLayerMax + (rng() - 0.5) * 2 * EJECTA.orbitLayerJitter;
    // 轨道半径按块大小分级：大块（norm→1）内圈、小块（norm→0）外圈。
    // 开普勒 v=√(μ/r)：内圈半径小速度快、外圈半径大速度慢，
    // 于是「大小不一 → 绕行直径和速度都不一样」有真实物理依据，而不是纯随机。
    // 再叠加离散档位（同心圆）和档内抖动，避免出现匀速刻度线。
    const ringN = Math.max(1, Math.round(EJECTA.orbitRings));
    // sizeRank：0=最大块走内圈，1=最小块走外圈（light 越大越轻）
    const sizeRank = light;
    const rIdx = Math.max(0, Math.min(ringN - 1, Math.floor(sizeRank * ringN + (rng() - 0.5) * 1.2)));
    const rT = ringN > 1 ? rIdx / (ringN - 1) : 0;
    const orbitLane = clamp(
      EJECTA.orbitLaneMin + rT * (EJECTA.orbitLaneMax - EJECTA.orbitLaneMin)
        + (rng() - 0.5) * 2 * EJECTA.orbitRingJitter,
      EJECTA.orbitLaneMin * 0.5, EJECTA.orbitLaneMax * 1.05,
    );
    // 偏心率也随大小分级：大块近圆（e 小）、小块椭圆更扁（e 大），层次更明显。
    const orbitK = 1 + (0.25 + 0.75 * light) * EJECTA.orbitEccMax;
    const vTan = willOrbit
      ? EJECTA.orbitTan * speedScale * (0.85 + rng() * 0.3)
      : (EJECTA.tanMin + EJECTA.tanLight * light) * speedScale * (0.2 + rng() * 1.6);
    chunks.push({
      size, // 缩放半径 R（质量、视觉尺寸同一参数）
      mass, // 粘土单位
      vUp,
      vTan,
      rimFrac: EJECTA.rimMinFrac + (EJECTA.rimMaxFrac - EJECTA.rimMinFrac) * rng(),
      azimuth: rng() * Math.PI * 2,
      // 飞行方向：在坑心切平面内 360° 独立随机，而不是一律朝外辐射。
      // 这样落点会围绕炸点随机撒开（有近有远、四面八方），供小人散开搬运。
      flightAz: rng() * Math.PI * 2,
      orbit: willOrbit,
      // 平行赤道的同心圆：每条轨道都是水平圆，绕同一方向。
      //   orbitY     —— 该块所属环层高度（±orbitLayerMax·R，离散分层）；
      //   orbitLane  —— 水平圆半径（相对地表高度），各块不同 → 同心圆；
      //   orbitSign  —— 全局固定 1，所有块同向。
      // 出生点不再预设经度：环绕块和抛物块一样从炸点坑缘真实飞出，
      // 之后靠引力 + 环层弹簧逐步并轨，不会凭空出现在赤道上。
      orbitY,
      orbitLane,
      orbitK,
      orbitSign,
      // 绕行时长纯随机（不按质量分级），落点由随机相位决定，铺满星球各地。
      orbitHold: EJECTA.orbitHoldMin + rng() * (EJECTA.orbitHoldMax - EJECTA.orbitHoldMin),
      lateral: willOrbit ? 0 : (rng() - 0.5) * 2 * vTan * 0.35,
      spin: 0.6 + rng() * 1.6,
      colorIdx: (rng() * 4) | 0,
    });
    if (size < sizeMin) {
      sizeMin = size;
      speedAtMinSize = vUp;
      massAtMinSize = mass;
    }
    if (size > sizeMax) {
      sizeMax = size;
      speedAtMaxSize = vUp;
      massAtMaxSize = mass;
    }
    sizeSum += size;
    massSum += mass;
    massMin = Math.min(massMin, mass);
    massMax = Math.max(massMax, mass);
    upMin = Math.min(upMin, vUp);
    upMax = Math.max(upMax, vUp);
    tanMax = Math.max(tanMax, vTan);
  }

  return {
    power: p,
    skill,
    count,
    targetVolume,
    debrisVolume: volume, // R³（size³·shapeFill 求和）
    sizeMin: count ? sizeMin : 0,
    sizeMax,
    sizeAvg: count ? sizeSum / count : 0,
    /** 质量：密度 × 体积；未饱和时 Σmass = massPerR3 × craterVol（守恒） */
    density,
    targetMass,
    massTotal: massSum,
    massMin: count ? massMin : 0,
    massMax,
    massAvg: count ? massSum / count : 0,
    massAtMinSize,
    massAtMaxSize,
    speedUpMin: count ? upMin : 0,
    speedUpMax: upMax,
    speedTanMax: tanMax,
    speedAtMinSize,
    speedAtMaxSize,
    chunks,
  };
}
