import { CONFIG } from '../config';
import { ChunkManager } from '../world/ChunkManager';
import type { CameraRig } from '../world/CameraRig';
import { CHASE, NORMAL, RUNNER, TANK, WANDER, type EnemySystem } from '../entities/EnemySystem';
import type { Player } from '../entities/Player';
import type { DifficultyParams } from './Difficulty';

/**
 * 殭屍生成，三個來源（優先順序：屍潮 > 區塊刷怪 > 隨時間生成）：
 *
 * (A) 區塊刷怪：區塊被載入時排進佇列，下一步刷 0～chunkMax 隻閒晃殭屍。同一區塊冷卻期間不重刷。
 * (B) 隨時間生成：依難度表每秒生成數，在奶蛙周圍畫面外生出追擊中的殭屍（滿額時直接跳過）。
 * (C) 屍潮：每 60 秒在奶蛙周圍圍一圈追擊中的殭屍，來襲前 3 秒警告。
 *
 * 所有生成點一定在畫面外；滿額時只為 (A)(C) 清掉遠處、畫面外的殭屍騰位置。
 */
export class Spawner {
  private readonly pending: number[] = []; // [cx, cz, cx, cz, ...]
  private readonly lastSpawnAt = new Map<string, number>();
  private readonly pt = { x: 0, z: 0 };
  private timedAcc = 0;
  private waveTimer: number = CONFIG.spawner.waveInterval;

  /** 距離下一波屍潮還有幾秒 */
  get secondsToWave(): number {
    return this.waveTimer;
  }
  /** 是否在屍潮警告時間內 */
  get waveIncoming(): boolean {
    return this.waveTimer <= CONFIG.spawner.waveWarning;
  }
  wavesSpawned = 0;

  /** 除錯統計 */
  readonly stats = {
    chunkSpawned: 0,
    timedSpawned: 0,
    waveSpawned: 0,
    tanksSpawned: 0,
    culled: 0,
    skippedFull: 0,
    despawned: 0,
  };

  constructor(
    private readonly chunks: ChunkManager,
    private readonly enemies: EnemySystem,
    private readonly rig: CameraRig,
  ) {
    chunks.onChunkActivated((cx, cz) => this.pending.push(cx, cz));
  }

  reset(): void {
    this.pending.length = 0;
    this.lastSpawnAt.clear();
    this.timedAcc = 0;
    this.waveTimer = CONFIG.spawner.waveInterval;
    this.wavesSpawned = 0;
    for (const k of Object.keys(this.stats) as (keyof typeof this.stats)[]) this.stats[k] = 0;
  }

  update(dt: number, time: number, p: Player, diff: DifficultyParams): void {
    // (C) 屍潮
    this.waveTimer -= dt;
    if (this.waveTimer <= 0) {
      this.waveTimer += CONFIG.spawner.waveInterval;
      this.spawnWave(p, diff);
    }
    // (A) 區塊刷怪
    this.processChunks(time, p, diff);
    // (B) 隨時間生成
    this.timedAcc += diff.perSec * dt;
    while (this.timedAcc >= 1) {
      this.timedAcc -= 1;
      this.spawnTimed(p, diff);
    }
  }

  private spawnTimed(p: Player, diff: DifficultyParams): void {
    if (this.enemies.count >= this.enemies.max) {
      this.stats.skippedFull++;
      return;
    }
    const s = CONFIG.spawner;
    const moving = p.moveX !== 0 || p.moveZ !== 0;
    const forward = Math.atan2(p.moveX, p.moveZ);
    const bias = (s.timedForwardBiasDeg * Math.PI) / 180;
    for (let t = 0; t < s.pointRetries; t++) {
      const a = moving ? forward + (Math.random() * 2 - 1) * bias : Math.random() * Math.PI * 2;
      const r = s.timedRadiusMin + Math.random() * (s.timedRadiusMax - s.timedRadiusMin);
      const x = p.x + Math.sin(a) * r;
      const z = p.z + Math.cos(a) * r;
      if (this.rig.isOnScreen(x, z, s.offscreenMarginNdc)) continue;
      if (this.chunks.isBlocked(x, z, CONFIG.enemy.radius + 0.2)) continue;
      this.enemies.spawn(x, z, CHASE, diff.hpMul, this.rollKind(diff));
      this.stats.timedSpawned++;
      return;
    }
  }

