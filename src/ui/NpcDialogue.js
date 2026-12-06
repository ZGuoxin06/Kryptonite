import * as THREE from 'three';

/**
 * NPC 弹窗：每条台词带情绪图标。
 *  - hit / angry  被打飞（连击越多越生气）
 *  - land         从太空摔回地表
 *  - repair       修坑 / 建造
 *  - idle         闲聊（另有纯图标的情绪飘字 emote）
 *  - greet/notice 鼠标悬停到小人身上时的打招呼、被盯着看太久
 *  - react        旁观者接话（有人被炸飞后旁边的小人吐槽）
 *
 * 气泡跟随对应小人，屏幕上同时最多 3 个；受击 / 修复 / 落地优先于闲聊。
 */

const MAX_BUBBLES = 3;

/** 同类气泡的最小间隔：群攻会同时打飞一片小人，避免一帧刷满屏幕 */
const MIN_GAP = {
  hit: 900,
  angry: 900,
  repair: 1400,
  land: 1000,
  idle: 0,
  greet: 0,
  notice: 0,
  react: 600,
  emote: 0,
};

/** 气泡存活时长（ms） */
const LIFE = {
  idle: 4200,
  land: 2400,
  hit: 2600,
  angry: 3000,
  repair: 3200,
  greet: 2600,
  notice: 3000,
  react: 2200,
  emote: 1900,
};

/** [图标, 台词] */
const HIT_LINES = [
  ['😵', '哎哟！谁偷袭我？'],
  ['😱', '哇啊——我飞起来了！'],
  ['🤕', '我的腰！不对，我好像没有腰……'],
  ['😤', '这星球最近暴力事件有点多。'],
  ['🆘', '救命！我在绕圈圈！'],
  ['😇', '我只是路过，真的！'],
  ['🥴', '疼疼疼，下次轻点！'],
  ['🚀', '我这是体验零重力吗？'],
  ['😠', '记仇了，记仇了！'],
  ['💭', '落地之前我还能思考人生。'],
];

/** 连续被打（连击 ≥3）才会说的话：语气升级 */
const ANGRY_LINES = [
  ['🔥', '第三次了！我真的会生气！'],
  ['😡', '你是不是专门针对我？'],
  ['🧨', '再来一下我就自爆给你看！'],
  ['🤬', '我记住你的样子了！'],
  ['👊', '等我落地，你等着。'],
  ['💢', '忍者……不，小人不忍了！'],
];

const REPAIR_LINES = [
  ['🛠️', '这块坑，交给我！'],
  ['🏗️', '一铲一铲，把星球补圆。'],
  ['🚚', '土来了，坑退退退！'],
  ['🧱', '修补地表，今天也在认真营业。'],
  ['⏳', '别急，马上就平了。'],
  ['💪', '这活儿我熟，稳得很。'],
  ['🧽', '星球也有橡皮擦吗？我这就是。'],
  ['➕', '再来一块，就快好了。'],
  ['🏆', '填坑小能手，申请加薪。'],
  ['🌱', '看，地面又长回来了！'],
];

const IDLE_LINES = [
  ['🌤️', '今天天气……星球上没有天气。'],
  ['😑', '发呆中，请勿打扰。'],
  ['🤔', '我在思考土从哪来。'],
  ['✨', '好无聊，数数星星吧。'],
  ['🔢', '一、二、三……又忘了。'],
  ['🌍', '如果星球是圆的，走到头会回家吗？'],
  ['👣', '脚下的土软软的，挺舒服。'],
  ['🏖️', '有人提到过假期吗？'],
  ['😴', '我好像听见宇宙在打呼噜。'],
  ['😐', '站着不动也算工作吧？'],
  ['🍵', '想喝杯热茶。'],
  ['🏃', '隔壁的小人今天走得真快。'],
  ['👀', '我的手呢？哦，在这儿。'],
  ['🎩', '要是能长个帽子就好了。'],
  ['🌀', '转啊转，星球你转慢点。'],
  ['☄️', '我在等一个碎片掉下来。'],
  ['🕳️', '谁把坑挖这么深？'],
  ['💨', '深呼吸，橡胶肺，没问题。'],
  ['⏱️', '我决定发呆五分钟。'],
  ['🌏', '宇宙真大，我真小。'],
  ['🦶', '脚底有点痒。'],
  ['📉', '今天步数：零。'],
  ['🌙', '我怀疑上面那颗是月亮。'],
  ['🎧', '安静得能听见粘土流动。'],
  ['🎤', '要不我哼首歌？'],
  ['🎵', '哼歌中……忘了词。'],
  ['🧘', '等待是一种修行。'],
  ['🕊️', '要是会飞就好了——等等，我会？'],
  ['🧺', '土块们，排队！'],
  ['🙃', '再发一会儿呆就干活，真的。'],
];

