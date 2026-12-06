/**
 * 16-bit 重金屬街機動作風 BGM 即時合成器（Drop-C 降調 C 小調，138 BPM，16 小節完整曲式）。
 *
 * 保留原本 16 小節熱血主旋律結構（A → A' → B → C），將音域全面下沉並改為重金屬編制：
 * - **失真主奏電吉他**：旋律移低至厚實中低音域（Drop-C），雙鋸齒波送進吉他破音箱＋4x12 音箱模擬濾波
 * - **悶音強力和弦節奏吉他（Power Chords）**：根音＋五度同時進破音產生經典互調咆哮，走金屬切分闷音（chug）
 * - **重低音金屬貝斯**：低沉鋸齒波＋純超低音正弦，緊咬大鼓
 * - **重金屬雙踏鼓組**：帶鼓槌擊點的沉重大鼓（高張力啟動 16 分雙踏）、厚實軍鼓、區段強音鈸（Crash）
 *
 * 動態張力（intensity 0 / 1 / 2）：
 * - 0（一般）：深沉失真主旋律＋悶音節奏吉他＋重低音貝斯＋重金屬鼓組
 * - 1（混戰）：節奏吉他加速成密集 16 分悶音連刷＋加入雙踏大鼓
 * - 2（屍潮／狂暴／腎上腺素）：全開！破音更兇、雙踏連踩、主旋律疊高八度咆哮和聲
 */

const LOOKAHEAD_MS = 50;
const SCHEDULE_AHEAD_SEC = 0.13;
/** 換曲：舊曲淡出幾秒 → 新曲從頭開始、淡入幾秒 */
const SONG_FADE_OUT = 1.0;
const SONG_FADE_IN = 1.4;

/** 整體移調（-2 半音：D 小調 → Drop-C C 小調，更有重金屬低沉壓迫感） */
const KEY_SHIFT = -2;
/** 主奏電吉他再降一個八度，落在厚實咆哮的中低音吉他音域 */
const LEAD_OCTAVE_SHIFT = -12;

/** MIDI 音高轉頻率（A4 = 69 = 440Hz） */
function midi(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

/** 建立重金屬電吉他破音曲線（非對稱真空管削波，飽滿不單薄） */
function makeMetalDistCurve(drive: number): Float32Array<ArrayBuffer> {
  const n = 512;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    // 輕微非對稱偏移加入偶次諧波，更像實體真空管吉他音箱
    const biased = x + 0.08 * x * x;
    curve[i] = Math.tanh(biased * drive);
  }
  return curve;
}

// ── 16 小節和弦進行（原 D 小調資料，實際演奏時套用 KEY_SHIFT 變成 Drop-C 小調） ──
// 每小節：[貝斯根音, 強力和弦根音, 三音, 五音]
const CHORDS: readonly [number, number, number, number][] = [
  // A 段：Cm, Ab, Bb, G7（移調後）
  [38, 50, 53, 57],
  [34, 46, 50, 53],
  [36, 48, 52, 55],
  [33, 45, 49, 55],
  // A' 段：Cm, Ab, Fm, G7
  [38, 50, 53, 57],
  [34, 46, 50, 53],
  [43, 43, 46, 50],
  [33, 45, 49, 55],
  // B 段（副歌拉開）：Ab, Bb, Cm, Eb
  [34, 46, 50, 53],
  [36, 48, 52, 55],
  [38, 50, 53, 57],
  [41, 41, 45, 48],
  // C 段（爬升衝刺）：Fm, Gm, Ab, G7
  [43, 43, 46, 50],
  [45, 45, 48, 52],
  [46, 46, 50, 53],
  [45, 45, 49, 52],
];

