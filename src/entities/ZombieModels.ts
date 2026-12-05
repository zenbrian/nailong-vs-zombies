import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { CONFIG } from '../config';
import { toonGradient } from '../world/toon';
import { REQUIRED_BONES } from './PlayerModel';

/** 每個動作循環烘焙 48 格（高格數就近取樣，免去雙幀內插，頂點著色器貼圖讀取直接砍半） */
export const ZOMBIE_CLIP_FRAMES = 48;
export const ZOMBIE_WANDER_BASE = 0;
export const ZOMBIE_CHASE_BASE = ZOMBIE_CLIP_FRAMES;
/** 巨石巨屍 3 段專屬動作（重步逼近 / 舉石蓄力 / 拋石收勢） */
export const BEHEMOTH_WALK_BASE = 0;
export const BEHEMOTH_WINDUP_BASE = ZOMBIE_CLIP_FRAMES;
export const BEHEMOTH_THROW_BASE = ZOMBIE_CLIP_FRAMES * 2;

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
  behemoth: ZombieLodAsset | null;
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

  bodyMaterial.customProgramCacheKey = () => 'zombie-instanced-toon-v6';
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
        // （變慢改成 × 16：種類 4 以上的 Boss 才不會跟變慢位元撞在一起）
        // ＋ 發紅光 × 32（Boss 狂暴／悲憤）；Boss 染色：推土巨屍鏽橘、屍母毒綠、鐵棺鋼藍、瘋狗血紅
        `float zGlow = step( 31.5, vZombieFlash );\n` +
          `  float zV0 = vZombieFlash - zGlow * 32.0;\n` +
          `  float zSlow = step( 15.5, zV0 );\n` +
          `  float zV = zV0 - zSlow * 16.0;\n` +
          `  float zKind = floor( zV * 0.5 + 0.01 );\n` +
          `  float zFlash = clamp( zV - zKind * 2.0, 0.0, 1.0 );\n` +
          `  if ( zKind > 0.5 && zKind < 1.5 ) outgoingLight *= vec3( 1.45, 0.72, 0.62 );\n` +
          `  else if ( zKind > 6.5 ) outgoingLight *= vec3( 1.6, 0.5, 0.45 );\n` +
          `  else if ( zKind > 5.5 ) outgoingLight *= vec3( 0.72, 0.85, 1.3 );\n` +
          `  else if ( zKind > 4.5 ) outgoingLight *= vec3( 0.95, 1.4, 0.62 );\n` +
          `  else if ( zKind > 3.5 ) outgoingLight *= vec3( 1.5, 0.95, 0.5 );\n` +
          `  else if ( zKind > 1.5 ) outgoingLight *= vec3( 0.62, 0.7, 0.66 );\n` +
          `  outgoingLight = mix( outgoingLight, outgoingLight * vec3( 0.55, 0.85, 1.35 ) + vec3( 0.04, 0.1, 0.2 ), zSlow * 0.8 );\n` +
          `  outgoingLight = mix( outgoingLight, outgoingLight * vec3( 1.5, 0.45, 0.35 ) + vec3( 0.28, 0.02, 0.0 ), zGlow * 0.75 );\n` +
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
 * 巨石巨屍 3 段動作烘焙：
 * - clip 0（重步逼近）：穩重跨步＋外擺雙臂不撞肚子
 * - clip 1（蓄力舉石 0..1）：彎腰掘地 → 雙手高舉巨石過頭蓄力後仰
 * - clip 2（猛甩拋出 0..1）：爆發前甩拋出巨石 → 收勢回穩
 */
