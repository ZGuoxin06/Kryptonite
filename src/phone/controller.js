/**
 * 手机手柄控制器。
 * 体感（速度+方向识别）/ 触摸 → POST /api/phone；SSE /api/events 收命中 → 震动 + 闪光。
 * 体感不可用时按「无接口 / 非 HTTPS / 权限被拒」三种原因给出准确指引。
 * 零依赖，直接跑在手机浏览器里。
 */

import { SwingDetector } from './swing.js';
import { diagnoseMotion, MOTION_TEXT } from './motion-diag.js';
import { decodeGradeFromPower, encodeGradeInPower, gradeFromForce } from '../core/force.js';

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
const chargeEl = document.querySelector('#charge');
const moveRow = document.querySelector('#move-row');
const moveSkillEl = document.querySelector('#move-skill');
const movePowerEl = document.querySelector('#move-power');
const movePowerTextEl = document.querySelector('#move-power-text');
const moveGradeEl = document.querySelector('#move-grade');
const httpsBanner = document.querySelector('#https-banner');

const SKILL_COLOR = { punch: '#f2c58a', slash: '#bfe9ff', boom: '#ff9a5e', mold: '#9fd8a8' };
const SKILL_NAME = { punch: '拳击', slash: '斩击', boom: '爆炸', mold: '捏' };
const GRADE_COLOR = {
  C: '#9ba4b3', B: '#8fcbb8', A: '#7fd4ff', S: '#ffd166', SS: '#ff9a5e', SSS: '#ff5e7a',
};
const VIBRATE = { punch: 30, slash: [16, 18, 12], boom: [55, 30, 80], mold: 12 };
const GAPS = { punch: 120, slash: 160, boom: 260, stack: 70 };

const lastSent = Object.create(null);
let hits = 0;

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

function phoneLabel() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
  if (/Android/.test(ua)) return 'Android';
  return 'Mobile';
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

/** 客户端限频，防止抖动/连点刷爆链路 */
function send(kind, power = 1, extra = {}) {
  const now = performance.now();
  if (now - (lastSent[kind] || 0) < (GAPS[kind] || 90)) return false;
  lastSent[kind] = now;
  const p = Math.min(1, Math.max(0.2, power));
  const force = Number.isFinite(extra.force)
    ? Math.min(1, Math.max(0, extra.force))
    : p;
  const grade = extra.grade || gradeFromForce(force).id;
  // 旧服务端只转发 power：把档位藏进小数位，新老服务端都能拿到评级
  post({ kind, power: encodeGradeInPower(p, grade), force, grade, at: Date.now() });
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

/* ---------------- 招式 HUD：最近一招 + 力度条 ---------------- */

function showMove(move) {
  if (!moveRow) return;
  const force = Number.isFinite(move.force) ? move.force : (move.power || 0);
  const pct = Math.round(force * 100);
  const grade = move.grade || gradeFromForce(force).id;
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

/* ---------------- 体感：速度 + 方向（推=拳 / 横竖=斩 / 收=爆） ---------------- */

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

// 挥动识别器：加速度积分出速度，峰值速度定力度、主导轴定招式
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
      if (net && net.httpsPort) httpsBanner.href = httpsPhoneUrl(net.httpsPort);
    })
    .catch(() => {});
}

function httpsPhoneUrl(port) {
  return `https://${location.hostname}:${port || 5174}${location.pathname || '/phone.html'}`;
}

function applyMotionDiag() {
  if (motionDiag === 'ready') return;
  const text = MOTION_TEXT[motionDiag];
  markMotion('warn', text.title);
  motionNote.textContent = text.note;
  motionBtn.classList.add('hide');
  if (motionDiag === 'insecure') showHttpsBanner();
}

function motionDenied() {
  markMotion('warn', MOTION_TEXT.denied.title);
  motionNote.textContent = MOTION_TEXT.denied.note;
}

