import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { CONFIG } from '../config';
import { toonGradient } from '../world/toon';

/** 動畫會用到的骨頭（名稱要和 tools/rig-naiwa.mjs 產生的一致） */
export const REQUIRED_BONES = [
  'hips', 'spine', 'head',
  'upperArm_L', 'lowerArm_L', 'upperArm_R', 'lowerArm_R',
  'thigh_L', 'shin_L', 'foot_L', 'thigh_R', 'shin_R', 'foot_R',
];

/** 載入後的奶蛙模型：已經縮放到遊戲尺寸、腳底在 y=0、臉朝 +Z */
export interface PlayerModel {
  root: THREE.Group;
  bones: Map<string, THREE.Bone>;
  /** 切換未解鎖角色用的黑色剪影模式（隱藏貼圖與細節、僅留剪影與微亮輪廓） */
  setSilhouette(on: boolean): void;
  /** 多人模式的玩家顏色描邊；null = 原本的深色描邊 */
  setOutlineColor(hex: number | null): void;
}

/**
 * 載入有骨架的奶蛙模型，並換成卡通渲染（3 渲 2）：
 * - 色階卡通材質（保留原本的顏色貼圖）
 * - 描邊：另一份共用骨架的蒙皮網格，只畫背面，頂點沿法線往外推（蒙皮之後才推，動作時描邊也跟著動）
 * 載入失敗（例如離線）回傳 null，遊戲會退回黃色方塊。
 */
