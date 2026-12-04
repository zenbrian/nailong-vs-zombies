import * as THREE from 'three';
import { CONFIG } from '../config';
import { EnemySystem } from '../entities/EnemySystem';
import type { ParticleSystem } from '../entities/ParticleSystem';
import type { Player } from '../entities/Player';
import type { SpatialHash } from '../systems/SpatialHash';
import type { SynergyTier } from '../systems/Synergies';

const VISUAL_TIME = 0.35;
const MAX_SHATTERS = 12;

/**
 * 副武器：震波。每隔一段時間以奶蛙為中心造成範圍傷害，並把殭屍擊退。
 * 連動支援：【碎冰爆裂】（冰奶 + 震波）震波命中冰凍目標時炸開碎冰造成範圍爆發傷害。
 */
export class Shockwave {
  /** 由 Abilities.recomputeStats 設定；level = 0 代表還沒取得 */
  readonly stats = {
    level: 0,
    cooldown: CONFIG.shockwave.cooldown as number,
    radius: CONFIG.shockwave.radius as number,
    damage: CONFIG.shockwave.damage as number,
  };

  private timer = 0;
  private visualT = 0;
  private readonly ring: THREE.Mesh;
  private readonly ringMat: THREE.MeshBasicMaterial;
  private readonly buf = new Int32Array(512);
  private readonly splashBuf = new Int32Array(128);
  private readonly shatterX = new Float32Array(MAX_SHATTERS);
  private readonly shatterZ = new Float32Array(MAX_SHATTERS);
  private readonly shatterIdx = new Int32Array(MAX_SHATTERS);

  constructor(scene: THREE.Scene) {
    this.ringMat = new THREE.MeshBasicMaterial({
      color: CONFIG.shockwave.color,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 64).rotateX(-Math.PI / 2), this.ringMat);
    this.ring.visible = false;
    scene.add(this.ring);
  }

  /** 開局預先編譯 shader 用：暫時讓光圈可見，編譯完再藏起來 */
  setVisibleForPrecompile(on: boolean): void {
    this.ring.visible = on;
  }

  reset(): void {
    this.timer = 0;
    this.visualT = 0;
    this.ring.visible = false;
  }

  update(
    dt: number,
    p: Player,
    enemies: EnemySystem,
    hash: SpatialHash,
    shatterTier: SynergyTier = 0,
    baseShotDamage = 10,
    iceSlow = 0,
    iceTime = 1.2,
    particles?: ParticleSystem,
  ): boolean {
    if (this.stats.level === 0) return false;
    this.timer -= dt;
    if (this.timer > 0) return false;
    this.timer = this.stats.cooldown;
    this.visualT = VISUAL_TIME;
    this.ringMat.color.setHex(
      shatterTier === 2 ? 0xb5f8ff : shatterTier === 1 ? 0x7ae8ff : CONFIG.shockwave.color,
    );

    let shatterCount = 0;
    const n = hash.query(p.x, p.z, this.stats.radius + EnemySystem.maxRadius + 0.3, this.buf);
    for (let q = 0; q < n; q++) {
      const i = this.buf[q];
      if (i >= enemies.count || enemies.hp[i] <= 0) continue;
      const dx = enemies.x[i] - p.x;
      const dz = enemies.z[i] - p.z;
      const d2 = dx * dx + dz * dz;
      const r = this.stats.radius + enemies.rad[i];
      if (d2 > r * r) continue;
      const d = Math.sqrt(d2) || 1;
      const wasChilled = shatterTier > 0 && enemies.chillT[i] > 0;
      enemies.hit(i, this.stats.damage, dx / d, dz / d, CONFIG.shockwave.knockback);
      if (wasChilled && shatterCount < MAX_SHATTERS) {
        this.shatterX[shatterCount] = enemies.x[i];
        this.shatterZ[shatterCount] = enemies.z[i];
        this.shatterIdx[shatterCount] = i;
        shatterCount++;
      }
    }

    // 【碎冰爆裂】：被冰奶減速的殭屍吃到震波後引爆冰霜碎片
    if (shatterCount > 0) {
      const blastR = shatterTier === 2 ? 3.0 : 2.2;
      const blastDmg = baseShotDamage * (shatterTier === 2 ? 2.4 : 1.4);
      const spreadR = 3.2;
      for (let s = 0; s < shatterCount; s++) {
        const sx = this.shatterX[s];
        const sz = this.shatterZ[s];
        const m = hash.query(sx, sz, Math.max(blastR, spreadR) + EnemySystem.maxRadius, this.splashBuf);
        let killedAny = enemies.hp[this.shatterIdx[s]] <= 0;
        for (let q = 0; q < m; q++) {
          const j = this.splashBuf[q];
          if (j >= enemies.count || enemies.hp[j] <= 0) continue;
          const dx = enemies.x[j] - sx;
          const dz = enemies.z[j] - sz;
          const rr = blastR + enemies.rad[j];
          if (dx * dx + dz * dz > rr * rr) continue;
          const d = Math.hypot(dx, dz) || 1;
          enemies.hit(j, blastDmg, dx / d, dz / d, 0.35);
          if (enemies.hp[j] <= 0) killedAny = true;
        }
        // 覺醒：碎冰炸死目標時，周圍殭屍連鎖染上冰奶
        if (shatterTier === 2 && killedAny && iceSlow > 0) {
          for (let q = 0; q < m; q++) {
            const j = this.splashBuf[q];
            if (j >= enemies.count || enemies.hp[j] <= 0) continue;
            const dx = enemies.x[j] - sx;
            const dz = enemies.z[j] - sz;
            const rr = spreadR + enemies.rad[j];
            if (dx * dx + dz * dz <= rr * rr) {
              enemies.applySlow(j, 1 - iceSlow, iceTime, 'ice');
            }
          }
        }
        if (s < 6) particles?.iceShatter(sx, sz, blastR, shatterTier === 2);
      }
    }

    return true;
  }

  render(px: number, pz: number, frameDt: number): void {
    if (this.visualT <= 0) {
      this.ring.visible = false;
      return;
    }
    this.visualT = Math.max(0, this.visualT - frameDt);
    const k = 1 - this.visualT / VISUAL_TIME; // 0 → 1
    this.ring.visible = true;
    this.ring.position.set(px, 0.05, pz);
    this.ring.scale.setScalar(0.3 + k * this.stats.radius);
    this.ringMat.opacity = 0.75 * (1 - k);
  }
}
