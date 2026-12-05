/**
 * 手机体感通道（骨架）。
 * 手机端通过 WebSocket 发送 { skill, power }，电脑端在此接收。
 * 协议：ws://<host>:8787
 */
export class MotionProvider {
  constructor(url, onAction) {
    this.name = '手机体感';
    this.available = false;
    this.url = url;
    this.onAction = onAction;
    this.ws = null;
  }

  enable() {
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        this.available = ok;
        resolve(ok);
      };

      try {
        const ws = new WebSocket(this.url);
        this.ws = ws;
        const timer = window.setTimeout(() => {
          ws.close();
          done(false);
        }, 1600);

        ws.onopen = () => {
          window.clearTimeout(timer);
          done(true);
        };
        ws.onerror = () => {
          window.clearTimeout(timer);
          done(false);
        };
        ws.onclose = () => {
          this.available = false;
        };
        ws.onmessage = (ev) => {
          try {
            const data = JSON.parse(String(ev.data));
            if (data.skill === 'punch' || data.skill === 'slash' || data.skill === 'boom') {
              const power = Math.min(1, Math.max(0, Number(data.power) || 1));
              this.onAction(data.skill, power);
            }
          } catch {
            /* 忽略非法消息 */
          }
        };
      } catch {
        done(false);
      }
    });
  }

  disable() {
    if (this.ws) this.ws.close();
    this.ws = null;
    this.available = false;
  }
}
