import * as THREE from 'three';
import { CONFIG } from '../config';
import { pickChunkRoad, ROAD_TEMPLATES, rotateLocalXZ, type GreyRole, type RoadTemplate } from './RoadTemplates';

/** 世界空間 AABB 障礙物（90 度旋轉後仍嚴格軸對齊） */
export interface WorldBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** 一個區塊資料（純資料物件；畫面由全域 InstancedMesh 統一合批，25 格全部合計 ≤ 8 個 draw call） */
interface Chunk {
  cx: number;
  cz: number;
  templateId: number;
  rotation: number; // 0~3，代表 0/90/180/270 度
  solids: WorldBox[];
}

export type ChunkActivatedListener = (cx: number, cz: number, templateId: number) => void;

/** 決定性雜湊：同一個區塊座標永遠得到同一個值 */
export function chunkHash(cx: number, cz: number): number {
  let h = (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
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
  private readonly texturedFloorMaterials: THREE.MeshLambertMaterial[] = [];
  private readonly debugMats: Record<GreyRole, THREE.MeshLambertMaterial>;
  private readonly normalMats: Record<GreyRole, THREE.MeshLambertMaterial>;

  // 全域 InstancedMesh：地板 6 個（每種模板 1 個）+ 馬路 1 個 + 建築 1 個 + 障礙 1 個
  private readonly floorBatches: THREE.InstancedMesh[] = [];
  private readonly roadBatch: THREE.InstancedMesh;
  private readonly buildingBatch: THREE.InstancedMesh;
  private readonly obstacleBatch: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();

  private readonly listeners: ChunkActivatedListener[] = [];
  private debugVisual: boolean;
  private playerCx = Number.NaN;
  private playerCz = Number.NaN;

  /** 除錯統計 */
  activations = 0;
  created = 0;

  constructor(scene: THREE.Scene, debugVisual = false) {
    this.debugVisual = debugVisual;
    const w = CONFIG.world;
    const isMobile = window.matchMedia('(pointer: coarse)').matches;
    const floorAniso = isMobile ? 1 : 4;

    const floorGeo = new THREE.PlaneGeometry(w.chunkSize, w.chunkSize);
    floorGeo.rotateX(-Math.PI / 2);
    const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);

    const texLoader = new THREE.TextureLoader();
    for (const tpl of ROAD_TEMPLATES) {
      this.debugFloorMaterials.push(new THREE.MeshLambertMaterial({ map: makeTemplateTexture(tpl, floorAniso) }));
      const map = texLoader.load(import.meta.env.BASE_URL + tpl.floorTextureUrl);
      map.colorSpace = THREE.SRGBColorSpace;
      map.anisotropy = floorAniso;
      this.texturedFloorMaterials.push(new THREE.MeshLambertMaterial({ map }));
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

    // 正常遊玩模式：馬路灰塊隱藏，建築與障礙為暗夜深灰不透明方塊
    this.normalMats = {
      road: this.debugMats.road,
      building: new THREE.MeshLambertMaterial({ color: 0x221d2b }),
      obstacle: new THREE.MeshLambertMaterial({ color: 0x4b4248 }),
    };

    const maxChunks = w.poolSize;
    const floorMats = debugVisual ? this.debugFloorMaterials : this.texturedFloorMaterials;
    for (let i = 0; i < ROAD_TEMPLATES.length; i++) {
      const m = new THREE.InstancedMesh(floorGeo, floorMats[i], maxChunks);
      m.count = 0;
      m.frustumCulled = false;
      scene.add(m);
      this.floorBatches.push(m);
    }

    const boxMats = debugVisual ? this.debugMats : this.normalMats;
    this.roadBatch = new THREE.InstancedMesh(unitBoxGeo, boxMats.road, maxChunks * 6);
    this.roadBatch.count = 0;
    this.roadBatch.frustumCulled = false;
    this.roadBatch.renderOrder = 1;
    this.roadBatch.visible = debugVisual;
    scene.add(this.roadBatch);

    this.obstacleBatch = new THREE.InstancedMesh(unitBoxGeo, boxMats.obstacle, maxChunks * 4);
    this.obstacleBatch.count = 0;
    this.obstacleBatch.frustumCulled = false;
    this.obstacleBatch.renderOrder = 2;
    scene.add(this.obstacleBatch);

    this.buildingBatch = new THREE.InstancedMesh(unitBoxGeo, boxMats.building, maxChunks * 6);
    this.buildingBatch.count = 0;
    this.buildingBatch.frustumCulled = false;
    this.buildingBatch.renderOrder = 3;
    scene.add(this.buildingBatch);

    for (let i = 0; i < maxChunks; i++) this.pool.push(this.createChunk());
  }

  /** 是否處於 ?debug 半透明灰模顯示模式 */
  get isDebugVisual(): boolean {
    return this.debugVisual;
  }

  /** 即時切換「正常貼圖模式 ↔ ?debug 半透明編號灰模」 */
  setDebugVisual(on: boolean): void {
    if (this.debugVisual === on) return;
    this.debugVisual = on;
    const floorMats = on ? this.debugFloorMaterials : this.texturedFloorMaterials;
    const boxMats = on ? this.debugMats : this.normalMats;
    for (let i = 0; i < this.floorBatches.length; i++) this.floorBatches[i].material = floorMats[i];
    this.roadBatch.visible = on;
    this.buildingBatch.material = boxMats.building;
    this.obstacleBatch.material = boxMats.obstacle;
  }

  onChunkActivated(fn: ChunkActivatedListener): void {
    this.listeners.push(fn);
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
    return `${tpl.code} (${tpl.name}) rot=${c.rotation * 90}°`;
  }

  reset(): void {
    for (const c of this.active.values()) this.pool.push(c);
    this.active.clear();
    this.playerCx = Number.NaN;
    this.playerCz = Number.NaN;
    for (const m of this.floorBatches) m.count = 0;
    this.roadBatch.count = 0;
    this.buildingBatch.count = 0;
    this.obstacleBatch.count = 0;
  }

  /** 每幀呼叫；只有跨區塊時才真正載入 / 回收並重建一次實例緩衝 */
  update(px: number, pz: number): void {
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

  /** 取得任一區塊的障礙清單：已載入就用現成的，否則依地圖規則算出並快取 */
  private solidsOf(cx: number, cz: number): WorldBox[] {
    const k = key(cx, cz);
    const c = this.active.get(k);
    if (c) return c.solids;
    let s = this.solidsCache.get(k);
    if (!s) {
      const choice = pickChunkRoad(cx, cz, chunkHash(cx, cz));
      s = [];
      buildSolids(cx, cz, choice.templateId, choice.rotation, s);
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
    const h = chunkHash(cx, cz);
    const choice = pickChunkRoad(cx, cz, h);

    c.cx = cx;
    c.cz = cz;
    c.templateId = choice.templateId;
    c.rotation = choice.rotation;

    // 預先將本地實心長方體轉為世界空間 AABB（和未載入區塊共用同一套算法）
    c.solids.length = 0;
    buildSolids(cx, cz, c.templateId, c.rotation, c.solids);

    this.active.set(k, c);
    this.activations++;
    for (const fn of this.listeners) fn(cx, cz, c.templateId);
    return true;
  }

  /** 將所有啟用中區塊的地板與建築／障礙寫入全域 InstancedMesh（僅跨區塊時觸發，平時零成本） */
  private rebuildInstances(): void {
    const size = CONFIG.world.chunkSize;
    const d = this.dummy;
    const floorCounts = new Int32Array(this.floorBatches.length);
    let roadN = 0;
    let bldgN = 0;
    let obsN = 0;

    for (const c of this.active.values()) {
      const wx = c.cx * size;
      const wz = c.cz * size;

      // 地板（依模板分批）
      d.position.set(wx, 0, wz);
      d.rotation.set(0, (c.rotation * Math.PI) / 2, 0);
      d.scale.set(1, 1, 1);
      d.updateMatrix();
      const fi = floorCounts[c.templateId]++;
      this.floorBatches[c.templateId].setMatrixAt(fi, d.matrix);

      // 建築 / 障礙 / 除錯馬路色帶（90° 旋轉對調寬深，直接用無旋轉縮放矩陣）
      const tpl = ROAD_TEMPLATES[c.templateId];
      const swap = (c.rotation & 1) === 1;
      d.rotation.set(0, 0, 0);
      for (const box of tpl.boxes) {
        const [rx, rz] = rotateLocalXZ(box.x, box.z, c.rotation);
        d.position.set(wx + rx, box.h * 0.5, wz + rz);
        d.scale.set(swap ? box.d : box.w, box.h, swap ? box.w : box.d);
        d.updateMatrix();
        if (box.role === 'road') this.roadBatch.setMatrixAt(roadN++, d.matrix);
        else if (box.role === 'building') this.buildingBatch.setMatrixAt(bldgN++, d.matrix);
        else this.obstacleBatch.setMatrixAt(obsN++, d.matrix);
      }
    }

    for (let i = 0; i < this.floorBatches.length; i++) {
      const m = this.floorBatches[i];
      m.count = floorCounts[i];
      if (m.count > 0) m.instanceMatrix.needsUpdate = true;
    }
    this.roadBatch.count = roadN;
    if (roadN > 0) this.roadBatch.instanceMatrix.needsUpdate = true;
    this.buildingBatch.count = bldgN;
    if (bldgN > 0) this.buildingBatch.instanceMatrix.needsUpdate = true;
    this.obstacleBatch.count = obsN;
    if (obsN > 0) this.obstacleBatch.instanceMatrix.needsUpdate = true;
  }

  private createChunk(): Chunk {
    this.created++;
    return { cx: 0, cz: 0, templateId: 0, rotation: 0, solids: [] };
  }
}

const byDist = (p: { d: number }, q: { d: number }): number => p.d - q.d;

/** 把模板的本地實心長方體轉為世界空間 AABB（90° 旋轉只需對調寬深） */
function buildSolids(cx: number, cz: number, templateId: number, rotation: number, out: WorldBox[]): void {
  const size = CONFIG.world.chunkSize;
  const wx = cx * size;
  const wz = cz * size;
  const swap = (rotation & 1) === 1;
  for (const box of ROAD_TEMPLATES[templateId].boxes) {
    if (!box.solid) continue;
    const [rx, rz] = rotateLocalXZ(box.x, box.z, rotation);
    const hw = (swap ? box.d : box.w) * 0.5;
    const hd = (swap ? box.w : box.d) * 0.5;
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
