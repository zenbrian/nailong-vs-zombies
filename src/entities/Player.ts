import * as THREE from 'three';
import { CONFIG } from '../config';
import { clamp, damp, dampAngle } from '../core/math';
import type { MoveIntent } from '../input/MoveIntent';
import { CHARACTERS, type CharacterDef } from '../systems/Characters';
import type { ChunkManager } from '../world/ChunkManager';
import type { PlayerModel } from './PlayerModel';
import { createPistol, MUZZLE_LOCAL, type Pistol } from '../world/pistol';

/** 舉槍瞄準時右手的姿勢：肩膀只往前一點（不超過擺動上限，避免破圖），主要靠手肘把前臂抬到前方 */
// forearmIn：前臂往身體中線內轉，讓槍在身體前方而不是伸到旁邊
const AIM_POSE = { forearm: -0.95, forearmIn: 1.05, armInward: 0.6 };
/** 握把在前臂上的位置（從手肘往手尖的比例） */
const GRIP_ALONG_FOREARM = 0.82;

/**
 * 走路 / 奔跑時各骨頭的擺動幅度（弧度）。
 * 奶蛙腿短、肚子大，從俯瞰鏡頭看腳常被肚子擋住，所以幅度刻意誇張，
 * 再加上左右搖擺（waddle），遠遠看也知道在走路。
 */
// 手臂：肩膀擺動角度超過走路的幅度就會破圖（肩膀皮膚摺起來），
// 所以跑步時肩膀最多只擺到走路的角度（SHOULDER_SWING_MAX），力道改由手肘（forearmSwing）表現
const SHOULDER_SWING_MAX = 0.3;
const GAIT = {
  walk: { thigh: 0.85, shin: 1.0, foot: 0.45, arm: SHOULDER_SWING_MAX, forearm: 0.25, forearmSwing: 0.2, spineTwist: 0.12, waddle: 0.13, bounce: 0.07 },
  run: { thigh: 1.15, shin: 1.4, foot: 0.6, arm: SHOULDER_SWING_MAX, forearm: 0.75, forearmSwing: 0.5, spineTwist: 0.18, waddle: 0.09, bounce: 0.14 },
};

/**
 * 奶蛙：血量 / 能量 / 經驗，走路與奔跑。
 * 邏輯（update）以固定步長執行；畫面（render）在兩步之間插值。
 */
export class Player {
  // ── 邏輯狀態 ──
  x = 0;
  z = 0;
  private prevX = 0;
  private prevZ = 0;
  yaw = 0;
  moveX = 0; // 本步移動方向（未移動時為 0）
  moveZ = 0;
  private aiming = false; // 射擊時面向瞄準方向，而不是移動方向
  private aimX = 0;
  private aimZ = 0;

  hp: number;
  maxHp: number;
  energy: number;
  maxEnergy: number;
  // 經驗與等級在 Progression 裡

  moving = false;
  running = false;
  exhausted = false;
  private regenTimer = 0;
  invulnTimer = 0;
  godMode = false; // 除錯用：完全不扣血

  /** 執行期數值：升級能力會改這裡（見 Abilities.recomputeStats），不動 CONFIG */
  readonly stats = {
    walkSpeed: CONFIG.player.walkSpeed as number,
    runSpeed: CONFIG.player.runSpeed as number,
    runCostPerSec: CONFIG.energy.runCostPerSec as number,
    regenWalkPerSec: CONFIG.energy.regenWalkPerSec as number,
    regenIdlePerSec: CONFIG.energy.regenIdlePerSec as number,
    pickupRange: CONFIG.pickup.pickupRange as number,
    xpMul: 1, // 擊殺經驗倍率（「大胃王」能力）
    runFree: false, // 奔跑不耗能量（紅卡「腎上腺素」）
    damageTakenMul: 1, // 受到傷害倍率（紅卡「腎上腺素」）
  };

  // ── 畫面 ──
  readonly root = new THREE.Group(); // 位置 + 朝向
  private readonly body = new THREE.Group(); // 前傾 + 彈跳（以腳底為支點）
  private renderX = 0;
  private renderZ = 0;
  private lean = 0;
  private bobPhase = 0;
  private bobAmp = 0;

  /** 目前選中的角色設定（決定基礎倍率與顯示名稱，為多角色預留） */
  character: CharacterDef = CHARACTERS[0];

  // 骨架動畫（有模型時）
  private modelRoot: THREE.Group | null = null;
  private bones: Map<string, THREE.Bone> | null = null;
  private gaitPhase = 0; // 走路循環的相位，依實際移動距離前進
  private gaitWalk = 0; // 0~1：走路動作的混合比例
  private gaitRun = 0; // 0~1：奔跑動作的混合比例
  private idleTime = 0;

