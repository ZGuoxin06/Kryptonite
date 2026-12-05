import { PhonePanel } from '../ui/PhonePanel.js';

/**
 * 手机手柄桥（桌面端）。
 * SSE 订阅 /api/events 收手机动作 → 复用现有技能 / 堆叠管线；
 * 技能命中后经 /api/hit 回推手机触发震动与闪光。
 * 只读取鼠标当前瞄准方向，不拦截任何鼠标事件。
 */
const STALE_MS = 4000;
const GAP = { punch: 90, slash: 110, boom: 180, stack: 50 };

export class PhoneRemote {
  constructor(game) {
    this.game = game;
    this.panel = new PhonePanel();
    this.phones = new Map();
    this.lastAt = Object.create(null);
    this.pending = null;
    this.usingPhoneSource = false;
    this.es = null;

    game.bus.on('impact', ({ skill, power }) => this.onImpact(skill, power));
    this.timer = window.setInterval(() => this.sweep(), 1000);
  }

  start() {
    if (this.es) return;
    const id = `desk-${Math.random().toString(36).slice(2, 8)}`;
    const es = new EventSource(`/api/events?role=desktop&id=${id}`);
    this.es = es;
    es.onopen = () => this.panel.setBridge(true);
    es.onerror = () => this.panel.setBridge(false);
    es.onmessage = (ev) => {
      let msg = null;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      this.handle(msg);
    };
  }

  handle(msg) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'phone') {
      const { phoneId, action } = msg;
      if (!phoneId || !action) return;
      this.touch(phoneId);
      this.dispatch(phoneId, action);
      return;
    }

    if (msg.type === 'phone-status') {
      if (msg.online) {
        this.touch(msg.phoneId, msg.label);
      } else if (msg.phoneId) {
        this.phones.delete(msg.phoneId);
        this.panel.offPhone(msg.phoneId);
        this.refreshSource();
      }
    }
  }

  touch(phoneId, label) {
    const first = !this.phones.has(phoneId);
    const prev = this.phones.get(phoneId);
    this.phones.set(phoneId, { lastSeen: performance.now(), label: label || prev?.label || '' });
    if (!first) return;

    this.panel.onPhone(phoneId);
    this.panel.setBridge(true);
    this.game.hud.setSource('手机体感', true);
    this.game.hud.setHint('手机已连接，推 = 拳 · 横挥 = 斩 · 回收 = 爆');
    this.usingPhoneSource = true;
  }

  sweep() {
    const now = performance.now();
    for (const [id, info] of this.phones) {
      if (now - info.lastSeen > STALE_MS) {
        this.phones.delete(id);
        this.panel.offPhone(id);
      }
    }
    this.refreshSource();
  }

  refreshSource() {
    if (this.phones.size > 0 || !this.usingPhoneSource) return;
    this.usingPhoneSource = false;
    this.game.hud.setSource('键鼠', true);
    this.game.hud.setHint('手机掉线了，已切回键鼠');
  }

  dispatch(phoneId, action) {
    const kind = String(action.kind || '');
    if (kind !== 'punch' && kind !== 'slash' && kind !== 'boom' && kind !== 'stack') return;

    const now = performance.now();
    const gap = GAP[kind] || 80;
    if (now - (this.lastAt[kind] || 0) < gap) return;
    this.lastAt[kind] = now;

    const power = Math.min(1, Math.max(0.2, Number(action.power) || 1));
    const game = this.game;
    const dir = game.pointer.pointerDir();

    if (kind === 'stack') {
      const before = game.ledger.get('surface');
      game.stack(dir);
      if (game.ledger.get('surface') > before) this.report(phoneId, 'mold', 0.4);
      return;
    }

    this.pending = { phoneId, skill: kind };
    try {
      game.cast(kind, dir, power);
    } finally {
      this.pending = null;
    }
  }

  onImpact(skill, power) {
    const pending = this.pending;
    if (!pending || pending.skill !== skill) return;
    this.pending = null;
    this.report(pending.phoneId, skill, power);
  }

  report(phoneId, skill, power) {
    this.panel.bumpHit();
    fetch('/api/hit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phoneId, skill, power }),
      keepalive: true,
    }).catch(() => {});
  }
}
