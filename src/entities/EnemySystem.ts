import * as THREE from 'three';
import { CONFIG } from '../config';
import { dampAngle } from '../core/math';
import type { SpatialHash } from '../systems/SpatialHash';
import type { Player } from './Player';

export const WANDER = 0;
export const CHASE = 1;

const WHITE = new THREE.Color(0xffffff);

/**
 * 殭屍：SoA 陣列 + 1 個 InstancedMesh。
 * 活著的殭屍永遠在 0..count-1；刪除時把最後一隻搬到空位。
 * 編號只在「一個邏輯步之內」穩定：刪除統一在 Game 的死亡 / 清除階段做。
 */
export class EnemySystem {
  readonly max = CONFIG.enemy.max;
  count = 0;

  readonly x: Float32Array;
  readonly z: Float32Array;
  private readonly px: Float32Array;
  private readonly pz: Float32Array;
  private readonly vx: Float32Array; // 本步想走的速度
  private readonly vz: Float32Array;
  private readonly sx: Float32Array; // 本步的分離位移
  private readonly sz: Float32Array;
  readonly hp: Float32Array;
  readonly state: Uint8Array;
  private readonly yaw: Float32Array;
  private readonly wanderX: Float32Array;
  private readonly wanderZ: Float32Array;
  private readonly wanderTimer: Float32Array;
  private readonly loseTimer: Float32Array;
  private readonly flash: Float32Array;
  private readonly phase: Float32Array; // 律動相位，讓每隻不同步
  /** 每隻殭屍的唯一編號（陣列位置會因刪除而變動，這個不會）；給子彈穿透時避免重複命中 */
  readonly id: Uint32Array;
  private nextId = 1;
  /** 環繞護盾的命中冷卻 */
  readonly orbCooldown: Float32Array;

  private readonly neighbors = new Int32Array(128);
  private readonly alertQueue: number[] = [];

  private readonly mesh: THREE.InstancedMesh;
  private readonly baseColor: THREE.Color;
  private readonly dummy = new THREE.Object3D();
  private animTime = 0;

