import { HandGestureTracker, fistScore, palmInfo, isOneFinger, pinchRatio } from './camera-gesture.js';
import { CameraPanel } from '../ui/CameraPanel.js';
import { gradeFromForce } from '../core/force.js';

/**
 * 桌面摄像头体感（任务 B）：getUserMedia + MediaPipe Hand Landmarker（本地 vendor）。
 *
 * 四招：
 *   ① 握拳朝屏幕推 → punch（拳头连击）
 *   ② 张掌朝屏幕推 → boom（如来神掌）
 *   ③ 竖起食指指向屏幕 → laser（一阳指，激光贯穿星球）
 *   ④ 拇指食指捏合再捏开 → slash（斩击，剑气横扫，力度随张开速度）
 * 手机 swing.js 不受影响。
 *
 * 与手机桥走同一条 cast → SkillSystem → impact 管线（冷却、震屏、HUD、任务 A 特效都复用）。
 * 只在用户点「开启摄像头」后请求权限和加载模型；模型与 wasm 全部走 vendor 静态文件。
 */

const SECURE_HINT = '摄像头需要 HTTPS：点下方链接，证书页选“高级 → 继续前往”';

function cameraErrorMessage(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return '摄像头权限被拒绝：点地址栏站点图标 → 摄像头 → 允许，然后重试';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return '没有找到摄像头设备';
  if (name === 'NotReadableError' || name === 'TrackStartError') return '摄像头被其他程序占用，关闭会议/录制软件后重试';
  if (name === 'OverconstrainedError') return '摄像头不支持请求的分辨率';
  return `摄像头启动失败：${(err && (err.message || err.name)) || '未知错误'}`;
}

export class CameraMotion {
  constructor(game) {
    this.game = game;
    this.panel = new CameraPanel({ onToggle: () => this.toggle() });
    this.tracker = new HandGestureTracker();
    this.landmarker = null;
    this.stream = null;
    this.raf = 0;
    this.running = false;
    this.loading = false;
    this.lastDetect = 0;
    this.lastHandAt = 0;
    this.noHandNoted = false;
    this.seenIds = new Set();
    this.lastDebug = 0;
  }

  async toggle() {
    if (this.loading) return;
    if (this.running) {
      this.stop('已关闭');
      return;
    }
    await this.enable();
  }

  /** https 页面地址（同一路径，换到 server.mjs 的 https 端口），用于 http 下的引导链接 */
  async secureUrl() {
    let port = 5174;
    try {
      const net = await fetch('./api/net').then((r) => r.json());
      if (net && net.httpsPort) port = net.httpsPort;
    } catch {
      /* 用默认端口 */
    }
    const path = `${location.pathname || '/'}${location.search || ''}`;
    return `https://${location.hostname}:${port}${path}`;
  }

  async enable() {
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const url = await this.secureUrl();
      this.panel.open();
      this.panel.fail(SECURE_HINT, url);
      this.game.hud.setHint('摄像头需要 HTTPS：用 https://…:5174 打开，或在本机用 localhost:5173');
      return;
    }

    this.loading = true;
    this.panel.open();
    this.panel.setBusy(true);
    this.panel.setNote(null);
    this.panel.setState('手势模型加载中…', 'warn');

    let landmarker = null;
    try {
      landmarker = await this.loadModel();
    } catch (err) {
      console.error('[camera] 模型加载失败', err);
      this.loading = false;
      this.panel.setBusy(false);
      this.panel.fail(`手势模型加载失败：${(err && err.message) || err}`);
      return;
    }