const LAND_LINES = [
  ['🛬', '我回来了……地面好硬。'],
  ['🌌', '报告：刚才我摸到太空了。'],
  ['✈️', '这趟航班没有餐食，差评。'],
  ['🛰️', '差点变成一颗卫星。'],
  ['☂️', '下次能给我配个降落伞吗？'],
  ['👋', '我在上面看到你们了！'],
  ['⭐', '星星真多，就是有点冷。'],
  ['🏅', '落地姿势，满分。'],
  ['🎫', '这一摔，值回票价。'],
  ['🚫', '再也不坐爆炸火箭了。'],
];

/** 鼠标悬停到小人身上时它主动打招呼 */
const GREET_LINES = [
  ['👋', '你好呀！'],
  ['😊', '哟，是你！'],
  ['😎', '敬礼！今天也要炸我吗？'],
  ['🤝', '需要帮忙吗？'],
  ['👀', '我看到你了。'],
  ['🐣', '嗨——'],
];

/** 一直盯着同一只小人看 */
const NOTICE_LINES = [
  ['😳', '你……一直看着我干嘛？'],
  ['🙈', '别盯着我，我害羞。'],
  ['🤨', '我脸上有土吗？'],
  ['😅', '好吧，我承认我在偷懒。'],
];

/** 旁观者接话 */
const REACT_LINES = [
  ['😱', '他飞了！他飞了！'],
  ['👀', '我什么都没看见。'],
  ['🍿', '这比看星星有意思。'],
  ['🙈', '又来了，我躲远点。'],
  ['😂', '飞得还挺高。'],
  ['🤲', '要不要我接住他？'],
  ['📣', '报告！有人上天了！'],
  ['🎯', '下一个不会是我吧……'],
];

/** 纯图标情绪飘字（不说话，只冒一个表情） */
const EMOTES = ['💤', '✨', '🤔', '❓', '🎵', '😌', '👀', '💭', '🌞', '🍃'];

const LINES = {
  hit: HIT_LINES,
  angry: ANGRY_LINES,
  repair: REPAIR_LINES,
  land: LAND_LINES,
  idle: IDLE_LINES,
  greet: GREET_LINES,
  notice: NOTICE_LINES,
  react: REACT_LINES,
};

