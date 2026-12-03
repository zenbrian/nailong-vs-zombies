import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { toonGradient } from './toon';

/**
 * 卡通 3D 武器（程式建模，不需外部模型檔）：
 * - pistol：奶蛙的手槍
 * - smg：奶鼠的衝鋒槍（加長散熱槍管、彎曲彈匣、緊湊槍托、青綠準星）
 * - shotgun：西格瑪奶蛙的泵動霰彈槍（雙層長槍管、木紋護木與厚重槍托、金橘準星）
 *
 * 座標：原點在右手握把位置，槍管朝 +Z，上方 +Y。
 * 每把武器合併成 2 個網格（本體卡通材質＋背面描邊外殼），共 2 個 draw call。
 */

export type GunKind = 'pistol' | 'smg' | 'shotgun';

const C = {
  frame: 0x34374a,
  slide: 0x4a4e66,
  trim: 0x5d6178,
  dark: 0x1f2130,
  sight: 0x4cd964,
  cyanSight: 0x45f0ff,
  wood: 0x8d5228,
  woodDark: 0x643718,
  goldSight: 0xffa62b,
};

const OUTLINE = 0.014;

interface Part {
  size: [number, number, number];
  pos: [number, number, number];
  rotX?: number;
  color: number;
}

const PISTOL_PARTS: Part[] = [
  { size: [0.1, 0.21, 0.11], pos: [0, -0.075, -0.015], rotX: -0.28, color: C.dark },
  { size: [0.09, 0.03, 0.115], pos: [0, -0.12, -0.04], rotX: -0.28, color: C.frame },
  { size: [0.1, 0.07, 0.3], pos: [0, 0.045, 0.085], color: C.frame },
  { size: [0.108, 0.075, 0.33], pos: [0, 0.11, 0.075], color: C.slide },
  { size: [0.11, 0.018, 0.25], pos: [0, 0.085, 0.09], color: C.trim },
  { size: [0.065, 0.065, 0.06], pos: [0, 0.1, 0.26], color: C.dark },
  { size: [0.05, 0.018, 0.1], pos: [0, -0.025, 0.085], color: C.dark },
  { size: [0.05, 0.06, 0.018], pos: [0, 0.0, 0.13], color: C.dark },
  { size: [0.02, 0.045, 0.022], pos: [0, -0.005, 0.07], color: C.dark },
  { size: [0.028, 0.03, 0.02], pos: [0, 0.16, 0.225], color: C.sight },
  { size: [0.07, 0.03, 0.025], pos: [0, 0.16, -0.075], color: C.dark },
];

const SMG_PARTS: Part[] = [
  // 握把
  { size: [0.09, 0.2, 0.1], pos: [0, -0.075, -0.01], rotX: -0.25, color: C.dark },
  // 緊湊槍托（往後伸）
  { size: [0.075, 0.055, 0.2], pos: [0, 0.08, -0.17], color: C.frame },
  { size: [0.08, 0.16, 0.045], pos: [0, 0.025, -0.27], color: C.dark },
  // 機匣主體
  { size: [0.105, 0.125, 0.42], pos: [0, 0.09, 0.11], color: C.frame },
  { size: [0.112, 0.045, 0.38], pos: [0, 0.14, 0.1], color: C.slide },
  { size: [0.116, 0.02, 0.3], pos: [0, 0.1, 0.14], color: C.trim },
  // 加長彈匣（前傾）
  { size: [0.065, 0.24, 0.085], pos: [0, -0.09, 0.21], rotX: 0.18, color: C.dark },
  { size: [0.07, 0.035, 0.09], pos: [0, -0.205, 0.23], rotX: 0.18, color: C.trim },
  // 前護木＋圓粗消音槍管
  { size: [0.085, 0.085, 0.18], pos: [0, 0.095, 0.39], color: C.dark },
  { size: [0.062, 0.062, 0.14], pos: [0, 0.1, 0.51], color: C.slide },
  // 準星與照門
  { size: [0.03, 0.045, 0.025], pos: [0, 0.185, 0.3], color: C.cyanSight },
  { size: [0.065, 0.035, 0.03], pos: [0, 0.18, -0.05], color: C.dark },
];