// ── 主旋律（保留原本 16 小節洗腦旋律，演奏時降八度＋移調成深沉電吉他主奏） ──
// prettier-ignore
const LEAD_BARS: readonly (readonly number[])[] = [
  // Bar 1
  [74, 0, 74, 77, 81, -1, 79, 0, 77, 0, 74, 0, 72, -1, 74, 0],
  // Bar 2
  [70, 0, 70, 74, 77, -1, 74, 0, 72, 0, 70, 0, 69, -1, 0, 0],
  // Bar 3
  [72, 0, 72, 76, 79, -1, 76, 0, 74, 0, 72, 0, 76, -1, 79, 0],
  // Bar 4
  [81, -1, 79, 0, 77, 0, 76, 0, 73, -1, -1, 0, 76, 0, 79, 0],

  // Bar 5
  [81, 0, 81, 82, 86, -1, 84, 0, 81, 0, 77, 0, 79, -1, 81, 0],
  // Bar 6
  [82, 0, 82, 81, 77, -1, 74, 0, 77, 0, 79, 0, 81, -1, 0, 0],
  // Bar 7
  [79, 0, 79, 77, 74, -1, 70, 0, 74, 0, 77, 0, 79, -1, 82, 0],
  // Bar 8
  [81, -1, 79, 0, 76, 0, 73, 0, 69, -1, 73, 0, 76, 0, 81, 0],

  // Bar 9
  [82, -1, -1, 0, 81, 0, 77, 0, 74, -1, 77, 0, 82, -1, 0, 0],
  // Bar 10
  [84, -1, -1, 0, 82, 0, 79, 0, 76, -1, 79, 0, 84, -1, 0, 0],
  // Bar 11
  [86, -1, 84, 0, 81, -1, 77, 0, 74, 0, 77, 0, 81, -1, 84, 0],
  // Bar 12
  [81, -1, -1, 0, 79, 0, 77, 0, 72, -1, 77, 0, 81, -1, 0, 0],

  // Bar 13
  [79, 0, 74, 79, 82, 0, 79, 0, 77, 0, 74, 77, 79, -1, 0, 0],
  // Bar 14
  [81, 0, 76, 81, 84, 0, 81, 0, 79, 0, 76, 79, 81, -1, 0, 0],
  // Bar 15
  [82, 0, 77, 82, 86, -1, 84, 0, 82, 0, 81, 0, 79, 0, 77, 0],
  // Bar 16
  [76, 0, 79, 0, 81, 0, 85, -1, 85, 0, 81, 0, 79, 0, 76, 0],
];

// ── 重金屬貝斯疾走節奏型（0 = 休止, 1 = 低根音, 2 = 悶音切分根音, 3 = 低五度/八度） ──
const BASS_PATTERN = [1, 2, 1, 2, 1, 0, 1, 2, 1, 2, 1, 2, 3, 2, 1, 2] as const;

// ── 節奏吉他悶音強力和弦節奏型（0 = 休止, 1 = 緊實悶音 chug, 2 = 放開重刷 CHUG!） ──
const CHUG_NORMAL = [2, 0, 1, 1, 2, 0, 1, 0, 2, 0, 1, 1, 2, 0, 1, 1] as const;
const CHUG_HEAVY = [2, 1, 1, 1, 2, 1, 1, 1, 2, 1, 1, 1, 2, 1, 2, 1] as const;

/** 一首曲子：和弦（每小節 [貝斯根音, 強力和弦根音, 三音, 五音]）、主旋律（每小節 16 步：>0 音高、0 休止、-1 延長）、節奏型 */
interface Song {
  bpm: number;
  /** 整體移調（半音） */
  keyShift: number;
  /** 主奏再移幾個半音（通常 -12） */
  leadOctave: number;
  chords: readonly (readonly number[])[];
  lead: readonly (readonly number[])[];
  bass: readonly number[];
  chugNormal: readonly number[];
  chugHeavy: readonly number[];
  /** 張力 2 時的大鼓（1 = 踩）；沒給就用原本的 16 分雙踏 */
  kick2?: readonly number[];
}

const MAIN_SONG: Song = {
  bpm: 138,
  keyShift: KEY_SHIFT,
  leadOctave: LEAD_OCTAVE_SHIFT,
  chords: CHORDS,
  lead: LEAD_BARS,
  bass: BASS_PATTERN,
  chugNormal: CHUG_NORMAL,
  chugHeavy: CHUG_HEAVY,
};