class NpcDialogue {
  constructor(game) {
    this.game = game;
    this.bus = game && game.bus;
    this.camera = game && game.camera;
    this.minions = game && game.minions;
    this.canvas = (game && game.canvas) || document.querySelector('#stage');
    this.bubbles = [];
    this._v = new THREE.Vector3();
    this._w = new THREE.Vector3();
    this._rad = new THREE.Vector3();
    this._p1 = new THREE.Vector3();
    this._p2 = new THREE.Vector3();
    this._cam = new THREE.Vector3();
    this._lastLine = {};
    this._lastSay = {};
    this._reactTimer = 0;
    this._nextIdleAt = performance.now() + 5000 + Math.random() * 4000;

    // 悬停互动状态
    this._px = -1;
    this._py = -1;
    this._hoverCheckAt = 0;
    this._hoverMinion = null;
    this._hoverSince = 0;
    this._hoverStage = 0;
    // 第三人称跟随期间静默社交气泡：镜头贴着小人，鼠标必然落在它身上，
    // 否则「凝视打招呼 / 盯久了冒台词」会被误读成「点击触发聊天」。
    this.paused = false;

    this._injectStyle();
    this.root = document.createElement('div');
    this.root.className = 'npc-bubbles';
    document.body.appendChild(this.root);

    if (this.bus && typeof this.bus.on === 'function') {
      this.bus.on('minionHit', (e) => {
        const m = e && e.minion ? e.minion : this.pickMinion(false);
        if (!m) return;
        // 连击 ≥3 换一套「被打毛了」的台词
        this.say((m.hitCombo || 0) >= 3 ? 'angry' : 'hit', m);
        this._scheduleReact(m);
      });
      this.bus.on('minionLand', (e) => {
        const m = e && e.minion ? e.minion : this.pickMinion(false);
        if (!m) return;
        this.say('land', m);
        this._scheduleReact(m);
      });
      this.bus.on('repair', () => this.say('repair', this.pickMinion()));
      this.bus.on('build', () => this.say('repair', this.pickMinion()));
    }

    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerDown = this._onPointerDown.bind(this);
    this._onPointerLeave = this._onPointerLeave.bind(this);
    window.addEventListener('pointermove', this._onPointerMove, { passive: true });
    window.addEventListener('pointerdown', this._onPointerDown, { passive: true });
    if (this.canvas) this.canvas.addEventListener('pointerleave', this._onPointerLeave);

    this._tick = this._tick.bind(this);
    requestAnimationFrame(this._tick);
  }

  _injectStyle() {
    if (document.getElementById('npc-bubble-style')) return;
    const style = document.createElement('style');
    style.id = 'npc-bubble-style';
    style.textContent = [
      '.npc-bubbles{position:fixed;inset:0;pointer-events:none;z-index:20;overflow:hidden;}',
      '.npc-bubble{position:absolute;display:flex;align-items:flex-start;gap:5px;',
      'transform:translate(-50%,-100%);max-width:220px;padding:6px 10px;',
      'border-radius:10px;font:12px/1.45 "Microsoft YaHei","PingFang SC",sans-serif;color:#f5eee0;',
      'background:rgba(20,26,38,.86);border:1px solid rgba(255,255,255,.18);',
      'box-shadow:0 4px 14px rgba(0,0,0,.35);transition:opacity .25s ease;white-space:normal;',
      'animation:npc-pop .2s cubic-bezier(.34,1.56,.64,1);}',
      '@keyframes npc-pop{from{opacity:0;transform:translate(-50%,-100%) scale(.82);}',
      'to{opacity:1;transform:translate(-50%,-100%) scale(1);}}',
      '.npc-ico{flex:0 0 auto;font-size:15px;line-height:1.3;margin-top:1px;',
      'filter:drop-shadow(0 1px 1px rgba(0,0,0,.45));',
      'animation:npc-ico-pop .34s cubic-bezier(.34,1.56,.64,1);}',
      '@keyframes npc-ico-pop{0%{transform:scale(.2) rotate(-20deg);}',
      '65%{transform:scale(1.28) rotate(8deg);}100%{transform:scale(1) rotate(0);}}',
      '.npc-tx{flex:0 1 auto;}',
      '.npc-bubble::after{content:"";position:absolute;left:50%;bottom:-6px;width:8px;height:8px;',
      'transform:translateX(-50%) rotate(45deg);background:inherit;',
      'border-right:1px solid rgba(255,255,255,.18);border-bottom:1px solid rgba(255,255,255,.18);}',
      '.npc-bubble.hit{background:rgba(94,36,36,.88);border-color:rgba(255,150,120,.45);}',
      '.npc-bubble.angry{background:rgba(122,26,16,.92);border-color:rgba(255,124,70,.62);',
      'box-shadow:0 0 0 1px rgba(255,110,60,.22),0 4px 18px rgba(120,20,0,.5);}',
      '.npc-bubble.angry .npc-ico{animation:npc-ico-pop .34s cubic-bezier(.34,1.56,.64,1),',
      'npc-shake .42s ease-in-out .34s 2;}',
      '@keyframes npc-shake{0%,100%{transform:rotate(0);}25%{transform:rotate(-14deg) scale(1.08);}',
      '75%{transform:rotate(14deg) scale(1.08);}}',
      '.npc-bubble.land{background:rgba(88,62,26,.9);border-color:rgba(255,205,120,.5);}',
      '.npc-bubble.repair{background:rgba(28,74,58,.88);border-color:rgba(120,220,170,.45);}',
      '.npc-bubble.idle{background:rgba(28,44,72,.86);border-color:rgba(140,180,240,.4);}',
      '.npc-bubble.greet{background:rgba(30,62,96,.9);border-color:rgba(150,205,255,.55);}',
      '.npc-bubble.notice{background:rgba(70,40,74,.9);border-color:rgba(220,160,235,.5);}',
      '.npc-bubble.react{background:rgba(42,38,64,.9);border-color:rgba(180,165,255,.45);}',
      '.npc-bubble.emote{padding:3px 6px;background:rgba(20,26,38,.66);',
      'border-color:rgba(255,255,255,.12);border-radius:12px;}',
      '.npc-bubble.emote .npc-ico{font-size:17px;margin-top:0;animation:npc-float 1.9s ease-in-out;}',
      '@keyframes npc-float{0%{transform:translateY(4px) scale(.6);opacity:0;}',
      '22%{transform:translateY(-2px) scale(1);opacity:1;}80%{opacity:1;}',
      '100%{transform:translateY(-10px) scale(1);opacity:0;}}',
      '.npc-bubble.out{opacity:0;}',
      '@media(max-width:760px){.npc-bubble{font-size:11px;max-width:170px;padding:5px 8px;}',
      '.npc-ico{font-size:13px;}}',
    ].join('\n');
    document.head.appendChild(style);
  }

