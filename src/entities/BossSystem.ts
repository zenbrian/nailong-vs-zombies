import * as THREE from 'three';
import { CONFIG } from '../config';
import { dampAngle } from '../core/math';
import type { ChunkManager } from '../world/ChunkManager';
import type { FlowField } from '../world/FlowField';
import { ACID_GREEN, BossTelegraph, type Decal, type DecalShape, STUN_YELLOW } from './BossTelegraph';
import { BOSS_CLIP } from './ZombieModels';
import {
  type BossAnim,
  BOSS_DOG,
  BOSS_DOZER,
  BOSS_IRON,
  BOSS_MOTHER,
  type BossControl,
  CHASE,
  EGG,
  type EnemySystem,
  RUNNER,
} from './EnemySystem';
import type { Player } from './Player';

export type BossType = 'dozer' | 'mother' | 'twins';
export const BOSS_TYPES: readonly BossType[] = ['dozer', 'mother', 'twins'];

/** Boss 招式的演出（粒子、震動、音效、橫幅），由 Game 接上 */
export interface BossFx {
  /** 砸地／落地／撞牆：粒子＋鏡頭震動＋音效（strength 0..1） */
  impact(x: number, z: number, r: number, strength: number): void;
  roar(): void;
  hatch(x: number, z: number): void;
  /** 第 3 隻血量低於一半 */
  enraged(name: string): void;
  /** 雙生屍先倒一隻，另一隻悲憤 */
  grief(name: string): void;
  stunned(): void;
}

export interface ArenaInfo {
  cx: number;
  cz: number;
  r: number;
  wall: boolean;
}

export interface BossBar {
  name: string;
  frac: number;
  angry: boolean;
}

// 招式狀態
const MOVE = 0;
const WINDUP = 1;
const ACT = 2;
const RECOVER = 3;
const STUN = 4;

type Move = 'charge' | 'stomp' | 'acid' | 'lay' | 'smash' | 'leap' | 'dash' | null;

interface Unit {
  id: number;
  kind: number;
  name: string;
  dead: boolean;
  state: number;
  move: Move;
  timer: number;
  dur: number;
  /** 招式冷卻：推土＝衝撞／踏地；屍母＝酸液／產卵；鐵棺＝重砸／（學會的）跳躍；瘋狗＝跳躍／衝刺／（學會的）重砸 */
  cdA: number;
  cdB: number;
  cdC: number;
  tx: number;
  tz: number;
  sx: number;
  sz: number;
  a: number;
  vx: number;
  vz: number;
  speedMul: number;
  cdMul: number;
  dmgMul: number;
  enraged: boolean;
  grief: boolean;
  learned: boolean;
  // 衝撞：上一步的位置與預期移動距離（沒走到預期的一部分 = 撞到東西）
  lastX: number;
  lastZ: number;
  expect: number;
  left: number;
  chain: number;
  hitDone: boolean;
  tele: Decal | null;
  orbit: number;
  /** 最後一次知道的位置（死掉時給演出用） */
  x: number;
  z: number;
  /** 鎖定的玩家（多人：每隔一段時間輪替；雙生屍兩隻盡量鎖不同人） */
  target: Player | null;
  retarget: number;
  /** 畫面動作：目前播的是哪個狀態／招式、這段總長幾秒（進入狀態時記下） */
  animState: number;
  animMove: Move;
  animDur: number;
}

const SHAPES: readonly DecalShape[] = ['circle', 'lane', 'cone', 'ring'];
/** 多人：每隔幾秒換一次鎖定目標 */
const RETARGET = 6;

/** 隊友端收到的酸液飛行（只有畫面） */
interface NetShot {
  sx: number;
  sz: number;
  tx: number;
  tz: number;
  t: number;
  mesh: THREE.Mesh;
}


interface AcidShot {
  sx: number;
  sz: number;
  tx: number;
  tz: number;
  t: number;
  dmg: number;
  tele: Decal;
  mesh: THREE.Mesh;
}

interface AcidPool {
  x: number;
  z: number;
  life: number;
  decal: Decal;
}

interface Egg {
  id: number;
  t: number;
}

const MAX_EGGS = 32;

/**
 * 三隻 Boss 的招式與 AI（單人模式）：
 *  - 推土巨屍：鎖定玩家衝撞（撞牆／建築暈眩、暈眩時受傷 ×1.5）、踏地震波
 *  - 屍母：保持距離、產卵（5 秒沒打破就孵出快速殭屍）、吐酸液（落地留下持續傷害區）
 *  - 雙生屍：鐵棺（重砸、擋在瘋狗前面）＋瘋狗（跳躍突襲、繞圈衝刺），之間的光束碰到會痛；先倒一隻另一隻悲憤
 * 移動透過 EnemySystem.bossCtl 交給殭屍系統（碰撞、互推照舊），傷害判定都在這裡做。
 */
export class BossSystem implements BossControl {
  type: BossType | null = null;
  slot = 0;
  readonly units: Unit[] = [];
  private readonly byId = new Map<number, Unit>();
  private readonly idx = new Map<number, number>();
  private en: EnemySystem | null = null;

  private readonly tele: BossTelegraph;
  private readonly shots: AcidShot[] = [];
  private readonly pools: AcidPool[] = [];
  private readonly eggs: Egg[] = [];
  private beamOn = false;

