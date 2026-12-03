/**
 * 6 種基本道路拓撲灰模與 Wang Tile 決定性邊緣拼接規則。
 *
 * 座標約定（區塊大小 32×32，範圍 [-16, +16]）：
 * - +X = 東(E)、-X = 西(W)、-Z = 北(N)、+Z = 南(S)
 * - 出口位元遮罩：N = 1, E = 2, S = 4, W = 8
 * - 旋轉 rot ∈ {0, 1, 2, 3} 對應 Three.js `rotation.y = rot * Math.PI / 2`（由 +Y 俯視逆時針）
 */

export const BIT_N = 1;
export const BIT_E = 2;
export const BIT_S = 4;
export const BIT_W = 8;

import { CONFIG } from '../config';
import type { BuildingKind } from './BuildingModels';

export type GreyRole = 'road' | 'building' | 'obstacle';
export type VehicleSlot = 'sedan' | 'truck' | 'any';
export type VehicleKind = 'sedan' | 'truck';
export type CardinalDir = 'N' | 'S' | 'E' | 'W';
export type BuildingTierHint = 'low' | 'any';

/** 區塊本地座標系的簡單長方體（純灰模視覺＋可選 AABB 碰撞） */
export interface LocalBox {
  x: number;
  z: number;
  w: number; // X 寬度
  d: number; // Z 深度
  h: number; // Y 高度
  role: GreyRole;
  solid?: boolean;
  /** 路邊障礙物對應的廢棄車輛尺寸種類 */
  vehicle?: VehicleSlot;
  /** 建築臨路正門朝向（模型正門 +Z 會轉向此方向） */
  front?: CardinalDir;
  /** 建築高度偏好（廣場偏矮樓） */
  bldgTier?: BuildingTierHint;
}

/** 依區塊雜湊決定性解析出的單棟建築外觀（高度階、貼圖索引、臨路朝向） */
export interface ResolvedBuilding {
  kind: BuildingKind;
  skinIdx: number;
  height: number;
}

/** 決定性把一個 building 欄位解析成具體的 3D 建築款式（含低密度 7-11 / 全家便利商店） */
export function resolveBuilding(
  box: LocalBox,
  cellHash: number,
  bldgIdx: number,
  allowConvenienceStore = true,
  forcedKind?: BuildingKind,
): ResolvedBuilding {
  const mixed = Math.imul((cellHash ^ Math.imul(bldgIdx + 17, 0x27d4eb2d)) >>> 0, 0x165667b1) >>> 0;
  const h2 = (mixed ^ (mixed >>> 15)) >>> 0;

  let kind: BuildingKind;
  if (forcedKind) {
    kind = forcedKind;
  } else {
    const roll = h2 % 1000;
    if (box.bldgTier === 'low') {
      kind = roll < 700 ? 'low' : 'mid';
    } else if (allowConvenienceStore && roll >= 970) {
      // 單棟約 1.5% 7-11、1.5% 全家（且同區塊最多只出 1 間），維持地標稀有感
      kind = roll < 985 ? 'store711' : 'storeFamilyMart';
    } else if (roll < 280) {
      kind = 'low';
    } else if (roll < 740) {
      kind = 'mid';
    } else {
      kind = 'tall';
    }
  }

  const spec = CONFIG.buildings[kind];
  const paletteLen = CONFIG.buildings.bgTintPalette.length;
  const skinIdx = (((h2 >>> 8) % paletteLen) + paletteLen) % paletteLen;
  return { kind, skinIdx, height: spec.height };
}

/** 本地正門方向（N/S/E/W）對應的 Three.js Y 軸旋轉角（模型正面為 +Z = S） */
export function frontDirToYaw(dir: CardinalDir = 'S'): number {
  if (dir === 'S') return 0;
  if (dir === 'N') return Math.PI;
  if (dir === 'E') return Math.PI / 2;
  return -Math.PI / 2;
}

