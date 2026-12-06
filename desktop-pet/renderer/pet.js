import * as THREE from 'three';
import { Planet } from '../../src/world/Planet.js';
import { Fragments } from '../../src/world/Fragments.js';
import { MinionSystem } from '../../src/minions/MinionSystem.js';
import { ClayLedger } from '../../src/core/ClayLedger.js';
import { EventBus } from '../../src/core/EventBus.js';
import { ORBIT_PERIOD, PLANET_RADIUS, SQUEEZE } from '../../src/core/config.js';
import { shearProfile } from '../../src/core/shear.js';
import { SkillSystem } from '../../src/skills/SkillSystem.js';
import { ImpactFx } from '../../src/fx/ImpactFx.js';
import { Ejecta } from '../../src/fx/Ejecta.js';
import { Ecology } from '../../src/ecology/Ecology.js';

const api = window.petAPI || null;
const pet = document.querySelector('#pet');
const canvas = document.querySelector('#stage');
const fallback = document.querySelector('#fallback');
const menu = document.querySelector('#menu');
const flashEl = document.querySelector('#flash');
const bubbleEl = document.querySelector('#bubble');

if (new URLSearchParams(location.search).has('preview')) {
  document.body.classList.add('preview');
}

/* ---------------- 球面信息层：日期 / 时间 / 当地天气 ---------------- */

const siDate = document.querySelector('#si-date');
const siTime = document.querySelector('#si-time');
const siWeather = document.querySelector('#si-weather');

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const pad2 = (n) => String(n).padStart(2, '0');

function updateClock() {
  const d = new Date();
  siTime.textContent = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  siDate.textContent = `${d.getMonth() + 1}月${pad2(d.getDate())}日 ${WEEKDAYS[d.getDay()]}`;
}
updateClock();
setInterval(updateClock, 1000);

// WMO 天气代码 → 中文
const WEATHER_LABELS = {
  0: '晴', 1: '少云', 2: '多云', 3: '阴',
  45: '雾', 48: '雾凇',
  51: '毛毛雨', 53: '毛毛雨', 55: '毛毛雨', 56: '冻雨', 57: '冻雨',
  61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
  80: '阵雨', 81: '阵雨', 82: '强阵雨', 85: '阵雪', 86: '阵雪',
  95: '雷暴', 96: '雷暴', 99: '雷暴',
};

async function refreshWeather() {
  if (!api || typeof api.getWeather !== 'function') return;
  const w = await api.getWeather();
  if (!w || !w.ok) {
    siWeather.textContent = '天气 --';
    return;
  }
  siWeather.textContent = `${WEATHER_LABELS[w.code] || '天气'} ${w.temp}°C`;
}
refreshWeather();
setInterval(refreshWeather, 10 * 60 * 1000);

/* ---------------- 场景：与网页版完全同一套对象 ---------------- */

let renderer = null;
let planet = null;
let world = null;
let camera = null;
let frags = null;
let minions = null;
let ledger = null;
let bus = null;
let skills = null;
let fx = null;
let ejecta = null;
let ecology = null;
let shakeT = 0; // 爆炸镜头抖动剩余时长

/** 连续捏爆计数：10 秒内第 3 次，整颗球炸成碎片 */
let burstCount = 0;
let lastBurstAt = 0;
let shattered = false;
let gathering = false;
let gatherAt = 0;
const craters = [];
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const invWorldQ = new THREE.Quaternion();

/** 镜头距离：比原来的 4.35 稍远一点，让桌面小球再小一点点 */
const CAM_Z = 4.65;

