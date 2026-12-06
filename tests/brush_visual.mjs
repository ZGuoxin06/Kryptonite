// 视觉校验：进入游戏 → 指针压到星球 → 调大笔刷 → 堆几块土 → 截图
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5322;
const server = spawn('node', ['tests/serve_static.mjs', '.', String(PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('serve timeout')), 8000);
  server.stdout.on('data', (d) => String(d).includes('SERVE_OK') && (clearTimeout(t), res()));
});
const edge = await launchEdge();
const page = await edge.newPage('about:blank');
try {
  await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  await delay(4000);
  await page.evaluate(`document.querySelector('#btn-start').click()`);
  await delay(600);
  await page.evaluate(`(() => {
    const g = window.__game;
    g.setBrush(0.16);
    const canvas = document.querySelector('#stage');
    const r = canvas.getBoundingClientRect();
    // 指针压在星球正面上方一点
    canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.45, bubbles: true, pointerId: 1, pointerType: 'mouse' }));
    g._updateBrushPreview();
  })()`);
  await delay(500);
  await page.screenshot('tests/out/brush-ring.png');
  console.log('ring shot ok');

  await page.evaluate(`(() => {
    const g = window.__game;
    const dir = g.pointer.aimDir() || g.camera.position.clone().normalize().negate();
    for (let i = 0; i < 4; i++) g.stack(dir);
  })()`);
  await delay(900);
  await page.screenshot('tests/out/brush-stack.png');
  console.log('stack shot ok');
  const ex = page.exceptions.map((e) => e.exception?.description).filter(Boolean);
  console.log('exceptions:', ex.length);
} finally {
  await edge.close();
  server.kill();
}
process.exit(0);
