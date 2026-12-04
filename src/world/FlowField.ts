import { CONFIG } from '../config';
import type { ChunkManager } from './ChunkManager';

const INF = 0x3fffffff;
const ORTH = 10; // 直走一格的成本
const DIAG = 14; // 斜走一格的成本（≈ 10√2）
const BUCKETS = DIAG + 1; // Dial 演算法的環狀桶數（> 最大單步成本）

// 8 個鄰格：dx, dz, 成本
const NX = [1, -1, 0, 0, 1, 1, -1, -1];
const NZ = [0, 0, 1, -1, 1, -1, 1, -1];
const NC = [ORTH, ORTH, ORTH, ORTH, DIAG, DIAG, DIAG, DIAG];

/**
 * 殭屍追擊用的流場（flow field）：以奶蛙為中心的方格，算出每格「沿著路走到奶蛙」的距離。
 * 每隻殭屍只要看自己那格和 8 個鄰格，往距離最小的方向走，就會繞過建築，不會卡在牆後。
 *
 * 成本：整張格子每 interval 秒（且奶蛙換格時）用 Dial 演算法重算一次，O(格數)；
 * 殭屍每步只查 9 格，跟殭屍數量線性、幾乎不花時間。方格邊長 cells × cellSize，超出範圍的殭屍直線追。
 */
export class FlowField {
  private readonly n: number; // 每邊格數
  private readonly cs: number; // 格子邊長（世界單位）
  private readonly blocked: Uint8Array;
  private readonly dist: Int32Array;
  // Dial 演算法的桶：每個桶是一條用陣列串起來的鏈結串列
  private readonly head = new Int32Array(BUCKETS);
  private readonly entCell: Int32Array;
  private readonly entNext: Int32Array;

  private ox = Number.NaN; // 格子 (0,0) 左下角的世界座標
  private oz = Number.NaN;
  private seed = -1;
  private timer = 0;
  private targetKey = '';
  private readonly targetCells: number[] = [];
  private ready = false;

  /** 除錯統計：上次重算花的時間（毫秒）與重算次數 */
  readonly stats = { buildMs: 0, solveMs: 0, solves: 0 };

  constructor() {
    const f = CONFIG.enemy.flowField;
    this.n = f.cells;
    this.cs = f.cellSize;
    const total = this.n * this.n;
    this.blocked = new Uint8Array(total);
    this.dist = new Int32Array(total);
    // 每格最多被放進桶 8 次（每個鄰格各鬆弛一次）
    this.entCell = new Int32Array(total * 8 + 1);
    this.entNext = new Int32Array(total * 8 + 1);
  }

  /** 單人：以一個點為目標 */
  update(dt: number, px: number, pz: number, chunks: ChunkManager): void {
    this.single[0].x = px;
    this.single[0].z = pz;
    this.updateMulti(dt, this.single, chunks);
  }
  private readonly single = [{ x: 0, z: 0 }];

  /**
   * 每個邏輯步呼叫：必要時重新對齊格子、重畫障礙、重算距離。
   * 多人模式有好幾個目標（每個能追的玩家），格子以他們的中心對齊，距離是「到最近那個玩家」的路徑長。
   */
  updateMulti(dt: number, targets: readonly { x: number; z: number }[], chunks: ChunkManager): void {
    if (targets.length === 0) return;
    const f = CONFIG.enemy.flowField;
    const half = (this.n * this.cs) / 2;
    const snap = f.recenterSnap;
    let px = 0;
    let pz = 0;
    for (const t of targets) {
      px += t.x;
      pz += t.z;
    }
    px /= targets.length;
    pz /= targets.length;
    const ox = Math.floor(px / snap) * snap + snap / 2 - half;
    const oz = Math.floor(pz / snap) * snap + snap / 2 - half;
    let force = false;
    if (ox !== this.ox || oz !== this.oz || chunks.seed !== this.seed) {
      this.ox = ox;
      this.oz = oz;
      this.seed = chunks.seed;
      this.rasterize(chunks);
      force = true;
    }

    this.timer -= dt;
    let key = '';
    let any = false;
    for (const t of targets) {
      const tc = this.cellIndex(t.x, t.z);
      key += tc + ',';
      if (tc >= 0) any = true;
    }
    if (!any) return;
    if (force || (key !== this.targetKey && this.timer <= 0)) {
      this.timer = f.interval;
      this.targetKey = key;
      this.targetCells.length = 0;
      for (const t of targets) {
        const tc = this.cellIndex(t.x, t.z);
        if (tc >= 0) this.targetCells.push(tc);
      }
      this.solve(this.targetCells);
    }
  }

