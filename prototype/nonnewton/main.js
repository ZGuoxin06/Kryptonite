import * as THREE from 'three';
import { Planet } from '../../src/world/Planet.js';
import { PLANET_RADIUS, SHEAR } from '../../src/core/config.js';

/* 非牛顿流体球
 * 同一颗球，按「作用速度」给出完全不同的响应：
 *   极慢（< 0.15 R/s）→ 软：深而宽、按得越久越深，松手后缓慢自流平
 *   中速（0.15–0.5）  → 粘弹：中等凹陷，边缘隆起
 *   快速（> 0.5）     → 硬：浅而窄，瞬间泛白结壳，0.55s 褪去
 * 深度/半径直接读 config.SHEAR（与方案书 2.2 同一套参数）
 */

const canvas = document.getElementById('c');
const el = {
  rate: document.getElementById('rate'),
  depth: document.getElementById('depth'),
  refill: document.getElementById('refill'),
  stateName: document.getElementById('stateName'),
  state: document.getElementById('state'),
};
const qs = new URLSearchParams(location.search);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.92;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#0b1016');

const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.05, 100);
const cam = { theta: 0.62, phi: 1.2, dist: 4.6 };

function applyCamera() {
  camera.position.set(
    cam.dist * Math.sin(cam.phi) * Math.sin(cam.theta),
    cam.dist * Math.cos(cam.phi),
    cam.dist * Math.sin(cam.phi) * Math.cos(cam.theta),
  );
  camera.lookAt(0, 0, 0);
}

addLights(scene);

const planet = new Planet();
planet.heights.fill(0); // 流体球是光滑的，去掉 Planet 自带的粘土起伏
planet.baseHeights.fill(0);
planet.baseHeights.fill(0);
planet.rebuildAll();
scene.add(planet.group);
applySiliconeLook(planet);

/* ---------- 外观：硅胶软态 ---------- */

