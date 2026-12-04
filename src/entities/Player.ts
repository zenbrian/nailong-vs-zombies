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

  // ── 多人模式 ──
  /** 玩家編號（0~3；單人模式是 0）：擊殺歸屬、網路同步用 */
  teamIndex = 0;
  /** 倒地中（多人模式血量歸 0 時；不能開火、只能慢慢爬，等隊友救） */
  downed = false;
  /** 這局倒地過幾次（決定救人要多久） */
  downCount = 0;
  /** 被救的進度 0~1（房主算好送過來） */
  reviveProgress = 0;
  /** 正在選卡（多人選卡不暫停：這段時間無敵、殭屍不追） */
  choosing = false;
  /**
   * 遠端玩家的替身（房主或隊友畫面上的其他玩家）：位置由網路更新，不自己移動；
   * 被打到時不扣血，而是累積在 netDamage，送給那個玩家自己扣（防禦加成在他那邊算）。
   */
  remote = false;
  netDamage = 0;
  private netTargetX = 0;
  private netTargetZ = 0;
  /** 殭屍追不追、打不打這個玩家（倒地、選卡中都不會被追） */
  get targetable(): boolean {
    return !this.downed && !this.choosing && this.hp > 0;
  }
  /** 碰到殭屍時的反擊（帶刺奶皮、衝撞）：每個玩家自己的數值，recomputeStats 設定 */
  readonly contact = {
    thorns: 0,
    thornsKb: 0,
    thornsCd: 0.5,
    thornsMul: 1,
    ram: 0,
    ramKb: 0,
    ramCd: 0.6,
    resetOrbOnRam: false,
  };
  /** 這一步衝撞到幾隻、觸發幾次帶刺奶皮（EnemySystem 寫入，給 Game 播音效、觸發連動） */
  rammed = 0;
  thornsTriggered = 0;
  private colorRing: THREE.Mesh | null = null;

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
  private model: PlayerModel | null = null;
  private modelRoot: THREE.Group | null = null;
  private bones: Map<string, THREE.Bone> | null = null;
  private silhouette = false;
  /** 角色解鎖瞬間的彈跳登場動畫計時（秒） */
  private unlockPopT = 0;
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
  private readonly ikV1 = new THREE.Vector3();
  private readonly ikV2 = new THREE.Vector3();
  private readonly ikV3 = new THREE.Vector3();
  private readonly ikV4 = new THREE.Vector3();
  private readonly ikV5 = new THREE.Vector3();
  private readonly ikQ = new THREE.Quaternion();
  private readonly ikMat = new THREE.Matrix4();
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
      this.model = model;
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
          const gunScale = weapon === 'shotgun' ? 1.02 : weapon === 'smg' ? 0.92 : 1.0;
          this.pistol.group.scale.setScalar(gunScale);
          this.root.add(this.pistol.group);
        }
      } else {
        // 奶蛋：光波直接從蛋身正前方射出
        this.muzzleLocal.set(0, 0.72, 0.62);
      }
      this.applySilhouetteState();
      if (this.teamColor !== null) model.setOutlineColor(this.teamColor);
    } else {
      this.model = null;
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
    this.hazardSlowMul = 1;
    this.regenTimer = 0;
    this.invulnTimer = 0;
    this.downed = false;
    this.downCount = 0;
    this.reviveProgress = 0;
    this.choosing = false;
    this.netDamage = 0;
    this.netTargetX = this.netTargetZ = 0;
    this.rammed = this.thornsTriggered = 0;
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
    this.x = this.prevX = this.renderX = this.netTargetX = x;
    this.z = this.prevZ = this.renderZ = this.netTargetZ = z;
  }

  /** 遠端玩家：收到網路狀態（位置先記成目標，stepRemote 平滑追過去） */
  setNetState(
    x: number,
    z: number,
    yaw: number,
    moveX: number,
    moveZ: number,
    running: boolean,
    aiming: boolean,
    aimX: number,
    aimZ: number,
  ): void {
    // 跳太遠（重生、瞬移）就直接過去，不要滑過整張地圖
    if (Math.abs(x - this.x) > 6 || Math.abs(z - this.z) > 6) this.teleport(x, z);
    this.netTargetX = x;
    this.netTargetZ = z;
    this.yaw = yaw;
    this.moveX = moveX;
    this.moveZ = moveZ;
    this.moving = moveX !== 0 || moveZ !== 0;
    this.running = running;
    this.aiming = aiming;
    this.aimX = aimX;
    this.aimZ = aimZ;
  }

  /** 遠端玩家的固定步長更新：往網路位置平滑靠近（約 70ms 追上），不跑移動邏輯 */
  stepRemote(dt: number): void {
    this.prevX = this.x;
    this.prevZ = this.z;
    const k = Math.min(1, dt * 15);
    this.x += (this.netTargetX - this.x) * k;
    this.z += (this.netTargetZ - this.z) * k;
    if (this.invulnTimer > 0) this.invulnTimer = Math.max(0, this.invulnTimer - dt);
  }

  /** 多人模式的玩家顏色：腳下色圈＋描邊；null = 單人模式（沒有色圈、描邊恢復原色） */
  private teamColor: number | null = null;
  setTeamColor(hex: number | null): void {
    this.teamColor = hex;
    this.model?.setOutlineColor(hex);
    if (hex === null) {
      if (this.colorRing) this.colorRing.visible = false;
      return;
    }
    if (!this.colorRing) {
      const r = CONFIG.player.radius;
      this.colorRing = new THREE.Mesh(
        new THREE.RingGeometry(r * 1.15, r * 1.55, 32).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0.85, depthWrite: false }),
      );
      this.colorRing.position.y = 0.03;
      this.colorRing.renderOrder = 3;
      this.root.add(this.colorRing);
    }
    (this.colorRing.material as THREE.MeshBasicMaterial).color.setHex(hex);
    this.colorRing.visible = true;
  }

  /** 開火位置與方向（給網路送出瞄準狀態用） */
  get aimState(): { aiming: boolean; x: number; z: number } {
    return { aiming: this.aiming, x: this.aimX, z: this.aimZ };
  }

  /** 是否拿著槍（有手持武器時才有） */
  get hasGun(): boolean {
    return this.pistol !== null;
  }

  /** 開槍／發射光波時呼叫：觸發骨架後座力 */
  onShot(): void {
    this.recoil = 1;
  }

  /** 切換未解鎖角色的黑色剪影展示模式（同步隱藏手持武器） */
  setSilhouette(on: boolean): void {
    this.silhouette = on;
    this.applySilhouetteState();
  }

  /** 角色解鎖瞬間播放「破繭彈起」登場動畫 */
  playUnlockPop(): void {
    this.unlockPopT = 0.55;
  }

  /** 開始遊戲時立即結束解鎖動畫並復位縮放 */
  clearUnlockPop(): void {
    this.unlockPopT = 0;
    this.body.scale.setScalar(1);
  }

  private applySilhouetteState(): void {
    this.model?.setSilhouette(this.silhouette);
    if (this.pistol) this.pistol.group.visible = !this.silhouette;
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
    if (this.downed) {
      // 倒地：只能慢慢爬，不能跑、不能瞄準，能量照常回
      this.running = false;
      this.aiming = false;
      if (this.moving) {
        const speed = s.walkSpeed * CONFIG.multiplayer.revive.crawlSpeedMul;
        this.moveX = intent.x;
        this.moveZ = intent.z;
        this.x += intent.x * speed * dt;
        this.z += intent.z * speed * dt;
      } else {
        this.moveX = this.moveZ = 0;
      }
      if (chunks) {
        for (let pass = 0; pass < 2; pass++) {
          if (!chunks.resolveCircle(this.x, this.z, CONFIG.player.radius, this.colPos)) break;
          this.x = this.colPos.x;
          this.z = this.colPos.z;
        }
      }
      if (this.invulnTimer > 0) this.invulnTimer = Math.max(0, this.invulnTimer - dt);
      return;
    }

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
      const speed = (this.running ? s.runSpeed : s.walkSpeed) * this.hazardSlowMul;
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
    if (this.godMode || this.invulnTimer > 0 || this.hp <= 0 || this.downed || this.choosing) return;
    if (this.remote) {
      // 替身：記下原始傷害交給本人扣；替身這邊也開無敵時間，避免一直重複算
      this.netDamage += amount;
      this.invulnTimer = CONFIG.player.invulnTime;
      return;
    }
    amount *= this.stats.damageTakenMul;
    this.hp = clamp(this.hp - amount, 0, this.maxHp);
    this.invulnTimer = CONFIG.player.invulnTime;
    this.onHurt?.(amount);
  }

  /** 地形持續傷害：由地形系統自行節流，不吃一般碰撞無敵時間、也不蓋寫碰撞無敵 */
  takeHazardDamage(amount: number): void {
    if (this.godMode || this.hp <= 0 || this.downed || this.choosing) return;
    if (this.remote) {
      this.netDamage += amount;
      return;
    }
    amount *= this.stats.damageTakenMul;
    this.hp = clamp(this.hp - amount, 0, this.maxHp);
    this.onHurt?.(amount);
  }

  /** 收到房主送來的傷害（原始值；防禦加成在這裡算，無敵時間房主那邊已經擋過） */
  applyNetDamage(amount: number): void {
    if (this.godMode || this.hp <= 0 || this.downed || this.choosing || this.invulnTimer > 0) return;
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

    // 倒地：整個身體往前趴下
    const targetLean = this.downed ? 1.35 : this.running ? 0.26 : this.moving ? 0.06 : 0;
    this.lean = damp(this.lean, targetLean, 10, frameDt);
    this.body.rotation.x = this.lean;

    if (this.bones) {
      const style = this.character.rigStyle;
      if (style === 'egg') {
        this.animateEggBones(frameDt);
      } else {
        this.animateHumanoidBones(frameDt, style);
        if (style === 'sigma') {
          if (!this.silhouette) this.updateSigmaShotgunRig(frameDt);
        } else {
          this.updateWeapon(frameDt, style);
        }
      }
    } else {
      const targetAmp = this.running ? 0.18 : this.moving ? 0.1 : 0;
      this.bobAmp = damp(this.bobAmp, targetAmp, 10, frameDt);
      this.bobPhase += frameDt * (this.running ? 15 : 10);
      this.body.position.y = Math.abs(Math.sin(this.bobPhase)) * this.bobAmp;
    }

    if (this.unlockPopT > 0) {
      this.unlockPopT = Math.max(0, this.unlockPopT - frameDt);
      const u = 1 - this.unlockPopT / 0.55; // 0 → 1
      // 彈性縮放（0.84 → 1.15 → 1.0）＋輕躍落地＋帥氣小轉身
      const scalePop = 1 + Math.sin(u * Math.PI * 2) * 0.14 * (1 - u) + (u < 0.25 ? (u / 0.25 - 1) * 0.16 : 0);
      const hopY = Math.sin(u * Math.PI) * 0.34;
      const spin = (1 - u) * (1 - u) * Math.PI * 1.1;
      this.body.scale.setScalar(scalePop);
      this.body.position.y += hopY;
      this.root.rotation.y = this.yaw - spin;
    } else if (this.body.scale.x !== 1) {
      this.body.scale.setScalar(1);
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
      if (this.silhouette) {
        // 未解鎖剪影模式隱藏霰彈槍，改擺寬肩霸氣自然站姿
        rot('upperArm_L', idle * breath * 0.02, 0, -down + idle * breath * 0.02);
        rot('lowerArm_L', -0.14);
        rot('upperArm_R', idle * breath * 0.02, 0, down - idle * breath * 0.02);
        rot('lowerArm_R', -0.14);
        rot('hips', 0, 0, 0);
        rot('spine', idle * breath * 0.02, 0, 0);
        rot('head', -idle * breath * 0.02, 0, 0);
        this.body.position.y = 0;
        return;
      }
      // 西格瑪奶蛙：雙手手臂旋轉改由 updateSigmaShotgunRig 以雙骨 IK 精準鎖在霰彈槍握把與木紋護木上
      // 側身射擊架勢主要放在 hips（整體平滑側身），spine/head 相對扭轉控制在 ±0.12 rad 內，
      // 徹底避免寬厚斜方肌與頸部因大角度對扭產生撕裂或黑線破圖！
      const waddleMul = 0.4;
      const kickBack = -this.recoil * 0.1 * a;
      const hipsBlade = -(0.06 * (1 - a) + 0.36 * a);
      const spineBlade = -(0.08 * (1 - a) + 0.12 * a);
      rot('hips', 0, hipsBlade + sn * amp('spineTwist') * 0.3, cs * amp('waddle') * waddleMul);
      rot(
        'spine',
        idle * breath * 0.02 + kickBack + 0.03 * a,
        spineBlade - sn * amp('spineTwist') * (1 - 0.6 * a),
        -cs * amp('waddle') * 0.35 * waddleMul,
      );
      rot(
        'head',
        -idle * breath * 0.02 - kickBack * 0.4,
        -spineBlade * 0.95 + sn * amp('spineTwist') * 0.35 * (1 - 0.6 * a),
        -cs * amp('waddle') * 0.35 * waddleMul,
      );
      this.body.position.y = Math.abs(cs) * amp('bounce');
      return;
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

    // 軀幹搖擺與扭轉（奶鼠活潑多搖擺，西格瑪已在上面提前回傳）
    const waddleMul = style === 'naishu' ? 1.25 : 1.0;
    const bounceMul = style === 'naishu' ? 1.15 : 1.0;
    rot('hips', 0, sn * amp('spineTwist') * 0.4, cs * amp('waddle') * waddleMul);
    rot('spine', idle * breath * 0.03, -sn * amp('spineTwist'), -cs * amp('waddle') * 0.4 * waddleMul);
    rot('head', -idle * breath * 0.02, sn * amp('spineTwist') * 0.5, -cs * amp('waddle') * 0.4 * waddleMul);

    this.body.position.y = Math.abs(cs) * amp('bounce') * bounceMul;
  }

  /**
   * 西格瑪奶蛙專屬「射擊遊戲雙手端霰彈槍」控制：
   * - 待機／跑動（Low-Ready 橫持）：槍身斜橫於胸腹前（槍口朝左前方微下），右手握握把、左手穩穩托住木紋護木
   * - 射擊（Shoulder-Braced 抵肩瞄準）：槍托抵住右胸肩、槍管水平朝正前方；開火後座力上仰並觸發左手拉泵動護木動作
   * - 以解析式雙骨 IK 精準求解左右臂關節，確保雙手緊貼握把與護木、零漂浮零穿模
   */
  private updateSigmaShotgunRig(frameDt: number): void {
    const gun = this.pistol;
    const b = this.bones;
    if (!gun || !b) return;

    this.recoil = damp(this.recoil, 0, 8.5, frameDt);
    const a = this.aimBlend;
    const moveMix = Math.min(1, this.gaitWalk + this.gaitRun);
    const sn = Math.sin(this.gaitPhase);
    const cs = Math.cos(this.gaitPhase);
    const breath = Math.sin(this.idleTime * 2.2);

    // 開火後座力（前段猛踢、後段左手前後拉泵動護木）
    const kick = Math.max(0, (this.recoil - 0.3) / 0.7);
    const pump = this.recoil > 0.05 && this.recoil < 0.65 ? Math.sin(((this.recoil - 0.05) / 0.6) * Math.PI) : 0;

    // 1. 先決定霰彈槍在角色本地座標（root）的戰術持槍位置與姿態（經網格碰撞驗證，與胸腹零穿模）
    //    Low-Ready（待機／移動橫持於腹前）→ Aim（側身平舉瞄準正前方）
    const swayX = sn * 0.028 * moveMix * (1 - 0.7 * a);
    const swayY = Math.abs(cs) * 0.038 * moveMix + (1 - moveMix) * breath * 0.014;
    const gx = -0.12;
    const gy = 1.01 + (1.04 - 1.01) * a + swayY + this.body.position.y * 0.6;
    const gz = 0.36 + (0.40 - 0.36) * a - kick * 0.04 * a;

    const rotX = 0.14 * (1 - a) - this.lean * 0.4 - kick * 0.28 * a;
    const rotY = 0.78 * (1 - a) + sn * 0.04 * moveMix * (1 - a);
    const rotZ = -0.06 * (1 - a);

    gun.group.position.set(gx + swayX, gy, gz);
    gun.group.rotation.order = 'YXZ';
    gun.group.rotation.set(rotX, rotY, rotZ);

    // 2. 更新軀幹與槍枝的世界矩陣，取得握把與泵動護木的外側貼合握點（避免手掌／指尖刺穿槍身）
    this.root.updateMatrixWorld(true);

    // 右手目標：木質握把右外側（掌心從右側緊貼包握，不穿出槍身另一側）
    const gripWorld = this.ikV1.set(-0.045, -0.065, -0.025);
    gun.group.localToWorld(gripWorld);

    // 左手目標：木紋泵動護木左下緣（掌心貼合護木底部，零懸空縫隙也不刺穿槍管，開火後前後拉動上膛）
    const forendWorld = this.ikV2.set(0.035, 0.015, 0.3 - pump * 0.09);
    gun.group.localToWorld(forendWorld);

    // 3. 解析式雙骨 IK：使用實測手掌中心向量（而非單純前臂直線），確保真正掌心貼合握點不穿出槍身
    const upperR = b.get('upperArm_R');
    const lowerR = b.get('lowerArm_R');
    const upperL = b.get('upperArm_L');
    const lowerL = b.get('lowerArm_L');

    // 右手肘極向量（往右外、略下，保持大臂遠離胸口不穿模）
    const poleR = this.ikV3.set(-0.92, 0.78, -0.05);
    this.root.localToWorld(poleR);
    if (upperR && lowerR) this.solveTwoBoneArmIK(upperR, lowerR, gripWorld, poleR, -0.1224, -0.1896, 0.0432);

    // 左手肘極向量（往左外、自然微下前，前臂順勢上托貼合木紋護木）
    const poleL = this.ikV3.set(0.78, 0.8, 0.16);
    this.root.localToWorld(poleL);
    if (upperL && lowerL) this.solveTwoBoneArmIK(upperL, lowerL, forendWorld, poleL, 0.1224, -0.1896, 0.0432);

    // 4. 舉槍時更新槍口位置（給 5 連散彈與槍口火光當起點）
    if (a > 0.55) {
      const m = this.tmpV.copy(gun.muzzleLocal);
      gun.group.localToWorld(m);
      this.root.worldToLocal(m);
      this.muzzleLocal.copy(m);
    }
  }

  /**
   * 解析式雙骨 IK（在 upper.parent 本地空間計算，不受角色世界旋轉與縮放影響）：
   * 讓 lower 本地空間的實測手掌中心 (palmX, palmY, palmZ) 精準落在 targetWorld 上。
   */
  private solveTwoBoneArmIK(
    upper: THREE.Bone,
    lower: THREE.Bone,
    targetWorld: THREE.Vector3,
    poleWorld: THREE.Vector3,
    palmX: number,
    palmY: number,
    palmZ: number,
  ): void {
    const parent = upper.parent;
    const t1Arr = upper.userData.tail as number[] | undefined;
    if (!parent || !t1Arr) return;

    parent.updateMatrixWorld(true);
    this.ikMat.copy(parent.matrixWorld).invert();

    const sh = upper.position;
    const tgt = this.ikV4.copy(targetWorld).applyMatrix4(this.ikMat);
    const tgtX = tgt.x;
    const tgtY = tgt.y;
    const tgtZ = tgt.z;
    const pole = this.ikV5.copy(poleWorld).applyMatrix4(this.ikMat);

    const bind1 = this.tmpV.set(t1Arr[0], t1Arr[1], t1Arr[2]);
    const L1 = bind1.length();
    if (L1 < 1e-5) return;
    bind1.divideScalar(L1);

    const bind2x = palmX;
    const bind2y = palmY;
    const bind2z = palmZ;
    const L2 = Math.hypot(bind2x, bind2y, bind2z);
    if (L2 < 1e-5) return;

    // 目標向量與餘弦定理求肩關節彎折角
    const dx = tgtX - sh.x;
    const dy = tgtY - sh.y;
    const dz = tgtZ - sh.z;
    const rawD = Math.hypot(dx, dy, dz);
    if (rawD < 1e-5) return;

    const minD = Math.abs(L1 - L2) + 0.004;
    const maxD = L1 + L2 - 0.004;
    const d = Math.max(minD, Math.min(maxD, rawD));
    const dirX = dx / rawD;
    const dirY = dy / rawD;
    const dirZ = dz / rawD;

    const cosA = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

    // 極向量投影到垂直於 dir 的平面，決定手肘彎曲方向
    const px = pole.x - sh.x;
    const py = pole.y - sh.y;
    const pz = pole.z - sh.z;
    const pDot = px * dirX + py * dirY + pz * dirZ;
    let bx = px - dirX * pDot;
    let by = py - dirY * pDot;
    let bz = pz - dirZ * pDot;
    const bl = Math.hypot(bx, by, bz);
    if (bl > 1e-5) {
      bx /= bl;
      by /= bl;
      bz /= bl;
    } else {
      bx = 0;
      by = -1;
      bz = 0;
    }

    // 目標上臂方向（肩 → 肘）
    const uDirX = dirX * cosA + bx * sinA;
    const uDirY = dirY * cosA + by * sinA;
    const uDirZ = dirZ * cosA + bz * sinA;
    const uLen = Math.hypot(uDirX, uDirY, uDirZ) || 1;
    const elbX = sh.x + (uDirX / uLen) * L1;
    const elbY = sh.y + (uDirY / uLen) * L1;
    const elbZ = sh.z + (uDirZ / uLen) * L1;

    // 上臂旋轉
    this.ikV4.set(uDirX / uLen, uDirY / uLen, uDirZ / uLen);
    upper.quaternion.setFromUnitVectors(bind1, this.ikV4);

    // 目標前臂方向（肘 → 手掌）轉回 upper 旋轉後的本地空間
    let fDirX = tgtX - elbX;
    let fDirY = tgtY - elbY;
    let fDirZ = tgtZ - elbZ;
    const fLen = Math.hypot(fDirX, fDirY, fDirZ) || 1;
    fDirX /= fLen;
    fDirY /= fLen;
    fDirZ /= fLen;

    this.ikQ.copy(upper.quaternion).invert();
    this.ikV4.set(fDirX, fDirY, fDirZ).applyQuaternion(this.ikQ);
    this.tmpV.set(bind2x / L2, bind2y / L2, bind2z / L2);
    lower.quaternion.setFromUnitVectors(this.tmpV, this.ikV4);
  }

  /**
   * 手持槍枝（手槍／衝鋒槍）：跟著右手前臂握把移動，依瞄準狀態抬平槍管並加上專屬後座力。
   */
  private updateWeapon(frameDt: number, style: 'naiwa' | 'naishu'): void {
    const gun = this.pistol;
    const forearm = this.bones?.get('lowerArm_R');
    if (!gun || !forearm) return;

    const recoilDecay = style === 'naishu' ? 26 : 18;
    this.recoil = damp(this.recoil, 0, recoilDecay, frameDt);
    this.root.updateMatrixWorld(true);

    const p = this.tmpV.copy(this.gripLocal);
    forearm.localToWorld(p);
    this.root.worldToLocal(p);
    // 奶鼠圓肚子略厚，舉衝鋒槍時稍微往前推一點避免槍托嵌進身體
    if (style === 'naishu') {
      p.z += 0.12 * this.aimBlend + 0.05;
      p.x -= 0.06;
    }
    gun.group.position.copy(p);

    const a = this.aimBlend;
    const kickPitch = style === 'naishu' ? 0.24 : 0.45;
    const kickZ = style === 'naishu' ? 0.03 : 0.05;
    gun.group.rotation.set(1.12 * (1 - a) - this.lean - this.recoil * kickPitch * a, 0, 0);
    gun.group.position.z -= this.recoil * kickZ * a;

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
