/**
 * 16-bit 復古街機熱血動作風 BGM 即時合成器（D 小調，138 BPM，16 小節完整曲式）。
 *
 * 曲式結構（256 個十六分音符，約 27.8 秒循環一次，避免短循環聽覺疲勞）：
 * - 第  1～4  小節（A  段）：Dm → Bb → C  → A7（招牌洗腦街機主旋律）
 * - 第  5～8  小節（A' 段）：Dm → Bb → Gm → A7（高音推進＋鼓組過門）
 * - 第  9～12 小節（B  段）：Bb → C  → Dm → F （熱血副歌過橋，拉開聽覺空間）
 * - 第 13～16 小節（C  段）：Gm → Am → Bb → A7（層層爬升張力＋過門回到 A 段）
 *
 * 動態張力（intensity 0 / 1 / 2）：
 * - 0（一般）：主旋律＋推進貝斯＋街機鼓組
 * - 1（混戰）：加入 16 分音符電音琶音與雙倍 Hi-Hat
 * - 2（屍潮／狂暴／腎上腺素）：全開！主旋律疊八度光澤、濾波全開、密集推進鼓點
 *
 * 效能設計：
 * - 採用 Lookahead 排程（每 50ms 預排未來 120ms），完全不隨 3D 幀率抖動，幾乎不吃 CPU
 * - 靜音／暫停時停止計時器，零背景耗電
 */

const BPM = 138;
const STEP_SEC = 60 / BPM / 4; // 十六分音符長度（約 0.1087 秒）
const LOOKAHEAD_MS = 50;
const SCHEDULE_AHEAD_SEC = 0.13;
const TOTAL_STEPS = 256; // 16 小節 × 16 步

