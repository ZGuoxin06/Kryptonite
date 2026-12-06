/**
 * 手机手柄控制器。
 *
 * 三招（手机 ↔ 桌面画面联动）：
 *   斩击 —— 不断摇手机蓄力，3 秒从 C 叠到 SSS；停手自动放出一道大剑气。
 *            摇动时有持续升调音 + 手机上的蓄力环，桌面在瞄准点画聚气光环。
 *   拳击 —— 向前推手机（或点「拳」），摄像头握拳也走同一条通道；无攻击间隔，越快越密。
 *   掌击 —— 按住「掌」或长按屏幕，连续拍出如来神掌；无攻击间隔。
 *   一阳指 —— 点「指」发射激光，沿屏幕中心贯穿星球（摄像头竖食指也可触发）。
 *
 * 连接仍是 POST /api/phone + SSE /api/events；体感不可用时按三种原因给出准确指引。
 * 零依赖，直接跑在手机浏览器里。
 */

import { SwingDetector } from './swing.js';
import { diagnoseMotion, MOTION_TEXT } from './motion-diag.js';
import { decodeGradeFromPower, encodeGradeInPower, gradeFromForce } from '../core/force.js';
import { CHARGE } from '../core/config.js';
import { PhoneAudio } from './audio.js';
import { GRADE_IDS, chargeGrade, forceFromCharge, stepCharge } from './charge.js';

const pad = document.querySelector('#pad');
const statusDot = document.querySelector('#status-dot');
const statusText = document.querySelector('#status-text');
const latencyEl = document.querySelector('#latency');
const hitsEl = document.querySelector('#hits');
const motionBtn = document.querySelector('#motion-btn');
const motionState = document.querySelector('#motion-state');
const motionNote = document.querySelector('#motion-note');
const flashEl = document.querySelector('#flash');
const ripplesEl = document.querySelector('#ripples');
const toastEl = document.querySelector('#toast');
const moveRow = document.querySelector('#move-row');
const moveSkillEl = document.querySelector('#move-skill');
const movePowerEl = document.querySelector('#move-power');
const movePowerTextEl = document.querySelector('#move-power-text');
const moveGradeEl = document.querySelector('#move-grade');
const httpsBanner = document.querySelector('#https-banner');
const chargeWrap = document.querySelector('#charge-wrap');
const chargeRing = document.querySelector('#charge-ring');
const chargeGradeEl = document.querySelector('#charge-grade');
const chargePctEl = document.querySelector('#charge-pct');
const aimEl = document.querySelector('#aim');

const SKILL_COLOR = { punch: '#f2c58a', slash: '#bfe9ff', boom: '#ff9a5e', laser: '#9ff0ff', mold: '#9fd8a8' };
const SKILL_NAME = { punch: '拳击', slash: '斩击', boom: '如来神掌', laser: '一阳指', mold: '捏' };
const GRADE_COLOR = {
  C: '#9ba4b3', B: '#8fcbb8', A: '#7fd4ff', S: '#ffd166', SS: '#ff9a5e', SSS: '#ff5e7a',
};
const VIBRATE = { punch: 26, slash: [14, 16, 12], boom: [42, 24, 60], laser: [10, 30, 14], mold: 10 };
const GAPS = { punch: 55, slash: 70, boom: 50, laser: 90, stack: 60 };

const audio = new PhoneAudio();
const lastSent = Object.create(null);
let hits = 0;
let lastSkill = 'slash';

const phoneId = getPhoneId();

function getPhoneId() {
  const key = 'kryptonite.phone.id';
  try {
    const saved = sessionStorage.getItem(key);
    if (saved) return saved;
  } catch {
    /* 隐私模式可能禁用存储 */
  }
  const id = (crypto.randomUUID?.() || `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`).slice(0, 40);
  try {
    sessionStorage.setItem(key, id);
  } catch {
    /* ignore */
  }
  return id;
}

const UA = navigator.userAgent;
const IS_IOS = /iPhone|iPad|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IS_ANDROID = /Android/.test(UA);

