import * as THREE from 'three';
import { CONFIG } from '../config';
import { dampAngle } from '../core/math';
import type { SpatialHash } from '../systems/SpatialHash';
import type { CameraRig } from '../world/CameraRig';
import type { ChunkManager } from '../world/ChunkManager';
import type { FlowField } from '../world/FlowField';
import type { Player } from './Player';
import {
  BEHEMOTH_THROW_BASE,
  BEHEMOTH_WALK_BASE,
  BEHEMOTH_WINDUP_BASE,
  BOSS_CLIP,
  ZOMBIE_CHASE_BASE,
  ZOMBIE_CLIP_FRAMES,
  ZOMBIE_WANDER_BASE,
  type ZombieLodAsset,
  type ZombieModelSet,
} from './ZombieModels';

/** lastHitBy 標記：毒圈縮到底時清掉的殭屍（不算擊殺、不給經驗、不掉寶，Game 直接移除） */
export const PURGED = 254;

/** horde 標記：修發電機叫出來的屍潮 */
export const HORDE_GEN = 2;
export const WANDER = 0;
export const CHASE = 1;

/** 殭屍種類（對應 CONFIG.enemy.kinds 的索引） */
export const NORMAL = 0;
export const RUNNER = 1;
export const TANK = 2;
export const BEHEMOTH = 3;
/** Boss（由 BossDirector／BossSystem 生成） */
export const BOSS_DOZER = 4;
export const BOSS_MOTHER = 5;
export const BOSS_IRON = 6;
export const BOSS_DOG = 7;
/** 屍母的蛋：不會動、不會咬人，沒打破就孵化 */
export const EGG = 8;

export function isBossKind(k: number): boolean {
  return k >= BOSS_DOZER && k <= BOSS_DOG;
}

/** Boss 的移動與倍率由 BossSystem 決定（i = 這一步的陣列位置） */
export interface BossControl {
  /** 想走的速度（世界單位／秒）；回傳 false = 照一般殭屍的方式追人 */
  move(i: number, out: { x: number; z: number }): boolean;
  /** 受到傷害的倍率（暈眩時加重） */
  takenMul(i: number): number;
  /** 接觸傷害倍率（出場順序、狂暴） */
  contactMul(i: number): number;
  /**
   * 動作（畫面用）：clip = BOSS_CLIP 的段，u = 單次動作的進度 0..1（循環段 u < 0 = 交給走路相位），
   * lift = 離地高度（跳躍）。回傳 false = 照走路／跑步
   */
  anim(i: number, out: BossAnim): boolean;
}

export interface BossAnim {
  clip: number;
  u: number;
  lift: number;
}

/** 巨石巨屍拋石狀態機 */
export const BH_CHASE = 0;
export const BH_WINDUP = 1;
export const BH_RECOVER = 2;

const WHITE = new THREE.Color(0xffffff);
/** Boss 換動作的交叉淡出秒數 */
const BOSS_FADE = 0.2;

