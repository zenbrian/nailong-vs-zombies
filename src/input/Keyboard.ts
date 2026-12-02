import type { MoveIntent } from './MoveIntent';

/** 電腦測試用：WASD / 方向鍵移動，按住 Shift 奔跑 */
export class Keyboard {
  private readonly keys = new Set<string>();

  constructor() {
    window.addEventListener('keydown', (e) => {
      this.keys.add(e.code);
      if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  read(out: MoveIntent): void {
    const k = this.keys;
    let x = 0;
    let z = 0;
    if (k.has('KeyD') || k.has('ArrowRight')) x += 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) x -= 1;
    if (k.has('KeyS') || k.has('ArrowDown')) z += 1;
    if (k.has('KeyW') || k.has('ArrowUp')) z -= 1;
    const len = Math.hypot(x, z);
    if (len === 0) {
      out.active = false;
      out.run = false;
      return;
    }
    out.active = true;
    out.x = x / len;
    out.z = z / len;
    out.run = k.has('ShiftLeft') || k.has('ShiftRight');
  }
}
