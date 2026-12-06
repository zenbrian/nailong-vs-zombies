import { CONFIG } from '../config';

export type WeaponType = 'pistol' | 'smg' | 'shotgun' | 'fanwave';
export type RigStyle = 'naiwa' | 'naishu' | 'sigma' | 'egg';

export interface CharacterWeaponStats {
  interval: number;
  damage: number;
  speed: number;
  life: number;
  shots: number;
  /** 每次選「散射」卡多加幾發彈丸（霰彈槍一次 +2 顆更爽） */
  extraShotsPerMulti: number;
  spreadRad: number;
  randomSpread: number;
  knockbackMul: number;
  /** 有設的話：多發時總張角固定為 coneRad + conePerMulti × 散射等級，彈丸平均分布（霰彈用） */
  coneRad?: number;
  conePerMulti?: number;
  /** 散射加的彈丸重複打中同一隻的傷害比例；沒設用 CONFIG.projectile.repeatHitMul */
  repeatHitMul?: number;
  /** 扇形光波專用：基礎張角（度）、射程、擊退 */
  fanArcDeg?: number;
  fanRange?: number;
  fanKnockback?: number;
}

/**
 * 玩家角色定義（資料驅動）：
 * 每個角色皆可自訂 3D 模型、骨架動畫風格、身高、專屬主武器數值與能力倍率。
 */
export interface CharacterDef {
  id: string;
  name: string;
  tag: string;
  weapon: WeaponType;
  weaponLabel: string;
  desc: string;
  modelUrl: string | null;
  modelHeight: number;
  rigStyle: RigStyle;
  /** 描邊外殼沿視線往後推的距離（突出方下巴角色設大一點可完全消除下巴內側黑線） */
  outlineDepthPush?: number;
  /** 用永久奶糖解鎖所需數量（0 = 預設免費） */
  unlockCost: number;
  /** 尚未開放（主畫面顯示為「敬請期待」鎖定格子） */
  comingSoon?: boolean;
  /** 角色主題強調色（選中框與標籤用） */
  accent: string;
  /** 主畫面顯示用的 1~5 格能力條（移動速度所有角色統一，不顯示） */
  bars: { hp: number; en: number };
  /** 實際套用到 recomputeStats 的基礎倍率（移動速度所有角色統一，沒有倍率） */
  multipliers: {
    hp: number;
    energy: number;
    damage: number;
  };
  /** 主武器基礎數值（會再乘上角色 damage 倍率與各種升級卡） */
  weaponStats: CharacterWeaponStats;
}

export const CHARACTERS: readonly CharacterDef[] = [
  {
    id: 'naiwa',
    name: '奶蛙',
    tag: '均衡生存者',
    weapon: 'pistol',
    weaponLabel: '手槍',
    desc: '靈活好上手的標準戰力，走位與火力均衡。',
    modelUrl: CONFIG.player.modelUrl,
    modelHeight: CONFIG.player.modelHeight,
    rigStyle: 'naiwa',
    unlockCost: 0,
    accent: '#ffd23f',
    bars: { hp: 3, en: 3 },
    multipliers: { hp: 1, energy: 1, damage: 1 },
    weaponStats: {
      interval: CONFIG.milkShot.interval,
      damage: CONFIG.milkShot.damage,
      speed: CONFIG.milkShot.speed,
      life: CONFIG.milkShot.life,
      shots: 1,
      extraShotsPerMulti: 1,
      spreadRad: CONFIG.projectile.spreadRad,
      randomSpread: 0,
      knockbackMul: 1,
    },
  },
  {
    id: 'naishu',
    name: '奶鼠',
    tag: '高速連射',
    weapon: 'smg',
    weaponLabel: '衝鋒槍',
    desc: '嬌小敏捷的大耳射手，靠超快射速壓制屍潮。',
    modelUrl: 'models/naishu.glb',
    modelHeight: 1.48,
    rigStyle: 'naishu',
    unlockCost: 250,
    accent: '#ffe04d',
    bars: { hp: 2, en: 4 },
    multipliers: { hp: 0.85, energy: 1.15, damage: 1 },
    weaponStats: {
      interval: 0.105,
      damage: 4.8,
      speed: 23,
      life: 0.65, // 射程 ≈ 23 × 0.65 ≈ 15（原 1.05 ≈ 24，遠超出畫面）
      shots: 1,
      extraShotsPerMulti: 1,
      spreadRad: 0.13,
      randomSpread: 0.08,
      knockbackMul: 0.65,
    },
  },
  {
    id: 'sigma_naiwa',
    name: '西格瑪奶蛙',
    tag: '近戰重砲',
    weapon: 'shotgun',
    weaponLabel: '霰彈槍',
    desc: '肌肉爆棚的真男人，近距離五連散彈轟飛整排殭屍。',
    modelUrl: 'models/sigma_naiwa.glb',
    modelHeight: 1.92,
    rigStyle: 'sigma',
    outlineDepthPush: 0.25,
    unlockCost: 1000,
    accent: '#ff9234',
    bars: { hp: 5, en: 2 },
    multipliers: { hp: 1.35, energy: 0.9, damage: 1 },
    weaponStats: {
      interval: 0.78,
      damage: 9, // 原 7.6：貼臉 DPS 48.7 → 57.7（中距離只中 1~2 顆，用單顆傷害補）
      speed: 22,
      life: 0.56,
      shots: 5,
      extraShotsPerMulti: 3, // 原 2（5→7 只 +40%，比手槍的 +100% 吃虧）；改 3 後第一張 +60%
      spreadRad: 0.105, // 5 顆平均分在 0.42 rad 內
      // 散射時錐形只稍微變寬（總張角 0.42 rad，每級 +0.05；Lv5 約 ±19°），加的彈丸往錐內塞密
      coneRad: 0.42, // 原 0.5：收窄一點，中距離多中幾顆
      conePerMulti: 0.05,
      repeatHitMul: 0.7, // 散射加的彈丸重複打中同一隻算 70%（手槍等預設 40%）
      randomSpread: 0.04,
      knockbackMul: 2.1,
    },
  },
  {
    id: 'naidan',
    name: '奶蛋',
    tag: '範圍清場',
    weapon: 'fanwave',
    weaponLabel: '扇形光波',
    desc: '軟萌彈性蛋身，釋放穿透全場的寬幅扇形光波橫掃屍群。',
    modelUrl: 'models/naidan.glb',
    modelHeight: 1.38,
    rigStyle: 'egg',
    unlockCost: 5000,
    accent: '#7ef3ff',
    bars: { hp: 4, en: 5 },
    multipliers: { hp: 1.1, energy: 1.25, damage: 1 },
    weaponStats: {
      interval: 0.6,
      damage: 27, // 原 18：單體 DPS 30 → 45（散射不加光波傷害，用基礎值補）
      speed: 19,
      life: 0.42,
      shots: 1,
      extraShotsPerMulti: 1,
      spreadRad: 0.18,
      randomSpread: 0,
      knockbackMul: 1,
      fanArcDeg: 68,
      fanRange: 7.4,
      fanKnockback: 0.62,
    },
  },
];

export function getCharacter(id: string): CharacterDef {
  return CHARACTERS.find((c) => c.id === id) ?? CHARACTERS[0];
}
