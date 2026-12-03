import type * as THREE from 'three';
import { CONFIG } from '../config';
import { EnemySystem } from '../entities/EnemySystem';
import type { Player } from '../entities/Player';
import type { SpatialHash } from '../systems/SpatialHash';
import { SPRITE, SpriteBatch } from '../world/sprites';

/** 一次放電最多畫幾段（跳幾隻 × 每段幾節） */
const MAX_JUMPS = 12;
const MAX_SEGS = 64;
const RGB = { r: 0, g: 0, b: 0 };

/**
 * 副武器：連鎖閃電。每隔一段時間電奶蛙附近最近的殭屍，再跳到附近還沒電過的下一隻。
 * 省效能：沒有粒子、沒有新模型；整道閃電是幾條拉長的發光看板（1 次 draw call），
 * 每段切成幾節隨機鋸齒，0.14 秒就消失。
 */
export class ChainLightning {
  /** 由 Abilities.recomputeStats 設定；level = 0 代表還沒取得 */
  readonly stats = {
    level: 0,
    cooldown: CONFIG.chainLightning.cooldown as number,
    jumps: CONFIG.chainLightning.jumps as number,
    damage: CONFIG.chainLightning.damage as number,
  };

  private timer = 0;
  private readonly buf = new Int32Array(256);
  /** 這次放電電過的殭屍 id（避免來回跳同一隻） */
  private readonly hitIds = new Uint32Array(MAX_JUMPS);
  /** 閃電經過的點（奶蛙 → 第 1 隻 → 第 2 隻…），畫面用 */
  private readonly ptsX = new Float32Array(MAX_JUMPS + 1);
  private readonly ptsZ = new Float32Array(MAX_JUMPS + 1);
  private ptsN = 0;
  private visualT = 0;
  private readonly sprites: SpriteBatch;

  constructor(scene: THREE.Scene) {
    this.sprites = new SpriteBatch(scene, MAX_SEGS, 22, true);
  }

  reset(): void {
    this.timer = 0;
    this.visualT = 0;
    this.ptsN = 0;
    this.sprites.commit(0);
  }

  /** 回傳這一步電到幾隻（0 = 沒放電） */
  update(dt: number, p: Player, enemies: EnemySystem, hash: SpatialHash): number {
    if (this.stats.level === 0) return 0;
    this.timer -= dt;
    if (this.timer > 0) return 0;
    const c = CONFIG.chainLightning;

    // 第一下：離奶蛙最近的殭屍；附近沒有就等一下再試（不浪費冷卻）
    let cur = this.nearest(p.x, p.z, c.range, enemies, hash, 0);
    if (cur < 0) {
      this.timer = 0.2;
      return 0;
    }
    this.timer = this.stats.cooldown;
    this.ptsX[0] = p.x;
    this.ptsZ[0] = p.z;
    this.ptsN = 1;
    const jumps = Math.min(this.stats.jumps, MAX_JUMPS);
    let hits = 0;
    let fromX = p.x;
    let fromZ = p.z;
    while (cur >= 0 && hits < jumps) {
      const ex = enemies.x[cur];
      const ez = enemies.z[cur];
      const dx = ex - fromX;
      const dz = ez - fromZ;
      const d = Math.hypot(dx, dz) || 1;
      enemies.hit(cur, this.stats.damage, dx / d, dz / d, c.knockback);
      this.hitIds[hits++] = enemies.id[cur];
      this.ptsX[this.ptsN] = ex;
      this.ptsZ[this.ptsN] = ez;
      this.ptsN++;
      fromX = ex;
      fromZ = ez;
      cur = hits < jumps ? this.nearest(ex, ez, c.jumpRange, enemies, hash, hits) : -1;
    }
    this.visualT = c.life;
    return hits;
  }

  /** 找 (x, z) 附近 r 以內、這次還沒電過的最近殭屍；找不到回傳 -1 */
  private nearest(x: number, z: number, r: number, en: EnemySystem, hash: SpatialHash, used: number): number {
    const n = hash.query(x, z, r + EnemySystem.maxRadius, this.buf);
    let best = -1;
    let bestD2 = r * r;
    for (let q = 0; q < n; q++) {
      const i = this.buf[q];
      if (i >= en.count || en.hp[i] <= 0) continue;
      const id = en.id[i];
      let seen = false;
      for (let k = 0; k < used; k++) if (this.hitIds[k] === id) seen = true;
      if (seen) continue;
      const dx = en.x[i] - x;
      const dz = en.z[i] - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = i;
      }
    }
    return best;
  }

  /** 畫閃電：每一幀重新抖動鋸齒（看起來在閃），快消失時變細變淡 */
  render(frameDt: number, px: number, pz: number): void {
    if (this.visualT <= 0 || this.ptsN < 2) {
      this.sprites.commit(0);
      return;
    }
    const c = CONFIG.chainLightning;
    this.visualT = Math.max(0, this.visualT - frameDt);
    const k = Math.min(1, this.visualT / c.life); // 1 → 0
    // 起點跟著奶蛙（畫面插值後的位置）
    this.ptsX[0] = px;
    this.ptsZ[0] = pz;
    const tmp = RGB;
    hexToRgb(c.color, tmp);
    const y = c.height;
    const zig = Math.max(1, c.zigzag);
    let s = 0;
    for (let i = 0; i + 1 < this.ptsN && s < MAX_SEGS; i++) {
      const ax = this.ptsX[i];
      const az = this.ptsZ[i];
      const bx = this.ptsX[i + 1];
      const bz = this.ptsZ[i + 1];
      const dx = bx - ax;
      const dz = bz - az;
      const len = Math.hypot(dx, dz) || 1;
      // 垂直方向（在地面上）
      const nx = -dz / len;
      const nz = dx / len;
      let prevX = ax;
      let prevZ = az;
      for (let j = 1; j <= zig && s < MAX_SEGS; j++) {
        const t = j / zig;
        const off = j === zig ? 0 : (Math.random() - 0.5) * 2 * c.jitter;
        const qx = ax + dx * t + nx * off;
        const qz = az + dz * t + nz * off;
        const sx = qx - prevX;
        const sz = qz - prevZ;
        const sl = Math.hypot(sx, sz);
        this.sprites.set(s++, (prevX + qx) / 2, y, (prevZ + qz) / 2, sl + c.width * 0.3, c.width * (0.6 + 0.4 * k), 0,
          SPRITE.BOLT, true, sx, 0, sz, tmp.r, tmp.g, tmp.b, 0.5 + 0.5 * k);
        prevX = qx;
        prevZ = qz;
      }
    }
    this.sprites.commit(s);
  }
}

function hexToRgb(hex: number, out: { r: number; g: number; b: number }): void {
  out.r = ((hex >> 16) & 255) / 255;
  out.g = ((hex >> 8) & 255) / 255;
  out.b = (hex & 255) / 255;
}
