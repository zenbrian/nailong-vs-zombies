import { CONFIG } from '../config';

export type DifficultyId = keyof typeof CONFIG.difficulty.modes;
export type DifficultyModeConfig = (typeof CONFIG.difficulty.modes)[DifficultyId];

export const DIFFICULTY_IDS: readonly DifficultyId[] = ['easy', 'normal', 'hard', 'hell'];

export function isDifficultyId(v: string | null | undefined): v is DifficultyId {
  return v === 'easy' || v === 'normal' || v === 'hard' || v === 'hell';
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

const rowTmp = createDifficulty();

/** 難度表在曲線時間 effT 的原始值（表內線性插值，表尾之後依每分鐘成長量外推；不乘任何難度倍率） */
function sampleTable(effT: number, out: DifficultyParams): DifficultyParams {
  const D = CONFIG.difficulty;
  const table = D.table;
  const last = table[table.length - 1];
  if (effT >= last.t) {
    const m = (effT - last.t) / 60;
    const g = D.perMinute;
    out.chunkMax = last.chunkMax + g.chunkMax * m;
    out.wave = last.wave + g.wave * m;
    out.hpMul = last.hpMul + g.hpMul * m;
    out.runner = Math.min(D.runnerMax, last.runner + g.runner * m);
    out.tanks = Math.min(D.tanksMax, last.tanks + g.tanks * m);
    return out;
  }
  let i = 0;
  while (i < table.length - 2 && effT >= table[i + 1].t) i++;
  const a = table[i];
  const b = table[i + 1];
  const k = (effT - a.t) / (b.t - a.t);
  out.chunkMax = a.chunkMax + (b.chunkMax - a.chunkMax) * k;
  out.wave = a.wave + (b.wave - a.wave) * k;
  out.hpMul = a.hpMul + (b.hpMul - a.hpMul) * k;
  out.runner = a.runner + (b.runner - a.runner) * k;
  out.tanks = a.tanks + (b.tanks - a.tanks) * k;
  return out;
}

/**
 * 依存活時間與難度模式查詢難度參數：
 * - 數量（區塊刷怪上限、屍潮大小、坦克數）：三個難度統一照 CONFIG.difficulty.count（= 普通的曲線）
 * - 殭屍數值（血量、跑者比例）：照該難度的 timeScale / timeOffset 計算曲線時間，再乘 hpMul、加 runnerAdd
 */
export function difficultyAt(t: number, out: DifficultyParams, modeId: DifficultyId = 'easy'): DifficultyParams {
  const D = CONFIG.difficulty;
  const mode = getDifficultyMode(modeId);
  const C = D.count;
  const cnt = sampleTable(Math.max(0, t * C.timeScale + C.timeOffset), rowTmp);
  out.chunkMax = cnt.chunkMax * C.mul;
  out.wave = cnt.wave * C.mul;
  out.tanks = cnt.tanks;
  const stat = sampleTable(Math.max(0, t * mode.timeScale + mode.timeOffset), rowTmp);
  out.hpMul = stat.hpMul * mode.hpMul;
  // 跑者出現之後才加 runnerAdd（開局一樣沒有跑者）
  out.runner = stat.runner > 0 ? Math.min(D.runnerMax, stat.runner + mode.runnerAdd) : 0;
  return out;
}

export function createDifficulty(): DifficultyParams {
  return { chunkMax: 0, wave: 0, hpMul: 1, runner: 0, tanks: 0 };
}
