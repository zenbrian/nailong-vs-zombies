import type * as THREE from 'three';
import { CONFIG } from '../config';
import { BossArena } from '../entities/BossArena';
import { type BossBar, type BossFx, BossSystem, BOSS_TYPES, type BossType } from '../entities/BossSystem';
import { type EnemySystem, isBossKind, PURGED } from '../entities/EnemySystem';
import type { Player } from '../entities/Player';
import type { ChunkManager } from '../world/ChunkManager';
import type { FlowField } from '../world/FlowField';

/** Boss 流程的事件（Game 用來播音效、顯示 HUD）；招式演出（BossFx）也一起由 Game 實作 */
export interface BossHooks extends BossFx {
  /** 出場前 warnTime 秒：廣播＋毒圈出現 */
  announce(): void;
  /** 出場前 30 秒 */
  halfway(): void;
  /** 最後 10 秒中央倒數（n = 10…1） */
  countdown(n: number): void;
  /** Boss 登場（slot = 第幾隻，從 0 開始） */
  spawned(name: string, slot: number): void;
  /** 打倒一隻（slot = 第幾隻；全部打完時 cleared = true） */
  defeated(slot: number, cleared: boolean): void;
}

type Phase = 'idle' | 'warn' | 'fight' | 'clear';
const PHASES: readonly Phase[] = ['idle', 'warn', 'fight', 'clear'];

/**
 * Boss 與通關的流程（目前只有單人模式啟用）：
 * Boss 時鐘只在場上沒有 Boss 時走；到 interval − warnTime 廣播並開始縮圈，到 interval 時 Boss 登場、毒圈變成只進不出的空氣牆。
 * 打倒 count 隻 = 通關。
 */
export class BossDirector {
  phase: Phase = 'idle';
  /** 距離上一隻 Boss 倒下（或開局）過了幾秒；Boss 戰期間不走 */
  private clock = 0;
  /** 已經打倒幾隻 */
  defeatedCount = 0;
  /** 這一局的出場順序（三隻都會出現，順序隨機） */
  private order: BossType[] = [...BOSS_TYPES];
  /** 招式與 AI */
  readonly sys: BossSystem;
  private lastCountdown = 0;
  private halfwayFired = false;
  private hurtTimer = 0;

  // 毒圈：c0/r0 → 中圈 cm/rm → 最終圈 c1/r1，兩段縮；wall = Boss 登場後的空氣牆
  private c0x = 0;
  private c0z = 0;
  private r0 = 0;
  private cmx = 0;
  private cmz = 0;
  private rm = 0;
  private c1x = 0;
  private c1z = 0;
  private r1 = 0;
  /** 畫在地上的下一個圈（第一段結束前 = 中圈，之後 = 最終圈） */
  private tx = 0;
  private tz = 0;
  private tr = 0;
  private arenaT = 0;
  /** 目前的圈（每步更新） */
  cx = 0;
  cz = 0;
  r = 0;
  wall = false;
  /** 這台的玩家現在在毒圈外（正在扣血） */
  outside = false;

  private readonly visual: BossArena;

  constructor(scene: THREE.Scene) {
    this.visual = new BossArena(scene);
    this.sys = new BossSystem(scene);
    this.shuffle();
  }

  private shuffle(): void {
    const o = [...BOSS_TYPES];
    for (let k = o.length - 1; k > 0; k--) {
      const j = Math.floor(Math.random() * (k + 1));
      [o[k], o[j]] = [o[j], o[k]];
    }
    this.order = o;
  }

  /** 第 slot 隻是哪一種 */
  typeAt(slot: number): BossType {
    return this.order[slot % this.order.length];
  }

  /** 目前（或下一隻）Boss 的名字 */
  get name(): string {
    return BossSystem.displayName(this.typeAt(this.slot));
  }

  /** Boss 正在狂暴／悲憤 */
  get enraged(): boolean {
    if (this.net) return this.netBars.some((b) => b.angry);
    return this.sys.angry;
  }

  /** 下方血條（雙生屍兩條） */
  bars(out: BossBar[]): number {
    if (this.phase !== 'fight') return 0;
    if (!this.net) return this.sys.bars(out);
    const n = Math.min(out.length, this.netBars.length);
    for (let k = 0; k < n; k++) {
      out[k].name = this.netBars[k].name;
      out[k].frac = this.netBars[k].frac;
      out[k].angry = this.netBars[k].angry;
    }
    return n;
  }