/** 依區塊雜湊決定性解析出的廢棄車輛外觀與實際碰撞尺寸 */
export interface ResolvedVehicle {
  kind: VehicleKind;
  colorIdx: number;
  w: number;
  d: number;
  h: number;
  alongZ: boolean; // true = 車身沿本地 Z 軸，false = 沿本地 X 軸
  flip: boolean; // 車頭反轉 180°
}

/** 決定性把一個 obstacle 欄位解析成具體的「一般小型車（5 色）」或「貨車（3 色）」與對應碰撞箱 */
export function resolveObstacleVehicle(box: LocalBox, cellHash: number, obsIdx: number): ResolvedVehicle {
  const mixed = Math.imul((cellHash ^ Math.imul(obsIdx + 1, 0x9e3779b1)) >>> 0, 0x85ebca6b) >>> 0;
  const h2 = ((mixed ^ (mixed >>> 15)) >>> 0);

  let kind: VehicleKind;
  if (box.vehicle === 'truck') kind = 'truck';
  else if (box.vehicle === 'sedan') kind = 'sedan';
  else kind = (h2 % 100) < 35 ? 'truck' : 'sedan';

  const spec = kind === 'truck' ? CONFIG.vehicles.truck : CONFIG.vehicles.sedan;
  const alongZ = box.d > box.w;
  const colorCount = spec.textureUrls.length;
  const colorIdx = ((h2 >>> 7) % colorCount + colorCount) % colorCount;
  const flip = ((h2 >>> 19) & 1) === 1;

  return {
    kind,
    colorIdx,
    w: alongZ ? spec.width : spec.length,
    d: alongZ ? spec.length : spec.width,
    h: spec.height,
    alongZ,
    flip,
  };
}

export interface RoadTemplate {
  id: number; // 0..5（地板印 01..06）
  code: string;
  name: string;
  /** public/ 底下的正常遊玩地板貼圖變體（每種拓撲 3 套無縫貼圖） */
  floorTextureUrls: readonly string[];
  baseMask: number; // rot = 0 時的四邊出口遮罩
  boxes: LocalBox[];
}

const ROAD_W = 14; // 主幹道寬度 [-7, +7]
const ROAD_H = 0.04;
const BLDG_H = 4.2;

/** 依出口遮罩產生基本馬路灰帶（無碰撞） */
function roadStrips(mask: number): LocalBox[] {
  const out: LocalBox[] = [];
  if (mask === 0) return out;
  out.push({ x: 0, z: 0, w: ROAD_W, d: ROAD_W, h: ROAD_H, role: 'road' });
  if (mask & BIT_N) out.push({ x: 0, z: -11.5, w: ROAD_W, d: 9, h: ROAD_H, role: 'road' });
  if (mask & BIT_S) out.push({ x: 0, z: 11.5, w: ROAD_W, d: 9, h: ROAD_H, role: 'road' });
  if (mask & BIT_E) out.push({ x: 11.5, z: 0, w: 9, d: ROAD_W, h: ROAD_H, role: 'road' });
  if (mask & BIT_W) out.push({ x: -11.5, z: 0, w: 9, d: ROAD_W, h: ROAD_H, role: 'road' });
  return out;
}

/** 四角獨立建築地塊（貼齊 ±8.5..±16，留 1.5m 人行道、跨區塊無縫） */
function cornerBuildings(h = BLDG_H, bldgTier: BuildingTierHint = 'any'): LocalBox[] {
  return [
    { x: -12.25, z: -12.25, w: 7.5, d: 7.5, h, role: 'building', solid: true, front: 'S', bldgTier },
    { x: 12.25, z: -12.25, w: 7.5, d: 7.5, h, role: 'building', solid: true, front: 'S', bldgTier },
    { x: -12.25, z: 12.25, w: 7.5, d: 7.5, h, role: 'building', solid: true, front: 'E', bldgTier },
    { x: 12.25, z: 12.25, w: 7.5, d: 7.5, h, role: 'building', solid: true, front: 'W', bldgTier },
  ];
}

