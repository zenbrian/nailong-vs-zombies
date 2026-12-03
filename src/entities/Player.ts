import * as THREE from 'three';
import { CONFIG } from '../config';
import { clamp, damp, dampAngle } from '../core/math';
import type { MoveIntent } from '../input/MoveIntent';
import { CHARACTERS, type CharacterDef } from '../systems/Characters';
import type { ChunkManager } from '../world/ChunkManager';
import type { PlayerModel } from './PlayerModel';
import { createGun, type GunKind, type Pistol } from '../world/pistol';

/** 舉槍瞄準時右手的姿勢：肩膀只往前一點（不超過擺動上限，避免破圖），主要靠手肘把前臂抬到前方 */
const AIM_POSE = { forearm: -0.95, forearmIn: 1.05, armInward: 0.6 };
/** 握把在前臂上的位置（從手肘往手尖的比例） */
const GRIP_ALONG_FOREARM = 0.82;

const SHOULDER_SWING_MAX = 0.3;
const GAIT = {
  walk: { thigh: 0.85, shin: 1.0, foot: 0.45, arm: SHOULDER_SWING_MAX, forearm: 0.25, forearmSwing: 0.2, spineTwist: 0.12, waddle: 0.13, bounce: 0.07 },
  run: { thigh: 1.15, shin: 1.4, foot: 0.6, arm: SHOULDER_SWING_MAX, forearm: 0.75, forearmSwing: 0.5, spineTwist: 0.18, waddle: 0.09, bounce: 0.14 },
};

/**
 * 可操控角色：支援奶蛙（手槍）、奶鼠（衝鋒槍＋大耳骨架）、西格瑪奶蛙（雙手霰彈槍）、奶蛋（彈性蛋身＋扇形光波）。
 * 邏輯（update）以固定步長執行；畫面（render）在兩步之間插值。
 */
export class Player {
  // ── 邏輯狀態 ──
  x = 0;
  z = 0;
  private prevX = 0;
  private prevZ = 0;
  yaw = 0;
  moveX = 0;
  moveZ = 0;
  private aiming = false;
  private aimX = 0;
  private aimZ = 0;

  hp: number;
  maxHp: number;
  energy: number;
  maxEnergy: number;

  moving = false;
  running = false;
  exhausted = false;
  /** 踩在巨石巨屍裂地傷害區時的速度倍率（每步重置為 1，踩到時設為 0.8） */
  hazardSlowMul = 1;
  private regenTimer = 0;
  invulnTimer = 0;
  godMode = false;

  /** 執行期數值：升級能力會改這裡（見 Abilities.recomputeStats），不動 CONFIG */
  readonly stats = {
    walkSpeed: CONFIG.player.walkSpeed as number,
    runSpeed: CONFIG.player.runSpeed as number,
    runCostPerSec: CONFIG.energy.runCostPerSec as number,
    regenWalkPerSec: CONFIG.energy.regenWalkPerSec as number,
    regenIdlePerSec: CONFIG.energy.regenIdlePerSec as number,
    pickupRange: CONFIG.pickup.pickupRange as number,
    xpMul: 1,
    runFree: false,
    damageTakenMul: 1,
  };

  // ── 畫面 ──
  readonly root = new THREE.Group();
  private readonly body = new THREE.Group();
  private renderX = 0;
  private renderZ = 0;
  private lean = 0;
  private bobPhase = 0;
  private bobAmp = 0;

  /** 目前選中的角色設定（決定骨架風格、主武器造型與基礎倍率） */
  character: CharacterDef = CHARACTERS[0];

  // 骨架動畫（有模型時）
  private modelRoot: THREE.Group | null = null;
  private bones: Map<string, THREE.Bone> | null = null;
  private gaitPhase = 0;
  private gaitWalk = 0;
  private gaitRun = 0;
  private idleTime = 0;

  // 手持槍枝（手槍／衝鋒槍／霰彈槍；奶蛋的扇形光波不拿槍）
  private pistol: Pistol | null = null;
  private readonly gripLocal = new THREE.Vector3();
  private aimBlend = 0;
  private recoil = 0;
  private readonly tmpV = new THREE.Vector3();
  private readonly colPos = { x: 0, z: 0 };
  /** 槍口／發射點在角色本地座標（朝 +Z）的位置；舉槍或施放光波時給彈道當起點 */
  readonly muzzleLocal = new THREE.Vector3(-0.3, 0.85, 0.55);

