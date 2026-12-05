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




let droops = [];
let liquidMat = null;
const drops = [];
let dripTimer = 1.6;
let dripTurn = 0;

const canvas = document.getElementById('c');
const el = {
  rate: document.getElementById('rate'),
  depth: document.getElementById('depth'),
  refill: document.getElementById('refill'),
  stateName: document.getElementById('stateName'),
  state: document.getElementById('state'),
};
const qs = new URLSearchParams(location.search);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.92;

const scene = new THREE.Scene();
scene.background = null;

const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.05, 100);
const cam = { theta: 0.82, phi: 1.13, dist: 5.2 };

function applyCamera() {
  camera.position.set(
    cam.dist * Math.sin(cam.phi) * Math.sin(cam.theta),
    cam.dist * Math.cos(cam.phi),
    cam.dist * Math.sin(cam.phi) * Math.cos(cam.theta),
  );
  camera.lookAt(0.06, 0.04, 0);
}

addLights(scene);

// 细尘埃：让空景不那么"空"
const dustGeo = new THREE.BufferGeometry();
{
  const n = 260;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const r = 2.4 + Math.random() * 3.4;
    const th = Math.random() * Math.PI * 2;
    const ph = Math.acos(2 * Math.random() - 1);
    arr[i * 3] = r * Math.sin(ph) * Math.cos(th);
    arr[i * 3 + 1] = r * Math.cos(ph);
    arr[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
  }
  dustGeo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
}
const dust = new THREE.Points(
  dustGeo,
  new THREE.PointsMaterial({ color: '#9fd2ee', size: 0.012, transparent: true, opacity: 0.55, depthWrite: false }),
);
scene.add(dust);

// 细尘埃：让空景不那么"空"

const planet = new Planet();
planet.heights.fill(0); // 流体球是光滑的，去掉 Planet 自带的粘土起伏
planet.baseHeights.fill(0);
planet.baseHeights.fill(0);
planet.rebuildAll();
scene.add(planet.group);
applySiliconeLook(planet);

/* ---------- 外观：硅胶软态 ---------- */

const uTime = { value: 0 };

function applySiliconeLook(planet) {
  const mat = new THREE.MeshPhysicalMaterial({
    color: '#a9c6d8',
    roughness: 0.26,
    metalness: 0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
    sheen: 0.7,
    sheenColor: new THREE.Color('#bfe9ff'),
    sheenRoughness: 0.5,
  });

  // 流动感：顶点着色器做低频蠕动 + 重力下垂，不碰高度场（避免 chunk 反复重建）
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uTime;
    shader.vertexShader = 'uniform float uTime;\nvarying float vMix;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
       vec3 nrm = normalize(position);
       float w1 = sin(nrm.x * 3.1 + uTime * 0.55) * sin(nrm.y * 2.7 - uTime * 0.42) * sin(nrm.z * 3.4 + uTime * 0.31);
       float w2 = sin(nrm.y * 6.2 + uTime * 1.15) * sin(nrm.x * 5.1 - uTime * 0.8);
       transformed += nrm * (w1 * 0.042 + w2 * 0.011);
       transformed.y -= smoothstep(0.35, -1.0, nrm.y) * 0.055;
       transformed.y *= 0.975;
       vMix = 0.5 + 0.5 * nrm.y;`,
    );
    shader.fragmentShader = 'varying float vMix;\n' + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
       vec3 deep = vec3(0.30, 0.50, 0.64);
       vec3 top = vec3(0.86, 0.94, 1.0);
       diffuseColor.rgb *= mix(deep, top, vMix);`,
    );
  };
  mat.customProgramCacheKey = () => 'nonnewton-fluid';
  liquidMat = mat;
  planet.mesh.material = mat;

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

  // 下缘 2–3 处滴挂：软球的重量感
  droops = [];
  const at = [
    { dir: new THREE.Vector3(0.3, -0.94, 0.1).normalize(), r: 0.12525 },
    { dir: new THREE.Vector3(-0.36, -0.9, 0.24).normalize(), r: 0.1 },
    { dir: new THREE.Vector3(0.05, -0.93, -0.34).normalize(), r: 0.088 },
  ];
  for (const a of at) {
    const blob = new THREE.Mesh(new THREE.SphereGeometry(a.r, 24, 18), mat);
    blob.position.copy(a.dir).multiplyScalar(PLANET_RADIUS * 0.9);
    blob.scale.set(1, 1.9, 1);
    blob.rotation.copy(new THREE.Euler(a.dir.z, a.dir.x, 0));
    planet.group.add(blob);
    droops.push({ blob, base: a.dir.clone(), phase: Math.random() * 6.28, r: a.r, extraSy: 0 });
  }

}

/* ---------- 滴落 → 回吸 ---------- */

const DROP_GAP = [2.6, 4.8];

