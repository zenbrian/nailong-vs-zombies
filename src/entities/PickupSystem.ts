import * as THREE from 'three';
import { CONFIG } from '../config';
import type { ChunkManager } from '../world/ChunkManager';
import {
  boltGeometry,
  candyGeometry,
  heartGeometry,
  outlineMaterial,
  pixelMaterial,
  toonMaterial,
} from '../world/toon';
import type { Player } from './Player';

export const HEAL = 0;
export const ENERGY = 1;
export const CANDY = 2;
export type PickupType = typeof HEAL | typeof ENERGY | typeof CANDY;
const TYPES = 3;

/**
 * 掉落物：愛心（補血）、閃電（補能量）、奶糖（經驗＋貨幣），用卡通渲染（3 渲 2）呈現。
 *
 * 生成：
 * - 新載入的區塊各擲一次骰子，有機率在區塊內放愛心 / 閃電 / 奶糖各一個（同一區塊有冷卻）
 * - 殭屍死亡時有低機率掉落；坦克必掉奶糖
 *
 * 拾取：進入拾取範圍就被吸過來。愛心、閃電在滿血 / 滿能量時不會撿，留在地上等需要時再撿；奶糖一律撿。
 *
 * 上限：愛心＋閃電共用 pickup.max，奶糖另有 candy.max，奶糖再多也不會擠掉補給。
 *
 * 渲染：每種 3 個 InstancedMesh（本體、描邊、地面光圈），全部共 9 個 draw call。
 */
export class PickupSystem {
  readonly max = CONFIG.pickup.max + CONFIG.candy.max;
  count = 0;

  private readonly x: Float32Array;
  private readonly z: Float32Array;
  private readonly px: Float32Array;
  private readonly pz: Float32Array;
  private readonly type: Uint8Array;
  private readonly speed: Float32Array;
  private readonly magnet: Uint8Array;
  private readonly phase: Float32Array;
  /** 各種類目前的數量 */
  private readonly counts = [0, 0, 0];

  private readonly pending: number[] = [];
  private readonly lastSpawnAt = new Map<string, number>();

  private readonly bodies: THREE.InstancedMesh[] = [];
  private readonly outlines: THREE.InstancedMesh[] = [];
  private readonly rings: THREE.InstancedMesh[] = [];
  private readonly dummy = new THREE.Object3D();
  private animTime = 0;
  /** 稍微往後仰：俯瞰鏡頭能多看到一點正面 */
  private readonly spinTilt = CONFIG.pickup.spinTilt;

  constructor(scene: THREE.Scene, private readonly chunks: ChunkManager) {
    const n = this.max;
    this.x = new Float32Array(n);
    this.z = new Float32Array(n);
    this.px = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.type = new Uint8Array(n);
    this.speed = new Float32Array(n);
    this.magnet = new Uint8Array(n);
    this.phase = new Float32Array(n);

    const c = CONFIG.pickup;
    const cd = CONFIG.candy;
    const geos = [
      heartGeometry(c.size),
      boltGeometry(c.size),
      candyGeometry(cd.size, cd.palette, cd.tilt),
    ];
    const bodyMats = [toonMaterial(c.healColor), toonMaterial(c.energyColor), pixelMaterial()];
    const ringColors = [c.healColor, c.energyColor, cd.ringColor];
    const caps = [c.max, c.max, cd.max];
    const ringGeo = new THREE.RingGeometry(0.42, 0.62, 24).rotateX(-Math.PI / 2);
    const outlineMat = outlineMaterial(c.outlineColor);
    for (let t = 0; t < TYPES; t++) {
      const body = new THREE.InstancedMesh(geos[t], bodyMats[t], caps[t]);
      const outline = new THREE.InstancedMesh(geos[t], outlineMat, caps[t]);
      const ring = new THREE.InstancedMesh(
        ringGeo,
        new THREE.MeshBasicMaterial({ color: ringColors[t], transparent: true, opacity: 0.55, depthWrite: false }),
        caps[t],
      );
      for (const m of [body, outline, ring]) {
        m.count = 0;
        m.frustumCulled = false;
        scene.add(m);
      }
      this.bodies.push(body);
      this.outlines.push(outline);
      this.rings.push(ring);
    }

    chunks.onChunkActivated((cx, cz) => {
      if (this.enabled) this.pending.push(cx, cz);
    });
  }

