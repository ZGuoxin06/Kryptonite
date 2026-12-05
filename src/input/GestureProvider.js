/**
 * 摄像头手势通道（骨架）。
 * 正式实现：MediaPipe Hands 21 点 → 动作分类 → InputAction。
 * 目前不请求摄像头权限，enable() 返回 false。
 */
export class GestureProvider {
  constructor() {
    this.name = '摄像头手势';
    this.available = false;
  }

  async enable() {
    console.info('[gesture] MediaPipe Hands 通道尚未接入，见 docs/game-spec.html §3.1');
    return false;
  }

  disable() {
    this.available = false;
  }
}
