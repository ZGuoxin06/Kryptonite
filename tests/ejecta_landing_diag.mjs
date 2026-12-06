// 诊断：一次 boom 后碎石落地时间分布（判断 4cdd0a1 时代的「环绕优先」调参是否让碎石太久不落地）
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5333;
const server = spawn('node', ['tests/serve_static.mjs', '.', String(PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('serve timeout')), 8000);
  server.stdout.on('data', (d) => String(d).includes('SERVE_OK') && (clearTimeout(t), res()));
});
const edge = await launchEdge();
const page = await edge.newPage('about:blank');
try {
  await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html?bench=1` });
  await delay(4000);
  const burst = await page.evaluate(`(() => {
    const g = window.__game;
    const d = g.camera.position.clone().set(0.22, 0.33, 0.92).normalize();
    g.cast('boom', d, 0.45, true);
    return window.__ejecta.lastBurst ? window.__ejecta.lastBurst.count : -1;
  })()`);
  console.log('chunks =', burst);
  for (let t = 1; t <= 26; t += 1) {
    await delay(1000);
    const d = await page.evaluate('window.__ejecta.debug()');
    console.log(`t=${t}s flying=${d.flying} converted=${d.converted}`);
    if (d.flying === 0) break;
  }
  const holds = await page.evaluate(`(() => {
    const b = window.__ejecta.lastBurst;
    if (!b) return null;
    const hs = b.chunks.map((c) => c.orbitHold).filter((n) => Number.isFinite(n)).sort((x, y) => x - y);
    return { n: hs.length, p10: hs[Math.floor(hs.length*0.1)], p50: hs[Math.floor(hs.length*0.5)], p90: hs[Math.floor(hs.length*0.9)], max: hs[hs.length-1] };
  })()`);
  console.log('orbitHold 分布 =', holds);
} finally {
  await edge.close();
  server.kill();
}
process.exit(0);