  // ── 多人：房主算、隊友照著畫 ──

  /** 隊友端：狀態都來自房主（不自己推進時鐘、不生 Boss） */
  private net = false;
  private netSec = 0;
  private netBars: BossBar[] = [];

  /** 房主：送給隊友的狀態（毒圈、階段、血條、招式畫面） */
  netView(): unknown[] {
    const r2 = (v: number): number => Math.round(v * 100) / 100;
    const bars: unknown[] = [];
    if (this.phase === 'fight') {
      const buf: BossBar[] = [
        { name: '', frac: 0, angry: false },
        { name: '', frac: 0, angry: false },
      ];
      const n = this.sys.bars(buf);
      for (let k = 0; k < n; k++) bars.push(buf[k].name, r2(buf[k].frac), buf[k].angry ? 1 : 0);
    }
    return [
      PHASES.indexOf(this.phase),
      r2(this.cx),
      r2(this.cz),
      r2(this.r),
      this.wall ? 1 : 0,
      r2(this.tx),
      r2(this.tz),
      this.phase === 'warn' ? r2(this.tr) : 0,
      Math.round(this.secondsToBoss * 10) / 10,
      this.defeatedCount,
      bars,
      this.sys.netView(),
    ];
  }

  /** 隊友：套用房主送來的狀態 */
  applyNet(v: unknown, en: EnemySystem): void {
    if (!Array.isArray(v) || v.length < 12) return;
    const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
    this.net = true;
    this.phase = PHASES[num(v[0]) | 0] ?? 'idle';
    this.cx = num(v[1]);
    this.cz = num(v[2]);
    this.r = Math.max(0, num(v[3]));
    this.wall = v[4] === 1;
    this.tx = num(v[5]);
    this.tz = num(v[6]);
    this.tr = Math.max(0, num(v[7]));
    this.netSec = num(v[8]);
    this.defeatedCount = num(v[9]) | 0;
    const bars = Array.isArray(v[10]) ? (v[10] as unknown[]) : [];
    this.netBars = [];
    for (let k = 0; k + 2 < bars.length && this.netBars.length < 2; k += 3) {
      this.netBars.push({ name: String(bars[k]).slice(0, 12), frac: Math.max(0, Math.min(1, num(bars[k + 1]))), angry: bars[k + 2] === 1 });
    }
    this.sys.applyNet(v[11], en);
    this.visual.set(this.cx, this.cz, this.r, this.wall);
    this.visual.setTarget(this.tx, this.tz, this.phase === 'warn' ? this.tr : 0);
  }

  /** 隊友每個邏輯步：自己在圈外就扣自己的血 */
  clientStep(dt: number, local: Player): void {
    this.hurtOutside(dt, local);
  }

  /** 除錯（U 鍵）：Boss 血量先砍到一半以下，再按一次剩 1 滴 */
  debugCut(en: EnemySystem): void {
    if (this.phase === 'fight') this.sys.debugCut(en);
  }

  /** 除錯：指定下一隻是哪一種 */
  debugSetNext(type: BossType): void {
    const s = this.slot;
    const k = this.order.indexOf(type);
    if (k < 0 || k === s) return;
    [this.order[s], this.order[k]] = [this.order[k], this.order[s]];
  }

  reset(): void {
    this.net = false;
    this.netSec = 0;
    this.netBars = [];
    this.phase = 'idle';
    this.clock = 0;
    this.defeatedCount = 0;
    this.sys.reset();
    this.shuffle();
    this.lastCountdown = 0;
    this.halfwayFired = false;
    this.hurtTimer = 0;
    this.r = 0;
    this.wall = false;
    this.outside = false;
    this.visual.hide();
  }

  /**
   * 玩家該去的地方：縮圈期間 = 下一個圈（地上畫的那個），Boss 戰中 = 目前的圈；沒有毒圈時 null
   */
  target(out: { x: number; z: number; r: number }): boolean {
    if (this.phase === 'warn') {
      out.x = this.tx;
      out.z = this.tz;
      out.r = this.tr;
      return true;
    }
    if (this.phase === 'fight' && this.r > 0) {
      out.x = this.cx;
      out.z = this.cz;
      out.r = this.r;
      return true;
    }
    return false;
  }