function phoneLabel() {
  if (IS_IOS) return 'iOS';
  if (IS_ANDROID) return 'Android';
  return 'Mobile';
}

/** 平台专属的恢复指引：iOS 与 Android 的传感器权限入口完全不同 */
function platformHint(key) {
  if (key === 'denied') {
    return IS_IOS
      ? 'iPhone：到「设置 → Safari 浏览器 → 网站设置 → 运动与方向传感器」改为允许，然后回来刷新页面。'
      : 'Android：到浏览器「设置 → 网站设置 → 运动传感器」允许本页，然后刷新。';
  }
  if (key === 'insecure') {
    return IS_IOS
      ? 'iPhone：警告页点「高级 → 继续前往」后，再到「设置 → 通用 → 关于本机 → 证书信任设置」信任证书，体感才可用。'
      : 'Android：警告页点「高级 → 继续前往」，建议用 Chrome / Edge 打开。';
  }
  if (key === 'no-api') {
    return IS_ANDROID
      ? '手机自带浏览器常阉割传感器接口，请用 Chrome / Edge 重新打开本页。触摸和按钮仍可出招。'
      : '请用 Chrome / Edge 打开本页。触摸和按钮仍可出招。';
  }
  if (key === 'nosensor') {
    return IS_IOS
      ? '确认已点「开启体感」并允许权限；若仍无数据，检查 Safari 的「运动与方向传感器」设置。'
      : '确认用 Chrome 且以 HTTPS 打开；部分设备没有陀螺仪，加速度仍可用。触摸和按钮仍可出招。';
  }
  return '';
}

function motionText(key) {
  const base = MOTION_TEXT[key] || { title: key, note: '' };
  const hint = platformHint(key);
  return { title: base.title, note: hint ? `${base.note} ${hint}` : base.note };
}

async function post(action) {
  try {
    const res = await fetch('/api/phone', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phoneId, action }),
      keepalive: true,
    });
    return await res.json();
  } catch {
    return null;
  }
}

/** 客户端限频，防止抖动/连点刷爆链路；拳掌的最小间隔故意压到 50–55ms，保证连击 */
function send(kind, power = 1, extra = {}) {
  const now = performance.now();
  if (now - (lastSent[kind] || 0) < (GAPS[kind] || 60)) return false;
  lastSent[kind] = now;
  const p = Math.min(1, Math.max(0.2, power));
  const force = Number.isFinite(extra.force)
    ? Math.min(1, Math.max(0, extra.force))
    : p;
  const grade = extra.grade || gradeFromForce(force).id;
  // 旧服务端只转发 power：把档位藏进小数位，新老服务端都能拿到评级
  post({
    kind,
    power: encodeGradeInPower(p, grade),
    force,
    grade,
    charge: Number.isFinite(extra.charge) ? Math.min(1, Math.max(0, extra.charge)) : undefined,
    at: Date.now(),
  });
  return true;
}

/* ---------------- 连接与心跳 ---------------- */

let es = null;
let beatTimer = 0;

function setStatus(state, text) {
  statusDot.className = state;
  statusText.textContent = text;
}

function connect() {
  es = new EventSource(`/api/events?role=phone&id=${encodeURIComponent(phoneId)}`);
  es.onopen = () => {
    setStatus('ok', '已连接');
    post({ kind: 'hello', power: 0, label: phoneLabel() });
    startBeat();
  };
  es.onerror = () => setStatus('bad', '掉线重连中');
  es.onmessage = (ev) => {
    let msg = null;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.type === 'hit') onHit(msg);
  };
}

function startBeat() {
  stopBeat();
  beatTimer = window.setInterval(async () => {
    const t0 = performance.now();
    const res = await post({ kind: 'ping', power: 0 });
    if (res && res.ok) {
      latencyEl.textContent = `${Math.max(1, Math.round(performance.now() - t0))} ms`;
      setStatus('ok', '已连接');
    } else {
      setStatus('bad', '掉线重连中');
    }
  }, 2000);
}