  /** 多人模式的隊友端不自己生補給（補給都是房主生的，見 applyNet） */
  enabled = true;
  /** 目前在線人數（多人模式下依人數提高區塊愛心／閃電生成機率，單人為 1 不變） */
  playerCount = 1;

  /** 網路同步用：目前場上的補給（種類與位置） */
  get netType(): Uint8Array {
    return this.type;
  }
  get netX(): Float32Array {
    return this.x;
  }
  get netZ(): Float32Array {
    return this.z;
  }

  /** 隊友端：照房主送來的補給清單畫出來 */
  applyNet(n: number, types: Uint8Array, xs: Float32Array, zs: Float32Array): void {
    n = Math.min(n, this.max);
    this.counts.fill(0);
    for (let i = 0; i < n; i++) {
      const t = types[i];
      // 同一格是同種類、距離很近：當成同一顆，從原本的位置插值過去（吸過來時比較順）
      const same = i < this.count && this.type[i] === t && Math.abs(this.x[i] - xs[i]) < 1.5 && Math.abs(this.z[i] - zs[i]) < 1.5;
      this.px[i] = same ? this.x[i] : xs[i];
      this.pz[i] = same ? this.z[i] : zs[i];
      if (!same) this.phase[i] = (Math.abs(xs[i] * 7.3 + zs[i] * 3.1) % 6.283) || 0;
      this.x[i] = xs[i];
      this.z[i] = zs[i];
      this.type[i] = t;
      this.counts[t]++;
    }
    this.count = n;
  }

  reset(): void {
    this.count = 0;
    this.counts.fill(0);
    this.pending.length = 0;
    this.lastSpawnAt.clear();
    for (let t = 0; t < TYPES; t++) {
      this.bodies[t].count = this.outlines[t].count = this.rings[t].count = 0;
    }
  }

  countOf(t: PickupType): number {
    return this.counts[t];
  }

  spawn(t: PickupType, x: number, z: number): boolean {
    if (t === CANDY) {
      if (this.counts[CANDY] >= CONFIG.candy.max) return false;
    } else if (this.counts[HEAL] + this.counts[ENERGY] >= CONFIG.pickup.max) {
      return false;
    }
    const i = this.count++;
    this.counts[t]++;
    this.x[i] = this.px[i] = x;
    this.z[i] = this.pz[i] = z;
    this.type[i] = t;
    this.speed[i] = 0;
    this.magnet[i] = 0;
    this.phase[i] = Math.random() * Math.PI * 2;
    return true;
  }

  /** 在 (x, z) 周圍散開放 n 顆奶糖（避開建築）；回傳實際放了幾顆 */
  spawnCandies(n: number, x: number, z: number, radius: number = CONFIG.candy.scatter): number {
    let placed = 0;
    for (let k = 0; k < n; k++) {
      let cx = x;
      let cz = z;
      for (let r = 0; r < 4; r++) {
        // 平均分在一圈上，再加一點亂數，看起來像噴出來的
        const a = (k / n) * Math.PI * 2 + Math.random() * 0.8;
        const d = radius * (0.45 + Math.random() * 0.55);
        const tx = x + Math.sin(a) * d;
        const tz = z + Math.cos(a) * d;
        if (!this.chunks.isBlocked(tx, tz, 0.4)) {
          cx = tx;
          cz = tz;
          break;
        }
      }
      if (this.spawn(CANDY, cx, cz)) placed++;
    }
    return placed;
  }

