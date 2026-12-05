/**
 * 桌面端「摄像头体感」面板（左下角胶囊，展开显示预览窗与状态）。
 * 样式自注入，不改 style.css；预览默认镜像。
 */
const CSS = `
.kc-cam { position: fixed; left: 16px; bottom: 64px; z-index: 20; font-family: var(--mono, Consolas, monospace); color: var(--ink, #e9e3d8); font-size: 10px; letter-spacing: 0.06em; }
.kc-chip { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 999px; background: rgba(7, 10, 16, 0.82); color: #8c93a3; cursor: pointer; font: inherit; letter-spacing: inherit; backdrop-filter: blur(6px); transition: color 0.2s, border-color 0.2s; }
.kc-chip:hover { color: var(--ink, #e9e3d8); border-color: rgba(255, 255, 255, 0.24); }
.kc-chip i { width: 6px; height: 6px; border-radius: 50%; background: #6f7787; display: block; transition: background 0.2s; }
.kc-cam.on .kc-chip { color: #cfe8df; border-color: rgba(78, 143, 124, 0.6); }
.kc-cam.on .kc-chip i { background: var(--mint, #4e8f7c); box-shadow: 0 0 8px var(--mint, #4e8f7c); }
.kc-card { position: absolute; left: 0; bottom: calc(100% + 8px); width: 236px; padding: 12px; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 10px; background: rgba(7, 10, 16, 0.94); backdrop-filter: blur(8px); box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5); }
.kc-card.hide { display: none; }
.kc-head { display: flex; align-items: center; justify-content: space-between; color: #d9d2c6; font-size: 10.5px; }
.kc-head button { background: none; border: 0; color: #6f7787; font-size: 15px; line-height: 1; cursor: pointer; padding: 0 2px; }
.kc-head button:hover { color: var(--ink, #e9e3d8); }
.kc-state { margin-top: 8px; color: #8c93a3; line-height: 1.5; min-height: 14px; }
.kc-state.ok { color: #8fcbb8; }
.kc-state.warn { color: #c9a06a; }
.kc-state.err { color: #e08f7a; }
.kc-video { position: relative; margin-top: 8px; height: 132px; border-radius: 8px; overflow: hidden; background: #0a0e15; display: flex; align-items: center; justify-content: center; }
.kc-video video { width: 100%; height: 100%; object-fit: cover; display: none; }
.kc-video.live video { display: block; }
.kc-video.mirror video { transform: scaleX(-1); }
.kc-video > span { font-size: 9px; letter-spacing: 0.12em; color: #3f4654; }
.kc-video.live > span { display: none; }
.kc-move { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 9.5px; color: #6f7787; }
.kc-skill { min-width: 64px; color: #98a0af; white-space: nowrap; }
.kc-bar { position: relative; flex: 1; height: 3px; border-radius: 2px; background: rgba(255, 255, 255, 0.09); overflow: hidden; }
.kc-bar i { position: absolute; inset: 0 auto 0 0; width: 0; border-radius: 2px; background: #e0966a; transition: width 0.18s ease, background 0.18s ease; }
.kc-power { min-width: 30px; text-align: right; color: #d9d2c6; font-variant-numeric: tabular-nums; }
.kc-actions { display: flex; gap: 8px; margin-top: 9px; }
.kc-actions button { flex: 1; padding: 7px 0; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 8px; background: rgba(255, 255, 255, 0.03); color: #d9d2c6; font: inherit; font-size: 9.5px; letter-spacing: 0.08em; cursor: pointer; }
.kc-actions button:hover { border-color: rgba(255, 255, 255, 0.28); }
.kc-actions button:disabled { opacity: 0.45; cursor: default; }
.kc-actions button.on { color: #f0b68c; border-color: rgba(224, 150, 106, 0.55); }
.kc-note { margin-top: 7px; color: #8c7a5f; font-size: 9px; line-height: 1.6; word-break: break-all; }
.kc-note a { color: #d8a47b; }
.kc-tip { margin-top: 7px; color: #5f6674; font-size: 8.5px; line-height: 1.7; }
`;

const SKILL_NAME = { punch: '拳击', slash: '斩击', boom: '爆炸' };
const SKILL_COLOR = { punch: '#f2c58a', slash: '#bfe9ff', boom: '#ff9a5e' };

