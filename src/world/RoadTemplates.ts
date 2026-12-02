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

export type GreyRole = 'road' | 'building' | 'obstacle';

/** 區塊本地座標系的簡單長方體（純灰模視覺＋可選 AABB 碰撞） */
export interface LocalBox {
  x: number;
  z: number;
  w: number; // X 寬度
  d: number; // Z 深度
  h: number; // Y 高度
  role: GreyRole;
  solid?: boolean;
}

export interface RoadTemplate {
  id: number; // 0..5（地板印 01..06）
  code: string;
  name: string;
  floorTextureUrl: string; // public/ 底下的正常遊玩地板貼圖路徑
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

/** 四角建築灰塊（貼齊 ±8.5..±16，留 1.5m 人行道、跨區塊無縫） */
function cornerBuildings(h = BLDG_H): LocalBox[] {
  const out: LocalBox[] = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      out.push({ x: sx * 12.25, z: sz * 12.25, w: 7.5, d: 7.5, h, role: 'building', solid: true });
    }
  }
  return out;
}

/** 封閉側的整排建築灰塊（貼齊 ±16） */
function sideWall(side: 'N' | 'S' | 'E' | 'W', h = BLDG_H): LocalBox {
  if (side === 'N') return { x: 0, z: -12.25, w: 32, d: 7.5, h, role: 'building', solid: true };
  if (side === 'S') return { x: 0, z: 12.25, w: 32, d: 7.5, h, role: 'building', solid: true };
  if (side === 'E') return { x: 12.25, z: 0, w: 7.5, d: 32, h, role: 'building', solid: true };
  return { x: -12.25, z: 0, w: 7.5, d: 32, h, role: 'building', solid: true };
}

/** 6 種基本拓撲道路灰模 */
export const ROAD_TEMPLATES: readonly RoadTemplate[] = [
  // #01 直路（水平 E+W；轉 90° 即垂直 N+S）
  {
    id: 0,
    code: '01 STR',
    name: '直路',
    floorTextureUrl: 'textures/roads/floor_01_str.jpg',
    baseMask: BIT_E | BIT_W,
    boxes: [
      ...roadStrips(BIT_E | BIT_W),
      sideWall('N'),
      sideWall('S'),
      // 單一基礎路邊障礙塊（模擬廢車尺寸）
      { x: -3.5, z: -4.5, w: 4.2, d: 2.0, h: 1.5, role: 'obstacle', solid: true },
    ],
  },
  // #02 十字路口（N+E+S+W）
  {
    id: 1,
    code: '02 CRS',
    name: '十字路口',
    floorTextureUrl: 'textures/roads/floor_02_crs.jpg',
    baseMask: BIT_N | BIT_E | BIT_S | BIT_W,
    boxes: [
      ...roadStrips(BIT_N | BIT_E | BIT_S | BIT_W),
      ...cornerBuildings(),
      { x: 4.2, z: -3.5, w: 2.2, d: 4.0, h: 1.5, role: 'obstacle', solid: true },
    ],
  },
  // #03 T 字路口（E+S+W，北側封閉）
  {
    id: 2,
    code: '03 TJN',
    name: 'T 字路口',
    floorTextureUrl: 'textures/roads/floor_03_tjn.jpg',
    baseMask: BIT_E | BIT_S | BIT_W,
    boxes: [
      ...roadStrips(BIT_E | BIT_S | BIT_W),
      sideWall('N', 4.8),
      { x: -12.25, z: 12.25, w: 7.5, d: 7.5, h: BLDG_H, role: 'building', solid: true },
      { x: 12.25, z: 12.25, w: 7.5, d: 7.5, h: BLDG_H, role: 'building', solid: true },
      { x: 0, z: -4.8, w: 4.0, d: 2.0, h: 1.5, role: 'obstacle', solid: true },
    ],
  },
  // #04 L 型轉角（E+S）
  {
    id: 3,
    code: '04 CRN',
    name: 'L 型轉角',
    floorTextureUrl: 'textures/roads/floor_04_crn.jpg',
    baseMask: BIT_E | BIT_S,
    boxes: [
      ...roadStrips(BIT_E | BIT_S),
      sideWall('N'),
      { x: -12.25, z: 3.75, w: 7.5, d: 24.5, h: BLDG_H, role: 'building', solid: true },
      { x: 12.25, z: 12.25, w: 7.5, d: 7.5, h: BLDG_H, role: 'building', solid: true },
      { x: -4.2, z: -4.2, w: 2.4, d: 2.4, h: 1.5, role: 'obstacle', solid: true },
    ],
  },
  // #05 死巷（僅 S 開口）
  {
    id: 4,
    code: '05 DED',
    name: '死巷',
    floorTextureUrl: 'textures/roads/floor_05_ded.jpg',
    baseMask: BIT_S,
    boxes: [
      ...roadStrips(BIT_S),
      sideWall('N'),
      { x: -12.25, z: 3.75, w: 7.5, d: 24.5, h: BLDG_H, role: 'building', solid: true },
      { x: 12.25, z: 3.75, w: 7.5, d: 24.5, h: BLDG_H, role: 'building', solid: true },
      { x: 0, z: -4.5, w: 5.5, d: 2.0, h: 1.6, role: 'obstacle', solid: true },
    ],
  },
  // #06 街區內部／廣場（0 主幹道，四角矮建築＋兩塊障礙）
  {
    id: 5,
    code: '06 PLZ',
    name: '街區廣場',
    floorTextureUrl: 'textures/roads/floor_06_plz.jpg',
    baseMask: 0,
    boxes: [
      ...cornerBuildings(2.6),
      { x: -3.5, z: -2.5, w: 4.0, d: 2.0, h: 1.4, role: 'obstacle', solid: true },
      { x: 4.0, z: 3.5, w: 2.0, d: 4.0, h: 1.4, role: 'obstacle', solid: true },
    ],
  },
];

