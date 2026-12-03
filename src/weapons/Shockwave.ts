import * as THREE from 'three';
import { CONFIG } from '../config';
import { EnemySystem } from '../entities/EnemySystem';
import type { Player } from '../entities/Player';
import type { SpatialHash } from '../systems/SpatialHash';

const VISUAL_TIME = 0.35;

/** 副武器：震波。每隔一段時間以奶蛙為中心造成範圍傷害，並把殭屍擊退。 */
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

  update(dt: number, p: Player, enemies: EnemySystem, hash: SpatialHash): boolean {
    if (this.stats.level === 0) return false;
    this.timer -= dt;
    if (this.timer > 0) return false;
    this.timer = this.stats.cooldown;
    this.visualT = VISUAL_TIME;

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
      enemies.hit(i, this.stats.damage, dx / d, dz / d, CONFIG.shockwave.knockback);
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
