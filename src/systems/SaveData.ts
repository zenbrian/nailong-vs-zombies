/**
 * 永久存檔層（localStorage）：
 * - 最佳紀錄依難度分開儲存；舊版 bestTime / bestKills 自動歸入「簡單（easy）」，既有玩家紀錄不會遺失。
 * - 集中管理各難度最佳存活時間與單局最高擊殺、永久奶糖存款、已解鎖／選中角色、上次選擇的難度。
 */

import { CONFIG } from '../config';
import { CHARACTERS } from './Characters';
import { getDifficultyMode, isDifficultyId, type DifficultyId } from './Difficulty';
import { STORAGE_PREFIX } from './StorageMigration';

const BEST_TIME_KEY = STORAGE_PREFIX + 'bestTime';
const BEST_KILLS_KEY = STORAGE_PREFIX + 'bestKills';
const CANDY_BANK_KEY = STORAGE_PREFIX + 'candyBank';
const SELECTED_CHAR_KEY = STORAGE_PREFIX + 'selectedChar';
const UNLOCKED_CHARS_KEY = STORAGE_PREFIX + 'unlockedChars';
const SELECTED_DIFF_KEY = STORAGE_PREFIX + 'selectedDifficulty';

const DEFAULT_CHAR = 'naiwa';
const DEFAULT_DIFF: DifficultyId = 'easy';

export interface DifficultyRecord {
  bestTime: number;
  bestKills: number;
}

export interface SaveSnapshot {
  /** 舊欄位別名：等同當前選中難度的最佳紀錄 */
  bestTime: number;
  bestKills: number;
  /** 各難度獨立最佳紀錄（舊紀錄歸入 easy） */
  records: Record<DifficultyId, DifficultyRecord>;
  candyBank: number;
  selectedCharId: string;
  selectedDifficulty: DifficultyId;
  unlockedChars: string[];
}

export interface RunSaveResult {
  difficulty: DifficultyId;
  baseCandies: number;
  candyMul: number;
  finalCandies: number;
  prevBestTime: number;
  prevBestKills: number;
  isNewBestTime: boolean;
  isNewBestKills: boolean;
  save: SaveSnapshot;
}

function bestTimeKey(diff: DifficultyId): string {
  return diff === 'easy' ? BEST_TIME_KEY : `${BEST_TIME_KEY}_${diff}`;
}

function bestKillsKey(diff: DifficultyId): string {
  return diff === 'easy' ? BEST_KILLS_KEY : `${BEST_KILLS_KEY}_${diff}`;
}

