/**
 * 音量設定視窗：音樂、音效兩條滑桿（0～100，80 = 預設音量）。
 * 主畫面和遊戲中 HUD 共用同一個視窗；開著時 Esc／Enter／Space 只會關掉視窗。
 */
export class VolumePanel {
  private readonly el: HTMLElement;
  private readonly bgmRange: HTMLInputElement;
  private readonly sfxRange: HTMLInputElement;
  private readonly bgmVal: HTMLElement;
  private readonly sfxVal: HTMLElement;
  private open = false;

  /** 拖動滑桿時即時呼叫（0～100） */
  onBgm: ((level: number) => void) | null = null;
  onSfx: ((level: number) => void) | null = null;
  /** 放開音效滑桿：播一聲讓玩家聽聽看 */
  onSfxPreview: (() => void) | null = null;
  /** 關閉視窗 */
  onClose: (() => void) | null = null;

  constructor(root: HTMLElement) {
    this.el = document.createElement('div');
    this.el.id = 'volume-panel';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-label', '音量設定');
    this.el.innerHTML = `
      <div class="vp-box px-box">
        <div class="vp-title px-title">SOUND</div>
        <label class="vp-row">
          <span class="vp-name">音樂</span>
          <input type="range" class="vp-bgm" min="0" max="100" step="1" />
          <b class="vp-val vp-bgm-val">80</b>
        </label>
        <label class="vp-row">
          <span class="vp-name">音效</span>
          <input type="range" class="vp-sfx" min="0" max="100" step="1" />
          <b class="vp-val vp-sfx-val">80</b>
        </label>
        <button type="button" class="vp-close px-btn">完成</button>
      </div>`;
    root.appendChild(this.el);
    this.bgmRange = this.el.querySelector('.vp-bgm')!;
    this.sfxRange = this.el.querySelector('.vp-sfx')!;
    this.bgmVal = this.el.querySelector('.vp-bgm-val')!;
    this.sfxVal = this.el.querySelector('.vp-sfx-val')!;

    // 擋下指標事件：拖滑桿時不會誤觸搖桿、開槍或點到後面的暫停畫面
    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.target === this.el) this.hide();
    });
    this.el.querySelector('.vp-close')!.addEventListener('click', () => this.hide());
    this.bgmRange.addEventListener('input', () => {
      const v = Number(this.bgmRange.value);
      this.bgmVal.textContent = String(v);
      this.onBgm?.(v);
    });
    this.sfxRange.addEventListener('input', () => {
      const v = Number(this.sfxRange.value);
      this.sfxVal.textContent = String(v);
      this.onSfx?.(v);
    });
    this.sfxRange.addEventListener('change', () => this.onSfxPreview?.());
    // 用捕獲階段先攔：開著時 Enter／Space 不會開始遊戲或選卡
    window.addEventListener(
      'keydown',
      (e) => {
        if (!this.open) return;
        if (e.code === 'Escape' || e.code === 'Enter' || e.code === 'Space') {
          e.preventDefault();
          e.stopImmediatePropagation();
          this.hide();
        }
      },
      true,
    );
  }

  get isOpen(): boolean {
    return this.open;
  }

  show(bgmLevel: number, sfxLevel: number): void {
    this.bgmRange.value = String(bgmLevel);
    this.sfxRange.value = String(sfxLevel);
    this.bgmVal.textContent = String(bgmLevel);
    this.sfxVal.textContent = String(sfxLevel);
    this.open = true;
    this.el.classList.add('visible');
  }

  hide(): void {
    if (!this.open) return;
    this.open = false;
    this.el.classList.remove('visible');
    this.onClose?.();
  }
}
