/**
 * 视觉尺寸联动验证：特效随笔刷/破坏强度变化 + 爆炸显示与实际一致。
 *
 * 覆盖：
 *   1) 笔刷小/大 → 拳头、手掌、激光、剑气的武器本体尺寸单调变化
 *   2) 爆炸默认点状笔刷 vs 手动调大 → 手掌/冲击视觉尺寸变化
 *   3) HUD 圆点：选爆炸（点状 0.001）比选拳击（0.09）显示更小
 *   4) 力感评级 SSS 比 C 的武器更大
 *   5) 无运行时异常
 *
 * 末尾 process.exit 强制退出，避免 headless 句柄挂起。
 */
import { launchEdge } from './cdp.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const browser = await launchEdge();
const page = await browser.newPage('http://localhost:5173/');
let pass = 0;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name} ${extra}`); }
  else { fail += 1; console.log(`FAIL ${name} ${extra}`); }
};

await delay(700);
await page.evaluate(`(async()=>{const t0=Date.now();while(!window.__game&&Date.now()-t0<30000)await new Promise(r=>setTimeout(r,250));return !!window.__game;})()`);
await page.evaluate(`(()=>{window.__game.startScreen.start();return true})()`);
await delay(2000);

const boot = await page.evaluate(`(()=>({hasFx:!!window.__game.fx?.attack, skills:!!window.__game.skills, hud:!!window.__game.hud}))()`);
check('游戏与特效层就绪', boot.hasFx && boot.skills && boot.hud, JSON.stringify(boot));

/** 放一招，等飞行早期读武器本体 size（不读到命中后的余韵） */
const measure = async (skill, brush, grade = 'C', force = 0.1) => page.evaluate(`(async()=>{
  const g = window.__game;
  if (${brush} != null) g.setBrush(${brush});
  const dir = g.centerAimDir() || new (g.camera.position.constructor)(0,0,1);
  g.fx.attack.clear();
  g.cast('${skill}', dir, 1, true, { grade:'${grade}', force:${force}, gesture:false });
  await new Promise(r=>setTimeout(r,30));
  const a = g.fx.attack;
  let size = 0;
  if ('${skill}'==='punch') size = a.fists.find(x=>x.active)?.size || 0;
  else if ('${skill}'==='boom') size = a.palms.find(x=>x.active)?.size || 0;
  else if ('${skill}'==='laser') size = a.lasers.find(x=>x.active)?.width || 0;
  else if ('${skill}'==='slash') size = a.waves.find(x=>x.active)?.size || 0;
  a.clear();
  await new Promise(r=>setTimeout(r,1100)); // 让 pending 兜底结算，避免测试串味
  return { size };
})()`);

// —— 1) 拳头：小笔刷 vs 大笔刷 ——
const fistSmall = await measure('punch', 0.01);
const fistBig = await measure('punch', 0.25);
check('拳头随笔刷放大', fistBig.size > fistSmall.size * 1.3,
  `小=${fistSmall.size.toFixed(3)} 大=${fistBig.size.toFixed(3)}`);

// —— 1b) 激光：小笔刷 vs 大笔刷 ——
const laserSmall = await measure('laser', 0.012);
const laserBig = await measure('laser', 0.2);
check('激光随笔刷变粗', laserBig.size > laserSmall.size * 1.3,
  `小=${laserSmall.size.toFixed(4)} 大=${laserBig.size.toFixed(4)}`);

// —— 1c) 剑气：小笔刷 vs 大笔刷 ——
const slashSmall = await measure('slash', 0.04);
const slashBig = await measure('slash', 0.24);
check('剑气随笔刷放大', slashBig.size > slashSmall.size * 1.3,
  `小=${slashSmall.size.toFixed(3)} 大=${slashBig.size.toFixed(3)}`);

// —— 2) 爆炸：默认点状笔刷 vs 手动调大 ——
// 必须 reload 复位 userSet=false，否则前面的 setBrush 会让它跟随全局 0.24，
// 测不到真正的 0.001 点状默认（旧版这里漏测了）。
await page.send('Page.reload', { ignoreCache: true });
await delay(900);
await page.evaluate(`(async()=>{const t0=Date.now();while(!window.__game?.fx&&Date.now()-t0<30000)await new Promise(r=>setTimeout(r,250));window.__game.startScreen.start();return true;})()`);
const palmDefault = await measure('boom', null);
check('点状默认下巴掌仍是看得见的实体（不缩成针尖）', palmDefault.size >= 0.5,
  `size=${palmDefault.size.toFixed(3)}`);
const palmBig = await measure('boom', 0.22);
check('爆炸手掌随笔刷放大', palmBig.size > palmDefault.size * 1.25,
  `默认=${palmDefault.size.toFixed(3)} 大=${palmBig.size.toFixed(3)}`);

// —— 3) 力感评级：SSS 比 C 拳头更大（同笔刷）——
const fistC = await measure('punch', 0.09, 'C', 0.05);
const fistSSS = await measure('punch', 0.09, 'SSS', 0.98);
check('拳头随力感评级放大', fistSSS.size > fistC.size * 1.1,
  `C=${fistC.size.toFixed(3)} SSS=${fistSSS.size.toFixed(3)}`);

// —— 4) HUD 圆点：爆炸（点状）比拳击小 ——
// 前面的测量调过笔刷(userSet=true)，此时爆炸也跟随滑块，圆点本就该相同。
// 必须回到“没碰过滑块”的初始态才能验证专属笔刷差异：重载页面。
await page.send('Page.reload', { ignoreCache: true });
await delay(900);
await page.evaluate(`(async()=>{const t0=Date.now();while(!window.__game?.hud&&Date.now()-t0<30000)await new Promise(r=>setTimeout(r,250));return true;})()`);
const dots = await page.evaluate(`(()=>{
  const g = window.__game;
  g.hud.activateSkill('punch');
  const punchPx = parseFloat(g.hud.brushDot.style.width);
  g.hud.activateSkill('boom');
  const boomPx = parseFloat(g.hud.brushDot.style.width);
  const label = g.hud.brushVal.textContent;
  g.hud.activateSkill('punch');
  return { punchPx, boomPx, label };
})()`);
check('HUD爆炸圆点小于拳击(未调笔刷)', dots.boomPx < dots.punchPx,
  `拳=${dots.punchPx}px 爆=${dots.boomPx}px 读数=${dots.label}`);

const exceptions = page.exceptions.length;
check('无运行时异常', exceptions === 0, `exceptions=${exceptions}`);

console.log(`\n${pass}/${pass + fail} PASS`);
await browser.close();
process.exit(fail === 0 ? 0 : 1);