function startDrip(forceIndex) {
  if (!droops.length || !liquidMat || drops.length >= 2) return;
  const idx = forceIndex == null ? dripTurn++ % droops.length : forceIndex;
  const d = droops[idx];
  const tip = d.base.clone().multiplyScalar(PLANET_RADIUS * 0.9 + (d.r || 0.08) * 0.8);
  const r = (d.r || 0.08) * 0.52;

  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), liquidMat);
  mesh.scale.setScalar(r * 0.6);
  mesh.position.copy(tip);
  planet.group.add(mesh);

  const thread = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 1, 10, 1, true), liquidMat);
  thread.visible = false;
  planet.group.add(thread);

  drops.push({ mesh, thread, d, tip, r, t: 0, state: 'form', vel: new THREE.Vector3() });
}

function placeThread(thread, a, b, r) {
  const dir = b.clone().sub(a);
  const len = dir.length();
  thread.position.copy(a).addScaledVector(dir, 0.5);
  thread.scale.set(r, len, r);
  thread.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
}

function updateDrips(dt) {
  dripTimer -= dt;
  if (dripTimer <= 0) {
    startDrip();
    dripTimer = DROP_GAP[0] + Math.random() * (DROP_GAP[1] - DROP_GAP[0]);
  }

  for (let i = drops.length - 1; i >= 0; i--) {
    const dr = drops[i];
    dr.t += dt;

    if (dr.state === 'form') {
      // 拉长成形：母体滴挂被拉细、液滴挂在尖端变大
      const k = Math.min(dr.t / 0.55, 1);
      dr.mesh.scale.set(dr.r * (0.7 - 0.2 * k), dr.r * (0.7 + 1.0 * k), dr.r * (0.7 - 0.2 * k));
      dr.mesh.position.copy(dr.tip).addScaledVector(dr.d.base, 0.015 * k);
      dr.d.extraSy = 0.55 * k;
      if (k >= 1) {
        dr.state = 'fall';
        dr.t = 0;
        dr.vel.copy(dr.d.base).multiplyScalar(0.06);
        dr.vel.y -= 0.25;
        dr.d.extraSy = 0;
      }
    } else if (dr.state === 'fall') {
      // 自由下落一小段（黏滞：重力小、阻尼大）
      dr.vel.y -= 1.35 * dt;
      dr.vel.multiplyScalar(1 - 0.9 * dt);
      dr.mesh.position.addScaledVector(dr.vel, dt);
      const gap = dr.tip.distanceTo(dr.mesh.position);
      if (gap < 0.095) {
        dr.thread.visible = true;
        placeThread(dr.thread, dr.tip, dr.mesh.position, dr.r * (1 - gap / 0.095) * 0.5);
      } else {
        dr.thread.visible = false;
      }
      if (gap > 0.115 || dr.t > 1.3) {
        dr.state = 'return';
        dr.t = 0;
        dr.thread.visible = false;
      }
    } else {
      // 回吸：被表面张力拽回去，边收边缩，最后溶进母体
      const k = Math.min(dr.t / 0.55, 1);
      dr.mesh.position.lerp(dr.tip, Math.min(1, 0.12 + k * 0.5));
      dr.mesh.scale.setScalar(dr.r * (1 - 0.92 * k));
      dr.d.extraSy = 0.35 * (1 - k);
      if (k >= 1) {
        planet.group.remove(dr.mesh);
        planet.group.remove(dr.thread);
        dr.mesh.geometry.dispose();
        dr.thread.geometry.dispose();
        dr.d.extraSy = 0;
        drops.splice(i, 1);
      }
    }
  }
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
  const q = planet.group.quaternion.clone().invert();
  return hits[0].point.clone().applyQuaternion(q).normalize();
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
  uTime.value += dt * 0.9;

  planet.group.rotation.y += dt * 0.055;
  const breathe = 1 + Math.sin(uTime.value * 0.55) * 0.012;
  planet.mesh.scale.setScalar(breathe);
  planet.mesh.scale.setScalar(breathe);

  updateDrips(dt);

  if (droops.length) {
    for (let i = 0; i < droops.length; i++) {
      const d = droops[i];
      const sway = Math.sin(uTime.value * 0.7 + d.phase) * 0.02;
      d.blob.position.copy(d.base).multiplyScalar(PLANET_RADIUS * (0.99 + sway));
      const stretch = 1.9 + d.extraSy + Math.sin(uTime.value * 1.1 + d.phase) * 0.1;
      d.blob.scale.set(1 - sway * 2, stretch, 1 - sway * 2);
    }
  }

  dust.rotation.y += dt * 0.01;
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
window.__dbg = { planet, scene, camera, dents, drops };
window.__drip = (i) => startDrip(i);
if (qs.has('drip')) setTimeout(() => startDrip(0), 600);
window.__hit = (rate) => hit(new THREE.Vector3(0.35, 0.28, 0.9).normalize(), rate);
window.__depth = () => measureDepth(lastHit ? lastHit.dir : null);

tick();
