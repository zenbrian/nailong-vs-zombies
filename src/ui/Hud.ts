import { CONFIG } from '../config';
import type { Player } from '../entities/Player';
import {
  ICON_BOLT,
  ICON_CANDY,
  ICON_HEART,
  ICON_MUSIC_OFF,
  ICON_MUSIC_ON,
  ICON_SKULL,
  ICON_SOUND_OFF,
  ICON_SOUND_ON,
} from './pixelIcons';
import { ALL_SPECIALS, type RedId, type Specials } from '../systems/Specials';
import { getDifficultyMode, type DifficultyId } from '../systems/Difficulty';
import { SYNERGIES, type SynergyDef, type SynergyStateMap } from '../systems/Synergies';

/** HTML 疊加層 HUD。只在數值變化時更新 DOM，避免每幀重排。 */
export class Hud {
  private readonly hudEl: HTMLElement;
  private readonly hpFill: HTMLElement;
  private readonly hpTrail: HTMLElement;
  private readonly hpCur: HTMLElement;
  private readonly hpMax: HTMLElement;
  private readonly enBar: HTMLElement;
  private readonly enFill: HTMLElement;
  private readonly enCur: HTMLElement;
  private readonly enMax: HTMLElement;
  private readonly xpFill: HTMLElement;
  private readonly xpText: HTMLElement;
  private readonly timeText: HTMLElement;
  private readonly diffBadgeEl: HTMLElement;
  private readonly levelText: HTMLElement;
  private readonly killText: HTMLElement;
  private readonly candyText: HTMLElement;
  private readonly sfxBtn: HTMLButtonElement;
  private readonly bgmBtn: HTMLButtonElement;
  /** 點擊音效／配樂開關鈕時呼叫 */
  onToggleSfx: (() => void) | null = null;
  onToggleBgm: (() => void) | null = null;

  setSfxMuted(muted: boolean): void {
    this.sfxBtn.classList.toggle('muted', muted);
    this.sfxBtn.innerHTML = muted ? ICON_SOUND_OFF : ICON_SOUND_ON;
    this.sfxBtn.setAttribute('aria-pressed', String(muted));
    this.sfxBtn.title = muted ? '開啟音效' : '關閉音效';
  }

  setBgmMuted(muted: boolean): void {
    this.bgmBtn.classList.toggle('muted', muted);
    this.bgmBtn.innerHTML = muted ? ICON_MUSIC_OFF : ICON_MUSIC_ON;
    this.bgmBtn.setAttribute('aria-pressed', String(muted));
    this.bgmBtn.title = muted ? '開啟 BGM' : '關閉 BGM';
  }

  private readonly waveEl: HTMLElement;
  private waveShown = false;
  private readonly bossLayer: HTMLElement;
  private readonly bossBars: { el: HTMLElement; fill: HTMLElement }[] = [];
  private readonly hurtEl: HTMLElement;
  private readonly lowHpEl: HTMLElement;
  private lowHpShown = false;

  /** 更新 HUD 角落目前難度小字 */
  setDifficulty(diff: DifficultyId): void {
    const mode = getDifficultyMode(diff);
    this.diffBadgeEl.textContent = mode.label;
    this.diffBadgeEl.style.setProperty('--diff-color', mode.color);
    this.diffBadgeEl.dataset.diff = diff;
  }

  /** 主畫面期間隱藏遊戲中 HUD */
  setVisible(on: boolean): void {
    this.hudEl.style.display = on ? '' : 'none';
    this.bossLayer.style.display = on ? '' : 'none';
  }

  /** 受傷：畫面四周閃一下暗紅色再淡出。strength 0~1（傷越重越紅） */
  hurtFlash(strength: number): void {
    const el = this.hurtEl;
    el.style.setProperty('--hurt-strength', String(Math.min(1, Math.max(0.35, strength))));
    // 重新觸發 CSS 動畫：先拿掉 class、強制重排、再加回去
    el.classList.remove('active');
    void el.offsetWidth;
    el.classList.add('active');
  }

