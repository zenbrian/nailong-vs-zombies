import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { CONFIG } from '../config';
import { toonGradient } from '../world/toon';
import { REQUIRED_BONES } from './PlayerModel';

/** 每個動作循環烘焙的影格數（0..CLIP_FRAMES-1 為閒晃，CLIP_FRAMES..2*CLIP_FRAMES-1 為追擊） */
export const ZOMBIE_CLIP_FRAMES = 32;
export const ZOMBIE_WANDER_BASE = 0;
export const ZOMBIE_CHASE_BASE = ZOMBIE_CLIP_FRAMES;

/** 一個細節層級（LOD）的模型：近處版本有描邊，遠處版本沒有 */
export interface ZombieLodAsset {
  geometry: THREE.BufferGeometry;
  bodyMaterial: THREE.MeshToonMaterial;
  outlineMaterial: THREE.MeshBasicMaterial | null;
  animAttr: THREE.InstancedBufferAttribute;
}

/** 一款殭屍：近處版本（約 1500 三角形＋描邊）與遠處版本（約 500 三角形、無描邊；缺檔時為 null） */
export interface ZombieVariantAsset {
  near: ZombieLodAsset;
  far: ZombieLodAsset | null;
}

/** 模型正規化：縮放到遊戲身高、腳底對齊 y=0（遠處版本沿用近處版本的值，切換時才不會忽大忽小） */
interface ZombieNorm {
  scale: number;
  yMin: number;
}

export interface ZombieModelSet {
  variants: ZombieVariantAsset[];
}

/**
 * 把殭屍骨架擺成指定動作與相位（0..2π），用來把真實 13 根骨架動畫烘焙進 GPU 矩陣貼圖。
 * - chase = false：慢速搖晃遊蕩，手臂半舉垂擺、微駝背、歪頭
 * - chase = true：追擊前撲，大步邁進、雙臂朝前伸抓、身體前傾搖擺
 */
function poseZombieBones(
  bones: Map<string, THREE.Bone>,
  hipsBaseY: number,
  phaseRad: number,
  chase: boolean,
): void {
  const sn = Math.sin(phaseRad);
  const cs = Math.cos(phaseRad);
  const rot = (name: string, x: number, y = 0, z = 0): void => {
    bones.get(name)?.rotation.set(x, y, z);
  };

  if (chase) {
    // 追擊：雙手朝前伸出抓人、大步跨出、身體明顯前傾與左右搖晃
    rot('thigh_L', -sn * 0.72);
    rot('thigh_R', sn * 0.72);
    rot('shin_L', Math.max(0, sn) * 0.9);
    rot('shin_R', Math.max(0, -sn) * 0.9);
    rot('foot_L', -Math.max(0, sn) * 0.35);
    rot('foot_R', -Math.max(0, -sn) * 0.35);

    // 手臂往前舉（-X 朝 +Z 抬起）並微向內收（避免 A-pose 太外八）
    rot('upperArm_L', -1.08 + sn * 0.22, 0, -0.34);
    rot('upperArm_R', -1.02 - sn * 0.22, 0, 0.34);
    rot('lowerArm_L', -0.28 + sn * 0.14);
    rot('lowerArm_R', -0.34 - sn * 0.14);

    rot('hips', 0, sn * 0.1, cs * 0.08);
    rot('spine', 0.24 + Math.abs(cs) * 0.05, -sn * 0.16, -cs * 0.06);
    rot('head', -0.16 + cs * 0.06, sn * 0.1, 0.1 - cs * 0.08);
    const hips = bones.get('hips');
    if (hips) hips.position.y = hipsBaseY + Math.abs(cs) * 0.065;
  } else {
    // 閒晃：緩慢拖步、手臂垂在前方微微擺動、招牌歪頭
    rot('thigh_L', -sn * 0.38);
    rot('thigh_R', sn * 0.38);
    rot('shin_L', Math.max(0, sn) * 0.48);
    rot('shin_R', Math.max(0, -sn) * 0.48);
    rot('foot_L', -Math.max(0, sn) * 0.2);
    rot('foot_R', -Math.max(0, -sn) * 0.2);

    rot('upperArm_L', -0.45 + sn * 0.16, 0, -0.38);
    rot('upperArm_R', -0.38 - sn * 0.16, 0, 0.38);
    rot('lowerArm_L', -0.35 + sn * 0.08);
    rot('lowerArm_R', -0.3 - sn * 0.08);

    rot('hips', 0, sn * 0.05, cs * 0.05);
    rot('spine', 0.14, -sn * 0.08, cs * 0.05);
    rot('head', -0.08 + cs * 0.04, sn * 0.06, 0.14 + sn * 0.06);
    const hips = bones.get('hips');
    if (hips) hips.position.y = hipsBaseY + Math.abs(cs) * 0.025;
  }
}

