import { CONFIG } from '../config';
import { CHARACTERS, getCharacter, type CharacterDef } from '../systems/Characters';
import { DIFFICULTY_IDS, getDifficultyMode, isDifficultyId, type DifficultyId } from '../systems/Difficulty';
import { isDifficultyUnlocked, unlockPrerequisite, type SaveSnapshot } from '../systems/SaveData';
import {
  ICON_CANDY,
  ICON_LOCK,
  ICON_MUSIC_OFF,
  ICON_MUSIC_ON,
  ICON_SLIDERS,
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
  private readonly helpEl: HTMLElement;
  private helpOpen = false;
  private readonly bestDiffVal: HTMLElement;
  private readonly bestTimeVal: HTMLElement;
  private readonly bestKillsVal: HTMLElement;
  private readonly cardEl: HTMLElement;
  private readonly diffEl: HTMLElement;
  private readonly actionBtn: HTMLButtonElement;
  private readonly rosterEl: HTMLElement;
  private readonly bgmBtn: HTMLButtonElement;
  private readonly sfxBtn: HTMLButtonElement;
  private readonly unlockFlashEl: HTMLElement;
  private readonly unlockBannerEl: HTMLElement;
  private unlockBannerTimer = 0;
  private justUnlockedId: string | null = null;

  private save: SaveSnapshot;
  private previewId: string;
  private diffId: DifficultyId;
  private visible = false;

  onStart: ((char: CharacterDef, diff: DifficultyId) => void) | null = null;
  onSelectCharacter: ((char: CharacterDef, unlocked: boolean) => void) | null = null;
  onSelectDifficulty: ((diff: DifficultyId) => void) | null = null;
  onUnlockCharacter: ((char: CharacterDef) => SaveSnapshot | null) | null = null;
  onToggleBgm: (() => void) | null = null;
  onToggleSfx: (() => void) | null = null;
  /** 點音量設定鈕 */
  onOpenVolume: (() => void) | null = null;
  /** 按「多人遊戲」：打開多人大廳 */
  onMultiplayer: (() => void) | null = null;

  constructor(root: HTMLElement, initialSave: SaveSnapshot) {
    this.save = initialSave;
    this.previewId = initialSave.selectedCharId;
    this.diffId = initialSave.selectedDifficulty;

    this.el = document.createElement('div');
    this.el.id = 'title-screen';
    this.el.innerHTML = `
      <div class="ts-top">
        <div class="ts-records">
          <div class="ts-chip px-box" title="永久保存的奶糖存款">
            ${ICON_CANDY}<span class="ts-lbl">奶糖</span><b class="ts-candy">0</b>
          </div>
          <div class="ts-chip px-box" title="目前所選難度的最佳存活時間與單局最高擊殺">
            ${ICON_TROPHY}<span class="ts-best-diff">簡單</span><span class="ts-lbl">BEST</span><b class="ts-best-time">00:00</b>
            <span class="ts-sep"></span>
            ${ICON_SKULL}<b class="ts-best-kills">0</b>
          </div>
        </div>
        <div class="ts-audio">
          <button type="button" class="hud-mute ts-help-btn px-box" aria-label="遊戲說明" title="遊戲說明">？說明</button>
          <button type="button" class="hud-mute ts-bgm px-box" aria-label="切換 BGM" title="關閉 BGM">${ICON_MUSIC_ON}</button>
          <button type="button" class="hud-mute ts-sfx px-box" aria-label="切換音效" title="關閉音效">${ICON_SOUND_ON}</button>
          <button type="button" class="hud-mute ts-vol px-box" aria-label="音量設定" title="音量設定">${ICON_SLIDERS}</button>
        </div>
      </div>

      <div class="ts-main">
        <div class="ts-brand">
          <div class="ts-logo px-title">NAIWA<br/><span>vs ZOMBIES</span></div>
          <div class="ts-sub">奶蛙大戰僵屍</div>
        </div>

        <div class="ts-right">
          <div class="ts-card px-box"></div>
          <div class="ts-diff px-box" role="radiogroup" aria-label="難度選擇"></div>
          <button type="button" class="ts-action px-btn">▶ 開始遊戲</button>
          <button type="button" class="ts-mp px-btn secondary">
            <span class="ts-mp-beta">⚠ BETA</span>
            <span>👥 多人遊戲</span>
          </button>
        </div>
      </div>

      <div class="ts-bottom">
        <div class="ts-roster"></div>
      </div>
      <div class="ts-unlock-flash"></div>
      <div class="ts-unlock-banner"></div>
      <div class="ts-help" role="dialog" aria-modal="true" aria-label="遊戲說明">
        <div class="ts-help-panel px-box">
          <div class="ts-help-title px-title">HOW TO PLAY</div>
          <div class="ts-help-body">
            <section>
              <h3>操作</h3>
              <p><b>電腦</b>　WASD／方向鍵移動，按住 <kbd>Shift</kbd> 奔跑（消耗能量），按住滑鼠左鍵朝游標射擊</p>
              <p><b>手機</b>　左半邊螢幕拖曳移動（推到底奔跑），右半邊拖曳朝那個方向射擊</p>
            </section>
            <section>
              <h3>目標</h3>
              <p>在屍潮中活下來，打倒 <b>3 隻 Boss</b> 就通關。</p>
              <p>Boss 來之前 1 分鐘毒圈開始縮小，跟著箭頭跑進安全區，待在圈外會一直扣血。</p>
            </section>
            <section>
              <h3>升級</h3>
              <p>打殭屍拿經驗，升級時三選一。<span class="gold">金卡</span>是永久強化、一局每種只出一次；<span class="red">紅卡</span>是限時爆發。特定卡片湊在一起會觸發連動加成。</p>
            </section>
            <section>
              <h3>地圖</h3>
              <p><span class="hp">愛心</span>補血、<span class="en">閃電</span>補能量，主要靠探索新區域撿到。</p>
              <p><b>發電機</b>：走進光圈守住 20 秒就修好、直接升一級，守的時候殭屍會一波波湧來；沒人修 120 秒後會消失。</p>
            </section>
            <section>
              <h3>難度與多人</h3>
              <p>通關解鎖下一個難度，難度越高奶糖倍率越高。多人模式隊友倒地時，站到他旁邊就能救起來。</p>
            </section>
          </div>
          <button type="button" class="ts-help-close px-btn">知道了</button>
        </div>
      </div>
    `;
    root.appendChild(this.el);

    this.candyVal = this.el.querySelector('.ts-candy')!;
    this.bestDiffVal = this.el.querySelector('.ts-best-diff')!;
    this.bestTimeVal = this.el.querySelector('.ts-best-time')!;
    this.bestKillsVal = this.el.querySelector('.ts-best-kills')!;
    this.cardEl = this.el.querySelector('.ts-card')!;
    this.diffEl = this.el.querySelector('.ts-diff')!;
    this.actionBtn = this.el.querySelector('.ts-action')!;
    this.rosterEl = this.el.querySelector('.ts-roster')!;
    this.bgmBtn = this.el.querySelector('.ts-bgm')!;
    this.sfxBtn = this.el.querySelector('.ts-sfx')!;
    this.unlockFlashEl = this.el.querySelector('.ts-unlock-flash')!;
    this.unlockBannerEl = this.el.querySelector('.ts-unlock-banner')!;
    this.helpEl = this.el.querySelector('.ts-help')!;

    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.bgmBtn.addEventListener('click', () => this.onToggleBgm?.());
    this.sfxBtn.addEventListener('click', () => this.onToggleSfx?.());
    this.el.querySelector('.ts-vol')!.addEventListener('click', () => this.onOpenVolume?.());
    this.actionBtn.addEventListener('click', () => this.handleAction());
    this.el.querySelector('.ts-help-btn')!.addEventListener('click', () => this.setHelp(true));
    this.el.querySelector('.ts-help-close')!.addEventListener('click', () => this.setHelp(false));
    // 點說明框外面的暗色背景也能關
    this.helpEl.addEventListener('click', (e) => {
      if (e.target === this.helpEl) this.setHelp(false);
    });
    this.el.querySelector('.ts-mp')!.addEventListener('click', () => {
      if (this.visible) this.onMultiplayer?.();
    });

    this.diffEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.ts-diff-btn');
      if (!btn || btn.disabled) return;
      const id = btn.dataset.diff;
      if (!isDifficultyId(id) || id === this.diffId) return;
      if (!isDifficultyUnlocked(id, this.save.records)) return;
      this.diffId = id;
      const rec = this.save.records[id];
      this.save = { ...this.save, selectedDifficulty: id, bestTime: rec.bestTime, bestKills: rec.bestKills };
      this.onSelectDifficulty?.(id);
      this.render();
    });

    this.rosterEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.ts-slot');
      if (!btn) return;
      const id = btn.dataset.id;
      if (!id || id === this.previewId) return;
      this.previewId = id;
      const ch = getCharacter(id);
      if (!ch.comingSoon) {
        const unlocked = this.save.unlockedChars.includes(ch.id);
        if (unlocked) this.save = { ...this.save, selectedCharId: ch.id };
        this.onSelectCharacter?.(ch, unlocked);
      }
      this.render();
    });

    window.addEventListener('keydown', (e) => {
      if (!this.visible) return;
      if (this.helpOpen) {
        // 說明開著：Esc／Enter／Space 關掉說明，不會直接開始遊戲
        if (e.code === 'Escape' || e.code === 'Enter' || e.code === 'Space') {
          e.preventDefault();
          this.setHelp(false);
        }
        return;
      }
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
    this.diffId = save.selectedDifficulty;
    this.visible = true;
    this.render();
    this.el.classList.add('visible');
  }

  /** 打開／關閉遊戲說明 */
  private setHelp(open: boolean): void {
    this.helpOpen = open;
    this.helpEl.classList.toggle('visible', open);
  }

  hide(): void {
    this.visible = false;
    this.setHelp(false);
    window.clearTimeout(this.unlockBannerTimer);
    this.unlockBannerEl.classList.remove('visible');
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
      this.onStart?.(ch, this.diffId);
      return;
    }
    const updated = this.onUnlockCharacter?.(ch);
    if (updated) {
      this.save = updated;
      this.previewId = ch.id;
      this.justUnlockedId = ch.id;
      this.onSelectCharacter?.(ch, true);
      this.render();
      this.playUnlockUiFx(ch);
      this.justUnlockedId = null;
    }
  }

  /** 角色解鎖瞬間的 UI 演出：柔光閃耀＋右側角色卡翻開彈跳＋上方霓虹慶祝橫幅 */
  private playUnlockUiFx(ch: CharacterDef): void {
    this.unlockFlashEl.style.setProperty('--unlock-accent', ch.accent);
    this.unlockFlashEl.classList.remove('active');
    void this.unlockFlashEl.offsetWidth;
    this.unlockFlashEl.classList.add('active');

    this.cardEl.style.setProperty('--unlock-accent', ch.accent);
    this.cardEl.classList.remove('just-unlocked');
    void this.cardEl.offsetWidth;
    this.cardEl.classList.add('just-unlocked');

    window.clearTimeout(this.unlockBannerTimer);
    this.unlockBannerEl.style.setProperty('--unlock-accent', ch.accent);
    this.unlockBannerEl.innerHTML =
      `<div class="tub-kicker">★ CHARACTER UNLOCKED ★</div>` +
      `<div class="tub-name">${ch.name}</div>` +
      `<div class="tub-sub">${ch.tag} · ${ch.weaponLabel}</div>`;
    this.unlockBannerEl.classList.remove('visible');
    void this.unlockBannerEl.offsetWidth;
    this.unlockBannerEl.classList.add('visible');
    this.unlockBannerTimer = window.setTimeout(() => {
      this.unlockBannerEl.classList.remove('visible');
    }, 2600);
  }

  private render(): void {
    const mode = getDifficultyMode(this.diffId);
    const rec = this.save.records[this.diffId];
    this.candyVal.textContent = String(this.save.candyBank);
    this.bestDiffVal.textContent = mode.label;
    this.bestDiffVal.style.color = mode.color;
    this.bestTimeVal.textContent = rec.bestTime > 0 ? fmtTime(rec.bestTime) : '--:--';
    this.bestKillsVal.textContent = String(rec.bestKills);

    // 地獄沒解鎖前整格不顯示（不是鎖頭）
    const ids = DIFFICULTY_IDS.filter((id) => id !== 'hell' || isDifficultyUnlocked(id, this.save.records));
    this.diffEl.style.gridTemplateColumns = `repeat(${ids.length}, 1fr)`;
    this.diffEl.innerHTML = ids.map((id) => {
      const m = getDifficultyMode(id);
      const unlocked = isDifficultyUnlocked(id, this.save.records);
      const active = id === this.diffId;
      const mulText = m.candyMul > 1 ? `🍬×${m.candyMul}` : '×1';
      const pre = unlockPrerequisite(id);
      const lockTip =
        CONFIG.boss.enabled && CONFIG.boss.unlockByClear && pre
          ? `通關「${getDifficultyMode(pre).label}」解鎖`
          : `普通模式存活滿 ${Math.floor(CONFIG.difficulty.hardUnlockNormalSec / 60)} 分鐘解鎖`;
      const clears = this.save.records[id].clears;
      const tip = unlocked ? `${m.label}模式 · 奶糖 ×${m.candyMul}${clears > 0 ? ` · 已通關 ${clears} 次` : ''}` : lockTip;
      return (
        `<button type="button" class="ts-diff-btn${active ? ' active' : ''}${unlocked ? '' : ' locked'}" ` +
        `data-diff="${id}" style="--diff-color:${m.color}" title="${tip}"${unlocked ? '' : ' disabled'}>` +
        `<b>${unlocked ? (clears > 0 ? `★${m.label}` : m.label) : `🔒${m.label}`}</b><span>${mulText}</span></button>`
      );
    }).join('');

    const ch = getCharacter(this.previewId);
    const unlocked = !ch.comingSoon && this.save.unlockedChars.includes(ch.id);

    if (ch.comingSoon || !unlocked) {
      this.cardEl.innerHTML = `
        <div class="ts-ch-head">
          <span class="ts-ch-name muted">???</span>
          <span class="ts-ch-tag soon">${ch.comingSoon ? '敬請期待' : '未解鎖'}</span>
        </div>
        <div class="ts-soon-body">
          ${ICON_LOCK}
          <p>${ch.comingSoon ? ch.desc : '收集奶糖解鎖神秘角色'}</p>
        </div>
      `;
      if (ch.comingSoon) {
        this.actionBtn.disabled = true;
        this.actionBtn.className = 'ts-action px-btn disabled';
        this.actionBtn.innerHTML = `${ICON_LOCK}<span>敬請期待</span>`;
      } else {
        const canBuy = this.save.candyBank >= ch.unlockCost;
        this.actionBtn.disabled = !canBuy;
        this.actionBtn.className = `ts-action px-btn unlock${canBuy ? '' : ' disabled'}`;
        this.actionBtn.innerHTML = `${ICON_CANDY}<span>${ch.unlockCost} 解鎖</span>`;
      }
    } else {
      this.cardEl.innerHTML = `
        <div class="ts-ch-head">
          <span class="ts-ch-name" style="color:${ch.accent}">${ch.name}</span>
          <span class="ts-ch-tag">${ch.tag}</span>
        </div>
        <div class="ts-stats">
          <div><span>HP</span><div class="ts-pips">${statPips(ch.bars.hp, 'hp')}</div></div>
          <div><span>EN</span><div class="ts-pips">${statPips(ch.bars.en, 'en')}</div></div>
        </div>
        <div class="ts-weapon">武器：<b>${ch.weaponLabel}</b></div>
        <div class="ts-desc">${ch.desc}</div>
      `;
      this.actionBtn.disabled = false;
      this.actionBtn.className = 'ts-action px-btn';
      this.actionBtn.textContent = '▶ 開始遊戲';
    }

    this.rosterEl.innerHTML = CHARACTERS.map((c) => {
      const isSelected = c.id === this.previewId;
      const isUnlocked = !c.comingSoon && this.save.unlockedChars.includes(c.id);
      const cls = [
        'ts-slot',
        'px-box',
        isSelected ? 'selected' : '',
        c.id === this.justUnlockedId ? 'just-unlocked' : '',
        c.comingSoon ? 'soon' : isUnlocked ? 'unlocked' : 'locked',
      ]
        .filter(Boolean)
        .join(' ');
      if (c.comingSoon) {
        return `<button type="button" class="${cls}" data-id="${c.id}">${ICON_LOCK}<span>敬請期待</span></button>`;
      }
      const label = isUnlocked ? c.name : '???';
      const badge = isUnlocked ? '<em class="ready">READY</em>' : `<em class="cost">${c.unlockCost}🍬</em>`;
      const accent = isUnlocked ? c.accent : '#8b74b8';
      return `<button type="button" class="${cls}" data-id="${c.id}" style="--ch-accent:${accent}"><b>${label}</b>${badge}</button>`;
    }).join('');
  }
}