/** 封閉側拆成 4 棟獨立街屋（7.5 + 8.5 + 8.5 + 7.5 = 32，貼齊 ±16、每棟各有高低與外觀） */
function sideWallLots(side: 'N' | 'S', h = BLDG_H): LocalBox[] {
  const z = side === 'N' ? -12.25 : 12.25;
  const front: CardinalDir = side === 'N' ? 'S' : 'N';
  return [
    { x: -12.25, z, w: 7.5, d: 7.5, h, role: 'building', solid: true, front },
    { x: -4.25, z, w: 8.5, d: 7.5, h, role: 'building', solid: true, front },
    { x: 4.25, z, w: 8.5, d: 7.5, h, role: 'building', solid: true, front },
    { x: 12.25, z, w: 7.5, d: 7.5, h, role: 'building', solid: true, front },
  ];
}

/** 東西側 24.5m 建築帶拆成 3 棟獨立街屋（8.5 + 8.5 + 7.5 = 24.5，貼齊 z: -8.5..+16） */
function sideWingLots(side: 'W' | 'E', h = BLDG_H): LocalBox[] {
  const x = side === 'W' ? -12.25 : 12.25;
  const front: CardinalDir = side === 'W' ? 'E' : 'W';
  return [
    { x, z: -4.25, w: 7.5, d: 8.5, h, role: 'building', solid: true, front },
    { x, z: 4.25, w: 7.5, d: 8.5, h, role: 'building', solid: true, front },
    { x, z: 12.25, w: 7.5, d: 7.5, h, role: 'building', solid: true, front },
  ];
}

/** 6 種基本拓撲道路（每種含 3 套無縫地板貼圖 + 分棟高低建築 + 路邊廢車） */
export const ROAD_TEMPLATES: readonly RoadTemplate[] = [
  // #01 直路（水平 E+W；轉 90° 即垂直 N+S）
  {
    id: 0,
    code: '01 STR',
    name: '直路',
    floorTextureUrls: [
      'textures/roads/floor_01_str.jpg',
      'textures/roads/floor_01_str_v2.jpg',
      'textures/roads/floor_01_str_v3.jpg',
    ],
    baseMask: BIT_E | BIT_W,
    boxes: [
      ...roadStrips(BIT_E | BIT_W),
      ...sideWallLots('N'),
      ...sideWallLots('S'),
      { x: -3.0, z: -4.8, w: 4.1, d: 2.0, h: 1.5, role: 'obstacle', solid: true, vehicle: 'any' },
    ],
  },
  // #02 十字路口（N+E+S+W）
  {
    id: 1,
    code: '02 CRS',
    name: '十字路口',
    floorTextureUrls: [
      'textures/roads/floor_02_crs.jpg',
      'textures/roads/floor_02_crs_v2.jpg',
      'textures/roads/floor_02_crs_v3.jpg',
    ],
    baseMask: BIT_N | BIT_E | BIT_S | BIT_W,
    boxes: [
      ...roadStrips(BIT_N | BIT_E | BIT_S | BIT_W),
      ...cornerBuildings(),
      { x: 4.5, z: -3.2, w: 2.0, d: 4.1, h: 1.5, role: 'obstacle', solid: true, vehicle: 'sedan' },
      { x: -4.8, z: 3.4, w: 2.24, d: 5.5, h: 2.48, role: 'obstacle', solid: true, vehicle: 'any' },
    ],
  },
  // #03 T 字路口（E+S+W，北側封閉）
  {
    id: 2,
    code: '03 TJN',
    name: 'T 字路口',
    floorTextureUrls: [
      'textures/roads/floor_03_tjn.jpg',
      'textures/roads/floor_03_tjn_v2.jpg',
      'textures/roads/floor_03_tjn_v3.jpg',
    ],
    baseMask: BIT_E | BIT_S | BIT_W,
    boxes: [
      ...roadStrips(BIT_E | BIT_S | BIT_W),
      ...sideWallLots('N', 4.6),
      { x: -12.25, z: 12.25, w: 7.5, d: 7.5, h: BLDG_H, role: 'building', solid: true, front: 'E' },
      { x: 12.25, z: 12.25, w: 7.5, d: 7.5, h: BLDG_H, role: 'building', solid: true, front: 'W' },
      { x: 0, z: -4.8, w: 5.5, d: 2.24, h: 2.48, role: 'obstacle', solid: true, vehicle: 'any' },
    ],
  },
  // #04 L 型轉角（E+S）
  {
    id: 3,
    code: '04 CRN',
    name: 'L 型轉角',
    floorTextureUrls: [
      'textures/roads/floor_04_crn.jpg',
      'textures/roads/floor_04_crn_v2.jpg',
      'textures/roads/floor_04_crn_v3.jpg',
    ],
    baseMask: BIT_E | BIT_S,
    boxes: [
      ...roadStrips(BIT_E | BIT_S),
      ...sideWallLots('N'),
      ...sideWingLots('W'),
      { x: 12.25, z: 12.25, w: 7.5, d: 7.5, h: BLDG_H, role: 'building', solid: true, front: 'W' },
      { x: -3.6, z: -4.8, w: 4.1, d: 2.0, h: 1.5, role: 'obstacle', solid: true, vehicle: 'sedan' },
    ],
  },
  // #05 死巷（僅 S 開口）
  {
    id: 4,
    code: '05 DED',
    name: '死巷',
    floorTextureUrls: [
      'textures/roads/floor_05_ded.jpg',
      'textures/roads/floor_05_ded_v2.jpg',
      'textures/roads/floor_05_ded_v3.jpg',
    ],
    baseMask: BIT_S,
    boxes: [
      ...roadStrips(BIT_S),
      ...sideWallLots('N'),
      ...sideWingLots('W'),
      ...sideWingLots('E'),
      { x: 0, z: -4.5, w: 5.5, d: 2.24, h: 2.48, role: 'obstacle', solid: true, vehicle: 'truck' },
    ],
  },
  // #06 街區廣場（floor_06_plz*.jpg 檔案保留於 public/textures/roads/，但因 0 出口無法進入，目前不參與地圖生成）
];

