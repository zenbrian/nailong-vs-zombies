import { CONFIG } from '../config';

export interface DifficultyParams {
  chunkMax: number; // 每個新區塊刷 0～chunkMax 隻
  perSec: number; // 隨時間生成（M5）
  wave: number; // 屍潮數量（M5）
  hpMul: number; // 殭屍血量倍率
}

/** 依存活時間查詢難度參數：表內線性插值，表尾之後依每分鐘成長量外推 */
export function difficultyAt(t: number, out: DifficultyParams): DifficultyParams {
  const table = CONFIG.difficulty.table;
  const last = table[table.length - 1];
  if (t >= last.t) {
    const m = (t - last.t) / 60;
    const g = CONFIG.difficulty.perMinute;
    out.chunkMax = last.chunkMax + g.chunkMax * m;
    out.perSec = last.perSec + g.perSec * m;
    out.wave = last.wave + g.wave * m;
    out.hpMul = last.hpMul + g.hpMul * m;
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
  return out;
}

export function createDifficulty(): DifficultyParams {
  return { chunkMax: 0, perSec: 0, wave: 0, hpMul: 1 };
}
