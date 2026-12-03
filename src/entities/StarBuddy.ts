import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { CONFIG } from '../config';
import { damp, dampAngle } from '../core/math';
import type { SpatialHash } from '../systems/SpatialHash';
import type { MilkShot } from '../weapons/MilkShot';
import type { ChunkManager } from '../world/ChunkManager';
import { toonMaterial } from '../world/toon';
import { prepareModel } from './DogBuddy';
import type { EnemySystem } from './EnemySystem';
import type { ParticleSystem } from './ParticleSystem';
import type { Player } from './Player';

/** 這一步出拳的結果（給 Game 放音效） */
export interface StarPunchResult {
  hits: number;
  finisher: boolean;
}

/**
 * 金卡「白金之蛙」：漂浮在奶蛙背後的替身夥伴（極近距離）。
 * - 平常浮在奶蛙正後方，跟著奶蛙面向轉
 * - 奶蛙身邊（engageRange，很小）有殭屍就飄過去，貼臉連打：拳頭很快、範圍很小（只打得到面前一點點）
 * - 每第 N 拳是重拳：傷害加倍、把殭屍轟飛
 * - 傷害、攻速跟著奶蛙的主武器成長（奶泡增量、連發、狙擊、狂暴都有效）
 * - 離奶蛙太遠就放棄目標回來；被甩太遠直接瞬移。不會受傷，殭屍也不會追它
 * 模型：public/models/star_platinum_naiwa.glb（和奶蛙同一套 13 根人形骨頭）；沒有就用方塊替代。
 * 動作全部用程式做：漂浮、腿垂著、移動時身體前傾腿往後飄、左右手交替連打、重拳往前衝。
 * 外觀：半透明＋身體螢光（會呼吸、連打時更亮）＋外圍紫色光暈；出拳時冒出殘影拳頭、命中處爆出衝擊光圈。
 */
export class StarBuddy {
  active = false;
  x = 0;
  z = 0;
  private prevX = 0;
  private prevZ = 0;
  yaw = 0;

  private targetId = 0;
  private targetIdx = -1;
  private retargetTimer = 0;
  private cooldown = 0;
  private punchInterval: number = CONFIG.specialUpgrades.star.punchInterval;
  private combo = 0; // 連打第幾拳（決定重拳）
  private comboTimer = 0; // 一段時間沒出拳就重新數
  private rushTimer = 0; // > 0：正在連打（畫面用）
  private finisherFx = 0; // 重拳：出拳時 = 1，很快衰減（畫面用）

  // 畫面
  private readonly root = new THREE.Group(); // 位置 + 朝向
  private readonly body = new THREE.Group(); // 漂浮、前傾、重拳前衝
  private readonly shadow: THREE.Mesh;
  private placeholder: THREE.Object3D | null;
  private bones: Map<string, THREE.Bone> | null = null;
  private animTime = 0;
  private rushAmt = 0; // 0~1：連打姿勢的混合比例
  private rushPhase = 0; // 連打循環相位（一拳前進 π）
  private breathPhase = 0; // 呼吸循環相位
  private moveAmt = 0; // 0~1：移動中（身體前傾、腿往後飄）
  private lastRX = Number.NaN;
  private lastRZ = 0;
  private readonly colPos = { x: 0, z: 0 };
  private readonly buf = new Int32Array(512);
  private readonly result: StarPunchResult = { hits: 0, finisher: false };
  // 外觀特效
  private glowMat: THREE.MeshToonMaterial | null = null;
  private auraMat: THREE.MeshBasicMaterial | null = null;
  private readonly rimStrength = { value: 0 };
  private readonly ghosts: FxItem<THREE.Mesh>[] = [];
  private readonly bursts: FxItem<THREE.Sprite>[] = [];
  private ghostNext = 0;
  private burstNext = 0;