  /**
   * 随机挑一只小人说话。
   * excludeFlying=true 时会避开正在太空飞行 / 翻滚的（气泡跟着飞到屏幕外只会被隐藏）。
   */
  pickMinion(excludeFlying = true) {
    const list = (this.minions && this.minions.minions) || [];
    if (!list.length) return null;
    let pool = list.filter((m) => m && m.group && m.group.visible !== false);
    if (!pool.length) pool = list;
    if (excludeFlying) {
      const grounded = pool.filter((m) => !(m.air && m.air.active) && m.state !== 'ragdoll');
      if (grounded.length) pool = grounded;
    }
    return pool[Math.floor(Math.random() * pool.length)];
  }

  pickLine(kind) {
    const pool = LINES[kind] || IDLE_LINES;
    let i = Math.floor(Math.random() * pool.length);
    const last = this._lastLine[kind] || 0;
    if (pool.length > 1 && i === last) i = (i + 1) % pool.length;
    this._lastLine[kind] = i;
    return pool[i];
  }

  _throttleKey(kind) {
    return kind === 'angry' ? 'hit' : kind;
  }

  /**
   * 冒一个气泡。
   * @returns {boolean} 是否真的冒出来了（被节流 / 满屏时返回 false）
   */
  say(kind, minion) {
    if (!minion || !minion.group) return false;
    // 第三人称里只保留真实事件台词（被打 / 落地 / 修坑），社交类一律静默
    if (this.paused && (kind === 'greet' || kind === 'notice' || kind === 'idle' || kind === 'emote' || kind === 'react')) return false;

    const now = performance.now();
    const key = this._throttleKey(kind);
    // 同一类气泡做节流：一次群攻只让一个小人说话
    if (now - (this._lastSay[key] || -1e9) < (MIN_GAP[kind] || 0)) return false;
    // 闲聊 / 情绪飘字优先级最低：满屏时安静让位，不去挤掉受击 / 修复 / 落地台词
    if ((kind === 'idle' || kind === 'emote') && this.bubbles.length >= MAX_BUBBLES) return false;
    // 同一只小人只留一条气泡：被打飞时把先前的闲聊顶掉（立即移除，保证 DOM 最多 3 条）
    for (let i = this.bubbles.length - 1; i >= 0; i--) {
      if (this.bubbles[i].minion === minion) {
        this._remove(this.bubbles[i], true);
        this.bubbles.splice(i, 1);
      }
    }
    this._lastSay[key] = now;

    const el = document.createElement('div');
    el.className = `npc-bubble ${kind}`;

    let icon = null;
    let text = null;
    if (kind === 'emote') {
      icon = EMOTES[Math.floor(Math.random() * EMOTES.length)];
    } else {
      const [e, t] = this.pickLine(kind);
      icon = e;
      text = t;
    }

    const ico = document.createElement('span');
    ico.className = 'npc-ico';
    ico.textContent = icon;
    el.appendChild(ico);
    if (text) {
      const tx = document.createElement('span');
      tx.className = 'npc-tx';
      tx.textContent = text;
      el.appendChild(tx);
    }
    this.root.appendChild(el);

    // 说话的小人轻轻缩一下（只走挤压通道，不碰物理与状态机）
    minion.squashHold = Math.max(minion.squashHold || 0, 0.14);

    this.bubbles.push({
      el,
      minion,
      kind,
      until: now + (LIFE[kind] || 2600),
      // 尺寸只量一次，_place 里做避让时不再触发重排
      w: el.offsetWidth || 170,
      h: el.offsetHeight || 30,
    });

    // 超过上限立即摘掉最旧的（不做淡出），保证 DOM 里最多 3 个
    while (this.bubbles.length > MAX_BUBBLES) this._remove(this.bubbles.shift(), true);
    if (this.bus && kind !== 'emote') this.bus.emit('npcSpeak', { kind, icon });
    return true;
  }

