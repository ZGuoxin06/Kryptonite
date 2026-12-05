#!/usr/bin/env node
/**
 * ejectaMath 纯函数单测（无 three / DOM）：
 *  A. 几何/体积
 *     - 未变形时坑体积为 0；坑体积与深度成正比、随半径单调、按 R² 面积元缩放
 *     - 合成坑的量级用真实星球参数标定（R=4.05，boom p=1 实测约 25 R³）
 *  B. 体积 → 块数/尺寸
 *     - 块数由体积决定（非固定），坑越大块越多；碎石总体积命中目标（±3%）
 *     - 预算（budget）约束块数，池满不出块
 *  C. 质量模型（本次新增）
 *     - m_i = ρ·size_i³·shapeFill（ρ = massPerR3/volRatio），同尺寸=同质量
 *     - Σm_i = massTotal ≈ massPerR3 × 坑体积（未饱和时守恒）
 *     - 质量与初速负相关：大块（重）整体抛得低，小块（轻）整体抛得高
 *       （每块有 ±15% 抖动，按 16 组种子的统计趋势验证，同时比较轻重两半的均值）
 *     - 同种子可复现
 */
import { EJECTA, craterVolume, planBurst } from '../src/fx/ejectaMath.js';

let pass = 0;
let fail = 0;
function ok(cond, name, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`PASS ${name}${extra ? `（${extra}）` : ''}`);
  } else {
    fail += 1;
    console.log(`FAIL ${name}${extra ? `（${extra}）` : ''}`);
  }
}

/* 合成高度场：与 Planet 相同的经纬顶点网格（RINGS=120, SEGMENTS=180） */
const ROWS = 121;
const COLS = 181;
const count = ROWS * COLS;
const dirs = new Float32Array(count * 3);
for (let r = 0; r < ROWS; r += 1) {
  const theta = (r / (ROWS - 1)) * Math.PI;
  const sy = Math.cos(theta);
  const sr = Math.sin(theta);
  for (let c = 0; c < COLS; c += 1) {
    const phi = (c / (COLS - 1)) * Math.PI * 2;
    const i = (r * COLS + c) * 3;
    dirs[i] = sr * Math.cos(phi);
    dirs[i + 1] = sy;
    dirs[i + 2] = sr * Math.sin(phi);
  }
}

const R_PLANET = 4.05; // 与 config.PLANET_RADIUS 一致（真实坑体积的量级标定）

function dig(center, reach, depth) {
  const heights = new Float32Array(count);
  const cx = center[0];
  const cy = center[1];
  const cz = center[2];
  for (let i = 0; i < count; i += 1) {
    const dot = cx * dirs[i * 3] + cy * dirs[i * 3 + 1] + cz * dirs[i * 3 + 2];
    const ang = Math.acos(Math.max(-1, Math.min(1, dot)));
    if (ang > reach) continue;
    const t = ang / reach;
    heights[i] = -depth * Math.cos((t * Math.PI) / 2) ** 2;
  }
  return heights;
}

const center = [1, 0.15, 0.1];
const norm = Math.hypot(...center);
center[0] /= norm;
center[1] /= norm;
center[2] /= norm;
const cObj = { x: center[0], y: center[1], z: center[2] };
const opts = (heights, reach, radius = R_PLANET) => ({
  heights,
  baseHeights: null,
  dirs,
  count,
  cols: COLS,
  rows: ROWS,
  center: cObj,
  reachRad: reach,
  radius,
});

/* ---------------- A. 坑体积 ---------------- */
const flat = new Float32Array(count);
ok(craterVolume(opts(flat, 0.5)) < 1e-9, '未变形时坑体积为 0');

// 真实 boom：reach=1.288 rad、深 1.053 世界单位 ≈ 实测 25 R³
const shallowH = dig(center, 1.288, 0.55);
const deepH = dig(center, 1.288, 1.1);
const shallow = craterVolume(opts(shallowH, 1.288));
const deep = craterVolume(opts(deepH, 1.288));
ok(deep > shallow * 1.95 && deep < shallow * 2.05, '坑体积与深度成正比', `${shallow.toFixed(2)} → ${deep.toFixed(2)} R³`);
ok(deep > 20 && deep < 35, '合成坑与真实 boom 同量级（约 25 R³）', `${deep.toFixed(2)} R³`);
const wide = craterVolume(opts(dig(center, 1.45, 1.1), 1.45));
ok(wide > deep, '同深度下半径越大坑越大', `${deep.toFixed(2)} → ${wide.toFixed(2)} R³`);
const deepR2 = craterVolume(opts(deepH, 1.288, R_PLANET * 2));
ok(Math.abs(deepR2 / deep - 4) < 0.02, '坑体积按 R² 面积元缩放（radius×2 → ×4）', `${(deepR2 / deep).toFixed(3)}×`);