  // 手槍（有模型時）
  private pistol: Pistol | null = null;
  private readonly gripLocal = new THREE.Vector3(); // 握把在右前臂骨頭座標系的位置
  private aimBlend = 0; // 0 = 槍垂在身側，1 = 舉槍瞄準
  private recoil = 0; // 後座力（開槍時 = 1，很快衰減）
  private readonly tmpV = new THREE.Vector3();
  private readonly colPos = { x: 0, z: 0 };
  /** 槍口在奶蛙本地座標（朝 +Z）的位置；舉槍時每幀更新，給子彈當起點 */
  readonly muzzleLocal = new THREE.Vector3(-0.3, 0.85, 0.55);

  constructor(scene: THREE.Scene, model: PlayerModel | null = null) {
    const c = CONFIG.player;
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

  /** 切換角色 3D 模型（供日後多角色在主畫面動態替換） */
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
      // 右手拿手槍：位置每幀跟著右前臂骨頭算，朝向依「舉槍 / 垂下」另外決定
      const forearm = model.bones.get('lowerArm_R');
      const tail = forearm?.userData.tail as number[] | undefined;
      if (forearm && tail) {
        this.gripLocal.set(tail[0], tail[1], tail[2]).multiplyScalar(GRIP_ALONG_FOREARM);
        // 先彎手肘（X）再往內轉（Y），前臂才會轉到身體前方
        forearm.rotation.order = 'YXZ';
        this.pistol = createPistol(CONFIG.pickup.outlineColor);
        this.root.add(this.pistol.group);
      }
    } else {
      // 模型載入失敗時的備案：黃色方塊＋表示臉朝向的鼻子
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

  /** 主畫面展示站姿：微微轉向鏡頭右側，展現立體正面輪廓 */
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
  }

  /** 直接移到某個位置（不插值，夥伴瞬移、出場用） */
  teleport(x: number, z: number): void {
    this.x = this.prevX = this.renderX = x;
    this.z = this.prevZ = this.renderZ = z;
  }

  /** 是否拿著槍（有模型時才有） */
  get hasGun(): boolean {
    return this.pistol !== null;
  }

  /** 開槍時呼叫：後座力（槍口火光由粒子系統畫） */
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

    // 奔跑不耗能量：紅卡「腎上腺素」，或除錯的無敵模式
    const runFree = s.runFree || this.godMode;

    // 力竭解除（奔跑不耗能量時直接解除）
    if (this.exhausted && (runFree || this.energy >= this.maxEnergy * e.exhaustRecoverRatio)) this.exhausted = false;

    this.running = this.moving && intent.run && !this.exhausted && (runFree || this.energy > 0);

    // 能量
    if (this.running && runFree) {
      // 腎上腺素：跑步不扣能量，也照常回復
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

    // 移動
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

    // 基礎障礙滑動碰撞（兩輪迭代避免牆角卡頓）
    if (chunks) {
      for (let pass = 0; pass < 2; pass++) {
        if (!chunks.resolveCircle(this.x, this.z, CONFIG.player.radius, this.colPos)) break;
        this.x = this.colPos.x;
        this.z = this.colPos.z;
      }
    }

    // 朝向：射擊時面向瞄準方向（轉得快），否則面向移動方向
    if (this.aiming) {
      this.yaw = dampAngle(this.yaw, Math.atan2(this.aimX, this.aimZ), CONFIG.player.turnSharpness * 2, dt);
    } else if (this.moving) {
      this.yaw = dampAngle(this.yaw, Math.atan2(intent.x, intent.z), CONFIG.player.turnSharpness, dt);
    }

    if (this.invulnTimer > 0) this.invulnTimer = Math.max(0, this.invulnTimer - dt);
  }

  /** 受傷時通知（Game 用來觸發鏡頭震動、紅色閃光等受傷特效） */
  onHurt: ((amount: number) => void) | null = null;

  /** 殭屍接觸時呼叫 */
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

    // 奔跑前傾、走路微傾
    const targetLean = this.running ? 0.28 : this.moving ? 0.06 : 0;
    this.lean = damp(this.lean, targetLean, 10, frameDt);
    this.body.rotation.x = this.lean;

    if (this.bones) {
      this.animateBones(frameDt);
      this.updatePistol(frameDt);
    } else {
      // 方塊：程式化彈跳
      const targetAmp = this.running ? 0.18 : this.moving ? 0.1 : 0;
      this.bobAmp = damp(this.bobAmp, targetAmp, 10, frameDt);
      this.bobPhase += frameDt * (this.running ? 15 : 10);
      this.body.position.y = Math.abs(Math.sin(this.bobPhase)) * this.bobAmp;
    }

