import { CONFIG } from '../config';
import type { Player } from '../entities/Player';
import type { MilkShot } from '../weapons/MilkShot';
import type { OrbitShield } from '../weapons/OrbitShield';
import type { Shockwave } from '../weapons/Shockwave';
import type { Specials } from './Specials';

export type AbilityId =
  | 'dmg'
  | 'rate'
  | 'multi'
  | 'pierce'
  | 'orbit'
  | 'shock'
  | 'hp'
  | 'maxEn'
  | 'regen'
  | 'runCost'
  | 'speed'
  | 'pickup';

export type AbilityLevels = Record<AbilityId, number>;

/** 「大胃王」每級增加的擊殺經驗比例 */
const XP_BONUS_PER_LEVEL = 0.15;

export interface StatTargets {
  player: Player;
  milkShot: MilkShot;
  orbit: OrbitShield;
  shockwave: Shockwave;
}

export interface AbilityDef {
  id: AbilityId;
  name: string;
  category: '攻擊' | '血量' | '能量' | '移動' | '經驗';
  icon: string;
  /** 升到 nextLevel 時的效果說明 */
  describe(nextLevel: number): string;
  /** 選到時的一次性效果（例如回血）；在 recomputeStats 之後呼叫 */
  onPick?(t: StatTargets): void;
}

export const ABILITIES: readonly AbilityDef[] = [
  { id: 'dmg', name: '奶泡增量', category: '攻擊', icon: '💥', describe: () => '主武器傷害 +25%' },
  { id: 'rate', name: '連發', category: '攻擊', icon: '⏩', describe: () => '主武器攻速 +15%' },
  { id: 'multi', name: '散射', category: '攻擊', icon: '🔱', describe: () => '每次多發射 1 顆奶泡' },
  { id: 'pierce', name: '貫穿', category: '攻擊', icon: '🎯', describe: () => '奶泡可多穿透 1 隻殭屍' },
  {
    id: 'orbit',
    name: '電漿球',
    category: '攻擊',
    icon: '🔮',
    describe: (lv) => (lv === 1 ? `取得 ${CONFIG.orbitShield.baseCount} 顆繞著你轉的電漿球，碰到殭屍就電` : '電漿球 +1 顆、傷害 +20%'),
  },
  {
    id: 'shock',
    name: '震波',
    category: '攻擊',
    icon: '💫',
    describe: (lv) => (lv === 1 ? `每 ${CONFIG.shockwave.cooldown} 秒震開周圍的殭屍` : '震波範圍 +15%、冷卻 -10%'),
  },
  {
    id: 'hp',
    name: '厚臉皮',
    category: '血量',
    icon: '❤️',
    describe: () => '最大血量 +20，並回滿血',
    onPick: (t) => {
      t.player.hp = t.player.maxHp;
    },
  },
  {
    id: 'maxEn',
    name: '大肚量',
    category: '能量',
    icon: '🔋',
    describe: () => '最大能量 +20',
    onPick: (t) => {
      t.player.energy = Math.min(t.player.maxEnergy, t.player.energy + 20);
    },
  },
  { id: 'regen', name: '喘口氣', category: '能量', icon: '🌬️', describe: () => '能量回復速度 +20%' },
  { id: 'runCost', name: '省力跑法', category: '能量', icon: '👟', describe: () => '奔跑消耗 -12%' },
  { id: 'speed', name: '奶蛙飛毛腿', category: '移動', icon: '💨', describe: () => '走路和奔跑速度 +8%' },
  {
    id: 'pickup',
    name: '大胃王',
    category: '經驗',
    icon: '🧲',
    describe: () => `擊殺經驗 +${Math.round(XP_BONUS_PER_LEVEL * 100)}%、補給品拾取範圍 +30%`,
  },
];

export function createLevels(): AbilityLevels {
  const l = {} as AbilityLevels;
  for (const a of ABILITIES) l[a.id] = 0;
  return l;
}

/**
 * 從「基礎值 + 各能力等級」重算所有執行期數值。
 * 每次都從 CONFIG 重算（而不是在現值上疊加），所以不會累積誤差，也方便之後做存檔 / 重來。
 */
export function recomputeStats(L: AbilityLevels, t: StatTargets, fx: Specials): void {
  const su = CONFIG.specialUpgrades;
  const ms = CONFIG.milkShot;
  const mul = t.player.character.multipliers;
  const s = t.milkShot.stats;
  // 順序：基礎值 × 角色倍率 → 普通卡等級 → 金卡倍率 → 紅卡倍率
  s.damage = ms.damage * mul.damage * (1 + 0.25 * L.dmg);
  s.interval = ms.interval / (1 + 0.15 * L.rate);
  if (fx.has('sniper')) {
    s.damage *= su.sniper.damageMul;
    s.interval *= su.sniper.intervalMul;
  }
  if (fx.has('berserk')) {
    s.damage *= su.berserk.damageMul;
    s.interval *= su.berserk.intervalMul;
  }
  s.shots = 1 + L.multi;
  s.pierce = L.pierce;

  const os = CONFIG.orbitShield;
  t.orbit.stats.count = L.orbit > 0 ? os.baseCount + (L.orbit - 1) : 0;
  t.orbit.stats.damage = os.damage * (1 + 0.2 * Math.max(0, L.orbit - 1));

  const sw = CONFIG.shockwave;
  t.shockwave.stats.level = L.shock;
  t.shockwave.stats.cooldown = sw.cooldown * Math.pow(0.9, Math.max(0, L.shock - 1));
  t.shockwave.stats.radius = sw.radius * (1 + 0.15 * Math.max(0, L.shock - 1));
  t.shockwave.stats.damage = sw.damage;

  const p = t.player;
  const pc = CONFIG.player;
  const ec = CONFIG.energy;
  p.maxHp = Math.round(pc.maxHp * mul.hp) + 20 * L.hp;
  p.hp = Math.min(p.hp, p.maxHp);
  p.maxEnergy = Math.round(pc.maxEnergy * mul.energy) + 20 * L.maxEn;
  p.energy = Math.min(p.energy, p.maxEnergy);
  p.stats.regenWalkPerSec = ec.regenWalkPerSec * (1 + 0.2 * L.regen);
  p.stats.regenIdlePerSec = ec.regenIdlePerSec * (1 + 0.2 * L.regen);
  p.stats.runCostPerSec = ec.runCostPerSec * (1 - 0.12 * L.runCost);
  p.stats.walkSpeed = pc.walkSpeed * mul.speed * (1 + 0.08 * L.speed);
  p.stats.runSpeed = pc.runSpeed * mul.speed * (1 + 0.08 * L.speed);
  p.stats.pickupRange = CONFIG.pickup.pickupRange * (1 + 0.3 * L.pickup);
  p.stats.xpMul = 1 + XP_BONUS_PER_LEVEL * L.pickup;
  // 腎上腺素：奔跑不耗能量、減傷
  const adrenaline = fx.has('adrenaline');
  p.stats.runFree = adrenaline;
  p.stats.damageTakenMul = adrenaline ? su.adrenaline.damageTakenMul : 1;
}