/* ---------------- B/C. 配比与质量 ---------------- */
const makeRng = (seed) => {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0), s / 4294967296);
};
const rngA = makeRng(12345);
const planSmall = planBurst({ power: 0.5, skill: 'boom', craterVol: shallow, rng: rngA });
const planBig = planBurst({ power: 1, skill: 'boom', craterVol: deep, rng: rngA });

const planTiny = planBurst({ power: 0.4, skill: 'boom', craterVol: 0.02, rng: makeRng(5) });
const planMid = planBurst({ power: 0.6, skill: 'boom', craterVol: 0.2, rng: makeRng(5) });
ok(
  planTiny.count !== planMid.count && planMid.count > planTiny.count,
  '块数由体积决定（未封顶时坑越大块越多）',
  `${planTiny.count} → ${planMid.count}`,
);
ok(
  planBig.count === EJECTA.countMax,
  '大坑块数封顶 MAX_FRAGMENTS（160），靠尺寸补足质量',
  String(planBig.count),
);
ok(planBig.count >= EJECTA.countMin && planBig.count <= EJECTA.countMax, '块数在 [countMin,countMax] 内', String(planBig.count));
ok(
  Math.abs(planBig.debrisVolume - planBig.targetVolume) < planBig.targetVolume * 0.03,
  '碎石总体积命中目标（±3%）',
  `${planBig.debrisVolume.toExponential(3)} / ${planBig.targetVolume.toExponential(3)}`,
);
ok(
  Math.abs(planBig.debrisVolume / planSmall.debrisVolume - deep / shallow) < 0.05 * (deep / shallow),
  '碎石总体积与坑体积成比例',
  `${(planBig.debrisVolume / planSmall.debrisVolume).toFixed(3)} vs ${(deep / shallow).toFixed(3)}`,
);

/* 质量公式：m_i = ρ·size³·shapeFill，ρ = massPerR3/volRatio */
const density = EJECTA.massPerR3 / EJECTA.volRatio;
ok(
  Math.abs(planBig.density - density) < 1e-9,
  '质量密度 ρ = massPerR3 / volRatio',
  `${density.toFixed(1)} 粘土/R³`,
);
let massFormulaOk = true;
let massSum = 0;
for (const c of planBig.chunks) {
  const expect = density * c.size ** 3 * EJECTA.shapeFill;
  if (Math.abs(c.mass - expect) > expect * 1e-9) massFormulaOk = false;
  massSum += c.mass;
}
ok(massFormulaOk, '每块质量 = ρ·size³·shapeFill（大小一致 → 质量一致）');
ok(Math.abs(massSum - planBig.massTotal) < 1e-9, 'Σ碎块质量 = plan.massTotal', `${planBig.massTotal.toFixed(4)}`);
ok(
  Math.abs(planBig.massTotal - planBig.targetMass) < planBig.targetMass * 0.03,
  '质量守恒：Σ质量 ≈ massPerR3 × 坑体积（±3%）',
  `${planBig.massTotal.toFixed(3)} / ${planBig.targetMass.toFixed(3)} 粘土`,
);
ok(
  Math.abs(planBig.massTotal / planBig.debrisVolume - density) < 1e-6,
  '质量/体积比恒定（同材质密度）',
  `${(planBig.massTotal / planBig.debrisVolume).toFixed(1)}`,
);

/* 质量 ↔ 初速：基础 vUp 随质量单调下降，每块再叠加 ±15% 随机抖动（视觉自然）。
 * 单块顺序会被抖动打乱，因此按 16 组种子的统计趋势验证系统性规律。 */
let sumS = 0;
let sumU = 0;
let sumSS = 0;
let sumUU = 0;
let sumSU = 0;
let sumM = 0;
let sumMM = 0;
let sumUM = 0;
let N = 0;
for (let seed = 1; seed <= 16; seed += 1) {
  const p = planBurst({ power: 1, skill: 'boom', craterVol: deep, rng: makeRng(seed * 7919) });
  for (const c of p.chunks) {
    sumS += c.size;
    sumU += c.vUp;
    sumSS += c.size * c.size;
    sumUU += c.vUp * c.vUp;
    sumSU += c.size * c.vUp;
    sumM += c.mass;
    sumMM += c.mass * c.mass;
    sumUM += c.vUp * c.mass;
    N += 1;
  }
}
const corr = (N * sumSU - sumS * sumU) / Math.sqrt((N * sumSS - sumS * sumS) * (N * sumUU - sumU * sumU));
const corrMass = (N * sumUM - sumU * sumM) / Math.sqrt((N * sumUU - sumU * sumU) * (N * sumMM - sumM * sumM));
ok(corr < -0.6, '尺寸与抛起速度系统性负相关（小块整体飞得高，叠加抖动）', `corr(size,vUp)=${corr.toFixed(3)} n=${N}`);
ok(corrMass < -0.6, '质量与抛起速度系统性负相关（重块整体飞得低，叠加抖动）', `corr(mass,vUp)=${corrMass.toFixed(3)}`);