    // 無敵時閃爍
    this.body.visible = this.invulnTimer <= 0 || Math.floor(this.invulnTimer * 20) % 2 === 0;
  }

  /**
   * 骨架動畫：走路 / 奔跑 / 待機三種動作用權重混合，切換時不會跳。
   * 腳步的快慢跟著實際移動速度走（相位依移動距離前進），所以不會有「滑步」感。
   */
  private animateBones(frameDt: number): void {
    const b = this.bones!;
    const s = this.stats;
    const speed = !this.moving ? 0 : this.running ? s.runSpeed : s.walkSpeed;
    this.gaitWalk = damp(this.gaitWalk, this.moving && !this.running ? 1 : 0, 10, frameDt);
    this.gaitRun = damp(this.gaitRun, this.running ? 1 : 0, 10, frameDt);
    const stride =
      CONFIG.player.strideLength + (CONFIG.player.runStrideLength - CONFIG.player.strideLength) * this.gaitRun;
    this.gaitPhase += ((speed * frameDt) / stride) * Math.PI * 2;
    this.idleTime += frameDt;

    const w = this.gaitWalk;
    const r = this.gaitRun;
    const amp = (k: keyof typeof GAIT.walk): number => GAIT.walk[k] * w + GAIT.run[k] * r;
    const sn = Math.sin(this.gaitPhase);
    const moveMix = Math.min(1, w + r);
    const idle = 1 - moveMix;
    const breath = Math.sin(this.idleTime * 2.2);

    const rot = (name: string, x: number, y = 0, z = 0): void => {
      b.get(name)?.rotation.set(x, y, z);
    };
    const cs = Math.cos(this.gaitPhase);
    // 腿：大腿前後擺（負值 = 往前）；往前擺時膝蓋彎、抬腳，腳掌跟著翹起
    rot('thigh_L', -sn * amp('thigh'));
    rot('thigh_R', sn * amp('thigh'));
    rot('shin_L', Math.max(0, sn) * amp('shin'));
    rot('shin_R', Math.max(0, -sn) * amp('shin'));
    rot('foot_L', -Math.max(0, sn) * amp('foot'));
    rot('foot_R', -Math.max(0, -sn) * amp('foot'));
    // 手：先放下來（模型原本兩手張開），再和同側的腳反方向擺；待機時微微呼吸
    const down = CONFIG.player.armRestDown;
    // 走路和奔跑混合時權重相加可能略超過 1，最後再夾一次，確保肩膀絕不超過走路的角度
    const shoulder = Math.min(amp('arm'), SHOULDER_SWING_MAX) * sn;
    rot('upperArm_L', shoulder + idle * breath * 0.04, 0, -down + idle * breath * 0.04);
    // 手肘：基本彎曲＋跟著擺動（手往前擺時彎多一點，往後時伸直一點）
    rot('lowerArm_L', -amp('forearm') - 0.15 + sn * amp('forearmSwing'));

    // 右手：平常和左手對稱地擺；射擊時混合到舉槍姿勢（肩膀往前到上限、手肘把前臂抬到前方）
    this.aimBlend = damp(this.aimBlend, this.aiming && this.pistol ? 1 : 0, 16, frameDt);
    const a = this.aimBlend;
    const lerp = (from: number, to: number): number => from + (to - from) * a;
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
    // 屁股：左右搖擺（重心移到踩地的那隻腳），胖胖角色走路的關鍵
    rot('hips', 0, sn * amp('spineTwist') * 0.4, cs * amp('waddle'));
    // 身體：上半身反向扭轉；頭部抵銷大部分搖擺，保持看前方；待機時呼吸起伏
    rot('spine', idle * breath * 0.03, -sn * amp('spineTwist'), -cs * amp('waddle') * 0.4);
    rot('head', -idle * breath * 0.02, sn * amp('spineTwist') * 0.5, -cs * amp('waddle') * 0.4);

    // 每踏一步上下彈一次（一個循環兩步）
    this.body.position.y = Math.abs(cs) * amp('bounce');
  }

  /**
   * 手槍：放到右手握把位置；舉槍時槍管朝正前方，平常槍口朝下垂在身側。
   * 也順便更新槍口位置（給子彈當起點）、後座力與槍口火光。
   */
  private updatePistol(frameDt: number): void {
    const gun = this.pistol;
    const forearm = this.bones?.get('lowerArm_R');
    if (!gun || !forearm) return;

    this.recoil = damp(this.recoil, 0, 18, frameDt);
    this.root.updateMatrixWorld(true);
    // 握把位置：前臂骨頭座標 → 世界 → 奶蛙本地（root 只有位置和朝向，沒有前傾）
    const p = this.tmpV.copy(this.gripLocal);
    forearm.localToWorld(p);
    this.root.worldToLocal(p);
    gun.group.position.copy(p);

    // 朝向：垂下時槍口朝下偏前（約 65 度），舉槍時水平朝前；後座力讓槍口往上跳
    const a = this.aimBlend;
    gun.group.rotation.set(1.15 * (1 - a) - this.lean - this.recoil * 0.45 * a, 0, 0);
    gun.group.position.z -= this.recoil * 0.05 * a;

    // 槍口火光改由 2D 粒子（ParticleSystem.muzzle）負責

    // 槍口在奶蛙本地座標的位置：舉槍時才更新（垂下時的位置不能拿來發射）
    if (a > 0.6) {
      const m = this.tmpV.copy(MUZZLE_LOCAL);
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