// ── Boss 戰（第 1、2 隻）：C 弗里幾亞調式，152 BPM，馬蹄奔馳節奏（gallop），陰暗壓迫 ──
const GALLOP = [2, 0, 1, 1, 2, 0, 1, 1, 2, 0, 1, 1, 2, 1, 1, 1] as const;
// prettier-ignore
const BOSS_SONG: Song = {
  bpm: 152,
  keyShift: 0,
  leadOctave: -12,
  chords: [
    // A：C C Db C ｜ C Ab Bb G
    [36, 48, 51, 55], [36, 48, 51, 55], [37, 49, 53, 56], [36, 48, 51, 55],
    [36, 48, 51, 55], [32, 44, 48, 51], [34, 46, 50, 53], [31, 43, 47, 50],
    // B：Ab Bb C C ｜ Ab Bb Db G
    [32, 44, 48, 51], [34, 46, 50, 53], [36, 48, 51, 55], [36, 48, 51, 55],
    [32, 44, 48, 51], [34, 46, 50, 53], [37, 49, 53, 56], [31, 43, 47, 50],
  ],
  lead: [
    [72, 0, 72, 75, 72, 0, 79, -1, 77, 0, 75, 0, 73, -1, 72, 0],
    [72, 0, 72, 75, 79, -1, 80, -1, 79, 0, 77, 0, 75, -1, -1, 0],
    [73, 0, 73, 77, 80, -1, 77, 0, 73, 0, 77, 0, 80, -1, 82, 0],
    [84, -1, -1, 0, 82, 0, 80, 0, 79, -1, 77, 0, 75, 0, 73, 0],
    [72, 0, 72, 75, 72, 0, 79, -1, 77, 0, 75, 0, 73, -1, 72, 0],
    [80, 0, 80, 79, 75, -1, 72, 0, 75, 0, 79, 0, 80, -1, 84, 0],
    [82, 0, 82, 80, 77, -1, 74, 0, 77, 0, 80, 0, 82, -1, 86, 0],
    [83, -1, -1, 0, 79, 0, 77, 0, 74, -1, 71, 0, 74, 0, 77, 0],
    [84, -1, 80, 0, 84, 0, 87, -1, 84, 0, 80, 0, 79, -1, 80, 0],
    [86, -1, 82, 0, 86, 0, 89, -1, 86, 0, 82, 0, 80, -1, 82, 0],
    [84, -1, -1, 0, 87, -1, -1, 0, 91, -1, 89, 0, 87, 0, 84, 0],
    [86, 0, 87, 0, 86, 0, 84, 0, 82, 0, 80, 0, 79, -1, -1, 0],
    [80, 0, 84, 0, 87, 0, 84, 0, 80, 0, 84, 0, 87, -1, 89, 0],
    [82, 0, 86, 0, 89, 0, 86, 0, 82, 0, 86, 0, 89, -1, 91, 0],
    [92, -1, 89, 0, 85, 0, 89, 0, 92, -1, 94, 0, 92, 0, 89, 0],
    [91, -1, -1, 0, 89, 0, 86, 0, 83, 0, 86, 0, 89, 0, 83, 0],
  ],
  bass: [1, 0, 2, 2, 1, 0, 2, 2, 1, 0, 2, 2, 1, 2, 3, 2],
  chugNormal: GALLOP,
  chugHeavy: GALLOP,
  kick2: [1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1],
};

// ── 最終 Boss（第 3 隻）：D 和聲小調，168 BPM，全程 16 分雙踏，副歌拉高成史詩感 ──
// prettier-ignore
const FINAL_SONG: Song = {
  bpm: 168,
  keyShift: 0,
  leadOctave: -12,
  chords: [
    // A：Dm Bb Gm A ｜ Dm Bb C A
    [38, 50, 53, 57], [34, 46, 50, 53], [43, 43, 46, 50], [33, 45, 49, 52],
    [38, 50, 53, 57], [34, 46, 50, 53], [36, 48, 52, 55], [33, 45, 49, 52],
    // B（副歌）：Bb C Dm Dm ｜ Gm A Bb A
    [34, 46, 50, 53], [36, 48, 52, 55], [38, 50, 53, 57], [38, 50, 53, 57],
    [43, 43, 46, 50], [33, 45, 49, 52], [34, 46, 50, 53], [33, 45, 49, 52],
  ],
  lead: [
    [74, 0, 77, 81, 86, -1, 85, 0, 86, 0, 81, 0, 77, 0, 74, 0],
    [82, 0, 77, 74, 70, -1, 74, 0, 77, 0, 82, 0, 81, -1, 77, 0],
    [79, 0, 82, 86, 91, -1, 89, 0, 86, 0, 82, 0, 79, 0, 82, 0],
    [85, -1, -1, 0, 81, 0, 85, 0, 88, -1, -1, 0, 85, 0, 81, 0],
    [86, 0, 85, 86, 88, 0, 86, 85, 86, -1, 81, 0, 77, 0, 81, 0],
    [82, 0, 81, 82, 86, 0, 82, 81, 82, -1, 77, 0, 74, 0, 77, 0],
    [84, 0, 82, 84, 88, 0, 84, 82, 84, -1, 79, 0, 76, 0, 79, 0],
    [85, -1, -1, -1, 88, -1, -1, 0, 89, 0, 88, 0, 85, 0, 81, 0],
    [86, -1, -1, 0, 89, -1, 86, 0, 82, -1, -1, 0, 86, 0, 89, 0],
    [88, -1, -1, 0, 91, -1, 88, 0, 84, -1, -1, 0, 88, 0, 91, 0],
    [93, -1, -1, 0, 89, 0, 86, 0, 89, -1, 93, 0, 98, -1, -1, 0],
    [96, 0, 94, 0, 93, 0, 91, 0, 89, 0, 88, 0, 86, -1, -1, 0],
    [91, 0, 86, 91, 94, 0, 91, 0, 86, 0, 82, 86, 91, -1, -1, 0],
    [88, 0, 85, 88, 93, 0, 88, 0, 85, 0, 81, 85, 88, -1, -1, 0],
    [89, 0, 86, 89, 94, -1, 93, 0, 91, 0, 89, 0, 88, 0, 86, 0],
    [85, 0, 88, 0, 91, 0, 93, -1, 97, -1, -1, 0, 93, 0, 88, 0],
  ],
  bass: [1, 2, 1, 2, 1, 2, 1, 2, 1, 2, 1, 2, 3, 2, 1, 2],
  chugNormal: CHUG_HEAVY,
  chugHeavy: CHUG_HEAVY,
  kick2: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
};

