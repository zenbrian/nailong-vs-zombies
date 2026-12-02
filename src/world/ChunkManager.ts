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

/** 一個區塊實例。從池裡借出、搬到新座標、切換灰模與碰撞清單，用完歸還；全程不 dispose。 */
interface Chunk {
  group: THREE.Group;
  floor: THREE.Mesh;
  /** 預建 6 種道路子群組（切換模板只切 visible，全程零 GC） */
  variants: THREE.Group[];
  /** 依角色分類的網格清單，方便在正常貼圖模式與 ?debug 半透明灰模之間即時切換 */
  roleMeshes: Record<GreyRole, THREE.Mesh[]>;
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
 * 無限地圖（6 種道路灰模＋Wang Tile 拼接＋基礎障礙碰撞）：
 * - 維持玩家周圍 3×3 區塊；離開超過 2 格收回物件池
 * - 所有灰模建築／障礙皆採半透明材質，底部直接透出地圖模板編號方便除錯觀察
 */
export class ChunkManager {
  private readonly active = new Map<string, Chunk>();
  private readonly pool: Chunk[] = [];
  private readonly debugFloorMaterials: THREE.MeshLambertMaterial[] = [];
  private readonly texturedFloorMaterials: THREE.MeshLambertMaterial[] = [];
  private readonly floorGeo: THREE.PlaneGeometry;
  private readonly unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  private readonly debugMats: Record<GreyRole, THREE.MeshLambertMaterial>;
  private readonly normalMats: Record<GreyRole, THREE.MeshLambertMaterial>;
  private readonly listeners: ChunkActivatedListener[] = [];
  private debugVisual: boolean;
  private playerCx = Number.NaN;
  private playerCz = Number.NaN;

  /** 除錯統計 */
  activations = 0;
  created = 0;

  constructor(private readonly scene: THREE.Scene, debugVisual = false) {
    this.debugVisual = debugVisual;
    const w = CONFIG.world;
    this.floorGeo = new THREE.PlaneGeometry(w.chunkSize, w.chunkSize);
    this.floorGeo.rotateX(-Math.PI / 2);

    const texLoader = new THREE.TextureLoader();
    for (const tpl of ROAD_TEMPLATES) {
      // ?debug 地板編號貼圖
      this.debugFloorMaterials.push(new THREE.MeshLambertMaterial({ map: makeTemplateTexture(tpl) }));
      // 正常遊玩模式：1024×1024 暗夜混亂街景地板貼圖
      const map = texLoader.load(import.meta.env.BASE_URL + tpl.floorTextureUrl);
      map.colorSpace = THREE.SRGBColorSpace;
      map.anisotropy = 4;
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

    // 正常遊玩模式：馬路灰塊隱藏（直接顯示地板貼圖），建築與障礙改暗夜深灰不透明方塊
    this.normalMats = {
      road: this.debugMats.road,
      building: new THREE.MeshLambertMaterial({ color: 0x221d2b }),
      obstacle: new THREE.MeshLambertMaterial({ color: 0x4b4248 }),
    };

    for (let i = 0; i < w.poolSize; i++) this.pool.push(this.createChunk());
  }

  /** 是否處於 ?debug 半透明灰模顯示模式 */
  get isDebugVisual(): boolean {
    return this.debugVisual;
  }

  /** 即時切換「正常貼圖模式 ↔ ?debug 半透明編號灰模」 */
  setDebugVisual(on: boolean): void {
    if (this.debugVisual === on) return;
    this.debugVisual = on;
    for (const c of this.active.values()) this.applyVisualMode(c);
    for (const c of this.pool) this.applyVisualMode(c);
  }

  private applyVisualMode(c: Chunk): void {
    const floorMats = this.debugVisual ? this.debugFloorMaterials : this.texturedFloorMaterials;
    const boxMats = this.debugVisual ? this.debugMats : this.normalMats;
    c.floor.material = floorMats[c.templateId];
    for (const m of c.roleMeshes.road) m.visible = this.debugVisual;
    for (const m of c.roleMeshes.building) m.material = boxMats.building;
    for (const m of c.roleMeshes.obstacle) m.material = boxMats.obstacle;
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
    for (const c of this.active.values()) {
      c.group.visible = false;
      this.pool.push(c);
    }
    this.active.clear();
    this.playerCx = Number.NaN;
    this.playerCz = Number.NaN;
  }

  /** 每幀呼叫；只有跨區塊時才真正載入 / 回收 */
  update(px: number, pz: number): void {
    const size = CONFIG.world.chunkSize;
    const cx = Math.floor(px / size + 0.5);
    const cz = Math.floor(pz / size + 0.5);
    if (cx === this.playerCx && cz === this.playerCz) return;
    this.playerCx = cx;
    this.playerCz = cz;

    const ur = CONFIG.world.unloadRadius;
    for (const [k, c] of this.active) {
      if (Math.abs(c.cx - cx) > ur || Math.abs(c.cz - cz) > ur) {
        this.active.delete(k);
        c.group.visible = false;
        this.pool.push(c);
      }
    }

    const lr = CONFIG.world.loadRadius;
    for (let ring = 0; ring <= lr; ring++) {
      for (let dz = -ring; dz <= ring; dz++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
          this.activate(cx + dx, cz + dz);
        }
      }
    }
  }