  /** Boss 戰中（Boss 在場上） */
  get fighting(): boolean {
    return this.phase === 'fight';
  }

  /** 場上這隻是第幾隻（從 0 開始；給 BGM 選曲用） */
  get currentSlot(): number {
    return this.slot;
  }

  /** 全部打完了 */
  get cleared(): boolean {
    return this.phase === 'clear';
  }

  /** 距離下一隻 Boss 登場還有幾秒（Boss 戰中或通關後是 0） */
  get secondsToBoss(): number {
    if (this.net) return this.phase === 'idle' || this.phase === 'warn' ? this.netSec : 0;
    return this.phase === 'idle' || this.phase === 'warn' ? Math.max(0, CONFIG.boss.interval - this.clock) : 0;
  }

  /** 第幾隻（從 0 開始；給倍率表用） */
  private get slot(): number {
    return Math.min(this.defeatedCount, CONFIG.boss.count - 1);
  }

  /**
   * 殭屍移動之前呼叫：Boss 招式（決定想走的速度、預警、招式傷害、蛋、酸液、光束）
   */
  preStep(
    dt: number,
    ps: readonly Player[],
    en: EnemySystem,
    chunks: ChunkManager,
    flow: FlowField | undefined,
    hpMul: number,
    hooks: BossHooks,
  ): void {
    if (this.phase !== 'fight') return;
    this.arenaInfo.cx = this.cx;
    this.arenaInfo.cz = this.cz;
    this.arenaInfo.r = this.r;
    this.arenaInfo.wall = this.wall;
    this.sys.preStep(dt, ps, en, this.arenaInfo, chunks, flow, hpMul, hooks);
  }

  private readonly arenaInfo = { cx: 0, cz: 0, r: 0, wall: false };

  /** 玩家移動前呼叫：這一步開始時在不在圈內（空氣牆只擋「已經在裡面」的人） */
  isInside(x: number, z: number, margin: number): boolean {
    if (this.r <= 0) return true;
    const dx = x - this.cx;
    const dz = z - this.cz;
    return dx * dx + dz * dz <= (this.r - margin) * (this.r - margin);
  }

  /** 玩家移動後呼叫：空氣牆只進不出，原本在圈內的人被擋在圈邊（沿著牆滑動） */
  constrainPlayer(p: Player, wasInside: boolean): void {
    if (!this.wall || !wasInside) return;
    this.clampInside(p, CONFIG.player.radius);
  }

  private clampInside(o: { x: number; z: number }, radius: number): void {
    const lim = this.r - radius;
    const dx = o.x - this.cx;
    const dz = o.z - this.cz;
    const d2 = dx * dx + dz * dz;
    if (d2 <= lim * lim || d2 < 1e-6) return;
    const k = lim / Math.sqrt(d2);
    o.x = this.cx + dx * k;
    o.z = this.cz + dz * k;
  }

  /**
   * 每個邏輯步（殭屍移動之後、刷怪之前）：推進 Boss 時鐘、縮圈、生 Boss、狂暴、圈外扣血、把 Boss 關在圈內。
   * ps = 還在線上的玩家（毒圈要圈住所有人）；hpMul = Boss 血量倍率（難度＋多人人數）
   */
  update(
    dt: number,
    ps: readonly Player[],
    local: Player,
    en: EnemySystem,
    chunks: ChunkManager,
    hpMul: number,
    hooks: BossHooks,
  ): void {
    const B = CONFIG.boss;
    if (this.phase === 'clear') return;

    if (this.phase === 'idle' || this.phase === 'warn') {
      this.clock += dt;
      const left = B.interval - this.clock;
      if (this.phase === 'idle' && left <= B.warnTime) {
        this.phase = 'warn';
        this.startArena(ps, chunks);
        this.halfwayFired = false;
        this.lastCountdown = B.countdownFrom + 1;
        hooks.announce();
      }
      if (this.phase === 'warn') {
        this.arenaT += dt;
        this.updateArena();
        if (!this.halfwayFired && left <= 30) {
          this.halfwayFired = true;
          if (B.warnTime > 31) hooks.halfway();
        }
        const n = Math.ceil(left);
        if (n <= B.countdownFrom && n >= 1 && n < this.lastCountdown) {
          this.lastCountdown = n;
          hooks.countdown(n);
        }
        if (left <= 0) this.spawnBoss(ps, en, chunks, hpMul, hooks);
      }
    }

    if (this.phase === 'fight') {
      if (this.sys.alive === 0) {
        // 不是被打死卻不見了（理論上不會發生）：當作打倒，不給獎勵
        this.finishBoss(hooks);
      } else {
        this.keepBossInside(en);
      }
    }

    this.hurtOutside(dt, local);
    this.visual.set(this.cx, this.cz, this.r, this.wall);
    this.visual.setTarget(this.tx, this.tz, this.phase === 'warn' ? this.tr : 0);
  }

