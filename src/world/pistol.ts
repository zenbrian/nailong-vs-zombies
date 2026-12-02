import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { toonGradient } from './toon';

/**
 * 卡通手槍（直接用程式建模，不需要外部模型檔）。
 *
 * 座標：原點在握把（手握住的位置），槍管朝 +Z，上方 +Y。
 * 全部零件合併成 2 個網格：本體（頂點色 + 卡通材質）和描邊（只畫背面的深色外殼），共 2 個 draw call。
 * 配色：槍身深灰鐵色，搭配 UI 的霓虹粉做點綴。
 */

const C = {
  frame: 0x34374a, // 槍身
  slide: 0x4a4e66, // 滑套（稍亮）
  dark: 0x1f2130, // 握把、槍口
  neon: 0xff4fd8, // 霓虹粉點綴
  sight: 0x3ff2e0, // 準星（青色）
};

const OUTLINE = 0.014; // 描邊厚度

interface Part {
  size: [number, number, number];
  pos: [number, number, number];
  rotX?: number;
  color: number;
}

// 零件表：尺寸 [寬, 高, 長]、位置、繞 X 傾斜
const PARTS: Part[] = [
  { size: [0.1, 0.21, 0.11], pos: [0, -0.075, -0.015], rotX: -0.28, color: C.dark }, // 握把（往後傾）
  { size: [0.09, 0.03, 0.115], pos: [0, -0.12, -0.04], rotX: -0.28, color: C.neon }, // 握把底部霓虹墊片
  { size: [0.1, 0.07, 0.3], pos: [0, 0.045, 0.085], color: C.frame }, // 槍身下半
  { size: [0.108, 0.075, 0.33], pos: [0, 0.11, 0.075], color: C.slide }, // 滑套
  { size: [0.11, 0.018, 0.25], pos: [0, 0.085, 0.09], color: C.neon }, // 滑套側面霓虹條
  { size: [0.065, 0.065, 0.06], pos: [0, 0.1, 0.26], color: C.dark }, // 槍口
  { size: [0.05, 0.018, 0.1], pos: [0, -0.025, 0.085], color: C.dark }, // 扳機護弓（下）
  { size: [0.05, 0.06, 0.018], pos: [0, 0.0, 0.13], color: C.dark }, // 扳機護弓（前）
  { size: [0.02, 0.045, 0.022], pos: [0, -0.005, 0.07], color: C.neon }, // 扳機
  { size: [0.028, 0.03, 0.02], pos: [0, 0.16, 0.225], color: C.sight }, // 準星（前）
  { size: [0.07, 0.03, 0.025], pos: [0, 0.16, -0.075], color: C.dark }, // 照門（後）
];

/** 槍口在手槍座標中的位置（子彈與槍口火光從這裡出來） */
export const MUZZLE_LOCAL = new THREE.Vector3(0, 0.1, 0.3);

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
  flash: THREE.Mesh;
}

export function createPistol(outlineColor: number): Pistol {
  const body = mergeGeometries(PARTS.map((p) => partGeometry(p, 0, true)));
  const shell = mergeGeometries(PARTS.map((p) => partGeometry(p, OUTLINE, false)));
  const group = new THREE.Group();
  group.add(
    new THREE.Mesh(body, new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: toonGradient() })),
    new THREE.Mesh(shell, new THREE.MeshBasicMaterial({ color: outlineColor, side: THREE.BackSide })),
  );

  // 槍口火光：卡通風格的星形（兩個交叉的八面體），平常隱藏
  const flash = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.09, 0),
    new THREE.MeshBasicMaterial({ color: 0xfff3a0, transparent: true, opacity: 0.95, depthWrite: false }),
  );
  flash.position.copy(MUZZLE_LOCAL).add(new THREE.Vector3(0, 0, 0.06));
  flash.scale.set(1, 1, 1.8);
  flash.visible = false;
  group.add(flash);
  return { group, flash };
}