export type BgmSongId = 'main' | 'boss' | 'final';
const SONGS: Record<BgmSongId, Song> = { main: MAIN_SONG, boss: BOSS_SONG, final: FINAL_SONG };

export class BgmSequencer {
  private running = false;
  private timerId: number | null = null;
  private stepIdx = 0;
  private nextNoteTime = 0;
  private intensity: 0 | 1 | 2 = 0;
  private ducked = false;
  private song: Song = MAIN_SONG;
  private songId: BgmSongId = 'main';
  /** 淡出完要換的曲子（換曲時從頭開始） */
  private pendingSong: BgmSongId | null = null;
  /** 舊曲淡出結束、換新曲的時間點（AudioContext 時間） */
  private switchAt = 0;
  /** 換曲淡入淡出用的音量 */
  private fade: GainNode | null = null;

  /** 十六分音符長度（秒） */
  private get stepSec(): number {
    return 60 / this.song.bpm / 4;
  }

  private ctx: AudioContext | null = null;
  private masterOut: AudioNode | null = null;
  private guitarIn: GainNode | null = null;
  private leadIn: GainNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private noiseBuf: AudioBuffer | null = null;

  /** 綁定到 SoundEngine 的 BGM 匯流排，並建好重金屬吉他音箱鏈（只建一次） */
  attach(ctx: AudioContext, destination: AudioNode, whiteNoise: AudioBuffer): void {
    if (this.ctx === ctx) return;
    this.ctx = ctx;
    this.noiseBuf = whiteNoise;

    // 總 BGM 低通濾波（暫停／升級選卡時柔化悶音）
    const flt = ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.value = 11000;
    const fade = ctx.createGain();
    fade.gain.value = 1;
    flt.connect(fade).connect(destination);
    this.fade = fade;
    this.filter = flt;
    this.masterOut = flt;

    // ── 節奏吉他破音音箱鏈（強力和弦進破音 → 4x12 音箱模擬低通＋中頻凹槽） ──
    const rIn = ctx.createGain();
    rIn.gain.value = 1.6;
    const rDist = ctx.createWaveShaper();
    rDist.curve = makeMetalDistCurve(5.5);
    rDist.oversample = '2x';
    const rHp = ctx.createBiquadFilter();
    rHp.type = 'highpass';
    rHp.frequency.value = 105; // 清出最底層讓貝斯與大鼓站穩
    const rScoop = ctx.createBiquadFilter();
    rScoop.type = 'peaking';
    rScoop.frequency.value = 620;
    rScoop.Q.value = 1.1;
    rScoop.gain.value = -3.5; // 經典金屬音箱中頻微凹，低頻兇、高頻脆
    const rCab = ctx.createBiquadFilter();
    rCab.type = 'lowpass';
    rCab.frequency.value = 2450; // 4x12 吉他箱體滾降，去掉刺耳毛邊
    rCab.Q.value = 1.2;
    const rTrim = ctx.createGain();
    rTrim.gain.value = 0.24;
    rIn.connect(rDist).connect(rHp).connect(rScoop).connect(rCab).connect(rTrim).connect(flt);
    this.guitarIn = rIn;

    // ── 主奏電吉他破音鏈（中頻更集中突出，旋律清楚有穿透力） ──
    const lIn = ctx.createGain();
    lIn.gain.value = 1.75;
    const lDist = ctx.createWaveShaper();
    lDist.curve = makeMetalDistCurve(4.2);
    lDist.oversample = '2x';
    const lMid = ctx.createBiquadFilter();
    lMid.type = 'peaking';
    lMid.frequency.value = 1050;
    lMid.Q.value = 1.2;
    lMid.gain.value = 4.5;
    const lCab = ctx.createBiquadFilter();
    lCab.type = 'lowpass';
    lCab.frequency.value = 2900;
    lCab.Q.value = 1.0;
    const lTrim = ctx.createGain();
    lTrim.gain.value = 0.28;
    lIn.connect(lDist).connect(lMid).connect(lCab).connect(lTrim).connect(flt);
    this.leadIn = lIn;

    this.applyFilter();
  }

