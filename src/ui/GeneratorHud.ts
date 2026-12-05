/**
 * 發電機的畫面提示：
 * - 發電機不在畫面裡時，畫面邊緣出現指向它的 ⚡ 箭頭＋距離
 * - 修理中：上方顯示「守住發電機：N 秒」；沒人在圈內時變紅、提示回到圈內
 */
export class GeneratorHud {
  private readonly arrow: HTMLElement;
  private readonly tip: HTMLElement;
  private readonly dist: HTMLElement;
  private readonly status: HTMLElement;
  private arrowShown = false;
  private statusShown = false;
  private lastDist = -1;
  private lastLeft = -1;
  private lastHold = true;

  constructor(root: HTMLElement) {
    root.insertAdjacentHTML(
      'beforeend',
      `<div id="gen-arrow"><div class="ga-tip"></div><span class="ga-icon">⚡</span><span class="ga-dist"></span></div>
      <div id="gen-status">⚡ 守住發電機：<b>0</b> 秒<span class="gs-away">　回到圈內！</span></div>`,
    );
    this.arrow = root.querySelector<HTMLElement>('#gen-arrow')!;
    this.tip = this.arrow.querySelector<HTMLElement>('.ga-tip')!;
    this.dist = this.arrow.querySelector<HTMLElement>('.ga-dist')!;
    this.status = root.querySelector<HTMLElement>('#gen-status')!;
  }

  /** sx/sy = 發電機在螢幕上的位置（CSS px）；在畫面裡就不顯示箭頭 */
  setArrow(show: boolean, sx = 0, sy = 0, dist = 0): void {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const m = 44;
    if (show && sx > m && sx < W - m && sy > m && sy < H - m) show = false;
    if (show !== this.arrowShown) {
      this.arrowShown = show;
      this.arrow.classList.toggle('visible', show);
    }
    if (!show) return;
    // 從畫面中心往發電機的方向，貼在畫面邊緣
    const cx = W / 2;
    const cy = H / 2;
    const dx = sx - cx;
    const dy = sy - cy;
    const t = Math.min((cx - m) / Math.max(1e-3, Math.abs(dx)), (cy - m) / Math.max(1e-3, Math.abs(dy)));
    const x = cx + dx * t;
    const y = cy + dy * t;
    this.arrow.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    this.tip.style.transform = `rotate(${Math.atan2(dy, dx).toFixed(3)}rad)`;
    const d = Math.max(1, Math.round(dist));
    if (d !== this.lastDist) {
      this.lastDist = d;
      this.dist.textContent = `${d}m`;
    }
  }

  /** 修理中還要守幾秒；left < 0 隱藏。hold = 有沒有人在圈內（沒有就變紅、提示回去） */
  setStatus(left: number, hold = true): void {
    const show = left >= 0;
    if (show !== this.statusShown) {
      this.statusShown = show;
      this.status.classList.toggle('visible', show);
    }
    if (show && left !== this.lastLeft) {
      this.lastLeft = left;
      this.status.querySelector('b')!.textContent = String(left);
    }
    if (show && hold !== this.lastHold) {
      this.lastHold = hold;
      this.status.classList.toggle('away', !hold);
    }
  }

  reset(): void {
    this.setArrow(false);
    this.setStatus(-1);
  }
}
