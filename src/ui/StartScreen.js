/** 开始页：实时星球做背景，点击或回车进入游戏 */
export class StartScreen {
  constructor({ onStart } = {}) {
    this.root = document.querySelector('#start-screen');
    this.button = document.querySelector('#btn-start');
    this.onStart = onStart;
    this.open = false;

    if (!this.root || !this.button) return;

    if (new URLSearchParams(location.search).has('bench')) {
      this.root.classList.add('hide');
      return;
    }

    this.open = true;
    document.body.classList.add('start-open');
    this.button.addEventListener('click', () => this.start());
    window.addEventListener('keydown', this.onKey, true);
  }

  onKey = (e) => {
    if (!this.open) return;
    if (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '4') {
      e.stopImmediatePropagation();
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      this.start();
    }
  };

  start() {
    if (!this.open) return;
    this.open = false;
    this.root.classList.add('hide');
    document.body.classList.remove('start-open');
    window.removeEventListener('keydown', this.onKey, true);
    this.onStart?.();
  }
}