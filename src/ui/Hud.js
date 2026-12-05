import { BRUSH } from '../core/config.js';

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
    this.brushRange = document.querySelector('#brush-range');

    // 力感评级浮标：自注入，避免改 index.html；只在手机/带评级的命中时出现
    this.gradeEl = document.createElement('div');
    this.gradeEl.id = 'force-grade';
    this.gradeEl.style.cssText =
      'position:fixed;right:24px;top:86px;z-index:45;pointer-events:none;opacity:0;' +
      'padding:7px 12px;border:1px solid currentColor;border-radius:8px;background:rgba(7,10,16,.82);' +
      'font:700 13px/1.2 Consolas,monospace;letter-spacing:.08em;transition:opacity .18s ease,transform .18s ease;' +
      'transform:translateY(-6px);backdrop-filter:blur(6px);';
    document.body.appendChild(this.gradeEl);
    this.gradeTimer = 0;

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

    // 笔刷范围：HUD 滑块 / 滚轮 / [ ] 键最终都走 Game.setBrush，钳制与同步只有一处
    if (this.brushRange) {
      this.brushRange.min = String(BRUSH.min);
      this.brushRange.max = String(BRUSH.max);
      this.brushRange.step = String(BRUSH.sliderStep);
      this.brushRange.value = String(BRUSH.angle);
      this.brushRange.addEventListener('input', () => handlers.onBrushSet?.(Number(this.brushRange.value)));
    }

    document.querySelector('#btn-input').addEventListener('click', handlers.onInputCycle);
    document.querySelector('#btn-reset').addEventListener('click', handlers.onReset);
  }

  setBrush(angle) {
    const a = Number(angle);
    if (this.brushVal) this.brushVal.textContent = a.toFixed(3);
    // 键盘 / 滚轮改动笔刷时滑块也跟着走（程序赋值不会触发 input 事件）
    if (this.brushRange && Number(this.brushRange.value) !== a) this.brushRange.value = String(a);
    // HUD 小圆点同步缩放，即使指针不在星球上也能看到当前笔刷尺寸
    if (this.brushDot) {
      const size = 8 + (a / 0.32) * 20;
      this.brushDot.style.width = `${size}px`;
      this.brushDot.style.height = `${size}px`;
    }
  }

  /** 手机力感评级：C/B/A/S/SS/SSS + 本击笔刷/深度倍率 */
  setGrade(grade, force, depth) {
    if (!this.gradeEl) return;
    this.gradeEl.textContent = `${grade.id} · ${grade.name}  |  力感 ${Math.round(force * 100)}%  |  深度 ×${depth.toFixed(2)}`;
    this.gradeEl.style.color = grade.color;
    this.gradeEl.style.opacity = '1';
    this.gradeEl.style.transform = 'translateY(0)';
    window.clearTimeout(this.gradeTimer);
    this.gradeTimer = window.setTimeout(() => {
      this.gradeEl.style.opacity = '0';
      this.gradeEl.style.transform = 'translateY(-6px)';
    }, 1250);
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
