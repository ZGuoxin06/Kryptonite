/**
 * 具象化攻击特效的浏览器冒烟测试：
 * 依次放拳击 / 斩击 / 掌击，截图并检查实体池是否真的在动，同时收集运行时异常。
 * node tests/attack_fx_shot.mjs
 */
import { launchEdge } from './cdp.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir } from 'node:fs/promises';

const BASE = process.env.BASE_URL || 'http://localhost:5173/';
const OUT = 'tests/out';
await mkdir(OUT, { recursive: true });

const browser = await launchEdge();
const page = await browser.newPage('about:blank');
await page.send('Emulation.setDeviceMetricsOverride', {
  width: 1280, height: 800, deviceScaleFactor: 1, mobile: false,
});

const errors = [];
try {
  await page.send('Page.navigate', { url: BASE });
  await delay(3500);

  await page.evaluate(`(async () => {
    const t0 = Date.now();
    while (!window.__game && Date.now() - t0 < 15000) await new Promise(r => setTimeout(r, 200));
    return !!window.__game;
  })()`);

  // 关掉开场涂鸦遮罩，否则截到的都是静态竖屏插画
  await page.evaluate(`(() => { try { window.__game.startScreen.start(); } catch {} return true; })()`);
  await delay(4200);

  const info = await page.evaluate(`(() => {
    const g = window.__game;
    const a = g.fx && g.fx.attack;
    return { hasGame: !!g, hasAttack: !!a, missiles: a ? a.missiles.length : 0, fists: a ? a.fists.length : 0, waves: a ? a.waves.length : 0, palms: a ? a.palms.length : 0 };
  })()`);
  console.log('INIT', JSON.stringify(info));

  await page.screenshot(`${OUT}/attack-idle.png`);

  const skills = [
    ['punch', [140, 320]],
    ['slash', [70, 170]],
    ['boom', [180, 300, 420]],
  ];
  for (const [skill, waits] of skills) {
    await page.evaluate(`(() => {
      const g = window.__game;
      const dir = g.centerAimDir();
      g.cast('${skill}', dir, 0.95, true, { grade: 'SS', force: 0.86, charge: 0.9 });
      return true;
    })()`);
    let prev = 0;
    for (const wait of waits) {
      await delay(wait - prev);
      prev = wait;
      const live = await page.evaluate(`(() => {
        const a = window.__game.fx.attack;
        return {
          missiles: a.missiles.filter(m => m.active).length,
          fists: (a.fists || []).filter(s => s.active).length,
          waves: a.waves.filter(w => w.active).length,
          palms: a.palms.filter(p => p.active).length,
        };
      })()`);
      console.log(skill, wait + 'ms', JSON.stringify(live));
      await page.screenshot(`${OUT}/attack-${skill}-${wait}.png`);
    }
    await delay(2600);
  }

  // 蓄力光环
  await page.evaluate(`(() => {
    const g = window.__game;
    for (let i = 0; i < 40; i += 1) {
      g.previewCharge({ skill: 'slash', progress: i / 39 });
    }
    return true;
  })()`);
  await delay(200);
  const aura = await page.evaluate(`(() => {
    const a = window.__game.fx.attack.aura;
    return { active: a.active, visible: a.group.visible, opacity: a.ringMat.opacity };
  })()`);
  console.log('AURA', JSON.stringify(aura));
  await page.screenshot(`${OUT}/attack-charge.png`);
} finally {
  errors.push(...page.exceptions.map((e) => e.exception && (e.exception.description || e.exception.value)));
  await browser.close();
}

if (errors.length) {
  console.error('RUNTIME ERRORS:\n' + errors.slice(0, 6).join('\n---\n'));
  process.exit(1);
}
console.log('NO RUNTIME ERRORS');