function stopBeat() {
  window.clearInterval(beatTimer);
  beatTimer = 0;
}

/* ---------------- 招式 HUD：最近一招 + 力度条 + 评级 ---------------- */

function showMove(move) {
  if (!moveRow) return;
  const force = Number.isFinite(move.force) ? move.force : (move.power || 0);
  const pct = Math.round(force * 100);
  const grade = move.grade || gradeFromForce(force).id;
  lastSkill = move.skill || lastSkill;
  moveSkillEl.textContent = move.label || SKILL_NAME[move.skill] || move.skill;
  moveSkillEl.style.color = SKILL_COLOR[move.skill] || '';
  movePowerEl.style.width = `${pct}%`;
  movePowerEl.style.background = GRADE_COLOR[grade] || SKILL_COLOR[move.skill] || 'var(--accent)';
  movePowerTextEl.textContent = `${pct}%`;
  if (moveGradeEl) {
    moveGradeEl.textContent = grade;
    moveGradeEl.style.color = GRADE_COLOR[grade] || '';
    moveGradeEl.style.borderColor = GRADE_COLOR[grade] || '';
    moveGradeEl.classList.toggle('top', grade === 'SSS' || grade === 'SS');
  }
  moveRow.classList.add('live');
}

/* ---------------- 命中反馈 ---------------- */

function onHit(msg) {
  hits += 1;
  hitsEl.textContent = String(hits);
  // 新服务端给 grade，旧服务端从 power 的小数位还原
  const decoded = decodeGradeFromPower(msg.power ?? 1);
  const gradeId = msg.grade || decoded.grade;
  const power = decoded.power;
  const color = SKILL_COLOR[msg.skill] || '#ffffff';
  flash(color);
  ripple(window.innerWidth / 2, window.innerHeight * 0.36, color, 1.1 + power * 0.9);
  vibrate(msg.skill, power);
  audio.hit(msg.skill, power, gradeId);
  const powerText = Math.round(power * 100);
  toast(`${SKILL_NAME[msg.skill] || '命中'} ${powerText}% · ${gradeId} 级 · 第 ${hits} 次`);
  if (moveGradeEl) {
    moveGradeEl.textContent = gradeId;
    moveGradeEl.style.color = GRADE_COLOR[gradeId] || '';
    moveGradeEl.style.borderColor = GRADE_COLOR[gradeId] || '';
    moveGradeEl.classList.toggle('top', gradeId === 'SSS' || gradeId === 'SS');
  }
}

/** 震动强度跟随命中力度：挥得越猛，手机反馈越重 */
function vibrate(skill, power = 1) {
  const base = VIBRATE[skill];
  if (base == null) return;
  const p = Math.min(1, Math.max(0.2, Number(power) || 0.2));
  const k = 0.55 + 0.75 * p;
  const seq = Array.isArray(base)
    ? base.map((v) => Math.max(6, Math.round(v * k)))
    : Math.max(6, Math.round(base * k));
  try {
    navigator.vibrate?.(seq);
  } catch {
    /* iOS Safari 不支持 vibrate，靠闪光/波纹反馈 */
  }
}

function flash(color) {
  flashEl.style.background = color;
  if (flashEl.animate) {
    flashEl.animate([{ opacity: 0.42 }, { opacity: 0 }], { duration: 260, easing: 'ease-out' });
  } else {
    flashEl.style.opacity = '0.4';
    window.setTimeout(() => {
      flashEl.style.opacity = '0';
    }, 120);
  }
}

function ripple(x, y, color, scale = 1) {
  const el = document.createElement('span');
  el.className = 'ripple';
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  el.style.borderColor = color;
  ripplesEl.appendChild(el);
  const from = `translate(-50%, -50%) scale(${0.3 * scale})`;
  const to = `translate(-50%, -50%) scale(${3.4 * scale})`;
  if (el.animate) {
    el.animate(
      [{ transform: from, opacity: 0.9 }, { transform: to, opacity: 0 }],
      { duration: 520, easing: 'ease-out' },
    ).onfinish = () => el.remove();
  } else {
    el.remove();
  }
}