  /** 只有图标、没有文字的情绪飘字 */
  emote(minion) {
    return this.say('emote', minion);
  }

  /** 满屏时腾个位置：只顶掉最旧的闲聊 / 情绪飘字，不动受击与修复台词 */
  _makeRoom() {
    if (this.bubbles.length < MAX_BUBBLES) return true;
    const idx = this.bubbles.findIndex((b) => b.kind === 'idle' || b.kind === 'emote');
    if (idx < 0) return false;
    this._remove(this.bubbles[idx], true);
    this.bubbles.splice(idx, 1);
    return true;
  }

  /** 有人被炸飞后，附近的小人接一句吐槽 */
  _scheduleReact(speaker) {
    if (this._reactTimer) return;
    if (Math.random() > 0.55) return;
    this._reactTimer = window.setTimeout(() => {
      this._reactTimer = 0;
      if (!this._makeRoom()) return;
      const m = this.pickMinion();
      if (!m || m === speaker) return;
      this.say('react', m);
    }, 620 + Math.random() * 700);
  }

  /** 悬停：找出指针正下方的小人（屏幕空间判定，不依赖射线） */
  _pickAtScreen(x, y) {
    const list = (this.minions && this.minions.minions) || [];
    if (!list.length || !this.camera) return null;
    this._cam.copy(this.camera.position).normalize();

    let best = null;
    let bestDist = Infinity;
    for (const m of list) {
      if (!m || !m.group || m.group.visible === false) continue;
      // 只对站着的小人有反应：飞行 / 翻滚 / 抱块时挥手会很怪
      if (m.state === 'ragdoll' || (m.air && m.air.active) || m.carry) continue;

      m.group.getWorldPosition(this._v);
      if (this._v.lengthSq() < 1e-8) continue;
      // 只在朝向相机的那半边球面参与（背面不做不可见判定，直接排除）
      if (this._rad.copy(this._v).normalize().dot(this._cam) < 0.3) continue;

      const scale = m.group.scale.x || 1;
      this._p2.copy(this._v).addScaledVector(this._rad, 0.11 * scale * 1.35);
      this._p1.copy(this._v).project(this.camera);
      this._p2.project(this.camera);
      if (this._p1.z < -1 || this._p1.z > 1 || this._p2.z < -1 || this._p2.z > 1) continue;

      const w = window.innerWidth;
      const h = window.innerHeight;
      const x1 = (this._p1.x * 0.5 + 0.5) * w;
      const y1 = (-this._p1.y * 0.5 + 0.5) * h;
      const x2 = (this._p2.x * 0.5 + 0.5) * w;
      const y2 = (-this._p2.y * 0.5 + 0.5) * h;
      const cx = (x1 + x2) * 0.5;
      const cy = (y1 + y2) * 0.5;
      const bodyH = Math.hypot(x2 - x1, y2 - y1);
      const radius = Math.max(20, bodyH * 0.85);
      const d = Math.hypot(x - cx, y - cy);
      if (d < radius && d < bestDist) {
        bestDist = d;
        best = m;
      }
    }
    return best;
  }

