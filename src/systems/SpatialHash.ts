import { CONFIG } from '../config';

/**
 * 空間雜湊網格（計數排序版）：每步用一組預先配置的陣列重建，不產生垃圾。
 * 格子是 128×128 的循環網格，世界座標無限大也能用；
 * 相距 256 單位的物體會落在同一格，但查詢後都會再比距離，所以不影響正確性。
 */
export class SpatialHash {
  private readonly cell: number;
  private readonly mask: number;
  private readonly bits: number;
  private readonly cellStart: Int32Array;
  private readonly cellCount: Int32Array;
  private readonly ids: Int32Array;
  private readonly cellOf: Int32Array;

  constructor(maxItems: number) {
    const c = CONFIG.spatialHash;
    this.cell = c.cellSize;
    this.bits = c.gridBits;
    const side = 1 << c.gridBits;
    this.mask = side - 1;
    const cells = side * side;
    this.cellStart = new Int32Array(cells + 1);
    this.cellCount = new Int32Array(cells);
    this.ids = new Int32Array(maxItems);
    this.cellOf = new Int32Array(maxItems);
  }

  private index(ix: number, iz: number): number {
    return ((ix & this.mask) << this.bits) | (iz & this.mask);
  }

  build(x: Float32Array, z: Float32Array, count: number): void {
    const cc = this.cellCount;
    cc.fill(0);
    for (let i = 0; i < count; i++) {
      const c = this.index(Math.floor(x[i] / this.cell), Math.floor(z[i] / this.cell));
      this.cellOf[i] = c;
      cc[c]++;
    }
    // 前綴和 → 每格在 ids 裡的起點
    const cs = this.cellStart;
    let sum = 0;
    for (let c = 0; c < cc.length; c++) {
      cs[c] = sum;
      sum += cc[c];
      cc[c] = 0; // 接下來拿來當寫入游標
    }
    cs[cc.length] = sum;
    for (let i = 0; i < count; i++) {
      const c = this.cellOf[i];
      this.ids[cs[c] + cc[c]++] = i;
    }
  }

  /** 把 (x, z) 半徑 r 內「可能」的物體編號寫進 out，回傳數量。呼叫端要自己比距離。 */
  query(x: number, z: number, r: number, out: Int32Array): number {
    const x0 = Math.floor((x - r) / this.cell);
    const x1 = Math.floor((x + r) / this.cell);
    const z0 = Math.floor((z - r) / this.cell);
    const z1 = Math.floor((z + r) / this.cell);
    let n = 0;
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const c = this.index(ix, iz);
        const end = this.cellStart[c + 1];
        for (let k = this.cellStart[c]; k < end; k++) {
          if (n >= out.length) return n;
          out[n++] = this.ids[k];
        }
      }
    }
    return n;
  }
}