  /** 屍潮警告：畫面邊緣紅光閃爍 + 中上方文字（帶巨石巨屍的波次也統一顯示「屍潮來襲」） */
  setWaveWarning(on: boolean): void {
    if (on !== this.waveShown) {
      this.waveShown = on;
      this.waveEl.classList.toggle('visible', on);
    }
  }

  /** 更新視野內巨石巨屍頭頂的精簡像素血條（使用物件池避免每幀建立 DOM） */
  updateBossBars(items: readonly { x: number; y: number; frac: number; throwing: boolean }[], count: number): void {
    for (let i = 0; i < this.bossBars.length; i++) {
      const slot = this.bossBars[i];
      if (i < count) {
        const it = items[i];
        slot.el.style.display = 'block';
        slot.el.style.transform = `translate3d(${it.x.toFixed(1)}px, ${it.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
        slot.fill.style.transform = `scaleX(${Math.max(0, Math.min(1, it.frac))})`;
        slot.el.classList.toggle('throwing', it.throwing);
      } else if (slot.el.style.display !== 'none') {
        slot.el.style.display = 'none';
      }
    }
  }

  /** 浮動文字（例如撿到補給的 +25 HP），飄上去後自己消失 */
  floatText(text: string, kind: 'hp' | 'en' | 'red' | 'crit', screenX: number, screenY: number): void {
    const el = document.createElement('div');
    el.className = `float-text ${kind}`;
    el.textContent = text;
    el.style.left = `${screenX}px`;
    el.style.top = `${screenY}px`;
    document.body.appendChild(el);
    el.addEventListener('animationend', () => el.remove(), { once: true });
  }

  /** 吸血回血：血條閃一下綠光（殺很快時最多每 0.15 秒觸發一次，不每隻都重排） */
  private lastStealFlash = 0;
  lifestealFlash(): void {
    const now = performance.now();
    if (now - this.lastStealFlash < 150) return;
    this.lastStealFlash = now;
    this.hpStat.classList.remove('steal');
    void this.hpStat.offsetWidth;
    this.hpStat.classList.add('steal');
  }

  /** 特殊卡效果列：金卡一直顯示，紅卡顯示倒數條 */
  private readonly buffsEl: HTMLElement;
  private readonly buffEls = new Map<string, { el: HTMLElement; fill: HTMLElement | null }>();
  private buffKey = '';
  private lastRunFree = false;
  /** 已啟動的雙卡連動徽章列 + 連動啟動／覺醒快訊橫幅 */
  private readonly synergiesEl: HTMLElement;
  private synKey = '';
  private readonly synBannerEl: HTMLElement;
  private synBannerTimer = 0;

  updateSynergies(states: SynergyStateMap): void {
    const key = SYNERGIES.map((d) => `${d.id}:${states[d.id]}`).join(',');
    if (key === this.synKey) return;
    this.synKey = key;
    this.synergiesEl.innerHTML = '';
    let count = 0;
    for (const d of SYNERGIES) {
      const tier = states[d.id];
      if (tier === 0) continue;
      count++;
      const el = document.createElement('div');
      el.className = `syn-chip ${tier === 2 ? 'awakened' : 'active'}`;
      el.style.setProperty('--syn-color', d.color);
      el.title = `${d.name}${tier === 2 ? '（覺醒）' : ''}：${tier === 2 ? d.stage2Desc : d.stage1Desc}`;
      el.innerHTML = `<span class="syn-chip-icon">${d.icon}</span><span class="syn-chip-name">${d.name}</span>${tier === 2 ? '<span class="syn-chip-max">MAX</span>' : ''}`;
      this.synergiesEl.appendChild(el);
    }
    this.synergiesEl.classList.toggle('empty', count === 0);
  }

  /** 首次啟動連動或達成覺醒時，在畫面上方顯示 2.6 秒霓虹街機橫幅 */
  showSynergyBanner(def: SynergyDef, tier: 1 | 2): void {
    window.clearTimeout(this.synBannerTimer);
    const awakened = tier === 2;
    this.synBannerEl.className = awakened ? 'awakened' : 'active';
    this.synBannerEl.style.setProperty('--syn-color', def.color);
    this.synBannerEl.innerHTML =
      `<div class="sb-kicker">${awakened ? '★ SYNERGY AWAKENED 覺醒達成 ★' : '⚡ SYNERGY ACTIVE 連動啟動 ⚡'}</div>` +
      `<div class="sb-title">${def.icon} ${def.name}${awakened ? ' MAX' : ''}</div>` +
      `<div class="sb-desc">${awakened ? def.stage2Desc : def.stage1Desc}</div>`;
    void this.synBannerEl.offsetWidth;
    this.synBannerEl.classList.add('visible');
    this.synBannerTimer = window.setTimeout(() => {
      this.synBannerEl.classList.remove('visible');
    }, 2600);
  }

  hideSynergyBanner(): void {
    window.clearTimeout(this.synBannerTimer);
    this.synBannerEl.classList.remove('visible');
  }

  updateSpecials(fx: Specials): void {
    const su = CONFIG.specialUpgrades;
    // 有哪些圖示：只在組合改變時重建 DOM
    const key = ALL_SPECIALS.filter((d) => fx.has(d.id)).map((d) => d.id).join(',');
    if (key !== this.buffKey) {
      this.buffKey = key;
      this.buffsEl.innerHTML = '';
      this.buffEls.clear();
      for (const d of ALL_SPECIALS) {
        if (!fx.has(d.id)) continue;
        const el = document.createElement('div');
        el.className = `buff ${d.tier}`;
        el.title = d.name;
        el.innerHTML = `<span class="buff-icon">${d.icon}</span>` + (d.tier === 'red' ? '<div class="buff-bar"><div class="buff-fill"></div></div>' : '');
        this.buffsEl.appendChild(el);
        this.buffEls.set(d.id, { el, fill: el.querySelector<HTMLElement>('.buff-fill') });
      }
      this.buffsEl.classList.toggle('empty', key === '');
    }
    for (const id of ['adrenaline', 'berserk'] as RedId[]) {
      const b = this.buffEls.get(id);
      if (!b || !b.fill) continue;
      const t = fx.timers[id];
      b.fill.style.transform = `scaleX(${t / su.redDuration})`;
      b.el.classList.toggle('ending', t <= su.redBlinkAt);
    }
    const runFree = fx.has('adrenaline');
    if (runFree !== this.lastRunFree) {
      this.lastRunFree = runFree;
      this.enBar.classList.toggle('free', runFree);
      this.last.en = -1; // 強制重畫能量數字
    }
  }

  private readonly hpStat: HTMLElement;

  /** 腎上腺素：畫面邊緣跟著心跳泛紅光，奔跑時更強 */
  private readonly adrenEl: HTMLElement;
  private adrenOn = false;
  private adrenRun = false;
  setAdrenaline(on: boolean, running: boolean): void {
    if (on !== this.adrenOn) {
      this.adrenOn = on;
      this.adrenEl.classList.toggle('visible', on);
    }
    const run = on && running;
    if (run !== this.adrenRun) {
      this.adrenRun = run;
      this.adrenEl.classList.toggle('run', run);
    }
  }

  /** 選到腎上腺素的瞬間：整個畫面紅閃一下 */
  adrenalineRush(): void {
    const el = this.adrenEl;
    el.classList.remove('rush');
    void el.offsetWidth;
    el.classList.add('rush');
  }

  private lastEnFree = false;

  private last = { hp: -1, maxHp: -1, en: -1, maxEn: -1, exhausted: false, sec: -1, level: -1, kills: -1, candies: -1, xp: -1 };

  constructor(root: HTMLElement) {
    const enThreshPct = Math.round(CONFIG.energy.exhaustRecoverRatio * 100);
    root.insertAdjacentHTML(
      'beforeend',
      `<div id="hud">
        <div class="hud-row">
          <div class="hud-left-group">
            <div class="hud-left px-box">
              <div class="hud-lv"><span class="lv-lbl">LV</span><b class="level">1</b></div>
              <div class="hud-bars">
                <div class="stat hp">${ICON_HEART}<div class="bar"><div class="trail"></div><div class="fill"></div></div><span class="num"><b class="cur"></b><small class="max"></small></span></div>
                <div class="stat en">${ICON_BOLT}<div class="bar"><div class="fill"></div><span class="en-thresh" style="left:${enThreshPct}%" aria-hidden="true"></span></div><span class="num"><b class="cur"></b><small class="max"></small></span></div>
                <div class="xp-row"><span class="xp-lbl">XP</span><div class="xp-bar"><div class="fill"></div></div><span class="xp-pct">0%</span></div>
              </div>
            </div>
            <div class="hud-buffs empty"></div>
            <div class="hud-synergies empty"></div>
          </div>
          <div class="hud-center">
            <div class="time px-title">00:00</div>
          </div>
          <div class="hud-right-group">
            <div class="hud-right-top">
              <div class="hud-right px-box">${ICON_SKULL}<span class="kills">0</span>${ICON_CANDY}<span class="candies">0</span></div>
              <button type="button" class="hud-mute hud-bgm px-box" aria-label="切換 BGM" title="關閉 BGM">${ICON_MUSIC_ON}</button>
              <button type="button" class="hud-mute hud-sfx px-box" aria-label="切換音效" title="關閉音效">${ICON_SOUND_ON}</button>
            </div>
            <div class="hud-diff" data-diff="easy">簡單</div>
          </div>
        </div>
      </div>
      <div id="boss-hp-layer"></div>
      <div id="wave-warning"><div class="wave-text px-title">!! 屍潮來襲 !!</div></div>
      <div id="synergy-banner"></div>
      <div id="lowhp-vignette"></div>
      <div id="adrenaline-fx"><div class="adr-pulse"></div><div class="adr-lines"></div><div class="adr-rush"></div></div>
      <div id="hurt-flash"></div>`,
    );
    this.hudEl = root.querySelector<HTMLElement>('#hud')!;
    this.hurtEl = root.querySelector<HTMLElement>('#hurt-flash')!;
    this.lowHpEl = root.querySelector<HTMLElement>('#lowhp-vignette')!;
    this.waveEl = root.querySelector<HTMLElement>('#wave-warning')!;
    this.bossLayer = root.querySelector<HTMLElement>('#boss-hp-layer')!;
    for (let i = 0; i < CONFIG.behemoth.hardMax; i++) {
      const el = document.createElement('div');
      el.className = 'boss-hp';
      el.style.display = 'none';
      el.innerHTML = '<div class="boss-hp-bar"><div class="boss-hp-fill"></div></div>';
      this.bossLayer.appendChild(el);
      this.bossBars.push({ el, fill: el.querySelector<HTMLElement>('.boss-hp-fill')! });
    }
    const q = (sel: string) => root.querySelector<HTMLElement>(sel)!;
    this.hpStat = q('#hud .hp');
    this.adrenEl = root.querySelector<HTMLElement>('#adrenaline-fx')!;
    this.buffsEl = q('#hud .hud-buffs');
    this.synergiesEl = q('#hud .hud-synergies');
    this.synBannerEl = root.querySelector<HTMLElement>('#synergy-banner')!;
    this.hpFill = q('#hud .hp .fill');
    this.hpTrail = q('#hud .hp .trail');
    this.hpCur = q('#hud .hp .num .cur');
    this.hpMax = q('#hud .hp .num .max');
    this.enBar = q('#hud .en');
    this.enFill = q('#hud .en .fill');
    this.enCur = q('#hud .en .num .cur');
    this.enMax = q('#hud .en .num .max');
    this.xpFill = q('#hud .xp-bar .fill');
    this.xpText = q('#hud .xp-row .xp-pct');
    this.timeText = q('#hud .time');
    this.diffBadgeEl = q('#hud .hud-diff');
    this.levelText = q('#hud .level');
    this.killText = q('#hud .kills');
    this.candyText = q('#hud .candies');
    this.bgmBtn = root.querySelector<HTMLButtonElement>('#hud .hud-bgm')!;
    this.sfxBtn = root.querySelector<HTMLButtonElement>('#hud .hud-sfx')!;
    // 擋下指標事件，避免點音訊鈕時誤觸右搖桿或開槍
    const bindToggle = (btn: HTMLButtonElement, fn: () => void): void => {
      btn.addEventListener('pointerdown', (e) => e.stopPropagation());
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        fn();
      });
    };
    bindToggle(this.bgmBtn, () => this.onToggleBgm?.());
    bindToggle(this.sfxBtn, () => this.onToggleSfx?.());
  }

  update(p: Player, timeSec: number, kills: number, candies: number, level: number, xpFrac: number): void {
    const L = this.last;
    const hp = Math.ceil(p.hp);
    if (hp !== L.hp || p.maxHp !== L.maxHp) {
      L.hp = hp;
      L.maxHp = p.maxHp;
      const frac = `scaleX(${p.hp / p.maxHp})`;
      this.hpFill.style.transform = frac;
      this.hpTrail.style.transform = frac;
      this.hpCur.textContent = String(hp);
      this.hpMax.textContent = `/${p.maxHp}`;
      // 低血量：畫面邊緣隨心跳持續泛紅
      const low = p.hp > 0 && p.hp / p.maxHp < CONFIG.player.lowHpRatio;
      if (low !== this.lowHpShown) {
        this.lowHpShown = low;
        this.lowHpEl.classList.toggle('visible', low);
      }
    }
    // 能量條每 0.5 精度更新一次，看起來平順又不會每幀改 DOM
    const en = Math.round(p.energy * 2) / 2;
    const enFree = p.stats.runFree || p.godMode;
    if (en !== L.en || p.maxEnergy !== L.maxEn || enFree !== this.lastEnFree) {
      this.lastEnFree = enFree;
      L.en = en;
      L.maxEn = p.maxEnergy;
      this.enFill.style.transform = `scaleX(${p.energy / p.maxEnergy})`;
      if (enFree) {
        this.enCur.textContent = '∞';
        this.enMax.textContent = '';
      } else {
        this.enCur.textContent = String(Math.floor(p.energy));
        this.enMax.textContent = `/${p.maxEnergy}`;
      }
    }
    if (p.exhausted !== L.exhausted) {
      L.exhausted = p.exhausted;
      this.enBar.classList.toggle('exhausted', p.exhausted);
    }
    const sec = Math.floor(timeSec);
    if (sec !== L.sec) {
      L.sec = sec;
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      this.timeText.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
    if (level !== L.level) {
      L.level = level;
      this.levelText.textContent = String(level);
    }
    if (kills !== L.kills) {
      L.kills = kills;
      this.killText.textContent = String(kills);
    }
    if (candies !== L.candies) {
      // 數字變多時跳一下（重新觸發 CSS 動畫）
      const bump = candies > L.candies && L.candies >= 0;
      L.candies = candies;
      this.candyText.textContent = String(candies);
      if (bump) {
        this.candyText.classList.remove('bump');
        void this.candyText.offsetWidth;
        this.candyText.classList.add('bump');
      }
    }
    const xp = Math.round(xpFrac * 200) / 200;
    if (xp !== L.xp) {
      L.xp = xp;
      this.xpFill.style.transform = `scaleX(${xpFrac})`;
      this.xpText.textContent = `${Math.min(99, Math.floor(xpFrac * 100))}%`;
    }
  }
}