/** 兩個角度的差（-π~π） */
function dampDiff(a: number, b: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** 殭屍外觀款式：由編號雜湊決定（多人模式每台裝置一致） */
function variantOf(id: number, n: number): number {
  return (Math.imul(id, 2654435761) >>> 0) % n;
}

/** 一個細節層級的繪製批次：本體（＋描邊，遠處版本沒有） */
interface LodBatch {
  body: THREE.InstancedMesh;
  outline: THREE.InstancedMesh | null;
  animAttr: THREE.InstancedBufferAttribute;
  animData: Float32Array;
  /** Boss 批次：上一段動作（交叉淡出） */
  blendAttr: THREE.InstancedBufferAttribute | null;
  blendData: Float32Array | null;
  count: number;
  outlined: number; // 前幾隻要畫描邊（近處批次用）
}

interface VariantBatch {
  near: LodBatch;
  far: LodBatch | null; // 沒有遠處模型時，遠近都用 near
}

function createLodBatch(scene: THREE.Scene, asset: ZombieLodAsset, max: number): LodBatch {
  const body = new THREE.InstancedMesh(asset.geometry, asset.bodyMaterial, max);
  body.count = 0;
  body.frustumCulled = false;
  scene.add(body);
  let outline: THREE.InstancedMesh | null = null;
  if (asset.outlineMaterial) {
    outline = new THREE.InstancedMesh(asset.geometry, asset.outlineMaterial, max);
    // 本體與描邊共用同一份 instanceMatrix 緩衝，每幀只需寫入與上傳一次
    outline.instanceMatrix = body.instanceMatrix;
    outline.count = 0;
    outline.frustumCulled = false;
    scene.add(outline);
  }
  return {
    body,
    outline,
    animAttr: asset.animAttr,
    animData: asset.animAttr.array as Float32Array,
    blendAttr: asset.blendAttr ?? null,
    blendData: asset.blendAttr ? (asset.blendAttr.array as Float32Array) : null,
    count: 0,
    outlined: 0,
  };
}

/**
 * 殭屍：SoA 陣列 + GPU 骨架動畫實例化渲染。
 * 每種款式兩個細節層級：離奶蛙近的用約 1500 三角形＋描邊，遠的用約 500 三角形、不畫描邊。
 * 活著的殭屍永遠在 0..count-1；刪除時把最後一隻搬到空位。
 * 編號只在「一個邏輯步之內」穩定：刪除統一在 Game 的死亡 / 清除階段做。
 */
export class EnemySystem {
  readonly max = CONFIG.enemy.max;
  count = 0;

  readonly x: Float32Array;
  readonly z: Float32Array;
  private readonly px: Float32Array;
  private readonly pz: Float32Array;
  private readonly vx: Float32Array; // 本步想走的速度
  private readonly vz: Float32Array;
  private readonly sx: Float32Array; // 本步的分離位移
  private readonly sz: Float32Array;
  readonly hp: Float32Array;
  readonly maxHp: Float32Array;
  readonly state: Uint8Array;
  /** 種類（NORMAL / RUNNER / TANK / BEHEMOTH） */
  readonly kind: Uint8Array;
  /**
   * 屍潮殭屍（非 0）：一直知道奶蛙在哪、永不放棄追擊，直到被打死；也不會被遠距回收或滿額清除。
   * 1 = 一般屍潮，HORDE_GEN = 修發電機時叫出來的
   */
  readonly horde: Uint8Array;
  /** 1 = 打死不給經驗（屍母的蛋孵出來的殭屍） */
  readonly noXp: Uint8Array;
  /** 碰撞半徑（坦克、巨石巨屍比較大） */
  readonly rad: Float32Array;
  readonly yaw: Float32Array;
  private readonly wanderX: Float32Array;
  private readonly wanderZ: Float32Array;
  private readonly wanderTimer: Float32Array;
  private readonly loseTimer: Float32Array;
  private readonly flash: Float32Array;
  private readonly phase: Float32Array; // 律動相位，讓每隻不同步
  private readonly variant: Uint8Array; // 外觀款式索引（0..variants-1）
  private readonly gaitPhase: Float32Array; // 0..1 骨架步態相位，隨移動距離推進避免滑步
  /** 每隻殭屍的唯一編號（陣列位置會因刪除而變動，這個不會）；給子彈穿透與巨石綁定用 */
  readonly id: Uint32Array;
  private nextId = 1;
  /** 電漿球的命中冷卻 */
  readonly orbCooldown: Float32Array;
  /** 變慢（冰奶、奶漬）：剩餘秒數與速度倍率（1 = 正常） */
  readonly slowT: Float32Array;
  readonly slowMul: Float32Array;
  /** 冰奶標記剩餘秒數（供【碎冰爆裂】判定） */
  readonly chillT: Float32Array;
  /** 奶漬潮濕標記剩餘秒數（供【導電奶海】判定） */
  readonly wetT: Float32Array;
  /** 麻痺定身剩餘秒數（供【導電奶海】覺醒定身） */
  readonly stunT: Float32Array;
  /** 碰到奶蛙時「帶刺奶皮／衝撞」的冷卻 */
  private readonly touchCd: Float32Array;
  /** 最近一次被哪一發射擊（子彈 volley 編號）打中；同一發重複命中時傷害打折 */
  readonly lastVolley: Uint32Array;
  /** 這一發已經打中這隻幾顆 */
  readonly volleyHits: Uint8Array;
  /** Boss 狂暴／悲憤：身體發紅光（由 BossSystem 設定） */
  readonly glow: Uint8Array;
  /** 巨石巨屍拋石狀態機（僅 kind === BEHEMOTH 使用） */
  readonly bState: Uint8Array;
  readonly bTimer: Float32Array;
  private readonly bCd: Float32Array;
  readonly bTargetX: Float32Array;
  readonly bTargetZ: Float32Array;
  private readonly bFlightT: Float32Array;

  /** 巨石巨屍拋石事件通知（供 BoulderHazardSystem 與 Audio 接線） */
  onBehemothWindup:
    | ((enemyId: number, x: number, z: number, tx: number, tz: number, windupTime: number, flightTime: number) => void)
    | null = null;
  onBehemothRelease:
    | ((enemyId: number, sx: number, sy: number, sz: number, tx: number, tz: number, flightTime: number) => void)
    | null = null;
  onBehemothCancel: ((enemyId: number) => void) | null = null;

  /**
   * 現在是誰在出手（玩家編號 0~3）：Game 跑每個玩家的武器前設定，hit() 記到 lastHitBy，
   * 殭屍死掉時擊殺與經驗算給最後打中的人。
   */
  attacker = 0;
  /** 最後打中這隻的玩家編號 */
  readonly lastHitBy: Uint8Array;
  /**
   * 多人模式的隊友端：殭屍由房主模擬，這邊只是照房主送來的狀態畫出來。
   * 自己的武器打中時不在本地扣血，改成透過 netSink 回報給房主。
   */
  netSink: {
    hit(id: number, damage: number, dirX: number, dirZ: number, knockback: number): void;
    slow(id: number, mul: number, time: number, ice: boolean, puddle: boolean): void;
    stun(id: number, time: number): void;
  } | null = null;
  /** 難度模式執行期倍率（由 Game 依所選難度設定） */
  readonly difficulty = {
    speedMul: 1,
    damageMul: 1,
    /** Boss 的傷害倍率（跟一般殭屍分開，困難的殭屍變痛時 Boss 不跟著變痛） */
    bossDamageMul: 1,
    behemothThrowCd: CONFIG.behemoth.throwCooldown as number,
  };
  /** Boss 的移動與倍率（單人模式 Boss 戰時由 BossSystem 接上） */
  bossCtl: BossControl | null = null;
  private readonly bossVel = { x: 0, z: 0 };

  /** 這一步是否略過互推與建築碰撞（遠處殭屍輪流算，見 CONFIG.enemy.farSimDist） */
  private readonly skipStep: Uint8Array;
  /** 邏輯步計數，給遠處殭屍錯開輪到的步 */
  private simStep = 0;

  private readonly neighbors = new Int32Array(128);
  private readonly flowDir = { x: 0, z: 0 };
  private readonly alertQueue: number[] = [];

  private readonly variantBatches: VariantBatch[] | null = null;
  private readonly behemothBatch: LodBatch | null = null;
  /** Boss 專屬模型批次（kind - BOSS_DOZER 索引；沒有模型的是 null） */
  private readonly bossBatches: (LodBatch | null)[] = [];
  private readonly bossAnim: BossAnim = { clip: 0, u: 0, lift: 0 };
  /** Boss 畫面狀態（依編號）：換動作時的交叉淡出、平滑轉身 */
  private readonly bossLook = new Map<number, { clip: number; u: number; prevClip: number; prevU: number; fade: number; yaw: number }>();
  /** 這一幀已經畫進 Boss 專屬批次的（第 1 輪跳過） */
  private readonly bossDrawn = new Uint8Array(CONFIG.enemy.max);
  private readonly boxMesh: THREE.InstancedMesh | null = null;
  /** 除錯統計：這一幀各層級畫了幾隻（有描邊 / 近處無描邊 / 遠處） */
  readonly lodStats = { outlined: 0, near: 0, far: 0 };
  private readonly baseColor: THREE.Color;
  private readonly dummy = new THREE.Object3D();
  private readonly colPos = { x: 0, z: 0 };
  private animTime = 0;

  constructor(scene: THREE.Scene, models: ZombieModelSet | null = null) {
    const n = this.max;
    this.x = new Float32Array(n);
    this.z = new Float32Array(n);
    this.px = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vz = new Float32Array(n);
    this.sx = new Float32Array(n);
    this.sz = new Float32Array(n);
    this.hp = new Float32Array(n);
    this.maxHp = new Float32Array(n);
    this.state = new Uint8Array(n);
    this.kind = new Uint8Array(n);
    this.horde = new Uint8Array(n);
    this.noXp = new Uint8Array(n);
    this.rad = new Float32Array(n);
    this.yaw = new Float32Array(n);
    this.wanderX = new Float32Array(n);
    this.wanderZ = new Float32Array(n);
    this.wanderTimer = new Float32Array(n);
    this.loseTimer = new Float32Array(n);
    this.flash = new Float32Array(n);
    this.phase = new Float32Array(n);
    this.variant = new Uint8Array(n);
    this.gaitPhase = new Float32Array(n);
    this.id = new Uint32Array(n);
    this.orbCooldown = new Float32Array(n);
    this.slowT = new Float32Array(n);
    this.slowMul = new Float32Array(n);
    this.chillT = new Float32Array(n);
    this.wetT = new Float32Array(n);
    this.stunT = new Float32Array(n);
    this.touchCd = new Float32Array(n);
    this.lastVolley = new Uint32Array(n);
    this.volleyHits = new Uint8Array(n);
    this.glow = new Uint8Array(n);
    this.bState = new Uint8Array(n);
    this.bTimer = new Float32Array(n);
    this.bCd = new Float32Array(n);
    this.bTargetX = new Float32Array(n);
    this.bTargetZ = new Float32Array(n);
    this.bFlightT = new Float32Array(n);
    this.skipStep = new Uint8Array(n);
    this.lastHitBy = new Uint8Array(n);

    const e = CONFIG.enemy;
    this.baseColor = new THREE.Color(e.color);

    if (models && models.variants.length > 0) {
      this.variantBatches = models.variants.map((v) => ({
        near: createLodBatch(scene, v.near, n),
        far: v.far ? createLodBatch(scene, v.far, n) : null,
      }));
      if (models.behemoth) {
        const cap = CONFIG.behemoth.hardMax;
        this.behemothBatch = createLodBatch(scene, models.behemoth, cap);
      }
      for (const a of models.bosses) {
        this.bossBatches.push(a ? createLodBatch(scene, a, CONFIG.boss.models.maxPerKind) : null);
      }
    } else {
      const geo = new THREE.BoxGeometry(e.size, e.size, e.size);
      geo.translate(0, e.size / 2, 0); // 原點在腳底，律動以腳為支點
      const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0xffffff }), n);
      for (let i = 0; i < n; i++) mesh.setColorAt(i, this.baseColor);
      mesh.count = 0;
      mesh.frustumCulled = false;
      scene.add(mesh);
      this.boxMesh = mesh;
    }
  }

  reset(): void {
    this.count = 0;
    if (this.variantBatches) {
      for (const v of this.variantBatches) {
        for (const b of [v.near, v.far]) {
          if (!b) continue;
          b.count = b.outlined = b.body.count = 0;
          if (b.outline) b.outline.count = 0;
        }
      }
    }
    if (this.behemothBatch) {
      this.behemothBatch.count = this.behemothBatch.outlined = this.behemothBatch.body.count = 0;
      if (this.behemothBatch.outline) this.behemothBatch.outline.count = 0;
    }
    this.bossLook.clear();
    for (const b of this.bossBatches) {
      if (!b) continue;
      b.count = b.outlined = b.body.count = 0;
      if (b.outline) b.outline.count = 0;
    }
    if (this.boxMesh) this.boxMesh.count = 0;
  }

  countByState(s: number): number {
    let c = 0;
    for (let i = 0; i < this.count; i++) if (this.state[i] === s) c++;
    return c;
  }

  countByKind(k: number): number {
    let c = 0;
    for (let i = 0; i < this.count; i++) if (this.kind[i] === k) c++;
    return c;
  }

  /** 取得第 i 隻殭屍在本幀插值後的世界座標（供頭頂血條與手中巨石對位） */
  /** 網路同步用：第 i 隻的狀態旗標（bit0 追擊、1 變慢、2 閃白、3 屍潮、4 冰奶、5 潮濕、6 麻痺、7 Boss 發紅光） */
  netFlags(i: number): number {
    return (
      (this.state[i] === CHASE ? 1 : 0) |
      (this.slowT[i] > 0 ? 2 : 0) |
      (this.flash[i] > 0 ? 4 : 0) |
      (this.horde[i] ? 8 : 0) |
      (this.chillT[i] > 0 ? 16 : 0) |
      (this.wetT[i] > 0 ? 32 : 0) |
      (this.stunT[i] > 0 ? 64 : 0) |
      (this.glow[i] ? 128 : 0)
    );
  }

  /** 網路同步用：巨石巨屍動作（高 2 位 = 拋石狀態、低 6 位 = 動作進度 0~63） */
  netAnim(i: number): number {
    if (this.kind[i] !== BEHEMOTH) return 0;
    const bh = CONFIG.behemoth;
    const s = this.bState[i];
    const dur = s === BH_WINDUP ? bh.windupTime : s === BH_RECOVER ? bh.recoverTime : 1;
    const u = s === BH_CHASE ? 0 : Math.max(0, Math.min(1, 1 - this.bTimer[i] / dur));
    return (s << 6) | Math.round(u * 63);
  }

  private readonly netOld = new Map<number, number>();
  private netScratch: Float32Array[] | null = null;
  private netScratchU: Uint32Array | null = null;
  private netScratchB: Uint8Array | null = null;

  /**
   * 隊友端：套用房主送來的殭屍狀態。位置先記成「目標」，netTick 每步平滑追過去。
   * 本地才有的狀態（電漿球冷卻、散射命中次數、腳步相位）依編號保留。
   */
  applyNet(
    n: number,
    ids: Uint32Array,
    xs: Float32Array,
    zs: Float32Array,
    yaws: Float32Array,
    kinds: Uint8Array,
    flags: Uint8Array,
    hps: Uint8Array,
    anims: Uint8Array,
  ): void {
    const m = this.max;
    if (!this.netScratch) {
      this.netTx = new Float32Array(m);
      this.netTz = new Float32Array(m);
      this.netScratch = Array.from({ length: 9 }, () => new Float32Array(m));
      this.netScratchU = new Uint32Array(m);
      this.netScratchB = new Uint8Array(m);
    }
    const [rx, rz, fl, gp, oc, tc, yw, cx, cz] = this.netScratch;
    const lv = this.netScratchU!;
    const vh = this.netScratchB!;
    const old = this.netOld;
    old.clear();
    for (let i = 0; i < this.count; i++) {
      old.set(this.id[i], i);
      rx[i] = this.px[i];
      rz[i] = this.pz[i];
      cx[i] = this.x[i];
      cz[i] = this.z[i];
      fl[i] = this.flash[i];
      gp[i] = this.gaitPhase[i];
      oc[i] = this.orbCooldown[i];
      tc[i] = this.touchCd[i];
      yw[i] = this.yaw[i];
      lv[i] = this.lastVolley[i];
      vh[i] = this.volleyHits[i];
    }
    const e = CONFIG.enemy;
    const bh = CONFIG.behemoth;
    const tx = this.netTx!;
    const tz = this.netTz!;
    n = Math.min(n, m);
    for (let j = 0; j < n; j++) {
      const id = ids[j];
      const oi = old.get(id);
      const kind = kinds[j];
      const f = flags[j];
      this.id[j] = id;
      this.kind[j] = kind;
      this.rad[j] = e.radius * e.kinds[kind].scale;
      tx[j] = xs[j];
      tz[j] = zs[j];
      // 跳太遠（剛出現、被擊退很遠）就直接過去
      if (oi !== undefined && Math.abs(cx[oi] - xs[j]) < 6 && Math.abs(cz[oi] - zs[j]) < 6) {
        this.x[j] = cx[oi];
        this.z[j] = cz[oi];
        this.px[j] = rx[oi];
        this.pz[j] = rz[oi];
      } else {
        this.x[j] = this.px[j] = xs[j];
        this.z[j] = this.pz[j] = zs[j];
      }
      if (oi !== undefined) {
        this.flash[j] = Math.max(fl[oi], f & 4 ? e.flashTime : 0);
        this.gaitPhase[j] = gp[oi];
        this.orbCooldown[j] = oc[oi];
        this.touchCd[j] = tc[oi];
        this.lastVolley[j] = lv[oi];
        this.volleyHits[j] = vh[oi];
      } else {
        this.flash[j] = f & 4 ? e.flashTime : 0;
        this.gaitPhase[j] = (id % 97) / 97;
        this.orbCooldown[j] = this.touchCd[j] = 0;
        this.lastVolley[j] = 0;
        this.volleyHits[j] = 0;
      }
      // 朝向：快照給的是量化後的角度，接近時保留原本的（避免 1/256 圈的跳動）
      const prevYaw = oi !== undefined ? yw[oi] : yaws[j];
      this.yaw[j] = Math.abs(dampDiff(prevYaw, yaws[j])) < 0.03 ? prevYaw : yaws[j];
      this.state[j] = f & 1 ? CHASE : WANDER;
      this.slowT[j] = f & 2 ? 1 : 0;
      this.slowMul[j] = 1;
      this.horde[j] = f & 8 ? 1 : 0;
      this.chillT[j] = f & 16 ? 1 : 0;
      this.wetT[j] = f & 32 ? 1 : 0;
      this.stunT[j] = f & 64 ? 1 : 0;
      this.glow[j] = f & 128 ? 1 : 0;
      this.maxHp[j] = 255;
      this.hp[j] = hps[j];
      this.variant[j] = this.variantBatches ? variantOf(id, this.variantBatches.length) : 0;
      const a = anims[j];
      const bs = a >> 6;
      const u = (a & 63) / 63;
      this.bState[j] = bs;
      this.bTimer[j] = bs === BH_WINDUP ? (1 - u) * bh.windupTime : bs === BH_RECOVER ? (1 - u) * bh.recoverTime : 0;
    }
    this.count = n;
  }

  private netTx: Float32Array | null = null;
  private netTz: Float32Array | null = null;

  /** 隊友端每個邏輯步：往房主給的位置平滑靠近，並倒數本地的閃白／冷卻計時 */
  netTick(dt: number): void {
    const tx = this.netTx;
    const tz = this.netTz;
    if (!tx || !tz) return;
    const k = Math.min(1, dt * 12);
    const inv = 1 / dt;
    for (let i = 0; i < this.count; i++) {
      this.px[i] = this.x[i];
      this.pz[i] = this.z[i];
      this.x[i] += (tx[i] - this.x[i]) * k;
      this.z[i] += (tz[i] - this.z[i]) * k;
      this.vx[i] = (this.x[i] - this.px[i]) * inv;
      this.vz[i] = (this.z[i] - this.pz[i]) * inv;
      if (this.flash[i] > 0) this.flash[i] -= dt;
      if (this.orbCooldown[i] > 0) this.orbCooldown[i] -= dt;
      if (this.touchCd[i] > 0) this.touchCd[i] -= dt;
    }
  }

  /** 隊友端用編號找殭屍目前在陣列裡的位置（找不到回傳 -1） */
  indexOfId(id: number): number {
    for (let i = 0; i < this.count; i++) if (this.id[i] === id) return i;
    return -1;
  }

  getRenderPos(i: number, alpha: number, out: { x: number; z: number }): void {
    out.x = this.px[i] + (this.x[i] - this.px[i]) * alpha;
    out.z = this.pz[i] + (this.z[i] - this.pz[i]) * alpha;
  }

  /** 最大的碰撞半徑（給子彈 / 電漿球 / 震波查詢範圍用） */
  static get maxRadius(): number {
    const e = CONFIG.enemy;
    let s = 1;
    for (const k of e.kinds) s = Math.max(s, k.scale);
    return e.radius * s;
  }

  spawn(x: number, z: number, state: number, hpMul: number, kind: number = NORMAL, horde: boolean | number = false): boolean {
    if (this.count >= this.max) return false;
    // 巨石巨屍硬性上限（任何來源都一樣），超過就不生，避免畫不出來的隱形巨石巨屍
    if (kind === BEHEMOTH && this.countByKind(BEHEMOTH) >= CONFIG.behemoth.hardMax) return false;
    const i = this.count++;
    const kd = CONFIG.enemy.kinds[kind];
    this.x[i] = this.px[i] = x;
    this.z[i] = this.pz[i] = z;
    this.vx[i] = this.vz[i] = 0;
    // 取整數（無條件捨去）：避免 10.2 血這種「差一點點就要多打一發」的情況
    const maxHp = Math.max(1, Math.floor(CONFIG.enemy.hp * hpMul * kd.hpMul));
    this.hp[i] = maxHp;
    this.maxHp[i] = maxHp;
    this.state[i] = state;
    this.kind[i] = kind;
    this.horde[i] = horde === true ? 1 : horde ? horde : 0;
    this.noXp[i] = 0;
    this.rad[i] = CONFIG.enemy.radius * kd.scale;
    this.yaw[i] = Math.random() * Math.PI * 2;
    this.wanderTimer[i] = 0;
    this.loseTimer[i] = 0;
    this.flash[i] = 0;
    this.phase[i] = Math.random() * Math.PI * 2;
    this.id[i] = this.nextId++;
    // 外觀款式由編號決定：多人模式每台裝置看到的同一隻殭屍長得一樣
    this.variant[i] = this.variantBatches ? variantOf(this.id[i], this.variantBatches.length) : 0;
    this.gaitPhase[i] = Math.random();
    this.lastHitBy[i] = this.attacker;
    this.orbCooldown[i] = 0;
    this.slowT[i] = 0;
    this.slowMul[i] = 1;
    this.chillT[i] = 0;
    this.wetT[i] = 0;
    this.stunT[i] = 0;
    this.touchCd[i] = 0;
    this.lastVolley[i] = 0;
    this.volleyHits[i] = 0;
    this.glow[i] = 0;
    this.bState[i] = BH_CHASE;
    this.bTimer[i] = 0;
    this.bCd[i] = kind === BEHEMOTH ? CONFIG.behemoth.firstThrowDelay : 0;
    this.bTargetX[i] = x;
    this.bTargetZ[i] = z;
    this.bFlightT[i] = CONFIG.behemoth.flightTime;
    return true;
  }

  remove(i: number): void {
    if (this.kind[i] === BEHEMOTH && this.bState[i] === BH_WINDUP) {
      this.onBehemothCancel?.(this.id[i]);
    }
    const l = --this.count;
    if (i === l) return;
    this.x[i] = this.x[l];
    this.z[i] = this.z[l];
    this.px[i] = this.px[l];
    this.pz[i] = this.pz[l];
    this.vx[i] = this.vx[l];
    this.vz[i] = this.vz[l];
    this.hp[i] = this.hp[l];
    this.maxHp[i] = this.maxHp[l];
    this.state[i] = this.state[l];
    this.kind[i] = this.kind[l];
    this.horde[i] = this.horde[l];
    this.noXp[i] = this.noXp[l];
    this.rad[i] = this.rad[l];
    this.yaw[i] = this.yaw[l];
    this.wanderX[i] = this.wanderX[l];
    this.wanderZ[i] = this.wanderZ[l];
    this.wanderTimer[i] = this.wanderTimer[l];
    this.loseTimer[i] = this.loseTimer[l];
    this.flash[i] = this.flash[l];
    this.phase[i] = this.phase[l];
    this.variant[i] = this.variant[l];
    this.gaitPhase[i] = this.gaitPhase[l];
    this.id[i] = this.id[l];
    this.orbCooldown[i] = this.orbCooldown[l];
    this.slowT[i] = this.slowT[l];
    this.slowMul[i] = this.slowMul[l];
    this.chillT[i] = this.chillT[l];
    this.wetT[i] = this.wetT[l];
    this.stunT[i] = this.stunT[l];
    this.touchCd[i] = this.touchCd[l];
    this.lastVolley[i] = this.lastVolley[l];
    this.volleyHits[i] = this.volleyHits[l];
    this.glow[i] = this.glow[l];
    this.bState[i] = this.bState[l];
    this.bTimer[i] = this.bTimer[l];
    this.bCd[i] = this.bCd[l];
    this.bTargetX[i] = this.bTargetX[l];
    this.bTargetZ[i] = this.bTargetZ[l];
    this.bFlightT[i] = this.bFlightT[l];
    this.lastHitBy[i] = this.lastHitBy[l];
  }

  /** 讓殭屍變慢：mul = 速度倍率（0.6 = 慢 40%），持續 time 秒；同時有好幾種時取最慢、最久的 */
  applySlow(i: number, mul: number, time: number, source?: 'ice' | 'puddle'): void {
    if (this.netSink) {
      this.netSink.slow(this.id[i], mul, time, source === 'ice', source === 'puddle');
      return;
    }
    if (this.slowT[i] <= 0 || mul < this.slowMul[i]) this.slowMul[i] = mul;
    if (time > this.slowT[i]) this.slowT[i] = time;
    if (source === 'ice' && time > this.chillT[i]) this.chillT[i] = time;
    // 潮濕狀態多保留 0.6s 寬限，讓剛離開奶漬的殭屍依然能觸發導電奶海
    if (source === 'puddle') {
      const wetHold = Math.max(time, 0.6);
      if (wetHold > this.wetT[i]) this.wetT[i] = wetHold;
    }
  }

  /** 麻痺定身（導電奶海覺醒用；頭目級時間減半避免被無限控死） */
  applyStun(i: number, time: number): void {
    if (this.netSink) {
      this.netSink.stun(this.id[i], time);
      return;
    }
    const k = this.kind[i];
    const t = isBossKind(k) ? time * CONFIG.boss.stunMul : k === BEHEMOTH ? time * 0.45 : k === TANK ? time * 0.7 : time;
    if (t > this.stunT[i]) this.stunT[i] = t;
  }

  /** 受擊：扣血、閃白、擊退，並立刻進入追擊 */
  hit(i: number, damage: number, dirX: number, dirZ: number, knockback: number = CONFIG.enemy.knockback): void {
    const e = CONFIG.enemy;
    if (this.netSink) {
      // 隊友端：本地只閃白，扣血與擊退交給房主
      this.flash[i] = e.flashTime;
      this.netSink.hit(this.id[i], damage, dirX, dirZ, knockback);
      return;
    }
    this.lastHitBy[i] = this.attacker;
    const boss = isBossKind(this.kind[i]);
    if (this.bossCtl && boss) damage *= this.bossCtl.takenMul(i);
    this.hp[i] -= damage;
    // Boss 一直被打中時不要整隻一直是白的（看不出染色與狂暴紅光）：最多每 0.35 秒閃一下
    if (!boss || this.flash[i] <= -0.25) this.flash[i] = e.flashTime;
    const kb = knockback * e.kinds[this.kind[i]].knockbackMul;
    this.x[i] += dirX * kb;
    this.z[i] += dirZ * kb;
    if (this.state[i] !== CHASE) this.becomeChase(i);
  }

  /**
   * 一個邏輯步：狀態切換 → 想走的速度 → 分離力 → 套用位移 → 推開奶蛙 / 接觸傷害。
   * hash 必須是這一步開頭用目前位置建好的。
   */
  update(dt: number, players: readonly Player[], hash: SpatialHash, chunks?: ChunkManager, flow?: FlowField): void {
    const fdir = this.flowDir;
    // 沒有能追的玩家時（全員倒地／選卡中）拿第一個當參考點，但不會發現、也不會追到
    const fallback = players[0];
    const e = CONFIG.enemy;
    const n = this.count;
    const detect2 = e.detectRadius * e.detectRadius;
    const giveUp2 = e.giveUpRadius * e.giveUpRadius;
    const r2 = e.radius * 2;
    const r2sq = r2 * r2;
    this.alertQueue.length = 0;
    // 遠處（畫面外）的殭屍每 farSimInterval 步才算一次互推與建築碰撞，依編號錯開，每步只有約 1/N 的遠處殭屍要算
    const farSim2 = e.farSimDist * e.farSimDist;
    const farN = Math.max(1, Math.floor(e.farSimInterval));
    const step = this.simStep++;

    // ── 1. 狀態、想走的速度、分離力（全部用移動前的位置算） ──
    for (let i = 0; i < n; i++) {
      // 追最近、可以追的玩家
      let p = fallback;
      let d2 = Infinity;
      for (let k = 0; k < players.length; k++) {
        const c = players[k];
        if (!c.targetable) continue;
        const cx = c.x - this.x[i];
        const cz = c.z - this.z[i];
        const cd = cx * cx + cz * cz;
        if (cd < d2) {
          d2 = cd;
          p = c;
        }
      }
      const noTarget = d2 === Infinity;
      const dx = p.x - this.x[i];
      const dz = p.z - this.z[i];
      if (noTarget) d2 = dx * dx + dz * dz + 1e9;

      if (this.state[i] === WANDER) {
        if (d2 < detect2) this.becomeChase(i);
      } else if (this.horde[i]) {
        // 屍潮殭屍不看距離，永遠追到死
      } else if (d2 > giveUp2) {
        this.loseTimer[i] += dt;
        if (this.loseTimer[i] > e.giveUpTime) {
          this.state[i] = WANDER;
          this.wanderTimer[i] = 0;
        }
      } else {
        this.loseTimer[i] = 0;
      }

      let speed = e.speed * e.kinds[this.kind[i]].speedMul * this.difficulty.speedMul;
      if (this.slowT[i] > 0) {
        speed *= this.slowMul[i];
        this.slowT[i] -= dt;
        if (this.slowT[i] <= 0) this.slowMul[i] = 1;
      }
      if (this.chillT[i] > 0) this.chillT[i] = Math.max(0, this.chillT[i] - dt);
      if (this.wetT[i] > 0) this.wetT[i] = Math.max(0, this.wetT[i] - dt);
      if (this.stunT[i] > 0) {
        speed = 0;
        this.stunT[i] = Math.max(0, this.stunT[i] - dt);
      }
      if (this.state[i] === CHASE && noTarget) {
        // 沒有人可以追：原地徘徊
        this.vx[i] = 0;
        this.vz[i] = 0;
      } else if (this.state[i] === CHASE) {
        if (this.bossCtl && isBossKind(this.kind[i]) && this.bossCtl.move(i, this.bossVel)) {
          // Boss：速度由 BossSystem 決定，這裡只套用變慢與定身
          const m = this.stunT[i] > 0 ? 0 : this.slowT[i] > 0 ? this.slowMul[i] : 1;
          this.vx[i] = this.bossVel.x * m;
          this.vz[i] = this.bossVel.z * m;
        } else if (this.kind[i] === BEHEMOTH) {
          const bh = CONFIG.behemoth;
          const bs = this.bState[i];
          if (bs === BH_WINDUP) {
            this.vx[i] = 0;
            this.vz[i] = 0;
            this.bTimer[i] -= dt;
            if (this.bTimer[i] <= 0) {
              const scale = e.kinds[BEHEMOTH].scale;
              const fy = e.modelHeight * scale * 0.92;
              const fwd = 0.45 * scale;
              const sx = this.x[i] + Math.sin(this.yaw[i]) * fwd;
              const sz = this.z[i] + Math.cos(this.yaw[i]) * fwd;
              this.onBehemothRelease?.(
                this.id[i],
                sx,
                fy,
                sz,
                this.bTargetX[i],
                this.bTargetZ[i],
                this.bFlightT[i],
              );
              this.bState[i] = BH_RECOVER;
              this.bTimer[i] = bh.recoverTime;
              this.bCd[i] = this.difficulty.behemothThrowCd;
            }
          } else if (bs === BH_RECOVER) {
            this.vx[i] = 0;
            this.vz[i] = 0;
            this.bTimer[i] -= dt;
            if (this.bTimer[i] <= 0) {
              this.bState[i] = BH_CHASE;
              this.bTimer[i] = 0;
            }
          } else {
            // 重步逼近：冷卻到且在有效射程內就停下來掘地蓄力拋石；
            // 冷卻中若已在偏好距離內，就停步（太近則後退）等下一次拋石，不主動貼身近戰
            if (this.bCd[i] > 0) this.bCd[i] -= dt;
            const d = Math.sqrt(d2) || 1;
            const holding = this.bCd[i] > 0 && d < bh.preferDist;
            if (this.bCd[i] <= 0 && d >= bh.throwMinDist && d <= bh.throwMaxDist) {
              const pSpeed = p.moving ? (p.running ? p.stats.runSpeed : p.stats.walkSpeed) * p.hazardSlowMul : 0;
              const lead = pSpeed * bh.leadFactor;
              const tx = p.x + p.moveX * lead;
              const tz = p.z + p.moveZ * lead;
              const frac = Math.max(0, Math.min(1, (d - bh.throwMinDist) / Math.max(1, bh.throwMaxDist - bh.throwMinDist)));
              const ft = bh.flightTime * (0.82 + 0.36 * frac);
              this.bState[i] = BH_WINDUP;
              this.bTimer[i] = bh.windupTime;
              this.bTargetX[i] = tx;
              this.bTargetZ[i] = tz;
              this.bFlightT[i] = ft;
              this.vx[i] = 0;
              this.vz[i] = 0;
              this.onBehemothWindup?.(this.id[i], this.x[i], this.z[i], tx, tz, bh.windupTime, ft);
            } else if (holding) {
              const back = d < bh.retreatDist ? speed * bh.retreatSpeedMul : 0;
              this.vx[i] = (-dx / d) * back;
              this.vz[i] = (-dz / d) * back;
            } else if (flow && flow.sample(this.x[i], this.z[i], fdir, p.x, p.z)) {
              this.vx[i] = fdir.x * speed;
              this.vz[i] = fdir.z * speed;
            } else {
              this.vx[i] = (dx / d) * speed;
              this.vz[i] = (dz / d) * speed;
            }
          }
        } else if (flow && flow.sample(this.x[i], this.z[i], fdir, p.x, p.z)) {
          // 中間有建築：沿流場繞路（沒擋住時 sample 回傳 false，照舊直線追）
          this.vx[i] = fdir.x * speed;
          this.vz[i] = fdir.z * speed;
        } else {
          const d = Math.sqrt(d2) || 1;
          this.vx[i] = (dx / d) * speed;
          this.vz[i] = (dz / d) * speed;
        }
      } else {
        this.wanderTimer[i] -= dt;
        if (this.wanderTimer[i] <= 0) {
          this.wanderTimer[i] = e.wanderChangeMin + Math.random() * (e.wanderChangeMax - e.wanderChangeMin);
          if (Math.random() < e.wanderIdleChance) {
            this.wanderX[i] = 0;
            this.wanderZ[i] = 0;
          } else {
            const a = Math.random() * Math.PI * 2;
            this.wanderX[i] = Math.sin(a);
            this.wanderZ[i] = Math.cos(a);
          }
        }
        const s = speed * e.wanderSpeedMul;
        this.vx[i] = this.wanderX[i] * s;
        this.vz[i] = this.wanderZ[i] * s;
      }

      // 遠處殭屍沒輪到的步：照常移動，但略過互推與建築碰撞
      const lazy = farN > 1 && d2 > farSim2 && (this.id[i] + step) % farN !== 0;
      this.skipStep[i] = lazy ? 1 : 0;
      // 蛋：不會被推動（別的殭屍會被蛋推開）
      if (lazy || this.kind[i] === EGG) {
        this.sx[i] = 0;
        this.sz[i] = 0;
        continue;
      }
      // 輪到的遠處殭屍一次補上 N 步份量的互推
      const sepMul = d2 > farSim2 ? farN : 1;

      // 分離：重疊越多推越大力；每隻最多看 maxNeighbors 個鄰居。
      // 另外，前方有同伴擋住時，去掉「往同伴身上擠」的速度分量，改成沿著同伴滑過去；
      // 否則幾百隻一起往內推，單靠互推擋不住，會擠成一團。
      let sx = 0;
      let sz = 0;
      let vx = this.vx[i];
      let vz = this.vz[i];
      // Boss 不會被一般殭屍擋住去路（衝撞、跳躍要衝得出去）
      const boss = isBossKind(this.kind[i]);
      const k = hash.query(this.x[i], this.z[i], r2, this.neighbors);
      let used = 0;
      for (let m = 0; m < k && used < e.maxNeighbors; m++) {
        const j = this.neighbors[m];
        if (j === i) continue;
        const ox = this.x[i] - this.x[j];
        const oz = this.z[i] - this.z[j];
        const od2 = ox * ox + oz * oz;
        if (od2 >= r2sq) continue;
        used++;
        if (od2 < 1e-6) {
          // 完全重疊：隨便挑個方向推開
          sx += (i < j ? 1 : -1) * r2 * 0.5;
          continue;
        }
        const od = Math.sqrt(od2);
        const nx = ox / od; // 從同伴指向自己
        const nz = oz / od;
        const overlap = r2 - od;
        sx += nx * overlap;
        sz += nz * overlap;
        const into = -(vx * nx + vz * nz); // 速度朝同伴的分量
        if (into > 0 && !boss) {
          vx += nx * into;
          vz += nz * into;
        }
      }
      this.vx[i] = vx;
      this.vz[i] = vz;
      sx *= e.separation * 0.5 * sepMul; // 兩邊各負責一半
      sz *= e.separation * 0.5 * sepMul;
      const sl2 = sx * sx + sz * sz;
      const cap = e.maxSeparationStep * sepMul;
      if (sl2 > cap * cap) {
        const k2 = cap / Math.sqrt(sl2);
        sx *= k2;
        sz *= k2;
      }
      this.sx[i] = sx;
      this.sz[i] = sz;
    }

    // 被同伴叫去追的（只在這一步新進入追擊的殭屍附近找）
    this.processAlerts(hash, players);

    // ── 2. 套用位移、推開玩家、接觸傷害 ──
    for (let k = 0; k < players.length; k++) players[k].rammed = players[k].thornsTriggered = 0;
    const attacker0 = this.attacker;
    for (let i = 0; i < n; i++) {
      this.px[i] = this.x[i];
      this.pz[i] = this.z[i];
      this.x[i] += this.vx[i] * dt + this.sx[i];
      this.z[i] += this.vz[i] * dt + this.sz[i];

      if (chunks && !this.skipStep[i] && chunks.resolveCircle(this.x[i], this.z[i], this.rad[i], this.colPos)) {
        this.x[i] = this.colPos.x;
        this.z[i] = this.colPos.z;
      }

      const pr = this.rad[i] + CONFIG.player.radius;
      const pr2 = pr * pr;
      const hit2 = (pr + 0.05) * (pr + 0.05);
      // 離這隻最近的玩家（給巨石巨屍面向用）
      let faceP: Player | null = null;
      let faceD2 = Infinity;
      for (let k = 0; k < players.length; k++) {
        const p = players[k];
        if (p.downed) continue; // 倒地的人不會被咬，殭屍也直接走過去
        const ox = this.x[i] - p.x;
        const oz = this.z[i] - p.z;
        const od2 = ox * ox + oz * oz;
        if (od2 < faceD2) {
          faceD2 = od2;
          faceP = p;
        }
        if (od2 >= hit2) continue;
        // 衝撞：奔跑中撞到 → 撞飛＋受傷，這一下不會被咬；帶刺奶皮：碰到就彈開＋受傷
        const ct = p.contact;
        let rammed = false;
        if (this.touchCd[i] <= 0 && (ct.ram > 0 || ct.thorns > 0)) {
          const od = Math.sqrt(od2) || 1;
          this.attacker = p.teamIndex;
          if (ct.ram > 0 && p.running) {
            this.hit(i, ct.ram, ox / od, oz / od, ct.ramKb);
            this.touchCd[i] = ct.ramCd;
            if (ct.resetOrbOnRam) this.orbCooldown[i] = 0;
            p.rammed++;
            rammed = true;
          } else if (ct.thorns > 0) {
            this.hit(i, ct.thorns * ct.thornsMul, ox / od, oz / od, ct.thornsKb);
            this.touchCd[i] = ct.thornsCd;
            p.thornsTriggered++;
          }
          this.attacker = attacker0;
        }
        const kindMul = e.kinds[this.kind[i]].damageMul;
        if (!rammed && kindMul > 0) {
          const isBoss = isBossKind(this.kind[i]);
          const bossMul = this.bossCtl && isBoss ? this.bossCtl.contactMul(i) : 1;
          const diffMul = isBoss ? this.difficulty.bossDamageMul : this.difficulty.damageMul;
          p.takeDamage(e.contactDamage * kindMul * diffMul * bossMul);
        }
        const ox2 = this.x[i] - p.x;
        const oz2 = this.z[i] - p.z;
        const od2b = ox2 * ox2 + oz2 * oz2;
        if (od2b < pr2 && od2b > 1e-6) {
          // 玩家不會被推動；殭屍貼著玩家外圈
          const od = Math.sqrt(od2b);
          this.x[i] = p.x + (ox2 / od) * pr;
          this.z[i] = p.z + (oz2 / od) * pr;
        }
      }
      const fp = faceP ?? fallback;
      const ox2 = this.x[i] - fp.x;
      const oz2 = this.z[i] - fp.z;
      const od2b = ox2 * ox2 + oz2 * oz2;

      const sp2 = this.vx[i] * this.vx[i] + this.vz[i] * this.vz[i];
      if (this.kind[i] === BEHEMOTH && this.bState[i] !== BH_CHASE) {
        const tx = this.bTargetX[i] - this.x[i];
        const tz = this.bTargetZ[i] - this.z[i];
        if (tx * tx + tz * tz > 0.01) this.yaw[i] = dampAngle(this.yaw[i], Math.atan2(tx, tz), 10, dt);
      } else if (this.kind[i] === BEHEMOTH && od2b < CONFIG.behemoth.preferDist ** 2 && od2b > 1e-6) {
        // 保持距離（停步／後退）時一直面向奶蛙，倒退走而不是轉身跑掉
        this.yaw[i] = dampAngle(this.yaw[i], Math.atan2(-ox2, -oz2), 8, dt);
      } else if (sp2 > 0.01) {
        this.yaw[i] = dampAngle(this.yaw[i], Math.atan2(this.vx[i], this.vz[i]), 8, dt);
      }
      if (this.flash[i] > -0.3) this.flash[i] -= dt; // 負的部分 = Boss 閃白的冷卻
      if (this.orbCooldown[i] > 0) this.orbCooldown[i] -= dt;
      if (this.touchCd[i] > 0) this.touchCd[i] -= dt;
    }
  }

  private becomeChase(i: number): void {
    this.state[i] = CHASE;
    this.loseTimer[i] = 0;
    this.alertQueue.push(i);
  }

  private processAlerts(hash: SpatialHash, players: readonly Player[]): void {
    const ar = CONFIG.enemy.alertRadius;
    const ar2 = ar * ar;
    const kinds = CONFIG.enemy.kinds;
    // 連鎖呼叫最多跑一輪，避免一步之內整片殭屍全醒
    const len = this.alertQueue.length;
    for (let q = 0; q < len; q++) {
      const i = this.alertQueue[q];
      const k = hash.query(this.x[i], this.z[i], ar, this.neighbors);
      for (let m = 0; m < k; m++) {
        const j = this.neighbors[m];
        if (this.state[j] !== WANDER) continue;
        const dx = this.x[j] - this.x[i];
        const dz = this.z[j] - this.z[i];
        if (dx * dx + dz * dz > ar2) continue;
        this.state[j] = CHASE;
        this.loseTimer[j] = 0;
        // 本步已經算好閒晃速度了，改成朝最近的玩家追
        let px = 0;
        let pz = 0;
        let best = Infinity;
        for (let q2 = 0; q2 < players.length; q2++) {
          const c = players[q2];
          if (!c.targetable) continue;
          const ax = c.x - this.x[j];
          const az = c.z - this.z[j];
          const ad = ax * ax + az * az;
          if (ad < best) {
            best = ad;
            px = ax;
            pz = az;
          }
        }
        if (best === Infinity) continue;
        const pd = Math.hypot(px, pz) || 1;
        const speed = CONFIG.enemy.speed * kinds[this.kind[j]].speedMul;
        this.vx[j] = (px / pd) * speed;
        this.vz[j] = (pz / pd) * speed;
      }
    }
  }

  /** 把一隻 Boss 寫進專屬批次：動作段與進度由 BossSystem 決定（多人隊友端沒有就照走路／跑步） */
  private writeBossInstance(i: number, b: LodBatch, rx: number, rz: number, scale: number, frameDt: number): void {
    const kind = this.kind[i];
    const an = this.bossAnim;
    an.clip = -1;
    an.u = 0;
    an.lift = 0;
    const has = this.bossCtl !== null && this.bossCtl.anim(i, an);
    const sp = Math.hypot(this.vx[i], this.vz[i]);
    let clip = an.clip;
    if (!has || clip < 0) {
      // 移動中：瘋狗一直用跑的，其他的用走的（步伐快慢跟著實際速度；不依速度切換走／跑，免得在門檻上來回閃）
      clip = kind === BOSS_DOG ? BOSS_CLIP.run : BOSS_CLIP.walk;
    }
    let u = an.u;
    if (clip === BOSS_CLIP.walk || clip === BOSS_CLIP.run || clip === BOSS_CLIP.stun) {
      // 循環段：相位跟實際移動速度連動（站著不動時慢慢晃）
      const stride = CONFIG.enemy.strideLength * scale * (clip === BOSS_CLIP.run ? 1.15 : 0.85);
      const dPhase = clip === BOSS_CLIP.stun ? frameDt * 0.9 : sp > 0.05 ? (sp * frameDt) / stride : frameDt * 0.14;
      let ph = this.gaitPhase[i] + dPhase;
      if (ph >= 1) ph -= Math.floor(ph);
      this.gaitPhase[i] = ph;
      u = ph;
    } else {
      u = Math.max(0, Math.min(1, u)) * (ZOMBIE_CLIP_FRAMES - 1) / ZOMBIE_CLIP_FRAMES;
    }
    // 換動作：上一段凍結在最後的進度，接下來 BOSS_FADE 秒淡出；轉身也平滑跟上（邏輯上的朝向可能一幀就轉過去）
    const id = this.id[i];
    let look = this.bossLook.get(id);
    if (!look) {
      look = { clip, u, prevClip: clip, prevU: u, fade: 0, yaw: this.yaw[i] };
      this.bossLook.set(id, look);
    }
    if (look.clip !== clip) {
      look.prevClip = look.clip;
      look.prevU = look.u;
      look.fade = BOSS_FADE;
    } else {
      look.fade = Math.max(0, look.fade - frameDt);
    }
    look.clip = clip;
    look.u = u;
    look.yaw = dampAngle(look.yaw, this.yaw[i], 16, frameDt);
    const fk = look.fade / BOSS_FADE;
    const d = this.dummy;
    d.position.set(rx, an.lift, rz);
    d.rotation.set(0, look.yaw, 0);
    d.scale.setScalar(scale);
    d.updateMatrix();
    const slot = b.count++;
    b.body.setMatrixAt(slot, d.matrix);
    const o = slot * 3;
    b.animData[o] = clip * ZOMBIE_CLIP_FRAMES;
    b.animData[o + 1] = u;
    b.animData[o + 2] = (this.glow[i] ? 4 : 0) + (this.slowT[i] > 0 ? 2 : 0) + (this.flash[i] > 0 ? 1 : 0);
    if (b.blendData) {
      b.blendData[o] = look.prevClip * ZOMBIE_CLIP_FRAMES;
      b.blendData[o + 1] = look.prevU;
      b.blendData[o + 2] = fk * fk * (3 - 2 * fk);
    }
  }

  /**
   * refX / refZ：細節層級的參考點（奶蛙的位置；鏡頭跟著奶蛙，所以等同離鏡頭的遠近）。
   *
   * 三個層級：
   *   距離 ≤ outlineDist ：近處模型＋描邊（最前排，看得最清楚）
   *   距離 ≤ lodFarDist  ：近處模型、不畫描邊（目前 outlineDist = lodFarDist，這層是空的）
   *   更遠                ：遠處低面數模型、不畫描邊
   * 不多開 draw call：近處批次裡「有描邊的」先寫進前段，描邊網格只畫前段那幾隻。
   */
  render(alpha: number, frameDt: number, refX: number, refZ: number, rig?: CameraRig): void {
    const d = this.dummy;
    if (this.variantBatches) {
      const batches = this.variantBatches;
      const e = CONFIG.enemy;
      const stride = e.strideLength;
      const lodDist2 = e.lodFarDist * e.lodFarDist;
      const outline2 = e.outlineDist * e.outlineDist;
      for (const v of batches) {
        v.near.count = v.near.outlined = 0;
        if (v.far) v.far.count = 0;
      }
      if (this.behemothBatch) {
        this.behemothBatch.count = this.behemothBatch.outlined = 0;
      }
      for (const b of this.bossBatches) if (b) b.count = b.outlined = 0;
      if (this.bossBatches.length) this.bossDrawn.fill(0, 0, this.count);
      const stats = this.lodStats;
      stats.outlined = stats.near = stats.far = 0;

      // 第 0 輪：有描邊的近處＋遠處＋巨石巨屍；第 1 輪：沒描邊的近處（接在有描邊的後面）
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < this.count; i++) {
          const rx = this.px[i] + (this.x[i] - this.px[i]) * alpha;
          const rz = this.pz[i] + (this.z[i] - this.pz[i]) * alpha;
          // 畫面外視錐剔除（留 0.28 NDC 邊界防邊緣突現）：省掉 ~70% 無效 GPU 頂點運算
          if (rig && !rig.isOnScreen(rx, rz, 0.28)) continue;

          const kind = this.kind[i];
          if (kind === EGG) continue; // 蛋由 BossSystem 另外畫
          const scale = e.kinds[kind].scale;

          // 巨石巨屍使用獨立 3 段動作模型批次（僅在第 0 輪寫入，永遠近處精細＋描邊）
          if (kind === BEHEMOTH && this.behemothBatch) {
            if (pass !== 0) continue;
            const bb = this.behemothBatch;
            if (bb.count >= bb.body.instanceMatrix.count) continue;
            const bs = this.bState[i];
            const bh = CONFIG.behemoth;
            let clipBase = BEHEMOTH_WALK_BASE;
            let animU = this.gaitPhase[i];
            if (bs === BH_WINDUP) {
              clipBase = BEHEMOTH_WINDUP_BASE;
              animU = Math.max(0, Math.min(0.98, 1 - this.bTimer[i] / bh.windupTime));
            } else if (bs === BH_RECOVER) {
              clipBase = BEHEMOTH_THROW_BASE;
              animU = Math.max(0, Math.min(0.98, 1 - this.bTimer[i] / bh.recoverTime));
            } else {
              const sp = Math.hypot(this.vx[i], this.vz[i]);
              const dPhase = sp > 0.05 ? (sp * frameDt) / (stride * scale * 0.85) : frameDt * 0.14;
              let ph = this.gaitPhase[i] + dPhase;
              if (ph >= 1) ph -= Math.floor(ph);
              this.gaitPhase[i] = ph;
              animU = ph;
            }
            d.position.set(rx, 0, rz);
            d.rotation.set(0, this.yaw[i], 0);
            d.scale.setScalar(scale);
            d.updateMatrix();
            const slot = bb.count++;
            bb.body.setMatrixAt(slot, d.matrix);
            const o = slot * 3;
            bb.animData[o] = clipBase;
            bb.animData[o + 1] = animU;
            bb.animData[o + 2] = (this.slowT[i] > 0 ? 8 : 0) + (this.flash[i] > 0 ? 1 : 0);
            if (bb.outline) stats.outlined++;
            else stats.near++;
            continue;
          }

          // Boss 專屬模型（只在第 0 輪寫入，永遠近處精細＋描邊）；批次滿了才退回放大的普通殭屍
          const bossB = isBossKind(kind) ? this.bossBatches[kind - BOSS_DOZER] : null;
          if (bossB && (pass === 0 ? bossB.count < bossB.body.instanceMatrix.count : this.bossDrawn[i] === 1)) {
            if (pass !== 0) continue;
            this.bossDrawn[i] = 1;
            this.writeBossInstance(i, bossB, rx, rz, scale, frameDt);
            if (bossB.outline) stats.outlined++;
            else stats.near++;
            continue;
          }

          const dx = rx - refX;
          const dz = rz - refZ;
          const d2 = dx * dx + dz * dz;
          const vb = batches[this.variant[i]];
          const hasOutline = vb.near.outline !== null;
          const tier = hasOutline && d2 <= outline2 ? 0 : vb.far !== null && d2 > lodDist2 ? 2 : 1;
          if ((pass === 0) === (tier === 1)) continue;

          const chase = this.state[i] === CHASE;
          const sp = Math.hypot(this.vx[i], this.vz[i]);
          // 腳步循環相位跟實際移動速度連動（原地停著時極慢微晃）；體型大的步伐也大
          const dPhase = sp > 0.05 ? (sp * frameDt) / (stride * scale) : frameDt * 0.16;
          let ph = this.gaitPhase[i] + dPhase;
          if (ph >= 1) ph -= Math.floor(ph);
          this.gaitPhase[i] = ph;

          d.position.set(rx, 0, rz);
          d.rotation.set(0, this.yaw[i], 0);
          d.scale.setScalar(scale);
          d.updateMatrix();

          const b = tier === 2 ? vb.far! : vb.near;
          if (tier === 0) stats.outlined++;
          else if (tier === 1) stats.near++;
          else stats.far++;
          const slot = b.count++;
          b.body.setMatrixAt(slot, d.matrix);
          const o = slot * 3;
          b.animData[o] = chase ? ZOMBIE_CHASE_BASE : ZOMBIE_WANDER_BASE;
          b.animData[o + 1] = ph;
          // z = 發紅光 × 32 + 變慢 × 16 + 種類 × 2 + 閃白（0/1）：著色器拆開來，依種類上色、變慢時偏冰藍、
          // Boss 狂暴時發紅光、再疊閃白（種類最多到 7）
          b.animData[o + 2] =
            (this.glow[i] ? 32 : 0) + (this.slowT[i] > 0 ? 16 : 0) + kind * 2 + (this.flash[i] > 0 ? 1 : 0);
        }
        if (pass === 0) {
          for (const v of batches) v.near.outlined = v.near.count;
          if (this.behemothBatch) this.behemothBatch.outlined = this.behemothBatch.count;
          for (const b of this.bossBatches) if (b) b.outlined = b.count;
        }
      }

      const upload = (b: LodBatch | null): void => {
        if (!b) return;
        b.body.count = b.count;
        if (b.outline) b.outline.count = b.outlined;
        if (b.count === 0) return;
        const im = b.body.instanceMatrix;
        im.clearUpdateRanges();
        im.addUpdateRange(0, b.count * 16);
        im.needsUpdate = true;
        b.animAttr.clearUpdateRanges();
        b.animAttr.addUpdateRange(0, b.count * 3);
        b.animAttr.needsUpdate = true;
        if (b.blendAttr) {
          b.blendAttr.clearUpdateRanges();
          b.blendAttr.addUpdateRange(0, b.count * 3);
          b.blendAttr.needsUpdate = true;
        }
      };
      for (const v of batches) {
        upload(v.near);
        upload(v.far);
      }
      upload(this.behemothBatch);
      for (const b of this.bossBatches) upload(b);
      return;
    }

    // 備案：綠色方塊
    if (!this.boxMesh) return;
    this.animTime += frameDt;
    const t = this.animTime;
    for (let i = 0; i < this.count; i++) {
      const chase = this.state[i] === CHASE;
      const moving = chase || this.wanderX[i] !== 0 || this.wanderZ[i] !== 0;
      const amp = moving ? (chase ? 0.15 : 0.07) : 0;
      const freq = chase ? 10 : 5;
      const ph = t * freq + this.phase[i];
      d.position.set(
        this.px[i] + (this.x[i] - this.px[i]) * alpha,
        Math.abs(Math.sin(ph)) * amp,
        this.pz[i] + (this.z[i] - this.pz[i]) * alpha,
      );
      d.rotation.set(0, this.yaw[i], Math.sin(ph) * amp * 0.9);
      d.scale.setScalar(CONFIG.enemy.kinds[this.kind[i]].scale);
      d.updateMatrix();
      this.boxMesh.setMatrixAt(i, d.matrix);
      this.boxMesh.setColorAt(i, this.flash[i] > 0 ? WHITE : this.baseColor);
    }
    this.boxMesh.count = this.count;
    this.boxMesh.instanceMatrix.needsUpdate = true;
    if (this.boxMesh.instanceColor) this.boxMesh.instanceColor.needsUpdate = true;
  }
}
