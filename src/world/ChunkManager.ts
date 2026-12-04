import * as THREE from 'three';
import { CONFIG } from '../config';
import type { BuildingKind, BuildingModelSet } from './BuildingModels';
import {
  frontDirToYaw,
  pickChunkRoad,
  resolveBuilding,
  resolveObstacleVehicle,
  ROAD_TEMPLATES,
  rotateLocalXZ,
  type GreyRole,
  type RoadTemplate,
} from './RoadTemplates';
import type { VehicleModelSet } from './VehicleModels';

const BUILDING_KINDS: readonly BuildingKind[] = ['low', 'mid', 'tall', 'storeWarm', 'storeCool'];

/** 世界空間 AABB 障礙物（90 度旋轉後仍嚴格軸對齊） */
export interface WorldBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** 一個區塊資料（純資料物件；畫面由全域 InstancedMesh 統一合批） */
interface Chunk {
  cx: number;
  cz: number;
  hash: number;
  templateId: number;
  floorVariant: number; // 0..2，對應同一種道路拓撲的 3 套地板貼圖
  rotation: number; // 0~3，代表 0/90/180/270 度
  solids: WorldBox[];
}

export type ChunkActivatedListener = (cx: number, cz: number, templateId: number) => void;

/** 決定性雜湊：同一個 seed 與區塊座標永遠得到同一個值 */
export function chunkHash(cx: number, cz: number, seed = 0): number {
  let h = (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663) ^ Math.imul(seed, 0x9e3779b1)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

function randomWorldSeed(): number {
  return (Math.random() * 0x100000000) >>> 0;
}

const key = (cx: number, cz: number): string => `${cx},${cz}`;

/**
 * 無限地圖（6 種道路＋Wang Tile 拼接＋全域 InstancedMesh 合批＋基礎障礙碰撞）：
 * - 正常遊玩：6 張 1024×1024 暗夜街景地板貼圖＋暗色實心建築／障礙塊（全場 ≤ 8 draw call）
 * - ?debug 模式：半透明純灰模＋地板編號（可按 M 鍵即時切換）
 */
export class ChunkManager {
  private readonly active = new Map<string, Chunk>();
  private readonly pool: Chunk[] = [];
  private readonly debugFloorMaterials: THREE.MeshLambertMaterial[] = [];
  private readonly texturedFloorMaterials: THREE.MeshLambertMaterial[][] = [];
  private readonly debugMats: Record<GreyRole, THREE.MeshLambertMaterial>;
  private readonly normalMats: Record<GreyRole, THREE.MeshLambertMaterial>;

  // 全域 InstancedMesh：地板 6×3 個（未使用的 count=0 不佔 draw call）+ 灰模備案 + 3D 建築群 + 廢棄車輛
  private readonly floorBatches: THREE.InstancedMesh[][] = [];
  private readonly roadBatch: THREE.InstancedMesh;
  private readonly buildingBatch: THREE.InstancedMesh;
  private readonly obstacleBatch: THREE.InstancedMesh;
  private readonly buildings: BuildingModelSet | null;
  private readonly buildingModelBatches: Record<BuildingKind, THREE.InstancedMesh> | null = null;
  private readonly buildingTints: THREE.Color[];
  private readonly vehicles: VehicleModelSet | null;
  private readonly sedanBatches: THREE.InstancedMesh[] = [];
  private readonly truckBatches: THREE.InstancedMesh[] = [];
  private readonly sedanOutlineBatch: THREE.InstancedMesh | null = null;
  private readonly truckOutlineBatch: THREE.InstancedMesh | null = null;
  private readonly vehicleShadowBatch: THREE.InstancedMesh | null = null;
  private readonly dummy = new THREE.Object3D();

  private readonly listeners: ChunkActivatedListener[] = [];
  private debugVisual: boolean;
  private renderAllChunks = false; // 正常遊玩只繪製 3×3 範圍內的建築與廢車；?debug 按 Z 拉遠才全畫
  private worldSeed = randomWorldSeed();
  private playerCx = Number.NaN;
  private playerCz = Number.NaN;

  /** 除錯統計 */
  activations = 0;
  created = 0;

  constructor(
    scene: THREE.Scene,
    debugVisual = false,
    vehicles: VehicleModelSet | null = null,
    buildings: BuildingModelSet | null = null,
  ) {
    const useDebugVisual = __ENABLE_DEBUG__ && debugVisual;
    this.debugVisual = useDebugVisual;
    this.vehicles = vehicles;
    this.buildings = buildings;
    this.buildingTints = CONFIG.buildings.bgTintPalette.map((hex) => new THREE.Color(hex));
    const w = CONFIG.world;
    const isMobile = window.matchMedia('(pointer: coarse)').matches;
    const floorAniso = isMobile ? 1 : 4;

    const floorGeo = new THREE.PlaneGeometry(w.chunkSize, w.chunkSize);
    floorGeo.rotateX(-Math.PI / 2);
    const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);

    const texLoader = new THREE.TextureLoader();
    for (const tpl of ROAD_TEMPLATES) {
      if (__ENABLE_DEBUG__) {
        this.debugFloorMaterials.push(new THREE.MeshLambertMaterial({ map: makeTemplateTexture(tpl, floorAniso) }));
      }
      const mats: THREE.MeshLambertMaterial[] = [];
      for (const url of tpl.floorTextureUrls) {
        const map = texLoader.load(import.meta.env.BASE_URL + url);
        map.colorSpace = THREE.SRGBColorSpace;
        map.anisotropy = floorAniso;
        mats.push(new THREE.MeshLambertMaterial({ map }));
      }
      this.texturedFloorMaterials.push(mats);
    }

    // ?debug 模式：半透明純灰模，底下露出編號貼圖與遮擋範圍
    this.debugMats = {
      road: new THREE.MeshLambertMaterial({
        color: 0x2c2c34,
        transparent: true,
        opacity: 0.45,
        depthWrite: false,
      }),
      building: new THREE.MeshLambertMaterial({
        color: 0x9aa0ad,
        transparent: true,
        opacity: 0.38,
        depthWrite: false,
      }),
      obstacle: new THREE.MeshLambertMaterial({
        color: 0xd0a875,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      }),
    };

    // 正常遊玩模式：馬路灰塊隱藏，建築與障礙為暗夜深灰不透明方塊（無 3D 模型時當備案）
    this.normalMats = {
      road: this.debugMats.road,
      building: new THREE.MeshLambertMaterial({ color: 0x221d2b }),
      obstacle: new THREE.MeshLambertMaterial({ color: 0x4b4248 }),
    };

    const maxChunks = w.poolSize;
    for (let i = 0; i < ROAD_TEMPLATES.length; i++) {
      const variants: THREE.InstancedMesh[] = [];
      for (let v = 0; v < this.texturedFloorMaterials[i].length; v++) {
        const mat = useDebugVisual ? this.debugFloorMaterials[i] : this.texturedFloorMaterials[i][v];
        const m = new THREE.InstancedMesh(floorGeo, mat, maxChunks);
        m.count = 0;
        m.frustumCulled = false;
        scene.add(m);
        variants.push(m);
      }
      this.floorBatches.push(variants);
    }

    const boxMats = useDebugVisual ? this.debugMats : this.normalMats;
    this.roadBatch = new THREE.InstancedMesh(unitBoxGeo, boxMats.road, maxChunks * 6);
    this.roadBatch.count = 0;
    this.roadBatch.frustumCulled = false;
    this.roadBatch.renderOrder = 1;
    this.roadBatch.visible = useDebugVisual;
    scene.add(this.roadBatch);

    this.obstacleBatch = new THREE.InstancedMesh(unitBoxGeo, boxMats.obstacle, maxChunks * 4);
    this.obstacleBatch.count = 0;
    this.obstacleBatch.frustumCulled = false;
    this.obstacleBatch.renderOrder = 2;
    this.obstacleBatch.visible = useDebugVisual || vehicles === null;
    scene.add(this.obstacleBatch);

    this.buildingBatch = new THREE.InstancedMesh(unitBoxGeo, boxMats.building, maxChunks * 10);
    this.buildingBatch.count = 0;
    this.buildingBatch.frustumCulled = false;
    this.buildingBatch.renderOrder = 3;
    this.buildingBatch.visible = useDebugVisual || buildings === null;
    scene.add(this.buildingBatch);

    if (buildings) {
      const showBldgs = !useDebugVisual;
      const byKind = {} as Record<BuildingKind, THREE.InstancedMesh>;
      for (const kind of BUILDING_KINDS) {
        const asset = buildings[kind];
        const cap = kind === 'storeWarm' || kind === 'storeCool' ? maxChunks * 2 : maxChunks * 10;
        const m = new THREE.InstancedMesh(asset.geometry, asset.material, cap);
        m.count = 0;
        m.frustumCulled = false;
        m.visible = showBldgs;
        // 預先建立 instanceColor 緩衝，確保開局 renderer.compile 一次編完 shader 不卡頓
        if (kind !== 'storeWarm' && kind !== 'storeCool') m.setColorAt(0, this.buildingTints[0]);
        scene.add(m);
        byKind[kind] = m;
      }
      this.buildingModelBatches = byKind;
    }

    if (vehicles) {
      const maxVehicles = maxChunks * 4;
      const showVehicles = !useDebugVisual;
      const shadowGeo = new THREE.PlaneGeometry(1, 1);
      shadowGeo.rotateX(-Math.PI / 2);
      const shadowBatch = new THREE.InstancedMesh(shadowGeo, vehicles.shadowMaterial, maxVehicles);
      shadowBatch.count = 0;
      shadowBatch.frustumCulled = false;
      shadowBatch.renderOrder = 1;
      shadowBatch.visible = showVehicles;
      scene.add(shadowBatch);
      this.vehicleShadowBatch = shadowBatch;

      for (const mat of vehicles.sedan.materials) {
        const m = new THREE.InstancedMesh(vehicles.sedan.geometry, mat, maxVehicles);
        m.count = 0;
        m.frustumCulled = false;
        m.visible = showVehicles;
        scene.add(m);
        this.sedanBatches.push(m);
      }
      if (vehicles.sedan.outlineGeometry && vehicles.sedan.outlineMaterial) {
        const m = new THREE.InstancedMesh(vehicles.sedan.outlineGeometry, vehicles.sedan.outlineMaterial, maxVehicles);
        m.count = 0;
        m.frustumCulled = false;
        m.visible = showVehicles;
        scene.add(m);
        this.sedanOutlineBatch = m;
      }

      for (const mat of vehicles.truck.materials) {
        const m = new THREE.InstancedMesh(vehicles.truck.geometry, mat, maxVehicles);
        m.count = 0;
        m.frustumCulled = false;
        m.visible = showVehicles;
        scene.add(m);
        this.truckBatches.push(m);
      }
      if (vehicles.truck.outlineGeometry && vehicles.truck.outlineMaterial) {
        const m = new THREE.InstancedMesh(vehicles.truck.outlineGeometry, vehicles.truck.outlineMaterial, maxVehicles);
        m.count = 0;
        m.frustumCulled = false;
        m.visible = showVehicles;
        scene.add(m);
        this.truckOutlineBatch = m;
      }
    }

    for (let i = 0; i < maxChunks; i++) this.pool.push(this.createChunk());
  }

  /** 是否處於 ?debug 半透明灰模顯示模式 */
  get isDebugVisual(): boolean {
    return this.debugVisual;
  }

  /** 即時切換「正常貼圖模式 ↔ ?debug 半透明編號灰模」 */
  setDebugVisual(on: boolean): void {
    if (!__ENABLE_DEBUG__) return;
    if (this.debugVisual === on) return;
    this.debugVisual = on;
    const boxMats = on ? this.debugMats : this.normalMats;
    for (let i = 0; i < this.floorBatches.length; i++) {
      for (let v = 0; v < this.floorBatches[i].length; v++) {
        this.floorBatches[i][v].material = on ? this.debugFloorMaterials[i] : this.texturedFloorMaterials[i][v];
      }
    }
    this.roadBatch.visible = on;
    this.buildingBatch.material = boxMats.building;
    this.buildingBatch.visible = on || this.buildings === null;
    this.obstacleBatch.material = boxMats.obstacle;
    this.obstacleBatch.visible = on || this.vehicles === null;
    const showBldgs = !on && this.buildings !== null;
    if (this.buildingModelBatches) {
      for (const kind of BUILDING_KINDS) this.buildingModelBatches[kind].visible = showBldgs;
    }
    const showVehicles = !on && this.vehicles !== null;
    for (const m of this.sedanBatches) m.visible = showVehicles;
    for (const m of this.truckBatches) m.visible = showVehicles;
    if (this.sedanOutlineBatch) this.sedanOutlineBatch.visible = showVehicles;
    if (this.truckOutlineBatch) this.truckOutlineBatch.visible = showVehicles;
    if (this.vehicleShadowBatch) this.vehicleShadowBatch.visible = showVehicles;
  }

  /** ?debug 拉遠鏡頭（Z 鍵）時改為繪製全部 5×5 緩衝區塊；正常遊玩只畫 3×3 範圍內省 ~60% 頂點 */
  setRenderAllChunks(on: boolean): void {
    if (!__ENABLE_DEBUG__) return;
    if (this.renderAllChunks === on) return;
    this.renderAllChunks = on;
    if (this.active.size > 0) this.rebuildInstances();
  }

  onChunkActivated(fn: ChunkActivatedListener): void {
    this.listeners.push(fn);
  }

  /** 主畫面按開始時，對已載入的周圍區塊補發一次事件（觸發開局刷怪與補給，同時保留眼前路口畫面） */
  retriggerActiveChunks(): void {
    for (const c of this.active.values()) {
      for (const fn of this.listeners) fn(c.cx, c.cz, c.templateId);
    }
  }

  get activeCount(): number {
    return this.active.size;
  }
  get pooledCount(): number {
    return this.pool.length;
  }
  get currentCx(): number {
    return this.playerCx;
  }
  get currentCz(): number {
    return this.playerCz;
  }

  /** 目前玩家腳下區塊的道路資訊（供除錯面板顯示） */
  get currentRoadLabel(): string {
    const c = this.active.get(key(this.playerCx, this.playerCz));
    if (!c) return '-';
    const tpl = ROAD_TEMPLATES[c.templateId];
    return `${tpl.code} v${c.floorVariant + 1} (${tpl.name}) rot=${c.rotation * 90}°`;
  }

  get seed(): number {
    return this.worldSeed;
  }

  /** seed：多人模式由房主決定，大家用同一張地圖；不給就隨機 */
  reset(seed?: number): void {
    for (const c of this.active.values()) this.pool.push(c);
    this.active.clear();
    this.solidsCache.clear();
    this.worldSeed = seed ?? randomWorldSeed();
    this.playerCx = Number.NaN;
    this.playerCz = Number.NaN;
    this.multiKey = '';
    for (const variants of this.floorBatches) {
      for (const m of variants) m.count = 0;
    }
    this.roadBatch.count = 0;
    this.buildingBatch.count = 0;
    this.obstacleBatch.count = 0;
    if (this.buildingModelBatches) {
      for (const kind of BUILDING_KINDS) this.buildingModelBatches[kind].count = 0;
    }
    for (const m of this.sedanBatches) m.count = 0;
    for (const m of this.truckBatches) m.count = 0;
    if (this.sedanOutlineBatch) this.sedanOutlineBatch.count = 0;
    if (this.truckOutlineBatch) this.truckOutlineBatch.count = 0;
    if (this.vehicleShadowBatch) this.vehicleShadowBatch.count = 0;
  }

  private multiKey = '';

  /**
   * 多人模式：xs/zs 是所有玩家的位置，第 0 個是自己（只有自己周圍才畫建築與廢車）。
   * 離所有玩家都超過 unloadRadius 的區塊才回收；每個玩家周圍都載入 loadRadius。
   */
  updateMulti(xs: readonly number[], zs: readonly number[]): void {
    if (xs.length <= 1) {
      this.update(xs[0], zs[0]);
      return;
    }
    const size = CONFIG.world.chunkSize;
    const cxs: number[] = [];
    const czs: number[] = [];
    for (let i = 0; i < xs.length; i++) {
      cxs.push(Math.floor(xs[i] / size + 0.5));
      czs.push(Math.floor(zs[i] / size + 0.5));
    }
    const k = cxs.join(',') + '|' + czs.join(',');
    if (k === this.multiKey) return;
    this.multiKey = k;
    this.playerCx = cxs[0];
    this.playerCz = czs[0];

    let changed = false;
    const ur = CONFIG.world.unloadRadius;
    for (const [ck, c] of this.active) {
      let keep = false;
      for (let i = 0; i < cxs.length && !keep; i++) {
        if (Math.abs(c.cx - cxs[i]) <= ur && Math.abs(c.cz - czs[i]) <= ur) keep = true;
      }
      if (!keep) {
        this.active.delete(ck);
        this.pool.push(c);
        changed = true;
      }
    }
    const lr = CONFIG.world.loadRadius;
    for (let i = 0; i < cxs.length; i++) {
      for (let ring = 0; ring <= lr; ring++) {
        for (let dz = -ring; dz <= ring; dz++) {
          for (let dx = -ring; dx <= ring; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
            if (this.active.size >= CONFIG.world.poolSize) break;
            if (this.activate(cxs[i] + dx, czs[i] + dz)) changed = true;
          }
        }
      }
    }
    if (changed) this.rebuildInstances();
  }

  /** 每幀呼叫；只有跨區塊時才真正載入 / 回收並重建一次實例緩衝 */
  update(px: number, pz: number): void {
    this.multiKey = '';
    const size = CONFIG.world.chunkSize;
    const cx = Math.floor(px / size + 0.5);
    const cz = Math.floor(pz / size + 0.5);
    if (cx === this.playerCx && cz === this.playerCz) return;
    this.playerCx = cx;
    this.playerCz = cz;

    let changed = false;
    const ur = CONFIG.world.unloadRadius;
    for (const [k, c] of this.active) {
      if (Math.abs(c.cx - cx) > ur || Math.abs(c.cz - cz) > ur) {
        this.active.delete(k);
        this.pool.push(c);
        changed = true;
      }
    }

    const lr = CONFIG.world.loadRadius;
    for (let ring = 0; ring <= lr; ring++) {
      for (let dz = -ring; dz <= ring; dz++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
          if (this.activate(cx + dx, cz + dz)) changed = true;
        }
      }
    }

    if (changed) this.rebuildInstances();
  }

  /** 世界座標落在哪個區塊 */
  static chunkOf(x: number, z: number): [number, number] {
    const size = CONFIG.world.chunkSize;
    return [Math.floor(x / size + 0.5), Math.floor(z / size + 0.5)];
  }

  /** 圓形與周圍區塊 AABB 障礙的滑動推開碰撞（零配置、直接寫入 out） */
  resolveCircle(x: number, z: number, radius: number, out: { x: number; z: number }): boolean {
    const size = CONFIG.world.chunkSize;
    const half = size * 0.5;
    const cx = Math.floor(x / size + 0.5);
    const cz = Math.floor(z / size + 0.5);
    const relX = x - cx * size;
    const relZ = z - cz * size;
    const margin = radius + 0.5;

    const minDx = relX < -half + margin ? -1 : 0;
    const maxDx = relX > half - margin ? 1 : 0;
    const minDz = relZ < -half + margin ? -1 : 0;
    const maxDz = relZ > half - margin ? 1 : 0;

    let rx = x;
    let rz = z;
    let hit = false;
    const r2 = radius * radius;

    for (let dz = minDz; dz <= maxDz; dz++) {
      for (let dx = minDx; dx <= maxDx; dx++) {
        // 未載入的區塊也照地圖規則算出障礙，避免遠處殭屍穿進建築
        const solids = this.solidsOf(cx + dx, cz + dz);
        for (let i = 0; i < solids.length; i++) {
          const b = solids[i];
          const clX = rx < b.minX ? b.minX : rx > b.maxX ? b.maxX : rx;
          const clZ = rz < b.minZ ? b.minZ : rz > b.maxZ ? b.maxZ : rz;
          const ox = rx - clX;
          const oz = rz - clZ;
          const d2 = ox * ox + oz * oz;
          if (d2 >= r2) continue;
          hit = true;
          if (d2 > 1e-8) {
            const d = Math.sqrt(d2);
            const push = radius - d;
            rx += (ox / d) * push;
            rz += (oz / d) * push;
          } else {
            // 圓心落在方塊內：往「推出去後不會又落進別的方塊」的最近一邊推出。
            // 只看單一方塊的最近邊，遇到相鄰（含跨區塊）的建築會被兩邊來回推、永遠卡在裡面。
            this.escapeBox(b, rx, rz, radius, out);
            rx = out.x;
            rz = out.z;
          }
        }
      }
    }
    out.x = rx;
    out.z = rz;
    return hit;
  }

  /** 檢查圓形 (x, z, radius) 是否與任何障礙重疊（含相鄰與未載入的區塊；給刷怪／補給／子彈用） */
  isBlocked(x: number, z: number, radius: number): boolean {
    const size = CONFIG.world.chunkSize;
    const cx0 = Math.floor((x - radius) / size + 0.5);
    const cx1 = Math.floor((x + radius) / size + 0.5);
    const cz0 = Math.floor((z - radius) / size + 0.5);
    const cz1 = Math.floor((z + radius) / size + 0.5);
    const r2 = radius * radius;
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const solids = this.solidsOf(cx, cz);
        for (let i = 0; i < solids.length; i++) {
          const b = solids[i];
          const clX = x < b.minX ? b.minX : x > b.maxX ? b.maxX : x;
          const clZ = z < b.minZ ? b.minZ : z > b.maxZ ? b.maxZ : z;
          const ox = x - clX;
          const oz = z - clZ;
          if (ox * ox + oz * oz < r2) return true;
        }
      }
    }
    return false;
  }

  /** 圓心在方塊 b 裡：依距離由近到遠試四個邊，選第一個推出去後是空地的；都被擋住就沿四個方向往外找最近的空地 */
  private escapeBox(b: WorldBox, x: number, z: number, radius: number, out: { x: number; z: number }): void {
    const c = this.escapeCand;
    c[0].d = x - b.minX;
    c[0].x = b.minX - radius;
    c[0].z = z;
    c[1].d = b.maxX - x;
    c[1].x = b.maxX + radius;
    c[1].z = z;
    c[2].d = z - b.minZ;
    c[2].x = x;
    c[2].z = b.minZ - radius;
    c[3].d = b.maxZ - z;
    c[3].x = x;
    c[3].z = b.maxZ + radius;
    c.sort(byDist);
    for (let i = 0; i < 4; i++) {
      if (!this.isBlocked(c[i].x, c[i].z, radius * 0.9)) {
        out.x = c[i].x;
        out.z = c[i].z;
        return;
      }
    }
    // 四邊外面都緊貼著別的建築（L 型轉角、跨區塊相連的大樓）：沿四個方向繼續往外走，取最短的（很少發生）
    let bestDist = Infinity;
    let bx = c[0].x;
    let bz = c[0].z;
    for (let i = 0; i < 4; i++) {
      const dirX = Math.sign(c[i].x - x);
      const dirZ = Math.sign(c[i].z - z);
      for (let s = 0.5; s <= 48; s += 0.5) {
        const dist = c[i].d + s;
        if (dist >= bestDist) break;
        const tx = c[i].x + dirX * s;
        const tz = c[i].z + dirZ * s;
        if (!this.isBlocked(tx, tz, radius * 0.9)) {
          bestDist = dist;
          bx = tx;
          bz = tz;
          break;
        }
      }
    }
    out.x = bx;
    out.z = bz;
  }
  private readonly escapeCand = [
    { d: 0, x: 0, z: 0 },
    { d: 0, x: 0, z: 0 },
    { d: 0, x: 0, z: 0 },
    { d: 0, x: 0, z: 0 },
  ];

  /** 給尋路用：任一區塊的障礙 AABB（唯讀；未載入的區塊依地圖規則算出） */
  solidsAt(cx: number, cz: number): readonly WorldBox[] {
    return this.solidsOf(cx, cz);
  }

  /** 取得任一區塊的障礙清單：已載入就用現成的，否則依地圖規則算出並快取 */
  private solidsOf(cx: number, cz: number): WorldBox[] {
    const k = key(cx, cz);
    const c = this.active.get(k);
    if (c) return c.solids;
    let s = this.solidsCache.get(k);
    if (!s) {
      const h = chunkHash(cx, cz, this.worldSeed);
      const choice = pickChunkRoad(cx, cz, h, this.worldSeed);
      s = [];
      buildSolids(cx, cz, choice.templateId, choice.rotation, h, s);
      if (this.solidsCache.size >= 256) {
        const oldest = this.solidsCache.keys().next().value;
        if (oldest !== undefined) this.solidsCache.delete(oldest);
      }
      this.solidsCache.set(k, s);
    }
    return s;
  }
  private readonly solidsCache = new Map<string, WorldBox[]>();

  private activate(cx: number, cz: number): boolean {
    const k = key(cx, cz);
    if (this.active.has(k)) return false;

    const c = this.pool.pop() ?? this.createChunk();
    const h = chunkHash(cx, cz, this.worldSeed);
    const choice = pickChunkRoad(cx, cz, h, this.worldSeed);

    c.cx = cx;
    c.cz = cz;
    c.hash = h;
    c.templateId = choice.templateId;
    c.floorVariant = (h >>> 12) % ROAD_TEMPLATES[choice.templateId].floorTextureUrls.length;
    c.rotation = choice.rotation;

    // 預先將本地實心長方體轉為世界空間 AABB（和未載入區塊共用同一套算法）
    c.solids.length = 0;
    buildSolids(cx, cz, c.templateId, c.rotation, h, c.solids);

    this.active.set(k, c);
    this.activations++;
    for (const fn of this.listeners) fn(cx, cz, c.templateId);
    return true;
  }

  /** 將啟用中區塊的地板、建築與廢棄車輛寫入全域 InstancedMesh（僅跨區塊時觸發，平時零成本） */
  private rebuildInstances(): void {
    const size = CONFIG.world.chunkSize;
    const baseLot = CONFIG.buildings.baseFootprint;
    const visRad = CONFIG.world.loadRadius;
    const d = this.dummy;
    const floorCounts = this.floorBatches.map((variants) => new Int32Array(variants.length));
    const bldgCounts: Record<BuildingKind, number> = {
      low: 0,
      mid: 0,
      tall: 0,
      storeWarm: 0,
      storeCool: 0,
    };
    const sedanCounts = new Int32Array(this.sedanBatches.length);
    const truckCounts = new Int32Array(this.truckBatches.length);
    let sedanOutN = 0;
    let truckOutN = 0;
    let shadowN = 0;
    let roadN = 0;
    let bldgN = 0;
    let obsN = 0;

    for (const c of this.active.values()) {
      const wx = c.cx * size;
      const wz = c.cz * size;

      // 地板（依道路拓撲與 3 套變體分批）
      d.position.set(wx, 0, wz);
      d.rotation.set(0, (c.rotation * Math.PI) / 2, 0);
      d.scale.set(1, 1, 1);
      d.updateMatrix();
      const fi = floorCounts[c.templateId][c.floorVariant]++;
      this.floorBatches[c.templateId][c.floorVariant].setMatrixAt(fi, d.matrix);

      // 外圈緩衝區塊（超過 loadRadius）完全在 55° 鏡頭視野與霧距之外，正常遊玩略過建築與廢車頂點繪製（省 ~60%）
      if (
        !this.renderAllChunks &&
        (Math.abs(c.cx - this.playerCx) > visRad || Math.abs(c.cz - this.playerCz) > visRad)
      ) {
        continue;
      }

      // 建築 / 廢棄車輛 / 除錯馬路色帶
      const tpl = ROAD_TEMPLATES[c.templateId];
      const swap = (c.rotation & 1) === 1;
      let obsIdx = 0;
      let bldgIdx = 0;
      let chunkHasStore = false;
      for (const box of tpl.boxes) {
        const [rx, rz] = rotateLocalXZ(box.x, box.z, c.rotation);
        if (box.role === 'obstacle') {
          const oi = obsIdx++;
          if (skipOriginObstacle(c.cx, c.cz, rx, rz)) continue;
          const rv = resolveObstacleVehicle(box, c.hash, oi);
          // 除錯灰模 / 無模型備案方塊（與碰撞箱完全一致）
          d.rotation.set(0, 0, 0);
          d.position.set(wx + rx, rv.h * 0.5, wz + rz);
          d.scale.set(swap ? rv.d : rv.w, rv.h, swap ? rv.w : rv.d);
          d.updateMatrix();
          this.obstacleBatch.setMatrixAt(obsN++, d.matrix);

          if (this.vehicles) {
            const worldYaw =
              (rv.alongZ ? Math.PI / 2 : 0) + (c.rotation * Math.PI) / 2 + (rv.flip ? Math.PI : 0);
            d.position.set(wx + rx, 0, wz + rz);
            d.rotation.set(0, worldYaw, 0);
            d.scale.set(1, 1, 1);
            d.updateMatrix();

            if (rv.kind === 'sedan') {
              const si = sedanCounts[rv.colorIdx]++;
              this.sedanBatches[rv.colorIdx].setMatrixAt(si, d.matrix);
              if (this.sedanOutlineBatch) this.sedanOutlineBatch.setMatrixAt(sedanOutN++, d.matrix);
            } else {
              const ti = truckCounts[rv.colorIdx]++;
              this.truckBatches[rv.colorIdx].setMatrixAt(ti, d.matrix);
              if (this.truckOutlineBatch) this.truckOutlineBatch.setMatrixAt(truckOutN++, d.matrix);
            }

            if (this.vehicleShadowBatch) {
              const asset = rv.kind === 'sedan' ? this.vehicles.sedan : this.vehicles.truck;
              d.position.set(wx + rx, 0.025, wz + rz);
              d.rotation.set(0, worldYaw, 0);
              d.scale.set(asset.shadowLength, 1, asset.shadowWidth);
              d.updateMatrix();
              this.vehicleShadowBatch.setMatrixAt(shadowN++, d.matrix);
            }
          }
          continue;
        }

        if (box.role === 'building') {
          // 開局 (0,0) 只在西北角放 1 間超商（依 seed 隨機暖色或冷色超商，不會同路口擠兩間）；其他區塊最多 1 間且低機率出現
          let forcedKind: BuildingKind | undefined;
          let forceFaceSouth = false;
          if (c.cx === 0 && c.cz === 0 && rz < 0 && rx < 0) {
            forcedKind = (this.worldSeed & 1) === 0 ? 'storeWarm' : 'storeCool';
            forceFaceSouth = true;
          }
          const allowStore = !chunkHasStore && !(c.cx === 0 && c.cz === 0);
          const rb = resolveBuilding(box, c.hash, bldgIdx++, allowStore, forcedKind);
          if (rb.kind === 'storeWarm' || rb.kind === 'storeCool') chunkHasStore = true;

          // 除錯灰模 / 無模型備案方塊（高度同步該棟實際樓高）
          d.rotation.set(0, 0, 0);
          d.position.set(wx + rx, rb.height * 0.5, wz + rz);
          d.scale.set(swap ? box.d : box.w, rb.height, swap ? box.w : box.d);
          d.updateMatrix();
          this.buildingBatch.setMatrixAt(bldgN++, d.matrix);

          if (this.buildingModelBatches) {
            const front = box.front ?? 'S';
            const worldYaw = forceFaceSouth ? 0 : frontDirToYaw(front) + (c.rotation * Math.PI) / 2;
            const ew = front === 'E' || front === 'W';
            const frontSpan = ew ? box.d : box.w;
            const depthSpan = ew ? box.w : box.d;
            d.position.set(wx + rx, 0, wz + rz);
            d.rotation.set(0, worldYaw, 0);
            d.scale.set(frontSpan / baseLot, 1, depthSpan / baseLot);
            d.updateMatrix();
            const mesh = this.buildingModelBatches[rb.kind];
            const bi = bldgCounts[rb.kind]++;
            mesh.setMatrixAt(bi, d.matrix);
            // 一般建築用 GPU 實例染色套暗夜冷紫背景濾鏡（每種高度只佔 1 draw call 仍有多種色調）
            if (rb.kind !== 'storeWarm' && rb.kind !== 'storeCool') {
              mesh.setColorAt(bi, this.buildingTints[rb.skinIdx]);
            }
          }
          continue;
        }

        d.rotation.set(0, 0, 0);
        d.position.set(wx + rx, box.h * 0.5, wz + rz);
        d.scale.set(swap ? box.d : box.w, box.h, swap ? box.w : box.d);
        d.updateMatrix();
        this.roadBatch.setMatrixAt(roadN++, d.matrix);
      }
    }

    for (let i = 0; i < this.floorBatches.length; i++) {
      for (let v = 0; v < this.floorBatches[i].length; v++) {
        const m = this.floorBatches[i][v];
        m.count = floorCounts[i][v];
        if (m.count > 0) m.instanceMatrix.needsUpdate = true;
      }
    }
    this.roadBatch.count = roadN;
    if (roadN > 0) this.roadBatch.instanceMatrix.needsUpdate = true;
    this.buildingBatch.count = bldgN;
    if (bldgN > 0) this.buildingBatch.instanceMatrix.needsUpdate = true;
    this.obstacleBatch.count = obsN;
    if (obsN > 0) this.obstacleBatch.instanceMatrix.needsUpdate = true;

    if (this.buildingModelBatches) {
      for (const kind of BUILDING_KINDS) {
        const m = this.buildingModelBatches[kind];
        m.count = bldgCounts[kind];
        if (m.count > 0) {
          m.instanceMatrix.needsUpdate = true;
          if (m.instanceColor) m.instanceColor.needsUpdate = true;
        }
      }
    }

    for (let i = 0; i < this.sedanBatches.length; i++) {
      const m = this.sedanBatches[i];
      m.count = sedanCounts[i];
      if (m.count > 0) m.instanceMatrix.needsUpdate = true;
    }
    for (let i = 0; i < this.truckBatches.length; i++) {
      const m = this.truckBatches[i];
      m.count = truckCounts[i];
      if (m.count > 0) m.instanceMatrix.needsUpdate = true;
    }
    if (this.sedanOutlineBatch) {
      this.sedanOutlineBatch.count = sedanOutN;
      if (sedanOutN > 0) this.sedanOutlineBatch.instanceMatrix.needsUpdate = true;
    }
    if (this.truckOutlineBatch) {
      this.truckOutlineBatch.count = truckOutN;
      if (truckOutN > 0) this.truckOutlineBatch.instanceMatrix.needsUpdate = true;
    }
    if (this.vehicleShadowBatch) {
      this.vehicleShadowBatch.count = shadowN;
      if (shadowN > 0) this.vehicleShadowBatch.instanceMatrix.needsUpdate = true;
    }
  }

  private createChunk(): Chunk {
    this.created++;
    return { cx: 0, cz: 0, hash: 0, templateId: 0, floorVariant: 0, rotation: 0, solids: [] };
  }
}

