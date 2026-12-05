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
  volRatio: 1.08e-4, // 相对最初 0.6×（此前 0.65×）同步 ×0.6³：块数/总质量不变，单块视觉尺寸 0.6×
  /** 质量标定：每 1 R³ 炸掉的土折合多少黏土单位（与 ClayLedger 同一货币） */
  massPerR3: 1.6,
  minCraterVolume: 1e-5, // R³，太小的坑不出实体石块（只出尘）
  chunkMinR: 0.0036, // 碎屑级下限（最初 0.6×）：单块最小缩放半径（R）
  chunkMaxR: 0.0228, // 上限同步缩小（0.6×）：大块也变成小碎石，总量仍由坑体积守恒
  shapeFill: 0.55, // 体积代理系数（几何非实心球的填充率）
  countMin: 4,
  countMax: 160, // 与 MAX_FRAGMENTS 对齐：每块落地都是可被小人搬运的实体
  countMeanSize: 0.0108, // 平均块径为最初的 0.6×（此前 0.65×）；volRatio 同步 ×0.6³，块数不变
  poolMax: 320, // 飞行碎石 InstancedMesh 池（所有爆发共享，落地即腾位；≥2 次满爆发）
  gravity: 3.4, // R/s²（旧基准），Ejecta 内部按星球半径/慢放系数换算
  drag: 0.018, // 基础低阻力：先稳定绕行，落地段由 Ejecta 渐进加大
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
  // 赤道环带高度（R）：环绕块在赤道面内、距地表这一区间入轨，形成有厚度的环。
  orbitLaneMin: 0.26,
  orbitLaneMax: 0.42,
  orbitDecayStart: 4.8, // 绕行约一圈后开始渐进加大阻力
  orbitDecayRate: 0.13, // 每秒叠加的额外阻力
  // 供需平衡：碎石在轨绕行，地上待搬碎片少时才放行落地，避免全部堆在地表排队。
  orbitHoldMin: 9, // 环绕块最短绕行时间（s）：飘久一点
  orbitHoldMax: 18, // 环绕块最长绕行时间（s）：随机错峰
  landQueueMax: 7, // 地上未认领碎片上限：达到就暂缓落地，等小人搬走再补
  landInterval: 2.2, // 相邻两块落地的最小间隔（s）：匹配小人搬运速率（7并发/14s≈2s一块）
  reorbitLift: 0.3, // 门控关闭时擦地碎石被抬回轨道的高度（R）
  reorbitSpeed: 1.03, // 重新入轨速度相对圆轨道的倍率（略高，防止立刻再坠）
  hardCap: 32, // 硬上限：超过就强制落地，避免碎石永远挂天上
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
    // 幂律偏小：多数是小碎块，少量大块
    const u = Math.pow(rng(), 1.8);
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
  // 一次爆发的环绕块共用同一个绕行方向（顺行或逆行），形成一条方向一致的赤道环带，
  // 而不是每块各绕各的随机大圆。
  const orbitSign = rng() < 0.5 ? -1 : 1;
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
      // 赤道环：所有环绕块固定在星球赤道面（局部 y=0）内绕行。
      // orbitAzOffset 决定进入赤道环的经度：以炸点所在经度为基准展开 ±108°，
      // 所以环带仍从炸点附近"长出来"，但轨道面统一为赤道。
      orbitAzOffset: (rng() - 0.5) * Math.PI * 1.2,
      orbitLane: EJECTA.orbitLaneMin + rng() * (EJECTA.orbitLaneMax - EJECTA.orbitLaneMin),
      orbitSign,
      // 绕行时长纯随机（不按质量分级），落点由随机相位决定，铺满赤道各地。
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