  /**
   * 查 (x, z) 該往哪走：寫入單位向量 out，回傳 true。
   * 回傳 false = 不在格子內或走不到，呼叫端改用直線追。
   */
  sample(x: number, z: number, out: { x: number; z: number }, targetX?: number, targetZ?: number): boolean {
    if (!this.ready) return false;
    const n = this.n;
    const gx = Math.floor((x - this.ox) / this.cs);
    const gz = Math.floor((z - this.oz) / this.cs);
    if (gx < 0 || gz < 0 || gx >= n || gz >= n) return false;
    const c = gz * n + gx;
    const dist = this.dist;
    const blocked = this.blocked;
    const here = blocked[c] ? INF : dist[c];

    // 路徑距離跟直線差不多 → 中間沒有障礙，直接朝奶蛙走（避免格子造成的 45° 鋸齒）
    if (here < INF) {
      const tc = targetX !== undefined && targetZ !== undefined ? this.cellIndex(targetX, targetZ) : -1;
      const t = tc >= 0 ? tc : (this.targetCells[0] ?? 0);
      const ax = Math.abs(gx - (t % n));
      const az = Math.abs(gz - ((t / n) | 0));
      const octile = ORTH * Math.max(ax, az) + (DIAG - ORTH) * Math.min(ax, az);
      if (here <= octile + ORTH) return false;
    }

    let best = here;
    let bx = 0;
    let bz = 0;
    for (let k = 0; k < 8; k++) {
      const nx = gx + NX[k];
      const nz = gz + NZ[k];
      if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
      const nc = nz * n + nx;
      if (blocked[nc]) continue;
      // 斜走不能切牆角
      if (k >= 4 && (blocked[gz * n + nx] || blocked[nz * n + gx])) continue;
      const d = dist[nc];
      if (d < best) {
        best = d;
        bx = NX[k];
        bz = NZ[k];
      }
    }
    if (best >= INF || (bx === 0 && bz === 0)) return false;
    // 朝鄰格中心走（而不是固定的 8 方向），貼牆時會自然往格子中央修正
    const tx = this.ox + (gx + bx + 0.5) * this.cs - x;
    const tz = this.oz + (gz + bz + 0.5) * this.cs - z;
    const len = Math.hypot(tx, tz) || 1;
    out.x = tx / len;
    out.z = tz / len;
    return true;
  }

  /**
   * (x, z) 走不走得到奶蛙：給刷怪用，避免殭屍生在被建築完全圍住的死角。
   * 還沒算好、超出格子範圍或剛好落在牆邊格時一律當作走得到（交給其他檢查）。
   */
  isReachable(x: number, z: number): boolean {
    if (!this.ready) return true;
    const c = this.cellIndex(x, z);
    if (c < 0 || this.blocked[c]) return true;
    return this.dist[c] < INF;
  }

  private cellIndex(x: number, z: number): number {
    const gx = Math.floor((x - this.ox) / this.cs);
    const gz = Math.floor((z - this.oz) / this.cs);
    if (gx < 0 || gz < 0 || gx >= this.n || gz >= this.n) return -1;
    return gz * this.n + gx;
  }

  /** 把格子範圍內所有區塊的障礙 AABB（往外擴 padding）畫進 blocked */
  private rasterize(chunks: ChunkManager): void {
    const t0 = performance.now();
    const n = this.n;
    const cs = this.cs;
    const pad = CONFIG.enemy.flowField.padding;
    const size = CONFIG.world.chunkSize;
    const blocked = this.blocked;
    blocked.fill(0);
    const maxX = this.ox + n * cs;
    const maxZ = this.oz + n * cs;
    const cx0 = Math.floor(this.ox / size + 0.5);
    const cx1 = Math.floor(maxX / size + 0.5);
    const cz0 = Math.floor(this.oz / size + 0.5);
    const cz1 = Math.floor(maxZ / size + 0.5);
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const solids = chunks.solidsAt(cx, cz);
        for (let s = 0; s < solids.length; s++) {
          const b = solids[s];
          // 格子中心落在「擴大後的方塊」裡就算擋住
          const i0 = Math.max(0, Math.ceil((b.minX - pad - this.ox) / cs - 0.5));
          const i1 = Math.min(n - 1, Math.floor((b.maxX + pad - this.ox) / cs - 0.5));
          const j0 = Math.max(0, Math.ceil((b.minZ - pad - this.oz) / cs - 0.5));
          const j1 = Math.min(n - 1, Math.floor((b.maxZ + pad - this.oz) / cs - 0.5));
          for (let j = j0; j <= j1; j++) {
            const row = j * n;
            for (let i = i0; i <= i1; i++) blocked[row + i] = 1;
          }
        }
      }
    }
    this.stats.buildMs = performance.now() - t0;
  }

  /** Dial 演算法（整數成本的 Dijkstra）：從奶蛙那格往外算到每格的路徑距離 */
  private solve(targets: readonly number[]): void {
    const t0 = performance.now();
    const n = this.n;
    const dist = this.dist;
    const blocked = this.blocked;
    const head = this.head;
    const entCell = this.entCell;
    const entNext = this.entNext;
    dist.fill(INF);
    head.fill(-1);
    let ent = 0;
    const push = (c: number, d: number): void => {
      const b = d % BUCKETS;
      entCell[ent] = c;
      entNext[ent] = head[b];
      head[b] = ent++;
    };

    for (const t of targets) {
      if (dist[t] === 0) continue;
      dist[t] = 0;
      push(t, 0);
    }
    let cur = 0;
    let empty = 0;
    while (empty < BUCKETS) {
      const b = cur % BUCKETS;
      const h = head[b];
      if (h < 0) {
        empty++;
        cur++;
        continue;
      }
      empty = 0;
      head[b] = entNext[h];
      const c = entCell[h];
      if (dist[c] !== cur) continue; // 已經有更短的路，這筆過期了
      const gx = c % n;
      const gz = (c / n) | 0;
      for (let k = 0; k < 8; k++) {
        const nx = gx + NX[k];
        const nz = gz + NZ[k];
        if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
        const nc = nz * n + nx;
        if (blocked[nc]) continue;
        if (k >= 4 && (blocked[gz * n + nx] || blocked[nz * n + gx])) continue;
        const nd = cur + NC[k];
        if (nd < dist[nc]) {
          dist[nc] = nd;
          push(nc, nd);
        }
      }
    }
    this.ready = true;
    this.stats.solves++;
    this.stats.solveMs = performance.now() - t0;
  }
}