/** 邊緣決定性雜湊（type=0 水平邊 E/W，type=1 垂直邊 S/N，type=2 孤島救援方向） */
function edgeHash(ax: number, az: number, type: number, seed = 0): number {
  let h =
    (Math.imul(ax, 374761393) ^
      Math.imul(az, 668265263) ^
      Math.imul(type + 1, 2147483647) ^
      Math.imul(seed, 0x9e3779b1)) >>>
    0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** 原始東西向邊開路判定（未含孤島救援） */
function rawEastRoad(cx: number, cz: number, seed: number): boolean {
  if (cz === 0 && (cx === 0 || cx === -1)) return true; // 開局 (0,0) 四邊全開
  const prob = (cz & 1) === 0 ? 0.78 : 0.36;
  return edgeHash(cx, cz, 0, seed) / 0x100000000 < prob;
}

/** 原始南北向邊開路判定（未含孤島救援） */
function rawSouthRoad(cx: number, cz: number, seed: number): boolean {
  if (cx === 0 && (cz === 0 || cz === -1)) return true;
  const prob = (cx & 1) === 0 ? 0.78 : 0.36;
  return edgeHash(cx, cz, 1, seed) / 0x100000000 < prob;
}

/** 區塊 (cx, cz) 在原始邊緣下是否四邊全閉（會產生無法進入的 #06） */
function isRawIsolated(cx: number, cz: number, seed: number): boolean {
  return (
    !rawSouthRoad(cx, cz - 1, seed) &&
    !rawEastRoad(cx, cz, seed) &&
    !rawSouthRoad(cx, cz, seed) &&
    !rawEastRoad(cx - 1, cz, seed)
  );
}

/** 奇數列孤立區塊的救援方向：必接往相鄰偶數列（北或南），與偶數列固定往東救援構成無環圖，杜絕孤島 */
function rescueOddRowDir(cx: number, cz: number, seed: number): number {
  return (edgeHash(cx, cz, 2, seed) & 1) === 0 ? BIT_N : BIT_S;
}

/** 區塊 (cx, cz) 與 (cx+1, cz) 之間的東西向邊是否開路（保證任一區塊至少有 1 條出口且相鄰 100% 一致） */
export function hasEastRoad(cx: number, cz: number, seed = 0): boolean {
  if (rawEastRoad(cx, cz, seed)) return true;
  // 偶數列若四邊全閉，固定往東打通一條出口
  return (cz & 1) === 0 && isRawIsolated(cx, cz, seed);
}

/** 區塊 (cx, cz) 與 (cx, cz+1) 之間的南北向邊是否開路（保證任一區塊至少有 1 條出口且相鄰 100% 一致） */
export function hasSouthRoad(cx: number, cz: number, seed = 0): boolean {
  if (rawSouthRoad(cx, cz, seed)) return true;
  // 奇數列若四邊全閉，往北或往南打通至相鄰偶數列主幹道
  if ((cz & 1) !== 0 && isRawIsolated(cx, cz, seed) && rescueOddRowDir(cx, cz, seed) === BIT_S) return true;
  if (((cz + 1) & 1) !== 0 && isRawIsolated(cx, cz + 1, seed) && rescueOddRowDir(cx, cz + 1, seed) === BIT_N) return true;
  return false;
}

/** 對應 Three.js rotation.y = +90° 的出口遮罩旋轉（N→W, E→N, S→E, W→S） */
function rotateMaskOnce(m: number): number {
  return ((m & BIT_N) ? BIT_W : 0) | ((m & BIT_E) ? BIT_N : 0) | ((m & BIT_S) ? BIT_E : 0) | ((m & BIT_W) ? BIT_S : 0);
}

function validRotations(baseMask: number, targetMask: number): number[] {
  const rots: number[] = [];
  let m = baseMask;
  for (let r = 0; r < 4; r++) {
    if (m === targetMask) rots.push(r);
    m = rotateMaskOnce(m);
  }
  return rots;
}

export interface ChunkRoadChoice {
  templateId: number;
  rotation: number; // 0..3
  mask: number;
}

/** 決定性算出任意區塊 (cx, cz) 的道路模板（0..4，不含 #06）與合法旋轉角，保證四邊 100% 不撞牆 */
export function pickChunkRoad(cx: number, cz: number, cellHash: number, seed = 0): ChunkRoadChoice {
  const mask =
    (hasSouthRoad(cx, cz - 1, seed) ? BIT_N : 0) |
    (hasEastRoad(cx, cz, seed) ? BIT_E : 0) |
    (hasSouthRoad(cx, cz, seed) ? BIT_S : 0) |
    (hasEastRoad(cx - 1, cz, seed) ? BIT_W : 0);

  const count =
    ((mask & BIT_N) ? 1 : 0) +
    ((mask & BIT_E) ? 1 : 0) +
    ((mask & BIT_S) ? 1 : 0) +
    ((mask & BIT_W) ? 1 : 0);

  let templateId: number;
  if (count === 4) templateId = 1; // 十字
  else if (count === 3) templateId = 2; // T 字
  else if (count === 2) templateId = mask === (BIT_E | BIT_W) || mask === (BIT_N | BIT_S) ? 0 : 3; // 直路 / L 轉角
  else templateId = 4; // 死巷（count 恆 ≥ 1，絕不產生 #06）

  const rots = validRotations(ROAD_TEMPLATES[templateId].baseMask, mask);
  const rotation = rots[((cellHash >>> 8) % rots.length + rots.length) % rots.length];
  return { templateId, rotation, mask };
}

/** 將區塊本地點 (lx, lz) 依 Three.js rotation.y = rot * π/2 轉到區塊相對世界座標 */
export function rotateLocalXZ(lx: number, lz: number, rot: number): [number, number] {
  const r = rot & 3;
  if (r === 0) return [lx, lz];
  if (r === 1) return [lz, -lx];
  if (r === 2) return [-lx, -lz];
  return [-lz, lx];
}
