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
/** 通關次數與最快通關時間（各難度分開：clears_easy、bestClear_easy…） */
const CLEARS_KEY = STORAGE_PREFIX + 'clears';
const BEST_CLEAR_KEY = STORAGE_PREFIX + 'bestClear';

const DEFAULT_CHAR = 'naiwa';
const DEFAULT_DIFF: DifficultyId = 'easy';

export interface DifficultyRecord {
  bestTime: number;
  bestKills: number;
  /** 通關次數（打倒全部 Boss） */
  clears: number;
  /** 最快通關時間（秒；沒通關過是 0） */
  bestClear: number;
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

function readRecord(diff: DifficultyId): DifficultyRecord {
  return {
    bestTime: readNum(bestTimeKey(diff)),
    bestKills: Math.floor(readNum(bestKillsKey(diff))),
    clears: Math.floor(readNum(`${CLEARS_KEY}_${diff}`)),
    bestClear: readNum(`${BEST_CLEAR_KEY}_${diff}`),
  };
}

function readRecords(): Record<DifficultyId, DifficultyRecord> {
  return { easy: readRecord('easy'), normal: readRecord('normal'), hard: readRecord('hard'), hell: readRecord('hell') };
}

/** 解鎖這個難度要先通關哪個難度（沒有前置就是 null） */
export function unlockPrerequisite(diff: DifficultyId): DifficultyId | null {
  return diff === 'normal' ? 'easy' : diff === 'hard' ? 'normal' : diff === 'hell' ? 'hard' : null;
}

/**
 * 檢查難度是否已解鎖：
 * - CONFIG.boss.unlockByClear：通關簡單解鎖普通、通關普通解鎖困難。
 *   已經玩過的難度（有存活紀錄）一律視為已解鎖，老玩家不會被鎖住。
 * - 否則沿用舊規則：hardUnlockRequired = false 時全部解鎖。
 */
export function isDifficultyUnlocked(diff: DifficultyId, records: Record<DifficultyId, DifficultyRecord>): boolean {
  // 地獄：一定要通關過困難（多人跟著房主玩過也不算），沒解鎖前 UI 整個隱藏
  if (diff === 'hell') return records.hard.clears > 0 || records.hell.clears > 0;
  if (CONFIG.boss.enabled && CONFIG.boss.unlockByClear) {
    const pre = unlockPrerequisite(diff);
    if (!pre) return true;
    return records[diff].bestTime > 0 || records[diff].clears > 0 || records[pre].clears > 0;
  }
  if (diff !== 'hard') return true;
  if (!CONFIG.difficulty.hardUnlockRequired) return true;
  return records.normal.bestTime >= CONFIG.difficulty.hardUnlockNormalSec;
}

/**
 * 通關：通關次數 +1、更新最快通關時間。回傳這次是不是剛解鎖了下一個難度（給結算畫面顯示）。
 * 要在 recordRunResult 之前呼叫（結算畫面用 recordRunResult 回傳的最新存檔）。
 */
export function recordClear(diff: DifficultyId, timeSec: number): { unlocked: DifficultyId | null; isBestClear: boolean } {
  const before = readRecords();
  const rec = before[diff];
  writeStr(`${CLEARS_KEY}_${diff}`, String(rec.clears + 1));
  const isBestClear = rec.bestClear <= 0 || timeSec < rec.bestClear;
  if (isBestClear) writeStr(`${BEST_CLEAR_KEY}_${diff}`, String(timeSec));
  const next = (['easy', 'normal', 'hard', 'hell'] as DifficultyId[]).find((d) => unlockPrerequisite(d) === diff) ?? null;
  const after = readRecords();
  const unlocked = next && !isDifficultyUnlocked(next, before) && isDifficultyUnlocked(next, after) ? next : null;
  return { unlocked, isBestClear };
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
    [difficulty]: { ...rec, bestTime, bestKills },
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
