import { CONFIG } from '../config';
import type { MoveIntent } from './MoveIntent';

export type StickSide = 'left' | 'right';

/**
 * 浮動搖桿：在自己負責的半邊螢幕任意位置按下就出現。
 * - 左搖桿（移動）：輕推 = 走路；推到底（runEnter 以上）立刻奔跑
 *   （奔跑後轉向不會中斷，退回 runExit 以下才恢復走路，避免在臨界點來回切換）
 * - 右搖桿（瞄準）：推過門檻就朝那個方向射擊，放開就停火
 * 每支搖桿只追蹤一根手指，兩支可以同時操作；滑鼠事件不處理。
 */
export class Joystick {
  private readonly base: HTMLDivElement;
  private readonly knob: HTMLDivElement;
  private pointerId: number | null = null;
  private originX = 0;
  private originY = 0;
  private dirX = 0;
  private dirY = 0;
  private magnitude = 0;
  private runZone = false;

  constructor(
    private readonly layer: HTMLElement,
    private readonly side: StickSide,
  ) {
    this.base = document.createElement('div');
    this.base.className = `joy-base joy-${side}`;
    this.knob = document.createElement('div');
    this.knob.className = 'joy-knob';
    this.base.appendChild(this.knob);
    layer.appendChild(this.base);

    layer.addEventListener('pointerdown', this.onDown);
    layer.addEventListener('pointermove', this.onMove);
    layer.addEventListener('pointerup', this.onUp);
    layer.addEventListener('pointercancel', this.onUp);
    layer.addEventListener('lostpointercapture', this.onUp);
  }

  get isActive(): boolean {
    return this.pointerId !== null;
  }

  /** 左搖桿：寫入移動意圖；搖桿沒在使用時回傳 false，讓鍵盤接手 */
  read(out: MoveIntent): boolean {
    if (this.pointerId === null) return false;
    if (this.magnitude < CONFIG.joystick.deadZone) {
      out.active = false;
      out.run = false;
      return true;
    }
    out.active = true;
    // 螢幕右 = 世界 +x；螢幕下 = 世界 +z（鏡頭朝 -z 看）
    out.x = this.dirX;
    out.z = this.dirY;
    out.run = this.runZone;
    return true;
  }


  /** 右搖桿：推過射擊門檻時寫入瞄準方向並回傳 true */
  readAim(out: { x: number; z: number }): boolean {
    if (this.pointerId === null || this.magnitude < CONFIG.joystick.aimFireThreshold) return false;
    out.x = this.dirX;
    out.z = this.dirY;
    return true;
  }

  /** 左搖桿：依奔跑 / 力竭切換外圈顏色 */
  setVisual(running: boolean, exhausted: boolean): void {
    this.base.classList.toggle('run', running);
    this.base.classList.toggle('exhausted', exhausted);
  }

  /** 右搖桿：射擊中時發亮 */
  setFiring(firing: boolean): void {
    this.base.classList.toggle('firing', firing);
  }

  /** 遊戲暫停 / 升級 / 結束時強制放開 */
  release(): void {
    if (this.pointerId !== null && this.layer.hasPointerCapture(this.pointerId)) {
      this.layer.releasePointerCapture(this.pointerId);
    }
    this.reset();
  }

  private onDown = (e: PointerEvent): void => {
    if (this.pointerId !== null) return;
    if (e.pointerType === 'mouse') return; // 滑鼠交給 Mouse，搖桿只給觸控
    const onLeft = e.clientX < window.innerWidth / 2;
    if (onLeft !== (this.side === 'left')) return; // 不是我負責的半邊
    e.preventDefault();
    this.pointerId = e.pointerId;
    try {
      this.layer.setPointerCapture(e.pointerId);
    } catch {
      // 合成事件（測試）沒有真實指標可擷取，忽略即可
    }
    this.originX = e.clientX;
    this.originY = e.clientY;
    this.magnitude = 0;
    this.runZone = false;
    this.base.style.left = `${this.originX}px`;
    this.base.style.top = `${this.originY}px`;
    this.knob.style.transform = 'translate(-50%, -50%)';
    this.base.classList.add('visible');
  };

  private onMove = (e: PointerEvent): void => {
    if (e.pointerId !== this.pointerId) return;
    e.preventDefault();
    const { radiusPx, runEnter, runExit } = CONFIG.joystick;
    const vx = e.clientX - this.originX;
    const vy = e.clientY - this.originY;
    const len = Math.hypot(vx, vy);
    const clamped = Math.min(len, radiusPx);
    if (len > 0.001) {
      this.dirX = vx / len;
      this.dirY = vy / len;
    }
    this.magnitude = clamped / radiusPx;

    if (this.side === 'left') this.updateRun(runEnter, runExit);

    const kx = this.dirX * clamped;
    const ky = this.dirY * clamped;
    this.knob.style.transform = `translate(calc(-50% + ${kx}px), calc(-50% + ${ky}px))`;
  };

  /** 左搖桿：推到 runEnter 以上立刻奔跑；退回 runExit 以下恢復走路 */
  private updateRun(runEnter: number, runExit: number): void {
    if (this.runZone) {
      if (this.magnitude < runExit) this.runZone = false;
    } else if (this.magnitude >= runEnter) {
      this.runZone = true;
    }
  }

  private onUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.pointerId) return;
    this.reset();
  };

  private reset(): void {
    this.pointerId = null;
    this.magnitude = 0;
    this.runZone = false;
    this.base.classList.remove('visible', 'run', 'exhausted', 'firing');
  }
}
