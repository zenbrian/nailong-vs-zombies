import { CONFIG } from '../config';

export interface DifficultyParams {
  chunkMax: number; // 每個新區塊刷 0～chunkMax 隻
  perSec: number; // 隨時間生成（M5）
  wave: number; // 屍潮數量（M5）
  hpMul: number; // 殭屍血量倍率
  runner: number; // 快速型殭屍佔比（0～1）
  tanks: number; // 每波屍潮的坦克數
}

/** 依存活時間查詢難度參數：表內線性插值，表尾之後依每分鐘成長量外推 */
export function difficultyAt(t: number, out: DifficultyParams): DifficultyParams {
  const D = CONFIG.difficulty;
  const table = D.table;
  const last = table[table.length - 1];
  if (t >= last.t) {
    const m = (t - last.t) / 60;
    const g = D.perMinute;
    out.chunkMax = last.chunkMax + g.chunkMax * m;
    out.perSec = last.perSec + g.perSec * m;
    out.wave = last.wave + g.wave * m;
    out.hpMul = last.hpMul + g.hpMul * m;
    out.runner = Math.min(D.runnerMax, last.runner + g.runner * m);
    out.tanks = Math.min(D.tanksMax, last.tanks + g.tanks * m);
    return out;
  }
  let i = 0;
  while (i < table.length - 2 && t >= table[i + 1].t) i++;
  const a = table[i];
  const b = table[i + 1];
  const k = (t - a.t) / (b.t - a.t);
  out.chunkMax = a.chunkMax + (b.chunkMax - a.chunkMax) * k;
  out.perSec = a.perSec + (b.perSec - a.perSec) * k;
  out.wave = a.wave + (b.wave - a.wave) * k;
  out.hpMul = a.hpMul + (b.hpMul - a.hpMul) * k;
  out.runner = a.runner + (b.runner - a.runner) * k;
  out.tanks = a.tanks + (b.tanks - a.tanks) * k;
  return out;
}

export function createDifficulty(): DifficultyParams {
  return { chunkMax: 0, perSec: 0, wave: 0, hpMul: 1, runner: 0, tanks: 0 };
}
