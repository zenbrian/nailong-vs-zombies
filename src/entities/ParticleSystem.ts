import * as THREE from 'three';
import { SPRITE, SpriteBatch } from '../world/sprites';

const MAX = 700;

/** 配色：偏成人的動作片感（暗紅血、深灰褐煙、橘紅火） */
const COLOR = {
  blood: 0x7a0c0c,
  bloodDark: 0x4a0606,
  smoke: 0x4d4642,
  gunSmoke: 0x8a847c,
  dust: 0x8f8170,
  fire: 0xffffff, // 火光、火花圖片本身已是橘紅漸層，不再染色
  spark: 0xffc070,
  adrenaline: 0xff3b4f, // 腎上腺素：心跳光環、殘影
  adrenalineHot: 0xffa0a8,
};

/**
 * 2D 粒子（2 渲 3）：兩個看板批次，一般混色（煙、塵、血）＋發光疊加（火光、火花），共 2 個 draw call。
 * 只影響畫面，用 render 的 frameDt 更新；暫停時 frameDt = 0，粒子也會定格。
 */
export class ParticleSystem {
  private count = 0;
  private readonly x = new Float32Array(MAX);
  private readonly y = new Float32Array(MAX);
  private readonly z = new Float32Array(MAX);
  private readonly vx = new Float32Array(MAX);
  private readonly vy = new Float32Array(MAX);
  private readonly vz = new Float32Array(MAX);
  private readonly life = new Float32Array(MAX);
  private readonly maxLife = new Float32Array(MAX);
  private readonly size0 = new Float32Array(MAX);
  private readonly size1 = new Float32Array(MAX);
  private readonly stretch = new Float32Array(MAX); // 寬 / 高
  private readonly rot = new Float32Array(MAX);
  private readonly spin = new Float32Array(MAX);
  private readonly frame = new Uint8Array(MAX);
  private readonly align = new Uint8Array(MAX); // 1 = 沿速度方向
  private readonly glow = new Uint8Array(MAX); // 1 = 發光疊加
  private readonly gravity = new Float32Array(MAX);
  private readonly drag = new Float32Array(MAX);
  private readonly r = new Float32Array(MAX);
  private readonly g = new Float32Array(MAX);
  private readonly b = new Float32Array(MAX);
  private readonly alpha0 = new Float32Array(MAX);
  private readonly hold = new Uint8Array(MAX); // 1 = 全程不透明直到消失（火光一閃即逝）

  private readonly normal: SpriteBatch;
  private readonly bright: SpriteBatch;
  private readonly tmpColor = new THREE.Color();

  constructor(scene: THREE.Scene) {
    this.normal = new SpriteBatch(scene, MAX, 20, false);
    this.bright = new SpriteBatch(scene, MAX, 21, true);
  }

  reset(): void {
    this.count = 0;
    this.normal.commit(0);
    this.bright.commit(0);
  }

  get activeCount(): number {
    return this.count;
  }

  private spawn(
    frame: number,
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    size0: number,
    size1: number,
    color: number,
    opts: {
      stretch?: number;
      rot?: number;
      spin?: number;
      align?: boolean;
      glow?: boolean;
      gravity?: number;
      drag?: number;
      hold?: boolean;
      alpha?: number;
    } = {},
  ): void {
    let i = this.count;
    if (i >= MAX) {
      // 滿了：隨機覆蓋一顆，特效寧可少一顆也不要整個不出現
      i = Math.floor(Math.random() * MAX);
    } else {
      this.count++;
    }
    this.frame[i] = frame;
    this.x[i] = x; this.y[i] = y; this.z[i] = z;
    this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    this.life[i] = this.maxLife[i] = life;
    this.size0[i] = size0;
    this.size1[i] = size1;
    this.stretch[i] = opts.stretch ?? 1;
    this.rot[i] = opts.rot ?? Math.random() * Math.PI * 2;
    this.spin[i] = opts.spin ?? 0;
    this.align[i] = opts.align ? 1 : 0;
    this.glow[i] = opts.glow ? 1 : 0;
    this.gravity[i] = opts.gravity ?? 0;
    this.drag[i] = opts.drag ?? 0;
    this.hold[i] = opts.hold ? 1 : 0;
    this.alpha0[i] = opts.alpha ?? 1;
    this.tmpColor.setHex(color);
    this.r[i] = this.tmpColor.r; this.g[i] = this.tmpColor.g; this.b[i] = this.tmpColor.b;
  }

