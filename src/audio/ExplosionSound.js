/** 爆炸音效：首次交互解锁 AudioContext，支持多次叠加播放。 */
export class ExplosionSound {
  constructor(src = new URL('../../assets/audio/explosion.wav', import.meta.url).href, { volume = 0.6 } = {}) {
    this.src = src;
    this.volume = volume;
    this.ctx = null;
    this.buffer = null;
    this.plays = 0;
    this.error = null;
    this._data = null;
    this._decoding = null;

    this._unlock = () => {
      const ctx = this._ensureCtx();
      if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
    };
    for (const type of ['pointerdown', 'mousedown', 'touchstart', 'keydown']) {
      window.addEventListener(type, this._unlock, { capture: true, passive: true });
    }

    fetch(this.src)
      .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        this._data = data;
        if (this.ctx) this._decode();
      })
      .catch((err) => {
        this.error = err;
        console.warn('[explosion] 音效加载失败', err);
      });
  }

  _ensureCtx() {
    if (!this.ctx) {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return null;
      this.ctx = new Ctor();
    }
    if (this._data) this._decode();
    return this.ctx;
  }

  _decode() {
    if (!this.ctx || !this._data || this.buffer) return Promise.resolve();
    if (this._decoding) return this._decoding;
    this._decoding = this.ctx
      .decodeAudioData(this._data.slice(0))
      .then((buf) => {
        this.buffer = buf;
      })
      .catch((err) => {
        this.error = err;
        console.warn('[explosion] 音效解码失败', err);
      })
      .finally(() => {
        this._decoding = null;
      });
    return this._decoding;
  }

  play(power = 1) {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    const p = Math.min(1, Math.max(0.4, power));
    const fire = () => {
      if (!this.buffer) return;
      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      source.buffer = this.buffer;
      gain.gain.value = this.volume * (0.82 + 0.18 * p);
      source.connect(gain).connect(ctx.destination);
      source.start();
      this.plays += 1;
    };
    if (this.buffer) fire();
    else if (this._data) this._decode().then(fire);
  }
}