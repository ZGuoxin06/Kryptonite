import { BRUSH, ECO_TREE_INTEGRITY, TIME, effectiveSkillBrush } from '../core/config.js';

/** 完整度状态：阈值见 Hud#setIntegrity */
const INTEGRITY_LABEL = {
  pristine: '原始',
  fine: '完好',
  worn: '磨损',
  hurt: '破损',
  broken: '崩坏',
};

/** 笔刷读数里标注「实际生效笔刷」时用的单字标签 */
const SKILL_SHORT = { punch: '拳', slash: '斩', boom: '爆', laser: '指' };

/** DOM HUD：生态值、星球完整度、粘土存量、输入源、技能冷却 */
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
    this.timeRange = document.querySelector('#time-range');
    this.timeVal = document.querySelector('#time-val');

    // 星球完整度面板：环形进度 + 状态标签 + 星球上的生态计数
    this.irPanel = document.querySelector('#integrity-panel');
    this.irBar = document.querySelector('#integrity-bar');
    this.irVal = document.querySelector('#integrity-val');
    this.irState = document.querySelector('#integrity-state');
    this.irWarn = document.querySelector('#integrity-warn');
    this.statEls = {
      tree: document.querySelector('#stat-tree'),
      house: document.querySelector('#stat-house'),
      farm: document.querySelector('#stat-farm'),
      animal: document.querySelector('#stat-animal'),
    };
    // r=30 → 周长 188.5，正好等于 CSS 里的 stroke-dasharray
    this.ringLen = 2 * Math.PI * 30;
    this.integrity = 1;
    this.dropTimer = 0;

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

    // 当前技能决定笔刷显示：部分技能（爆炸/一阳指）有专属默认笔刷，
    // 圆点必须画它真正生效的角度，否则会出现“显示中等圆、实际针眼坑”的错位。
    const onBtn = document.querySelector('.skill.on');
    this.activeSkill = (onBtn && onBtn.dataset.skill) || 'punch';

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

    // 时间流逝倍率：滑块 → Game.setTimeScale，钳制与显示同步只有一处
    if (this.timeRange) {
      this.timeRange.min = String(TIME.min);
      this.timeRange.max = String(TIME.max);
      this.timeRange.step = String(TIME.step);
      this.timeRange.value = String(TIME.default);
      this.timeRange.addEventListener('input', () => handlers.onTimeScale?.(Number(this.timeRange.value)));
    }

    document.querySelector('#btn-input').addEventListener('click', handlers.onInputCycle);
    document.querySelector('#btn-reset').addEventListener('click', handlers.onReset);
  }

  /**
   * 笔刷显示。滑块是“全局角度”，但圆点/读数要画当前技能真正生效的笔刷：
   * 爆炸默认远小于滑块值、一阳指约为滑块的一半；若不区分，
   * 就会出现“圆点显示中等、砸下去却不是这个尺寸”的错位。
   * 读数取 effectiveSkillBrush —— 已含坑口半径的上下限夹紧，与真实坑口同源。
   * 手动调过滑块后所有技能都跟随滑块，此时圆点与滑块自然重新一致。
   */
  setBrush(angle) {
    const a = Number(angle);
    const effective = effectiveSkillBrush(this.activeSkill);
    // 读数显示全局角度（拖动的就是它）；实际生效值与滑块不同时在旁边标注
    if (this.brushVal) {
      const own = effectiveSkillBrush(this.activeSkill);
      const tag = SKILL_SHORT[this.activeSkill] || '';
      this.brushVal.textContent = Math.abs(own - a) > 1e-6
        ? `${a.toFixed(3)} · ${tag}${own.toFixed(3)}`
        : a.toFixed(3);
    }
    // 键盘 / 滚轮改动笔刷时滑块也跟着走（程序赋值不会触发 input 事件）
    if (this.brushRange && Number(this.brushRange.value) !== a) this.brushRange.value = String(a);
    // HUD 小圆点画实际生效笔刷，和坑口同源
    if (this.brushDot) {
      const size = 6 + (effective / 0.32) * 22;
      this.brushDot.style.width = `${size}px`;
      this.brushDot.style.height = `${size}px`;
      this.brushDot.title = `当前技能「${this.activeSkill}」实际笔刷 ${effective.toFixed(3)} rad`;
    }
  }

  /** 时间倍率显示：滑块 / 外部设置都走这里，保持唯一真值 */
  setTimeScale(value) {
    const v = Number(value);
    if (this.timeVal) this.timeVal.textContent = `${v.toFixed(2)}×`;
    if (this.timeRange && Number(this.timeRange.value) !== v) this.timeRange.value = String(v);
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

  /**
   * 手机摇动蓄力：右上角实时显示“蓄力 42% · A”，
   * 摇到 SSS 的时候玩家能看见档位在往上爬，而不是只有手感。
   */
  setCharge(progress, grade) {
    if (!this.gradeEl) return;
    const pct = Math.round(Math.max(0, Math.min(1, progress)) * 100);
    this.gradeEl.textContent = `蓄力 ${pct}%  |  ${grade.id} · ${grade.name}`;
    this.gradeEl.style.color = grade.color;
    this.gradeEl.style.opacity = '1';
    this.gradeEl.style.transform = 'translateY(0)';
    window.clearTimeout(this.gradeTimer);
    this.gradeTimer = 0;
    this._charging = true;
  }

  /** 松手 / 蓄力超时：收起蓄力读数（真正的命中评级会马上接上） */
  clearCharge() {
    if (!this._charging || !this.gradeEl) return;
    this._charging = false;
    this.gradeEl.style.opacity = '0';
    this.gradeEl.style.transform = 'translateY(-6px)';
  }

  setEco(value) {
    this.ecoBar.style.width = `${Math.round(value)}%`;
    this.ecoVal.textContent = String(Math.round(value));
  }

  /**
   * 星球完整度 0..1（完好地表占比，原始星球 = 100）：
   * 环形进度 + 状态标签；低于 80% 亮出“树停了”警告，一次掉 3 点以上面板红闪。
   */
  setIntegrity(ratio) {
    const r = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 1;
    // 向下取整：79.6% 显示 79，不会出现“显示 80 却提示树停了”的自相矛盾
    const pct = Math.floor(r * 100 + 1e-6);
    const prev = this.integrity;
    this.integrity = r;

    if (this.irVal) this.irVal.textContent = String(pct);
    if (this.irBar) this.irBar.style.strokeDashoffset = String(this.ringLen * (1 - r));

    // 状态按真实比例判（阈值 80 与长树门槛共用同一个常量）
    const state =
      r >= 0.995
        ? 'pristine'
        : r >= ECO_TREE_INTEGRITY
          ? 'fine'
          : r >= 0.6
            ? 'worn'
            : r >= 0.35
              ? 'hurt'
              : 'broken';
    if (this.irPanel && this.irPanel.dataset.state !== state) this.irPanel.dataset.state = state;
    if (this.irState) this.irState.textContent = INTEGRITY_LABEL[state];
    if (this.irWarn) this.irWarn.classList.toggle('on', r < ECO_TREE_INTEGRITY);

    // 骤降（一次 ≥3 点）：边框红闪一下，砸完就知道地表被削掉了
    if (this.irPanel && prev - r > 0.03) {
      this.irPanel.classList.remove('is-drop');
      void this.irPanel.offsetWidth; // 强制重排，连续两次砸也能各自触发动画
      this.irPanel.classList.add('is-drop');
      window.clearTimeout(this.dropTimer);
      this.dropTimer = window.setTimeout(() => this.irPanel.classList.remove('is-drop'), 680);
    }
  }

  /** 星球上长出来的东西：树 / 小屋 / 田 / 牲口数量（变化时数字短暂高亮） */
  setPlanetStats({ trees = 0, houses = 0, farms = 0, animals = 0 } = {}) {
    this._setStat('tree', trees);
    this._setStat('house', houses);
    this._setStat('farm', farms);
    this._setStat('animal', animals);
  }

  _setStat(key, value) {
    const el = this.statEls[key];
    if (!el) return;
    const text = String(value);
    if (el.textContent === text) return;
    el.textContent = text;
    el.classList.add('bump');
    window.clearTimeout(el._bumpTimer);
    el._bumpTimer = window.setTimeout(() => el.classList.remove('bump'), 440);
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
    // 切招要立刻重画笔刷圆点：爆炸的点状笔刷和拳击的常规笔刷显示尺寸不同
    this.activeSkill = skill;
    this.setBrush(BRUSH.angle);
  }

  hideIntro() {
    this.hint.classList.add('hide');
  }
}
