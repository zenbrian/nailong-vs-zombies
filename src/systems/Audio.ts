import { STORAGE_PREFIX } from './StorageMigration';
import { CONFIG } from '../config';
import { BgmSequencer, type BgmSongId } from './Bgm';

const LEGACY_MUTE_KEY = STORAGE_PREFIX + 'audioMuted';
const SFX_MUTE_KEY = STORAGE_PREFIX + 'sfxMuted';
const BGM_MUTE_KEY = STORAGE_PREFIX + 'bgmMuted';
const BGM_LEVEL_KEY = STORAGE_PREFIX + 'bgmLevel';
const SFX_LEVEL_KEY = STORAGE_PREFIX + 'sfxLevel';
/** 音量設定滑桿的預設值（0～100）：80 = config 的預設音量，拉到 100 = 預設的 1.25 倍 */
export const VOLUME_DEFAULT_LEVEL = 80;

export interface ShotAudioOpts {
  sniper?: boolean;
  berserk?: boolean;
  shots?: number;
  buddy?: boolean;
  weapon?: 'pistol' | 'smg' | 'shotgun' | 'fanwave';
}

export type CardPickKind = 'normal' | 'heal' | 'gold' | 'red';
export type ZombieVoiceKind = 'normal' | 'runner' | 'tank';

function loadBool(key: string, fallbackKey?: string): boolean {
  try {
    const v = localStorage.getItem(key);
    if (v !== null) return v === '1';
    if (fallbackKey) return localStorage.getItem(fallbackKey) === '1';
    return false;
  } catch {
    return false;
  }
}

function loadLevel(key: string): number {
  try {
    const v = localStorage.getItem(key);
    const n = v === null ? NaN : Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : VOLUME_DEFAULT_LEVEL;
  } catch {
    return VOLUME_DEFAULT_LEVEL;
  }
}

function saveLevel(key: string, level: number): void {
  try {
    localStorage.setItem(key, String(level));
  } catch {
    // 無痕模式等存不了就略過
  }
}

function saveBool(key: string, val: boolean): void {
  try {
    localStorage.setItem(key, val ? '1' : '0');
  } catch {
    // 無痕模式等存不了就略過
  }
}

/** 建立軟削波曲線，讓槍聲瞬態與狂暴音效更有衝擊力但不破音 */
function makeDriveCurve(amount: number): Float32Array<ArrayBuffer> {
  const n = 256;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = ((1 + amount) * x) / (1 + amount * Math.abs(x));
  }
  return curve;
}

/** 音高半音轉換（semitones = 12 → 兩倍頻率） */
function semi(baseHz: number, semitones: number): number {
  return baseHz * Math.pow(2, semitones / 12);
}

/** 給重複音效加一點隨機變調（range = 0.08 代表 ±8%）避免聽覺疲勞 */
function jitter(val: number, range = 0.08): number {
  return val * (1 + (Math.random() * 2 - 1) * range);
}

