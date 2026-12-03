import { CONFIG } from '../config';

/** 金卡：永久，每種一局只會出現一次 */
export type GoldId = 'lifesteal' | 'sniper' | 'buddy' | 'dog' | 'star';
/** 紅卡：限時效果，可以重複出現 */
export type RedId = 'adrenaline' | 'berserk';
export type SpecialId = GoldId | RedId;

export interface SpecialDef {
  id: SpecialId;
  tier: 'gold' | 'red';
  name: string;
  icon: string;
  desc: string;
}

const su = CONFIG.specialUpgrades;
const pct = (v: number): string => `${Math.round(v * 100)}%`;
/** 可能有小數的百分比（0.5%） */
const pctF = (v: number): string => `${+(v * 100).toFixed(1)}%`;

/** 這個等級出現金卡的機率 */
export function goldChanceAt(level: number): number {
  let c = 0;
  for (const t of su.goldChanceByLevel) if (level >= t.level) c = t.chance;
  return c;
}

export const GOLD_SPECIALS: readonly SpecialDef[] = [
  {
    id: 'lifesteal',
    tier: 'gold',
    name: '吸血',
    icon: '🩸',
    desc: `每殺一隻殭屍回復 ${pctF(su.lifesteal.healPct)} 最大血量（坦克 ${pctF(su.lifesteal.tankHealPct)}），每秒最多 ${pctF(su.lifesteal.maxPctPerSec)}`,
  },
  {
    id: 'sniper',
    tier: 'gold',
    name: '狙擊',
    icon: '🔭',
    desc: `主武器攻速 -${pct(1 - 1 / su.sniper.intervalMul)}，傷害 ×${su.sniper.damageMul}`,
  },
  {
    id: 'buddy',
    tier: 'gold',
    name: '奶粉！',
    icon: '💗',
    desc: `召喚粉色奶蛙夥伴，自動瞄準幫你打殭屍（主武器跟你一樣，傷害 ${pct(su.buddy.damageMul)}、射速 ${pct(1 / su.buddy.intervalMul)}）`,
  },
  {
    id: 'dog',
    tier: 'gold',
    name: '奶狗！',
    icon: '🐶',
    desc: `召喚黃色小狗，衝去咬你身邊的殭屍，一口 ×${su.dog.damageMul} 傷害並把牠撞開（傷害、攻速跟著主武器成長）`,
  },
  {
    id: 'star',
    tier: 'gold',
    name: '白金之蛙',
    icon: '👊',
    desc: `替身浮在你背後，殭屍貼近就衝出去連打，每 ${su.star.finisherEvery} 拳一記重拳轟飛（範圍極小、傷害極高，跟著主武器成長）`,
  },
];

export const RED_SPECIALS: readonly SpecialDef[] = [
  {
    id: 'adrenaline',
    tier: 'red',
    name: '腎上腺素',
    icon: '💉',
    desc: `奔跑不消耗能量，受到的傷害 -${pct(1 - su.adrenaline.damageTakenMul)}`,
  },
  {
    id: 'berserk',
    tier: 'red',
    name: '狂暴',
    icon: '🔥',
    desc: `主武器傷害 +${pct(su.berserk.damageMul - 1)}，攻速 +${pct(1 / su.berserk.intervalMul - 1)}`,
  },
];

export const ALL_SPECIALS: readonly SpecialDef[] = [...GOLD_SPECIALS, ...RED_SPECIALS];

function pickRandom<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

/**
 * 這一局的特殊升級狀態：拿到哪些金卡、紅卡剩幾秒。
 * 金卡每種一局只能拿一次：拿過的不會再出現；出現了沒選，之後還會再出現。
 * 紅卡只在遊戲進行中倒數（Game.step 才會呼叫 update），暫停、選卡時不扣時間。
 */
export class Specials {
  /** 已拿到的金卡（不會再出現在選項裡） */
  private readonly owned = new Set<GoldId>();
  /** 紅卡剩餘秒數，0 = 沒生效 */
  readonly timers: Record<RedId, number> = { adrenaline: 0, berserk: 0 };
  /** 除錯：下一次升級保證出現哪一種 */
  force: 'gold' | 'red' | null = null;
  /** 吸血：這一秒內還能回多少（最大血量的比例），每步回補 */
  private stealBudget = 0;

  reset(): void {
    this.stealBudget = 0;
    this.owned.clear();
    this.timers.adrenaline = 0;
    this.timers.berserk = 0;
    this.force = null;
  }

  has(id: SpecialId): boolean {
    return id === 'adrenaline' || id === 'berserk' ? this.timers[id] > 0 : this.owned.has(id);
  }

  get ownedGold(): readonly GoldId[] {
    return [...this.owned];
  }

  /** 每次升級擲一次：可能回傳一張特殊卡（最多一張） */
  roll(level: number): SpecialDef | null {
    const force = this.force;
    this.force = null;
    // 只排除已經拿到的金卡：出現了沒選，之後還有機會再出現
    const goldPool = GOLD_SPECIALS.filter((d) => !this.owned.has(d.id as GoldId));
    // 每拿一張金卡，之後出現機率就再減半一次（10% → 5% → 2.5%…）
    const goldChance = goldChanceAt(level) * su.goldOwnedMul ** this.owned.size;
    const wantGold = force === 'gold' || (force === null && Math.random() < goldChance);
    if (wantGold && goldPool.length > 0) return pickRandom(goldPool);
    const wantRed = force === 'red' || (force === null && level >= su.redMinLevel && Math.random() < su.redChance);
    return wantRed ? pickRandom(RED_SPECIALS) : null;
  }

  /** 選到特殊卡：金卡加入、紅卡（重新）開始計時，不疊加 */
  take(def: SpecialDef): void {
    if (def.tier === 'gold') this.owned.add(def.id as GoldId);
    else this.timers[def.id as RedId] = su.redDuration;
  }

  /**
   * 吸血：想回 wantPct（最大血量比例），實際能回多少。
   * 額度每秒補 maxPctPerSec、最多存一秒份，所以殺再快每秒也只回這麼多。
   */
  steal(wantPct: number): number {
    const got = Math.min(wantPct, this.stealBudget);
    this.stealBudget -= got;
    return got;
  }

  /** 紅卡倒數、吸血額度回補；有效果結束時回傳 true（要重算數值） */
  update(dt: number): boolean {
    const cap = su.lifesteal.maxPctPerSec;
    this.stealBudget = Math.min(cap, this.stealBudget + cap * dt);
    let expired = false;
    for (const id of ['adrenaline', 'berserk'] as const) {
      const t = this.timers[id];
      if (t <= 0) continue;
      this.timers[id] = Math.max(0, t - dt);
      if (this.timers[id] === 0) expired = true;
    }
    return expired;
  }
}
