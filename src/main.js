import { Game } from './core/Game.js';
import { maybeStartBench } from './bench/Bench.js';
import { maybeStartMinionDemo } from './minions/MinionDemo.js';
import { PhoneRemote } from './input/PhoneRemote.js';
import { CameraMotion } from './input/CameraMotion.js';
import { NpcAudio } from './fx/NpcAudio.js';
import { NpcDialogue } from './ui/NpcDialogue.js';
import { MinionFollowCam } from './game/MinionFollowCam.js';
import { Ejecta } from './fx/Ejecta.js';
import { ExplosionSound } from './audio/ExplosionSound.js';
import { AttackSound } from './audio/AttackSound.js';
import { TIME } from './core/config.js';

const canvas = document.querySelector('#stage');
if (!canvas) throw new Error('canvas #stage missing');

const game = new Game(canvas);
window.__game = game;

// 爆炸音效（追加式）：首次交互解锁播放，boom 命中时触发
const explosionSound = new ExplosionSound();
window.__explosionSound = explosionSound;
game.bus.on('impact', ({ skill, power }) => {
  if (skill === 'boom') explosionSound.play(power);
});

// 全套攻击音效：出招 → 命中两段，蓄力还有持续升调（全部 WebAudio 合成）
const attackSound = new AttackSound();
window.__attackSound = attackSound;
game.bus.on('cast', ({ skill, power, grade }) => attackSound.cast(skill, power, grade));
game.bus.on('impact', ({ skill, power, grade }) => attackSound.impact(skill, power, grade));
game.bus.on('charge', ({ progress }) => attackSound.charge(progress));
game.bus.on('chargeEnd', () => attackSound.chargeEnd());

// 爆炸碎石（追加式）：飞行段用 InstancedMesh，落地转成 Fragments 持久实体（小人可搬运）。
// 挂在 game 上供 SkillSystem 取用；重置时统一清空。
const ejecta = new Ejecta(game.world, game.planet, game.bus, game.fragments);
ejecta.camera = game.camera; // 飞行石块贴近镜头时按距离收敛，不糊住画面
game.ejecta = ejecta;
game.skills.ejecta = ejecta;
window.__ejecta = ejecta;
// 生态物件飘在轨道上时，用这批飞行碎块做「被陨石撞碎」的碰撞源
game.ecology.debris = ejecta;
const resetWithEjecta = game.reset.bind(game);
game.reset = () => {
  resetWithEjecta();
  ejecta.clear();
  // Game.reset 清空了碎石实体，地表碎石壳层要一并重建
  if (game.fragments && typeof game.fragments.initCrust === 'function') {
    game.fragments.initCrust(ejecta, game.planet);
  }
};

// 独立的轻量更新循环（只写 InstancedMesh 矩阵，不参与渲染顺序）
// 跟 Game 主循环读同一个 timeScale，并按同样的子步上限推进，避免加速时碎石与星球节奏脱节
let ejectaLast = performance.now();
const tickEjecta = (now) => {
  requestAnimationFrame(tickEjecta);
  // 时钟回拨/页面恢复时 rAF 时间戳可能小于上一帧，钳到 0 防止物理与计时器倒退
  const raw = Math.max(0, Math.min(0.05, (now - ejectaLast) / 1000));
  ejectaLast = now;
  const total = raw * (game.timeScale || 1);
  const steps = Math.max(1, Math.min(TIME.maxSteps, Math.ceil(total / TIME.maxStep)));
  for (let i = 0; i < steps; i += 1) ejecta.update(total / steps);
  game.ejectaTime = (game.ejectaTime || 0) + total;
};
requestAnimationFrame(tickEjecta);

const phone = new PhoneRemote(game);
phone.start();
window.__phone = phone;

// 桌面摄像头体感（追加式）：面板常驻左下角，点「开启摄像头」才加载模型并请求权限
const camera = new CameraMotion(game);
window.__camera = camera;

maybeStartBench(game);
maybeStartMinionDemo(game);

// 小人受击 / 工作音效（WebAudio 合成，无需外部音频文件）
const npcAudio = new NpcAudio(game.bus);
window.__npcAudio = npcAudio;

// NPC 气泡弹窗：被打飞 / 修坑 / 闲聊，最多同时 3 个
const npcTalk = new NpcDialogue(game);
game.npcTalk = npcTalk;
window.__npcTalk = npcTalk;

// 点击小人进入第三人称跟随视角，ESC 退出
const followCam = new MinionFollowCam(game);
game.followCam = followCam;
window.__followCam = followCam;
