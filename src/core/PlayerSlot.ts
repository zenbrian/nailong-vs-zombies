import type * as THREE from 'three';
import { Player } from '../entities/Player';
import { clonePinkPlayerModel, type PlayerModel } from '../entities/PlayerModel';
import { Buddy } from '../entities/Buddy';
import { DogBuddy } from '../entities/DogBuddy';
import { StarBuddy } from '../entities/StarBuddy';
import type { EnemySystem } from '../entities/EnemySystem';
import { MilkShot } from '../weapons/MilkShot';
import { FanWave } from '../weapons/FanWave';
import { OrbitShield } from '../weapons/OrbitShield';
import { Shockwave } from '../weapons/Shockwave';
import { ChainLightning } from '../weapons/ChainLightning';
import { MilkPuddle } from '../weapons/MilkPuddle';
import { Progression } from '../systems/Progression';
import { createCombatMods, recomputeStats, type StatTargets } from '../systems/Abilities';
import type { CharacterDef } from '../systems/Characters';

/**
 * 一個玩家的所有東西：角色本體、主武器／副武器、夥伴、能力等級與經驗、這局的擊殺與奶糖。
 * 單人模式只有一個；多人模式每個玩家一個（見 docs/PLAN-multiplayer.md 的 M0）。
 * 殭屍、子彈、掉落物、地圖等全場共用的系統不放這裡，留在 Game。
 */
export class PlayerSlot {
  readonly player: Player;
  readonly milkShot = new MilkShot();
  readonly fanWave: FanWave;
  readonly orbit: OrbitShield;
  readonly shockwave: Shockwave;
  readonly chain: ChainLightning;
  readonly puddle: MilkPuddle;
  /** 奶泡命中效果（冰奶、暴擊、背水一戰），recomputeStats 設定 */
  readonly mods = createCombatMods();
  /** 等級、經驗、能力卡、金卡／紅卡、連動 */
  readonly progression = new Progression();
  readonly statTargets: StatTargets;

  /** 金卡「奶粉！」的粉色夥伴、「奶狗！」的小狗、「白金之蛙」的替身 */
  readonly buddy: Buddy;
  readonly dog: DogBuddy;
  readonly star: StarBuddy;
  readonly buddyMuzzle = { x: 0, z: 0, dx: 0, dz: 0 };

  /** 【血怒反甲】血紅反擊震盪冷卻（秒） */
  bloodCounterCd = 0;
  /** 這一局的擊殺數與撿到的奶糖 */
  kills = 0;
  candies = 0;

  constructor(
    scene: THREE.Scene,
    model: PlayerModel | null,
    character: CharacterDef,
    buddyBaseModel: PlayerModel | null,
    contact: EnemySystem['contact'],
  ) {
    this.player = new Player(scene, model, character);
    // 粉色夥伴永遠用奶蛙的持槍骨架，確保操控奶蛋時夥伴仍可正常開槍
    this.buddy = new Buddy(scene, buddyBaseModel ? clonePinkPlayerModel(buddyBaseModel) : null);
    this.dog = new DogBuddy(scene);
    this.star = new StarBuddy(scene);
    this.fanWave = new FanWave(scene);
    this.orbit = new OrbitShield(scene);
    this.shockwave = new Shockwave(scene);
    this.chain = new ChainLightning(scene);
    this.puddle = new MilkPuddle(scene);
    this.statTargets = {
      player: this.player,
      milkShot: this.milkShot,
      fanWave: this.fanWave,
      orbit: this.orbit,
      shockwave: this.shockwave,
      chain: this.chain,
      puddle: this.puddle,
      mods: this.mods,
      contact,
    };
  }

  /** 背水一戰：血越少傷害越高的倍率（沒拿卡時為 1） */
  get lastStandMul(): number {
    const p = this.player;
    return this.mods.lastStand > 0 && p.maxHp > 0 ? 1 + this.mods.lastStand * (1 - p.hp / p.maxHp) : 1;
  }

  /** 收掉武器與夥伴的畫面（回主畫面時用，不重算數值） */
  clearRun(): void {
    this.kills = 0;
    this.candies = 0;
    this.bloodCounterCd = 0;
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
  }

  /** 開新的一局：位置、武器、等級全部回到初始，滿血滿能量 */
  resetRun(): void {
    this.player.reset();
    this.clearRun();
    recomputeStats(this.progression.levels, this.statTargets, this.progression.specials);
    this.player.hp = this.player.maxHp;
    this.player.energy = this.player.maxEnergy;
  }

  /** 開局預先編譯 shader 時暫時顯示這些物件 */
  setVisibleForPrecompile(on: boolean): void {
    this.shockwave.setVisibleForPrecompile(on);
    this.fanWave.setVisibleForPrecompile(on);
    this.buddy.setVisibleForPrecompile(on);
    this.dog.setVisibleForPrecompile(on);
    this.star.setVisibleForPrecompile(on);
  }
}
