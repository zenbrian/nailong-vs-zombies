import * as THREE from 'three';
import { CONFIG } from '../config';

/** 一個區塊實例。從池裡借出、搬到新座標、換上模板，用完歸還；全程不 dispose。 */
interface Chunk {
  group: THREE.Group; // 原點在區塊中心；之後 Blender 場景掛在這裡
  floor: THREE.Mesh;
  cx: number;
  cz: number;
  templateId: number;
  rotation: number; // 0~3，代表 0/90/180/270 度
}

export type ChunkActivatedListener = (cx: number, cz: number, templateId: number) => void;

/** 決定性雜湊：同一個區塊座標永遠得到同一個值 */
export function chunkHash(cx: number, cz: number): number {
  let h = (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) >>> 0;
  // murmur3 fmix32：把位元打散，避免相鄰區塊出現規律
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

const key = (cx: number, cz: number): string => `${cx},${cz}`;

/**
 * 無限地圖：維持玩家周圍 3×3 區塊；離開超過 2 格的區塊收回物件池。
 * 只有玩家換到新的區塊時才做事，平常每幀幾乎零成本。
 */
export class ChunkManager {
  private readonly active = new Map<string, Chunk>();
  private readonly pool: Chunk[] = [];
  private readonly materials: THREE.MeshLambertMaterial[] = [];
  private readonly floorGeo: THREE.PlaneGeometry;
  private readonly listeners: ChunkActivatedListener[] = [];
  private playerCx = Number.NaN;
  private playerCz = Number.NaN;

  /** 除錯統計 */
  activations = 0;
  created = 0;

  constructor(private readonly scene: THREE.Scene) {
    const w = CONFIG.world;
    this.floorGeo = new THREE.PlaneGeometry(w.chunkSize, w.chunkSize);
    this.floorGeo.rotateX(-Math.PI / 2);
    for (let id = 0; id < w.templateCount; id++) {
      this.materials.push(new THREE.MeshLambertMaterial({ map: makeTemplateTexture(id) }));
    }
    for (let i = 0; i < w.poolSize; i++) this.pool.push(this.createChunk());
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

  /** 重來一局：所有區塊收回池裡，下次 update 會重新載入並發出事件（觸發開局刷怪） */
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
    // 區塊 (cx, cz) 覆蓋 [cx*size - size/2, cx*size + size/2)，中心在 cx*size
    const cx = Math.floor(px / size + 0.5);
    const cz = Math.floor(pz / size + 0.5);
    if (cx === this.playerCx && cz === this.playerCz) return;
    this.playerCx = cx;
    this.playerCz = cz;

    // 回收：超過 unloadRadius 的區塊
    const ur = CONFIG.world.unloadRadius;
    for (const [k, c] of this.active) {
      if (Math.abs(c.cx - cx) > ur || Math.abs(c.cz - cz) > ur) {
        this.active.delete(k);
        c.group.visible = false;
        this.pool.push(c);
      }
    }

    // 載入：loadRadius 內缺的區塊（由內往外，玩家腳下最先）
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

  /** 世界座標落在哪個區塊（給之後的刷怪用） */
  static chunkOf(x: number, z: number): [number, number] {
    const size = CONFIG.world.chunkSize;
    return [Math.floor(x / size + 0.5), Math.floor(z / size + 0.5)];
  }

  private activate(cx: number, cz: number): void {
    const k = key(cx, cz);
    if (this.active.has(k)) return;

    const c = this.pool.pop() ?? this.createChunk();
    const h = chunkHash(cx, cz);
    const size = CONFIG.world.chunkSize;
    c.cx = cx;
    c.cz = cz;
    c.templateId = h % CONFIG.world.templateCount;
    c.rotation = (h >>> 8) % 4;
    c.floor.material = this.materials[c.templateId];
    c.group.position.set(cx * size, 0, cz * size);
    c.group.rotation.y = (c.rotation * Math.PI) / 2;
    c.group.visible = true;
    this.active.set(k, c);

    this.activations++;
    for (const fn of this.listeners) fn(cx, cz, c.templateId);
  }

  private createChunk(): Chunk {
    const group = new THREE.Group();
    const floor = new THREE.Mesh(this.floorGeo, this.materials[0]);
    group.add(floor);
    group.visible = false;
    this.scene.add(group);
    this.created++;
    return { group, floor, cx: 0, cz: 0, templateId: 0, rotation: 0 };
  }
}

/**
 * MVP 的「場景模板」：每個模板一張帶格線的貼圖，用不同的淡色灰階和編號區分，
 * 方便肉眼確認拼接、旋轉與回收是否正確。之後換成 Blender 匯出的場景。
 */
function makeTemplateTexture(id: number): THREE.CanvasTexture {
  const w = CONFIG.world;
  const px = 256;
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  const g = canvas.getContext('2d')!;

  // 20 種略帶色相的灰：相鄰編號的色相差很大，肉眼容易分辨
  const hue = (id * 137) % 360;
  const light = 52 + (id % 4) * 4;
  g.fillStyle = `hsl(${hue}, 10%, ${light}%)`;
  g.fillRect(0, 0, px, px);

  const cells = w.chunkSize / w.gridCell;
  const step = px / cells;
  g.strokeStyle = 'rgba(0, 0, 0, 0.10)';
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
  g.strokeStyle = 'rgba(0, 0, 0, 0.28)';
  g.lineWidth = 3;
  g.strokeRect(1.5, 1.5, px - 3, px - 3);

  // 模板編號（會跟著區塊旋轉，可以看出旋轉是否生效）
  g.fillStyle = 'rgba(0, 0, 0, 0.16)';
  g.font = 'bold 72px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(String(id), px / 2, px / 2);
  // 「上方」標記
  g.fillRect(px / 2 - 14, 14, 28, 8);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