/** MIDI 音高轉頻率（A4 = 69 = 440Hz） */
function midi(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

// ── 16 小節和弦進行（每小節 1 個和弦：[根音低八度, 根音, 三音, 五音]） ──
// D minor: D=62, E=64, F=65, G=67, A=69, Bb=70, C=72, C#=73
const CHORDS: readonly [number, number, number, number][] = [
  // A 段：Dm, Bb, C, A7
  [38, 62, 65, 69],
  [34, 58, 62, 65],
  [36, 60, 64, 67],
  [33, 57, 61, 67],
  // A' 段：Dm, Bb, Gm, A7
  [38, 62, 65, 69],
  [34, 58, 62, 65],
  [43, 67, 70, 74],
  [33, 57, 61, 67],
  // B 段（副歌拉開）：Bb, C, Dm, F
  [34, 58, 62, 65],
  [36, 60, 64, 67],
  [38, 62, 65, 69],
  [41, 65, 69, 72],
  // C 段（爬升衝刺）：Gm, Am, Bb, A7
  [43, 67, 70, 74],
  [45, 69, 72, 76],
  [46, 70, 74, 77],
  [45, 69, 73, 76],
];

// ── 主旋律（每小節 16 步：0 = 休止，正數 = MIDI 音高，-1 = 延音） ──
// prettier-ignore
const LEAD_BARS: readonly (readonly number[])[] = [
  // Bar 1 (Dm): 招牌開場切分鉤子
  [74, 0, 74, 77, 81, -1, 79, 0, 77, 0, 74, 0, 72, -1, 74, 0],
  // Bar 2 (Bb): 回應下行再反彈
  [70, 0, 70, 74, 77, -1, 74, 0, 72, 0, 70, 0, 69, -1, 0, 0],
  // Bar 3 (C): 熱血上衝
  [72, 0, 72, 76, 79, -1, 76, 0, 74, 0, 72, 0, 76, -1, 79, 0],
  // Bar 4 (A7): 張力導音（C#）拉回 Dm
  [81, -1, 79, 0, 77, 0, 76, 0, 73, -1, -1, 0, 76, 0, 79, 0],

  // Bar 5 (Dm): A' 段升高熱血度
  [81, 0, 81, 82, 86, -1, 84, 0, 81, 0, 77, 0, 79, -1, 81, 0],
  // Bar 6 (Bb): 俐落高音跳動
  [82, 0, 82, 81, 77, -1, 74, 0, 77, 0, 79, 0, 81, -1, 0, 0],
  // Bar 7 (Gm): 轉暗再起勢
  [79, 0, 79, 77, 74, -1, 70, 0, 74, 0, 77, 0, 79, -1, 82, 0],
  // Bar 8 (A7): 經典街機關卡衝鋒過門
  [81, -1, 79, 0, 76, 0, 73, 0, 69, -1, 73, 0, 76, 0, 81, 0],

  // Bar 9 (Bb): B 段副歌開闊長音
  [82, -1, -1, 0, 81, 0, 77, 0, 74, -1, 77, 0, 82, -1, 0, 0],
  // Bar 10 (C): 明亮對比
  [84, -1, -1, 0, 82, 0, 79, 0, 76, -1, 79, 0, 84, -1, 0, 0],
  // Bar 11 (Dm): 高潮落點
  [86, -1, 84, 0, 81, -1, 77, 0, 74, 0, 77, 0, 81, -1, 84, 0],
  // Bar 12 (F): 英雄昂揚感
  [81, -1, -1, 0, 79, 0, 77, 0, 72, -1, 77, 0, 81, -1, 0, 0],

  // Bar 13 (Gm): C 段節奏加快爬升
  [79, 0, 74, 79, 82, 0, 79, 0, 77, 0, 74, 77, 79, -1, 0, 0],
  // Bar 14 (Am): 再高一階
  [81, 0, 76, 81, 84, 0, 81, 0, 79, 0, 76, 79, 81, -1, 0, 0],
  // Bar 15 (Bb): 衝向頂點
  [82, 0, 77, 82, 86, -1, 84, 0, 82, 0, 81, 0, 79, 0, 77, 0],
  // Bar 16 (A7): 急速蓄力回 A 段
  [76, 0, 79, 0, 81, 0, 85, -1, 85, 0, 81, 0, 79, 0, 76, 0],
];

// ── 推進貝斯節奏型（每 16 步的八度跳動：0 = 休止, 1 = 根音, 2 = 高八度, 3 = 五音） ──
const BASS_PATTERN = [1, 0, 1, 2, 1, 0, 3, 2, 1, 0, 1, 2, 3, 2, 1, 2] as const;

// ── 琶音順序（和弦陣列索引 1..3：根、三、五、高八度根） ──
const ARP_ORDER = [1, 2, 3, 2, 1, 3, 2, 3] as const;

export class BgmSequencer {
  private running = false;
  private timerId: number | null = null;
  private stepIdx = 0;
  private nextNoteTime = 0;
  private intensity: 0 | 1 | 2 = 0;
  private ducked = false;

  private ctx: AudioContext | null = null;
  private out: AudioNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private noiseBuf: AudioBuffer | null = null;

  /** 綁定到 SoundEngine 的 BGM 匯流排（由 SoundEngine 呼叫） */
  attach(ctx: AudioContext, destination: AudioNode, whiteNoise: AudioBuffer): void {
    if (this.ctx === ctx) return;
    this.ctx = ctx;
    this.noiseBuf = whiteNoise;
    // 專用 BGM 濾波器：暫停／升級選卡時柔化高頻（經典復古悶音感），狂暴／屍潮時全開
    const flt = ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.value = 14000;
    flt.connect(destination);
    this.filter = flt;
    this.out = flt;
    this.applyFilter();
  }

  get isPlaying(): boolean {
    return this.running;
  }

  /** 動態張力：0 = 一般、1 = 混戰升溫、2 = 屍潮／狂暴／腎上腺素全開 */
  setIntensity(level: 0 | 1 | 2): void {
    if (this.intensity === level) return;
    this.intensity = level;
    this.applyFilter();
  }

  /** 升級選卡／暫停時柔化 BGM 高頻，退回遊戲時恢復明亮 */
  setDucked(ducked: boolean): void {
    if (this.ducked === ducked) return;
    this.ducked = ducked;
    this.applyFilter();
  }

  start(fromBeginning = false): void {
    if (!this.ctx || !this.out) return;
    if (fromBeginning) this.stepIdx = 0;
    if (this.running) return;
    this.running = true;
    this.nextNoteTime = this.ctx.currentTime + 0.04;
    this.schedule();
    this.timerId = window.setInterval(() => this.schedule(), LOOKAHEAD_MS);
  }

  stop(resetPosition = false): void {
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
    const targetHz = this.ducked ? 980 : this.intensity === 2 ? 16000 : this.intensity === 1 ? 11500 : 8800;
    this.filter.frequency.cancelScheduledValues(now);
    this.filter.frequency.setTargetAtTime(targetHz, now, 0.09);
  }

  private schedule(): void {
    const ctx = this.ctx;
    if (!this.running || !ctx || ctx.state !== 'running') return;
    // 若切回分頁造成時間落後太多，直接對齊當下時間，不一口氣補播一堆音符
    if (this.nextNoteTime < ctx.currentTime - 0.2) {
      this.nextNoteTime = ctx.currentTime + 0.03;
    }
    while (this.nextNoteTime < ctx.currentTime + SCHEDULE_AHEAD_SEC) {
      this.playStep(this.stepIdx, this.nextNoteTime);
      this.nextNoteTime += STEP_SEC;
      this.stepIdx = (this.stepIdx + 1) % TOTAL_STEPS;
    }
  }

  private playStep(step: number, time: number): void {
    const bar = Math.floor(step / 16);
    const beatStep = step % 16;
    const chord = CHORDS[bar];
    const leadRow = LEAD_BARS[bar];

    // 1. 主旋律（計算延音長度，讓長音自然延展並加微顫音）
    const note = leadRow[beatStep];
    if (note > 0) {
      let lenSteps = 1;
      for (let k = beatStep + 1; k < 16 && leadRow[k] === -1; k++) lenSteps++;
      this.playLead(midi(note), lenSteps * STEP_SEC, time);
    }

    // 2. 推進貝斯（永遠穩健驅動節奏）
    const bassKind = BASS_PATTERN[beatStep];
    if (bassKind > 0) {
      const root = chord[0];
      const n = bassKind === 1 ? root : bassKind === 2 ? root + 12 : root + 7;
      this.playBass(midi(n), STEP_SEC * 0.92, time);
    }

    // 3. 16-bit 琶音伴奏（張力 >= 1 或 B/C 段啟動，張力 2 更亮更密）
    if (this.intensity >= 1 || bar >= 8) {
      const playArp = this.intensity === 2 || beatStep % 2 === 0;
      if (playArp) {
        const arpSlot = ARP_ORDER[(beatStep >> (this.intensity === 2 ? 0 : 1)) % ARP_ORDER.length];
        const arpMidi = chord[arpSlot] + (this.intensity === 2 && beatStep % 4 === 3 ? 12 : 0);
        this.playArp(midi(arpMidi), STEP_SEC * 0.78, time);
      }
    }

    // 4. 16-bit 電子鼓組（每 4 小節結尾加俐落過門）
    const isFill = bar % 4 === 3 && beatStep >= 12;
    if (isFill) {
      // 熱血通鼓過門：高 → 中 → 低 → 大鼓＋小鼓
      if (beatStep === 12) this.playTom(195, time);
      else if (beatStep === 13) this.playTom(160, time);
      else if (beatStep === 14) this.playTom(125, time);
      else if (beatStep === 15) {
        this.playSnare(time, 1.15);
        this.playKick(time);
      }
    } else {
      // 大鼓：強勁四拍＋切分反拍（熱血動作節奏）
      if (beatStep === 0 || beatStep === 6 || beatStep === 8 || (this.intensity >= 1 && beatStep === 14)) {
        this.playKick(time);
      }
      // 小鼓：2、4 拍紮實反拍
      if (beatStep === 4 || beatStep === 12) {
        this.playSnare(time, 1);
      }
    }

    // Hi-Hat：一般走八分音符，混戰／屍潮變十六分高速推進
    if (this.intensity >= 1 || beatStep % 2 === 0) {
      const open = beatStep === 10 || (this.intensity === 2 && beatStep === 14);
      const accent = beatStep % 4 === 0 ? 1 : 0.62;
      this.playHat(time, open, accent);
    }
  }

  /** 16-bit 雙震盪器主旋律（微失諧方波＋鋸齒波＋動態低通包絡） */
  private playLead(hz: number, dur: number, time: number): void {
    const ctx = this.ctx!;
    const out = this.out!;
    const hold = Math.max(0.06, dur * 0.92);

    const osc1 = ctx.createOscillator();
    osc1.type = 'square';
    osc1.frequency.setValueAtTime(hz, time);

    const osc2 = ctx.createOscillator();
    osc2.type = 'sawtooth';
    osc2.frequency.setValueAtTime(hz * 1.0045, time); // +7 cents 經典 16-bit 厚實微合唱感

    // 長音加一點復古英雄顫音
    if (hold >= 0.24) {
      const vib = ctx.createOscillator();
      vib.frequency.value = 5.8;
      const vGain = ctx.createGain();
      vGain.gain.setValueAtTime(0, time);
      vGain.gain.linearRampToValueAtTime(hz * 0.011, time + 0.14);
      vib.connect(vGain);
      vGain.connect(osc1.frequency);
      vGain.connect(osc2.frequency);
      vib.start(time);
      vib.stop(time + hold + 0.03);
    }

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 1.6;
    lp.frequency.setValueAtTime(this.intensity === 2 ? 4200 : 3200, time);
    lp.frequency.exponentialRampToValueAtTime(1650, time + hold);

    const g = ctx.createGain();
    const peak = this.intensity === 2 ? 0.135 : 0.115;
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(peak, time + 0.008);
    g.gain.setValueAtTime(peak * 0.72, time + hold * 0.65);
    g.gain.exponentialRampToValueAtTime(0.0008, time + hold + 0.025);

    osc1.connect(lp);
    osc2.connect(lp);
    lp.connect(g).connect(out);
    osc1.start(time);
    osc2.start(time);
    osc1.stop(time + hold + 0.03);
    osc2.stop(time + hold + 0.03);

    // 張力滿點（屍潮／狂暴／腎上腺素）：再疊一層輕盈高八度熱血和聲
    if (this.intensity === 2) {
      const hi = ctx.createOscillator();
      hi.type = 'triangle';
      hi.frequency.setValueAtTime(hz * 2, time);
      const hg = ctx.createGain();
      hg.gain.setValueAtTime(0.0001, time);
      hg.gain.linearRampToValueAtTime(0.055, time + 0.008);
      hg.gain.exponentialRampToValueAtTime(0.0008, time + hold + 0.02);
      hi.connect(hg).connect(out);
      hi.start(time);
      hi.stop(time + hold + 0.03);
    }
  }

  /** 16-bit 彈跳推進貝斯 */
  private playBass(hz: number, dur: number, time: number): void {
    const ctx = this.ctx!;
    const out = this.out!;

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(hz, time);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 2.4;
    lp.frequency.setValueAtTime(this.intensity === 2 ? 1250 : 880, time);
    lp.frequency.exponentialRampToValueAtTime(240, time + dur);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(0.18, time + 0.006);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur);

    osc.connect(lp).connect(g).connect(out);
    osc.start(time);
    osc.stop(time + dur + 0.015);
  }

  /** 復古街機和弦琶音襯底 */
  private playArp(hz: number, dur: number, time: number): void {
    const ctx = this.ctx!;
    const out = this.out!;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(hz, time);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, time);
    g.gain.linearRampToValueAtTime(this.intensity === 2 ? 0.075 : 0.055, time + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0008, time + dur);
    osc.connect(g).connect(out);
    osc.start(time);
    osc.stop(time + dur + 0.012);
  }

  /** 緊實 16-bit 大鼓 */
  private playKick(time: number): void {
    const ctx = this.ctx!;
    const out = this.out!;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(145, time);
    osc.frequency.exponentialRampToValueAtTime(42, time + 0.095);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.28, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.11);
    osc.connect(g).connect(out);
    osc.start(time);
    osc.stop(time + 0.12);
  }

  /** 俐落街機小鼓 */
  private playSnare(time: number, scale = 1): void {
    const ctx = this.ctx!;
    const out = this.out!;
    if (this.noiseBuf) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuf;
      n.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1850;
      bp.Q.value = 0.85;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.16 * scale, time);
      ng.gain.exponentialRampToValueAtTime(0.001, time + 0.11);
      n.connect(bp).connect(ng).connect(out);
      n.start(time, Math.random() * 0.9, 0.13);
    }
    const body = ctx.createOscillator();
    body.type = 'triangle';
    body.frequency.setValueAtTime(195, time);
    body.frequency.exponentialRampToValueAtTime(95, time + 0.055);
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.14 * scale, time);
    bg.gain.exponentialRampToValueAtTime(0.001, time + 0.065);
    body.connect(bg).connect(out);
    body.start(time);
    body.stop(time + 0.075);
  }

  /** 通鼓過門 */
  private playTom(hz: number, time: number): void {
    const ctx = this.ctx!;
    const out = this.out!;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(hz, time);
    osc.frequency.exponentialRampToValueAtTime(hz * 0.52, time + 0.11);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.18, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.12);
    osc.connect(g).connect(out);
    osc.start(time);
    osc.stop(time + 0.13);
  }

  /** 高頻電子 Hi-Hat */
  private playHat(time: number, open: boolean, accent: number): void {
    const ctx = this.ctx!;
    const out = this.out!;
    if (!this.noiseBuf) return;
    const dur = open ? 0.11 : 0.032;
    const n = ctx.createBufferSource();
    n.buffer = this.noiseBuf;
    n.loop = true;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 7200;
    const g = ctx.createGain();
    g.gain.setValueAtTime((open ? 0.075 : 0.052) * accent, time);
    g.gain.exponentialRampToValueAtTime(0.0008, time + dur);
    n.connect(hp).connect(g).connect(out);
    n.start(time, Math.random() * 0.9, dur + 0.01);
  }
}
