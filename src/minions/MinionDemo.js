import * as THREE from 'three';
import { MINION_FLIGHT } from '../core/config.js';

/**
 * W4 · 单人近景演示：?demo=minion
 * 冻结公转、把 1 号小人放到正面、近距离相机（角色上方向 = 球面法线）。
 * 1/2/3 = 拳/斩/爆 击飞，W = 走动，A = 自动击飞，R = 复位。
 * 仅用于检查骨架/受击，不写五池、不生成碎片。
 */

const CSS = `
.md-panel { position: fixed; left: 16px; top: 56px; z-index: 26; width: 236px; padding: 12px;
  border: 1px solid rgba(255,255,255,.14); border-radius: 10px; background: rgba(7,10,16,.86);
  color: #d9d2c6; font: 11px/1.6 Consolas, "Microsoft YaHei", monospace; backdrop-filter: blur(8px); }
.md-title { color: #e9e3d8; font-size: 12px; letter-spacing: .06em; }
.md-sub { margin-top: 2px; color: #7f8798; font-size: 9.5px; }
.md-row { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
.md-btn { flex: 1; min-width: 58px; padding: 6px 4px; border: 1px solid rgba(255,255,255,.16);
  border-radius: 6px; background: rgba(255,255,255,.05); color: #cfd6e2; font: inherit; cursor: pointer; }
.md-btn:hover { border-color: rgba(255,255,255,.34); color: #fff; }
.md-btn.on { border-color: rgba(120,215,180,.7); color: #bff0db; background: rgba(78,143,124,.18); }
.md-state { margin-top: 8px; color: #8fcbb8; font-size: 10px; white-space: nowrap; }
.md-hits { color: #d8a47b; }
`;

