import * as THREE from 'three';
import { CONFIG } from '../config';
import { Loop } from './Loop';
import { Player } from '../entities/Player';
import { ParticleSystem } from '../entities/ParticleSystem';
import { ProjectileSystem } from '../entities/ProjectileSystem';
import { BEHEMOTH, BH_WINDUP, CHASE, EnemySystem, RUNNER, TANK, WANDER } from '../entities/EnemySystem';
import { BoulderHazardSystem } from '../entities/BoulderHazardSystem';
import { CANDY, ENERGY, HEAL, PickupSystem, type PickupType } from '../entities/PickupSystem';
import { clonePinkPlayerModel, loadPlayerModel, type PlayerModel } from '../entities/PlayerModel';
import { Buddy } from '../entities/Buddy';
import { DogBuddy } from '../entities/DogBuddy';
import { StarBuddy } from '../entities/StarBuddy';
import type { ZombieModelSet } from '../entities/ZombieModels';
import { MilkShot } from '../weapons/MilkShot';
import { FanWave } from '../weapons/FanWave';
import { OrbitShield } from '../weapons/OrbitShield';
import { Shockwave } from '../weapons/Shockwave';
import { ChainLightning } from '../weapons/ChainLightning';
import { MilkPuddle } from '../weapons/MilkPuddle';
import { Progression, type Choice } from '../systems/Progression';
import { createCombatMods, recomputeStats, type StatTargets } from '../systems/Abilities';
import { getCharacter, type CharacterDef } from '../systems/Characters';
import { loadSave, recordRunResult, saveSelectedCharacter, saveSelectedDifficulty, unlockCharacterWithCandy } from '../systems/SaveData';
import { GOLD_SPECIALS } from '../systems/Specials';
import { LevelUpModal } from '../ui/LevelUpModal';
import { TitleScreen } from '../ui/TitleScreen';
import { CameraRig } from '../world/CameraRig';
import { ChunkManager } from '../world/ChunkManager';
import { FlowField } from '../world/FlowField';
import type { BuildingModelSet } from '../world/BuildingModels';
import type { VehicleModelSet } from '../world/VehicleModels';
import { SpatialHash } from '../systems/SpatialHash';
import { Spawner } from '../systems/Spawner';
import { SoundEngine } from '../systems/Audio';
import { createDifficulty, difficultyAt, getDifficultyMode, type DifficultyId } from '../systems/Difficulty';
import { Joystick } from '../input/Joystick';
import { Keyboard } from '../input/Keyboard';
import { Mouse } from '../input/Mouse';
import { createIntent } from '../input/MoveIntent';
import { Hud } from '../ui/Hud';
import { DebugPanel } from '../ui/DebugPanel';

export type GameState = 'menu' | 'playing' | 'paused' | 'levelup' | 'gameover';

/** 狂暴時的槍口火光顏色 */
const BERSERK_MUZZLE = 0xff6a5a;

