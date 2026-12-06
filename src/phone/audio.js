/**
 * 手机端音效（WebAudio 合成，零资源文件）。
 *
 * 为什么要音效：摇手机蓄力如果只有画面，反馈会“发空”；加一条随蓄力升调的持续音，
 * 再叠每一下摇动的短促高频点击，手上和耳朵上同时有“在攒劲”的感觉。
 *
 * 首次触摸/点击时 unlock()，之后：
 *   chargeStart() → 开持续音；setCharge(p) → 升调；chargeStop() → 收
 *   slash(p) / punch(p) / palm(p) / hit(kind, p) → 一次性音
 */

export class PhoneAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noiseBuf = null;
    this.charge = null;
    this.enabled = true;
  }

  unlock() {
    if (!this.enabled) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) {
      this.enabled = false;
      return;
    }
    if (!this.ctx) {
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.55;
      this.master.connect(this.ctx.destination);
      this.noiseBuf = this._makeNoise(this.ctx);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  _makeNoise(ctx) {
    const len = Math.floor(ctx.sampleRate * 1.2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) data[i] = Math.random() * 2 - 1;
    return buf;
  }

  _now() {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  /* ---------------- 蓄力持续音 ---------------- */

  chargeStart() {
    if (!this.ctx || this.charge) return;
    const t = this._now();
    const osc = this.ctx.createOscillator();
    const sub = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    sub.type = 'sine';
    osc.frequency.value = 110;
    sub.frequency.value = 55;
    filter.type = 'lowpass';
    filter.frequency.value = 800;
    filter.Q.value = 6;
    gain.gain.value = 0;
    osc.connect(filter);
    sub.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    osc.start(t);
    sub.start(t);
    gain.gain.linearRampToValueAtTime(0.05, t + 0.08);
    this.charge = { osc, sub, filter, gain };
  }

  /** p 0–1：音高、滤波、音量一起往上推 */
  setCharge(p) {
    const c = this.charge;
    if (!c || !this.ctx) return;
    const k = Math.min(1, Math.max(0, p));
    const t = this._now();
    c.osc.frequency.setTargetAtTime(110 + 520 * k, t, 0.05);
    c.sub.frequency.setTargetAtTime(55 + 190 * k, t, 0.06);
    c.filter.frequency.setTargetAtTime(700 + 4200 * k, t, 0.05);
    c.gain.gain.setTargetAtTime(0.05 + 0.085 * k, t, 0.06);
  }

  chargeStop() {
    const c = this.charge;
    if (!c || !this.ctx) return;
    this.charge = null;
    const t = this._now();
    c.gain.gain.cancelScheduledValues(t);
    c.gain.gain.setTargetAtTime(0, t, 0.04);
    try {
      c.osc.stop(t + 0.3);
      c.sub.stop(t + 0.3);
    } catch {
      /* 已停止 */
    }
  }

  /** 每摇一下：高频短点击，音高跟着蓄力走 */
  shake(level = 0) {
    if (!this.ctx) return;
    const t = this._now();
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'triangle';
    o.frequency.value = 620 + 700 * Math.min(1, level);
    g.gain.value = 0;
    o.connect(g);
    g.connect(this.master);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.1, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
    o.start(t);
    o.stop(t + 0.1);
  }

  /* ---------------- 一次性音 ---------------- */

  _burst({ freq = 900, end = 160, dur = 0.24, gain = 0.2, type = 'sawtooth', delay = 0 } = {}) {
    if (!this.ctx) return;
    const t = this._now() + delay;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(30, end), t + dur);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  _noise({ dur = 0.3, gain = 0.16, from = 3200, to = 240, q = 1.2 } = {}) {
    if (!this.ctx || !this.noiseBuf) return;
    const t = this._now();
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = q;
    filter.frequency.setValueAtTime(from, t);
    filter.frequency.exponentialRampToValueAtTime(Math.max(80, to), t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.master);
    src.start(t);
    src.stop(t + dur + 0.02);
  }

  /** 斩击：一道从高到低的破空声，蓄力越满越长越响 */
  slash(p = 0.5) {
    this._noise({ dur: 0.22 + 0.2 * p, gain: 0.12 + 0.16 * p, from: 4200, to: 180, q: 0.9 });
    this._burst({ freq: 700 + 500 * p, end: 120, dur: 0.26 + 0.14 * p, gain: 0.08 + 0.1 * p, type: 'sawtooth' });
  }

  /** 拳击：闷实的低频撞击 + 一点金属噪声（导弹出膛） */
  punch(p = 0.6) {
    this._burst({ freq: 220 + 120 * p, end: 60, dur: 0.16, gain: 0.18, type: 'square' });
    this._noise({ dur: 0.12, gain: 0.1 + 0.06 * p, from: 1800, to: 400, q: 1.6 });
  }

  /** 掌击：更沉、更长，像一掌拍下来 */
  palm(p = 0.8) {
    this._burst({ freq: 150, end: 42, dur: 0.45, gain: 0.24, type: 'sine' });
    this._noise({ dur: 0.34, gain: 0.12 * p + 0.06, from: 900, to: 120, q: 0.7 });
  }

  /** 一阳指：指尖聚能的上扬电音，和桌面激光是同一套语汇 */
  laser(p = 0.9) {
    this._burst({ freq: 220 + 200 * p, end: 2400, dur: 0.24, gain: 0.12, type: 'sawtooth' });
    this._burst({ freq: 760, end: 2800, dur: 0.19, gain: 0.06, type: 'triangle', delay: 0.02 });
    this._noise({ dur: 0.26, gain: 0.08, from: 1200, to: 5200, q: 2 });
  }

  /** 命中回执：轻脆一下，确认这一击打实了；高评级再叠一层亮泛音 */
  hit(kind, p = 0.6, grade = 'C') {
    if (kind === 'boom') {
      this.palm(p);
    } else if (kind === 'laser') {
      this._burst({ freq: 2600, end: 160, dur: 0.28, gain: 0.14, type: 'sawtooth' });
      this._noise({ dur: 0.2, gain: 0.08, from: 4800, to: 800, q: 1.1 });
    } else if (kind === 'slash') {
      this._burst({ freq: 1400, end: 900, dur: 0.1, gain: 0.08, type: 'triangle' });
    } else {
      this._burst({ freq: 900, end: 700, dur: 0.08, gain: 0.06, type: 'triangle' });
    }
    if (grade === 'SS' || grade === 'SSS') {
      this._burst({ freq: 1800, end: 1200, dur: 0.12, gain: 0.05, type: 'sine' });
    }
  }
}