function poseBehemothBones(
  bones: Map<string, THREE.Bone>,
  hipsBaseY: number,
  u: number,
  clip: 0 | 1 | 2,
): void {
  const rot = (name: string, x: number, y = 0, z = 0): void => {
    bones.get(name)?.rotation.set(x, y, z);
  };
  const hips = bones.get('hips');
  const smooth = (a: number, b: number, x: number): number => {
    const k = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return k * k * (3 - 2 * k);
  };

  if (clip === 0) {
    const phase = u * Math.PI * 2;
    const sn = Math.sin(phase);
    const cs = Math.cos(phase);
    rot('thigh_L', -sn * 0.46);
    rot('thigh_R', sn * 0.46);
    rot('shin_L', Math.max(0, sn) * 0.56);
    rot('shin_R', Math.max(0, -sn) * 0.56);
    rot('foot_L', -Math.max(0, sn) * 0.24);
    rot('foot_R', -Math.max(0, -sn) * 0.24);
    rot('upperArm_L', -0.18 + sn * 0.32, 0, 0.06);
    rot('upperArm_R', -0.18 - sn * 0.32, 0, -0.06);
    rot('lowerArm_L', -0.22 - Math.max(0, -sn) * 0.18);
    rot('lowerArm_R', -0.22 - Math.max(0, sn) * 0.18);
    rot('hips', 0, sn * 0.07, cs * 0.07);
    rot('spine', 0.1 + Math.abs(cs) * 0.03, -sn * 0.12, -cs * 0.05);
    rot('head', -0.08 + cs * 0.03, sn * 0.08, -cs * 0.04);
    if (hips) hips.position.y = hipsBaseY + Math.abs(cs) * 0.028;
    return;
  }

  let armX = 0;
  let armZ = 0.08;
  let elbowX = -0.25;
  let spineX = 0.1;
  let headX = -0.05;
  let squat = 0;

  if (clip === 1) {
    // 蓄力舉石：前 35% 彎腰掘地抓起，後 65% 雙手高舉過頭後仰蓄力
    if (u < 0.35) {
      const k = smooth(0, 0.35, u);
      armX = -0.78 * k;
      armZ = 0.08 - 0.14 * k;
      elbowX = -0.25 - 0.35 * k;
      spineX = 0.1 + 0.4 * k;
      headX = -0.05 - 0.25 * k;
      squat = 0.055 * k;
    } else {
      const k = smooth(0.35, 1, u);
      const shake = Math.sin(u * 48) * 0.035 * k;
      armX = -0.78 - 1.92 * k + shake;
      armZ = -0.06 + 0.12 * k;
      elbowX = -0.6 - 0.15 * k;
      spineX = 0.5 - 0.72 * k;
      headX = -0.3 + 0.22 * k;
      squat = 0.055 * (1 - k);
    }
  } else {
    // 猛甩拋出：前 38% 爆發前甩，後 62% 收勢回站姿
    if (u < 0.38) {
      const k = smooth(0, 0.38, u);
      armX = -2.7 + 2.15 * k;
      armZ = 0.06 + 0.12 * k;
      elbowX = -0.75 + 0.55 * k;
      spineX = -0.22 + 0.6 * k;
      headX = -0.08 - 0.18 * k;
      squat = 0.035 * k;
    } else {
      const k = smooth(0.38, 1, u);
      armX = -0.55 * (1 - k);
      armZ = 0.18 - 0.1 * k;
      elbowX = -0.2 - 0.05 * k;
      spineX = 0.38 - 0.28 * k;
      headX = -0.26 + 0.21 * k;
      squat = 0.035 * (1 - k);
    }
  }

  rot('upperArm_L', armX, 0, armZ);
  rot('upperArm_R', armX, 0, -armZ);
  rot('lowerArm_L', elbowX);
  rot('lowerArm_R', elbowX);
  rot('hips', 0, 0, 0);
  rot('spine', spineX, 0, 0);
  rot('head', headX, 0, 0);
  rot('thigh_L', -squat * 5.5, 0, 0);
  rot('thigh_R', -squat * 5.5, 0, 0);
  rot('shin_L', squat * 9.5, 0, 0);
  rot('shin_R', squat * 9.5, 0, 0);
  rot('foot_L', -squat * 4, 0, 0);
  rot('foot_R', -squat * 4, 0, 0);
  if (hips) hips.position.y = hipsBaseY - squat;
}

