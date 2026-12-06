/**
 * 摄像头手势测试：握拳=拳击（无攻击间隔，连续出拳）、张掌=掌击（如来神掌），
 * 且握拳静止不再触发爆炸。node tests/camera_gesture.test.mjs
 */
import { HandGestureTracker, isFist, fistScore } from '../src/input/camera-gesture.js';

let pass = 0;
const ok = (cond, name, extra = '') => {
  if (!cond) throw new Error(`FAIL ${name} ${extra}`);
  pass += 1;
  console.log(`PASS ${name}`);
};

const WRIST = [0.5, 0.55, 0];
// 张开的手（手指向上伸直）
const OPEN = [
  [0.5, 0.55, 0], [0.44, 0.52, 0], [0.4, 0.5, 0], [0.37, 0.48, 0], [0.34, 0.46, 0],
  [0.42, 0.45, 0], [0.41, 0.4, 0], [0.41, 0.36, 0], [0.41, 0.33, 0],
  [0.48, 0.44, 0], [0.48, 0.38, 0], [0.48, 0.33, 0], [0.48, 0.29, 0],
  [0.54, 0.45, 0], [0.55, 0.39, 0], [0.55, 0.34, 0], [0.55, 0.3, 0],
  [0.6, 0.48, 0], [0.61, 0.43, 0], [0.61, 0.39, 0], [0.61, 0.35, 0],
];
// 握拳：指尖朝腕部收，中间关节插值
const FIST = OPEN.map((p) => p.slice());
for (const [mcp, pip, dip, tip] of [[5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]]) {
  const m = OPEN[mcp];
  const toWrist = [WRIST[0] - m[0], WRIST[1] - m[1], 0];
  [[pip, 0.72], [dip, 0.58], [tip, 0.45]].forEach(([idx, k]) => {
    FIST[idx] = [m[0] + toWrist[0] * k, m[1] + toWrist[1] * k, 0];
  });
}

/** 以腕为中心缩放，模拟手朝镜头推近（变大） */
function hand(points, scale) {
  return points.map(([x, y, z]) => ({
    x: WRIST[0] + (x - WRIST[0]) * scale,
    y: WRIST[1] + (y - WRIST[1]) * scale,
    z,
  }));
}

const toObj = ([x, y, z]) => ({ x, y, z });
ok(isFist(FIST.map(toObj)) && fistScore(FIST.map(toObj)) >= 3, '握拳识别');
ok(!isFist(OPEN.map(toObj)) && fistScore(OPEN.map(toObj)) <= 1, '张掌识别（不误判成拳）');

/**
 * 模拟「来回推」：每个 pulse 由小变大（推近），再瞬间收回。
 * 返回事件列表。
 */
function simulate(points, { pulses = 10, framesUp = 5, grow = 0.5, gapFrames = 4 } = {}) {
  const tracker = new HandGestureTracker();
  const events = [];
  let t = 0;
  const step = 33;
  // 静止热身 200ms（手入画，不推）
  for (let i = 0; i < 6; i += 1) {
    t += step;
    tracker.push('h0', t, hand(points, 1));
  }
  for (let p = 0; p < pulses; p += 1) {
    for (let i = 1; i <= framesUp; i += 1) {
      t += step;
      const ev = tracker.push('h0', t, hand(points, 1 + (grow * i) / framesUp));
      if (ev) events.push({ ...ev, t });
    }
    for (let i = 0; i < gapFrames; i += 1) {
      t += step;
      const ev = tracker.push('h0', t, hand(points, 1));
      if (ev) events.push({ ...ev, t });
    }
  }
  return events;
}

// ① 握拳连续出拳：10 次推近应打出多次，且全是拳击
const punches = simulate(FIST);
const punchOnly = punches.filter((e) => e.skill === 'punch');
ok(punchOnly.length >= 5, '握拳连续出拳', `${punchOnly.length} 次 / 共 ${punches.length}`);
ok(punches.every((e) => e.skill === 'punch'), '握拳不会误触掌击');
const gaps = punchOnly.slice(1).map((e, i) => e.t - punchOnly[i].t);
const maxGap = gaps.length ? Math.max(...gaps) : 0;
ok(maxGap < 700, '出拳没有长冷却', `最大间隔 ${maxGap}ms`);

// ② 张掌 → 如来神掌
const palms = simulate(OPEN);
ok(palms.length >= 5 && palms.every((e) => e.skill === 'boom'), '张掌触发掌击', `${palms.length} 次`);

// ③ 握拳静止不炸
const tracker = new HandGestureTracker();
let t = 0;
let boom = 0;
for (let i = 0; i < 40; i += 1) {
  t += 33;
  const ev = tracker.push('h0', t, hand(FIST, 1.15));
  if (ev && ev.skill === 'boom') boom += 1;
}
ok(boom === 0, '握拳静止不再触发爆炸');

// ④ 推得越猛，力度越大
const soft = simulate(FIST, { grow: 0.22, framesUp: 8 });
const hard = simulate(FIST, { grow: 0.75, framesUp: 4 });
const mean = (arr) => (arr.length ? arr.reduce((s, e) => s + e.power, 0) / arr.length : 0);
ok(mean(hard) > mean(soft), '推得越快力度越大', `soft=${mean(soft).toFixed(2)} hard=${mean(hard).toFixed(2)}`);

console.log(`\n${pass}/${pass} PASS`);