/**
 * 將一個已綁骨的 SkinnedMesh 烘焙成 (numBones * 4) × (2 * CLIP_FRAMES) 的 RGBA32F 骨架矩陣貼圖。
 * 矩陣已預先左乘縮放與腳底歸零矩陣，所以頂點著色器蒙皮後的座標直接就是「世界身高、腳底 y=0」。
 */
function bakeBoneTexture(
  scene: THREE.Object3D,
  mesh: THREE.SkinnedMesh,
  bones: Map<string, THREE.Bone>,
  scale: number,
  yMin: number,
): THREE.DataTexture {
  const skeleton = mesh.skeleton;
  const numBones = skeleton.bones.length;
  const totalFrames = ZOMBIE_CLIP_FRAMES * 2;
  const width = numBones * 4;
  const data = new Float32Array(width * totalFrames * 4);

  // normMat = T(0, -yMin * scale, 0) * S(scale, scale, scale)
  const normMat = new THREE.Matrix4().compose(
    new THREE.Vector3(0, -yMin * scale, 0),
    new THREE.Quaternion(),
    new THREE.Vector3(scale, scale, scale),
  );
  const m = new THREE.Matrix4();
  const bindInv = mesh.bindMatrixInverse;
  const bindMat = mesh.bindMatrix;

  const hips = bones.get('hips');
  const hipsBaseY = hips ? hips.position.y : 0;

  for (let clip = 0; clip < 2; clip++) {
    const chase = clip === 1;
    const rowBase = clip * ZOMBIE_CLIP_FRAMES;
    for (let f = 0; f < ZOMBIE_CLIP_FRAMES; f++) {
      const phaseRad = (f / ZOMBIE_CLIP_FRAMES) * Math.PI * 2;
      poseZombieBones(bones, hipsBaseY, phaseRad, chase);
      scene.updateMatrixWorld(true);

      const row = rowBase + f;
      for (let b = 0; b < numBones; b++) {
        m.copy(normMat)
          .multiply(bindInv)
          .multiply(skeleton.bones[b].matrixWorld)
          .multiply(skeleton.boneInverses[b])
          .multiply(bindMat);
        data.set(m.elements, (row * numBones + b) * 16);
      }
    }
  }

  // 還原綁定姿勢
  for (const b of skeleton.bones) b.rotation.set(0, 0, 0);
  if (hips) hips.position.y = hipsBaseY;
  scene.updateMatrixWorld(true);

  const tex = new THREE.DataTexture(data, width, totalFrames, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** 共用的 GPU 骨架取樣 GLSL 函式（以 texelFetch 讀 RGBA32F 矩陣並在相鄰兩格之間線性內插） */
const GPU_SKIN_PARS = /* glsl */ `
attribute vec4 skinIndex;
attribute vec4 skinWeight;
attribute vec3 aZombieAnim;
uniform highp sampler2D uBoneTex;

mat4 fetchZombieBone(int boneIdx, int row) {
  int col = boneIdx * 4;
  return mat4(
    texelFetch(uBoneTex, ivec2(col,     row), 0),
    texelFetch(uBoneTex, ivec2(col + 1, row), 0),
    texelFetch(uBoneTex, ivec2(col + 2, row), 0),
    texelFetch(uBoneTex, ivec2(col + 3, row), 0)
  );
}

mat4 computeZombieSkinMatrix() {
  float f = fract(aZombieAnim.y) * ${ZOMBIE_CLIP_FRAMES.toFixed(1)};
  int base = int(aZombieAnim.x + 0.5);
  int idx0 = int(floor(f));
  int f0 = base + (idx0 % ${ZOMBIE_CLIP_FRAMES});
  int f1 = base + ((idx0 + 1) % ${ZOMBIE_CLIP_FRAMES});
  float frac = fract(f);

  int b0 = int(skinIndex.x + 0.5);
  int b1 = int(skinIndex.y + 0.5);
  int b2 = int(skinIndex.z + 0.5);
  int b3 = int(skinIndex.w + 0.5);

  mat4 m0 =
    fetchZombieBone(b0, f0) * skinWeight.x +
    fetchZombieBone(b1, f0) * skinWeight.y +
    fetchZombieBone(b2, f0) * skinWeight.z +
    fetchZombieBone(b3, f0) * skinWeight.w;
#ifdef ZOMBIE_FRAME_LERP
  // 相鄰兩格內插：動作更滑順，但每個頂點要多讀一倍的骨架資料
  mat4 m1 =
    fetchZombieBone(b0, f1) * skinWeight.x +
    fetchZombieBone(b1, f1) * skinWeight.y +
    fetchZombieBone(b2, f1) * skinWeight.z +
    fetchZombieBone(b3, f1) * skinWeight.w;
  return m0 * (1.0 - frac) + m1 * frac;
#else
  // 不內插：一個循環 32 格，肉眼幾乎看不出跳格，骨架讀取量減半（效能優先）
  return m0;
#endif
}
`;

async function loadOneVariant(url: string, maxInstances: number): Promise<ZombieVariantAsset | null> {
  const near = await loadLod(url, maxInstances, true, null);
  if (!near) return null;
  // 遠處版本：檔名加 _far（由 tools/rig-zombie.mjs 產生）；沒有的話遠處也用近處模型，只是不畫描邊
  const farUrl = url.replace(/\.glb$/, '_far.glb');
  const far = await loadLod(farUrl, maxInstances, false, near.norm);
  return { near: near.asset, far: far ? far.asset : null };
}

async function loadLod(
  url: string,
  maxInstances: number,
  withOutline: boolean,
  norm: ZombieNorm | null,
): Promise<{ asset: ZombieLodAsset; norm: ZombieNorm } | null> {
  const e = CONFIG.enemy;
  let gltf;
  try {
    gltf = await new GLTFLoader().loadAsync(import.meta.env.BASE_URL + url);
  } catch (err) {
    console.warn(`殭屍模型載入失敗：${url}`, err);
    return null;
  }

  const scene = gltf.scene;
  let skinned: THREE.SkinnedMesh | null = null;
  scene.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh && !skinned) skinned = o as THREE.SkinnedMesh;
  });
  if (!skinned) {
    console.warn(`殭屍模型沒有骨架：${url}`);
    return null;
  }
  const mesh: THREE.SkinnedMesh = skinned;
  let n: ZombieNorm;
  if (norm) {
    n = norm;
  } else {
    mesh.geometry.computeBoundingBox();
    const bb = mesh.geometry.boundingBox!;
    n = { scale: e.modelHeight / (bb.max.y - bb.min.y), yMin: bb.min.y };
  }

  const bones = new Map<string, THREE.Bone>();
  for (const b of mesh.skeleton.bones) bones.set(b.name, b);
  const missing = REQUIRED_BONES.filter((nm) => !bones.has(nm));
  if (missing.length) console.warn(`殭屍模型 ${url} 缺少骨頭：`, missing.join(', '));

  const boneTex = bakeBoneTexture(scene, mesh, bones, n.scale, n.yMin);

  // 複製一份獨立幾何體並掛上每隻殭屍的動畫屬性 (clipBase, phase01, flash)
  const geometry = mesh.geometry.clone();
  const animAttr = new THREE.InstancedBufferAttribute(new Float32Array(maxInstances * 3), 3);
  animAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aZombieAnim', animAttr);

  // 卡通本體材質
  const oldMat = mesh.material as THREE.MeshStandardMaterial;
  const bodyMaterial = new THREE.MeshToonMaterial({
    map: oldMat.map,
    gradientMap: toonGradient(),
  });
  oldMat.dispose();

  bodyMaterial.customProgramCacheKey = () => 'zombie-instanced-toon';
  if (e.animFrameLerp) bodyMaterial.defines = { ZOMBIE_FRAME_LERP: '' };
  bodyMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uBoneTex = { value: boneTex };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${GPU_SKIN_PARS}\nvarying float vZombieFlash;`)
      .replace(
        '#include <beginnormal_vertex>',
        `mat4 zSkinMat = computeZombieSkinMatrix();\n  vec3 objectNormal = normalize( ( zSkinMat * vec4( normal, 0.0 ) ).xyz );\n  vZombieFlash = aZombieAnim.z;`,
      )
      .replace('#include <begin_vertex>', `vec3 transformed = ( zSkinMat * vec4( position, 1.0 ) ).xyz;`);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vZombieFlash;`)
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight = mix( outgoingLight, vec3( 1.0 ), vZombieFlash );\n  #include <opaque_fragment>`,
      );
  };

  const asset: ZombieLodAsset = { geometry, bodyMaterial, outlineMaterial: null, animAttr };
  if (!withOutline) return { asset, norm: n };

  // 反轉外殼卡通描邊材質（沿蒙皮後的法線往外推，並做視線深度微推避免關節內摺露出黑線）
  const outlineMaterial = new THREE.MeshBasicMaterial({
    color: CONFIG.pickup.outlineColor,
    side: THREE.BackSide,
  });
  asset.outlineMaterial = outlineMaterial;
  outlineMaterial.customProgramCacheKey = () => 'zombie-instanced-outline';
  if (e.animFrameLerp) outlineMaterial.defines = { ZOMBIE_FRAME_LERP: '' };
  outlineMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uBoneTex = { value: boneTex };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${GPU_SKIN_PARS}`)
      .replace(
        '#include <begin_vertex>',
        `mat4 zSkinMat = computeZombieSkinMatrix();\n  vec3 zSkinnedNormal = normalize( ( zSkinMat * vec4( normal, 0.0 ) ).xyz );\n  vec3 transformed = ( zSkinMat * vec4( position, 1.0 ) ).xyz + zSkinnedNormal * ${e.outlineWidth.toFixed(5)};`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>\n  mvPosition.xyz += normalize( mvPosition.xyz ) * ${e.outlineDepthPush.toFixed(3)};\n  gl_Position = projectionMatrix * mvPosition;`,
      );
  };

  return { asset, norm: n };
}

/**
 * 載入所有殭屍款式模型並烘焙 GPU 骨架動畫。
 * 若全部載入失敗則回傳 null，EnemySystem 會自動退回綠色方塊。
 */
export async function loadZombieModels(): Promise<ZombieModelSet | null> {
  const max = CONFIG.enemy.max;
  const loaded = await Promise.all(CONFIG.enemy.modelUrls.map((url) => loadOneVariant(url, max)));
  const variants = loaded.filter((v): v is ZombieVariantAsset => v !== null);
  if (variants.length === 0) {
    console.warn('全部殭屍模型載入失敗，退回綠色方塊');
    return null;
  }
  return { variants };
}
