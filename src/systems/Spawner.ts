import { CONFIG } from '../config';
import { ChunkManager } from '../world/ChunkManager';
import type { CameraRig } from '../world/CameraRig';
import type { FlowField } from '../world/FlowField';
import { BEHEMOTH, CHASE, HORDE_GEN, NORMAL, RUNNER, TANK, WANDER, type EnemySystem } from '../entities/EnemySystem';
import type { Player } from '../entities/Player';
import type { DifficultyParams } from './Difficulty';

/**
 * 殭屍生成，兩個來源（優先順序：屍潮 > 區塊刷怪），數量都隨難度表成長：
 *
 * (A) 區塊刷怪：區塊被載入時排進佇列，下一步刷 chunkMin～chunkMax 隻閒晃殭屍。同一區塊冷卻期間不重刷。
 * (C) 屍潮：1:00 第一波，之後每 2 分鐘一波，在奶蛙周圍圍一圈追擊中的殭屍，來襲前 3 秒警告；屍潮殭屍追到死為止。
 *
 * 生成點只用「離奶蛙的距離」判斷（≥ minPlayerDist，已超出正常鏡頭範圍），不看鏡頭，除錯縮放不影響刷怪。
 * 滿額時清掉遠處、畫面外的非屍潮殭屍騰位置（這裡仍看鏡頭，避免玩家看到殭屍憑空消失）。
 */
interface ActiveWave {
  remaining: number;
  tanksRemaining: number;
  batchesLeft: number;
  timer: number;
  hpMul: number;
  runner: number;
  offset: number;
  batchIndex: number;
}

/** 修發電機時叫出來的殭屍：以發電機為中心圍一圈，有人守在圈內時每隔一段時間湧出一小批，直到修好 */
interface GenWave {
  x: number;
  z: number;
  /** 每批幾隻（小數累積到下一批） */
  perBatch: number;
  tanksPerBatch: number;
  acc: number;
  tankAcc: number;
  timer: number;
  hpMul: number;
  runner: number;
  offset: number;
}

export class Spawner {
  private readonly pending: number[] = []; // [cx, cz, cx, cz, ...]
  private readonly lastSpawnAt = new Map<string, number>();
  private readonly pt = { x: 0, z: 0 };
  private waveTimer: number = CONFIG.spawner.firstWaveAt;
  private activeWave: ActiveWave | null = null;
  private genWave: GenWave | null = null;
  /** Boss 戰期間暫停所有刷怪：屍潮計時、正在湧出的那一波、地圖區塊刷怪都停 */
  spawnPaused = false;
  /** 屍潮間隔（預設 CONFIG.spawner.waveInterval；單人 Boss 模式改成跟 Boss 週期一樣） */
  private waveEvery: number = CONFIG.spawner.waveInterval;

  /** 換屍潮時程：first 秒來第一波，之後每 every 秒一波 */
  setWaveSchedule(first: number, every: number): void {
    this.waveTimer = first;
    this.waveEvery = every;
  }

  /** 距離下一波屍潮還有幾秒 */
  get secondsToWave(): number {
    return this.waveTimer;
  }
  /** 是否在屍潮警告時間內 */
  get waveIncoming(): boolean {
    return this.waveTimer <= CONFIG.spawner.waveWarning;
  }
  wavesSpawned = 0;
  /** 發電機有沒有人守（Game 每步設定；沒人守時不湧出） */
  genHold = false;

  /** 開始修發電機：守的這段時間在 (x, z) 周圍總共湧出一般屍潮 mul 倍的殭屍，分成很多小批 */
  startGenWave(x: number, z: number, diff: DifficultyParams, mul: number): void {
    const C = CONFIG.generator;
    const batches = Math.max(1, Math.ceil(C.holdTime / C.batchEvery));
    this.genWave = {
      x,
      z,
      perBatch: (diff.wave * mul) / batches,
      tanksPerBatch: Math.floor(diff.tanks * mul) / batches,
      acc: 0,
      tankAcc: 0,
      timer: 0,
      hpMul: diff.hpMul,
      runner: diff.runner,
      offset: Math.random() * Math.PI * 2,
    };
    this.genHold = true;
  }