  /** 殭屍死亡時呼叫：低機率掉閃電（愛心只在地圖上生成）；坦克必掉幾顆奶糖，其他殭屍低機率掉一顆 */
  onKill(x: number, z: number, isTank: boolean): void {
    const c = CONFIG.pickup;
    const cd = CONFIG.candy;
    const r = Math.random();
    if (r < c.killHealChance) this.spawn(HEAL, x, z);
    else if (r < c.killHealChance + c.killEnergyChance) this.spawn(ENERGY, x, z);
    if (isTank) {
      this.spawnCandies(cd.tankMin + Math.floor(Math.random() * (cd.tankMax - cd.tankMin + 1)), x, z);
    } else if (Math.random() < cd.killChance) {
      this.spawnCandies(1, x, z, 0.5);
    }
  }

  /**
   * 一個邏輯步：處理新區塊的隨機生成 → 吸附 → 拾取。
   * onCollect 回傳 true 代表真的用掉了（例如沒滿血）；回傳 false 就留在地上。
   */
  update(
    dt: number,
    time: number,
    ps: readonly Player[],
    onCollect: (t: PickupType, x: number, z: number, p: Player) => boolean,
  ): void {
    this.processChunks(time);

    const c = CONFIG.pickup;
    const collect2 = c.collectDist * c.collectDist;
    const despawn2 = c.despawnDist * c.despawnDist;
    for (let i = 0; i < this.count; i++) {
      this.px[i] = this.x[i];
      this.pz[i] = this.z[i];
      const t = this.type[i] as PickupType;
      // 找「用得到這顆」的玩家裡最近的那個（倒地的人不撿）；離所有玩家都太遠就回收
      let p: Player | null = null;
      let d2 = Infinity;
      let nearAny = Infinity;
      for (const q of ps) {
        const qx = q.x - this.x[i];
        const qz = q.z - this.z[i];
        const qd = qx * qx + qz * qz;
        if (qd < nearAny) nearAny = qd;
        if (q.downed) continue;
        const ok = t === HEAL ? q.hp < q.maxHp : t === ENERGY ? q.energy < q.maxEnergy : true;
        if (ok && qd < d2) {
          d2 = qd;
          p = q;
        }
      }
      if (nearAny > despawn2) {
        this.remove(i);
        i--;
        continue;
      }
      const useful = p !== null;
      if (p && d2 < collect2 && onCollect(t, this.x[i], this.z[i], p)) {
        this.remove(i);
        i--;
        continue;
      }
      // 用不到時不吸過來（避免一直黏在奶蛙身上）；用得到時進入範圍就吸
      if (!useful) {
        this.magnet[i] = 0;
        this.speed[i] = 0;
        continue;
      }
      const range = p!.stats.pickupRange;
      if (!this.magnet[i] && d2 < range * range) this.magnet[i] = 1;
      if (this.magnet[i]) {
        const dx = p!.x - this.x[i];
        const dz = p!.z - this.z[i];
        this.speed[i] = Math.min(c.magnetMaxSpeed, this.speed[i] + c.magnetAccel * dt);
        const d = Math.sqrt(d2);
        const step = Math.min(d, this.speed[i] * dt);
        this.x[i] += (dx / d) * step;
        this.z[i] += (dz / d) * step;
      }
    }
  }

