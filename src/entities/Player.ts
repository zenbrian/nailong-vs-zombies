import * as THREE from 'three';
import { CONFIG } from '../config';
import { clamp, damp, dampAngle } from '../core/math';
import type { MoveIntent } from '../input/MoveIntent';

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
    pickupRange: CONFIG.gem.pickupRange as number,
  };

  // ── 畫面 ──
  readonly root = new THREE.Group(); // 位置 + 朝向
  private readonly body = new THREE.Group(); // 前傾 + 彈跳（以腳底為支點）
  private readonly bodyMat: THREE.MeshLambertMaterial;
  private renderX = 0;
  private renderZ = 0;
  private lean = 0;
  private bobPhase = 0;
  private bobAmp = 0;

  constructor(scene: THREE.Scene) {
    const c = CONFIG.player;
    this.maxHp = c.maxHp;
    this.hp = c.maxHp;
    this.maxEnergy = c.maxEnergy;
    this.energy = c.maxEnergy;

    this.bodyMat = new THREE.MeshLambertMaterial({ color: c.color });
    const box = new THREE.Mesh(new THREE.BoxGeometry(c.size, c.size, c.size), this.bodyMat);
    box.position.y = c.size / 2;
    this.body.add(box);

    // 臉的方向標記：讓方塊看得出朝向
    const nose = new THREE.Mesh(
      new THREE.BoxGeometry(c.size * 0.5, c.size * 0.18, c.size * 0.12),
      new THREE.MeshLambertMaterial({ color: 0xff8c42 }),
    );
    nose.position.set(0, c.size * 0.62, c.size / 2 + 0.06);
    this.body.add(nose);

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

  /** 重來一局：位置、數值全部回到初始（能力數值由 recomputeStats 負責） */
  reset(): void {
    const c = CONFIG.player;
    this.x = this.z = this.prevX = this.prevZ = 0;
    this.renderX = this.renderZ = 0;
    this.yaw = 0;
    this.moveX = this.moveZ = 0;
    this.aiming = false;
    this.maxHp = c.maxHp;
    this.hp = c.maxHp;
    this.maxEnergy = c.maxEnergy;
    this.energy = c.maxEnergy;
    this.moving = this.running = this.exhausted = false;
    this.regenTimer = 0;
    this.invulnTimer = 0;
    this.lean = 0;
    this.bobAmp = 0;
  }

  /** 每步更新前設定；aiming=false 時改回面向移動方向 */
  setAim(aiming: boolean, dirX: number, dirZ: number): void {
    this.aiming = aiming;
    this.aimX = dirX;
    this.aimZ = dirZ;
  }

  update(dt: number, intent: MoveIntent): void {
    const e = CONFIG.energy;
    const s = this.stats;
    this.prevX = this.x;
    this.prevZ = this.z;

    this.moving = intent.active;

    // 力竭解除
    if (this.exhausted && this.energy >= this.maxEnergy * e.exhaustRecoverRatio) this.exhausted = false;

    this.running = this.moving && intent.run && !this.exhausted && this.energy > 0;

    // 能量
    if (this.running) {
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

    // 朝向：射擊時面向瞄準方向（轉得快），否則面向移動方向
    if (this.aiming) {
      this.yaw = dampAngle(this.yaw, Math.atan2(this.aimX, this.aimZ), CONFIG.player.turnSharpness * 2, dt);
    } else if (this.moving) {
      this.yaw = dampAngle(this.yaw, Math.atan2(intent.x, intent.z), CONFIG.player.turnSharpness, dt);
    }

    if (this.invulnTimer > 0) this.invulnTimer = Math.max(0, this.invulnTimer - dt);
  }

  /** 之後殭屍接觸時呼叫 */
  takeDamage(amount: number): void {
    if (this.godMode || this.invulnTimer > 0 || this.hp <= 0) return;
    this.hp = clamp(this.hp - amount, 0, this.maxHp);
    this.invulnTimer = CONFIG.player.invulnTime;
  }

  render(alpha: number, frameDt: number): void {
    this.renderX = this.prevX + (this.x - this.prevX) * alpha;
    this.renderZ = this.prevZ + (this.z - this.prevZ) * alpha;
    this.root.position.set(this.renderX, 0, this.renderZ);
    this.root.rotation.y = this.yaw;

    // 奔跑前傾、走路微傾
    const targetLean = this.running ? 0.32 : this.moving ? 0.08 : 0;
    this.lean = damp(this.lean, targetLean, 10, frameDt);
    this.body.rotation.x = this.lean;

    // 程式化彈跳
    const targetAmp = this.running ? 0.18 : this.moving ? 0.1 : 0;
    this.bobAmp = damp(this.bobAmp, targetAmp, 10, frameDt);
    this.bobPhase += frameDt * (this.running ? 15 : 10);
    this.body.position.y = Math.abs(Math.sin(this.bobPhase)) * this.bobAmp;

    // 無敵時閃爍
    this.body.visible = this.invulnTimer <= 0 || Math.floor(this.invulnTimer * 20) % 2 === 0;
  }

  get viewX(): number {
    return this.renderX;
  }
  get viewZ(): number {
    return this.renderZ;
  }
}
