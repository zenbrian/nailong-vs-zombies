/**
 * Boss 相關的畫面：廣播橫幅、最後 10 秒中央倒數、Boss 登場大字、畫面下方的 Boss 血條（魂系風格）。
 * 平常不顯示任何東西，只在 Boss 流程的關鍵時刻出現。
 */
export class BossHud {
  private readonly bannerEl: HTMLElement;
  private readonly countEl: HTMLElement;
  private readonly introEl: HTMLElement;
  private readonly barEl: HTMLElement;
  private readonly rows: { el: HTMLElement; name: HTMLElement; fill: HTMLElement; shown: boolean; label: string; frac: number; angry: boolean }[];
  private readonly zoneArrow: HTMLElement;
  private readonly zoneTip: HTMLElement;
  private readonly zoneDist: HTMLElement;
  private readonly zoneWarn: HTMLElement;
  private readonly zoneSafe: HTMLElement;
  private zoneSafeShown = false;
  private zoneShown = false;
  private zoneUrgent = false;
  private zoneWarnShown = false;
  private lastZoneDist = -1;
  private bannerTimer = 0;
  private introTimer = 0;
  private barShown = false;

  constructor(root: HTMLElement) {
    root.insertAdjacentHTML(
      'beforeend',
      `<div id="boss-banner"><div class="bb-title"></div><div class="bb-sub"></div></div>
      <div id="boss-countdown" class="px-title"></div>
      <div id="boss-intro"><div class="bi-kicker"></div><div class="bi-name"></div></div>
      <div id="boss-bar">${'<div class="bbar-row"><div class="bbar-name"></div><div class="bbar-track"><div class="bbar-fill"></div></div></div>'.repeat(2)}</div>
      <div id="zone-arrow"><div class="za-tip"></div><span class="za-dist"></span></div>
      <div id="zone-warning">⚠ 在毒圈外！快回到圈內</div>
      <div id="zone-safe">✓ 已在安全區</div>`,
    );
    this.bannerEl = root.querySelector<HTMLElement>('#boss-banner')!;
    this.countEl = root.querySelector<HTMLElement>('#boss-countdown')!;
    this.introEl = root.querySelector<HTMLElement>('#boss-intro')!;
    this.barEl = root.querySelector<HTMLElement>('#boss-bar')!;
    this.rows = [...this.barEl.querySelectorAll<HTMLElement>('.bbar-row')].map((el) => ({
      el,
      name: el.querySelector<HTMLElement>('.bbar-name')!,
      fill: el.querySelector<HTMLElement>('.bbar-fill')!,
      shown: false,
      label: '',
      frac: -1,
      angry: false,
    }));
    this.zoneArrow = root.querySelector<HTMLElement>('#zone-arrow')!;
    this.zoneTip = this.zoneArrow.querySelector<HTMLElement>('.za-tip')!;
    this.zoneDist = this.zoneArrow.querySelector<HTMLElement>('.za-dist')!;
    this.zoneWarn = root.querySelector<HTMLElement>('#zone-warning')!;
    this.zoneSafe = root.querySelector<HTMLElement>('#zone-safe')!;
  }

  /** 縮圈期間已經站在下一個安全區裡：角色腳下顯示綠色提示（x/y = 角色在螢幕上的位置） */
  setZoneSafe(show: boolean, x = 0, y = 0): void {
    if (show !== this.zoneSafeShown) {
      this.zoneSafeShown = show;
      this.zoneSafe.classList.toggle('visible', show);
    }
    if (show) this.zoneSafe.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  }

  /**
   * 毒圈方向指引：繞在角色身邊、指向安全區的箭頭＋離安全區還有幾公尺。
   * x/y = 箭頭在螢幕上的位置，angle = 指向（弧度），urgent = 正在圈外扣血（變紅、閃爍）。
   */
  setZoneGuide(show: boolean, x = 0, y = 0, angle = 0, dist = 0, urgent = false): void {
    if (show !== this.zoneShown) {
      this.zoneShown = show;
      this.zoneArrow.classList.toggle('visible', show);
    }
    if (!show) return;
    this.zoneArrow.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    this.zoneTip.style.transform = `rotate(${angle.toFixed(3)}rad)`;
    const d = Math.max(1, Math.ceil(dist));
    if (d !== this.lastZoneDist) {
      this.lastZoneDist = d;
      this.zoneDist.textContent = `安全區 ${d}m`;
    }
    if (urgent !== this.zoneUrgent) {
      this.zoneUrgent = urgent;
      this.zoneArrow.classList.toggle('urgent', urgent);
    }
  }