  _onPointerMove(e) {
    if (this.paused) {
      this._clearHover();
      return;
    }
    // 只理会真正落在画布上的移动，避免点 UI 也触发挥手
    if (this.canvas && e.target !== this.canvas) {
      this._clearHover();
      return;
    }
    // 按住拖动（转视角 / 捏压蓄力）时不打扰小人
    if (e.buttons) {
      this._clearHover();
      return;
    }
    this._px = e.clientX;
    this._py = e.clientY;
    const now = performance.now();
    if (now - this._hoverCheckAt < 90) return;
    this._hoverCheckAt = now;

    const m = this._pickAtScreen(this._px, this._py);
    if (m !== this._hoverMinion) {
      this._hoverMinion = m;
      this._hoverSince = now;
      this._hoverStage = 0;
    }
  }

  _onPointerDown() {
    // 一按下就算结束这次对视（接下来是堆土 / 转视角）
    this._clearHover();
  }

  _onPointerLeave() {
    this._clearHover();
  }

  _clearHover() {
    this._hoverMinion = null;
    this._hoverStage = 0;
  }

  /** 第三人称视角开关：进入时清掉悬停与残留气泡，退出后要重新移动鼠标才会再打招呼 */
  setPaused(v) {
    const next = !!v;
    if (next === this.paused) return;
    this.paused = next;
    if (next) {
      this._clearHover();
      for (let i = this.bubbles.length - 1; i >= 0; i--) {
        this._remove(this.bubbles[i], true);
      }
      this.bubbles.length = 0;
    } else {
      // 退出瞬间指针还停在小人身上，不重置会立刻补一句 greet
      this._clearHover();
      this._px = -1;
      this._py = -1;
      this._nextIdleAt = performance.now() + 6000;
    }
  }

  /** 停留判定放在每帧里：指针停住不再移动也能触发 */
  _updateHover(now) {
    if (this.paused) return;
    const m = this._hoverMinion;
    if (!m) return;
    if (m.state === 'ragdoll' || (m.air && m.air.active) || m.carry) {
      this._clearHover();
      return;
    }
    // 小人走开了就别再"对视"：每 320ms 复核一次指针底下还是不是它
    if (now - (this._repickAt || 0) > 320) {
      this._repickAt = now;
      const still = this._pickAtScreen(this._px, this._py);
      if (still !== m) {
        this._hoverMinion = still;
        this._hoverSince = now;
        this._hoverStage = 0;
        return;
      }
    }
    const held = now - this._hoverSince;
    if (this._hoverStage === 0 && held > 160) {
      this._hoverStage = 1;
      this._greet(m, now);
    } else if (this._hoverStage === 1 && held > 1700) {
      // 盯着看了太久
      this._hoverStage = 2;
      this.say('notice', m);
    }
  }

  _greet(minion, now) {
    // 每只小人自己的冷却：走开再回来不会一直复读
    if (now - (minion._greetAt || -1e9) < 7000) {
      minion.waveHold = Math.max(minion.waveHold || 0, 0.9);
      return;
    }
    minion._greetAt = now;
    minion.waveHold = 1.5;
    // 满屏时只挥手不说话
    this.say('greet', minion);
  }

