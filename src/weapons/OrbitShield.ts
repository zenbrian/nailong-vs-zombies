import * as THREE from 'three';
import { CONFIG } from '../config';
import { EnemySystem } from '../entities/EnemySystem';
import type { Player } from '../entities/Player';
import type { SpatialHash } from '../systems/SpatialHash';

const MAX_ORBS = 8;

/** 副武器：環繞護盾。幾顆方塊繞著奶蛙轉，碰到殭屍就造成傷害（同一隻有命中冷卻）。 */
export class OrbitShield {
  /** 由 Abilities.recomputeStats 設定；count = 0 代表還沒取得 */
  readonly stats = { count: 0, damage: CONFIG.orbitShield.damage as number };

  private angle = 0;
  private prevAngle = 0;
  private readonly mesh: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private readonly buf = new Int32Array(64);

  constructor(scene: THREE.Scene) {
    const c = CONFIG.orbitShield;
    this.mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(c.size, c.size, c.size),
      new THREE.MeshLambertMaterial({ color: c.color, emissive: c.color, emissiveIntensity: 0.4 }),
      MAX_ORBS,
    );
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  update(dt: number, p: Player, enemies: EnemySystem, hash: SpatialHash): boolean {
    const n = Math.min(this.stats.count, MAX_ORBS);
    if (n === 0) return false;
    const c = CONFIG.orbitShield;
    this.prevAngle = this.angle;
    this.angle += c.angularSpeed * dt;

    let hitAny = false;
    const queryR = c.hitRadius + EnemySystem.maxRadius + 0.3;
    for (let k = 0; k < n; k++) {
      const a = this.angle + (k / n) * Math.PI * 2;
      const ox = p.x + Math.sin(a) * c.radius;
      const oz = p.z + Math.cos(a) * c.radius;
      const m = hash.query(ox, oz, queryR, this.buf);
      for (let q = 0; q < m; q++) {
        const i = this.buf[q];
        if (i >= enemies.count || enemies.hp[i] <= 0 || enemies.orbCooldown[i] > 0) continue;
        const dx = enemies.x[i] - ox;
        const dz = enemies.z[i] - oz;
        const hitR = c.hitRadius + enemies.rad[i];
        if (dx * dx + dz * dz > hitR * hitR) continue;
        // 往外推
        const ex = enemies.x[i] - p.x;
        const ez = enemies.z[i] - p.z;
        const el = Math.hypot(ex, ez) || 1;
        enemies.hit(i, this.stats.damage, ex / el, ez / el);
        enemies.orbCooldown[i] = c.hitCooldown;
        hitAny = true;
      }
    }
    return hitAny;
  }

  render(alpha: number, px: number, pz: number): void {
    const n = Math.min(this.stats.count, MAX_ORBS);
    this.mesh.count = n;
    if (n === 0) return;
    const c = CONFIG.orbitShield;
    const base = this.prevAngle + (this.angle - this.prevAngle) * alpha;
    const d = this.dummy;
    for (let k = 0; k < n; k++) {
      const a = base + (k / n) * Math.PI * 2;
      d.position.set(px + Math.sin(a) * c.radius, 0.6, pz + Math.cos(a) * c.radius);
      d.rotation.set(0, a * 2, Math.PI / 4);
      d.updateMatrix();
      this.mesh.setMatrixAt(k, d.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