  // ── 特效 ──

  /** 子彈打中殭屍：一閃火花＋幾道往外彈的火星＋暗紅血滴 */
  hit(x: number, y: number, z: number, dirX: number, dirZ: number): void {
    this.spawn(SPRITE.SPARK, x, y, z, 0, 0, 0, 0.08, 0.7, 0.45, COLOR.fire, { glow: true, hold: true });
    const base = Math.atan2(dirX, dirZ);
    for (let k = 0; k < 3; k++) {
      // 火星：反彈方向（迎著子彈來的方向散開），沿速度拉長
      const a = base + Math.PI + (Math.random() - 0.5) * 2.2;
      const sp = 5 + Math.random() * 4;
      this.spawn(SPRITE.TRACER, x, y, z, Math.sin(a) * sp, 1 + Math.random() * 2, Math.cos(a) * sp, 0.12, 0.07, 0.04, COLOR.spark, {
        glow: true,
        align: true,
        stretch: 4,
        drag: 4,
      });
    }
    for (let k = 0; k < 4; k++) {
      // 血滴：順著子彈方向往後噴，受重力落下
      const a = base + (Math.random() - 0.5) * 1.3;
      const sp = 2 + Math.random() * 2.5;
      this.spawn(
        SPRITE.DROP,
        x,
        y,
        z,
        Math.sin(a) * sp,
        1 + Math.random() * 2,
        Math.cos(a) * sp,
        0.45,
        0.13 + Math.random() * 0.06,
        0.06,
        k % 2 ? COLOR.blood : COLOR.bloodDark,
        { gravity: 14, drag: 1.5 },
      );
    }
  }

  /** 子彈打到牆／障礙：一閃火花＋往回彈的火星＋一小團灰塵（沒有血） */
  ricochet(x: number, y: number, z: number, dirX: number, dirZ: number): void {
    this.spawn(SPRITE.SPARK, x, y, z, 0, 0, 0, 0.07, 0.5, 0.3, COLOR.fire, { glow: true, hold: true });
    const base = Math.atan2(dirX, dirZ);
    for (let k = 0; k < 3; k++) {
      const a = base + Math.PI + (Math.random() - 0.5) * 2.4;
      const sp = 4 + Math.random() * 4;
      this.spawn(SPRITE.TRACER, x, y, z, Math.sin(a) * sp, 0.5 + Math.random() * 2, Math.cos(a) * sp, 0.1, 0.06, 0.03, COLOR.spark, {
        glow: true,
        align: true,
        stretch: 4,
        drag: 4,
      });
    }
    this.spawn(SPRITE.DUST, x - dirX * 0.1, y, z - dirZ * 0.1, -dirX * 0.6, 0.3, -dirZ * 0.6, 0.4, 0.15, 0.45, COLOR.dust, {
      drag: 3,
      alpha: 0.6,
    });
  }

  /** 殭屍倒下：一團往上飄的深色煙＋大量血滴四濺 */
  death(x: number, z: number): void {
    for (let k = 0; k < 3; k++) {
      const a = Math.random() * Math.PI * 2;
      const d = Math.random() * 0.3;
      this.spawn(
        SPRITE.SMOKE,
        x + Math.sin(a) * d,
        0.6 + Math.random() * 0.6,
        z + Math.cos(a) * d,
        Math.sin(a) * 0.5,
        0.9 + Math.random() * 0.5,
        Math.cos(a) * 0.5,
        0.6 + Math.random() * 0.25,
        0.55,
        1.25,
        COLOR.smoke,
        { spin: (Math.random() - 0.5) * 1.5, drag: 2.5, alpha: 0.85 },
      );
    }
    for (let k = 0; k < 8; k++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 1.5 + Math.random() * 3;
      this.spawn(
        SPRITE.DROP,
        x,
        0.7 + Math.random() * 0.5,
        z,
        Math.sin(a) * sp,
        2 + Math.random() * 2.5,
        Math.cos(a) * sp,
        0.55,
        0.16 + Math.random() * 0.08,
        0.08,
        k % 3 ? COLOR.blood : COLOR.bloodDark,
        { gravity: 14, drag: 1.2 },
      );
    }
  }

