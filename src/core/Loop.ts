import { CONFIG } from '../config';

/**
 * 固定時間步長迴圈：邏輯以 60Hz 步進，渲染跟隨 requestAnimationFrame。
 * render 的 alpha 用於在上一步與這一步之間插值，讓高更新率螢幕也順暢。
 */
export class Loop {
  private acc = 0;
  private last = 0;
  private running = false;
  /**
   * 畫面更新間隔下限（毫秒）；0 = 不限制。
   * 手機限制在 mobileMaxFps：120Hz 螢幕每兩幀才有一個新的邏輯步，多畫只是耗電、發熱。
   */
  private readonly minFrameMs: number;
  /** 上一次真正畫畫面的時間（扣掉餘數對齊，90Hz 之類的螢幕平均也能維持在上限） */
  private lastFrame = 0;

  constructor(
    private readonly update: (dt: number) => void,
    private readonly render: (alpha: number, frameDt: number) => void,
  ) {
    const isMobile = window.matchMedia('(pointer: coarse)').matches;
    const maxFps = isMobile ? CONFIG.render.mobileMaxFps : 0;
    this.minFrameMs = maxFps > 0 ? 1000 / maxFps : 0;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = this.lastFrame = performance.now();
    requestAnimationFrame(this.tick);
  }

  private tick = (now: number): void => {
    if (!this.running) return;
    if (this.minFrameMs > 0) {
      const elapsed = now - this.lastFrame;
      // 留 1ms 容差，避免 60Hz 螢幕因為時間戳抖動被誤跳幀
      if (elapsed < this.minFrameMs - 1) {
        requestAnimationFrame(this.tick);
        return;
      }
      this.lastFrame = now - (elapsed % this.minFrameMs);
    }
    const { fixedDt, maxSubSteps } = CONFIG.loop;
    const frameDt = Math.min((now - this.last) / 1000, 0.25);
    this.last = now;

    this.acc += frameDt;
    let steps = 0;
    while (this.acc >= fixedDt && steps < maxSubSteps) {
      this.update(fixedDt);
      this.acc -= fixedDt;
      steps++;
    }
    // 手機卡頓太久時直接丟棄積欠的時間，不一口氣追
    if (steps === maxSubSteps) this.acc = 0;

    this.render(this.acc / fixedDt, frameDt);
    requestAnimationFrame(this.tick);
  };
}