  private spawnWave(p: Player, diff: DifficultyParams): void {
    const s = CONFIG.spawner;
    const n = Math.round(diff.wave);
    const offset = Math.random() * Math.PI * 2;
    this.wavesSpawned++;
    const step = (Math.PI * 2) / Math.max(1, n);
    // 坦克平均分散在包圍圈上（例如 3 隻就每隔 1/3 圈一隻）
    const tanks = Math.min(n, Math.floor(diff.tanks));
    const tankEvery = tanks > 0 ? n / tanks : Infinity;
    let nextTank = 0;
    for (let k = 0; k < n; k++) {
      let kind = this.rollKind(diff);
      if (k >= nextTank && tanks > 0) {
        kind = TANK;
        nextTank += tankEvery;
      }
      const rad = CONFIG.enemy.radius * CONFIG.enemy.kinds[kind].scale;
      // 從包圍圈半徑開始，若在畫面內或在建築裡就往外推；整條射線都被擋住時，在相鄰間隔內換幾個角度再試
      let x = 0;
      let z = 0;
      let ok = false;
      for (let j = 0; j < 4 && !ok; j++) {
        const a = offset + k * step + (j === 0 ? 0 : (Math.random() - 0.5) * step);
        for (let r = s.waveRadius; r <= s.waveRadius + 24; r += 1.5) {
          x = p.x + Math.sin(a) * r;
          z = p.z + Math.cos(a) * r;
          if (this.rig.isOnScreen(x, z, s.offscreenMarginNdc)) continue;
          if (this.chunks.isBlocked(x, z, rad + 0.2)) continue;
          ok = true;
          break;
        }
      }
      if (!ok) continue;
      if (!this.makeRoom(p)) {
        this.stats.skippedFull++;
        return;
      }
      this.enemies.spawn(x, z, CHASE, diff.hpMul, kind);
      this.stats.waveSpawned++;
      if (kind === TANK) this.stats.tanksSpawned++;
    }
  }

  private processChunks(time: number, p: Player, diff: DifficultyParams): void {
    if (this.pending.length === 0) return;
    const [pcx, pcz] = ChunkManager.chunkOf(p.x, p.z);
    const opening = time < 1;
    for (let k = 0; k < this.pending.length; k += 2) {
      const cx = this.pending[k];
      const cz = this.pending[k + 1];
      if (cx === pcx && cz === pcz) continue; // 玩家所在的區塊不刷
      this.spawnInChunk(cx, cz, time, p, diff, opening);
    }
    this.pending.length = 0;
  }

  /** 移除太遠的殭屍（相當於所在區塊已被回收）。不掉寶石、不算擊殺。 */
  despawnFar(p: Player): void {
    const e = this.enemies;
    const d2max = CONFIG.enemy.despawnDist ** 2;
    for (let i = e.count - 1; i >= 0; i--) {
      const dx = e.x[i] - p.x;
      const dz = e.z[i] - p.z;
      if (dx * dx + dz * dz > d2max) {
        e.remove(i);
        this.stats.despawned++;
      }
    }
  }