/** 邊緣決定性雜湊（type=0 水平邊 E/W，type=1 垂直邊 S/N） */
function edgeHash(ax: number, az: number, type: number): number {
  let h = (Math.imul(ax, 374761393) ^ Math.imul(az, 668265263) ^ Math.imul(type + 1, 2147483647)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** 區塊 (cx, cz) 與 (cx+1, cz) 之間的東西向邊是否開路 */
export function hasEastRoad(cx: number, cz: number): boolean {
  if (cz === 0 && (cx === 0 || cx === -1)) return true; // 開局 (0,0) 四邊全開
  const prob = (cz & 1) === 0 ? 0.78 : 0.36;
  return edgeHash(cx, cz, 0) / 0x100000000 < prob;
}

/** 區塊 (cx, cz) 與 (cx, cz+1) 之間的南北向邊是否開路 */
export function hasSouthRoad(cx: number, cz: number): boolean {
  if (cx === 0 && (cz === 0 || cz === -1)) return true;
  const prob = (cx & 1) === 0 ? 0.78 : 0.36;
  return edgeHash(cx, cz, 1) / 0x100000000 < prob;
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

/** 決定性算出任意區塊 (cx, cz) 的道路模板（0..5）與合法旋轉角，保證四邊 100% 不撞牆 */
export function pickChunkRoad(cx: number, cz: number, cellHash: number): ChunkRoadChoice {
  const mask =
    (hasSouthRoad(cx, cz - 1) ? BIT_N : 0) |
    (hasEastRoad(cx, cz) ? BIT_E : 0) |
    (hasSouthRoad(cx, cz) ? BIT_S : 0) |
    (hasEastRoad(cx - 1, cz) ? BIT_W : 0);

  const count =
    ((mask & BIT_N) ? 1 : 0) +
    ((mask & BIT_E) ? 1 : 0) +
    ((mask & BIT_S) ? 1 : 0) +
    ((mask & BIT_W) ? 1 : 0);

  let templateId: number;
  if (count === 4) templateId = 1; // 十字
  else if (count === 3) templateId = 2; // T 字
  else if (count === 2) templateId = mask === (BIT_E | BIT_W) || mask === (BIT_N | BIT_S) ? 0 : 3; // 直路 / L 轉角
  else if (count === 1) templateId = 4; // 死巷
  else templateId = 5; // 街區廣場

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