/**
 * 遊戲音效與配樂引擎（Web Audio API 即時合成）：
 * - 戰鬥音效走偏狠、扎實的寫實打擊感（槍聲、命中、打牆、震波、殭屍低吼、心跳）
 * - 拾取、升級、金卡／紅卡、UI 走 90s 霓虹街機合成音
 * - 內建 16-bit 復古街機動作風動態 BGM（同時保留 loadBgm 外部音檔介面）
 * - 支援 SFX / BGM 獨立開關、iOS Safari 首次觸控解鎖、切背景自動暫停
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private bgmGain: GainNode | null = null;
  private driveNode: WaveShaperNode | null = null;

  // 預先產生的噪聲緩衝，遊戲中不再配置 AudioBuffer
  private whiteNoise: AudioBuffer | null = null;
  private pinkNoise: AudioBuffer | null = null;

  private _sfxMuted: boolean = loadBool(SFX_MUTE_KEY, LEGACY_MUTE_KEY);
  private _bgmMuted: boolean = loadBool(BGM_MUTE_KEY, LEGACY_MUTE_KEY);
  /** 音量設定滑桿值（0～100） */
  // 舊版的靜音開關已移除：之前按了靜音的玩家，滑桿直接顯示 0
  private _bgmLevel: number = this._bgmMuted ? 0 : loadLevel(BGM_LEVEL_KEY);
  private _sfxLevel: number = this._sfxMuted ? 0 : loadLevel(SFX_LEVEL_KEY);
  private _sfxVolume: number = (CONFIG.audio.sfxVolume * this._sfxLevel) / VOLUME_DEFAULT_LEVEL;
  private _bgmVolume: number = (CONFIG.audio.bgmVolume * this._bgmLevel) / VOLUME_DEFAULT_LEVEL;
  private bgmDucked = false;
  private readonly bgmSeq = new BgmSequencer();
  private bgmBuffer: AudioBuffer | null = null;
  private bgmSource: AudioBufferSourceNode | null = null;
  private bgmWanted = true;

  // 升級奶蛙大笑音檔（開局預載原始位元組，AudioContext 建立後即時解碼）
  private levelUpRaw: ArrayBuffer | null = null;
  private levelUpBuf: AudioBuffer | null = null;
  private levelUpSrc: AudioBufferSourceNode | null = null;

  // 高頻事件節流計時（ms，performance.now）
  private readonly lastPlayed: Record<string, number> = {};
  // 連續撿奶糖時的音高連段計數
  private candyCombo = 0;
  private lastCandyAt = 0;
  // 屍潮警報排程中斷用
  private waveAlarmNodes: OscillatorNode[] = [];

  private readonly onUnlockBound = (): void => {
    this.unlock();
  };

  constructor() {
    // 監聽首次使用者互動以解鎖音訊（特別是 iOS Safari）
    const opts: AddEventListenerOptions = { capture: true, passive: true };
    window.addEventListener('pointerdown', this.onUnlockBound, opts);
    window.addEventListener('touchstart', this.onUnlockBound, opts);
    window.addEventListener('keydown', this.onUnlockBound, opts);
    void this.prefetchLevelUpLaugh();
  }

  get sfxMuted(): boolean {
    return this._sfxMuted;
  }

  get bgmMuted(): boolean {
    return this._bgmMuted;
  }

  setSfxMuted(muted: boolean): void {
    this._sfxMuted = muted;
    saveBool(SFX_MUTE_KEY, muted);
    if (muted) this.stopLevelUpLaugh();
    this.syncGains();
    if (!muted) this.unlock();
  }

  toggleSfxMute(): boolean {
    this.setSfxMuted(!this._sfxMuted);
    if (!this._sfxMuted) this.uiClick();
    return this._sfxMuted;
  }

  setBgmMuted(muted: boolean): void {
    this._bgmMuted = muted;
    saveBool(BGM_MUTE_KEY, muted);
    this.syncGains();
    if (muted) {
      this.bgmSeq.stop(false);
    } else {
      this.unlock();
      if (this.bgmWanted) this.ensureBgmRunning(false);
    }
  }

  toggleBgmMute(): boolean {
    this.setBgmMuted(!this._bgmMuted);
    if (!this._sfxMuted) this.uiClick();
    return this._bgmMuted;
  }

  /** 首次觸控／按鍵時建立並解鎖 AudioContext，並自動啟動 BGM */
  unlock(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const onRunning = (): void => {
      if (this.bgmWanted && !this._bgmMuted) this.ensureBgmRunning(false);
      if (ctx.state === 'running') {
        const opts: EventListenerOptions = { capture: true };
        window.removeEventListener('pointerdown', this.onUnlockBound, opts);
        window.removeEventListener('touchstart', this.onUnlockBound, opts);
        window.removeEventListener('keydown', this.onUnlockBound, opts);
      }
    };
    if (ctx.state === 'suspended') {
      ctx.resume().then(onRunning).catch(() => {});
    }
    // iOS Safari 保險：播一段 1 採樣無聲緩衝確保完全解鎖
    try {
      const buf = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // 忽略解鎖前例外
    }
    if (ctx.state === 'running') onRunning();
  }

  /** 切到背景分頁時暫停音訊引擎，回來再恢復 */
  setSuspended(suspended: boolean): void {
    if (!this.ctx) return;
    if (suspended) {
      this.bgmSeq.stop(false);
      this.ctx.suspend().catch(() => {});
    } else if (!this._sfxMuted || !this._bgmMuted) {
      this.ctx
        .resume()
        .then(() => {
          if (this.bgmWanted && !this._bgmMuted) this.ensureBgmRunning(false);
        })
        .catch(() => {});
    }
  }

  // ═══════════════════════════════════════════════
  // BGM 控制（內建 16-bit 動態合成＋支援外部音檔替換）
  // ═══════════════════════════════════════════════

  get bgmVolume(): number {
    return this._bgmVolume;
  }

  setBgmVolume(vol: number): void {
    this._bgmVolume = Math.max(0, Math.min(1.5, vol));
    this.syncGains();
  }

  setSfxVolume(vol: number): void {
    this._sfxVolume = Math.max(0, Math.min(1.5, vol));
    this.syncGains();
  }

  get bgmLevel(): number {
    return this._bgmLevel;
  }

  get sfxLevel(): number {
    return this._sfxLevel;
  }

  /** 音量設定的音樂滑桿（0～100）：存起來；拉到 0 = 靜音（停掉 BGM），拉上來就恢復 */
  setBgmLevel(level: number): void {
    this._bgmLevel = Math.max(0, Math.min(100, Math.round(level)));
    saveLevel(BGM_LEVEL_KEY, this._bgmLevel);
    this.setBgmVolume((CONFIG.audio.bgmVolume * this._bgmLevel) / VOLUME_DEFAULT_LEVEL);
    const mute = this._bgmLevel === 0;
    if (mute !== this._bgmMuted) this.setBgmMuted(mute);
  }

  /** 音量設定的音效滑桿（0～100）：存起來；拉到 0 = 靜音 */
  setSfxLevel(level: number): void {
    this._sfxLevel = Math.max(0, Math.min(100, Math.round(level)));
    saveLevel(SFX_LEVEL_KEY, this._sfxLevel);
    this.setSfxVolume((CONFIG.audio.sfxVolume * this._sfxLevel) / VOLUME_DEFAULT_LEVEL);
    const mute = this._sfxLevel === 0;
    if (mute !== this._sfxMuted) this.setSfxMuted(mute);
  }

  /** 換曲：主曲／Boss 戰（第 1、2 隻）／最終 Boss（第 3 隻） */
  setBgmSong(id: BgmSongId): void {
    this.bgmSeq.setSong(id);
  }

  /** 動態調整 16-bit BGM 張力：0 一般 / 1 混戰 / 2 屍潮或紅卡 */
  setBgmIntensity(level: 0 | 1 | 2): void {
    this.bgmSeq.setIntensity(level);
  }

  /** 非同步載入外部 BGM 音檔（.mp3 / .ogg / .wav）；載入後會取代程式合成 BGM */
  async loadBgm(url: string): Promise<void> {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const res = await fetch(url);
    const data = await res.arrayBuffer();
    this.bgmBuffer = await ctx.decodeAudioData(data);
    this.bgmSeq.stop(true);
    if (this.bgmWanted && !this._bgmMuted) this.playBgm(0.6);
  }

  /** 開始播放 BGM（若有載入外部音檔則播音檔，否則啟動內建 16-bit 動態 BGM） */
  playBgm(fadeSec = 0.5, fromBeginning = false): void {
    this.bgmWanted = true;
    const ctx = this.ctx;
    if (!ctx || !this.bgmGain || this._bgmMuted) return;
    if (this.bgmBuffer) {
      this.bgmSeq.stop(false);
      this.stopBgmNode();
      const src = ctx.createBufferSource();
      src.buffer = this.bgmBuffer;
      src.loop = true;
      src.connect(this.bgmGain);
      const now = ctx.currentTime;
      this.bgmGain.gain.cancelScheduledValues(now);
      this.bgmGain.gain.setValueAtTime(0.0001, now);
      this.bgmGain.gain.linearRampToValueAtTime(this.effectiveBgmGain(), now + Math.max(0.02, fadeSec));
      src.start(now);
      this.bgmSource = src;
    } else {
      const now = ctx.currentTime;
      this.bgmGain.gain.cancelScheduledValues(now);
      this.bgmGain.gain.setTargetAtTime(this.effectiveBgmGain(), now, Math.max(0.03, fadeSec * 0.35));
      this.bgmSeq.start(fromBeginning);
    }
  }

  /** 停止 BGM（例如結算畫面） */
  stopBgm(fadeSec = 0.35): void {
    this.bgmWanted = false;
    this.bgmSeq.stop(true);
    const ctx = this.ctx;
    if (!ctx || !this.bgmGain || !this.bgmSource) return;
    const now = ctx.currentTime;
    const src = this.bgmSource;
    this.bgmSource = null;
    this.bgmGain.gain.cancelScheduledValues(now);
    this.bgmGain.gain.setValueAtTime(Math.max(0.0001, this.bgmGain.gain.value), now);
    this.bgmGain.gain.linearRampToValueAtTime(0.0001, now + Math.max(0.02, fadeSec));
    window.setTimeout(() => {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // 已停止
      }
    }, fadeSec * 1000 + 30);
  }

  /** 升級選卡／暫停時柔和壓低 BGM 音量並柔化高頻 */
  setBgmDuck(ducked: boolean): void {
    if (this.bgmDucked === ducked) return;
    this.bgmDucked = ducked;
    this.bgmSeq.setDucked(ducked);
    if (!this.ctx || !this.bgmGain) return;
    const now = this.ctx.currentTime;
    this.bgmGain.gain.cancelScheduledValues(now);
    this.bgmGain.gain.setTargetAtTime(this.effectiveBgmGain(), now, 0.08);
  }

  private ensureBgmRunning(fromBeginning: boolean): void {
    if (this.bgmBuffer) {
      if (!this.bgmSource) this.playBgm(0.4, fromBeginning);
    } else if (!this.bgmSeq.isPlaying) {
      this.playBgm(0.35, fromBeginning);
    }
  }

  private stopBgmNode(): void {
    if (!this.bgmSource) return;
    try {
      this.bgmSource.stop();
      this.bgmSource.disconnect();
    } catch {
      // 忽略
    }
    this.bgmSource = null;
  }

  private effectiveBgmGain(): number {
    if (this._bgmMuted) return 0;
    return this._bgmVolume * (this.bgmDucked ? CONFIG.audio.bgmDuckRatio : 1);
  }

  // ═══════════════════════════════════════════════
  // 一、武器與戰鬥（寫實打擊感）
  // ═══════════════════════════════════════════════

  /** 主武器開槍：依武器種類（手槍／衝鋒槍／霰彈槍／扇形光波）、狙擊、狂暴與是否為夥伴動態塑形 */
  shot(opts: ShotAudioOpts = {}): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    const isBuddy = !!opts.buddy;
    const isSniper = !!opts.sniper;
    const isBerserk = !!opts.berserk;
    const shots = opts.shots ?? 1;
    const weapon = opts.weapon ?? 'pistol';

    // 奶蛋專屬：扇形光波（聖奶能量擴散音：雙諧波上升下滑＋清亮氣流掃頻）
    if (weapon === 'fanwave' && !isBuddy) {
      const outW = isBerserk && this.driveNode ? this.driveNode : this.sfxGain!;
      const dur = isSniper ? 0.28 : 0.22;
      const osc1 = ctx.createOscillator();
      osc1.type = 'triangle';
      osc1.frequency.setValueAtTime(jitter(isBerserk ? 680 : 540, 0.06), now);
      osc1.frequency.exponentialRampToValueAtTime(isSniper ? 160 : 210, now + dur);
      const g1 = ctx.createGain();
      g1.gain.setValueAtTime(0.001, now);
      g1.gain.linearRampToValueAtTime(0.32, now + 0.018);
      g1.gain.exponentialRampToValueAtTime(0.001, now + dur);
      osc1.connect(g1).connect(outW);
      osc1.start(now);
      osc1.stop(now + dur + 0.02);

      const osc2 = ctx.createOscillator();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(jitter(isBerserk ? 1320 : 1080, 0.06), now);
      osc2.frequency.exponentialRampToValueAtTime(420, now + dur * 0.85);
      const g2 = ctx.createGain();
      g2.gain.setValueAtTime(0.001, now);
      g2.gain.linearRampToValueAtTime(0.18, now + 0.015);
      g2.gain.exponentialRampToValueAtTime(0.001, now + dur * 0.9);
      osc2.connect(g2).connect(this.sfxGain!);
      osc2.start(now);
      osc2.stop(now + dur);

      const whoosh = this.makeNoise(this.pinkNoise!);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 1.4;
      bp.frequency.setValueAtTime(2200, now);
      bp.frequency.exponentialRampToValueAtTime(520, now + dur);
      const wg = ctx.createGain();
      wg.gain.setValueAtTime(0.24, now);
      wg.gain.exponentialRampToValueAtTime(0.001, now + dur);
      whoosh.connect(bp).connect(wg).connect(this.sfxGain!);
      whoosh.start(now, Math.random() * 0.7, dur + 0.02);
      return;
    }

    // 夥伴開槍稍微輕一點、音高高一點，層次分明不搶戲
    const isSmg = weapon === 'smg' && !isBuddy;
    const isShotgun = weapon === 'shotgun' && !isBuddy;
    const volScale = isBuddy ? 0.42 : isSmg ? 0.72 : isShotgun ? 1.18 : 1;
    const pitchBase = isBuddy ? 1.24 : isShotgun ? 0.66 : isSmg ? 1.32 : isSniper ? 0.72 : 1;
    const spreadBoost = isShotgun ? 0.25 : Math.min(0.28, (shots - 1) * 0.07);
    const out = (isBerserk || isShotgun) && !isBuddy && this.driveNode ? this.driveNode : this.sfxGain!;

    // 1. 槍口爆裂瞬態（帶通＋高通噪聲）
    const crackDur = isShotgun ? 0.17 : isSniper ? 0.14 : isSmg ? 0.042 : isBerserk ? 0.055 : 0.075;
    const noise = this.makeNoise(isShotgun ? this.pinkNoise! : this.whiteNoise!);
    const hp = ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.setValueAtTime(jitter((isShotgun ? 1150 : isSniper ? 1400 : isSmg ? 2550 : isBerserk ? 2400 : 1900) * pitchBase, 0.1), now);
    hp.Q.value = isShotgun ? 0.55 : isSniper ? 0.65 : isSmg ? 1.15 : 0.9;
    const nGain = ctx.createGain();
    const crackPeak = (isShotgun ? 0.62 : isSniper ? 0.56 : 0.36 + spreadBoost * 0.4) * volScale;
    nGain.gain.setValueAtTime(crackPeak, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + crackDur);
    noise.connect(hp).connect(nGain).connect(out);
    noise.start(now, Math.random() * 0.9, crackDur + 0.02);

    // 2. 槍身低頻衝擊（快速下掃的打擊感）
    const bodyDur = isShotgun ? 0.2 : isSniper ? 0.16 : isSmg ? 0.045 : isBerserk ? 0.065 : 0.08;
    const osc = ctx.createOscillator();
    osc.type = isBerserk || isShotgun ? 'sawtooth' : 'triangle';
    const fStart = jitter((isShotgun ? 145 : isSniper ? 165 : isSmg ? 280 : isBerserk ? 260 : 225) * pitchBase, 0.07);
    const fEnd = (isShotgun ? 32 : isSniper ? 36 : isSmg ? 72 : 54) * pitchBase;
    osc.frequency.setValueAtTime(fStart, now);
    osc.frequency.exponentialRampToValueAtTime(fEnd, now + bodyDur);
    const bGain = ctx.createGain();
    bGain.gain.setValueAtTime((isShotgun ? 0.58 : isSniper ? 0.52 : 0.34 + spreadBoost * 0.35) * volScale, now);
    bGain.gain.exponentialRampToValueAtTime(0.001, now + bodyDur);
    osc.connect(bGain).connect(out);
    osc.start(now);
    osc.stop(now + bodyDur + 0.01);

    // 3. 霰彈槍／狙擊加成：厚重氣浪尾音與機械清脆聲
    if ((isSniper || isShotgun) && !isBuddy) {
      const tailDur = isShotgun ? 0.26 : 0.24;
      const tail = this.makeNoise(this.pinkNoise!);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(isShotgun ? 920 : 1100, now);
      lp.frequency.exponentialRampToValueAtTime(190, now + tailDur);
      const tGain = ctx.createGain();
      tGain.gain.setValueAtTime(isShotgun ? 0.38 : 0.32, now + 0.01);
      tGain.gain.exponentialRampToValueAtTime(0.001, now + tailDur);
      tail.connect(lp).connect(tGain).connect(this.sfxGain!);
      tail.start(now, Math.random() * 0.8, tailDur + 0.02);
    } else if (!isBuddy) {
      // 輕微滑套清脆機械聲
      const click = ctx.createOscillator();
      click.type = 'square';
      click.frequency.setValueAtTime(jitter(isSmg ? 3600 : isBerserk ? 3400 : 2900, 0.1), now);
      click.frequency.exponentialRampToValueAtTime(950, now + 0.016);
      const cGain = ctx.createGain();
      cGain.gain.setValueAtTime(isSmg ? 0.05 : 0.065, now);
      cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.018);
      click.connect(cGain).connect(this.sfxGain!);
      click.start(now);
      click.stop(now + 0.02);
    }
  }

  /** 子彈命中殭屍（帶節流；坦克會更沉悶厚重） */
  hit(isTank = false): void {
    const ctx = this.ready();
    if (!ctx) return;
    if (!this.allow('hit', CONFIG.audio.throttleMs.hit)) return;
    const now = ctx.currentTime;

    // 肉體／盔甲鈍擊
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(jitter(isTank ? 125 : 185, 0.12), now);
    osc.frequency.exponentialRampToValueAtTime(isTank ? 42 : 68, now + 0.055);
    const oGain = ctx.createGain();
    oGain.gain.setValueAtTime(isTank ? 0.34 : 0.22, now);
    oGain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    osc.connect(oGain).connect(this.sfxGain!);
    osc.start(now);
    osc.stop(now + 0.065);

    // 飛濺脆響
    const noise = this.makeNoise(this.whiteNoise!);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(jitter(isTank ? 620 : 1250, 0.16), now);
    bp.Q.value = isTank ? 1.8 : 1.1;
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(isTank ? 0.24 : 0.17, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.048);
    noise.connect(bp).connect(nGain).connect(this.sfxGain!);
    noise.start(now, Math.random() * 0.9, 0.06);
  }

  /** 子彈打中牆壁／障礙物的低悶水泥撞擊聲 */
  ricochet(): void {
    const ctx = this.ready();
    if (!ctx) return;
    if (!this.allow('ricochet', CONFIG.audio.throttleMs.ricochet)) return;
    const now = ctx.currentTime;

    // 1. 低悶水泥撞擊噪聲（高頻全砍，紮實厚重不刺耳）
    const thud = this.makeNoise(this.pinkNoise!);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(jitter(460, 0.14), now);
    lp.frequency.exponentialRampToValueAtTime(125, now + 0.06);
    lp.Q.value = 0.7;
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.32, now);
    tg.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
    thud.connect(lp).connect(tg).connect(this.sfxGain!);
    thud.start(now, Math.random() * 0.85, 0.08);

    // 2. 牆體沉悶反震（極短低音鈍響，無尖銳嘯音）
    const body = ctx.createOscillator();
    body.type = 'sine';
    body.frequency.setValueAtTime(jitter(115, 0.12), now);
    body.frequency.exponentialRampToValueAtTime(38, now + 0.044);
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.24, now);
    bg.gain.exponentialRampToValueAtTime(0.001, now + 0.048);
    body.connect(bg).connect(this.sfxGain!);
    body.start(now);
    body.stop(now + 0.055);

    // 3. 極輕微水泥碎屑聲（壓在中低頻，不刺耳）
    const grit = this.makeNoise(this.whiteNoise!);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(jitter(680, 0.16), now);
    bp.Q.value = 1.2;
    const gg = ctx.createGain();
    gg.gain.setValueAtTime(0.065, now);
    gg.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
    grit.connect(bp).connect(gg).connect(this.sfxGain!);
    grit.start(now, Math.random() * 0.9, 0.036);
  }

  /** 殭屍擊殺音效（坦克有專屬重低音倒地爆裂） */
  zombieDeath(isTank = false): void {
    const ctx = this.ready();
    if (!ctx) return;
    // 坦克擊殺不吃一般節流，一定播出來
    if (!isTank && !this.allow('death', CONFIG.audio.throttleMs.death)) return;
    const now = ctx.currentTime;

    if (isTank) {
      // 坦克倒下：重低音震地＋厚重碎裂聲
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(118, now);
      sub.frequency.exponentialRampToValueAtTime(28, now + 0.36);
      const sg = ctx.createGain();
      sg.gain.setValueAtTime(0.65, now);
      sg.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
      sub.connect(sg).connect(this.driveNode ?? this.sfxGain!);
      sub.start(now);
      sub.stop(now + 0.4);

      const burst = this.makeNoise(this.pinkNoise!);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(1400, now);
      lp.frequency.exponentialRampToValueAtTime(180, now + 0.32);
      const bg = ctx.createGain();
      bg.gain.setValueAtTime(0.42, now);
      bg.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
      burst.connect(lp).connect(bg).connect(this.sfxGain!);
      burst.start(now, Math.random() * 0.7, 0.36);
      return;
    }

    // 一般／快速殭屍：俐落的爆開低悶聲
    const pop = ctx.createOscillator();
    pop.type = 'triangle';
    pop.frequency.setValueAtTime(jitter(160, 0.15), now);
    pop.frequency.exponentialRampToValueAtTime(48, now + 0.11);
    const pg = ctx.createGain();
    pg.gain.setValueAtTime(0.24, now);
    pg.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    pop.connect(pg).connect(this.sfxGain!);
    pop.start(now);
    pop.stop(now + 0.13);

    const splat = this.makeNoise(this.pinkNoise!);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(jitter(760, 0.18), now);
    bp.Q.value = 0.9;
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.2, now);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    splat.connect(bp).connect(sg).connect(this.sfxGain!);
    splat.start(now, Math.random() * 0.8, 0.13);
  }

  /**
   * 殭屍喉音低吼／嘶吼（共振峰人聲合成＋氣音沙啞感＋左右聲道定位）。
   * 由全域節流控制，無論場上有幾百隻殭屍，同時最多只有 1 聲，幾乎不吃效能。
   * @param kind 一般低吟 / 快速嘶吼 / 坦克沉重咆哮
   * @param proximity 0~1，越靠近奶蛙越大聲
   * @param pan -1（左）~ +1（右），依殭屍相對位置定位
   */
  zombieGroan(kind: ZombieVoiceKind = 'normal', proximity = 0.7, pan = 0): void {
    const ctx = this.ready();
    if (!ctx) return;
    if (!this.allow('zombieGroan', CONFIG.audio.throttleMs.zombieGroan)) return;
    const now = ctx.currentTime;
    const prox = Math.max(0.15, Math.min(1, proximity));

    const isTank = kind === 'tank';
    const isRunner = kind === 'runner';
    const dur = isTank ? jitter(0.88, 0.14) : isRunner ? jitter(0.36, 0.15) : jitter(0.6, 0.18);
    const f0 = jitter(isTank ? 66 : isRunner ? 188 : 112, 0.14);
    const f1 = f0 * (isRunner ? 0.64 : 0.72);

    // 輸出路徑：可選左右聲道定位 → 坦克走微過載增加厚重感
    const dest = isTank && this.driveNode ? this.driveNode : this.sfxGain!;
    let out: AudioNode = dest;
    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(Math.max(-0.75, Math.min(0.75, pan)), now);
      panner.connect(dest);
      out = panner;
    }

    // 總音量包絡（平緩起音、自然垂落，像從喉嚨嘆出來的聲音）
    const env = ctx.createGain();
    const peak = (isTank ? 0.34 : isRunner ? 0.22 : 0.24) * (0.35 + 0.65 * prox);
    const atk = isRunner ? 0.045 : 0.095;
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + atk);
    env.gain.setValueAtTime(peak * 0.85, now + dur * 0.55);
    env.gain.exponentialRampToValueAtTime(0.0008, now + dur);
    env.connect(out);

    // 雙共振峰濾波器（模擬口腔與喉嚨共鳴，讓鋸齒波變成「呃啊／吼」人聲）
    const form1 = ctx.createBiquadFilter();
    form1.type = 'bandpass';
    form1.Q.value = isTank ? 3.5 : 4.2;
    form1.frequency.setValueAtTime(jitter(isTank ? 270 : isRunner ? 620 : 410, 0.1), now);
    form1.frequency.exponentialRampToValueAtTime(isTank ? 185 : isRunner ? 430 : 300, now + dur);

    const form2 = ctx.createBiquadFilter();
    form2.type = 'bandpass';
    form2.Q.value = isTank ? 4.2 : 5.0;
    form2.frequency.setValueAtTime(jitter(isTank ? 660 : isRunner ? 1600 : 960, 0.1), now);
    form2.frequency.exponentialRampToValueAtTime(isTank ? 470 : isRunner ? 1150 : 730, now + dur);

    const form2Gain = ctx.createGain();
    form2Gain.gain.value = isRunner ? 0.7 : 0.52;
    form1.connect(env);
    form2.connect(form2Gain).connect(env);

    // 聲帶音源（鋸齒波）＋ 喉嚨沙啞顫音 LFO（模仿殭屍痰音／氣泡音）
    const voice = ctx.createOscillator();
    voice.type = 'sawtooth';
    voice.frequency.setValueAtTime(f0, now);
    voice.frequency.exponentialRampToValueAtTime(f1, now + dur);

    const rattle = ctx.createOscillator();
    rattle.type = 'sine';
    rattle.frequency.setValueAtTime(jitter(isTank ? 13 : isRunner ? 28 : 21, 0.15), now);
    const rattleDepth = ctx.createGain();
    rattleDepth.gain.value = isTank ? 8 : isRunner ? 14 : 9;
    rattle.connect(rattleDepth).connect(voice.frequency);

    const vGain = ctx.createGain();
    vGain.gain.value = 0.72;
    voice.connect(vGain);
    vGain.connect(form1);
    vGain.connect(form2);

    // 沙啞喉嚨氣音（粉紅噪聲一起過共振峰，去掉電子味）
    const breath = this.makeNoise(this.pinkNoise!);
    const brGain = ctx.createGain();
    brGain.gain.value = isRunner ? 0.55 : 0.38;
    breath.connect(brGain);
    brGain.connect(form1);
    brGain.connect(form2);

    voice.start(now);
    rattle.start(now);
    breath.start(now, Math.random() * 0.7, dur + 0.04);
    voice.stop(now + dur + 0.03);
    rattle.stop(now + dur + 0.03);
  }

  /** 副武器：電漿球電到殭屍 */
  orbitHit(): void {
    const ctx = this.ready();
    if (!ctx) return;
    if (!this.allow('orbitHit', CONFIG.audio.throttleMs.orbitHit)) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(jitter(540, 0.12), now);
    osc.frequency.exponentialRampToValueAtTime(190, now + 0.065);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1100;
    bp.Q.value = 2.2;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.2, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    osc.connect(bp).connect(g).connect(this.sfxGain!);
    osc.start(now);
    osc.stop(now + 0.075);
  }

  /** 副武器：連鎖閃電（短促、高頻、帶顫動的電流聲） */
  chainZap(): void {
    const ctx = this.ready();
    if (!ctx) return;
    if (!this.allow('chainZap', CONFIG.audio.throttleMs.chainZap)) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime(jitter(1500, 0.1), now);
    osc.frequency.exponentialRampToValueAtTime(320, now + 0.12);
    // 快速顫動：用低頻方波調變音量，聽起來像劈啪放電
    const trem = ctx.createOscillator();
    trem.type = 'square';
    trem.frequency.value = 55;
    const tremGain = ctx.createGain();
    tremGain.gain.value = 0.5;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 600;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    trem.connect(tremGain).connect(g.gain);
    osc.connect(hp).connect(g).connect(this.sfxGain!);
    osc.start(now);
    trem.start(now);
    osc.stop(now + 0.15);
    trem.stop(now + 0.15);
  }

  /** 衝撞：撞飛殭屍的悶響 */
  ram(): void {
    const ctx = this.ready();
    if (!ctx) return;
    if (!this.allow('ram', CONFIG.audio.throttleMs.ram)) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(jitter(170, 0.1), now);
    osc.frequency.exponentialRampToValueAtTime(55, now + 0.13);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.32, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(g).connect(this.sfxGain!);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  /** 金卡「奶狗！」撲咬命中（脆響咬合＋衝擊推開） */
  dogBite(hits = 1): void {
    const ctx = this.ready();
    if (!ctx) return;
    if (!this.allow('dogBite', 95)) return;
    const now = ctx.currentTime;
    const boost = Math.min(1.3, 1 + (hits - 1) * 0.08);

    // 牙齒咬合脆響
    const snap = this.makeNoise(this.whiteNoise!);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(jitter(2100, 0.14), now);
    bp.Q.value = 1.6;
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.22 * boost, now);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
    snap.connect(bp).connect(sg).connect(this.sfxGain!);
    snap.start(now, Math.random() * 0.8, 0.06);

    // 撲咬短促低吼
    this.tone(jitter(290, 0.1), 130, 0.085, 'sawtooth', 0.14 * boost, now);
  }

  /** 巨石巨屍登場／舉石蓄力：極低沉共鳴巨獸咆哮 */
  behemothRoar(): void {
    const ctx = this.ready();
    if (!ctx) return;
    if (!this.allow('behemothRoar', 420)) return;
    const now = ctx.currentTime;
    const dur = 0.68;

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(jitter(98, 0.06), now);
    osc.frequency.linearRampToValueAtTime(118, now + 0.14);
    osc.frequency.exponentialRampToValueAtTime(42, now + dur);

    const sub = ctx.createOscillator();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(52, now);
    sub.frequency.exponentialRampToValueAtTime(28, now + dur);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(480, now);
    lp.frequency.exponentialRampToValueAtTime(160, now + dur);
    lp.Q.value = 3.2;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.34, now + 0.08);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);

    const out = this.driveNode ?? this.sfxGain!;
    osc.connect(lp).connect(g).connect(out);
    sub.connect(g);
    osc.start(now);
    sub.start(now);
    osc.stop(now + dur + 0.03);
    sub.stop(now + dur + 0.03);

    // 喉頭粗糙氣音
    const noise = this.makeNoise(this.pinkNoise!);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(340, now);
    bp.Q.value = 1.6;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.18, now + 0.04);
    ng.gain.exponentialRampToValueAtTime(0.001, now + dur * 0.85);
    noise.connect(bp).connect(ng).connect(this.sfxGain!);
    noise.start(now, Math.random() * 0.8, dur);
  }

  /** 巨石出手：沉重破風呼嘯 */
  boulderThrow(): void {
    const ctx = this.ready();
    if (!ctx) return;
    if (!this.allow('boulderThrow', 160)) return;
    const now = ctx.currentTime;
    const dur = 0.28;

    const noise = this.makeNoise(this.pinkNoise!);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(jitter(360, 0.1), now);
    bp.frequency.exponentialRampToValueAtTime(110, now + dur);
    bp.Q.value = 1.4;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.001, now);
    ng.gain.linearRampToValueAtTime(0.32, now + 0.05);
    ng.gain.exponentialRampToValueAtTime(0.001, now + dur);
    noise.connect(bp).connect(ng).connect(this.sfxGain!);
    noise.start(now, Math.random() * 0.8, dur + 0.02);

    this.tone(jitter(135, 0.08), 58, 0.16, 'triangle', 0.24, now);
  }

  /** 巨石砸地：重低音震地＋混凝土碎裂聲 */
  boulderImpact(): void {
    const ctx = this.ready();
    if (!ctx) return;
    if (!this.allow('boulderImpact', 120)) return;
    const now = ctx.currentTime;

    // 1. 震地低頻重擊
    const boom = ctx.createOscillator();
    boom.type = 'triangle';
    boom.frequency.setValueAtTime(jitter(108, 0.08), now);
    boom.frequency.exponentialRampToValueAtTime(26, now + 0.36);
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.58, now);
    bg.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
    boom.connect(bg).connect(this.driveNode ?? this.sfxGain!);
    boom.start(now);
    boom.stop(now + 0.42);

    // 2. 柏油與水泥塊爆裂高頻脆響
    const crack = this.makeNoise(this.whiteNoise!);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(jitter(1150, 0.15), now);
    bp.frequency.exponentialRampToValueAtTime(240, now + 0.28);
    bp.Q.value = 0.8;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.42, now);
    cg.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    crack.connect(bp).connect(cg).connect(this.sfxGain!);
    crack.start(now, Math.random() * 0.9, 0.32);
  }

  /** 奶狗出場叫兩聲（俏皮短汪） */
  dogBark(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    for (let k = 0; k < 2; k++) {
      const t = now + k * 0.13;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      const f0 = k === 0 ? 390 : 440;
      osc.frequency.setValueAtTime(f0 * 0.78, t);
      osc.frequency.exponentialRampToValueAtTime(f0 * 1.15, t + 0.035);
      osc.frequency.exponentialRampToValueAtTime(f0 * 0.62, t + 0.1);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 950;
      bp.Q.value = 2.0;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.24, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.105);
      osc.connect(bp).connect(g).connect(this.sfxGain!);
      osc.start(t);
      osc.stop(t + 0.12);
    }
  }

  /** 副武器：震波釋放 */
  shockwave(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;

    // 低頻衝擊波
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(170, now);
    sub.frequency.exponentialRampToValueAtTime(34, now + 0.3);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.55, now);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    sub.connect(sg).connect(this.driveNode ?? this.sfxGain!);
    sub.start(now);
    sub.stop(now + 0.36);

    // 氣浪擴散掃頻
    const whoosh = this.makeNoise(this.pinkNoise!);
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.Q.value = 1.6;
    flt.frequency.setValueAtTime(1600, now);
    flt.frequency.exponentialRampToValueAtTime(180, now + 0.28);
    const wg = ctx.createGain();
    wg.gain.setValueAtTime(0.36, now);
    wg.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    whoosh.connect(flt).connect(wg).connect(this.sfxGain!);
    whoosh.start(now, Math.random() * 0.7, 0.32);
  }

  // ═══════════════════════════════════════════════
  // 二、玩家狀態與臨場回饋（受傷、力竭、心跳、腳步）
  // ═══════════════════════════════════════════════

  /** 奶蛙受傷（傷害越大越重） */
  hurt(amount = 10): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    const scale = Math.min(1.4, Math.max(0.7, amount / 10));

    // 重擊鈍痛
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(150, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.18);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(520, now);
    lp.frequency.exponentialRampToValueAtTime(120, now + 0.18);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.44 * scale, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    osc.connect(lp).connect(g).connect(this.driveNode ?? this.sfxGain!);
    osc.start(now);
    osc.stop(now + 0.22);

    // 撕裂雜訊衝擊
    const n = this.makeNoise(this.whiteNoise!);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 920;
    bp.Q.value = 0.8;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.28 * scale, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    n.connect(bp).connect(ng).connect(this.sfxGain!);
    n.start(now, Math.random() * 0.8, 0.14);
  }

  /** 能量耗盡進入力竭 */
  exhausted(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;

    // 輕微漏氣／斷電下沉音
    this.tone(320, 170, 0.14, 'triangle', 0.14, now);
    this.tone(210, 115, 0.16, 'triangle', 0.12, now + 0.08);
    const n = this.makeNoise(this.pinkNoise!);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(900, now);
    bp.frequency.exponentialRampToValueAtTime(320, now + 0.22);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.12, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    n.connect(bp).connect(ng).connect(this.sfxGain!);
    n.start(now, Math.random() * 0.8, 0.24);
  }

  /** 心跳「咚咚」（腎上腺素較強勁，低血量較深沉內斂） */
  heartbeat(firstBeat: boolean, kind: 'adrenaline' | 'lowhp'): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    const isAdr = kind === 'adrenaline';

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const f0 = firstBeat ? (isAdr ? 82 : 66) : isAdr ? 102 : 80;
    const f1 = firstBeat ? 34 : 42;
    const dur = firstBeat ? 0.13 : 0.1;
    osc.frequency.setValueAtTime(f0, now);
    osc.frequency.exponentialRampToValueAtTime(f1, now + dur);

    const g = ctx.createGain();
    const peak = (isAdr ? 0.34 : 0.2) * (firstBeat ? 1 : 0.78);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(peak, now + 0.014);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(g).connect(this.sfxGain!);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  /** 奔跑時的輕微柏油路腳步聲（低音量點綴，不搶槍聲） */
  footstep(adrenaline = false): void {
    const ctx = this.ready();
    if (!ctx) return;
    if (!this.allow('step', CONFIG.audio.throttleMs.step)) return;
    const now = ctx.currentTime;

    const n = this.makeNoise(this.pinkNoise!);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(jitter(adrenaline ? 760 : 540, 0.18), now);
    bp.Q.value = 1.4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(adrenaline ? 0.095 : 0.07, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.042);
    n.connect(bp).connect(g).connect(this.sfxGain!);
    n.start(now, Math.random() * 0.9, 0.05);
  }

  // ═══════════════════════════════════════════════
  // 三、補給、升級與特殊卡（90s 霓虹街機合成音）
  // ═══════════════════════════════════════════════

  /** 撿奶糖：清脆 90s 街機雙音，連續撿取會自動爬升音高！ */
  pickupCandy(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const nowMs = performance.now();
    if (nowMs - this.lastCandyAt < 1100) {
      this.candyCombo = Math.min(7, this.candyCombo + 1);
    } else {
      this.candyCombo = 0;
    }
    this.lastCandyAt = nowMs;

    // 五聲音階爬升：C, D, E, G, A, C+, D+, E+
    const pentatonic = [0, 2, 4, 7, 9, 12, 14, 16];
    const shift = pentatonic[this.candyCombo];
    const now = ctx.currentTime;
    const f1 = semi(880, shift);
    const f2 = semi(1318.5, shift);
    this.arcadeNote(f1, 0.055, 'square', 0.11, now);
    this.arcadeNote(f2, 0.13, 'triangle', 0.18, now + 0.045);
    this.arcadeNote(f2 * 1.005, 0.12, 'square', 0.07, now + 0.045);
  }

  /** 撿愛心補血：溫暖上揚的 90s 回復和弦 */
  pickupHeal(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6
    notes.forEach((hz, idx) => {
      const t = now + idx * 0.048;
      this.arcadeNote(hz, 0.14, 'triangle', 0.18, t);
      this.arcadeNote(hz * 2, 0.09, 'sine', 0.06, t);
    });
  }

  /** 撿閃電補能量：高速充能霓虹電弧音 */
  pickupEnergy(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(1480, now + 0.17);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2800, now);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.14, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    osc.connect(lp).connect(g).connect(this.sfxGain!);
    osc.start(now);
    osc.stop(now + 0.2);

    this.arcadeNote(1318.5, 0.12, 'square', 0.09, now + 0.11);
  }

  /** 金卡「吸血」觸發回血（極輕微的高頻微光音，不干擾戰鬥） */
  lifesteal(): void {
    const ctx = this.ready();
    if (!ctx) return;
    if (!this.allow('lifesteal', CONFIG.audio.throttleMs.lifesteal)) return;
    const now = ctx.currentTime;
    this.tone(520, 840, 0.09, 'sine', 0.075, now);
  }

  /** 升級彈窗出現：播放奶蛙招牌大笑（載入失敗時退回 90s 街機升級號角；金／紅卡保留點綴） */
  levelUp(specialTier: 'gold' | 'red' | null = null): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;

    if (this.levelUpBuf) {
      this.stopLevelUpLaugh();
      const src = ctx.createBufferSource();
      src.buffer = this.levelUpBuf;
      src.playbackRate.value = jitter(1, 0.025); // 微幅音高浮動，連升多級聽起來更生動
      const g = ctx.createGain();
      g.gain.value = CONFIG.audio.levelUpLaughVolume;
      src.connect(g).connect(this.sfxGain!);
      src.onended = () => {
        if (this.levelUpSrc === src) this.levelUpSrc = null;
      };
      src.start(now);
      this.levelUpSrc = src;
    } else {
      const arp = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6
      arp.forEach((hz, idx) => {
        const t = now + idx * 0.055;
        const last = idx === arp.length - 1;
        const dur = last ? 0.34 : 0.1;
        this.arcadeNote(hz, dur, 'square', last ? 0.12 : 0.1, t);
        this.arcadeNote(hz * 1.006, dur, 'triangle', last ? 0.18 : 0.13, t);
      });
    }

    if (specialTier === 'gold') {
      // 傳說金卡現身：高音清脆星光和弦
      [1318.5, 1567.98, 2093].forEach((hz, idx) => {
        this.arcadeNote(hz, 0.38, 'sine', 0.11, now + 0.08 + idx * 0.045);
      });
    } else if (specialTier === 'red') {
      // 限時紅卡現身：低沉脈衝電音張力
      this.tone(130.8, 261.6, 0.28, 'sawtooth', 0.13, now + 0.06);
    }
  }

  /** 選卡滑鼠懸停輕微滴答聲 */
  cardHover(): void {
    const ctx = this.ready();
    if (!ctx) return;
    if (!this.allow('hover', 45)) return;
    this.arcadeNote(920, 0.028, 'square', 0.045, ctx.currentTime);
  }

  /** 選卡確認（普通／回血／金卡／紅卡各有特色） */
  cardPick(kind: CardPickKind, specialId?: string): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;

    if (kind === 'gold') {
      // 金卡：華麗 90s 傳說強化和弦
      const chord = [523.25, 659.25, 783.99, 987.77, 1318.5]; // Cmaj9
      chord.forEach((hz, idx) => {
        const t = now + idx * 0.045;
        this.arcadeNote(hz, 0.42, 'triangle', 0.16, t);
        this.arcadeNote(hz * 1.004, 0.32, 'square', 0.07, t);
      });
      if (specialId === 'buddy') {
        // 奶粉出場：再疊一段可愛俐落的傳送閃光滑音
        this.tone(660, 1760, 0.18, 'sine', 0.14, now + 0.18);
      }
      return;
    }

    if (kind === 'red') {
      if (specialId === 'adrenaline') {
        // 腎上腺素注入：針筒氣壓嘶聲＋重低音衝擊＋心跳啟動
        const hiss = this.makeNoise(this.whiteNoise!);
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(3200, now);
        const hg = ctx.createGain();
        hg.gain.setValueAtTime(0.22, now);
        hg.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
        hiss.connect(hp).connect(hg).connect(this.sfxGain!);
        hiss.start(now, Math.random() * 0.8, 0.18);

        this.tone(130, 42, 0.26, 'sine', 0.45, now + 0.04);
        this.tone(240, 880, 0.24, 'sawtooth', 0.12, now + 0.05);
      } else {
        // 狂暴啟動：過載電音咆哮和弦
        const out = this.driveNode ?? this.sfxGain!;
        [146.8, 220, 293.66].forEach((hz) => {
          const osc = ctx.createOscillator();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(hz, now);
          osc.frequency.exponentialRampToValueAtTime(hz * 1.25, now + 0.28);
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.14, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
          osc.connect(g).connect(out);
          osc.start(now);
          osc.stop(now + 0.36);
        });
      }
      return;
    }

    if (kind === 'heal') {
      this.pickupHeal();
      return;
    }

    // 一般能力卡：清脆俐落的街機確認雙音
    this.arcadeNote(659.25, 0.065, 'square', 0.1, now);
    this.arcadeNote(987.77, 0.14, 'square', 0.11, now + 0.05);
    this.arcadeNote(987.77, 0.16, 'triangle', 0.15, now + 0.05);
  }

  /** 紅卡限時效果結束 */
  buffExpire(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    this.arcadeNote(587.33, 0.09, 'triangle', 0.14, now);
    this.arcadeNote(440, 0.09, 'triangle', 0.13, now + 0.07);
    this.arcadeNote(293.66, 0.18, 'sawtooth', 0.1, now + 0.14);
  }

  // ═══════════════════════════════════════════════
  // 四、危機警報與系統介面（屍潮、暫停、結算、重來）
  // ═══════════════════════════════════════════════

  /** 屍潮來襲 3 秒警報：三聲緊張的霓虹防空警報掃頻 */
  waveWarning(): void {
    const ctx = this.ready();
    if (!ctx) return;
    this.stopWaveAlarm();
    const now = ctx.currentTime;
    for (let k = 0; k < 3; k++) {
      const t = now + k * 0.85;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(420, t);
      osc.frequency.linearRampToValueAtTime(760, t + 0.32);
      osc.frequency.linearRampToValueAtTime(440, t + 0.64);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1100;
      bp.Q.value = 1.5;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.16, t + 0.06);
      g.gain.setValueAtTime(0.16, t + 0.5);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.68);
      osc.connect(bp).connect(g).connect(this.sfxGain!);
      osc.start(t);
      osc.stop(t + 0.7);
      this.waveAlarmNodes.push(osc);
    }
  }

  /** 強制中斷還在響的屍潮警報（例如死亡、重來、暫停） */
  stopWaveAlarm(): void {
    for (const osc of this.waveAlarmNodes) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // 已結束
      }
    }
    this.waveAlarmNodes.length = 0;
  }

  /** 屍潮正式湧現的低沉號角震動 */
  waveSpawn(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    this.tone(92, 52, 0.45, 'sawtooth', 0.24, now);
    this.tone(138, 78, 0.4, 'triangle', 0.16, now);
  }

  /** 暫停／繼續 */
  pause(paused: boolean): void {
    if (paused) this.stopWaveAlarm();
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (paused) {
      this.arcadeNote(660, 0.06, 'square', 0.08, now);
      this.arcadeNote(440, 0.1, 'square', 0.08, now + 0.055);
    } else {
      this.arcadeNote(440, 0.06, 'square', 0.08, now);
      this.arcadeNote(660, 0.1, 'square', 0.08, now + 0.055);
    }
  }

  /** 遊戲結束（打破紀錄會多一段閃亮彩蛋音） */
  gameOver(isNewBest = false): void {
    this.stopWaveAlarm();
    this.stopLevelUpLaugh();
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    // 經典街機小調下行：E4 → D#4 → D4 → C4 → A3
    const notes = [329.63, 311.13, 293.66, 261.63, 220];
    notes.forEach((hz, idx) => {
      const t = now + idx * 0.13;
      const last = idx === notes.length - 1;
      this.arcadeNote(hz, last ? 0.55 : 0.14, 'sawtooth', 0.12, t);
      this.arcadeNote(hz * 0.5, last ? 0.6 : 0.14, 'triangle', 0.16, t);
    });

    if (isNewBest) {
      [783.99, 1046.5, 1318.5, 1567.98].forEach((hz, idx) => {
        this.arcadeNote(hz, 0.24, 'square', 0.085, now + 0.8 + idx * 0.065);
      });
    }
  }

  /** 再來一局 */
  restart(): void {
    this.stopWaveAlarm();
    this.stopLevelUpLaugh();
    this.candyCombo = 0;
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    [440, 554.37, 659.25, 880].forEach((hz, idx) => {
      this.arcadeNote(hz, idx === 3 ? 0.22 : 0.07, 'square', 0.09, now + idx * 0.045);
    });
  }

  /** 一般按鈕點擊音（靜音取消／切換開關時用） */
  uiClick(): void {
    if (this._sfxMuted) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    this.arcadeNote(880, 0.045, 'square', 0.08, ctx.currentTime);
  }

  // ═══════════════════════════════════════════════
  // 內部工具
  // ═══════════════════════════════════════════════

  /** 開局先抓升級大笑音檔的原始位元組（不需要等 AudioContext 解鎖） */
  private async prefetchLevelUpLaugh(): Promise<void> {
    try {
      const res = await fetch(import.meta.env.BASE_URL + CONFIG.audio.levelUpLaughUrl);
      if (!res.ok) return;
      this.levelUpRaw = await res.arrayBuffer();
      this.decodeLevelUpLaugh();
    } catch {
      // 載入失敗時升級會自動退回街機合成音
    }
  }

  private decodeLevelUpLaugh(): void {
    const ctx = this.ctx;
    const raw = this.levelUpRaw;
    if (!ctx || !raw || this.levelUpBuf) return;
    this.levelUpRaw = null;
    ctx
      .decodeAudioData(raw.slice(0))
      .then((buf) => {
        this.levelUpBuf = buf;
      })
      .catch(() => {});
  }

  private stopLevelUpLaugh(): void {
    if (!this.levelUpSrc) return;
    try {
      this.levelUpSrc.stop();
      this.levelUpSrc.disconnect();
    } catch {
      // 已結束
    }
    this.levelUpSrc = null;
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const AC =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;

    const ctx = new AC();
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -10;
    compressor.knee.value = 18;
    compressor.ratio.value = 6;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.12;

    const master = ctx.createGain();
    const sfx = ctx.createGain();
    const bgm = ctx.createGain();

    const drive = ctx.createWaveShaper();
    drive.curve = makeDriveCurve(3.5);
    drive.oversample = '2x';
    drive.connect(sfx);

    sfx.connect(compressor);
    bgm.connect(compressor);
    compressor.connect(master);
    master.connect(ctx.destination);

    this.ctx = ctx;
    this.masterGain = master;
    this.sfxGain = sfx;
    this.bgmGain = bgm;
    this.driveNode = drive;

    this.whiteNoise = this.buildNoiseBuffer(ctx, false);
    this.pinkNoise = this.buildNoiseBuffer(ctx, true);
    this.bgmSeq.attach(ctx, bgm, this.whiteNoise);
    this.decodeLevelUpLaugh();
    this.syncGains();
    return ctx;
  }

  private ready(): AudioContext | null {
    if (this._sfxMuted) return null;
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return null;
    return ctx;
  }

  private syncGains(): void {
    if (!this.ctx || !this.masterGain || !this.sfxGain || !this.bgmGain) return;
    const now = this.ctx.currentTime;
    this.masterGain.gain.setTargetAtTime(CONFIG.audio.masterVolume, now, 0.015);
    this.sfxGain.gain.setTargetAtTime(this._sfxMuted ? 0 : this._sfxVolume, now, 0.015);
    this.bgmGain.gain.setTargetAtTime(this.effectiveBgmGain(), now, 0.03);
  }

  private allow(key: string, minMs: number): boolean {
    const now = performance.now();
    const prev = this.lastPlayed[key] ?? 0;
    if (now - prev < minMs) return false;
    this.lastPlayed[key] = now;
    return true;
  }

  private buildNoiseBuffer(ctx: AudioContext, pink: boolean): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * 1.5);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    if (!pink) {
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
      return buf;
    }
    // Paul Kellet 粉紅噪聲近似（低頻更厚實，適合氣浪、爆炸、腳步）
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      ch[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
    return buf;
  }

  private makeNoise(buf: AudioBuffer): AudioBufferSourceNode {
    const src = this.ctx!.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    return src;
  }

  /** 基礎滑音合成（快速包絡、不爆音） */
  private tone(
    fStart: number,
    fEnd: number,
    dur: number,
    type: OscillatorType,
    vol: number,
    startTime: number,
  ): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(fStart, startTime);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, fEnd), startTime + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, startTime);
    g.gain.linearRampToValueAtTime(vol, startTime + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0008, startTime + dur);
    osc.connect(g).connect(this.sfxGain!);
    osc.start(startTime);
    osc.stop(startTime + dur + 0.015);
  }

  /** 90s 街機感單音（略經低通濾波柔化刺耳高頻） */
  private arcadeNote(hz: number, dur: number, type: OscillatorType, vol: number, startTime: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(hz, startTime);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(type === 'square' || type === 'sawtooth' ? 3800 : 6000, startTime);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, startTime);
    g.gain.linearRampToValueAtTime(vol, startTime + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0008, startTime + dur);

    osc.connect(lp).connect(g).connect(this.sfxGain!);
    osc.start(startTime);
    osc.stop(startTime + dur + 0.02);
  }
}