  constructor(scene: THREE.Scene, model: PlayerModel | null = null, character: CharacterDef = CHARACTERS[0]) {
    const c = CONFIG.player;
    this.character = character;
    this.maxHp = c.maxHp;
    this.hp = c.maxHp;
    this.maxEnergy = c.maxEnergy;
    this.energy = c.maxEnergy;

    this.setModel(model);

    // 腳下的圓形陰影
    const shadow = new THREE.Mesh(
      new THREE.CircleGeometry(c.size * 0.65, 20),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.02;
    this.root.add(shadow);

    this.root.add(this.body);
    this.root.rotation.order = 'YXZ';
    scene.add(this.root);
  }

  /** 切換角色 3D 模型與對應武器造型 */
  setModel(model: PlayerModel | null): void {
    const c = CONFIG.player;
    if (this.modelRoot) {
      this.body.remove(this.modelRoot);
      this.modelRoot = null;
    } else {
      this.body.clear();
    }
    if (this.pistol) {
      this.root.remove(this.pistol.group);
      this.pistol = null;
    }

    if (model) {
      this.modelRoot = model.root;
      this.body.add(model.root);
      this.bones = model.bones;
      // 確保所有骨頭縮放回到 (1,1,1)
      for (const bone of model.bones.values()) bone.scale.set(1, 1, 1);

      const weapon = this.character.weapon;
      if (weapon !== 'fanwave') {
        const forearmR = model.bones.get('lowerArm_R');
        const forearmL = model.bones.get('lowerArm_L');
        const tail = forearmR?.userData.tail as number[] | undefined;
        if (forearmR && tail) {
          this.gripLocal.set(tail[0], tail[1], tail[2]).multiplyScalar(GRIP_ALONG_FOREARM);
          forearmR.rotation.order = 'YXZ';
          if (forearmL) forearmL.rotation.order = 'YXZ';
          this.pistol = createGun(weapon as GunKind, CONFIG.pickup.outlineColor);
          // 依角色體型微調武器比例（奶鼠衝鋒槍精巧、西格瑪霰彈槍霸氣）
          const gunScale = weapon === 'shotgun' ? 1.16 : weapon === 'smg' ? 0.92 : 1.0;
          this.pistol.group.scale.setScalar(gunScale);
          this.root.add(this.pistol.group);
        }
      } else {
        // 奶蛋：光波直接從蛋身正前方射出
        this.muzzleLocal.set(0, 0.72, 0.62);
      }
    } else {
      this.bones = null;
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(c.size, c.size, c.size),
        new THREE.MeshLambertMaterial({ color: c.color }),
      );
      box.position.y = c.size / 2;
      this.body.add(box);
      const nose = new THREE.Mesh(
        new THREE.BoxGeometry(c.size * 0.5, c.size * 0.18, c.size * 0.12),
        new THREE.MeshLambertMaterial({ color: 0xff8c42 }),
      );
      nose.position.set(0, c.size * 0.62, c.size / 2 + 0.06);
      this.body.add(nose);
    }
  }

  /** 主畫面展示站姿：微微轉向鏡頭右側，展現立體正面輪廓與專屬武器 */
  setShowcasePose(): void {
    this.reset();
    this.yaw = 0.28;
  }

  /** 重來一局：位置、數值全部回到初始（能力數值由 recomputeStats 負責） */
  reset(): void {
    const c = CONFIG.player;
    const mul = this.character.multipliers;
    this.x = this.z = this.prevX = this.prevZ = 0;
    this.renderX = this.renderZ = 0;
    this.yaw = 0;
    this.moveX = this.moveZ = 0;
    this.aiming = false;
    this.maxHp = Math.round(c.maxHp * mul.hp);
    this.hp = this.maxHp;
    this.maxEnergy = Math.round(c.maxEnergy * mul.energy);
    this.energy = this.maxEnergy;
    this.moving = this.running = this.exhausted = false;
    this.regenTimer = 0;
    this.invulnTimer = 0;
    this.lean = 0;
    this.bobAmp = 0;
    this.gaitPhase = this.gaitWalk = this.gaitRun = 0;
    this.aimBlend = this.recoil = 0;
    if (this.character.weapon === 'fanwave') {
      this.muzzleLocal.set(0, 0.72, 0.62);
    }
  }

