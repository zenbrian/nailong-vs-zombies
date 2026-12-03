import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { CONFIG } from '../config';
import { toonGradient } from '../world/toon';
import { REQUIRED_BONES } from './PlayerModel';

/** 每個動作循環烘焙 48 格（高格數就近取樣，免去雙幀內插，頂點著色器貼圖讀取直接砍半） */
export const ZOMBIE_CLIP_FRAMES = 48;
export const ZOMBIE_WANDER_BASE = 0;
export const ZOMBIE_CHASE_BASE = ZOMBIE_CLIP_FRAMES;

export interface ZombieLodAsset {
  geometry: THREE.BufferGeometry;
  bodyMaterial: THREE.MeshToonMaterial;
  outlineMaterial: THREE.MeshBasicMaterial | null;
  animAttr: THREE.InstancedBufferAttribute;
}

export interface ZombieVariantAsset {
  near: ZombieLodAsset;
  far: ZombieLodAsset | null;
}

export interface ZombieModelSet {
  variants: ZombieVariantAsset[];
}

/**
 * 把殭屍骨架擺成指定動作與相位（0..2π），用來把真實 13 根骨架動畫烘焙進 GPU 矩陣貼圖。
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
    rot('thigh_L', -sn * 0.72);
    rot('thigh_R', sn * 0.72);
    rot('shin_L', Math.max(0, sn) * 0.9);
    rot('shin_R', Math.max(0, -sn) * 0.9);
    rot('foot_L', -Math.max(0, sn) * 0.35);
    rot('foot_R', -Math.max(0, -sn) * 0.35);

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
 * 將已綁骨的 SkinnedMesh 烘焙成 (numBones * 3) × (2 * CLIP_FRAMES) 的 RGBA16F（HalfFloat）骨架貼圖。
 * 每根骨頭只存仿射矩陣前 3 列（轉置存法），搭配 2-bone 單幀取樣，每頂點僅需 6 次 16-bit texelFetch（省逾 10 倍頻寬）。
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
  const width = numBones * 3;
  const data = new Uint16Array(width * totalFrames * 4);
  const toHalf = THREE.DataUtils.toHalfFloat;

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
        const e = m.elements;
        const off = (row * width + b * 3) * 4;
        // Row 0
        data[off] = toHalf(e[0]);
        data[off + 1] = toHalf(e[4]);
        data[off + 2] = toHalf(e[8]);
        data[off + 3] = toHalf(e[12]);
        // Row 1
        data[off + 4] = toHalf(e[1]);
        data[off + 5] = toHalf(e[5]);
        data[off + 6] = toHalf(e[9]);
        data[off + 7] = toHalf(e[13]);
        // Row 2
        data[off + 8] = toHalf(e[2]);
        data[off + 9] = toHalf(e[6]);
        data[off + 10] = toHalf(e[10]);
        data[off + 11] = toHalf(e[14]);
      }
    }
  }

  for (const b of skeleton.bones) b.rotation.set(0, 0, 0);
  if (hips) hips.position.y = hipsBaseY;
  scene.updateMatrixWorld(true);

  const tex = new THREE.DataTexture(data, width, totalFrames, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** 輕量 2-bone × 3×4 HalfFloat 單幀 GPU 蒙皮函式（每頂點僅 6 次 texelFetch） */
const GPU_SKIN_PARS = /* glsl */ `
attribute vec4 skinIndex;
attribute vec4 skinWeight;
attribute vec3 aZombieAnim;
uniform highp sampler2D uBoneTex;

void computeZombieSkinRows(out vec4 r0, out vec4 r1, out vec4 r2) {
  int row = int(aZombieAnim.x + 0.5) + (int(floor(fract(aZombieAnim.y) * ${ZOMBIE_CLIP_FRAMES.toFixed(1)})) % ${ZOMBIE_CLIP_FRAMES});
  int c0 = int(skinIndex.x + 0.5) * 3;
  int c1 = int(skinIndex.y + 0.5) * 3;
  float wSum = skinWeight.x + skinWeight.y;
  float w0 = wSum > 1e-5 ? (skinWeight.x / wSum) : 1.0;
  float w1 = 1.0 - w0;

  r0 = texelFetch(uBoneTex, ivec2(c0,     row), 0) * w0 + texelFetch(uBoneTex, ivec2(c1,     row), 0) * w1;
  r1 = texelFetch(uBoneTex, ivec2(c0 + 1, row), 0) * w0 + texelFetch(uBoneTex, ivec2(c1 + 1, row), 0) * w1;
  r2 = texelFetch(uBoneTex, ivec2(c0 + 2, row), 0) * w0 + texelFetch(uBoneTex, ivec2(c1 + 2, row), 0) * w1;
}
`;

