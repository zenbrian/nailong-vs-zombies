import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Player } from './Player';

/**
 * 經驗寶石：SoA + 1 個 InstancedMesh。
 * 進入拾取範圍後被「吸住」，加速飛向奶龍；一旦被吸住就不會再放開。
 */
export class GemSystem {
  readonly max = CONFIG.gem.max;
  count = 0;

  private readonly x: Float32Array;
  private readonly z: Float32Array;
  private readonly px: Float32Array;
  private readonly pz: Float32Array;
  private readonly speed: Float32Array;
  private readonly value: Float32Array;
  private readonly magnet: Uint8Array;
  private readonly phase: Float32Array;

  private readonly mesh: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private animTime = 0;

  constructor(scene: THREE.Scene) {
    const n = this.max;
    this.x = new Float32Array(n);
    this.z = new Float32Array(n);
    this.px = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.speed = new Float32Array(n);
    this.value = new Float32Array(n);
    this.magnet = new Uint8Array(n);
    this.phase = new Float32Array(n);

    const g = CONFIG.gem;
    this.mesh = new THREE.InstancedMesh(
      new THREE.OctahedronGeometry(g.size, 0),
      new THREE.MeshLambertMaterial({ color: g.color, emissive: g.color, emissiveIntensity: 0.35 }),
      n,
    );
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  reset(): void {
    this.count = 0;
    this.mesh.count = 0;
  }

  spawn(x: number, z: number, value: number): void {
    if (this.count >= this.max) {
      // 滿了：把經驗加到最舊的那顆上，不浪費
      this.value[0] += value;
      return;
    }
    const i = this.count++;
    this.x[i] = this.px[i] = x;
    this.z[i] = this.pz[i] = z;
    this.speed[i] = 0;
    this.value[i] = value;
    this.magnet[i] = 0;
    this.phase[i] = Math.random() * Math.PI * 2;
  }

  /** 回傳這一步撿到的經驗總和 */
  update(dt: number, p: Player): number {
    const g = CONFIG.gem;
    const range2 = p.stats.pickupRange * p.stats.pickupRange;
    const collect2 = g.collectDist * g.collectDist;
    const despawn2 = g.despawnDist * g.despawnDist;
    let gained = 0;
    for (let i = 0; i < this.count; i++) {
      this.px[i] = this.x[i];
      this.pz[i] = this.z[i];
      const dx = p.x - this.x[i];
      const dz = p.z - this.z[i];
      const d2 = dx * dx + dz * dz;

      if (d2 < collect2) {
        gained += this.value[i];
        this.remove(i);
        i--;
        continue;
      }
      if (d2 > despawn2) {
        this.remove(i);
        i--;
        continue;
      }
      if (!this.magnet[i] && d2 < range2) this.magnet[i] = 1;
      if (this.magnet[i]) {
        this.speed[i] = Math.min(g.magnetMaxSpeed, this.speed[i] + g.magnetAccel * dt);
        const d = Math.sqrt(d2);
        const step = Math.min(d, this.speed[i] * dt);
        this.x[i] += (dx / d) * step;
        this.z[i] += (dz / d) * step;
      }
    }
    return gained;
  }

  private remove(i: number): void {
    const l = --this.count;
    if (i === l) return;
    this.x[i] = this.x[l];
    this.z[i] = this.z[l];
    this.px[i] = this.px[l];
    this.pz[i] = this.pz[l];
    this.speed[i] = this.speed[l];
    this.value[i] = this.value[l];
    this.magnet[i] = this.magnet[l];
    this.phase[i] = this.phase[l];
  }

  render(alpha: number, frameDt: number): void {
    this.animTime += frameDt;
    const t = this.animTime;
    const d = this.dummy;
    for (let i = 0; i < this.count; i++) {
      const ph = this.phase[i];
      d.position.set(
        this.px[i] + (this.x[i] - this.px[i]) * alpha,
        0.35 + Math.sin(t * 3 + ph) * 0.08,
        this.pz[i] + (this.z[i] - this.pz[i]) * alpha,
      );
      d.rotation.set(0, t * 2 + ph, 0);
      // 大顆的寶石（合併過經驗的）畫大一點
      const s = this.value[i] > 1 ? Math.min(1.8, 1 + this.value[i] * 0.08) : 1;
      d.scale.setScalar(s);
      d.updateMatrix();
      this.mesh.setMatrixAt(i, d.matrix);
    }
    this.mesh.count = this.count;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
