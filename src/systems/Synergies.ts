import type { AbilityId, AbilityLevels } from './Abilities';

export type SynergyId =
  | 'conductMilk'
  | 'shatterIce'
  | 'critArc'
  | 'turboSaw'
  | 'bloodThorns'
  | 'overchargePierce';

/** 階段 1：兩張搭檔皆 ≥ 1；階段 2（覺醒）：兩張等級總和 ≥ AWAKEN_SUM */
export const SYNERGY_AWAKEN_SUM = 6;

export interface SynergyDef {
  id: SynergyId;
  name: string;
  icon: string;
  pair: readonly [AbilityId, AbilityId];
  /** 簡短說明（階段 1） */
  stage1Desc: string;
  /** 覺醒說明（階段 2） */
  stage2Desc: string;
  /** 專屬主題色（UI 橫幅與特效用） */
  color: string;
  colorHex: number;
}

export const SYNERGIES: readonly SynergyDef[] = [
  {
    id: 'conductMilk',
    name: '導電奶海',
    icon: '⚡',
    pair: ['chain', 'puddle'],
    stage1Desc: '閃電劈到踩奶漬的殭屍時傷害 ×1.5、多跳 +2 並炸出電弧',
    stage2Desc: '電弧範圍大幅擴張、傷害 ×1.9，且潮濕殭屍額外麻痺定身',
    color: '#6ff6ff',
    colorHex: 0x6ff6ff,
  },
  {
    id: 'shatterIce',
    name: '碎冰爆裂',
    icon: '❄️',
    pair: ['ice', 'shock'],
    stage1Desc: '震波命中冰奶減速的殭屍會引爆碎冰，追加範圍冰傷',
    stage2Desc: '碎冰傷害暴增、範圍擴大，炸死敵人還能連鎖冰凍周圍',
    color: '#8cecff',
    colorHex: 0x8cecff,
  },
  {
    id: 'critArc',
    name: '暴擊引雷',
    icon: '🌩️',
    pair: ['crit', 'chain'],
    stage1Desc: '主武器打出暴擊時，從目標身上免費劈出微型連鎖閃電',
    stage2Desc: '引雷冷卻大幅縮短、彈跳數增加，暴擊全場雷光炸裂',
    color: '#ffe866',
    colorHex: 0xffe866,
  },
  {
    id: 'turboSaw',
    name: '極速電鋸',
    icon: '🌀',
    pair: ['ram', 'orbit'],
    stage1Desc: '奔跑時電漿球超頻：轉速 ×1.7、軌道外擴、傷害 +35%',
    stage2Desc: '轉速 ×2.1、傷害 +65% 並附帶強擊退，衝撞立刻重置電擊冷卻',
    color: '#ff9c3b',
    colorHex: 0xff9c3b,
  },
  {
    id: 'bloodThorns',
    name: '血怒反甲',
    icon: '🩸',
    pair: ['thorns', 'lastStand'],
    stage1Desc: '帶刺奶皮同步吃背水一戰增傷，反彈時釋放血紅反擊震盪',
    stage2Desc: '反擊震盪威力與範圍大增，且每次反擊回復 2% 最大血量',
    color: '#ff4f7a',
    colorHex: 0xff4f7a,
  },
  {
    id: 'overchargePierce',
    name: '過載穿透',
    icon: '💥',
    pair: ['multi', 'pierce'],
    stage1Desc: '子彈每穿透 1 隻傷害 +18%（光波穿過 4 隻為下次光波充能）',
    stage2Desc: '每穿透 1 隻傷害 +30% 並轉為金白高能彈（光波充能大幅加速）',
    color: '#ffd23f',
    colorHex: 0xffd23f,
  },
];

export type SynergyTier = 0 | 1 | 2;
export type SynergyStateMap = Record<SynergyId, SynergyTier>;

export function createSynergyStates(): SynergyStateMap {
  return {
    conductMilk: 0,
    shatterIce: 0,
    critArc: 0,
    turboSaw: 0,
    bloodThorns: 0,
    overchargePierce: 0,
  };
}

export function getSynergyTier(def: SynergyDef, levels: AbilityLevels): SynergyTier {
  const a = levels[def.pair[0]];
  const b = levels[def.pair[1]];
  if (a <= 0 || b <= 0) return 0;
  return a + b >= SYNERGY_AWAKEN_SUM ? 2 : 1;
}

export function recomputeSynergies(levels: AbilityLevels, out: SynergyStateMap): void {
  for (const def of SYNERGIES) {
    out[def.id] = getSynergyTier(def, levels);
  }
}

export type SynergyHintKind = 'unlock' | 'awaken' | 'boost' | 'maxed';

export interface AbilitySynergyHint {
  kind: SynergyHintKind;
  def: SynergyDef;
  partnerId: AbilityId;
  nextSum: number;
}

const HINT_PRIORITY: Record<SynergyHintKind, number> = {
  awaken: 4,
  unlock: 3,
  boost: 2,
  maxed: 1,
};

/**
 * 評估「選了某張普卡（升級 +1）」後最值得在選卡 UI 顯示的連動提示。
 * 若搭檔尚未持有則回傳 null（避免一開始所有卡都亮起來失去驚喜感）。
 */
export function getAbilitySynergyHint(abilityId: AbilityId, levels: AbilityLevels): AbilitySynergyHint | null {
  let best: AbilitySynergyHint | null = null;
  for (const def of SYNERGIES) {
    let partnerId: AbilityId | null = null;
    if (def.pair[0] === abilityId) partnerId = def.pair[1];
    else if (def.pair[1] === abilityId) partnerId = def.pair[0];
    if (!partnerId) continue;

    const partnerLv = levels[partnerId];
    if (partnerLv <= 0) continue; // 搭檔還沒拿到就不提示

    const curLv = levels[abilityId];
    const nextLv = curLv + 1;
    const curTier: SynergyTier = curLv <= 0 ? 0 : curLv + partnerLv >= SYNERGY_AWAKEN_SUM ? 2 : 1;
    const nextSum = nextLv + partnerLv;
    const nextTier: SynergyTier = nextSum >= SYNERGY_AWAKEN_SUM ? 2 : 1;

    let kind: SynergyHintKind;
    if (curTier === 0 && nextTier >= 1) kind = 'unlock';
    else if (curTier === 1 && nextTier === 2) kind = 'awaken';
    else if (curTier === 1) kind = 'boost';
    else kind = 'maxed';

    if (!best || HINT_PRIORITY[kind] > HINT_PRIORITY[best.kind]) {
      best = { kind, def, partnerId, nextSum };
    }
  }
  return best;
}

export interface SynergyMilestone {
  def: SynergyDef;
  tier: 1 | 2;
}

/** 選卡後比對前後連動狀態，找出剛新啟動或剛覺醒的連動 */
export function collectNewMilestones(before: SynergyStateMap, after: SynergyStateMap): SynergyMilestone[] {
  const out: SynergyMilestone[] = [];
  for (const def of SYNERGIES) {
    const prev = before[def.id];
    const next = after[def.id];
    if (next > prev && (next === 1 || next === 2)) {
      out.push({ def, tier: next });
    }
  }
  return out;
}
