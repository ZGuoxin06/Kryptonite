/** 极简事件总线：模块之间只通过事件通信 */
export class EventBus {
  constructor() {
    this.map = new Map();
  }

  on(type, fn) {
    let set = this.map.get(type);
    if (!set) {
      set = new Set();
      this.map.set(type, set);
    }
    set.add(fn);
    return () => set.delete(fn);
  }

  emit(type, payload) {
    const set = this.map.get(type);
    if (!set) return;
    for (const fn of set) fn(payload);
  }
}
