import { CONFIG } from '../config';
import type { ProjectileSystem } from '../entities/ProjectileSystem';

/** 主武器：奶泡彈。給它方向和「要不要開火」，它負責冷卻與發射。 */
export class MilkShot {
  private cooldown = 0;

  /** owner：誰射的（0 = 奶蛙、1 = 粉色夥伴），決定曳光彈顏色 */
  constructor(private readonly owner = 0) {}

  /** 執行期數值：由 Abilities.recomputeStats 根據能力等級重算 */
  readonly stats = {
    interval: CONFIG.milkShot.interval as number,
    speed: CONFIG.milkShot.speed as number,
    life: CONFIG.milkShot.life as number,
    damage: CONFIG.milkShot.damage as number,
    shots: 1, // 每次發射幾顆（散射）
    pierce: 0, // 每顆可穿透幾隻
  };

  reset(): void {
    this.cooldown = 0;
  }

  update(
    dt: number,
    firing: boolean,
    fromX: number,
    fromZ: number,
    dirX: number,
    dirZ: number,
    projectiles: ProjectileSystem,
    /** 起點沿射擊方向再往前推多少；從槍口發射時為 0 */
    off: number = CONFIG.milkShot.spawnOffset,
  ): boolean {
    if (this.cooldown > 0) this.cooldown -= dt;
    if (!firing || this.cooldown > 0) return false;

    const s = this.stats;
    // 散射：以瞄準方向為中心，左右對稱展開
    const spread = CONFIG.projectile.spreadRad;
    const base = Math.atan2(dirX, dirZ);
    for (let k = 0; k < s.shots; k++) {
      const a = base + (k - (s.shots - 1) / 2) * spread;
      const dx = Math.sin(a);
      const dz = Math.cos(a);
      projectiles.spawn(fromX + dx * off, fromZ + dz * off, dx, dz, s.speed, s.life, s.damage, s.pierce, this.owner);
    }
    this.cooldown += s.interval;
    return true;
  }
}
