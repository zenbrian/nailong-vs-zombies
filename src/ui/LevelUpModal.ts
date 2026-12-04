import { CONFIG } from '../config';
import type { Choice } from '../systems/Progression';

/**
 * 升級三選一。卡片出現後短暫鎖住，避免正在推搖桿的手指剛好點到。
 * 電腦可以按 1 / 2 / 3 選擇。
 */
export class LevelUpModal {
  private readonly el: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly subEl: HTMLElement;
  private readonly cardsEl: HTMLElement;
  private choices: Choice[] = [];
  private onPick: ((c: Choice) => void) | null = null;
  private unlockAt = 0;
  private readonly timerEl: HTMLElement;
  /** 滑鼠懸停在未鎖定卡片上時通知（播放選單滴答音） */
  onHover: (() => void) | null = null;

  constructor(root: HTMLElement) {
    this.el = document.createElement('div');
    this.el.id = 'levelup-overlay';
    this.el.className = 'overlay';
    this.el.innerHTML = `<div class="lu-title px-title"></div><div class="lu-sub"></div><div class="lu-timer"></div><div class="lu-cards"></div>`;
    root.appendChild(this.el);
    this.titleEl = this.el.querySelector('.lu-title')!;
    this.subEl = this.el.querySelector('.lu-sub')!;
    this.cardsEl = this.el.querySelector('.lu-cards')!;
    this.timerEl = this.el.querySelector('.lu-timer')!;

    // 擋住所有觸控，不讓它穿到搖桿層
    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    window.addEventListener('keydown', (e) => {
      if (!this.el.classList.contains('visible')) return;
      const n = ['Digit1', 'Digit2', 'Digit3', 'Numpad1', 'Numpad2', 'Numpad3'].indexOf(e.code);
      if (n >= 0) this.pick(n % 3);
    });
  }

  show(level: number, remaining: number, choices: Choice[], onPick: (c: Choice) => void): void {
    this.choices = choices;
    this.onPick = onPick;
    this.unlockAt = performance.now() + CONFIG.progression.pickDelay * 1000;
    this.titleEl.textContent = 'LEVEL UP!';
    this.subEl.textContent = `LV ${level}　選一個能力` + (remaining > 1 ? ` · 剩 ${remaining} 次` : '');

    this.cardsEl.innerHTML = '';
    choices.forEach((c, idx) => {
      const card = document.createElement('button');
      card.className = 'lu-card px-box locked';
      card.type = 'button';
      if (c.kind === 'special') {
        // 金卡（永久）／紅卡（限時）：外框顏色不同，上方加標籤
        const gold = c.def.tier === 'gold';
        card.classList.add(c.def.tier);
        const tag = gold ? '永久' : `限時 ${CONFIG.specialUpgrades.redDuration} 秒`;
        card.innerHTML =
          `<div class="lu-tag">${tag}</div>` +
          `<div class="lu-icon">${c.def.icon}</div><div class="lu-name">${c.def.name}</div>` +
          `<div class="lu-lv"><span class="lu-cat">${gold ? '傳說' : '限時'}</span></div>` +
          `<div class="lu-desc">${c.def.desc}</div>`;
      } else if (c.kind === 'heal') {
        card.innerHTML =
          `<div class="lu-icon">🍼</div><div class="lu-name">喝口奶</div>` +
          `<div class="lu-lv">能力已全滿</div><div class="lu-desc">回復 ${c.amount} 血</div>`;
      } else {
        const lvText = c.nextLevel === 1 ? '<span class="lu-new">新！</span>' : `Lv ${c.nextLevel - 1} → ${c.nextLevel}`;
        let topTag = '';
        let synHtml = '';
        const h = c.synergyHint;
        if (h) {
          if (h.kind === 'unlock') {
            card.classList.add('synergy', 'syn-unlock');
            topTag = `<div class="lu-tag syn">⚡ 連動</div>`;
            synHtml =
              `<div class="lu-syn unlock">` +
              `<b>${h.def.icon} ${h.def.name}</b>` +
              `<small>${h.def.stage1Desc}</small></div>`;
          } else if (h.kind === 'awaken') {
            card.classList.add('synergy', 'syn-awaken');
            topTag = `<div class="lu-tag syn-max">✦ 連動強化</div>`;
            synHtml =
              `<div class="lu-syn awaken">` +
              `<b>${h.def.icon} ${h.def.name}</b>` +
              `<small>${h.def.stage2Desc}</small></div>`;
          } else if (h.kind === 'boost') {
            card.classList.add('syn-boost');
            synHtml = `<div class="lu-syn boost">${h.def.icon} ${h.def.name}</div>`;
          } else {
            synHtml = `<div class="lu-syn maxed">${h.def.icon} ${h.def.name}</div>`;
          }
        }
        card.innerHTML =
          topTag +
          `<div class="lu-icon">${c.def.icon}</div><div class="lu-name">${c.def.name}</div>` +
          `<div class="lu-lv"><span class="lu-cat">${c.def.category}</span>${lvText}</div>` +
          `<div class="lu-desc">${c.def.describe(c.nextLevel)}</div>` +
          synHtml;
      }
      const key = document.createElement('div');
      key.className = 'lu-key';
      key.textContent = String(idx + 1);
      card.appendChild(key);
      card.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'mouse' && performance.now() >= this.unlockAt) this.onHover?.();
      });
      card.addEventListener('click', () => this.pick(idx));
      this.cardsEl.appendChild(card);
    });
    this.el.classList.add('visible');
    window.setTimeout(() => {
      this.cardsEl.querySelectorAll('.lu-card').forEach((c) => c.classList.remove('locked'));
    }, CONFIG.progression.pickDelay * 1000);
  }

  hide(): void {
    this.el.classList.remove('visible');
    this.onPick = null;
    this.setCountdown(null);
  }

  get isOpen(): boolean {
    return this.onPick !== null;
  }

  /** 多人模式選卡倒數（null = 不顯示）；畫面不暗、看得到隊友在打 */
  setCountdown(sec: number | null): void {
    this.el.classList.toggle('mp', sec !== null);
    this.timerEl.textContent = sec === null ? '' : `${Math.max(0, Math.ceil(sec))} 秒後自動選`;
  }

  /** 時間到：隨機選一張（不管卡片鎖定） */
  autoPick(): void {
    if (!this.onPick || this.choices.length === 0) return;
    const c = this.choices[Math.floor(Math.random() * this.choices.length)];
    const fn = this.onPick;
    this.onPick = null;
    fn(c);
  }

  private pick(idx: number): void {
    if (!this.onPick || performance.now() < this.unlockAt) return;
    const c = this.choices[idx];
    if (!c) return;
    const fn = this.onPick;
    this.onPick = null; // 防止連點
    fn(c);
  }
}
