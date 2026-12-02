/** 輸入層輸出給遊戲邏輯的移動意圖。x/z 是世界座標的單位方向。 */
export interface MoveIntent {
  active: boolean; // 是否有移動輸入
  x: number;
  z: number;
  run: boolean; // 是否想奔跑（是否真的能跑由能量決定）
}

export function createIntent(): MoveIntent {
  return { active: false, x: 0, z: 0, run: false };
}