  /** 圈外扣血（縮圈期間與 Boss 戰中）：每台機器只算自己的角色 */
  private hurtOutside(dt: number, local: Player): void {
    const B = CONFIG.boss;
    this.outside = false;
    if (this.r > 0 && !local.downed) {
      const dx = local.x - this.cx;
      const dz = local.z - this.cz;
      if (dx * dx + dz * dz > this.r * this.r) {
        this.outside = true;
        this.hurtTimer += dt;
        if (this.hurtTimer >= B.arena.outsideTick) {
          this.hurtTimer -= B.arena.outsideTick;
          local.takeHazardDamage(B.arena.outsideDps * B.arena.outsideTick);
        }
      } else {
        this.hurtTimer = 0;
      }
    }
  }

  /** 每幀（畫面）：毒圈光牆動畫、Boss 預警圖形、蛋、光束 */
  render(alpha: number, timeSec: number): void {
    this.visual.update(timeSec);
    this.sys.render(alpha, timeSec);
  }

  /**
   * Game 在殭屍死亡處理時發現 Boss 本體死了就呼叫（還沒從陣列移除）。
   * 回傳 true = 這隻 Boss 全部倒下（雙生屍要兩隻都倒）。
   */
  onBossUnitKilled(id: number, en: EnemySystem, hooks: BossHooks): boolean {
    if (this.phase !== 'fight') return false;
    if (this.sys.unitKilled(id, en) > 0) return false;
    this.finishBoss(hooks);
    return true;
  }

  private finishBoss(hooks: BossHooks): void {
    const slot = this.defeatedCount;
    this.defeatedCount++;
    this.sys.clear();
    this.wall = false;
    this.r = 0;
    this.outside = false;
    this.visual.hide();
    this.clock = 0;
    const cleared = this.defeatedCount >= CONFIG.boss.count;
    this.phase = cleared ? 'clear' : 'idle';
    hooks.defeated(slot, cleared);
  }

  /**
   * 除錯（O 鍵）：平時 → 直接進入廣播；廣播中 → 跳到最後倒數；倒數中 → Boss 立刻登場
   */
  debugSkip(): void {
    const B = CONFIG.boss;
    if (this.phase === 'idle') {
      this.clock = B.interval - B.warnTime;
    } else if (this.phase === 'warn') {
      const target = B.interval - B.countdownFrom - 1;
      if (this.clock < target) {
        this.arenaT += target - this.clock;
        this.clock = target;
      } else {
        this.clock = B.interval;
      }
    }
  }

  // ── 毒圈 ──

  private startArena(ps: readonly Player[], chunks: ChunkManager): void {
    const A = CONFIG.boss.arena;
    const pts = ps.map((p) => ({ x: p.x, z: p.z }));
    const mec = minEnclosingCircle(pts);
    this.c0x = mec.x;
    this.c0z = mec.z;
    this.r0 = Math.min(A.startMax, Math.max(A.startMin, mec.r + A.startPad));
    const n = Math.max(1, Math.min(A.finalRadius.length, ps.length));
    this.r1 = A.finalRadius[n - 1];
    this.rm = Math.max(A.midRadius, this.r1 + 6);
    // 最終圓心：離起始圓心 finalOffset 遠、隨機方向，挑建築最少的位置（加一點隨機，不會每次同一個方向）
    // 最終圈一定整個在起始圈裡面
    const maxOff = Math.max(0, Math.min(A.finalOffset[1], this.r0 - this.r1 - 2));
    const minOff = Math.min(A.finalOffset[0], maxOff);
    let best = -Infinity;
    this.c1x = this.c0x;
    this.c1z = this.c0z;
    const a0 = Math.random() * Math.PI * 2;
    const dirs = 12;
    for (let j = 0; j < dirs; j++) {
      const a = a0 + (j / dirs) * Math.PI * 2;
      for (let k = 0; k < 3; k++) {
        const off = minOff + ((maxOff - minOff) * k) / 2;
        const x = this.c0x + Math.sin(a) * off;
        const z = this.c0z + Math.cos(a) * off;
        const score = this.openScore(x, z, this.r1, chunks) + Math.random() * 3;
        if (score > best) {
          best = score;
          this.c1x = x;
          this.c1z = z;
        }
      }
    }
    // 中圈圓心：在起始圓心往最終圓心的線上，要整個在起始圈內、又要整個包住最終圈
    const dx = this.c1x - this.c0x;
    const dz = this.c1z - this.c0z;
    const D = Math.hypot(dx, dz);
    const lo = Math.max(0, D - (this.rm - this.r1));
    const hi = Math.max(lo, this.r0 - this.rm);
    const t = Math.min(hi, Math.max(lo, D * 0.55));
    this.cmx = D > 0 ? this.c0x + (dx / D) * t : this.c0x;
    this.cmz = D > 0 ? this.c0z + (dz / D) * t : this.c0z;
    this.arenaT = 0;
    this.wall = false;
    this.updateArena();
  }