    this.panel.setState('等待摄像头权限…', 'warn');
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
      });
    } catch (err) {
      landmarker.close?.();
      this.loading = false;
      this.panel.setBusy(false);
      this.panel.fail(cameraErrorMessage(err));
      return;
    }

    this.landmarker = landmarker;
    this.stream = stream;
    this.loading = false;
    this.tracker.reset();
    this.seenIds.clear();
    this.lastHandAt = 0;
    this.enableAt = performance.now();
    this.noHandNoted = false;
    await this.panel.attach(stream);
    this.running = true;
    this.panel.setRunning(true);
    this.panel.setState('已开启 · 握拳推=拳头 · 张掌推=神掌 · 竖食指=一阳指 · 捏开=斩击', 'ok');
    this.panel.setGestureDebug('检测中…');
    this.game.hud.setSource('摄像头体感', true);
    this.game.hud.setHint('摄像头体感：握拳推=拳头连击 · 张掌推=神掌 · 竖食指=一阳指 · 拇指食指捏开=斩击');
    this.loop();
  }

  async loadModel() {
    const vision = await import('../../vendor/mediapipe/vision_bundle.mjs');
    const wasmPath = new URL('../../vendor/mediapipe/wasm', import.meta.url).href;
    const modelPath = new URL('../../vendor/mediapipe/hand_landmarker.task', import.meta.url).href;
    const fileset = await vision.FilesetResolver.forVisionTasks(wasmPath);
    return vision.HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: modelPath, delegate: 'CPU' },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
  }

  loop = () => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.loop);

    const video = this.panel.videoEl;
    if (!video || video.readyState < 2) return;

    const now = performance.now();
    if (now - this.lastDetect < 20) return; // 约 50fps 上限，连击跟手；CPU 推理仍留余量
    this.lastDetect = now;

    let result = null;
    try {
      result = this.landmarker.detectForVideo(video, now);
    } catch {
      return; // 偶发解码/时间戳问题，下一帧再试
    }

    const hands = (result && result.landmarks) || [];
    if (hands.length === 0) {
      if (now - (this.lastHandAt || this.enableAt || now) > 1800 && !this.noHandNoted) {
        this.noHandNoted = true;
        this.panel.setState('已开启 · 未检测到手，请把手伸进画面', 'warn');
        this.panel.setGestureDebug('未检测到手');
      }
      this.tracker.reset();
      this.seenIds.clear();
      return;
    }

    if (this.noHandNoted) {
      this.noHandNoted = false;
      this.panel.setState('已开启 · 握拳推=拳头 · 张掌推=神掌 · 竖食指=一阳指 · 捏开=斩击', 'ok');
    }
    this.lastHandAt = now;

    const events = this.feed(hands, result.handedness, now);
    for (const ev of events) this.fire(ev);

    // 调试读数：几根手指蜷曲 / 手掌大小，便于确认识别状态
    if (now - this.lastDebug > 120) {
      this.lastDebug = now;
      const parts = hands.slice(0, 2).map((lms, i) => {
        const palm = palmInfo(lms);
        const size = palm ? (palm.size * 100).toFixed(0) : '-';
        const point = isOneFinger(lms) ? ' 一阳指' : '';
        const pr = pinchRatio(lms);
        const pinch = pr <= 0.45 ? ' 捏合中' : '';
        return `手${i + 1} ${fistScore(lms)}/4指 ${size} 捏${pr.toFixed(2)}${pinch}${point}`;
      });
      this.panel.setGestureDebug(parts.join(' · '));
    }
  };

  feed(hands, handedness, now) {
    const events = [];
    const present = new Set();
    for (let i = 0; i < hands.length; i += 1) {
      // 用序号做 id，避免 handedness 标签抖动导致状态被重置
      const id = `h${i}`;
      present.add(id);
      const ev = this.tracker.push(id, now, hands[i]);
      if (ev) events.push(ev);
    }
    for (const id of [...this.seenIds]) {
      if (!present.has(id)) this.tracker.drop(id);
    }
    this.seenIds = present;
    return events;
  }

  fire(move) {
    const laser = move.skill === 'laser';
    // 所有手势招式一律从屏幕正面打：中心射线命中的球面。
    // 不用 pointerDir——它跟随鼠标且未命中时会回退成相机朝向，手势通道不该被它带偏。
    const dir = this.game.centerAimDir();
    if (!dir) {
      this.panel.setGestureDebug('没对准星球 · 这次不出招');
      return;
    }
    // 推近 / 张开速度 → 力感评级（越快档位越高、特效越猛）
    const speed = Number(move.speed) || 0;
    const force = Math.min(1, Math.max(0, 0.28 + speed * 0.42));
    const grade = gradeFromForce(force);
    // 连续攻击：拳击 / 掌击都忽略技能冷却，回拳越快打得越密
    // gesture:true → 固定笔刷，不跟随滑块；tilt 只给激光用
    this.game.cast(move.skill, dir, move.power, true, { grade: grade.id, force, tilt: laser, gesture: true });
    this.panel.showMove({ ...move, grade: grade.id, force });
  }

  stop(text = '已关闭') {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    try {
      for (const track of (this.stream && this.stream.getTracks()) || []) track.stop();
    } catch {
      /* ignore */
    }
    this.stream = null;
    try {
      this.landmarker?.close?.();
    } catch {
      /* ignore */
    }
    this.landmarker = null;
    this.tracker.reset();
    this.seenIds.clear();
    this.panel.detach();
    this.panel.setRunning(false);
    this.panel.setGestureDebug('—');
    this.panel.setState(text);
    this.game.hud.setSource('键鼠', true);
  }
}
