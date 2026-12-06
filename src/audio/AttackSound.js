/**
 * 桌面攻击音效（WebAudio 合成，零外部资源）。
 *
 * 之前只有 boom 命中会放一段 wav，其他招式全靠画面。这里补一整套：
 *   cast    —— 出招音：导弹出膛 / 剑气破空 / 佛掌低吼 / 一阳指充能
 *   impact  —— 命中音：闷击 + 泛音 + 噪声，档位越高越亮越沉
 *   charge  —— 摇手机蓄力的持续升调（和手机端同一条节奏）
 *
 * 首次任意交互解锁 AudioContext；连发时按招式做最小间隔，避免几十个振荡器同时炸。
 */

const MIN_GAP = { punch: 45, slash: 60, boom: 90, laser: 120 };

export class AttackSound {
  constructor({ volume = 0.5 } = {}) {
    this.volume = volume;
    this.ctx = null;
    this.master = null;
    this.noiseBuf = null;
    this.chargeOsc = null;
    this.chargeGain = null;
    this.lastAt = Object.create(null);
    this.enabled = true;

    this._unlock = () => {
      const ctx = this._ensure();
      if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
    };
    for (const type of ['pointerdown', 'mousedown', 'touchstart', 'keydown']) {
      window.addEventListener(type, this._unlock, { capture: true, passive: true });
    }
  }

  _ensure() {
    if (!this.enabled) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) {
        this.enabled = false;
        return null;
      }
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(this.ctx.destination);
      const len = Math.floor(this.ctx.sampleRate * 1.2);
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i += 1) data[i] = Math.random() * 2 - 1;
    }
    return this.ctx;
  }

  _now() {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  /** 单个振荡器：指数扫频 + 指数收尾 */
  _tone({ from, to, dur, gain = 0.2, type = 'sine', delay = 0, attack = 0.006 }) {
    if (!this.ctx) return;
    const t = this._now() + delay;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(Math.max(20, from), t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + Math.min(attack, dur * 0.3));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /** 带通噪声：破空 / 爆炸沙沙声 */
  _noise({ from, to, dur, gain = 0.16, q = 1.2, delay = 0 }) {
    if (!this.ctx || !this.noiseBuf) return;
    const t = this._now() + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = q;
    f.frequency.setValueAtTime(Math.max(60, from), t);
    f.frequency.exponentialRampToValueAtTime(Math.max(60, to), t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.0002, gain), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start(t);
    src.stop(t + dur + 0.02);
  }

  _ready(skill) {
    const ctx = this._ensure();
    if (!ctx) return false;
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    const now = performance.now();
    if (now - (this.lastAt[skill] || 0) < (MIN_GAP[skill] || 60)) return false;
    this.lastAt[skill] = now;
    return true;
  }

  /** 出招音：武器飞出去的那一刻 */
  cast(skill, power = 0.7, grade = 'C') {
    if (!this._ready(skill)) return;
    const p = Math.min(1, Math.max(0.35, power));
    const fierce = grade === 'SS' || grade === 'SSS';
    if (skill === 'punch') {
      // 导弹出膛：金属点击 + 上扬尾焰
      this._tone({ from: 380 + 120 * p, to: 90, dur: 0.14, gain: 0.16, type: 'square' });
      this._noise({ from: 2600, to: 520, dur: 0.17, gain: 0.13 + 0.06 * p, q: 1.8 });
      if (fierce) this._tone({ from: 1200, to: 300, dur: 0.2, gain: 0.08, type: 'triangle', delay: 0.03 });
    } else if (skill === 'slash') {
      // 剑气破空：高频扫到低频，越满蓄力越长
      this._noise({ from: 5200, to: 260, dur: 0.26 + 0.16 * p, gain: 0.15 + 0.1 * p, q: 0.8 });
      this._tone({ from: 900 + 500 * p, to: 140, dur: 0.24 + 0.12 * p, gain: 0.08, type: 'sawtooth' });
    } else if (skill === 'boom') {
      // 如来神掌起手：低沉下压 + 风声
      this._tone({ from: 180, to: 48, dur: 0.38, gain: 0.2, type: 'sine' });
      this._noise({ from: 1100, to: 160, dur: 0.32, gain: 0.14, q: 0.7 });
    } else if (skill === 'laser') {
      // 一阳指：指尖聚能的尖锐升调，击穿声在 impact 里补
      this._tone({ from: 180, to: 1750, dur: 0.2, gain: 0.11, type: 'sawtooth' });
      this._tone({ from: 720, to: 2600, dur: 0.18, gain: 0.07, type: 'triangle', delay: 0.02 });
      this._noise({ from: 900, to: 5000, dur: 0.22, gain: 0.07, q: 2.2 });
    }
  }

  /** 命中音：与具象武器真正打到地面的那一帧对齐 */
  impact(skill, power = 0.7, grade = 'C') {
    if (!this._ready(`hit-${skill}`)) return;
    const p = Math.min(1, Math.max(0.35, power));
    const fierce = grade === 'SS' || grade === 'SSS';
    if (skill === 'boom') {
      // 佛掌落地的沉重轰鸣：爆炸 wav 之外再叠一层低频与碎石沙沙
      this._tone({ from: 120, to: 32, dur: 0.52, gain: 0.24, type: 'sine' });
      this._noise({ from: 720, to: 90, dur: 0.4, gain: 0.16, q: 0.6 });
    } else if (skill === 'laser') {
      // 贯穿：尖锐电击 + 背后的低频冲击
      this._tone({ from: 2400, to: 130, dur: 0.3, gain: 0.16, type: 'sawtooth' });
      this._tone({ from: 160, to: 42, dur: 0.36, gain: 0.16, type: 'sine', delay: 0.02 });
      this._noise({ from: 5200, to: 700, dur: 0.24, gain: 0.12, q: 1.1 });
    } else {
      this._tone({ from: 260 + 160 * p, to: 70, dur: 0.2, gain: 0.18, type: 'triangle' });
      this._noise({ from: 2200, to: 420, dur: 0.16, gain: 0.11 + 0.05 * p, q: 1.3 });
      if (fierce) this._tone({ from: 1500, to: 640, dur: 0.16, gain: 0.07, type: 'sine', delay: 0.02 });
    }
  }

  /** 摇手机蓄力：持续音随进度升调；每 70ms 推一次就平滑跟随 */
  charge(progress = 0) {
    if (!this._ensure()) return;
    const p = Math.min(1, Math.max(0, progress));
    if (!this.chargeOsc) {
      const t = this._now();
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = 'sawtooth';
      o.frequency.value = 120;
      g.gain.value = 0.0001;
      o.connect(g);
      g.connect(this.master);
      o.start(t);
      this.chargeOsc = o;
      this.chargeGain = g;
    }
    const t = this._now();
    this.chargeOsc.frequency.setTargetAtTime(120 + 680 * p, t, 0.05);
    this.chargeGain.gain.setTargetAtTime(0.035 + 0.075 * p, t, 0.05);
  }

  chargeEnd() {
    if (!this.ctx || !this.chargeOsc) return;
    const t = this._now();
    this.chargeGain.gain.setTargetAtTime(0.0001, t, 0.04);
    try {
      this.chargeOsc.stop(t + 0.3);
    } catch {
      /* 已停止 */
    }
    this.chargeOsc = null;
    this.chargeGain = null;
  }
}