  /** 開槍：沿射擊方向的橘紅火焰（一閃即逝）＋一縷槍煙 */
  muzzle(x: number, y: number, z: number, dirX: number, dirZ: number, color: number = COLOR.fire): void {
    // 圖片中心往前推一點，讓火焰根部剛好接在槍口上
    this.spawn(SPRITE.MUZZLE, x + dirX * 0.1, y, z + dirZ * 0.1, dirX * 0.01, 0, dirZ * 0.01, 0.055, 0.34, 0.42, color, {
      align: true,
      glow: true,
      stretch: 1.9,
      hold: true,
    });
    this.spawn(SPRITE.SMOKE, x + dirX * 0.35, y, z + dirZ * 0.35, dirX * 0.5, 0.5, dirZ * 0.5, 0.45, 0.14, 0.4, COLOR.gunSmoke, {
      drag: 4,
      alpha: 0.55,
    });
  }

  /** 奔跑時腳下的揚塵 */
  dust(x: number, z: number): void {
    this.spawn(
      SPRITE.DUST,
      x + (Math.random() - 0.5) * 0.3,
      0.12,
      z + (Math.random() - 0.5) * 0.3,
      (Math.random() - 0.5) * 0.4,
      0.35,
      (Math.random() - 0.5) * 0.4,
      0.45,
      0.26,
      0.6,
      COLOR.dust,
      { drag: 3, alpha: 0.7 },
    );
  }

  /** 腎上腺素：心跳一下，身上擴散一圈紅色光環（strong = 心跳的第一下，比較大） */
  adrenalineBeat(x: number, z: number, strong: boolean): void {
    const s = strong ? 1 : 0.75;
    this.spawn(SPRITE.RING, x, 0.8, z, 0, 0, 0, 0.5, 0.7 * s, 3.2 * s, COLOR.adrenaline, { glow: true });
  }

  /** 腎上腺素奔跑：腳後方的紅色發光殘影＋往上飄的火星 */
  adrenalineTrail(x: number, z: number): void {
    this.spawn(
      SPRITE.DUST,
      x + (Math.random() - 0.5) * 0.25,
      0.25,
      z + (Math.random() - 0.5) * 0.25,
      0,
      0.4,
      0,
      0.45,
      0.6,
      0.3,
      COLOR.adrenaline,
      { drag: 3, alpha: 0.85 },
    );
    this.spawn(SPRITE.DUST, x, 0.3, z, 0, 0.3, 0, 0.3, 0.45, 0.15, COLOR.adrenalineHot, { glow: true, drag: 3 });
    if (Math.random() < 0.7) {
      this.spawn(
        SPRITE.SPARKLE,
        x + (Math.random() - 0.5) * 0.5,
        0.3 + Math.random() * 0.5,
        z + (Math.random() - 0.5) * 0.5,
        (Math.random() - 0.5) * 0.6,
        1.4 + Math.random(),
        (Math.random() - 0.5) * 0.6,
        0.5,
        0.26,
        0.05,
        COLOR.adrenalineHot,
        { glow: true, drag: 2, spin: 4 },
      );
    }
  }

