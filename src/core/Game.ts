import * as THREE from 'three';
import { CONFIG } from '../config';
import { Loop } from './Loop';
import { PlayerSlot } from './PlayerSlot';
import { ParticleSystem } from '../entities/ParticleSystem';
import { ProjectileSystem } from '../entities/ProjectileSystem';
import { BEHEMOTH, BH_WINDUP, CHASE, EGG, EnemySystem, isBossKind, PURGED, RUNNER, TANK, WANDER } from '../entities/EnemySystem';
import { BOSS_TYPES, type BossBar } from '../entities/BossSystem';
import { GeneratorSystem, type GeneratorHooks } from '../entities/GeneratorSystem';
import { GeneratorHud } from '../ui/GeneratorHud';
import { BoulderHazardSystem } from '../entities/BoulderHazardSystem';
import { CANDY, ENERGY, HEAL, PickupSystem, type PickupType } from '../entities/PickupSystem';
import { clonePlayerModel, loadPlayerModel, type PlayerModel } from '../entities/PlayerModel';
import { Player } from '../entities/Player';
import type { ZombieModelSet } from '../entities/ZombieModels';
import type { Choice } from '../systems/Progression';
import { recomputeStats } from '../systems/Abilities';
import { getCharacter, type CharacterDef } from '../systems/Characters';
import {
  loadSave,
  recordClear,
  recordMultiplayerCandies,
  recordRunResult,
  saveSelectedCharacter,
  saveSelectedDifficulty,
  unlockCharacterWithCandy,
} from '../systems/SaveData';
import { GOLD_SPECIALS } from '../systems/Specials';
import { LevelUpModal } from '../ui/LevelUpModal';
import { TitleScreen } from '../ui/TitleScreen';
import { VolumePanel } from '../ui/VolumePanel';
import { CameraRig } from '../world/CameraRig';
import { ChunkManager } from '../world/ChunkManager';
import { FlowField } from '../world/FlowField';
import type { BuildingModelSet } from '../world/BuildingModels';
import type { VehicleModelSet } from '../world/VehicleModels';
import { SpatialHash } from '../systems/SpatialHash';
import { Spawner } from '../systems/Spawner';
import { BossDirector, type BossHooks } from '../systems/BossDirector';
import { BossHud } from '../ui/BossHud';
import { SoundEngine } from '../systems/Audio';
import { createDifficulty, difficultyAt, getDifficultyMode, type DifficultyId } from '../systems/Difficulty';
import { Joystick } from '../input/Joystick';
import { Keyboard } from '../input/Keyboard';
import { Mouse } from '../input/Mouse';
import { createIntent } from '../input/MoveIntent';
import { Hud } from '../ui/Hud';
import { DebugPanel } from '../ui/DebugPanel';
import { Lobby } from '../ui/Lobby';
import { TeamIndicators, type TeamMember } from '../ui/TeamIndicators';
import { colorHex, type LobbyState, type Session } from '../net/Session';
import {
  PF_AIMING,
  PF_CHOOSING,
  PF_DOWNED,
  PF_MOVING,
  PF_OFFLINE,
  PF_RUNNING,
  SnapshotData,
  SnapshotWriter,
  createClientState,
  createPlayerState,
  decodeClientState,
  encodeClientState,
  type ClientState,
} from '../net/Protocol';

export type GameState = 'menu' | 'playing' | 'paused' | 'levelup' | 'gameover' | 'victory';

/** 多人模式：隊友在這台裝置上的替身 */
interface RemoteMate {
  slot: number;
  name: string;
  /** #rrggbb */
  color: string;
  player: Player;
  online: boolean;
  level: number;
  kills: number;
  hpFrac: number;
  /** 剛救起來的保護時間（忽略還寫著倒地的舊狀態） */
  reviveGuard: number;
}

/** 多人結算表的一列 */
interface MpResultRow {
  slot: number;
  name: string;
  color: string;
  kills: number;
  level: number;
  downs: number;
  revives: number;
}

/** 狂暴時的槍口火光顏色 */
const BERSERK_MUZZLE = 0xff6a5a;

