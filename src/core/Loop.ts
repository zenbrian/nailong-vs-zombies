import { CONFIG } from '../config';

/**
 * 固定時間步長迴圈：邏輯以 60Hz 步進，渲染跟隨 requestAnimationFrame。
 * render 的 alpha 用於在上一步與這一步之間插值，讓高更新率螢幕也順暢。
 */
export class Loop {
  private acc = 0;
  private last = 0;
  private running = false;

  constructor(
    private readonly update: (dt: number) => void,
    private readonly render: (alpha: number, frameDt: number) => void,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    requestAnimationFrame(this.tick);
  }

  private tick = (now: number): void => {
    if (!this.running) return;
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
