import { CONFIG } from '../config';
import type { Player } from '../entities/Player';
import type { MilkShot } from '../weapons/MilkShot';
import type { FanWave } from '../weapons/FanWave';
import type { OrbitShield } from '../weapons/OrbitShield';
import type { Shockwave } from '../weapons/Shockwave';
import type { ChainLightning } from '../weapons/ChainLightning';
import type { MilkPuddle } from '../weapons/MilkPuddle';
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
  | 'pickup'
  | 'chain'
  | 'puddle'
  | 'ice'
  | 'crit'
  | 'thorns'
  | 'ram'
  | 'lastStand';

export type AbilityLevels = Record<AbilityId, number>;

/** 「大胃王」每級增加的擊殺經驗比例 */
const XP_BONUS_PER_LEVEL = 0.15;

/** 奶泡命中時的額外效果（冰奶、暴擊、背水一戰）；Game 在子彈判定時讀 */
export interface CombatMods {
  /** 冰奶：命中讓殭屍變慢多少（0 = 沒有）、持續秒數 */
  iceSlow: number;
  iceTime: number;
  /** 暴擊：機率、倍率 */
  critChance: number;
  critMul: number;
  /** 背水一戰：血快沒時最多加多少傷害（0 = 沒有） */
  lastStand: number;
}

export function createCombatMods(): CombatMods {
  return { iceSlow: 0, iceTime: 0, critChance: 0, critMul: 1, lastStand: 0 };
}

export interface StatTargets {
  player: Player;
  milkShot: MilkShot;
  fanWave: FanWave;
  orbit: OrbitShield;
  shockwave: Shockwave;
  chain: ChainLightning;
  puddle: MilkPuddle;
  mods: CombatMods;
  /** 殭屍碰到這個玩家時的反擊（帶刺奶皮、衝撞），就是 Player.contact */
  contact: Player['contact'];
}

const pctOf = (v: number): string => `${Math.round(v * 100)}%`;

export interface AbilityDef {
  id: AbilityId;
  name: string;
  category: '攻擊' | '血量' | '能量' | '移動' | '經驗' | '防禦' | '控場';
  icon: string;
  /** 升到 nextLevel 時的效果說明 */
  describe(nextLevel: number): string;
  /** 選到時的一次性效果（例如回血）；在 recomputeStats 之後呼叫 */
  onPick?(t: StatTargets): void;
}