const byDist = (p: { d: number }, q: { d: number }): number => p.d - q.d;

/** 開局 (0,0) 南半邊（鏡頭與主角之間）不擺放廢棄車輛，避免主畫面特寫鏡頭被貨車或轎車擋住角色 */
function skipOriginObstacle(cx: number, cz: number, rx: number, rz: number): boolean {
  return cx === 0 && cz === 0 && rz > 0 && Math.abs(rx) < 9;
}

/** 把模板的本地實心長方體轉為世界空間 AABB（90° 旋轉只需對調寬深；廢車依雜湊取得實際尺寸） */
function buildSolids(
  cx: number,
  cz: number,
  templateId: number,
  rotation: number,
  cellHash: number,
  out: WorldBox[],
): void {
  const size = CONFIG.world.chunkSize;
  const wx = cx * size;
  const wz = cz * size;
  const swap = (rotation & 1) === 1;
  let obsIdx = 0;
  for (const box of ROAD_TEMPLATES[templateId].boxes) {
    if (!box.solid) continue;
    const [rx, rz] = rotateLocalXZ(box.x, box.z, rotation);
    let w = box.w;
    let d = box.d;
    if (box.role === 'obstacle') {
      const oi = obsIdx++;
      if (skipOriginObstacle(cx, cz, rx, rz)) continue;
      const rv = resolveObstacleVehicle(box, cellHash, oi);
      w = rv.w;
      d = rv.d;
    }
    const hw = (swap ? d : w) * 0.5;
    const hd = (swap ? w : d) * 0.5;
    out.push({ minX: wx + rx - hw, maxX: wx + rx + hw, minZ: wz + rz - hd, maxZ: wz + rz + hd });
  }
}