  get isPlaying(): boolean {
    return this.running;
  }

  /** 動態張力：0 = 一般重金屬、1 = 混戰疾走雙踏、2 = 屍潮／狂暴全開咆哮 */
  setIntensity(level: 0 | 1 | 2): void {
    if (this.intensity === level) return;
    this.intensity = level;
    this.applyFilter();
  }

  /** 升級選卡／暫停時柔化 BGM 高頻，退回遊戲時恢復厚重清晰 */
  setDucked(ducked: boolean): void {
    if (this.ducked === ducked) return;
    this.ducked = ducked;
    this.applyFilter();
  }

  /** 換曲（主曲／Boss／最終 Boss）：播放中就先把舊曲淡出、新曲從頭淡入；沒在播就直接換 */
  setSong(id: BgmSongId): void {
    if (id === (this.pendingSong ?? this.songId)) return;
    const ctx = this.ctx;
    if (!this.running || !ctx || !this.fade) {
      this.applySong(id);
      this.setFadeNow(1);
      return;
    }
    const g = this.fade.gain;
    const now = ctx.currentTime;
    if (id === this.songId) {
      // 淡出途中又改回原本的曲子：取消換曲，音量拉回來
      this.pendingSong = null;
      this.switchAt = 0;
      g.cancelScheduledValues(now);
      g.setValueAtTime(Math.max(0.0001, g.value), now);
      g.linearRampToValueAtTime(1, now + 0.4);
      return;
    }
    this.pendingSong = id;
    if (this.switchAt === 0) {
      this.switchAt = now + SONG_FADE_OUT;
      g.cancelScheduledValues(now);
      g.setValueAtTime(Math.max(0.0001, g.value), now);
      g.linearRampToValueAtTime(0.0001, this.switchAt);
    }
  }

  private applySong(id: BgmSongId): void {
    this.songId = id;
    this.song = SONGS[id];
    this.pendingSong = null;
    this.switchAt = 0;
    this.stepIdx = 0;
  }

  private setFadeNow(v: number): void {
    if (!this.ctx || !this.fade) return;
    const now = this.ctx.currentTime;
    this.fade.gain.cancelScheduledValues(now);
    this.fade.gain.setValueAtTime(v, now);
  }

  start(fromBeginning = false): void {
    if (!this.ctx || !this.masterOut) return;
    if (fromBeginning) this.stepIdx = 0;
    if (this.running) return;
    this.running = true;
    this.nextNoteTime = this.ctx.currentTime + 0.04;
    this.schedule();
    this.timerId = window.setInterval(() => this.schedule(), LOOKAHEAD_MS);
  }

  stop(resetPosition = false): void {
    // 停止時還在淡出：直接換好，下次開始就是新曲、正常音量
    if (this.pendingSong) this.applySong(this.pendingSong);
    this.setFadeNow(1);
    this.running = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    if (resetPosition) this.stepIdx = 0;
  }

  private applyFilter(): void {
    if (!this.ctx || !this.filter) return;
    const now = this.ctx.currentTime;
    const targetHz = this.ducked ? 780 : this.intensity === 2 ? 12000 : this.intensity === 1 ? 8500 : 6200;
    this.filter.frequency.cancelScheduledValues(now);
    this.filter.frequency.setTargetAtTime(targetHz, now, 0.09);
  }

