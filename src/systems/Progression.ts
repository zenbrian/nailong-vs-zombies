import { CONFIG } from '../config';
import { ABILITIES, createLevels, recomputeStats, type AbilityDef, type AbilityLevels, type StatTargets } from './Abilities';

/** 一張升級卡片：某個能力，或能力全滿後的「回血」 */
export type Choice = { kind: 'ability'; def: AbilityDef; nextLevel: number } | { kind: 'heal'; amount: number };

/** 經驗、等級、能力等級。一次撿到很多經驗時會累積多次待選的升級。 */
export class Progression {
  xp = 0;
  level = 1;
  pending = 0; // 還沒選的升級次數
  readonly levels: AbilityLevels = createLevels();

  reset(): void {
    this.xp = 0;
    this.level = 1;
    this.pending = 0;
    for (const id of Object.keys(this.levels) as (keyof AbilityLevels)[]) this.levels[id] = 0;
  }

  xpToNext(): number {
    const L = this.level;
    // 中後期：殭屍變多後擊殺經驗也變多，所以升級門檻成長得比較快，避免能力等級甩開難度
    const late = 5 + L * 5 + Math.pow(L, 1.6);
    // 前期：門檻很低，開局很快就能拿到前幾個能力（Lv1→2 要 3 隻、Lv2→3 要 5 隻）
    const early = 1 + 2 * L + 0.15 * Math.pow(L, 2.4);
    // 從前期曲線平滑接回中後期曲線，Lv8 起完全等於中後期
    // 各級門檻：3, 5, 9, 15, 24, 36, 52, 72, 83…
    const w = Math.min(1, Math.pow((L - 1) / 7, 2.5));
    return Math.floor(early + (late - early) * w);
  }

  get xpFrac(): number {
    return Math.min(1, this.xp / this.xpToNext());
  }

  addXp(amount: number): void {
    this.xp += amount;
    let need = this.xpToNext();
    while (this.xp >= need) {
      this.xp -= need;
      this.level++;
      this.pending++;
      need = this.xpToNext();
    }
  }

  /** 從未滿級的能力裡隨機抽 3 張；不夠就補回血卡 */
  rollChoices(): Choice[] {
    const max = CONFIG.progression.maxAbilityLevel;
    const pool = ABILITIES.filter((a) => this.levels[a.id] < max);
    // Fisher–Yates 洗牌後取前幾張
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const n = CONFIG.progression.choices;
    const out: Choice[] = pool.slice(0, n).map((def) => ({ kind: 'ability', def, nextLevel: this.levels[def.id] + 1 }));
    while (out.length < n) out.push({ kind: 'heal', amount: CONFIG.progression.healCardAmount });
    return out;
  }

  apply(choice: Choice, targets: StatTargets): void {
    if (choice.kind === 'heal') {
      targets.player.hp = Math.min(targets.player.maxHp, targets.player.hp + choice.amount);
    } else {
      this.levels[choice.def.id]++;
      recomputeStats(this.levels, targets);
      choice.def.onPick?.(targets);
    }
    this.pending = Math.max(0, this.pending - 1);
  }
}