function setupScene() {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
  camera.position.set(0, 0.32, CAM_Z);
  camera.lookAt(0, 0, 0);

  // 与游戏内 addLights 一致的光照
  scene.add(new THREE.AmbientLight(0x2a3a52, 1.4));
  const key = new THREE.DirectionalLight(0xfff1de, 2.8);
  key.position.set(4, 3, 5);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0x7fd0ff, 0.9);
  fill.position.set(-5, -1, -4);
  scene.add(fill);
  const rim = new THREE.PointLight(0xff9a6a, 1.2, 24);
  rim.position.set(0, 2, -6);
  scene.add(rim);

  // 与 Game.js 相同的世界构成：星球 + 碎片 + 小人 + 粘土账本
  planet = new Planet();
  frags = new Fragments();
  minions = new MinionSystem();
  ledger = new ClayLedger();
  bus = new EventBus();

  world = new THREE.Group();
  // 游戏里星球半径是 4.05，桌宠窗口按半径 1 的取景设计，整体等比缩小
  world.scale.setScalar(1 / PLANET_RADIUS);
  world.add(planet.group, frags.group, minions.group);
  // 与网页版一致：小人修复后会长出树木、农田、房屋和河流
  ecology = new Ecology(bus);
  world.add(ecology.group);
  scene.add(world);

  // 与网页版一致的破坏特效：裂纹、焦痕、冲击波、尘雾
  fx = new ImpactFx(world, planet);
  skills = new SkillSystem(world, planet, frags, ledger, bus, craters, fx);
  // 与网页版一致：爆炸碎石走 Ejecta，落地后变成可回收碎片
  ejecta = new Ejecta(world, planet, bus, frags);
  skills.ejecta = ejecta;

  const resize = () => {
    const w = pet.clientWidth || 250;
    const h = pet.clientHeight || 250;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  resize();
  window.addEventListener('resize', resize);

  const clock = new THREE.Clock();
  const tick = () => {
    const dt = Math.min(clock.getDelta(), 0.05);

    // 爆炸时的镜头抖动：桌宠窗口小，轻微抖一下就能看清
    if (shakeT > 0) shakeT = Math.max(0, shakeT - dt);
    const shake = (shakeT / 0.4) * 0.14;
    camera.position.set((Math.random() - 0.5) * shake, 0.32 + (Math.random() - 0.5) * shake, CAM_Z);
    camera.lookAt(0, 0, 0);

    planet.update(dt);
    ejecta.update(dt);
    ecology.update(dt);
    skills.update(dt);
    fx.update(dt);
    // 长按蓄力时暂停公转，球面不会在指针下转走
    if (dt > 0.0005 && !press && !shattered) world.rotation.y += dt * ((Math.PI * 2) / ORBIT_PERIOD);

    // 整球炸开：先散开 3 秒，土块再从四周飞向球面，全部就位后恢复
    if (shattered) {
      const now = performance.now();
      if (!gathering && now >= gatherAt) {
        gathering = true;
        startPetGather();
      }
      if (gathering) {
        updatePetGather(dt);
        const items = frags.items;
        // 所有土块都飞到球面落位后，直接恢复成原来的星球
        if (items.length === 0 || items.every((f) => f.pgSeated)) restoreAll();
      }
    }

    invWorldQ.copy(world.quaternion).invert();
    planet.viewDir.copy(camera.position).applyQuaternion(invWorldQ).normalize();
    if (!shattered) minions.update(dt, frags, planet, craters, ledger, bus, ecology);
    // 炸开与重聚期间由桌面端自己接管土块，不走碎片物理
    if (!shattered) frags.update(dt, planet);

    renderer.render(scene, camera);
    requestAnimationFrame(tick);
  };
  tick();
}

/* ---------------- 与网页相同的操作：左键堆土 / 右键挖走 ---------------- */

