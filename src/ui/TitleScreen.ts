import { CHARACTERS, getCharacter, type CharacterDef } from '../systems/Characters';
import type { SaveSnapshot } from '../systems/SaveData';
import {
  ICON_CANDY,
  ICON_LOCK,
  ICON_MUSIC_OFF,
  ICON_MUSIC_ON,
  ICON_SKULL,
  ICON_SOUND_OFF,
  ICON_SOUND_ON,
  ICON_TROPHY,
} from './pixelIcons';

function fmtTime(sec: number): string {
  const s = Math.floor(sec);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function statPips(value: number, cls: string): string {
  let html = '';
  for (let i = 0; i < 5; i++) {
    html += `<i class="${i < value ? `on ${cls}` : ''}"></i>`;
  }
  return html;
}

/**
 * 遊戲開始主畫面（浮在即時 3D 暗夜街道特寫舞台上）：
 * - 左上：永久奶糖存款 + 最佳存活時間與單局最高擊殺
 * - 右上：BGM / SFX 靜音切換
 * - 右側：選中角色資訊卡 + 開始遊戲 / 奶糖解鎖主按鈕
 * - 底部：多角色切換列（目前為奶蛙 + 3 格「敬請期待」鎖定欄位，日後由 Characters.ts 驅動擴充）
 */
export class TitleScreen {
  private readonly el: HTMLElement;
  private readonly candyVal: HTMLElement;
  private readonly bestTimeVal: HTMLElement;
  private readonly bestKillsVal: HTMLElement;
  private readonly cardEl: HTMLElement;
  private readonly actionBtn: HTMLButtonElement;
  private readonly rosterEl: HTMLElement;
  private readonly bgmBtn: HTMLButtonElement;
  private readonly sfxBtn: HTMLButtonElement;

  private save: SaveSnapshot;
  private previewId: string;
  private visible = false;

  onStart: ((char: CharacterDef) => void) | null = null;
  onSelectCharacter: ((char: CharacterDef) => void) | null = null;
  onUnlockCharacter: ((char: CharacterDef) => SaveSnapshot | null) | null = null;
  onToggleBgm: (() => void) | null = null;
  onToggleSfx: (() => void) | null = null;

  constructor(root: HTMLElement, initialSave: SaveSnapshot) {
    this.save = initialSave;
    this.previewId = initialSave.selectedCharId;

    this.el = document.createElement('div');
    this.el.id = 'title-screen';
    this.el.innerHTML = `
      <div class="ts-top">
        <div class="ts-records">
          <div class="ts-chip px-box" title="永久保存的奶糖存款">
            ${ICON_CANDY}<span class="ts-lbl">奶糖</span><b class="ts-candy">0</b>
          </div>
          <div class="ts-chip px-box" title="最佳存活時間與單局最高擊殺">
            ${ICON_TROPHY}<span class="ts-lbl">BEST</span><b class="ts-best-time">00:00</b>
            <span class="ts-sep"></span>
            ${ICON_SKULL}<b class="ts-best-kills">0</b>
          </div>
        </div>
        <div class="ts-audio">
          <button type="button" class="hud-mute ts-bgm px-box" aria-label="切換 BGM" title="關閉 BGM">${ICON_MUSIC_ON}</button>
          <button type="button" class="hud-mute ts-sfx px-box" aria-label="切換音效" title="關閉音效">${ICON_SOUND_ON}</button>
        </div>
      </div>

      <div class="ts-main">
        <div class="ts-brand">
          <div class="ts-logo px-title">NAILONG<br/><span>vs ZOMBIES</span></div>
          <div class="ts-sub">奶蛙打殭屍</div>
        </div>

        <div class="ts-right">
          <div class="ts-card px-box"></div>
          <button type="button" class="ts-action px-btn">▶ 開始遊戲</button>
        </div>
      </div>

      <div class="ts-bottom">
        <div class="ts-roster"></div>
      </div>
    `;
    root.appendChild(this.el);

    this.candyVal = this.el.querySelector('.ts-candy')!;
    this.bestTimeVal = this.el.querySelector('.ts-best-time')!;
    this.bestKillsVal = this.el.querySelector('.ts-best-kills')!;
    this.cardEl = this.el.querySelector('.ts-card')!;
    this.actionBtn = this.el.querySelector('.ts-action')!;
    this.rosterEl = this.el.querySelector('.ts-roster')!;
    this.bgmBtn = this.el.querySelector('.ts-bgm')!;
    this.sfxBtn = this.el.querySelector('.ts-sfx')!;

    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.bgmBtn.addEventListener('click', () => this.onToggleBgm?.());
    this.sfxBtn.addEventListener('click', () => this.onToggleSfx?.());
    this.actionBtn.addEventListener('click', () => this.handleAction());

    this.rosterEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.ts-slot');
      if (!btn) return;
      const id = btn.dataset.id;
      if (!id || id === this.previewId) return;
      this.previewId = id;
      const ch = getCharacter(id);
      if (!ch.comingSoon && this.save.unlockedChars.includes(ch.id)) {
        this.save = { ...this.save, selectedCharId: ch.id };
        this.onSelectCharacter?.(ch);
      }
      this.render();
    });

    window.addEventListener('keydown', (e) => {
      if (!this.visible) return;
      if (e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        this.handleAction();
      }
    });

    this.render();
  }

  get isVisible(): boolean {
    return this.visible;
  }

  show(save: SaveSnapshot): void {
    this.save = save;
    this.previewId = save.selectedCharId;
    this.visible = true;
    this.render();
    this.el.classList.add('visible');
  }

  hide(): void {
    this.visible = false;
    this.el.classList.remove('visible');
  }

  setAudioState(sfxMuted: boolean, bgmMuted: boolean): void {
    this.sfxBtn.classList.toggle('muted', sfxMuted);
    this.sfxBtn.innerHTML = sfxMuted ? ICON_SOUND_OFF : ICON_SOUND_ON;
    this.sfxBtn.title = sfxMuted ? '開啟音效' : '關閉音效';
    this.bgmBtn.classList.toggle('muted', bgmMuted);
    this.bgmBtn.innerHTML = bgmMuted ? ICON_MUSIC_OFF : ICON_MUSIC_ON;
    this.bgmBtn.title = bgmMuted ? '開啟 BGM' : '關閉 BGM';
  }

  private handleAction(): void {
    if (!this.visible) return;
    const ch = getCharacter(this.previewId);
    if (ch.comingSoon) return;
    if (this.save.unlockedChars.includes(ch.id)) {
      this.onStart?.(ch);
      return;
    }
    const updated = this.onUnlockCharacter?.(ch);
    if (updated) {
      this.save = updated;
      this.previewId = ch.id;
      this.onSelectCharacter?.(ch);
      this.render();
    }
  }

  private render(): void {
    this.candyVal.textContent = String(this.save.candyBank);
    this.bestTimeVal.textContent = this.save.bestTime > 0 ? fmtTime(this.save.bestTime) : '--:--';
    this.bestKillsVal.textContent = String(this.save.bestKills);

    const ch = getCharacter(this.previewId);
    const unlocked = !ch.comingSoon && this.save.unlockedChars.includes(ch.id);

    if (ch.comingSoon) {
      this.cardEl.innerHTML = `
        <div class="ts-ch-head">
          <span class="ts-ch-name muted">???</span>
          <span class="ts-ch-tag soon">敬請期待</span>
        </div>
        <div class="ts-soon-body">
          ${ICON_LOCK}
          <p>${ch.desc}</p>
        </div>
      `;
      this.actionBtn.disabled = true;
      this.actionBtn.className = 'ts-action px-btn disabled';
      this.actionBtn.innerHTML = `${ICON_LOCK}<span>敬請期待</span>`;
    } else {
      this.cardEl.innerHTML = `
        <div class="ts-ch-head">
          <span class="ts-ch-name" style="color:${ch.accent}">${ch.name}</span>
          <span class="ts-ch-tag">${ch.tag}</span>
        </div>
        <div class="ts-stats">
          <div><span>HP</span><div class="ts-pips">${statPips(ch.bars.hp, 'hp')}</div></div>
          <div><span>SPD</span><div class="ts-pips">${statPips(ch.bars.spd, 'spd')}</div></div>
          <div><span>EN</span><div class="ts-pips">${statPips(ch.bars.en, 'en')}</div></div>
        </div>
        <div class="ts-weapon">武器：<b>${ch.weaponLabel}</b></div>
        <div class="ts-desc">${ch.desc}</div>
      `;
      if (unlocked) {
        this.actionBtn.disabled = false;
        this.actionBtn.className = 'ts-action px-btn';
        this.actionBtn.textContent = '▶ 開始遊戲';
      } else {
        const canBuy = this.save.candyBank >= ch.unlockCost;
        this.actionBtn.disabled = !canBuy;
        this.actionBtn.className = `ts-action px-btn unlock${canBuy ? '' : ' disabled'}`;
        this.actionBtn.innerHTML = `${ICON_CANDY}<span>${ch.unlockCost} 解鎖</span>`;
      }
    }

    this.rosterEl.innerHTML = CHARACTERS.map((c) => {
      const isSelected = c.id === this.previewId;
      const isUnlocked = !c.comingSoon && this.save.unlockedChars.includes(c.id);
      const cls = [
        'ts-slot',
        'px-box',
        isSelected ? 'selected' : '',
        c.comingSoon ? 'soon' : isUnlocked ? 'unlocked' : 'locked',
      ]
        .filter(Boolean)
        .join(' ');
      if (c.comingSoon) {
        return `<button type="button" class="${cls}" data-id="${c.id}">${ICON_LOCK}<span>敬請期待</span></button>`;
      }
      const badge = isUnlocked ? '<em class="ready">READY</em>' : `<em class="cost">${c.unlockCost}🍬</em>`;
      return `<button type="button" class="${cls}" data-id="${c.id}" style="--ch-accent:${c.accent}"><b>${c.name}</b>${badge}</button>`;
    }).join('');
  }
}