let toastTimer = 0;
function toast(text) {
  toastEl.textContent = text;
  toastEl.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 900);
}

/* ---------------- 斩击：摇动蓄力 ---------------- */

const charge = {
  value: 0,
  active: false,
  manual: false,
  lastShake: 0,
  lastPost: 0,
  lastTick: 0,
  at: 0,
  energy: 0,
  threshold: 5.4,
};

function renderCharge() {
  const v = charge.value;
  const grade = chargeGrade(v);
  const pct = Math.round(v * 100);
  if (chargeWrap) chargeWrap.classList.add('on');
  if (chargeRing) {
    const C = 2 * Math.PI * 52;
    chargeRing.style.strokeDashoffset = String(C * (1 - v));
    chargeRing.style.stroke = GRADE_COLOR[grade];
  }
  if (chargeGradeEl) {
    chargeGradeEl.textContent = grade;
    chargeGradeEl.style.color = GRADE_COLOR[grade];
  }
  if (chargePctEl) chargePctEl.textContent = `${pct}%`;
  if (aimEl) {
    aimEl.style.opacity = String(0.18 + v * 0.55);
    aimEl.style.transform = `translate(-50%, -50%) scale(${0.55 + v * 0.75})`;
    aimEl.style.borderColor = GRADE_COLOR[grade];
  }
}

function hideCharge() {
  chargeWrap?.classList.remove('on');
  if (aimEl) aimEl.style.opacity = '0';
}

function beginCharge() {
  if (charge.active) return;
  charge.active = true;
  charge.value = 0;
  charge.at = performance.now();
  charge.lastPost = 0;
  audio.unlock();
  audio.chargeStart();
  renderCharge();
}

function postCharge(force = false) {
  const now = performance.now();
  if (!force && now - charge.lastPost < CHARGE.tick) return;
  charge.lastPost = now;
  const v = charge.value;
  // 蓄力预览不编码档位：桌面直接读 power 当进度
  post({
    kind: 'charge',
    skill: 'slash',
    power: v,
    charge: v,
    force: v,
    grade: chargeGrade(v),
    at: Date.now(),
  });
}

function releaseCharge() {
  if (!charge.active) return;
  const v = Math.max(CHARGE.minStart, charge.value);
  const grade = chargeGrade(v);
  charge.active = false;
  charge.manual = false;
  charge.value = 0;
  charge.energy = 0;
  audio.chargeStop();
  audio.slash(v);
  hideCharge();
  postCharge(true); // 让桌面立刻收掉光环
  const force = forceFromCharge(v);
  if (send('slash', Math.max(0.35, v), { force, grade, charge: v })) {
    showMove({ skill: 'slash', power: v, force, grade, label: `蓄力斩 · ${GRADE_IDS.indexOf(grade) + 1}/6` });
    flash(SKILL_COLOR.slash);
    ripple(window.innerWidth / 2, window.innerHeight * 0.4, GRADE_COLOR[grade], 1.2 + v * 1.6);
    try {
      navigator.vibrate?.(grade === 'SSS' || grade === 'SS' ? [30, 20, 70] : 34);
    } catch {
      /* ignore */
    }
  }
}

function chargeLoop(now) {
  requestAnimationFrame(chargeLoop);
  if (!charge.active) {
    if (charge.manual) beginCharge();
    return;
  }
  const dt = Math.min(64, now - (charge.at || now));
  charge.at = now;
  const sinceShake = now - charge.lastShake;
  const shaking = charge.manual || sinceShake < CHARGE.shakeWindow;

  if (shaking) {
    // 摇得越猛，充能越快：轻摇约 3.6 秒满，猛摇约 2.5 秒满，长按固定 3 秒
    const over = Math.max(0, charge.energy - charge.threshold) / Math.max(1, charge.threshold);
    const k = charge.manual ? 1 : 0.82 + Math.min(0.38, over * 0.3);
    charge.value = stepCharge(charge.value, dt, k, CHARGE.window);
    renderCharge();
    audio.setCharge(charge.value);
    postCharge();
    return;
  }
  // 停手：留一小段“补刀窗口”，再自动放招
  if (sinceShake > CHARGE.shakeWindow + CHARGE.releaseAfter) releaseCharge();
}