function fmtTime(sec: number): string {
  const s = Math.floor(sec);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export class Game {
  state: GameState = 'menu';
  private time = 0;
  private kills = 0;
  /** 這一局撿到的奶糖 */
  private candies = 0;
  private touchHintShown = false;
  private readonly charModels = new Map<string, PlayerModel | null>();

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly rig: CameraRig;
  private readonly chunks: ChunkManager;
  private readonly player: Player;
  private readonly particles: ParticleSystem; // 2D 卡通特效（命中、死亡、槍口火光、揚塵、閃光）
  private dustTimer = 0;
  private readonly buddy: Buddy;
  private readonly dog: DogBuddy;
  private readonly star: StarBuddy;
  private readonly buddyMuzzle = { x: 0, z: 0, dx: 0, dz: 0 };
  /** 腎上腺素心跳：距離下一下還有幾秒、這是第幾下（一次心跳「咚咚」兩下） */
  private beatTimer = 0;
  private beatStep = 0;
  /** 低血量心跳（沒開腎上腺素時，配合畫面紅框 1.1s 節奏） */
  private lowHpBeatTimer = 0;
  private lowHpBeatStep = 0;
  private prevWaveIncoming = false;
  private prevWavesSpawned = 0;
  /** 屍潮出現後維持高張力配樂的剩餘秒數 */
  private waveRushTimer = 0;
  private zombieVoiceTimer = 1.6;
  readonly audio = new SoundEngine();
  private readonly projectiles: ProjectileSystem;
  private readonly enemies: EnemySystem;
  private readonly boulders: BoulderHazardSystem;
  private readonly bossPosTmp = { x: 0, z: 0 };
  private readonly bossBarBuf = Array.from({ length: CONFIG.behemoth.hardMax }, () => ({
    x: 0,
    y: 0,
    frac: 1,
    throwing: false,
  }));
  private readonly hash: SpatialHash;
  /** 殭屍追擊尋路（繞過建築） */
  private readonly flow = new FlowField();
  private readonly spawner: Spawner;
  private readonly milkShot = new MilkShot();
  private readonly fanWave: FanWave;
  private readonly orbit: OrbitShield;
  private readonly shockwave: Shockwave;
  private readonly chain: ChainLightning;
  private readonly puddle: MilkPuddle;
  /** 奶泡命中效果（冰奶、暴擊、背水一戰），recomputeStats 設定 */
  private readonly mods = createCombatMods();
  /** 暴擊數字太多時節流（上一次顯示的時間） */
  private lastCritText = 0;
  /** 【血怒反甲】血紅反擊震盪冷卻（秒） */
  private bloodCounterCd = 0;
  private readonly pickups: PickupSystem;
  private readonly screenPt = { x: 0, y: 0 };
  private readonly progression = new Progression();
  private readonly statTargets: StatTargets;
  private difficultyId: DifficultyId = 'easy';
  private readonly diff = createDifficulty();
  private readonly queryBuf = new Int32Array(512);

  private readonly moveStick: Joystick; // 左半螢幕
  private readonly aimStick: Joystick; // 右半螢幕
  private readonly aimDir = { x: 0, z: 0 };
  private firingNow = false;
  private readonly mouse: Mouse;
  private readonly keyboard = new Keyboard();
  private readonly intent = createIntent();

  // 滑鼠瞄準：從鏡頭射線打到子彈高度的水平面
  private readonly raycaster = new THREE.Raycaster();
  private readonly aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -CONFIG.milkShot.height);
  private readonly ndc = new THREE.Vector2();
  private readonly aimPoint = new THREE.Vector3();

  private readonly touchLayer: HTMLElement;
  private readonly hud: Hud;
  private readonly titleScreen: TitleScreen;
  private readonly debug: DebugPanel | null;
  private readonly pauseOverlay: HTMLElement;
  private readonly gameOverOverlay: HTMLElement;
  private readonly levelUpModal: LevelUpModal;
  private readonly portraitMq = window.matchMedia('(orientation: portrait) and (pointer: coarse)');

  // 除錯
  private debugZoom = false;
  private debugInvincible = false; // ?debug 時預設開啟（見 setupDebug），按 I 切換
  private debugRing: THREE.Mesh | null = null;

  private readonly loop: Loop;

  constructor(
    private readonly root: HTMLElement,
    playerModel: PlayerModel | null = null,
    zombieModels: ZombieModelSet | null = null,
    vehicleModels: VehicleModelSet | null = null,
    buildingModels: BuildingModelSet | null = null,
    buddyBaseModel: PlayerModel | null = playerModel,
  ) {
    // ── 渲染器 ──
    const isMobile = window.matchMedia('(pointer: coarse)').matches;
    const maxDpr = isMobile ? CONFIG.render.mobileMaxPixelRatio : CONFIG.render.maxPixelRatio;
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, maxDpr));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    root.appendChild(this.renderer.domElement);

    // ── 場景 ──
    const r = CONFIG.render;
    this.scene.background = new THREE.Color(r.background);
    this.scene.fog = new THREE.Fog(r.background, r.fogNear, r.fogFar);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x555566, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(6, 12, 4);
    this.scene.add(sun);

    const save = loadSave();
    const initChar = getCharacter(save.selectedCharId);
    this.difficultyId = save.selectedDifficulty;
    this.charModels.set(initChar.id, playerModel);
    if (initChar.id !== 'naiwa' && buddyBaseModel && buddyBaseModel !== playerModel) {
      this.charModels.set('naiwa', buddyBaseModel);
    }

    const isDebug = __ENABLE_DEBUG__ && new URLSearchParams(location.search).has('debug');
    this.rig = new CameraRig(window.innerWidth / window.innerHeight);
    this.chunks = new ChunkManager(this.scene, isDebug, vehicleModels, buildingModels);
    this.player = new Player(this.scene, playerModel, initChar);
    // 金卡「奶粉！」的粉色夥伴：永遠用奶蛙的持槍骨架，確保操控奶蛋時夥伴仍可正常開槍
    this.buddy = new Buddy(this.scene, buddyBaseModel ? clonePinkPlayerModel(buddyBaseModel) : null);
    // 金卡「奶狗！」的黃色小狗（近戰）
    this.dog = new DogBuddy(this.scene);
    this.star = new StarBuddy(this.scene);
    this.particles = new ParticleSystem(this.scene);
    this.projectiles = new ProjectileSystem(this.scene);
    this.enemies = new EnemySystem(this.scene, zombieModels);
    this.boulders = new BoulderHazardSystem(this.scene);
    this.enemies.onBehemothWindup = (id, x, z, tx, tz, wt, ft) => {
      this.boulders.startWindup(id, x, z, tx, tz, wt, ft);
      this.audio.behemothRoar();
    };
    this.enemies.onBehemothRelease = (id, sx, sy, sz, tx, tz, ft) => {
      this.boulders.releaseThrow(id, sx, sy, sz, tx, tz, ft);
      this.audio.boulderThrow();
    };
    this.enemies.onBehemothCancel = (id) => this.boulders.cancelWindup(id);
    this.pickups = new PickupSystem(this.scene, this.chunks); // 要在第一次 chunks.update 之前建立
    this.fanWave = new FanWave(this.scene);
    this.orbit = new OrbitShield(this.scene);
    this.shockwave = new Shockwave(this.scene);
    this.chain = new ChainLightning(this.scene);
    this.puddle = new MilkPuddle(this.scene);
    this.statTargets = {
      player: this.player,
      milkShot: this.milkShot,
      fanWave: this.fanWave,
      orbit: this.orbit,
      shockwave: this.shockwave,
      chain: this.chain,
      puddle: this.puddle,
      mods: this.mods,
      contact: this.enemies.contact,
    };
    this.hash = new SpatialHash(this.enemies.max);
    // Spawner 要在第一次 chunks.update 之前建立，才收得到開局周圍區塊的事件
    this.spawner = new Spawner(this.chunks, this.enemies, this.rig, this.flow);
    this.chunks.update(this.player.x, this.player.z);
    // 主畫面階段先清空刷出的殭屍與補給，保留乾淨的暗夜街景舞台
    this.enemies.reset();
    this.pickups.reset();
    this.spawner.reset();
    this.player.setShowcasePose();
    this.rig.snapMenu(this.player.x, this.player.z);

    // ── 輸入與 UI ──
    const touchLayer = document.createElement('div');
    touchLayer.id = 'touch-layer';
    touchLayer.style.pointerEvents = 'none';
    root.appendChild(touchLayer);
    this.touchLayer = touchLayer;
    this.moveStick = new Joystick(touchLayer, 'left');
    this.aimStick = new Joystick(touchLayer, 'right');
    this.mouse = new Mouse(touchLayer);

    this.hud = new Hud(root);
    this.hud.setVisible(false);
    this.titleScreen = new TitleScreen(root, save);
    const syncAudioUi = (): void => {
      this.hud.setSfxMuted(this.audio.sfxMuted);
      this.hud.setBgmMuted(this.audio.bgmMuted);
      this.titleScreen.setAudioState(this.audio.sfxMuted, this.audio.bgmMuted);
    };
    syncAudioUi();
    this.hud.onToggleSfx = () => {
      this.audio.toggleSfxMute();
      syncAudioUi();
    };
    this.hud.onToggleBgm = () => {
      this.audio.toggleBgmMute();
      syncAudioUi();
    };
    this.titleScreen.onToggleSfx = this.hud.onToggleSfx;
    this.titleScreen.onToggleBgm = this.hud.onToggleBgm;
    this.titleScreen.onSelectCharacter = (ch, unlocked) => void this.applyCharacter(ch, unlocked);
    this.titleScreen.onSelectDifficulty = (diff) => {
      this.difficultyId = diff;
      saveSelectedDifficulty(diff);
    };
    this.titleScreen.onUnlockCharacter = (ch) => {
      const updated = unlockCharacterWithCandy(ch.id, ch.unlockCost);
      if (updated) {
        const accentHex = Number.parseInt(ch.accent.replace('#', ''), 16) || 0xffd23f;
        this.audio.cardPick('gold');
        this.audio.shockwave();
        this.rig.addTrauma(0.32);
        this.player.playUnlockPop();
        this.particles.characterUnlock(this.player.x, this.player.z, accentHex);
      }
      return updated;
    };
    this.titleScreen.onStart = (ch, diff) => this.startRun(ch, diff);
    this.titleScreen.show(save);
    // 受傷特效：鏡頭震動（傷害越大晃越大，連續挨打會疊加）＋畫面四周暗紅一閃＋受傷音效
    this.player.onHurt = (amount) => {
      this.rig.addTrauma((CONFIG.camera.hurtTrauma * amount) / 10);
      this.hud.hurtFlash(0.4 + amount / 20);
      this.audio.hurt(amount);
    };
    this.levelUpModal = new LevelUpModal(root);
    this.levelUpModal.onHover = () => this.audio.cardHover();
    this.debug = __ENABLE_DEBUG__ ? new DebugPanel(root) : null;
    if (__ENABLE_DEBUG__ && this.debug?.enabled) this.setupDebug();

    this.pauseOverlay = this.createOverlay(
      'pause-overlay',
      '<div class="px-title big">PAUSED</div><div class="ov-sub">已暫停</div><div class="ov-hint blink-slow">▶ 點一下繼續</div>',
    );
    this.pauseOverlay.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.resume();
    });
    this.gameOverOverlay = this.createOverlay('gameover-overlay', '');
    this.gameOverOverlay.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.gameOverOverlay.addEventListener('click', (e) => {
      const el = e.target as HTMLElement;
      if (el.closest('.go-restart')) this.restart();
      else if (el.closest('.go-menu')) this.returnToMenu();
    });
    window.addEventListener('keydown', (e) => {
      if (this.state === 'gameover' && (e.code === 'Enter' || e.code === 'Space')) this.restart();
    });
    this.createOverlay(
      'rotate-overlay',
      '<div class="px-title">ROTATE</div><div class="ov-sub">請將手機轉為橫向</div>',
    );

    // ── 系統事件 ──
    window.addEventListener('resize', this.onResize);
    document.addEventListener('visibilitychange', () => {
      this.audio.setSuspended(document.hidden);
      if (document.hidden) this.pause();
    });

    // 開局先把所有材質的 shader 編譯好。否則第一次出現補給、震波等新材質時，
    // GPU 要當場編譯，手機上會卡一下（實測桌機第一次就要 400ms 以上）
    this.shockwave.setVisibleForPrecompile(true);
    this.fanWave.setVisibleForPrecompile(true);
    this.boulders.setVisibleForPrecompile(true);
    this.buddy.setVisibleForPrecompile(true);
    this.dog.setVisibleForPrecompile(true);
    this.star.setVisibleForPrecompile(true);
    this.renderer.compile(this.scene, this.rig.camera);
    this.shockwave.setVisibleForPrecompile(false);
    this.fanWave.setVisibleForPrecompile(false);
    this.boulders.setVisibleForPrecompile(false);
    this.buddy.setVisibleForPrecompile(false);
    this.dog.setVisibleForPrecompile(false);
    this.star.setVisibleForPrecompile(false);

    this.loop = new Loop(this.step, this.render);
  }

  start(): void {
    this.loop.start();
  }

  pause(): void {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.releaseInputs();
    this.audio.setBgmDuck(true);
    this.audio.pause(true);
    this.pauseOverlay.classList.add('visible');
  }

  resume(): void {
    if (this.state !== 'paused') return;
    this.state = 'playing';
    this.audio.setBgmDuck(false);
    this.audio.pause(false);
    this.pauseOverlay.classList.remove('visible');
  }

  // ── 固定步長邏輯 ──
  private step = (dt: number): void => {
    if (this.state !== 'playing' || this.portraitMq.matches) return;
    const t0 = performance.now();
    const p = this.player;
    const en = this.enemies;
    difficultyAt(this.time, this.diff, this.difficultyId);

    // 1. 用目前位置建空間雜湊（本步的瞄準、殭屍互推、子彈判定都用它）
    this.hash.build(en.x, en.z, en.count);

    // 2. 輸入與瞄準：手機 = 左搖桿移動 + 右搖桿瞄準射擊；電腦 = 鍵盤移動 + 滑鼠左鍵射擊
    if (!this.moveStick.read(this.intent)) this.keyboard.read(this.intent);
    let firing = false;
    let aimX = 0;
    let aimZ = 0;
    if (this.aimStick.readAim(this.aimDir)) {
      firing = true;
      aimX = this.aimDir.x;
      aimZ = this.aimDir.z;
    } else if (this.mouse.leftDown && this.computeAim()) {
      const dx = this.aimPoint.x - p.x;
      const dz = this.aimPoint.z - p.z;
      const len = Math.hypot(dx, dz);
      if (len > 0.01) {
        firing = true;
        aimX = dx / len;
        aimZ = dz / len;
      }
    }
    p.setAim(firing, aimX, aimZ);
    this.firingNow = firing;

    // 3. 紅卡倒數（只在遊戲進行中扣時間）；有效果結束就重算數值
    const fx = this.progression.specials;
    if (fx.update(dt)) {
      recomputeStats(this.progression.levels, this.statTargets, fx);
      this.applySpecialVisuals();
      this.audio.buffExpire();
    }

    // 移動
    const syn = this.progression.synergies;
    const lastStandMul = this.mods.lastStand > 0 && p.maxHp > 0 ? 1 + this.mods.lastStand * (1 - p.hp / p.maxHp) : 1;
    // 【血怒反甲】反彈傷害同步吃背水一戰增傷；【極速電鋸】覺醒時衝撞重置電漿球冷卻；【過載穿透】曳光變色
    en.contact.thornsMul = syn.bloodThorns > 0 ? lastStandMul : 1;
    en.contact.resetOrbOnRam = syn.turboSaw === 2;
    this.projectiles.overchargeTier = syn.overchargePierce;
    if (this.bloodCounterCd > 0) this.bloodCounterCd = Math.max(0, this.bloodCounterCd - dt);

    const wasExhausted = p.exhausted;
    p.godMode = __ENABLE_DEBUG__ ? this.debugInvincible : false;
    p.update(dt, this.intent, this.chunks);
    if (!wasExhausted && p.exhausted) this.audio.exhausted();
    // 區塊載入屬於遊戲邏輯（會觸發刷怪），放在邏輯步裡，不依賴畫面是否有在畫
    this.chunks.update(p.x, p.z);
    const useFlow = CONFIG.enemy.flowField.enabled;
    if (useFlow) this.flow.update(dt, p.x, p.z, this.chunks);
    en.update(dt, p, this.hash, this.chunks, useFlow ? this.flow : undefined);
    this.boulders.update(dt, p, this.particles, {
      onImpact: () => {
        this.rig.addTrauma(CONFIG.behemoth.impactTrauma);
        this.audio.boulderImpact();
      },
    });
    if (en.rammed > 0) {
      // 衝撞：撞飛殭屍的手感（小震、音效、火花）
      this.rig.addTrauma(0.12);
      this.audio.ram();
      this.particles.hit(p.x + p.moveX * 0.5, 0.8, p.z + p.moveZ * 0.5, p.moveX, p.moveZ);
    }
    // 【血怒反甲】（帶刺奶皮 + 背水一戰）：反彈觸發血紅反擊震盪（覺醒額外回復 2% 最大血量）
    if (en.thornsTriggered > 0 && syn.bloodThorns > 0 && this.bloodCounterCd <= 0) {
      this.bloodCounterCd = 1.2;
      const tier = syn.bloodThorns;
      const waveR = tier === 2 ? 3.8 : 2.8;
      const waveDmg = en.contact.thorns * lastStandMul * (tier === 2 ? 1.5 : 1.0);
      const hitN = this.hash.query(p.x, p.z, waveR + EnemySystem.maxRadius, this.queryBuf);
      for (let q = 0; q < hitN; q++) {
        const j = this.queryBuf[q];
        if (j >= en.count || en.hp[j] <= 0) continue;
        const dx = en.x[j] - p.x;
        const dz = en.z[j] - p.z;
        const rr = waveR + en.rad[j];
        if (dx * dx + dz * dz > rr * rr) continue;
        const d = Math.hypot(dx, dz) || 1;
        en.hit(j, waveDmg, dx / d, dz / d, tier === 2 ? 1.45 : 1.05);
      }
      this.particles.bloodCounterWave(p.x, p.z, waveR, tier === 2);
      this.audio.shockwave();
      this.rig.addTrauma(0.16);
      if (tier === 2 && p.hp > 0 && p.hp < p.maxHp) {
        p.hp = Math.min(p.maxHp, p.hp + p.maxHp * 0.02);
        this.hud.lifestealFlash();
      }
    }
    const baseShotDmg =
      CONFIG.milkShot.damage * p.character.multipliers.damage * (1 + 0.35 * this.progression.levels.dmg);
    if (this.orbit.update(dt, p, en, this.hash, syn.turboSaw)) this.audio.orbitHit();
    if (
      this.shockwave.update(
        dt,
        p,
        en,
        this.hash,
        syn.shatterIce,
        baseShotDmg,
        this.mods.iceSlow,
        this.mods.iceTime,
        this.particles,
      )
    ) {
      this.audio.shockwave();
    }
    if (this.chain.update(dt, p, en, this.hash, syn.conductMilk, this.particles) > 0) this.audio.chainZap();
    this.puddle.update(dt, p, en, this.hash);
    // 粉色夥伴：跟隨、自動瞄準、開槍（子彈跟奶蛙的一起判定）
    if (this.buddy.active) {
      const bm = this.buddyMuzzle;
      if (this.buddy.update(dt, p, this.milkShot, en, this.hash, this.chunks, this.projectiles, this.particles, bm)) {
        const flame = fx.has('berserk') ? BERSERK_MUZZLE : undefined;
        this.particles.muzzle(bm.x, this.projectiles.y, bm.z, bm.dx, bm.dz, flame);
        this.audio.shot({
          sniper: fx.has('sniper'),
          berserk: fx.has('berserk'),
          shots: this.milkShot.stats.shots,
          buddy: true,
        });
      }
    }
    // 黃色小狗：衝去咬奶蛙附近的殭屍（死亡在第 6 步統一結算）
    if (this.dog.active) {
      const bites = this.dog.update(dt, p, this.milkShot, en, this.hash, this.chunks, this.particles);
      if (bites > 0) this.audio.dogBite(bites);
    }
    if (this.star.active) {
      const r = this.star.update(dt, p, this.milkShot, en, this.hash, this.chunks, this.particles);
      if (r.hits > 0) this.audio.hit(r.finisher);
      if (r.finisher) this.rig.addTrauma(CONFIG.specialUpgrades.star.punchFx.finisherTrauma);
    }

    // 4. 刷怪（新殭屍不在本步的雜湊裡，下一步才參與判定）
    this.spawner.update(dt, this.time, p, this.diff);
    if (this.spawner.waveIncoming && !this.prevWaveIncoming) this.audio.waveWarning();
    this.prevWaveIncoming = this.spawner.waveIncoming;
    if (this.spawner.wavesSpawned > this.prevWavesSpawned) {
      this.prevWavesSpawned = this.spawner.wavesSpawned;
      this.waveRushTimer = 14;
      this.audio.waveSpawn();
      if (this.spawner.lastWaveHadBehemoth) this.audio.behemothRoar();
    }
    if (this.waveRushTimer > 0) this.waveRushTimer = Math.max(0, this.waveRushTimer - dt);
    // 動態 BGM 張力：屍潮／狂暴／腎上腺素 = 2（全開），混戰或 1 分鐘後 = 1，開局 = 0
    const bgmIntensity: 0 | 1 | 2 =
      this.spawner.waveIncoming || this.waveRushTimer > 0 || fx.has('berserk') || fx.has('adrenaline')
        ? 2
        : this.time >= 60 || en.count >= 24
          ? 1
          : 0;
    this.audio.setBgmIntensity(bgmIntensity);

    // 5. 子彈與扇形光波：移動 → 判定 → 發射新的
    this.projectiles.update(dt);
    this.resolveBulletWalls();
    this.resolveBulletHits();
    this.fanWave.updateWaves(
      dt,
      en,
      this.hash,
      this.chunks,
      this.mods,
      lastStandMul,
      this.particles,
      {
        onHit: (enemyIdx, bx, by, bz, dmg, crit) => {
          this.audio.hit(crit || en.kind[enemyIdx] === TANK || en.kind[enemyIdx] === BEHEMOTH);
          if (crit) {
            this.showCrit(bx, by, bz, dmg);
            if (
              syn.critArc > 0 &&
              this.chain.triggerCritArc(enemyIdx, en, this.hash, syn.critArc, syn.conductMilk, this.particles)
            ) {
              this.audio.chainZap();
            }
          }
        },
      },
      syn.overchargePierce,
    );

    if (p.character.weapon === 'fanwave') {
      // 奶蛋專屬：從蛋身前方施放穿透全場的發光扇形光波
      if (this.fanWave.tryFire(dt, firing, p.x, p.z, aimX, aimZ, fx.has('berserk'), syn.overchargePierce)) {
        p.onShot();
        const flame = fx.has('berserk') ? BERSERK_MUZZLE : 0x7ef3ff;
        this.particles.muzzle(p.x + aimX * 0.55, 0.72, p.z + aimZ * 0.55, aimX, aimZ, flame);
        this.audio.shot({
          sniper: fx.has('sniper'),
          berserk: fx.has('berserk'),
          weapon: 'fanwave',
        });
      }
    } else {
      let fromX = p.x;
      let fromZ = p.z;
      let offset: number | undefined;
      if (p.hasGun && firing) {
        // 從槍口發射：槍口位置（角色本地座標）依瞄準方向轉到世界座標
        const m = p.muzzleLocal;
        const c = aimZ; // cos(yaw)，yaw = atan2(aimX, aimZ)
        const s = aimX; // sin(yaw)
        fromX = p.x + m.x * c + m.z * s;
        fromZ = p.z - m.x * s + m.z * c;
        offset = 0;
        // 子彈高度跟槍口一樣，但不高於殭屍身體，看起來才像打中
        this.projectiles.y = Math.min(m.y, CONFIG.milkShot.maxBulletHeight);
      }
      if (this.milkShot.update(dt, firing, fromX, fromZ, aimX, aimZ, this.projectiles, offset)) {
        p.onShot();
        const off = offset ?? CONFIG.milkShot.spawnOffset;
        const flame = fx.has('berserk') ? BERSERK_MUZZLE : undefined;
        this.particles.muzzle(fromX + aimX * off, this.projectiles.y, fromZ + aimZ * off, aimX, aimZ, flame);
        this.audio.shot({
          sniper: fx.has('sniper'),
          berserk: fx.has('berserk'),
          shots: this.milkShot.stats.shots,
          weapon: p.character.weapon,
        });
      }
    }

    // 殭屍低吼：趁空間雜湊編號還穩定時抽一隻附近的殭屍發聲（全域單聲道排程，不吃效能）
    this.updateZombieVoices(dt);

    // 6. 死亡與清除（統一在這裡刪除，前面的編號才穩定）
    const ls = fx.has('lifesteal') ? CONFIG.specialUpgrades.lifesteal : null;
    let stolen = 0;
    for (let i = en.count - 1; i >= 0; i--) {
      if (en.hp[i] <= 0) {
        this.kills++;
        const isTank = en.kind[i] === TANK;
        const isBehemoth = en.kind[i] === BEHEMOTH;
        const isHeavy = isTank || isBehemoth;
        // 金卡「吸血」：回復最大血量的一定比例（坦克／巨石巨屍比較多）
        if (ls) stolen += isBehemoth ? ls.behemothHealPct : isTank ? ls.tankHealPct : ls.healPct;
        // 殺死直接拿經驗（巨石巨屍給 25 XP；「大胃王」有加成）
        this.progression.addXp(CONFIG.enemy.xp * CONFIG.enemy.kinds[en.kind[i]].xp * p.stats.xpMul);
        this.particles.death(en.x[i], en.z[i]);
        if (isBehemoth) {
          this.particles.boulderSmash(en.x[i], en.z[i], 1.5);
          this.pickups.spawnCandies(CONFIG.behemoth.candyDrops, en.x[i], en.z[i], 0.9);
          this.pickups.spawn(p.hp / p.maxHp < 0.7 ? HEAL : ENERGY, en.x[i], en.z[i]);
        } else {
          this.pickups.onKill(en.x[i], en.z[i], isTank);
        }
        this.audio.zombieDeath(isHeavy);
        en.remove(i);
      }
    }
    // 每秒有回血上限（滿血時不扣額度）
    if (stolen > 0 && p.hp > 0 && p.hp < p.maxHp) {
      const got = fx.steal(stolen);
      if (got > 0) {
        p.hp = Math.min(p.maxHp, p.hp + p.maxHp * got);
        this.hud.lifestealFlash();
        this.audio.lifesteal();
      }
    }
    this.spawner.despawnFar(p);

    // 7. 補給品（隨機生成 + 拾取）
    this.pickups.update(dt, this.time, p, this.onPickup);

    this.time += dt;
    if (p.hp <= 0) this.gameOver();
    else if (this.progression.pending > 0) this.openLevelUp();

    if (__ENABLE_DEBUG__ && this.debug?.enabled) this.debug.addStepTime(performance.now() - t0);
  };

  /** 子彈打到建築／障礙就消失，並在牆面上冒火花（不會穿牆打到後面的殭屍） */
  private resolveBulletWalls(): void {
    const pr = this.projectiles;
    for (let b = pr.count - 1; b >= 0; b--) {
      let x = pr.x[b];
      let z = pr.z[b];
      if (!this.chunks.isBlocked(x, z, 0.02)) continue;
      // 在上一步與這一步之間二分搜尋，找到貼近牆面的撞擊點
      let ox = pr.px[b];
      let oz = pr.pz[b];
      for (let k = 0; k < 5; k++) {
        const mx = (ox + x) * 0.5;
        const mz = (oz + z) * 0.5;
        if (this.chunks.isBlocked(mx, mz, 0.02)) {
          x = mx;
          z = mz;
        } else {
          ox = mx;
          oz = mz;
        }
      }
      const sp = Math.hypot(pr.vx[b], pr.vz[b]) || 1;
      this.particles.ricochet(ox, pr.y, oz, pr.vx[b] / sp, pr.vz[b] / sp);
      this.audio.ricochet();
      pr.remove(b);
    }
  }

  private resolveBulletHits(): void {
    const pr = this.projectiles;
    const en = this.enemies;
    const pRad = CONFIG.projectile.radius;
    const queryR = EnemySystem.maxRadius + pRad + 0.3;
    const buf = this.queryBuf;
    const m = this.mods;
    const p = this.player;
    const syn = this.progression.synergies;
    // 背水一戰：血越少傷害越高（只加在奶蛙自己的子彈）
    const lastStandMul = m.lastStand > 0 && p.maxHp > 0 ? 1 + m.lastStand * (1 - p.hp / p.maxHp) : 1;
    for (let b = 0; b < pr.count; b++) {
      const bx = pr.x[b];
      const bz = pr.z[b];
      // 雜湊是本步開頭建的，殭屍之後又移動了一點，所以查詢範圍多留一些（以最大體型的坦克為準）
      const n = this.hash.query(bx, bz, queryR, buf);
      for (let k = 0; k < n; k++) {
        const i = buf[k];
        if (i >= en.count || en.hp[i] <= 0) continue;
        if (en.id[i] === pr.lastHit[b]) continue; // 穿透中，剛打過這隻
        const dx = en.x[i] - bx;
        const dz = en.z[i] - bz;
        const hitR = en.rad[i] + pRad;
        if (dx * dx + dz * dz > hitR * hitR) continue;
        const sp = Math.hypot(pr.vx[b], pr.vz[b]) || 1;
        let dmg = pr.damage[b] * (pr.owner[b] === 0 ? lastStandMul : 1);
        // 【過載穿透】（散射 + 貫穿）：每多穿透 1 隻傷害疊加提升
        if (syn.overchargePierce > 0 && pr.hits[b] > 0) {
          dmg *= 1 + pr.hits[b] * (syn.overchargePierce === 2 ? 0.3 : 0.18);
        }
        // 同一發射擊打中同一隻：武器原本的顆數全傷害，超過的（散射加的）只算部分傷害，避免近距離整排子彈灌同一隻
        if (en.lastVolley[i] === pr.volley[b]) {
          if (en.volleyHits[i] < 255) en.volleyHits[i]++;
        } else {
          en.lastVolley[i] = pr.volley[b];
          en.volleyHits[i] = 1;
        }
        if (en.volleyHits[i] > pr.volleyFree[b]) dmg *= pr.repeatMul[b];
        const crit = m.critChance > 0 && Math.random() < m.critChance;
        if (crit) dmg *= m.critMul;
        en.hit(i, dmg, pr.vx[b] / sp, pr.vz[b] / sp, CONFIG.enemy.knockback * pr.kb[b]);
        if (m.iceSlow > 0) en.applySlow(i, 1 - m.iceSlow, m.iceTime, 'ice');
        this.particles.hit(bx, pr.y, bz, pr.vx[b] / sp, pr.vz[b] / sp);
        this.audio.hit(crit || en.kind[i] === TANK || en.kind[i] === BEHEMOTH);
        if (crit) {
          this.showCrit(bx, pr.y, bz, dmg);
          // 【暴擊引雷】（暴擊 + 連鎖閃電）：從受擊目標免費劈出金色微型連鎖閃電
          if (
            syn.critArc > 0 &&
            this.chain.triggerCritArc(i, en, this.hash, syn.critArc, syn.conductMilk, this.particles)
          ) {
            this.audio.chainZap();
          }
        }
        if (pr.pierce[b] > 0) {
          pr.pierce[b]--;
          if (pr.hits[b] < 255) pr.hits[b]++;
          pr.lastHit[b] = en.id[i];
        } else {
          pr.remove(b);
          b--;
        }
        break;
      }
    }
  }

  /**
   * 殭屍環境低吼排程（零陣列配置）：
   * 每隔 1.4~3.6 秒才透過現成的空間雜湊查一次附近殭屍，抽 1 隻發聲（坦克／快速型有專屬吼聲）。
   * 無論場上有 10 隻或 400 隻，同時只會有 1 聲，對 FPS 完全沒有影響。
   */
  private updateZombieVoices(dt: number): void {
    this.zombieVoiceTimer -= dt;
    if (this.zombieVoiceTimer > 0) return;

    const cfg = CONFIG.audio.zombieVoice;
    const p = this.player;
    const en = this.enemies;
    const maxD2 = cfg.maxDist * cfg.maxDist;
    const buf = this.queryBuf;
    const n = this.hash.query(p.x, p.z, cfg.maxDist, buf);

    let nearCount = 0;
    let pickIdx = -1;
    let pickD2 = 0;
    let tankIdx = -1;
    let tankD2 = maxD2;
    let runnerIdx = -1;
    let runnerD2 = maxD2;

    for (let k = 0; k < n; k++) {
      const i = buf[k];
      if (i >= en.count || en.hp[i] <= 0) continue;
      const dx = en.x[i] - p.x;
      const dz = en.z[i] - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > maxD2) continue;
      nearCount++;
      // 蓄水池抽樣：不建陣列也能等機率挑一隻附近殭屍（追擊中優先度較高）
      const weight = en.state[i] === CHASE ? 2 : 1;
      if (pickIdx < 0 || Math.random() * (nearCount + weight) < weight) {
        pickIdx = i;
        pickD2 = d2;
      }
      if (en.kind[i] === TANK && d2 < tankD2) {
        tankIdx = i;
        tankD2 = d2;
      } else if (en.kind[i] === RUNNER && d2 < runnerD2) {
        runnerIdx = i;
        runnerD2 = d2;
      }
    }

    if (nearCount === 0 || pickIdx < 0) {
      this.zombieVoiceTimer = 0.6;
      return;
    }

    // 附近有坦克或快速型時，有機率優先讓牠們發出招牌吼聲
    let chosen = pickIdx;
    let chosenD2 = pickD2;
    if (tankIdx >= 0 && Math.random() < 0.45) {
      chosen = tankIdx;
      chosenD2 = tankD2;
    } else if (runnerIdx >= 0 && Math.random() < 0.35) {
      chosen = runnerIdx;
      chosenD2 = runnerD2;
    }

    const kd = en.kind[chosen];
    const voiceKind = kd === TANK ? 'tank' : kd === RUNNER ? 'runner' : 'normal';
    const prox = 1 - Math.sqrt(chosenD2) / cfg.maxDist;
    const pan = (en.x[chosen] - p.x) / 10;
    this.audio.zombieGroan(voiceKind, prox, pan);

    // 附近殭屍越多，低吼間隔越緊湊（1.4s ~ 3.6s，再加隨機浮動避免規律感）
    const crowd = Math.min(1, nearCount / 20);
    const baseInterval = cfg.maxInterval - (cfg.maxInterval - cfg.minInterval) * crowd;
    this.zombieVoiceTimer = baseInterval * (0.75 + Math.random() * 0.5);
  }

  /** 觸控裝置第一次進遊戲時，在左右兩邊提示操作方式；碰一下螢幕就淡出 */
  private setupTouchHint(layer: HTMLElement): void {
    if (!window.matchMedia('(pointer: coarse)').matches) return;
    const hint = document.createElement('div');
    hint.id = 'touch-hint';
    hint.innerHTML =
      '<div class="th-side"><div class="th-ring"></div><b>MOVE</b>左邊：移動<small>推到底奔跑</small></div>' +
      '<div class="th-side"><div class="th-ring aim"></div><b>AIM</b>右邊：瞄準射擊<small>往哪推就往哪射</small></div>';
    this.root.appendChild(hint);
    const dismiss = (): void => {
      hint.classList.add('hide');
      window.setTimeout(() => hint.remove(), 400);
      layer.removeEventListener('pointerdown', dismiss);
    };
    layer.addEventListener('pointerdown', dismiss);
  }

  /** 暴擊：在命中點飄出紅色大數字（太密時節流，避免一次塞太多 DOM） */
  private showCrit(x: number, y: number, z: number, dmg: number): void {
    const now = performance.now();
    if (now - this.lastCritText < 110) return;
    this.lastCritText = now;
    this.rig.toScreen(x, y + 0.6, z, this.screenPt);
    this.hud.floatText(String(Math.round(dmg)), 'crit', this.screenPt.x, this.screenPt.y);
  }

  /** 撿到補給：補血 / 補能量，並在奶蛙頭上飄出數字 */
  private onPickup = (t: PickupType): boolean => {
    const p = this.player;
    const c = CONFIG.pickup;
    if (t === CANDY) {
      // 奶糖：一律撿；加經驗（吃「大胃王」加成）＋存一顆貨幣
      this.candies++;
      this.progression.addXp(CONFIG.candy.xp * p.stats.xpMul);
      this.particles.sparkle(p.x, 0.9, p.z, CONFIG.candy.ringColor);
      this.audio.pickupCandy();
      return true;
    }
    let gained: number;
    if (t === HEAL) {
      gained = Math.min(c.healAmount, p.maxHp - p.hp);
      p.hp += gained;
    } else {
      gained = Math.min(c.energyAmount, p.maxEnergy - p.energy);
      p.energy += gained;
    }
    if (gained <= 0) return false;
    if (t === HEAL) this.audio.pickupHeal();
    else this.audio.pickupEnergy();
    this.particles.sparkle(p.x, 1.0, p.z, t === HEAL ? c.healColor : c.energyColor);
    this.rig.toScreen(p.x, 2.2, p.z, this.screenPt);
    this.hud.floatText(
      t === HEAL ? `+${Math.round(gained)} HP` : `+${Math.round(gained)} EN`,
      t === HEAL ? 'hp' : 'en',
      this.screenPt.x,
      this.screenPt.y,
    );
    return true;
  };

  private releaseInputs(): void {
    this.moveStick.release();
    this.aimStick.release();
    this.mouse.release();
  }

  private openLevelUp(): void {
    this.state = 'levelup';
    this.releaseInputs();
    const prog = this.progression;
    // 連升多級時，畫面上的等級要顯示「這次選的是第幾級」
    const levelShown = prog.level - prog.pending + 1;
    const choices = prog.rollChoices();
    const special = choices.find((c) => c.kind === 'special');
    this.audio.setBgmDuck(true);
    this.audio.levelUp(special && special.kind === 'special' ? special.def.tier : null);
    this.levelUpModal.show(levelShown, prog.pending, choices, this.onPickAbility);
  }

  private onPickAbility = (c: Choice): void => {
    const milestones = this.progression.apply(c, this.statTargets);
    if (c.kind === 'special') {
      this.audio.cardPick(c.def.tier, c.def.id);
      this.applySpecialVisuals();
      const p = this.player;
      this.particles.sparkle(p.x, 1.0, p.z, c.def.tier === 'gold' ? 0xffd23f : 0xff3b4f);
      if (c.def.id === 'buddy') this.summonBuddy();
      if (c.def.id === 'dog') this.summonDog();
      if (c.def.id === 'star') this.summonStar();
      if (c.def.id === 'adrenaline') {
        // 腎上腺素注入：紅光爆開、鏡頭咚一下、畫面紅閃
        this.particles.adrenalineBurst(p.x, p.z);
        this.rig.addTrauma(CONFIG.camera.hurtTrauma * 0.8);
        this.hud.adrenalineRush();
        this.beatTimer = 0.35;
        this.beatStep = 0;
      }
      if (c.def.tier === 'red') {
        this.rig.toScreen(p.x, 2.2, p.z, this.screenPt);
        const sec = CONFIG.specialUpgrades.redDuration;
        this.hud.floatText(`${c.def.name} ${sec}s`, 'red', this.screenPt.x, this.screenPt.y);
      }
    } else if (milestones.length > 0) {
      // 湊成新連動或達成覺醒：播華麗金卡級回饋音＋專屬粒子＋上方霓虹橫幅
      const top = milestones.reduce((a, b) => (b.tier > a.tier ? b : a));
      this.audio.cardPick('gold');
      this.particles.sparkle(this.player.x, 1.05, this.player.z, top.def.colorHex);
      this.hud.showSynergyBanner(top.def, top.tier);
    } else {
      this.audio.cardPick(c.kind === 'heal' ? 'heal' : 'normal');
    }
    if (this.progression.pending > 0) {
      this.openLevelUp(); // 連續升級：依序再選
    } else {
      this.levelUpModal.hide();
      this.audio.setBgmDuck(false);
      this.state = 'playing';
    }
  };

  private gameOver(): void {
    this.state = 'gameover';
    this.releaseInputs();
    this.hud.setWaveWarning(false);
    this.hud.hideSynergyBanner();

    const res = recordRunResult(this.time, this.kills, this.candies, this.difficultyId);
    const mode = getDifficultyMode(this.difficultyId);
    const diffRec = res.save.records[this.difficultyId];
    const isNewRecord =
      (res.isNewBestTime && res.prevBestTime > 0) || (res.isNewBestKills && res.prevBestKills > 0);

    this.audio.stopBgm(0.35);
    this.audio.gameOver(isNewRecord);

    const lv = this.progression.level;
    const candyDisplay =
      res.candyMul > 1
        ? `<b class="go-candy-formula">+${res.finalCandies}<small>${res.baseCandies}×${res.candyMul}</small></b>`
        : `<b>+${res.finalCandies}</b>`;
    this.gameOverOverlay.innerHTML =
      `<div class="px-title big">GAME OVER</div>` +
      `<div class="ov-sub">${this.player.character.name}倒下了　<span class="go-diff" style="--diff-color:${mode.color}">${mode.label}</span></div>` +
      (isNewRecord ? `<div class="go-best-new">★ NEW RECORD 新紀錄 ★</div>` : '') +
      `<div class="go-stats px-box">` +
      `<div><span>存活</span><b>${fmtTime(this.time)}</b></div>` +
      `<div><span>等級</span><b>${lv}</b></div>` +
      `<div><span>擊殺</span><b>${this.kills}</b></div>` +
      `<div><span>奶糖</span>${candyDisplay}</div>` +
      `</div>` +
      `<div class="go-candy">奶糖存款 ${res.save.candyBank}</div>` +
      `<div class="go-best">${mode.label} BEST ${fmtTime(diffRec.bestTime)}　MAX ☠ ${diffRec.bestKills}</div>` +
      `<div class="go-actions">` +
      `<button type="button" class="go-menu px-btn secondary">回主畫面</button>` +
      `<button type="button" class="go-restart px-btn">▶ 再來一局</button>` +
      `</div>`;
    this.gameOverOverlay.classList.add('visible');
  }

  /** 切換主畫面預覽的角色並動態載入快取模型（未解鎖時顯示黑色剪影且不覆寫存檔） */
  private async applyCharacter(ch: CharacterDef, unlocked = true): Promise<void> {
    this.player.character = ch;
    this.player.setSilhouette(!unlocked);
    if (unlocked) saveSelectedCharacter(ch.id);
    if (!ch.modelUrl) return;
    let model = this.charModels.get(ch.id);
    if (model === undefined) {
      model = await loadPlayerModel(ch.modelUrl, ch.modelHeight, ch.outlineDepthPush);
      this.charModels.set(ch.id, model);
    }
    if (this.player.character.id === ch.id) {
      this.player.setModel(model);
      this.player.setSilhouette(!unlocked);
      if (this.state === 'menu') this.player.setShowcasePose();
    }
  }

  /** 從主畫面按「開始遊戲」：鏡頭平滑拉遠到 55° 俯視、顯示 HUD 並開始刷怪 */
  startRun(ch?: CharacterDef, diff?: DifficultyId): void {
    if (this.state !== 'menu') return;
    if (ch) {
      this.player.character = ch;
      saveSelectedCharacter(ch.id);
    }
    this.player.setSilhouette(false);
    this.player.clearUnlockPop();
    if (diff) {
      this.difficultyId = diff;
      saveSelectedDifficulty(diff);
    }
    this.audio.unlock();
    this.titleScreen.hide();
    this.hud.setVisible(true);
    this.touchLayer.style.pointerEvents = '';
    if (!this.touchHintShown) {
      this.touchHintShown = true;
      this.setupTouchHint(this.touchLayer);
    }
    this.resetRunState(false); // 保留現有路口場景，讓鏡頭直接從主畫面特寫流暢拉遠開打
    this.rig.setMenuMode(false);
    this.state = 'playing';
  }

  /** 從結算畫面回到主畫面：顯示最新永久奶糖存款與最佳紀錄，切回 3D 特寫舞台 */
  returnToMenu(): void {
    this.releaseInputs();
    this.audio.stopBgm(0.3);
    this.levelUpModal.hide();
    this.gameOverOverlay.classList.remove('visible');
    this.pauseOverlay.classList.remove('visible');
    this.hud.setWaveWarning(false);
    this.hud.setVisible(false);
    this.touchLayer.style.pointerEvents = 'none';

    this.time = 0;
    this.kills = 0;
    this.candies = 0;
    this.enemies.reset();
    this.boulders.reset();
    this.hud.updateBossBars(this.bossBarBuf, 0);
    this.projectiles.reset();
    this.pickups.reset();
    this.particles.reset();
    this.buddy.reset();
    this.dog.reset();
    this.star.reset();
    this.milkShot.reset();
    this.fanWave.reset();
    this.orbit.reset();
    this.shockwave.reset();
    this.chain.reset();
    this.puddle.reset();
    this.progression.reset();
    this.hud.hideSynergyBanner();
    this.spawner.reset();
    this.chunks.reset();
    this.player.setShowcasePose();
    this.chunks.update(0, 0);
    // 清掉重載新地圖時剛觸發的開局刷怪，保持主畫面舞台乾淨
    this.enemies.reset();
    this.pickups.reset();
    this.spawner.reset();
    this.rig.snapMenu(0, 0);
    this.titleScreen.show(loadSave());
    this.state = 'menu';
  }

  /** 重來一局：所有系統回到初始狀態，不重新載入頁面 */
  restart(): void {
    this.titleScreen.hide();
    this.hud.setVisible(true);
    this.touchLayer.style.pointerEvents = '';
    this.resetRunState(true);
    this.rig.snap(this.player.x, this.player.z);
    this.state = 'playing';
  }

  private resetRunState(freshMap: boolean): void {
    this.time = 0;
    this.kills = 0;
    this.candies = 0;
    this.prevWaveIncoming = false;
    this.prevWavesSpawned = 0;
    this.waveRushTimer = 0;
    this.lowHpBeatTimer = 0;
    this.lowHpBeatStep = 0;
    this.zombieVoiceTimer = 1.6;
    this.bloodCounterCd = 0;
    this.player.reset();
    this.buddy.reset();
    this.dog.reset();
    this.star.reset();
    const mode = getDifficultyMode(this.difficultyId);
    this.enemies.difficulty.speedMul = mode.speedMul;
    this.enemies.difficulty.damageMul = mode.damageMul;
    this.enemies.difficulty.behemothThrowCd = mode.behemothThrowCd;
    this.boulders.damageMul = mode.damageMul;
    this.hud.setDifficulty(this.difficultyId);
    this.enemies.reset();
    this.boulders.reset();
    this.hud.updateBossBars(this.bossBarBuf, 0);
    this.projectiles.reset();
    this.pickups.reset();
    this.particles.reset();
    this.milkShot.reset();
    this.fanWave.reset();
    this.orbit.reset();
    this.shockwave.reset();
    this.chain.reset();
    this.puddle.reset();
    this.progression.reset();
    this.hud.hideSynergyBanner();
    this.projectiles.overchargeTier = 0;
    recomputeStats(this.progression.levels, this.statTargets, this.progression.specials);
    this.player.hp = this.player.maxHp;
    this.player.energy = this.player.maxEnergy;
    this.applySpecialVisuals();
    this.spawner.reset();
    if (freshMap) {
      this.chunks.reset();
      this.chunks.update(this.player.x, this.player.z); // 重新載入開局區塊 → 觸發開局刷怪
    } else {
      // 主畫面直接開打：沿用眼前已經看過的路口 seed，僅重新觸發開局周圍刷怪與補給
      const cx0 = this.chunks.currentCx;
      const cz0 = this.chunks.currentCz;
      this.chunks.retriggerActiveChunks();
      if (Number.isNaN(cx0) || Number.isNaN(cz0)) this.chunks.update(0, 0);
    }
    this.levelUpModal.hide();
    this.gameOverOverlay.classList.remove('visible');
    this.pauseOverlay.classList.remove('visible');
    this.hud.setWaveWarning(false);
    this.audio.setBgmIntensity(0);
    this.audio.setBgmDuck(false);
    this.audio.playBgm(0.4, true);
    this.audio.restart();
  }

  // ── 每幀渲染 ──
  private render = (alpha: number, frameDt: number): void => {
    const p = this.player;
    const playing = this.state === 'playing' && !this.portraitMq.matches;
    const inMenu = this.state === 'menu' && !this.portraitMq.matches;
    const a = playing ? alpha : 1;
    const dt = playing ? frameDt : 0;

    p.render(a, playing || inMenu ? frameDt : 0);
    this.buddy.render(a, dt);
    this.dog.render(a, dt);
    this.star.render(a, dt);
    this.enemies.render(a, dt, p.viewX, p.viewZ, this.rig);
    this.boulders.render(a, dt, this.enemies);
    this.pickups.render(a, dt);
    this.projectiles.render(a);
    this.fanWave.render();
    this.orbit.render(a, p.viewX, p.viewZ);
    this.shockwave.render(p.viewX, p.viewZ, dt);
    this.chain.render(dt, p.viewX, p.viewZ);
    this.puddle.render();
    // 奔跑時腳後方揚起一團團塵土；腎上腺素時換成紅色發光殘影
    const adrenaline = this.progression.specials.has('adrenaline');
    if (p.running && playing) {
      this.dustTimer -= dt;
      if (this.dustTimer <= 0) {
        const bx = p.viewX - p.moveX * 0.35;
        const bz = p.viewZ - p.moveZ * 0.35;
        this.audio.footstep(adrenaline);
        if (adrenaline) {
          this.dustTimer = 0.04;
          this.particles.adrenalineTrail(bx, bz);
        } else {
          this.dustTimer = 0.07;
          this.particles.dust(bx, bz);
        }
      }
    }
    // 腎上腺素心跳：每 0.8 秒「咚咚」兩下光環＋心跳聲（奔跑時跳快一點）
    if (adrenaline && playing) {
      this.beatTimer -= dt;
      if (this.beatTimer <= 0) {
        const first = this.beatStep === 0;
        this.particles.adrenalineBeat(p.viewX, p.viewZ, first);
        this.audio.heartbeat(first, 'adrenaline');
        this.beatStep = first ? 1 : 0;
        this.beatTimer = first ? 0.16 : p.running ? 0.5 : 0.64;
      }
    }
    // 低血量心跳：沒開腎上腺素且血量 < 30% 時，配合畫面紅框 1.1s 節奏
    const lowHp = !adrenaline && p.hp > 0 && p.hp / p.maxHp < CONFIG.player.lowHpRatio;
    if (lowHp && playing) {
      this.lowHpBeatTimer -= dt;
      if (this.lowHpBeatTimer <= 0) {
        const first = this.lowHpBeatStep === 0;
        this.audio.heartbeat(first, 'lowhp');
        this.lowHpBeatStep = first ? 1 : 0;
        this.lowHpBeatTimer = first ? 0.24 : 0.86;
      }
    } else {
      this.lowHpBeatTimer = 0.2;
      this.lowHpBeatStep = 0;
    }
    this.hud.setAdrenaline(adrenaline && this.state === 'playing', p.running);
    this.particles.update(playing || inMenu ? frameDt : 0);
    this.rig.update(p.viewX, p.viewZ, p.moveX, p.moveZ, p.running, frameDt);
    this.moveStick.setVisual(p.running, p.exhausted);
    this.aimStick.setFiring(this.firingNow && playing);
    if (__ENABLE_DEBUG__ && this.debugRing) this.debugRing.position.set(p.viewX, 0.04, p.viewZ);

    this.renderer.render(this.scene, this.rig.camera);

    this.hud.update(p, this.time, this.kills, this.candies, this.progression.level, this.progression.xpFrac);
    this.hud.updateSpecials(this.progression.specials);
    this.hud.setWaveWarning(this.state === 'playing' && this.spawner.waveIncoming);
    // 投影視野內巨石巨屍的頭頂精簡像素血條
    let bossBarN = 0;
    if (this.state === 'playing' || this.state === 'paused' || this.state === 'levelup') {
      const en = this.enemies;
      const barY = CONFIG.enemy.modelHeight * CONFIG.enemy.kinds[BEHEMOTH].scale + 0.45;
      for (let i = 0; i < en.count && bossBarN < this.bossBarBuf.length; i++) {
        if (en.kind[i] !== BEHEMOTH || en.hp[i] <= 0) continue;
        en.getRenderPos(i, a, this.bossPosTmp);
        if (!this.rig.isOnScreen(this.bossPosTmp.x, this.bossPosTmp.z, 0.08)) continue;
        this.rig.toScreen(this.bossPosTmp.x, barY, this.bossPosTmp.z, this.screenPt);
        const slot = this.bossBarBuf[bossBarN++];
        slot.x = this.screenPt.x;
        slot.y = this.screenPt.y;
        slot.frac = en.hp[i] / Math.max(1, en.maxHp[i]);
        slot.throwing = en.bState[i] === BH_WINDUP;
      }
    }
    this.hud.updateBossBars(this.bossBarBuf, bossBarN);
    if (__ENABLE_DEBUG__ && this.debug) {
      this.debug.update(frameDt, this.renderer, () => {
        const c = this.chunks;
        const en = this.enemies;
        const s = this.spawner.stats;
        const fx = this.progression.specials;
        return (
          `state ${this.state}  pos ${p.x.toFixed(1)}, ${p.z.toFixed(1)}  hp ${p.hp.toFixed(0)}\n` +
          `move ${p.running ? 'RUN' : p.moving ? 'walk' : 'idle'}${p.exhausted ? ' (exhausted)' : ''}  energy ${p.energy.toFixed(1)}\n` +
          `zombies ${en.count}/${en.max}  wander ${en.countByState(WANDER)}  chase ${en.countByState(CHASE)}\n` +
          `spawn chunk ${s.chunkSpawned} wave ${s.waveSpawned}  next wave ${this.spawner.secondsToWave.toFixed(0)}s\n` +
          `culled ${s.culled}  despawned ${s.despawned}  full-skip ${s.skippedFull}\n` +
          `bullets ${this.projectiles.count}  xp ${this.progression.xp.toFixed(1)}/${this.progression.xpToNext()} (×${p.stats.xpMul.toFixed(2)})\n` +
          `pickups heart ${this.pickups.countOf(HEAL)}  bolt ${this.pickups.countOf(ENERGY)}  candy ${this.pickups.countOf(CANDY)}  (run ${this.candies})\n` +
          `chunkMax ${this.diff.chunkMax.toFixed(1)}  wave ${Math.round(this.diff.wave)}  hp× ${this.diff.hpMul.toFixed(2)}  runner ${Math.round(this.diff.runner * 100)}%  tanks ${Math.floor(this.diff.tanks)}  behemoth ${en.countByKind(BEHEMOTH)}\n` +
          `chunk (${c.currentCx}, ${c.currentCz})  road ${c.currentRoadLabel}  seed ${c.seed.toString(16).padStart(8, '0')}  active ${c.activeCount}  pooled ${c.pooledCount}\n` +
          `gold ${fx.ownedGold.join(',') || '-'}  adrenaline ${fx.timers.adrenaline.toFixed(1)}s  berserk ${fx.timers.berserk.toFixed(1)}s  shot ${this.milkShot.stats.damage.toFixed(1)}dmg / ${this.milkShot.stats.interval.toFixed(3)}s${fx.force ? `  next: ${fx.force}` : ''}\n` +
          `[Z] zoom ${this.debugZoom ? 'ON' : 'off'}  [M] map ${c.isDebugVisual ? 'GREYBOX' : 'textured'}  [I] invincible ${this.debugInvincible ? 'ON' : 'off'}  [K] +50 zombies  [H] +behemoth  [L] level up  [P] pickups  [G]/[R] next gold/red`
        );
      });
    }
  };

  // ── 除錯工具（?debug） ──
  private setupDebug(): void {
    if (!__ENABLE_DEBUG__) return;
    this.debugInvincible = true; // 除錯模式預設不扣血
    // 發現範圍：圈內的殭屍會開始追
    const R = CONFIG.enemy.detectRadius;
    this.debugRing = new THREE.Mesh(
      new THREE.RingGeometry(R - 0.08, R + 0.08, 96).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xff5252, transparent: true, opacity: 0.5, depthWrite: false }),
    );
    this.scene.add(this.debugRing);

    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyZ') this.setDebugZoom(!this.debugZoom);
      if (e.code === 'KeyM') this.chunks.setDebugVisual(!this.chunks.isDebugVisual);
      if (e.code === 'KeyI') this.debugInvincible = !this.debugInvincible;
      if (e.code === 'KeyK') this.debugSpawnRing(50);
      if (e.code === 'KeyH') this.debugSpawnBehemoth();
      if (e.code === 'KeyP') {
        // 在奶蛙前方放一顆愛心、一顆閃電、一撮奶糖
        this.pickups.spawn(HEAL, this.player.x - 2.5, this.player.z - 3);
        this.pickups.spawn(ENERGY, this.player.x + 2.5, this.player.z - 3);
        this.pickups.spawnCandies(5, this.player.x, this.player.z - 4.5, 1.2);
      }
      // 下一次升級保證出現金卡／紅卡
      if (e.code === 'KeyG') this.progression.specials.force = 'gold';
      if (e.code === 'KeyR') this.progression.specials.force = 'red';
      // 直接召喚粉色夥伴
      if (e.code === 'KeyB' && !this.buddy.active) {
        this.progression.specials.take(GOLD_SPECIALS.find((d) => d.id === 'buddy')!);
        this.summonBuddy();
      }
      // 直接召喚黃色小狗
      if (e.code === 'KeyN' && !this.dog.active) {
        this.progression.specials.take(GOLD_SPECIALS.find((d) => d.id === 'dog')!);
        this.summonDog();
      }
      // 直接召喚白金之蛙
      if (e.code === 'KeyJ' && !this.star.active) {
        this.progression.specials.take(GOLD_SPECIALS.find((d) => d.id === 'star')!);
        this.summonStar();
      }
      if (e.code === 'KeyL' && this.state === 'playing') {
        this.progression.addXp(this.progression.xpToNext() - this.progression.xp);
      }
    });
  }

  /** 金卡「奶粉！」：粉色夥伴在奶蛙身邊閃光出場 */
  private summonBuddy(): void {
    const p = this.player;
    this.buddy.spawn(p.x, p.z, this.chunks);
    const b = this.buddy.body;
    this.particles.sparkle(b.x, 1.0, b.z, CONFIG.specialUpgrades.buddy.color);
    this.particles.sparkle(b.x, 0.5, b.z, 0xffffff);
  }

  /** 金卡「奶狗！」：黃色小狗閃光出場 */
  private summonDog(): void {
    const p = this.player;
    this.dog.spawn(p.x, p.z, this.chunks);
    this.particles.sparkle(this.dog.x, 0.6, this.dog.z, CONFIG.specialUpgrades.dog.color);
    this.particles.sparkle(this.dog.x, 0.3, this.dog.z, 0xffffff);
    this.audio.dogBark();
  }

  /** 金卡「白金之蛙」：替身在奶蛙背後閃光出場 */
  private summonStar(): void {
    this.star.spawn(this.player, this.chunks);
    this.particles.sparkle(this.star.x, 1.2, this.star.z, CONFIG.specialUpgrades.star.color);
    this.particles.sparkle(this.star.x, 0.6, this.star.z, 0xffffff);
  }

  /** 特殊卡的外觀：狙擊拉長曳光、狂暴把曳光染紅 */
  private applySpecialVisuals(): void {
    const fx = this.progression.specials;
    const pr = this.projectiles;
    pr.tracerLen = fx.has('sniper') ? CONFIG.specialUpgrades.sniper.tracerLen : 1;
    const red = fx.has('berserk');
    pr.tintG = red ? 0.45 : 1;
    pr.tintB = red ? 0.4 : 1;
  }

  /** 除錯用：在玩家前方約 11m 空地生出一隻巨石巨屍 */
  debugSpawnBehemoth(): void {
    if (!__ENABLE_DEBUG__) return;
    const p = this.player;
    const rad = CONFIG.enemy.radius * CONFIG.enemy.kinds[BEHEMOTH].scale + 0.3;
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      const x = p.x + Math.sin(a) * 11;
      const z = p.z - Math.cos(a) * 11;
      if (!this.chunks.isBlocked(x, z, rad)) {
        if (this.enemies.spawn(x, z, CHASE, Math.max(2.2, this.diff.hpMul), BEHEMOTH, true)) this.audio.behemothRoar();
        return;
      }
    }
  }

  /** 壓力測試：在奶蛙周圍一圈生出 n 隻追擊中的殭屍 */
  debugSpawnRing(n: number): void {
    if (!__ENABLE_DEBUG__) return;
    const p = this.player;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + Math.random() * 0.1;
      let d = 22 + Math.random() * 6;
      let x = p.x + Math.sin(a) * d;
      let z = p.z + Math.cos(a) * d;
      for (let t = 0; t < 6 && this.chunks.isBlocked(x, z, CONFIG.enemy.radius + 0.2); t++) {
        d += 1.5;
        x = p.x + Math.sin(a) * d;
        z = p.z + Math.cos(a) * d;
      }
      if (!this.chunks.isBlocked(x, z, CONFIG.enemy.radius + 0.2)) {
        this.enemies.spawn(x, z, CHASE, this.diff.hpMul);
      }
    }
  }

  private setDebugZoom(on: boolean): void {
    if (!__ENABLE_DEBUG__) return;
    this.debugZoom = on;
    this.rig.setZoom(on ? 4 : 1);
    this.chunks.setRenderAllChunks(on);
    const r = CONFIG.render;
    this.scene.fog = on ? null : new THREE.Fog(r.background, r.fogNear, r.fogFar);
  }

  /** 游標 → 世界座標的瞄準點；成功時寫入 this.aimPoint */
  private computeAim(): boolean {
    if (!this.mouse.hasPosition) return false;
    this.ndc.set((this.mouse.x / window.innerWidth) * 2 - 1, -(this.mouse.y / window.innerHeight) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.rig.camera);
    return this.raycaster.ray.intersectPlane(this.aimPlane, this.aimPoint) !== null;
  }

  private onResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const maxDpr = window.matchMedia('(pointer: coarse)').matches
      ? CONFIG.render.mobileMaxPixelRatio
      : CONFIG.render.maxPixelRatio;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, maxDpr));
    this.renderer.setSize(w, h);
    this.rig.setAspect(w / h);
  };

  private createOverlay(id: string, html: string): HTMLElement {
    const el = document.createElement('div');
    el.id = id;
    el.className = 'overlay';
    el.innerHTML = html;
    this.root.appendChild(el);
    return el;
  }
}
