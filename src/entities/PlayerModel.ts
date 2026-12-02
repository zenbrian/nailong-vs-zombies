import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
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
}

/**
 * 載入有骨架的奶蛙模型，並換成卡通渲染（3 渲 2）：
 * - 色階卡通材質（保留原本的顏色貼圖）
 * - 描邊：另一份共用骨架的蒙皮網格，只畫背面，頂點沿法線往外推（蒙皮之後才推，動作時描邊也跟著動）
 * 載入失敗（例如離線）回傳 null，遊戲會退回黃色方塊。
 */
export async function loadPlayerModel(): Promise<PlayerModel | null> {
  const c = CONFIG.player;
  let gltf;
  try {
    gltf = await new GLTFLoader().loadAsync(import.meta.env.BASE_URL + c.modelUrl);
  } catch (err) {
    console.warn('奶蛙模型載入失敗，改用方塊', err);
    return null;
  }

  const scene = gltf.scene;
  let skinned: THREE.SkinnedMesh | null = null;
  scene.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh && !skinned) skinned = o as THREE.SkinnedMesh;
  });
  if (!skinned) {
    console.warn('奶蛙模型沒有骨架，改用方塊');
    return null;
  }
  const mesh: THREE.SkinnedMesh = skinned;

  // 尺寸：以綁定姿勢的外框為準
  mesh.geometry.computeBoundingBox();
  const bb = mesh.geometry.boundingBox!;
  const height = bb.max.y - bb.min.y;
  const scale = c.modelHeight / height;

  // 卡通材質
  const oldMat = mesh.material as THREE.MeshStandardMaterial;
  mesh.material = new THREE.MeshToonMaterial({
    map: oldMat.map,
    gradientMap: toonGradient(),
  });
  oldMat.dispose();
  mesh.frustumCulled = false; // 動作時外框會變，避免邊緣被誤剔除

  // 描邊
  const outlineMat = new THREE.MeshBasicMaterial({ color: CONFIG.pickup.outlineColor, side: THREE.BackSide });
  const outlineModel = c.outlineWidth / scale; // 換算成模型空間的粗細
  outlineMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      // 蒙皮之後才沿法線往外推，動作時描邊也跟著動
      .replace(
        '#include <skinning_vertex>',
        `#include <skinning_vertex>\n  transformed += normalize( objectNormal ) * ${outlineModel.toFixed(5)};`,
      )
      // 再把描邊外殼沿著視線往後推一點（螢幕上的位置和大小不變，只有深度變深）：
      // 輪廓外圍沒有東西擋，描邊照樣看得到；但模型自己的凹摺（腋下、手肘）裡，
      // 正面的皮膚會把它蓋住，就不會冒出內部黑線
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>\n  mvPosition.xyz += normalize( mvPosition.xyz ) * ${c.outlineDepthPush.toFixed(3)};\n  gl_Position = projectionMatrix * mvPosition;`,
      );
  };
  const outline = new THREE.SkinnedMesh(mesh.geometry, outlineMat);
  outline.bind(mesh.skeleton, mesh.bindMatrix);
  outline.frustumCulled = false;
  mesh.parent!.add(outline);

  const bones = new Map<string, THREE.Bone>();
  for (const b of mesh.skeleton.bones) bones.set(b.name, b);
  // 骨頭名稱不能有「.」：GLTFLoader 會把它刪掉（upperArm.L → upperArmL），動畫就找不到骨頭。
  // 少了任何一根就印警告，避免手腳默默不動。
  const missing = REQUIRED_BONES.filter((nm) => !bones.has(nm));
  if (missing.length) console.warn('奶蛙模型缺少骨頭，對應部位不會動：', missing.join(', '));

  // 縮放到遊戲尺寸，腳底對齊 y=0
  const root = new THREE.Group();
  scene.position.y = -bb.min.y;
  root.add(scene);
  root.scale.setScalar(scale);
  return { root, bones };
}
