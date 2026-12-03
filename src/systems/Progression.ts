import { CONFIG } from '../config';
import { ABILITIES, createLevels, recomputeStats, type AbilityDef, type AbilityLevels, type StatTargets } from './Abilities';
import { Specials, type SpecialDef } from './Specials';

/** 一張升級卡片：某個能力、能力全滿後的「回血」，或金卡／紅卡 */
export type Choice =
  | { kind: 'ability'; def: AbilityDef; nextLevel: number }
  | { kind: 'heal'; amount: number }
  | { kind: 'special'; def: SpecialDef };

/** 經驗、等級、能力等級。一次撿到很多經驗時會累積多次待選的升級。 */
export class Progression {
  xp = 0;
  level = 1;
  pending = 0; // 還沒選的升級次數
  readonly levels: AbilityLevels = createLevels();
  /** 金卡、紅卡 */
  readonly specials = new Specials();

  reset(): void {
    this.specials.reset();
    this.xp = 0;
    this.level = 1;
    this.pending = 0;
    for (const id of Object.keys(this.levels) as (keyof AbilityLevels)[]) this.levels[id] = 0;
  }

  xpToNext(): number {
    // 單一條平滑曲線（數值在 CONFIG.progression.xpCurve）：前期很快（Lv1→2 要 3 隻、Lv2→3 要 5 隻），
    // 之後每級穩定多一點，接近直線成長
    const L = this.level;
    const c = CONFIG.progression.xpCurve;
    return Math.floor(c.base + c.perLevel * L + c.curve * Math.pow(L, c.power));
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
    // 特殊卡：擲骰決定要不要把最後一張換掉（一次最多一張）
    const levelShown = this.level - this.pending + 1;
    const sp = this.specials.roll(levelShown);
    if (sp) out[n - 1] = { kind: 'special', def: sp };
    return out;
  }

  apply(choice: Choice, targets: StatTargets): void {
    if (choice.kind === 'heal') {
      targets.player.hp = Math.min(targets.player.maxHp, targets.player.hp + choice.amount);
    } else if (choice.kind === 'special') {
      this.specials.take(choice.def);
      recomputeStats(this.levels, targets, this.specials);
    } else {
      this.levels[choice.def.id]++;
      recomputeStats(this.levels, targets, this.specials);
      choice.def.onPick?.(targets);
    }
    this.pending = Math.max(0, this.pending - 1);
  }
}