function hitDirAt(clientX, clientY) {
  if (!planet || !camera) return null;
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  ndc.set(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObject(planet.mesh, false)[0];
  if (!hit) return null;
  return world.worldToLocal(hit.point.clone()).normalize();
}

/** 左键堆一块土：与 Game.stack 同一套剪切响应（慢压软而深，快击硬而浅） */
function stackAt(clientX, clientY, rate = 0) {
  if (shattered) return false;
  const dir = hitDirAt(clientX, clientY);
  if (!dir) return false;
  if (!ledger.stack(1)) return true; // 土核空了
  const shear = shearProfile(rate);
  planet.deform(dir, shear.angle, shear.depth);
  if (shear.flash > 0) planet.flashAt(dir, shear.flash);
  planet.bounce(0.012);
  return true;
}

/** 右键挖走：与 Game.dig 同一套参数，留下陨坑和一块碎片给小人回收 */
function digAt(clientX, clientY) {
  if (shattered) return true;
  const dir = hitDirAt(clientX, clientY);
  if (!dir) return false;
  if (!ledger.strip(1)) return true;
  planet.deform(dir, 0.07, -0.05);
  planet.bounce(0.02);
  craters.push({ dir, radius: 0.07, depth: 0.05 });
  frags.spawn(dir, 1);
  return true;
}

/* ---------------- 桌宠窗口交互：拖动挪位置，右键空白处开菜单 ---------------- */

let dragging = false; // 已越过死区，正在拖窗口
let pendingDrag = false; // 按下但还没移动够
let downX = 0;
let downY = 0;
let press = null; // 按住不动时的捏压状态
const moveSamples = [];

const CUTE_LINES = ['捏~', '咕噜咕噜', '好软哦', '嘿嘿', '啵！', '再来一下嘛', '弹弹的~', '别戳啦~', '软乎乎'];
let bubbleTimer = 0;

/** 捏一下时冒一句可爱的话 */
function showBubble() {
  if (!bubbleEl) return;
  bubbleEl.textContent = CUTE_LINES[Math.floor(Math.random() * CUTE_LINES.length)];
  bubbleEl.classList.remove('show');
  void bubbleEl.offsetWidth; // 强制重排，让再次点击也能重新弹出
  bubbleEl.classList.add('show');
  window.clearTimeout(bubbleTimer);
  bubbleTimer = window.setTimeout(() => bubbleEl.classList.remove('show'), 1300);
}

/** 最近 120ms 指针位移速度（R/s），与 PointerProvider.shearRate 同一算法 */
function shearRate() {
  const s = moveSamples;
  if (s.length < 2) return 0;
  const now = performance.now();
  while (s.length > 2 && now - s[0].t > 120) s.shift();
  const a = s[0];
  const b = s[s.length - 1];
  if (now - b.t > 120) return 0;
  const dt = (b.t - a.t) / 1000;
  if (dt <= 0.008) return 0;
  const px = Math.hypot(b.x - a.x, b.y - a.y);
  if (px < 0.5) return 0;
  const fov = (camera.fov * Math.PI) / 180;
  const worldPerPx =
    (2 * Math.tan(fov / 2) * camera.position.length()) / Math.max(1, canvas.clientHeight);
  return (px / dt) * worldPerPx;
}

/** 捏压：与 Game.squeeze 同一套下陷与泛白 */
function squeeze(localDir, progress) {
  if (shattered) return;
  planet.deform(localDir, SQUEEZE.angle, -SQUEEZE.depth);
  planet.flashAt(localDir, Math.min(SQUEEZE.flash, 0.1 + progress * SQUEEZE.flash));
  planet.bounce(0.004);
}

/** 捏过头：与 Game.squeezeBurst 一样走 boom 技能（陨坑 + 碎片 + 冲击环） */
function squeezeBurst(localDir) {
  if (shattered) return;
  // 连续捏爆计数：10 秒内第 3 次，整颗球炸成碎片
  const now = performance.now();
  if (now - lastBurstAt > 10000) burstCount = 0;
  lastBurstAt = now;
  burstCount += 1;
  const third = burstCount >= 3;

  skills.cast('boom', localDir, 1, true);
  planet.bounce(0.3);
  // 桌宠窗口小，额外加一层闪光 + 镜头抖动，让爆炸更明显
  shakeT = 0.4;
  flashEl.classList.add('on');
  requestAnimationFrame(() => requestAnimationFrame(() => flashEl.classList.remove('on')));

  if (third) shatterAll();
}

/** 整颗球炸成碎片：藏起星球与小人，碎片四散，5 秒后重聚 */
function shatterAll() {
  burstCount = 0;
  shattered = true;
  gathering = false;
  gatherAt = performance.now() + 2500;
  planet.group.visible = false;
  minions.group.visible = false;

  // 沿球面均匀撒 10 簇碎片，拼出“整颗球炸开”的观感
  for (let i = 0; i < 10; i++) {
    const y = 1 - (i + 0.5) * 0.2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * 2.399963;
    const d = new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r).normalize();
    frags.spawn(d, 6, { power: 1, spread: 0.9 });
  }

  // 土块散到球外一圈并放大，待会儿再一块块飞回来
  for (const f of frags.items) {
    if (f.dead) continue;
    const d = new THREE.Vector3(
      Math.random() * 2 - 1,
      Math.random() * 2 - 1,
      Math.random() * 2 - 1,
    ).normalize();
    f.mesh.position.copy(d).multiplyScalar(PLANET_RADIUS * (1.3 + Math.random() * 0.4));
    f.mesh.scale.multiplyScalar(2.2);
    f.mesh.rotation.set(Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28);
  }

  shakeT = 0.6;
  flashEl.classList.add('on');
  requestAnimationFrame(() => requestAnimationFrame(() => flashEl.classList.remove('on')));
}