export class CameraPanel {
  constructor({ onToggle } = {}) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    this.onToggle = onToggle || (() => {});
    this.mirror = true;
    this.build();
  }

  build() {
    const root = document.createElement('div');
    root.className = 'kc-cam';
    root.innerHTML = `
      <div class="kc-card hide" role="dialog" aria-label="摄像头体感">
        <div class="kc-head">
          <span>摄像头体感</span>
          <button class="kc-close" type="button" title="收起">×</button>
        </div>
        <p class="kc-state">未开启</p>
        <div class="kc-video mirror"><video muted playsinline></video><span>预览关闭</span></div>
        <div class="kc-move">
          <span class="kc-skill">待挥臂</span>
          <span class="kc-bar"><i></i></span>
          <span class="kc-power">—</span>
        </div>
        <div class="kc-actions">
          <button class="kc-toggle" type="button">开启摄像头</button>
          <button class="kc-mirror" type="button">镜像：开</button>
        </div>
        <p class="kc-note"></p>
        <p class="kc-tip">推 = 拳 · 横/竖 = 斩 · 回收 = 爆<br />摄像头体感需 HTTPS 打开本页（5174）<br />手机手柄与键鼠不受影响</p>
      </div>
      <button class="kc-chip" type="button"><i></i><span>摄像头体感</span></button>
    `;
    document.body.appendChild(root);

    this.root = root;
    this.card = root.querySelector('.kc-card');
    this.stateEl = root.querySelector('.kc-state');
    this.videoBox = root.querySelector('.kc-video');
    this.video = root.querySelector('video');
    this.skillEl = root.querySelector('.kc-skill');
    this.barEl = root.querySelector('.kc-bar i');
    this.powerEl = root.querySelector('.kc-power');
    this.toggleBtn = root.querySelector('.kc-toggle');
    this.mirrorBtn = root.querySelector('.kc-mirror');
    this.noteEl = root.querySelector('.kc-note');

    root.querySelector('.kc-chip').addEventListener('click', () => this.open());
    root.querySelector('.kc-close').addEventListener('click', () => this.close());
    this.toggleBtn.addEventListener('click', () => this.onToggle());
    this.mirrorBtn.addEventListener('click', () => this.setMirror(!this.mirror));
  }

  get videoEl() {
    return this.video;
  }

  open() {
    this.card.classList.remove('hide');
  }

  close() {
    this.card.classList.add('hide');
  }

  setState(text, kind = '') {
    this.stateEl.textContent = text;
    this.stateEl.className = `kc-state ${kind}`.trim();
  }

  setBusy(busy) {
    this.toggleBtn.disabled = busy;
    if (busy) this.toggleBtn.textContent = '加载中…';
  }

  setRunning(running) {
    this.root.classList.toggle('on', running);
    this.toggleBtn.disabled = false;
    this.toggleBtn.classList.toggle('on', running);
    this.toggleBtn.textContent = running ? '关闭摄像头' : '开启摄像头';
    if (!running) {
      this.skillEl.textContent = '待挥臂';
      this.barEl.style.width = '0';
      this.powerEl.textContent = '—';
    }
  }

  setMirror(on) {
    this.mirror = !!on;
    this.videoBox.classList.toggle('mirror', this.mirror);
    this.mirrorBtn.textContent = `镜像：${this.mirror ? '开' : '关'}`;
  }

  /** 显示错误并可选给出 HTTPS 链接 */
  fail(text, httpsUrl = '') {
    this.setState(text, 'err');
    this.setNote(httpsUrl ? { text: '点这里改用 HTTPS 打开本页', url: httpsUrl } : null);
  }

  setNote(note) {
    this.noteEl.textContent = '';
    if (!note) return;
    if (note.url) {
      const a = document.createElement('a');
      a.href = note.url;
      a.textContent = note.text || note.url;
      this.noteEl.appendChild(a);
    } else {
      this.noteEl.textContent = note.text || String(note);
    }
  }

  async attach(stream) {
    this.video.srcObject = stream;
    this.videoBox.classList.add('live');
    try {
      await this.video.play();
    } catch {
      /* 浏览器策略下 play 可能被延后，画面仍会出 */
    }
  }

  detach() {
    try {
      this.video.pause();
      this.video.srcObject = null;
    } catch {
      /* ignore */
    }
    this.videoBox.classList.remove('live');
  }

  showMove({ skill, power }) {
    const pct = Math.round((power || 0) * 100);
    this.skillEl.textContent = SKILL_NAME[skill] || skill;
    this.skillEl.style.color = SKILL_COLOR[skill] || '';
    this.barEl.style.width = `${pct}%`;
    this.barEl.style.background = SKILL_COLOR[skill] || '#e0966a';
    this.powerEl.textContent = `${pct}%`;
  }
}