const SHOTGUN_PARTS: Part[] = [
  // 戰術木質手槍握把＋緊湊緩衝托底（經典終結者／戰術泵動霰彈槍比例，徹底避免槍托插入胸肌或手臂）
  { size: [0.1, 0.18, 0.115], pos: [0, -0.055, -0.03], rotX: -0.36, color: C.wood },
  { size: [0.106, 0.05, 0.12], pos: [0, -0.135, -0.06], rotX: -0.36, color: C.woodDark },
  { size: [0.115, 0.135, 0.06], pos: [0, 0.045, -0.095], color: C.woodDark },
  // 寬厚金屬機匣
  { size: [0.125, 0.145, 0.32], pos: [0, 0.085, 0.1], color: C.frame },
  { size: [0.13, 0.045, 0.3], pos: [0, 0.15, 0.1], color: C.slide },
  // 粗主槍管（上）＋管狀彈倉（下）
  { size: [0.082, 0.082, 0.52], pos: [0, 0.135, 0.46], color: C.dark },
  { size: [0.072, 0.072, 0.44], pos: [0, 0.055, 0.42], color: C.frame },
  // 木紋泵動護木（包覆下管，左手由下往上穩穩托握）
  { size: [0.124, 0.1, 0.24], pos: [0, 0.04, 0.33], color: C.wood },
  { size: [0.128, 0.022, 0.22], pos: [0, 0.04, 0.33], color: C.woodDark },
  // 槍口箍環＋金橘準星
  { size: [0.096, 0.16, 0.04], pos: [0, 0.1, 0.63], color: C.trim },
  { size: [0.034, 0.04, 0.03], pos: [0, 0.195, 0.69], color: C.goldSight },
];

/** 槍口在手槍座標中的位置（向下相容既有的 MUZZLE_LOCAL 匯出） */
export const MUZZLE_LOCAL = new THREE.Vector3(0, 0.1, 0.3);

const WEAPON_DEFS: Record<GunKind, { parts: Part[]; muzzle: THREE.Vector3 }> = {
  pistol: { parts: PISTOL_PARTS, muzzle: MUZZLE_LOCAL.clone() },
  smg: { parts: SMG_PARTS, muzzle: new THREE.Vector3(0, 0.1, 0.59) },
  shotgun: { parts: SHOTGUN_PARTS, muzzle: new THREE.Vector3(0, 0.135, 0.73) },
};

function partGeometry(p: Part, grow: number, withColor: boolean): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(p.size[0] + grow * 2, p.size[1] + grow * 2, p.size[2] + grow * 2);
  if (p.rotX) g.rotateX(p.rotX);
  g.translate(p.pos[0], p.pos[1], p.pos[2]);
  if (withColor) {
    const col = new THREE.Color(p.color);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) arr.set([col.r, col.g, col.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  } else {
    g.deleteAttribute('uv');
    g.deleteAttribute('normal');
  }
  return g;
}

export interface Pistol {
  group: THREE.Group;
  muzzleLocal: THREE.Vector3;
  kind: GunKind;
}

export function createGun(kind: GunKind, outlineColor: number): Pistol {
  const def = WEAPON_DEFS[kind];
  const body = mergeGeometries(def.parts.map((p) => partGeometry(p, 0, true)));
  const shell = mergeGeometries(def.parts.map((p) => partGeometry(p, OUTLINE, false)));
  const group = new THREE.Group();
  group.add(
    new THREE.Mesh(body, new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: toonGradient() })),
    new THREE.Mesh(shell, new THREE.MeshBasicMaterial({ color: outlineColor, side: THREE.BackSide })),
  );
  return { group, muzzleLocal: def.muzzle.clone(), kind };
}

export function createPistol(outlineColor: number): Pistol {
  return createGun('pistol', outlineColor);
}
