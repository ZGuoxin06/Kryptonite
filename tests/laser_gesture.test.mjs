/**
 * 一阳指与笔刷默认值的数值测试：
 *   node tests/laser_gesture.test.mjs
 */
import { BRUSH, SKILLS, skillBrush, setBrushAngle } from '../src/core/config.js';
import { HandGestureTracker, isOneFinger, fingerExtended } from '../src/input/camera-gesture.js';

let pass = 0;
const ok = (cond, name, extra = '') => {
  if (!cond) throw new Error(`FAIL ${name} ${extra}`);
  pass += 1;
  console.log(`PASS ${name}`);
};

// ① 爆炸默认笔刷 0.001；用户一旦动过滑块就完全听滑块
ok(BRUSH.min === 0.001, '笔刷下限 0.001');
ok(SKILLS.boom.brush === 0.001, '爆炸默认笔刷 0.001');
ok(skillBrush('boom') === 0.001, '未调滑块时爆炸走点状笔刷');
ok(skillBrush('punch') === BRUSH.angle, '拳击仍用全局笔刷');
setBrushAngle(0.05);
ok(skillBrush('boom') === 0.05, '手动调滑块后爆炸跟随全局笔刷');
setBrushAngle(0.09);

const WRIST = [0.5, 0.55, 0];
const OPEN = [
  [0.5, 0.55, 0], [0.44, 0.52, 0], [0.4, 0.5, 0], [0.37, 0.48, 0], [0.34, 0.46, 0],
  [0.42, 0.45, 0], [0.41, 0.4, 0], [0.41, 0.36, 0], [0.41, 0.33, 0],
  [0.48, 0.44, 0], [0.48, 0.38, 0], [0.48, 0.33, 0], [0.48, 0.29, 0],
  [0.54, 0.45, 0], [0.55, 0.39, 0], [0.55, 0.34, 0], [0.55, 0.3, 0],
  [0.6, 0.48, 0], [0.61, 0.43, 0], [0.61, 0.39, 0], [0.61, 0.35, 0],
];
const curl = (points, indices) => {
  const out = points.map((p) => p.slice());
  for (const [mcp, pip, dip, tip] of indices) {
    const m = points[mcp];
    const toWrist = [WRIST[0] - m[0], WRIST[1] - m[1], 0];
    [[pip, 0.72], [dip, 0.58], [tip, 0.45]].forEach(([idx, k]) => {
      out[idx] = [m[0] + toWrist[0] * k, m[1] + toWrist[1] * k, 0];
    });
  }
  return out;
};
const ONE = curl(OPEN, [[9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]]);
const FIST = curl(ONE, [[5, 6, 7, 8]]);
const toObj = ([x, y, z]) => ({ x, y, z });

ok(fingerExtended(ONE.map(toObj)), '一根手指：食指伸直');
ok(isOneFinger(ONE.map(toObj)), '一根手指：识别为一阳指');
ok(!isOneFinger(OPEN.map(toObj)), '张掌不误判一阳指');
ok(!isOneFinger(FIST.map(toObj)), '握拳不误判一阳指');

// ② 竖指 150ms 发一次，持续竖着不连发；松指后再竖可再发
const tracker = new HandGestureTracker();
const events = [];
let t = 0;
const step = 33;
const feed = (points, frames, tag) => {
  for (let i = 0; i < frames; i += 1) {
    t += step;
    const ev = tracker.push('h0', t, points.map(toObj));
    if (ev) events.push({ ...ev, t, tag });
  }
};
feed(ONE, 8, 'hold1');
ok(events.length === 1 && events[0].skill === 'laser', '竖指发射一次激光', JSON.stringify(events));
feed(ONE, 8, 'hold1-more');
ok(events.length === 1, '持续竖指不连发');
feed(OPEN, 3, 'release');
feed(ONE, 8, 'hold2');
ok(events.length === 2 && events[1].skill === 'laser', '松指再竖可以再发');

// ③ 握拳推近不会误触一阳指
const punchTracker = new HandGestureTracker();
let pt = 0;
const punchEvents = [];
for (let pulse = 0; pulse < 4; pulse += 1) {
  for (let i = 1; i <= 5; i += 1) {
    pt += step;
    const scale = 1 + 0.5 * i / 5;
    const pts = FIST.map(([x, y, z]) => ({ x: WRIST[0] + (x - WRIST[0]) * scale, y: WRIST[1] + (y - WRIST[1]) * scale, z }));
    const ev = punchTracker.push('h0', pt, pts);
    if (ev) punchEvents.push(ev);
  }
  for (let i = 0; i < 4; i += 1) {
    pt += step;
    const ev = punchTracker.push('h0', pt, FIST.map(toObj));
    if (ev) punchEvents.push(ev);
  }
}
ok(punchEvents.length > 0 && punchEvents.every((e) => e.skill === 'punch'), '连续推拳不会误发激光');

console.log(`\n${pass}/${pass} PASS`);