/** 碎片重聚：直接恢复成重置后的全新星球 */
function restoreAll() {
  shattered = false;
  gathering = false;
  planet.reset();
  // 属性也回到刚重置星球的状态：陨坑、小人、土量、技能冷却全部清零，
  // 否则炸完一轮土量/陨坑还在，点球会像没反应一样
  craters.length = 0;
  ledger.reset();
  minions.reset();
  skills.clearCooldowns();
  frags.clear();
  if (fx) fx.clear();
  if (ecology) ecology.reset();
  if (ejecta) ejecta.clear();
  planet.group.visible = true;
  minions.group.visible = true;
  planet.bounce(0.3);
}

/** 桌面端重聚：给每块土块分配球面落点，各自独立飞过去拼成球 */
function startPetGather() {
  const list = frags.items.filter((f) => !f.dead);
  const n = Math.max(1, list.length);
  list.forEach((f, i) => {
    const y = 1 - (i + 0.5) * (2 / n);
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * 2.399963; // 黄金角，落点均匀铺满球面
    f.pgSeated = false;
    f.pgT = 0;
    f.pgFrom = f.mesh.position.clone();
    f.pgTo = new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r)
      .normalize()
      .multiplyScalar(PLANET_RADIUS * 0.94);
    f.pgScale = f.mesh.scale.clone();
    f.pgDur = Math.max(
      2.4,
      Math.min(3.6, 2.4 + (f.pgFrom.length() - PLANET_RADIUS) * 0.4 + Math.random() * 0.4),
    );
  });
}

function updatePetGather(dt) {
  for (const f of frags.items) {
    if (f.pgSeated) continue;
    f.pgT += dt;
    const k = Math.min(1, f.pgT / f.pgDur);
    const e = 1 - Math.pow(1 - k, 3);
    f.mesh.position.lerpVectors(f.pgFrom, f.pgTo, e);
    f.mesh.scale.copy(f.pgScale).multiplyScalar(1 + 0.55 * e);
    f.mesh.rotation.x += dt * f.spinX * (1 - e);
    f.mesh.rotation.y += dt * f.spinY * (1 - e);
    if (k >= 1) {
      f.pgSeated = true;
      f.mesh.position.copy(f.pgTo);
    }
  }
}

function stopPress() {
  if (!press) return;
  window.clearInterval(press.timer);
  press = null;
}