function readNum(key: string): number {
  try {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

function writeStr(key: string, val: string): void {
  try {
    localStorage.setItem(key, val);
  } catch {
    // 無痕模式或配額滿時略過
  }
}

function defaultUnlockedIds(): string[] {
  const free = CHARACTERS.filter((c) => !c.comingSoon && c.unlockCost <= 0).map((c) => c.id);
  return free.length ? free : [DEFAULT_CHAR];
}

function readUnlocked(): string[] {
  const base = defaultUnlockedIds();
  try {
    const raw = localStorage.getItem(UNLOCKED_CHARS_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return base;
    const set = new Set<string>(base);
    for (const id of parsed) if (typeof id === 'string' && id) set.add(id);
    return [...set];
  } catch {
    return base;
  }
}

function readRecords(): Record<DifficultyId, DifficultyRecord> {
  return {
    easy: { bestTime: readNum(bestTimeKey('easy')), bestKills: Math.floor(readNum(bestKillsKey('easy'))) },
    normal: { bestTime: readNum(bestTimeKey('normal')), bestKills: Math.floor(readNum(bestKillsKey('normal'))) },
    hard: { bestTime: readNum(bestTimeKey('hard')), bestKills: Math.floor(readNum(bestKillsKey('hard'))) },
  };
}

/**
 * 檢查難度是否已解鎖：
 * CONFIG.difficulty.hardUnlockRequired = false 時全部解鎖；
 * 若日後打開，則需在「普通」存活滿 CONFIG.difficulty.hardUnlockNormalSec 秒才解鎖「困難」。
 */
export function isDifficultyUnlocked(diff: DifficultyId, records: Record<DifficultyId, DifficultyRecord>): boolean {
  if (diff !== 'hard') return true;
  if (!CONFIG.difficulty.hardUnlockRequired) return true;
  return records.normal.bestTime >= CONFIG.difficulty.hardUnlockNormalSec;
}

export function loadSave(): SaveSnapshot {
  const unlockedChars = readUnlocked();
  const records = readRecords();
  let selectedCharId = DEFAULT_CHAR;
  let selectedDifficulty: DifficultyId = DEFAULT_DIFF;
  try {
    const savedChar = localStorage.getItem(SELECTED_CHAR_KEY);
    if (savedChar && unlockedChars.includes(savedChar)) selectedCharId = savedChar;
    const savedDiff = localStorage.getItem(SELECTED_DIFF_KEY);
    if (isDifficultyId(savedDiff) && isDifficultyUnlocked(savedDiff, records)) selectedDifficulty = savedDiff;
  } catch {
    // ignore
  }
  const curRec = records[selectedDifficulty];
  return {
    bestTime: curRec.bestTime,
    bestKills: curRec.bestKills,
    records,
    candyBank: Math.floor(readNum(CANDY_BANK_KEY)),
    selectedCharId,
    selectedDifficulty,
    unlockedChars,
  };
}

/** 單局結束時依難度寫入最佳時間、最高擊殺，並將奶糖乘上難度倍率（無條件捨去）存入存款 */
export function recordRunResult(
  timeSec: number,
  kills: number,
  baseCandies: number,
  difficulty: DifficultyId = 'easy',
): RunSaveResult {
  const cur = loadSave();
  const rec = cur.records[difficulty];
  const prevBestTime = rec.bestTime;
  const prevBestKills = rec.bestKills;
  const isNewBestTime = timeSec > prevBestTime;
  const isNewBestKills = kills > prevBestKills;

  const bestTime = isNewBestTime ? timeSec : prevBestTime;
  const bestKills = isNewBestKills ? kills : prevBestKills;

  const candyMul = getDifficultyMode(difficulty).candyMul;
  const cleanBase = Math.max(0, Math.floor(baseCandies));
  const finalCandies = Math.floor(cleanBase * candyMul);
  const candyBank = cur.candyBank + finalCandies;

  if (isNewBestTime) writeStr(bestTimeKey(difficulty), String(bestTime));
  if (isNewBestKills) writeStr(bestKillsKey(difficulty), String(bestKills));
  writeStr(CANDY_BANK_KEY, String(candyBank));

  const nextRecords: Record<DifficultyId, DifficultyRecord> = {
    ...cur.records,
    [difficulty]: { bestTime, bestKills },
  };
  const selectedRec = nextRecords[cur.selectedDifficulty];

  return {
    difficulty,
    baseCandies: cleanBase,
    candyMul,
    finalCandies,
    prevBestTime,
    prevBestKills,
    isNewBestTime,
    isNewBestKills,
    save: {
      ...cur,
      bestTime: selectedRec.bestTime,
      bestKills: selectedRec.bestKills,
      records: nextRecords,
      candyBank,
    },
  };
}

export function saveSelectedCharacter(charId: string): void {
  writeStr(SELECTED_CHAR_KEY, charId);
}

export function saveSelectedDifficulty(diff: DifficultyId): void {
  writeStr(SELECTED_DIFF_KEY, diff);
}

/** 用永久奶糖解鎖角色；成功回傳最新存檔，奶糖不足回傳 null */
export function unlockCharacterWithCandy(charId: string, cost: number): SaveSnapshot | null {
  const cur = loadSave();
  if (cur.unlockedChars.includes(charId)) return cur;
  if (cur.candyBank < cost) return null;

  const candyBank = cur.candyBank - cost;
  const unlockedChars = [...cur.unlockedChars, charId];
  writeStr(CANDY_BANK_KEY, String(candyBank));
  writeStr(UNLOCKED_CHARS_KEY, JSON.stringify(unlockedChars));
  writeStr(SELECTED_CHAR_KEY, charId);
  return { ...cur, candyBank, unlockedChars, selectedCharId: charId };
}

/**
 * 多人模式結算：只把奶糖（乘難度倍率）存進存款；多人的存活時間與擊殺不算進單人最佳紀錄。
 */
export function recordMultiplayerCandies(
  baseCandies: number,
  difficulty: DifficultyId,
): { baseCandies: number; candyMul: number; finalCandies: number; candyBank: number } {
  const cur = loadSave();
  const candyMul = getDifficultyMode(difficulty).candyMul;
  const cleanBase = Math.max(0, Math.floor(baseCandies));
  const finalCandies = Math.floor(cleanBase * candyMul);
  const candyBank = cur.candyBank + finalCandies;
  writeStr(CANDY_BANK_KEY, String(candyBank));
  return { baseCandies: cleanBase, candyMul, finalCandies, candyBank };
}