  /** 直接移到某個位置（不插值，夥伴瞬移、出場用） */
  teleport(x: number, z: number): void {
    this.x = this.prevX = this.renderX = x;
    this.z = this.prevZ = this.renderZ = z;
  }

  /** 是否拿著槍（有手持武器時才有） */
  get hasGun(): boolean {
    return this.pistol !== null;
  }

  /** 開槍／發射光波時呼叫：觸發骨架後座力 */
  onShot(): void {
    this.recoil = 1;
  }

  /** 每步更新前設定；aiming=false 時改回面向移動方向 */
  setAim(aiming: boolean, dirX: number, dirZ: number): void {
    this.aiming = aiming;
    this.aimX = dirX;
    this.aimZ = dirZ;
  }

  update(dt: number, intent: MoveIntent, chunks?: ChunkManager): void {
    const e = CONFIG.energy;
    const s = this.stats;
    this.prevX = this.x;
    this.prevZ = this.z;

    this.moving = intent.active;

    const runFree = s.runFree || this.godMode;
    if (this.exhausted && (runFree || this.energy >= this.maxEnergy * e.exhaustRecoverRatio)) this.exhausted = false;
    this.running = this.moving && intent.run && !this.exhausted && (runFree || this.energy > 0);

    if (this.running && runFree) {
      this.regenTimer += dt;
      if (this.regenTimer >= e.regenDelay) this.energy = Math.min(this.maxEnergy, this.energy + s.regenWalkPerSec * dt);
    } else if (this.running) {
      this.energy -= s.runCostPerSec * dt;
      this.regenTimer = 0;
      if (this.energy <= 0) {
        this.energy = 0;
        this.exhausted = true;
        this.running = false;
      }
    } else {
      this.regenTimer += dt;
      if (this.regenTimer >= e.regenDelay) {
        const rate = this.moving ? s.regenWalkPerSec : s.regenIdlePerSec;
        this.energy = Math.min(this.maxEnergy, this.energy + rate * dt);
      }
    }

    if (this.moving) {
      const speed = this.running ? s.runSpeed : s.walkSpeed;
      this.moveX = intent.x;
      this.moveZ = intent.z;
      this.x += intent.x * speed * dt;
      this.z += intent.z * speed * dt;
    } else {
      this.moveX = 0;
      this.moveZ = 0;
    }

    if (chunks) {
      for (let pass = 0; pass < 2; pass++) {
        if (!chunks.resolveCircle(this.x, this.z, CONFIG.player.radius, this.colPos)) break;
        this.x = this.colPos.x;
        this.z = this.colPos.z;
      }
    }

    if (this.aiming) {
      this.yaw = dampAngle(this.yaw, Math.atan2(this.aimX, this.aimZ), CONFIG.player.turnSharpness * 2, dt);
    } else if (this.moving) {
      this.yaw = dampAngle(this.yaw, Math.atan2(intent.x, intent.z), CONFIG.player.turnSharpness, dt);
    }

    if (this.invulnTimer > 0) this.invulnTimer = Math.max(0, this.invulnTimer - dt);
  }

  onHurt: ((amount: number) => void) | null = null;

  takeDamage(amount: number): void {
    if (this.godMode || this.invulnTimer > 0 || this.hp <= 0) return;
    amount *= this.stats.damageTakenMul;
    this.hp = clamp(this.hp - amount, 0, this.maxHp);
    this.invulnTimer = CONFIG.player.invulnTime;
    this.onHurt?.(amount);
  }

  render(alpha: number, frameDt: number): void {
    this.renderX = this.prevX + (this.x - this.prevX) * alpha;
    this.renderZ = this.prevZ + (this.z - this.prevZ) * alpha;
    this.root.position.set(this.renderX, 0, this.renderZ);
    this.root.rotation.y = this.yaw;

    const targetLean = this.running ? 0.26 : this.moving ? 0.06 : 0;
    this.lean = damp(this.lean, targetLean, 10, frameDt);
    this.body.rotation.x = this.lean;

    if (this.bones) {
      const style = this.character.rigStyle;
      if (style === 'egg') {
        this.animateEggBones(frameDt);
      } else {
        this.animateHumanoidBones(frameDt, style);
        this.updateWeapon(frameDt, style);
      }
    } else {
      const targetAmp = this.running ? 0.18 : this.moving ? 0.1 : 0;
      this.bobAmp = damp(this.bobAmp, targetAmp, 10, frameDt);
      this.bobPhase += frameDt * (this.running ? 15 : 10);
      this.body.position.y = Math.abs(Math.sin(this.bobPhase)) * this.bobAmp;
    }

    this.body.visible = this.invulnTimer <= 0 || Math.floor(this.invulnTimer * 20) % 2 === 0;
  }