  /** 發電機修好：不再湧出（已經出來的照樣追到死） */
  stopGenWave(): void {
    this.genWave = null;
    this.genHold = false;
  }

  private flushGenBatch(ps: readonly Player[]): void {
    const w = this.genWave;
    if (!w) return;
    w.acc += w.perBatch;
    w.tankAcc += w.tanksPerBatch;
    const n = Math.max(1, Math.floor(w.acc));
    const tanks = Math.min(n, Math.floor(w.tankAcc));
    w.acc = Math.max(0, w.acc - n);
    w.tankAcc -= tanks;
    w.offset += 0.7;
    this.spawnWave(w.x, w.z, ps, n, tanks, w.hpMul, w.runner, w.offset, HORDE_GEN);
    w.timer = CONFIG.generator.batchEvery;
  }

  /**
   * 縮圈期間：在每個還站著的玩家四周圍一圈刷殭屍（只有一般／跑者，不刷坦克與投石巨屍），
   * 總數（一般屍潮的 mul 倍）平均分給站著的玩家
   */
  spawnShrinkRing(ps: readonly Player[], diff: DifficultyParams, mul: number): void {
    if (this.spawnPaused) return;
    const standing = ps.filter((p) => !p.downed);
    const targets = standing.length > 0 ? standing : ps;
    const total = Math.max(targets.length, Math.round(diff.wave * mul));
    const each = total / targets.length;
    const offset = Math.random() * Math.PI * 2;
    for (let k = 0; k < targets.length; k++) {
      const n = Math.floor(each * (k + 1)) - Math.floor(each * k);
      if (n > 0) this.spawnWave(targets[k].x, targets[k].z, ps, n, 0, diff.hpMul, diff.runner, offset);
    }
  }

  /** 最近一波屍潮是否包含巨石巨屍（給 Game 播放巨獸咆哮） */
  lastWaveHadBehemoth = false;

  /** 除錯統計 */
  readonly stats = {
    chunkSpawned: 0,
    waveSpawned: 0,
    tanksSpawned: 0,
    behemothsSpawned: 0,
    culled: 0,
    skippedFull: 0,
    despawned: 0,
  };

  /** 多人模式的隊友端不刷怪（殭屍都是房主生的） */
  enabled = true;

  constructor(
    private readonly chunks: ChunkManager,
    private readonly enemies: EnemySystem,
    private readonly rig: CameraRig,
    /** 追擊尋路的流場；有給的話，刷怪會避開走不到奶蛙的死角 */
    private readonly flow?: FlowField,
  ) {
    chunks.onChunkActivated((cx, cz) => {
      if (this.enabled) this.pending.push(cx, cz);
    });
  }

  reset(): void {
    this.pending.length = 0;
    this.lastSpawnAt.clear();
    this.waveTimer = CONFIG.spawner.firstWaveAt;
    this.waveEvery = CONFIG.spawner.waveInterval;
    this.activeWave = null;
    this.genWave = null;
    this.genHold = false;
    this.spawnPaused = false;
    this.wavesSpawned = 0;
    this.lastWaveHadBehemoth = false;
    for (const k of Object.keys(this.stats) as (keyof typeof this.stats)[]) this.stats[k] = 0;
  }

  private behemothQuotaAt(timeSec: number): number {
    const bh = CONFIG.behemoth;
    // 保留 0.5 秒寬容度，確保 2:00（120s）第 2 波準時登場
    if (timeSec + 0.5 < bh.spawnMinTime) return 0;
    const steps = Math.floor(Math.max(0, timeSec + 0.5 - bh.spawnMinTime) / bh.perWaveStepSec);
    return Math.min(bh.maxPerWave, 1 + steps);
  }

