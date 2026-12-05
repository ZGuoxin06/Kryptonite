/** DOM HUD：生态值、粘土存量、输入源、技能冷却 */
export class Hud {
  constructor(handlers) {
    this.ecoBar = document.querySelector('#eco-bar');
    this.ecoVal = document.querySelector('#eco-val');
    this.clayVal = document.querySelector('#clay-val');
    this.srcChip = document.querySelector('#src-chip');
    this.srcLabel = document.querySelector('#src-label');
    this.hint = document.querySelector('#cursor-hint');
    this.hintTimer = 0;
    this.skillButtons = new Map();
    this.brushVal = document.querySelector('#brush-val');
    this.brushDot = document.querySelector('#brush-dot');

    document.querySelectorAll('.skill').forEach((btn) => {
      const skill = btn.dataset.skill;
      this.skillButtons.set(skill, btn);
      btn.addEventListener('click', () => {
        this.activateSkill(skill);
        handlers.onSkill(skill);
      });
    });

    // @deprecated 视觉占位：捏/砸/看尚未接入玩法状态，实际动作由输入通道决定。
    // 保留协作者 UI 意图，待 W5 决定接模式机或移除；不在本次接口清理中删 UI。
    this.modeButtons = Array.from(document.querySelectorAll('.mode'));
    for (const btn of this.modeButtons) {
      btn.addEventListener('click', () => {
        for (const b of this.modeButtons) b.classList.remove('on');
        btn.classList.add('on');
      });
    }

    // 笔刷范围：按钮 / 滚轮 / [ ] 键最终都走同一个 onBrush(delta)
    const brushDown = document.querySelector('#btn-brush-down');
    const brushUp = document.querySelector('#btn-brush-up');
    if (brushDown) brushDown.addEventListener('click', () => handlers.onBrush(-0.015));
    if (brushUp) brushUp.addEventListener('click', () => handlers.onBrush(0.015));

    document.querySelector('#btn-input').addEventListener('click', handlers.onInputCycle);
    document.querySelector('#btn-reset').addEventListener('click', handlers.onReset);
  }

  setBrush(angle) {
    const a = Number(angle);
    if (this.brushVal) this.brushVal.textContent = a.toFixed(3);
    // HUD 小圆点同步缩放，即使指针不在星球上也能看到当前笔刷尺寸
    if (this.brushDot) {
      const size = 8 + (a / 0.32) * 20;
      this.brushDot.style.width = `${size}px`;
      this.brushDot.style.height = `${size}px`;
    }
  }

  setEco(value) {
    this.ecoBar.style.width = `${Math.round(value)}%`;
    this.ecoVal.textContent = String(Math.round(value));
  }

  setClay(value) {
    this.clayVal.textContent = String(Math.round(value));
  }

  setSource(label, online) {
    this.srcLabel.textContent = label;
    this.srcChip.classList.toggle('on', online);
    const btn = document.querySelector('#btn-input');
    if (btn) btn.textContent = `输入源：${label}`;
  }

  setCooldown(skill, ratio) {
    const btn = this.skillButtons.get(skill);
    if (!btn) return;
    const cd = btn.querySelector('.cd');
    if (cd) cd.style.setProperty('--p', `${ratio * 100}%`);
  }

  setHint(text) {
    this.hint.textContent = text;
    this.hint.classList.remove('hide');
    window.clearTimeout(this.hintTimer);
    this.hintTimer = window.setTimeout(() => this.hint.classList.add('hide'), 2600);
  }

  activateSkill(skill) {
    for (const [key, btn] of this.skillButtons) btn.classList.toggle('on', key === skill);
  }

  hideIntro() {
    this.hint.classList.add('hide');
  }
}