/** 地板模板編號貼圖（印出 01 STR ～ 06 PLZ 與北向標記，會透過半透明灰模清楚露出） */
function makeTemplateTexture(tpl: RoadTemplate, anisotropy: number): THREE.CanvasTexture {
  const w = CONFIG.world;
  const px = 256;
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  const g = canvas.getContext('2d')!;

  const hue = (tpl.id * 55 + 200) % 360;
  g.fillStyle = `hsl(${hue}, 12%, 52%)`;
  g.fillRect(0, 0, px, px);

  const cells = w.chunkSize / w.gridCell;
  const step = px / cells;
  g.strokeStyle = 'rgba(0, 0, 0, 0.12)';
  g.lineWidth = 1;
  g.beginPath();
  for (let i = 1; i < cells; i++) {
    g.moveTo(i * step + 0.5, 0);
    g.lineTo(i * step + 0.5, px);
    g.moveTo(0, i * step + 0.5);
    g.lineTo(px, i * step + 0.5);
  }
  g.stroke();

  g.strokeStyle = 'rgba(0, 0, 0, 0.35)';
  g.lineWidth = 3;
  g.strokeRect(1.5, 1.5, px - 3, px - 3);

  g.fillStyle = 'rgba(255, 255, 255, 0.72)';
  g.font = 'bold 42px monospace';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(tpl.code, px / 2, px / 2 - 14);
  g.font = 'bold 22px system-ui, sans-serif';
  g.fillText(tpl.name, px / 2, px / 2 + 28);

  g.fillStyle = 'rgba(255, 255, 255, 0.55)';
  g.fillRect(px / 2 - 18, 10, 36, 8);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}
