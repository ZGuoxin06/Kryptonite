/**
 * 摇动蓄力数值测试：3 秒从 C 叠到 SSS、档位阶梯、单调性、力度换算。
 * 纯 node 运行：node tests/charge.test.mjs
 */
import { GRADE_IDS, chargeGrade, forceFromCharge, stepCharge } from '../src/phone/charge.js';

let pass = 0;
const ok = (cond, name, extra = '') => {
  if (!cond) throw new Error(`FAIL ${name} ${extra}`);
  pass += 1;
  console.log(`PASS ${name}`);
};

// ① 标准摇动 3 秒（60fps，intensity=1）正好满档
let v = 0;
for (let i = 0; i < 180; i += 1) v = stepCharge(v, 1000 / 60, 1, 3000);
ok(v >= 0.995, '3 秒标准摇动蓄满', `v=${v.toFixed(3)}`);
ok(chargeGrade(v) === 'SSS', '蓄满为 SSS', chargeGrade(v));

// ② 半程 1.5 秒 ≈ 50%（大约 S 档）
let half = 0;
for (let i = 0; i < 90; i += 1) half = stepCharge(half, 1000 / 60, 1, 3000);
ok(Math.abs(half - 0.5) < 0.02, '1.5 秒到半程', half.toFixed(3));

// ③ 六档阶梯：0 → C，逐渐到 SSS
const ladder = [0, 0.2, 0.35, 0.5, 0.7, 0.9, 1].map(chargeGrade);
ok(ladder.join(',') === 'C,B,B,A,S,SS,SSS' || ladder.join(',') === 'C,B,A,S,SS,SSS,SSS',
  '档位覆盖 C→SSS', ladder.join(','));

// ④ 单调不减：逐帧推进档位只升不降
let prev = -1;
let mono = true;
let cur = 0;
for (let i = 0; i < 200; i += 1) {
  cur = stepCharge(cur, 1000 / 60, 1.1, 3000);
  const idx = GRADE_IDS.indexOf(chargeGrade(cur));
  if (idx < prev) mono = false;
  prev = idx;
}
ok(mono, '蓄力过程档位单调不回落');

// ⑤ 猛摇比轻摇更快
const grow = (intensity) => {
  let x = 0;
  let frames = 0;
  while (x < 1 && frames < 1000) {
    x = stepCharge(x, 1000 / 60, intensity, 3000);
    frames += 1;
  }
  return frames / 60;
};
const slow = grow(0.82);
const fast = grow(1.2);
ok(fast < slow && slow < 3.9 && fast > 2.2, '摇得越猛蓄力越快', `slow=${slow.toFixed(2)}s fast=${fast.toFixed(2)}s`);

// ⑥ 力度换算：单调、封顶 1、起手有下限
ok(forceFromCharge(0) >= 0.1 && forceFromCharge(1) === 1, '力度换算封顶与下限');
ok(forceFromCharge(0.4) < forceFromCharge(0.8), '力度随蓄力单调上升');

console.log(`\n${pass}/${pass} PASS`);