  /** 圓內可以走的取樣點數（越多 = 建築越少） */
  private openScore(cx: number, cz: number, r: number, chunks: ChunkManager): number {
    let open = 0;
    for (const f of [0, 0.35, 0.65, 0.92]) {
      const k = f === 0 ? 1 : 12;
      for (let j = 0; j < k; j++) {
        const a = (j / k) * Math.PI * 2;
        if (!chunks.isBlocked(cx + Math.sin(a) * r * f, cz + Math.cos(a) * r * f, 0.6)) open++;
      }
    }
    return open;
  }

  /** 兩段縮圈：起始圈 →（shrink1）中圈 → 停一下 →（shrink2）最終圈 */
  private updateArena(): void {
    const A = CONFIG.boss.arena;
    const T = this.arenaT;
    const prog = (s: readonly number[]): number => Math.min(1, Math.max(0, (T - s[0]) / (s[1] - s[0])));
    const e1 = prog(A.shrink1);
    const e2 = prog(A.shrink2);
    if (e2 <= 0) {
      this.cx = this.c0x + (this.cmx - this.c0x) * e1;
      this.cz = this.c0z + (this.cmz - this.c0z) * e1;
      this.r = this.r0 + (this.rm - this.r0) * e1;
    } else {
      this.cx = this.cmx + (this.c1x - this.cmx) * e2;
      this.cz = this.cmz + (this.c1z - this.cmz) * e2;
      this.r = this.rm + (this.r1 - this.rm) * e2;
    }
    // 地上畫的下一個圈：第一段縮完之前 = 中圈，之後 = 最終圈
    const toFinal = T >= A.shrink1[1];
    this.tx = toFinal ? this.c1x : this.cmx;
    this.tz = toFinal ? this.c1z : this.cmz;
    this.tr = toFinal ? this.r1 : this.rm;
  }

  // ── Boss ──