function fmtTime(sec: number): string {
  const s = Math.floor(sec);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export class Game {
  state: GameState = 'menu';
  private time = 0;
  private touchHintShown = false;
  private readonly charModels = new Map<string, PlayerModel | null>();

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly rig: CameraRig;
  private readonly chunks: ChunkManager;
  /** 所有玩家（單人模式只有一個）；local = 這台裝置操作的玩家 */
  private readonly slots: PlayerSlot[] = [];
  private readonly local: PlayerSlot;
  private readonly particles: ParticleSystem; // 2D 卡通特效（命中、死亡、槍口火光、揚塵、閃光）
  private dustTimer = 0;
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
  /** 下方 Boss 血條（雙生屍兩條） */
  private readonly bossBars: BossBar[] = [
    { name: '', frac: 0, angry: false },
    { name: '', frac: 0, angry: false },
  ];
  /** Boss 與通關（目前只有單人模式） */
  private readonly boss: BossDirector;
  private readonly bossHud: BossHud;
  /** 發電機（單人）：修好升一級 */
  private readonly generators: GeneratorSystem;
  private readonly genHud: GeneratorHud;
  private readonly genPt = { x: 0, z: 0 };
  private readonly genHooks: GeneratorHooks = {
    start: (x, z) => {
      this.spawner.startGenWave(x, z, this.diff, CONFIG.generator.waveMul);
      this.genStartFx();
      if (this.mode === 'host') this.session?.send({ t: 'gen', e: 'start' });
    },
    repaired: (x, z) => {
      this.spawner.stopGenWave();
      this.genDoneFx(x, z);
      if (this.mode === 'host') this.session?.send({ t: 'gen', e: 'done', x: Math.round(x * 10) / 10, z: Math.round(z * 10) / 10 });
    },
    spark: (x, z) => this.particles.sparkle(x, 2.0, z, 0xffb347),
  };
  private genStartFx(): void {
    this.audio.waveWarning();
  }
  /** 修好：每個人都升一級 */
  private genDoneFx(x: number, z: number): void {
    this.particles.sparkle(x, 1.4, z, 0xffd23f);
    this.particles.sparkle(x, 2.4, z, 0xfff2a8);
    this.rig.addTrauma(0.2);
    this.local.progression.grantLevel();
  }
  /** 縮圈期間：距離下一批四面八方的殭屍還有幾秒 */
  private shrinkTimer = 0;
  /** 房主：Boss／發電機畫面多久送一次 */
  private bossNetTimer = 0;
  /** 多人：Boss 血量的人數倍率（已除掉 hpMul） */
  private bossTeamMul = 1;
  /** Boss 演出（不轉送的本機版本；隊友收到房主的事件時呼叫） */
  private bossFx!: BossHooks;
  private readonly onlineBuf: Player[] = [];
  /** 線上的玩家（斷線的人不算進毒圈、不會被 Boss 鎖定） */
  private onlinePlayers(): readonly Player[] {
    const b = this.onlineBuf;
    b.length = 0;
    for (const q of this.players) if (this.isOnline(q)) b.push(q);
    return b.length > 0 ? b : this.players;
  }
  private readonly bossHooks: BossHooks;
  /** 打倒最後一隻 Boss 後，過幾秒才跳通關畫面（讓爆炸演出播完） */
  private victoryDelay = 0;
  /** 暴擊數字太多時節流（上一次顯示的時間） */
  private lastCritText = 0;
  private readonly pickups: PickupSystem;
  private readonly screenPt = { x: 0, y: 0 };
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
  private readonly volumePanel: VolumePanel;
  private readonly debug: DebugPanel;
  private readonly pauseOverlay: HTMLElement;
  private readonly gameOverOverlay: HTMLElement;
  private readonly levelUpModal: LevelUpModal;
  private readonly portraitMq = window.matchMedia('(orientation: portrait) and (pointer: coarse)');

  // 除錯
  private debugZoom = false;
  private debugInvincible = false; // ?debug 時預設開啟（見 setupDebug），按 I 切換
  private debugRing: THREE.Mesh | null = null;

  private readonly loop: Loop;

  // ── 多人模式 ──
  /** sp = 單人；host = 房主（殭屍、刷怪、補給都在這台算）；client = 隊友（跟著房主的快照） */
  private mode: 'sp' | 'host' | 'client' = 'sp';
  private session: Session | null = null;
  private readonly lobby: Lobby;
  private readonly team: TeamIndicators;
  private mySlot = 0;
  /** 所有玩家（自己在第 0 個，後面是隊友的替身）；殭屍、刷怪、補給都看這個 */
  private players: Player[] = [];
  private readonly remotes = new Map<number, RemoteMate>();
  private members: TeamMember[] = [];
  private readonly mpStats = new Map<number, { kills: number; downs: number; revives: number; level: number; candies: number }>();
  private snapTimer = 0;
  private stateTimer = 0;
  private contactTimer = 0;
  private lastContactJson = '';
  private snapSeq = 0;
  private lastSnapSeq = -1;
  private hasSnap = false;
  private readonly snapWriter = new SnapshotWriter();
  private readonly snapData = new SnapshotData();
  private readonly clientState = createClientState();
  private readonly netPS = createPlayerState();
  private outHits: number[] = [];
  private outSlows: number[] = [];
  private outStuns: number[] = [];
  private readonly outShots: number[] = [];
  private outShotTimer = 0;
  private killBatch: number[] = [];
  private readonly inbox: Array<{ slot: number; msg: Record<string, unknown> }> = [];
  private hostPaused = false;
  private lvTimer = 0;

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

    const isDebug = new URLSearchParams(location.search).has('debug');
    this.rig = new CameraRig(window.innerWidth / window.innerHeight);
    this.chunks = new ChunkManager(this.scene, isDebug, vehicleModels, buildingModels);
    this.particles = new ParticleSystem(this.scene);
    this.projectiles = new ProjectileSystem(this.scene);
    this.enemies = new EnemySystem(this.scene, zombieModels);
    this.local = new PlayerSlot(this.scene, playerModel, initChar, buddyBaseModel);
    this.slots.push(this.local);
    this.players = [this.local.player];
    this.boulders = new BoulderHazardSystem(this.scene);
    // 巨石巨屍拋石：房主那邊發生時也轉給隊友（每台各自算自己有沒有被砸到）
    this.enemies.onBehemothWindup = (id, x, z, tx, tz, wt, ft) => {
      this.boulders.startWindup(id, x, z, tx, tz, wt, ft);
      this.audio.behemothRoar();
      if (this.mode === 'host') this.session?.send({ t: 'bh', e: 'w', a: [id, x, z, tx, tz, wt, ft] });
    };
    this.enemies.onBehemothRelease = (id, sx, sy, sz, tx, tz, ft) => {
      this.boulders.releaseThrow(id, sx, sy, sz, tx, tz, ft);
      this.audio.boulderThrow();
      if (this.mode === 'host') this.session?.send({ t: 'bh', e: 'r', a: [id, sx, sy, sz, tx, tz, ft] });
    };
    this.enemies.onBehemothCancel = (id) => {
      this.boulders.cancelWindup(id);
      if (this.mode === 'host') this.session?.send({ t: 'bh', e: 'c', a: [id] });
    };
    this.pickups = new PickupSystem(this.scene, this.chunks); // 要在第一次 chunks.update 之前建立
    this.hash = new SpatialHash(this.enemies.max);
    // Spawner 要在第一次 chunks.update 之前建立，才收得到開局周圍區塊的事件
    this.spawner = new Spawner(this.chunks, this.enemies, this.rig, this.flow);
    this.boss = new BossDirector(this.scene);
    this.generators = new GeneratorSystem(this.scene, this.chunks, this.flow);
    this.chunks.update(this.local.player.x, this.local.player.z);
    // 主畫面階段先清空刷出的殭屍與補給，保留乾淨的暗夜街景舞台
    this.enemies.reset();
    this.pickups.reset();
    this.spawner.reset();
    this.local.player.setShowcasePose();
    this.rig.snapMenu(this.local.player.x, this.local.player.z);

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
    this.bossHud = new BossHud(root);
    this.genHud = new GeneratorHud(root);
    const bossFx: BossHooks = {
      announce: () => {
        this.bossHud.announce('⚠ Boss 來襲', '前往安全區！', 3.6);
        this.audio.waveWarning();
      },
      halfway: () => {}, // 不顯示文字：毒圈與倒數看得出來
      countdown: (n) => {
        this.bossHud.countdown(n);
        this.audio.heartbeat(true, 'lowhp');
      },
      spawned: (name, slot) => {
        this.bossHud.intro(name, `BOSS ${slot + 1} / ${CONFIG.boss.count}`);
        this.audio.behemothRoar();
        this.audio.waveSpawn();
        this.rig.addTrauma(0.55);
      },
      enraged: (name) => {
        this.bossHud.announce(`${name} 狂暴了！`, '', 2);
        this.audio.behemothRoar();
        this.rig.addTrauma(0.35);
      },
      grief: (name) => {
        this.bossHud.announce(`${name} 悲憤了！`, '', 2);
        this.audio.behemothRoar();
        this.rig.addTrauma(0.4);
      },
      impact: (x, z, r, strength) => {
        this.particles.boulderSmash(x, z, r);
        this.rig.addTrauma(strength);
        this.audio.boulderImpact();
      },
      roar: () => this.audio.behemothRoar(),
      hatch: (x, z) => {
        this.particles.death(x, z);
        this.audio.zombieDeath(false);
      },
      stunned: () => this.bossHud.announce('暈眩！', '', 1.4, 'good'),
      defeated: (slot, cleared) => {
        // 每個人自己的獎勵：最後一隻 = 奶糖直接入袋；其他 = 保底升一級，而且這次一定有一張金卡（金卡全拿過就沒有）
        const prog = this.local.progression;
        if (cleared) {
          this.local.candies += CONFIG.boss.rewardCandies;
          this.bossHud.announce('通關！', '', 2.4, 'good');
          this.victoryDelay = 2.4;
        } else {
          prog.specials.force = 'gold';
          prog.addXp(Math.max(1, prog.xpToNext() - prog.xp));
          this.bossHud.announce(`擊倒 Boss！ ${slot + 1} / ${CONFIG.boss.count}`, '', 2.4, 'good');
        }
        this.audio.levelUp('gold');
        this.audio.shockwave();
        this.rig.addTrauma(0.5);
      },
    };
    this.bossFx = bossFx;
    // 房主：本機演出之後，同一個事件轉送給隊友（隊友收到後呼叫 bossFx 同名函式）
    const wrapped = {} as Record<string, (...a: unknown[]) => void>;
    for (const k of Object.keys(bossFx)) {
      const f = (bossFx as unknown as Record<string, (...a: unknown[]) => void>)[k];
      wrapped[k] = (...a: unknown[]) => {
        f(...a);
        if (this.mode === 'host') {
          const r = a.map((v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v));
          this.session?.send({ t: 'boss', e: k, a: r });
        }
      };
    }
    this.bossHooks = wrapped as unknown as BossHooks;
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
    // 音量設定：主畫面、遊戲中共用；單人遊戲中打開會先暫停
    this.volumePanel = new VolumePanel(root);
    this.volumePanel.onBgm = (v) => {
      this.audio.setBgmLevel(v);
      syncAudioUi();
    };
    this.volumePanel.onSfx = (v) => {
      this.audio.setSfxLevel(v);
      syncAudioUi();
    };
    this.volumePanel.onSfxPreview = () => this.audio.uiClick();
    const openVolume = (): void => {
      if (this.state === 'playing' && this.mode === 'sp') this.pause();
      this.volumePanel.show(this.audio.bgmLevel, this.audio.sfxLevel);
    };
    this.hud.onOpenVolume = openVolume;
    this.titleScreen.onOpenVolume = openVolume;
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
        this.local.player.playUnlockPop();
        this.particles.characterUnlock(this.local.player.x, this.local.player.z, accentHex);
      }
      return updated;
    };
    this.titleScreen.onStart = (ch, diff) => this.startRun(ch, diff);
    this.titleScreen.onMultiplayer = () => this.openLobby();
    this.titleScreen.show(save);
    this.lobby = new Lobby(root, save);
    this.lobby.onBack = () => this.titleScreen.show(loadSave());
    this.lobby.onCharacter = (ch) => void this.applyCharacter(ch, true);
    this.lobby.onClick = () => this.audio.cardHover();
    this.lobby.onGameStart = (s, seed, lobby) => this.startMp(s, seed, lobby);
    this.team = new TeamIndicators(root);
    // 自己射出的子彈也讓隊友看到（只有外觀）
    this.projectiles.netOut = (x, z, vx, vz, life) => {
      if (this.mode !== 'sp') this.outShots.push(x, z, vx, vz, life);
    };
    // 受傷特效：鏡頭震動（傷害越大晃越大，連續挨打會疊加）＋畫面四周暗紅一閃＋受傷音效
    this.local.player.onHurt = (amount) => {
      this.rig.addTrauma((CONFIG.camera.hurtTrauma * amount) / 10);
      this.hud.hurtFlash(0.4 + amount / 20);
      this.audio.hurt(amount);
    };
    this.levelUpModal = new LevelUpModal(root);
    this.levelUpModal.onHover = () => this.audio.cardHover();
    this.debug = new DebugPanel(root);
    if (this.debug.enabled) this.setupDebug();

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
      else if (el.closest('.go-room')) this.hostBackToRoom();
      else if (el.closest('.go-leave')) this.leaveMp();
    });
    window.addEventListener('keydown', (e) => {
      if ((this.state === 'gameover' || this.state === 'victory') && this.mode === 'sp' && (e.code === 'Enter' || e.code === 'Space')) {
        this.restart();
      }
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
    for (const s of this.slots) s.setVisibleForPrecompile(true);
    this.boulders.setVisibleForPrecompile(true);
    this.renderer.compile(this.scene, this.rig.camera);
    for (const s of this.slots) s.setVisibleForPrecompile(false);
    this.boulders.setVisibleForPrecompile(false);

    this.loop = new Loop(this.step, this.render);
  }

  start(): void {
    this.loop.start();
  }

  pause(): void {
    // 多人：隊友不能暫停（房主那邊照常進行）；房主暫停 = 大家一起停
    if (this.state !== 'playing' || this.mode === 'client') return;
    if (this.mode === 'host') this.session?.send({ t: 'pause', on: true });
    this.state = 'paused';
    this.releaseInputs();
    this.audio.setBgmDuck(true);
    this.audio.pause(true);
    this.pauseOverlay.classList.add('visible');
  }

  resume(): void {
    if (this.state !== 'paused') return;
    if (this.mode === 'host') this.session?.send({ t: 'pause', on: false });
    this.state = 'playing';
    this.audio.setBgmDuck(false);
    this.audio.pause(false);
    this.pauseOverlay.classList.remove('visible');
  }

  // ── 固定步長邏輯 ──
  private step = (dt: number): void => {
    if (this.state !== 'playing' || this.portraitMq.matches) return;
    const t0 = performance.now();
    if (this.mode === 'client') {
      this.stepClient(dt);
      if (this.debug.enabled) this.debug.addStepTime(performance.now() - t0);
      return;
    }
    const p = this.local.player;
    const en = this.enemies;
    const mp = this.mode === 'host';
    if (mp) this.hostReceive(dt);
    difficultyAt(this.time, this.diff, this.difficultyId);
    if (mp) this.applyTeamScaling();
    // Boss（單人＋多人房主；隊友端跟著房主的畫面）
    const bossOn = CONFIG.boss.enabled;
    const live = mp ? this.onlinePlayers() : this.players;
    const bossHp = this.diff.hpMul * (mp ? this.bossTeamMul : 1);

    // 1. 用目前位置建空間雜湊（本步的瞄準、殭屍互推、子彈判定都用它）
    this.hash.build(en.x, en.z, en.count);

    // 2. 輸入與瞄準：手機 = 左搖桿移動 + 右搖桿瞄準射擊；電腦 = 鍵盤移動 + 滑鼠左鍵射擊
    this.readInput();

    // 3. 紅卡倒數、連動效果、移動
    const lastStandMul = this.updateLocalBuffs(dt);
    const wasExhausted = p.exhausted;
    // 打倒最後一隻 Boss 之後到通關畫面之間不會再受傷
    p.godMode = this.debugInvincible || this.boss.cleared;
    const wasInsideArena = this.boss.isInside(p.x, p.z, CONFIG.player.radius);
    p.update(dt, this.intent, this.chunks);
    if (bossOn) this.boss.constrainPlayer(p, wasInsideArena); // 空氣牆：只進不出
    this.generators.collide(p, CONFIG.player.radius);
    if (!wasExhausted && p.exhausted) this.audio.exhausted();
    if (mp) this.applyTether();
    // 區塊載入屬於遊戲邏輯（會觸發刷怪），放在邏輯步裡，不依賴畫面是否有在畫
    if (mp) this.updateChunksMulti();
    else this.chunks.update(p.x, p.z);
    const useFlow = CONFIG.enemy.flowField.enabled;
    if (useFlow) {
      if (mp) this.flow.updateMulti(dt, this.flowTargets(), this.chunks);
      else this.flow.update(dt, p.x, p.z, this.chunks);
    }
    en.attacker = this.mySlot;
    // Boss 招式（決定 Boss 這一步想怎麼走、預警與招式傷害）
    if (bossOn) this.boss.preStep(dt, live, en, this.chunks, useFlow ? this.flow : undefined, bossHp, this.bossHooks);
    en.update(dt, this.players, this.hash, this.chunks, useFlow ? this.flow : undefined);
    en.attacker = this.mySlot;
    this.boulders.update(dt, p, this.particles, {
      onImpact: () => {
        this.rig.addTrauma(CONFIG.behemoth.impactTrauma);
        this.audio.boulderImpact();
      },
    });
    if (bossOn) this.boss.update(dt, live, p, en, this.chunks, bossHp, this.bossHooks);
    this.localContactFx(lastStandMul);
    if (!p.downed) this.stepLocalWeapons(dt);

    // 4. 刷怪（新殭屍不在本步的雜湊裡，下一步才參與判定）
    // Boss 戰期間（到通關畫面為止）完全不刷殭屍
    this.spawner.spawnPaused = bossOn && (this.boss.fighting || this.boss.cleared);
    this.spawner.update(dt, this.time, this.players, this.diff);
    if (this.spawner.waveIncoming && !this.prevWaveIncoming) {
      this.audio.waveWarning();
      if (mp) this.session?.send({ t: 'wave', e: 'warn' });
    }
    this.prevWaveIncoming = this.spawner.waveIncoming;
    if (this.spawner.wavesSpawned > this.prevWavesSpawned) {
      this.prevWavesSpawned = this.spawner.wavesSpawned;
      this.onWaveSpawned(this.spawner.lastWaveHadBehemoth);
      if (mp) this.session?.send({ t: 'wave', e: 'spawn', bh: this.spawner.lastWaveHadBehemoth });
    }
    this.updateBgmIntensity(dt, this.spawner.waveIncoming);
    // 縮圈期間：一開始就先來一批，之後每隔幾秒四面八方再來一批
    if (bossOn && this.boss.phase === 'warn') {
      this.shrinkTimer -= dt;
      if (this.shrinkTimer <= 0) {
        this.shrinkTimer = CONFIG.boss.shrinkEvery;
        this.spawner.spawnShrinkRing(live, this.diff, CONFIG.boss.shrinkMul);
      }
    } else this.shrinkTimer = 0;
    // 發電機：縮圈期間照常生成與修理，Boss 登場（縮到底）後才停
    this.generators.update(dt, this.time, live, this.boss.phase === 'idle' || this.boss.phase === 'warn', this.genHooks);
    this.spawner.genHold = this.generators.repairing?.hold ?? false;
    this.generators.tickFx(dt, p.x, p.z, this.genHooks);
    // 房主：每秒 10 次把 Boss／毒圈／發電機的畫面送給隊友
    if (mp) {
      this.bossNetTimer -= dt;
      if (this.bossNetTimer <= 0) {
        this.bossNetTimer = 0.1;
        this.session?.send({ t: 'bv', b: this.boss.netView(), g: this.generators.netView() });
      }
    }

    // 5. 子彈與扇形光波：移動 → 判定 → 發射新的
    this.stepShooting(dt, lastStandMul);

    // 殭屍低吼：趁空間雜湊編號還穩定時抽一隻附近的殭屍發聲（全域單聲道排程，不吃效能）
    this.updateZombieVoices(dt);

    // 6. 死亡與清除（統一在這裡刪除，前面的編號才穩定）
    const fx = this.local.progression.specials;
    const ls = fx.has('lifesteal') ? CONFIG.specialUpgrades.lifesteal : null;
    let stolen = 0;
    let purgeFx = 0;
    for (let i = en.count - 1; i >= 0; i--) {
      if (en.hp[i] <= 0 && en.lastHitBy[i] === PURGED) {
        // 被毒圈清掉：只冒一點綠煙（數量太多就不每隻都演），不算擊殺、不給經驗、不掉寶
        if (purgeFx++ < 40) this.particles.sparkle(en.x[i], 1.0, en.z[i], 0x7dff5a);
        en.remove(i);
        continue;
      }
      if (en.hp[i] <= 0) {
        const kind = en.kind[i];
        const isTank = kind === TANK;
        const isBehemoth = kind === BEHEMOTH;
        const isBoss = isBossKind(kind);
        const isHeavy = isTank || isBehemoth || isBoss;
        // 屍母孵出來的殭屍：照算擊殺，但不給經驗
        const xpKind = en.noXp[i] ? 0 : CONFIG.enemy.kinds[kind].xp;
        // 擊殺與經驗算給最後打中的人（單人模式永遠是自己）
        const by = en.lastHitBy[i];
        let killerHpFrac = p.hp / p.maxHp;
        if (by === this.mySlot) {
          this.local.kills++;
          // 金卡「吸血」：回復最大血量的一定比例（坦克／巨石巨屍比較多）
          if (ls) stolen += isBehemoth || isBoss ? ls.behemothHealPct : isTank ? ls.tankHealPct : ls.healPct;
          // 殺死直接拿經驗（巨石巨屍給 25 XP；「大胃王」有加成）
          if (xpKind > 0) this.local.progression.addXp(CONFIG.enemy.xp * xpKind * p.stats.xpMul);
        } else {
          const r = this.remotes.get(by);
          if (r) killerHpFrac = r.hpFrac;
          // 多人助攻經驗：非尾刀且未倒地可拿部分經驗；坦克／巨石巨屍全隊 100% 共享
          if (mp && !p.downed && xpKind > 0) {
            const share = isHeavy ? 1 : CONFIG.multiplayer.assistXpRatio;
            this.local.progression.addXp(CONFIG.enemy.xp * xpKind * share * p.stats.xpMul);
          }
        }
        // 種類 +100 = 不給經驗（隊友端看到就不加經驗）
        if (mp) this.killBatch.push(Math.round(en.x[i] * 10) / 10, Math.round(en.z[i] * 10) / 10, kind + (en.noXp[i] ? 100 : 0), by);
        this.particles.death(en.x[i], en.z[i]);
        if (kind === EGG) {
          // 屍母的蛋：打破或孵化都只有碎掉的效果，不掉補給
        } else if (isBoss) {
          this.particles.boulderSmash(en.x[i], en.z[i], 2.4);
          // 雙生屍要兩隻都倒才算打倒；最後一隻打完就直接通關，奶糖直接入袋；其他的掉在地上＋保底升一級
          if (!this.boss.onBossUnitKilled(en.id[i], en, this.bossHooks)) {
            // 只倒了一隻（另一隻悲憤）
          } else if (!this.boss.cleared) {
            // 獎勵（保底升級）在 bossHooks.defeated 裡給每個人；地上再掉奶糖和愛心
            this.pickups.spawnCandies(CONFIG.boss.rewardCandies, en.x[i], en.z[i], 1.4);
            this.pickups.spawn(HEAL, en.x[i], en.z[i]);
          }
        } else if (isBehemoth) {
          this.particles.boulderSmash(en.x[i], en.z[i], 1.5);
          this.pickups.spawnCandies(CONFIG.behemoth.candyDrops, en.x[i], en.z[i], 0.9);
          this.pickups.spawn(killerHpFrac < 0.7 ? HEAL : ENERGY, en.x[i], en.z[i]);
        } else {
          this.pickups.onKill(en.x[i], en.z[i], isTank);
        }
        this.audio.zombieDeath(isHeavy);
        en.remove(i);
      }
    }
    this.applyLifesteal(stolen);
    this.spawner.despawnFar(this.players);

    // 7. 補給品（隨機生成 + 拾取）
    this.pickups.update(dt, this.time, this.players, this.onPickup);

    this.time += dt;
    if (mp) {
      this.stepLocalMp(dt);
      this.hostPostStep(dt);
      // 打倒最後一隻 Boss：全隊一起通關
      if (this.boss.cleared && this.state === 'playing') {
        this.victoryDelay -= dt;
        if (this.victoryDelay <= 0) this.hostVictory();
      }
    } else if (p.hp <= 0) this.gameOver();
    else if (this.boss.cleared) {
      this.victoryDelay -= dt;
      if (this.victoryDelay <= 0) this.victory();
    } else if (this.local.progression.pending > 0) this.openLevelUp();

    if (this.debug.enabled) this.debug.addStepTime(performance.now() - t0);
  };

  /** 讀輸入：結果寫在 inFiring／inAimX／inAimZ，並設定玩家瞄準 */
  private readInput(): void {
    const p = this.local.player;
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
    // 多人：選卡中站著不動、不能開火；倒地只能爬、不能開火
    if (p.choosing) {
      this.intent.active = false;
      this.intent.x = this.intent.z = 0;
      this.intent.run = false;
      firing = false;
    }
    if (p.downed) firing = false;
    p.setAim(firing, aimX, aimZ);
    this.firingNow = firing;
    this.inFiring = firing;
    this.inAimX = aimX;
    this.inAimZ = aimZ;
  }
  private inFiring = false;
  private inAimX = 0;
  private inAimZ = 0;

  /** 紅卡倒數（只在遊戲進行中扣時間）、連動對碰撞的影響；回傳背水一戰倍率 */
  private updateLocalBuffs(dt: number): number {
    const p = this.local.player;
    const fx = this.local.progression.specials;
    if (fx.update(dt)) {
      recomputeStats(this.local.progression.levels, this.local.statTargets, fx);
      this.applySpecialVisuals();
      this.audio.buffExpire();
    }
    const syn = this.local.progression.synergies;
    const lastStandMul = this.local.lastStandMul;
    // 【血怒反甲】反彈傷害同步吃背水一戰增傷；【極速電鋸】覺醒時衝撞重置電漿球冷卻；【過載穿透】曳光變色
    p.contact.thornsMul = syn.bloodThorns > 0 ? lastStandMul : 1;
    p.contact.resetOrbOnRam = syn.turboSaw === 2;
    this.projectiles.overchargeTier = syn.overchargePierce;
    if (this.local.bloodCounterCd > 0) this.local.bloodCounterCd = Math.max(0, this.local.bloodCounterCd - dt);
    return lastStandMul;
  }

  /** 自己衝撞／反甲觸發時的手感與【血怒反甲】反擊震盪 */
  private localContactFx(lastStandMul: number): void {
    const p = this.local.player;
    const en = this.enemies;
    const syn = this.local.progression.synergies;
    if (p.rammed > 0) {
      // 衝撞：撞飛殭屍的手感（小震、音效、火花）
      this.rig.addTrauma(0.12);
      this.audio.ram();
      this.particles.hit(p.x + p.moveX * 0.5, 0.8, p.z + p.moveZ * 0.5, p.moveX, p.moveZ);
    }
    // 【血怒反甲】（帶刺奶皮 + 背水一戰）：反彈觸發血紅反擊震盪（覺醒額外回復 2% 最大血量）
    if (p.thornsTriggered > 0 && syn.bloodThorns > 0 && this.local.bloodCounterCd <= 0) {
      this.local.bloodCounterCd = 1.2;
      const tier = syn.bloodThorns;
      const waveR = tier === 2 ? 3.8 : 2.8;
      const waveDmg = p.contact.thorns * lastStandMul * (tier === 2 ? 1.5 : 1.0);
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
  }

  /** 自己的副武器與夥伴（電漿球、震波、連鎖閃電、奶漬、粉色夥伴、小狗、白金之蛙） */
  private stepLocalWeapons(dt: number): void {
    const p = this.local.player;
    const en = this.enemies;
    const fx = this.local.progression.specials;
    const syn = this.local.progression.synergies;
    const baseShotDmg =
      CONFIG.milkShot.damage * p.character.multipliers.damage * (1 + 0.35 * this.local.progression.levels.dmg);
    if (this.local.orbit.update(dt, p, en, this.hash, syn.turboSaw)) this.audio.orbitHit();
    if (
      this.local.shockwave.update(
        dt,
        p,
        en,
        this.hash,
        syn.shatterIce,
        baseShotDmg,
        this.local.mods.iceSlow,
        this.local.mods.iceTime,
        this.particles,
      )
    ) {
      this.audio.shockwave();
    }
    if (this.local.chain.update(dt, p, en, this.hash, syn.conductMilk, this.particles) > 0) this.audio.chainZap();
    this.local.puddle.update(dt, p, en, this.hash);
    // 粉色夥伴：跟隨、自動瞄準、開槍（子彈跟奶蛙的一起判定）
    if (this.local.buddy.active) {
      const bm = this.local.buddyMuzzle;
      if (this.local.buddy.update(dt, p, this.local.milkShot, en, this.hash, this.chunks, this.projectiles, this.particles, bm)) {
        const flame = fx.has('berserk') ? BERSERK_MUZZLE : undefined;
        this.particles.muzzle(bm.x, this.projectiles.y, bm.z, bm.dx, bm.dz, flame);
        this.audio.shot({
          sniper: fx.has('sniper'),
          berserk: fx.has('berserk'),
          shots: this.local.milkShot.stats.shots,
          buddy: true,
        });
      }
    }
    // 黃色小狗：衝去咬奶蛙附近的殭屍（死亡在第 6 步統一結算）
    if (this.local.dog.active) {
      const bites = this.local.dog.update(dt, p, this.local.milkShot, en, this.hash, this.chunks, this.particles);
      if (bites > 0) this.audio.dogBite(bites);
    }
    if (this.local.star.active) {
      const r = this.local.star.update(dt, p, this.local.milkShot, en, this.hash, this.chunks, this.particles);
      if (r.hits > 0) this.audio.hit(r.finisher);
      if (r.finisher) this.rig.addTrauma(CONFIG.specialUpgrades.star.punchFx.finisherTrauma);
    }
  }

  private onWaveSpawned(hadBehemoth: boolean): void {
    this.waveRushTimer = 14;
    this.audio.waveSpawn();
    if (hadBehemoth) this.audio.behemothRoar();
  }

  /** 動態 BGM 張力：屍潮／狂暴／腎上腺素 = 2（全開），混戰或 1 分鐘後 = 1，開局 = 0 */
  private updateBgmIntensity(dt: number, waveIncoming: boolean): void {
    const fx = this.local.progression.specials;
    if (this.waveRushTimer > 0) this.waveRushTimer = Math.max(0, this.waveRushTimer - dt);
    const bgmIntensity: 0 | 1 | 2 =
      waveIncoming ||
      this.waveRushTimer > 0 ||
      fx.has('berserk') ||
      fx.has('adrenaline') ||
      this.boss.fighting ||
      (this.boss.phase === 'warn' && this.boss.secondsToBoss <= CONFIG.boss.countdownFrom)
        ? 2
        : this.time >= 60 || this.enemies.count >= 24
          ? 1
          : 0;
    this.audio.setBgmIntensity(bgmIntensity);
    // Boss 戰專用曲：第 1、2 隻同一首，最後一隻另一首
    this.audio.setBgmSong(
      this.boss.fighting ? (this.boss.currentSlot >= CONFIG.boss.count - 1 ? 'final' : 'boss') : 'main',
    );
  }

  /** 子彈與扇形光波：移動 → 判定 → 發射新的 */
  private stepShooting(dt: number, lastStandMul: number): void {
    const p = this.local.player;
    const en = this.enemies;
    const fx = this.local.progression.specials;
    const syn = this.local.progression.synergies;
    const firing = this.inFiring;
    const aimX = this.inAimX;
    const aimZ = this.inAimZ;
    this.projectiles.update(dt);
    this.resolveBulletWalls();
    this.resolveBulletHits();
    this.local.fanWave.updateWaves(
      dt,
      en,
      this.hash,
      this.chunks,
      this.local.mods,
      lastStandMul,
      this.particles,
      {
        onHit: (enemyIdx, bx, by, bz, dmg, crit) => {
          this.audio.hit(crit || en.kind[enemyIdx] === TANK || en.kind[enemyIdx] === BEHEMOTH);
          if (crit) {
            this.showCrit(bx, by, bz, dmg);
            if (
              syn.critArc > 0 &&
              this.local.chain.triggerCritArc(enemyIdx, en, this.hash, syn.critArc, syn.conductMilk, this.particles)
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
      if (this.local.fanWave.tryFire(dt, firing, p.x, p.z, aimX, aimZ, fx.has('berserk'), syn.overchargePierce)) {
        p.onShot();
        const flame = fx.has('berserk') ? BERSERK_MUZZLE : 0x7ef3ff;
        this.particles.muzzle(p.x + aimX * 0.55, 0.72, p.z + aimZ * 0.55, aimX, aimZ, flame);
        this.audio.shot({
          sniper: fx.has('sniper'),
          berserk: fx.has('berserk'),
          weapon: 'fanwave',
        });
        // 隊友畫面上用一發曳光表示（光波本身不同步）
        if (this.mode !== 'sp') this.outShots.push(p.x, p.z, aimX * 30, aimZ * 30, 0.35);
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
      if (this.local.milkShot.update(dt, firing, fromX, fromZ, aimX, aimZ, this.projectiles, offset)) {
        p.onShot();
        const off = offset ?? CONFIG.milkShot.spawnOffset;
        const flame = fx.has('berserk') ? BERSERK_MUZZLE : undefined;
        this.particles.muzzle(fromX + aimX * off, this.projectiles.y, fromZ + aimZ * off, aimX, aimZ, flame);
        this.audio.shot({
          sniper: fx.has('sniper'),
          berserk: fx.has('berserk'),
          shots: this.local.milkShot.stats.shots,
          weapon: p.character.weapon,
        });
      }
    }
  }

  /** 金卡「吸血」：每秒有回血上限（滿血時不扣額度） */
  private applyLifesteal(stolen: number): void {
    const p = this.local.player;
    if (stolen > 0 && p.hp > 0 && p.hp < p.maxHp) {
      const got = this.local.progression.specials.steal(stolen);
      if (got > 0) {
        p.hp = Math.min(p.maxHp, p.hp + p.maxHp * got);
        this.hud.lifestealFlash();
        this.audio.lifesteal();
      }
    }
  }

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
      if (pr.owner[b] !== 2) this.audio.ricochet();
      pr.remove(b);
    }
  }

  private resolveBulletHits(): void {
    const pr = this.projectiles;
    const en = this.enemies;
    const pRad = CONFIG.projectile.radius;
    const queryR = EnemySystem.maxRadius + pRad + 0.3;
    const buf = this.queryBuf;
    const m = this.local.mods;
    const syn = this.local.progression.synergies;
    // 背水一戰：血越少傷害越高（只加在奶蛙自己的子彈）
    const lastStandMul = this.local.lastStandMul;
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
        if (pr.owner[b] === 2) {
          // 隊友的子彈：只有外觀（傷害由開槍的人那邊算）
          this.particles.hit(bx, pr.y, bz, pr.vx[b] / sp, pr.vz[b] / sp);
          pr.remove(b);
          b--;
          break;
        }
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
            this.local.chain.triggerCritArc(i, en, this.hash, syn.critArc, syn.conductMilk, this.particles)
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
    const p = this.local.player;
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

  /** 補給被誰撿到：自己就直接加；隊友（房主端才會發生）就通知他 */
  private onPickup = (t: PickupType, _x: number, _z: number, who: Player): boolean => {
    if (who === this.local.player) return this.collectPickup(t);
    const r = [...this.remotes.values()].find((m) => m.player === who);
    if (!r || !r.online) return false;
    this.session?.send({ t: 'pick', k: t }, r.slot);
    if (t === HEAL) who.hp = Math.min(who.maxHp, who.hp + CONFIG.pickup.healAmount);
    if (t === ENERGY) who.energy = Math.min(who.maxEnergy, who.energy + CONFIG.pickup.energyAmount);
    return true;
  };

  /** 撿到補給：補血 / 補能量，並在奶蛙頭上飄出數字 */
  private collectPickup(t: PickupType): boolean {
    const p = this.local.player;
    const c = CONFIG.pickup;
    if (t === CANDY) {
      // 奶糖：一律撿；加經驗（吃「大胃王」加成）＋存一顆貨幣
      this.local.candies++;
      this.local.progression.addXp(CONFIG.candy.xp * p.stats.xpMul);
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
  }

  private releaseInputs(): void {
    this.moveStick.release();
    this.aimStick.release();
    this.mouse.release();
  }

  private openLevelUp(): void {
    this.state = 'levelup';
    this.releaseInputs();
    const prog = this.local.progression;
    // 連升多級時，畫面上的等級要顯示「這次選的是第幾級」
    const levelShown = prog.level - prog.pending + 1;
    const choices = prog.rollChoices();
    const special = choices.find((c) => c.kind === 'special');
    this.audio.setBgmDuck(true);
    this.audio.levelUp(special && special.kind === 'special' ? special.def.tier : null);
    this.levelUpModal.show(levelShown, prog.pending, choices, this.onPickAbility);
  }

  private onPickAbility = (c: Choice): void => {
    const milestones = this.local.progression.apply(c, this.local.statTargets);
    if (c.kind === 'special') {
      this.audio.cardPick(c.def.tier, c.def.id);
      this.applySpecialVisuals();
      const p = this.local.player;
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
      this.particles.sparkle(this.local.player.x, 1.05, this.local.player.z, top.def.colorHex);
      this.hud.showSynergyBanner(top.def, top.tier);
    } else {
      this.audio.cardPick(c.kind === 'heal' ? 'heal' : 'normal');
    }
    if (this.local.progression.pending > 0 && this.mode === 'sp') {
      this.openLevelUp(); // 連續升級：依序再選
    } else if (this.local.progression.pending > 0 && !this.local.player.downed) {
      this.openLevelUpMp();
    } else {
      this.levelUpModal.hide();
      if (this.mode === 'sp') {
        this.audio.setBgmDuck(false);
        this.state = 'playing';
      } else {
        this.local.player.choosing = false;
      }
    }
    // 隊友：升級後馬上把新的碰撞數值（反甲、衝撞）送給房主
    if (this.mode === 'client') this.contactTimer = 0;
  };

  private gameOver(): void {
    this.state = 'gameover';
    this.releaseInputs();
    this.hud.setWaveWarning(false);
    this.hud.hideSynergyBanner();
    this.bossHud.reset();
    this.genHud.reset();

    const res = recordRunResult(this.time, this.local.kills, this.local.candies, this.difficultyId);
    const mode = getDifficultyMode(this.difficultyId);
    const diffRec = res.save.records[this.difficultyId];
    const isNewRecord =
      (res.isNewBestTime && res.prevBestTime > 0) || (res.isNewBestKills && res.prevBestKills > 0);

    this.audio.stopBgm(0.35);
    this.audio.gameOver(isNewRecord);

    const lv = this.local.progression.level;
    const candyDisplay =
      res.candyMul > 1
        ? `<b class="go-candy-formula">+${res.finalCandies}<small>${res.baseCandies}×${res.candyMul}</small></b>`
        : `<b>+${res.finalCandies}</b>`;
    this.gameOverOverlay.innerHTML =
      `<div class="px-title big">GAME OVER</div>` +
      `<div class="ov-sub">${this.local.player.character.name}倒下了　<span class="go-diff" style="--diff-color:${mode.color}">${mode.label}</span></div>` +
      (isNewRecord ? `<div class="go-best-new">★ NEW RECORD 新紀錄 ★</div>` : '') +
      `<div class="go-stats px-box">` +
      `<div><span>存活</span><b>${fmtTime(this.time)}</b></div>` +
      `<div><span>等級</span><b>${lv}</b></div>` +
      `<div><span>擊殺</span><b>${this.local.kills}</b></div>` +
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

  /** 毒圈指引：不在安全區（縮圈中 = 最後的圈、Boss 戰 = 目前的圈）裡時，角色身邊出現指向安全區的箭頭與距離 */
  private readonly zoneTarget = { x: 0, z: 0, r: 0 };
  private readonly zonePt = { x: 0, y: 0 };
  private updateZoneGuide(): void {
    const p = this.local.player;
    const active =
      (this.state === 'playing' || this.state === 'levelup') && this.boss.target(this.zoneTarget);
    const t = this.zoneTarget;
    const dist = active ? Math.hypot(p.viewX - t.x, p.viewZ - t.z) - t.r : 0;
    // 進到圈內 1 公尺以上才收起來，避免在圈邊來回閃
    const show = active && !p.downed && dist > -1;
    // 縮圈期間已經站在下一個圈裡：顯示「已在安全區」（Boss 戰中一定在圈內，不顯示）
    const safe = active && !p.downed && !show && this.boss.phase === 'warn';
    this.bossHud.setZoneWarning(active && this.boss.outside);
    if (!show && !safe) {
      this.bossHud.setZoneGuide(false);
      this.bossHud.setZoneSafe(false);
      return;
    }
    // 方向用螢幕座標算（鏡頭有傾斜，世界方向直接畫會歪）
    this.rig.toScreen(p.viewX, 0.4, p.viewZ, this.screenPt);
    const px = this.screenPt.x;
    const py = this.screenPt.y;
    if (safe) {
      this.bossHud.setZoneGuide(false);
      this.bossHud.setZoneSafe(true, px, py + 46);
      return;
    }
    this.bossHud.setZoneSafe(false);
    this.rig.toScreenToward(p.viewX, p.viewZ, t.x, t.z, 0.4, 4, this.zonePt);
    const ang = Math.atan2(this.zonePt.y - py, this.zonePt.x - px);
    const R = 84;
    this.bossHud.setZoneGuide(true, px + Math.cos(ang) * R, py + Math.sin(ang) * R, ang, Math.max(0, dist), this.boss.outside);
  }

  /** 發電機提示：畫面外的發電機 → 邊緣箭頭；修理中 → 上方剩幾秒（沒人守就提示回圈內） */
  private updateGenHud(): void {
    const p = this.local.player;
    const on = this.state === 'playing' || this.state === 'paused' || this.state === 'levelup';
    const rep = on ? this.generators.repairing : null;
    if (rep) this.genHud.setStatus(Math.ceil(Math.max(0, CONFIG.generator.holdTime - rep.t)), rep.hold);
    else this.genHud.setStatus(-1);
    if (on && !p.downed && this.generators.nearestBroken(p.viewX, p.viewZ, this.genPt)) {
      const t = this.genPt;
      this.rig.toScreenToward(p.viewX, p.viewZ, t.x, t.z, 1, 24, this.screenPt);
      this.genHud.setArrow(true, this.screenPt.x, this.screenPt.y, Math.hypot(t.x - p.viewX, t.z - p.viewZ));
    } else this.genHud.setArrow(false);
  }

  /** 打倒全部 Boss：通關結算（存活紀錄照算，另外記通關次數、最快通關，可能解鎖下一個難度） */
  private victory(): void {
    this.state = 'victory';
    this.releaseInputs();
    this.hud.setWaveWarning(false);
    this.hud.hideSynergyBanner();
    this.levelUpModal.hide();
    this.bossHud.reset();
    this.genHud.reset();

    const clear = recordClear(this.difficultyId, this.time);
    const base = this.local.candies + CONFIG.boss.clearCandies;
    const res = recordRunResult(this.time, this.local.kills, base, this.difficultyId);
    const mode = getDifficultyMode(this.difficultyId);
    const diffRec = res.save.records[this.difficultyId];

    this.audio.stopBgm(0.6);
    this.audio.levelUp('gold');
    this.audio.gameOver(true);

    const candyDisplay =
      res.candyMul > 1
        ? `<b class="go-candy-formula">+${res.finalCandies}<small>${res.baseCandies}×${res.candyMul}</small></b>`
        : `<b>+${res.finalCandies}</b>`;
    const unlockLine = clear.unlocked
      ? `<div class="go-unlock">🔓 解鎖新難度「${getDifficultyMode(clear.unlocked).label}」！</div>`
      : '';
    this.gameOverOverlay.innerHTML =
      `<div class="px-title big clear-title">CLEAR!</div>` +
      `<div class="ov-sub">打倒了 ${CONFIG.boss.count} 隻 Boss　<span class="go-diff" style="--diff-color:${mode.color}">${mode.label}</span></div>` +
      (clear.isBestClear && diffRec.clears > 1 ? `<div class="go-best-new">★ 最快通關 ★</div>` : '') +
      unlockLine +
      `<div class="go-stats px-box">` +
      `<div><span>通關時間</span><b>${fmtTime(this.time)}</b></div>` +
      `<div><span>等級</span><b>${this.local.progression.level}</b></div>` +
      `<div><span>擊殺</span><b>${this.local.kills}</b></div>` +
      `<div><span>奶糖</span>${candyDisplay}</div>` +
      `</div>` +
      `<div class="go-candy">含通關獎勵 ${CONFIG.boss.clearCandies}　奶糖存款 ${res.save.candyBank}</div>` +
      `<div class="go-best">${mode.label} 最快通關 ${fmtTime(diffRec.bestClear)}　通關 ${diffRec.clears} 次</div>` +
      `<div class="go-actions">` +
      `<button type="button" class="go-menu px-btn secondary">回主畫面</button>` +
      `<button type="button" class="go-restart px-btn">▶ 再來一局</button>` +
      `</div>`;
    this.gameOverOverlay.classList.add('visible');
  }

  /** 切換主畫面預覽的角色並動態載入快取模型（未解鎖時顯示黑色剪影且不覆寫存檔） */
  private async applyCharacter(ch: CharacterDef, unlocked = true): Promise<void> {
    this.local.player.character = ch;
    this.local.player.setSilhouette(!unlocked);
    if (unlocked) saveSelectedCharacter(ch.id);
    if (!ch.modelUrl) return;
    let model = this.charModels.get(ch.id);
    if (model === undefined) {
      model = await loadPlayerModel(ch.modelUrl, ch.modelHeight, ch.outlineDepthPush);
      this.charModels.set(ch.id, model);
    }
    if (this.local.player.character.id === ch.id) {
      this.local.player.setModel(model);
      this.local.player.setSilhouette(!unlocked);
      if (this.state === 'menu') this.local.player.setShowcasePose();
    }
  }

  /** 從主畫面按「開始遊戲」：鏡頭平滑拉遠到 55° 俯視、顯示 HUD 並開始刷怪 */
  startRun(ch?: CharacterDef, diff?: DifficultyId): void {
    if (this.state !== 'menu') return;
    if (ch) {
      this.local.player.character = ch;
      saveSelectedCharacter(ch.id);
    }
    this.local.player.setSilhouette(false);
    this.local.player.clearUnlockPop();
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
  returnToMenu(showTitle = true): void {
    this.releaseInputs();
    this.audio.stopBgm(0.3);
    this.levelUpModal.hide();
    this.gameOverOverlay.classList.remove('visible');
    this.pauseOverlay.classList.remove('visible');
    this.hud.setWaveWarning(false);
    this.hud.setVisible(false);
    this.touchLayer.style.pointerEvents = 'none';

    this.time = 0;
    this.enemies.reset();
    this.boulders.reset();
    this.boss.reset();
    this.bossHud.reset();
    this.generators.reset();
    this.genHud.reset();
    this.hud.updateBossBars(this.bossBarBuf, 0);
    this.projectiles.reset();
    this.pickups.reset();
    this.particles.reset();
    for (const s of this.slots) s.clearRun();
    this.hud.hideSynergyBanner();
    this.spawner.reset();
    this.chunks.reset();
    this.local.player.setShowcasePose();
    this.chunks.update(0, 0);
    // 清掉重載新地圖時剛觸發的開局刷怪，保持主畫面舞台乾淨
    this.enemies.reset();
    this.pickups.reset();
    this.spawner.reset();
    this.rig.snapMenu(0, 0);
    if (showTitle) this.titleScreen.show(loadSave());
    this.state = 'menu';
  }

  /** 重來一局：所有系統回到初始狀態，不重新載入頁面 */
  restart(): void {
    this.titleScreen.hide();
    this.hud.setVisible(true);
    this.touchLayer.style.pointerEvents = '';
    this.resetRunState(true);
    this.rig.snap(this.local.player.x, this.local.player.z);
    this.state = 'playing';
  }

  private resetRunState(freshMap: boolean, seed?: number): void {
    this.time = 0;
    this.prevWaveIncoming = false;
    this.prevWavesSpawned = 0;
    this.waveRushTimer = 0;
    this.lowHpBeatTimer = 0;
    this.lowHpBeatStep = 0;
    this.zombieVoiceTimer = 1.6;
    const mode = getDifficultyMode(this.difficultyId);
    this.enemies.difficulty.speedMul = mode.speedMul;
    this.enemies.difficulty.damageMul = mode.damageMul;
    this.enemies.difficulty.bossDamageMul = mode.bossDamageMul;
    this.enemies.difficulty.behemothThrowCd = mode.behemothThrowCd;
    this.boulders.damageMul = mode.damageMul;
    this.hud.setDifficulty(this.difficultyId);
    this.enemies.reset();
    this.boulders.reset();
    this.boss.reset();
    this.bossHud.reset();
    this.generators.reset();
    this.genHud.reset();
    this.victoryDelay = 0;
    this.hud.updateBossBars(this.bossBarBuf, 0);
    this.projectiles.reset();
    this.pickups.reset();
    this.particles.reset();
    for (const s of this.slots) s.resetRun();
    this.hud.hideSynergyBanner();
    this.projectiles.overchargeTier = 0;
    this.applySpecialVisuals();
    this.spawner.reset();
    // 單人 Boss 模式：屍潮固定排在每個 Boss 週期中段，跟 Boss 錯開
    // （Boss 戰時兩個時鐘都停，所以一直對得上：75 秒屍潮 → 150 秒廣播 → 210 秒 Boss）
    if (this.mode !== 'client' && CONFIG.boss.enabled) this.spawner.setWaveSchedule(CONFIG.boss.waveAt, CONFIG.boss.interval);
    this.shrinkTimer = 0;
    this.bossNetTimer = 0;
    this.bossTeamMul = 1;
    if (freshMap) {
      this.chunks.reset(seed);
      this.chunks.update(this.local.player.x, this.local.player.z); // 重新載入開局區塊 → 觸發開局刷怪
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
    this.audio.setBgmSong('main');
    this.audio.playBgm(0.4, true);
    this.audio.restart();
  }

  // ══════════════════════ 多人模式 ══════════════════════

  /** 主畫面按「多人遊戲」 */
  private openLobby(): void {
    this.audio.unlock();
    this.titleScreen.hide();
    this.lobby.open(loadSave());
  }

  /** 房主按下開始：大家用同一個地圖種子開局 */
  private startMp(session: Session, seed: number, lobby: LobbyState): void {
    this.session = session;
    this.mode = session.role;
    this.mySlot = session.mySlot;
    this.hostPaused = false;
    this.inbox.length = 0;
    this.killBatch.length = 0;
    this.outHits.length = this.outSlows.length = this.outStuns.length = this.outShots.length = 0;
    this.lastSnapSeq = -1;
    this.hasSnap = false;
    this.snapTimer = this.stateTimer = this.contactTimer = 0;
    this.lastContactJson = '';
    this.mpStats.clear();
    this.wireSession(session);

    // 自己
    const me = lobby.players.find((q) => q.slot === this.mySlot);
    const myChar = getCharacter(me?.char ?? this.local.player.character.id);
    this.difficultyId = lobby.diff;
    this.local.player.character = myChar;
    void this.applyCharacter(myChar, true);
    this.local.player.setSilhouette(false);
    this.local.player.clearUnlockPop();

    // 隊友端：殭屍與補給都由房主生
    const client = this.mode === 'client';
    this.spawner.enabled = !client;
    this.pickups.enabled = !client;
    this.pickups.playerCount = client ? 1 : lobby.players.length;
    this.enemies.netSink = client
      ? {
          hit: (id, dmg, dx, dz, kb) => this.outHits.push(id, Math.round(dmg * 100) / 100, Math.round(dx * 100) / 100, Math.round(dz * 100) / 100, Math.round(kb * 100) / 100),
          slow: (id, mul, time, ice, puddle) => this.outSlows.push(id, Math.round(mul * 100) / 100, Math.round(time * 100) / 100, ice ? 1 : puddle ? 2 : 0),
          stun: (id, time) => this.outStuns.push(id, Math.round(time * 100) / 100),
        }
      : null;

    // 隊友的替身
    this.clearRemotes();
    for (const lp of lobby.players) {
      this.mpStats.set(lp.slot, { kills: 0, downs: 0, revives: 0, level: 1, candies: 0 });
      if (lp.slot === this.mySlot) continue;
      this.addRemote(lp.slot, lp.name, lp.color, lp.char);
    }
    this.local.player.setTeamColor(Number.parseInt(colorHex(me?.color ?? 'red').slice(1), 16));
    this.rebuildPlayers();

    // 開局
    this.titleScreen.hide();
    this.hud.setVisible(true);
    this.touchLayer.style.pointerEvents = '';
    if (!this.touchHintShown) {
      this.touchHintShown = true;
      this.setupTouchHint(this.touchLayer);
    }
    this.resetRunState(true, seed);
    this.local.player.teamIndex = this.mySlot;
    this.placeAtSpawn(this.local.player, this.mySlot);
    for (const r of this.remotes.values()) this.placeAtSpawn(r.player, r.slot);
    this.rig.setMenuMode(false);
    this.rig.snap(this.local.player.x, this.local.player.z);
    this.updateChunksMulti();
    this.rebuildMembers(lobby);
    this.team.setVisible(true);
    this.team.setHostPaused(false);
    this.audio.unlock();
    this.state = 'playing';
  }

  /** 開局時大家站成一小圈 */
  private placeAtSpawn(pl: Player, slot: number): void {
    const a = (slot / CONFIG.multiplayer.maxPlayers) * Math.PI * 2 + Math.PI / 4;
    pl.teleport(Math.sin(a) * 1.8, Math.cos(a) * 1.8);
  }

  private addRemote(slot: number, name: string, color: string, charId: string): void {
    const ch = getCharacter(charId);
    const pl = new Player(this.scene, null, ch);
    pl.remote = true;
    pl.teamIndex = slot;
    pl.reset();
    pl.setTeamColor(Number.parseInt(colorHex(color).slice(1), 16));
    const r: RemoteMate = { slot, name, color: colorHex(color), player: pl, online: true, level: 1, kills: 0, hpFrac: 1, reviveGuard: 0 };
    this.remotes.set(slot, r);
    void this.loadModelFor(ch).then((model) => {
      if (model && this.remotes.get(slot) === r) {
        pl.setModel(clonePlayerModel(model));
        pl.setTeamColor(Number.parseInt(r.color.slice(1), 16));
      }
    });
  }

  private async loadModelFor(ch: CharacterDef): Promise<PlayerModel | null> {
    if (!ch.modelUrl) return null;
    let model = this.charModels.get(ch.id);
    if (model === undefined) {
      model = await loadPlayerModel(ch.modelUrl, ch.modelHeight, ch.outlineDepthPush);
      this.charModels.set(ch.id, model);
    }
    return model;
  }

  private clearRemotes(): void {
    for (const r of this.remotes.values()) this.scene.remove(r.player.root);
    this.remotes.clear();
  }

  private rebuildPlayers(): void {
    this.players = [this.local.player, ...[...this.remotes.values()].map((r) => r.player)];
  }

  private rebuildMembers(lobby: LobbyState): void {
    const R = CONFIG.multiplayer.revive;
    this.members = lobby.players
      .filter((lp) => lp.slot === this.mySlot || this.remotes.has(lp.slot))
      .map((lp) => {
        const local = lp.slot === this.mySlot;
        const pl = local ? this.local.player : this.remotes.get(lp.slot)!.player;
        return {
          slot: lp.slot,
          name: lp.name,
          color: colorHex(lp.color),
          player: pl,
          local,
          online: true,
          level: 1,
          hpFrac: 1,
          reviveTime: R.times[0],
        };
      });
    this.team.setTeam(this.members);
  }

  private wireSession(s: Session): void {
    s.onGameJson = (slot, msg) => {
      // 暫停、結算、回房間要馬上處理（暫停時邏輯步不會跑）
      if (msg.t === 'pause') {
        this.hostPaused = msg.on === true;
        this.team.setHostPaused(this.hostPaused);
        return;
      }
      if (msg.t === 'over') {
        this.showMpGameOver(msg.stats as MpResultRow[], Number(msg.time) || this.time, msg.clear === true);
        return;
      }
      if (msg.t === 'room') {
        this.endMpRun();
        this.lobby.showRoom(s);
        return;
      }
      this.inbox.push({ slot, msg });
    };
    s.onGameBinary = (slot, buf) => {
      if (this.mode === 'host') {
        const r = this.remotes.get(slot);
        if (r && decodeClientState(buf, this.clientState)) this.applyClientState(r, this.clientState);
      } else if (this.snapData.read(buf)) {
        if (this.snapData.seq > this.lastSnapSeq) {
          this.lastSnapSeq = this.snapData.seq;
          this.hasSnap = true;
          this.applySnapshot();
        }
      }
    };
    s.onPlayerStatus = (slot, online) => {
      const r = this.remotes.get(slot);
      if (!r) return;
      r.online = online;
      // 斷線的人：殭屍不追、不受傷，原地等重連
      r.player.choosing = !online;
      const m = this.members.find((q) => q.slot === slot);
      if (m) m.online = online;
    };
    s.onPlayerGone = (slot) => {
      const r = this.remotes.get(slot);
      if (!r) return;
      this.scene.remove(r.player.root);
      this.remotes.delete(slot);
      this.rebuildPlayers();
      this.rebuildMembers(s.lobby);
    };
    s.onReconnecting = (on) => this.team.setHostPaused(on, on ? '跟房主的連線中斷，重新連線中…' : undefined);
    this.lobby.closedWhileHidden = (reason) => {
      if (this.session !== s) return;
      this.session = null;
      this.endMpRun();
      this.lobby.showRoom(null, reason);
    };
  }

  /** 房主：收到隊友的狀態 */
  private applyClientState(r: RemoteMate, cs: ClientState): void {
    const pl = r.player;
    pl.setNetState(
      cs.x,
      cs.z,
      cs.yaw,
      cs.moveX,
      cs.moveZ,
      (cs.flags & PF_RUNNING) !== 0,
      (cs.flags & PF_AIMING) !== 0,
      cs.aimX,
      cs.aimZ,
    );
    pl.maxHp = Math.max(1, cs.maxHp);
    pl.hp = Math.max(0, cs.hp);
    pl.energy = cs.energyFrac * pl.maxEnergy;
    // 剛救起來的那一下，舊狀態可能還寫著倒地，先忽略
    if (r.reviveGuard <= 0) pl.downed = (cs.flags & PF_DOWNED) !== 0;
    if (r.online) pl.choosing = (cs.flags & PF_CHOOSING) !== 0;
    if (cs.downCount > pl.downCount) {
      const st = this.mpStats.get(r.slot);
      if (st) st.downs += cs.downCount - pl.downCount;
    }
    pl.downCount = cs.downCount;
    r.hpFrac = pl.hp / pl.maxHp;
    r.level = cs.level;
    r.kills = cs.kills;
    const st = this.mpStats.get(r.slot);
    if (st) {
      st.level = cs.level;
      st.kills = cs.kills;
    }
  }

  /** 房主：處理隊友送來的事件（擊中、緩速、麻痺、碰撞數值、子彈外觀） */
  private hostReceive(dt: number): void {
    const en = this.enemies;
    if (this.inbox.length > 0) {
      const idIndex = this.idIndex;
      idIndex.clear();
      for (let i = 0; i < en.count; i++) idIndex.set(en.id[i], i);
      for (const { slot, msg } of this.inbox) {
        const r = this.remotes.get(slot);
        if (!r) continue;
        en.attacker = slot;
        switch (msg.t) {
          case 'hits': {
            const h = msg.h as number[];
            if (Array.isArray(h)) {
              for (let k = 0; k + 4 < h.length; k += 5) {
                const i = idIndex.get(h[k]);
                if (i === undefined || en.hp[i] <= 0) continue;
                const dmg = Math.min(5000, Math.max(0, Number(h[k + 1]) || 0));
                en.hit(i, dmg, Number(h[k + 2]) || 0, Number(h[k + 3]) || 0, Math.min(5, Number(h[k + 4]) || 0));
              }
            }
            const sl = msg.s as number[];
            if (Array.isArray(sl)) {
              for (let k = 0; k + 3 < sl.length; k += 4) {
                const i = idIndex.get(sl[k]);
                if (i === undefined) continue;
                const src = sl[k + 3] === 1 ? 'ice' : sl[k + 3] === 2 ? 'puddle' : undefined;
                en.applySlow(i, Math.max(0.05, Number(sl[k + 1]) || 1), Math.min(10, Number(sl[k + 2]) || 0), src);
              }
            }
            const st = msg.st as number[];
            if (Array.isArray(st)) {
              for (let k = 0; k + 1 < st.length; k += 2) {
                const i = idIndex.get(st[k]);
                if (i !== undefined) en.applyStun(i, Math.min(5, Number(st[k + 1]) || 0));
              }
            }
            break;
          }
          case 'contact': {
            const c = msg.c as Record<string, unknown>;
            if (c && typeof c === 'object') {
              const pc = r.player.contact as Record<string, number | boolean>;
              for (const k of Object.keys(pc)) {
                const v = c[k];
                if (typeof v === typeof pc[k]) pc[k] = v as number | boolean;
              }
            }
            if (typeof msg.pr === 'number' && Number.isFinite(msg.pr)) {
              r.player.stats.pickupRange = Math.max(1, Math.min(20, msg.pr));
            }
            break;
          }
          case 'shots':
            this.receiveShots(slot, msg.b);
            // 轉給其他隊友
            this.forwardShots(slot, msg.b);
            break;
        }
      }
      this.inbox.length = 0;
      en.attacker = this.mySlot;
    }
    for (const r of this.remotes.values()) {
      r.player.stepRemote(dt);
      if (r.reviveGuard > 0) r.reviveGuard -= dt;
    }
  }
  private readonly idIndex = new Map<number, number>();

  /** 別人的子彈（只有外觀，不判定傷害） */
  private receiveShots(slot: number, b: unknown): void {
    if (!Array.isArray(b)) return;
    const pr = this.projectiles;
    const r = this.remotes.get(slot);
    for (let k = 0; k + 4 < b.length; k += 5) {
      const vx = Number(b[k + 2]) || 0;
      const vz = Number(b[k + 3]) || 0;
      const sp = Math.hypot(vx, vz);
      if (sp < 0.01) continue;
      pr.spawn(Number(b[k]) || 0, Number(b[k + 1]) || 0, vx / sp, vz / sp, sp, Math.min(3, Number(b[k + 4]) || 0.5), 0, 0, 2);
    }
    r?.player.onShot();
  }

  private forwardShots(from: number, b: unknown): void {
    const s = this.session;
    if (!s || this.mode !== 'host') return;
    const msg = JSON.stringify({ t: 'shots', s: from, b });
    for (const r of this.remotes.values()) if (r.slot !== from && r.online) s.sendFast(msg, r.slot);
  }

  /** 多人：難度與補給機率隨人數提升（只有房主在算） */
  private applyTeamScaling(): void {
    let n = 1;
    for (const r of this.remotes.values()) if (r.online) n++;
    const sc = CONFIG.multiplayer.scaling;
    const k = Math.max(0, Math.min(sc.wave.length - 1, n - 1));
    this.diff.chunkMax *= sc.chunkMax[k];
    this.diff.wave *= sc.wave[k];
    this.diff.hpMul *= sc.hpMul[k];
    // 除掉已乘上的 hpMul，讓巨石巨屍只套用 behemothHp 倍率、不重複疊乘
    this.spawner.behemothHpMul = sc.behemothHp[k] / sc.hpMul[k];
    this.bossTeamMul = sc.bossHp[k] / sc.hpMul[k];
    this.pickups.playerCount = n;
  }

  /** 殭屍尋路目標：還站著的玩家（全倒時用全部） */
  private flowTargets(): readonly Player[] {
    const t = this.flowTargetBuf;
    t.length = 0;
    for (const q of this.players) if (q.targetable) t.push(q);
    return t.length > 0 ? t : this.players;
  }
  private readonly flowTargetBuf: Player[] = [];

  private updateChunksMulti(): void {
    const xs = this.chunkXs;
    const zs = this.chunkZs;
    xs.length = zs.length = 0;
    for (const q of this.players) {
      xs.push(q.x);
      zs.push(q.z);
    }
    this.chunks.updateMulti(xs, zs);
  }
  private readonly chunkXs: number[] = [];
  private readonly chunkZs: number[] = [];

  /** 不能離隊伍中心太遠（40 開始提示，55 走不出去） */
  private applyTether(): void {
    const p = this.local.player;
    let n = 0;
    let cx = 0;
    let cz = 0;
    for (const q of this.players) {
      if (q !== p && q.remote && q.choosing && !this.isOnline(q)) continue;
      cx += q.x;
      cz += q.z;
      n++;
    }
    if (n <= 1) {
      this.team.setTetherWarn(false);
      return;
    }
    cx /= n;
    cz /= n;
    const t = CONFIG.multiplayer.tether;
    const dx = p.x - cx;
    const dz = p.z - cz;
    const d = Math.hypot(dx, dz);
    if (d > t.maxDist) {
      p.x = cx + (dx / d) * t.maxDist;
      p.z = cz + (dz / d) * t.maxDist;
    }
    this.team.setTetherWarn(d > t.warnDist);
  }

  private isOnline(pl: Player): boolean {
    if (!pl.remote) return true;
    for (const r of this.remotes.values()) if (r.player === pl) return r.online;
    return false;
  }

  /** 自己的多人邏輯（房主與隊友都會跑）：倒地、選卡倒數、送出子彈外觀 */
  private stepLocalMp(dt: number): void {
    const p = this.local.player;
    if (p.hp <= 0 && !p.downed) this.goDown();
    if (this.levelUpModal.isOpen && p.choosing) {
      this.lvTimer -= dt;
      this.levelUpModal.setCountdown(this.lvTimer);
      if (this.lvTimer <= 0) this.levelUpModal.autoPick();
    } else if (!p.downed && this.local.progression.pending > 0) {
      this.openLevelUpMp();
    }
    // 子彈外觀每 50ms 送一次
    this.outShotTimer -= dt;
    if (this.outShotTimer <= 0 && this.outShots.length > 0) {
      this.outShotTimer = 0.05;
      const b = this.outShots.map((v) => Math.round(v * 100) / 100);
      this.outShots.length = 0;
      if (this.mode === 'host') this.forwardShots(this.mySlot, b);
      else this.session?.sendFast(JSON.stringify({ t: 'shots', b }));
    }
  }

  /** 自己倒地（多人模式不會直接結束，等隊友來救） */
  private goDown(): void {
    const p = this.local.player;
    p.downed = true;
    p.downCount++;
    p.hp = 0;
    p.reviveProgress = 0;
    p.setAim(false, 0, 0);
    this.rig.addTrauma(0.5);
    this.hud.hurtFlash(1);
    this.audio.exhausted();
    const st = this.mpStats.get(this.mySlot);
    if (st) st.downs++;
  }

  /** 自己被救起 */
  private reviveLocal(): void {
    const p = this.local.player;
    if (!p.downed) return;
    const R = CONFIG.multiplayer.revive;
    p.downed = false;
    p.hp = Math.max(1, p.maxHp * R.hpRatio);
    p.invulnTimer = R.invulnTime;
    p.reviveProgress = 0;
    this.particles.sparkle(p.x, 1.0, p.z, 0x7dff9a);
    this.audio.cardPick('heal');
  }

  private openLevelUpMp(): void {
    const p = this.local.player;
    const prog = this.local.progression;
    const levelShown = prog.level - prog.pending + 1;
    const choices = prog.rollChoices();
    const special = choices.find((c) => c.kind === 'special');
    p.choosing = true;
    this.lvTimer = CONFIG.multiplayer.levelUpTimeLimit;
    this.audio.levelUp(special && special.kind === 'special' ? special.def.tier : null);
    this.levelUpModal.show(levelShown, prog.pending, choices, this.onPickAbility);
    this.levelUpModal.setCountdown(this.lvTimer);
  }

  /** 房主每步最後：傷害、救人、擊殺廣播、結算判定、快照 */
  private hostPostStep(dt: number): void {
    const s = this.session;
    if (!s) return;
    for (const r of this.remotes.values()) {
      if (r.player.netDamage > 0) {
        s.send({ t: 'dmg', a: Math.round(r.player.netDamage * 100) / 100 }, r.slot);
        r.player.netDamage = 0;
      }
    }
    this.updateRevives(dt);
    if (this.killBatch.length > 0) {
      s.send({ t: 'kill', k: this.killBatch });
      this.killBatch = [];
    }
    // 全員同時倒地才結束（斷線中的人不算）
    let standing = 0;
    let counted = 0;
    for (const q of this.players) {
      if (!this.isOnline(q)) continue;
      counted++;
      if (!q.downed) standing++;
    }
    const st = this.mpStats.get(this.mySlot);
    if (st) {
      st.kills = this.local.kills;
      st.level = this.local.progression.level;
    }
    if (counted > 0 && standing === 0) {
      this.hostGameOver();
      return;
    }
    this.snapTimer -= dt;
    if (this.snapTimer <= 0) {
      this.snapTimer += 1 / CONFIG.multiplayer.snapshotHz;
      if (this.snapTimer < 0) this.snapTimer = 0;
      this.sendSnapshots();
    }
  }

  private reviveTimeOf(pl: Player): number {
    const t = CONFIG.multiplayer.revive.times;
    return t[Math.max(0, Math.min(t.length - 1, pl.downCount - 1))];
  }

  private updateRevives(dt: number): void {
    const R = CONFIG.multiplayer.revive;
    const r2 = R.radius * R.radius;
    for (const q of this.players) {
      if (!q.downed || !this.isOnline(q)) continue;
      let rescuers = 0;
      for (const o of this.players) {
        if (o === q || o.downed || !this.isOnline(o)) continue;
        const dx = o.x - q.x;
        const dz = o.z - q.z;
        if (dx * dx + dz * dz <= r2) rescuers++;
      }
      if (rescuers > 0) {
        q.reviveProgress += (dt / this.reviveTimeOf(q)) * (rescuers >= 2 ? R.twoRescuerMul : 1);
      } else {
        q.reviveProgress = Math.max(0, q.reviveProgress - R.decayPerSec * dt);
      }
      if (q.reviveProgress < 1) continue;
      q.reviveProgress = 0;
      // 救人次數算給旁邊的每個人
      for (const o of this.players) {
        if (o === q || o.downed) continue;
        const dx = o.x - q.x;
        const dz = o.z - q.z;
        if (dx * dx + dz * dz > r2) continue;
        const st = this.mpStats.get(o.teamIndex);
        if (st) st.revives++;
      }
      if (q === this.local.player) {
        this.reviveLocal();
      } else {
        const r = [...this.remotes.values()].find((m) => m.player === q);
        if (r) {
          q.downed = false;
          q.invulnTimer = R.invulnTime;
          r.reviveGuard = 0.8;
          this.session?.send({ t: 'revived' }, r.slot);
          this.particles.sparkle(q.x, 1.0, q.z, 0x7dff9a);
        }
      }
    }
  }

  /** 房主：每位隊友一份快照（只放他周圍的殭屍與補給） */
  private sendSnapshots(): void {
    const s = this.session;
    if (!s) return;
    const w = this.snapWriter;
    const en = this.enemies;
    const pk = this.pickups;
    const ir2 = CONFIG.multiplayer.interestRadius ** 2;
    this.snapSeq++;
    for (const r of this.remotes.values()) {
      if (!r.online) continue;
      const ox = r.player.x;
      const oz = r.player.z;
      w.begin(this.snapSeq, this.time, ox, oz, this.spawner.waveIncoming ? 1 : 0);
      this.writePlayerState(w, this.mySlot, this.local.player, this.local.progression.level, this.local.kills, true);
      for (const o of this.remotes.values()) {
        this.writePlayerState(w, o.slot, o.player, o.level, o.kills, o.online);
      }
      for (let i = 0; i < pk.count; i++) {
        const dx = pk.netX[i] - ox;
        const dz = pk.netZ[i] - oz;
        if (dx * dx + dz * dz <= ir2) w.pickup(pk.netType[i], pk.netX[i], pk.netZ[i]);
      }
      for (let i = 0; i < en.count; i++) {
        if (en.hp[i] <= 0) continue;
        const dx = en.x[i] - ox;
        const dz = en.z[i] - oz;
        if (dx * dx + dz * dz > ir2) continue;
        w.enemy(en.id[i], en.x[i], en.z[i], en.yaw[i], en.kind[i], en.netFlags(i), en.hp[i] / Math.max(1, en.maxHp[i]), en.netAnim(i));
      }
      s.sendFast(w.finish(), r.slot);
    }
  }

  private writePlayerState(w: SnapshotWriter, slot: number, pl: Player, level: number, kills: number, online: boolean): void {
    const ps = this.netPS;
    const aim = pl.aimState;
    ps.slot = slot;
    ps.x = pl.x;
    ps.z = pl.z;
    ps.yaw = pl.yaw;
    ps.flags =
      (pl.downed ? PF_DOWNED : 0) |
      (pl.choosing && online ? PF_CHOOSING : 0) |
      (pl.running ? PF_RUNNING : 0) |
      (aim.aiming ? PF_AIMING : 0) |
      (pl.moving ? PF_MOVING : 0) |
      (online ? 0 : PF_OFFLINE);
    ps.hpFrac = pl.maxHp > 0 ? pl.hp / pl.maxHp : 0;
    ps.energyFrac = pl.maxEnergy > 0 ? pl.energy / pl.maxEnergy : 0;
    ps.revive = pl.reviveProgress;
    ps.downCount = pl.downCount;
    ps.moveX = pl.moveX;
    ps.moveZ = pl.moveZ;
    ps.aimX = aim.x;
    ps.aimZ = aim.z;
    ps.level = level;
    ps.kills = kills;
    w.player(ps);
  }

  // ── 隊友端 ──

  /** 隊友端：套用最新的快照（殭屍、補給、其他玩家、時間） */
  private applySnapshot(): void {
    const d = this.snapData;
    this.enemies.applyNet(d.nEnemies, d.enemyId, d.enemyX, d.enemyZ, d.enemyYaw, d.enemyKind, d.enemyFlags, d.enemyHp, d.enemyAnim);
    this.pickups.applyNet(d.nPickups, d.pickupType, d.pickupX, d.pickupZ);
    this.time = d.time;
    this.netWaveIncoming = (d.flags & 1) !== 0;
    for (let k = 0; k < d.nPlayers; k++) {
      const ps = d.players[k];
      if (ps.slot === this.mySlot) {
        this.local.player.reviveProgress = ps.revive;
        continue;
      }
      const r = this.remotes.get(ps.slot);
      if (!r) continue;
      const pl = r.player;
      pl.setNetState(ps.x, ps.z, ps.yaw, ps.moveX, ps.moveZ, (ps.flags & PF_RUNNING) !== 0, (ps.flags & PF_AIMING) !== 0, ps.aimX, ps.aimZ);
      pl.downed = (ps.flags & PF_DOWNED) !== 0;
      pl.choosing = (ps.flags & (PF_CHOOSING | PF_OFFLINE)) !== 0;
      pl.reviveProgress = ps.revive;
      pl.downCount = ps.downCount;
      pl.hp = ps.hpFrac * pl.maxHp;
      r.hpFrac = ps.hpFrac;
      r.level = ps.level;
      r.kills = ps.kills;
      r.online = (ps.flags & PF_OFFLINE) === 0;
      const m = this.members.find((q) => q.slot === ps.slot);
      if (m) m.online = r.online;
    }
  }
  private netWaveIncoming = false;

  /** 隊友端的邏輯步：自己的移動與武器照常跑，殭屍跟著房主的快照 */
  private stepClient(dt: number): void {
    const p = this.local.player;
    const en = this.enemies;
    this.clientReceive();
    if (this.hostPaused) return;
    en.netTick(dt);
    for (const r of this.remotes.values()) r.player.stepRemote(dt);
    this.hash.build(en.x, en.z, en.count);
    this.readInput();
    const lastStandMul = this.updateLocalBuffs(dt);
    const wasExhausted = p.exhausted;
    p.godMode = this.debugInvincible || this.boss.cleared;
    const wasInsideArena = this.boss.isInside(p.x, p.z, CONFIG.player.radius);
    p.update(dt, this.intent, this.chunks);
    this.boss.constrainPlayer(p, wasInsideArena); // 空氣牆：只進不出（每個人擋自己）
    this.generators.collide(p, CONFIG.player.radius);
    if (!wasExhausted && p.exhausted) this.audio.exhausted();
    this.applyTether();
    this.boss.clientStep(dt, p);
    this.generators.tickFx(dt, p.x, p.z, this.genHooks);
    this.updateChunksMulti();
    en.attacker = this.mySlot;
    this.boulders.update(dt, p, this.particles, {
      onImpact: () => {
        this.rig.addTrauma(CONFIG.behemoth.impactTrauma);
        this.audio.boulderImpact();
      },
    });
    if (!p.downed) this.stepLocalWeapons(dt);
    if (this.netWaveIncoming && !this.prevWaveIncoming) this.audio.waveWarning();
    this.prevWaveIncoming = this.netWaveIncoming;
    this.updateBgmIntensity(dt, this.netWaveIncoming);
    this.stepShooting(dt, lastStandMul);
    this.updateZombieVoices(dt);
    if (!this.hasSnap) this.time += dt;
    this.stepLocalMp(dt);
    this.clientSend(dt);
  }

  private clientReceive(): void {
    if (this.inbox.length === 0) return;
    const p = this.local.player;
    const fx = this.local.progression.specials;
    const ls = fx.has('lifesteal') ? CONFIG.specialUpgrades.lifesteal : null;
    let stolen = 0;
    for (const { msg } of this.inbox) {
      switch (msg.t) {
        case 'dmg':
          p.applyNetDamage(Math.min(500, Math.max(0, Number(msg.a) || 0)));
          break;
        case 'kill': {
          const k = msg.k as number[];
          if (!Array.isArray(k)) break;
          for (let j = 0; j + 3 < k.length; j += 4) {
            const x = Number(k[j]);
            const z = Number(k[j + 1]);
            const rawKind = Number(k[j + 2]) | 0;
            const by = Number(k[j + 3]) | 0;
            // 種類 +100 = 屍母孵出來的殭屍，不給經驗
            const noXp = rawKind >= 100;
            const kind = noXp ? rawKind - 100 : rawKind;
            if (!CONFIG.enemy.kinds[kind]) continue;
            const xpKind = noXp ? 0 : CONFIG.enemy.kinds[kind].xp;
            const isTank = kind === TANK;
            const isBehemoth = kind === BEHEMOTH;
            if (by === this.mySlot) {
              this.local.kills++;
              if (ls) stolen += isBehemoth ? ls.behemothHealPct : isTank ? ls.tankHealPct : ls.healPct;
              if (xpKind > 0) this.local.progression.addXp(CONFIG.enemy.xp * xpKind * p.stats.xpMul);
            } else if (!p.downed && xpKind > 0) {
              const share = isTank || isBehemoth ? 1 : CONFIG.multiplayer.assistXpRatio;
              this.local.progression.addXp(CONFIG.enemy.xp * xpKind * share * p.stats.xpMul);
            }
            this.particles.death(x, z);
            if (isBehemoth) this.particles.boulderSmash(x, z, 1.5);
            if (Math.abs(x - p.x) < 30 && Math.abs(z - p.z) < 30) this.audio.zombieDeath(isTank || isBehemoth);
          }
          break;
        }
        case 'pick': {
          const t = Number(msg.k) as PickupType;
          if (t === HEAL || t === ENERGY || t === CANDY) this.collectPickup(t);
          break;
        }
        case 'bh': {
          const a = msg.a as number[];
          if (!Array.isArray(a)) break;
          if (msg.e === 'w') {
            this.boulders.startWindup(a[0], a[1], a[2], a[3], a[4], a[5], a[6]);
            this.audio.behemothRoar();
          } else if (msg.e === 'r') {
            this.boulders.releaseThrow(a[0], a[1], a[2], a[3], a[4], a[5], a[6]);
            this.audio.boulderThrow();
          } else if (msg.e === 'c') {
            this.boulders.cancelWindup(a[0]);
          }
          break;
        }
        case 'wave':
          if (msg.e === 'spawn') this.onWaveSpawned(msg.bh === true);
          break;
        case 'bv':
          this.boss.applyNet(msg.b, this.enemies);
          this.generators.applyNet(msg.g);
          break;
        case 'boss': {
          // 房主的 Boss 事件：照名字呼叫本機的演出（只接受 bossFx 裡有的名字）
          const name = String(msg.e);
          const f = Object.prototype.hasOwnProperty.call(this.bossFx, name)
            ? (this.bossFx as unknown as Record<string, (...a: unknown[]) => void>)[name]
            : null;
          if (f && Array.isArray(msg.a)) f(...(msg.a as unknown[]).slice(0, 4));
          break;
        }
        case 'gen':
          if (msg.e === 'start') this.genStartFx();
          else if (msg.e === 'done') this.genDoneFx(Number(msg.x) || 0, Number(msg.z) || 0);
          break;
        case 'revived':
          this.reviveLocal();
          break;
        case 'shots':
          this.receiveShots(Number(msg.s) | 0, msg.b);
          break;
      }
    }
    this.inbox.length = 0;
    this.applyLifesteal(stolen);
  }

  private clientSend(dt: number): void {
    const s = this.session;
    if (!s) return;
    const p = this.local.player;
    if (this.outHits.length > 0 || this.outSlows.length > 0 || this.outStuns.length > 0) {
      s.send({ t: 'hits', h: this.outHits, s: this.outSlows, st: this.outStuns });
      this.outHits = [];
      this.outSlows = [];
      this.outStuns = [];
    }
    // 碰撞數值（反甲、衝撞）與拾取範圍（大胃王）有變才送
    this.contactTimer -= dt;
    if (this.contactTimer <= 0) {
      this.contactTimer = 0.5;
      const pr = Math.round(p.stats.pickupRange * 100) / 100;
      const json = JSON.stringify({ c: p.contact, pr });
      if (json !== this.lastContactJson) {
        this.lastContactJson = json;
        s.send({ t: 'contact', c: p.contact, pr });
      }
    }
    this.stateTimer -= dt;
    if (this.stateTimer > 0) return;
    this.stateTimer += 1 / CONFIG.multiplayer.inputHz;
    if (this.stateTimer < 0) this.stateTimer = 0;
    const cs = this.clientState;
    const aim = p.aimState;
    cs.x = p.x;
    cs.z = p.z;
    cs.yaw = p.yaw;
    cs.flags =
      (p.downed ? PF_DOWNED : 0) |
      (p.choosing ? PF_CHOOSING : 0) |
      (p.running ? PF_RUNNING : 0) |
      (aim.aiming ? PF_AIMING : 0) |
      (p.moving ? PF_MOVING : 0);
    cs.hp = p.hp;
    cs.maxHp = p.maxHp;
    cs.energyFrac = p.maxEnergy > 0 ? p.energy / p.maxEnergy : 0;
    cs.downCount = p.downCount;
    cs.moveX = p.moveX;
    cs.moveZ = p.moveZ;
    cs.aimX = aim.x;
    cs.aimZ = aim.z;
    cs.level = this.local.progression.level;
    cs.kills = this.local.kills;
    s.sendFast(encodeClientState(cs));
  }

  // ── 結算 ──

  private hostGameOver(): void {
    const s = this.session;
    if (!s) return;
    const rows: MpResultRow[] = s.lobby.players.map((lp) => {
      const st = this.mpStats.get(lp.slot) ?? { kills: 0, downs: 0, revives: 0, level: 1, candies: 0 };
      return { slot: lp.slot, name: lp.name, color: lp.color, kills: st.kills, level: st.level, downs: st.downs, revives: st.revives };
    });
    s.send({ t: 'over', stats: rows, time: this.time });
    this.showMpGameOver(rows, this.time);
  }

  /** 房主：打倒全部 Boss，全隊通關 */
  private hostVictory(): void {
    const s = this.session;
    if (!s) return;
    const rows: MpResultRow[] = s.lobby.players.map((lp) => {
      const st = this.mpStats.get(lp.slot) ?? { kills: 0, downs: 0, revives: 0, level: 1, candies: 0 };
      return { slot: lp.slot, name: lp.name, color: lp.color, kills: st.kills, level: st.level, downs: st.downs, revives: st.revives };
    });
    s.send({ t: 'over', stats: rows, time: this.time, clear: true });
    this.showMpGameOver(rows, this.time, true);
  }

  private showMpGameOver(rows: MpResultRow[], time: number, clear = false): void {
    if (this.state === 'gameover') return;
    this.state = 'gameover';
    this.releaseInputs();
    this.levelUpModal.hide();
    this.local.player.choosing = false;
    this.hud.setWaveWarning(false);
    this.hud.hideSynergyBanner();
    this.team.setDowned(false, 0, 0, false);
    this.audio.stopBgm(0.35);
    if (clear) this.audio.levelUp('gold');
    this.audio.gameOver(clear);
    this.bossHud.reset();
    this.genHud.reset();
    // 通關：每個人都記一次通關（可能解鎖下一個難度），奶糖多拿通關獎勵
    const cl = clear ? recordClear(this.difficultyId, time) : null;
    const res = recordMultiplayerCandies(this.local.candies + (clear ? CONFIG.boss.clearCandies : 0), this.difficultyId);
    const mode = getDifficultyMode(this.difficultyId);
    const host = this.mode === 'host';
    const safe = Array.isArray(rows) ? rows : [];
    const esc = (v: unknown): string => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    const table = safe
      .map(
        (r) =>
          `<tr class="${r.slot === this.mySlot ? 'me' : ''}" style="--pc:${colorHex(String(r.color))}">` +
          `<td><span class="tm-dot"></span>${esc(r.name)}</td><td>${Number(r.level) | 0}</td><td>${Number(r.kills) | 0}</td>` +
          `<td>${Number(r.revives) | 0}</td><td>${Number(r.downs) | 0}</td></tr>`,
      )
      .join('');
    const candyDisplay =
      res.candyMul > 1
        ? `<b class="go-candy-formula">+${res.finalCandies}<small>${res.baseCandies}×${res.candyMul}</small></b>`
        : `<b>+${res.finalCandies}</b>`;
    this.gameOverOverlay.innerHTML =
      (clear ? `<div class="px-title big clear-title">CLEAR!</div>` : `<div class="px-title big">GAME OVER</div>`) +
      `<div class="ov-sub">${clear ? `打倒了 ${CONFIG.boss.count} 隻 Boss` : '全員倒下了'}　<span class="go-diff" style="--diff-color:${mode.color}">${mode.label}</span>　${clear ? '通關' : '存活'} ${fmtTime(time)}</div>` +
      (cl?.unlocked ? `<div class="go-unlock">🔓 解鎖新難度「${getDifficultyMode(cl.unlocked).label}」！</div>` : '') +
      `<table class="go-team px-box"><tr><th>玩家</th><th>等級</th><th>擊殺</th><th>救人</th><th>倒地</th></tr>${table}</table>` +
      `<div class="go-candy">你的奶糖 ${candyDisplay}　存款 ${res.candyBank}</div>` +
      `<div class="go-actions">` +
      `<button type="button" class="go-leave px-btn secondary">離開房間</button>` +
      (host
        ? `<button type="button" class="go-room px-btn">▶ 回到房間</button>`
        : `<div class="go-wait blink-slow">等房主回到房間…</div>`) +
      `</div>`;
    this.gameOverOverlay.classList.add('visible');
  }

  /** 結束這一場多人遊戲（回房間或離開前） */
  private endMpRun(): void {
    this.clearRemotes();
    this.players = [this.local.player];
    this.members = [];
    this.team.setTeam([]);
    this.team.setVisible(false);
    this.team.setTetherWarn(false);
    this.team.setDowned(false, 0, 0, false);
    this.team.setHostPaused(false);
    this.local.player.setTeamColor(null);
    this.local.player.teamIndex = 0;
    this.enemies.netSink = null;
    this.enemies.attacker = 0;
    this.spawner.enabled = true;
    this.pickups.enabled = true;
    this.pickups.playerCount = 1;
    this.spawner.behemothHpMul = 1;
    this.mode = 'sp';
    this.mySlot = 0;
    this.hostPaused = false;
    this.inbox.length = 0;
    this.gameOverOverlay.classList.remove('visible');
    this.levelUpModal.hide();
    this.returnToMenu(false);
  }

  /** 結算畫面：離開房間 */
  private leaveMp(): void {
    const s = this.session;
    this.session = null;
    s?.leave();
    this.endMpRun();
    this.titleScreen.show(loadSave());
  }

  /** 房主在結算畫面按「回到房間」 */
  private hostBackToRoom(): void {
    const s = this.session;
    if (!s || this.mode !== 'host') return;
    s.backToRoom();
    this.endMpRun();
    this.lobby.showRoom(s);
  }

  // ── 每幀渲染 ──
  private render = (alpha: number, frameDt: number): void => {
    const p = this.local.player;
    const playing = this.state === 'playing' && !this.portraitMq.matches;
    const inMenu = this.state === 'menu' && !this.portraitMq.matches;
    const a = playing ? alpha : 1;
    const dt = playing ? frameDt : 0;

    p.render(a, playing || inMenu ? frameDt : 0);
    for (const r of this.remotes.values()) r.player.render(a, dt);
    this.local.buddy.render(a, dt);
    this.local.dog.render(a, dt);
    this.local.star.render(a, dt);
    this.enemies.render(a, dt, p.viewX, p.viewZ, this.rig);
    this.boulders.render(a, dt, this.enemies);
    this.pickups.render(a, dt);
    this.projectiles.render(a);
    this.local.fanWave.render();
    this.local.orbit.render(a, p.viewX, p.viewZ);
    this.local.shockwave.render(p.viewX, p.viewZ, dt);
    this.local.chain.render(dt, p.viewX, p.viewZ);
    this.local.puddle.render();
    // 奔跑時腳後方揚起一團團塵土；腎上腺素時換成紅色發光殘影
    const adrenaline = this.local.progression.specials.has('adrenaline');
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
    if (this.debugRing) this.debugRing.position.set(p.viewX, 0.04, p.viewZ);

    this.renderer.render(this.scene, this.rig.camera);

    this.hud.update(p, this.time, this.local.kills, this.local.candies, this.local.progression.level, this.local.progression.xpFrac);
    this.hud.updateSpecials(this.local.progression.specials);
    this.hud.setWaveWarning(
      this.state === 'playing' && (this.mode === 'client' ? this.netWaveIncoming : this.spawner.waveIncoming),
    );
    if (this.mode !== 'sp') this.updateTeamUi();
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
    // Boss：毒圈動畫、下方血條
    this.boss.render(a, performance.now() / 1000);
    let bars = 0;
    if (this.state === 'playing' || this.state === 'paused' || this.state === 'levelup') {
      bars = this.boss.bars(this.bossBars);
    }
    this.bossHud.setBars(this.bossBars, bars);
    this.updateZoneGuide();
    this.generators.render(performance.now() / 1000);
    this.updateGenHud();
    this.debug.update(frameDt, this.renderer, () => {
      const c = this.chunks;
      const en = this.enemies;
      const s = this.spawner.stats;
      const fx = this.local.progression.specials;
      return (
        `state ${this.state}  pos ${p.x.toFixed(1)}, ${p.z.toFixed(1)}  hp ${p.hp.toFixed(0)}\n` +
        `move ${p.running ? 'RUN' : p.moving ? 'walk' : 'idle'}${p.exhausted ? ' (exhausted)' : ''}  energy ${p.energy.toFixed(1)}\n` +
        `zombies ${en.count}/${en.max}  wander ${en.countByState(WANDER)}  chase ${en.countByState(CHASE)}\n` +
        `spawn chunk ${s.chunkSpawned} wave ${s.waveSpawned}  next wave ${this.spawner.secondsToWave.toFixed(0)}s\n` +
        `culled ${s.culled}  despawned ${s.despawned}  full-skip ${s.skippedFull}\n` +
        `bullets ${this.projectiles.count}  xp ${this.local.progression.xp.toFixed(1)}/${this.local.progression.xpToNext()} (×${p.stats.xpMul.toFixed(2)})\n` +
        `pickups heart ${this.pickups.countOf(HEAL)}  bolt ${this.pickups.countOf(ENERGY)}  candy ${this.pickups.countOf(CANDY)}  (run ${this.local.candies})\n` +
        `boss ${this.boss.phase} ${this.boss.defeatedCount}/${CONFIG.boss.count} ${this.boss.name}  next ${this.boss.secondsToBoss.toFixed(0)}s  (O 跳過 / U 砍血 / J 換 Boss / Y 放發電機)\n` +
        `chunkMax ${this.diff.chunkMax.toFixed(1)}  wave ${Math.round(this.diff.wave)}  hp× ${this.diff.hpMul.toFixed(2)}  runner ${Math.round(this.diff.runner * 100)}%  tanks ${Math.floor(this.diff.tanks)}  behemoth ${en.countByKind(BEHEMOTH)}\n` +
        `chunk (${c.currentCx}, ${c.currentCz})  road ${c.currentRoadLabel}  seed ${c.seed.toString(16).padStart(8, '0')}  active ${c.activeCount}  pooled ${c.pooledCount}\n` +
        `gold ${fx.ownedGold.join(',') || '-'}  adrenaline ${fx.timers.adrenaline.toFixed(1)}s  berserk ${fx.timers.berserk.toFixed(1)}s  shot ${this.local.milkShot.stats.damage.toFixed(1)}dmg / ${this.local.milkShot.stats.interval.toFixed(3)}s${fx.force ? `  next: ${fx.force}` : ''}\n` +
        `[Z] zoom ${this.debugZoom ? 'ON' : 'off'}  [M] map ${c.isDebugVisual ? 'GREYBOX' : 'textured'}  [I] invincible ${this.debugInvincible ? 'ON' : 'off'}  [K] +50 zombies  [H] +behemoth  [L] level up  [P] pickups  [G]/[R] next gold/red`
      );
    });
  };

  /** 隊友名牌、箭頭、隊伍列表、自己倒地提示 */
  private updateTeamUi(): void {
    const p = this.local.player;
    for (const m of this.members) {
      if (m.local) {
        m.hpFrac = p.maxHp > 0 ? p.hp / p.maxHp : 0;
        m.level = this.local.progression.level;
        continue;
      }
      const r = this.remotes.get(m.slot);
      if (!r) continue;
      m.hpFrac = r.hpFrac;
      m.level = r.level;
      m.online = r.online;
    }
    this.team.update(this.rig, this.members, p);
    let anyoneStanding = false;
    for (const q of this.players) if (q !== p && !q.downed && this.isOnline(q)) anyoneStanding = true;
    this.team.setDowned(p.downed && this.state !== 'gameover', p.reviveProgress, this.reviveTimeOf(p), anyoneStanding);
  }

  // ── 除錯工具（?debug） ──
  private setupDebug(): void {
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
      // Boss：O = 跳過等待（平時 → 廣播 → 倒數 → 登場）；U = Boss 血量先砍到一半以下（測狂暴），再按一次剩 1 滴
      if (e.code === 'KeyO') this.boss.debugSkip();
      if (e.code === 'KeyU') this.boss.debugCut(this.enemies);
      // Y = 在前方放一台發電機
      if (e.code === 'KeyY') this.generators.debugPlace(this.local.player.x + 9, this.local.player.z);
      // J = 換下一隻 Boss 的種類（推土巨屍 → 屍母 → 雙生屍）
      if (e.code === 'KeyJ' && this.boss.phase !== 'fight') {
        const types = BOSS_TYPES;
        const cur = types.indexOf(this.boss.typeAt(this.boss.defeatedCount));
        this.boss.debugSetNext(types[(cur + 1) % types.length]);
      }
      if (e.code === 'KeyP') {
        // 在奶蛙前方放一顆愛心、一顆閃電、一撮奶糖
        this.pickups.spawn(HEAL, this.local.player.x - 2.5, this.local.player.z - 3);
        this.pickups.spawn(ENERGY, this.local.player.x + 2.5, this.local.player.z - 3);
        this.pickups.spawnCandies(5, this.local.player.x, this.local.player.z - 4.5, 1.2);
      }
      // 下一次升級保證出現金卡／紅卡
      if (e.code === 'KeyG') this.local.progression.specials.force = 'gold';
      if (e.code === 'KeyR') this.local.progression.specials.force = 'red';
      // 直接召喚粉色夥伴
      if (e.code === 'KeyB' && !this.local.buddy.active) {
        this.local.progression.specials.take(GOLD_SPECIALS.find((d) => d.id === 'buddy')!);
        this.summonBuddy();
      }
      // 直接召喚黃色小狗
      if (e.code === 'KeyN' && !this.local.dog.active) {
        this.local.progression.specials.take(GOLD_SPECIALS.find((d) => d.id === 'dog')!);
        this.summonDog();
      }
      // 直接召喚白金之蛙
      if (e.code === 'KeyJ' && !this.local.star.active) {
        this.local.progression.specials.take(GOLD_SPECIALS.find((d) => d.id === 'star')!);
        this.summonStar();
      }
      if (e.code === 'KeyL' && this.state === 'playing') {
        this.local.progression.addXp(this.local.progression.xpToNext() - this.local.progression.xp);
      }
    });
  }

  /** 金卡「奶粉！」：粉色夥伴在奶蛙身邊閃光出場 */
  private summonBuddy(): void {
    const p = this.local.player;
    this.local.buddy.spawn(p.x, p.z, this.chunks);
    const b = this.local.buddy.body;
    this.particles.sparkle(b.x, 1.0, b.z, CONFIG.specialUpgrades.buddy.color);
    this.particles.sparkle(b.x, 0.5, b.z, 0xffffff);
  }

  /** 金卡「奶狗！」：黃色小狗閃光出場 */
  private summonDog(): void {
    const p = this.local.player;
    this.local.dog.spawn(p.x, p.z, this.chunks);
    this.particles.sparkle(this.local.dog.x, 0.6, this.local.dog.z, CONFIG.specialUpgrades.dog.color);
    this.particles.sparkle(this.local.dog.x, 0.3, this.local.dog.z, 0xffffff);
    this.audio.dogBark();
  }

  /** 金卡「白金之蛙」：替身在奶蛙背後閃光出場 */
  private summonStar(): void {
    this.local.star.spawn(this.local.player, this.chunks);
    this.particles.sparkle(this.local.star.x, 1.2, this.local.star.z, CONFIG.specialUpgrades.star.color);
    this.particles.sparkle(this.local.star.x, 0.6, this.local.star.z, 0xffffff);
  }

  /** 特殊卡的外觀：狙擊拉長曳光、狂暴把曳光染紅 */
  private applySpecialVisuals(): void {
    const fx = this.local.progression.specials;
    const pr = this.projectiles;
    pr.tracerLen = fx.has('sniper') ? CONFIG.specialUpgrades.sniper.tracerLen : 1;
    const red = fx.has('berserk');
    pr.tintG = red ? 0.45 : 1;
    pr.tintB = red ? 0.4 : 1;
  }

  /** 除錯用：在玩家前方約 11m 空地生出一隻巨石巨屍 */
  debugSpawnBehemoth(): void {
    const p = this.local.player;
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
    const p = this.local.player;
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