  constructor(scene: THREE.Scene) {
    const c = CONFIG.specialUpgrades.star;
    this.placeholder = makePlaceholderStand(c.modelHeight);
    this.body.add(this.placeholder);
    this.shadow = new THREE.Mesh(
      new THREE.CircleGeometry(c.radius * 1.5, 16),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.22, depthWrite: false }),
    );
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.y = 0.02;
    this.root.add(this.shadow, this.body);
    this.root.rotation.order = 'YXZ';
    this.root.visible = false;
    scene.add(this.root);
    this.buildFxPools(scene);
    void this.loadModel();
  }

  /** 殘影拳頭、命中光圈：先建好一批重複使用（世界座標，不跟著替身轉） */
  private buildFxPools(scene: THREE.Scene): void {
    const f = CONFIG.specialUpgrades.star.punchFx;
    const fistGeo = new THREE.SphereGeometry(0.13, 10, 8);
    fistGeo.scale(1, 0.9, 1.5); // 拉長成往前打的拳頭
    for (let i = 0; i < 16; i++) {
      const m = new THREE.Mesh(
        fistGeo,
        new THREE.MeshBasicMaterial({
          color: f.ghostColor,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      m.visible = false;
      m.renderOrder = 5;
      scene.add(m);
      this.ghosts.push({ obj: m, life: 0, max: 1, vx: 0, vz: 0, size: 1 });
    }
    const tex = ringTexture();
    for (let i = 0; i < 8; i++) {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: tex,
          color: CONFIG.specialUpgrades.star.look.auraColor,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      s.visible = false;
      s.renderOrder = 6;
      scene.add(s);
      this.bursts.push({ obj: s, life: 0, max: 1, vx: 0, vz: 0, size: 1 });
    }
  }

  /**
   * 替身外觀：半透明、身體螢光、外圍光暈。
   * 半透明的身體如果直接畫，手臂、肚子會互相透出來變得很髒，
   * 所以先畫一次「只寫深度」的身體，再畫顏色：只看得到最前面那層，整隻均勻地淡。
   */
  private applyStandLook(model: THREE.Object3D, scale: number): void {
    const l = CONFIG.specialUpgrades.star.look;
    let body: THREE.SkinnedMesh | null = null;
    model.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (m.isSkinnedMesh && m.material instanceof THREE.MeshToonMaterial && !body) body = m;
    });
    if (!body) return;
    const sm: THREE.SkinnedMesh = body;
    const mat = sm.material as THREE.MeshToonMaterial;
    mat.transparent = true;
    mat.opacity = l.opacity;
    mat.emissive.set(l.emissive);
    mat.emissiveIntensity = l.glow;
    // 輪廓光：越靠近邊緣（法線越斜對鏡頭）越亮，看起來像身體在發光，又不會把臉洗白
    const rim = this.rimStrength;
    const rimColor = new THREE.Color(l.auraColor);
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.standRim = rim;
      shader.uniforms.standRimColor = { value: rimColor };
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float standRim;\nuniform vec3 standRimColor;')
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
  float standF = 1.0 - max( dot( normal, normalize( vViewPosition ) ), 0.0 );
  totalEmissiveRadiance += standRimColor * pow( standF, ${l.rimPower.toFixed(2)} ) * standRim;`,
        );
    };
    mat.customProgramCacheKey = () => 'stand-body';
    this.glowMat = mat;
    sm.renderOrder = 3;
    // 描邊（prepareModel 掛在身體底下）也跟著淡
    for (const ch of sm.children) {
      const om = (ch as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined;
      if (!om) continue;
      om.transparent = true;
      om.opacity = l.opacity;
      om.depthWrite = false;
      ch.renderOrder = 2;
    }
    // 只寫深度的身體
    const depth = new THREE.SkinnedMesh(sm.geometry, new THREE.MeshBasicMaterial({ colorWrite: false }));
    depth.bind(sm.skeleton, sm.bindMatrix);
    depth.frustumCulled = false;
    depth.renderOrder = 1;
    sm.add(depth);
    // 光暈：比描邊更外面一圈的背面外殼，疊加混色；被身體擋住的部分看不到，只剩一圈輪廓光
    const w = (l.auraWidth / scale).toFixed(5);
    const aura = new THREE.MeshBasicMaterial({
      color: l.auraColor,
      transparent: true,
      opacity: l.auraOpacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.BackSide,
    });
    aura.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <skinning_vertex>',
        `#include <skinning_vertex>\n  transformed += normalize( objectNormal ) * ${w};`,
      );
    };
    aura.customProgramCacheKey = () => `stand-aura-${w}`;
    this.auraMat = aura;
    const auraMesh = new THREE.SkinnedMesh(sm.geometry, aura);
    auraMesh.bind(sm.skeleton, sm.bindMatrix);
    auraMesh.frustumCulled = false;
    auraMesh.renderOrder = 4;
    sm.add(auraMesh);
  }

  /** 出拳：在拳頭前方冒出幾個往前飛的殘影拳頭 */
  private spawnGhosts(fx: number, fz: number, side: number): void {
    const f = CONFIG.specialUpgrades.star.punchFx;
    const rx = fz; // 替身的右手邊
    const rz = -fx;
    for (let k = 0; k < f.ghostsPerPunch; k++) {
      const g = this.ghosts[this.ghostNext];
      this.ghostNext = (this.ghostNext + 1) % this.ghosts.length;
      const off = side + (Math.random() - 0.5) * 0.5;
      const fwd = 0.45 + Math.random() * 0.35;
      g.obj.position.set(this.x + fx * fwd + rx * off, 1.15 + Math.random() * 0.35, this.z + fz * fwd + rz * off);
      g.obj.rotation.set(0, this.yaw, 0);
      g.vx = fx * f.ghostSpeed;
      g.vz = fz * f.ghostSpeed;
      g.life = g.max = f.ghostLife * (0.7 + Math.random() * 0.6);
      g.size = 0.8 + Math.random() * 0.5;
      g.obj.visible = true;
    }
  }

  /** 命中：爆出一個擴散的衝擊光圈 */
  private spawnBurst(x: number, z: number, finisher: boolean): void {
    const f = CONFIG.specialUpgrades.star.punchFx;
    const b = this.bursts[this.burstNext];
    this.burstNext = (this.burstNext + 1) % this.bursts.length;
    b.obj.position.set(x, 1.2, z);
    b.size = finisher ? f.finisherBurstSize : f.burstSize * (0.8 + Math.random() * 0.4);
    b.life = b.max = finisher ? f.burstLife * 2.2 : f.burstLife;
    b.obj.material.rotation = Math.random() * Math.PI * 2;
    b.obj.visible = true;
  }

  private updateFx(frameDt: number): void {
    for (const g of this.ghosts) {
      if (!g.obj.visible) continue;
      g.life -= frameDt;
      if (g.life <= 0) {
        g.obj.visible = false;
        continue;
      }
      const k = g.life / g.max; // 1 → 0
      g.obj.position.x += g.vx * frameDt;
      g.obj.position.z += g.vz * frameDt;
      g.obj.scale.setScalar(g.size * (0.6 + 0.4 * k));
      (g.obj.material as THREE.MeshBasicMaterial).opacity = 0.75 * k;
    }
    for (const b of this.bursts) {
      if (!b.obj.visible) continue;
      b.life -= frameDt;
      if (b.life <= 0) {
        b.obj.visible = false;
        continue;
      }
      const k = 1 - b.life / b.max; // 0 → 1
      b.obj.scale.setScalar(b.size * (0.25 + 0.75 * Math.sqrt(k)));
      b.obj.material.opacity = 1 - k * k;
    }
  }

  private hideFx(): void {
    for (const g of this.ghosts) g.obj.visible = false;
    for (const b of this.bursts) b.obj.visible = false;
  }

  private async loadModel(): Promise<void> {
    const c = CONFIG.specialUpgrades.star;
    try {
      const gltf = await new GLTFLoader().loadAsync(import.meta.env.BASE_URL + c.modelUrl);
      const model = prepareModel(gltf.scene, c.modelHeight, c.modelYaw, c.outlineWidth);
      this.applyStandLook(model, model.scale.x);
      if (this.placeholder) this.body.remove(this.placeholder);
      this.placeholder = null;
      this.body.add(model);
      const bones = new Map<string, THREE.Bone>();
      gltf.scene.traverse((o) => {
        if ((o as THREE.Bone).isBone) bones.set(o.name, o as THREE.Bone);
      });
      const missing = STAND_BONES.filter((n) => !bones.has(n));
      if (missing.length) console.warn('白金之蛙模型缺少骨頭，對應部位不會動：', missing.join(', '));
      if (bones.size) this.bones = bones;
    } catch {
      // 沒有模型：用替代方塊
    }
  }

  setVisibleForPrecompile(on: boolean): void {
    this.root.visible = on || this.active;
  }

  spawn(player: Player, chunks: ChunkManager): void {
    this.active = true;
    this.dropTarget();
    this.cooldown = 0;
    this.combo = 0;
    this.yaw = player.yaw;
    this.place(player, chunks);
    this.root.visible = true;
  }

  reset(): void {
    this.active = false;
    this.dropTarget();
    this.rushTimer = 0;
    this.finisherFx = 0;
    this.root.visible = false;
    this.hideFx();
  }

  /** 每個邏輯步呼叫（奶蛙移動之後、死亡結算之前）。 */
  update(
    dt: number,
    player: Player,
    playerGun: MilkShot,
    en: EnemySystem,
    hash: SpatialHash,
    chunks: ChunkManager,
    particles: ParticleSystem,
  ): StarPunchResult {
    const c = CONFIG.specialUpgrades.star;
    const res = this.result;
    res.hits = 0;
    res.finisher = false;
    this.prevX = this.x;
    this.prevZ = this.z;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.rushTimer > 0) this.rushTimer -= dt;
    this.comboTimer -= dt;
    if (this.comboTimer <= 0) this.combo = 0;

    const toPlayer = Math.hypot(player.x - this.x, player.z - this.z);
    if (toPlayer > c.teleportDist) {
      particles.sparkle(this.x, 1.0, this.z, c.color);
      this.place(player, chunks);
      particles.sparkle(this.x, 1.0, this.z, c.color);
      this.dropTarget();
      return res;
    }

    // ── 找目標：奶蛙身邊（很小的範圍）的殭屍，挑離奶蛙最近的（替身是保鑣） ──
    this.retargetTimer -= dt;
    let ti = this.findTarget(en);
    if (ti >= 0 && Math.hypot(en.x[ti] - player.x, en.z[ti] - player.z) > c.leashDist) ti = this.dropTarget();
    if (toPlayer > c.leashDist) ti = this.dropTarget();
    else if (ti < 0 || this.retargetTimer <= 0) {
      this.retargetTimer = c.retargetEvery;
      ti = this.pickTarget(en, hash, player.x, player.z);
    }

    // ── 移動：有目標就飄到殭屍面前；沒有就回到奶蛙正後方（平滑滑過去，像漂浮） ──
    let dx: number;
    let dz: number;
    let d: number;
    if (ti >= 0) {
      dx = en.x[ti] - this.x;
      dz = en.z[ti] - this.z;
      d = Math.hypot(dx, dz);
      const stopDist = en.rad[ti] + c.reach * 0.6;
      if (d > stopDist) {
        const step = Math.min(d - stopDist, player.stats.runSpeed * c.dashSpeedMul * dt);
        this.x += (dx / d) * step;
        this.z += (dz / d) * step;
      }
      this.yaw = dampAngle(this.yaw, Math.atan2(dx, dz), c.turnSharpness, dt);
    } else {
      const fx = Math.sin(player.yaw);
      const fz = Math.cos(player.yaw);
      const gx = player.x - fx * c.slotBack;
      const gz = player.z - fz * c.slotBack;
      // 先指數平滑（漂浮感），但不能慢過奶蛙奔跑，不然會被甩開
      const nx = damp(this.x, gx, c.followSharpness, dt);
      const nz = damp(this.z, gz, c.followSharpness, dt);
      const sx = nx - this.x;
      const sz = nz - this.z;
      const s = Math.hypot(sx, sz);
      const maxStep = player.stats.runSpeed * c.dashSpeedMul * dt;
      const k = s > maxStep ? maxStep / s : 1;
      this.x += sx * k;
      this.z += sz * k;
      this.yaw = dampAngle(this.yaw, player.yaw, c.turnSharpness * 0.6, dt);
      dx = dz = 0;
      d = Infinity;
    }
    this.keepOffPlayer(player);
    for (let pass = 0; pass < 2; pass++) {
      if (!chunks.resolveCircle(this.x, this.z, c.radius, this.colPos)) break;
      this.x = this.colPos.x;
      this.z = this.colPos.z;
    }

    // ── 連打：目標在拳頭碰得到的地方才打 ──
    if (ti < 0 || d > en.rad[ti] + c.reach) return res;
    const g = playerGun.stats;
    // 攻速跟著奶蛙的射速倍率（連發、狙擊、狂暴），但不會快過下限
    this.punchInterval = Math.max(c.minPunchInterval, c.punchInterval * (g.interval / CONFIG.milkShot.interval));
    if (this.cooldown > 0) return res;
    this.cooldown = Math.max(0, this.cooldown) + this.punchInterval;
    this.rushTimer = Math.max(0.2, this.punchInterval * 2);
    this.comboTimer = 0.5;
    this.combo++;
    const finisher = this.combo % c.finisherEvery === 0;
    const damage = g.damage * c.damageMul * (finisher ? c.finisherMul : 1);
    const kb = finisher ? c.finisherKnockback : c.knockback;
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const cosArc = Math.cos((c.arcDeg * Math.PI) / 360);
    const n = hash.query(this.x, this.z, c.reach + 1.5, this.buf);
    for (let k = 0; k < n; k++) {
      const i = this.buf[k];
      if (i >= en.count || en.hp[i] <= 0) continue;
      const ex = en.x[i] - this.x;
      const ez = en.z[i] - this.z;
      const el = Math.hypot(ex, ez);
      if (el > en.rad[i] + c.reach) continue;
      // 目標一定打得到；其他的要在拳頭正前方的窄扇形裡
      if (i !== ti && (ex * fx + ez * fz) / (el || 1) < cosArc) continue;
      en.hit(i, damage, el > 0.01 ? ex / el : fx, el > 0.01 ? ez / el : fz, kb);
      res.hits++;
    }
    // 拳頭打在左右交替的位置
    const side = (this.combo & 1 ? 1 : -1) * 0.18;
    this.spawnGhosts(fx, fz, side);
    if (res.hits > 0) {
      const hx = this.x + fx * 0.7 + fz * side;
      const hz = this.z + fz * 0.7 - fx * side;
      particles.hit(hx, 1.0, hz, fx, fz);
      this.spawnBurst(hx, hz, finisher);
      if (finisher) {
        this.finisherFx = 1;
        particles.hit(hx, 1.0, hz, fx, fz);
        particles.sparkle(hx, 1.0, hz, c.color);
      }
    }
    res.finisher = finisher && res.hits > 0;
    return res;
  }

  render(alpha: number, frameDt: number): void {
    if (!this.active) return;
    const c = CONFIG.specialUpgrades.star;
    const a = c.anim;
    const rx = this.prevX + (this.x - this.prevX) * alpha;
    const rz = this.prevZ + (this.z - this.prevZ) * alpha;
    this.root.position.set(rx, 0, rz);
    this.root.rotation.y = this.yaw;
    const moved = Number.isNaN(this.lastRX) ? 0 : Math.hypot(rx - this.lastRX, rz - this.lastRZ);
    this.lastRX = rx;
    this.lastRZ = rz;

    this.animTime += frameDt;
    const speed = frameDt > 0 ? moved / frameDt : 0;
    this.moveAmt = damp(this.moveAmt, Math.min(1, speed / 4), 8, frameDt);
    const rushing = this.rushTimer > 0;
    this.rushAmt = damp(this.rushAmt, rushing ? 1 : 0, rushing ? 25 : 6, frameDt);
    // 一拳前進半圈：左右手交替
    if (this.rushAmt > 0.01) this.rushPhase += (frameDt / this.punchInterval) * Math.PI;
    this.finisherFx = Math.max(0, this.finisherFx - frameDt * 4);
    const fin = Math.sin(this.finisherFx * Math.PI);

    // 呼吸：待機時淺淺的，移動時變深（吸氣 → 整隻浮高一點、身體微微後仰挺胸）；連打時憋氣
    this.breathPhase += frameDt * a.breathSpeed;
    const breathAmt = (a.breathIdle + (1 - a.breathIdle) * this.moveAmt) * (1 - this.rushAmt);
    const inhale = Math.sin(this.breathPhase) * breathAmt;

    // 漂浮：離地一點、慢慢上下；影子跟著浮起來變淡
    const hover = a.hover + Math.sin(this.animTime * a.hoverSpeed) * a.hoverBob + inhale * a.breathBob;
    this.body.position.set(0, hover, fin * a.finisherLunge);
    this.body.rotation.x = this.moveAmt * a.moveLean + this.rushAmt * a.rushLean - inhale * a.breathLean;
    (this.shadow.material as THREE.MeshBasicMaterial).opacity = 0.22 - hover * 0.15;

    // 螢光：慢慢呼吸，連打、重拳時變亮；光暈跟著一起
    const l = c.look;
    const pulse = Math.sin(this.animTime * 3.1) * 0.5 + 0.5;
    if (this.glowMat) this.glowMat.emissiveIntensity = l.glow + pulse * l.glowPulse + (this.rushAmt + fin) * l.glowRush;
    this.rimStrength.value = l.rim * (0.8 + 0.4 * pulse + 0.5 * this.rushAmt + fin);
    if (this.auraMat) this.auraMat.opacity = l.auraOpacity * (0.75 + 0.5 * pulse + 0.6 * this.rushAmt + fin);
    this.updateFx(frameDt);

    if (this.bones) this.animateBones(fin, inhale);
  }

  /** 骨頭動畫（靜止姿勢旋轉都是 0、手臂往兩側平伸、臉朝 +Z） */
  private animateBones(fin: number, inhale: number): void {
    const b = this.bones!;
    const a = CONFIG.specialUpgrades.star.anim;
    const t = this.animTime;
    const r = this.rushAmt;
    const m = this.moveAmt;
    const rot = (name: string, x: number, y = 0, z = 0): void => {
      b.get(name)?.rotation.set(x, y, z);
    };
    const lerp = (p: number, q: number, k: number): number => p + (q - p) * k;

    // 腿：漂浮時垂著、膝蓋微彎、腳尖朝下；移動時整條腿往後飄，
    // 兩腳輪流輕輕往後撥（像在水裡漂），小腿晚一點跟上；吸氣時腿微微收起
    const sway = Math.sin(t * a.hoverSpeed * 0.5) * 0.08 * (1 - m);
    const flutter = Math.sin(t * a.flutterSpeed) * a.flutter * m;
    const flutterLag = Math.sin(t * a.flutterSpeed - 0.8) * a.flutter * m;
    const thigh = a.legHang + m * a.legTrail - inhale * 0.06;
    rot('thigh_L', thigh + sway + flutter);
    rot('thigh_R', thigh - sway - flutter + 0.12);
    rot('shin_L', a.kneeBend + m * 0.25 + flutterLag * 0.8);
    rot('shin_R', a.kneeBend + m * 0.25 + 0.1 - flutterLag * 0.8);
    rot('foot_L', a.toePoint + m * 0.15);
    rot('foot_R', a.toePoint + m * 0.15);

    // 手：平常握拳垂在身側；移動時往後拖、吸氣時微微張開抬起；
    // 連打時左右交替往前打（伸直 = 1、收回 = 0）
    const s = Math.sin(this.rushPhase);
    const eL = (0.5 + 0.5 * s) * r;
    const eR = (0.5 - 0.5 * s) * r;
    // 重拳：兩手都往前推
    const pL = Math.max(eL, fin);
    const pR = Math.max(eR, fin);
    // 左手朝 +X：繞 Y 轉負角度往前、正角度往後；繞 Z 正角度往上抬。右手全部相反
    const armBack = m * a.armTrail - inhale * 0.05;
    const armDown = -a.armDown + inhale * a.armLift;
    const P = a.punch;
    rot('upperArm_L', 0, lerp(lerp(armBack, P.guardUpperY, r), P.upperY, pL), lerp(lerp(armDown, P.guardUpperZ, r), P.upperZ, pL));
    rot('lowerArm_L', 0, lerp(lerp(-0.25 - inhale * 0.08, P.guardLowerY, r), P.lowerY, pL));
    rot('upperArm_R', 0, -lerp(lerp(armBack, P.guardUpperY, r), P.upperY, pR), -lerp(lerp(armDown, P.guardUpperZ, r), P.upperZ, pR));
    rot('lowerArm_R', 0, -lerp(lerp(-0.25 - inhale * 0.08, P.guardLowerY, r), P.lowerY, pR));

    // 身體：吸氣挺胸（往後仰、胸口撐大一點），頭往前抵銷，臉一直看前面；
    // 連打時出拳那側的肩膀往前扭（左手打 → 往右轉，繞 Y 負角度），頭反向抵銷
    const twist = -s * a.rushTwist * r;
    const chest = 1 + Math.max(0, inhale) * a.breathSwell;
    rot('spine', -inhale * a.breathChest, twist, 0);
    b.get('spine')?.scale.set(chest, 1, chest);
    rot('head', inhale * a.breathChest * 0.7, -twist * 0.7, 0);
    b.get('head')?.scale.set(1 / chest, 1, 1 / chest); // 頭不要跟著胸口變胖
    rot('hips', 0, 0, 0);
  }

  get viewX(): number {
    return this.root.position.x;
  }
  get viewZ(): number {
    return this.root.position.z;
  }

  /**
   * 不要跟奶蛙重疊：太近就沿著「奶蛙 → 替身」的方向推開。
   * 奶蛙轉身時，跟隨點會從奶蛙身上掃過去，有這個才會繞著奶蛙滑過去，而不是穿過身體。
   */
  private keepOffPlayer(player: Player): void {
    const minGap = CONFIG.player.radius + CONFIG.specialUpgrades.star.minGap;
    const ox = this.x - player.x;
    const oz = this.z - player.z;
    const d = Math.hypot(ox, oz);
    if (d >= minGap) return;
    if (d > 1e-4) {
      this.x = player.x + (ox / d) * minGap;
      this.z = player.z + (oz / d) * minGap;
    } else {
      // 剛好疊在同一點：推到奶蛙背後
      this.x = player.x - Math.sin(player.yaw) * minGap;
      this.z = player.z - Math.cos(player.yaw) * minGap;
    }
  }

  /** 放到奶蛙背後；被擋住就直接放在奶蛙身上 */
  private place(player: Player, chunks: ChunkManager): void {
    this.lastRX = Number.NaN;
    const c = CONFIG.specialUpgrades.star;
    let px = player.x - Math.sin(player.yaw) * c.slotBack;
    let pz = player.z - Math.cos(player.yaw) * c.slotBack;
    if (chunks.isBlocked(px, pz, c.radius)) {
      px = player.x;
      pz = player.z;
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

  /** 奶蛙 engageRange 內離奶蛙最近的殭屍（先打最貼近奶蛙的威脅） */
  private pickTarget(en: EnemySystem, hash: SpatialHash, px: number, pz: number): number {
    const r = CONFIG.specialUpgrades.star.engageRange;
    const n = hash.query(px, pz, r, this.buf);
    let best = -1;
    let bestD = r * r;
    for (let k = 0; k < n; k++) {
      const i = this.buf[k];
      if (i >= en.count || en.hp[i] <= 0) continue;
      const ox = en.x[i] - px;
      const oz = en.z[i] - pz;
      const d2 = ox * ox + oz * oz;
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

interface FxItem<T extends THREE.Object3D> {
  obj: T;
  life: number;
  max: number;
  vx: number;
  vz: number;
  size: number;
}

/** 衝擊光圈貼圖：中間空、外圈亮、邊緣柔和，加幾道放射線 */
function ringTexture(): THREE.Texture {
  const n = 128;
  const cv = document.createElement('canvas');
  cv.width = cv.height = n;
  const g = cv.getContext('2d')!;
  const grad = g.createRadialGradient(n / 2, n / 2, n * 0.18, n / 2, n / 2, n / 2);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.15)');
  grad.addColorStop(0.78, 'rgba(255,255,255,1)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, n, n);
  g.strokeStyle = 'rgba(255,255,255,0.8)';
  g.lineCap = 'round';
  g.lineWidth = 3;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.2;
    g.beginPath();
    g.moveTo(n / 2 + Math.cos(a) * n * 0.22, n / 2 + Math.sin(a) * n * 0.22);
    g.lineTo(n / 2 + Math.cos(a) * n * 0.4, n / 2 + Math.sin(a) * n * 0.4);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 動畫用到的骨頭（和奶蛙同一套） */
const STAND_BONES = [
  'hips', 'spine', 'head',
  'upperArm_L', 'lowerArm_L', 'upperArm_R', 'lowerArm_R',
  'thigh_L', 'shin_L', 'foot_L', 'thigh_R', 'shin_R', 'foot_R',
];

/** 沒有模型時的替代：紫色方塊人（朝 +Z） */
function makePlaceholderStand(height: number): THREE.Group {
  const g = new THREE.Group();
  const purple = toonMaterial(0x7a5cff);
  const gold = toonMaterial(0xffd23f);
  const box = (w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number): void => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, y, z);
    g.add(mesh);
  };
  box(0.7, 0.8, 0.5, purple, 0, 0.75, 0); // 身體
  box(0.5, 0.45, 0.45, purple, 0, 1.4, 0.02); // 頭
  box(0.52, 0.08, 0.47, gold, 0, 1.55, 0.02); // 頭帶
  box(0.18, 0.18, 0.18, gold, -0.5, 0.95, 0.15); // 拳頭
  box(0.18, 0.18, 0.18, gold, 0.5, 0.95, 0.15);
  box(0.2, 0.35, 0.2, purple, -0.18, 0.2, 0); // 腳
  box(0.2, 0.35, 0.2, purple, 0.18, 0.2, 0);
  g.scale.setScalar(height / 1.65);
  return g;
}
