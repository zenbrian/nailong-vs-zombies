import type * as THREE from 'three';
import { CONFIG } from '../config';
import { createIntent } from '../input/MoveIntent';
import type { SpatialHash } from '../systems/SpatialHash';
import { MilkShot } from '../weapons/MilkShot';
import type { ChunkManager } from '../world/ChunkManager';
import type { EnemySystem } from './EnemySystem';
import type { ParticleSystem } from './ParticleSystem';
import { Player } from './Player';
import type { PlayerModel } from './PlayerModel';
import type { ProjectileSystem } from './ProjectileSystem';

/**
 * 金卡「奶粉！」的粉色奶蛙夥伴。
 * - 身體直接用 Player（走路、奔跑、持槍動作、撞牆滑動都沿用），由這裡給它移動指令與瞄準方向
 * - 跟在奶蛙側後方；落後就跑，卡太遠就瞬移回來
 * - 自動瞄準射程內最近的殭屍；主武器數值每步從奶蛙複製，只有傷害打折
 * - 不會受傷，殭屍也不會追它（EnemySystem 只追奶蛙）
 */
export class Buddy {
  readonly body: Player;
  readonly gun = new MilkShot(1);
  active = false;

  private readonly intent = createIntent();
  /** 跟隨點的方向：奶蛙最近一次移動的方向（站著不動時保持不變，夥伴才不會亂晃） */
  private followX = 0;
  private followZ = 1;
  private retargetTimer = 0;
  private targetId = 0; // 0 = 沒有目標
  private targetIdx = -1;
  private readonly buf = new Int32Array(512);

  constructor(scene: THREE.Scene, model: PlayerModel | null) {
    this.body = new Player(scene, model);
    this.body.godMode = true;
    this.body.stats.runFree = true;
    this.body.root.visible = false;
  }

  /** 開局預先編譯 shader 用：暫時顯示 */
  setVisibleForPrecompile(on: boolean): void {
    this.body.root.visible = on || this.active;
  }

  /** 選到卡片：在奶蛙身邊出場 */
  spawn(px: number, pz: number, chunks: ChunkManager): void {
    this.active = true;
    this.body.reset();
    this.gun.reset();
    this.targetId = 0;
    this.targetIdx = -1;
    this.place(px, pz, chunks);
    this.body.root.visible = true;
  }

  reset(): void {
    this.active = false;
    this.body.reset();
    this.gun.reset();
    this.targetId = 0;
    this.targetIdx = -1;
    this.body.root.visible = false;
  }

