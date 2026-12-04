import type * as THREE from 'three';
import { CONFIG } from '../config';
import { SPRITE, SpriteBatch } from '../world/sprites';

/** 夥伴的曳光彈染成粉色（乘在原本的白熱橘色上） */
const BUDDY_TINT_G = 0.45;
const BUDDY_TINT_B = 0.85;

/**
 * 子彈池：SoA 陣列 + 2D 看板（2 渲 3）。
 * 每顆子彈是一道沿飛行方向的曳光（白熱彈頭＋橘色光尾），1 個 draw call。
 * 刪除時把最後一顆搬到空位（swap-remove），活著的子彈永遠在 0..count-1。
 */
export class ProjectileSystem {
  readonly max = CONFIG.projectile.max;
  count = 0;

  readonly x: Float32Array;
  readonly z: Float32Array;
  readonly px: Float32Array; // 上一步位置（插值用；撞牆時也用來找撞擊點）
  readonly pz: Float32Array;
  readonly vx: Float32Array;
  readonly vz: Float32Array;
  readonly life: Float32Array;
  readonly damage: Float32Array;
  /** 還能再穿透幾隻 */
  readonly pierce: Int16Array;
  /** 已穿透幾隻（供【過載穿透】計算增傷與高能曳光變色） */
  readonly hits: Uint8Array;
  /** 上一次打中的殭屍 id（穿透時避免連續幾步打中同一隻） */
  readonly lastHit: Uint32Array;
  /** 誰射的：0 = 奶蛙、1 = 粉色夥伴（曳光彈畫成粉色） */
  readonly owner: Uint8Array;
  /** 命中擊退倍率（霰彈槍較重） */
  readonly kb: Float32Array;
  /** 同一次射擊的編號（散射／霰彈同一發共用）；用來讓同一發重複打中同一隻時傷害打折 */
  readonly volley: Uint32Array;
  /** 這一發裡打中同一隻時，前幾顆算全傷害（= 武器原本的顆數） */
  readonly volleyFree: Uint8Array;
  /** 超過 volleyFree 的重複命中傷害比例（依武器） */
  readonly repeatMul: Float32Array;
  private volleySeq = 0;
  private curFree = 1;
  private curRepeatMul = 1;

  private readonly sprites: SpriteBatch;
  /** 子彈飛行高度（拿槍時改成槍口高度） */
  y: number = CONFIG.milkShot.height;
  /** 曳光長度倍率與顏色（金卡「狙擊」拉長、紅卡「狂暴」偏紅；全部子彈共用） */
  tracerLen = 1;
  tintG = 1;
  tintB = 1;
  /** 【過載穿透】連動層級（0/1/2），穿透後轉為金白高能曳光 */
  overchargeTier: 0 | 1 | 2 = 0;

  constructor(scene: THREE.Scene) {
    const n = this.max;
    this.x = new Float32Array(n);
    this.z = new Float32Array(n);
    this.px = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vz = new Float32Array(n);
    this.life = new Float32Array(n);
    this.damage = new Float32Array(n);
    this.pierce = new Int16Array(n);
    this.hits = new Uint8Array(n);
    this.lastHit = new Uint32Array(n);
    this.owner = new Uint8Array(n);
    this.kb = new Float32Array(n);
    this.volley = new Uint32Array(n);
    this.volleyFree = new Uint8Array(n);
    this.repeatMul = new Float32Array(n);

    this.sprites = new SpriteBatch(scene, n, 15, true); // 曳光彈：發光疊加
  }

  reset(): void {
    this.count = 0;
    this.sprites.commit(0);
  }

  /**
   * 開始新的一次射擊：之後 spawn 的子彈共用這個編號（從 1 起算，0 = 無）。
   * freeHits = 這一發打中同一隻時前幾顆算全傷害（武器原本的顆數）；repeatMul = 之後每顆的傷害比例。
   */
  beginVolley(freeHits = 1, repeatMul: number = CONFIG.projectile.repeatHitMul): void {
    this.volleySeq = (this.volleySeq + 1) >>> 0 || 1;
    this.curFree = Math.max(1, Math.min(255, freeHits));
    this.curRepeatMul = repeatMul;
  }