  private schedule(): void {
    const ctx = this.ctx;
    if (!this.running || !ctx || ctx.state !== 'running') return;
    if (this.nextNoteTime < ctx.currentTime - 0.2) {
      this.nextNoteTime = ctx.currentTime + 0.03;
    }
    while (this.nextNoteTime < ctx.currentTime + SCHEDULE_AHEAD_SEC) {
      if (this.pendingSong && this.nextNoteTime >= this.switchAt) {
        // 舊曲淡出完：新曲從頭開始、淡入
        this.applySong(this.pendingSong);
        if (this.fade) {
          const g = this.fade.gain;
          g.cancelScheduledValues(this.nextNoteTime);
          g.setValueAtTime(0.0001, this.nextNoteTime);
          g.linearRampToValueAtTime(1, this.nextNoteTime + SONG_FADE_IN);
        }
      }
      this.playStep(this.stepIdx, this.nextNoteTime);
      this.nextNoteTime += this.stepSec;
      this.stepIdx = (this.stepIdx + 1) % (this.song.chords.length * 16);
    }
  }

  private playStep(step: number, time: number): void {
    const bar = Math.floor(step / 16);
    const beatStep = step % 16;
    const S = this.song;
    const STEP_SEC = this.stepSec;
    const KEY = S.keyShift;
    const chord = S.chords[bar];
    const leadRow = S.lead[bar];

    // 1. 重金屬失真電吉他主旋律（降八度＋Drop-C 移調）
    const note = leadRow[beatStep];
    if (note > 0) {
      let lenSteps = 1;
      for (let k = beatStep + 1; k < 16 && leadRow[k] === -1; k++) lenSteps++;
      this.playLeadGuitar(midi(note + KEY + S.leadOctave), lenSteps * STEP_SEC, time);
    }

    // 2. 悶音強力和弦節奏吉他（根音＋五度同時進破音箱）
    const chugPat = this.intensity >= 1 ? S.chugHeavy : S.chugNormal;
    const chug = chugPat[beatStep];
    if (chug > 0) {
      const rootMidi = chord[1] + KEY;
      const accent = chug === 2;
      this.playPowerChord(rootMidi, accent ? STEP_SEC * 1.45 : STEP_SEC * 0.62, time, accent);
    }

    // 3. 重低音金屬貝斯（低沉厚重、緊貼大鼓）
    const bassKind = S.bass[beatStep];
    if (bassKind > 0) {
      const root = chord[0] + KEY;
      const n = bassKind === 3 ? root + 7 : root;
      this.playMetalBass(midi(n), bassKind === 2 ? STEP_SEC * 0.68 : STEP_SEC * 0.95, time, bassKind === 1);
    }

    // 4. 重金屬雙踏鼓組
    // 每 4 小節開頭敲一記重音鈸（Crash）
    if (bar % 4 === 0 && beatStep === 0) {
      this.playCrash(time);
    }

    const isFill = bar % 4 === 3 && beatStep >= 12;
    if (isFill) {
      // 低沉雙通鼓＋重軍鼓過門
      if (beatStep === 12) this.playTom(145, time);
      else if (beatStep === 13) this.playTom(115, time);
      else if (beatStep === 14) {
        this.playTom(88, time);
        this.playKick(time, 0.9);
      } else if (beatStep === 15) {
        this.playSnare(time, 1.2);
        this.playKick(time, 1.15);
      }
    } else {
      // 大鼓：一般用重金屬切分雙連踩；張力 2（屍潮／狂暴）啟動高速 16 分雙踏！
      const kickNormal = beatStep === 0 || beatStep === 2 || beatStep === 6 || beatStep === 8 || beatStep === 10;
      const kickRush =
        this.intensity === 2
          ? S.kick2
            ? S.kick2[beatStep] === 1
            : beatStep % 2 === 0 || beatStep === 1 || beatStep === 9 || beatStep === 15
          : kickNormal || (this.intensity === 1 && (beatStep === 14 || beatStep === 15));
      if (kickRush) {
        const accent = beatStep === 0 || beatStep === 8 ? 1.05 : 0.82;
        this.playKick(time, accent);
      }
      // 重軍鼓：2、4 拍紮實重擊
      if (beatStep === 4 || beatStep === 12) {
        this.playSnare(time, 1.05);
      }
    }

    // 較暗沉厚實的金屬鈸／Hi-Hat
    if (this.intensity >= 1 || beatStep % 2 === 0) {
      const open = beatStep === 6 || beatStep === 14;
      const accent = beatStep % 4 === 0 ? 1 : 0.65;
      this.playHat(time, open, accent);
    }
  }

