import * as THREE from 'three';
import { CONFIG } from '../config';
import { EnemySystem } from '../entities/EnemySystem';
import type { Player } from '../entities/Player';
import type { SpatialHash } from '../systems/SpatialHash';

/**
 * 副武器：奶漬。奔跑時每隔一小段時間在腳下留一攤牛奶，殭屍踩到會變慢（不扣血）。
 * 省效能：所有奶漬是一個 InstancedMesh（1 次 draw call）的扁平圓片；
 * 每攤每步查一次空間雜湊，最多 max 攤。
 */
export class MilkPuddle {
  /** 由 Abilities.recomputeStats 設定；level = 0 代表還沒取得 */
  readonly stats = {
    level: 0,
    life: CONFIG.milkPuddle.life as number,
    radius: CONFIG.milkPuddle.radius as number,
    slow: CONFIG.milkPuddle.slow as number,
  };

  private readonly max = CONFIG.milkPuddle.max;
  private readonly x: Float32Array;
  private readonly z: Float32Array;
  private readonly age: Float32Array;
  private readonly life: Float32Array;
  private readonly rad: Float32Array;
  private readonly rot: Float32Array;
  private readonly squash: Float32Array;
  private count = 0;
  private dropTimer = 0;

  private readonly mesh: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private readonly buf = new Int32Array(128);