  constructor(scene: THREE.Scene) {
    const n = this.max;
    this.x = new Float32Array(n);
    this.z = new Float32Array(n);
    this.px = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vz = new Float32Array(n);
    this.sx = new Float32Array(n);
    this.sz = new Float32Array(n);
    this.hp = new Float32Array(n);
    this.state = new Uint8Array(n);
    this.yaw = new Float32Array(n);
    this.wanderX = new Float32Array(n);
    this.wanderZ = new Float32Array(n);
    this.wanderTimer = new Float32Array(n);
    this.loseTimer = new Float32Array(n);
    this.flash = new Float32Array(n);
    this.phase = new Float32Array(n);
    this.id = new Uint32Array(n);
    this.orbCooldown = new Float32Array(n);

    const e = CONFIG.enemy;
    const geo = new THREE.BoxGeometry(e.size, e.size, e.size);
    geo.translate(0, e.size / 2, 0); // 原點在腳底，律動以腳為支點
    this.baseColor = new THREE.Color(e.color);
    this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0xffffff }), n);
    for (let i = 0; i < n; i++) this.mesh.setColorAt(i, this.baseColor);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  reset(): void {
    this.count = 0;
    this.mesh.count = 0;
  }

  countByState(s: number): number {
    let c = 0;
    for (let i = 0; i < this.count; i++) if (this.state[i] === s) c++;
    return c;
  }

  spawn(x: number, z: number, state: number, hpMul: number): boolean {
    if (this.count >= this.max) return false;
    const i = this.count++;
    this.x[i] = this.px[i] = x;
    this.z[i] = this.pz[i] = z;
    this.vx[i] = this.vz[i] = 0;
    // 取整數（無條件捨去）：避免 10.2 血這種「差一點點就要多打一發」的情況
    this.hp[i] = Math.max(1, Math.floor(CONFIG.enemy.hp * hpMul));
    this.state[i] = state;
    this.yaw[i] = Math.random() * Math.PI * 2;
    this.wanderTimer[i] = 0;
    this.loseTimer[i] = 0;
    this.flash[i] = 0;
    this.phase[i] = Math.random() * Math.PI * 2;
    this.id[i] = this.nextId++;
    this.orbCooldown[i] = 0;
    return true;
  }

  remove(i: number): void {
    const l = --this.count;
    if (i === l) return;
    this.x[i] = this.x[l];
    this.z[i] = this.z[l];
    this.px[i] = this.px[l];
    this.pz[i] = this.pz[l];
    this.vx[i] = this.vx[l];
    this.vz[i] = this.vz[l];
    this.hp[i] = this.hp[l];
    this.state[i] = this.state[l];
    this.yaw[i] = this.yaw[l];
    this.wanderX[i] = this.wanderX[l];
    this.wanderZ[i] = this.wanderZ[l];
    this.wanderTimer[i] = this.wanderTimer[l];
    this.loseTimer[i] = this.loseTimer[l];
    this.flash[i] = this.flash[l];
    this.phase[i] = this.phase[l];
    this.id[i] = this.id[l];
    this.orbCooldown[i] = this.orbCooldown[l];
  }

  /** 受擊：扣血、閃白、擊退，並立刻進入追擊 */
  hit(i: number, damage: number, dirX: number, dirZ: number, knockback: number = CONFIG.enemy.knockback): void {
    const e = CONFIG.enemy;
    this.hp[i] -= damage;
    this.flash[i] = e.flashTime;
    this.x[i] += dirX * knockback;
    this.z[i] += dirZ * knockback;
    if (this.state[i] !== CHASE) this.becomeChase(i);
  }

  /**
   * 一個邏輯步：狀態切換 → 想走的速度 → 分離力 → 套用位移 → 推開奶蛙 / 接觸傷害。
   * hash 必須是這一步開頭用目前位置建好的。
   */
  update(dt: number, p: Player, hash: SpatialHash): void {
    const e = CONFIG.enemy;
    const n = this.count;
    const detect2 = e.detectRadius * e.detectRadius;
    const giveUp2 = e.giveUpRadius * e.giveUpRadius;
    const r2 = e.radius * 2;
    const r2sq = r2 * r2;
    this.alertQueue.length = 0;

    // ── 1. 狀態、想走的速度、分離力（全部用移動前的位置算） ──
    for (let i = 0; i < n; i++) {
      const dx = p.x - this.x[i];
      const dz = p.z - this.z[i];
      const d2 = dx * dx + dz * dz;

      if (this.state[i] === WANDER) {
        if (d2 < detect2) this.becomeChase(i);
      } else if (d2 > giveUp2) {
        this.loseTimer[i] += dt;
        if (this.loseTimer[i] > e.giveUpTime) {
          this.state[i] = WANDER;
          this.wanderTimer[i] = 0;
        }
      } else {
        this.loseTimer[i] = 0;
      }

      if (this.state[i] === CHASE) {
        const d = Math.sqrt(d2) || 1;
        this.vx[i] = (dx / d) * e.speed;
        this.vz[i] = (dz / d) * e.speed;
      } else {
        this.wanderTimer[i] -= dt;
        if (this.wanderTimer[i] <= 0) {
          this.wanderTimer[i] = e.wanderChangeMin + Math.random() * (e.wanderChangeMax - e.wanderChangeMin);
          if (Math.random() < e.wanderIdleChance) {
            this.wanderX[i] = 0;
            this.wanderZ[i] = 0;
          } else {
            const a = Math.random() * Math.PI * 2;
            this.wanderX[i] = Math.sin(a);
            this.wanderZ[i] = Math.cos(a);
          }
        }
        const s = e.speed * e.wanderSpeedMul;
        this.vx[i] = this.wanderX[i] * s;
        this.vz[i] = this.wanderZ[i] * s;
      }

      // 分離：重疊越多推越大力；每隻最多看 maxNeighbors 個鄰居。
      // 另外，前方有同伴擋住時，去掉「往同伴身上擠」的速度分量，改成沿著同伴滑過去；
      // 否則幾百隻一起往內推，單靠互推擋不住，會擠成一團。
      let sx = 0;
      let sz = 0;
      let vx = this.vx[i];
      let vz = this.vz[i];
      const k = hash.query(this.x[i], this.z[i], r2, this.neighbors);
      let used = 0;
      for (let m = 0; m < k && used < e.maxNeighbors; m++) {
        const j = this.neighbors[m];
        if (j === i) continue;
        const ox = this.x[i] - this.x[j];
        const oz = this.z[i] - this.z[j];
        const od2 = ox * ox + oz * oz;
        if (od2 >= r2sq) continue;
        used++;
        if (od2 < 1e-6) {
          // 完全重疊：隨便挑個方向推開
          sx += (i < j ? 1 : -1) * r2 * 0.5;
          continue;
        }
        const od = Math.sqrt(od2);
        const nx = ox / od; // 從同伴指向自己
        const nz = oz / od;
        const overlap = r2 - od;
        sx += nx * overlap;
        sz += nz * overlap;
        const into = -(vx * nx + vz * nz); // 速度朝同伴的分量
        if (into > 0) {
          vx += nx * into;
          vz += nz * into;
        }
      }
      this.vx[i] = vx;
      this.vz[i] = vz;
      sx *= e.separation * 0.5; // 兩邊各負責一半
      sz *= e.separation * 0.5;
      const sl2 = sx * sx + sz * sz;
      const cap = e.maxSeparationStep;
      if (sl2 > cap * cap) {
        const k2 = cap / Math.sqrt(sl2);
        sx *= k2;
        sz *= k2;
      }
      this.sx[i] = sx;
      this.sz[i] = sz;
    }

    // 被同伴叫去追的（只在這一步新進入追擊的殭屍附近找）
    this.processAlerts(hash, p);

    // ── 2. 套用位移、推開奶蛙、接觸傷害 ──
    const pr = e.radius + CONFIG.player.radius;
    const pr2 = pr * pr;
    const hit2 = (pr + 0.05) * (pr + 0.05);
    for (let i = 0; i < n; i++) {
      this.px[i] = this.x[i];
      this.pz[i] = this.z[i];
      this.x[i] += this.vx[i] * dt + this.sx[i];
      this.z[i] += this.vz[i] * dt + this.sz[i];

      const ox = this.x[i] - p.x;
      const oz = this.z[i] - p.z;
      const od2 = ox * ox + oz * oz;
      if (od2 < hit2) p.takeDamage(e.contactDamage);
      if (od2 < pr2 && od2 > 1e-6) {
        // 奶蛙不會被推動；殭屍貼著奶蛙外圈
        const od = Math.sqrt(od2);
        this.x[i] = p.x + (ox / od) * pr;
        this.z[i] = p.z + (oz / od) * pr;
      }

      const sp2 = this.vx[i] * this.vx[i] + this.vz[i] * this.vz[i];
      if (sp2 > 0.01) this.yaw[i] = dampAngle(this.yaw[i], Math.atan2(this.vx[i], this.vz[i]), 8, dt);
      if (this.flash[i] > 0) this.flash[i] -= dt;
      if (this.orbCooldown[i] > 0) this.orbCooldown[i] -= dt;
    }
  }

  private becomeChase(i: number): void {
    this.state[i] = CHASE;
    this.loseTimer[i] = 0;
    this.alertQueue.push(i);
  }

  private processAlerts(hash: SpatialHash, p: Player): void {
    const ar = CONFIG.enemy.alertRadius;
    const ar2 = ar * ar;
    const speed = CONFIG.enemy.speed;
    // 連鎖呼叫最多跑一輪，避免一步之內整片殭屍全醒
    const len = this.alertQueue.length;
    for (let q = 0; q < len; q++) {
      const i = this.alertQueue[q];
      const k = hash.query(this.x[i], this.z[i], ar, this.neighbors);
      for (let m = 0; m < k; m++) {
        const j = this.neighbors[m];
        if (this.state[j] !== WANDER) continue;
        const dx = this.x[j] - this.x[i];
        const dz = this.z[j] - this.z[i];
        if (dx * dx + dz * dz > ar2) continue;
        this.state[j] = CHASE;
        this.loseTimer[j] = 0;
        // 本步已經算好閒晃速度了，改成朝奶蛙追
        const px = p.x - this.x[j];
        const pz = p.z - this.z[j];
        const pd = Math.hypot(px, pz) || 1;
        this.vx[j] = (px / pd) * speed;
        this.vz[j] = (pz / pd) * speed;
      }
    }
  }

  render(alpha: number, frameDt: number): void {
    this.animTime += frameDt;
    const t = this.animTime;
    const d = this.dummy;
    for (let i = 0; i < this.count; i++) {
      const chase = this.state[i] === CHASE;
      const moving = chase || this.wanderX[i] !== 0 || this.wanderZ[i] !== 0;
      const amp = moving ? (chase ? 0.15 : 0.07) : 0;
      const freq = chase ? 10 : 5;
      const ph = t * freq + this.phase[i];
      d.position.set(
        this.px[i] + (this.x[i] - this.px[i]) * alpha,
        Math.abs(Math.sin(ph)) * amp,
        this.pz[i] + (this.z[i] - this.pz[i]) * alpha,
      );
      d.rotation.set(0, this.yaw[i], Math.sin(ph) * amp * 0.9);
      d.updateMatrix();
      this.mesh.setMatrixAt(i, d.matrix);
      this.mesh.setColorAt(i, this.flash[i] > 0 ? WHITE : this.baseColor);
    }
    this.mesh.count = this.count;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
