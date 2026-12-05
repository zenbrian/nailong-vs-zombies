import { CONFIG } from '../config';
import { ABILITIES, createLevels, recomputeStats, type AbilityDef, type AbilityLevels, type StatTargets } from './Abilities';
import { Specials, type SpecialDef } from './Specials';
import {
  collectNewMilestones,
  createSynergyStates,
  getAbilitySynergyHint,
  recomputeSynergies,
  type AbilitySynergyHint,
  type SynergyMilestone,
  type SynergyStateMap,
} from './Synergies';

/** 一張升級卡片：某個能力、能力全滿後的「回血」，或金卡／紅卡 */
export type Choice =
  | { kind: 'ability'; def: AbilityDef; nextLevel: number; synergyHint: AbilitySynergyHint | null }
  | { kind: 'heal'; amount: number }
  | { kind: 'special'; def: SpecialDef };

/** 經驗、等級、能力等級與雙卡連動狀態。一次撿到很多經驗時會累積多次待選的升級。 */
export class Progression {
  xp = 0;
  level = 1;
  pending = 0; // 還沒選的升級次數
  readonly levels: AbilityLevels = createLevels();
  /** 6 組核心雙卡連動的即時階段（0=未啟動、1=基礎連動、2=覺醒） */
  readonly synergies: SynergyStateMap = createSynergyStates();
  private readonly prevSynergies: SynergyStateMap = createSynergyStates();
  /** 金卡、紅卡 */
  readonly specials = new Specials();

  reset(): void {
    this.specials.reset();
    this.xp = 0;
    this.level = 1;
    this.pending = 0;
    for (const id of Object.keys(this.levels) as (keyof AbilityLevels)[]) this.levels[id] = 0;
    recomputeSynergies(this.levels, this.synergies);
    recomputeSynergies(this.levels, this.prevSynergies);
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

  /** 直接升一級（發電機獎勵）：經驗條進度不變 */
  grantLevel(): void {
    this.level++;
    this.pending++;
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

  /**
   * 親和加權抽取 3 張未滿級的能力卡（不重複）；不夠就補回血卡。
   * - 已擁有的能力權重 ×1.45（方便堆高主力）
   * - 能立即解鎖新連動或覺醒的搭檔卡權重 ×2.2（讓流派湊起來更有感）
   * - 已啟動連動、可推進覺醒進度的卡權重 ×1.35
   */
  rollChoices(): Choice[] {
    const max = CONFIG.progression.maxAbilityLevel;
    const candidates = ABILITIES.filter((a) => this.levels[a.id] < max).map((def) => {
      const hint = getAbilitySynergyHint(def.id, this.levels);
      let weight = 1.0;
      if (this.levels[def.id] > 0) weight *= 1.45;
      if (hint) {
        if (hint.kind === 'unlock' || hint.kind === 'awaken') weight *= 2.2;
        else if (hint.kind === 'boost') weight *= 1.35;
      }
      return { def, hint, weight };
    });

    const n = CONFIG.progression.choices;
    const out: Choice[] = [];
    // 加權無放回抽樣
    for (let k = 0; k < n && candidates.length > 0; k++) {
      let total = 0;
      for (const item of candidates) total += item.weight;
      let r = Math.random() * total;
      let pickIdx = candidates.length - 1;
      for (let i = 0; i < candidates.length; i++) {
        r -= candidates[i].weight;
        if (r <= 0) {
          pickIdx = i;
          break;
        }
      }
      const picked = candidates.splice(pickIdx, 1)[0];
      out.push({
        kind: 'ability',
        def: picked.def,
        nextLevel: this.levels[picked.def.id] + 1,
        synergyHint: picked.hint,
      });
    }

    while (out.length < n) out.push({ kind: 'heal', amount: CONFIG.progression.healCardAmount });
    // 特殊卡：擲骰決定要不要把最後一張換掉（一次最多一張）
    const levelShown = this.level - this.pending + 1;
    const sp = this.specials.roll(levelShown);
    if (sp) out[n - 1] = { kind: 'special', def: sp };
    return out;
  }

  /** 套用選擇並回傳本次新解鎖／新覺醒的連動里程碑 */
  apply(choice: Choice, targets: StatTargets): SynergyMilestone[] {
    recomputeSynergies(this.levels, this.prevSynergies);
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
    recomputeSynergies(this.levels, this.synergies);
    this.pending = Math.max(0, this.pending - 1);
    return collectNewMilestones(this.prevSynergies, this.synergies);
  }
}
