import { CameraSwingTracker } from './camera-gesture.js';
import { CameraPanel } from '../ui/CameraPanel.js';

/**
 * 桌面摄像头体感：getUserMedia + MediaPipe Pose Landmarker Lite（本地 vendor）。
 * 双腕轨迹 → camera-gesture.js 分类出 skill/power → game.cast()，
 * 与手机桥走同一条技能/伤害管线（冷却、impact 事件、HUD 都复用）。
 *
 * 只在用户点「开启摄像头」后请求权限和加载模型；模型与 wasm 全部走
 * vendor/mediapipe/ 静态文件（离线可用、无 CDN 运行时依赖）。
 */

const WRIST = { left: 15, right: 16 };
const SHOULDER = { left: 11, right: 12 };
const SECURE_HINT = '摄像头体感需要 HTTPS 打开本页';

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
    this.tracker = new CameraSwingTracker();
    this.landmarker = null;
    this.stream = null;
    this.raf = 0;
    this.running = false;
    this.loading = false;
    this.lastDetect = 0;
    this.lastPoseAt = 0;
    this.noPoseNoted = false;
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
      this.game.hud.setHint('摄像头体感需要 HTTPS：用 https://…:5174 打开本页');
      return;
    }

    this.loading = true;
    this.panel.open();
    this.panel.setBusy(true);
    this.panel.setNote(null);
    this.panel.setState('姿态模型加载中…', 'warn');

    let landmarker = null;
    try {
      landmarker = await this.loadModel();
    } catch (err) {
      console.error('[camera] 模型加载失败', err);
      this.loading = false;
      this.panel.setBusy(false);
      this.panel.fail(`姿态模型加载失败：${(err && err.message) || err}`);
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
    this.lastPoseAt = 0;
    this.noPoseNoted = false;
    await this.panel.attach(stream);
    this.running = true;
    this.panel.setRunning(true);
    this.panel.setState('已开启 · 站到画面里挥动手臂', 'ok');
    this.game.hud.setSource('摄像头体感', true);
    this.game.hud.setHint('摄像头体感已开启：推 = 拳 · 横/竖 = 斩 · 回收 = 爆');
    this.loop();
  }

  async loadModel() {
    const vision = await import('../../vendor/mediapipe/vision_bundle.mjs');
    const wasmPath = new URL('../../vendor/mediapipe/wasm', import.meta.url).href;
    const modelPath = new URL('../../vendor/mediapipe/pose_landmarker_lite.task', import.meta.url).href;
    const fileset = await vision.FilesetResolver.forVisionTasks(wasmPath);
    return vision.PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: modelPath, delegate: 'CPU' },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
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

    const lms = result && result.landmarks && result.landmarks[0];
    if (!lms) {
      if (now - (this.lastPoseAt || now) > 1800 && !this.noPoseNoted) {
        this.noPoseNoted = true;
        this.panel.setState('已开启 · 未检测到人，请站到画面里', 'warn');
      }
      this.tracker.reset();
      return;
    }

    if (this.noPoseNoted) {
      this.noPoseNoted = false;
      this.panel.setState('已开启 · 挥动手臂出招', 'ok');
    }
    this.lastPoseAt = now;

    const move = this.feed(lms, now);
    if (move) this.fire(move);
  };

  feed(lms, now) {
    const left = this.tracker.push('left', now, lms[WRIST.left], lms[SHOULDER.left]);
    const right = this.tracker.push('right', now, lms[WRIST.right], lms[SHOULDER.right]);
    if (left && right) return left.speed >= right.speed ? left : right;
    return left || right;
  }

  fire(move) {
    // 与键鼠 / 手机一致：瞄准当前指针方向（没打中星球则朝相机前方）
    this.game.cast(move.skill, this.game.pointer.pointerDir(), move.power);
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
    this.panel.detach();
    this.panel.setRunning(false);
    this.panel.setState(text);
    this.game.hud.setSource('键鼠', true);
  }
}