  /**
   * ps：所有玩家（單人模式只有一個）。屍潮分批陸續湧出、平均分給還站著的玩家（含坦克數平分），
   * 生成點、清除、回收都看「離最近的玩家」多遠，避免生在任何隊友畫面內。
   */
  update(dt: number, time: number, ps: readonly Player[], diff: DifficultyParams): void {
    if (this.spawnPaused) {
      // 不要停在警告時間內，否則屍潮警報會一直亮著；暫停期間進入的新區塊直接略過不刷（恢復後不會一口氣補刷）
      this.waveTimer = Math.max(this.waveTimer, CONFIG.spawner.waveWarning + 2);
      this.activeWave = null;
      this.pending.length = 0; // 發電機的殭屍也先停（Boss 戰後還沒修好的話，回圈內繼續）
      return;
    }
    // 發電機：有人守在圈內才湧出
    if (this.genWave && this.genHold) {
      this.genWave.timer -= dt;
      if (this.genWave.timer <= 0) this.flushGenBatch(ps);
    }
    // (C) 屍潮：先推進上一波尚未出完的批次
    if (this.activeWave) {
      this.activeWave.timer -= dt;
      if (this.activeWave.timer <= 0) this.flushWaveBatch(ps);
    }
    this.waveTimer -= dt;
    if (this.waveTimer <= 0) {
      this.waveTimer += this.waveEvery;
      this.wavesSpawned++;
      this.lastWaveHadBehemoth = false;
      const total = Math.max(1, Math.round(diff.wave));
      const totalTanks = Math.min(total, Math.floor(diff.tanks));
      const batches = Math.max(1, Math.min(CONFIG.spawner.waveBatches, total));
      this.activeWave = {
        remaining: total,
        tanksRemaining: totalTanks,
        batchesLeft: batches,
        timer: 0,
        hpMul: diff.hpMul,
        runner: diff.runner,
        offset: Math.random() * Math.PI * 2,
        batchIndex: 0,
      };
      this.flushWaveBatch(ps);
      const standing = ps.filter((p) => !p.downed);
      const targets = standing.length > 0 ? standing : ps;
      this.spawnBehemoths(time, targets[Math.floor(Math.random() * targets.length)], ps, diff);
    }
    // (A) 區塊刷怪
    this.processChunks(time, ps, diff);
  }

  /** 刷出目前屍潮的下一批（隻數與坦克數都平均分給還站著的玩家） */
  private flushWaveBatch(ps: readonly Player[]): void {
    const w = this.activeWave;
    if (!w) return;
    const standing = ps.filter((p) => !p.downed);
    const targets = standing.length > 0 ? standing : ps;
    const batchN = Math.ceil(w.remaining / w.batchesLeft);
    const batchTanks = Math.min(batchN, Math.ceil(w.tanksRemaining / w.batchesLeft));
    w.remaining -= batchN;
    w.tanksRemaining -= batchTanks;
    w.batchesLeft--;
    const batchIdx = w.batchIndex++;
    const batchOffset = w.offset + batchIdx * 0.7;

    const each = batchN / targets.length;
    const eachTank = batchTanks / targets.length;
    for (let k = 0; k < targets.length; k++) {
      // 小數部分輪流分配（每批輪換起始玩家，避免單隻坦克老是刷在同一位玩家旁邊）
      const target = targets[(k + batchIdx) % targets.length];
      const n = Math.floor(each * (k + 1)) - Math.floor(each * k);
      const tanks = Math.min(n, Math.floor(eachTank * (k + 1)) - Math.floor(eachTank * k));
      if (n > 0) this.spawnWave(target.x, target.z, ps, n, tanks, w.hpMul, w.runner, batchOffset);
    }

    if (w.batchesLeft <= 0 || w.remaining <= 0) this.activeWave = null;
    else w.timer = CONFIG.spawner.waveBatchInterval;
  }

