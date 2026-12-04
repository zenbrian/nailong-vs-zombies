import { CONFIG } from '../config';

export type DifficultyId = keyof typeof CONFIG.difficulty.modes;
export type DifficultyModeConfig = (typeof CONFIG.difficulty.modes)[DifficultyId];

export const DIFFICULTY_IDS: readonly DifficultyId[] = ['easy', 'normal', 'hard'];

export function isDifficultyId(v: string | null | undefined): v is DifficultyId {
  return v === 'easy' || v === 'normal' || v === 'hard';
}

export function getDifficultyMode(id: DifficultyId): DifficultyModeConfig {
  return CONFIG.difficulty.modes[id] ?? CONFIG.difficulty.modes.easy;
}

export interface DifficultyParams {
  chunkMax: number; // 每個新區塊刷 0～chunkMax 隻
  wave: number; // 屍潮數量（M5）
  hpMul: number; // 殭屍血量倍率
  runner: number; // 快速型殭屍佔比（0～1）
  tanks: number; // 每波屍潮的坦克數
}

/**
 * 依存活時間與難度模式查詢難度參數：
 * - 套用該難度的 timeScale / timeOffset 計算難度曲線時間（不影響巨石巨屍真實登場時間）
 * - 表內線性插值，表尾之後依每分鐘成長量外推，再乘上該難度的 hpMul / countMul
 */
export function difficultyAt(t: number, out: DifficultyParams, modeId: DifficultyId = 'easy'): DifficultyParams {
  const D = CONFIG.difficulty;
  const mode = getDifficultyMode(modeId);
  const effT = Math.max(0, t * mode.timeScale + mode.timeOffset);
  const table = D.table;
  const last = table[table.length - 1];
  if (effT >= last.t) {
    const m = (effT - last.t) / 60;
    const g = D.perMinute;
    out.chunkMax = (last.chunkMax + g.chunkMax * m) * mode.countMul;
    out.wave = (last.wave + g.wave * m) * mode.countMul;
    out.hpMul = (last.hpMul + g.hpMul * m) * mode.hpMul;
    out.runner = Math.min(D.runnerMax, last.runner + g.runner * m);
    out.tanks = Math.min(D.tanksMax, last.tanks + g.tanks * m);
    return out;
  }
  let i = 0;
  while (i < table.length - 2 && effT >= table[i + 1].t) i++;
  const a = table[i];
  const b = table[i + 1];
  const k = (effT - a.t) / (b.t - a.t);
  out.chunkMax = (a.chunkMax + (b.chunkMax - a.chunkMax) * k) * mode.countMul;
  out.wave = (a.wave + (b.wave - a.wave) * k) * mode.countMul;
  out.hpMul = (a.hpMul + (b.hpMul - a.hpMul) * k) * mode.hpMul;
  out.runner = a.runner + (b.runner - a.runner) * k;
  out.tanks = a.tanks + (b.tanks - a.tanks) * k;
  return out;
}

export function createDifficulty(): DifficultyParams {
  return { chunkMax: 0, wave: 0, hpMul: 1, runner: 0, tanks: 0 };
}
