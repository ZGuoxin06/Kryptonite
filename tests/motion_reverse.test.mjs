/**
 * 手机体感端到端：一次发力从起点累计，方向反转的那一帧立即发出斩击。
 * node tests/motion_reverse.test.mjs
 */
import { launchEdge } from './cdp.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const b = await launchEdge();
const p = await b.newPage('about:blank');
await p.send('Page.bringToFront');
await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await p.send('Page.navigate', { url: 'http://localhost:5173/phone.html' });
await delay(2400);

// Chrome 若要求显式授权，先点「开启体感」（iOS 路径同理）
const state = await p.evaluate(`document.querySelector('#motion-state').textContent`);
if (/未开启/.test(state)) {
  const btn = await p.evaluate(`(() => { const r = document.querySelector('#motion-btn').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: btn.x, y: btn.y, button: 'left', clickCount: 1 });
  await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: btn.x, y: btn.y, button: 'left', clickCount: 1 });
  await delay(300);
}

const result = await p.evaluate(`(async () => {
  const posts = [];
  const orig = window.fetch.bind(window);
  window.fetch = (url, opt) => {
    if (String(url).includes('/api/phone') && opt && opt.body) {
      try { posts.push(JSON.parse(opt.body)); } catch {}
    }
    return orig(url, opt);
  };
  const fire = (x) => {
    const ev = new DeviceMotionEvent('devicemotion', {
      acceleration: { x, y: 0, z: 0 },
      accelerationIncludingGravity: { x, y: 9.8, z: 0 },
      rotationRate: { alpha: 0, beta: 0, gamma: 0 },
      interval: 16,
    });
    window.dispatchEvent(ev);
  };
  // 静止校准
  for (let i = 0; i < 30; i += 1) { fire(0); await new Promise(r => setTimeout(r, 16)); }
  await new Promise(r => setTimeout(r, 120));
  // 一记发力（不回头、不停手）
  for (let i = 0; i < 12; i += 1) { fire(12); await new Promise(r => setTimeout(r, 16)); }
  const before = posts.map(x => x.action || x).filter(x => x.kind === 'slash').length;
  // 方向改变：应立刻结算上一记蓄力
  for (let i = 0; i < 2; i += 1) { fire(-12); await new Promise(r => setTimeout(r, 16)); }
  await new Promise(r => setTimeout(r, 60));
  return {
    before,
    slash: posts.map(x => x.action || x).filter(x => x.kind === 'slash'),
    skill: document.querySelector('#move-skill').textContent,
    diag: {
      hasApi: typeof window.DeviceMotionEvent,
      secure: window.isSecureContext,
      state: document.querySelector('#motion-state').textContent,
      note: document.querySelector('#motion-note').textContent,
      btnHidden: document.querySelector('#motion-btn').className,
    },
  };
})()`);

console.log(JSON.stringify(result));
const errs = p.exceptions.map((e) => (e.exception && (e.exception.description || e.exception.value)) || e.text);
await b.close();

const ok = result.before === 0
  && result.slash.length === 1
  && !!result.slash[0].grade
  && /换向/.test(result.skill);
if (errs.length || !ok) {
  console.error('FAILED', JSON.stringify({ ok, errs: errs.slice(0, 3) }));
  process.exit(1);
}
console.log('PASS 换向瞬间立即发出斩击（无需来回摇动蓄力）');
