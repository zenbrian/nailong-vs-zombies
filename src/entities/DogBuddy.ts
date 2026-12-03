import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { CONFIG } from '../config';
import { damp, dampAngle } from '../core/math';
import type { SpatialHash } from '../systems/SpatialHash';
import type { MilkShot } from '../weapons/MilkShot';
import type { ChunkManager } from '../world/ChunkManager';
import { toonGradient, toonMaterial } from '../world/toon';
import type { EnemySystem } from './EnemySystem';
import type { ParticleSystem } from './ParticleSystem';
import type { Player } from './Player';

/**
 * 金卡「奶狗！」的黃色小狗夥伴（近戰）。
 * - 平常跟在奶蛙另一側（跟粉色奶蛙夥伴錯開）
 * - 奶蛙附近（engageRange）有殭屍就衝過去咬：一口只咬目標那一隻，並把牠撞開
 * - 傷害與攻速跟著奶蛙的主武器成長（奶泡增量、連發、狙擊、狂暴都有效），否則中後期會跟不上
 * - 離奶蛙太遠就放棄目標回來；被甩太遠直接瞬移
 * - 不會受傷，殭屍也不會追它
 * 模型：public/models/yellow_dog.glb（沒有就用方塊做的替代小狗）。
 * 有骨架時用程式做骨頭動畫：對角小跑步（腳步依實際移動距離前進，不會滑步）、搖尾巴、低頭撲咬、待機呼吸。
 */
export class DogBuddy {
  active = false;
  x = 0;
  z = 0;
  private prevX = 0;
  private prevZ = 0;
  yaw = 0;
  private moving = false;
  private running = false;

  private targetId = 0;
  private targetIdx = -1;
  private retargetTimer = 0;
  private biteCooldown = 0;
  /** 跟隨點的方向：奶蛙最近一次移動的方向 */
  private followX = 0;
  private followZ = 1;

  // 畫面
  private readonly root = new THREE.Group(); // 位置 + 朝向
  private readonly body = new THREE.Group(); // 跳躍、撲咬
  private placeholder: THREE.Object3D | null;
  private hopPhase = 0;
  private hopAmp = 0;
  private lunge = 0; // 撲咬：咬下去時 = 1，很快衰減
  // 骨架動畫（有骨架模型時）
  private bones: Map<string, THREE.Bone> | null = null;
  private gaitPhase = 0; // 腳步循環相位，依實際移動距離前進
  private gaitAmt = 0; // 0~1：腳步擺動的幅度（停下來時慢慢收回）
  private runAmt = 0; // 0~1：小跑 → 衝刺
  private animTime = 0;
  private lastRX = 0;
  private lastRZ = 0;
  private readonly colPos = { x: 0, z: 0 };
  private readonly buf = new Int32Array(512);

