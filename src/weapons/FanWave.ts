import * as THREE from 'three';
import { EnemySystem } from '../entities/EnemySystem';
import type { ParticleSystem } from '../entities/ParticleSystem';
import type { CombatMods } from '../systems/Abilities';
import type { SpatialHash } from '../systems/SpatialHash';
import type { ChunkManager } from '../world/ChunkManager';
import type { SynergyTier } from '../systems/Synergies';

const MAX_WAVES = 14;
const ARC_SEGMENTS = 24;

interface WaveSlot {
  active: boolean;
  ox: number;
  oz: number;
  yaw: number;
  halfArc: number;
  range: number;
  speed: number;
  radius: number;
  prevRadius: number;
  damage: number;
  knockback: number;
  berserk: boolean;
  hitIds: Set<number>;
  group: THREE.Group;
  coreMesh: THREE.Mesh;
  glowMesh: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  glowMat: THREE.MeshBasicMaterial;
}

/** 建立 1 單位半徑、半張角為 1 弧度的基準扇形彎月網格（實際張角與半徑每道光波即時套用） */
function createFanArcGeometry(innerR: number, outerR: number, halfArcRad: number): THREE.BufferGeometry {
  const pos = new Float32Array((ARC_SEGMENTS + 1) * 2 * 3);
  const colors = new Float32Array((ARC_SEGMENTS + 1) * 2 * 3);
  const indices: number[] = [];
  for (let i = 0; i <= ARC_SEGMENTS; i++) {
    const t = i / ARC_SEGMENTS; // 0..1
    const a = (t * 2 - 1) * halfArcRad; // -halfArc .. +halfArc
    const edgeFade = Math.sin(t * Math.PI); // 兩端漸淡成銳利彎月尖角
    const sinA = Math.sin(a);
    const cosA = Math.cos(a);
    // 內緣（尾部較透明）
    const i0 = i * 2;
    pos[i0 * 3] = sinA * innerR;
    pos[i0 * 3 + 1] = 0;
    pos[i0 * 3 + 2] = cosA * innerR;
    colors[i0 * 3] = 0.25 * edgeFade;
    colors[i0 * 3 + 1] = 0.25 * edgeFade;
    colors[i0 * 3 + 2] = 0.25 * edgeFade;
    // 外緣（波峰最亮）
    const i1 = i0 + 1;
    pos[i1 * 3] = sinA * outerR;
    pos[i1 * 3 + 1] = 0;
    pos[i1 * 3 + 2] = cosA * outerR;
    colors[i1 * 3] = edgeFade;
    colors[i1 * 3 + 1] = edgeFade;
    colors[i1 * 3 + 2] = edgeFade;
    if (i < ARC_SEGMENTS) {
      const n0 = (i + 1) * 2;
      const n1 = n0 + 1;
      indices.push(i0, i1, n1, i0, n1, n0);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  return geo;
}

/** 依當次張角即時重算扇形頂點位置（零物件配置，直接在原 BufferAttribute 更新） */
function updateArcGeometry(geo: THREE.BufferGeometry, innerR: number, outerR: number, halfArcRad: number): void {
  const attr = geo.getAttribute('position') as THREE.BufferAttribute;
  const arr = attr.array as Float32Array;
  for (let i = 0; i <= ARC_SEGMENTS; i++) {
    const t = i / ARC_SEGMENTS;
    const a = (t * 2 - 1) * halfArcRad;
    const sinA = Math.sin(a);
    const cosA = Math.cos(a);
    // 兩端稍微收窄成弧形月刃
    const taper = 0.35 + 0.65 * Math.sin(t * Math.PI);
    const rIn = outerR - (outerR - innerR) * taper;
    const i0 = i * 2;
    arr[i0 * 3] = sinA * rIn;
    arr[i0 * 3 + 2] = cosA * rIn;
    const i1 = i0 + 1;
    arr[i1 * 3] = sinA * outerR;
    arr[i1 * 3 + 2] = cosA * outerR;
  }
  attr.needsUpdate = true;
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export interface FanWaveHitCallback {
  onHit(enemyIdx: number, bx: number, by: number, bz: number, dmg: number, crit: boolean): void;
}

/**
 * 奶蛋專屬主武器：扇形光波（聖奶光弧）。
 * - 往前擴散推進的發光扇形能量波，自帶大範圍穿透與柔和擊退
 * - 吃全部升級卡：奶泡增量加傷、連發加速、散射加寬扇角、貫穿加射程、冰奶／暴擊／背水一戰／狙擊／狂暴全支援
 */
export class FanWave {
  private cooldown = 0;
  private readonly waves: WaveSlot[] = [];
  private readonly queryBuf = new Int32Array(512);
  private readonly root = new THREE.Group();
  /** 【過載穿透】累積的穿透計數與下次光波充能層數 */
  private overchargeHits = 0;
  private overchargeStacks = 0;

  /** 由 Abilities.recomputeStats 計算填入 */
  readonly stats = {
    interval: 0.62,
    damage: 18,
    range: 7.4,
    speed: 19,
    arcRad: (66 * Math.PI) / 180,
    knockback: 0.6,
  };

  constructor(scene: THREE.Scene) {
    for (let i = 0; i < MAX_WAVES; i++) {
      const group = new THREE.Group();
      group.visible = false;

      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xfff8cc,
        vertexColors: true,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const glowMat = new THREE.MeshBasicMaterial({
        color: 0xffe066,
        vertexColors: true,
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });

      const coreMesh = new THREE.Mesh(createFanArcGeometry(0.84, 1.0, 0.58), coreMat);
      coreMesh.position.y = 0.04;
      coreMesh.frustumCulled = false;

      const glowMesh = new THREE.Mesh(createFanArcGeometry(0.56, 1.06, 0.62), glowMat);
      glowMesh.frustumCulled = false;

      group.add(glowMesh, coreMesh);
      this.root.add(group);

      this.waves.push({
        active: false,
        ox: 0,
        oz: 0,
        yaw: 0,
        halfArc: 0.58,
        range: 7.4,
        speed: 19,
        radius: 0,
        prevRadius: 0,
        damage: 18,
        knockback: 0.6,
        berserk: false,
        hitIds: new Set<number>(),
        group,
        coreMesh,
        glowMesh,
        coreMat,
        glowMat,
      });
    }
    scene.add(this.root);
  }

  /** 開局預編譯 shader 用 */
  setVisibleForPrecompile(on: boolean): void {
    const w = this.waves[0];
    if (w) w.group.visible = on || w.active;
  }

  reset(): void {
    this.cooldown = 0;
    this.overchargeHits = 0;
    this.overchargeStacks = 0;
    for (const w of this.waves) {
      w.active = false;
      w.hitIds.clear();
      w.group.visible = false;
    }
  }

  /** 嘗試發射一道扇形光波；有發射時回傳 true */
  tryFire(
    dt: number,
    firing: boolean,
    fromX: number,
    fromZ: number,
    dirX: number,
    dirZ: number,
    berserk: boolean,
    overchargeTier: SynergyTier = 0,
  ): boolean {
    if (this.cooldown > 0) this.cooldown -= dt;
    if (!firing || this.cooldown > 0) return false;

    const slot = this.waves.find((w) => !w.active) ?? this.waves[0];
    const s = this.stats;
    const halfArc = Math.min((150 * Math.PI) / 360, s.arcRad * 0.5);
    const stacks = overchargeTier > 0 ? this.overchargeStacks : 0;
    this.overchargeStacks = 0;
    const ocMul = stacks > 0 ? 1 + stacks * (overchargeTier === 2 ? 0.25 : 0.18) : 1;

    slot.active = true;
    slot.ox = fromX;
    slot.oz = fromZ;
    slot.yaw = Math.atan2(dirX, dirZ);
    slot.halfArc = halfArc;
    slot.range = s.range;
    slot.speed = s.speed;
    slot.radius = 0.55;
    slot.prevRadius = 0.25;
    slot.damage = s.damage * ocMul;
    slot.knockback = s.knockback;
    slot.berserk = berserk;
    slot.hitIds.clear();

    updateArcGeometry(slot.coreMesh.geometry, 0.82, 1.0, halfArc);
    updateArcGeometry(slot.glowMesh.geometry, 0.52, 1.06, halfArc * 1.05);
    const charged = stacks > 0;
    slot.coreMat.color.setHex(berserk ? 0xffd2cc : charged ? 0xffffff : 0xfffbe0);
    slot.glowMat.color.setHex(berserk ? 0xff5a4f : charged ? 0xffd23f : 0x7ef3ff);
    slot.group.position.set(fromX, 0.72, fromZ);
    slot.group.rotation.y = slot.yaw;
    slot.group.scale.setScalar(slot.radius);
    slot.group.visible = true;

    this.cooldown += s.interval;
    return true;
  }

  /** 推進所有活躍的扇形光波並判定命中殭屍 */
  updateWaves(
    dt: number,
    enemies: EnemySystem,
    hash: SpatialHash,
    chunks: ChunkManager,
    mods: CombatMods,
    lastStandMul: number,
    particles: ParticleSystem,
    cb: FanWaveHitCallback,
    overchargeTier: SynergyTier = 0,
  ): void {
    const buf = this.queryBuf;
    for (const w of this.waves) {
      if (!w.active) continue;
      w.prevRadius = w.radius;
      w.radius += w.speed * dt;
      if (w.radius >= w.range) {
        w.active = false;
        w.group.visible = false;
        continue;
      }

      const queryR = w.radius + EnemySystem.maxRadius + 0.3;
      const n = hash.query(w.ox, w.oz, queryR, buf);
      const bandIn = Math.max(0.15, w.prevRadius - 0.55);
      const bandOut = w.radius + 0.35;

      for (let k = 0; k < n; k++) {
        const i = buf[k];
        if (i >= enemies.count || enemies.hp[i] <= 0) continue;
        const eid = enemies.id[i];
        if (w.hitIds.has(eid)) continue;

        const dx = enemies.x[i] - w.ox;
        const dz = enemies.z[i] - w.oz;
        const d = Math.hypot(dx, dz);
        const rad = enemies.rad[i];
        if (d + rad < bandIn || d - rad > bandOut) continue;

        // 角度檢查（含敵人半徑的寬容角，貼身不會漏判）
        const ang = Math.atan2(dx, dz);
        const angTol = d > 0.25 ? Math.asin(Math.min(1, rad / d)) : Math.PI;
        if (Math.abs(wrapAngle(ang - w.yaw)) > w.halfArc + angTol) continue;

        // 簡易視線阻擋（不穿建築牆壁）
        if (d > 1.2 && this.isLineBlocked(w.ox, w.oz, enemies.x[i], enemies.z[i], chunks)) continue;

        w.hitIds.add(eid);
        const nx = d > 0.01 ? dx / d : Math.sin(w.yaw);
        const nz = d > 0.01 ? dz / d : Math.cos(w.yaw);
        let dmg = w.damage * lastStandMul;
        const crit = mods.critChance > 0 && Math.random() < mods.critChance;
        if (crit) dmg *= mods.critMul;
        enemies.hit(i, dmg, nx, nz, w.knockback);
        if (mods.iceSlow > 0) enemies.applySlow(i, 1 - mods.iceSlow, mods.iceTime, 'ice');
        if (overchargeTier > 0) {
          const perStack = overchargeTier === 2 ? 3 : 4;
          const maxStacks = overchargeTier === 2 ? 4 : 3;
          this.overchargeHits++;
          if (this.overchargeHits >= perStack) {
            this.overchargeHits = 0;
            if (this.overchargeStacks < maxStacks) this.overchargeStacks++;
          }
        }
        particles.hit(enemies.x[i], 0.78, enemies.z[i], nx, nz);
        cb.onHit(i, enemies.x[i], 0.78, enemies.z[i], dmg, crit);
      }
    }
  }

  private isLineBlocked(x0: number, z0: number, x1: number, z1: number, chunks: ChunkManager): boolean {
    const steps = 3;
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      if (chunks.isBlocked(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, 0.05)) return true;
    }
    return false;
  }

  render(): void {
    for (const w of this.waves) {
      if (!w.active) continue;
      const frac = Math.min(1, w.radius / w.range);
      const fade = frac < 0.7 ? 1 : 1 - (frac - 0.7) / 0.3;
      w.group.position.set(w.ox, 0.72, w.oz);
      w.group.scale.set(w.radius, 1, w.radius);
      w.coreMat.opacity = 0.95 * fade;
      w.glowMat.opacity = 0.72 * fade;
    }
  }
}