pet.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  if (e.target.closest('.menu')) return;
  dragging = false;
  pendingDrag = true;
  downX = e.screenX;
  downY = e.screenY;
  pet.classList.add('holding');
  try { pet.setPointerCapture(e.pointerId); } catch {}

  const dir = hitDirAt(e.clientX, e.clientY);
  if (!dir || shattered) return;

  // 按下立刻堆一块（网页同样在 pointerdown 时堆），随后进入捏压蓄力
  stackAt(e.clientX, e.clientY, shearRate());
  press = { x: e.clientX, y: e.clientY, dir, start: performance.now(), timer: 0 };
  press.timer = window.setInterval(() => {
    if (!press) return;
    const elapsed = performance.now() - press.start;
    if (elapsed < SQUEEZE.holdMs) return;
    const span = Math.max(1, SQUEEZE.limitMs - SQUEEZE.holdMs);
    const progress = Math.min(1, (elapsed - SQUEEZE.holdMs) / span);
    squeeze(press.dir, progress);
    if (progress >= 1) {
      squeezeBurst(press.dir);
      stopPress();
    }
  }, SQUEEZE.tickMs);
});

pet.addEventListener('pointermove', (e) => {
  const now = performance.now();
  moveSamples.push({ t: now, x: e.clientX, y: e.clientY });
  while (moveSamples.length > 2 && now - moveSamples[0].t > 120) moveSamples.shift();

  // 蓄力期间不拖窗口；手抖超出阈值才取消蓄力
  if (press) {
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) <= SQUEEZE.moveTolerance) return;
    stopPress();
  }

  // 移动超过死区才开始拖窗口，避免长按时窗口跟着轻微抖动整体移动
  if (pendingDrag && Math.hypot(e.screenX - downX, e.screenY - downY) > 6) {
    pendingDrag = false;
    dragging = true;
    if (api) api.dragStart(downX, downY);
  }
  if (dragging && api) api.dragMove();
});

function endDrag(e) {
  if (!pendingDrag && !dragging) return;
  // 快速点一下就松开 = 捏一下，冒一句可爱的话（蓄力爆炸 / 拖动不触发）
  const quick = !!press && performance.now() - press.start < SQUEEZE.holdMs;
  pendingDrag = false;
  dragging = false;
  pet.classList.remove('holding');
  stopPress();
  try { pet.releasePointerCapture(e.pointerId); } catch {}
  if (api) api.dragEnd();
  if (quick) showBubble();
}

pet.addEventListener('pointerup', endDrag);
pet.addEventListener('pointercancel', (e) => {
  // 窗口跟随光标移动时可能丢失指针捕获，不要因此中断拖动；
  // 鼠标松开由主进程的 WM_LBUTTONUP 兜底。
  if (dragging) return;
  endDrag(e);
});

pet.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (e.target.closest('.menu')) return;
  // 右键点在球上 = 挖走；点在球外 = 打开桌宠菜单
  if (!digAt(e.clientX, e.clientY)) menu.classList.add('show');
});

menu.addEventListener('pointerdown', (e) => e.stopPropagation());

menu.addEventListener('click', (e) => {
  const action = e.target.closest('button')?.dataset.action;
  if (action === 'reset') {
    stopPress();
    shattered = false;
    gathering = false;
    burstCount = 0;
    if (planet) planet.reset();
    if (minions) minions.reset();
    if (frags) frags.clear();
    if (ledger) ledger.reset();
    if (fx) fx.clear();
    if (ecology) ecology.reset();
    if (ejecta) ejecta.clear();
    if (planet) planet.group.visible = true;
    if (minions) minions.group.visible = true;
    craters.length = 0;
  } else if (action === 'top') {
    if (api) api.toggleTop();
  } else if (action === 'game') {
    if (api) api.openGame();
  } else if (action === 'quit') {
    if (api) api.quit();
  }
  menu.classList.remove('show');
});

document.addEventListener('pointerdown', (e) => {
  if (!menu.contains(e.target)) menu.classList.remove('show');
});

try {
  setupScene();
} catch (err) {
  console.error('[pet] WebGL 初始化失败', err);
  fallback.classList.add('show');
}
