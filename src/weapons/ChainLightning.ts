import type * as THREE from 'three';
import { CONFIG } from '../config';
import { EnemySystem } from '../entities/EnemySystem';
import type { ParticleSystem } from '../entities/ParticleSystem';
import type { Player } from '../entities/Player';
import type { SpatialHash } from '../systems/SpatialHash';
import type { SynergyTier } from '../systems/Synergies';
import { SPRITE, SpriteBatch } from '../world/sprites';

/** 一次放電最多跳幾隻（含導電奶海額外跳數） */
const MAX_JUMPS = 16;
/** 同時最多呈現幾道閃電（slot 0 = 主閃電，slot 1..3 = 暴擊引雷） */
const MAX_ARCS = 4;
const MAX_SEGS = 144;
const RGB = { r: 0, g: 0, b: 0 };

interface ArcSlot {
  ptsX: Float32Array;
  ptsZ: Float32Array;
  ptsN: number;
  visualT: number;
  followPlayer: boolean;
  color: number;
}

/**
 * 副武器：連鎖閃電。每隔一段時間電奶蛙附近最近的殭屍，再跳到附近還沒電過的下一隻。
 * 連動支援：
 * - 【導電奶海】（連鎖閃電 + 奶漬）：電到潮濕殭屍時傷害暴增、多跳並引爆範圍電弧（覺醒附加麻痺定身）
 * - 【暴擊引雷】（暴擊 + 連鎖閃電）：主武器暴擊時從目標免費劈出金色微型連鎖閃電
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
  private critCd = 0;
  private nextCritSlot = 1;
  private readonly buf = new Int32Array(256);
  private readonly burstBuf = new Int32Array(128);
  /** 這次放電電過的殭屍 id（避免來回跳同一隻） */
  private readonly hitIds = new Uint32Array(MAX_JUMPS);
  private readonly arcs: ArcSlot[] = [];
  private readonly sprites: SpriteBatch;

  constructor(scene: THREE.Scene) {
    this.sprites = new SpriteBatch(scene, MAX_SEGS, 22, true);
    for (let i = 0; i < MAX_ARCS; i++) {
      this.arcs.push({
        ptsX: new Float32Array(MAX_JUMPS + 1),
        ptsZ: new Float32Array(MAX_JUMPS + 1),
        ptsN: 0,
        visualT: 0,
        followPlayer: i === 0,
        color: CONFIG.chainLightning.color,
      });
    }
  }

  reset(): void {
    this.timer = 0;
    this.critCd = 0;
    this.nextCritSlot = 1;
    for (const arc of this.arcs) {
      arc.visualT = 0;
      arc.ptsN = 0;
    }
    this.sprites.commit(0);
  }

  /** 回傳這一步電到幾隻（0 = 沒放電） */
  update(
    dt: number,
    p: Player,
    enemies: EnemySystem,
    hash: SpatialHash,
    conductTier: SynergyTier = 0,
    particles?: ParticleSystem,
  ): number {
    if (this.critCd > 0) this.critCd = Math.max(0, this.critCd - dt);
    if (this.stats.level === 0) return 0;
    this.timer -= dt;
    if (this.timer > 0) return 0;
    const c = CONFIG.chainLightning;

    // 第一下：離奶蛙最近的殭屍；附近沒有就等一下再試（不浪費冷卻）
    const first = this.nearest(p.x, p.z, c.range, enemies, hash, 0);
    if (first < 0) {
      this.timer = 0.2;
      return 0;
    }
    this.timer = this.stats.cooldown;
    return this.fireArc(
      this.arcs[0],
      p.x,
      p.z,
      first,
      this.stats.jumps,
      this.stats.damage,
      true,
      conductTier,
      enemies,
      hash,
      particles,
      c.color,
    );
  }

  /** 【暴擊引雷】主武器打出暴擊時，從目標殭屍免費劈出一道金色微型連鎖閃電 */
  triggerCritArc(
    fromIdx: number,
    enemies: EnemySystem,
    hash: SpatialHash,
    critTier: SynergyTier,
    conductTier: SynergyTier,
    particles?: ParticleSystem,
  ): boolean {
    if (critTier === 0 || this.stats.level === 0 || this.critCd > 0) return false;
    if (fromIdx < 0 || fromIdx >= enemies.count) return false;
    const c = CONFIG.chainLightning;
    const ox = enemies.x[fromIdx];
    const oz = enemies.z[fromIdx];
    this.hitIds[0] = enemies.id[fromIdx];
    const firstNext = this.nearest(ox, oz, c.jumpRange * 1.15, enemies, hash, 1);
    if (firstNext < 0) return false;

    this.critCd = critTier === 2 ? 0.14 : 0.25;
    const slot = this.arcs[this.nextCritSlot];
    this.nextCritSlot = this.nextCritSlot + 1 >= MAX_ARCS ? 1 : this.nextCritSlot + 1;
    const jumps = critTier === 2 ? 5 : 3;
    const dmg = this.stats.damage * (critTier === 2 ? 0.85 : 0.6);
    const hits = this.fireArc(
      slot,
      ox,
      oz,
      firstNext,
      jumps,
      dmg,
      false,
      conductTier,
      enemies,
      hash,
      particles,
      critTier === 2 ? 0xfff07a : 0xffd23f,
    );
    return hits > 0;
  }

  private fireArc(
    arc: ArcSlot,
    startX: number,
    startZ: number,
    firstIdx: number,
    baseJumps: number,
    baseDamage: number,
    followPlayer: boolean,
    conductTier: SynergyTier,
    enemies: EnemySystem,
    hash: SpatialHash,
    particles: ParticleSystem | undefined,
    defaultColor: number,
  ): number {
    const c = CONFIG.chainLightning;
    arc.ptsX[0] = startX;
    arc.ptsZ[0] = startZ;
    arc.ptsN = 1;
    arc.followPlayer = followPlayer;
    arc.color = defaultColor;

    let maxJumps = Math.min(baseJumps, MAX_JUMPS);
    let conductTriggered = 0;
    let hits = 0;
    let cur = firstIdx;
    let fromX = startX;
    let fromZ = startZ;

    while (cur >= 0 && hits < maxJumps) {
      const ex = enemies.x[cur];
      const ez = enemies.z[cur];
      const dx = ex - fromX;
      const dz = ez - fromZ;
      const d = Math.hypot(dx, dz) || 1;
      const isWet = conductTier > 0 && enemies.wetT[cur] > 0;

      let dmg = baseDamage;
      if (isWet) {
        dmg *= conductTier === 2 ? 1.9 : 1.5;
        if (conductTriggered === 0) {
          maxJumps = Math.min(MAX_JUMPS, maxJumps + (conductTier === 2 ? 3 : 2));
        }
        arc.color = conductTier === 2 ? 0xc2ffff : 0x6ff6ff;
      }

      enemies.hit(cur, dmg, dx / d, dz / d, c.knockback);
      if (isWet && conductTriggered < 3) {
        conductTriggered++;
        this.conductBurst(ex, ez, baseDamage, conductTier, enemies, hash, particles);
      }

      this.hitIds[hits++] = enemies.id[cur];
      arc.ptsX[arc.ptsN] = ex;
      arc.ptsZ[arc.ptsN] = ez;
      arc.ptsN++;
      fromX = ex;
      fromZ = ez;
      cur = hits < maxJumps ? this.nearest(ex, ez, c.jumpRange, enemies, hash, hits) : -1;
    }

    arc.visualT = c.life;
    return hits;
  }

  /** 【導電奶海】潮濕目標被劈中時，對周圍引爆範圍高壓電弧 */
  private conductBurst(
    x: number,
    z: number,
    baseDamage: number,
    tier: SynergyTier,
    enemies: EnemySystem,
    hash: SpatialHash,
    particles?: ParticleSystem,
  ): void {
    const r = tier === 2 ? 3.2 : 2.2;
    const splashDmg = baseDamage * (tier === 2 ? 0.9 : 0.65);
    const n = hash.query(x, z, r + EnemySystem.maxRadius, this.burstBuf);
    for (let q = 0; q < n; q++) {
      const j = this.burstBuf[q];
      if (j >= enemies.count || enemies.hp[j] <= 0) continue;
      const dx = enemies.x[j] - x;
      const dz = enemies.z[j] - z;
      const rr = r + enemies.rad[j];
      if (dx * dx + dz * dz > rr * rr) continue;
      const d = Math.hypot(dx, dz) || 1;
      enemies.hit(j, splashDmg, dx / d, dz / d, 0.08);
      if (tier === 2 && enemies.wetT[j] > 0) enemies.applyStun(j, 0.65);
    }
    particles?.electricBurst(x, z, r, tier === 2);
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
    const c = CONFIG.chainLightning;
    const y = c.height;
    const zig = Math.max(1, c.zigzag);
    const tmp = RGB;
    let s = 0;

    for (let a = 0; a < MAX_ARCS && s < MAX_SEGS; a++) {
      const arc = this.arcs[a];
      if (arc.visualT <= 0 || arc.ptsN < 2) continue;
      arc.visualT = Math.max(0, arc.visualT - frameDt);
      const k = Math.min(1, arc.visualT / c.life); // 1 → 0
      if (arc.followPlayer) {
        arc.ptsX[0] = px;
        arc.ptsZ[0] = pz;
      }
      hexToRgb(arc.color, tmp);
      const widthScale = arc.followPlayer ? 1 : 0.82;
      for (let i = 0; i + 1 < arc.ptsN && s < MAX_SEGS; i++) {
        const ax = arc.ptsX[i];
        const az = arc.ptsZ[i];
        const bx = arc.ptsX[i + 1];
        const bz = arc.ptsZ[i + 1];
        const dx = bx - ax;
        const dz = bz - az;
        const len = Math.hypot(dx, dz) || 1;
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
          this.sprites.set(
            s++,
            (prevX + qx) / 2,
            y,
            (prevZ + qz) / 2,
            sl + c.width * 0.3,
            c.width * widthScale * (0.6 + 0.4 * k),
            0,
            SPRITE.BOLT,
            true,
            sx,
            0,
            sz,
            tmp.r,
            tmp.g,
            tmp.b,
            0.5 + 0.5 * k,
          );
          prevX = qx;
          prevZ = qz;
        }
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