/* ---------------- 体感：摇动蓄力 + 推手机出拳 ---------------- */

const motion = {
  supported: typeof window.DeviceMotionEvent !== 'undefined',
  active: false,
  events: 0,
};
const needsPermission = typeof window.DeviceMotionEvent?.requestPermission === 'function';

// 三种阻断原因分开诊断：无接口 / 非 HTTPS / 权限被拒（见 motion-diag.js）
const motionDiag = diagnoseMotion({
  secure: !!window.isSecureContext,
  hasApi: motion.supported,
});

// 推手机 → 拳击：加速度积分出速度与方向，只取 punch 这一路
const swing = new SwingDetector();

function markMotion(state, text) {
  motionState.textContent = text;
  motionState.className = state;
}

function showHttpsBanner() {
  if (!httpsBanner) return;
  httpsBanner.href = httpsPhoneUrl();
  httpsBanner.classList.remove('hide');
  fetch('/api/net')
    .then((r) => r.json())
    .then((net) => {
      const tunnel = String((net && net.publicUrl) || '').trim().replace(/\/$/, '');
      if (tunnel) httpsBanner.href = `${tunnel}${location.pathname || '/phone.html'}`;
      else if (net && net.httpsPort) httpsBanner.href = httpsPhoneUrl(net.httpsPort);
    })
    .catch(() => {});
}

function httpsPhoneUrl(port) {
  return `https://${location.hostname}:${port || 5174}${location.pathname || '/phone.html'}`;
}

function applyMotionDiag() {
  if (motionDiag === 'ready') return;
  const text = motionText(motionDiag);
  markMotion('warn', text.title);
  motionNote.textContent = text.note;
  motionBtn.classList.add('hide');
  if (motionDiag === 'insecure') showHttpsBanner();
}

function motionDenied() {
  const text = motionText('denied');
  markMotion('warn', text.title);
  motionNote.textContent = text.note;
}

/** 静止校准：采集设备噪声底，阈值自适应，避免不同手机灵敏度差异 */
let calibration = null;

function startCalibration() {
  calibration = { acc: [], gyro: [], t0: performance.now() };
  markMotion('ok', '校准中 · 请握稳手机');
  motionNote.textContent = '正在适配本机灵敏度，约 0.5 秒';
  window.setTimeout(() => {
    if (calibration) finishCalibration();
  }, 2500);
}

function feedCalibration(incl, lin, gyro) {
  if (!calibration) return;
  let a = null;
  if (incl && Number.isFinite(incl.x)) {
    const mag = Math.hypot(incl.x, incl.y, incl.z);
    if (Math.abs(mag - 9.81) < 2.2) a = incl;
  } else if (lin && Number.isFinite(lin.x) && Math.hypot(lin.x, lin.y, lin.z) < 2) {
    a = lin;
  }
  if (!a) return;
  calibration.acc.push({ x: a.x, y: a.y, z: a.z });
  if (gyro && Number.isFinite(gyro.beta)) calibration.gyro.push(gyro);
  if (calibration.acc.length >= 24) finishCalibration();
}

function finishCalibration() {
  const c = calibration;
  calibration = null;
  if (!c || c.acc.length < 3) {
    motionNote.textContent = '校准样本不足，已用默认灵敏度；挥几下后会自动适应。';
    return;
  }
  const info = swing.calibrate(c.acc, c.gyro);
  charge.threshold = Math.max(4.2, info.threshold * 0.85);
  markMotion('ok', '体感已开启 · 已适配');
  motionNote.textContent = `本机灵敏度 ${info.threshold.toFixed(1)} m/s²；摇=蓄力斩 推=拳`;
}