export async function loadPlayerModel(
  modelUrl: string = CONFIG.player.modelUrl,
  modelHeight: number = CONFIG.player.modelHeight,
  outlineDepthPush: number = CONFIG.player.outlineDepthPush,
): Promise<PlayerModel | null> {
  const c = CONFIG.player;
  let gltf;
  try {
    gltf = await new GLTFLoader().loadAsync(import.meta.env.BASE_URL + modelUrl);
  } catch (err) {
    console.warn(`角色模型載入失敗 (${modelUrl})，改用方塊`, err);
    return null;
  }

  const scene = gltf.scene;
  let skinned: THREE.SkinnedMesh | null = null;
  scene.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh && !skinned) skinned = o as THREE.SkinnedMesh;
  });
  if (!skinned) {
    console.warn('角色模型沒有骨架，改用方塊');
    return null;
  }
  const mesh: THREE.SkinnedMesh = skinned;

  // 尺寸：以綁定姿勢的外框為準
  mesh.geometry.computeBoundingBox();
  const bb = mesh.geometry.boundingBox!;
  const height = bb.max.y - bb.min.y;
  const scale = modelHeight / height;

  // 卡通材質（若模型附帶法線貼圖也保留，讓西格瑪奶蛙等高細節肌肉與下巴輪廓在卡通光影下依然立體）
  const oldMat = mesh.material as THREE.MeshStandardMaterial;
  const toonMat = new THREE.MeshToonMaterial({
    map: oldMat.map,
    normalMap: oldMat.normalMap,
    normalScale: oldMat.normalMap ? new THREE.Vector2(0.6, 0.6) : undefined,
    gradientMap: toonGradient(),
  });
  const silhouetteMat = new THREE.MeshBasicMaterial({ color: 0x07030e });
  mesh.material = toonMat;
  oldMat.dispose();
  mesh.frustumCulled = false; // 動作時外框會變，避免邊緣被誤剔除

  // 描邊
  const outlineMat = new THREE.MeshBasicMaterial({ color: CONFIG.pickup.outlineColor, side: THREE.BackSide });
  const outlineModel = c.outlineWidth / scale; // 換算成模型空間的粗細
  const outlineKey = `player-outline-${outlineModel.toFixed(5)}-${outlineDepthPush.toFixed(3)}`;
  outlineMat.customProgramCacheKey = () => outlineKey;
  outlineMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      // 蒙皮之後才沿法線往外推，動作時描邊也跟著動
      .replace(
        '#include <skinning_vertex>',
        `#include <skinning_vertex>\n  transformed += normalize( objectNormal ) * ${outlineModel.toFixed(5)};`,
      )
      // 再把描邊外殼沿著視線往後推一點（螢幕上的位置和大小不變，只有深度變深）：
      // 輪廓外圍沒有東西擋，描邊照樣看得到；但模型自己的凹摺（下巴、腋下、手肘）裡，
      // 正面的皮膚會把它蓋住，就不會冒出內部黑線
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>\n  mvPosition.xyz += normalize( mvPosition.xyz ) * ${outlineDepthPush.toFixed(3)};\n  gl_Position = projectionMatrix * mvPosition;`,
      );
  };
  const outline = new THREE.SkinnedMesh(mesh.geometry, outlineMat);
  outline.bind(mesh.skeleton, mesh.bindMatrix);
  outline.frustumCulled = false;
  mesh.parent!.add(outline);

  const bones = new Map<string, THREE.Bone>();
  for (const b of mesh.skeleton.bones) bones.set(b.name, b);
  // 骨頭名稱不能有「.」：GLTFLoader 會把它刪掉（upperArm.L → upperArmL），動畫就找不到骨頭。
  // 蛋形角色只需要 hips / spine / head；人形角色則檢查完整 13 根骨頭。
  const isEggRig = bones.size <= 4 && bones.has('hips') && bones.has('spine') && bones.has('head');
  if (!isEggRig) {
    const missing = REQUIRED_BONES.filter((nm) => !bones.has(nm));
    if (missing.length) console.warn(`角色模型 (${modelUrl}) 缺少骨頭，對應部位不會動：`, missing.join(', '));
  }

  let teamOutline: number | null = null;
  const setSilhouette = (on: boolean): void => {
    mesh.material = on ? silhouetteMat : toonMat;
    outlineMat.color.setHex(on ? 0x7b54ba : (teamOutline ?? CONFIG.pickup.outlineColor));
  };
  const setOutlineColor = (hex: number | null): void => {
    teamOutline = hex;
    outlineMat.color.setHex(hex ?? CONFIG.pickup.outlineColor);
  };

  // 縮放到遊戲尺寸，腳底對齊 y=0
  const root = new THREE.Group();
  scene.position.y = -bb.min.y;
  root.add(scene);
  root.scale.setScalar(scale);
  return { root, bones, setSilhouette, setOutlineColor };
}

/** 描邊材質（只畫背面的那一份）：複製後要自己接回 shader 修改，three 的 clone 不會帶 */
function isOutlineMat(m: THREE.Material): m is THREE.MeshBasicMaterial {
  return m instanceof THREE.MeshBasicMaterial && m.side === THREE.BackSide;
}

/**
 * 複製一份角色模型給隊友（同一個角色可以好幾個人選）：骨架、描邊材質都是自己的，
 * 才能各自做動作、各自換描邊顏色。本體貼圖材質共用。
 */
export function clonePlayerModel(src: PlayerModel): PlayerModel {
  const root = cloneSkinned(src.root) as THREE.Group;
  const bones = new Map<string, THREE.Bone>();
  let outlineMat: THREE.MeshBasicMaterial | null = null;
  root.traverse((o) => {
    if ((o as THREE.Bone).isBone) bones.set(o.name, o as THREE.Bone);
    const mesh = o as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    const m = mesh.material as THREE.Material;
    if (isOutlineMat(m)) {
      const mat = m.clone();
      mat.onBeforeCompile = m.onBeforeCompile;
      mat.customProgramCacheKey = m.customProgramCacheKey;
      mesh.material = mat;
      outlineMat = mat;
    }
  });
  const setOutlineColor = (hex: number | null): void => {
    (outlineMat as THREE.MeshBasicMaterial | null)?.color.setHex(hex ?? CONFIG.pickup.outlineColor);
  };
  return { root, bones, setSilhouette: () => {}, setOutlineColor };
}

/**
 * 複製一隻奶蛙給粉色夥伴（金卡「奶粉！」）：不用重新下載，骨架是自己的（動作獨立）。
 * 本體材質換成「色相旋轉」版：黃色轉成粉色，亮面、暗面、描邊都保留。
 * 只把貼圖乘上粉色的話，黃 × 粉會變成髒髒的橘紅，所以改在 shader 裡轉色相。
 */
export function clonePinkPlayerModel(src: PlayerModel): PlayerModel {
  const root = cloneSkinned(src.root) as THREE.Group;
  const c = CONFIG.specialUpgrades.buddy;
  const hue = ((c.hueShiftDeg * Math.PI) / 180).toFixed(4);
  const sat = c.saturation.toFixed(3);
  const bright = c.brightness.toFixed(3);
  const bones = new Map<string, THREE.Bone>();
  root.traverse((o) => {
    if ((o as THREE.Bone).isBone) bones.set(o.name, o as THREE.Bone);
    const mesh = o as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh || !(mesh.material instanceof THREE.MeshToonMaterial)) return; // 描邊共用原本的材質
    const mat = mesh.material.clone();
    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
vec3 pinkHue(vec3 c) {
  const mat3 toYIQ = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312);
  const mat3 toRGB = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703);
  vec3 yiq = toYIQ * c;
  float h = atan(yiq.z, yiq.y) + ${hue};
  float ch = length(yiq.yz) * ${sat};
  return max(toRGB * vec3(yiq.x * ${bright}, ch * cos(h), ch * sin(h)), 0.0);
}`,
        )
        .replace('#include <map_fragment>', '#include <map_fragment>\n  diffuseColor.rgb = pinkHue(diffuseColor.rgb);');
    };
    mat.customProgramCacheKey = () => 'pink-naiwa';
    mesh.material = mat;
  });
  return { root, bones, setSilhouette: () => {}, setOutlineColor: () => {} };
}
