/**
 * 小人音效：用 WebAudio 现场合成，不依赖外部音频文件。
 * 订阅事件总线：minionHit（受击）、repair / build（工作）。
 */

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export class NpcAudio {
  constructor(bus) {
    this.bus = bus;
    this.ctx = null;
    this.master = null;
    this._noiseBuffer = null;
    this.muted = false;
    this._lastHit = 0;
    this._lastWork = 0;
    this._lastSpeak = 0;

    // 浏览器自动播放策略：首次交互时解锁音频上下文
    const unlock = () => this.ensure();
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock);

    if (bus && typeof bus.on === 'function') {
      bus.on('minionHit', (e) => this.hit(e && e.power != null ? e.power : 1));
      bus.on('repair', () => this.work());
      bus.on('build', () => this.work());
      // NPC 冒气泡时的小嗓音（打招呼 / 接话 / 被盯太久）
      bus.on('npcSpeak', (e) => this.speak(e && e.kind));
    }
  }

  ensure() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!this.ctx) {
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.34;
      this.master.connect(this.ctx.destination);
      this._noiseBuffer = this._makeNoise();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  _makeNoise() {
    const len = Math.floor(this.ctx.sampleRate * 0.3);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  }

  _tone(freq, endFreq, dur, type, gain, delay = 0) {
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }

  _noise(dur, gain, center = 320) {
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = center;
    filter.Q.value = 0.8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.0002, gain), t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.master);
    src.start(t0);
    src.stop(t0 + dur);
  }

  /** 受击：短促的软胶闷响，力度越大越低沉 */
  hit(power = 1) {
    if (this.muted) return;
    const now = performance.now();
    if (now - this._lastHit < 70) return;
    this._lastHit = now;
    const p = clamp(power, 0.2, 1);
    this._tone(190 + 70 * p, 62 + 28 * p, 0.15 + 0.08 * p, 'square', 0.2 * p);
    this._noise(0.08 + 0.05 * p, 0.14 * p, 300);
  }

  /** 工作：补坑 / 建造时的轻快双音，做节流避免多人同时工作刷屏 */
  work() {
    if (this.muted) return;
    const now = performance.now();
    if (now - this._lastWork < 900) return;
    this._lastWork = now;
    this._tone(520, 660, 0.09, 'sine', 0.13);
    this._tone(780, 620, 0.11, 'triangle', 0.1, 0.09);
  }

  /** 打招呼 / 接话 / 被盯着看：轻轻一声，按气泡类别变调（不抢受击音） */
  speak(kind) {
    if (this.muted) return;
    const now = performance.now();
    if (now - this._lastSpeak < 260) return;
    if (kind === 'greet') {
      this._lastSpeak = now;
      this._tone(660, 900, 0.08, 'sine', 0.09);
      this._tone(900, 1000, 0.07, 'triangle', 0.06, 0.07);
    } else if (kind === 'notice') {
      this._lastSpeak = now;
      this._tone(520, 450, 0.11, 'sine', 0.075);
    } else if (kind === 'react') {
      this._lastSpeak = now;
      this._tone(440, 580, 0.07, 'triangle', 0.06);
    }
  }

  setMuted(v) {
    this.muted = !!v;
  }}