  /** 正在毒圈外扣血：畫面上方紅字警告＋邊緣紫光 */
  setZoneWarning(on: boolean): void {
    if (on !== this.zoneWarnShown) {
      this.zoneWarnShown = on;
      this.zoneWarn.classList.toggle('visible', on);
    }
  }

  /** 上方廣播橫幅（seconds 秒後自己消失） */
  announce(title: string, sub = '', seconds = 3.6, tone: 'warn' | 'good' = 'warn'): void {
    window.clearTimeout(this.bannerTimer);
    this.bannerEl.querySelector('.bb-title')!.textContent = title;
    this.bannerEl.querySelector('.bb-sub')!.textContent = sub;
    this.bannerEl.className = tone;
    void this.bannerEl.offsetWidth;
    this.bannerEl.classList.add('visible');
    this.bannerTimer = window.setTimeout(() => this.bannerEl.classList.remove('visible'), seconds * 1000);
  }

  /** 中央大字倒數（每次呼叫重播彈出動畫） */
  countdown(n: number): void {
    this.countEl.textContent = String(n);
    this.countEl.classList.remove('pop');
    void this.countEl.offsetWidth;
    this.countEl.classList.add('pop');
  }

  /** Boss 登場：中央大字名字 */
  intro(name: string, kicker: string): void {
    window.clearTimeout(this.introTimer);
    this.introEl.querySelector('.bi-kicker')!.textContent = kicker;
    this.introEl.querySelector('.bi-name')!.textContent = name;
    this.introEl.classList.remove('visible');
    void this.introEl.offsetWidth;
    this.introEl.classList.add('visible');
    this.introTimer = window.setTimeout(() => this.introEl.classList.remove('visible'), 2600);
  }

  /** 下方血條（n = 0 隱藏；雙生屍上下疊兩條）；angry = 狂暴／悲憤，血條變紅 */
  setBars(bars: readonly { name: string; frac: number; angry: boolean }[], n: number): void {
    const show = n > 0;
    if (show !== this.barShown) {
      this.barShown = show;
      this.barEl.classList.toggle('visible', show);
    }
    for (let k = 0; k < this.rows.length; k++) {
      const row = this.rows[k];
      const on = k < n;
      if (on !== row.shown) {
        row.shown = on;
        row.el.style.display = on ? '' : 'none';
      }
      if (!on) continue;
      const b = bars[k];
      const label = b.angry ? `${b.name}　🔥` : b.name;
      if (label !== row.label) {
        row.label = label;
        row.name.textContent = label;
      }
      const f = Math.round(Math.max(0, Math.min(1, b.frac)) * 1000) / 1000;
      if (f !== row.frac) {
        row.frac = f;
        row.fill.style.transform = `scaleX(${f})`;
      }
      if (b.angry !== row.angry) {
        row.angry = b.angry;
        row.el.classList.toggle('enraged', b.angry);
      }
    }
  }

  /** 開新局／回主畫面：全部收起來 */
  reset(): void {
    window.clearTimeout(this.bannerTimer);
    window.clearTimeout(this.introTimer);
    this.bannerEl.classList.remove('visible');
    this.introEl.classList.remove('visible');
    this.countEl.classList.remove('pop');
    this.countEl.textContent = '';
    this.barShown = false;
    this.barEl.classList.remove('visible');
    for (const r of this.rows) {
      r.shown = false;
      r.label = '';
      r.frac = -1;
      r.angry = false;
      r.el.style.display = 'none';
      r.el.classList.remove('enraged');
    }
    this.setZoneGuide(false);
    this.setZoneWarning(false);
  }
}