  _remove(bubble, immediate = false) {
    if (!bubble) return;
    if (immediate) {
      if (bubble.el.parentNode) bubble.el.parentNode.removeChild(bubble.el);
      return;
    }
    bubble.el.classList.add('out');
    window.setTimeout(() => {
      if (bubble.el.parentNode) bubble.el.parentNode.removeChild(bubble.el);
    }, 260);
  }

  _place(bubble) {
    const m = bubble.minion;
    if (!m || !m.group || !this.camera) return;
    // 世界坐标：小人挂在随星球自转的 world 组里，必须取世界矩阵
    m.group.getWorldPosition(this._v);
    // 锚到头顶（沿径向抬起约身高 1.35 倍），再在屏幕上留出气泡高度
    const scale = m.group.scale.x || 1;
    this._w.copy(this._v).normalize().multiplyScalar(0.11 * scale * 1.35);
    this._v.add(this._w).project(this.camera);

    const w = window.innerWidth;
    const h = window.innerHeight;
    if (this._v.z < -1 || this._v.z > 1) {
      bubble.el.style.display = 'none';
      return;
    }
    let x = (this._v.x * 0.5 + 0.5) * w;
    let y = (-this._v.y * 0.5 + 0.5) * h - 8;
    if (x < -60 || x > w + 60 || y < -40 || y > h + 40) {
      bubble.el.style.display = 'none';
      return;
    }
    // 夹在可视区内：底部 HUD 和屏幕边缘都不会把气泡切掉
    x = Math.max(82, Math.min(w - 82, x));

    // 气泡互相避让：小人挨得近时往上错开，避免盖住别人的台词
    const bw = bubble.w || 170;
    const bh = bubble.h || 30;
    let rect = { left: x - bw * 0.5, top: y - bh, width: bw, height: bh };
    const placed = this._placed || [];
    for (let guard = 0; guard < 4; guard++) {
      let moved = false;
      for (const r of placed) {
        const overlapX = rect.left < r.left + r.width + 6 && rect.left + bw + 6 > r.left;
        const overlapY = rect.top < r.top + r.height + 5 && rect.top + bh + 5 > r.top;
        if (overlapX && overlapY) {
          rect.top = r.top - bh - 6;
          moved = true;
        }
      }
      if (!moved) break;
    }
    const top = Math.max(8, Math.min(h - 10 - bh, rect.top));
    placed.push({ left: rect.left, top, width: bw, height: bh });

    bubble.el.style.display = 'block';
    bubble.el.style.left = `${x}px`;
    bubble.el.style.top = `${top + bh}px`;
  }

  _tick() {
    requestAnimationFrame(this._tick);
    const now = performance.now();
    // 每帧重新排布：先放的在下面，后面的往上让
    this._placed = [];
    for (let i = this.bubbles.length - 1; i >= 0; i--) {
      const bubble = this.bubbles[i];
      if (now >= bubble.until) {
        this._remove(bubble);
        this.bubbles.splice(i, 1);
      } else {
        this._place(bubble);
      }
    }
    this._updateHover(now);
    if (now >= this._nextIdleAt && !this.paused) {
      this._nextIdleAt = now + 5500 + Math.random() * 4500;
      // 偶尔只冒一个表情，不说话
      if (Math.random() < 0.26) this.emote(this.pickMinion());
      else this.say('idle', this.pickMinion());
    }
  }

  dispose() {
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerdown', this._onPointerDown);
    if (this.canvas) this.canvas.removeEventListener('pointerleave', this._onPointerLeave);
    if (this._reactTimer) window.clearTimeout(this._reactTimer);
    for (const bubble of this.bubbles) this._remove(bubble);
    this.bubbles.length = 0;
    if (this.root && this.root.parentNode) this.root.parentNode.removeChild(this.root);
  }
}

export { NpcDialogue };
