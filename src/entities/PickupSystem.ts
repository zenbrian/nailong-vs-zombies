import * as THREE from 'three';
import { CONFIG } from '../config';
import type { ChunkManager } from '../world/ChunkManager';
import { boltGeometry, heartGeometry, outlineMaterial, toonMaterial } from '../world/toon';
import type { Player } from './Player';

export const HEAL = 0;
export const ENERGY = 1;
export type PickupType = typeof HEAL | typeof ENERGY;

/**
 * 補給品：愛心（補血）與閃電（補能量），用卡通渲染（3 渲 2）呈現。
 *
 * 生成：
 * - 新載入的區塊各擲一次骰子，有機率在區塊內放一個（同一區塊有冷卻）
 * - 殭屍死亡時有低機率掉落
 *
 * 拾取：進入拾取範圍就被吸過來。已經滿血 / 滿能量時不會撿，留在地上等需要時再撿。
 *
 * 渲染：每種補給 3 個 InstancedMesh（本體、描邊、地面光圈），全部共 6 個 draw call。
 */
export class PickupSystem {
  readonly max = CONFIG.pickup.max;
  count = 0;

  private readonly x: Float32Array;
  private readonly z: Float32Array;
  private readonly px: Float32Array;
  private readonly pz: Float32Array;
  private readonly type: Uint8Array;
  private readonly speed: Float32Array;
  private readonly magnet: Uint8Array;
  private readonly phase: Float32Array;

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
    const geos = [heartGeometry(c.size), boltGeometry(c.size)];
    const colors = [c.healColor, c.energyColor];
    const ringGeo = new THREE.RingGeometry(0.42, 0.62, 24).rotateX(-Math.PI / 2);
    const outlineMat = outlineMaterial(c.outlineColor);
    for (let t = 0; t < 2; t++) {
      const body = new THREE.InstancedMesh(geos[t], toonMaterial(colors[t]), n);
      const outline = new THREE.InstancedMesh(geos[t], outlineMat, n);
      const ring = new THREE.InstancedMesh(
        ringGeo,
        new THREE.MeshBasicMaterial({ color: colors[t], transparent: true, opacity: 0.55, depthWrite: false }),
        n,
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

    chunks.onChunkActivated((cx, cz) => this.pending.push(cx, cz));
  }

  reset(): void {
    this.count = 0;
    this.pending.length = 0;
    this.lastSpawnAt.clear();
    for (let t = 0; t < 2; t++) {
      this.bodies[t].count = this.outlines[t].count = this.rings[t].count = 0;
    }
  }

  countOf(t: PickupType): number {
    let c = 0;
    for (let i = 0; i < this.count; i++) if (this.type[i] === t) c++;
    return c;
  }

  spawn(t: PickupType, x: number, z: number): boolean {
    if (this.count >= this.max) return false;
    const i = this.count++;
    this.x[i] = this.px[i] = x;
    this.z[i] = this.pz[i] = z;
    this.type[i] = t;
    this.speed[i] = 0;
    this.magnet[i] = 0;
    this.phase[i] = Math.random() * Math.PI * 2;
    return true;
  }

  /** 殭屍死亡時呼叫：低機率掉落 */
  onKill(x: number, z: number): void {
    const c = CONFIG.pickup;
    const r = Math.random();
    if (r < c.killHealChance) this.spawn(HEAL, x, z);
    else if (r < c.killHealChance + c.killEnergyChance) this.spawn(ENERGY, x, z);
  }

  /**
   * 一個邏輯步：處理新區塊的隨機生成 → 吸附 → 拾取。
   * onCollect 回傳 true 代表真的用掉了（例如沒滿血）；回傳 false 就留在地上。
   */
  update(dt: number, time: number, p: Player, onCollect: (t: PickupType, x: number, z: number) => boolean): void {
    this.processChunks(time);

    const c = CONFIG.pickup;
    const range2 = p.stats.pickupRange * p.stats.pickupRange;
    const collect2 = c.collectDist * c.collectDist;
    const despawn2 = c.despawnDist * c.despawnDist;
    for (let i = 0; i < this.count; i++) {
      this.px[i] = this.x[i];
      this.pz[i] = this.z[i];
      const t = this.type[i] as PickupType;
      const useful = t === HEAL ? p.hp < p.maxHp : p.energy < p.maxEnergy;
      const dx = p.x - this.x[i];
      const dz = p.z - this.z[i];
      const d2 = dx * dx + dz * dz;

      if (d2 > despawn2) {
        this.remove(i);
        i--;
        continue;
      }
      if (useful && d2 < collect2 && onCollect(t, this.x[i], this.z[i])) {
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
      if (!this.magnet[i] && d2 < range2) this.magnet[i] = 1;
      if (this.magnet[i]) {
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
      tryOne(HEAL, c.chunkHealChance);
      tryOne(ENERGY, c.chunkEnergyChance);
    }
    this.pending.length = 0;
  }

  private remove(i: number): void {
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
    const d = this.dummy;
    const idx = [0, 0];
    for (let i = 0; i < this.count; i++) {
      const t = this.type[i];
      const k = idx[t]++;
      const ph = this.phase[i];
      const x = this.px[i] + (this.x[i] - this.px[i]) * alpha;
      const z = this.pz[i] + (this.z[i] - this.pz[i]) * alpha;
      const y = c.floatHeight + Math.sin(time * 3 + ph) * 0.12;
      // 繞垂直軸整圈旋轉（先往後仰，再繞世界的 Y 軸轉；模型有厚度，轉到側面也看得出形狀）
      const spin = time * c.spinSpeed + ph;

      d.position.set(x, y, z);
      d.rotation.order = 'YXZ';
      d.rotation.set(-this.spinTilt, spin, 0);
      d.scale.setScalar(1);
      d.updateMatrix();
      this.bodies[t].setMatrixAt(k, d.matrix);

      d.scale.setScalar(c.outlineScale);
      d.updateMatrix();
      this.outlines[t].setMatrixAt(k, d.matrix);

      const pulse = 1 + Math.sin(time * 4 + ph) * 0.12;
      d.position.set(x, 0.04, z);
      d.rotation.set(0, 0, 0);
      d.scale.setScalar(pulse);
      d.updateMatrix();
      this.rings[t].setMatrixAt(k, d.matrix);
    }
    for (let t = 0; t < 2; t++) {
      for (const m of [this.bodies[t], this.outlines[t], this.rings[t]]) {
        m.count = idx[t];
        m.instanceMatrix.needsUpdate = true;
      }
    }
  }
}
