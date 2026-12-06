/**
 * 桌面端「手机手柄」入口卡片（右下角胶囊，展开显示二维码与连接状态）。
 * 样式自注入，不改 style.css；二维码脚本 vendor/qrcode.js 按需加载。
 */
const CSS = `
.kp-phone { position: fixed; right: 16px; bottom: 64px; z-index: 20; font-family: var(--mono, Consolas, monospace); color: var(--ink, #e9e3d8); font-size: 10px; letter-spacing: 0.06em; }
.kp-chip { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 999px; background: rgba(7, 10, 16, 0.82); color: #8c93a3; cursor: pointer; font: inherit; letter-spacing: inherit; backdrop-filter: blur(6px); transition: color 0.2s, border-color 0.2s; }
.kp-chip:hover { color: var(--ink, #e9e3d8); border-color: rgba(255, 255, 255, 0.24); }
.kp-chip i { width: 6px; height: 6px; border-radius: 50%; background: #6f7787; display: block; transition: background 0.2s; }
.kp-phone.on .kp-chip { color: #cfe8df; border-color: rgba(78, 143, 124, 0.6); }
.kp-phone.on .kp-chip i { background: var(--mint, #4e8f7c); box-shadow: 0 0 8px var(--mint, #4e8f7c); }
.kp-card { position: absolute; right: 0; bottom: calc(100% + 8px); width: 220px; padding: 12px; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 10px; background: rgba(7, 10, 16, 0.94); backdrop-filter: blur(8px); box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5); }
.kp-card.hide { display: none; }
.kp-head { display: flex; align-items: center; justify-content: space-between; color: #d9d2c6; font-size: 10.5px; }
.kp-head button { background: none; border: 0; color: #6f7787; font-size: 15px; line-height: 1; cursor: pointer; padding: 0 2px; }
.kp-head button:hover { color: var(--ink, #e9e3d8); }
.kp-state { margin-top: 8px; color: #8c93a3; }
.kp-state.ok { color: #8fcbb8; }
.kp-qr { margin: 10px auto 6px; width: 140px; height: 140px; display: flex; align-items: center; justify-content: center; background: #f5f1e8; border-radius: 6px; overflow: hidden; }
.kp-qr.hide { display: none; }
.kp-qr img { width: 132px; height: 132px; image-rendering: pixelated; }
.kp-url { color: #d8a47b; word-break: break-all; font-size: 9.5px; text-align: center; line-height: 1.5; }
.kp-tip { margin-top: 8px; color: #5f6674; font-size: 9px; line-height: 1.7; }
.kp-hit { margin-top: 6px; color: #6f7787; font-size: 9px; text-align: right; font-variant-numeric: tabular-nums; }
`;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`load failed: ${src}`));
    document.head.appendChild(script);
  });
}

export class PhonePanel {
  constructor() {
    this.phones = new Set();
    this.bridge = false;
    this.hits = 0;
    this.qrPromise = null;

    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    this.build();
    this.refresh();
  }

  build() {
    const root = document.createElement('div');
    root.className = 'kp-phone';
    root.innerHTML = `
      <div class="kp-card hide" role="dialog" aria-label="手机手柄">
        <div class="kp-head">
          <span>手机手柄</span>
          <button class="kp-close" type="button" title="收起">×</button>
        </div>
        <p class="kp-state">手机未连接 · 同一 Wi-Fi</p>
        <div class="kp-qr"><img alt="手机手柄二维码" width="132" height="132" /></div>
        <p class="kp-url">加载中…</p>
        <p class="kp-tip">推 = 拳 · 横/竖 = 斩 · 回收 = 爆<br />点 = 捏 · 长按 = 蓄力爆<br />挥得越快，破坏越强<br />首次打开：警告页「高级 → 继续前往」</p>
        <p class="kp-hit">命中 0</p>
      </div>
      <button class="kp-chip" type="button"><i></i><span>手机手柄</span></button>
    `;
    document.body.appendChild(root);

    this.root = root;
    this.card = root.querySelector('.kp-card');
    this.chipLabel = root.querySelector('.kp-chip span');
    this.stateEl = root.querySelector('.kp-state');
    this.urlEl = root.querySelector('.kp-url');
    this.qrBox = root.querySelector('.kp-qr');
    this.imgEl = root.querySelector('.kp-qr img');
    this.hitEl = root.querySelector('.kp-hit');

    root.querySelector('.kp-chip').addEventListener('click', () => this.toggle());
    root.querySelector('.kp-close').addEventListener('click', () => this.toggle(false));
  }

  toggle(open = this.card.classList.contains('hide')) {
    this.card.classList.toggle('hide', !open);
    if (open) this.ensureQr();
  }

  ensureQr() {
    if (this.qrPromise) return this.qrPromise;
    this.qrPromise = (async () => {
      try {
        await loadScript('./vendor/qrcode.js');
        const res = await fetch('./api/net');
        const data = await res.json();
        const ip = (data && data.preferred) || location.hostname;
        // 优先级：受信任公网隧道 > 局域网自签 HTTPS > http 兜底
        const tunnel = String((data && data.publicUrl) || '').trim().replace(/\/$/, '');
        const secure = !!(data && data.https === true && Number(data.httpsPort));
        if (!tunnel && !secure) throw new Error('HTTPS 未就绪');
        const url = tunnel
          ? `${tunnel}/phone.html`
          : `https://${ip}:${data.httpsPort}/phone.html`;
        this.urlEl.textContent = url;
        const tipEl = this.root.querySelector('.kp-tip');
        if (tipEl) {
          tipEl.innerHTML = tunnel
            ? '推 = 拳 · 横/竖 = 斩 · 回收 = 爆<br />点 = 捏 · 长按 = 蓄力爆<br />挥得越快，破坏越强<br />已启用受信任 HTTPS · 扫码即用，无需证书设置'
            : '推 = 拳 · 横/竖 = 斩 · 回收 = 爆<br />点 = 捏 · 长按 = 蓄力爆<br />挥得越快，破坏越强<br />首次打开：警告页「高级 → 继续前往」';
        }
        const qr = window.qrcode(0, 'M');
        qr.addData(url);
        qr.make();
        this.imgEl.src = qr.createDataURL(4, 2);
        this.imgEl.alt = `手机打开 ${url}`;
      } catch {
        // 绝不能给出 http://localhost/phone.html —— 手机打开的是它自己的 localhost，必然连不上。
        this.urlEl.textContent = 'HTTPS 地址获取失败：请确认服务已启动后刷新页面';
        this.qrBox.classList.add('hide');
      }
    })();
    return this.qrPromise;
  }

  setBridge(ok) {
    this.bridge = ok;
    this.refresh();
  }

  onPhone(id) {
    this.phones.add(id);
    this.refresh();
  }

  offPhone(id) {
    this.phones.delete(id);
    this.refresh();
  }

  bumpHit() {
    this.hits += 1;
    this.hitEl.textContent = `命中 ${this.hits}`;
  }

  refresh() {
    const n = this.phones.size;
    this.root.classList.toggle('on', n > 0);
    this.chipLabel.textContent = n > 0 ? `手机 ${n} 台` : '手机手柄';
    this.stateEl.textContent = !this.bridge
      ? '桌面服务未连接'
      : n > 0
        ? `已连接 ${n} 台 · 出招吧`
        : '手机未连接 · 同一 Wi-Fi 扫码';
    this.stateEl.classList.toggle('ok', this.bridge && n > 0);
  }
}