  constructor(scene: THREE.Scene) {
    const c = CONFIG.specialUpgrades.dog;
    this.placeholder = makePlaceholderDog(c.modelHeight);
    this.body.add(this.placeholder);
    const shadow = new THREE.Mesh(
      new THREE.CircleGeometry(c.radius * 1.4, 16),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.02;
    this.root.add(shadow, this.body);
    this.root.visible = false;
    scene.add(this.root);
    void this.loadModel();
  }

  /** 有模型就換掉替代小狗（載入失敗、檔案還沒放就繼續用替代的） */
  private async loadModel(): Promise<void> {
    const c = CONFIG.specialUpgrades.dog;
    try {
      const gltf = await new GLTFLoader().loadAsync(import.meta.env.BASE_URL + c.modelUrl);
      const model = prepareModel(gltf.scene, c.modelHeight, c.modelYaw, c.outlineWidth);
      if (this.placeholder) this.body.remove(this.placeholder);
      this.placeholder = null;
      this.body.add(model);
      const bones = new Map<string, THREE.Bone>();
      gltf.scene.traverse((o) => {
        if ((o as THREE.Bone).isBone) bones.set(o.name, o as THREE.Bone);
      });
      const missing = DOG_BONES.filter((n) => !bones.has(n));
      if (missing.length) console.warn('小狗模型缺少骨頭，對應部位不會動：', missing.join(', '));
      if (bones.size) this.bones = bones;
    } catch {
      // 還沒有模型：用替代小狗
    }
  }

  setVisibleForPrecompile(on: boolean): void {
    this.root.visible = on || this.active;
  }

  spawn(px: number, pz: number, chunks: ChunkManager): void {
    this.active = true;
    this.targetId = 0;
    this.targetIdx = -1;
    this.biteCooldown = 0;
    this.place(px, pz, chunks);
    this.root.visible = true;
  }

  reset(): void {
    this.active = false;
    this.targetId = 0;
    this.targetIdx = -1;
    this.lunge = 0;
    this.root.visible = false;
  }

  /** 每個邏輯步呼叫（奶蛙移動之後、死亡結算之前）。回傳這一步咬中幾隻。 */
  update(
    dt: number,
    player: Player,
    playerGun: MilkShot,
    en: EnemySystem,
    hash: SpatialHash,
    chunks: ChunkManager,
    particles: ParticleSystem,
  ): number {
    const c = CONFIG.specialUpgrades.dog;
    this.prevX = this.x;
    this.prevZ = this.z;
    if (this.biteCooldown > 0) this.biteCooldown -= dt;

    if (player.moveX !== 0 || player.moveZ !== 0) {
      this.followX = player.moveX;
      this.followZ = player.moveZ;
    }
    const toPlayer = Math.hypot(player.x - this.x, player.z - this.z);
    if (toPlayer > c.teleportDist) {
      particles.sparkle(this.x, 0.6, this.z, c.color);
      this.place(player.x, player.z, chunks);
      particles.sparkle(this.x, 0.6, this.z, c.color);
      this.targetId = 0;
      return 0;
    }

    // ── 找目標：奶蛙附近的殭屍裡，離小狗最近的那隻；跑離奶蛙太遠就放棄 ──
    this.retargetTimer -= dt;
    let ti = this.findTarget(en);
    if (ti >= 0 && Math.hypot(en.x[ti] - player.x, en.z[ti] - player.z) > c.leashDist) ti = this.dropTarget();
    if (toPlayer > c.leashDist) ti = this.dropTarget();
    else if (ti < 0 || this.retargetTimer <= 0) {
      this.retargetTimer = c.retargetEvery;
      ti = this.pickTarget(en, hash, player.x, player.z);
    }

    // ── 移動 ──
    let goalX: number;
    let goalZ: number;
    let stopDist: number;
    if (ti >= 0) {
      goalX = en.x[ti];
      goalZ = en.z[ti];
      stopDist = en.rad[ti] + c.reach * 0.8;
    } else {
      // 跟在奶蛙側後方（跟粉色夥伴相反的那一側）
      goalX = player.x - this.followX * c.slotBack + this.followZ * c.slotSide;
      goalZ = player.z - this.followZ * c.slotBack - this.followX * c.slotSide;
      stopDist = c.arriveDist;
    }
    const dx = goalX - this.x;
    const dz = goalZ - this.z;
    const d = Math.hypot(dx, dz);
    this.moving = d > stopDist;
    this.running = this.moving && (ti >= 0 || d > c.runDist || player.running);
    if (this.moving) {
      const speed = player.stats.runSpeed * (this.running ? c.runSpeedMul : c.walkSpeedMul);
      const step = Math.min(d - stopDist, speed * dt);
      this.x += (dx / d) * step;
      this.z += (dz / d) * step;
      for (let pass = 0; pass < 2; pass++) {
        if (!chunks.resolveCircle(this.x, this.z, c.radius, this.colPos)) break;
        this.x = this.colPos.x;
        this.z = this.colPos.z;
      }
    }
    // 朝向：有目標看目標，否則看移動方向；沒動就看奶蛙面向
    if (ti >= 0 || this.moving) this.yaw = dampAngle(this.yaw, Math.atan2(dx, dz), c.turnSharpness, dt);

    // ── 咬：目標在嘴巴碰得到的地方就咬，一口只咬目標那一隻 ──
    if (ti < 0 || this.biteCooldown > 0) return 0;
    if (d > en.rad[ti] + c.reach) return 0;
    const g = playerGun.stats;
    // 攻速跟著奶蛙的射速倍率（連發、狙擊、狂暴），但不會快過下限
    this.biteCooldown = Math.max(c.minInterval, c.interval * (g.interval / CONFIG.milkShot.interval));
    this.lunge = 1;
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    en.hit(ti, g.damage * c.damageMul, d > 0.01 ? dx / d : fx, d > 0.01 ? dz / d : fz, c.knockback);
    particles.hit(this.x + fx * 0.6, 0.45, this.z + fz * 0.6, fx, fz);
    return 1;
  }

  render(alpha: number, frameDt: number): void {
    if (!this.active) return;
    const c = CONFIG.specialUpgrades.dog;
    const rx = this.prevX + (this.x - this.prevX) * alpha;
    const rz = this.prevZ + (this.z - this.prevZ) * alpha;
    this.root.position.set(rx, 0, rz);
    this.root.rotation.y = this.yaw;
    // 撲咬：往前一衝
    this.lunge = Math.max(0, this.lunge - frameDt * 6);
    const l = Math.sin(this.lunge * Math.PI);
    // 這一幀實際走了多遠（腳步依距離前進，不會滑步）
    const moved = Number.isNaN(this.lastRX) ? 0 : Math.hypot(rx - this.lastRX, rz - this.lastRZ);
    this.lastRX = rx;
    this.lastRZ = rz;
    if (this.bones) {
      this.animateBones(frameDt, moved, l);
      // 有骨架時身體只輕輕上下（腳自己會動）
      const bob = Math.abs(Math.sin(this.gaitPhase)) * this.gaitAmt * (0.03 + 0.05 * this.runAmt);
      this.body.position.set(0, bob, l * c.lungeDist);
      this.body.rotation.x = this.runAmt * this.gaitAmt * 0.06 + l * 0.12;
      return;
    }
    // 替代小狗沒有骨架：整隻小跳步，跑步跳得快又高
    const targetAmp = this.running ? 0.16 : this.moving ? 0.08 : 0;
    this.hopAmp = damp(this.hopAmp, targetAmp, 10, frameDt);
    this.hopPhase += frameDt * (this.running ? 18 : 11);
    this.body.position.set(0, Math.abs(Math.sin(this.hopPhase)) * this.hopAmp, l * c.lungeDist);
    this.body.rotation.x = (this.running ? 0.12 : 0) + l * 0.35;
  }

  /**
   * 骨頭動畫（骨頭的靜止姿勢旋轉都是 0，直接設角度）。
   * - 小跑：對角腳一起動（左前＋右後、右前＋左後）；衝刺時前後腳錯開一點，像在奔馳
   * - 往前擺的那隻腳膝蓋彎起來（前腳往後折、後腳往前折）
   * - 尾巴一直搖，跑步、咬人時搖更快；咬人時低頭往前
   */
  private animateBones(frameDt: number, moved: number, bite: number): void {
    const b = this.bones!;
    const a = CONFIG.specialUpgrades.dog.anim;
    this.animTime += frameDt;
    this.gaitAmt = damp(this.gaitAmt, this.moving ? 1 : 0, 10, frameDt);
    this.runAmt = damp(this.runAmt, this.running ? 1 : 0, 8, frameDt);
    const stride = a.strideWalk + (a.strideRun - a.strideWalk) * this.runAmt;
    this.gaitPhase += (moved / stride) * Math.PI * 2;
    const p = this.gaitPhase;
    const swing = (a.legSwingWalk + (a.legSwingRun - a.legSwingWalk) * this.runAmt) * this.gaitAmt;
    const knee = a.kneeBend * this.gaitAmt;
    const off = 0.5 * this.runAmt; // 衝刺時同一對腳錯開，變成奔馳
    const leg = (upper: string, lower: string, ph: number, front: boolean): void => {
      const u = b.get(upper);
      const lo = b.get(lower);
      // 往前擺 = 繞 X 轉負角度（腳朝下，負角度把腳往 +Z 前方帶）
      if (u) u.rotation.x = -Math.sin(ph) * swing;
      // 腳往前收的那半圈（cos > 0）膝蓋彎起來
      const lift = Math.max(0, Math.cos(ph)) * knee;
      if (lo) lo.rotation.x = front ? lift : -lift;
    };
    leg('frontUpper_L', 'frontLower_L', p, true);
    leg('backUpper_R', 'backLower_R', p + off, false);
    leg('frontUpper_R', 'frontLower_R', p + Math.PI, true);
    leg('backUpper_L', 'backLower_L', p + Math.PI + off, false);

    // 身體：跑步時前後微微起伏；待機時慢慢呼吸
    const breathe = Math.sin(this.animTime * 2.2) * 0.02 * (1 - this.gaitAmt);
    const spine = b.get('spine');
    if (spine) spine.rotation.x = Math.sin(p * 2) * 0.04 * this.gaitAmt + breathe;
    // 頭：跑步時跟身體反向抵銷，待機時東張西望；咬人時低頭往前
    const neck = b.get('neck');
    const head = b.get('head');
    if (neck) neck.rotation.x = bite * a.biteNeck - Math.sin(p * 2) * 0.03 * this.gaitAmt;
    if (head) {
      head.rotation.x = bite * a.biteHead;
      head.rotation.y = Math.sin(this.animTime * 0.8) * 0.3 * (1 - this.gaitAmt);
    }
    // 尾巴：一直搖，跑步、咬人時搖得更快；第二節晚一點跟上，看起來比較軟
    const wagSpeed = a.tailWagSpeed * (1 + 0.6 * this.runAmt + bite);
    const t = this.animTime * wagSpeed;
    const tail1 = b.get('tail_1');
    const tail2 = b.get('tail_2');
    if (tail1) {
      tail1.rotation.y = Math.sin(t) * a.tailWag;
      tail1.rotation.x = a.tailUp; // 尾巴骨往上往後長，繞 X 轉正角度 = 往上翹
    }
    if (tail2) tail2.rotation.y = Math.sin(t - 0.9) * a.tailWag * 0.8;
  }

  get viewX(): number {
    return this.root.position.x;
  }
  get viewZ(): number {
    return this.root.position.z;
  }

  private place(x: number, z: number, chunks: ChunkManager): void {
    this.lastRX = Number.NaN; // 瞬移後下一幀不要把移動距離算成腳步
    const c = CONFIG.specialUpgrades.dog;
    let px = x - this.followX * c.slotBack + this.followZ * c.slotSide;
    let pz = z - this.followZ * c.slotBack - this.followX * c.slotSide;
    if (chunks.isBlocked(px, pz, c.radius)) {
      px = x;
      pz = z;
    }
    this.x = this.prevX = px;
    this.z = this.prevZ = pz;
  }

  private dropTarget(): number {
    this.targetId = 0;
    this.targetIdx = -1;
    return -1;
  }

  private findTarget(en: EnemySystem): number {
    if (this.targetId === 0) return -1;
    const i = this.targetIdx;
    if (i >= 0 && i < en.count && en.id[i] === this.targetId && en.hp[i] > 0) return i;
    return this.dropTarget();
  }

  /** 奶蛙 engageRange 內的殭屍，挑離小狗最近的 */
  private pickTarget(en: EnemySystem, hash: SpatialHash, px: number, pz: number): number {
    const r = CONFIG.specialUpgrades.dog.engageRange;
    const n = hash.query(px, pz, r, this.buf);
    let best = -1;
    let bestD = Infinity;
    for (let k = 0; k < n; k++) {
      const i = this.buf[k];
      if (i >= en.count || en.hp[i] <= 0) continue;
      const ox = en.x[i] - px;
      const oz = en.z[i] - pz;
      if (ox * ox + oz * oz > r * r) continue;
      const dx = en.x[i] - this.x;
      const dz = en.z[i] - this.z;
      const d2 = dx * dx + dz * dz;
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

/** 小狗模型應該有的骨頭（少了的部位不會動，載入時會印警告） */
const DOG_BONES = [
  'hips', 'spine', 'neck', 'head',
  'frontUpper_L', 'frontLower_L', 'frontUpper_R', 'frontLower_R',
  'backUpper_L', 'backLower_L', 'backUpper_R', 'backLower_R',
  'tail_1', 'tail_2',
];

/** 夥伴模型換成卡通材質＋描邊、縮放到指定高度、腳底對齊地面、置中（小狗、白金之蛙共用） */
export function prepareModel(scene: THREE.Object3D, height: number, yaw: number, outlineWidth: number): THREE.Group {
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const scale = height / (size.y || 1);
  const outlineMat = new THREE.MeshBasicMaterial({ color: CONFIG.pickup.outlineColor, side: THREE.BackSide });
  const w = (outlineWidth / scale).toFixed(5);
  outlineMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <skinning_vertex>',
      // MeshBasicMaterial 只有蒙皮時才有 objectNormal；沒骨架的模型直接用 normal
      `#include <skinning_vertex>\n#ifdef USE_SKINNING\n  transformed += normalize( objectNormal ) * ${w};\n#else\n  transformed += normalize( normal ) * ${w};\n#endif`,
    );
  };
  // three.js 用 onBeforeCompile 的原始碼當 shader 快取鍵（不含 ${w} 的值），不同粗細要分開，不然會共用第一個編譯的
  outlineMat.customProgramCacheKey = () => `buddy-outline-${w}`;
  const meshes: THREE.Mesh[] = [];
  scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  for (const m of meshes) {
    const old = m.material as THREE.MeshStandardMaterial;
    m.material = new THREE.MeshToonMaterial({ map: old.map ?? null, color: old.map ? 0xffffff : old.color, gradientMap: toonGradient() });
    old.dispose();
    m.frustumCulled = false;
    let outline: THREE.Mesh;
    if ((m as THREE.SkinnedMesh).isSkinnedMesh) {
      const sm = m as THREE.SkinnedMesh;
      const so = new THREE.SkinnedMesh(sm.geometry, outlineMat);
      so.bind(sm.skeleton, sm.bindMatrix);
      outline = so;
    } else {
      outline = new THREE.Mesh(m.geometry, outlineMat);
    }
    outline.frustumCulled = false;
    m.add(outline);
  }
  scene.position.set(-center.x, -box.min.y, -center.z);
  const inner = new THREE.Group();
  inner.add(scene);
  inner.rotation.y = yaw;
  const root = new THREE.Group();
  root.add(inner);
  root.scale.setScalar(scale);
  return root;
}

/** 還沒有模型時的替代小狗：幾個方塊拼成的黃色小狗（朝 +Z） */
function makePlaceholderDog(height: number): THREE.Group {
  const g = new THREE.Group();
  const yellow = toonMaterial(0xffd23f);
  const brown = toonMaterial(0xb8741a);
  const dark = toonMaterial(0x2a1a0a);
  const box = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number): void => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    mesh.position.set(x, y, z);
    g.add(mesh);
  };
  box(0.42, 0.32, 0.62, yellow, 0, 0.36, -0.02); // 身體
  box(0.4, 0.36, 0.36, yellow, 0, 0.62, 0.34); // 頭
  box(0.2, 0.14, 0.16, brown, 0, 0.56, 0.56); // 嘴
  box(0.08, 0.06, 0.04, dark, 0, 0.62, 0.65); // 鼻子
  box(0.1, 0.18, 0.08, brown, -0.15, 0.82, 0.3); // 耳朵
  box(0.1, 0.18, 0.08, brown, 0.15, 0.82, 0.3);
  for (const [x, z] of [[-0.14, 0.18], [0.14, 0.18], [-0.14, -0.22], [0.14, -0.22]]) box(0.1, 0.22, 0.1, yellow, x, 0.11, z); // 腳
  box(0.07, 0.07, 0.22, yellow, 0, 0.5, -0.38); // 尾巴
  g.scale.setScalar(height / 0.9);
  return g;
}