  /**
   * 奶蛋專用 3 節柔軟骨架動畫（hips → spine → head）：
   * - 移動／奔跑：彈性跳躍＋落地壓縮拉長（squash & stretch）＋左右搖擺
   * - 射擊（扇形光波）：瞄準前傾蓄力，釋放瞬間蛋身前衝＋橫向膨脹彈回
   */
  private animateEggBones(frameDt: number): void {
    const b = this.bones!;
    const s = this.stats;
    const speed = !this.moving ? 0 : this.running ? s.runSpeed : s.walkSpeed;
    this.gaitWalk = damp(this.gaitWalk, this.moving && !this.running ? 1 : 0, 10, frameDt);
    this.gaitRun = damp(this.gaitRun, this.running ? 1 : 0, 10, frameDt);
    const stride = 1.1 + (1.55 - 1.1) * this.gaitRun;
    this.gaitPhase += ((speed * frameDt) / stride) * Math.PI * 2;
    this.idleTime += frameDt;

    this.aimBlend = damp(this.aimBlend, this.aiming ? 1 : 0, 14, frameDt);
    this.recoil = damp(this.recoil, 0, 11, frameDt);

    const w = this.gaitWalk;
    const r = this.gaitRun;
    const moveMix = Math.min(1, w + r);
    const idle = 1 - moveMix;
    const breath = Math.sin(this.idleTime * 2.6);
    const sn = Math.sin(this.gaitPhase);
    const hop = Math.abs(sn); // 0 = 落地，1 = 最高點

    const hips = b.get('hips');
    const spine = b.get('spine');
    const head = b.get('head');

    // 彈性壓縮與拉長（跳起來拉長、落地壓扁、發射光波時橫向鼓起）
    const hopStretch = (hop - 0.35) * (0.14 * w + 0.24 * r);
    const breathStretch = idle * breath * 0.032;
    const castSquash = this.recoil * 0.14;
    const sy = Math.max(0.78, 1 + hopStretch + breathStretch - castSquash * 0.75);
    const sxz = 1 / Math.sqrt(sy);

    if (hips) {
      hips.scale.set(sxz, sy, sxz);
      hips.rotation.set(
        this.aimBlend * 0.06 - this.recoil * 0.08,
        sn * (0.1 * w + 0.14 * r),
        sn * (0.14 * w + 0.18 * r) + idle * Math.sin(this.idleTime * 1.5) * 0.03,
      );
    }
    if (spine) {
      const puff = 1 + this.recoil * 0.12;
      spine.scale.set(puff, 1 - this.recoil * 0.06, puff);
      spine.rotation.set(
        this.aimBlend * 0.1 + this.recoil * 0.3 + moveMix * 0.08,
        0,
        -sn * (0.08 * w + 0.1 * r),
      );
    }
    if (head) {
      head.scale.set(1, 1, 1);
      head.rotation.set(
        -idle * breath * 0.03 + this.recoil * 0.2,
        -sn * 0.06 * moveMix,
        -sn * 0.06 * moveMix,
      );
    }

    // 蛋身跳躍離地高度
    this.body.position.y = hop * (0.15 * w + 0.32 * r) + this.recoil * 0.06;
    this.muzzleLocal.set(0, 0.72 + this.body.position.y * 0.35, 0.64);
  }