  /** 深沉失真主奏電吉他（雙微失諧鋸齒波進破音箱＋金屬推弦顫音） */
  private playLeadGuitar(hz: number, dur: number, time: number): void {
    const ctx = this.ctx!;
    const out = this.leadIn!;
    const hold = Math.max(0.075, dur * 0.96);

    const osc1 = ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc1.frequency.setValueAtTime(hz, time);

    const osc2 = ctx.createOscillator();
    osc2.type = 'sawtooth';
    osc2.frequency.setValueAtTime(hz * 1.006, time); // +10 cents 雙軌重疊電吉他厚度

    // 長音加重金屬手腕顫音
    if (hold >= 0.22) {
      const vib = ctx.createOscillator();
      vib.frequency.value = 5.4;
      const vGain = ctx.createGain();
      vGain.gain.setValueAtTime(0, time);
      vGain.gain.linearRampToValueAtTime(hz * 0.014, time + 0.12);
      vib.connect(vGain);
      vGain.connect(osc1.frequency);
      vGain.connect(osc2.frequency);
      vib.start(time);
      vib.stop(time + hold + 0.04);
    }

    const g = ctx.createGain();
    const peak = this.intensity === 2 ? 0.52 : 0.44;
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(peak, time + 0.007);
    g.gain.setValueAtTime(peak * 0.8, time + hold * 0.72);
    g.gain.exponentialRampToValueAtTime(0.001, time + hold + 0.035);

    osc1.connect(g);
    osc2.connect(g);
    g.connect(out);
    osc1.start(time);
    osc2.start(time);
    osc1.stop(time + hold + 0.04);
    osc2.stop(time + hold + 0.04);

    // 張力滿點（屍潮／狂暴／腎上腺素）：疊一層高八度金屬雙吉他飆奏和聲
    if (this.intensity === 2) {
      const hi = ctx.createOscillator();
      hi.type = 'sawtooth';
      hi.frequency.setValueAtTime(hz * 2, time);
      const hg = ctx.createGain();
      hg.gain.setValueAtTime(0.0001, time);
      hg.gain.linearRampToValueAtTime(0.22, time + 0.008);
      hg.gain.exponentialRampToValueAtTime(0.001, time + hold + 0.03);
      hi.connect(hg).connect(out);
      hi.start(time);
      hi.stop(time + hold + 0.04);
    }
  }

  /** 悶音強力和弦（根音＋純五度同時送進破音箱，產生真實重金屬互調咆哮） */
  private playPowerChord(rootMidi: number, dur: number, time: number, accent: boolean): void {
    const ctx = this.ctx!;
    const out = this.guitarIn!;
    const rootHz = midi(rootMidi);
    const fifthHz = midi(rootMidi + 7);

    const o1 = ctx.createOscillator();
    o1.type = 'sawtooth';
    o1.frequency.setValueAtTime(rootHz, time);

    const o2 = ctx.createOscillator();
    o2.type = 'sawtooth';
    o2.frequency.setValueAtTime(fifthHz * 1.002, time);

    // 悶音時把濾波壓低，重刷拍（accent）放開濾波咆哮！
    const palm = ctx.createBiquadFilter();
    palm.type = 'lowpass';
    palm.Q.value = accent ? 1.4 : 2.2;
    palm.frequency.setValueAtTime(accent ? 2200 : 780, time);
    palm.frequency.exponentialRampToValueAtTime(accent ? 680 : 280, time + dur);

    const g = ctx.createGain();
    const peak = (accent ? 0.56 : 0.36) * (this.intensity === 2 ? 1.15 : 1);
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(peak, time + 0.005);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur);

