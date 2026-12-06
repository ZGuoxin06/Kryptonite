/**
 * 捏开斩击手势测试：拇指食指捏合→张开释放 slash，张开速度决定力感。
 * 同时验证不与一阳指 / 推拳互误触。node tests/pinch_gesture.test.mjs
 */
import {
  HandGestureTracker, pinchRatio, HAND_DEFAULTS,
} from '../src/input/camera-gesture.js';

let pass = 0;
const ok = (cond, name, extra = '') => {
  if (!cond) throw new Error(`FAIL ${name} ${extra}`);
  pass += 1;
  console.log(`PASS ${name}`);
};

const WRIST = [0.5, 0.55, 0];
// 张开的手：拇指(1-4)在左侧，食指(5-8)在中间偏左
const OPEN = [
  [0.5, 0.55, 0], [0.44, 0.52, 0], [0.4, 0.5, 0], [0.37, 0.48, 0], [0.34, 0.46, 0],
  [0.42, 0.45, 0], [0.41, 0.4, 0], [0.41, 0.36, 0], [0.41, 0.33, 0],
  [0.48, 0.44, 0], [0.48, 0.38, 0], [0.48, 0.33, 0], [0.48, 0.29, 0],
  [0.54, 0.45, 0], [0.55, 0.39, 0], [0.55, 0.34, 0], [0.55, 0.3, 0],
  [0.6, 0.48, 0], [0.61, 0.43, 0], [0.61, 0.39, 0], [0.61, 0.35, 0],
];
const toObj = ([x, y, z]) => ({ x, y, z });

/** 把拇指尖(4)挪到食指尖(8)附近 → 捏合；t=1 用原始张开位 */
function pinchPose(t) {
  const pts = OPEN.map((p) => p.slice());
  const index = pts[8];
  const thumbRest = OPEN[4];
  // t=0 完全捏合（拇指尖贴食指尖），t=1 完全张开
  pts[4] = [
    thumbRest[0] + (index[0] - thumbRest[0]) * (1 - t),
    thumbRest[1] + (index[1] - thumbRest[1]) * (1 - t),
    0,
  ];
  return pts;
}

const CLOSED = pinchPose(0);
ok(pinchRatio(CLOSED.map(toObj)) < HAND_DEFAULTS.pinchClose, '捏合比值低于阈值',
  `ratio=${pinchRatio(CLOSED.map(toObj)).toFixed(3)}`);
ok(pinchRatio(OPEN.map(toObj)) > HAND_DEFAULTS.pinchOpen, '张开比值高于阈值',
  `ratio=${pinchRatio(OPEN.map(toObj)).toFixed(3)}`);

// ① 捏合保持后张开 → 一次 slash
{
  const tracker = new HandGestureTracker();
  const events = [];
  let t = 0;
  const step = 33;
  const feed = (pose, frames) => {
    for (let i = 0; i < frames; i += 1) {
      t += step;
      const ev = tracker.push('h0', t, pose.map(toObj));
      if (ev) events.push({ ...ev, t });
    }
  };
  feed(CLOSED, 5); // 捏合保持 ~165ms，arm
  feed(OPEN, 3);   // 张开
  ok(events.length === 1 && events[0].skill === 'slash', '捏合→张开触发一次斩击', JSON.stringify(events));
  ok(events[0].power >= 0.35 && events[0].power <= 1, '斩击力度在合法区间', `${events[0].power}`);
  feed(OPEN, 10);  // 持续张开不连发
  ok(events.length === 1, '持续张开不重复触发');
  feed(CLOSED, 5); // 再捏合
  feed(OPEN, 3);   // 再张开
  ok(events.length === 2 && events[1].skill === 'slash', '松手再捏可再次斩击');
}

// ② 只有捏合没张开 → 不出招
{
  const tracker = new HandGestureTracker();
  const events = [];
  let t = 0;
  for (let i = 0; i < 40; i += 1) {
    t += 33;
    const ev = tracker.push('h0', t, CLOSED.map(toObj));
    if (ev) events.push(ev);
  }
  ok(events.length === 0, '只捏不张不出招');
}

// ③ 张掌推近不会被当成捏开（拇指和食指尖距离本来就大）
{
  const tracker = new HandGestureTracker();
  const events = [];
  let t = 0;
  for (let p = 0; p < 5; p += 1) {
    for (let i = 1; i <= 5; i += 1) {
      t += 33;
      const scale = 1 + 0.5 * i / 5;
      const pts = OPEN.map(([x, y, z]) => ({
        x: WRIST[0] + (x - WRIST[0]) * scale,
        y: WRIST[1] + (y - WRIST[1]) * scale,
        z,
      }));
      const ev = tracker.push('h0', t, pts);
      if (ev) events.push(ev);
    }
    for (let i = 0; i < 4; i += 1) {
      t += 33;
      const ev = tracker.push('h0', t, OPEN.map(toObj));
      if (ev) events.push(ev);
    }
  }
  ok(events.every((e) => e.skill !== 'slash'), '张掌推近不误触斩击', JSON.stringify(events.map((e) => e.skill)));
}

// ④ 张开越快力度越高
{
  const slow = new HandGestureTracker();
  const fast = new HandGestureTracker();
  let st = 0, ft = 0;
  for (let i = 0; i < 5; i += 1) { st += 33; slow.push('h0', st, CLOSED.map(toObj)); ft += 33; fast.push('h0', ft, CLOSED.map(toObj)); }
  let slowEv = null, fastEv = null;
  // 慢张：先多捏合几帧拉长 held，再张开（速度 = Δratio/held，更小）
  for (let i = 0; i < 10; i += 1) { st += 33; slow.push('h0', st, CLOSED.map(toObj)); }
  st += 33;
  slowEv = slow.push('h0', st, OPEN.map(toObj));
  // 快张：1 帧
  ft += 33;
  fastEv = fast.push('h0', ft, OPEN.map(toObj));
  ok(slowEv && fastEv && slowEv.skill === 'slash' && fastEv.skill === 'slash', '快慢张都触发斩击');
  ok(fastEv.power > slowEv.power, '张得越快力度越高',
    `slow=${slowEv && slowEv.power.toFixed(3)} fast=${fastEv && fastEv.power.toFixed(3)}`);
}

console.log(`\n${pass}/${pass} PASS`);