  /** 在 (cx, cz) 周圍圍一圈刷 n 隻追擊殭屍（tag = horde 標記） */
  private spawnWave(
    cx: number,
    cz: number,
    ps: readonly Player[],
    n: number,
    tanks: number,
    hpMul: number,
    runnerChance: number,
    offset: number,
    tag = 1,
  ): void {
    const s = CONFIG.spawner;
    const min2 = s.minPlayerDist * s.minPlayerDist;
    const step = (Math.PI * 2) / Math.max(1, n);
    // 坦克平均分散在包圍圈上（例如 2 隻就每隔半圈一隻）
    const tankEvery = tanks > 0 ? n / tanks : Infinity;
    let nextTank = 0;
    for (let k = 0; k < n; k++) {
      let kind = Math.random() < runnerChance ? RUNNER : NORMAL;
      if (k >= nextTank && tanks > 0) {
        kind = TANK;
        nextTank += tankEvery;
      }
      const rad = CONFIG.enemy.radius * CONFIG.enemy.kinds[kind].scale;
      // 從包圍圈半徑開始，若太靠近任何隊友或在建築裡就往外推；整條射線都被擋住時換相鄰角度再試
      let x = 0;
      let z = 0;
      let ok = false;
      for (let j = 0; j < 4 && !ok; j++) {
        const a = offset + k * step + (j === 0 ? 0 : (Math.random() - 0.5) * step);
        for (let r = s.waveRadius; r <= s.waveRadius + 36; r += 1.5) {
          x = cx + Math.sin(a) * r;
          z = cz + Math.cos(a) * r;
          if (this.nearest2(x, z, ps) < min2) continue; // 避開所有隊友畫面
          if (this.chunks.isBlocked(x, z, rad + 0.2)) continue;
          if (this.flow && !this.flow.isReachable(x, z)) continue; // 被建築圍住的死角

          ok = true;
          break;
        }
      }
      if (!ok) continue;
      if (!this.makeRoom(ps)) {
        this.stats.skippedFull++;
        return;
      }
      this.enemies.spawn(x, z, CHASE, hpMul, kind, tag);
      this.stats.waveSpawned++;
      if (kind === TANK) this.stats.tanksSpawned++;
    }
  }

  /** 2:00 起屍潮額外刷新巨石巨屍（遵守場上同時存活上限，並避開所有隊友畫面） */
  private spawnBehemoths(time: number, p: Player, ps: readonly Player[], diff: DifficultyParams): void {
    const s = CONFIG.spawner;
    const min2 = s.minPlayerDist * s.minPlayerDist;
    const offset = Math.random() * Math.PI * 2;
    const bh = CONFIG.behemoth;
    const quota = this.behemothQuotaAt(time);
    const room = Math.max(0, Math.min(bh.maxAlive, bh.hardMax) - this.enemies.countByKind(BEHEMOTH));
    const toSpawn = Math.min(quota, room);
    if (toSpawn > 0) {
      const bRad = CONFIG.enemy.radius * CONFIG.enemy.kinds[BEHEMOTH].scale;
      const bOffset = offset + Math.PI / Math.max(2, toSpawn);
      const bStep = (Math.PI * 2) / toSpawn;
      for (let b = 0; b < toSpawn; b++) {
        let bx = 0;
        let bz = 0;
        let ok = false;
        for (let j = 0; j < 8 && !ok; j++) {
          const a = bOffset + b * bStep + (j === 0 ? 0 : (Math.random() - 0.5) * 0.9);
          for (let r = s.waveRadius; r <= s.waveRadius + 36; r += 1.5) {
            bx = p.x + Math.sin(a) * r;
            bz = p.z + Math.cos(a) * r;
            if (this.nearest2(bx, bz, ps) < min2) continue; // 避開所有隊友畫面
            if (this.chunks.isBlocked(bx, bz, bRad + 0.3)) continue;
            if (this.flow && !this.flow.isReachable(bx, bz)) continue;
            ok = true;
            break;
          }
        }
        if (!ok) continue;
        if (!this.makeRoom(ps)) {
          this.stats.skippedFull++;
          break;
        }
        this.enemies.spawn(bx, bz, CHASE, diff.hpMul * this.behemothHpMul, BEHEMOTH, true);
        this.stats.waveSpawned++;
        this.stats.behemothsSpawned++;
        this.lastWaveHadBehemoth = true;
      }
    }
  }

