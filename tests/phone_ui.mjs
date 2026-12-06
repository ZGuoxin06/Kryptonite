/**
 * 手机页交互冒烟测试：长按「斩」蓄力 → 松手放剑气；长按「掌」连发；检查无运行时异常。
 * node tests/phone_ui.mjs
 */
import { launchEdge } from './cdp.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const b = await launchEdge();
const p = await b.newPage('about:blank');
await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
await p.send('Page.navigate', { url: 'http://localhost:5173/phone.html' });
await delay(2500);

const box = async (sel) => p.evaluate(`(() => { const el = document.querySelector('${sel}'); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);

const slash = await box('button[data-skill="slash"]');
console.log('slash button', JSON.stringify(slash));

await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: slash.x, y: slash.y, button: 'left', clickCount: 1 });
await delay(1000);
const mid = await p.evaluate(`(() => {
  const w = document.querySelector('#charge-wrap');
  const r = document.querySelector('#charge-ring');
  return { on: w.className.includes('on'), offset: r.style.strokeDashoffset, grade: document.querySelector('#charge-grade').textContent, pct: document.querySelector('#charge-pct').textContent };
})()`);
console.log('charging', JSON.stringify(mid));
await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: slash.x, y: slash.y, button: 'left', clickCount: 1 });
await delay(400);
const after = await p.evaluate(`(() => ({
  skill: document.querySelector('#move-skill').textContent,
  grade: document.querySelector('#move-grade').textContent,
  pct: document.querySelector('#move-power-text').textContent,
}))()`);
console.log('released', JSON.stringify(after));

const laser = await box('button[data-skill="laser"]');
if (!laser) throw new Error('missing laser button');
await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: laser.x, y: laser.y, button: 'left', clickCount: 1 });
await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: laser.x, y: laser.y, button: 'left', clickCount: 1 });
await delay(300);
console.log('laser', JSON.stringify(await p.evaluate(`(() => ({ skill: document.querySelector('#move-skill').textContent }))()`)));

const palm = await box('button[data-skill="boom"]');
await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: palm.x, y: palm.y, button: 'left', clickCount: 1 });
await delay(1200);
const palmState = await p.evaluate(`(() => ({ skill: document.querySelector('#move-skill').textContent, hits: document.querySelector('#hits').textContent }))()`);
await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: palm.x, y: palm.y, button: 'left', clickCount: 1 });
console.log('palm', JSON.stringify(palmState));

await p.screenshot('tests/out/phone-ui.png');
const errs = p.exceptions.map((e) => (e.exception && (e.exception.description || e.exception.value)) || e.text);
await b.close();
if (errs.length) {
  console.error('ERRORS:/n' + errs.slice(0, 5).join('\n'));
  process.exit(1);
}
console.log('NO RUNTIME ERRORS');
process.exit(0);
