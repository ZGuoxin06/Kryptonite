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
.kc-card { position: absolute; left: 0; bottom: calc(100% + 8px); width: 250px; padding: 12px; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 10px; background: rgba(7, 10, 16, 0.94); backdrop-filter: blur(8px); box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5); }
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
.kc-video canvas.kc-overlay { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; display: none; }
.kc-video.live canvas.kc-overlay { display: block; }
.kc-video > span { font-size: 9px; letter-spacing: 0.12em; color: #3f4654; }
.kc-video.live > span { display: none; }
.kc-move { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 9.5px; color: #6f7787; }
.kc-skill { min-width: 64px; color: #98a0af; white-space: nowrap; }
.kc-bar { position: relative; flex: 1; height: 3px; border-radius: 2px; background: rgba(255, 255, 255, 0.09); overflow: hidden; }
.kc-bar i { position: absolute; inset: 0 auto 0 0; width: 0; border-radius: 2px; background: #e0966a; transition: width 0.18s ease, background 0.18s ease; }
.kc-power { min-width: 30px; text-align: right; color: #d9d2c6; font-variant-numeric: tabular-nums; }
.kc-dbg { margin-top: 6px; min-height: 12px; color: #6f7787; font-size: 9px; letter-spacing: 0.04em; font-variant-numeric: tabular-nums; white-space: pre-line; line-height: 1.55; word-break: break-all; }
.kc-dbg.ok { color: #7fb3a0; }
.kc-dbg.err { color: #e08f7a; }
.kc-actions { display: flex; gap: 8px; margin-top: 9px; }
.kc-actions button { flex: 1; padding: 7px 0; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 8px; background: rgba(255, 255, 255, 0.03); color: #d9d2c6; font: inherit; font-size: 9.5px; letter-spacing: 0.08em; cursor: pointer; }
.kc-actions button:hover { border-color: rgba(255, 255, 255, 0.28); }
.kc-actions button:disabled { opacity: 0.45; cursor: default; }
.kc-actions button.on { color: #f0b68c; border-color: rgba(224, 150, 106, 0.55); }
.kc-note { margin-top: 7px; color: #8c7a5f; font-size: 9px; line-height: 1.6; word-break: break-all; }
.kc-note a { color: #d8a47b; }
.kc-tip { margin-top: 7px; color: #5f6674; font-size: 8.5px; line-height: 1.7; }
`;

const SKILL_NAME = { punch: '拳击', slash: '斩击', boom: '如来神掌', laser: '一阳指' };
const SKILL_COLOR = { punch: '#f2c58a', slash: '#bfe9ff', boom: '#ff9a5e', laser: '#9ff0ff' };
const HAND_COLORS = ['#8fcbb8', '#f2c58a'];
// MediaPipe Hands 21 点骨骼拓扑
const BONES = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];
const PALM_IDX = [0, 5, 9, 13, 17];
const FIST_FINGERS = 3;

function palmCenter(lms) {
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (const idx of PALM_IDX) {
    const p = lms[idx];
    if (!p) continue;
    sx += p.x;
    sy += p.y;
    n += 1;
  }
  return n ? { x: sx / n, y: sy / n } : null;
}

function handednessChar(arr) {
  const c = arr && arr[0] && arr[0].categoryName;
  if (!c) return '';
  if (c === 'Left') return 'L';
  if (c === 'Right') return 'R';
  return String(c).slice(0, 1);
}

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
        <div class="kc-video mirror"><video muted playsinline></video><canvas class="kc-overlay"></canvas><span>预览关闭</span></div>
        <div class="kc-move">
          <span class="kc-skill">待出拳</span>
          <span class="kc-bar"><i></i></span>
          <span class="kc-power">—</span>
        </div>
        <p class="kc-dbg">—</p>
        <div class="kc-actions">
          <button class="kc-toggle" type="button">开启摄像头</button>
          <button class="kc-mirror" type="button">镜像：开</button>
        </div>
        <p class="kc-note"></p>
        <p class="kc-tip">握拳推=拳头连击 · 张掌推=如来神掌<br />竖食指=一阳指 · 拇指食指捏合再捏开=斩击<br />全部从屏幕正面出招，力度看挥动速度<br />摄像头需 HTTPS：首次点“高级 → 继续前往”<br />本机可直接用 http://localhost:5173/ 打开</p>
      </div>
      <button class="kc-chip" type="button"><i></i><span>摄像头体感</span></button>
    `;
    document.body.appendChild(root);

    this.root = root;
    this.card = root.querySelector('.kc-card');
    this.stateEl = root.querySelector('.kc-state');
    this.videoBox = root.querySelector('.kc-video');
    this.video = root.querySelector('video');
    this.overlay = root.querySelector('canvas.kc-overlay');
    this.octx = this.overlay ? this.overlay.getContext('2d') : null;
    this.lastDraw = null;
    this.skillEl = root.querySelector('.kc-skill');
    this.barEl = root.querySelector('.kc-bar i');
    this.powerEl = root.querySelector('.kc-power');
    this.toggleBtn = root.querySelector('.kc-toggle');
    this.mirrorBtn = root.querySelector('.kc-mirror');
    this.noteEl = root.querySelector('.kc-note');
    this.dbgEl = root.querySelector('.kc-dbg');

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
    this.clearOverlay();
  }

  setState(text, kind = '') {
    this.stateEl.textContent = text;
    this.stateEl.className = `kc-state ${kind}`.trim();
  }

  /** 诊断行：模型/代理/性能/手数/候选状态；kind='ok'|'err' 变色 */
  setDiag(text, kind = '') {
    if (!this.dbgEl) return;
    this.dbgEl.textContent = text || '—';
    this.dbgEl.className = `kc-dbg ${kind}`.trim();
  }

  /** 旧接口保留 */
  setGestureDebug(text) {
    this.setDiag(text);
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
      this.skillEl.textContent = '待出拳';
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
    this.setNote(httpsUrl ? { text: '点这里改用 HTTPS 打开（首次选“高级 → 继续前往”）', url: httpsUrl } : null);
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

  /** 预览叠加层：21 点 + 骨骼 + 掌心/朝向 + 手势候选（每帧复用同一 canvas，不建 DOM） */
  drawHands({ hands = [], handedness = [], states = [] } = {}) {
    const canvas = this.overlay;
    if (!canvas || !this.octx) return;
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    if (!cw || !ch) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const bw = Math.round(cw * dpr);
    const bh = Math.round(ch * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    const ctx = this.octx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    // object-fit: cover 映射（视频帧 → 预览块），镜像与预览一致
    const vw = this.video.videoWidth || 640;
    const vh = this.video.videoHeight || 480;
    const scale = Math.max(cw / vw, ch / vh);
    const dw = vw * scale;
    const dh = vh * scale;
    const ox = (cw - dw) / 2;
    const oy = (ch - dh) / 2;
    const map = (p) => {
      let x = ox + (p.x || 0) * dw;
      const y = oy + (p.y || 0) * dh;
      if (this.mirror) x = cw - x; // 预览是镜像的，叠加层在坐标里镜像（文字不翻）
      return [x, y];
    };

    const draw = [];
    for (let i = 0; i < hands.length; i += 1) {
      const lms = hands[i];
      if (!lms || lms.length < 21) continue;
      draw.push({
        lms,
        color: HAND_COLORS[i % HAND_COLORS.length],
        label: handednessChar(handedness && handedness[i]),
        state: states[i] || null,
      });
    }
    if (!draw.length) {
      this.lastDraw = { t: performance.now(), n: 0, hands: [] };
      return;
    }

    for (const h of draw) {
      // 骨骼
      ctx.strokeStyle = h.color;
      ctx.globalAlpha = 0.75;
      ctx.lineWidth = 1.4;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const [a, b] of BONES) {
        if (!h.lms[a] || !h.lms[b]) continue;
        const [ax, ay] = map(h.lms[a]);
        const [bx, by] = map(h.lms[b]);
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;

      // 关节（腕 + 指尖略大）
      for (let k = 0; k < 21; k += 1) {
        if (!h.lms[k]) continue;
        const [x, y] = map(h.lms[k]);
        const big = k === 0 || k === 4 || k === 8 || k === 12 || k === 16 || k === 20;
        ctx.fillStyle = k === 0 ? '#ffffff' : h.color;
        ctx.beginPath();
        ctx.arc(x, y, big ? 2.2 : 1.3, 0, Math.PI * 2);
        ctx.fill();
      }

      // 掌心中心 + 朝向（腕 → 中指根）
      const pc = palmCenter(h.lms);
      const anchor = pc ? map(pc) : [10, 12];
      if (pc && h.lms[9] && h.lms[0]) {
        const [wx, wy] = map(h.lms[0]);
        const [mx, my] = map(h.lms[9]);
        const len = Math.hypot(mx - wx, my - wy) || 1;
        ctx.strokeStyle = h.color;
        ctx.globalAlpha = 0.9;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(anchor[0], anchor[1]);
        ctx.lineTo(anchor[0] + ((mx - wx) / len) * 18, anchor[1] + ((my - wy) / len) * 18);
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillStyle = h.color;
        ctx.beginPath();
        ctx.arc(anchor[0], anchor[1], 2.6, 0, Math.PI * 2);
        ctx.fill();
      }

      // 候选标注：拳（蓄力环）/ 推 / 已炸 + 左右手
      const st = h.state;
      ctx.font = '9px Consolas, monospace';
      ctx.textAlign = 'left';
      let note = '';
      if (st) {
        if (st.pushActive) note = '推!';
        else if (st.latched) note = '已炸';
        else if (st.curled >= FIST_FINGERS) note = '拳';
      }
      if (h.label) {
        ctx.fillStyle = h.color;
        ctx.fillText(h.label, anchor[0] + 5, anchor[1] - 6);
      }
      if (note) {
        ctx.fillStyle = note === '推!' ? '#ffb27a' : note === '拳' ? '#ffd9a0' : '#ff9a5e';
        ctx.fillText(note, anchor[0] + 5, anchor[1] + 10);
      }
      if (st && st.curled >= FIST_FINGERS && st.holdMs > 0) {
        const frac = Math.min(1, st.holdMs / 180);
        ctx.strokeStyle = '#ffd9a0';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(anchor[0], anchor[1], 9, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
        ctx.stroke();
      }
    }

    this.lastDraw = {
      t: performance.now(),
      n: draw.length,
      hands: draw.map((h) => ({
        label: h.label,
        wrist: h.lms[0] ? map(h.lms[0]) : null,
        fist: !!(h.state && h.state.curled >= FIST_FINGERS),
        push: !!(h.state && h.state.pushActive),
        metric: h.state ? +(h.state.metric || 0).toFixed(2) : 0,
      })),
    };
  }

  /** 清空叠加层（关面板 / 关摄像头 / 无手时调用） */
  clearOverlay() {
    if (!this.overlay || !this.octx) return;
    this.octx.setTransform(1, 0, 0, 1, 0, 0);
    this.octx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    this.lastDraw = null;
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
    this.clearOverlay();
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