export function maybeStartMinionDemo(game) {
  const params = new URLSearchParams(location.search);
  if (params.get('demo') !== 'minion') return null;

  game.startScreen?.start?.();
  game.orbitPaused = true;
  game.world.rotation.y = 0;

  const count = game.minions.setPopulation(1);
  const hero = game.minions.minions[0];
  if (!hero) return null;

  const GROUND = MINION_FLIGHT.ground;
  const home = { dir: hero.dir.clone().set(0, 0, 1), face: hero.faceDir.clone().set(0, 1, 0) };
  const up = home.dir.clone();

  let walk = false;
  let auto = false;
  let hits = 0;
  let shake = 0;
  let autoTimer = 0;
  const skills = [
    { key: 'punch', label: '拳击', power: 0.85 },
    { key: 'slash', label: '斩击', power: 0.95 },
    { key: 'boom', label: '爆炸', power: 1.0 },
  ];

  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);

  const panel = document.createElement('div');
  panel.className = 'md-panel';
  panel.innerHTML = `
    <div class="md-title">小人近景 · 骨架 / 受击</div>
    <div class="md-sub">?demo=minion · 1/2/3 击飞 · W 走动 · A 自动 · R 复位</div>
    <div class="md-row">
      <button class="md-btn" data-hit="0">1 拳击</button>
      <button class="md-btn" data-hit="1">2 斩击</button>
      <button class="md-btn" data-hit="2">3 爆炸</button>
    </div>
    <div class="md-row">
      <button class="md-btn" data-toggle="walk">W 走动</button>
      <button class="md-btn" data-toggle="auto">A 自动</button>
      <button class="md-btn" data-reset="1">R 复位</button>
    </div>
    <div class="md-row">
      <button class="md-btn" data-flow="1">F 全流程：击飞 → 爬起 → 抓取 → 抱块 → 修补</button>
    </div>
    <div class="md-state"><span class="md-pose">idle</span> · <span class="md-hits">命中 0</span></div>
  `;
  document.body.appendChild(panel);

  const poseEl = panel.querySelector('.md-pose');
  const hitsEl = panel.querySelector('.md-hits');
  const walkBtn = panel.querySelector('[data-toggle="walk"]');
  const autoBtn = panel.querySelector('[data-toggle="auto"]');

  const recenter = () => {
    hero.dir.copy(home.dir);
    hero.targetDir.copy(home.dir);
    hero.faceDir.copy(home.face);
    hero.radius = GROUND;
    hero.state = 'idle';
    hero.pose = 'idle';
    hero.timer = 999;
    hero.pendingDrop = false;
    game.minions.place(hero);
  };
  recenter();

  // 近景专用柔光：只亮演示，不改全局灯光
  const fill = new THREE.PointLight('#fff6e8', 0.22, 4.0, 2);
  game.scene.add(fill);
  const sideLight = new THREE.DirectionalLight('#fff4e6', 0.7);
  game.scene.add(sideLight, sideLight.target);

  const hit = (index = 0) => {
    const s = skills[Math.max(0, Math.min(skills.length - 1, index))];
    hits += 1;
    hitsEl.textContent = `命中 ${hits}`;
    shake = 0.012;
    game.minions.onImpact(hero.dir.clone(), s.power);
    game.hud.setHint(`演示：${s.label} · 击飞/翻滚/弹跳/爬起`);
  };

  const flow = () => {
    game.cast('punch', hero.dir.clone(), 1);
    game.hud.setHint('全流程：击飞 → 爬起 → 飞行抓取 → 抱块 → 修补 → 欢呼');
  };

  const reset = () => {
    walk = false;
    auto = false;
    autoTimer = 0;
    hits = 0;
    hitsEl.textContent = '命中 0';
    walkBtn.classList.remove('on');
    autoBtn.classList.remove('on');
    recenter();
    game.hud.setHint('演示已复位');
  };

  panel.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.hit != null) hit(Number(b.dataset.hit));
    else if (b.dataset.toggle === 'walk') {
      walk = !walk;
      walkBtn.classList.toggle('on', walk);
    } else if (b.dataset.toggle === 'auto') {
      auto = !auto;
      autoBtn.classList.toggle('on', auto);
    } else if (b.dataset.reset) reset();
    else if (b.dataset.flow) flow();
  });

  const onKey = (e) => {
    const k = e.key.toLowerCase();
    if (!['1', '2', '3', 'w', 'a', 'r', 'f'].includes(k)) return;
    // 捕获阶段吞掉，避免 PointerProvider 的 1/2/3 在近景里真的放技能/挖坑
    e.preventDefault();
    e.stopImmediatePropagation();
    if (k === '1') hit(0);
    else if (k === '2') hit(1);
    else if (k === '3') hit(2);
    else if (k === 'w') { walk = !walk; walkBtn.classList.toggle('on', walk); }
    else if (k === 'a') { auto = !auto; autoBtn.classList.toggle('on', auto); }
    else if (k === 'r') reset();
    else if (k === 'f') flow();
  };
  window.addEventListener('keydown', onKey, true);

  const face = home.face.clone();

  game.cameraHook = (dt) => {
    // 角色始终面向 +face；相机在正面 3/4 位，up 对齐球面法线
    if (!walk && hero.state === 'idle' && !hero.air.active) {
      hero.dir.copy(home.dir);
      hero.targetDir.copy(home.dir);
      hero.faceDir.lerp(home.face, 1 - Math.exp(-12 * dt));
    } else if (walk && hero.state !== 'ragdoll' && hero.state !== 'getup' && !hero.air.active) {
      // 沿 face 方向在球面上来回走：目标点以匹配步速的角速度移动，
      // 小人永远"追不上"目标 → 行走动作不会停；走到端点折返时转身面向新的前进方向。
      // （旧版目标点约 9s 才走一圈，小人 1.2s 就追上停住，所以"走一会没动作"）
      const fwd = home.face.clone();
      fwd.addScaledVector(hero.dir, -fwd.dot(hero.dir)).normalize();
      const t = performance.now() * 0.001;
      // 三角波：在 -0.30 ~ +0.30 弧度间往返，角速度 ≈ MINION_SPEED，匹配步速
      const phase = (t * 0.29) % 2;
      const tri = phase < 1 ? phase : 2 - phase; // 0→1→0
      const a = (tri * 2 - 1) * 0.30; // -0.30 → +0.30 → -0.30
      hero.targetDir.copy(home.dir)
        .multiplyScalar(Math.cos(a))
        .addScaledVector(fwd, Math.sin(a))
        .normalize();
    }

    if (auto) {
      autoTimer += dt;
      if (autoTimer > 4.2) {
        autoTimer = 0;
        if (hero.state !== 'ragdoll' && hero.state !== 'getup' && !hero.air.active) hit((hits + 1) % 3);
      }
    }

    const r = hero.radius;
    const center = hero.dir.clone().multiplyScalar(r);
    const camFace = hero.faceDir.clone().addScaledVector(hero.dir, -hero.faceDir.dot(hero.dir)).normalize();
    const camSide = hero.dir.clone().cross(camFace).normalize();
    const cam = center.clone().addScaledVector(camFace, 0.78).addScaledVector(hero.dir, 0.24).addScaledVector(camSide, 0.12);
    if (shake > 0.0002) {
      cam.addScaledVector(camSide, (Math.random() - 0.5) * shake);
      cam.addScaledVector(hero.dir, (Math.random() - 0.5) * shake);
      shake *= Math.exp(-9 * dt);
    }
    fill.position.copy(cam).addScaledVector(hero.dir, 0.12);
    sideLight.position.copy(cam).addScaledVector(camSide, 1.2).addScaledVector(hero.dir, 0.8);
    sideLight.target.position.copy(center);
    sideLight.target.updateMatrixWorld();
    game.camera.position.copy(cam);
    game.camera.up.copy(hero.dir);
    // 视线对准身体中段（脚底往上 0.13 ≈ 身高 0.264 的一半）：
    // 旧版对准脚底 +0.06、相机只退 0.46，42° 竖直视场下画面上沿只到 0.248，
    // 头顶（0.264）被切掉。退到 0.78 并抬到中段后，全身落在画面中间约 43% 高度。
    game.camera.lookAt(center.clone().addScaledVector(hero.dir, 0.13));
  };

  setInterval(() => {
    poseEl.textContent = `${hero.state}/${hero.pose}${hero.air.active ? ' · air' : ''}`;
  }, 150);

  game.hud.setHint('近景演示：1/2/3 击飞 · W 走动 · A 自动 · R 复位');
  console.info('[minion-demo] ready', { minions: count });
  return { hero, hit, reset };
}