  private processChunks(time: number): void {
    if (this.pending.length === 0) return;
    const c = CONFIG.pickup;
    const cd = CONFIG.candy;
    const size = CONFIG.world.chunkSize;
    for (let k = 0; k < this.pending.length; k += 2) {
      const cx = this.pending[k];
      const cz = this.pending[k + 1];
      const key = `${cx},${cz}`;
      const last = this.lastSpawnAt.get(key);
      if (last !== undefined && time - last < c.chunkCooldown) continue;
      this.lastSpawnAt.delete(key);
      this.lastSpawnAt.set(key, time);
      if (this.lastSpawnAt.size > 200) {
        const oldest = this.lastSpawnAt.keys().next().value;
        if (oldest !== undefined) this.lastSpawnAt.delete(oldest);
      }
      // 每種各擲一次；位置避開區塊邊緣與建築障礙
      const tryOne = (t: PickupType, chance: number): void => {
        if (Math.random() >= chance) return;
        for (let r = 0; r < 6; r++) {
          const x = (cx + (Math.random() - 0.5) * 0.8) * size;
          const z = (cz + (Math.random() - 0.5) * 0.8) * size;
          if (!this.chunks.isBlocked(x, z, 0.8)) {
            this.spawn(t, x, z);
            return;
          }
        }
      };
      const pc = CONFIG.multiplayer.scaling.pickupChance;
      const pkMul = pc[Math.max(0, Math.min(pc.length - 1, this.playerCount - 1))];
      tryOne(HEAL, Math.min(1, c.chunkHealChance * pkMul));
      tryOne(ENERGY, Math.min(1, c.chunkEnergyChance * pkMul));
      tryOne(CANDY, cd.chunkChance);
    }
    this.pending.length = 0;
  }

  private remove(i: number): void {
    this.counts[this.type[i]]--;
    const l = --this.count;
    if (i === l) return;
    this.x[i] = this.x[l];
    this.z[i] = this.z[l];
    this.px[i] = this.px[l];
    this.pz[i] = this.pz[l];
    this.type[i] = this.type[l];
    this.speed[i] = this.speed[l];
    this.magnet[i] = this.magnet[l];
    this.phase[i] = this.phase[l];
  }

  render(alpha: number, frameDt: number): void {
    this.animTime += frameDt;
    const time = this.animTime;
    const c = CONFIG.pickup;
    const cd = CONFIG.candy;
    const d = this.dummy;
    const idx = [0, 0, 0];
    for (let i = 0; i < this.count; i++) {
      const t = this.type[i];
      const k = idx[t]++;
      const ph = this.phase[i];
      const candy = t === CANDY;
      const x = this.px[i] + (this.x[i] - this.px[i]) * alpha;
      const z = this.pz[i] + (this.z[i] - this.pz[i]) * alpha;
      const y = (candy ? cd.floatHeight : c.floatHeight) + Math.sin(time * 3 + ph) * 0.12;
      // 愛心、閃電：繞垂直軸整圈旋轉（先往後仰，再繞世界的 Y 軸轉；模型有厚度，轉到側面也看得出形狀）
      // 奶糖：像素圖案從側面看會變成一條線，所以一直面向鏡頭，只左右搖擺＋輕輕歪頭
      const spin = candy ? Math.sin(time * cd.swaySpeed + ph) * cd.swayAngle : time * c.spinSpeed + ph;
      const roll = candy ? Math.sin(time * cd.swaySpeed * 0.5 + ph) * 0.12 : 0;

      d.position.set(x, y, z);
      d.rotation.order = 'YXZ';
      d.rotation.set(-this.spinTilt, spin, roll);
      d.scale.setScalar(1);
      d.updateMatrix();
      this.bodies[t].setMatrixAt(k, d.matrix);

      d.scale.setScalar(c.outlineScale);
      d.updateMatrix();
      this.outlines[t].setMatrixAt(k, d.matrix);

      const pulse = (1 + Math.sin(time * 4 + ph) * 0.12) * (candy ? cd.ringScale : 1);
      d.position.set(x, 0.04, z);
      d.rotation.set(0, 0, 0);
      d.scale.setScalar(pulse);
      d.updateMatrix();
      this.rings[t].setMatrixAt(k, d.matrix);
    }
    for (let t = 0; t < TYPES; t++) {
      for (const m of [this.bodies[t], this.outlines[t], this.rings[t]]) {
        m.count = idx[t];
        m.instanceMatrix.needsUpdate = true;
      }
    }
  }
}