function applySiliconeLook(planet) {
  planet.mesh.material = new THREE.MeshPhysicalMaterial({
    color: '#c8d8e4',
    roughness: 0.3,
    metalness: 0,
    clearcoat: 0.9,
    clearcoatRoughness: 0.12,
    sheen: 0.5,
    sheenColor: new THREE.Color('#bfe9ff'),
  });

  for (const child of planet.group.children) {
    if (child !== planet.mesh) child.visible = false; // 关掉 Planet 自带的暖色壳
  }

  const rim = new THREE.Mesh(
    new THREE.SphereGeometry(PLANET_RADIUS * 1.004, 96, 64),
    new THREE.ShaderMaterial({
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      uniforms: {
        uColor: { value: new THREE.Color('#7fd0ff') },
        uPower: { value: 2.6 },
        uStrength: { value: 0.22 },
      },
      vertexShader: `varying vec3 vN; varying vec3 vV;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vN = normalize(normalMatrix * normal);
          vV = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `uniform vec3 uColor; uniform float uPower; uniform float uStrength;
        varying vec3 vN; varying vec3 vV;
        void main() {
          float f = pow(1.0 - max(dot(normalize(vN), normalize(vV)), 0.0), uPower);
          gl_FragColor = vec4(uColor * f * uStrength, f);
        }`,
    }),
  );
  rim.renderOrder = 2;
  planet.group.add(rim);
}

/* ---------- 形变账本：谁在回弹 ---------- */

const dents = [];
const REFILL_RATE = 0.018; // R/s，慢压 0.08R 约 4.4s 流平（方案书 3–6s）

function applyDent(dir, angle, depth) {
  planet.deform(dir, angle, -depth);
  dents.push({ dir: dir.clone(), angle, remaining: depth, total: depth });
  if (dents.length > 14) dents.shift();
  lastHit = { dir: dir.clone(), depth, at: performance.now() };
}

// 回填必须"粗粒度、低频"：每帧 deform 会让 chunk 一直处于脏状态，
// Worker 算完的结果又被当作过期丢弃，几何永远不更新。
let refillClock = 0;
const REFILL_TICK = 0.25; // s

function refillDents(dt) {
  refillClock += dt;
  if (refillClock < REFILL_TICK) return;
  const step0 = REFILL_RATE * refillClock;
  refillClock = 0;
  for (let i = dents.length - 1; i >= 0; i--) {
    const d = dents[i];
    if (d.remaining <= 0) {
      dents.splice(i, 1);
      continue;
    }
    const step = Math.min(d.remaining, step0);
    planet.deform(d.dir, d.angle, step);
    d.remaining -= step;
  }
}

let lastHit = null;

/* ---------- 交互：速度 → 剪切响应 ---------- */

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let press = null;
let lastRate = 0;

function pick(ev) {
  ndc.x = (ev.clientX / window.innerWidth) * 2 - 1;
  ndc.y = -(ev.clientY / window.innerHeight) * 2 + 1;
  raycaster.setFromCamera(ndc, camera);
  const hits = raycaster.intersectObject(planet.mesh, false);
  if (!hits.length) return null;
  return hits[0].point.clone().normalize();
}

function worldPerPixel() {
  const h = 2 * cam.dist * Math.tan((camera.fov * Math.PI) / 360);
  return h / window.innerHeight;
}

/** 作用速度 → 深度 / 半径 / 是否泛白 */
function response(rate) {
  const t = THREE.MathUtils.clamp((rate - SHEAR.low) / (SHEAR.high - SHEAR.low), 0, 1);
  // 慢端用慢压参数，快端用快击参数，中间平滑过渡
  const depth = THREE.MathUtils.lerp(SHEAR.slowDepth, SHEAR.fastDepth, t);
  const angle = THREE.MathUtils.lerp(SHEAR.slowAngle, SHEAR.fastAngle, t);
  return { t, depth, angle };
}

function hit(dir, rate, opts = {}) {
  const { t, depth, angle } = response(rate);
  applyDent(dir, angle, depth);

  // 软端：四周挤出隆起（像按下果冻）
  if (t < 0.5) {
    const axis = new THREE.Vector3(0, 1, 0).cross(dir);
    if (axis.lengthSq() < 1e-6) axis.set(1, 0, 0);
    axis.normalize();
    const q = new THREE.Quaternion();
    for (let k = 0; k < 10; k++) {
      q.setFromAxisAngle(axis, angle * 1.9);
      const p = dir.clone().applyQuaternion(q).applyAxisAngle(dir, (k / 10) * Math.PI * 2);
      planet.deform(p, angle * 0.5, depth * (0.12 + 0.1 * (1 - t)));
    }
  }

  // 硬端：瞬间泛白（Planet 自带 flash，float 衰减到 0）
  if (t >= SHEAR.flashThreshold) {
    planet.flashAt(dir, SHEAR.flashStrength);
    // 演示页把泛白片放大一点，让"结壳"读得出来（游戏中由 Planet 自己的尺寸决定）
    if (planet.flash && planet.flash.mesh) planet.flash.mesh.scale.multiplyScalar(2.4);
  }

  planet.bounce(t < 0.5 ? 0.035 : 0.012);
  lastRate = rate;
  if (!opts.silent) updatePanel(rate, t, depth);
}

function updatePanel(rate, t, depth) {
  el.rate.textContent = rate.toFixed(2);
  const measured = measureDepth(lastHit ? lastHit.dir : null);
  el.depth.textContent = measured.toFixed(3);
  const label = t < 0.25 ? '流体（软）' : t < 0.7 ? '粘弹' : '增稠（硬）';
  el.stateName.textContent = label;
  el.state.className = 'state ' + (t < 0.25 ? 'fluid' : t < 0.7 ? 'visco' : 'hard');
  el.refill.textContent = dents.length ? `${dents.length} 处回填中` : '已流平';
  window.__stats = { rate, t, depth, measured };
}

/** 取最近顶点的凹陷深度（相对基底） */
function measureDepth(dir) {
  if (!dir) return 0;
  let best = -2;
  let idx = 0;
  for (let i = 0; i < planet.count; i++) {
    const dot = dir.x * planet.dirs[i * 3] + dir.y * planet.dirs[i * 3 + 1] + dir.z * planet.dirs[i * 3 + 2];
    if (dot > best) {
      best = dot;
      idx = i;
    }
  }
  return Math.max(0, planet.baseHeights[idx] - planet.heights[idx]);
}

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('pointerdown', (ev) => {
  const dir = pick(ev);
  if (!dir) {
    press = { orbit: true, x: ev.clientX, y: ev.clientY };
    return;
  }
  press = { dir, t0: performance.now(), lastT: performance.now(), travel: 0, lastDir: dir.clone(), acc: 0, x: ev.clientX, y: ev.clientY };
});

canvas.addEventListener('pointermove', (ev) => {
  if (!press) return;
  if (press.orbit) {
    const dx = ev.clientX - press.x;
    const dy = ev.clientY - press.y;
    cam.theta -= dx * 0.006;
    cam.phi = THREE.MathUtils.clamp(cam.phi - dy * 0.006, 0.35, 2.6);
    press.x = ev.clientX;
    press.y = ev.clientY;
    applyCamera();
    return;
  }
  const now = performance.now();
  const dt = Math.max((now - press.lastT) / 1000, 1e-3);
  const dir = pick(ev) || press.lastDir;
  const ang = press.lastDir.angleTo(dir); // 弧度 ≈ R（球面位移）
  press.travel += ang;
  press.acc += ang / dt; // 瞬时速率累计（R/s）
  press.lastDir.copy(dir);
  press.lastT = now;
});

canvas.addEventListener('pointerup', () => {
  if (!press) return;
  if (press.orbit) {
    press = null;
    return;
  }
  const now = performance.now();
  const elapsed = Math.max((now - press.t0) / 1000, 0.001);
  const dist = press.travel;
  const samples = Math.max(1, Math.round(elapsed / 0.016));
  let rate = dist / elapsed;
  // 极短的点击：用像素位移估一个等效速度，避免 dt 太小把速率算爆
  if (dist < 1e-4) rate = 0.02;
  else rate = Math.max(rate, (press.acc / samples) * 0.5);

  hit(press.dir, rate);
  press = null;
});

canvas.addEventListener(
  'wheel',
  (ev) => {
    ev.preventDefault();
    cam.dist = THREE.MathUtils.clamp(cam.dist * Math.exp(ev.deltaY * 0.0012), 1.9, 6);
    applyCamera();
  },
  { passive: false },
);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

/* ---------- 循环 ---------- */

const clock = new THREE.Clock();
applyCamera();

function tick() {
  requestAnimationFrame(tick);
  const dt = Math.min(clock.getDelta(), 0.05);

  // 按住不动 = 极慢剪切，越按越深（封顶到慢压峰值）
  if (press && !press.orbit) {
    const now = performance.now();
    if (now - press.lastT > 90 && press.travel < 0.01) {
      const cur = measureDepth(press.dir);
      if (cur < SHEAR.slowDepth) {
        const step = Math.min(SHEAR.slowDepth - cur, 0.35 * dt);
        planet.deform(press.dir, SHEAR.slowAngle, -step);
        dents.push({ dir: press.dir.clone(), angle: SHEAR.slowAngle, remaining: step, total: SHEAR.slowDepth });
        lastHit = { dir: press.dir.clone(), depth: cur + step, at: now };
        updatePanel(0.05, 0, cur + step);
      }
    }
  }

  refillDents(dt);
  planet.update(dt);
  renderer.render(scene, camera);
}

function addLights(scene) {
  scene.add(new THREE.AmbientLight(0x8fa8bd, 0.85));

  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(4.6, 1.1, 1.4);
  scene.add(key);

  const fill = new THREE.DirectionalLight(0x86b6d8, 0.9);
  fill.position.set(-4, -1.2, -3);
  scene.add(fill);

  const rim = new THREE.PointLight(0x9fd8ff, 1.8, 22);
  rim.position.set(-3.6, 2.2, -2.4);
  scene.add(rim);
}

// 自检：?auto=slow|mid|fast 直接施加指定剪切速率
if (qs.has('auto')) {
  const mode = qs.get('auto');
  const dir = new THREE.Vector3(0.35, 0.28, 0.9).normalize();
  const rateMap = { slow: 0.05, mid: 0.32, fast: 1.4 };
  setTimeout(() => hit(dir, rateMap[mode] ?? 0.05, { silent: false }), 400);
}

const _upd = planet.update.bind(planet);
planet.update = (dt) => {
  window.__ticks = (window.__ticks || 0) + 1;
  _upd(dt);
};
window.__dbg = { planet, scene, camera, dents };
window.__hit = (rate) => hit(new THREE.Vector3(0.35, 0.28, 0.9).normalize(), rate);
window.__depth = () => measureDepth(lastHit ? lastHit.dir : null);

tick();