export const ABILITIES: readonly AbilityDef[] = [
  { id: 'dmg', name: '奶泡增量', category: '攻擊', icon: '💥', describe: (lv) => `主武器傷害 +${pctOf(dmgStep(lv))}` },
  { id: 'rate', name: '連發', category: '攻擊', icon: '⏩', describe: () => '主武器攻速 +15%' },
  { id: 'multi', name: '散射', category: '攻擊', icon: '🔱', describe: () => '多發射 1 顆奶泡' },
  { id: 'pierce', name: '貫穿', category: '攻擊', icon: '🎯', describe: () => '子彈多穿透 1 隻' },
  {
    id: 'orbit',
    name: '電漿球',
    category: '攻擊',
    icon: '🔮',
    describe: (lv) => (lv === 1 ? `環繞 ${CONFIG.orbitShield.baseCount} 顆電漿球電擊周圍` : '電漿球 +1、傷害 +20%'),
  },
  {
    id: 'shock',
    name: '震波',
    category: '攻擊',
    icon: '💫',
    describe: (lv) => (lv === 1 ? '週期性震開周圍殭屍' : '範圍 +15%、冷卻 -10%'),
  },
  {
    id: 'hp',
    name: '厚臉皮',
    category: '血量',
    icon: '❤️',
    describe: () => '最大血量 +20 並回滿',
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
  { id: 'regen', name: '喘口氣', category: '能量', icon: '🌬️', describe: () => '能量回復 +20%' },
  { id: 'runCost', name: '省力跑法', category: '能量', icon: '👟', describe: () => '奔跑耗能 -12%' },
  { id: 'speed', name: '奶蛙飛毛腿', category: '移動', icon: '💨', describe: () => '移動速度 +8%' },
  {
    id: 'pickup',
    name: '大胃王',
    category: '經驗',
    icon: '🧲',
    describe: () => `經驗 +${Math.round(XP_BONUS_PER_LEVEL * 100)}%、拾取範圍 +30%`,
  },
  {
    id: 'chain',
    name: '連鎖閃電',
    category: '攻擊',
    icon: '⚡',
    describe: (lv) =>
      lv === 1 ? `週期性電擊並連跳 ${CONFIG.chainLightning.jumps} 隻` : '多跳 1 隻、傷害 +15%、冷卻 -10%',
  },
  {
    id: 'puddle',
    name: '奶漬',
    category: '控場',
    icon: '🥛',
    describe: (lv) => (lv === 1 ? '奔跑留下減速牛奶' : '奶漬更大、更久、更慢'),
  },
  {
    id: 'ice',
    name: '冰奶',
    category: '控場',
    icon: '🧊',
    describe: (lv) => {
      const c = CONFIG.cardMods.ice;
      return lv === 1 ? `命中使殭屍減速 ${pctOf(c.slow)}` : `減速再 +${pctOf(c.slowPerLevel)}`;
    },
  },
  {
    id: 'crit',
    name: '暴擊',
    category: '攻擊',
    icon: '🎲',
    describe: (lv) => {
      const c = CONFIG.cardMods.crit;
      return lv === 1
        ? `${pctOf(c.chance)} 機率 ×${c.mul} 暴擊`
        : `暴擊率 +${pctOf(c.chancePerLevel)}、倍率 +${c.mulPerLevel}`;
    },
  },
  {
    id: 'thorns',
    name: '帶刺奶皮',
    category: '防禦',
    icon: '🌵',
    describe: (lv) => (lv === 1 ? '碰撞反彈傷害並彈開' : '反彈傷害 +35%'),
  },
  {
    id: 'ram',
    name: '衝撞',
    category: '移動',
    icon: '🏃',
    describe: (lv) => (lv === 1 ? '奔跑撞飛殭屍並免傷' : '衝撞傷害 +40%、撞更遠'),
  },
  {
    id: 'lastStand',
    name: '背水一戰',
    category: '攻擊',
    icon: '🔥',
    describe: (lv) => {
      const c = CONFIG.cardMods.lastStand;
      const bonus = c.maxBonus + c.maxBonusPerLevel * (lv - 1);
      return `血越少傷害越高，最高 +${pctOf(bonus)}`;
    },
  },
];

/**
 * 奶泡增量：遞增成長（第 1 級 +15%，之後每級比上一級多 +5%）。
 * 累積：1 級 ×1.15、3 級 ×1.6、5 級 ×2.25、8 級 ×3.6、10 級 ×4.75（原本每級固定 +40%：5 級 ×3、10 級 ×5）
 */
const DMG_FIRST = 0.15;
const DMG_STEP = 0.05;
/** 第 lv 級這一級加多少 */
function dmgStep(lv: number): number {
  return DMG_FIRST + DMG_STEP * Math.max(0, lv - 1);
}
/** 奶泡增量 lv 級時主武器傷害的總倍率 */
export function dmgUpgradeMul(lv: number): number {
  const n = Math.max(0, lv);
  return 1 + DMG_FIRST * n + (DMG_STEP * n * (n - 1)) / 2;
}

export function createLevels(): AbilityLevels {
  const l = {} as AbilityLevels;
  for (const a of ABILITIES) l[a.id] = 0;
  return l;
}

const ABILITY_BY_ID: Readonly<Record<AbilityId, AbilityDef>> = Object.fromEntries(
  ABILITIES.map((a) => [a.id, a]),
) as Record<AbilityId, AbilityDef>;

export function getAbilityDef(id: AbilityId): AbilityDef {
  return ABILITY_BY_ID[id];
}

/**
 * 從「基礎值 + 各能力等級」重算所有執行期數值。
 * 每次都從 CONFIG 重算（而不是在現值上疊加），所以不會累積誤差，也方便之後做存檔 / 重來。
 */
export function recomputeStats(L: AbilityLevels, t: StatTargets, fx: Specials): void {
  const su = CONFIG.specialUpgrades;
  const ch = t.player.character;
  const mul = ch.multipliers;
  const ws = ch.weaponStats;
  const s = t.milkShot.stats;
  // 順序：角色專屬主武器基礎值 × 角色倍率 → 普通卡等級 → 金卡倍率 → 紅卡倍率
  s.damage = ws.damage * mul.damage * dmgUpgradeMul(L.dmg);
  s.interval = ws.interval / (1 + 0.15 * L.rate);
  s.speed = ws.speed;
  s.life = ws.life;
  s.spreadRad = ws.spreadRad;
  s.randomSpread = ws.randomSpread;
  s.knockbackMul = ws.knockbackMul;
  if (fx.has('sniper')) {
    s.damage *= su.sniper.damageMul;
    s.interval *= su.sniper.intervalMul;
  }
  if (fx.has('berserk')) {
    s.damage *= su.berserk.damageMul;
    s.interval *= su.berserk.intervalMul;
  }
  // 升級成長倍率（相對於角色武器原本的數值）：給奶狗、白金之蛙這類有自己基礎數值的夥伴用
  // 會帶到：奶泡增量、連發、狙擊、狂暴；不含散射、貫穿
  s.dmgGrowth = s.damage / ws.damage;
  s.rateGrowth = ws.interval / s.interval;
  s.shots = ws.shots + L.multi * ws.extraShotsPerMulti;
  s.baseShots = ws.shots;
  s.repeatHitMul = ws.repeatHitMul ?? CONFIG.projectile.repeatHitMul;
  if (ws.coneRad !== undefined && s.shots > 1) {
    // 霰彈：總張角只稍微變寬，加的彈丸往錐內塞密（不往外擴成半圓）
    s.spreadRad = (ws.coneRad + (ws.conePerMulti ?? 0) * L.multi) / (s.shots - 1);
  }
  s.pierce = L.pierce;

  // 奶蛋專屬：扇形光波（散射加寬張角、貫穿加射程／波速＋每級 +8% 傷害、狙擊／狂暴同步加成）
  const fw = t.fanWave.stats;
  fw.damage = s.damage * (1 + 0.08 * L.pierce);
  fw.interval = s.interval;
  fw.arcRad = (((ws.fanArcDeg ?? 68) + L.multi * 14) * Math.PI) / 180;
  fw.range = (ws.fanRange ?? 7.4) * (1 + 0.18 * L.pierce) * (fx.has('sniper') ? 1.25 : 1);
  fw.speed = ws.speed * (1 + 0.12 * L.pierce);
  fw.knockback = ws.fanKnockback ?? 0.62;

  const os = CONFIG.orbitShield;
  t.orbit.stats.count = L.orbit > 0 ? os.baseCount + (L.orbit - 1) : 0;
  t.orbit.stats.damage = os.damage * (1 + 0.2 * Math.max(0, L.orbit - 1));

  const sw = CONFIG.shockwave;
  t.shockwave.stats.level = L.shock;
  t.shockwave.stats.cooldown = sw.cooldown * Math.pow(0.9, Math.max(0, L.shock - 1));
  t.shockwave.stats.radius = sw.radius * (1 + 0.15 * Math.max(0, L.shock - 1));
  t.shockwave.stats.damage = sw.damage;

  const up = (lv: number): number => Math.max(0, lv - 1); // 第 2 級起的加成次數
  const cl = CONFIG.chainLightning;
  t.chain.stats.level = L.chain;
  t.chain.stats.cooldown = cl.cooldown * Math.pow(0.9, up(L.chain));
  t.chain.stats.jumps = cl.jumps + up(L.chain);
  t.chain.stats.damage = cl.damage * (1 + 0.15 * up(L.chain));

  const mp = CONFIG.milkPuddle;
  t.puddle.stats.level = L.puddle;
  t.puddle.stats.life = mp.life + mp.lifePerLevel * up(L.puddle);
  t.puddle.stats.radius = mp.radius * (1 + mp.radiusPerLevel * up(L.puddle));
  t.puddle.stats.slow = Math.min(mp.maxSlow, mp.slow + mp.slowPerLevel * up(L.puddle));

  // 奶泡命中效果
  const cm = CONFIG.cardMods;
  const m = t.mods;
  m.iceSlow = L.ice > 0 ? Math.min(mp.maxSlow, cm.ice.slow + cm.ice.slowPerLevel * up(L.ice)) : 0;
  m.iceTime = cm.ice.time;
  m.critChance = L.crit > 0 ? cm.crit.chance + cm.crit.chancePerLevel * up(L.crit) : 0;
  m.critMul = cm.crit.mul + cm.crit.mulPerLevel * up(L.crit);
  m.lastStand = L.lastStand > 0 ? cm.lastStand.maxBonus + cm.lastStand.maxBonusPerLevel * up(L.lastStand) : 0;

  // 帶刺奶皮／衝撞：傷害以主武器基準（10 × 角色傷害倍率 × 奶泡增量，不含金卡紅卡）為準，避免不同射速武器失衡
  const baseShot = CONFIG.milkShot.damage * mul.damage * (1 + 0.25 * L.dmg);
  const ct = t.contact;
  ct.thorns = L.thorns > 0 ? baseShot * (cm.thorns.damageMul + cm.thorns.damageMulPerLevel * up(L.thorns)) : 0;
  ct.thornsKb = cm.thorns.knockback;
  ct.thornsCd = cm.thorns.cooldown;
  ct.ram = L.ram > 0 ? baseShot * (cm.ram.damageMul + cm.ram.damageMulPerLevel * up(L.ram)) : 0;
  ct.ramKb = cm.ram.knockback + cm.ram.knockbackPerLevel * up(L.ram);
  ct.ramCd = cm.ram.cooldown;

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
  // 移動速度所有角色統一（跟奶蛙一樣），只看「奶蛙飛毛腿」等級
  p.stats.walkSpeed = pc.walkSpeed * (1 + 0.08 * L.speed);
  p.stats.runSpeed = pc.runSpeed * (1 + 0.08 * L.speed);
  p.stats.pickupRange = CONFIG.pickup.pickupRange * (1 + 0.3 * L.pickup);
  p.stats.xpMul = 1 + XP_BONUS_PER_LEVEL * L.pickup;
  // 腎上腺素：奔跑不耗能量、減傷
  const adrenaline = fx.has('adrenaline');
  p.stats.runFree = adrenaline;
  p.stats.damageTakenMul = adrenaline ? su.adrenaline.damageTakenMul : 1;
}