function attachMotion() {
  if (motion.active) return;
  motion.active = true;
  window.addEventListener('devicemotion', onMotion, { passive: true });
  markMotion('ok', '体感已开启');
  motionBtn.classList.add('hide');
  window.setTimeout(() => {
    if (!motion.events) {
      markMotion('warn', MOTION_TEXT.nosensor.title);
      motionNote.textContent = MOTION_TEXT.nosensor.note;
    }
  }, 2200);
}

function onMotion(e) {
  motion.events += 1;
  const incl = e.accelerationIncludingGravity;
  const lin = e.acceleration;
  if (!incl && !lin) return;
  const t = e.timeStamp > 0 ? e.timeStamp : performance.now();
  const move = swing.push(t, incl, lin);
  if (!move) return;
  if (send(move.skill, move.power, { force: move.force, grade: move.grade })) showMove(move);
}

async function enableMotion() {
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
        motionNote.textContent = '';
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

/* ---------------- 触摸兜底：点=捏，横滑=斩，长按=爆 ---------------- */

let gesture = null;
let chargeRaf = 0;

function stopChargeMeter() {
  window.cancelAnimationFrame(chargeRaf);
  chargeEl.classList.remove('on');
  chargeEl.style.width = '0px';
}

function startChargeMeter() {
  stopChargeMeter();
  const tick = () => {
    if (!gesture) return;
    const held = performance.now() - gesture.t;
    if (held > 550) {
      chargeEl.classList.add('on');
      chargeEl.style.width = `${Math.min(1, (held - 550) / 1400) * 130}px`;
    }
    chargeRaf = window.requestAnimationFrame(tick);
  };
  chargeRaf = window.requestAnimationFrame(tick);
}

pad.addEventListener('contextmenu', (e) => e.preventDefault());
pad.addEventListener('pointerdown', (e) => {
  if (gesture) return;
  try {
    pad.setPointerCapture(e.pointerId);
  } catch {
    /* ignore */
  }
  gesture = { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 };
  startChargeMeter();
});

pad.addEventListener('pointermove', (e) => {
  if (!gesture) return;
  gesture.moved = Math.max(gesture.moved, Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y));
});

function endGesture(e, cancelled) {
  if (!gesture) return;
  const g = gesture;
  gesture = null;
  stopChargeMeter();
  if (cancelled) return;

  const dt = performance.now() - g.t;
  const dist = Math.hypot(e.clientX - g.x, e.clientY - g.y);

  if (dt >= 550 && dist < 36) {
    const charge = Math.min(1, (dt - 550) / 1400);
    const power = 0.55 + charge * 0.45;
    const force = 0.45 + charge * 0.55;
    if (send('boom', power, { force })) showMove({ skill: 'boom', power, force, label: '蓄力 · 爆破' });
    ripple(e.clientX, e.clientY, SKILL_COLOR.boom, 1.4);
    return;
  }
  if (dist > 40 && dt < 520) {
    const speed = dist / Math.max(16, dt);
    const power = Math.min(1, 0.45 + speed * 0.4);
    // 触摸兜底没有陀螺仪：用屏幕滑动的“速度”近似力感，档位同样走六档
    const force = Math.min(1, 0.28 + speed * 0.62);
    if (send('slash', power, { force })) showMove({ skill: 'slash', power, force, label: '横滑 · 斩击' });
    ripple(e.clientX, e.clientY, SKILL_COLOR.slash, 1);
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
  btn.addEventListener('click', () => {
    const skill = btn.dataset.skill;
    if (!skill) return;
    const power = skill === 'boom' ? 0.85 : 1;
    const force = skill === 'boom' ? 0.7 : 0.8;
    if (send(skill, power, { force })) showMove({ skill, power, force, label: `${SKILL_NAME[skill]} · 按钮` });
  });
});

/* ---------------- 启动 ---------------- */

applyMotionDiag();

if (motionDiag === 'ready' && !needsPermission) {
  // Android Chrome 等无需授权的环境直接监听；iOS 等用户手势里点「开启体感」
  attachMotion();
}

setStatus('', '连接中…');
connect();