async function loadLod(
  url: string,
  maxInstances: number,
  enableOutline: boolean,
  sharedMap?: THREE.Texture | null,
): Promise<{ asset: ZombieLodAsset; map: THREE.Texture | null } | null> {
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
  mesh.geometry.computeBoundingBox();
  const bb = mesh.geometry.boundingBox!;
  const height = bb.max.y - bb.min.y;
  const scale = e.modelHeight / height;

  const bones = new Map<string, THREE.Bone>();
  for (const b of mesh.skeleton.bones) bones.set(b.name, b);
  const missing = REQUIRED_BONES.filter((nm) => !bones.has(nm));
  if (missing.length) console.warn(`殭屍模型 ${url} 缺少骨頭：`, missing.join(', '));

  const boneTex = bakeBoneTexture(scene, mesh, bones, scale, bb.min.y);

  const geometry = mesh.geometry.clone();
  const animAttr = new THREE.InstancedBufferAttribute(new Float32Array(maxInstances * 3), 3);
  animAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aZombieAnim', animAttr);

  const oldMat = mesh.material as THREE.MeshStandardMaterial;
  const map = sharedMap ?? oldMat.map;
  if (sharedMap && oldMat.map && oldMat.map !== sharedMap) oldMat.map.dispose();
  const bodyMaterial = new THREE.MeshToonMaterial({
    map,
    gradientMap: toonGradient(),
  });
  oldMat.dispose();

  bodyMaterial.customProgramCacheKey = () => 'zombie-instanced-toon-v4';
  bodyMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uBoneTex = { value: boneTex };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${GPU_SKIN_PARS}\nvarying float vZombieFlash;`)
      .replace(
        '#include <beginnormal_vertex>',
        `vec4 zR0, zR1, zR2;\n  computeZombieSkinRows(zR0, zR1, zR2);\n  vec3 objectNormal = normalize( vec3( dot( zR0.xyz, normal ), dot( zR1.xyz, normal ), dot( zR2.xyz, normal ) ) );\n  vZombieFlash = aZombieAnim.z;`,
      )
      .replace(
        '#include <begin_vertex>',
        `vec4 zPos4 = vec4( position, 1.0 );\n  vec3 transformed = vec3( dot( zR0, zPos4 ), dot( zR1, zPos4 ), dot( zR2, zPos4 ) );`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vZombieFlash;`)
      .replace(
        '#include <opaque_fragment>',
        // vZombieFlash = 種類 × 2 + 閃白：快速型偏紅、坦克偏暗沉，再疊上受擊閃白
        // ＋ 變慢 × 8（冰奶、奶漬）：偏冰藍
        `float zSlow = step( 7.5, vZombieFlash );\n` +
          `  float zV = vZombieFlash - zSlow * 8.0;\n` +
          `  float zKind = floor( zV * 0.5 + 0.01 );\n` +
          `  float zFlash = clamp( zV - zKind * 2.0, 0.0, 1.0 );\n` +
          `  if ( zKind > 0.5 && zKind < 1.5 ) outgoingLight *= vec3( 1.45, 0.72, 0.62 );\n` +
          `  else if ( zKind > 1.5 ) outgoingLight *= vec3( 0.62, 0.7, 0.66 );\n` +
          `  outgoingLight = mix( outgoingLight, outgoingLight * vec3( 0.55, 0.85, 1.35 ) + vec3( 0.04, 0.1, 0.2 ), zSlow * 0.8 );\n` +
          `  outgoingLight = mix( outgoingLight, vec3( 1.0 ), zFlash );\n  #include <opaque_fragment>`,
      );
  };

  let outlineMaterial: THREE.MeshBasicMaterial | null = null;
  if (enableOutline) {
    outlineMaterial = new THREE.MeshBasicMaterial({
      color: CONFIG.pickup.outlineColor,
      side: THREE.BackSide,
    });
    outlineMaterial.customProgramCacheKey = () => 'zombie-instanced-outline-v2';
    outlineMaterial.onBeforeCompile = (shader) => {
      shader.uniforms.uBoneTex = { value: boneTex };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${GPU_SKIN_PARS}`)
        .replace(
          '#include <begin_vertex>',
          `vec4 zR0, zR1, zR2;\n  computeZombieSkinRows(zR0, zR1, zR2);\n  vec4 zPos4 = vec4( position, 1.0 );\n  vec3 zNrm = normalize( vec3( dot( zR0.xyz, normal ), dot( zR1.xyz, normal ), dot( zR2.xyz, normal ) ) );\n  vec3 transformed = vec3( dot( zR0, zPos4 ), dot( zR1, zPos4 ), dot( zR2, zPos4 ) ) + zNrm * ${e.outlineWidth.toFixed(5)};`,
        )
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>\n  mvPosition.xyz += normalize( mvPosition.xyz ) * ${e.outlineDepthPush.toFixed(3)};\n  gl_Position = projectionMatrix * mvPosition;`,
        );
    };
  }

  return { asset: { geometry, bodyMaterial, outlineMaterial, animAttr }, map };
}

async function loadOneVariant(url: string, maxInstances: number, enableOutline: boolean): Promise<ZombieVariantAsset | null> {
  const nearRes = await loadLod(url, maxInstances, enableOutline);
  if (!nearRes) return null;
  // 遠處 LOD 模型（例如 models/zombie_1.glb → models/zombie_1_far.glb），共用 near 的顏色貼圖省顯存
  const farUrl = url.replace(/\.glb$/i, '_far.glb');
  const farRes = await loadLod(farUrl, maxInstances, false, nearRes.map);
  return { near: nearRes.asset, far: farRes?.asset ?? null };
}

/**
 * 載入所有殭屍款式（近處＋遠處 LOD）並烘焙輕量 3×4 HalfFloat GPU 骨架動畫。
 * 手機端（觸控裝置）是否畫殭屍描邊由 CONFIG.enemy.mobileOutline 決定；關掉可省下近處殭屍一半頂點成本。
 */
export async function loadZombieModels(): Promise<ZombieModelSet | null> {
  const max = CONFIG.enemy.max;
  const isMobile = window.matchMedia('(pointer: coarse)').matches;
  const enableOutline = !isMobile || CONFIG.enemy.mobileOutline;
  const loaded = await Promise.all(CONFIG.enemy.modelUrls.map((url) => loadOneVariant(url, max, enableOutline)));
  const variants = loaded.filter((v): v is ZombieVariantAsset => v !== null);
  if (variants.length === 0) {
    console.warn('全部殭屍模型載入失敗，退回綠色方塊');
    return null;
  }
  return { variants };
}