  private spawnBoss(ps: readonly Player[], en: EnemySystem, chunks: ChunkManager, hpMul: number, hooks: BossHooks): void {
    const B = CONFIG.boss;
    const type = this.typeAt(this.slot);
    this.arenaT = B.warnTime;
    this.updateArena();
    this.wall = true;
    // 場上殭屍滿了：把最遠的幾隻一般殭屍收掉（標成死亡、不算擊殺），下一步再生
    const need = BossSystem.slotsNeeded(type);
    if (en.count + need > en.max) {
      let freed = 0;
      for (let k = 0; k < need; k++) {
        let far = -1;
        let farD = -1;
        for (let i = 0; i < en.count; i++) {
          if (en.horde[i] || en.hp[i] <= 0 || isBossKind(en.kind[i])) continue;
          const d = (en.x[i] - this.cx) ** 2 + (en.z[i] - this.cz) ** 2;
          if (d > farD) {
            farD = d;
            far = i;
          }
        }
        if (far < 0) break;
        en.hp[far] = 0;
        en.lastHitBy[far] = 255;
        freed++;
      }
      return;
    }
    // 在圈內、玩家（多人＝大家的中心）的對面出現
    let lx = 0;
    let lz = 0;
    for (const q of ps) {
      lx += q.x / Math.max(1, ps.length);
      lz += q.z / Math.max(1, ps.length);
    }
    let base = Math.atan2(this.cx - lx, this.cz - lz);
    if (Math.hypot(this.cx - lx, this.cz - lz) < 1) base = Math.random() * Math.PI * 2;
    const dist = this.r * B.arena.bossSpawnFrac;
    const rad = CONFIG.enemy.radius * 2.9 + (type === 'twins' ? B.twins.spawnGap / 2 : 0);
    let x = this.cx + Math.sin(base) * dist;
    let z = this.cz + Math.cos(base) * dist;
    for (let k = 0; k < 16; k++) {
      const a = base + (k % 2 === 0 ? 1 : -1) * Math.ceil(k / 2) * 0.4;
      const tx = this.cx + Math.sin(a) * dist;
      const tz = this.cz + Math.cos(a) * dist;
      if (!chunks.isBlocked(tx, tz, rad * 0.6)) {
        x = tx;
        z = tz;
        break;
      }
    }
    // 雙生屍沿著「垂直於玩家方向」並排
    const px = Math.cos(base);
    const pz = -Math.sin(base);
    const slot = this.slot;
    if (!this.sys.spawn(type, slot, x, z, px, pz, en, hpMul)) return; // 下一步再試
    this.phase = 'fight';
    this.purgeOutside(en);
    hooks.spawned(BossSystem.displayName(type), slot);
  }

  /** 毒圈縮到底、Boss 登場：圈外的殭屍全部清掉（含屍潮），避免干擾 Boss 戰；Game 移除時不給經驗也不掉寶 */
  private purgeOutside(en: EnemySystem): void {
    for (let i = 0; i < en.count; i++) {
      if (en.hp[i] <= 0 || isBossKind(en.kind[i])) continue;
      if ((en.x[i] - this.cx) ** 2 + (en.z[i] - this.cz) ** 2 <= this.r * this.r) continue;
      en.hp[i] = 0;
      en.lastHitBy[i] = PURGED;
    }
  }

  private keepBossInside(en: EnemySystem): void {
    for (let i = 0; i < en.count; i++) {
      if (!isBossKind(en.kind[i])) continue;
      const lim = this.r - en.rad[i];
      const dx = en.x[i] - this.cx;
      const dz = en.z[i] - this.cz;
      const d2 = dx * dx + dz * dz;
      if (d2 <= lim * lim || d2 < 1e-6) continue;
      const k = lim / Math.sqrt(d2);
      en.x[i] = this.cx + dx * k;
      en.z[i] = this.cz + dz * k;
    }
  }
}

/** 最小包圍圓（玩家最多 4 個點，直接暴力試所有兩點、三點組合） */
export function minEnclosingCircle(pts: readonly { x: number; z: number }[]): { x: number; z: number; r: number } {
  if (pts.length === 0) return { x: 0, z: 0, r: 0 };
  if (pts.length === 1) return { x: pts[0].x, z: pts[0].z, r: 0 };
  const covers = (c: { x: number; z: number; r: number }): boolean =>
    pts.every((p) => Math.hypot(p.x - c.x, p.z - c.z) <= c.r + 1e-6);
  let best: { x: number; z: number; r: number } | null = null;
  const consider = (c: { x: number; z: number; r: number } | null): void => {
    if (c && (!best || c.r < best.r) && covers(c)) best = c;
  };
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const a = pts[i];
      const b = pts[j];
      consider({ x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, r: Math.hypot(a.x - b.x, a.z - b.z) / 2 });
      for (let k = j + 1; k < pts.length; k++) consider(circumcircle(a, b, pts[k]));
    }
  }
  return best ?? { x: pts[0].x, z: pts[0].z, r: 0 };
}

function circumcircle(
  a: { x: number; z: number },
  b: { x: number; z: number },
  c: { x: number; z: number },
): { x: number; z: number; r: number } | null {
  const d = 2 * (a.x * (b.z - c.z) + b.x * (c.z - a.z) + c.x * (a.z - b.z));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a.x * a.x + a.z * a.z;
  const b2 = b.x * b.x + b.z * b.z;
  const c2 = c.x * c.x + c.z * c.z;
  const x = (a2 * (b.z - c.z) + b2 * (c.z - a.z) + c2 * (a.z - b.z)) / d;
  const z = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  return { x, z, r: Math.hypot(a.x - x, a.z - z) };
}