    o1.connect(palm);
    o2.connect(palm);
    palm.connect(g).connect(out);
    o1.start(time);
    o2.start(time);
    o1.stop(time + dur + 0.015);
    o2.stop(time + dur + 0.015);
  }

  /** 深沉重金屬貝斯（厚實鋸齒波＋超低音正弦打底） */
  private playMetalBass(hz: number, dur: number, time: number, accent: boolean): void {
    const ctx = this.ctx!;
    const out = this.masterOut!;

    // 撥片鋸齒波咬弦感
    const grit = ctx.createOscillator();
    grit.type = 'sawtooth';
    grit.frequency.setValueAtTime(hz, time);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 1.8;
    lp.frequency.setValueAtTime(accent ? 540 : 380, time);
    lp.frequency.exponentialRampToValueAtTime(140, time + dur);
    const gg = ctx.createGain();
    gg.gain.setValueAtTime(0.0001, time);
    gg.gain.linearRampToValueAtTime(accent ? 0.22 : 0.16, time + 0.005);
    gg.gain.exponentialRampToValueAtTime(0.001, time + dur);
    grit.connect(lp).connect(gg).connect(out);
    grit.start(time);
    grit.stop(time + dur + 0.015);

    // 超低音正弦打底，讓整首曲子沉穩有力
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(hz, time);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.0001, time);
    sg.gain.linearRampToValueAtTime(accent ? 0.2 : 0.14, time + 0.006);
    sg.gain.exponentialRampToValueAtTime(0.001, time + dur);
    sub.connect(sg).connect(out);
    sub.start(time);
    sub.stop(time + dur + 0.015);
  }

  /** 重金屬大鼓（深沉低頻＋俐落鼓槌擊點，雙踏時顆粒分明不糊） */
  private playKick(time: number, scale = 1): void {
    const ctx = this.ctx!;
    const out = this.masterOut!;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(132, time);
    osc.frequency.exponentialRampToValueAtTime(36, time + 0.095);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.32 * scale, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.115);
    osc.connect(g).connect(out);
    osc.start(time);
    osc.stop(time + 0.125);

    // 金屬大鼓招牌的塑膠鼓槌「噠」瞬態
    if (this.noiseBuf) {
      const click = ctx.createBufferSource();
      click.buffer = this.noiseBuf;
      click.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2400;
      bp.Q.value = 1.6;
      const cg = ctx.createGain();
      cg.gain.setValueAtTime(0.085 * scale, time);
      cg.gain.exponentialRampToValueAtTime(0.001, time + 0.016);
      click.connect(bp).connect(cg).connect(out);
      click.start(time, Math.random() * 0.9, 0.022);
    }
  }

  /** 厚重金屬軍鼓（較低沉的鼓肚＋強勁響弦） */
  private playSnare(time: number, scale = 1): void {
    const ctx = this.ctx!;
    const out = this.masterOut!;
    if (this.noiseBuf) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuf;
      n.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1450;
      bp.Q.value = 0.75;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.19 * scale, time);
      ng.gain.exponentialRampToValueAtTime(0.001, time + 0.13);
      n.connect(bp).connect(ng).connect(out);
      n.start(time, Math.random() * 0.9, 0.15);
    }
    const body = ctx.createOscillator();
    body.type = 'triangle';
    body.frequency.setValueAtTime(165, time);
    body.frequency.exponentialRampToValueAtTime(72, time + 0.07);
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.19 * scale, time);
    bg.gain.exponentialRampToValueAtTime(0.001, time + 0.085);
    body.connect(bg).connect(out);
    body.start(time);
    body.stop(time + 0.095);
  }

  /** 低沉金屬通鼓過門 */
  private playTom(hz: number, time: number): void {
    const ctx = this.ctx!;
    const out = this.masterOut!;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(hz, time);
    osc.frequency.exponentialRampToValueAtTime(hz * 0.45, time + 0.14);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.24, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.16);
    osc.connect(g).connect(out);
    osc.start(time);
    osc.stop(time + 0.17);
  }

  /** 區段重音鈸（Crash） */
  private playCrash(time: number): void {
    const ctx = this.ctx!;
    const out = this.masterOut!;
    if (!this.noiseBuf) return;
    const n = ctx.createBufferSource();
    n.buffer = this.noiseBuf;
    n.loop = true;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 3400;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 7800;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.12, time);
    g.gain.exponentialRampToValueAtTime(0.0008, time + 0.48);
    n.connect(hp).connect(lp).connect(g).connect(out);
    n.start(time, Math.random() * 0.7, 0.52);
  }

  /** 暗沉厚實的金屬鈸／Hi-Hat */
  private playHat(time: number, open: boolean, accent: number): void {
    const ctx = this.ctx!;
    const out = this.masterOut!;
    if (!this.noiseBuf) return;
    const dur = open ? 0.13 : 0.036;
    const n = ctx.createBufferSource();
    n.buffer = this.noiseBuf;
    n.loop = true;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 5000;
    const g = ctx.createGain();
    g.gain.setValueAtTime((open ? 0.075 : 0.05) * accent, time);
    g.gain.exponentialRampToValueAtTime(0.0008, time + dur);
    n.connect(hp).connect(g).connect(out);
    n.start(time, Math.random() * 0.9, dur + 0.01);
  }
}