  private readonly scene: THREE.Scene;
  private readonly eggMesh: THREE.InstancedMesh;
  private readonly blobGeo = new THREE.SphereGeometry(0.42, 12, 8);
  private readonly blobMat = new THREE.MeshBasicMaterial({ color: ACID_GREEN });
  private readonly blobPool: THREE.Mesh[] = [];
  private readonly beam: THREE.Mesh;
  private readonly beamMat: THREE.MeshBasicMaterial;
  private readonly dummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();
  private readonly eggColA = new THREE.Color(0xeadfb8);
  private readonly eggColB = new THREE.Color(0x9dff4a);
  private readonly pos = { x: 0, z: 0 };
  private readonly pos2 = { x: 0, z: 0 };
  private readonly dir = { x: 0, z: 0 };

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.tele = new BossTelegraph(scene);
    const eggGeo = new THREE.SphereGeometry(0.5, 14, 10).scale(1, 1.3, 1).translate(0, 0.6, 0);
    this.eggMesh = new THREE.InstancedMesh(eggGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }), MAX_EGGS);
    for (let k = 0; k < MAX_EGGS; k++) this.eggMesh.setColorAt(k, this.eggColA);
    this.eggMesh.count = 0;
    this.eggMesh.frustumCulled = false;
    scene.add(this.eggMesh);
    this.beamMat = new THREE.MeshBasicMaterial({
      color: 0xff3df0,
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.beam = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.beamMat);
    this.beam.visible = false;
    this.beam.renderOrder = 4;
    scene.add(this.beam);
  }

  // ── EnemySystem.bossCtl ──

  private unitAt(i: number): Unit | undefined {
    return this.en ? this.byId.get(this.en.id[i]) : undefined;
  }

  move(i: number, out: { x: number; z: number }): boolean {
    const u = this.unitAt(i);
    if (!u) return false;
    out.x = u.vx;
    out.z = u.vz;
    return true;
  }

  takenMul(i: number): number {
    const u = this.unitAt(i);
    return u && u.state === STUN ? CONFIG.boss.dozer.stunTakenMul : 1;
  }

  contactMul(i: number): number {
    return this.unitAt(i)?.dmgMul ?? 1;
  }

  anim(i: number, out: BossAnim): boolean {
    const u = this.unitAt(i);
    if (!u || u.dead) return false;
    // A／B 招：推土巨屍＝踏地／衝撞、屍母＝酸液／產卵、鐵棺＝重砸／跳躍、瘋狗＝跳躍（含衝刺）／重砸
    const isB =
      u.kind === BOSS_DOZER ? u.move === 'charge'
      : u.kind === BOSS_MOTHER ? u.move === 'lay'
      : u.kind === BOSS_IRON ? u.move === 'leap'
      : u.move === 'smash';
    const prog = 1 - u.timer / Math.max(0.05, u.animState === u.state ? u.animDur : u.timer);
    out.lift = 0;
    switch (u.state) {
      case WINDUP:
        out.clip = isB ? BOSS_CLIP.windB : BOSS_CLIP.windA;
        out.u = 1 - u.timer / Math.max(0.05, u.dur);
        return true;
      case ACT:
        if (u.move === 'leap') {
          const k = Math.max(0, Math.min(1, 1 - u.timer / Math.max(0.05, u.dur)));
          out.clip = BOSS_CLIP.air;
          out.u = k;
          out.lift = Math.sin(Math.PI * k) * CONFIG.boss.models.leapHeight;
          return true;
        }
        // 衝撞／衝刺：用跑步
        out.clip = BOSS_CLIP.run;
        out.u = -1;
        return true;
      case RECOVER:
        out.clip = isB ? BOSS_CLIP.strikeB : BOSS_CLIP.strikeA;
        out.u = prog;
        return true;
      case STUN:
        out.clip = BOSS_CLIP.stun;
        out.u = -1;
        return true;
      default:
        out.clip = -1;
        return false;
    }
  }

  // ── 生命週期 ──

  /** 還活著的 Boss 本體數 */
  get alive(): number {
    let n = 0;
    for (const u of this.units) if (!u.dead) n++;
    return n;
  }

  get active(): boolean {
    return this.type !== null;
  }

  /** 顯示用的名字（登場字幕、血條） */
  static displayName(type: BossType): string {
    const B = CONFIG.boss;
    return type === 'dozer' ? B.dozer.name : type === 'mother' ? B.mother.name : B.twins.name;
  }

  /** 生成需要幾個空位 */
  static slotsNeeded(type: BossType): number {
    return type === 'twins' ? 2 : 1;
  }

  /**
   * 生成 Boss（x/z = 出現位置；雙生屍沿 (px, pz) 方向並排）。成功回傳 true。
   */
  spawn(type: BossType, slot: number, x: number, z: number, px: number, pz: number, en: EnemySystem, hpMul: number): boolean {
    if (en.count + BossSystem.slotsNeeded(type) > en.max) return false;
    this.clear();
    this.en = en;
    en.bossCtl = this;
    this.type = type;
    this.slot = slot;
    const B = CONFIG.boss;
    const hp = hpMul * (B.slotHpMul[slot] ?? 1);
    const add = (kind: number, sx: number, sz: number): void => {
      if (!en.spawn(sx, sz, CHASE, hp, kind, true)) return;
      const i = en.count - 1;
      const u: Unit = {
        id: en.id[i],
        kind,
        name: CONFIG.enemy.kinds[kind].name,
        dead: false,
        state: MOVE,
        move: null,
        timer: 0,
        dur: 1,
        cdA: 0,
        cdB: 0,
        cdC: 0,
        tx: 0,
        tz: 0,
        sx: 0,
        sz: 0,
        a: 0,
        vx: 0,
        vz: 0,
        speedMul: 1,
        cdMul: B.slotCdMul[slot] ?? 1,
        dmgMul: B.slotDamageMul[slot] ?? 1,
        enraged: false,
        grief: false,
        learned: false,
        lastX: sx,
        lastZ: sz,
        expect: 0,
        left: 0,
        chain: 0,
        hitDone: false,
        tele: null,
        orbit: Math.random() < 0.5 ? 1 : -1,
        x: sx,
        z: sz,
        target: null,
        retarget: 0,
        animState: MOVE,
        animMove: null,
        animDur: 1,
      };
      if (kind === BOSS_DOZER) {
        u.cdA = B.dozer.chargeFirst;
        u.cdB = B.dozer.stompCd * 0.5;
      } else if (kind === BOSS_MOTHER) {
        u.cdA = B.mother.acidFirst;
        u.cdB = B.mother.eggFirst;
      } else if (kind === BOSS_IRON) {
        u.cdA = 2;
      } else if (kind === BOSS_DOG) {
        u.cdA = B.twins.leapFirst;
        u.cdB = 1.5;
      }
      en.yaw[i] = Math.atan2(-px, -pz);
      this.units.push(u);
      this.byId.set(u.id, u);
    };
    if (type === 'dozer') add(BOSS_DOZER, x, z);
    else if (type === 'mother') add(BOSS_MOTHER, x, z);
    else {
      const g = B.twins.spawnGap / 2;
      add(BOSS_IRON, x - px * g, z - pz * g);
      add(BOSS_DOG, x + px * g, z + pz * g);
    }
    return this.units.length > 0;
  }

  /** 全部清掉（Boss 打完、開新局） */
  clear(): void {
    if (this.en) {
      this.killEggs(this.en);
      this.en.bossCtl = null;
    }
    this.type = null;
    this.units.length = 0;
    this.byId.clear();
    this.tele.releaseAll();
    for (const s of this.shots) s.mesh.visible = false;
    this.shots.length = 0;
    this.pools.length = 0;
    this.eggs.length = 0;
    this.eggMesh.count = 0;
    this.beam.visible = false;
    this.beamOn = false;
    this.poolTicks.clear();
    this.beamTicks.clear();
    for (const s of this.netShots) s.mesh.visible = false;
    this.netShots.length = 0;
    this.netBeam = null;
  }

  reset(): void {
    this.clear();
    this.en = null;
  }

  /**
   * Boss 本體被打死（Game 的死亡處理呼叫；這一步還沒從陣列移除）。回傳還活著的本體數。
   */
  unitKilled(id: number, en: EnemySystem): number {
    const u = this.byId.get(id);
    if (!u || u.dead) return this.alive;
    u.dead = true;
    u.tele = this.tele.release(u.tele);
    this.byId.delete(id);
    if (u.kind === BOSS_MOTHER) this.killEggs(en);
    const left = this.alive;
    if (left > 0 && this.type === 'twins') this.startGrief(en);
    return left;
  }

  private killEggs(en: EnemySystem): void {
    for (const e of this.eggs) {
      const i = en.indexOfId(e.id);
      if (i >= 0 && en.kind[i] === EGG) {
        en.hp[i] = 0;
        en.lastHitBy[i] = 255; // 不算任何人的擊殺
      }
    }
    this.eggs.length = 0;
  }

  /** 雙生屍：另一隻倒下 → 回血、變快、學會對方的招式（排第 3 隻時加倍） */
  private fx: BossFx | null = null;
  private startGrief(en: EnemySystem): void {
    const T = CONFIG.boss.twins;
    const third = this.slot >= CONFIG.boss.count - 1;
    for (const u of this.units) {
      if (u.dead) continue;
      const i = en.indexOfId(u.id);
      if (i < 0) continue;
      en.hp[i] = Math.min(en.maxHp[i], en.hp[i] + en.maxHp[i] * (third ? T.griefHeal3 : T.griefHeal));
      u.speedMul *= third ? T.griefSpeedMul3 : T.griefSpeedMul;
      u.grief = true;
      u.learned = true;
      u.cdC = 1.5;
      this.fx?.grief(u.name);
    }
  }

  /** 血條：雙生屍兩條（倒下的那條留在 0） */
  bars(out: BossBar[]): number {
    const en = this.en;
    if (!en) return 0;
    let n = 0;
    for (const u of this.units) {
      if (n >= out.length) break;
      let frac = 0;
      if (!u.dead) {
        const i = this.idx.get(u.id) ?? en.indexOfId(u.id);
        if (i >= 0 && en.id[i] === u.id) frac = en.hp[i] / Math.max(1, en.maxHp[i]);
      }
      out[n].name = u.name;
      out[n].frac = frac;
      out[n].angry = u.enraged || u.grief;
      n++;
    }
    return n;
  }

  /** 除錯：每隻 Boss 的血先砍到一半以下，再按一次剩 1 滴 */
  debugCut(en: EnemySystem): void {
    for (const u of this.units) {
      if (u.dead) continue;
      const i = en.indexOfId(u.id);
      if (i < 0) continue;
      en.hp[i] = en.hp[i] > en.maxHp[i] * 0.5 ? en.maxHp[i] * 0.49 : 1;
    }
  }

  /** 狂暴中（給 BGM／除錯） */
  get angry(): boolean {
    return this.units.some((u) => !u.dead && (u.enraged || u.grief));
  }

  // ── 每步 ──

  /**
   * 殭屍移動之前呼叫：跑招式狀態機、決定 Boss 想走的速度、判定招式傷害、蛋孵化、酸液池、光束。
   */
  preStep(
    dt: number,
    ps: readonly Player[],
    en: EnemySystem,
    arena: ArenaInfo,
    chunks: ChunkManager,
    flow: FlowField | undefined,
    hpMul: number,
    fx: BossFx,
  ): void {
    if (!this.type) return;
    this.en = en;
    this.fx = fx;
    this.arena = arena;
    this.ps = ps;
    // 這一步的位置表（Boss 本體＋蛋）
    this.idx.clear();
    for (let i = 0; i < en.count; i++) if (en.kind[i] >= BOSS_DOZER) this.idx.set(en.id[i], i);

    const cands = this.cands;
    cands.length = 0;
    for (const q of ps) if (q.targetable && !q.downed) cands.push(q);
    for (const u of this.units) {
      if (u.dead) continue;
      const i = this.idx.get(u.id);
      if (i === undefined) continue;
      u.x = en.x[i];
      u.z = en.z[i];
      if (cands.length === 0) {
        u.vx = u.vz = 0;
        continue;
      }
      this.pickTarget(u, cands, en, i, dt);
      const p = u.target!;
      this.lastTarget.x = p.x;
      this.lastTarget.z = p.z;
      this.checkEnrage(u, en, i, fx);
      if (u.kind === BOSS_DOZER) this.stepDozer(u, i, dt, p, en, arena, flow, fx);
      else if (u.kind === BOSS_MOTHER) this.stepMother(u, i, dt, p, en, arena, chunks, flow, hpMul);
      else this.stepTwin(u, i, dt, p, en, flow, fx);
      if (u.state !== u.animState || u.move !== u.animMove) {
        u.animState = u.state;
        u.animMove = u.move;
        u.animDur = Math.max(0.05, u.timer);
      }
      en.glow[i] = u.enraged || u.grief ? 1 : 0;
    }

    this.stepAcid(dt, en, fx);
    this.stepEggs(dt, en, chunks, hpMul, fx);
    this.stepBeam(dt, en);
  }

  /** 這一步所有玩家（招式的範圍傷害打所有人） */
  private ps: readonly Player[] = [];
  private readonly cands: Player[] = [];

  /** 選鎖定目標：單人永遠是自己；多人每 RETARGET 秒輪替（出招中不換），雙生屍兩隻盡量鎖不同人 */
  private pickTarget(u: Unit, cands: readonly Player[], en: EnemySystem, i: number, dt: number): void {
    u.retarget -= dt;
    const valid = u.target !== null && cands.includes(u.target);
    if (valid && (u.retarget > 0 || u.state !== MOVE)) return;
    u.retarget = RETARGET;
    if (cands.length === 1) {
      u.target = cands[0];
      return;
    }
    const other = this.partner(u)?.target ?? null;
    let best: Player | null = null;
    let bestD = Infinity;
    for (const q of cands) {
      if (q === other) continue;
      // 近的比較容易被選中，但換人時偏好不同的人
      let d = Math.hypot(q.x - en.x[i], q.z - en.z[i]) + (q === u.target ? 8 : 0);
      d *= 0.7 + Math.random() * 0.6;
      if (d < bestD) {
        bestD = d;
        best = q;
      }
    }
    u.target = best ?? cands[0];
  }

  /** 範圍招式：所有符合條件的玩家都扣血；回傳打到幾個 */
  private hitAll(dmg: number, inside: (q: Player) => boolean): number {
    let n = 0;
    for (const q of this.ps) {
      if (q.downed || q.hp <= 0) continue;
      if (!inside(q)) continue;
      q.takeDamage(dmg);
      n++;
    }
    return n;
  }

  private checkEnrage(u: Unit, en: EnemySystem, i: number, fx: BossFx): void {
    const B = CONFIG.boss;
    if (!B.enrage || u.enraged || this.type === 'twins' || this.slot < B.count - 1) return;
    if (en.hp[i] > en.maxHp[i] * B.enrageAt) return;
    u.enraged = true;
    u.speedMul *= B.enrageSpeedMul;
    u.cdMul *= B.enrageCdMul;
    u.dmgMul *= B.enrageDamageMul;
    fx.enraged(u.name);
  }

  /** 收招／暈眩結束回到走路：每招的冷卻至少剩 moveGap 秒，避免一收招就接下一招 */
  private toMove(u: Unit): void {
    u.state = MOVE;
    const g = CONFIG.boss.moveGap;
    u.cdA = Math.max(u.cdA, g);
    u.cdB = Math.max(u.cdB, g);
    u.cdC = Math.max(u.cdC, g);
  }

  private dmg(u: Unit, base: number, en: EnemySystem): number {
    return base * u.dmgMul * en.difficulty.bossDamageMul;
  }

  private speedOf(u: Unit, en: EnemySystem): number {
    return CONFIG.enemy.speed * CONFIG.enemy.kinds[u.kind].speedMul * en.difficulty.speedMul * u.speedMul;
  }

  /** 朝 (tx, tz) 走（中間有建築就沿流場繞路） */
  private seek(u: Unit, en: EnemySystem, i: number, tx: number, tz: number, speed: number, flow?: FlowField): void {
    const dx = tx - en.x[i];
    const dz = tz - en.z[i];
    const d = Math.hypot(dx, dz);
    if (d < 0.05) {
      u.vx = u.vz = 0;
      return;
    }
    if (flow && flow.sample(en.x[i], en.z[i], this.dir, tx, tz)) {
      u.vx = this.dir.x * speed;
      u.vz = this.dir.z * speed;
    } else {
      u.vx = (dx / d) * speed;
      u.vz = (dz / d) * speed;
    }
  }

  private face(u: Unit, en: EnemySystem, i: number, a: number): void {
    u.a = a;
    en.yaw[i] = a;
  }

  // ── 推土巨屍 ──

  private stepDozer(u: Unit, i: number, dt: number, p: Player, en: EnemySystem, arena: ArenaInfo, flow: FlowField | undefined, fx: BossFx): void {
    const D = CONFIG.boss.dozer;
    const dx = p.x - en.x[i];
    const dz = p.z - en.z[i];
    const d = Math.hypot(dx, dz);
    const pr = CONFIG.player.radius;
    // 冷卻在預警／出招／收招期間也照常倒數（原本只在走路時倒數，出招頻率比數值慢很多）
    u.cdA -= dt;
    u.cdB -= dt;
    switch (u.state) {
      case MOVE: {
        if (u.cdA <= 0 && d >= D.chargeMinDist && d <= D.chargeLen) {
          u.chain = u.enraged ? 1 : 0;
          this.startCharge(u, en, i, Math.atan2(dx, dz), D.chargeWindup);
        } else if (u.cdB <= 0 && d <= D.stompRange) {
          u.state = WINDUP;
          u.move = 'stomp';
          u.timer = u.dur = D.stompWindup;
          u.vx = u.vz = 0;
          // 方向在開始預警時就定下來（不追著玩家轉），往旁邊閃就躲得掉
          this.face(u, en, i, Math.atan2(dx, dz));
          u.tele = this.tele.take('cone');
          u.tele.r = D.stompRadius;
          u.tele.half = D.stompHalfAngle;
        } else {
          this.seek(u, en, i, p.x, p.z, this.speedOf(u, en), flow);
        }
        break;
      }
      case WINDUP: {
        u.vx = u.vz = 0;
        u.timer -= dt;
        if (u.tele) {
          u.tele.x = en.x[i];
          u.tele.z = en.z[i];
          u.tele.a = u.a;
          u.tele.fill = 1 - u.timer / u.dur;
        }
        en.yaw[i] = u.a;
        if (u.timer > 0) break;
        u.tele = this.tele.release(u.tele);
        if (u.move === 'charge') {
          u.state = ACT;
          u.left = D.chargeLen;
          u.hitDone = false;
          u.expect = 0;
          u.lastX = en.x[i];
          u.lastZ = en.z[i];
          fx.roar();
        } else {
          // 踏地：扇形內的玩家扣血（貼在身上的不管角度都算）
          const bx = en.x[i];
          const bz = en.z[i];
          const close = en.rad[i] + pr + 0.3;
          this.hitAll(this.dmg(u, D.stompDamage, en), (q) => {
            const qd = Math.hypot(q.x - bx, q.z - bz);
            const ang = Math.abs(angleDiff(Math.atan2(q.x - bx, q.z - bz), u.a));
            return qd <= D.stompRadius + pr && (ang <= D.stompHalfAngle || qd < close);
          });
          fx.impact(bx + Math.sin(u.a) * D.stompRadius * 0.5, bz + Math.cos(u.a) * D.stompRadius * 0.5, 3.2, 0.5);
          u.cdB = D.stompCd * u.cdMul;
          u.state = RECOVER;
          u.timer = D.recover;
        }
        break;
      }
      case ACT: {
        // 衝撞：先看有沒有撞到玩家，再看上一步有沒有被建築／空氣牆擋住
        if (!u.hitDone) {
          const reach = en.rad[i] + pr + 0.45;
          const bx = en.x[i];
          const bz = en.z[i];
          let hx = 0;
          let hz = 0;
          const n = this.hitAll(this.dmg(u, D.chargeDamage, en), (q) => {
            if (Math.hypot(q.x - bx, q.z - bz) >= reach) return false;
            hx = q.x;
            hz = q.z;
            return true;
          });
          if (n > 0) {
            u.hitDone = true;
            fx.impact(hx, hz, 1.2, 0.35);
            this.endCharge(u, en, i, D);
            break;
          }
        }
        let blocked = false;
        if (u.expect > 0 && en.stunT[i] <= 0) {
          const moved = Math.hypot(en.x[i] - u.lastX, en.z[i] - u.lastZ);
          if (moved < u.expect * 0.3) blocked = true;
        }
        if (arena.wall && Math.hypot(en.x[i] - arena.cx, en.z[i] - arena.cz) >= arena.r - en.rad[i] - 0.15) blocked = true;
        if (blocked) {
          // 撞牆：暈眩，這段時間受到的傷害加重
          u.state = STUN;
          u.timer = D.wallStun;
          u.vx = u.vz = 0;
          u.chain = 0;
          u.cdA = D.chargeCd * u.cdMul;
          u.tele = this.tele.take('ring', STUN_YELLOW);
          u.tele.r = en.rad[i] + 0.6;
          u.tele.pulse = 14;
          fx.impact(en.x[i] + Math.sin(u.a) * en.rad[i], en.z[i] + Math.cos(u.a) * en.rad[i], 2, 0.6);
          fx.stunned();
          break;
        }
        const sp = D.chargeSpeed * Math.min(1.25, u.speedMul);
        u.left -= sp * dt;
        if (u.left <= 0) {
          this.endCharge(u, en, i, D);
          break;
        }
        u.vx = Math.sin(u.a) * sp;
        u.vz = Math.cos(u.a) * sp;
        en.yaw[i] = u.a;
        u.lastX = en.x[i];
        u.lastZ = en.z[i];
        u.expect = sp * dt * (en.slowT[i] > 0 ? en.slowMul[i] : 1);
        break;
      }
      case STUN: {
        u.vx = u.vz = 0;
        u.timer -= dt;
        if (u.tele) {
          u.tele.x = en.x[i];
          u.tele.z = en.z[i];
        }
        if (u.timer <= 0) {
          u.tele = this.tele.release(u.tele);
          this.toMove(u);
        }
        break;
      }
      default: {
        u.vx = u.vz = 0;
        u.timer -= dt;
        if (u.timer <= 0) this.toMove(u);
      }
    }
  }

  private startCharge(u: Unit, en: EnemySystem, i: number, a: number, windup: number): void {
    const D = CONFIG.boss.dozer;
    u.state = WINDUP;
    u.move = 'charge';
    u.timer = u.dur = windup;
    u.vx = u.vz = 0;
    this.face(u, en, i, a);
    u.tele = this.tele.take('lane');
    u.tele.w = D.chargeWidth;
    // 長條畫到空氣牆為止（撞上去就會暈）
    u.tele.len = this.distToWall(en.x[i], en.z[i], a, en.rad[i], D.chargeLen) + en.rad[i];
    u.tele.x = en.x[i];
    u.tele.z = en.z[i];
    u.tele.a = a;
  }

  private endCharge(u: Unit, en: EnemySystem, i: number, D: typeof CONFIG.boss.dozer): void {
    u.vx = u.vz = 0;
    u.cdA = D.chargeCd * u.cdMul;
    if (u.chain > 0) {
      // 狂暴：連續衝第二次（重新瞄準）
      u.chain--;
      const p = u.target ?? this.lastTarget;
      this.startCharge(u, en, i, Math.atan2(p.x - en.x[i], p.z - en.z[i]), D.chargeWindup2);
      return;
    }
    u.state = RECOVER;
    u.timer = D.recover;
  }

  private readonly lastTarget = { x: 0, z: 0 };
  private arena: ArenaInfo | null = null;

  /** 從 (x, z) 沿 a 方向走多遠會碰到空氣牆（考慮自己的半徑）；沒有牆就回傳 max */
  private distToWall(x: number, z: number, a: number, rad: number, max: number): number {
    const A = this.arena;
    if (!A || !A.wall || A.r <= 0) return max;
    const R = A.r - rad;
    const ox = x - A.cx;
    const oz = z - A.cz;
    const dx = Math.sin(a);
    const dz = Math.cos(a);
    const b = ox * dx + oz * dz;
    const c = ox * ox + oz * oz - R * R;
    const disc = b * b - c;
    if (disc < 0) return max;
    return Math.max(0.5, Math.min(max, -b + Math.sqrt(disc)));
  }

  // ── 屍母 ──

  private stepMother(
    u: Unit,
    i: number,
    dt: number,
    p: Player,
    en: EnemySystem,
    arena: ArenaInfo,
    chunks: ChunkManager,
    flow: FlowField | undefined,
    hpMul: number,
  ): void {
    const M = CONFIG.boss.mother;
    const dx = p.x - en.x[i];
    const dz = p.z - en.z[i];
    const d = Math.hypot(dx, dz) || 1;
    u.cdA -= dt;
    u.cdB -= dt;
    switch (u.state) {
      case MOVE: {
        if (u.cdB <= 0) {
          u.state = WINDUP;
          u.move = 'lay';
          u.timer = u.dur = M.layTime;
          u.vx = u.vz = 0;
          u.tele = this.tele.take('circle', ACID_GREEN);
          u.tele.r = M.eggSpread + 0.8;
          u.tele.opacity = 0.12;
        } else if (u.cdA <= 0 && d <= M.acidRange) {
          u.state = WINDUP;
          u.move = 'acid';
          u.timer = u.dur = M.acidWindup;
          u.vx = u.vz = 0;
          this.face(u, en, i, Math.atan2(dx, dz));
        } else {
          const sp = this.speedOf(u, en);
          const pvx = u.vx;
          const pvz = u.vz;
          if (d < M.retreatDist) {
            // 太近：往後退（面向玩家）
            u.vx = (-dx / d) * sp;
            u.vz = (-dz / d) * sp;
          } else if (d > M.preferDist + 2) {
            this.seek(u, en, i, p.x, p.z, sp, flow);
          } else {
            // 保持距離：慢慢繞著玩家橫移
            u.vx = (dz / d) * sp * 0.5 * u.orbit;
            u.vz = (-dx / d) * sp * 0.5 * u.orbit;
            if (Math.random() < dt * 0.15) u.orbit = -u.orbit;
          }
          // 空氣牆邊上：往圓心偏一點，不要一直卡在牆邊
          if (arena.wall) {
            const cx = arena.cx - en.x[i];
            const cz = arena.cz - en.z[i];
            const cd = Math.hypot(cx, cz);
            if (cd > arena.r - en.rad[i] - 2 && cd > 0.01) {
              u.vx += (cx / cd) * sp * 0.6;
              u.vz += (cz / cd) * sp * 0.6;
            }
          }
          // 後退／橫移／逼近三種之間會在距離門檻上來回切換：速度平滑過去，不要一步就反向（看起來像抽動）
          const k = 1 - Math.exp(-5 * dt);
          u.vx = pvx + (u.vx - pvx) * k;
          u.vz = pvz + (u.vz - pvz) * k;
          if (d < M.preferDist + 2) en.yaw[i] = dampAngle(en.yaw[i], Math.atan2(dx, dz), 8, dt);
        }
        break;
      }
      case WINDUP: {
        u.vx = u.vz = 0;
        u.timer -= dt;
        if (u.tele) {
          u.tele.x = en.x[i];
          u.tele.z = en.z[i];
          u.tele.fill = 1 - u.timer / u.dur;
        }
        if (u.move === 'acid') this.face(u, en, i, Math.atan2(dx, dz));
        if (u.timer > 0) break;
        u.tele = this.tele.release(u.tele);
        if (u.move === 'lay') {
          this.layEggs(u, en, i, arena, chunks, hpMul);
          u.cdB = M.eggCd * u.cdMul;
          u.state = RECOVER;
          u.timer = 0.3;
        } else {
          this.spitAcid(u, en, i, p);
          u.cdA = M.acidCd * u.cdMul;
          this.toMove(u);
        }
        break;
      }
      default: {
        u.vx = u.vz = 0;
        u.timer -= dt;
        if (u.timer <= 0) this.toMove(u);
      }
    }
  }

  private layEggs(u: Unit, en: EnemySystem, i: number, arena: ArenaInfo, chunks: ChunkManager, hpMul: number): void {
    const M = CONFIG.boss.mother;
    let n = M.eggMin + Math.floor(Math.random() * (M.eggMax - M.eggMin + 1));
    if (u.enraged) n *= 2;
    const er = CONFIG.enemy.radius * CONFIG.enemy.kinds[EGG].scale;
    const a0 = Math.random() * Math.PI * 2;
    let placed = 0;
    for (let k = 0; k < n * 3 && placed < n; k++) {
      if (en.count >= en.max || this.eggs.length >= MAX_EGGS) break;
      const a = a0 + (k / n) * Math.PI * 2 + (Math.random() - 0.5) * 0.4;
      const rr = M.eggSpread * (0.8 + Math.random() * 0.45) * (k >= n ? 1.3 : 1);
      const x = en.x[i] + Math.sin(a) * rr;
      const z = en.z[i] + Math.cos(a) * rr;
      if (chunks.isBlocked(x, z, er)) continue;
      if (arena.r > 0 && Math.hypot(x - arena.cx, z - arena.cz) > arena.r - er - 0.5) continue;
      if (!en.spawn(x, z, CHASE, hpMul, EGG, true)) break;
      const id = en.id[en.count - 1];
      this.idx.set(id, en.count - 1); // 這一步的位置表也要有，否則 stepEggs 會當成被打破
      this.eggs.push({ id, t: M.eggHatch });
      placed++;
    }
  }

  private spitAcid(u: Unit, en: EnemySystem, i: number, p: Player): void {
    const M = CONFIG.boss.mother;
    // 預判一點點玩家的移動
    const lead = p.moving ? (p.running ? p.stats.runSpeed : p.stats.walkSpeed) * M.acidFlight * 0.55 : 0;
    const tx = p.x + p.moveX * lead;
    const tz = p.z + p.moveZ * lead;
    const tele = this.tele.take('circle');
    tele.x = tx;
    tele.z = tz;
    tele.r = M.acidRadius;
    let mesh = this.blobPool.find((m) => !m.visible);
    if (!mesh) {
      mesh = new THREE.Mesh(this.blobGeo, this.blobMat);
      this.scene.add(mesh);
      this.blobPool.push(mesh);
    }
    mesh.visible = true;
    const fy = CONFIG.enemy.modelHeight * CONFIG.enemy.kinds[u.kind].scale * 0.8;
    mesh.position.set(en.x[i], fy, en.z[i]);
    this.shots.push({ sx: en.x[i], sz: en.z[i], tx, tz, t: 0, dmg: this.dmg(u, M.acidImpact, en), tele, mesh });
  }

  /** 每個玩家各自的酸液池／光束扣血計時 */
  private readonly poolTicks = new Map<Player, number>();
  private readonly beamTicks = new Map<Player, number>();

  /** 持續傷害區：站在裡面的玩家每 tick 秒扣一次（剛踏進去不會馬上扣滿） */
  private tickHazard(ticks: Map<Player, number>, q: Player, inside: boolean, dt: number, tick: number, dmg: number, minLeft: number): void {
    let t = ticks.get(q) ?? 0;
    if (inside) {
      t -= dt;
      if (t <= 0) {
        t = tick;
        q.takeHazardDamage(dmg);
      }
    } else {
      t = Math.max(minLeft, t - dt);
    }
    ticks.set(q, t);
  }

  private stepAcid(dt: number, en: EnemySystem, fx: BossFx): void {
    const M = CONFIG.boss.mother;
    const pr = CONFIG.player.radius;
    for (let k = this.shots.length - 1; k >= 0; k--) {
      const s = this.shots[k];
      s.t += dt;
      s.tele.fill = s.t / M.acidFlight;
      if (s.t < M.acidFlight) continue;
      // 落地：直接砸到扣一次血，並留下酸液池
      this.hitAll(s.dmg, (q) => Math.hypot(q.x - s.tx, q.z - s.tz) < M.acidRadius + pr * 0.5);
      this.tele.release(s.tele);
      s.mesh.visible = false;
      const decal = this.tele.take('circle', ACID_GREEN);
      decal.x = s.tx;
      decal.z = s.tz;
      decal.r = M.acidRadius;
      decal.fill = -1;
      decal.opacity = 0.42;
      decal.pulse = 5;
      decal.a = Math.random() * Math.PI * 2;
      this.pools.push({ x: s.tx, z: s.tz, life: M.acidPool, decal });
      fx.impact(s.tx, s.tz, M.acidRadius * 0.6, 0.12);
      this.shots.splice(k, 1);
    }
    for (let k = this.pools.length - 1; k >= 0; k--) {
      const q = this.pools[k];
      q.life -= dt;
      if (q.life <= 0) {
        this.tele.release(q.decal);
        this.pools.splice(k, 1);
        continue;
      }
      q.decal.opacity = 0.42 * Math.min(1, q.life / 0.8);
    }
    // 酸液池的傷害只吃出場順序倍率（Boss 死了池子也還在的話照算）
    const mul = (CONFIG.boss.slotDamageMul[this.slot] ?? 1) * en.difficulty.bossDamageMul;
    for (const pl of this.ps) {
      let inPool = false;
      for (const q of this.pools) if (Math.hypot(pl.x - q.x, pl.z - q.z) < M.acidRadius + pr * 0.4) inPool = true;
      this.tickHazard(this.poolTicks, pl, inPool, dt, M.acidTick, M.acidDps * M.acidTick * mul, 0.15);
    }
  }

  private stepEggs(dt: number, en: EnemySystem, chunks: ChunkManager, hpMul: number, fx: BossFx): void {
    const M = CONFIG.boss.mother;
    for (let k = this.eggs.length - 1; k >= 0; k--) {
      const e = this.eggs[k];
      const i = this.idx.get(e.id);
      if (i === undefined || en.hp[i] <= 0) {
        this.eggs.splice(k, 1); // 被打破了
        continue;
      }
      e.t -= dt;
      if (e.t > 0) continue;
      // 孵化：蛋消失（不算擊殺），旁邊冒出一群快速殭屍
      en.hp[i] = 0;
      en.lastHitBy[i] = 255;
      const x = en.x[i];
      const z = en.z[i];
      for (let n = 0; n < M.eggRunners; n++) {
        const a = (n / M.eggRunners) * Math.PI * 2 + Math.random();
        const rx = x + Math.sin(a) * 0.8;
        const rz = z + Math.cos(a) * 0.8;
        if (chunks.isBlocked(rx, rz, CONFIG.enemy.radius)) continue;
        // 孵出來的殭屍打死不給經驗（避免拖著不打蛋來刷經驗）
        if (en.spawn(rx, rz, CHASE, hpMul, RUNNER, true)) en.noXp[en.count - 1] = 1;
      }
      fx.hatch(x, z);
      this.eggs.splice(k, 1);
    }
  }

  // ── 雙生屍 ──

  private partner(u: Unit): Unit | null {
    for (const o of this.units) if (o !== u && !o.dead) return o;
    return null;
  }

  private stepTwin(u: Unit, i: number, dt: number, p: Player, en: EnemySystem, flow: FlowField | undefined, fx: BossFx): void {
    const T = CONFIG.boss.twins;
    const dx = p.x - en.x[i];
    const dz = p.z - en.z[i];
    const d = Math.hypot(dx, dz) || 1;
    const pr = CONFIG.player.radius;
    const iron = u.kind === BOSS_IRON;
    u.cdA -= dt;
    u.cdB -= dt;
    u.cdC -= dt;
    switch (u.state) {
      case MOVE: {
        // 重砸：鐵棺本來就會，瘋狗悲憤後學會
        const smashCd = iron ? u.cdA : u.learned ? u.cdC : Infinity;
        // 跳躍：瘋狗本來就會，鐵棺悲憤後學會
        const leapCd = iron ? (u.learned ? u.cdC : Infinity) : u.cdA;
        if (smashCd <= 0 && d <= T.smashRange * 0.85) {
          u.state = WINDUP;
          u.move = 'smash';
          u.timer = u.dur = T.smashWindup;
          u.vx = u.vz = 0;
          this.face(u, en, i, Math.atan2(dx, dz));
          u.tele = this.tele.take('cone');
          u.tele.r = T.smashRange;
          u.tele.half = T.smashHalfAngle;
        } else if (leapCd <= 0 && d >= T.leapMinDist && d <= T.leapRange) {
          u.state = WINDUP;
          u.move = 'leap';
          u.timer = u.dur = T.leapWindup;
          u.vx = u.vz = 0;
          u.tx = p.x;
          u.tz = p.z;
          this.face(u, en, i, Math.atan2(dx, dz));
          u.tele = this.tele.take('circle');
          u.tele.x = u.tx;
          u.tele.z = u.tz;
          u.tele.r = T.leapRadius;
        } else if (!iron && u.cdB <= 0 && d <= T.orbitRadius + 2.5) {
          // 瘋狗：繞到一半突然衝過來咬
          u.state = ACT;
          u.move = 'dash';
          u.timer = T.dashTime;
          this.face(u, en, i, Math.atan2(dx, dz));
        } else if (iron) {
          // 鐵棺：站到「瘋狗 → 玩家」連線上擋子彈；瘋狗倒了就直接追人
          const dog = this.partner(u);
          const di = dog ? this.idx.get(dog.id) : undefined;
          const sp = this.speedOf(u, en);
          if (dog && di !== undefined) {
            const gx = en.x[di] + (p.x - en.x[di]) * T.guardFrac;
            const gz = en.z[di] + (p.z - en.z[di]) * T.guardFrac;
            if (Math.hypot(gx - en.x[i], gz - en.z[i]) > 2.5) this.seek(u, en, i, gx, gz, sp, flow);
            else this.seek(u, en, i, p.x, p.z, sp * 0.6, flow);
          } else {
            this.seek(u, en, i, p.x, p.z, sp, flow);
          }
        } else {
          // 瘋狗：繞著玩家跑
          const sp = this.speedOf(u, en);
          if (d > T.orbitRadius + 4) {
            this.seek(u, en, i, p.x, p.z, sp, flow);
          } else {
            const ang = Math.atan2(en.x[i] - p.x, en.z[i] - p.z) + 0.7 * u.orbit;
            this.seek(u, en, i, p.x + Math.sin(ang) * T.orbitRadius, p.z + Math.cos(ang) * T.orbitRadius, sp, flow);
            if (Math.random() < dt * 0.2) u.orbit = -u.orbit;
          }
        }
        break;
      }
      case WINDUP: {
        u.vx = u.vz = 0;
        u.timer -= dt;
        en.yaw[i] = u.a;
        if (u.tele) {
          if (u.move === 'smash') {
            u.tele.x = en.x[i];
            u.tele.z = en.z[i];
            u.tele.a = u.a;
          }
          u.tele.fill = 1 - u.timer / u.dur;
        }
        if (u.timer > 0) break;
        if (u.move === 'smash') {
          u.tele = this.tele.release(u.tele);
          // 扇形內：距離與角度都在範圍內
          const bx = en.x[i];
          const bz = en.z[i];
          const close = en.rad[i] + pr + 0.3;
          this.hitAll(this.dmg(u, T.smashDamage, en), (q) => {
            const qd = Math.hypot(q.x - bx, q.z - bz);
            const ang = Math.abs(angleDiff(Math.atan2(q.x - bx, q.z - bz), u.a));
            return qd <= T.smashRange + pr && (ang <= T.smashHalfAngle || qd < close);
          });
          fx.impact(en.x[i] + Math.sin(u.a) * T.smashRange * 0.55, en.z[i] + Math.cos(u.a) * T.smashRange * 0.55, 2.6, 0.5);
          if (iron) u.cdA = T.smashCd * u.cdMul;
          else u.cdC = T.smashCd * u.cdMul;
          u.state = RECOVER;
          u.timer = T.recover;
        } else {
          // 起跳：直線飛到預警圈中心
          u.state = ACT;
          u.sx = en.x[i];
          u.sz = en.z[i];
          u.timer = u.dur = T.leapTime;
          u.vx = (u.tx - u.sx) / T.leapTime;
          u.vz = (u.tz - u.sz) / T.leapTime;
        }
        break;
      }
      case ACT: {
        u.timer -= dt;
        if (u.move === 'dash') {
          const sp = T.dashSpeed * Math.min(1.3, u.speedMul);
          u.vx = Math.sin(u.a) * sp;
          u.vz = Math.cos(u.a) * sp;
          en.yaw[i] = u.a;
          if (u.timer <= 0 || d < en.rad[i] + pr + 0.2) {
            u.cdB = T.dashCd * u.cdMul;
            u.state = RECOVER;
            u.timer = 0.35;
            u.vx = u.vz = 0;
          }
          break;
        }
        // 跳躍中
        en.yaw[i] = u.a;
        if (u.tele) u.tele.fill = 1;
        if (u.timer > 0) break;
        u.vx = u.vz = 0;
        u.tele = this.tele.release(u.tele);
        this.hitAll(this.dmg(u, T.leapDamage, en), (q) => Math.hypot(q.x - u.tx, q.z - u.tz) < T.leapRadius + pr * 0.5);
        fx.impact(u.tx, u.tz, T.leapRadius, 0.45);
        if (iron) u.cdC = T.leapCd * u.cdMul;
        else u.cdA = T.leapCd * u.cdMul;
        u.state = RECOVER;
        u.timer = T.recover;
        break;
      }
      default: {
        u.vx = u.vz = 0;
        u.timer -= dt;
        if (u.timer <= 0) this.toMove(u);
      }
    }
  }

  /** 雙生屍之間的光束：兩隻都活著時存在，玩家碰到會一直扣血 */
  private stepBeam(dt: number, en: EnemySystem): void {
    this.beamOn = false;
    if (this.type !== 'twins' || this.units.length < 2 || this.units[0].dead || this.units[1].dead) return;
    const ia = this.idx.get(this.units[0].id);
    const ib = this.idx.get(this.units[1].id);
    if (ia === undefined || ib === undefined) return;
    this.beamOn = true;
    const T = CONFIG.boss.twins;
    const dmg = T.beamDamage * (CONFIG.boss.slotDamageMul[this.slot] ?? 1) * en.difficulty.bossDamageMul;
    for (const q of this.ps) {
      const d = segDist(q.x, q.z, en.x[ia], en.z[ia], en.x[ib], en.z[ib]);
      this.tickHazard(this.beamTicks, q, d < T.beamWidth + CONFIG.player.radius, dt, T.beamTick, dmg, 0.1);
    }
  }

  // ── 多人同步（房主 → 隊友：只有畫面，傷害都是房主算） ──

  private netAt = 0;
  private netBeam: number[] | null = null;
  private readonly netShots: NetShot[] = [];

  /** 房主：目前的預警圖形、酸液、蛋、光束 */
  netView(): unknown[] | null {
    if (!this.type) return null;
    const r2 = (v: number): number => Math.round(v * 100) / 100;
    const dec: number[] = [];
    this.tele.forEachActive((d) => {
      dec.push(SHAPES.indexOf(d.shape), d.color, r2(d.x), r2(d.z), r2(d.a), r2(d.r), r2(d.len), r2(d.w), r2(d.half), r2(d.fill), r2(d.opacity), d.pulse);
    });
    const sh: number[] = [];
    for (const s of this.shots) sh.push(r2(s.sx), r2(s.sz), r2(s.tx), r2(s.tz), r2(s.t));
    const eg: number[] = [];
    for (const e of this.eggs) eg.push(e.id, r2(e.t));
    const beam = this.beamOn && this.units.length >= 2 ? [this.units[0].id, this.units[1].id] : 0;
    return [dec, sh, eg, beam];
  }

  /** 隊友：照房主送來的畫面擺好（v = null：Boss 不在場上） */
  applyNet(v: unknown, en: EnemySystem): void {
    this.en = en;
    this.netAt = performance.now() / 1000;
    this.tele.releaseAll();
    for (const s of this.netShots) s.mesh.visible = false;
    this.netShots.length = 0;
    this.eggs.length = 0;
    this.netBeam = null;
    if (!Array.isArray(v) || v.length < 4) return;
    const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
    const dec = Array.isArray(v[0]) ? (v[0] as unknown[]) : [];
    for (let k = 0; k + 11 < dec.length; k += 12) {
      const shape = SHAPES[num(dec[k]) | 0];
      if (!shape) continue;
      const d = this.tele.take(shape, num(dec[k + 1]));
      d.x = num(dec[k + 2]);
      d.z = num(dec[k + 3]);
      d.a = num(dec[k + 4]);
      d.r = num(dec[k + 5]);
      d.len = num(dec[k + 6]);
      d.w = num(dec[k + 7]);
      d.half = num(dec[k + 8]);
      d.fill = num(dec[k + 9]);
      d.opacity = num(dec[k + 10]);
      d.pulse = num(dec[k + 11]);
    }
    const sh = Array.isArray(v[1]) ? (v[1] as unknown[]) : [];
    for (let k = 0; k + 4 < sh.length && this.netShots.length < 24; k += 5) {
      let mesh = this.blobPool.find((m) => !m.visible);
      if (!mesh) {
        mesh = new THREE.Mesh(this.blobGeo, this.blobMat);
        this.scene.add(mesh);
        this.blobPool.push(mesh);
      }
      mesh.visible = true;
      this.netShots.push({ sx: num(sh[k]), sz: num(sh[k + 1]), tx: num(sh[k + 2]), tz: num(sh[k + 3]), t: num(sh[k + 4]), mesh });
    }
    const eg = Array.isArray(v[2]) ? (v[2] as unknown[]) : [];
    for (let k = 0; k + 1 < eg.length && this.eggs.length < MAX_EGGS; k += 2) this.eggs.push({ id: num(eg[k]), t: num(eg[k + 1]) });
    if (Array.isArray(v[3]) && v[3].length === 2) this.netBeam = [num(v[3][0]), num(v[3][1])];
  }

  // ── 畫面 ──

  render(alpha: number, timeSec: number): void {
    const en = this.en;
    this.tele.render(timeSec);
    // 酸液飛行：拋物線
    const M = CONFIG.boss.mother;
    const since = this.netAt > 0 ? performance.now() / 1000 - this.netAt : 0;
    for (const s of this.shots) {
      const u = Math.min(1, s.t / M.acidFlight);
      s.mesh.position.set(s.sx + (s.tx - s.sx) * u, 1.2 + 5 * u * (1 - u), s.sz + (s.tz - s.sz) * u);
    }
    for (const s of this.netShots) {
      const u = Math.min(1, (s.t + since) / M.acidFlight);
      s.mesh.visible = u < 1;
      s.mesh.position.set(s.sx + (s.tx - s.sx) * u, 1.2 + 5 * u * (1 - u), s.sz + (s.tz - s.sz) * u);
    }
    if (!en) return;
    // 蛋：越接近孵化越綠、晃得越厲害
    let n = 0;
    const d = this.dummy;
    for (const e of this.eggs) {
      if (n >= MAX_EGGS) break;
      const i = en.indexOfId(e.id);
      if (i < 0 || en.kind[i] !== EGG) continue;
      en.getRenderPos(i, alpha, this.pos);
      const k = 1 - Math.max(0, e.t - since) / M.eggHatch;
      const wob = Math.sin(timeSec * (6 + k * 22)) * 0.06 * (0.3 + k * 1.7);
      d.position.set(this.pos.x, 0, this.pos.z);
      d.rotation.set(wob, 0, wob * 0.7);
      const s = CONFIG.enemy.kinds[EGG].scale * (1 + 0.06 * Math.sin(timeSec * 9) * k);
      d.scale.setScalar(s);
      d.updateMatrix();
      this.eggMesh.setMatrixAt(n, d.matrix);
      const hurt = en.hp[i] < en.maxHp[i] ? 0.15 : 0;
      this.tmpColor.copy(this.eggColA).lerp(this.eggColB, Math.min(1, k * 0.9 + hurt));
      this.eggMesh.setColorAt(n, this.tmpColor);
      n++;
    }
    this.eggMesh.count = n;
    if (n > 0) {
      this.eggMesh.instanceMatrix.needsUpdate = true;
      if (this.eggMesh.instanceColor) this.eggMesh.instanceColor.needsUpdate = true;
    }
    // 光束
    const beamIds = this.netBeam ?? (this.beamOn && this.units.length >= 2 ? [this.units[0].id, this.units[1].id] : null);
    if (beamIds) {
      const ia = en.indexOfId(beamIds[0]);
      const ib = en.indexOfId(beamIds[1]);
      if (ia >= 0 && ib >= 0) {
        en.getRenderPos(ia, alpha, this.pos);
        en.getRenderPos(ib, alpha, this.pos2);
        const dx = this.pos2.x - this.pos.x;
        const dz = this.pos2.z - this.pos.z;
        const len = Math.hypot(dx, dz);
        const w = CONFIG.boss.twins.beamWidth * 2 * (0.85 + 0.15 * Math.sin(timeSec * 30));
        this.beam.position.set((this.pos.x + this.pos2.x) / 2, 1.1, (this.pos.z + this.pos2.z) / 2);
        this.beam.rotation.set(0, Math.atan2(dx, dz), 0);
        this.beam.scale.set(w, w * 0.6, Math.max(0.01, len));
        this.beamMat.opacity = 0.6 + 0.25 * Math.sin(timeSec * 17);
        this.beam.visible = true;
      } else {
        this.beam.visible = false;
      }
    } else {
      this.beam.visible = false;
    }
  }
}

/** 兩個角度的差（-π~π） */
function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** 點到線段的距離 */
function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax;
  const vz = bz - az;
  const l2 = vx * vx + vz * vz;
  let t = l2 > 1e-6 ? ((px - ax) * vx + (pz - az) * vz) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
}