  constructor(scene: THREE.Scene) {
    const c = CONFIG.milkPuddle;
    const n = this.max;
    this.x = new Float32Array(n);
    this.z = new Float32Array(n);
    this.age = new Float32Array(n);
    this.life = new Float32Array(n);
    this.rad = new Float32Array(n);
    this.rot = new Float32Array(n);
    this.squash = new Float32Array(n);
    // 一張平面＋液體濺痕貼圖（邊緣柔和、不規則、帶一點反光），每攤隨機旋轉、壓扁，看起來就不會都一樣
    this.mesh = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        map: splatTexture(),
        color: c.color,
        transparent: true,
        opacity: c.opacity,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
      n,
    );
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
  }

  reset(): void {
    this.count = 0;
    this.dropTimer = 0;
    this.mesh.count = 0;
  }

  update(dt: number, p: Player, enemies: EnemySystem, hash: SpatialHash): void {
    // 老化、移除過期的（swap-remove）
    for (let i = this.count - 1; i >= 0; i--) {
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) this.removeAt(i);
    }
    if (this.stats.level === 0) return;
    const c = CONFIG.milkPuddle;

    // 奔跑時留下新的一攤
    if (p.running) {
      this.dropTimer -= dt;
      if (this.dropTimer <= 0) {
        this.dropTimer = c.dropInterval;
        this.drop(p.x, p.z);
      }
    } else {
      this.dropTimer = 0; // 一開始跑就馬上留一攤
    }

    // 踩到的殭屍變慢
    const mul = 1 - this.stats.slow;
    for (let k = 0; k < this.count; k++) {
      const r = this.rad[k];
      const n = hash.query(this.x[k], this.z[k], r + EnemySystem.maxRadius, this.buf);
      for (let q = 0; q < n; q++) {
        const i = this.buf[q];
        if (i >= enemies.count || enemies.hp[i] <= 0) continue;
        const dx = enemies.x[i] - this.x[k];
        const dz = enemies.z[i] - this.z[k];
        const rr = r + enemies.rad[i] * 0.5;
        if (dx * dx + dz * dz <= rr * rr) enemies.applySlow(i, mul, c.slowHold, 'puddle');
      }
    }
  }

  private drop(x: number, z: number): void {
    // 滿了就蓋掉最舊的那攤
    let i = this.count;
    if (i >= this.max) {
      let oldest = 0;
      for (let k = 1; k < this.count; k++) if (this.age[k] > this.age[oldest]) oldest = k;
      i = oldest;
    } else {
      this.count++;
    }
    this.x[i] = x;
    this.z[i] = z;
    this.age[i] = 0;
    this.life[i] = this.stats.life;
    this.rad[i] = this.stats.radius * (0.85 + Math.random() * 0.3);
    this.rot[i] = Math.random() * Math.PI * 2;
    this.squash[i] = 0.7 + Math.random() * 0.25;
  }

  private removeAt(i: number): void {
    const l = --this.count;
    if (i === l) return;
    this.x[i] = this.x[l];
    this.z[i] = this.z[l];
    this.age[i] = this.age[l];
    this.life[i] = this.life[l];
    this.rad[i] = this.rad[l];
    this.rot[i] = this.rot[l];
    this.squash[i] = this.squash[l];
  }

  /** 濺開時很快長大，最後 0.4 秒縮小消失（貼圖主體約佔 70%，放大 1.35 倍讓看到的大小≈減速範圍） */
  render(): void {
    const n = this.count;
    this.mesh.count = n;
    if (n === 0) return;
    const d = this.dummy;
    for (let i = 0; i < n; i++) {
      const a = this.age[i];
      const grow = Math.min(1, a / 0.12);
      const shrink = Math.min(1, (this.life[i] - a) / 0.4);
      const s = this.rad[i] * 1.35 * (0.4 + 0.6 * grow) * Math.max(0, shrink);
      d.position.set(this.x[i], 0.03, this.z[i]);
      d.rotation.set(0, this.rot[i], 0);
      d.scale.set(s, 1, s * this.squash[i]);
      d.updateMatrix();
      this.mesh.setMatrixAt(i, d.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

let splat: THREE.CanvasTexture | null = null;

/**
 * 牛奶濺痕貼圖（只畫一次，全部共用）：
 * 幾個柔邊圓疊成不規則的一灘（像液體表面張力的圓滑輪廓），外圈稍暗像液面邊緣，
 * 旁邊散幾滴小水珠，中間一道淡淡的反光。邊緣是漸層透明，不會看出圓圈。
 */
function splatTexture(): THREE.CanvasTexture {
  if (splat) return splat;
  const S = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const g = canvas.getContext('2d')!;
  let seed = 11;
  const rand = (): number => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const c = S / 2;
  // 主體：中心一大團＋周圍幾團往外凸
  const blobs: [number, number, number][] = [[c, c, 62]];
  for (let k = 0; k < 7; k++) {
    const a = (k / 7) * Math.PI * 2 + rand() * 0.6;
    const d = 28 + rand() * 30;
    blobs.push([c + Math.cos(a) * d, c + Math.sin(a) * d, 26 + rand() * 22]);
  }
  // 小水珠
  const drops: [number, number, number][] = [];
  for (let k = 0; k < 6; k++) {
    const a = rand() * Math.PI * 2;
    const d = 92 + rand() * 24;
    drops.push([c + Math.cos(a) * d, c + Math.sin(a) * d, 5 + rand() * 6]);
  }
  const soft = (x: number, y: number, r: number, color: string, edge: number): void => {
    const grad = g.createRadialGradient(x, y, r * edge, x, y, r);
    grad.addColorStop(0, color);
    grad.addColorStop(1, color.replace(/[\d.]+\)$/, '0)'));
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  };
  // 1. 整灘的形狀：邊緣只在最外面一小圈淡出（液體輪廓比較清楚，不像煙霧）
  for (const [x, y, r] of [...blobs, ...drops]) soft(x, y, r, 'rgba(222, 216, 204, 1)', 0.86);
  // 2. 中間挖薄：液面中央比較透明，邊緣一圈比較厚（表面張力堆起來的邊）
  g.globalCompositeOperation = 'destination-out';
  for (const [x, y, r] of blobs) soft(x, y, r * 0.78, 'rgba(0, 0, 0, 0.5)', 0.55);
  // 3. 中間換成比較亮的牛奶白（只畫在已經有的地方）
  g.globalCompositeOperation = 'source-atop';
  for (const [x, y, r] of blobs) soft(x, y, r * 0.8, 'rgba(252, 250, 245, 1)', 0.5);
  // 4. 反光：一道斜斜的亮帶＋一個小亮點
  g.save();
  g.translate(c - 20, c - 24);
  g.rotate(-0.6);
  g.scale(2.6, 0.5);
  soft(0, 0, 18, 'rgba(255, 255, 255, 1)', 0.2);
  g.restore();
  soft(c + 26, c - 30, 7, 'rgba(255, 255, 255, 1)', 0.3);
  g.globalCompositeOperation = 'source-over';

  splat = new THREE.CanvasTexture(canvas);
  splat.colorSpace = THREE.SRGBColorSpace;
  return splat;
}