  /**
   * 多人模式：自己（owner 0／1）射出的子彈也通知網路層，讓隊友畫面上看得到（隊友那邊用 owner 2，只有外觀、不判定）。
   */
  netOut: ((x: number, z: number, vx: number, vz: number, life: number, owner: number) => void) | null = null;

  spawn(
    x: number,
    z: number,
    dirX: number,
    dirZ: number,
    speed: number,
    life: number,
    damage: number,
    pierce: number,
    owner = 0,
    kb = 1,
  ): void {
    if (this.count >= this.max) return;
    const i = this.count++;
    this.x[i] = this.px[i] = x;
    this.z[i] = this.pz[i] = z;
    this.vx[i] = dirX * speed;
    this.vz[i] = dirZ * speed;
    this.life[i] = life;
    this.damage[i] = damage;
    this.pierce[i] = pierce;
    this.hits[i] = 0;
    this.lastHit[i] = 0;
    this.owner[i] = owner;
    this.kb[i] = kb;
    this.volley[i] = this.volleySeq;
    this.volleyFree[i] = this.curFree;
    this.repeatMul[i] = this.curRepeatMul;
    if (owner < 2 && this.netOut) this.netOut(x, z, this.vx[i], this.vz[i], life, owner);
  }

  update(dt: number): void {
    for (let i = 0; i < this.count; i++) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.remove(i);
        i--;
        continue;
      }
      this.px[i] = this.x[i];
      this.pz[i] = this.z[i];
      this.x[i] += this.vx[i] * dt;
      this.z[i] += this.vz[i] * dt;
    }
  }

  remove(i: number): void {
    const last = --this.count;
    if (i === last) return;
    this.x[i] = this.x[last];
    this.z[i] = this.z[last];
    this.px[i] = this.px[last];
    this.pz[i] = this.pz[last];
    this.vx[i] = this.vx[last];
    this.vz[i] = this.vz[last];
    this.life[i] = this.life[last];
    this.damage[i] = this.damage[last];
    this.pierce[i] = this.pierce[last];
    this.hits[i] = this.hits[last];
    this.lastHit[i] = this.lastHit[last];
    this.owner[i] = this.owner[last];
    this.kb[i] = this.kb[last];
    this.volley[i] = this.volley[last];
    this.volleyFree[i] = this.volleyFree[last];
    this.repeatMul[i] = this.repeatMul[last];
  }

  render(alpha: number): void {
    const c = CONFIG.projectile;
    const h = c.spriteSize;
    const w = h * c.spriteStretch * this.tracerLen;
    const oc = this.overchargeTier;
    for (let i = 0; i < this.count; i++) {
      const rx = this.px[i] + (this.x[i] - this.px[i]) * alpha;
      const rz = this.pz[i] + (this.z[i] - this.pz[i]) * alpha;
      const supercharged = oc > 0 && this.hits[i] >= (oc === 2 ? 1 : 2);
      const sw = supercharged ? w * 1.32 : w;
      const sh = supercharged ? h * 1.28 : h;
      const g = supercharged ? 0.96 : this.tintG * (this.owner[i] === 1 ? BUDDY_TINT_G : 1);
      const b = supercharged ? (oc === 2 ? 0.92 : 0.62) : this.tintB * (this.owner[i] === 1 ? BUDDY_TINT_B : 1);
      // 曳光彈：沿速度方向轉、拉出光尾
      this.sprites.set(i, rx, this.y, rz, sw, sh, 0, SPRITE.TRACER, true, this.vx[i], 0, this.vz[i], 1, g, b, 1);
    }
    this.sprites.commit(this.count);
  }
}