  /** 選到腎上腺素：兩圈紅光環＋往外噴一圈火星 */
  adrenalineBurst(x: number, z: number): void {
    this.spawn(SPRITE.RING, x, 0.9, z, 0, 0, 0, 0.35, 0.4, 3.2, COLOR.adrenaline, { glow: true });
    this.spawn(SPRITE.RING, x, 0.9, z, 0, 0, 0, 0.55, 0.3, 4.6, COLOR.adrenalineHot, { glow: true, alpha: 0.6 });
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      this.spawn(SPRITE.SPARKLE, x, 0.9, z, Math.sin(a) * 4, 1 + Math.random() * 1.5, Math.cos(a) * 4, 0.5, 0.36, 0.06, COLOR.adrenalineHot, {
        glow: true,
        drag: 3,
        spin: 5,
      });
    }
  }

  /** 撿到補給：一圈光環＋往外噴的閃光（發光疊加） */
  sparkle(x: number, y: number, z: number, color: number): void {
    this.spawn(SPRITE.RING, x, y, z, 0, 0, 0, 0.3, 0.3, 1.8, color, { glow: true });
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      this.spawn(SPRITE.SPARKLE, x, y, z, Math.sin(a) * 2.2, 1.2 + Math.random(), Math.cos(a) * 2.2, 0.4, 0.32, 0.08, color, {
        glow: true,
        drag: 3,
        rot: 0,
        spin: 3,
      });
    }
  }

  /** 角色解鎖大爆發：雙層炫光衝擊環＋沖天光柱＋旋轉星芒彩屑噴泉 */
  characterUnlock(x: number, z: number, accentColor: number): void {
    // 雙層擴散光環（白金內環＋角色主題色外環）＋中心爆閃
    this.spawn(SPRITE.RING, x, 0.95, z, 0, 0, 0, 0.42, 0.4, 3.6, 0xfff6cc, { glow: true, alpha: 0.95 });
    this.spawn(SPRITE.RING, x, 0.85, z, 0, 0, 0, 0.62, 0.35, 5.2, accentColor, { glow: true, alpha: 0.88 });
    this.spawn(SPRITE.SPARK, x, 1.0, z, 0, 0, 0, 0.16, 2.6, 0.8, 0xffffff, { glow: true, hold: true });

    // 沖天光柱細線
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + Math.random() * 0.25;
      const r = 0.25 + Math.random() * 0.45;
      this.spawn(
        SPRITE.TRACER,
        x + Math.sin(a) * r,
        0.25 + Math.random() * 0.4,
        z + Math.cos(a) * r,
        Math.sin(a) * 0.4,
        5.5 + Math.random() * 3.5,
        Math.cos(a) * 0.4,
        0.48 + Math.random() * 0.18,
        0.13,
        0.04,
        k % 2 === 0 ? 0xffef99 : accentColor,
        { glow: true, align: true, stretch: 5.5, drag: 2.2 },
      );
    }

    // 360° 旋轉星芒彩屑噴泉
    for (let k = 0; k < 26; k++) {
      const a = (k / 26) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
      const sp = 1.6 + Math.random() * 3.2;
      const col = k % 3 === 0 ? 0xffffff : k % 3 === 1 ? 0xffd23f : accentColor;
      this.spawn(
        SPRITE.SPARKLE,
        x + Math.sin(a) * 0.25,
        0.65 + Math.random() * 0.8,
        z + Math.cos(a) * 0.25,
        Math.sin(a) * sp,
        2.6 + Math.random() * 3.2,
        Math.cos(a) * sp,
        0.75 + Math.random() * 0.35,
        0.34 + Math.random() * 0.14,
        0.05,
        col,
        { glow: true, gravity: 7.5, drag: 1.4, spin: (Math.random() < 0.5 ? -1 : 1) * (5 + Math.random() * 5) },
      );
    }
  }

  /** 巨石砸地：熾紅震波環＋碎石四散＋厚重塵煙 */
  boulderSmash(x: number, z: number, radius: number): void {
    this.spawn(SPRITE.RING, x, 0.12, z, 0, 0, 0, 0.38, 0.6, radius * 2.1, 0xff4c3b, { glow: true, alpha: 0.9 });
    this.spawn(SPRITE.SPARK, x, 0.35, z, 0, 0, 0, 0.14, 2.2, 1.0, COLOR.fire, { glow: true, hold: true });
    // 四散混凝土碎塊（帶重力落下）
    for (let k = 0; k < 14; k++) {
      const a = (k / 14) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      const sp = 2.6 + Math.random() * 4.4;
      this.spawn(
        SPRITE.DROP,
        x + Math.sin(a) * 0.35,
        0.35,
        z + Math.cos(a) * 0.35,
        Math.sin(a) * sp,
        3.2 + Math.random() * 3.4,
        Math.cos(a) * sp,
        0.65 + Math.random() * 0.25,
        0.24 + Math.random() * 0.16,
        0.14,
        k % 3 === 0 ? 0x8b7e91 : 0x524858,
        { gravity: 15, drag: 1.4, spin: (Math.random() - 0.5) * 14 },
      );
    }
    // 滾滾揚塵煙霧
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + Math.random() * 0.4;
      const sp = 1.4 + Math.random() * 2.2;
      this.spawn(
        SPRITE.SMOKE,
        x + Math.sin(a) * 0.5,
        0.25,
        z + Math.cos(a) * 0.5,
        Math.sin(a) * sp,
        0.6 + Math.random() * 0.9,
        Math.cos(a) * sp,
        0.65 + Math.random() * 0.25,
        0.65,
        1.55,
        k % 2 === 0 ? COLOR.smoke : COLOR.dust,
        { drag: 2.6, alpha: 0.72, spin: (Math.random() - 0.5) * 2 },
      );
    }
  }

  /** 殘留裂地傷害區：緩緩升起的暗紅火星與熱煙 */
  craterEmber(x: number, z: number, radius: number): void {
    const a = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.random()) * radius;
    const px = x + Math.sin(a) * r;
    const pz = z + Math.cos(a) * r;
    this.spawn(
      SPRITE.SPARKLE,
      px,
      0.12,
      pz,
      (Math.random() - 0.5) * 0.4,
      1.1 + Math.random() * 0.9,
      (Math.random() - 0.5) * 0.4,
      0.55 + Math.random() * 0.25,
      0.16,
      0.04,
      Math.random() < 0.5 ? 0xff5438 : 0xffaa44,
      { glow: true, drag: 1.5, alpha: 0.85 },
    );
  }

  /** 連動【碎冰爆裂】：青白冰霜擴散環＋四散冰晶碎片 */
  iceShatter(x: number, z: number, radius: number, awakened: boolean): void {
    const col = awakened ? 0xb5f8ff : 0x7ae8ff;
    this.spawn(SPRITE.RING, x, 0.35, z, 0, 0, 0, 0.32, 0.4, radius * 1.9, col, { glow: true, alpha: 0.9 });
    const count = awakened ? 10 : 6;
    for (let k = 0; k < count; k++) {
      const a = (k / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.4;
      const sp = 2.8 + Math.random() * 3.4;
      this.spawn(
        SPRITE.SPARKLE,
        x,
        0.55,
        z,
        Math.sin(a) * sp,
        1.8 + Math.random() * 2.2,
        Math.cos(a) * sp,
        0.42,
        awakened ? 0.34 : 0.26,
        0.05,
        k % 2 === 0 ? 0xeaffff : col,
        { glow: true, gravity: 10, drag: 2, spin: 8 },
      );
    }
  }

  /** 連動【導電奶海】：藍白高壓電弧爆裂環＋跳動電火花 */
  electricBurst(x: number, z: number, radius: number, awakened: boolean): void {
    const col = awakened ? 0xc2ffff : 0x6ff6ff;
    this.spawn(SPRITE.RING, x, 0.22, z, 0, 0, 0, 0.26, 0.35, radius * 1.85, col, { glow: true, alpha: 0.92 });
    const count = awakened ? 8 : 5;
    for (let k = 0; k < count; k++) {
      const a = (k / count) * Math.PI * 2 + Math.random() * 0.5;
      const sp = 3.2 + Math.random() * 3.2;
      this.spawn(
        SPRITE.TRACER,
        x,
        0.45,
        z,
        Math.sin(a) * sp,
        0.8 + Math.random() * 1.4,
        Math.cos(a) * sp,
        0.16,
        awakened ? 0.11 : 0.08,
        0.03,
        k % 2 === 0 ? 0xffffff : col,
        { glow: true, align: true, stretch: 4.5, drag: 4 },
      );
    }
  }

  /** 連動【血怒反甲】：暗紅霓虹反擊震盪環＋迸射紅火花 */
  bloodCounterWave(x: number, z: number, radius: number, awakened: boolean): void {
    const col = awakened ? 0xff4f8b : 0xff3055;
    this.spawn(SPRITE.RING, x, 0.3, z, 0, 0, 0, 0.32, 0.5, radius * 2.0, col, { glow: true, alpha: 0.95 });
    const count = awakened ? 10 : 6;
    for (let k = 0; k < count; k++) {
      const a = (k / count) * Math.PI * 2 + Math.random() * 0.3;
      const sp = 3.4 + Math.random() * 2.8;
      this.spawn(
        SPRITE.SPARKLE,
        x,
        0.55,
        z,
        Math.sin(a) * sp,
        1.2 + Math.random() * 1.6,
        Math.cos(a) * sp,
        0.38,
        0.28,
        0.05,
        awakened ? 0xff9ec2 : 0xff5a70,
        { glow: true, drag: 2.5, spin: 6 },
      );
    }
  }

  update(frameDt: number): void {
    const dt = frameDt;
    if (dt > 0) {
      for (let i = 0; i < this.count; i++) {
        this.life[i] -= dt;
        if (this.life[i] <= 0) {
          this.remove(i);
          i--;
          continue;
        }
        const k = Math.max(0, 1 - this.drag[i] * dt);
        this.vx[i] *= k;
        this.vz[i] *= k;
        this.vy[i] = this.vy[i] * k - this.gravity[i] * dt;
        this.x[i] += this.vx[i] * dt;
        this.y[i] += this.vy[i] * dt;
        this.z[i] += this.vz[i] * dt;
        if (this.y[i] < 0.03) {
          // 落地就停住（血滴濺在地上很快淡掉）
          this.y[i] = 0.03;
          this.vx[i] = this.vy[i] = this.vz[i] = 0;
        }
        this.rot[i] += this.spin[i] * dt;
      }
    }
    let nN = 0;
    let nB = 0;
    for (let i = 0; i < this.count; i++) {
      const t = 1 - this.life[i] / this.maxLife[i]; // 0 → 1
      const s = this.size0[i] + (this.size1[i] - this.size0[i]) * t;
      // 前段幾乎不透明，後段才淡出；火光全程不透明、一閃就沒
      const fade = this.hold[i] ? 1 : t < 0.5 ? 1 : 1 - (t - 0.5) / 0.5;
      const batch = this.glow[i] ? this.bright : this.normal;
      const slot = this.glow[i] ? nB++ : nN++;
      batch.set(
        slot,
        this.x[i],
        this.y[i],
        this.z[i],
        s * this.stretch[i],
        s,
        this.rot[i],
        this.frame[i],
        this.align[i] === 1,
        this.vx[i],
        this.vy[i],
        this.vz[i],
        this.r[i],
        this.g[i],
        this.b[i],
        this.alpha0[i] * fade,
      );
    }
    this.normal.commit(nN);
    this.bright.commit(nB);
  }

  private remove(i: number): void {
    const l = --this.count;
    if (i === l) return;
    this.x[i] = this.x[l]; this.y[i] = this.y[l]; this.z[i] = this.z[l];
    this.vx[i] = this.vx[l]; this.vy[i] = this.vy[l]; this.vz[i] = this.vz[l];
    this.life[i] = this.life[l]; this.maxLife[i] = this.maxLife[l];
    this.size0[i] = this.size0[l]; this.size1[i] = this.size1[l];
    this.stretch[i] = this.stretch[l];
    this.rot[i] = this.rot[l]; this.spin[i] = this.spin[l];
    this.frame[i] = this.frame[l]; this.align[i] = this.align[l]; this.glow[i] = this.glow[l];
    this.gravity[i] = this.gravity[l]; this.drag[i] = this.drag[l];
    this.r[i] = this.r[l]; this.g[i] = this.g[l]; this.b[i] = this.b[l];
    this.alpha0[i] = this.alpha0[l];
    this.hold[i] = this.hold[l];
  }
}
