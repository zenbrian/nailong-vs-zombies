import * as THREE from 'three';
import { CONFIG } from '../config';
import { outlineMaterial, toonMaterial } from '../world/toon';
import { BEHEMOTH, BH_WINDUP, type EnemySystem } from './EnemySystem';
import type { ParticleSystem } from './ParticleSystem';
import type { Player } from './Player';

const MAX_BOULDERS = 12;

interface ActiveBoulder {
  active: boolean;
  /** 'windup' = 舉在巨石巨屍手上蓄力；'flight' = 空中拋物線飛行 */
  phase: 'windup' | 'flight';
  ownerId: number;
  sx: number;
  sy: number;
  sz: number;
  tx: number;
  tz: number;
  elapsed: number;
  windupTime: number;
  flightTime: number;
  spinX: number;
  spinZ: number;
  // 3D 物件（預先建立、重複利用）
  rockGroup: THREE.Group;
  shadow: THREE.Mesh;
  ringOuter: THREE.Mesh;
  ringFill: THREE.Mesh;
  ringOuterMat: THREE.MeshBasicMaterial;
  ringFillMat: THREE.MeshBasicMaterial;
}

interface ActiveHazard {
  active: boolean;
  x: number;
  z: number;
  life: number;
  maxLife: number;
  emberCd: number;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  rim: THREE.Mesh;
  rimMat: THREE.MeshBasicMaterial;
}

export interface BoulderCallbacks {
  onImpact?: (x: number, z: number) => void;
  onHazardTick?: (x: number, z: number) => void;
}

/** 製作凹凸不平的混凝土巨石幾何（卡通陰影＋描邊效果佳） */
function createBoulderGeometry(radius: number): THREE.BufferGeometry {
  const geo = new THREE.DodecahedronGeometry(radius, 0);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    // 用座標決定性微擾，讓相同位置的頂點偏移一致不裂縫
    const h = Math.sin(x * 13.7 + y * 7.3 + z * 19.1) * 0.14 + Math.cos(y * 17.3 - z * 11.9) * 0.08;
    const s = 1 + h;
    pos.setXYZ(i, x * s, y * (s * 0.92), z * s);
  }
  geo.computeVertexNormals();
  return geo;
}

/** 程式繪製裂地焦痕／碎石貼圖（暗紅裂縫＋焦黑柏油邊緣，暗夜街道上極易辨識） */
function createCraterTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext('2d')!;
  const c = size / 2;

  // 1. 焦黑柏油底盤（外緣羽化透明）
  const bg = g.createRadialGradient(c, c, 12, c, c, c * 0.95);
  bg.addColorStop(0, 'rgba(32, 10, 14, 0.92)');
  bg.addColorStop(0.58, 'rgba(42, 14, 22, 0.78)');
  bg.addColorStop(0.84, 'rgba(95, 22, 32, 0.45)');
  bg.addColorStop(1, 'rgba(20, 6, 12, 0)');
  g.fillStyle = bg;
  g.beginPath();
  g.arc(c, c, c * 0.96, 0, Math.PI * 2);
  g.fill();

  // 2. 放射狀熾紅裂縫（外粗暗紅＋內細亮橘紅）
  const rays = 11;
  for (let k = 0; k < rays; k++) {
    const baseA = (k / rays) * Math.PI * 2 + (k % 2 ? 0.14 : -0.09);
    const len = c * (0.64 + ((k * 37) % 10) * 0.026);
    const pts: [number, number][] = [[c, c]];
    let a = baseA;
    for (let s = 1; s <= 4; s++) {
      a += Math.sin(k * 5.1 + s * 2.7) * 0.22;
      const r = (len * s) / 4;
      pts.push([c + Math.cos(a) * r, c + Math.sin(a) * r]);
    }
    const stroke = (color: string, w: number): void => {
      g.strokeStyle = color;
      g.lineWidth = w;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.beginPath();
      g.moveTo(pts[0][0], pts[0][1]);
      for (let s = 1; s < pts.length; s++) g.lineTo(pts[s][0], pts[s][1]);
      g.stroke();
    };
    stroke('rgba(255, 45, 70, 0.75)', 6.5);
    stroke('rgba(255, 165, 65, 0.92)', 2.4);
  }

  // 3. 散落的深灰碎石塊
  for (let k = 0; k < 22; k++) {
    const a = k * 2.399;
    const r = c * (0.2 + ((k * 29) % 100) * 0.0064);
    const px = c + Math.cos(a) * r;
    const py = c + Math.sin(a) * r;
    const sz = 4 + (k % 5) * 2.4;
    g.fillStyle = k % 3 === 0 ? 'rgba(110, 98, 114, 0.85)' : 'rgba(54, 42, 58, 0.9)';
    g.strokeStyle = '#12081c';
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(px - sz, py - sz * 0.4);
    g.lineTo(px + sz * 0.4, py - sz);
    g.lineTo(px + sz, py + sz * 0.3);
    g.lineTo(px - sz * 0.2, py + sz * 0.8);
    g.closePath();
    g.fill();
    g.stroke();
  }

  // 4. 中心高熱核心微光
  const core = g.createRadialGradient(c, c, 2, c, c, c * 0.32);
  core.addColorStop(0, 'rgba(255, 130, 60, 0.52)');
  core.addColorStop(1, 'rgba(255, 50, 70, 0)');
  g.fillStyle = core;
  g.beginPath();
  g.arc(c, c, c * 0.32, 0, Math.PI * 2);
  g.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 程式繪製柔邊暗紅餘熱警示暈（取代生硬幾何細框，用加法混色標示實際傷害範圍並呼吸脈動） */
function createHeatGlowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext('2d')!;
  const c = size / 2;

  // 中心微暖餘熱＋靠近傷害邊界的柔和暗紅警示帶，外緣完全羽化到 0（無硬幾何線）
  const grad = g.createRadialGradient(c, c, 0, c, c, c);
  grad.addColorStop(0, 'rgba(255, 75, 30, 0.36)');
  grad.addColorStop(0.5, 'rgba(210, 35, 28, 0.16)');
  grad.addColorStop(0.76, 'rgba(255, 58, 38, 0.42)');
  grad.addColorStop(0.88, 'rgba(255, 42, 48, 0.22)');
  grad.addColorStop(1, 'rgba(255, 20, 30, 0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * 巨石巨屍的巨石拋投、地面預警紅圈與殘留裂地持續傷害區（物件池、零執行期 GC）。
 * - 拋物線最高點約 7.5m，直接越過建築與障礙砸入死路，迫使玩家保持走位。
 * - 只傷害玩家，不誤傷其他殭屍。
 */
export class BoulderHazardSystem {
  private readonly boulders: ActiveBoulder[] = [];
  private readonly hazards: ActiveHazard[] = [];
  private readonly tmpPos = { x: 0, z: 0 };
  /** 踩進裂地後第一次扣血前的緩衝（秒） */
  private static readonly HAZARD_ENTRY_DELAY = 0.12;
  private hazardTickCd = BoulderHazardSystem.HAZARD_ENTRY_DELAY;
  private pulseTime = 0;
  /** 難度傷害倍率（同步套用在巨石砸地與裂地持續傷害） */
  damageMul = 1;

  constructor(scene: THREE.Scene) {
    const bh = CONFIG.behemoth;
    const rockGeo = createBoulderGeometry(bh.boulderRadius);
    const rockMat = toonMaterial(0x736c77);
    const rockOutlineMat = outlineMaterial(CONFIG.pickup.outlineColor);
    const shadowGeo = new THREE.CircleGeometry(bh.boulderRadius * 1.15, 20).rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    const ringOuterGeo = new THREE.RingGeometry(bh.impactRadius - 0.16, bh.impactRadius, 36).rotateX(-Math.PI / 2);
    const ringFillGeo = new THREE.CircleGeometry(bh.impactRadius, 36).rotateX(-Math.PI / 2);

    for (let i = 0; i < MAX_BOULDERS; i++) {
      const rockGroup = new THREE.Group();
      const body = new THREE.Mesh(rockGeo, rockMat);
      const outline = new THREE.Mesh(rockGeo, rockOutlineMat);
      outline.scale.setScalar(1.07);
      rockGroup.add(body, outline);
      rockGroup.visible = false;
      scene.add(rockGroup);

      const shadow = new THREE.Mesh(shadowGeo, shadowMat);
      shadow.position.y = 0.04;
      shadow.visible = false;
      scene.add(shadow);

      const ringOuterMat = new THREE.MeshBasicMaterial({
        color: 0xff3b4f,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const ringOuter = new THREE.Mesh(ringOuterGeo, ringOuterMat);
      ringOuter.position.y = 0.05;
      ringOuter.renderOrder = 3;
      ringOuter.visible = false;
      scene.add(ringOuter);

      const ringFillMat = new THREE.MeshBasicMaterial({
        color: 0xff3b4f,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const ringFill = new THREE.Mesh(ringFillGeo, ringFillMat);
      ringFill.position.y = 0.045;
      ringFill.renderOrder = 2;
      ringFill.visible = false;
      scene.add(ringFill);

      this.boulders.push({
        active: false,
        phase: 'windup',
        ownerId: 0,
        sx: 0,
        sy: 0,
        sz: 0,
        tx: 0,
        tz: 0,
        elapsed: 0,
        windupTime: bh.windupTime,
        flightTime: bh.flightTime,
        spinX: 0,
        spinZ: 0,
        rockGroup,
        shadow,
        ringOuter,
        ringFill,
        ringOuterMat,
        ringFillMat,
      });
    }

    const fallbackTex = createCraterTexture();
    const heatGlowTex = createHeatGlowTexture();
    const craterGeo = new THREE.PlaneGeometry(bh.hazardRadius * 2.55, bh.hazardRadius * 2.55).rotateX(-Math.PI / 2);
    const rimGeo = new THREE.PlaneGeometry(bh.hazardRadius * 2.45, bh.hazardRadius * 2.45).rotateX(-Math.PI / 2);
    for (let i = 0; i < bh.maxHazards; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: fallbackTex,
        transparent: true,
        opacity: 0.96,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      const mesh = new THREE.Mesh(craterGeo, mat);
      mesh.position.y = 0.032;
      mesh.renderOrder = 1;
      mesh.visible = false;
      scene.add(mesh);

      const rimMat = new THREE.MeshBasicMaterial({
        map: heatGlowTex,
        transparent: true,
        opacity: 0.52,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      });
      const rim = new THREE.Mesh(rimGeo, rimMat);
      rim.position.y = 0.036;
      rim.renderOrder = 2;
      rim.visible = false;
      scene.add(rim);

      this.hazards.push({
        active: false,
        x: 0,
        z: 0,
        life: 0,
        maxLife: bh.hazardDuration,
        emberCd: 0,
        mesh,
        mat,
        rim,
        rimMat,
      });
    }

    // 非同步載入兩款暗夜柏油裂地餘燼 PNG 貼圖（交替分配，減少場上重複感）
    const loader = new THREE.TextureLoader();
    const craterTexes: (THREE.Texture | null)[] = [null, null];
    let fallbackDisposed = false;
    const applyCraterTextures = (): void => {
      const t0 = craterTexes[0];
      const t1 = craterTexes[1];
      if (!t0 && !t1) return;
      for (let i = 0; i < this.hazards.length; i++) {
        const chosen = i % 2 === 0 ? (t0 ?? t1)! : (t1 ?? t0)!;
        const h = this.hazards[i];
        if (h.mat.map !== chosen) {
          h.mat.map = chosen;
          h.mat.needsUpdate = true;
        }
      }
      if (!fallbackDisposed) {
        fallbackDisposed = true;
        fallbackTex.dispose();
      }
    };
    const urls = [`${import.meta.env.BASE_URL}textures/crater_hazard.png`, `${import.meta.env.BASE_URL}textures/crater_hazard_2.png`];
    urls.forEach((url, idx) => {
      loader.load(
        url,
        (tex) => {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = 4;
          craterTexes[idx] = tex;
          applyCraterTextures();
        },
        undefined,
        () => {
          // 載入失敗時沿用另一款或程式備案貼圖
        },
      );
    });
  }

  /** 開局預編譯材質 shader 用，避免 2:00 第一次丟巨石時畫面頓一下 */
  setVisibleForPrecompile(on: boolean): void {
    const b = this.boulders[0];
    if (b) {
      b.rockGroup.visible = on || b.active;
      b.shadow.visible = on || (b.active && b.phase === 'flight');
      b.ringOuter.visible = on || b.active;
      b.ringFill.visible = on || b.active;
    }
    const h = this.hazards[0];
    if (h) {
      h.mesh.visible = on || h.active;
      h.rim.visible = on || h.active;
    }
  }

  reset(): void {
    this.hazardTickCd = BoulderHazardSystem.HAZARD_ENTRY_DELAY;
    for (const b of this.boulders) {
      b.active = false;
      b.rockGroup.visible = false;
      b.shadow.visible = false;
      b.ringOuter.visible = false;
      b.ringFill.visible = false;
    }
    for (const h of this.hazards) {
      h.active = false;
      h.mesh.visible = false;
      h.rim.visible = false;
    }
  }

  /** 巨石巨屍開始舉石蓄力：在目標點顯示預警紅圈、並在巨屍手上生成蓄力巨石 */
  startWindup(
    ownerId: number,
    x: number,
    z: number,
    tx: number,
    tz: number,
    windupTime: number,
    flightTime: number,
  ): void {
    const slot = this.boulders.find((b) => !b.active);
    if (!slot) return;
    slot.active = true;
    slot.phase = 'windup';
    slot.ownerId = ownerId;
    slot.sx = x;
    slot.sy = 0.5;
    slot.sz = z;
    slot.tx = tx;
    slot.tz = tz;
    slot.elapsed = 0;
    slot.windupTime = windupTime;
    slot.flightTime = flightTime;
    slot.spinX = 4.2 + Math.random() * 2.5;
    slot.spinZ = (Math.random() < 0.5 ? -1 : 1) * (2.6 + Math.random() * 2.2);

    slot.ringOuter.position.set(tx, 0.05, tz);
    slot.ringFill.position.set(tx, 0.045, tz);
    slot.ringFill.scale.setScalar(0.08);
    slot.ringOuter.visible = true;
    slot.ringFill.visible = true;
    slot.rockGroup.visible = true;
    slot.shadow.visible = false;
  }

  /** 蓄力完成正式拋出：切換為空中拋物線飛行 */
  releaseThrow(
    ownerId: number,
    sx: number,
    sy: number,
    sz: number,
    tx: number,
    tz: number,
    flightTime: number,
  ): void {
    let slot = this.boulders.find((b) => b.active && b.phase === 'windup' && b.ownerId === ownerId);
    if (!slot) {
      slot = this.boulders.find((b) => !b.active);
      if (!slot) return;
      slot.active = true;
      slot.ownerId = ownerId;
      slot.windupTime = 0;
      slot.ringOuter.position.set(tx, 0.05, tz);
      slot.ringFill.position.set(tx, 0.045, tz);
      slot.ringOuter.visible = true;
      slot.ringFill.visible = true;
    }
    slot.phase = 'flight';
    slot.sx = sx;
    slot.sy = sy;
    slot.sz = sz;
    slot.tx = tx;
    slot.tz = tz;
    slot.elapsed = 0;
    slot.flightTime = flightTime;
    slot.rockGroup.scale.setScalar(1);
    slot.rockGroup.visible = true;
    slot.shadow.visible = true;
  }

  /** 巨石巨屍在蓄力中途被擊殺：取消未拋出的巨石與預警紅圈 */
  cancelWindup(ownerId: number): void {
    for (const b of this.boulders) {
      if (b.active && b.phase === 'windup' && b.ownerId === ownerId) {
        b.active = false;
        b.rockGroup.visible = false;
        b.shadow.visible = false;
        b.ringOuter.visible = false;
        b.ringFill.visible = false;
      }
    }
  }

  /** 固定步長邏輯更新：推進飛行巨石、判定砸地爆發與地形持續傷害／緩速 */
  update(dt: number, player: Player, particles: ParticleSystem, cb: BoulderCallbacks = {}): void {
    const bh = CONFIG.behemoth;

    // 1. 推進蓄力與空中飛行中的巨石
    for (const b of this.boulders) {
      if (!b.active) continue;
      b.elapsed += dt;
      if (b.phase === 'flight' && b.elapsed >= b.flightTime) {
        this.impact(b, player, particles, cb);
      }
    }

    // 2. 更新殘留裂地傷害區，並判定玩家是否踩在區內
    let inHazard = false;
    const hitR = bh.hazardRadius + CONFIG.player.radius * 0.55;
    const hitR2 = hitR * hitR;

    for (const h of this.hazards) {
      if (!h.active) continue;
      h.life -= dt;
      if (h.life <= 0) {
        h.active = false;
        h.mesh.visible = false;
        h.rim.visible = false;
        continue;
      }
      const dx = player.x - h.x;
      const dz = player.z - h.z;
      if (dx * dx + dz * dz <= hitR2) inHazard = true;

      h.emberCd -= dt;
      if (h.emberCd <= 0) {
        h.emberCd = 0.16 + Math.random() * 0.14;
        particles.craterEmber(h.x, h.z, bh.hazardRadius * 0.85);
      }
    }

    if (inHazard) {
      player.hazardSlowMul = bh.hazardSlowMul;
      this.hazardTickCd -= dt;
      if (this.hazardTickCd <= 0) {
        this.hazardTickCd = bh.hazardTickInterval;
        player.takeHazardDamage(bh.hazardTickDamage * this.damageMul);
        cb.onHazardTick?.(player.x, player.z);
      }
    } else {
      player.hazardSlowMul = 1;
      // 在外面時冷卻照常倒數，但至少保留極短緩衝：一踩進不會 0 毫秒暴扣，進進出出也洗不掉冷卻
      this.hazardTickCd = Math.max(BoulderHazardSystem.HAZARD_ENTRY_DELAY, this.hazardTickCd - dt);
    }
  }

  /** 每幀渲染更新：同步舉起中／飛行中巨石位置、預警紅圈填充與裂地淡出動畫 */
  render(alpha: number, frameDt: number, enemies: EnemySystem): void {
    const bh = CONFIG.behemoth;
    const scale = CONFIG.enemy.kinds[BEHEMOTH].scale;
    const bhHeight = CONFIG.enemy.modelHeight * scale;
    this.pulseTime += frameDt;
    const pulse = 0.5 + 0.5 * Math.sin(this.pulseTime * 11);

    for (const b of this.boulders) {
      if (!b.active) continue;
      const total = Math.max(0.01, b.windupTime + b.flightTime);
      const prog =
        b.phase === 'windup'
          ? Math.min(1, b.elapsed / total)
          : Math.min(1, (b.windupTime + b.elapsed) / total);

      b.ringFill.scale.setScalar(0.08 + 0.92 * prog);
      b.ringFillMat.opacity = 0.16 + 0.24 * prog;
      b.ringOuterMat.opacity = 0.65 + 0.35 * pulse;

      if (b.phase === 'windup') {
        // 找到正在蓄力的巨石巨屍，將巨石從腳邊挖起並隨雙手舉過頭頂
        let found = false;
        for (let i = 0; i < enemies.count; i++) {
          if (enemies.id[i] === b.ownerId && enemies.kind[i] === BEHEMOTH && enemies.bState[i] === BH_WINDUP) {
            enemies.getRenderPos(i, alpha, this.tmpPos);
            const u = Math.max(0, Math.min(1, 1 - enemies.bTimer[i] / Math.max(0.01, b.windupTime)));
            const yaw = enemies.yaw[i];
            const sinY = Math.sin(yaw);
            const cosY = Math.cos(yaw);
            const lift = u < 0.35 ? u / 0.35 : 1;
            const raise = u < 0.35 ? 0 : (u - 0.35) / 0.65;
            const fwd = (0.95 - raise * 0.7) * scale;
            const rockY = 0.32 + raise * (bhHeight * 0.88 - 0.32);
            const shake = raise > 0.4 ? Math.sin(this.pulseTime * 42) * 0.05 * raise : 0;
            b.rockGroup.position.set(this.tmpPos.x + sinY * fwd + shake, rockY, this.tmpPos.z + cosY * fwd);
            b.rockGroup.scale.setScalar(0.3 + 0.7 * lift);
            b.rockGroup.rotation.set(raise * 0.8, yaw, shake * 2);
            found = true;
            break;
          }
        }
        if (!found) b.rockGroup.visible = false;
      } else {
        // 空中高拋物線飛行（峰值約 7.5m，越過所有建築與障礙）
        const u = Math.max(0, Math.min(1, b.elapsed / Math.max(0.01, b.flightTime)));
        const x = b.sx + (b.tx - b.sx) * u;
        const z = b.sz + (b.tz - b.sz) * u;
        const y = b.sy * (1 - u) + bh.boulderRadius * 0.55 * u + 4 * bh.arcHeight * u * (1 - u);
        b.rockGroup.position.set(x, y, z);
        b.rockGroup.rotation.x += b.spinX * frameDt;
        b.rockGroup.rotation.z += b.spinZ * frameDt;
        b.shadow.position.set(x, 0.04, z);
        const shadowScale = Math.max(0.45, 1.35 - y / (bh.arcHeight * 1.4));
        b.shadow.scale.setScalar(shadowScale);
      }
    }

    for (const h of this.hazards) {
      if (!h.active) continue;
      const fade = h.life < 0.8 ? h.life / 0.8 : 1;
      // 餘熱警示暈提早開始冷卻熄滅，讓玩家直覺感知傷害區快結束
      const heatFade = h.life < 1.3 ? Math.max(0, h.life / 1.3) : 1;
      const glow = 0.72 + 0.28 * Math.sin(this.pulseTime * 5 + h.x);
      h.mat.opacity = 0.96 * fade;
      h.rimMat.opacity = 0.56 * glow * heatFade;
    }
  }

  private impact(b: ActiveBoulder, player: Player, particles: ParticleSystem, cb: BoulderCallbacks): void {
    const bh = CONFIG.behemoth;
    const tx = b.tx;
    const tz = b.tz;

    b.active = false;
    b.rockGroup.visible = false;
    b.shadow.visible = false;
    b.ringOuter.visible = false;
    b.ringFill.visible = false;

    // 砸地瞬間範圍傷害（只傷害玩家，不誤傷其他殭屍）
    // 無視碰撞無敵時間（剛被殭屍抓到也照樣砸到），也不會給奶蛙無敵時間
    const r = bh.impactRadius + CONFIG.player.radius;
    const dx = player.x - tx;
    const dz = player.z - tz;
    if (dx * dx + dz * dz <= r * r) {
      player.takeHazardDamage(bh.impactDamage * this.damageMul);
      // 剛被砸中：裂地持續傷害等一個完整間隔再開始，不要同一瞬間疊加
      this.hazardTickCd = Math.max(this.hazardTickCd, bh.hazardTickInterval);
    }

    particles.boulderSmash(tx, tz, bh.impactRadius);
    this.spawnHazard(tx, tz);
    cb.onImpact?.(tx, tz);
  }

  private spawnHazard(x: number, z: number): void {
    const bh = CONFIG.behemoth;
    // 優先找空位，滿了就覆蓋剩餘壽命最短（最舊）的那一塊
    let slot = this.hazards.find((h) => !h.active);
    if (!slot) {
      slot = this.hazards[0];
      for (const h of this.hazards) if (h.life < slot.life) slot = h;
    }
    slot.active = true;
    slot.x = x;
    slot.z = z;
    slot.life = bh.hazardDuration;
    slot.maxLife = bh.hazardDuration;
    slot.emberCd = 0.05;
    slot.mesh.position.set(x, 0.032, z);
    slot.mesh.rotation.y = Math.random() * Math.PI * 2;
    slot.mesh.scale.setScalar(0.95 + Math.random() * 0.1);
    slot.mesh.visible = true;
    slot.mat.opacity = 0.96;
    slot.rim.position.set(x, 0.036, z);
    slot.rim.visible = true;
    slot.rimMat.opacity = 0.56;
  }
}