  private processChunks(time: number, ps: readonly Player[], diff: DifficultyParams): void {
    if (this.pending.length === 0) return;
    const opening = time < 1;
    for (let k = 0; k < this.pending.length; k += 2) {
      const cx = this.pending[k];
      const cz = this.pending[k + 1];
      // 有玩家站在裡面的區塊不刷
      let occupied = false;
      for (const p of ps) {
        const [pcx, pcz] = ChunkManager.chunkOf(p.x, p.z);
        if (cx === pcx && cz === pcz) occupied = true;
      }
      if (occupied) continue;
      this.spawnInChunk(cx, cz, time, ps, diff, opening);
    }
    this.pending.length = 0;
  }

  /** 巨石巨屍血量倍率（多人模式依人數提高，Game 設定） */
  behemothHpMul = 1;

  /** (x, z) 離最近的玩家的距離平方 */
  private nearest2(x: number, z: number, ps: readonly Player[]): number {
    let best = Infinity;
    for (const p of ps) {
      const dx = x - p.x;
      const dz = z - p.z;
      const d = dx * dx + dz * dz;
      if (d < best) best = d;
    }
    return best;
  }

  /** 移除離所有玩家都太遠的殭屍（相當於所在區塊已被回收）。不掉寶石、不算擊殺。 */
  despawnFar(ps: readonly Player[]): void {
    const e = this.enemies;
    const d2max = CONFIG.enemy.despawnDist ** 2;
    for (let i = e.count - 1; i >= 0; i--) {
      if (e.horde[i]) continue; // 屍潮殭屍追到死，不回收
      if (this.nearest2(e.x[i], e.z[i], ps) > d2max) {
        e.remove(i);
        this.stats.despawned++;
      }
    }
  }

  private spawnInChunk(
    cx: number,
    cz: number,
    time: number,
    p: readonly Player[],
    diff: DifficultyParams,
    opening: boolean,
  ): void {
    const s = CONFIG.spawner;
    const key = `${cx},${cz}`;
    const last = this.lastSpawnAt.get(key);
    if (last !== undefined && time - last < s.chunkCooldown) return;
    this.remember(key, time);

    // chunkMin～chunkMax：上限不先取整，小數部分讓多刷一隻的機率隨時間慢慢變大，數量平滑成長、不會整數跳階
    const lo = Math.min(s.chunkMin, diff.chunkMax);
    let n = lo + Math.floor(Math.random() * (diff.chunkMax - lo + 1));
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
  private makeRoom(ps: readonly Player[]): boolean {
    const e = this.enemies;
    if (e.count < e.max) return true;
    const min2 = CONFIG.enemy.cullMinDist ** 2;
    const margin = CONFIG.spawner.offscreenMarginNdc;
    let best = -1;
    let bestScore = -1;
    for (let i = 0; i < e.count; i++) {
      if (e.horde[i]) continue; // 屍潮殭屍追到死，不清除
      const d2 = this.nearest2(e.x[i], e.z[i], ps);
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

  private randomPointInChunk(cx: number, cz: number, p: readonly Player[]): boolean {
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

  private pointNear(x: number, z: number, p: readonly Player[]): boolean {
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

  private valid(x: number, z: number, ps: readonly Player[]): boolean {
    const s = CONFIG.spawner;
    // 只看距離、不看鏡頭：minPlayerDist 已大於正常鏡頭看得到的最遠處，除錯縮放也不影響刷怪
    if (this.nearest2(x, z, ps) < s.minPlayerDist ** 2) return false;
    if (this.chunks.isBlocked(x, z, CONFIG.enemy.radius + 0.2)) return false;
    // 被建築完全圍住、走不到奶蛙的死角不刷（流場還沒算好或超出範圍時不擋）
    return !this.flow || this.flow.isReachable(x, z);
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
