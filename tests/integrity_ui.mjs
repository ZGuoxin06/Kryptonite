// 星球完整度面板：DOM 状态断言 + 三档截图 + 真挖坑联动
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { launchEdge } from './cdp.mjs';

const PORT = 5423;
const fails = [];
const ok = (name, cond, extra = '') => {
  if (!cond) fails.push(`${name} ${extra}`);
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`);
};

const server = spawn('node', ['tests/serve_static.mjs', '.', String(PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res) => server.stdout.on('data', (d) => String(d).includes('SERVE_OK') && res()));
const edge = await launchEdge();
const page = await edge.newPage('about:blank');

const read = () =>
  page.evaluate(`(() => {
    const p = document.querySelector('#integrity-panel');
    const bar = document.querySelector('#integrity-bar');
    return {
      state: p.dataset.state,
      val: document.querySelector('#integrity-val').textContent,
      label: document.querySelector('#integrity-state').textContent,
      warnOn: document.querySelector('#integrity-warn').classList.contains('on'),
      warnText: document.querySelector('#integrity-warn').textContent.trim(),
      offset: Number(bar.style.strokeDashoffset || 0),
      color: getComputedStyle(document.querySelector('#integrity-val')).color,
      stats: ['tree', 'house', 'farm', 'animal'].map((k) => document.querySelector('#stat-' + k).textContent),
      box: (() => { const r = p.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y) }; })(),
    };
  })()`);

async function clipShot(path) {
  const box = (await read()).box;
  const pad = 10;
  const shot = await page.send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: box.x - pad, y: box.y - pad, width: box.w + pad * 2, height: box.h + pad * 2, scale: 3 },
  });
  await writeFile(path, Buffer.from(shot.data, 'base64'));
}

const C = 2 * Math.PI * 30;

/** 颜色有 0.4s 过渡且无头浏览器首帧起步慢：轮询等它落定，避免偶发读到上一档颜色 */
async function settleColor(expected, tries = 16) {
  let color = '';
  for (let i = 0; i < tries; i++) {
    color = await page.evaluate(
      `getComputedStyle(document.querySelector('#integrity-val')).color`,
    );
    if (color === expected) break;
    await delay(180);
  }
  return color;
}

try {
  await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  await delay(6000);
  // 开始页阶段面板应该是隐藏的（无头下首帧过渡起步较慢，轮询等它落定）
  let beforeStart = '1';
  for (let i = 0; i < 12 && beforeStart !== '0'; i++) {
    beforeStart = await page.evaluate(`getComputedStyle(document.querySelector('#integrity-panel')).opacity`);
    if (beforeStart !== '0') await delay(250);
  }
  ok('开始页隐藏面板', beforeStart === '0', `opacity=${beforeStart}`);

  await page.evaluate(`document.querySelector('#btn-start').click()`);
  await delay(600);
  await page.evaluate(`window.__game.hud.setPlanetStats({ trees: 18, houses: 3, farms: 2, animals: 9 })`);

  // ---- 100% 原始 ----
  await page.evaluate(`window.__game.hud.setIntegrity(1)`);
  await delay(800);
  let s = await read();
  console.log('pristine', JSON.stringify(s));
  ok('100% 状态=pristine', s.state === 'pristine', s.state);
  ok('100% 数字', s.val === '100', s.val);
  ok('100% 标签=原始', s.label === '原始', s.label);
  ok('100% 无警告', s.warnOn === false);
  ok('100% 环满', Math.abs(s.offset) < 0.5, String(s.offset));
  ok('100% 生态计数', s.stats.join(',') === '18,3,2,9', s.stats.join(','));
  await clipShot('tests/out/integrity-100.png');

  // ---- 68% 磨损：树停止生长 ----
  await page.evaluate(`window.__game.hud.setIntegrity(0.68)`);
  await delay(1200);
  const worn = await read();
  worn.color = await settleColor('rgb(216, 171, 95)');
  console.log('worn', JSON.stringify(worn));
  ok('68% 状态=worn', worn.state === 'worn', worn.state);
  ok('68% 标签=磨损', worn.label === '磨损', worn.label);
  ok('68% 警告出现', worn.warnOn === true);
  ok('68% 警告文案', worn.warnText.includes('生态已停摆'), worn.warnText);
  ok('68% 环缺口 32%', Math.abs(worn.offset - C * 0.32) < 1.5, worn.offset.toFixed(2));
  ok('68% 琥珀色', worn.color === 'rgb(216, 171, 95)', worn.color);
  ok('68% 宽度不跳', Math.abs(worn.box.w - s.box.w) <= 1, `${s.box.w}→${worn.box.w}`);
  await clipShot('tests/out/integrity-68.png');

  // ---- 22% 崩坏 ----
  await page.evaluate(`window.__game.hud.setIntegrity(0.22)`);
  await delay(1200);
  const broken = await read();
  broken.color = await settleColor('rgb(200, 86, 63)');
  console.log('broken', JSON.stringify(broken));
  ok('22% 状态=broken', broken.state === 'broken', broken.state);
  ok('22% 标签=崩坏', broken.label === '崩坏', broken.label);
  ok('22% 红色', broken.color === 'rgb(200, 86, 63)', broken.color);
  await clipShot('tests/out/integrity-22.png');

  // ---- 真挖坑：面板跟着掉，不用等 5 秒生态节拍 ----
  await page.evaluate(`(() => {
    const g = window.__game;
    g.planet.reset();
    g.ecology.integrity = 1;
    g.ecology.baseHeights = g.ecology.snapshotBase();
    g.hud.setIntegrity(1);
    const V = g.camera.position.constructor;
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      const dir = new V(Math.cos(a) * 0.8, 0.5, Math.sin(a) * 0.8).normalize();
      g.ledger.credit?.(200);
      g.ledger.surface = 1e6;
      g.dig(dir);
    }
  })()`);
  await delay(1500);
  const dug = await page.evaluate(`(() => ({
    val: Number(document.querySelector('#integrity-val').textContent),
    ecology: Math.round(window.__game.ecology.integrity * 100),
  }))()`);
  console.log('afterDig', JSON.stringify(dug));
  ok('挖坑后掉落', dug.val < 98, `ui=${dug.val}`);
  ok('UI 与生态一致', Math.abs(dug.val - dug.ecology) <= 2, `${dug.val}/${dug.ecology}`);

  ok('无运行时异常', page.exceptions.length === 0, JSON.stringify(page.exceptions.map((e) => (e.exception?.description || e.text || '').slice(0, 120))));
} finally {
  await edge.close();
  server.kill();
}
console.log(fails.length ? `FAILED ${fails.length}` : 'ALL PASS');
process.exit(fails.length ? 1 : 0);