  private spawnInChunk(cx: number, cz: number, time: number, p: Player, diff: DifficultyParams, opening: boolean): void {
    const s = CONFIG.spawner;
    const key = `${cx},${cz}`;
    const last = this.lastSpawnAt.get(key);
    if (last !== undefined && time - last < s.chunkCooldown) return;
    this.remember(key, time);

    // 0～chunkMax：上限不先取整，小數部分讓多刷一隻的機率隨時間慢慢變大，數量平滑成長、不會整數跳階
    let n = Math.floor(Math.random() * (diff.chunkMax + 1));
    if (opening) n = Math.round(n * s.openingFactor);
    if (n === 0) return;

    // 1～2 個群聚中心，殭屍圍著中心散開
    const groups = n > 3 ? 2 : 1;
    const centers: number[] = [];
    for (let g = 0; g < groups; g++) {
      if (this.randomPointInChunk(cx, cz, p)) centers.push(this.pt.x, this.pt.z);
    }
    if (centers.length === 0) return;

    for (let k = 0; k < n; k++) {
      const c = (k % (centers.length / 2)) * 2;
      if (!this.pointNear(centers[c], centers[c + 1], p)) continue;
      if (!this.makeRoom(p)) {
        this.stats.skippedFull++;
        return;
      }
      this.enemies.spawn(this.pt.x, this.pt.z, WANDER, diff.hpMul, this.rollKind(diff));
      this.stats.chunkSpawned++;
    }
  }

  /** 依難度決定是一般還是快速型（坦克只跟屍潮一起來） */
  private rollKind(diff: DifficultyParams): number {
    return Math.random() < diff.runner ? RUNNER : NORMAL;
  }

  /** 滿額時清掉一隻：距離 > cullMinDist 且在畫面外，閒晃的優先、越遠越優先 */
  private makeRoom(p: Player): boolean {
    const e = this.enemies;
    if (e.count < e.max) return true;
    const min2 = CONFIG.enemy.cullMinDist ** 2;
    const margin = CONFIG.spawner.offscreenMarginNdc;
    let best = -1;
    let bestScore = -1;
    for (let i = 0; i < e.count; i++) {
      const dx = e.x[i] - p.x;
      const dz = e.z[i] - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 <= min2) continue;
      // 閒晃的殭屍分數加一大截，確保優先被清
      const score = d2 + (e.state[i] === CHASE ? 0 : 1e6);
      if (score <= bestScore) continue;
      if (this.rig.isOnScreen(e.x[i], e.z[i], margin)) continue;
      best = i;
      bestScore = score;
    }
    if (best < 0) return false;
    e.remove(best);
    this.stats.culled++;
    return true;
  }

  private randomPointInChunk(cx: number, cz: number, p: Player): boolean {
    const size = CONFIG.world.chunkSize;
    for (let t = 0; t < CONFIG.spawner.pointRetries; t++) {
      const x = (cx + Math.random() - 0.5) * size;
      const z = (cz + Math.random() - 0.5) * size;
      if (this.valid(x, z, p)) {
        this.pt.x = x;
        this.pt.z = z;
        return true;
      }
    }
    return false;
  }

  private pointNear(x: number, z: number, p: Player): boolean {
    const r = CONFIG.spawner.groupRadius;
    for (let t = 0; t < CONFIG.spawner.pointRetries; t++) {
      const a = Math.random() * Math.PI * 2;
      const d = Math.sqrt(Math.random()) * r;
      const px = x + Math.sin(a) * d;
      const pz = z + Math.cos(a) * d;
      if (this.valid(px, pz, p)) {
        this.pt.x = px;
        this.pt.z = pz;
        return true;
      }
    }
    return false;
  }

  private valid(x: number, z: number, p: Player): boolean {
    const s = CONFIG.spawner;
    const dx = x - p.x;
    const dz = z - p.z;
    if (dx * dx + dz * dz < s.minPlayerDist ** 2) return false;
    if (this.chunks.isBlocked(x, z, CONFIG.enemy.radius + 0.2)) return false;
    return !this.rig.isOnScreen(x, z, s.offscreenMarginNdc);
  }

  private remember(key: string, time: number): void {
    this.lastSpawnAt.delete(key); // 重新插入 → 移到最新
    this.lastSpawnAt.set(key, time);
    if (this.lastSpawnAt.size > CONFIG.spawner.chunkMemory) {
      const oldest = this.lastSpawnAt.keys().next().value;
      if (oldest !== undefined) this.lastSpawnAt.delete(oldest);
    }
  }
}