/** 烘焙巨石巨屍 3 段 GPU 骨架矩陣貼圖（walk / windup / throw） */
function bakeBehemothBoneTexture(
  scene: THREE.Object3D,
  mesh: THREE.SkinnedMesh,
  bones: Map<string, THREE.Bone>,
  scale: number,
  yMin: number,
): THREE.DataTexture {
  const skeleton = mesh.skeleton;
  const numBones = skeleton.bones.length;
  const totalFrames = ZOMBIE_CLIP_FRAMES * 3;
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

  for (let clip = 0 as 0 | 1 | 2; clip < 3; clip = (clip + 1) as 0 | 1 | 2) {
    const rowBase = clip * ZOMBIE_CLIP_FRAMES;
    for (let f = 0; f < ZOMBIE_CLIP_FRAMES; f++) {
      // walk 為循環動畫用 f/N；windup / throw 為單次進度用 f/(N-1) 讓末幀剛好停在終點
      const u = clip === 0 ? f / ZOMBIE_CLIP_FRAMES : f / (ZOMBIE_CLIP_FRAMES - 1);
      poseBehemothBones(bones, hipsBaseY, u, clip);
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
        data[off] = toHalf(e[0]);
        data[off + 1] = toHalf(e[4]);
        data[off + 2] = toHalf(e[8]);
        data[off + 3] = toHalf(e[12]);
        data[off + 4] = toHalf(e[1]);
        data[off + 5] = toHalf(e[5]);
        data[off + 6] = toHalf(e[9]);
        data[off + 7] = toHalf(e[13]);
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

/** 載入巨石巨屍專屬模型（保留原貼圖原色、不染暗，支援冰緩與受擊閃白） */
async function loadBehemothModel(enableOutline: boolean): Promise<ZombieLodAsset | null> {
  const e = CONFIG.enemy;
  const bh = CONFIG.behemoth;
  let gltf;
  try {
    gltf = await new GLTFLoader().loadAsync(import.meta.env.BASE_URL + bh.modelUrl);
  } catch (err) {
    console.warn(`巨石巨屍模型載入失敗：${bh.modelUrl}`, err);
    return null;
  }

  const scene = gltf.scene;
  let skinned: THREE.SkinnedMesh | null = null;
  scene.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh && !skinned) skinned = o as THREE.SkinnedMesh;
  });
  if (!skinned) {
    console.warn(`巨石巨屍模型沒有骨架：${bh.modelUrl}`);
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
  if (missing.length) console.warn(`巨石巨屍模型缺少骨頭：`, missing.join(', '));

  const boneTex = bakeBehemothBoneTexture(scene, mesh, bones, scale, bb.min.y);

  const maxInst = bh.hardMax;
  const geometry = mesh.geometry.clone();
  const animAttr = new THREE.InstancedBufferAttribute(new Float32Array(maxInst * 3), 3);
  animAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aZombieAnim', animAttr);

  const oldMat = mesh.material as THREE.MeshStandardMaterial;
  const bodyMaterial = new THREE.MeshToonMaterial({
    map: oldMat.map,
    gradientMap: toonGradient(),
  });
  oldMat.dispose();

  bodyMaterial.customProgramCacheKey = () => 'behemoth-instanced-toon-v1';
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
        // 巨石巨屍保留原始貼圖配色，僅疊加冰緩（bit 8）與受擊閃白（bit 1）
        `float zSlow = step( 7.5, vZombieFlash );\n` +
          `  float zFlash = clamp( mod( vZombieFlash, 2.0 ), 0.0, 1.0 );\n` +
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
    outlineMaterial.customProgramCacheKey = () => 'behemoth-instanced-outline-v1';
    outlineMaterial.onBeforeCompile = (shader) => {
      shader.uniforms.uBoneTex = { value: boneTex };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${GPU_SKIN_PARS}`)
        .replace(
          '#include <begin_vertex>',
          `vec4 zR0, zR1, zR2;\n  computeZombieSkinRows(zR0, zR1, zR2);\n  vec4 zPos4 = vec4( position, 1.0 );\n  vec3 zNrm = normalize( vec3( dot( zR0.xyz, normal ), dot( zR1.xyz, normal ), dot( zR2.xyz, normal ) ) );\n  vec3 transformed = vec3( dot( zR0, zPos4 ), dot( zR1, zPos4 ), dot( zR2, zPos4 ) ) + zNrm * ${bh.outlineWidth.toFixed(5)};`,
        )
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>\n  mvPosition.xyz += normalize( mvPosition.xyz ) * ${bh.outlineDepthPush.toFixed(3)};\n  gl_Position = projectionMatrix * mvPosition;`,
        );
    };
  }

  return { geometry, bodyMaterial, outlineMaterial, animAttr };
}

/**
 * 載入所有殭屍款式（近處＋遠處 LOD ＋ 巨石巨屍專屬模型）並烘焙輕量 3×4 HalfFloat GPU 骨架動畫。
 * 手機端（觸控裝置）是否畫殭屍描邊由 CONFIG.enemy.mobileOutline 決定；關掉可省下近處殭屍一半頂點成本。
 */
export async function loadZombieModels(): Promise<ZombieModelSet | null> {
  const max = CONFIG.enemy.max;
  const isMobile = window.matchMedia('(pointer: coarse)').matches;
  const enableOutline = !isMobile || CONFIG.enemy.mobileOutline;
  const [loaded, behemoth] = await Promise.all([
    Promise.all(CONFIG.enemy.modelUrls.map((url) => loadOneVariant(url, max, enableOutline))),
    loadBehemothModel(enableOutline),
  ]);
  const variants = loaded.filter((v): v is ZombieVariantAsset => v !== null);
  if (variants.length === 0) {
    console.warn('全部殭屍模型載入失敗，退回綠色方塊');
    return null;
  }
  return { variants, behemoth };
}
