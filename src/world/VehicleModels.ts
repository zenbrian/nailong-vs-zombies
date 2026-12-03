import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { CONFIG } from '../config';
import { toonGradient } from './toon';

export interface VehicleTypeAsset {
  geometry: THREE.BufferGeometry;
  outlineGeometry: THREE.BufferGeometry | null;
  materials: THREE.MeshToonMaterial[];
  outlineMaterial: THREE.MeshBasicMaterial | null;
  shadowWidth: number;
  shadowLength: number;
}

export interface VehicleModelSet {
  sedan: VehicleTypeAsset;
  truck: VehicleTypeAsset;
  shadowMaterial: THREE.MeshBasicMaterial;
}

/**
 * 依頂點座標焊接計算平滑法線，專門給反轉外殼描邊用：
 * 本體保留銳利折角法線（車身板金與窗框立體感清楚），描邊用平滑法線往外推才不會在轉角裂開。
 */
function buildSmoothOutlineGeometry(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = src.clone();
  geo.deleteAttribute('uv');
  const pos = geo.getAttribute('position');
  const idx = geo.getIndex();
  const n = pos.count;

  const groupOf = new Int32Array(n);
  const groups = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(pos.getX(i) * 1e3)},${Math.round(pos.getY(i) * 1e3)},${Math.round(pos.getZ(i) * 1e3)}`;
    let g = groups.get(k);
    if (g === undefined) groups.set(k, (g = groups.size));
    groupOf[i] = g;
  }

  const acc = new Float32Array(groups.size * 3);
  const triCount = idx ? idx.count : n;
  for (let t = 0; t < triCount; t += 3) {
    const ia = idx ? idx.getX(t) : t;
    const ib = idx ? idx.getX(t + 1) : t + 1;
    const ic = idx ? idx.getX(t + 2) : t + 2;
    const ax = pos.getX(ia), ay = pos.getY(ia), az = pos.getZ(ia);
    const ux = pos.getX(ib) - ax, uy = pos.getY(ib) - ay, uz = pos.getZ(ib) - az;
    const vx = pos.getX(ic) - ax, vy = pos.getY(ic) - ay, vz = pos.getZ(ic) - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const v of [ia, ib, ic]) {
      const g = groupOf[v] * 3;
      acc[g] += nx;
      acc[g + 1] += ny;
      acc[g + 2] += nz;
    }
  }

  const normals = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const g = groupOf[i] * 3;
    const l = Math.hypot(acc[g], acc[g + 1], acc[g + 2]) || 1;
    normals[i * 3] = acc[g] / l;
    normals[i * 3 + 1] = acc[g + 1] / l;
    normals[i * 3 + 2] = acc[g + 2] / l;
  }
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return geo;
}

function makeVehicleOutlineMaterial(): THREE.MeshBasicMaterial {
  const v = CONFIG.vehicles;
  const mat = new THREE.MeshBasicMaterial({
    color: CONFIG.pickup.outlineColor,
    side: THREE.BackSide,
  });
  mat.customProgramCacheKey = () => 'vehicle-instanced-outline-v1';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <begin_vertex>',
        // MeshBasicMaterial 沒有蒙皮／環境貼圖時不會宣告 objectNormal，直接用（已平滑的）normal 屬性
        `#include <begin_vertex>\n  transformed += normalize( normal ) * ${v.outlineWidth.toFixed(4)};`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>\n  mvPosition.xyz += normalize( mvPosition.xyz ) * ${v.outlineDepthPush.toFixed(3)};\n  gl_Position = projectionMatrix * mvPosition;`,
      );
  };
  return mat;
}

/** 柔和圓角矩形車底接地陰影貼圖（不開即時陰影，靠貼片讓車輛穩穩貼在柏油路上） */
function makeGroundShadowMaterial(): THREE.MeshBasicMaterial {
  const px = 64;
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  const g = canvas.getContext('2d')!;
  const grad = g.createRadialGradient(px / 2, px / 2, px * 0.14, px / 2, px / 2, px * 0.48);
  grad.addColorStop(0, 'rgba(8, 4, 14, 0.72)');
  grad.addColorStop(0.65, 'rgba(8, 4, 14, 0.48)');
  grad.addColorStop(1, 'rgba(8, 4, 14, 0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, px, px);
  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
  });
}

async function loadVehicleType(
  modelUrl: string,
  textureUrls: readonly string[],
  length: number,
  width: number,
  enableOutline: boolean,
  anisotropy: number,
  outlineMat: THREE.MeshBasicMaterial | null,
): Promise<VehicleTypeAsset | null> {
  let gltf;
  try {
    gltf = await new GLTFLoader().loadAsync(import.meta.env.BASE_URL + modelUrl);
  } catch (err) {
    console.warn(`車輛模型載入失敗：${modelUrl}`, err);
    return null;
  }

  let found: THREE.Mesh | null = null;
  gltf.scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && !found) found = o as THREE.Mesh;
  });
  if (!found) {
    console.warn(`車輛模型找不到網格：${modelUrl}`);
    return null;
  }

  const geometry = (found as THREE.Mesh).geometry.clone();
  const texLoader = new THREE.TextureLoader();
  const materials = textureUrls.map((url) => {
    const map = texLoader.load(import.meta.env.BASE_URL + url);
    map.colorSpace = THREE.SRGBColorSpace;
    map.flipY = false; // glTF UV 原點在左上角，貼圖不能翻轉
    map.anisotropy = anisotropy;
    return new THREE.MeshToonMaterial({
      map,
      gradientMap: toonGradient(),
    });
  });

  return {
    geometry,
    outlineGeometry: enableOutline ? buildSmoothOutlineGeometry(geometry) : null,
    materials,
    outlineMaterial: enableOutline ? outlineMat : null,
    shadowLength: length * 1.18,
    shadowWidth: width * 1.24,
  };
}

/**
 * 載入廢棄車輛 3D 模型（一般小型車 5 色、貨車 3 色）與卡通描邊外殼。
 * 載入失敗回傳 null，ChunkManager 會自動退回原本的深灰障礙方塊。
 */
export async function loadVehicleModels(): Promise<VehicleModelSet | null> {
  const v = CONFIG.vehicles;
  const isMobile = window.matchMedia('(pointer: coarse)').matches;
  const enableOutline = !isMobile;
  const anisotropy = isMobile ? 1 : 4;
  const outlineMat = enableOutline ? makeVehicleOutlineMaterial() : null;

  const [sedan, truck] = await Promise.all([
    loadVehicleType(v.sedan.modelUrl, v.sedan.textureUrls, v.sedan.length, v.sedan.width, enableOutline, anisotropy, outlineMat),
    loadVehicleType(v.truck.modelUrl, v.truck.textureUrls, v.truck.length, v.truck.width, enableOutline, anisotropy, outlineMat),
  ]);
  if (!sedan || !truck) return null;
  return {
    sedan,
    truck,
    shadowMaterial: makeGroundShadowMaterial(),
  };
}
