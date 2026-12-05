import { HandGestureTracker, fistScore, palmInfo } from './camera-gesture.js';
import { CameraPanel } from '../ui/CameraPanel.js';

/**
 * 桌面摄像头体感（任务 B）：getUserMedia + MediaPipe Hand Landmarker（本地 vendor）。
 *
 * 只保留两招：
 *   ① 握拳保持 ~200ms → boom（爆炸）
 *   ② 拳/掌朝镜头推近（z 变小 + 手掌变大）→ punch（打裂星球），推速 → 力度
 * 摄像头端的斩击/回收映射已删除；手机 swing.js 不受影响。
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
    this.panel.setState('已开启 · 握拳 0.2 秒 = 炸 · 推拳 = 打裂', 'ok');
    this.panel.setGestureDebug('检测中…');
    this.game.hud.setSource('摄像头体感', true);
    this.game.hud.setHint('摄像头体感已开启：握拳保持 0.2 秒 = 炸开 · 拳面朝镜头推 = 打裂');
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
    if (now - this.lastDetect < 30) return; // 约 33fps 上限，CPU 推理留余量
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
      this.panel.setState('已开启 · 握拳 0.2 秒 = 炸 · 推拳 = 打裂', 'ok');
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
        return `手${i + 1} ${fistScore(lms)}/4指 ${size}`;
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
    const boom = move.skill === 'boom';
    // 爆炸只打在有球体的地方：以屏幕中心射线命中球面为准；球体不在画面里就不炸。
    // 没有指针的摄像头通道不能用 pointerDir（它在未命中时会回退成相机朝向，造成“无球体也爆炸”）。
    const dir = boom ? this.game.centerAimDir() : this.game.pointer.pointerDir();
    if (boom && !dir) {
      this.panel.setGestureDebug('没对准星球 · 这次不炸');
      return;
    }
    // 与键鼠 / 手机一致：走同一条 cast → SkillSystem → impact 管线。
    // 爆炸由手势自身节流，忽略技能冷却，确保“识别到就一定有反应”。
    this.game.cast(move.skill, dir, move.power, boom);
    this.panel.showMove(move);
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