  /**
   * 人形／奶鼠骨架動畫（支援奶蛙、奶鼠 15 骨含大耳、西格瑪奶蛙雙手端霰彈槍）。
   */
  private animateHumanoidBones(frameDt: number, style: 'naiwa' | 'naishu' | 'sigma'): void {
    const b = this.bones!;
    const s = this.stats;
    const speed = !this.moving ? 0 : this.running ? s.runSpeed : s.walkSpeed;
    this.gaitWalk = damp(this.gaitWalk, this.moving && !this.running ? 1 : 0, 10, frameDt);
    this.gaitRun = damp(this.gaitRun, this.running ? 1 : 0, 10, frameDt);

    // 奶鼠短腿步頻更快；西格瑪腿長步幅更大
    const strideMul = style === 'naishu' ? 0.76 : style === 'sigma' ? 1.15 : 1.0;
    const stride =
      (CONFIG.player.strideLength + (CONFIG.player.runStrideLength - CONFIG.player.strideLength) * this.gaitRun) *
      strideMul;
    this.gaitPhase += ((speed * frameDt) / stride) * Math.PI * 2;
    this.idleTime += frameDt;

    const w = this.gaitWalk;
    const r = this.gaitRun;
    const amp = (k: keyof typeof GAIT.walk): number => GAIT.walk[k] * w + GAIT.run[k] * r;
    const sn = Math.sin(this.gaitPhase);
    const cs = Math.cos(this.gaitPhase);
    const moveMix = Math.min(1, w + r);
    const idle = 1 - moveMix;
    const breath = Math.sin(this.idleTime * 2.2);

    const rot = (name: string, x: number, y = 0, z = 0): void => {
      b.get(name)?.rotation.set(x, y, z);
    };

    // 腿部步態
    const legMul = style === 'naishu' ? 0.85 : style === 'sigma' ? 0.92 : 1.0;
    rot('thigh_L', -sn * amp('thigh') * legMul);
    rot('thigh_R', sn * amp('thigh') * legMul);
    rot('shin_L', Math.max(0, sn) * amp('shin') * legMul);
    rot('shin_R', Math.max(0, -sn) * amp('shin') * legMul);
    rot('foot_L', -Math.max(0, sn) * amp('foot') * legMul);
    rot('foot_R', -Math.max(0, -sn) * amp('foot') * legMul);

    // 手臂自然垂放角度：奶鼠貼身短手原本就垂著（0），西格瑪保留霸氣寬肩 A-pose 只微收（0.14），奶蛙標準（0.6）
    const down = style === 'naishu' ? 0.0 : style === 'sigma' ? 0.14 : CONFIG.player.armRestDown;
    const armMax = style === 'naishu' ? 0.22 : SHOULDER_SWING_MAX;
    const shoulder = Math.min(amp('arm'), armMax) * sn;

    this.aimBlend = damp(this.aimBlend, this.aiming && this.pistol ? 1 : 0, 16, frameDt);
    const a = this.aimBlend;
    const lerp = (from: number, to: number): number => from + (to - from) * a;

    if (style === 'sigma') {
      // 西格瑪奶蛙：待機維持原本自然寬肩肌肉線條（不折手肘、不壓脖子）；舉霰彈槍時雙手端槍往前
      const idleElbow = -0.03 * idle;
      rot(
        'upperArm_L',
        lerp(shoulder + idle * breath * 0.025, -0.42),
        0,
        lerp(-down + idle * breath * 0.02, -0.26),
      );
      rot(
        'lowerArm_L',
        lerp(-amp('forearm') * 0.85 + idleElbow + sn * amp('forearmSwing'), -0.92) - this.recoil * 0.2 * a,
        -0.9 * a,
      );
      rot(
        'upperArm_R',
        lerp(-shoulder + idle * breath * 0.025, -0.36),
        0,
        lerp(down - idle * breath * 0.02, 0.24),
      );
      rot(
        'lowerArm_R',
        lerp(-amp('forearm') * 0.85 + idleElbow - sn * amp('forearmSwing'), -0.92) - this.recoil * 0.34 * a,
        0.95 * a,
      );
    } else if (style === 'naishu') {
      // 奶鼠：短手自然微擺，舉衝鋒槍時右手往前微外展開，避開圓滾滾肚子
      rot('upperArm_L', shoulder + idle * breath * 0.03, 0, -0.05 + idle * breath * 0.03);
      rot('lowerArm_L', -amp('forearm') * 0.5 - 0.08 + sn * amp('forearmSwing') * 0.5);
      rot(
        'upperArm_R',
        lerp(-shoulder + idle * breath * 0.03, -0.58),
        0,
        lerp(0.05 - idle * breath * 0.03, -0.14),
      );
      rot(
        'lowerArm_R',
        lerp(-amp('forearm') * 0.5 - 0.08 - sn * amp('forearmSwing') * 0.5, -0.62) - this.recoil * 0.14 * a,
        0.38 * a,
      );
      // 大圓耳隨步伐彈跳、待機微動、開火微震
      const earBounce = Math.abs(cs) * (0.16 * w + 0.28 * r) + idle * breath * 0.05;
      const earKick = this.recoil * 0.2 * a;
      rot('ear_L', -earKick - moveMix * 0.1, -earKick * 0.35, -earBounce - sn * 0.07 * moveMix);
      rot('ear_R', -earKick - moveMix * 0.1, earKick * 0.35, earBounce - sn * 0.07 * moveMix);
    } else {
      // 奶蛙（標準手槍動作）
      rot('upperArm_L', shoulder + idle * breath * 0.04, 0, -down + idle * breath * 0.04);
      rot('lowerArm_L', -amp('forearm') - 0.15 + sn * amp('forearmSwing'));
      rot(
        'upperArm_R',
        lerp(-shoulder + idle * breath * 0.04, -SHOULDER_SWING_MAX),
        0,
        lerp(down - idle * breath * 0.04, down * AIM_POSE.armInward),
      );
      rot(
        'lowerArm_R',
        lerp(-amp('forearm') - 0.15 - sn * amp('forearmSwing'), AIM_POSE.forearm) - this.recoil * 0.22 * a,
        AIM_POSE.forearmIn * a,
      );
    }

    // 軀幹搖擺與扭轉（西格瑪沉穩少搖晃、奶鼠活潑多搖擺）
    const waddleMul = style === 'sigma' ? 0.5 : style === 'naishu' ? 1.25 : 1.0;
    const bounceMul = style === 'naishu' ? 1.15 : 1.0;
    const kickBack = style === 'sigma' ? -this.recoil * 0.14 * a : 0;
    rot('hips', 0, sn * amp('spineTwist') * 0.4, cs * amp('waddle') * waddleMul);
    rot('spine', idle * breath * 0.03 + kickBack, -sn * amp('spineTwist'), -cs * amp('waddle') * 0.4 * waddleMul);
    rot('head', -idle * breath * 0.02 - kickBack * 0.5, sn * amp('spineTwist') * 0.5, -cs * amp('waddle') * 0.4 * waddleMul);

    this.body.position.y = Math.abs(cs) * amp('bounce') * bounceMul;
  }