  /** 世界座標落在哪個區塊 */
  static chunkOf(x: number, z: number): [number, number] {
    const size = CONFIG.world.chunkSize;
    return [Math.floor(x / size + 0.5), Math.floor(z / size + 0.5)];
  }

  /**
   * 圓形與周圍區塊 AABB 障礙的滑動推開碰撞（零配置、直接寫入 out）。
   * 回傳是否有發生碰撞。
   */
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

  /** 檢查圓形 (x, z, radius) 是否與任何障礙重疊（含相鄰與未載入的區塊；給刷怪／補給避開建築用） */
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

  /** 圓心在方塊 b 裡：依距離由近到遠試四個邊，選第一個推出去後是空地的；都不行就退回最近邊 */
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
    c.sort((p, q) => p.d - q.d);
    for (let i = 0; i < 4; i++) {
      if (!this.isBlocked(c[i].x, c[i].z, radius * 0.9)) {
        out.x = c[i].x;
        out.z = c[i].z;
        return;
      }
    }
    // 四邊外面都緊貼著別的建築（例如 L 型轉角、跨區塊連在一起的大樓）：
    // 沿四個方向繼續往外走，取最短能走到空地的那一個（很少發生，成本可忽略）
    let bestDist = Infinity;
    let bx = c[0].x;
    let bz = c[0].z;
    for (let i = 0; i < 4; i++) {
      const dirX = Math.sign(c[i].x - x);
      const dirZ = Math.sign(c[i].z - z);
      for (let s = 0.5; s <= 48; s += 0.5) {
        const tx = c[i].x + dirX * s;
        const tz = c[i].z + dirZ * s;
        const dist = c[i].d + s;
        if (dist >= bestDist) break;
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

  /** 取得任一區塊的障礙清單：已載入就用現成的，否則依決定性規則算出並快取 */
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

  private activate(cx: number, cz: number): void {
    const k = key(cx, cz);
    if (this.active.has(k)) return;

    const c = this.pool.pop() ?? this.createChunk();
    const h = chunkHash(cx, cz);
    const choice = pickChunkRoad(cx, cz, h);
    const size = CONFIG.world.chunkSize;
    const wx = cx * size;
    const wz = cz * size;

    c.cx = cx;
    c.cz = cz;
    c.templateId = choice.templateId;
    c.rotation = choice.rotation;
    this.applyVisualMode(c);
    for (let i = 0; i < c.variants.length; i++) c.variants[i].visible = i === c.templateId;
    c.group.position.set(wx, 0, wz);
    c.group.rotation.y = (c.rotation * Math.PI) / 2;
    c.group.visible = true;

    // 預先將本地實心長方體轉為世界空間 AABB（90° 旋轉只需對調寬深）
    c.solids.length = 0;
    buildSolids(cx, cz, c.templateId, c.rotation, c.solids);

    this.active.set(k, c);
    this.activations++;
    for (const fn of this.listeners) fn(cx, cz, c.templateId);
  }

  private createChunk(): Chunk {
    const group = new THREE.Group();
    const floorMats = this.debugVisual ? this.debugFloorMaterials : this.texturedFloorMaterials;
    const boxMats = this.debugVisual ? this.debugMats : this.normalMats;
    const floor = new THREE.Mesh(this.floorGeo, floorMats[0]);
    group.add(floor);

    const roleMeshes: Record<GreyRole, THREE.Mesh[]> = { road: [], building: [], obstacle: [] };
    const variants: THREE.Group[] = ROAD_TEMPLATES.map((tpl) => {
      const vg = new THREE.Group();
      vg.visible = false;
      for (const box of tpl.boxes) {
        const m = new THREE.Mesh(this.unitBoxGeo, boxMats[box.role]);
        m.scale.set(box.w, box.h, box.d);
        m.position.set(box.x, box.h * 0.5, box.z);
        m.renderOrder = box.role === 'road' ? 1 : box.role === 'obstacle' ? 2 : 3;
        if (box.role === 'road') m.visible = this.debugVisual;
        roleMeshes[box.role].push(m);
        vg.add(m);
      }
      group.add(vg);
      return vg;
    });

    group.visible = false;
    this.scene.add(group);
    this.created++;
    return { group, floor, variants, roleMeshes, cx: 0, cz: 0, templateId: 0, rotation: 0, solids: [] };
  }
}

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
function makeTemplateTexture(tpl: RoadTemplate): THREE.CanvasTexture {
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

  // 區塊邊界
  g.strokeStyle = 'rgba(0, 0, 0, 0.35)';
  g.lineWidth = 3;
  g.strokeRect(1.5, 1.5, px - 3, px - 3);

  // 清楚的地圖編號與代號（讓半透明灰模透出時仍一目了然）
  g.fillStyle = 'rgba(255, 255, 255, 0.72)';
  g.font = 'bold 42px monospace';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(tpl.code, px / 2, px / 2 - 14);
  g.font = 'bold 22px system-ui, sans-serif';
  g.fillText(tpl.name, px / 2, px / 2 + 28);

  // 本地「北方」標記（跟著區塊旋轉）
  g.fillStyle = 'rgba(255, 255, 255, 0.55)';
  g.fillRect(px / 2 - 18, 10, 36, 8);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
