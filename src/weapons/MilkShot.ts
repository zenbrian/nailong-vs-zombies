import { CONFIG } from '../config';
import type { ProjectileSystem } from '../entities/ProjectileSystem';

/** 主武器：奶泡彈（支援手槍、衝鋒槍、霰彈槍的射速、散布、彈丸數與擊退參數）。 */
export class MilkShot {
  private cooldown = 0;

  /** owner：誰射的（0 = 玩家、1 = 粉色夥伴），決定曳光彈顏色 */
  constructor(private readonly owner = 0) {}

  /** 執行期數值：由 Abilities.recomputeStats 根據角色武器與能力等級重算 */
  readonly stats = {
    interval: CONFIG.milkShot.interval as number,
    speed: CONFIG.milkShot.speed as number,
    life: CONFIG.milkShot.life as number,
    damage: CONFIG.milkShot.damage as number,
    shots: 1, // 每次發射幾顆（散射／霰彈丸數）
    baseShots: 1, // 武器原本的顆數（不含「散射」加的）；同一發打中同一隻時，前這幾顆算全傷害
    repeatHitMul: CONFIG.projectile.repeatHitMul as number, // 超過 baseShots 的重複命中傷害比例
    pierce: 0, // 每顆可穿透幾隻
    spreadRad: CONFIG.projectile.spreadRad as number, // 多發時每顆之間的基準夾角
    randomSpread: 0, // 單發隨機散布（衝鋒槍微抖、霰彈微隨機）
    knockbackMul: 1, // 命中擊退倍率（霰彈槍特別沉重）
    dmgGrowth: 1, // 升級後傷害是角色武器原本的幾倍（奶泡增量、狙擊、狂暴）；夥伴用
    rateGrowth: 1, // 升級後攻速是角色武器原本的幾倍（連發、狙擊、狂暴）；夥伴用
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
    // 散射：以瞄準方向為中心，左右對稱展開（並可疊加武器自然散布）
    const base = Math.atan2(dirX, dirZ);
    projectiles.beginVolley(s.baseShots, s.repeatHitMul);
    for (let k = 0; k < s.shots; k++) {
      const jitter = s.randomSpread > 0 ? (Math.random() * 2 - 1) * s.randomSpread : 0;
      const a = base + (k - (s.shots - 1) / 2) * s.spreadRad + jitter;
      const dx = Math.sin(a);
      const dz = Math.cos(a);
      projectiles.spawn(
        fromX + dx * off,
        fromZ + dz * off,
        dx,
        dz,
        s.speed,
        s.life,
        s.damage,
        s.pierce,
        this.owner,
        s.knockbackMul,
      );
    }
    this.cooldown += s.interval;
    return true;
  }
}
