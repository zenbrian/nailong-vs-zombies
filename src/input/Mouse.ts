/**
 * 電腦用滑鼠：記錄游標位置與左鍵是否按住。
 * 只處理 pointerType === 'mouse'；觸控交給 Joystick，兩者互不干擾（觸控筆電也能同時用）。
 */
export class Mouse {
  x = 0;
  y = 0;
  hasPosition = false;
  leftDown = false;

  constructor(private readonly layer: HTMLElement) {
    layer.addEventListener('pointerdown', this.onDown);
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    window.addEventListener('blur', () => (this.leftDown = false));
  }

  release(): void {
    this.leftDown = false;
  }

  private onDown = (e: PointerEvent): void => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    e.preventDefault();
    this.leftDown = true;
    this.setPos(e);
    try {
      this.layer.setPointerCapture(e.pointerId); // 拖出視窗外放開也收得到
    } catch {
      // 合成事件沒有真實指標
    }
  };

  private onMove = (e: PointerEvent): void => {
    if (e.pointerType !== 'mouse') return;
    this.setPos(e);
  };

  private onUp = (e: PointerEvent): void => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    this.leftDown = false;
  };

  private setPos(e: PointerEvent): void {
    this.x = e.clientX;
    this.y = e.clientY;
    this.hasPosition = true;
  }
}