function attachMotion() {
  if (motion.active) return;
  motion.active = true;
  window.addEventListener('devicemotion', onMotion, { passive: true });
  motionBtn.classList.add('hide');
  startCalibration();
  window.setTimeout(() => {
    if (!motion.events) {
      markMotion('warn', motionText('nosensor').title);
      motionNote.textContent = motionText('nosensor').note;
    }
  }, 2200);
}

/** 去掉重力的动态加速度模长（m/s²） */
function dynamicAccel(incl, lin) {
  if (lin && Number.isFinite(lin.x)) return Math.hypot(lin.x, lin.y, lin.z);
  if (incl && Number.isFinite(incl.x)) {
    const mag = Math.hypot(incl.x, incl.y, incl.z);
    if (mag > 0.5) return Math.abs(mag - 9.81);
  }
  return 0;
}

function onMotion(e) {
  motion.events += 1;
  const incl = e.accelerationIncludingGravity;
  const lin = e.acceleration;
  const gyro = e.rotationRate;
  if (!incl && !lin) return;
  if (calibration) {
    feedCalibration(incl, lin, gyro);
    return;
  }

  const now = performance.now();
  const a = dynamicAccel(incl, lin);
  charge.energy = Math.max(charge.energy * 0.965, a);

  // —— 摇动 → 蓄力 ——
  if (a > charge.threshold) {
    charge.lastShake = now;
    if (!charge.active) beginCharge();
    if (now - charge.lastTick > 105) {
      charge.lastTick = now;
      audio.shake(charge.value);
      try {
        navigator.vibrate?.(6 + Math.round(charge.value * 10));
      } catch {
        /* ignore */
      }
    }
  }

  // —— 推手机 → 拳击（蓄力期间不误触） ——
  const t = e.timeStamp > 0 ? e.timeStamp : now;
  const move = swing.push(t, incl, lin, gyro);
  if (!move || move.skill !== 'punch') return;
  if (charge.active) return;
  const force = Number.isFinite(move.force) ? move.force : move.power;
  audio.unlock();
  audio.punch(move.power);
  if (send('punch', move.power, { force, grade: move.grade })) {
    showMove({ skill: 'punch', power: move.power, force, grade: move.grade, label: '推拳' });
    ripple(window.innerWidth / 2, window.innerHeight * 0.4, SKILL_COLOR.punch, 1 + force);
  }
}

async function enableMotion() {
  audio.unlock();
  if (motionDiag !== 'ready') {
    applyMotionDiag();
    return;
  }
  if (needsPermission) {
    try {
      const state = await Promise.race([
        window.DeviceMotionEvent.requestPermission(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('requestPermission timeout')), 3500)),
      ]);
      if (state === 'granted') {
        attachMotion();
      } else {
        motionDenied();
      }
    } catch {
      motionDenied();
    }
    return;
  }
  attachMotion();
}

motionBtn.addEventListener('click', enableMotion);
window.addEventListener('pointerdown', () => audio.unlock(), { once: true });

/* ---------------- 掌击：按住连续拍（无攻击间隔） ---------------- */

let palmTimer = 0;
let palmCount = 0;

function firePalm() {
  palmCount += 1;
  // 连击力度小幅爬升，第 4 掌后封顶
  const force = Math.min(0.98, 0.72 + palmCount * 0.06);
  const grade = gradeFromForce(force).id;
  audio.unlock();
  audio.palm(force);
  if (send('boom', Math.max(0.7, force), { force, grade })) {
    showMove({ skill: 'boom', power: force, force, grade, label: `如来神掌 · ${palmCount}` });
    ripple(window.innerWidth * (0.3 + Math.random() * 0.4), window.innerHeight * 0.4, SKILL_COLOR.boom, 1.2 + force);
    try {
      navigator.vibrate?.(28);
    } catch {
      /* ignore */
    }
  }
}

function startPalm() {
  if (palmTimer) return;
  palmCount = 0;
  firePalm();
  palmTimer = window.setInterval(firePalm, 330);
}