/* 分组均值：小于中位尺寸的一半 vs 大于的一半，重块平均抛起速度低 ≥15% */
const planStat = planBurst({ power: 1, skill: 'boom', craterVol: deep, rng: makeRng(777) });
const sorted = planStat.chunks.map((c) => c.size).sort((a, b) => a - b);
const midSize = (sorted[0] + sorted[sorted.length - 1]) / 2;
let lightU = 0;
let lightN = 0;
let heavyU = 0;
let heavyN = 0;
for (const c of planStat.chunks) {
  if (c.size < midSize) {
    lightU += c.vUp;
    lightN += 1;
  } else {
    heavyU += c.vUp;
    heavyN += 1;
  }
}
ok(
  heavyN > 0 && lightN > 0 && heavyU / heavyN < (lightU / lightN) * 0.85,
  '重块平均抛起速度低 ≥15%（抖动不改变系统趋势）',
  `轻=${(lightU / lightN).toFixed(3)} 重=${(heavyU / heavyN).toFixed(3)}`,
);
let lightHold = 0;
let lightHoldN = 0;
let heavyHold = 0;
let heavyHoldN = 0;
for (const c of planStat.chunks) {
  if (c.size < midSize) {
    lightHold += c.orbitHold;
    lightHoldN += 1;
  } else {
    heavyHold += c.orbitHold;
    heavyHoldN += 1;
  }
}
ok(
  heavyHoldN > 0 && lightHoldN > 0 && heavyHold / heavyHoldN < (lightHold / lightHoldN) * 0.85,
  '重块在轨保持更短（更早落地；质量→落点）',
  `轻=${(lightHold / lightHoldN).toFixed(2)}s 重=${(heavyHold / heavyHoldN).toFixed(2)}s`,
);
ok(
  planBig.massAtMinSize < planBig.massAtMaxSize && planBig.speedAtMinSize > planBig.speedAtMaxSize,
  '最小块轻→快，最大块重→慢',
  `m ${planBig.massAtMinSize.toFixed(3)}→${planBig.massAtMaxSize.toFixed(3)}，v ${planBig.speedAtMinSize.toFixed(2)}→${planBig.speedAtMaxSize.toFixed(2)}`,
);
ok(
  planBig.sizeMin > 0 && planBig.sizeMax < 0.3,
  '缩放后尺寸为正且在视觉上限内（补足质量可超过抽签上限）',
  `${planBig.sizeMin.toFixed(3)}–${planBig.sizeMax.toFixed(3)} R`,
);
ok(
  planBig.sizeAvg > planSmall.sizeAvg,
  '总数封顶后大坑单块更大（质量守恒靠尺寸补足）',
  `${planSmall.sizeAvg.toFixed(3)} → ${planBig.sizeAvg.toFixed(3)} R`,
);

/* 预算约束：池余量少于块数时按余量出块，质量按实际块数记账 */
const planBudget = planBurst({ power: 1, skill: 'boom', craterVol: deep, rng: makeRng(7), budget: 3 });
let budgetMass = 0;
for (const c of planBudget.chunks) budgetMass += c.mass;
ok(planBudget.count === 3 && Math.abs(planBudget.massTotal - budgetMass) < 1e-9, '碎片池余量约束块数（budget=3 → 3 块，质量随块数）', `${planBudget.massTotal.toFixed(3)} 粘土`);
const planZero = planBurst({ power: 1, skill: 'boom', craterVol: deep, rng: makeRng(7), budget: 0 });
ok(planZero.count === 0 && planZero.chunks.length === 0 && planZero.massTotal === 0, '碎片池满时不出块、不出质量');

/* 同输入可复现（确定性随机） */
const planSmallB = planBurst({ power: 0.5, skill: 'boom', craterVol: shallow, rng: makeRng(12345) });
ok(
  planSmallB.count === planSmall.count &&
    Math.abs(planSmallB.debrisVolume - planSmall.debrisVolume) < 1e-9 &&
    Math.abs(planSmallB.massTotal - planSmall.massTotal) < 1e-9,
  '同种子可复现（块数/体积/质量）',
);

/* 不同技能同一物理规则：拳击也按坑体积出质量 */
const planPunch = planBurst({ power: 1, skill: 'punch', craterVol: deep, rng: makeRng(3) });
ok(
  planPunch.count > 0 && Math.abs(planPunch.massTotal - planPunch.targetMass) < planPunch.targetMass * 0.03,
  '拳击同样按体积/质量出块',
  `count=${planPunch.count} mass=${planPunch.massTotal.toFixed(2)}`,
);

console.log(`EJECTA_UNIT_${fail ? 'FAIL' : 'OK'} pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