  /**
   * 手持槍枝（手槍／衝鋒槍／霰彈槍）：跟著右手前臂握把移動，依瞄準狀態抬平槍管並加上專屬後座力。
   */
  private updateWeapon(frameDt: number, style: 'naiwa' | 'naishu' | 'sigma'): void {
    const gun = this.pistol;
    const forearm = this.bones?.get('lowerArm_R');
    if (!gun || !forearm) return;

    const recoilDecay = style === 'sigma' ? 10 : style === 'naishu' ? 26 : 18;
    this.recoil = damp(this.recoil, 0, recoilDecay, frameDt);
    this.root.updateMatrixWorld(true);

    const p = this.tmpV.copy(this.gripLocal);
    forearm.localToWorld(p);
    this.root.worldToLocal(p);
    // 奶鼠圓肚子略厚，舉衝鋒槍時稍微往前推一點避免槍托嵌進身體
    if (style === 'naishu') {
      p.z += 0.12 * this.aimBlend + 0.05;
      p.x -= 0.06;
    } else if (style === 'sigma') {
      p.z += 0.08 * this.aimBlend;
    }
    gun.group.position.copy(p);

    const a = this.aimBlend;
    const restPitch = style === 'sigma' ? 0.72 : 1.12;
    const kickPitch = style === 'sigma' ? 0.52 : style === 'naishu' ? 0.24 : 0.45;
    const kickZ = style === 'sigma' ? 0.1 : style === 'naishu' ? 0.03 : 0.05;
    gun.group.rotation.set(restPitch * (1 - a) - this.lean - this.recoil * kickPitch * a, 0, 0);
    gun.group.position.z -= this.recoil * kickZ * a;
    if (style === 'sigma') {
      // 待機時霰彈槍稍往前偏移並微朝前下方，槍托不會垂直插進手肘
      gun.group.position.z += 0.14 * (1 - a);
      gun.group.position.y -= 0.04 * (1 - a);
    }

    if (a > 0.55) {
      const m = this.tmpV.copy(gun.muzzleLocal);
      gun.group.localToWorld(m);
      this.root.worldToLocal(m);
      this.muzzleLocal.copy(m);
    }
  }

  get viewX(): number {
    return this.renderX;
  }
  get viewZ(): number {
    return this.renderZ;
  }
}
