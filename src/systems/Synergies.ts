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
    stage1Desc: '閃電劈到奶漬目標引爆電弧',
    stage2Desc: '電弧大幅擴大並麻痺定身',
    color: '#6ff6ff',
    colorHex: 0x6ff6ff,
  },
  {
    id: 'shatterIce',
    name: '碎冰爆裂',
    icon: '❄️',
    pair: ['ice', 'shock'],
    stage1Desc: '震波引爆冰凍目標炸出碎冰',
    stage2Desc: '碎冰威力暴增並連鎖冰凍',
    color: '#8cecff',
    colorHex: 0x8cecff,
  },
  {
    id: 'critArc',
    name: '暴擊引雷',
    icon: '🌩️',
    pair: ['crit', 'chain'],
    stage1Desc: '暴擊時從目標劈出連鎖閃電',
    stage2Desc: '引雷頻率飆升、電弧狂跳',
    color: '#ffe866',
    colorHex: 0xffe866,
  },
  {
    id: 'turboSaw',
    name: '極速電鋸',
    icon: '🌀',
    pair: ['ram', 'orbit'],
    stage1Desc: '奔跑時電漿球加速外擴增傷',
    stage2Desc: '電漿球超頻強擊退、衝撞連電',
    color: '#ff9c3b',
    colorHex: 0xff9c3b,
  },
  {
    id: 'bloodThorns',
    name: '血怒反甲',
    icon: '🩸',
    pair: ['thorns', 'lastStand'],
    stage1Desc: '反彈吃殘血增傷並炸出震盪',
    stage2Desc: '反擊震盪強化、觸發即回血',
    color: '#ff4f7a',
    colorHex: 0xff4f7a,
  },
  {
    id: 'overchargePierce',
    name: '過載穿透',
    icon: '💥',
    pair: ['multi', 'pierce'],
    stage1Desc: '穿透越多隻傷害越痛',
    stage2Desc: '金白高能貫穿、穿透威力暴增',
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
