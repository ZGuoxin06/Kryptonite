/** 挥动识别精度测试：node tests/test-swing.mjs */
import assert from 'node:assert/strict';
import { SwingDetector, classifyVelocity } from '../src/phone/swing.js';

let pass = 0;
const ok = (name) => {
  pass += 1;
  console.log('PASS', name);
};

/* 1. 自适应阈值：同一微挥，校准前漏检、校准后识别 */
function microSwing(calibrate) {
  const d = new SwingDetector();
  if (calibrate) {
    const samples = [];
    for (let i = 0; i < 30; i += 1) {
      samples.push({ x: 0.08 * Math.sin(i), y: 9.8, z: 0.08 * Math.cos(i) });
    }
    const info = d.calibrate(samples, []);
    assert.ok(info.threshold < 7.5, `校准后阈值应低于固定 7.5，实际 ${info.threshold}`);
    assert.ok(Math.abs(info.gravity.y - 9.8) < 0.05, '重力向量应被记录');
  }
  let t = 1000;
  for (let i = 0; i < 16; i += 1) {
    const a = 4.5 * Math.sin((Math.PI * (i + 1)) / 17);
    const out = d.push(t, null, { x: a, y: 0, z: 0 });
    if (out) return out;
    t += 16.7;
  }
  for (let i = 0; i < 6; i += 1) {
    const out = d.push(t, null, { x: 0, y: 0, z: 0 });
    if (out) return out;
    t += 16.7;
  }
  return null;
}
assert.equal(microSwing(false), null, '未校准时 4.5m/s² 微挥应低于固定阈值');
const micro = microSwing(true);
assert.ok(micro, '校准后同样微挥应被识别');
assert.equal(micro.skill, 'slash');
assert.equal(micro.calibrated, true);
ok('自适应阈值：校准后灵敏度随设备噪声底调整');

/* 2. 位移加权：瞬时速度偏竖，但净位移横向 → 横斩 */
const slant = classifyVelocity({ x: 0.9, y: 1.5, z: 0.2 }, undefined, undefined, {
  disp: { x: 3, y: 0.15, z: 0 },
});
assert.equal(slant.axis, 'x', '净位移应把斜挥拉回横斩');
assert.equal(slant.skill, 'slash');
ok('位移方向判定：斜向挥动不再误判');

/* 3. 陀螺仪融合：速度接近各向同性时，角速度裁决竖劈 */
const gyroChop = classifyVelocity({ x: 1, y: 1, z: 0.1 }, undefined, undefined, {
  disp: { x: 0.1, y: 0.1, z: 0 },
  gyro: { x: 190, y: 12, z: 0 },
});
assert.equal(gyroChop.axis, 'y');
assert.equal(gyroChop.gyroAxis, 'y');
const gyroSweep = classifyVelocity({ x: 1, y: 1, z: 0.1 }, undefined, undefined, {
  disp: { x: 0.1, y: 0.1, z: 0 },
  gyro: { x: 8, y: 200, z: 0 },
});
assert.equal(gyroSweep.axis, 'x');
assert.equal(gyroSweep.gyroAxis, 'x');
ok('陀螺仪融合：绕 x 轴判竖劈、绕 y 轴判横斩');

/* 4. 平移仍归平移：强 z 位移不会被弱角速度抢成斩击 */
const push = classifyVelocity({ x: 0.2, y: 0.1, z: -2.6 }, undefined, undefined, {
  disp: { x: 0, y: 0, z: -2 },
  gyro: { x: 20, y: 15, z: 0 },
});
assert.equal(push.skill, 'punch');
ok('推拳保持 z 轴优先级，弱旋转不抢方向');

/* 5. 换向即斩：一次发力从起点累计，方向反转那一帧立刻出招，不需要来回摇 */
function feedSegment(d, amp, t0, count = 10, tail = 0) {
  const out = [];
  let t = t0;
  for (let i = 0; i < count; i += 1) {
    const r = d.push(t, null, { x: amp, y: 0, z: 0 });
    if (r) out.push(r);
    t += 16.7;
  }
  for (let i = 0; i < tail; i += 1) {
    const r = d.push(t, null, { x: 0, y: 0, z: 0 });
    if (r) out.push(r);
    t += 16.7;
  }
  return { out, t };
}
const d = new SwingDetector({ cooldownMs: 50 });
const first = feedSegment(d, 9, 1000, 10);
assert.equal(first.out.length, 0, '一次发力期间还在蓄力，不应提前出招');
// 紧接着往回发力：起点方向一变，上一记蓄力立刻结算成斩击
const second = feedSegment(d, -9, first.t, 3);
assert.equal(second.out.length, 1, '方向改变的瞬间应立即识别一次斩击');
assert.equal(second.out[0].skill, 'slash', '换向统一结算为斩击');
assert.equal(second.out[0].reason, 'reverse');
assert.ok(/换向/.test(second.out[0].label));
assert.ok(second.out[0].duration < 250, '换向出招不能等回手挥完或停手');
// 再换向一次也必须出招：来回挥就是连续斩击，不存在「摇够次数才蓄满」
const third = feedSegment(d, 9, second.t, 3);
assert.equal(third.out.length, 1, '再次换向应连续出招');
assert.equal(third.out[0].reason, 'reverse');
ok('换向即斩：从起点累计发力，方向一变立即出招（不再来回摇蓄力）');

/* 6. 陀螺仪样本真正进入检测器（push 第 4 参数） */
const d2 = new SwingDetector({ cooldownMs: 50 });
let t2 = 2000;
let gyroOut = null;
for (let i = 0; i < 12; i += 1) {
  const r = d2.push(t2, null, { x: 20, y: 0, z: 0 }, { alpha: 0, beta: 10, gamma: 220 });
  if (r) gyroOut = r;
  t2 += 16.7;
}
for (let i = 0; i < 6 && !gyroOut; i += 1) {
  gyroOut = d2.push(t2, null, { x: 0, y: 0, z: 0 }, { alpha: 0, beta: 0, gamma: 0 });
  t2 += 16.7;
}
assert.ok(gyroOut, '带角速度样本的挥动应被识别');
assert.equal(gyroOut.axis, 'x');
assert.equal(gyroOut.gyroAxis, 'x');
ok('push() 陀螺仪通道贯通');

console.log(`\n${pass}/${pass} PASS`);
