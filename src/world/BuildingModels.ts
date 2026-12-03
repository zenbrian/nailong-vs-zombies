import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { CONFIG } from '../config';

export type BuildingKind = 'low' | 'mid' | 'tall' | 'store711' | 'storeFamilyMart';

export interface BuildingTypeAsset {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshLambertMaterial;
}

export type BuildingModelSet = Record<BuildingKind, BuildingTypeAsset>;

async function loadBuildingType(
  modelUrl: string,
  textureUrl: string,
  anisotropy: number,
  baseColor: number,
  emissiveUrl?: string,
  emissiveIntensity = 0,
): Promise<BuildingTypeAsset | null> {
  let gltf;
  try {
    gltf = await new GLTFLoader().loadAsync(import.meta.env.BASE_URL + modelUrl);
  } catch (err) {
    console.warn(`建築模型載入失敗：${modelUrl}`, err);
    return null;
  }

  let found: THREE.Mesh | null = null;
  gltf.scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && !found) found = o as THREE.Mesh;
  });
  if (!found) {
    console.warn(`建築模型找不到網格：${modelUrl}`);
    return null;
  }

  const geometry = (found as THREE.Mesh).geometry.clone();
  const texLoader = new THREE.TextureLoader();

  const map = texLoader.load(import.meta.env.BASE_URL + textureUrl);
  map.colorSpace = THREE.SRGBColorSpace;
  map.flipY = false; // glTF UV 原點在左上角
  map.anisotropy = anisotropy;

  let emissiveMap: THREE.Texture | null = null;
  if (emissiveUrl && emissiveIntensity > 0) {
    emissiveMap = texLoader.load(import.meta.env.BASE_URL + emissiveUrl);
    emissiveMap.colorSpace = THREE.SRGBColorSpace;
    emissiveMap.flipY = false;
  }

  const material = new THREE.MeshLambertMaterial({
    map,
    color: baseColor,
    emissive: emissiveMap ? new THREE.Color(0xffffff) : new THREE.Color(0x000000),
    emissiveMap,
    emissiveIntensity: emissiveMap ? emissiveIntensity : 0,
  });

  return { geometry, material };
}

/**
 * 載入 5 種高低錯落 3D 建築（每種只佔 1 個 InstancedMesh，合計僅 5 個 Draw Call）：
 * - 一般建築（low / mid / tall）：使用 256×256 貼圖 + InstancedMesh.setColorAt 暗夜冷紫背景濾鏡染色
 * - 7-11 / 全家便利商店：本體牆面／屋頂套暗夜背景濾鏡，僅招牌與落地窗透過 emissiveMap 單獨微發光
 */
export async function loadBuildingModels(): Promise<BuildingModelSet | null> {
  const b = CONFIG.buildings;
  const isMobile = window.matchMedia('(pointer: coarse)').matches;
  const anisotropy = isMobile ? 1 : 4;

  const [low, mid, tall, store711, storeFamilyMart] = await Promise.all([
    loadBuildingType(b.low.modelUrl, b.low.textureUrl, anisotropy, 0xffffff),
    loadBuildingType(b.mid.modelUrl, b.mid.textureUrl, anisotropy, 0xffffff),
    loadBuildingType(b.tall.modelUrl, b.tall.textureUrl, anisotropy, 0xffffff),
    loadBuildingType(
      b.store711.modelUrl,
      b.store711.textureUrl,
      anisotropy,
      b.storeBaseTint,
      b.store711.emissiveUrl,
      b.storeEmissiveIntensity,
    ),
    loadBuildingType(
      b.storeFamilyMart.modelUrl,
      b.storeFamilyMart.textureUrl,
      anisotropy,
      b.storeBaseTint,
      b.storeFamilyMart.emissiveUrl,
      b.storeEmissiveIntensity,
    ),
  ]);

  if (!low || !mid || !tall || !store711 || !storeFamilyMart) return null;
  return { low, mid, tall, store711, storeFamilyMart };
}