  /**
   * 每個邏輯步呼叫（奶蛙移動之後、子彈判定之前）。
   * 有開槍時回傳 true，並把槍口位置寫進 muzzleOut（給 Game 畫火光）。
   */
  update(
    dt: number,
    player: Player,
    playerGun: MilkShot,
    enemies: EnemySystem,
    hash: SpatialHash,
    chunks: ChunkManager,
    projectiles: ProjectileSystem,
    particles: ParticleSystem,
    muzzleOut: { x: number; z: number; dx: number; dz: number },
  ): boolean {
    const c = CONFIG.specialUpgrades.buddy;
    const b = this.body;

    // 主武器：跟主角的彈藥升級同步（含所有普通卡、狙擊、狂暴），只有傷害、射速打折
    const src = playerGun.stats;
    const s = this.gun.stats;
    s.interval = src.interval * c.intervalMul;
    s.speed = src.speed;
    s.life = Math.max(0.7, src.life);
    s.shots = Math.min(src.shots, 5);
    s.baseShots = Math.min(src.baseShots, s.shots);
    s.repeatHitMul = src.repeatHitMul;
    s.pierce = src.pierce;
    // 霰彈（錐形張角固定）顆數被截到 5 顆時，等比例放大間距，維持同樣的錐形
    s.spreadRad =
      src.baseShots > 1 && src.shots > s.shots && s.shots > 1
        ? (src.spreadRad * (src.shots - 1)) / (s.shots - 1)
        : src.spreadRad;
    s.randomSpread = src.randomSpread;
    s.knockbackMul = src.knockbackMul;
    s.damage = src.damage * c.damageMul;
    // 速度比奶蛙快一點才追得上（奶蛙的移動速度升級也會跟著）
    b.stats.walkSpeed = player.stats.walkSpeed * c.speedMul;
    b.stats.runSpeed = player.stats.runSpeed * c.speedMul;

    // ── 跟隨 ──
    if (player.moveX !== 0 || player.moveZ !== 0) {
      this.followX = player.moveX;
      this.followZ = player.moveZ;
    }
    const sx = player.x - this.followX * c.slotBack - this.followZ * c.slotSide;
    const sz = player.z - this.followZ * c.slotBack + this.followX * c.slotSide;
    const dx = sx - b.x;
    const dz = sz - b.z;
    const d = Math.hypot(dx, dz);
    if (Math.hypot(player.x - b.x, player.z - b.z) > c.teleportDist) {
      // 卡在牆後、被甩太遠：閃一下瞬移回奶蛙身邊
      particles.sparkle(b.x, 1.0, b.z, c.color);
      this.place(player.x, player.z, chunks);
      particles.sparkle(b.x, 1.0, b.z, c.color);
      this.intent.active = false;
    } else if (d > c.arriveDist) {
      this.intent.active = true;
      this.intent.x = dx / d;
      this.intent.z = dz / d;
      this.intent.run = d > c.runDist || (player.running && d > c.arriveDist * 3);
    } else {
      this.intent.active = false;
      this.intent.run = false;
    }

    // ── 瞄準：每隔一段時間找射程內最近的殭屍；目標死掉或跑遠就馬上重找 ──
    this.retargetTimer -= dt;
    let ti = this.findTarget(enemies);
    if (ti < 0 || this.retargetTimer <= 0) {
      this.retargetTimer = c.retargetEvery;
      ti = this.pickNearest(enemies, hash, b.x, b.z, c.aimRange);
    }
    let firing = false;
    let ax = 0;
    let az = 0;
    if (ti >= 0) {
      const ex = enemies.x[ti] - b.x;
      const ez = enemies.z[ti] - b.z;
      const len = Math.hypot(ex, ez);
      if (len > 0.01 && len < c.aimRange * 1.2) {
        firing = true;
        ax = ex / len;
        az = ez / len;
      }
    }
    b.setAim(firing, ax, az);
    b.update(dt, this.intent, chunks);

    // ── 射擊：從槍口發射（算法跟奶蛙一樣） ──
    let fromX = b.x;
    let fromZ = b.z;
    let off: number | undefined;
    if (b.hasGun && firing) {
      const m = b.muzzleLocal;
      fromX = b.x + m.x * az + m.z * ax;
      fromZ = b.z - m.x * ax + m.z * az;
      off = 0;
    }
    if (!this.gun.update(dt, firing, fromX, fromZ, ax, az, projectiles, off)) return false;
    b.onShot();
    const o = off ?? CONFIG.milkShot.spawnOffset;
    muzzleOut.x = fromX + ax * o;
    muzzleOut.z = fromZ + az * o;
    muzzleOut.dx = ax;
    muzzleOut.dz = az;
    return true;
  }

  render(alpha: number, frameDt: number): void {
    if (this.active) this.body.render(alpha, frameDt);
  }

  /** 放到 (x, z) 旁邊一點；被擋住就直接放在 (x, z) */
  private place(x: number, z: number, chunks: ChunkManager): void {
    const c = CONFIG.specialUpgrades.buddy;
    let px = x - this.followX * c.slotBack - this.followZ * c.slotSide;
    let pz = z - this.followZ * c.slotBack + this.followX * c.slotSide;
    if (chunks.isBlocked(px, pz, CONFIG.player.radius)) {
      px = x;
      pz = z;
    }
    this.body.teleport(px, pz);
  }

  /** 目前目標還活著的話回傳它的編號（swap-remove 會換編號，所以用 id 確認） */
  private findTarget(en: EnemySystem): number {
    if (this.targetId === 0) return -1;
    const i = this.targetIdx;
    if (i >= 0 && i < en.count && en.id[i] === this.targetId && en.hp[i] > 0) return i;
    this.targetId = 0;
    this.targetIdx = -1;
    return -1;
  }

  private pickNearest(en: EnemySystem, hash: SpatialHash, x: number, z: number, r: number): number {
    const n = hash.query(x, z, r, this.buf);
    let best = -1;
    let bestD = r * r;
    for (let k = 0; k < n; k++) {
      const i = this.buf[k];
      if (i >= en.count || en.hp[i] <= 0) continue;
      const ex = en.x[i] - x;
      const ez = en.z[i] - z;
      const d2 = ex * ex + ez * ez;
      if (d2 < bestD) {
        bestD = d2;
        best = i;
      }
    }
    this.targetIdx = best;
    this.targetId = best >= 0 ? en.id[best] : 0;
    return best;
  }
}