function stopPalm() {
  window.clearInterval(palmTimer);
  palmTimer = 0;
  palmCount = 0;
}

/* ---------------- 触摸面板：长按=神掌连击，横滑=斩，点=捏 ---------------- */

let gesture = null;
let holdTimer = 0;

pad.addEventListener('contextmenu', (e) => e.preventDefault());
pad.addEventListener('pointerdown', (e) => {
  if (gesture) return;
  audio.unlock();
  try {
    pad.setPointerCapture(e.pointerId);
  } catch {
    /* ignore */
  }
  gesture = { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 };
  window.clearTimeout(holdTimer);
  holdTimer = window.setTimeout(() => {
    if (!gesture || gesture.moved > 26) return;
    startPalm();
    gesture.palm = true;
  }, 380);
});

pad.addEventListener('pointermove', (e) => {
  if (!gesture) return;
  gesture.moved = Math.max(gesture.moved, Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y));
  if (gesture.moved > 26) window.clearTimeout(holdTimer);
});

function endGesture(e, cancelled) {
  if (!gesture) return;
  const g = gesture;
  gesture = null;
  window.clearTimeout(holdTimer);
  if (g.palm) {
    stopPalm();
    return;
  }
  if (cancelled) return;

  const dt = performance.now() - g.t;
  const dist = Math.hypot(e.clientX - g.x, e.clientY - g.y);

  if (dist > 40 && dt < 520) {
    const speed = dist / Math.max(16, dt);
    const power = Math.min(1, 0.45 + speed * 0.4);
    const force = Math.min(1, 0.28 + speed * 0.62);
    const grade = gradeFromForce(force).id;
    audio.slash(force);
    if (send('slash', power, { force, grade, charge: force * 0.6 })) {
      showMove({ skill: 'slash', power, force, grade, label: '横滑 · 斩击' });
      ripple(e.clientX, e.clientY, SKILL_COLOR.slash, 1);
    }
    return;
  }
  if (dt < 320) {
    if (send('stack', 0.5, { force: 0.32 })) ripple(e.clientX, e.clientY, SKILL_COLOR.mold, 0.7);
  }
}

pad.addEventListener('pointerup', (e) => endGesture(e, false));
pad.addEventListener('pointercancel', (e) => endGesture(e, true));

/* ---------------- 技能按钮 ---------------- */

document.querySelectorAll('.skills button').forEach((btn) => {
  const skill = btn.dataset.skill;
  if (!skill) return;

  if (skill === 'boom') {
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      audio.unlock();
      startPalm();
    });
    const stop = () => stopPalm();
    btn.addEventListener('pointerup', stop);
    btn.addEventListener('pointercancel', stop);
    btn.addEventListener('pointerleave', stop);
    return;
  }

  if (skill === 'slash') {
    // 没有体感时也能长按蓄力：松手放剑气
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      audio.unlock();
      if (charge.active) return;
      beginCharge();
      charge.manual = true;
      charge.lastShake = performance.now();
    });
    const release = () => {
      if (charge.manual) releaseCharge();
    };
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('pointerleave', release);
    return;
  }

  btn.addEventListener('click', () => {
    audio.unlock();
    const power = 0.9;
    const force = 0.78;
    const grade = gradeFromForce(force).id;
    if (skill === 'laser') audio.laser(power);
    else audio.punch(power);
    if (send(skill, power, { force, grade })) {
      showMove({ skill, power, force, grade, label: `${SKILL_NAME[skill]} · 按钮` });
      ripple(window.innerWidth / 2, window.innerHeight * 0.6, SKILL_COLOR[skill], 1.1);
    }
  });
});

/* ---------------- 启动 ---------------- */

applyMotionDiag();

if (motionDiag === 'ready' && !needsPermission) {
  // Android Chrome 等无需授权的环境直接监听；iOS 等用户手势里点「开启体感」
  attachMotion();
}

requestAnimationFrame(chargeLoop);
setStatus('', '连接中…');
connect();
