import { CONFIG } from '../config';

/**
 * 玩家角色定義（資料驅動）：
 * 日後新角色（豆奶、奶蛋、奶鼠等）綁完骨架後，只需把對應欄位的 comingSoon 改為 false
 * 並填入 modelUrl 與數值倍率，主畫面選擇、奶糖解鎖與開局套用皆會自動生效。
 */
export interface CharacterDef {
  id: string;
  name: string;
  tag: string;
  weaponLabel: string;
  desc: string;
  modelUrl: string | null;
  /** 用永久奶糖解鎖所需數量（0 = 預設免費） */
  unlockCost: number;
  /** 尚未開放（主畫面顯示為「敬請期待」鎖定格子） */
  comingSoon?: boolean;
  /** 角色主題強調色（選中框與標籤用） */
  accent: string;
  /** 主畫面顯示用的 1~5 格能力條（spd 目前先不顯示，之後有速度不同的角色再加回 TitleScreen） */
  bars: { hp: number; spd: number; en: number };
  /** 實際套用到 recomputeStats 的基礎倍率 */
  multipliers: {
    hp: number;
    speed: number;
    energy: number;
    damage: number;
  };
}

export const CHARACTERS: readonly CharacterDef[] = [
  {
    id: 'naiwa',
    name: '奶蛙',
    tag: '均衡生存者',
    weaponLabel: '手槍（奶泡彈）',
    desc: '靈活好上手的標準戰力，走位與火力均衡。',
    modelUrl: CONFIG.player.modelUrl,
    unlockCost: 0,
    accent: '#ffd23f',
    bars: { hp: 3, spd: 3, en: 3 },
    multipliers: { hp: 1, speed: 1, energy: 1, damage: 1 },
  },
  {
    id: 'coming_1',
    name: '神秘夥伴 I',
    tag: '敬請期待',
    weaponLabel: '未公開',
    desc: '新角色準備中，敬請期待！',
    modelUrl: null,
    unlockCost: 0,
    comingSoon: true,
    accent: '#7c6f96',
    bars: { hp: 0, spd: 0, en: 0 },
    multipliers: { hp: 1, speed: 1, energy: 1, damage: 1 },
  },
  {
    id: 'coming_2',
    name: '神秘夥伴 II',
    tag: '敬請期待',
    weaponLabel: '未公開',
    desc: '新角色準備中，敬請期待！',
    modelUrl: null,
    unlockCost: 0,
    comingSoon: true,
    accent: '#7c6f96',
    bars: { hp: 0, spd: 0, en: 0 },
    multipliers: { hp: 1, speed: 1, energy: 1, damage: 1 },
  },
  {
    id: 'coming_3',
    name: '神秘夥伴 III',
    tag: '敬請期待',
    weaponLabel: '未公開',
    desc: '新角色準備中，敬請期待！',
    modelUrl: null,
    unlockCost: 0,
    comingSoon: true,
    accent: '#7c6f96',
    bars: { hp: 0, spd: 0, en: 0 },
    multipliers: { hp: 1, speed: 1, energy: 1, damage: 1 },
  },
];

export function getCharacter(id: string): CharacterDef {
  return CHARACTERS.find((c) => c.id === id) ?? CHARACTERS[0];
}
