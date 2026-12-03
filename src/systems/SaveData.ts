/**
 * 永久存檔層（localStorage）：
 * - 向下相容原本的 bestTime 與 candyBank key，既有玩家的紀錄與奶糖存款不會遺失。
 * - 集中管理最佳存活時間、單局最高擊殺、永久奶糖存款、已解鎖／選中角色，方便日後擴充商店與多角色。
 */

import { CHARACTERS } from './Characters';

const BEST_TIME_KEY = 'nailong-vs-zombies.bestTime';
const BEST_KILLS_KEY = 'nailong-vs-zombies.bestKills';
const CANDY_BANK_KEY = 'nailong-vs-zombies.candyBank';
const SELECTED_CHAR_KEY = 'nailong-vs-zombies.selectedChar';
const UNLOCKED_CHARS_KEY = 'nailong-vs-zombies.unlockedChars';

const DEFAULT_CHAR = 'naiwa';

export interface SaveSnapshot {
  bestTime: number;
  bestKills: number;
  candyBank: number;
  selectedCharId: string;
  unlockedChars: string[];
}

export interface RunSaveResult {
  prevBestTime: number;
  prevBestKills: number;
  isNewBestTime: boolean;
  isNewBestKills: boolean;
  save: SaveSnapshot;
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

export function loadSave(): SaveSnapshot {
  const unlockedChars = readUnlocked();
  let selectedCharId = DEFAULT_CHAR;
  try {
    const saved = localStorage.getItem(SELECTED_CHAR_KEY);
    if (saved && unlockedChars.includes(saved)) selectedCharId = saved;
  } catch {
    // ignore
  }
  return {
    bestTime: readNum(BEST_TIME_KEY),
    bestKills: Math.floor(readNum(BEST_KILLS_KEY)),
    candyBank: Math.floor(readNum(CANDY_BANK_KEY)),
    selectedCharId,
    unlockedChars,
  };
}

/** 單局結束時寫入最佳時間、最高擊殺與累積奶糖存款 */
export function recordRunResult(timeSec: number, kills: number, candiesEarned: number): RunSaveResult {
  const cur = loadSave();
  const prevBestTime = cur.bestTime;
  const prevBestKills = cur.bestKills;
  const isNewBestTime = timeSec > prevBestTime;
  const isNewBestKills = kills > prevBestKills;

  const bestTime = isNewBestTime ? timeSec : prevBestTime;
  const bestKills = isNewBestKills ? kills : prevBestKills;
  const candyBank = cur.candyBank + Math.max(0, Math.floor(candiesEarned));

  if (isNewBestTime) writeStr(BEST_TIME_KEY, String(bestTime));
  if (isNewBestKills) writeStr(BEST_KILLS_KEY, String(bestKills));
  writeStr(CANDY_BANK_KEY, String(candyBank));

  return {
    prevBestTime,
    prevBestKills,
    isNewBestTime,
    isNewBestKills,
    save: { ...cur, bestTime, bestKills, candyBank },
  };
}

export function saveSelectedCharacter(charId: string): void {
  writeStr(SELECTED_CHAR_KEY, charId);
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
